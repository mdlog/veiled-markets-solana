// Venue market wire views (packages/sdk/src/api/types.ts, I-4): live Market accounts joined with the posted metadata
// (by hash; none = "unlisted"), the indexed trades and resolution events; turbo rounds (live account and index) and
// feeds; crowd-seeded launches (live Launch accounts and their metadata). Round views are per-side aggregates only: no signature, amount or note of a single bet or claim.
import { PublicKey } from '@solana/web3.js';
import type {
  IndexedRound, IndexedVenueState, VenueActivityRow, VenueChangeRow, VenueMetadataRow, VenuePriceRow, VenueTradeRow, VoterBondClaimRow,
  VoterCommitteeVoteRow, VoterDisputeRow, VoterVoteRow,
} from '../db/repository.js';
import {
  launchMath,
  parlayMath,
  venueMath,
  type ParlayLeg, type ParlayPoolResponse, type ParlayTicketResponse, type TurboFeed, type TurboPrice, type TurboRound, type VenueMarketChange,
  type VenueMarketDetailResponse, type VenueMarketStandards, type VenueMarketSummary, type VenueMetadata, type VenuePricePoint, type VenueQuoteResponse,
  type VenueResolution, type VenueActivity, type VenueBondState, type VenueSettings, type VenueStatus, type VenueTrade, type VenueRecentTrade, type VenueVoterMarket, type VenueVoterResponse,
  type VenueLaunch, type VenueLaunchBlock, type VenueLaunchStatus,
} from '../sdk.js';
import { badRequest } from '../util/errors.js';
import { hex, isPubkey, unhex } from '../util/bytes.js';
import {
  CANCEL_REASON_NAMES, CREATE_CLOSE_MAX_DELAY, CREATE_CLOSE_MIN_DELAY, CREATE_RESOLUTION_MAX_DELAY, LEG_STATE_NAMES, PARLAY, PARLAY_STATUS_NAMES, RESOLVED_BY_NAMES, ROUND_STATUS_NAMES, TURBO, TURBO_SIDE_NAMES, VENUE_PAUSE,
  VENUE_STATUS, VENUE_STATUS_NAMES, type CommitteeAccount, type ParlayGlobalsAccount, type ParlayTicketAccount, type TurboFeedAccount,
  type TurboRoundAccount, type VenueConfigInfo, type VenueMarket, type VenueProgram,
} from './program.js';
import { legCapBps, legExposureRoom, legMaxPayout, outcomeOdds, PARLAY_ERRORS, pricingReserves, type ClaimCheck } from './parlay.js';
import { oracleOf, type OraclePrice, type PriceRead } from './oracle.js';
import { scaledPrice } from './pyth.js';
import type { VenueLaunchAccount } from './state.js';
import type { LivePrice } from './hermes.js';
import { advanceMarket } from './advance.js';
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
    // The bond bookkeeping as stored: what a bond claim pays from (advance.rs), so a client previews claims exactly.
    bond_pool: s(m.bondPool),
    resolver_reward: s(m.resolverReward),
    win_claimed: s(m.winClaimed),
    dispute_claimed: m.disputeClaimed,
  };
}

/** The phases a venue market goes through (SDK `VenuePhase`). */
export const VENUE_PHASES = ['trading', 'closed', 'voting', 'dispute_window', 'disputed', 'committee', 'resolved', 'cancelled'] as const;
export type VenuePhaseName = (typeof VENUE_PHASES)[number];

/**
 * Where a market is now: its stored status moved with the clock by the program's own state machine (`advance`, as the
 * next vote, dispute, claim or crank would move it), then named. Without VenueConfig the stored status is named as is.
 */
export function venuePhase(m: VenueMarket, cfg: PhaseConfig | null, now: number): VenuePhaseName {
  return venueNow(m, cfg, now).phase;
}

type PhaseConfig = Pick<VenueConfigInfo, 'minVoters' | 'disputeWindow' | 'disputedTimeout'>;

/** The status, winner and phase the clock has moved `m` to (what the program's next call on it would see). */
export function venueNow(m: VenueMarket, cfg: PhaseConfig | null, now: number): { status: number; winner: number; phase: VenuePhaseName } {
  let status = m.status;
  let winner = m.winner;
  let tier = m.escalationTier;
  if (cfg) {
    const a = advanceMarket(m, cfg, now);
    // A count the program would refuse (BadOutcome) fails the whole call: the stored state stands.
    if (!a.error) {
      status = a.status;
      winner = a.winner;
      tier = a.tier;
    }
  }
  return { status, winner, phase: phaseOf(status, tier, m.closeTs, now) };
}

function phaseOf(status: number, tier: number, closeTs: number, now: number): VenuePhaseName {
  switch (status) {
    case VENUE_STATUS.ACTIVE:
      return now < closeTs ? 'trading' : 'closed';
    case VENUE_STATUS.CLOSED:
      return 'closed';
    case VENUE_STATUS.PENDING_RESOLUTION:
      return 'voting';
    case VENUE_STATUS.PENDING_FINALIZATION:
      return 'dispute_window';
    case VENUE_STATUS.DISPUTED:
      return tier !== 0 ? 'committee' : 'disputed';
    case VENUE_STATUS.RESOLVED:
      return 'resolved';
    default:
      return 'cancelled';
  }
}

/** One row of GET /v1/venue/markets/:id/trades. */
export function venueActivityView(r: VenueActivityRow): VenueActivity {
  return {
    kind: r.kind,
    outcome: r.outcome,
    usdc: r.usdc,
    shares: r.shares,
    lp: r.lp,
    total_lp: r.totalLp,
    fees: r.fees,
    reserves_after: r.reserves,
    signature: r.signature,
    slot: r.slot,
    block_time: r.blockTime,
  };
}

/** One row of GET /v1/venue/activity. */
export function venueRecentTradeView(r: VenueTradeRow & { marketId: string | null }): VenueRecentTrade {
  return {
    market: r.market,
    market_id: r.marketId,
    kind: r.direction === 2 ? 'sell' : 'buy',
    outcome: r.outcome,
    usdc: r.usdc,
    shares: r.shares,
    signature: r.signature,
    slot: r.slot,
    block_time: r.blockTime,
  };
}

/** The `before` cursor of the trades route: `slot` or `slot:signature:ord` (a previous page's `next`). */
export function parseActivityCursor(v: string | undefined): { slot: number; signature?: string; ord?: number } | undefined {
  if (v === undefined || v === '') return undefined;
  const m = /^(\d{1,16})(?::([1-9A-HJ-NP-Za-km-z]{32,100}):(\d{1,6}))?$/.exec(v);
  if (!m) throw badRequest('bad_input', 'before must be a slot or a previous page\'s next (slot:signature:ord)');
  const slot = Number(m[1]);
  if (!Number.isSafeInteger(slot)) throw badRequest('bad_input', 'before: slot out of range');
  return m[2] === undefined ? { slot } : { slot, signature: m[2], ord: Number(m[3]) };
}

/** The `venue` block of /v1/config. */
export function venueSettingsView(
  cfg: VenueConfigInfo,
  committee: CommitteeAccount | null,
  globals: ParlayGlobalsAccount | null,
  turboFeeds: number,
): VenueSettings {
  return {
    fees: { protocol_bps: cfg.protocolFeeBps, creator_bps: cfg.creatorFeeBps, lp_bps: cfg.lpFeeBps },
    min_trade: s(cfg.minTrade),
    min_liquidity: s(cfg.minLiquidity),
    creation_fee: s(cfg.creationFee),
    max_buy_bps: cfg.maxBuyBps,
    close_time: {
      min_delay_sec: CREATE_CLOSE_MIN_DELAY,
      max_delay_sec: CREATE_CLOSE_MAX_DELAY,
      min_resolution_delay_sec: 2 * cfg.voteWindow + cfg.disputeWindow,
      max_resolution_delay_sec: CREATE_RESOLUTION_MAX_DELAY,
    },
    resolution: {
      vote_bond: s(cfg.voteBond),
      bond_floor_bps: cfg.bondFloorBps,
      dispute_bond_multiplier: cfg.disputeBondMultiplier,
      vote_window_sec: cfg.voteWindow,
      dispute_window_sec: cfg.disputeWindow,
      committee_window_sec: cfg.disputedTimeout,
      min_voters: cfg.minVoters,
      resolver_reward_bps: cfg.resolverRewardBps,
      winner_claim_priority_sec: cfg.winnerClaimPriority,
    },
    committee: committee ? { size: committee.members.length, quorum: committee.quorum, members: committee.members } : null,
    paused: {
      bits: cfg.paused,
      trading: (cfg.paused & VENUE_PAUSE.TRADING) !== 0,
      create: (cfg.paused & VENUE_PAUSE.CREATE) !== 0,
      lp_add: (cfg.paused & VENUE_PAUSE.LP_ADD) !== 0,
      turbo: (cfg.paused & VENUE_PAUSE.TURBO) !== 0,
      parlay: (cfg.paused & VENUE_PAUSE.PARLAY) !== 0,
    },
    parlay: globals
      ? {
          enabled: globals.enabled,
          min_stake: s(globals.minStake),
          max_payout: s(globals.maxPayout),
          fee_bps: globals.feeBps,
          default_leg_cap_bps: globals.defaultLegCapBps,
          max_combined_odds_bps: s(globals.maxCombinedOddsBps),
          min_legs: PARLAY.MIN_LEGS,
          max_legs: PARLAY.MAX_LEGS,
          leg_margin_bps: globals.legMarginBps,
          leg_exposure_cap_bps: globals.legExposureCapBps,
        }
      : null,
    turbo_feeds: turboFeeds,
  };
}

/**
 * GET /v1/venue/votes?voter=: a wallet's votes, disputes and committee votes (all public: each is signed by that
 * wallet), each with its market's phase and winner now and what its bond can do now.
 * - vote: slashed when the market resolved to another outcome; else claimed once the Vote PDA is closed (or a claim
 *   is indexed); else claimable once final; else locked.
 * - dispute: slashed when it resolved to another outcome than the one disputed for; claimed once `dispute_claimed`
 *   (or a claim is indexed); claimable once final; else locked.
 */
export function voterView(
  voter: string,
  rows: { votes: VoterVoteRow[]; disputes: VoterDisputeRow[]; committee: VoterCommitteeVoteRow[]; claims: VoterBondClaimRow[] },
  chain: { markets: Map<string, VenueMarket | null>; votePdaOpen: Map<string, boolean | null> },
  cfg: VenueConfigInfo | null,
  now: number,
): VenueVoterResponse {
  const claimOf = (market: string, kind: number) => rows.claims.find((c) => c.market === market && c.kind === kind) ?? null;
  const marketOf = (market: string): { head: VenueVoterMarket; m: VenueMarket | null; status: number | null; winner: number | null } => {
    const m = chain.markets.get(market) ?? null;
    if (!m) return { head: { market, market_id: null, phase: null, winner: null }, m: null, status: null, winner: null };
    const at = venueNow(m, cfg, now);
    const winner = at.status === VENUE_STATUS.RESOLVED ? at.winner : null;
    return { head: { market, market_id: s(m.id), phase: at.phase, winner }, m, status: at.status, winner };
  };
  const final = (status: number | null) => status === VENUE_STATUS.RESOLVED || status === VENUE_STATUS.CANCELLED;
  return {
    voter,
    votes: rows.votes.map((v) => {
      const k = marketOf(v.market);
      const c = claimOf(v.market, 1);
      const open = chain.votePdaOpen.get(v.market) ?? null;
      let state: VenueBondState;
      if (!k.m) state = 'unknown';
      else if (k.status === VENUE_STATUS.RESOLVED && k.winner !== v.outcome) state = 'slashed';
      else if (c || open === false) state = 'claimed';
      else if (final(k.status)) state = 'claimable';
      else state = 'locked';
      return {
        ...k.head,
        outcome: v.outcome,
        bond: v.bond,
        first: v.first,
        evidence: v.evidence,
        claim: { state, paid: c?.paid ?? null, signature: c?.signature ?? null },
        signature: v.signature,
        slot: v.slot,
        block_time: v.blockTime,
      };
    }),
    disputes: rows.disputes.map((d) => {
      const k = marketOf(d.market);
      const c = claimOf(d.market, 2);
      let state: VenueBondState;
      if (!k.m) state = 'unknown';
      else if (k.status === VENUE_STATUS.RESOLVED && k.winner !== d.proposedOutcome) state = 'slashed';
      else if (c || (k.m.disputer === voter && k.m.disputeClaimed)) state = 'claimed';
      else if (final(k.status)) state = 'claimable';
      else state = 'locked';
      return {
        ...k.head,
        original_outcome: d.originalOutcome,
        proposed_outcome: d.proposedOutcome,
        bond: d.bond,
        disputed_at: d.disputedAt,
        claim: { state, paid: c?.paid ?? null, signature: c?.signature ?? null },
        signature: d.signature,
        slot: d.slot,
        block_time: d.blockTime,
      };
    }),
    committee_votes: rows.committee.map((c) => ({
      ...marketOf(c.market).head,
      outcome: c.outcome,
      signature: c.signature,
      slot: c.slot,
      block_time: c.blockTime,
    })),
    read_at: now,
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
    ...(res ? { resolution: venueResolution(m, res.cfg, res.idx, res.now), phase: venuePhase(m, res.cfg, res.now) } : {}),
    standards: venueStandards(meta),
  };
}

/** The market standards check of a market's stored text (docs/solana/MARKET-STANDARDS.md): passed or never checked. */
export function venueStandards(meta: VenueMetadataRow | null | undefined): VenueMarketStandards {
  const at = meta?.standardsCheckedAt ?? null;
  return { status: at === null ? 'unchecked' : 'passed', checked_at: at };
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
    founder_lp: s(m.founderLp),
    creator_paid: s(m.creatorPaid),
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
      oracle: oracleOf(live.feedId, live.priceAccount),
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
    oracle: oracleOf(r.feedId, r.priceAccount),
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

/**
 * A feed with its on-chain price (`p`, read by the account's owner) and, for a Pyth feed, its Hermes price (`live`;
 * a Chainlink feed never has one: Hermes streams Pyth feed ids only).
 */
export function turboFeedView(f: TurboFeedAccount, p: PriceRead, now: number, live: LivePrice | null = null): TurboFeed {
  const oracle = oracleOf(f.feedId, f.priceAccount);
  const pr = (x: OraclePrice) => ({
    ...price(x.price, x.conf, x.expo, x.publishTime),
    age_sec: Math.max(0, now - x.publishTime),
    verification: x.verification,
  });
  return {
    feed: f.address,
    symbol: f.symbol,
    price_account: f.priceAccount,
    feed_id: f.feedId,
    oracle,
    duration: f.duration,
    close_window: f.closeWindow,
    enabled: f.enabled,
    price: p.ok ? pr(p.price) : null,
    price_error: p.ok ? null : p.reason,
    live: live && oracle === 'pyth'
      ? { ...price(live.price, live.conf, live.expo, live.publishTime), age_sec: Math.max(0, now - live.publishTime), source: 'pyth_hermes' }
      : null,
  };
}

// ---- crowd-seeded launches (LAUNCH-DESIGN §5) ----

export const LAUNCH_STATUS_FILTERS: readonly VenueLaunchStatus[] = ['funding', 'graduated', 'expired', 'cancelled'];

/**
 * A launch is listed when its text is stored here, passed the market standards where they are enforced, is a Yes/No
 * question (the market it opens has two outcomes), and its market id is not hidden.
 */
export function launchListed(meta: VenueMetadataRow | null | undefined, o: { enforce: boolean; hidden: boolean }): boolean {
  const doc = metadataDoc(meta);
  if (!doc || o.hidden) return false;
  if (o.enforce && meta!.standardsCheckedAt === null) return false;
  return doc.outcomeLabels.length === 2;
}

/**
 * One launch as the API shows it: the live account, its metadata, and whether `graduate_launch` would pass now
 * (`marketExists`: the Market PDA already holds an account, so the graduation fails; null = not checked).
 */
export function launchView(
  l: VenueLaunchAccount,
  meta: VenueMetadataRow | null | undefined,
  o: { now: number; paused: number; marketPda: PublicKey; marketExists: boolean | null; enforce: boolean; hidden: boolean },
): VenueLaunch {
  const [yes, no] = l.pledged;
  const total = yes + no;
  const status = launchMath.launchState(l, o.now);
  const g = launchMath.canGraduate(l, { paused: o.paused }, o.now);
  let reason: VenueLaunchBlock | null = g.ok ? null : g.reason;
  if (g.ok && o.marketExists) reason = 'market_exists';
  const market = o.marketPda.toBase58();
  return {
    address: l.address,
    market_id: l.marketId.toString(),
    market,
    status,
    listed: launchListed(meta, { enforce: o.enforce, hidden: o.hidden }),
    metadata_hash: hex(l.metadataHash),
    metadata: metadataDoc(meta),
    standards: venueStandards(meta),
    pledged_yes: s(yes),
    pledged_no: s(no),
    pledged: s(total),
    threshold: s(l.threshold),
    progress_bps: launchMath.progressBps(total, l.threshold),
    open_yes_bps: launchMath.openYesBps(yes, no),
    pledge_count: l.pledgeCount,
    close_ts: Number(l.closeTs),
    resolution_deadline: Number(l.resolutionDeadline),
    funding_deadline: Number(l.fundingDeadline),
    created_at: Number(l.createdAt),
    graduated_at: l.graduatedAt === 0n ? null : Number(l.graduatedAt),
    launch_fee: s(l.launchFee),
    proposer: l.proposer.toBase58(),
    can_graduate: reason === null,
    graduate_reason: reason,
    graduate_needed: !g.ok && g.needed !== undefined ? s(g.needed) : null,
    graduate_side: !g.ok && g.side !== undefined ? g.side : null,
    market_url: status === 'graduated' ? `/v1/venue/markets/${market}` : null,
  };
}

/** A launch reference in a path: its PDA (base58) or its decimal market id (≤ 2^63 − 1). */
export function launchRef(v: unknown, program: VenueProgram): PublicKey {
  if (typeof v === 'string' && /^\d{1,19}$/.test(v)) {
    const id = BigInt(v);
    if (id > U63_MAX) throw badRequest('bad_input', 'id: a market id is at most 2^63 − 1');
    return program.launchPda(id);
  }
  if (!isPubkey(v)) throw badRequest('bad_input', 'id must be a Launch address (base58) or its decimal market id');
  return new PublicKey(v);
}

/**
 * The opening point of a market that graduated from a launch: the indexer writes a market's creation at even reserves
 * (MKT_CREATE's), but a launch opens at its pledged odds, `[N′, Y′]` from the pledges frozen at graduation.
 */
export function launchOpeningPrices(l: Pick<VenueLaunchAccount, 'pledged'>): number[] {
  const g = launchMath.graduation(l.pledged[0], l.pledged[1]);
  return venueMath.pricesBps(g.market.reserves, 2).map(Number);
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

// ---- parlays (actions 14–15) ----

/** A ticket reference in a path: its PDA (base58) or its 64-hex ticket id. */
export function ticketRef(v: unknown, program: VenueProgram): PublicKey {
  if (typeof v === 'string' && /^[0-9a-f]{64}$/i.test(v)) return program.ticketPda(unhex(v.toLowerCase()));
  if (!isPubkey(v)) throw badRequest('bad_input', 'address must be a Ticket address (base58) or its 64-hex ticket id');
  return new PublicKey(v);
}

const U64_MAX = (1n << 64n) - 1n;
/** Slips longer than this are refused as input; 1 and 5–8 legs are answered with the program's ParlayLegCount. */
const MAX_SLIP_INPUT = 8;

/** `legs=<market_id>:<outcome>,…` (slip order): ids are u64 decimals, outcomes 1–4 (what `recipient` can carry). */
export function parseSlip(v: unknown): { marketId: bigint; outcome: number }[] {
  if (typeof v !== 'string' || v === '') throw badRequest('bad_input', 'legs must be `market_id:outcome` pairs separated by commas');
  const parts = v.split(',');
  if (parts.length > MAX_SLIP_INPUT) throw badRequest('bad_input', `legs: at most ${MAX_SLIP_INPUT} pairs`);
  return parts.map((p, i) => {
    const m = /^(\d{1,20}):([1-4])$/.exec(p.trim());
    if (!m) throw badRequest('bad_input', `legs[${i}] must be market_id:outcome with an outcome of 1 to 4`);
    const marketId = BigInt(m[1]!);
    if (marketId > U64_MAX) throw badRequest('bad_input', `legs[${i}]: the market id is not a u64`);
    return { marketId, outcome: Number(m[2]) };
  });
}

/** `ceil(exposure × 1.1)` (state.rs `reserved_for_exposure`). */
export const reservedForExposure = (exposure: bigint): bigint => (exposure * PARLAY.SAFETY_BPS + PARLAY.ODDS_PRECISION - 1n) / PARLAY.ODDS_PRECISION;

export function parlayPoolView(g: ParlayGlobalsAccount, cfg: VenueConfigInfo | null, slot: number, now: number): ParlayPoolResponse {
  const reserved = reservedForExposure(g.exposure);
  return {
    address: g.address,
    enabled: g.enabled,
    paused: !!cfg && (cfg.paused & VENUE_PAUSE.PARLAY) !== 0,
    pool: s(g.pool),
    exposure: s(g.exposure),
    fees: s(g.fees),
    reserved: s(reserved),
    headroom: s(g.pool > reserved ? g.pool - reserved : 0n),
    min_stake: s(g.minStake),
    max_payout: s(g.maxPayout),
    fee_bps: g.feeBps,
    default_leg_cap_bps: g.defaultLegCapBps,
    max_combined_odds_bps: s(g.maxCombinedOddsBps),
    min_legs: PARLAY.MIN_LEGS,
    max_legs: PARLAY.MAX_LEGS,
    leg_margin_bps: g.legMarginBps,
    leg_exposure_cap_bps: g.legExposureCapBps,
    tickets: s(g.tickets),
    active_tickets: s(g.activeTickets),
    slot,
    read_at: now,
  };
}

/** One approved leg as /v1/venue/parlay/legs lists it, priced on the K-1 reserves of `slot` less the house margin. */
export function parlayLegView(m: VenueMarket, g: ParlayGlobalsAccount, slot: number, meta: VenueMetadataRow | null | undefined): ParlayLeg {
  const r = pricingReserves(m, slot);
  const cap = legCapBps(m, g);
  const depth = parlayMath.legDepth(r, m.n);
  const room = legExposureRoom(depth, m.parlayExposure, g);
  return {
    market_id: s(m.id),
    market: m.address,
    n: m.n,
    close_ts: m.closeTs,
    cap_bps: cap,
    own_cap: m.parlayLegCapBps !== 0,
    depth: s(depth),
    max_payout: s(legMaxPayout(depth, cap)),
    exposure: s(m.parlayExposure),
    exposure_room: room === null ? null : s(room),
    outcomes: outcomeOdds(m, slot, g.legMarginBps).map((o) => ({
      outcome: o.outcome, odds_bps: s(o.oddsBps), fair_odds_bps: s(o.fairOddsBps), eligible: o.eligible,
    })),
    reserves: first(r, m.n),
    metadata: metadataDoc(meta),
  };
}

/** A ticket with every leg settled on read (as PARLAY_CLAIM settles it on use) and what a claim would pay now. */
export function parlayTicketView(t: ParlayTicketAccount, c: ClaimCheck, program: VenueProgram, now: number): ParlayTicketResponse {
  return {
    address: t.address,
    ticket_id: t.ticketId,
    asset_id: s(t.assetId),
    n: t.n,
    legs: t.legs.map((l, i) => {
      const settled = c.legs[i]!;
      return {
        market_id: s(l.marketId),
        market: program.marketPda(l.marketId).toBase58(),
        outcome: l.outcome,
        odds_bps: s(l.oddsBps),
        market_status: settled.status === null ? null : statusName(settled.status),
        winner: settled.winner,
        state: LEG_STATE_NAMES[settled.state] ?? 'pending',
      };
    }),
    stake: s(t.stake),
    payout: s(t.payout),
    combined_odds_bps: s(t.combinedOddsBps),
    fee_bps: t.feeBps,
    status: PARLAY_STATUS_NAMES[t.status] ?? 'active',
    settled_status: PARLAY_STATUS_NAMES[c.status] ?? 'active',
    claimed: t.claimed,
    created_ts: t.createdTs,
    created_slot: t.createdSlot,
    settled_ts: t.settledTs,
    claim: {
      claimable: c.refusal === null,
      paid: c.paid === null ? null : s(c.paid),
      fee: c.fee === null ? null : s(c.fee),
      refusal: c.refusal,
      refusal_code: c.refusal ? PARLAY_ERRORS[c.refusal]![0] : null,
    },
    read_at: now,
  };
}
