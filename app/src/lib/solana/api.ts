// The services API (the relayer, the indexer, markets and Radar) for the Veiled program on Solana.
//
// NEAR-origin: web/src/data/http.ts (the client and the market/source calls), web/src/data/api-adapter.ts (wire →
// domain) and web/src/data/types.ts (the domain types this app reads). The NEAR app talked to its contract over
// JSON-RPC views instead; on Solana the record is served by services/api (docs/solana/ARCHITECTURE.md §8).
// The SDK's API client and wire types (ARCHITECTURE §8). Type-only imports vanish at build time; the client is a value.
import { ApiClientError, VeiledApi } from '@veiled/sdk/api/client';
import { leafTime } from '@veiled/sdk/api/convert';
import type {
  ActionName,
  ConfigResponse,
  HealthResponse,
  MarketDetailResponse,
  MarketSummary,
  QuoteResponse,
  RadarMarketResponse,
  RelayerFeesResponse,
  RadarWalletResponse,
  ScreenResponse,
  TreeLeaf as WireTreeLeaf,
  TreeResponse,
} from '@veiled/sdk/api/types';
import { API_URL, USDC_MINT, VEILED_PROGRAM } from './config';
import { DataError } from './errors';
import { breaksStandardsMessage, MarketStandardsError, STANDARDS_UNAVAILABLE, violatedOf } from '../market-standards';
import type { ScheduledChange } from './types';

// ------------------------------------------------------------------ domain types the UI reads

export interface ApiConfig {
  programId: string;
  cluster: 'devnet' | 'mainnet' | 'localnet';
  usdcMint: string;
  pmAmmProgram: string;
  minFee: number;
  maxDeposit: number;
  walletCap24h: number;
  tvlCap: number;
  tvl: number;
  minDeposit: number;
  maxFee: number;
  maxBuyBps: number;
  treasuryUsdc?: string;
  configTimelockSec?: number;
  activeTree?: number;
  maxValidFor?: number;
  screeningSigner?: string;
  configAccount?: string;
  depositsPaused: boolean;
  relayerFeeAccount: string;
  alts: string[];
  deployed: boolean;
  relayerEnabled: boolean;
  clusterCode?: number;
  authority?: string;
  relayer?: string;
  /** A timelocked change waiting out its delay (/v1/config `pending_change`); null when none, absent from an older API. */
  scheduledChange?: ScheduledChange | null;
}

export interface ApiMarket {
  address: string;
  market_id: string;
  name: string;
  authority: string;
  yes_mint: string;
  no_mint: string;
  vault: string;
  start_ts: number;
  end_ts: number;
  status: string;
  resolved: boolean;
  winning_side: 0 | 1 | 2;
  price_yes: number;
  price_no: number;
  liquidity: string;
  pool_value: number;
  seconds_left: number;
  tradable: boolean;
  registered: boolean;
  curated: boolean;
  listed: boolean;
  buy_cap: string | null;
}

export interface ApiPricePoint {
  ts: number;
  price_yes: number;
}

export interface ApiSwap {
  signature: string;
  ts?: number;
  direction: string;
  amount_in: string | number;
  amount_out: string | number;
  trader: string;
}

export interface ApiMarketDetail {
  market: ApiMarket;
  history: ApiPricePoint[];
  swaps: ApiSwap[];
}

export interface ApiHealth {
  indexerLagSlots: number;
  relayerBalanceSol: number;
  lastRelayAt: number | null;
  rpc: 'ok' | 'degraded' | 'down';
}

export interface ApiRadarHolder {
  owner: string;
  label?: 'veiled-pool' | 'creator' | 'dao' | 'amm';
  yes: number;
  no: number;
  lastActive?: number;
}

export interface ApiRadarMarket {
  market: string;
  holders: ApiRadarHolder[];
  readAt: number;
  partial?: boolean;
}

export interface ApiRadarPosition {
  market: string;
  marketId: string;
  name: string;
  side: 'yes' | 'no';
  amount: number;
  price: number;
  value: number;
  status?: string;
}

export interface ApiPublicPoolEvent {
  kind: 'deposit' | 'withdraw';
  wallet: string;
  amount: number;
  t: number;
  signature: string;
}

export interface ApiRadarWallet {
  wallet: string;
  positions: ApiRadarPosition[];
  unrecognised: number;
  poolEvents: ApiPublicPoolEvent[];
  readAt: number;
}

export interface ApiTreeLeaf {
  tree?: number;
  index: number;
  /** Hex, 32 bytes. */
  commitment: string;
  /** Hex, as /v1/tree serves it ('' for none). */
  memo: string;
  mintedAmount: number;
  action: number;
  market: string | null;
  side: number;
  slot: number;
  /** Unix seconds (not ms) of the block the leaf's transaction landed in (/v1/tree `block_time`); absent when unknown. */
  t?: number;
  nullifiers?: string[];
  signature?: string;
}

export interface ApiTreeRoot {
  root: string;
  nextIndex: number;
  recentRoots: string[];
  tree: number;
  activeTree: number;
}

export interface ApiScreenAttestation {
  address: string;
  expiresAt: number;
  /** base64 ed25519 signature */
  signature: string;
  signer?: string;
  cluster?: number;
  /** the 89-byte signed message, hex */
  message?: string;
}

// ------------------------------------------------------------------ client

/**
 * Server codes the UI has its own wording for: the error class, the sentence, and (when given) the next step, which
 * then stands in for the server's own message (a sentence reads as the next step in explainError).
 */
const CODES: Record<string, [DataError['code'], string] | [DataError['code'], string, string]> = {
  screening_refused: ['screening-refused', 'Screening refused this address.'],
  deposits_paused: ['deposits-paused', 'Deposits are paused.'],
  fee_too_low: ['relayer-refused', 'The relayer fee went up while your proof was built.'],
  unknown_root: ['stale-root', 'The pool moved on while your proof was built.'],
  nullifier_spent: ['relayer-refused', 'These notes were already spent.'],
  duplicate_nullifier: ['relayer-refused', 'These notes were already spent.'],
  expired: ['relayer-refused', 'This order expired before it was sent.'],
  market_closed: ['market-expired', 'This market has stopped trading.'],
  market_not_resolved: ['market-expired', 'This market has not been resolved yet.'],
  losing_side: ['relayer-refused', 'Only the winning side can be redeemed.'],
  slippage: ['slippage', 'The price moved past your limit.'],
  invalid_proof: ['relayer-refused', 'The relayer could not verify this proof.'],
  origin_mismatch: ['relayer-refused', 'Money can only go back to the wallet it came from.'],
  relayer_disabled: ['relayer-down', 'The relayer is not running on this server.'],
  relayer_paused: ['relayer-down', 'The relayer is paused.'],
  relayer_busy: ['relayer-down', 'The relayer is busy.'],
  relayer_underfunded: ['relayer-down', 'The relayer is low on SOL.'],
  rpc_rate_limited: ['rate-limited', 'The Solana RPC is rate limiting the Veiled API.'],
  rate_limited: ['rate-limited', 'Too many requests right now.'],
  rate_limited_global: ['rate-limited', 'Too many requests right now.'],
  nullifier_rate_limited: ['rate-limited', 'Too many attempts with these notes.'],
  not_a_market: ['not-found', 'No pm-AMM market at this address.'],
  market_delisted: ['market-unlisted', 'This market is not open for new private buys.'],
  market_not_listed: ['market-unlisted', 'This market is not yet open for private buys.'],
  market_unlisted: ['market-unlisted', 'This market is not yet open for private buys.'],
  buy_too_large: ['buy-too-large', 'This buy is larger than a private buy can be in this market.'],
  fee_too_high: ['fee-too-high', "The relayer fee is above the program's fee cap."],
  market_not_registered: ['market-not-registered', 'This market is not registered with Veiled yet.'],
  wrong_collateral: ['market-delisted', 'This market does not settle in the pool USDC.'],
  registration_budget_exhausted: ['rate-limited', 'The relayer has registered many markets just now.'],
  // Venue quotes and relays (services/api venue/quote.ts, relayer/venue.ts).
  below_min_liquidity: ['relayer-refused', 'Add a little more: the minimum liquidity counts after the relayer fee and the creation fee.'],
  amount_too_small: ['relayer-refused', 'This amount is too small for the market to take.'],
  insufficient_collateral: ['relayer-refused', 'The market does not hold enough to pay this.'],
  nothing_to_withdraw: ['relayer-refused', 'There is no liquidity to withdraw here.'],
  market_not_cancelled: ['relayer-refused', 'Refunds open only on a cancelled market.'],
  metadata_hash_required: ['relayer-refused', "The market's description was not attached to the create."],
  // MKT_CREATE whose metadata is stored without a passed market standards check (stored before the check was on).
  metadata_not_checked: ['relayer-refused', "This market's text has not passed the market standards check, so the relayer will not create it. Nothing was spent."],
  markets_unavailable: ['network', 'The market list is still loading on the server.'],
  // Evidence pots (actions 16–17: services/api relayer/venue.ts, venue/quote.ts).
  evidence_pot_not_found: ['not-found', 'This market has no evidence pot.'],
  evidence_cutoff_passed: ['market-expired', 'Sending evidence for this market has closed.'],
  evidence_wrong_stake: ['relayer-refused', 'The stake for this market changed. Reload and try again.'],
  evidence_item_exists: ['relayer-refused', 'This evidence was already sent.'],
  evidence_item_mismatch: ['relayer-refused', 'This evidence belongs to another market.'],
  evidence_lost: ['relayer-refused', 'This evidence lost its stake, so there is nothing to claim.'],
  evidence_already_claimed: ['relayer-refused', 'This evidence was already claimed.'],
  evidence_pot_swept: ['relayer-refused', 'This evidence pot was swept to the treasury, so its unclaimed items can no longer claim.'],
  market_not_final: ['market-expired', 'You can claim once the market is resolved.'],
  proceeds_below_fee: ['relayer-refused', 'This would pay no more than the relayer fee, so there is nothing to claim.'],
  // Launches (turbo's codes 12–13 against a Launch or the Market it opened: services/api relayer/venue.ts). Each is a
  // quote or relay refusal, before anything is sent on chain, so the next step says nothing was spent. venue_paused is
  // also every other paused venue action's refusal.
  venue_paused: ['relayer-refused', 'The venue has paused this for now.', 'Nothing was spent. Try again later.'],
  launch_hidden: ['market-unlisted', 'This launch is not offered here.', 'Nothing was spent.'],
  launch_not_funding: ['market-expired', 'This launch is not taking pledges any more.', 'Nothing was spent. Reload the launch to see where it stands.'],
  launch_funding_closed: ['market-expired', 'This launch has reached its funding deadline, so it takes no more pledges.', 'Nothing was spent. Pledges already in can be withdrawn in full.'],
  below_min_pledge: ['relayer-refused', 'Each side of a pledge must be at least 1 USDC.', 'Nothing was spent. Pledge more, or put the whole pledge on one side.'],
  launch_graduated: ['market-expired', 'This launch has opened its market, so its pledges no longer withdraw.', 'Nothing was spent. A pledge exits from Portfolio once the market is resolved or cancelled.'],
  launch_overclaim: ['relayer-refused', 'This is more than this side of the launch holds.', 'Nothing was spent. Reload and try again.'],
  launch_exit_too_early: ['market-expired', 'Winners claim first: a pledge exits once the claim window after the result has passed.', 'Nothing was spent. Try again after the window.'],
  launch_exit_refused: ['relayer-refused', 'The market would refuse this exit now.', 'Nothing was spent. Reload and try again.'],
  not_a_launch: ['not-found', 'No launch at this address.', 'Nothing was spent.'],
  // The account a turbo action names is neither a round nor a launch (or its market): shared with turbo.
  not_a_turbo_round: ['not-found', 'The relayer does not know this round or launch.', 'Nothing was spent. Reload and try again.'],
  round_not_found: ['not-found', 'The relayer does not know this round or launch.', 'Nothing was spent. Reload and try again.'],
  // Shared with MKT_CREATE (its metadata not posted first), so the words fit a market and a launch.
  metadata_unknown: ['relayer-refused', "This market's text is not stored on this server, so its relayer will not act on it.", 'Nothing was spent.'],
  metadata_outcome_mismatch: ['relayer-refused', "This launch's text is not a Yes or No question, so its relayer takes no pledge for it.", 'Nothing was spent.'],
  // A market's or a launch's times and terms outside the venue's bounds (MKT_CREATE's relay, POST /v1/venue/launches).
  bad_create_times: ['relayer-refused', "The market's times are outside the venue's limits.", 'Nothing was spent. Check the betting deadline and the resolution deadline, then try again.'],
  market_exists: ['relayer-refused', 'A market with this exact text already exists.', 'Nothing was spent. Trade that market, or change the text.'],
  // POST /v1/venue/launches (a crowd launch proposed by the relayer). Each is refused before anything is sent.
  launch_proposals_disabled: ['relayer-down', 'Crowd launches are turned off on this server right now.', 'Nothing was spent. Fund the market yourself, or try again later.'],
  market_hidden: ['market-unlisted', 'Veiled does not offer this market, so it cannot launch here.', 'Nothing was spent.'],
  launch_not_binary: ['relayer-refused', 'A crowd launch opens a Yes or No market, and this text has other outcomes.', 'Nothing was spent.'],
  bad_launch_times: ['relayer-refused', 'The funding window is outside the venue\'s limits: 1 hour to 14 days from now.', 'Nothing was spent. Check the funding window and try again.'],
  bad_launch_threshold: ['relayer-refused', 'The funding target is below the venue\'s minimum.', 'Nothing was spent. Raise the funding target and try again.'],
  launch_rate_limited: ['rate-limited', 'You have proposed several launches in the last hour.', 'Nothing was spent. Try again later.'],
  launch_budget_exhausted: ['rate-limited', 'The relayer has proposed as many launches as it does in a day.', 'Nothing was spent. Try again tomorrow, or fund the market yourself.'],
};

/** The SDK's error shape: its class, or anything else carrying a status and a code. */
const apiErrorOf = (e: unknown): ApiClientError | null => {
  if (e instanceof ApiClientError) return e;
  const o = e as { status?: unknown; code?: unknown; message?: unknown } | null;
  return o && typeof o.status === 'number' && typeof o.code === 'string'
    ? (Object.assign(e as object, { name: 'ApiClientError' }) as ApiClientError)
    : null;
};

/** ApiClientError (or anything else) → DataError, keeping the server's message as the detail. */
export function toDataError(e: unknown, path = ''): DataError {
  if (e instanceof DataError) return e;
  const err = apiErrorOf(e);
  if (err) {
    // POST /v1/venue/metadata with the market standards enforced: refused (nothing stored), or not checked (fail closed).
    if (err.code === 'breaks_market_standards') {
      const violated = violatedOf((err.details as { violated?: unknown } | undefined)?.violated);
      return new MarketStandardsError(violated, violated.length ? breaksStandardsMessage(violated) : err.message || breaksStandardsMessage([]));
    }
    if (err.code === 'standards_unavailable') return new DataError('standards-unavailable', STANDARDS_UNAVAILABLE, err.message);
    const known = CODES[err.code];
    if (known) return new DataError(known[0], known[1], known[2] ?? err.message);
    if (err.status === 0) return new DataError('network', 'Could not reach the Veiled API.', err.message);
    if (err.status === 429) return new DataError('rate-limited', 'Too many requests right now.', err.message);
    if (err.status === 404) return new DataError('not-found', 'Not found.', `${path} ${err.message}`.trim());
    if (path.startsWith('/v1/relay')) {
      return err.status >= 500
        ? new DataError('relayer-down', 'The relayer is unavailable.', err.message)
        : new DataError('relayer-refused', 'The relayer refused this transaction.', err.message);
    }
    return new DataError('network', `The Veiled API answered ${err.status}.`, `${err.code}: ${err.message}`);
  }
  return new DataError('network', 'Could not reach the Veiled API.', String(e));
}

async function call<T>(path: string, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    throw toDataError(e, path);
  }
}

export function createApi(baseUrl = API_URL, timeoutMs = 15_000): VeiledApi {
  return new VeiledApi({ baseUrl, timeoutMs });
}

/** The shared client for the public reads. */
const api = createApi();

// ------------------------------------------------------------------ wire → domain

const n = (s: string | number | null | undefined): number => (s == null || s === '' ? 0 : Number(s));

/** Delay before fee or screening-key changes apply (ARCHITECTURE §12, F-04). */
const TIMELOCK_SEC: Record<string, number> = { localnet: 0, devnet: 600, mainnet: 72 * 3600, 'mainnet-beta': 72 * 3600 };

/** /v1/config `pending_change` (§12 F-04) as the Trust page reads it: only the values that change. */
export function scheduledOf(p: NonNullable<ConfigResponse['pending_change']>): ScheduledChange {
  return {
    eta: p.eta,
    ...(p.min_fee !== null ? { minFee: n(p.min_fee) } : {}),
    ...(p.max_fee !== null ? { maxFee: n(p.max_fee) } : {}),
    ...(p.screening_signer !== null ? { screeningSigner: p.screening_signer } : {}),
    ...(p.attestation_max_ttl !== null ? { attestationMaxTtl: p.attestation_max_ttl } : {}),
  };
}

export function adaptConfig(c: ConfigResponse): ApiConfig {
  const maxFee = c.fees.max_fee != null ? n(c.fees.max_fee) : 1_000_000;
  return {
    programId: c.program_id ?? VEILED_PROGRAM,
    cluster: (c.cluster as ApiConfig['cluster']) ?? 'devnet',
    usdcMint: c.usdc_mint ?? USDC_MINT,
    pmAmmProgram: c.pmamm_program,
    minFee: Math.max(n(c.fees.min_fee), n(c.relayer.min_fee)),
    maxDeposit: n(c.caps?.max_deposit),
    walletCap24h: n(c.caps?.wallet_cap_24h),
    tvlCap: n(c.caps?.tvl_cap),
    tvl: n(c.caps?.tvl),
    minDeposit: c.caps?.min_deposit != null ? n(c.caps.min_deposit) : 1_000_000,
    maxFee: Math.min(maxFee, 1_000_000),
    maxBuyBps: c.caps?.max_buy_bps ?? 1_000,
    ...(c.pdas?.treasury_usdc ? { treasuryUsdc: c.pdas.treasury_usdc } : {}),
    ...(c.pdas?.config ? { configAccount: c.pdas.config } : {}),
    ...(c.screening_signer ? { screeningSigner: c.screening_signer } : {}),
    ...(TIMELOCK_SEC[c.cluster] !== undefined ? { configTimelockSec: TIMELOCK_SEC[c.cluster] } : {}),
    activeTree: c.active_tree ?? 0,
    ...(c.max_valid_for ? { maxValidFor: c.max_valid_for } : {}),
    depositsPaused: c.deposits_paused === true,
    relayerFeeAccount: c.relayer.fee_account ?? '',
    alts: c.alts ?? [],
    deployed: c.deployed,
    relayerEnabled: c.relayer.enabled && !c.relayer.paused,
    clusterCode: c.cluster_code,
    authority: c.pdas?.authority,
    ...(c.relayer.fee_payer ? { relayer: c.relayer.fee_payer } : {}),
    ...(c.pending_change !== undefined ? { scheduledChange: c.pending_change ? scheduledOf(c.pending_change) : null } : {}),
  };
}

const plainMarket = (m: MarketSummary): ApiMarket => ({
  address: m.address,
  market_id: m.market_id,
  name: m.name,
  authority: m.authority,
  yes_mint: m.yes_mint,
  no_mint: m.no_mint,
  vault: m.vault,
  start_ts: m.start_ts,
  end_ts: m.end_ts,
  status: m.status,
  resolved: m.resolved,
  winning_side: m.winning_side === 1 ? 1 : m.winning_side === 2 ? 2 : 0,
  price_yes: m.price_yes,
  price_no: m.price_no ?? 1 - m.price_yes,
  liquidity: String(m.liquidity ?? 0),
  pool_value: m.pool_value,
  seconds_left: m.seconds_left ?? Math.max(0, m.end_ts - Math.floor(Date.now() / 1000)),
  tradable: m.tradable,
  registered: m.registered,
  curated: m.curated,
  listed: m.listed ?? m.curated,
  buy_cap: m.buy_cap,
});

export function adaptMarketDetail(r: MarketDetailResponse): ApiMarketDetail {
  return {
    market: plainMarket(r.market),
    history: (r.history ?? []).map((p) => ({ ts: p.ts, price_yes: p.price_yes })),
    swaps: (r.swaps ?? []).map((s) => ({
      signature: s.signature,
      ...(s.ts != null ? { ts: s.ts } : {}),
      direction: s.direction,
      amount_in: s.amount_in,
      amount_out: s.amount_out,
      trader: s.trader,
    })),
  };
}

export function adaptQuote(q: QuoteResponse, market: string, side: 'yes' | 'no') {
  const amountIn = n(q.amount);
  const out = n(q.expected_output);
  const before = q.price_before ?? 0;
  const after = q.price_after ?? before;
  const sideBefore = side === 'yes' ? before : 1 - before;
  const sideAfter = side === 'yes' ? after : 1 - after;
  return {
    market,
    action: q.action === 'sell' ? ('sell' as const) : ('buy' as const),
    side,
    amountIn,
    out,
    poolFee: n(q.pmamm_fee),
    relayerFee: n(q.relayer_fee),
    networkRentLamports: q.network_rent_lamports != null ? n(q.network_rent_lamports) : 1_900_000,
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
  };
}

const LABELS: Record<string, ApiRadarHolder['label']> = {
  veiled_pool: 'veiled-pool',
  market_creator: 'creator',
  pm_amm_dao: 'dao',
};

export function adaptRadarMarket(r: RadarMarketResponse): ApiRadarMarket {
  const byOwner = new Map<string, ApiRadarHolder>();
  for (const h of r.holders) {
    const row: ApiRadarHolder = byOwner.get(h.owner) ?? { owner: h.owner, yes: 0, no: 0 };
    if (h.side === 1) row.yes += n(h.amount);
    else row.no += n(h.amount);
    const label = h.label ? LABELS[h.label] : undefined;
    if (label) row.label = label;
    byOwner.set(h.owner, row);
  }
  return {
    market: r.market,
    holders: [...byOwner.values()].sort((a, b) => b.yes + b.no - (a.yes + a.no)),
    readAt: r.updated_at,
  };
}

export function adaptRadarWallet(r: RadarWalletResponse, marketIds: Map<string, string> = new Map()): ApiRadarWallet {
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
  };
}

export function adaptHealth(h: HealthResponse): ApiHealth {
  return {
    indexerLagSlots: h.indexer.lag_slots ?? 0,
    relayerBalanceSol: h.relayer.balance_sol ?? 0,
    lastRelayAt: h.relayer.last_relay?.at ?? null,
    rpc: h.rpc.ok ? (h.status === 'ok' ? 'ok' : 'degraded') : 'down',
  };
}

/**
 * One /v1/tree leaf as the app reads it (the wallet scan, Verify): commitment and memo in hex as served, its block time
 * as `t` in unix seconds (left out when the API gives none: an older API, or no time from the RPC), and its signature.
 * `tree` is the tree asked for, for a leaf that does not name one.
 */
export function adaptLeaf(l: WireTreeLeaf, tree = 0): ApiTreeLeaf {
  const t = leafTime(l);
  return {
    tree: l.tree ?? tree,
    index: l.index,
    commitment: l.commitment,
    memo: l.memo ?? '',
    mintedAmount: n(l.minted_amount),
    action: l.action,
    market: l.market,
    side: l.side ?? 0,
    slot: l.slot,
    ...(t !== null ? { t } : {}),
    ...(l.signature ? { signature: l.signature } : {}),
  };
}

export function adaptTree(r: TreeResponse): ApiTreeLeaf[] {
  return r.leaves.map((l) => adaptLeaf(l, r.tree ?? 0));
}

export function adaptScreen(s: ScreenResponse): ApiScreenAttestation {
  return {
    address: s.address,
    // The API sends the signature as hex; wallets and the Ed25519 program take bytes.
    signature: toBase64(fromHex(s.signature)),
    expiresAt: s.expires_at,
    signer: s.signer,
    cluster: s.cluster,
    message: s.message,
  };
}

const fromHex = (hex: string): Uint8Array => Uint8Array.from(hex.match(/../g) ?? [], (b) => parseInt(b, 16));
const toBase64 = (b: Uint8Array): string => btoa(String.fromCharCode(...b));

// ------------------------------------------------------------------ public reads

export const readConfig = (): Promise<ApiConfig> => call('/v1/config', async () => adaptConfig(await api.config()));
/** Each private action's relayer fee now (relayer-fees.ts reads it through its cache). */
export const readRelayerFeeTable = (): Promise<RelayerFeesResponse> => call('/v1/relayer/fees', () => api.relayerFees());

/** How many ended markets the list carries (the API sorts them newest first). */
const ENDED_LIMIT = { expired: 40, resolved: 60 };

export async function marketList(): Promise<{ markets: ApiMarket[] }> {
  const [live, expired, resolved] = await Promise.all([
    call('/v1/markets', () => api.markets({ status: 'live' })),
    call('/v1/markets', () => api.markets({ status: 'expired', limit: ENDED_LIMIT.expired })).catch(() => null),
    call('/v1/markets', () => api.markets({ status: 'resolved', limit: ENDED_LIMIT.resolved })).catch(() => null),
  ]);
  const summaries: MarketSummary[] = [...live.markets, ...(expired?.markets ?? []), ...(resolved?.markets ?? [])];
  return { markets: summaries.map(plainMarket) };
}

export async function marketSummary(address: string): Promise<ApiMarket> {
  return call(`/v1/markets/${address}`, async () => plainMarket((await api.market(address)).market));
}

export async function marketDetail(address: string): Promise<ApiMarketDetail> {
  return call(`/v1/markets/${address}`, async () => adaptMarketDetail(await api.market(address)));
}

/** The SDK's quote fields plus this app's adapted ones (the domain `side`, the fee split, the buy cap). */
export interface ApiQuote extends Omit<QuoteResponse, 'side' | 'listed'> {
  side: 'yes' | 'no';
  market: string;
  amountIn: number;
  out: number;
  poolFee: number;
  relayerFee: number;
  networkRentLamports: number;
  networkTxLamports?: number;
  networkFee?: number;
  createsTokenAccount?: boolean;
  feeRecipient?: string;
  maxFee?: number;
  listed?: boolean | null;
  buyCap?: number;
  minOutput?: number;
  /** Priced in this browser from the market's curve (no relayer to ask). */
  local?: boolean;
  avgPrice: number;
  priceAfter: number;
  impact: number;
}

/** The relayer's quote for one action, with this app's domain fields (the fee, the cap, the impact). */
export async function quote(q: { action: ActionName; amount: bigint; market?: string; side?: 1 | 2; slippageBps?: number; recipient?: string }): Promise<ApiQuote> {
  const r = await call('/v1/quote', () => api.quote(q));
  const adapted = adaptQuote(r, q.market ?? '', q.side === 2 ? 'no' : 'yes');
  return {
    ...r,
    ...adapted,
  };
}

export const readHealth = (): Promise<ApiHealth> => call('/v1/health', async () => adaptHealth(await api.health()));
export const readScreen = (address: string): Promise<ApiScreenAttestation> => call('/v1/screen', async () => adaptScreen(await api.screen(address)));
export const readRadarMarket = (address: string): Promise<ApiRadarMarket> => call(`/v1/radar/market/${address}`, async () => adaptRadarMarket(await api.radarMarket(address)));
export const readRadarWallet = (wallet: string): Promise<ApiRadarWallet> => call(`/v1/radar/wallet/${wallet}`, async () => adaptRadarWallet(await api.radarWallet(wallet)));
