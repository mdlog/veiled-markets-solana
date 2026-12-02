// Venue market wire views (packages/sdk/src/api/types.ts, I-4): live Market accounts joined with the posted metadata
// (by hash; none = "unlisted"), the indexed trades and resolution events; turbo rounds (live account and index) and
// feeds. Round views are per-side aggregates only: no signature, amount or note of a single bet or claim.
import { PublicKey } from '@solana/web3.js';
import type {
  IndexedRound, IndexedVenueState, VenueChangeRow, VenueMetadataRow, VenuePriceRow, VenueTradeRow,
} from '../db/repository.js';
import type {
  TurboFeed, TurboPrice, TurboRound, VenueMarketChange, VenueMarketDetailResponse, VenueMarketSummary, VenueMetadata, VenuePricePoint,
  VenueQuoteResponse, VenueResolution, VenueStatus, VenueTrade,
} from '../sdk.js';
import { badRequest } from '../util/errors.js';
import { isPubkey, unhex } from '../util/bytes.js';
import {
  CANCEL_REASON_NAMES, RESOLVED_BY_NAMES, ROUND_STATUS_NAMES, TURBO, TURBO_SIDE_NAMES, VENUE_PAUSE, VENUE_STATUS, VENUE_STATUS_NAMES,
  type TurboFeedAccount, type TurboRoundAccount, type VenueConfigInfo, type VenueMarket, type VenueProgram,
} from './program.js';
import { scaledPrice, type PythPrice } from './pyth.js';
import type { PriceRead } from './state.js';
import { pricesOf, withSlippage, type VenueQuote } from './quote.js';

const s = (v: bigint) => v.toString();
const first = (r: readonly bigint[], n: number) => r.slice(0, n).map(s);

export const statusName = (code: number): VenueStatus => VENUE_STATUS_NAMES[code] ?? 'closed';
export const VENUE_STATUS_FILTERS = new Set<string>(Object.values(VENUE_STATUS_NAMES));

/** The stored canonical JSON back as a document (null when no metadata was posted for the market's hash). */
export function metadataDoc(row: VenueMetadataRow | null | undefined): VenueMetadata | null {
  return row ? (JSON.parse(row.body) as VenueMetadata) : null;
}

/** `Market.resolution_flags` bits (constants.rs FLAG_*). */
const FLAG_EARLY_CLOSE = 2;
const FLAG_EARLY_CLOSE_OFF = 8;
const FLAG_VOTE_TIE = 16;

/**
 * The resolution state of a live market. `cfg` gives the committee deadline (escalated_at + disputed_timeout, the
 * program's rule); `idx` the cancel reason, which the account does not keep.
 */
export function venueResolution(m: VenueMarket, cfg: VenueConfigInfo | null, idx: IndexedVenueState | null | undefined, now: number): VenueResolution {
  const pos = (x: number) => (x > 0 ? x : null);
  return {
    status: statusName(m.status),
    trading_ended: m.status !== VENUE_STATUS.ACTIVE || now >= m.closeTs,
    closed_early: (m.resolutionFlags & FLAG_EARLY_CLOSE) !== 0,
    early_close_allowed: (m.resolutionFlags & FLAG_EARLY_CLOSE_OFF) === 0 && m.status === VENUE_STATUS.ACTIVE,
    close_ts: m.closeTs,
    resolution_deadline: m.resolutionDeadline,
    voting_deadline: m.totalVoters > 0 ? pos(m.votingDeadline) : null,
    dispute_deadline: m.totalVoters > 0 ? pos(m.disputeDeadline) : null,
    tallies: first(m.bonds, m.n),
    total_voters: m.totalVoters,
    total_bonded: s(m.totalBonded),
    voted_outcome: m.tallyFinalized && m.votedOutcome >= 1 ? m.votedOutcome : null,
    tie: (m.resolutionFlags & FLAG_VOTE_TIE) !== 0,
    dispute: m.disputer
      ? { disputer: m.disputer, proposed_outcome: m.disputeOutcome, bond: s(m.disputeBond), disputed_at: m.disputedAt }
      : null,
    escalated_at: m.escalationTier !== 0 ? m.escalatedAt : null,
    // The live account decides whether the market is with the committee; the config (else the indexed Escalated
    // event) gives the deadline.
    committee_deadline: m.escalationTier === 0 ? null : cfg ? m.escalatedAt + cfg.disputedTimeout : (idx?.committeeDeadline ?? null),
    committee_outcome: m.committeeOutcome >= 1 ? m.committeeOutcome : null,
    resolved_by: m.status === VENUE_STATUS.RESOLVED ? (RESOLVED_BY_NAMES[m.resolvedBy] ?? null) : null,
    cancel_reason: m.status === VENUE_STATUS.CANCELLED && idx?.cancelReason ? (CANCEL_REASON_NAMES[idx.cancelReason] ?? null) : null,
  };
}

export function venueSummary(
  m: VenueMarket,
  meta: VenueMetadataRow | null | undefined,
  volume: string | undefined,
  res?: { cfg: VenueConfigInfo | null; idx: IndexedVenueState | null | undefined; now: number },
): VenueMarketSummary {
  return {
    market: m.address,
    market_id: s(m.id),
    n: m.n,
    status: statusName(m.status),
    winner: m.status === VENUE_STATUS.RESOLVED && m.winner >= 1 ? m.winner : null,
    listed: !!meta,
    metadata_hash: m.metadataHash,
    metadata: metadataDoc(meta),
    prices: pricesOf(m),
    reserves: first(m.reserves, m.n),
    total_lp: s(m.totalLp),
    collateral: s(m.marketCredits),
    close_ts: m.closeTs,
    resolution_deadline: m.resolutionDeadline,
    created_at: m.createdAt,
    resolved_at: m.resolvedAt > 0 ? m.resolvedAt : null,
    trades: s(m.trades),
    volume: volume ?? '0',
    ...(res ? { resolution: venueResolution(m, res.cfg, res.idx, res.now) } : {}),
  };
}

/** True when `q` (lower case) appears in the market's question, description or outcome labels. */
export function metadataMatches(doc: VenueMetadata | null, q: string): boolean {
  if (!doc) return false;
  return [doc.question, doc.description, ...doc.outcomeLabels].some((t) => t.toLowerCase().includes(q));
}

export function venueTrade(t: VenueTradeRow): VenueTrade {
  return {
    signature: t.signature,
    outcome: t.outcome,
    direction: t.direction === 2 ? 'sell' : 'buy',
    usdc: t.usdc,
    shares: t.shares,
    fees: { protocol: t.feeProtocol, creator: t.feeCreator, lp: t.feeLp },
    reserves_after: t.reserves,
    slot: t.slot,
    block_time: t.blockTime,
  };
}

/** Status ACTIVE and before close_ts less the relayer's margin: what the relayer accepts for buy, sell and LP add. */
export const tradingOpen = (m: VenueMarket, now: number, marginSec: number): boolean => m.status === VENUE_STATUS.ACTIVE && now < m.closeTs - marginSec;

export function venueDetail(
  m: VenueMarket,
  cfg: VenueConfigInfo | null,
  meta: VenueMetadataRow | null,
  trades: VenueTradeRow[],
  volume: string | undefined,
  o: { now: number; marginSec: number; idx?: IndexedVenueState | null },
): VenueMarketDetailResponse {
  const open = tradingOpen(m, o.now, o.marginSec);
  const liquidity = m.reserves.reduce((a, b) => a + b, 0n);
  return {
    ...venueSummary(m, meta, volume, { cfg, idx: o.idx, now: o.now }),
    outcome_collateral: first(m.outcomeCollateral, m.n),
    outcome_shares: first(m.outcomeShares, m.n),
    trader_collateral: s(m.traderCollateral),
    fees: { protocol: s(m.protocolFees), creator: s(m.creatorFees), lp: s(m.lpFees) },
    refunds_owed: s(m.refundsOwed),
    voting_deadline: m.votingDeadline > 0 ? m.votingDeadline : null,
    dispute_deadline: m.disputeDeadline > 0 ? m.disputeDeadline : null,
    trading_open: open,
    max_buy: open && cfg ? s((BigInt(cfg.maxBuyBps) * liquidity) / 10_000n) : null,
    venue: cfg
      ? {
          protocol_fee_bps: cfg.protocolFeeBps,
          creator_fee_bps: cfg.creatorFeeBps,
          lp_fee_bps: cfg.lpFeeBps,
          min_trade: s(cfg.minTrade),
          min_liquidity: s(cfg.minLiquidity),
          max_buy_bps: cfg.maxBuyBps,
          paused: {
            trading: (cfg.paused & VENUE_PAUSE.TRADING) !== 0,
            create: (cfg.paused & VENUE_PAUSE.CREATE) !== 0,
            lp_add: (cfg.paused & VENUE_PAUSE.LP_ADD) !== 0,
            turbo: (cfg.paused & VENUE_PAUSE.TURBO) !== 0,
          },
          winner_claim_priority: cfg.winnerClaimPriority,
        }
      : null,
    recent_trades: trades.map(venueTrade),
  };
}

export function venueQuoteView(market: string, q: VenueQuote, slippageBps: number): VenueQuoteResponse {
  const minOutput =
    q.action === 'redeem' || q.action === 'refund' ? 0n : q.action === 'sell' ? withSlippage(q.gross ?? 0n, slippageBps) : withSlippage(q.out, slippageBps);
  return {
    market,
    action: q.action,
    outcome: q.outcome,
    amount_in: s(q.amountIn),
    out: s(q.out),
    gross: q.gross === null ? null : s(q.gross),
    min_output: s(minOutput),
    slippage_bps: slippageBps,
    fees: { protocol: s(q.fees.protocol), creator: s(q.fees.creator), lp: s(q.fees.lp) },
    prices_before: q.pricesBefore.map((b) => b / 10_000),
    prices_after: q.pricesAfter.map((b) => b / 10_000),
    avg_price: q.avgPrice,
  };
}

export function venueChange(c: VenueChangeRow): VenueMarketChange {
  return {
    event: c.event, outcome: c.outcome, code: c.code, actor: c.actor, at_ts: c.atTs, deadline: c.deadline, signature: c.signature, slot: c.slot,
    block_time: c.blockTime,
  };
}

export function venuePricePoint(p: VenuePriceRow): VenuePricePoint {
  return { ts: p.blockTime, slot: p.slot, prices: p.pricesBps.map((b) => b / 10_000), source: p.source };
}

// ---- turbo ----

export const ROUND_STATUS_FILTERS: Record<string, number> = { active: TURBO.ACTIVE, resolved: TURBO.RESOLVED, cancelled: TURBO.CANCELLED };

const price = (p: bigint | string, conf: bigint | string, expo: number, publishTime: number): TurboPrice => ({
  price: p.toString(),
  conf: conf.toString(),
  expo,
  value: scaledPrice(BigInt(p), expo),
  publish_time: publishTime,
});

const ratio = (pool: bigint, winning: bigint): number | null => (winning > 0n ? Number((pool * 1_000_000n) / winning) / 1_000_000 : null);

/**
 * A round from its live account (`live`) and/or its indexed row (`idx`): at least one is given. The live account is
 * authoritative while it exists; once closed, the index keeps the settlement, pools, bet counts and the final pot.
 */
export function turboRoundView(live: TurboRoundAccount | null, idx: IndexedRound | null, now: number, marginSec: number): TurboRound {
  if (live) {
    const settled = live.status === TURBO.RESOLVED || live.status === TURBO.CANCELLED;
    return {
      round: live.address,
      round_id: live.roundId,
      asset_id: s(live.assetId),
      symbol: live.symbol,
      price_account: live.priceAccount,
      feed_id: live.feedId,
      status: ROUND_STATUS_NAMES[live.status] ?? 'active',
      winner: live.status === TURBO.RESOLVED ? (TURBO_SIDE_NAMES[live.winner] ?? null) : null,
      open_ts: live.openTs,
      close_ts: live.closeTs,
      betting_deadline: live.bettingDeadline,
      close_window: live.closeWindow,
      betting_open: live.status === TURBO.ACTIVE && now < live.bettingDeadline - marginSec,
      open_price: price(live.baselinePrice, live.baselineConf, live.expo, live.baselinePublishTime),
      close_price: settled && live.closePublishTime > 0 ? price(live.closePrice, live.closeConf, live.expo, live.closePublishTime) : null,
      pools: { up: s(live.poolUp), down: s(live.poolDown) },
      bets: { up: live.betsUp, down: live.betsDown },
      fee_pot: s(live.feePot),
      payout_ratio: live.status === TURBO.RESOLVED ? ratio(live.payoutPool, live.winningStake) : null,
      claimed: { up: s(live.claimedUp), down: s(live.claimedDown) },
      paid_out: s(live.paidOut),
      closed: false,
      live: true,
    };
  }
  const r = idx!;
  const up = BigInt(r.poolUp);
  const down = BigInt(r.poolDown);
  return {
    round: r.round,
    round_id: r.roundId,
    asset_id: r.assetId,
    symbol: r.symbol,
    price_account: r.priceAccount,
    feed_id: r.feedId,
    status: ROUND_STATUS_NAMES[r.status] ?? 'active',
    winner: r.status === TURBO.RESOLVED && r.winner ? (TURBO_SIDE_NAMES[r.winner] ?? null) : null,
    open_ts: r.openTs,
    close_ts: r.closeTs,
    betting_deadline: r.bettingDeadline,
    close_window: r.closeWindow,
    // Not read from chain now: never shown open (the relayer reads the account before any bet).
    betting_open: false,
    open_price: price(r.openPrice, r.openConf, r.expo, r.openPublishTime),
    close_price: r.closePrice !== null && r.closeConf !== null && r.closePublishTime !== null ? price(r.closePrice, r.closeConf, r.expo, r.closePublishTime) : null,
    pools: { up: r.poolUp, down: r.poolDown },
    bets: { up: r.betsUp, down: r.betsDown },
    fee_pot: r.feePot,
    // The settlement snapshots payout_pool = up + down and the winning side's pool (turbo settle).
    payout_ratio: r.status === TURBO.RESOLVED && r.winner ? ratio(up + down, r.winner === TURBO.UP ? up : down) : null,
    claimed: null,
    paid_out: null,
    closed: r.closed,
    live: false,
  };
}

export function turboFeedView(f: TurboFeedAccount, p: PriceRead, now: number): TurboFeed {
  const pr = (x: PythPrice) => ({
    ...price(x.price, x.conf, x.expo, x.publishTime),
    age_sec: Math.max(0, now - x.publishTime),
    verification: x.verification,
  });
  return {
    feed: f.address,
    symbol: f.symbol,
    price_account: f.priceAccount,
    feed_id: f.feedId,
    duration: f.duration,
    close_window: f.closeWindow,
    enabled: f.enabled,
    price: p.ok ? pr(p.price) : null,
    price_error: p.ok ? null : p.reason,
  };
}

/** A round reference in a path: its PDA (base58) or its 64-hex round id. */
export function roundRef(v: unknown, program: VenueProgram): PublicKey {
  if (typeof v === 'string' && /^[0-9a-f]{64}$/i.test(v)) return program.roundPda(unhex(v.toLowerCase()));
  if (!isPubkey(v)) throw badRequest('bad_input', 'id must be a TurboRound address (base58) or its 64-hex round id');
  return new PublicKey(v);
}

const U63_MAX = (1n << 63n) - 1n;

/** A market reference in a path or query: its PDA (base58) or its decimal market id (≤ 2^63 − 1). */
export function marketRef(v: unknown, program: VenueProgram, field = 'market'): PublicKey {
  if (typeof v === 'string' && /^\d{1,19}$/.test(v)) {
    const id = BigInt(v);
    if (id > U63_MAX) throw badRequest('bad_input', `${field}: a market id is at most 2^63 − 1`);
    return program.marketPda(id);
  }
  if (!isPubkey(v)) throw badRequest('bad_input', `${field} must be a venue Market address (base58) or a decimal market id`);
  return new PublicKey(v);
}
