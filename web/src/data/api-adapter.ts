/**
 * Maps the services API wire format (workstream C: packages/sdk/src/api/types.ts — snake_case, u64 as decimal
 * strings, hex bytes) to the app's domain types. Type-only import: if C changes the contract, `tsc` fails here first.
 */
import type {
  ConfigResponse,
  HealthResponse,
  MarketDetailResponse,
  MarketSummary,
  QuoteResponse,
  RadarMarketResponse,
  RadarWalletResponse,
  ScreenResponse,
  TreeResponse,
} from '@veiled/sdk/api/types'
import { CONSTANTS } from '@/config'
import { ACTION_RENT_LAMPORTS } from './fees'
import { DEFAULT_MAX_BUY_BPS, MAX_FEE_CEILING } from './listing'
import { poolFromPrice } from './pmamm-math'
import { fromHex, toBase64 } from '@/lib/hex'
import type {
  ApiConfig,
  Health,
  HolderLabel,
  Market,
  MarketDetail,
  Quote,
  RadarHolder,
  RadarMarket,
  RadarWallet,
  ScreenAttestation,
  TreeLeaf,
} from './types'

const n = (s: string | number | null | undefined): number => (s == null || s === '' ? 0 : Number(s))

/** Delay before fee or screening-key changes apply (ARCHITECTURE §12, F-04). */
const TIMELOCK_SEC: Record<string, number> = { localnet: 0, devnet: 600, 'mainnet-beta': 72 * 3600, mainnet: 72 * 3600 }

export function adaptConfig(c: ConfigResponse): ApiConfig {
  // F-01: null before deployment (or on a program without max_fee): MAX_FEE_CEILING applies.
  const maxFee = c.fees.max_fee != null ? n(c.fees.max_fee) : MAX_FEE_CEILING
  return {
    programId: c.program_id ?? CONSTANTS.veiledProgram,
    cluster: c.cluster,
    usdcMint: c.usdc_mint,
    pmAmmProgram: c.pmamm_program,
    minFee: Math.max(n(c.fees.min_fee), n(c.relayer.min_fee)),
    maxDeposit: n(c.caps?.max_deposit),
    walletCap24h: n(c.caps?.wallet_cap_24h),
    tvlCap: n(c.caps?.tvl_cap),
    tvl: n(c.caps?.tvl),
    minDeposit: c.caps?.min_deposit != null ? n(c.caps.min_deposit) : 1_000_000,
    maxFee: Math.min(maxFee, MAX_FEE_CEILING),
    maxBuyBps: c.caps?.max_buy_bps ?? DEFAULT_MAX_BUY_BPS,
    ...(c.pdas?.treasury_usdc ? { treasuryUsdc: c.pdas.treasury_usdc } : {}),
    ...(c.pdas?.config ? { configAccount: c.pdas.config } : {}),
    ...(c.screening_signer ? { screeningSigner: c.screening_signer } : {}),
    ...(TIMELOCK_SEC[c.cluster] !== undefined ? { configTimelockSec: TIMELOCK_SEC[c.cluster] } : {}),
    activeTree: c.active_tree ?? 0,
    ...(c.max_valid_for ? { maxValidFor: c.max_valid_for } : {}),
    depositsPaused: c.deposits_paused === true,
    // F-01: the fee recipient bound into every proof is Treasury USDC, which /v1/config names as fee_account.
    relayerFeeAccount: c.relayer.fee_account ?? '',
    alts: c.alts,
    deployed: c.deployed,
    relayerEnabled: c.relayer.enabled && !c.relayer.paused,
    clusterCode: c.cluster_code,
    authority: c.pdas?.authority ?? CONSTANTS.veiledPdas.authority,
    ...(c.relayer.fee_payer ? { relayer: c.relayer.fee_payer } : {}),
    ceremony: { state: CONSTANTS.setupLevel === 'ceremony' ? 'complete' : 'single-contributor', contributors: 1 },
  }
}

export function adaptMarket(m: MarketSummary, nowSec = Math.floor(Date.now() / 1000)): Market {
  const live = m.status === 'live' && m.pool_value > 0 && m.end_ts > nowSec
  return {
    address: m.address,
    marketId: m.market_id,
    name: m.name,
    authority: m.authority,
    yesMint: m.yes_mint,
    noMint: m.no_mint,
    startTs: m.start_ts,
    endTs: m.end_ts,
    price: m.price_yes,
    // What a trade moves against: the curve's pool value (the vault can hold more, from minted pairs).
    liquidity: Math.round(m.pool_value),
    resolved: m.resolved,
    winningSide: m.winning_side === 1 ? 1 : m.winning_side === 2 ? 2 : 0,
    curated: m.curated,
    registered: m.registered,
    // F-05: only listed records (curated, or external markets the admin vetted) accept private BUYs.
    listed: m.listed ?? m.curated,
    tradable: m.tradable,
    ...(m.liquidity != null ? { vaultLiquidity: n(m.liquidity) } : {}),
    ...(m.buy_cap != null ? { maxBuy: n(m.buy_cap) } : {}),
    // The API gives price and pool value, not reserves: rebuild an equivalent curve for depth and local quotes.
    ...(live ? { pool: poolFromPrice(m.price_yes, m.pool_value, m.end_ts, nowSec) } : {}),
  }
}

export function adaptMarketDetail(r: MarketDetailResponse, veiledAuthority: string, relayer?: string): MarketDetail {
  const m = adaptMarket(r.market)
  return {
    ...m,
    history: r.history.map((p) => ({ t: p.ts, price: p.price_yes })),
    trades: r.swaps.map((s) => {
      // usdcToYes | usdcToNo | yesToUsdc | noToUsdc (any case, with or without separators)
      const dir = s.direction.toLowerCase().replace(/[^a-z]/g, '')
      const buy = dir.startsWith('usdc')
      const side: 'yes' | 'no' = (buy ? dir.endsWith('no') : dir.startsWith('no')) ? 'no' : 'yes'
      const veiled = s.trader === veiledAuthority
      return {
        signature: s.signature,
        t: s.ts ?? 0,
        side,
        direction: buy ? 'buy' : 'sell',
        usdc: n(buy ? s.amount_in : s.amount_out),
        shares: n(buy ? s.amount_out : s.amount_in),
        trader: s.trader,
        signer: veiled && relayer ? relayer : s.trader,
        veiled,
      }
    }),
  }
}

export function adaptQuote(q: QuoteResponse, market: string, side: 'yes' | 'no'): Quote {
  const amountIn = n(q.amount)
  const out = n(q.expected_output)
  const before = q.price_before ?? 0
  const after = q.price_after ?? before
  const sideBefore = side === 'yes' ? before : 1 - before
  const sideAfter = side === 'yes' ? after : 1 - after
  return {
    market,
    action: q.action === 'sell' ? 'sell' : 'buy',
    side,
    amountIn,
    out,
    poolFee: n(q.pmamm_fee),
    relayerFee: n(q.relayer_fee),
    // §12 decision 2: the relayer's fee split. Rent for the two nullifier accounts is locked for good.
    networkRentLamports: q.network_rent_lamports != null ? n(q.network_rent_lamports) : ACTION_RENT_LAMPORTS,
    ...(q.network_fee_lamports != null ? { networkTxLamports: n(q.network_fee_lamports) } : {}),
    ...(q.network_cost_usdc != null ? { networkFee: n(q.network_cost_usdc) } : {}),
    ...(q.creates_token_account ? { createsTokenAccount: true } : {}),
    ...(q.fee_recipient ? { feeRecipient: q.fee_recipient } : {}),
    minOutput: n(q.min_output),
    ...(q.max_fee != null ? { maxFee: n(q.max_fee) } : {}),
    ...(q.listed !== undefined ? { listed: q.listed } : {}),
    ...(q.buy_cap != null ? { buyCap: n(q.buy_cap) } : {}),
    avgPrice: q.avg_price ?? (out > 0 ? amountIn / out : 0),
    priceAfter: after,
    impact: sideBefore > 0 ? (sideAfter - sideBefore) / sideBefore : 0,
  }
}

const LABELS: Record<string, HolderLabel> = {
  veiled_pool: 'veiled-pool',
  market_creator: 'creator',
  pm_amm_dao: 'dao',
}

/** The API lists one row per (owner, side); the app shows one row per owner with both sides. */
export function adaptRadarMarket(r: RadarMarketResponse): RadarMarket {
  const byOwner = new Map<string, RadarHolder>()
  for (const h of r.holders) {
    const row = byOwner.get(h.owner) ?? { owner: h.owner, yes: 0, no: 0 }
    if (h.side === 1) row.yes += n(h.amount)
    else row.no += n(h.amount)
    const label = h.label ? LABELS[h.label] : undefined
    if (label) row.label = label
    byOwner.set(h.owner, row)
  }
  return {
    market: r.market,
    holders: [...byOwner.values()].sort((a, b) => b.yes + b.no - (a.yes + a.no)),
    readAt: r.updated_at,
  }
}

export function adaptRadarWallet(r: RadarWalletResponse, marketIds: Map<string, string> = new Map()): RadarWallet {
  return {
    wallet: r.wallet,
    positions: r.positions.map((p) => ({
      market: p.market,
      marketId: marketIds.get(p.market) ?? '',
      status: p.status,
      name: p.name,
      side: p.side === 1 ? 'yes' : 'no',
      amount: n(p.amount),
      price: p.price,
      value: Math.round(p.value_usdc * 1_000_000),
    })),
    unrecognised: 0,
    poolEvents: [],
    readAt: r.updated_at,
  }
}

export function adaptHealth(h: HealthResponse): Health {
  return {
    indexerLagSlots: h.indexer.lag_slots ?? 0,
    relayerBalanceSol: h.relayer.balance_sol ?? 0,
    lastRelayAt: h.relayer.last_relay?.at ?? null,
    rpc: h.rpc.ok ? (h.status === 'ok' ? 'ok' : 'degraded') : 'down',
  }
}

export function adaptTree(r: TreeResponse): TreeLeaf[] {
  return r.leaves.map((l) => {
    return {
    // F-02: a leaf is (tree, index); a response before rollover existed has no tree: the first tree.
    tree: l.tree ?? r.tree ?? 0,
    index: l.index,
    commitment: l.commitment,
    memo: l.memo ? toBase64(fromHex(l.memo)) : '',
    mintedAmount: n(l.minted_amount),
    action: l.action,
    market: l.market,
    side: l.side ?? 0,
    slot: l.slot,
    signature: l.signature,
    }
  })
}

export function adaptScreen(s: ScreenResponse): ScreenAttestation {
  return {
    address: s.address,
    expiresAt: s.expires_at,
    signature: toBase64(fromHex(s.signature)),
    ...(s.signer ? { signer: s.signer } : {}),
    ...(typeof s.cluster === 'number' ? { cluster: s.cluster } : {}),
    ...(s.message ? { message: s.message } : {}),
  }
}
