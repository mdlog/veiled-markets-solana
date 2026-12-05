// The pm-AMM market registry and its reads, in the shapes the NEAR pages expect.
//
// NEAR-origin: src/lib/near/chain.ts (types and metadata helpers), src/lib/near/rpc.ts (view/cachedView).
// On Solana the market list comes from the services API (GET /v1/markets, GET /v1/markets/:address), not a contract
// view. pm-AMM markets are binary (YES/NO), addressed by their base58 account, and priced as one YES probability.
// Venue markets (veiled_venue: 2–4 outcomes, decimal ids) come from /v1/venue/* and their Market account when
// FEATURES.venueMarkets is on (lib/solana/venue.ts); the UI id of a venue market is its decimal market id.
import type { MarketDetail } from './types';
import type { VenueMarketDetailResponse, VenueMarketSummary } from '@veiled/sdk/api/types';
import { FEATURES } from './config';
import { advance, VENUE_STATUS, voteLeader, type VenueMarketState } from './venue-advance';
import { phaseStatus, stateOfResolution } from './venue-resolution';
import type { VenueParams } from './venue-accounts';
import { marketSummary, marketDetail, type ApiMarket, type ApiMarketDetail } from './api';
import { DataError } from './errors';
import { poolFrom, USDC_RESERVE_SCALE } from './pmamm-math';
import { isMockData } from './mode';
import { mockMarkets } from './mock/source';

/** A market as the UI reads it: the NEAR NearMarket fields the pages use, filled from the pm-AMM summary. */
export interface NearMarket {
  /** The UI id: the market's base58 address on Solana (NEAR used "12field"). */
  id: string;
  creator: string;
  resolver: string;
  question_hash: string;
  category: number;
  num_outcomes: number;
  /** Tick deadline (unix seconds / SECONDS_PER_TICK), so the NEAR pages' tick maths still works. */
  deadline: string;
  resolution_deadline: string;
  status: number;
  created_at: string;
  token_type: number;
  metadata: string;
  reserves: string[];
  total_liquidity: string;
  total_lp_shares: string;
  total_volume: string;
  protocol_fees: string;
  creator_fees: string;
  /**
   * Venue markets: the creator's founder LP units outstanding and the creator fees already paid to them. Absent when
   * the API does not send them; founder_lp "0" on a market created before the founder tranche (every LP unit then
   * shares the creator fee) or once its Creator LP has withdrawn.
   */
  founder_lp?: string;
  creator_paid?: string;
  tally: NearTally | null;
  dispute: NearDispute | null;
  market_credits: string;
  outstanding_shares: string;
  trader_collateral: string;
  outcome_shares: string[];
  outcome_collateral?: string[] | null;
  parlay_leg?: boolean;
  creator_fees_claimed: boolean;
  trades: string;
  escalation_tier: number;
  committee_votes: number;
  committee_outcome: number;
  committee_finalized: boolean;
  proposer?: string | null;
  resolver_reward?: string;
}

/**
 * The founder-tranche fields of a venue market read (`Market.founder_lp`, `Market.creator_paid`, micro units), when the
 * API sends them: without them the app prices every LP unit as before the tranche.
 */
export interface VenueLpTranche {
  founder_lp?: string;
  creator_paid?: string;
}

export interface NearTally {
  outcome_bonds: string[];
  total_voters: number;
  total_bonded: string;
  voting_deadline: string;
  dispute_deadline: string;
  finalized: boolean;
  winning_outcome: number;
}

export interface NearDispute {
  disputer: string;
  original_outcome: number;
  proposed_outcome: number;
  dispute_bond: string;
  disputed_at: string;
  escalated_tier: number;
  final_outcome: number;
  resolved_by: string;
  bond_claimed?: boolean;
}

/** Turbo rounds are a venue feature: no Solana deployment serves them yet. */
export interface NearTurbo {
  id: string;
  creator: string;
  symbol_id: number;
  baseline_price: string;
  baseline_conf: string;
  baseline_block: string;
  deadline: string;
  betting_deadline?: string;
  resolution_deadline: string;
  closing_price: string;
  closing_conf: string;
  closing_block: string;
  winning_outcome: number;
  status: number;
  created_at: string;
  total_up_amount: string;
  total_down_amount: string;
  total_up_claim_units: string;
  total_down_claim_units: string;
  total_volume: string;
  payout_pool: string;
  fees: string;
  up_bets: number;
  down_bets: number;
  paid_out: string;
}

/** The resolution and fee settings. On Solana the program's Config holds them (read through /v1/config). */
export interface NearConfig {
  vote_window: number;
  dispute_window: number;
  winner_claim_priority: number;
  disputed_timeout: number;
  vote_bond: string;
  min_voters: number;
  dispute_bond_multiplier: number;
  min_trade: string;
  min_liquidity: string;
  /** Venue: what every new market pays into its fee pot out of the create amount (micro-USDC). */
  creation_fee?: string;
  protocol_fee_bps: string;
  creator_fee_bps: string;
  lp_fee_bps: string;
  committee_quorum: number;
  /** Venue: a vote's bond is at least this share of the market's collateral (bps). */
  bond_floor_bps?: number;
  /** Venue: the share of the protocol fees the winning bonds share at resolution (bps). */
  resolver_reward_bps?: number;
}

export interface MarketMetadata {
  question?: string;
  description?: string;
  resolutionSource?: string;
  outcomeLabels?: string[];
  thumbnailUrl?: string;
}

/** The services API keeps the metadata body off chain, so there is no on-chain byte limit to enforce client-side. */
export const MAX_METADATA = 2048;

export function metadataJson(m: MarketMetadata): string {
  return JSON.stringify({
    v: 1,
    q: m.question ?? '',
    d: m.description ?? '',
    s: m.resolutionSource || undefined,
    o: m.outcomeLabels?.length ? m.outcomeLabels : undefined,
    i: m.thumbnailUrl && m.thumbnailUrl.length < 400 ? m.thumbnailUrl : undefined,
  });
}

export function metadataBytes(m: MarketMetadata): number {
  return new TextEncoder().encode(metadataJson(m)).length;
}

export function encodeMetadata(m: MarketMetadata): string {
  let description = m.description ?? '';
  let out = metadataJson(m);
  while (new TextEncoder().encode(out).length > MAX_METADATA && description.length > 0) {
    description = description.slice(0, Math.max(0, description.length - 64));
    out = metadataJson({ ...m, description: description ? `${description}…` : '' });
  }
  return out;
}

export function decodeMetadata(raw: string | null | undefined): MarketMetadata {
  if (!raw) return {};
  try {
    const j = JSON.parse(raw);
    if (!j || typeof j !== 'object') return {};
    return {
      question: typeof j.q === 'string' ? j.q : undefined,
      description: typeof j.d === 'string' && j.d ? j.d : undefined,
      resolutionSource: typeof j.s === 'string' ? j.s : undefined,
      outcomeLabels: Array.isArray(j.o) ? j.o.map(String) : undefined,
      thumbnailUrl: typeof j.i === 'string' ? j.i : undefined,
    };
  } catch {
    return { question: raw.slice(0, 500) };
  }
}

/** Unix seconds → the tick the NEAR pages call a "height" (see SECONDS_PER_TICK). */
export const tickOf = (unixSeconds: number): number => Math.floor(unixSeconds / 4);

/** The chain's clock as a tick (unix seconds / 4), read from the browser's clock: Solana has no block height in
 *  the NEAR sense, and the pages count ticks. */
export const getNearHeight = async (): Promise<bigint> => BigInt(tickOf(Math.floor(Date.now() / 1000)));

/** The pm-AMM summary as the UI's NearMarket. */
export function nearMarketOf(m: ApiMarket): NearMarket {
  // The curve's reserves at the current price: the two pools minus the collateral behind them (pm-AMM's invariant).
  const pool = poolFrom(m.price_yes, m.pool_value, m.end_ts, Math.floor(Date.now() / 1000));
  const yes = BigInt(Math.max(0, Math.round(pool.reserveYes * USDC_RESERVE_SCALE)));
  const no = BigInt(Math.max(0, Math.round(pool.reserveNo * USDC_RESERVE_SCALE)));
  return {
    id: m.address,
    creator: m.authority,
    resolver: m.authority,
    question_hash: m.market_id,
    category: 0,
    num_outcomes: 2,
    deadline: String(tickOf(m.end_ts)),
    resolution_deadline: String(tickOf(m.end_ts)),
    status: m.resolved ? 3 : m.end_ts * 1000 < Date.now() ? 2 : 1,
    created_at: String(tickOf(m.start_ts)),
    token_type: 3,
    metadata: JSON.stringify({ q: m.name, o: ['Yes', 'No'] }),
    reserves: [String(yes), String(no), '0', '0'],
    total_liquidity: String(m.liquidity ?? 0),
    total_lp_shares: String(m.liquidity ?? 0),
    total_volume: '0',
    protocol_fees: '0',
    creator_fees: '0',
    tally: null,
    dispute: null,
    market_credits: String(m.liquidity ?? 0),
    outstanding_shares: '0',
    trader_collateral: String(m.liquidity ?? 0),
    outcome_shares: ['0', '0'],
    outcome_collateral: null,
    parlay_leg: false,
    creator_fees_claimed: false,
    trades: '0',
    escalation_tier: 0,
    committee_votes: 0,
    committee_outcome: 0,
    committee_finalized: false,
    proposer: m.authority,
    resolver_reward: '0',
  };
}

/**
 * A venue market as the UI's NearMarket: the API's summary or detail, with its resolution state (votes, dispute,
 * committee; the API's `resolution`) at the stage the clock has reached. The status is the API's `phase` when it sent
 * one (the stored status moved with the clock on the server); otherwise the browser applies the rules twin.
 */
export function venueNearMarket(
  d: VenueMarketSummary & Partial<VenueMarketDetailResponse> & VenueLpTranche,
  account?: VenueMarketState | null,
  rules?: VenueParams | null,
  nowSec = Math.floor(Date.now() / 1000),
): NearMarket {
  const live = account && rules ? advance(account, rules, nowSec) : (account ?? null);
  const byPhase = phaseStatus(d);
  const status = byPhase ?? live?.status ?? ({ active: 1, closed: 2, resolved: 3, cancelled: 4, pending_resolution: 5, pending_finalization: 6, disputed: 7 } as Record<string, number>)[d.status] ?? 1;
  const n = d.n;
  const md = d.metadata;
  const labels = md?.outcomeLabels?.length === n ? md.outcomeLabels : undefined;
  const reserves = [0, 1, 2, 3].map((k) => d.reserves[k] ?? '0');
  const winner = status === VENUE_STATUS.RESOLVED ? (live?.winner ?? d.winner ?? 0) : 0;
  const counted = live ? live.votedOutcome || (live.totalVoters > 0 ? (voteLeader(live.bonds, n) ?? 0) : 0) : 0;
  return {
    id: d.market_id,
    // MKT_CREATE is private: the creator is the Veiled pool, never a wallet.
    creator: '',
    resolver: '',
    question_hash: d.market_id,
    category: md?.category ?? 0,
    num_outcomes: n,
    deadline: String(tickOf(d.close_ts)),
    resolution_deadline: String(tickOf(d.resolution_deadline)),
    status,
    created_at: String(tickOf(d.created_at)),
    token_type: 3,
    metadata: JSON.stringify({ q: md?.question ?? `Venue market #${d.market_id}`, d: md?.description, s: md?.resolutionSource, o: labels }),
    reserves,
    total_liquidity: d.collateral,
    total_lp_shares: d.total_lp,
    total_volume: d.volume,
    protocol_fees: d.fees?.protocol ?? String(live?.protocolFees ?? 0n),
    creator_fees: d.fees?.creator ?? '0',
    // Left out when the API does not send them, so "0" means a market from before the tranche.
    ...(d.founder_lp !== undefined ? { founder_lp: d.founder_lp, creator_paid: d.creator_paid ?? '0' } : {}),
    tally:
      live && live.totalVoters > 0
        ? {
            outcome_bonds: live.bonds.slice(0, n).map(String),
            total_voters: live.totalVoters,
            total_bonded: String(live.totalBonded),
            voting_deadline: String(tickOf(live.votingDeadline)),
            dispute_deadline: String(tickOf(live.disputeDeadline)),
            finalized: live.tallyFinalized || status === VENUE_STATUS.PENDING_FINALIZATION || status === VENUE_STATUS.RESOLVED,
            winning_outcome: winner || counted,
          }
        : null,
    dispute:
      live && live.disputer
        ? {
            disputer: live.disputer,
            original_outcome: live.votedOutcome,
            proposed_outcome: live.disputeOutcome,
            dispute_bond: String(live.disputeBond),
            disputed_at: String(tickOf(live.disputedAt)),
            escalated_tier: live.escalationTier,
            final_outcome: winner || live.committeeOutcome,
            resolved_by: String(live.resolvedBy),
            bond_claimed: live.disputeClaimed,
          }
        : null,
    market_credits: d.collateral,
    outstanding_shares: String((d.outcome_shares ?? []).reduce((s, x) => s + BigInt(x), 0n)),
    trader_collateral: d.trader_collateral ?? '0',
    outcome_shares: d.outcome_shares ?? [],
    outcome_collateral: d.outcome_collateral ?? null,
    parlay_leg: false,
    // The creator's fees accrue to the creator's own LP (founder units, paid by its LP_WITHDRAW): no separate claim.
    creator_fees_claimed: true,
    trades: d.trades,
    escalation_tier: d.phase === 'committee' ? Math.max(2, live?.escalationTier ?? 0) : (live?.escalationTier ?? 0),
    committee_votes: 0,
    committee_outcome: live?.committeeOutcome ?? 0,
    committee_finalized: ((live?.flags ?? 0) & 4) !== 0,
    proposer: null,
    resolver_reward: String(live?.resolverReward ?? 0n),
  };
}

/** A venue market by decimal id or PDA, with its account's resolution state, or null. */
export async function getVenueNearMarket(key: string): Promise<NearMarket | null> {
  const { readVenueMarket, readVenueState, readVenueRules } = await import('./venue');
  const d = await readVenueMarket(key);
  if (!d) return null;
  const rules = await readVenueRules().catch(() => null);
  // The detail carries its resolution (API wave 4); the demo venue reads its account.
  const account = isMockData() ? await readVenueState(d.market) : stateOfResolution(d);
  return venueNearMarket(d, account, rules);
}

const cache = new Map<string, { at: number; promise: Promise<unknown> }>();

/** A short-lived shared read: the many components that ask for the same market make one request. */
export function cachedRead<T>(key: string, ttlMs: number, read: () => Promise<T>): Promise<T> {
  const hit = cache.get(key);
  const now = Date.now();
  if (hit && now - hit.at < ttlMs) return hit.promise as Promise<T>;
  const promise = read();
  cache.set(key, { at: now, promise });
  promise.catch(() => cache.delete(key));
  if (cache.size > 200) cache.delete(cache.keys().next().value as string);
  return promise;
}

/** Forget cached reads (after a write, so the next read is fresh). */
export function invalidateReads(prefix?: string): void {
  if (!prefix) return cache.clear();
  for (const k of [...cache.keys()]) if (k.includes(prefix)) cache.delete(k);
}

/**
 * A market by id or address (the UI id is the address), or null. Share notes name their market by its pm-AMM
 * market_id (a decimal) and the API is keyed by address, so a decimal id is looked up in the market list; a decimal id
 * no pm-AMM market carries is a venue market, which this deployment does not have.
 */
export const getNearMarket = (id: string | number | bigint): Promise<NearMarket | null> =>
  cachedRead(`market:${String(id)}`, 3000, async () => {
    const key = String(id);
    if (isMockData() || /^\d+$/.test(key)) {
      const { markets } = await cachedRead('markets:all', 3000, () => marketSummaryList());
      const m = markets.find((x) => x.address === key || x.market_id === key);
      if (m) return nearMarketOf(m);
      return FEATURES.venueMarkets ? getVenueNearMarket(key) : null;
    }
    try {
      return nearMarketOf(await marketSummary(key));
    } catch (e) {
      if (e instanceof DataError && e.code === 'not-found') return FEATURES.venueMarkets ? getVenueNearMarket(key) : null;
      throw e;
    }
  });

/** Every pm-AMM market the API lists. */
export async function listNearMarkets(): Promise<NearMarket[]> {
  const { markets } = await cachedRead('markets:all', 3000, () => marketSummaryList());
  const out = markets.map(nearMarketOf);
  if (!FEATURES.venueMarkets) return out;
  const { listVenueMarkets, readVenueState, readVenueRules } = await import('./venue');
  // A failed venue list throws: an empty list would read as "no market is being resolved".
  const venue = await listVenueMarkets();
  const now = Math.floor(Date.now() / 1000);
  // A market that has left trading shows its votes, dispute and committee: the list's own `resolution` (API wave 4;
  // one request for every market), or the demo venue's account.
  const rules = venue.some((v) => v.status !== 'active' || now >= v.close_ts) ? await readVenueRules().catch(() => null) : null;
  const rows = await Promise.all(
    venue.map(async (v) => {
      if (!rules || (v.status === 'active' && now < v.close_ts && v.phase !== 'closed')) return venueNearMarket(v, null, null, now);
      const account = isMockData() ? await readVenueState(v.market).catch(() => null) : stateOfResolution(v);
      return venueNearMarket(v, account, rules, now);
    }),
  );
  return [...out, ...rows];
}

async function marketSummaryList(): Promise<{ markets: ApiMarket[] }> {
  if (isMockData()) return { markets: mockMarkets().map(apiMarketOf) };
  // Not `const { markets } = await import('./api').then(…)`: Rollup reads that destructuring as the module's only
  // export in use and builds a namespace without marketList ("marketList is not a function" in the build).
  const api = await import('./api');
  return api.marketList();
}

/** The demo fixture as an API market (only when ?source=mock selected the demo data). */
export function apiMarketOf(m: import('./types').Market): ApiMarket {
  return {
    address: m.address, market_id: m.marketId, name: m.name, authority: m.authority, yes_mint: m.yesMint, no_mint: m.noMint,
    vault: '', start_ts: m.startTs, end_ts: m.endTs, status: m.resolved ? 'resolved' : 'live', resolved: m.resolved,
    winning_side: m.winningSide, price_yes: m.price, price_no: 1 - m.price, liquidity: String(m.liquidity),
    pool_value: m.liquidity, seconds_left: Math.max(0, m.endTs - Math.floor(Date.now() / 1000)), tradable: m.tradable !== false,
    registered: m.registered, curated: m.curated, listed: m.listed === true, buy_cap: m.maxBuy != null ? String(m.maxBuy) : null,
  };
}

/** A market with what only its page needs: the resolved state, its price history and its public swaps. */
export type MarketDetailView = MarketDetail & {
  resolved: boolean;
  winningSide: 0 | 1 | 2;
};

/** Rebuilds the UI Market from a summary (the detail's own fields are the summary's). */
export const viewAsMarket = (v: MarketDetailView): import('./types').Market => summaryToMarket({
  address: v.address,
  market_id: v.marketId,
  name: v.name,
  authority: v.authority,
  yes_mint: v.yesMint,
  no_mint: v.noMint,
  vault: '',
  start_ts: v.startTs,
  end_ts: v.endTs,
  status: v.resolved ? 'resolved' : v.endTs * 1000 < Date.now() ? 'expired' : 'live',
  resolved: v.resolved,
  winning_side: v.winningSide,
  price_yes: v.price,
  price_no: 1 - v.price,
  liquidity: String(v.liquidity),
  pool_value: v.liquidity,
  seconds_left: Math.max(0, v.endTs - Math.floor(Date.now() / 1000)),
  tradable: v.tradable !== false,
  registered: v.registered,
  curated: v.curated,
  listed: v.listed === true,
  buy_cap: v.maxBuy !== undefined ? String(v.maxBuy) : null,
});

/** The full market record (price history and public swaps) as the UI's MarketDetail. */
export async function getMarketDetail(address: string): Promise<MarketDetailView> {
  return detailToMarket(await marketDetail(address));
}

/** The API's market detail as the UI's MarketDetailView. */
export function detailToMarket(d: ApiMarketDetail): MarketDetailView {
  const base = summaryToMarket(d.market);
  const resolved = d.market.resolved;
  const winningSide: 0 | 1 | 2 = d.market.winning_side === 1 ? 1 : d.market.winning_side === 2 ? 2 : 0;
  return {
    ...base,
    resolved,
    winningSide,
    history: d.history.map((p) => ({ t: p.ts, price: p.price_yes })),
    trades: d.swaps.map((s) => {
      const dir = s.direction.toLowerCase().replace(/[^a-z]/g, '');
      const buy = dir.startsWith('usdc');
      const side: 'yes' | 'no' = (buy ? dir.endsWith('no') : dir.startsWith('no')) ? 'no' : 'yes';
      return {
        signature: s.signature,
        t: s.ts ?? 0,
        side,
        direction: buy ? 'buy' : 'sell',
        usdc: Number(buy ? s.amount_in : s.amount_out),
        shares: Number(buy ? s.amount_out : s.amount_in),
        trader: s.trader,
        signer: s.trader,
        veiled: false,
      };
    }),
  };
}

/** The pm-AMM summary as the UI's Market (store.ts). */
export function summaryToMarket(m: ApiMarket): import('./types').Market {
  const nowSec = Math.floor(Date.now() / 1000);
  const pool = poolFrom(m.price_yes, m.pool_value, m.end_ts, nowSec);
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
    ...(m.liquidity != null ? { vaultLiquidity: Number(m.liquidity) } : {}),
    ...(m.buy_cap != null ? { maxBuy: Number(m.buy_cap) } : {}),
    pool,
  };
}

export { aleoId, nearId } from './ids';
