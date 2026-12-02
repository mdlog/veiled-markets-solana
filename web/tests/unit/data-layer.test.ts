import { PublicKey } from '@solana/web3.js'
import { describe, expect, it } from 'vitest'
import { ApiClientError } from '@veiled/sdk/api/client'
import type { ConfigResponse, MarketSummary, QuoteResponse } from '@veiled/sdk/api/types'
import { adaptConfig, adaptMarket, adaptQuote, adaptRadarMarket, adaptTree } from '@/data/api-adapter'
import { ACTION_RENT_LAMPORTS, formatSol } from '@/data/fees'
import { toDataError } from '@/data/http'
import { quoteSwap } from '@/data/pmamm-math'
import { resolvePrivateMode } from '@/private/mode-core'
import { decodeMarket, MARKET_DISCRIMINATOR, MARKET_LAYOUT } from '@/data/rpc/pmamm'
import { CONSTANTS } from '@/config'
import { toRelayArgs } from '@/private/sdk-engine'
import { decodeBase58 } from '@/lib/base58'
import { fromBase64 } from '@/lib/hex'

describe('constants (ARCHITECTURE section 5.1)', () => {
  it('re-derives every Veiled PDA from the program id', () => {
    const program = new PublicKey(CONSTANTS.veiledProgram)
    const pda = (seed: string) => PublicKey.findProgramAddressSync([new TextEncoder().encode(seed)], program)[0].toBase58()
    expect(pda('authority')).toBe(CONSTANTS.veiledPdas.authority)
    expect(pda('config')).toBe(CONSTANTS.veiledPdas.config)
    expect(pda('tree')).toBe(CONSTANTS.veiledPdas.tree)
    expect(pda('usdc')).toBe(CONSTANTS.veiledPdas.poolUsdc)
    expect(pda('treasury')).toBe(CONSTANTS.veiledPdas.treasuryUsdc)
  })
})

describe('pm-AMM account decoding', () => {
  it('reads a Market account at the IDL offsets', () => {
    const L = MARKET_LAYOUT
    const b = new Uint8Array(L.minSize)
    b.set(MARKET_DISCRIMINATOR, 0)
    const v = new DataView(b.buffer)
    const key = (n: number) => new Uint8Array(32).fill(n)
    b.set(key(1), L.authority)
    v.setBigUint64(L.marketId, 7n, true)
    b.set(key(2), L.collateralMint)
    b.set(key(3), L.yesMint)
    b.set(key(4), L.noMint)
    v.setBigInt64(L.startTs, 1_700_000_000n, true)
    v.setBigInt64(L.endTs, 1_800_000_000n, true)
    // I80F48: value << 48
    v.setBigUint64(L.lZero, (5n << 48n) & ((1n << 64n) - 1n), true)
    v.setBigUint64(L.lZero + 8, (5n << 48n) >> 64n, true)
    b[L.resolved] = 1
    b[L.winningSide] = 2
    b.set(new TextEncoder().encode('Will it rain?'), L.name)
    const m = decodeMarket(b)
    expect(m.marketId).toBe('7')
    expect(m.endTs).toBe(1_800_000_000)
    expect(m.pool.lZero).toBe(5)
    expect(m.resolved).toBe(true)
    expect(m.winningSide).toBe(2)
    expect(m.name).toBe('Will it rain?')
    expect(decodeBase58(m.yesMint)).toEqual(key(3))
    b[0] = 0
    expect(() => decodeMarket(b)).toThrow(/Not a pm-AMM Market/)
  })
})

describe('services API adapter (workstream C wire types)', () => {
  it('merges per-side holder rows and labels the pool', () => {
    const r = adaptRadarMarket({
      cluster: 'devnet',
      market: 'M',
      name: 'x',
      price_yes: 0.5,
      updated_at: 10,
      totals: { yes: '0', no: '0', holders: 2, veiled_pool: { yes: '5', no: '0' } },
      holders: [
        { owner: 'A', label: null, side: 1, amount: '100', value_usdc: 0, share: 0 },
        { owner: 'A', label: null, side: 2, amount: '30', value_usdc: 0, share: 0 },
        { owner: 'P', label: 'veiled_pool', side: 1, amount: '500', value_usdc: 0, share: 0 },
      ],
    } as never)
    expect(r.holders).toEqual([
      { owner: 'P', label: 'veiled-pool', yes: 500, no: 0 },
      { owner: 'A', yes: 100, no: 30 },
    ])
  })

  it('turns hex memos into base64 and keeps minted amounts', () => {
    const [leaf] = adaptTree({
      tree: 0,
      from: 0,
      next: 1,
      complete: true,
      leaves: [{ tree: 0, index: 1, commitment: 'ab'.repeat(32), memo: '0102ff', minted_amount: '70000000', action: 1, market: 'M', side: 1, slot: 5, signature: 's', finalized: true }],
    })
    expect(Array.from(fromBase64(leaf!.memo))).toEqual([1, 2, 255])
    expect(leaf!.mintedAmount).toBe(70_000_000)
  })

  it('serialises transact arguments the way the relayer reads them', () => {
    const z = (n: number, v = 0) => new Uint8Array(n).fill(v)
    const args = toRelayArgs({
      proof: z(256, 1), root: z(32, 2), treeId: 3, changeCommitment: z(32, 3), outAmount: 10n, action: 4, side: 0, minOutput: 0n, fee: 1n,
      mintOwnerBlind: z(32), revealOrigin: 1, originOut: z(32, 4), validUntil: 99n, recipient: decodeBase58(CONSTANTS.veiledPdas.authority),
      newMemo: z(0), changeMemo: z(79, 5),
    })
    expect(args.proof).toHaveLength(512)
    expect(args.root).toBe('02'.repeat(32))
    expect(args.tree_id).toBe(3)
    expect(args.out_amount).toBe('10')
    expect(args.valid_until).toBe(99)
    expect(args.recipient).toBe(CONSTANTS.veiledPdas.authority)
    expect(args.new_memo).toBe('')
    expect(args.change_memo).toHaveLength(158)
    const trade = toRelayArgs({ proof: z(256), root: z(32), treeId: 0, changeCommitment: z(32), outAmount: 5n, action: 1, side: 1, minOutput: 1n, fee: 1n, mintOwnerBlind: z(32), revealOrigin: 0, originOut: z(32), validUntil: 1n, recipient: z(32), newMemo: z(79), changeMemo: z(79) })
    expect(trade.recipient).toBe('11111111111111111111111111111111')
  })
})

const CONFIG: ConfigResponse = {
  cluster: 'devnet',
  cluster_code: 1,
  program_id: CONSTANTS.veiledProgram,
  deployed: true,
  pmamm_program: 'GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y',
  usdc_mint: '3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ',
  dao_usdc: null,
  screening_signer: null,
  pdas: {
    config: CONSTANTS.veiledPdas.config,
    tree: CONSTANTS.veiledPdas.tree,
    authority: CONSTANTS.veiledPdas.authority,
    pool_usdc: CONSTANTS.veiledPdas.poolUsdc,
    treasury_usdc: CONSTANTS.veiledPdas.treasuryUsdc,
  },
  fees: { min_fee: '20000' },
  caps: { max_deposit: '1000000000', wallet_cap_24h: '5000000000', tvl_cap: '100000000000', tvl: '0' },
  deposits_paused: false,
  relayer: { enabled: true, paused: false, fee_payer: 'Payer1111111111111111111111111111111111111', fee_account: 'FeeAcct111111111111111111111111111111111111', min_fee: '10000' },
  alts: [],
} as unknown as ConfigResponse

describe('services API adapter: §12 decisions', () => {
  it('takes the fee recipient from relayer.fee_account and gates the real engine on deployed + relayer', () => {
    const c = adaptConfig(CONFIG)
    expect(c.relayerFeeAccount).toBe('FeeAcct111111111111111111111111111111111111')
    expect(c.minFee).toBe(20_000)
    expect(c.deployed && c.relayerEnabled).toBe(true)
    expect(c.clusterCode).toBe(1)
    const off = adaptConfig({ ...CONFIG, deployed: false, relayer: { ...CONFIG.relayer, enabled: false, fee_account: null } } as ConfigResponse)
    expect(off.deployed || off.relayerEnabled).toBe(false)
    expect(off.relayerFeeAccount).toBe('')
  })

  it('splits the relayer fee into network rent, transaction fees and margin', () => {
    const q = adaptQuote(
      {
        action: 'buy', market: 'M', side: 1, amount: '25000000', expected_output: '40000000', min_output: '39600000', slippage_bps: 100,
        relayer_fee: '400000', pmamm_fee: '500000', network_rent_lamports: '1914240', network_fee_lamports: '33000',
        network_cost_usdc: '292086', relayer_margin_usdc: '107914', sol_usd: 150, creates_token_account: false,
        price_before: 0.6, price_after: 0.62, avg_price: 0.625, fee_recipient: 'FeeAcct111111111111111111111111111111111111', valid_until_suggested: 1,
      } as QuoteResponse,
      'M',
      'yes',
    )
    expect(q.relayerFee).toBe(400_000)
    expect(q.poolFee).toBe(500_000)
    expect(q.networkRentLamports).toBe(1_914_240)
    expect(q.networkTxLamports).toBe(33_000)
    expect(q.networkFee).toBe(292_086)
    expect(q.feeRecipient).toBe('FeeAcct111111111111111111111111111111111111')
    expect(q.minOutput).toBe(39_600_000)
  })

  it('prices two nullifier accounts at about 0.0019 SOL', () => {
    expect(ACTION_RENT_LAMPORTS).toBe(2 * (128 + 8) * 3480 * 2)
    expect(formatSol(ACTION_RENT_LAMPORTS)).toBe('0.0019 SOL')
    expect(formatSol(33_000)).toBe('0.000033 SOL')
  })

  it('rebuilds a live curve from price and pool value, so depth and local quotes work on API markets', () => {
    const now = 1_796_000_000
    const summary = {
      address: 'M', market_id: '9', name: 'SOL > $72.09', authority: 'A', collateral_mint: CONFIG.usdc_mint, yes_mint: 'Y', no_mint: 'N', vault: 'V',
      start_ts: now - 600, end_ts: now + 3600, status: 'live', resolved: false, winning_side: 0, price_yes: 0.62, price_no: 0.38,
      liquidity: '100000000', pool_value: 50_000_000, seconds_left: 3600, group: null, tradable: true, registered: false, curated: false, listed: false,
    } as MarketSummary
    const m = adaptMarket(summary, now)
    expect(m.liquidity).toBe(50_000_000)
    expect(m.registered).toBe(false)
    expect(m.pool).toBeDefined()
    const q = quoteSwap(m.pool!, m.endTs, 'usdcToYes', 1_000_000, now)
    expect(q.out).toBeGreaterThan(1_000_000)
    expect(q.priceAfter).toBeGreaterThan(0.62)
    expect(adaptMarket({ ...summary, status: 'resolved', resolved: true } as MarketSummary, now).pool).toBeUndefined()
  })

  it('maps API error codes to plain-language errors', () => {
    expect(toDataError(new ApiClientError(403, 'screening_refused', 'x')).code).toBe('screening-refused')
    expect(toDataError(new ApiClientError(400, 'market_not_registered', 'x')).code).toBe('market-not-registered')
    expect(toDataError(new ApiClientError(400, 'unknown_root', 'x')).code).toBe('stale-root')
    expect(toDataError(new ApiClientError(503, 'relayer_disabled', 'x')).code).toBe('relayer-down')
    expect(toDataError(new ApiClientError(429, 'whatever', 'x')).code).toBe('rate-limited')
    expect(toDataError(new ApiClientError(0, 'network_error', 'x')).code).toBe('network')
    expect(toDataError(new ApiClientError(500, 'boom', 'x'), '/v1/relay').code).toBe('relayer-down')
  })
})

describe('private mode (VITE_PRIVATE_ENGINE=auto)', () => {
  it('uses the real engine only when the program is deployed and the relayer is on', () => {
    const c = adaptConfig(CONFIG)
    expect(resolvePrivateMode(c)).toBe('sdk')
    expect(resolvePrivateMode({ ...c, deployed: false })).toBe('mock')
    expect(resolvePrivateMode({ ...c, relayerEnabled: false })).toBe('mock')
    expect(resolvePrivateMode(undefined)).toBe('mock')
  })
})
