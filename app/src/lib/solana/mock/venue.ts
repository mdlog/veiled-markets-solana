// The demo venue (?source=mock): venue markets, their FPMM pools and their resolution, simulated in this browser so
// the venue pages run offline. It answers what /v1/venue/* and the veiled_venue accounts answer on devnet, in the
// same shapes, and applies the program's own rules: the FPMM maths is the SDK's twin of the program
// (packages/sdk/src/venue/math.ts), and votes, disputes, the committee and claims follow venue-advance.ts.
//
// It is stored inside the demo chain (mock/chain.ts), so "Reset demo pool" clears it and a second tab sees it.
// Seeded markets cover each stage: trading, voting open, a counted vote in its dispute window, a dispute with the
// committee, resolved and cancelled. Times are relative to when the page loaded. With the `evidence` flag on, a short
// demo market (it closes a few minutes after the page loads) joins them, so one sitting sees evidence judged, the AI
// resolver vote and the claim (mock/evidence.ts holds the pots).
import type {
  VenueActivity,
  VenueBondState,
  VenueHistoryResponse,
  VenueMarketDetailResponse,
  VenueMarketSummary,
  VenueMetadata,
  VenuePhase,
  VenueQuoteResponse,
  VenueResolution,
  VenueStatus,
  VenueTrade,
  VenueTradesResponse,
  VenueVoterResponse,
  VenueVotesResponse,
} from '@veiled/sdk/api/types';
import { DataError } from '../errors';
import {
  advance,
  applyConfirm,
  applyDispute,
  applyEscalation,
  applyFinalizeVotes,
  applyVote,
  bookWinningClaim,
  disputeClaim,
  FLAG,
  isFinal,
  RESOLVED_BY,
  requiredDisputeBond,
  requiredVoteBond,
  TIER_COMMITTEE,
  VENUE_STATUS,
  voterClaim,
  voterReward,
  VenueRuleError,
  type VenueMarketState,
} from '../venue-advance';
import type { VenueParams, VenueVote, VenueCommittee } from '../venue-accounts';
import type { VenueLpTranche } from '../chain';
import { venueIds, venueMath } from '../venue-sdk';
import { FEATURES, USDC_MINT } from '../config';
import { mockChain } from './chain';
import { mulberry32, seededAddress, seededSignature } from './fixtures';
import { AI_RECEIPT_BASE, fedVoteReceipt, MOCK_AI_VOTER } from './ai-voter';

const NOW = Math.floor(Date.now() / 1000);
const HOUR = 3_600;
const DAY = 86_400;
const now = () => Math.floor(Date.now() / 1000);

/**
 * The demo venue's parameters: the devnet fees and minimums, with vote and dispute windows of 10 seconds so a demo
 * (and the e2e) can walk a market from vote to claim without waiting an hour.
 */
export const MOCK_VENUE_PARAMS: VenueParams = {
  protocolFeeBps: 50,
  creatorFeeBps: 50,
  lpFeeBps: 100,
  minTrade: 100_000n,
  minLiquidity: 10_000_000n,
  creationFee: 5_000_000n,
  maxBuyBps: 2_000,
  paused: 0,
  winnerClaimPriority: 0,
  voteWindow: 10,
  disputeWindow: 10,
  disputedTimeout: DAY,
  voteBond: 1_000_000n,
  minVoters: 1,
  disputeBondMultiplier: 2,
  committeeQuorum: 2,
  resolverRewardBps: 1_000,
  bondFloorBps: 100,
  usdcMint: USDC_MINT,
  vault: venueIds.vaultPda().toBase58(),
  admin: seededAddress(4001),
};

/** ?committee=1 seats the connected wallet on the demo committee (read once, like ?paused=1). */
const COMMITTEE_BY_QUERY = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('committee') === '1';
const SEEDED_COMMITTEE = [seededAddress(4101), seededAddress(4102), seededAddress(4103)];

export interface MockVenueMarket {
  pda: string;
  id: string;
  hash: string;
  metadata: VenueMetadata;
  m: VenueMarketState;
  reserves: bigint[];
  totalLp: bigint;
  outcomeCollateral: bigint[];
  outcomeShares: bigint[];
  traderCollateral: bigint;
  creatorFees: bigint;
  lpFees: bigint;
  /**
   * The creator's founder LP units still out (MKT_CREATE's sub-1 note) and the creator fees paid to them. Absent on a
   * market this browser stored before the founder tranche: it behaves as before (every LP unit shares the fee).
   */
  founderLp?: bigint;
  creatorPaid?: bigint;
  createdAt: number;
  trades: number;
  volume: bigint;
  recent: VenueTrade[];
}

export interface MockVenueState {
  markets: Record<string, MockVenueMarket>;
  /** `${pda}:${voter}` → the vote (closed, so deleted, when its bond is claimed). */
  votes: Record<string, VenueVote>;
  /** `${pda}:${member}` → the committee member's outcome. */
  cvotes: Record<string, number>;
  /** Metadata posted for markets not created yet (the API's POST /v1/venue/metadata). */
  posted: Record<string, VenueMetadata>;
}

// ------------------------------------------------------------------ seeds

const blank = (n: number, over: Partial<VenueMarketState> = {}): VenueMarketState => ({
  n,
  status: VENUE_STATUS.ACTIVE,
  winner: 0,
  flags: 0,
  marketCredits: 0n,
  protocolFees: 0n,
  closeTs: 0,
  resolutionDeadline: 0,
  resolvedAt: 0,
  votingDeadline: 0,
  disputeDeadline: 0,
  bonds: [0n, 0n, 0n, 0n],
  totalVoters: 0,
  totalBonded: 0n,
  tallyFinalized: false,
  votedOutcome: 0,
  disputer: null,
  disputeBond: 0n,
  disputedAt: 0,
  disputeOutcome: 0,
  disputeClaimed: false,
  escalationTier: 0,
  escalatedAt: 0,
  committeeOutcome: 0,
  committeeAt: 0,
  resolvedBy: 0,
  bondPool: 0n,
  resolverReward: 0n,
  winClaimed: 0n,
  ...over,
});

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

/**
 * A market as MKT_CREATE leaves it (market_ops.rs `create`): liquidity / n in each reserve, LP units = liquidity, all
 * of them the creator's founder units, and the creation fee in its fee pot.
 */
function created(metadata: VenueMetadata, liquidity: bigint, closeTs: number, resolutionDeadline: number, at: number, creationFee = 0n): MockVenueMarket {
  const id = venueIds.marketIdFromMetadata(metadata);
  const n = metadata.outcomeLabels.length;
  const per = liquidity / BigInt(n);
  return {
    pda: venueIds.marketPda(id).toBase58(),
    id: id.toString(),
    hash: hex(venueIds.metadataHash(metadata)),
    metadata,
    m: blank(n, { marketCredits: liquidity, protocolFees: creationFee, closeTs, resolutionDeadline }),
    reserves: [0, 1, 2, 3].map((k) => (k < n ? per : 0n)),
    totalLp: liquidity,
    outcomeCollateral: [0n, 0n, 0n, 0n],
    outcomeShares: [0n, 0n, 0n, 0n],
    traderCollateral: 0n,
    creatorFees: 0n,
    lpFees: 0n,
    founderLp: liquidity,
    creatorPaid: 0n,
    createdAt: at,
    trades: 0,
    volume: 0n,
    recent: [],
  };
}

/** Seeded trades by other users, applied with the program's buy maths so prices, fees and collateral agree. */
function seedTrades(v: MockVenueMarket, seed: number, count: number) {
  const r = mulberry32(seed);
  for (let i = 0; i < count; i++) {
    const outcome = 1 + Math.floor(r() * v.m.n);
    const amount = BigInt(Math.round((0.5 + r() * 4) * 1_000_000));
    try {
      bookBuy(v, outcome, amount, 0n, v.createdAt + Math.floor(((i + 1) / (count + 1)) * Math.max(60, Math.min(NOW, v.m.closeTs) - v.createdAt)), seededSignature(seed * 100 + i));
    } catch {
      // a seeded trade the pool cannot take is skipped, as the program would refuse it
    }
  }
}

/** The evidence demo market: it closes this long after the page loads (seconds). */
export const MOCK_EVIDENCE_DEMO_CLOSE = 180;
export const MOCK_EVIDENCE_DEMO: VenueMetadata = {
  question: 'Will SOL/USD be above $120 when this demo market closes?',
  outcomeLabels: ['Yes', 'No'],
  description: 'A short demo market for the evidence pot. It closes three minutes after you open the app: send evidence before then, watch the AI judge score it, and see the AI resolver vote once it closes. Resolves on the Pyth SOL/USD price at the close.',
  category: 3,
  resolutionSource: 'https://pyth.network/price-feeds/crypto-sol-usd',
};

function seeds(): Record<string, MockVenueMarket> {
  const out: MockVenueMarket[] = [];
  const add = (meta: VenueMetadata, liquidity: number, close: number, deadline: number, seed: number, trades: number, then?: (v: MockVenueMarket) => void, at?: number) => {
    const v = created(meta, BigInt(liquidity * 1_000_000), close, deadline, at ?? Math.min(NOW - 3 * DAY, close - 2 * DAY));
    seedTrades(v, seed, trades);
    then?.(v);
    out.push(v);
  };
  add(
    {
      question: 'Which chain settles the most stablecoin volume in December 2026?',
      outcomeLabels: ['Solana', 'Ethereum', 'Tron'],
      description: 'Resolves to the chain with the highest adjusted stablecoin transfer volume for December 2026 on the resolution source. Bots and wash transfers excluded as the source reports them.',
      category: 3,
      resolutionSource: 'https://visaonchainanalytics.com',
    },
    120, NOW + 5 * DAY, NOW + 12 * DAY, 71, 9,
  );
  add(
    {
      question: 'Will an open-weights model top the LMArena text leaderboard before February 2027?',
      outcomeLabels: ['Yes', 'No'],
      description: 'Resolves Yes if a model whose weights are publicly downloadable holds rank 1 on the LMArena text leaderboard at any time before 1 February 2027.',
      category: 5,
      resolutionSource: 'https://lmarena.ai/leaderboard',
    },
    80, NOW + 9 * DAY, NOW + 20 * DAY, 72, 6,
  );
  // Trading over an hour ago, nobody has voted: voting is open.
  add(
    {
      question: 'Where did SOL/USD close on Sunday 29 November 2026?',
      outcomeLabels: ['Above $250', '$200 to $250', 'Below $200'],
      description: 'The Pyth SOL/USD price at 00:00 UTC on Monday 30 November 2026.',
      category: 3,
      resolutionSource: 'https://pyth.network/price-feeds/crypto-sol-usd',
    },
    60, NOW - HOUR, NOW + 7 * DAY, 73, 7,
  );
  // Counted: the vote says outcome 1, and the dispute window is open.
  add(
    {
      question: 'Which team wins the 2026 League of Legends World Championship final?',
      outcomeLabels: ['T1', 'Gen.G', 'BLG', 'Other'],
      description: 'The winner of the final as listed by the official LoL Esports site.',
      category: 2,
      resolutionSource: 'https://lolesports.com',
    },
    90, NOW - 2 * DAY, NOW + 10 * DAY, 74, 8,
    (v) => {
      const voters = 3;
      const bond = 1_000_000n;
      v.m = { ...v.m, status: VENUE_STATUS.PENDING_FINALIZATION, bonds: [2n * bond, bond, 0n, 0n], totalVoters: voters, totalBonded: 3n * bond, bondPool: 3n * bond, tallyFinalized: true, votedOutcome: 1, votingDeadline: NOW - DAY, disputeDeadline: NOW + 2 * DAY };
    },
  );
  // Disputed and with the committee.
  add(
    {
      question: 'Did the EU AI Act general-purpose model obligations apply from 2 August 2025 without delay?',
      outcomeLabels: ['Yes', 'No'],
      description: 'Resolves Yes if the obligations for general-purpose AI models applied from 2 August 2025 as written, with no adopted postponement.',
      category: 5,
      resolutionSource: 'https://artificialintelligenceact.eu',
    },
    50, NOW - 6 * DAY, NOW + 20 * DAY, 75, 5,
    (v) => {
      const bond = 1_000_000n;
      v.m = { ...v.m, status: VENUE_STATUS.DISPUTED, bonds: [bond, 0n, 0n, 0n], totalVoters: 1, totalBonded: bond, bondPool: 3n * bond, tallyFinalized: true, votedOutcome: 1, votingDeadline: NOW - 5 * DAY, disputeDeadline: NOW - 4 * DAY, disputer: seededAddress(4201), disputeBond: 2n * bond, disputedAt: NOW - 4 * DAY - HOUR, disputeOutcome: 2, escalationTier: TIER_COMMITTEE, escalatedAt: NOW - HOUR };
    },
  );
  // Resolved by votes.
  add(
    {
      question: 'Will the Fed cut rates at its December 2026 meeting?',
      outcomeLabels: ['Yes', 'No'],
      description: 'Resolves Yes if the FOMC lowers the target range at the meeting ending 9 December 2026.',
      category: 6,
      resolutionSource: 'https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm',
    },
    70, NOW - 8 * DAY, NOW + 10 * DAY, 76, 10,
    (v) => {
      const bond = 1_000_000n;
      v.m = { ...v.m, status: VENUE_STATUS.RESOLVED, winner: 2, bonds: [0n, 2n * bond, 0n, 0n], totalVoters: 2, totalBonded: 2n * bond, bondPool: 2n * bond, tallyFinalized: true, votedOutcome: 2, votingDeadline: NOW - 7 * DAY, disputeDeadline: NOW - 6 * DAY, resolvedAt: NOW - 6 * DAY + 1, resolvedBy: RESOLVED_BY.VOTES };
    },
  );
  if (FEATURES.evidence) add(MOCK_EVIDENCE_DEMO, 40, NOW + MOCK_EVIDENCE_DEMO_CLOSE, NOW + 2 * DAY, 77, 3, undefined, NOW - 20 * 60);
  return Object.fromEntries(out.map((v) => [v.id, v]));
}

const SEEDS = seeds();

/**
 * Votes on the seeded markets, by `${pda}:${voter}`. With the `evidence` flag on, the resolved Fed market's two votes
 * are on record, one of them the AI resolver's with its receipt link (the resolve panel's AI vote card shows it).
 */
function seedVotes(): Record<string, VenueVote> {
  if (!FEATURES.evidence) return {};
  const fed = Object.values(SEEDS).find((v) => v.metadata.question.startsWith('Will the Fed cut rates'));
  if (!fed) return {};
  const at = fed.m.votingDeadline - 600;
  return {
    [`${fed.pda}:${MOCK_AI_VOTER}`]: { voter: MOCK_AI_VOTER, outcome: 2, first: true, bond: 1_000_000n, votedAt: at, evidence: `${AI_RECEIPT_BASE}${fedVoteReceipt(fed.id, at).hash}` },
    [`${fed.pda}:${seededAddress(4301)}`]: { voter: seededAddress(4301), outcome: 2, first: false, bond: 1_000_000n, votedAt: at + 120, evidence: 'https://www.federalreserve.gov/newsevents/pressreleases.htm' },
  };
}


// ------------------------------------------------------------------ storage (inside the demo chain)

const BIG = '$big:';
const encode = (v: MockVenueState): unknown => JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? `${BIG}${x}` : x)));
const decode = (raw: unknown): MockVenueState =>
  JSON.parse(JSON.stringify(raw), (_k, x) => (typeof x === 'string' && x.startsWith(BIG) ? BigInt(x.slice(BIG.length)) : x)) as MockVenueState;

/** The demo venue: the seeds, then whatever this browser changed or created. */
export function mockVenue(): MockVenueState {
  const raw = (mockChain.get() as { venue?: unknown }).venue;
  const stored = raw ? decode(raw) : null;
  return {
    // A copy of the seeds: an action that fails must leave them as they were.
    markets: { ...structuredClone(SEEDS), ...(stored?.markets ?? {}) },
    votes: stored?.votes ?? seedVotes(),
    cvotes: stored?.cvotes ?? {},
    posted: stored?.posted ?? {},
  };
}

function updateVenue<T>(fn: (v: MockVenueState) => T, commit = true): T {
  const v = mockVenue();
  const out = fn(v);
  if (!commit) return out;
  mockChain.update((s) => {
    (s as { venue?: unknown }).venue = encode(v);
  });
  return out;
}

function findMarket(v: MockVenueState, key: string): MockVenueMarket {
  const m = v.markets[key] ?? Object.values(v.markets).find((x) => x.pda === key);
  if (!m) throw new DataError('not-found', 'No venue market with that id on this cluster.');
  return m;
}

const refuse = (e: unknown): never => {
  if (e instanceof VenueRuleError) throw new DataError('relayer-refused', e.message, `The program would refuse it (${e.code}). Nothing was spent.`);
  const msg = e instanceof Error ? e.message : String(e);
  if (/Slippage/.test(msg)) throw new DataError('slippage', 'The price moved past your limit, so the trade did not happen.', 'Your notes were not spent. Widen the slippage or try a smaller amount.');
  throw e instanceof DataError ? e : new DataError('relayer-refused', 'The venue would refuse this action.', msg);
};

// ------------------------------------------------------------------ reads (the API's shapes)

const STATUS_NAME: Record<number, VenueStatus> = {
  1: 'active', 2: 'closed', 3: 'resolved', 4: 'cancelled', 5: 'pending_resolution', 6: 'pending_finalization', 7: 'disputed',
};

// A function declaration, not a const: the seeds (SEEDS, above) book their trades through it while this module loads.
function reservesOf(v: MockVenueMarket): [bigint, bigint, bigint, bigint] {
  return [0, 1, 2, 3].map((k) => v.reserves[k] ?? 0n) as [bigint, bigint, bigint, bigint];
}

/** The market with the clock applied (the API reads the account; the program settles on use). */
function live(v: MockVenueMarket, at = now()): VenueMarketState {
  return advance(v.m, MOCK_VENUE_PARAMS, at);
}

/** The API's `phase`: where the market is now, the stored status moved with the clock (services venue phase). */
export function mockPhase(m: VenueMarketState, at = now()): VenuePhase {
  switch (m.status) {
    case VENUE_STATUS.RESOLVED: return 'resolved';
    case VENUE_STATUS.CANCELLED: return 'cancelled';
    case VENUE_STATUS.DISPUTED: return m.escalationTier > 0 ? 'committee' : 'disputed';
    case VENUE_STATUS.PENDING_FINALIZATION: return 'dispute_window';
    case VENUE_STATUS.PENDING_RESOLUTION: return 'voting';
    case VENUE_STATUS.CLOSED: return 'closed';
    default: return at >= m.closeTs ? 'closed' : 'trading';
  }
}

const RESOLVED_BY_NAME: Record<number, VenueResolution['resolved_by']> = { 1: 'admin', 2: 'votes', 3: 'committee', 4: 'dispute' };

/** The API's `resolution` for a demo market. */
export function mockResolution(m: VenueMarketState, at = now()): VenueResolution {
  const p = MOCK_VENUE_PARAMS;
  const voted = m.totalVoters > 0;
  const escalated = m.escalationTier > 0;
  return {
    status: STATUS_NAME[m.status] ?? 'active',
    trading_ended: m.status !== VENUE_STATUS.ACTIVE || at >= m.closeTs,
    closed_early: m.status !== VENUE_STATUS.ACTIVE && m.closeTs > at,
    early_close_allowed: (m.flags & FLAG.EARLY_CLOSE) !== 0,
    close_ts: m.closeTs,
    resolution_deadline: m.resolutionDeadline,
    voting_deadline: voted ? m.votingDeadline : null,
    dispute_deadline: voted ? m.disputeDeadline : null,
    tallies: m.bonds.slice(0, m.n).map(String),
    total_voters: m.totalVoters,
    total_bonded: String(m.totalBonded),
    voted_outcome: m.votedOutcome || null,
    tie: (m.flags & FLAG.VOTE_TIE) !== 0,
    dispute: m.disputer ? { disputer: m.disputer, proposed_outcome: m.disputeOutcome, bond: String(m.disputeBond), disputed_at: m.disputedAt } : null,
    escalated_at: escalated ? m.escalatedAt : null,
    committee_deadline: escalated ? m.escalatedAt + p.disputedTimeout : null,
    committee_outcome: (m.flags & FLAG.COMMITTEE_FINALIZED) !== 0 ? m.committeeOutcome : null,
    resolved_by: m.status === VENUE_STATUS.RESOLVED ? (RESOLVED_BY_NAME[m.resolvedBy] ?? null) : null,
    cancel_reason: m.status === VENUE_STATUS.CANCELLED ? (escalated ? 'committee_timeout' : 'resolution_deadline') : null,
    bond_pool: String(m.bondPool),
    resolver_reward: String(m.resolverReward),
    win_claimed: String(m.winClaimed),
    dispute_claimed: m.disputeClaimed,
  };
}

export function mockVenueSummary(v: MockVenueMarket): VenueMarketSummary {
  const m = live(v);
  const prices = venueMath.pricesBps(reservesOf(v), m.n).map((b) => Number(b) / 10_000);
  return {
    market: v.pda,
    market_id: v.id,
    n: m.n,
    status: STATUS_NAME[m.status] ?? 'active',
    winner: m.status === VENUE_STATUS.RESOLVED ? m.winner : null,
    listed: true,
    metadata_hash: v.hash,
    metadata: v.metadata,
    prices,
    reserves: v.reserves.slice(0, m.n).map(String),
    total_lp: String(v.totalLp),
    collateral: String(m.marketCredits),
    close_ts: m.closeTs,
    resolution_deadline: m.resolutionDeadline,
    created_at: v.createdAt,
    resolved_at: m.status === VENUE_STATUS.RESOLVED ? m.resolvedAt : null,
    trades: String(v.trades),
    volume: String(v.volume),
    resolution: mockResolution(m),
    phase: mockPhase(m),
  };
}

export function mockVenueDetail(v: MockVenueMarket): VenueMarketDetailResponse {
  const m = live(v);
  const p = MOCK_VENUE_PARAMS;
  const open = m.status === VENUE_STATUS.ACTIVE && now() < m.closeTs;
  const liquidity = v.reserves.reduce((s, x) => s + x, 0n);
  const tranche: VenueLpTranche = { founder_lp: String(v.founderLp ?? 0n), creator_paid: String(v.creatorPaid ?? 0n) };
  return {
    ...mockVenueSummary(v),
    outcome_collateral: v.outcomeCollateral.slice(0, m.n).map(String),
    outcome_shares: v.outcomeShares.slice(0, m.n).map(String),
    trader_collateral: String(v.traderCollateral),
    fees: { protocol: String(m.protocolFees), creator: String(v.creatorFees), lp: String(v.lpFees) },
    ...tranche,
    refunds_owed: String(v.traderCollateral),
    voting_deadline: m.totalVoters > 0 ? m.votingDeadline : null,
    dispute_deadline: m.totalVoters > 0 ? m.disputeDeadline : null,
    trading_open: open,
    max_buy: open ? String((liquidity * BigInt(p.maxBuyBps)) / 10_000n) : null,
    venue: {
      protocol_fee_bps: p.protocolFeeBps,
      creator_fee_bps: p.creatorFeeBps,
      lp_fee_bps: p.lpFeeBps,
      min_trade: String(p.minTrade),
      min_liquidity: String(p.minLiquidity),
      max_buy_bps: p.maxBuyBps,
      paused: { trading: false, create: false, lp_add: false },
      winner_claim_priority: p.winnerClaimPriority,
    },
    recent_trades: v.recent.slice(0, 50),
  };
}

export const mockVenueMarkets = (): VenueMarketSummary[] =>
  Object.values(mockVenue().markets)
    .sort((a, b) => b.createdAt - a.createdAt)
    .map(mockVenueSummary);

export function mockVenueMarket(key: string): VenueMarketDetailResponse | null {
  try {
    return mockVenueDetail(findMarket(mockVenue(), key));
  } catch {
    return null;
  }
}

/** The Market account's resolution state, as the chain reader returns it (not advanced: the account as stored). */
export function mockVenueAccount(pda: string): (VenueMarketState & { id: bigint }) | null {
  const v = Object.values(mockVenue().markets).find((x) => x.pda === pda);
  return v ? { ...v.m, id: BigInt(v.id) } : null;
}

export const mockVenueVote = (pda: string, voter: string): VenueVote | null => mockVenue().votes[`${pda}:${voter}`] ?? null;

export function mockVenueCommittee(wallet: string | null): VenueCommittee {
  const members = COMMITTEE_BY_QUERY && wallet ? [...SEEDED_COMMITTEE.slice(0, 2), wallet] : SEEDED_COMMITTEE;
  return { quorum: MOCK_VENUE_PARAMS.committeeQuorum, members };
}

export const mockVenueCommitteeVote = (pda: string, member: string): number | null => mockVenue().cvotes[`${pda}:${member}`] ?? null;

/** The demo's /v1/venue/markets/:id/votes (its open votes; a claimed vote's account is closed, so it is not listed). */
export function mockVenueVotes(key: string): VenueVotesResponse | null {
  let v: MockVenueMarket;
  try {
    v = findMarket(mockVenue(), key);
  } catch {
    return null;
  }
  const m = live(v);
  const p = MOCK_VENUE_PARAMS;
  const phase = mockPhase(m);
  const state = mockVenue();
  const votes = Object.entries(state.votes)
    .filter(([k]) => k.startsWith(`${v.pda}:`))
    .map(([, x]) => ({ voter: x.voter, outcome: x.outcome, bond: String(x.bond), first: x.first, evidence: x.evidence, signature: seededSignature(x.votedAt), slot: mockChain.get().slot, block_time: x.votedAt }));
  const committee = mockVenueCommittee(null);
  const cvotes = Object.entries(state.cvotes)
    .filter(([k]) => k.startsWith(`${v.pda}:`))
    .map(([k, outcome]) => ({ member: k.slice(v.pda.length + 1), outcome, signature: seededSignature(outcome), slot: mockChain.get().slot, block_time: null }));
  const resolution = mockResolution(m);
  return {
    market: v.pda,
    market_id: v.id,
    n: m.n,
    resolution,
    required_vote_bond: phase === 'closed' || phase === 'voting' ? String(requiredVoteBond(m, p)) : null,
    required_dispute_bond: phase === 'dispute_window' ? String(requiredDisputeBond(m, p)) : null,
    phase,
    vote_open: (phase === 'closed' || phase === 'voting') && now() <= m.resolutionDeadline,
    dispute_open: phase === 'dispute_window' && !m.disputer,
    min_voters: p.minVoters,
    votes,
    dispute: m.disputer ? { disputer: m.disputer, original_outcome: m.votedOutcome, proposed_outcome: m.disputeOutcome, bond: String(m.disputeBond), disputed_at: m.disputedAt, signature: seededSignature(m.disputedAt) } : null,
    committee: { members: committee.members, quorum: committee.quorum, votes: cvotes, outcome: resolution.committee_outcome, deadline: resolution.committee_deadline },
    bond_claims: [],
    timeline: mockTimeline(resolution, m.winner),
  };
}

/** The demo's state changes, derived from its resolution (the demo keeps no event log). */
function mockTimeline(r: VenueVotesResponse['resolution'], winner: number): VenueVotesResponse['timeline'] {
  const ev = (event: string, t: number, extra: Partial<VenueVotesResponse['timeline'][number]> = {}) => ({
    event, outcome: null, code: null, actor: null, at_ts: null, deadline: null, signature: seededSignature(t), slot: mockChain.get().slot, block_time: t, ...extra,
  });
  const out: VenueVotesResponse['timeline'] = [];
  if (r.voted_outcome !== null && r.dispute_deadline !== null) {
    out.push(ev('VotesCounted', r.voting_deadline ?? r.dispute_deadline, { outcome: r.voted_outcome, deadline: r.dispute_deadline }));
  }
  if (r.escalated_at !== null) out.push(ev('Escalated', r.escalated_at, { at_ts: r.escalated_at, deadline: r.committee_deadline }));
  if (r.status === 'resolved') out.push(ev('Resolved', r.dispute_deadline ?? now(), { outcome: winner || null }));
  if (r.status === 'cancelled') out.push(ev('Cancelled', now()));
  return out;
}

/** The demo's /v1/venue/markets/:id/trades: its trades, newest first (the demo does not record LP rows here). */
export function mockVenueTrades(key: string, f: { limit?: number; before?: string } = {}): VenueTradesResponse {
  const v = findMarket(mockVenue(), key);
  const all: VenueActivity[] = v.recent.map((t) => ({
    kind: t.direction,
    outcome: t.outcome,
    usdc: t.usdc,
    shares: t.shares,
    lp: null,
    total_lp: null,
    fees: t.fees,
    reserves_after: t.reserves_after,
    signature: t.signature,
    slot: t.slot,
    block_time: t.block_time,
  }));
  const start = f.before ? all.findIndex((t) => t.signature === f.before) + 1 : 0;
  const limit = f.limit ?? 50;
  const page = all.slice(start, start + limit);
  return { market: v.pda, trades: page, next: start + limit < all.length ? (page[page.length - 1]?.signature ?? null) : null };
}

/** The demo's /v1/venue/markets/:id/history: equal prices at creation, then the prices after each trade. */
export function mockVenueHistory(key: string): VenueHistoryResponse | null {
  let v: MockVenueMarket;
  try {
    v = findMarket(mockVenue(), key);
  } catch {
    return null;
  }
  const n = v.m.n;
  const priceOf = (reserves: string[]) =>
    venueMath.pricesBps([0, 1, 2, 3].map((k) => BigInt(reserves[k] ?? '0')) as [bigint, bigint, bigint, bigint], n).map((b) => Number(b) / 10_000);
  const trades = [...v.recent].reverse();
  return {
    market: v.pda,
    n,
    points: [
      { ts: v.createdAt, slot: 0, prices: Array.from({ length: n }, () => 1 / n), source: 'create' as const },
      ...trades.map((t) => ({ ts: t.block_time, slot: t.slot, prices: priceOf(t.reserves_after), source: 'trade' as const })),
    ],
  };
}

/** What a demo bond can do now (the API's `claim.state`). */
function bondState(m: VenueMarketState, outcome: number): VenueBondState {
  if (m.status === VENUE_STATUS.CANCELLED) return 'claimable';
  if (m.status !== VENUE_STATUS.RESOLVED) return 'locked';
  return m.winner === outcome ? 'claimable' : 'slashed';
}

/** The demo's /v1/venue/votes?voter=: the wallet's open votes, its disputes and its committee votes. */
export function mockVenueVoter(voter: string): VenueVoterResponse {
  const state = mockVenue();
  const markets = Object.values(state.markets);
  const base = (v: MockVenueMarket) => {
    const m = live(v);
    return { m, row: { market: v.pda, market_id: v.id, phase: mockPhase(m), winner: m.status === VENUE_STATUS.RESOLVED ? m.winner : null } };
  };
  const votes = markets.flatMap((v) => {
    const x = state.votes[`${v.pda}:${voter}`];
    if (!x) return [];
    const { m, row } = base(v);
    return [{ ...row, outcome: x.outcome, bond: String(x.bond), first: x.first, evidence: x.evidence, claim: { state: bondState(m, x.outcome), paid: null, signature: null }, signature: seededSignature(x.votedAt), slot: mockChain.get().slot, block_time: x.votedAt }];
  });
  const disputes = markets.flatMap((v) => {
    const { m, row } = base(v);
    if (m.disputer !== voter) return [];
    const claim = { state: m.disputeClaimed ? ('claimed' as const) : bondState(m, m.disputeOutcome), paid: null, signature: null };
    return [{ ...row, original_outcome: m.votedOutcome, proposed_outcome: m.disputeOutcome, bond: String(m.disputeBond), disputed_at: m.disputedAt, claim, signature: seededSignature(m.disputedAt), slot: mockChain.get().slot, block_time: m.disputedAt }];
  });
  const committee_votes = markets.flatMap((v) => {
    const outcome = state.cvotes[`${v.pda}:${voter}`];
    if (!outcome) return [];
    return [{ ...base(v).row, outcome, signature: seededSignature(outcome), slot: mockChain.get().slot, block_time: null }];
  });
  return { voter, votes, disputes, committee_votes, read_at: now() };
}

/** The demo's /v1/venue/quote: the same maths the program runs. */
/** `side`: lp_withdraw's LP class (0 regular, the default; 1 the creator's founder LP), as /v1/venue/quote takes it. */
export function mockVenueQuote(q: { market: string; action: VenueQuoteResponse['action']; amount: bigint; outcome?: number; side?: number; slippageBps?: number }): VenueQuoteResponse {
  const v = findMarket(mockVenue(), q.market);
  const p = MOCK_VENUE_PARAMS;
  const r = reservesOf(v);
  const n = v.m.n;
  const slip = BigInt(q.slippageBps ?? 100);
  const withSlip = (x: bigint) => (x * (10_000n - slip)) / 10_000n;
  const before = venueMath.pricesBps(r, n).map((b) => Number(b) / 10_000);
  const base = { market: v.pda, action: q.action, outcome: q.outcome ?? null, amount_in: String(q.amount), slippage_bps: Number(slip), prices_before: before };
  try {
    if (q.action === 'buy') {
      const b = venueMath.buy(r, n, q.outcome ?? 1, q.amount, BigInt(p.protocolFeeBps), BigInt(p.creatorFeeBps));
      const after = venueMath.pricesBps(b.reserves, n).map((x) => Number(x) / 10_000);
      return { ...base, out: String(b.sharesOut), gross: null, min_output: String(withSlip(b.sharesOut)), fees: { protocol: String(b.fees.protocol), creator: String(b.fees.creator), lp: '0' }, prices_after: after, avg_price: b.sharesOut > 0n ? Number(q.amount) / Number(b.sharesOut) : null };
    }
    if (q.action === 'sell') {
      const s = venueMath.sell(r, n, q.outcome ?? 1, q.amount, 0n, BigInt(p.protocolFeeBps), BigInt(p.creatorFeeBps), BigInt(p.lpFeeBps));
      const after = venueMath.pricesBps(s.sell.reserves, n).map((x) => Number(x) / 10_000);
      return { ...base, out: String(s.fees.net), gross: String(s.sell.tokens), min_output: String(withSlip(s.sell.tokens)), fees: { protocol: String(s.fees.protocol), creator: String(s.fees.creator), lp: String(s.fees.lp) }, prices_after: after, avg_price: q.amount > 0n ? Number(s.fees.net) / Number(q.amount) : null };
    }
    if (q.action === 'lp_add') {
      const a = venueMath.addLiquidity(r, n, v.totalLp, q.amount);
      return { ...base, out: String(a.lpShares), gross: null, min_output: String(withSlip(a.lpShares)), fees: { protocol: '0', creator: '0', lp: '0' }, prices_after: before, avg_price: null };
    }
    if (q.action === 'lp_withdraw') {
      const out = lpPayout(v, q.amount, q.side ?? 0).out;
      return { ...base, out: String(out), gross: null, min_output: String(withSlip(out)), fees: { protocol: '0', creator: '0', lp: '0' }, prices_after: before, avg_price: null };
    }
    const out = q.action === 'redeem' ? q.amount : refundOf(v, q.outcome ?? 1, q.amount);
    return { ...base, out: String(out), gross: null, min_output: '0', fees: { protocol: '0', creator: '0', lp: '0' }, prices_after: before, avg_price: null };
  } catch (e) {
    return refuse(e);
  }
}

// ------------------------------------------------------------------ private actions (what veiled → veiled_venue does)

function bookBuy(v: MockVenueMarket, outcome: number, amountIn: bigint, minShares: bigint, at: number, signature: string): bigint {
  const p = MOCK_VENUE_PARAMS;
  if (v.m.status !== VENUE_STATUS.ACTIVE || at >= v.m.closeTs) throw new VenueRuleError('MarketEnded', 'This market has stopped trading.');
  if (amountIn < p.minTrade) throw new VenueRuleError('BelowMinTrade', `The venue's minimum trade is ${Number(p.minTrade) / 1e6} USDC.`);
  const liquidity = v.reserves.reduce((s, x) => s + x, 0n);
  if (amountIn * 10_000n > BigInt(p.maxBuyBps) * liquidity) {
    const cap = (BigInt(p.maxBuyBps) * liquidity) / 10_000n;
    throw new VenueRuleError('BuyTooLarge', `This buy is larger than the market takes at once: at most ${(Number(cap) / 1e6).toFixed(2)} USDC now (${p.maxBuyBps / 100} % of its liquidity), after the relayer fee.`);
  }
  const b = venueMath.buy(reservesOf(v), v.m.n, outcome, amountIn, BigInt(p.protocolFeeBps), BigInt(p.creatorFeeBps));
  if (b.sharesOut <= 0n || b.sharesOut < minShares) throw new VenueRuleError('Slippage', 'Slippage');
  const o = outcome - 1;
  v.reserves = [...b.reserves];
  v.outcomeCollateral[o] = (v.outcomeCollateral[o] ?? 0n) + b.fees.net;
  v.outcomeShares[o] = (v.outcomeShares[o] ?? 0n) + b.sharesOut;
  v.traderCollateral += b.fees.net;
  v.m = { ...v.m, marketCredits: v.m.marketCredits + amountIn - b.fees.protocol, protocolFees: v.m.protocolFees + b.fees.protocol };
  v.creatorFees += b.fees.creator;
  v.trades += 1;
  v.volume += amountIn;
  v.recent.unshift({ signature, outcome, direction: 'buy', usdc: String(amountIn), shares: String(b.sharesOut), fees: { protocol: String(b.fees.protocol), creator: String(b.fees.creator), lp: '0' }, reserves_after: v.reserves.map(String), slot: mockChain.get().slot, block_time: at });
  return b.sharesOut;
}

function bookSell(v: MockVenueMarket, outcome: number, shares: bigint, minOut: bigint, at: number, signature: string): { released: bigint; net: bigint } {
  const p = MOCK_VENUE_PARAMS;
  if (v.m.status !== VENUE_STATUS.ACTIVE || at >= v.m.closeTs) throw new VenueRuleError('MarketEnded', 'This market has stopped trading.');
  const s = venueMath.sell(reservesOf(v), v.m.n, outcome, shares, minOut, BigInt(p.protocolFeeBps), BigInt(p.creatorFeeBps), BigInt(p.lpFeeBps));
  const released = s.sell.tokens;
  if (released < p.minTrade) throw new VenueRuleError('BelowMinTrade', 'This sale releases less than the minimum trade.');
  const o = outcome - 1;
  v.reserves = [...s.sell.reserves];
  v.m = { ...v.m, marketCredits: v.m.marketCredits - (s.fees.net + s.fees.protocol), protocolFees: v.m.protocolFees + s.fees.protocol };
  v.creatorFees += s.fees.creator;
  v.lpFees += s.fees.lp;
  v.outcomeShares[o] = (v.outcomeShares[o] ?? 0n) > shares ? (v.outcomeShares[o] ?? 0n) - shares : 0n;
  const oc = venueMath.collateralAfterSell(reservesOfList(v.outcomeCollateral), v.m.n, outcome, released);
  if (v.outcomeShares[o] === 0n) oc[o] = 0n;
  v.outcomeCollateral = [...oc];
  v.traderCollateral = v.outcomeCollateral.reduce((a, x) => a + x, 0n);
  v.trades += 1;
  v.volume += released;
  v.recent.unshift({ signature, outcome, direction: 'sell', usdc: String(released), shares: String(shares), fees: { protocol: String(s.fees.protocol), creator: String(s.fees.creator), lp: String(s.fees.lp) }, reserves_after: v.reserves.map(String), slot: mockChain.get().slot, block_time: at });
  return { released, net: s.fees.net };
}

const reservesOfList = (x: bigint[]) => [0, 1, 2, 3].map((k) => x[k] ?? 0n) as [bigint, bigint, bigint, bigint];

function refundOf(v: MockVenueMarket, outcome: number, shares: bigint): bigint {
  const o = outcome - 1;
  return venueMath.refundProRata(shares, v.outcomeCollateral[o] ?? 0n, v.outcomeShares[o] ?? 0n);
}

/**
 * LP_WITHDRAW of `lp` units of LP class `lpClass` (market_ops.rs `lp_withdraw`). The pool: resolved, what winners are
 * not owed; cancelled, what traders are not. Every unit gets its share of the pool less the creator fee not paid yet;
 * a founder unit (class 1, the creator's) also its pro-rata part of that fee (`extra`). A class withdraws at most its
 * own units; a market without founder units has no class 1.
 */
function lpPayout(v: MockVenueMarket, lp: bigint, lpClass: number, at = now()): { out: bigint; extra: bigint } {
  const m = live(v, at);
  const founder = v.founderLp ?? 0n;
  if (lpClass !== 0 && lpClass !== 1) throw new VenueRuleError('BadOutcome', 'An LP withdrawal names its LP class: 0 or 1.');
  const units = lpClass === 1 ? founder : v.totalLp - founder;
  if (lp <= 0n || v.totalLp === 0n || lp > units) throw new VenueRuleError('NothingToWithdraw', 'There are no LP units to withdraw.');
  let pool: bigint;
  if (m.status === VENUE_STATUS.RESOLVED) {
    if (at < m.resolvedAt + MOCK_VENUE_PARAMS.winnerClaimPriority) throw new VenueRuleError('TradingOpen', 'Winners claim first; LPs withdraw after the priority window.');
    pool = venueMath.lpPoolResolved(m.marketCredits, v.outcomeShares[m.winner - 1] ?? 0n, 0n, true);
  } else if (m.status === VENUE_STATUS.CANCELLED) {
    pool = venueMath.lpPoolCancelled(m.marketCredits, v.traderCollateral);
  } else {
    throw new VenueRuleError('MarketNotActive', 'LPs withdraw once the market is resolved or cancelled.');
  }
  const paid = v.creatorPaid ?? 0n;
  const owed = founder > 0n && v.creatorFees > paid ? v.creatorFees - paid : 0n;
  const unpaid = owed < pool ? owed : pool;
  const extra = lpClass === 1 ? (unpaid * lp) / founder : 0n;
  return { out: venueMath.removeLiquidity(lp, v.totalLp, pool - unpaid) + extra, extra };
}

export type MockVenueAction = 'create' | 'buy' | 'sell' | 'redeem' | 'refund' | 'lp_add' | 'lp_withdraw';

/**
 * One private venue action on the demo venue, after the demo relayer accepted the proof: what the venue mints
 * (shares, LP units) or pays out (USDC, before the relayer fee). Throws the program's refusal in words.
 */
export function mockVenueExecute(p: {
  action: MockVenueAction;
  market: string;
  outcome: number;
  amount: bigint;
  minOutput: bigint;
  signature: string;
  create?: { metadata: VenueMetadata; closeTs: number; resolutionDeadline: number };
  /** Check only (the relayer's simulation before the proof is built): nothing is booked. */
  dryRun?: boolean;
}): { minted: bigint; usdcOut: bigint; market: MockVenueMarket } {
  const at = now();
  return updateVenue((state) => {
    try {
      if (p.action === 'create') {
        const c = p.create;
        if (!c) throw new Error('create needs its metadata');
        const pr = MOCK_VENUE_PARAMS;
        if (p.amount < pr.creationFee + pr.minLiquidity) {
          throw new VenueRuleError(
            'BelowMinLiquidity',
            `A new market needs the ${Number(pr.creationFee) / 1e6} USDC creation fee plus at least ${Number(pr.minLiquidity) / 1e6} USDC of liquidity.`,
          );
        }
        if (c.closeTs < at + HOUR || c.closeTs > at + 366 * DAY) throw new VenueRuleError('BadCloseTime', 'Trading must close between one hour and 366 days from now.');
        const span = c.resolutionDeadline - c.closeTs;
        if (span < 2 * pr.voteWindow + pr.disputeWindow || span > 90 * DAY) throw new VenueRuleError('BadResolutionDeadline', 'The resolution deadline must leave room for a vote and a dispute, and be at most 90 days after the close.');
        const liquidity = p.amount - pr.creationFee;
        const v = created(c.metadata, liquidity, c.closeTs, c.resolutionDeadline, at, pr.creationFee);
        if (state.markets[v.id] && !SEEDS[v.id]) throw new VenueRuleError('AlreadyInUse', 'A market with this exact metadata already exists.');
        state.markets[v.id] = v;
        return { minted: liquidity, usdcOut: 0n, market: v };
      }
      const v = findMarket(state, p.market);
      v.m = live(v, at);
      if (p.action === 'buy') return { minted: bookBuy(v, p.outcome, p.amount, p.minOutput, at, p.signature), usdcOut: 0n, market: v };
      if (p.action === 'sell') {
        const s = bookSell(v, p.outcome, p.amount, p.minOutput, at, p.signature);
        return { minted: 0n, usdcOut: s.net, market: v };
      }
      if (p.action === 'redeem') {
        if (v.m.status !== VENUE_STATUS.RESOLVED) throw new VenueRuleError('NotResolved', 'This market has not been resolved yet.');
        if (p.outcome !== v.m.winner) throw new VenueRuleError('NotWinner', 'Only the winning outcome redeems; this one settled at 0.');
        const o = p.outcome - 1;
        v.outcomeShares[o] = (v.outcomeShares[o] ?? 0n) - p.amount;
        v.m = { ...v.m, marketCredits: v.m.marketCredits - p.amount };
        return { minted: 0n, usdcOut: p.amount, market: v };
      }
      if (p.action === 'refund') {
        if (v.m.status !== VENUE_STATUS.CANCELLED) throw new VenueRuleError('NotCancelled', 'Refunds open when a market is cancelled.');
        const out = refundOf(v, p.outcome, p.amount);
        const o = p.outcome - 1;
        v.outcomeShares[o] = (v.outcomeShares[o] ?? 0n) - p.amount;
        v.outcomeCollateral[o] = (v.outcomeCollateral[o] ?? 0n) - out;
        v.traderCollateral -= out;
        v.m = { ...v.m, marketCredits: v.m.marketCredits - out };
        return { minted: 0n, usdcOut: out, market: v };
      }
      if (p.action === 'lp_add') {
        if (v.m.status !== VENUE_STATUS.ACTIVE || at >= v.m.closeTs) throw new VenueRuleError('MarketEnded', 'This market has stopped trading.');
        if (p.amount < MOCK_VENUE_PARAMS.minLiquidity) throw new VenueRuleError('BelowMinLiquidity', `The venue's minimum liquidity is ${Number(MOCK_VENUE_PARAMS.minLiquidity) / 1e6} USDC.`);
        const a = venueMath.addLiquidity(reservesOf(v), v.m.n, v.totalLp, p.amount);
        if (a.lpShares <= 0n || a.lpShares < p.minOutput) throw new VenueRuleError('Slippage', 'Slippage');
        v.reserves = [...a.reserves];
        v.totalLp += a.lpShares;
        v.m = { ...v.m, marketCredits: v.m.marketCredits + p.amount };
        return { minted: a.lpShares, usdcOut: 0n, market: v };
      }
      // LP_WITHDRAW: `outcome` is the LP class spent (0 regular, 1 the creator's founder LP).
      const { out, extra } = lpPayout(v, p.amount, p.outcome, at);
      if (out <= 0n || out < p.minOutput) throw new VenueRuleError('Slippage', 'Slippage');
      v.totalLp -= p.amount;
      if (p.outcome === 1) {
        v.founderLp = (v.founderLp ?? 0n) - p.amount;
        v.creatorPaid = (v.creatorPaid ?? 0n) + extra;
      }
      v.m = { ...v.m, marketCredits: v.m.marketCredits - out };
      return { minted: 0n, usdcOut: out, market: v };
    } catch (e) {
      return refuse(e);
    }
  }, !p.dryRun);
}

/** POST /v1/venue/metadata on the demo venue: the hash, the market id and the PDA MKT_CREATE will create. */
export function mockPostMetadata(metadata: VenueMetadata): { hash: string; market_id: string; market_pda: string; created: boolean; bytes: number } {
  const id = venueIds.marketIdFromMetadata(metadata);
  const hash = hex(venueIds.metadataHash(metadata));
  updateVenue((s) => {
    s.posted[hash] = metadata;
  });
  return { hash, market_id: id.toString(), market_pda: venueIds.marketPda(id).toBase58(), created: true, bytes: venueIds.metadataBytes(metadata).length };
}

// ------------------------------------------------------------------ public instructions (wallet-signed on devnet)

export type MockPublicInstruction =
  | { name: 'vote_outcome'; outcome: number; evidence: string }
  | { name: 'dispute_resolution'; outcome: number }
  | { name: 'finalize_votes' | 'confirm_resolution' | 'settle_market' | 'initiate_escalation' | 'claim_voter_bond' | 'claim_dispute_bond' | 'close_market' | 'cancel_market' | 'finalize_committee_vote' | 'close_committee_vote' }
  | { name: 'committee_vote_resolve'; outcome: number };

/**
 * One public venue instruction on the demo venue, signed by `wallet`. Returns what it paid the wallet (bond claims)
 * or took from it (bonds). `admin` is the demo's admin hand (cancel), as Trust's demo controls play it.
 */
export function mockVenuePublic(market: string, wallet: string, ix: MockPublicInstruction, opts: { admin?: boolean } = {}): { paid: bigint; taken: bigint } {
  const at = now();
  const r = MOCK_VENUE_PARAMS;
  return updateVenue((state) => {
    try {
      const v = findMarket(state, market);
      const key = `${v.pda}:${wallet}`;
      switch (ix.name) {
        case 'vote_outcome': {
          if (state.votes[key]) throw new VenueRuleError('AlreadyVoted', 'This wallet has already voted on this market.');
          if (new TextEncoder().encode(ix.evidence).length > 300) throw new VenueRuleError('EvidenceTooLong', 'Evidence is at most 300 bytes.');
          const out = applyVote(v.m, r, at, ix.outcome);
          v.m = out.market;
          state.votes[key] = { voter: wallet, outcome: ix.outcome, first: out.first, bond: out.bond, votedAt: at, evidence: ix.evidence };
          return { paid: 0n, taken: out.bond };
        }
        case 'finalize_votes':
          v.m = applyFinalizeVotes(v.m, r, at);
          return { paid: 0n, taken: 0n };
        case 'dispute_resolution': {
          const out = applyDispute(v.m, r, at, ix.outcome, wallet);
          v.m = out.market;
          return { paid: 0n, taken: out.bond };
        }
        case 'confirm_resolution':
          v.m = applyConfirm(v.m, r, at);
          return { paid: 0n, taken: 0n };
        case 'settle_market':
          v.m = advance(v.m, r, at);
          return { paid: 0n, taken: 0n };
        case 'close_market': {
          const m = advance(v.m, r, at);
          if (m.status !== VENUE_STATUS.ACTIVE || at < m.closeTs) throw new VenueRuleError('TradingOpen', 'Anyone can close a market once its close time has passed.');
          v.m = { ...m, status: VENUE_STATUS.CLOSED };
          return { paid: 0n, taken: 0n };
        }
        case 'cancel_market': {
          const m = advance(v.m, r, at);
          if (m.status === VENUE_STATUS.CANCELLED && v.m.status !== VENUE_STATUS.CANCELLED) {
            v.m = m;
            return { paid: 0n, taken: 0n };
          }
          if (!opts.admin) throw new VenueRuleError('Unauthorized', 'Only the venue admin can cancel this market now.');
          if (isFinal(m)) throw new VenueRuleError('AlreadyFinal', 'This market is already final.');
          if (m.totalVoters > 0) throw new VenueRuleError('VoteInProgress', 'A bonded vote exists, so the admin cannot cancel.');
          v.m = { ...m, status: VENUE_STATUS.CANCELLED, flags: m.flags | FLAG.RESOLVED_BY_ADMIN };
          return { paid: 0n, taken: 0n };
        }
        case 'initiate_escalation':
          v.m = applyEscalation(v.m, r, at);
          return { paid: 0n, taken: 0n };
        case 'claim_voter_bond': {
          const vote = state.votes[key];
          if (!vote) throw new VenueRuleError('AccountNotInitialized', 'This wallet has no vote on this market, or already claimed it.');
          v.m = advance(v.m, r, at);
          const paid = voterClaim(v.m, vote);
          if (v.m.status === VENUE_STATUS.CANCELLED) v.m = { ...v.m, bondPool: v.m.bondPool - vote.bond };
          else if (vote.outcome === v.m.winner) {
            const reward = voterReward(v.m, vote.bond);
            v.m = bookWinningClaim({ ...v.m, resolverReward: v.m.resolverReward - reward }, vote.bond, paid - vote.bond - reward);
          }
          delete state.votes[key];
          return { paid, taken: 0n };
        }
        case 'claim_dispute_bond': {
          v.m = advance(v.m, r, at);
          if (v.m.disputer !== wallet) throw new VenueRuleError('NotDisputer', 'Only the disputer claims the dispute bond.');
          const paid = disputeClaim(v.m);
          if (v.m.status === VENUE_STATUS.CANCELLED) v.m = { ...v.m, bondPool: v.m.bondPool - v.m.disputeBond };
          else {
            const reward = voterReward(v.m, v.m.disputeBond);
            v.m = bookWinningClaim({ ...v.m, resolverReward: v.m.resolverReward - reward }, v.m.disputeBond, paid - v.m.disputeBond - reward);
          }
          v.m = { ...v.m, disputeClaimed: true };
          return { paid, taken: 0n };
        }
        case 'committee_vote_resolve': {
          const committee = mockVenueCommittee(wallet);
          if (!committee.members.includes(wallet)) throw new VenueRuleError('NotCommitteeMember', 'Only committee members vote here.');
          const m = advance(v.m, r, at);
          if (m.status !== VENUE_STATUS.DISPUTED || m.escalationTier !== TIER_COMMITTEE || (m.flags & FLAG.COMMITTEE_FINALIZED) !== 0) {
            throw new VenueRuleError('WrongStage', 'This market is not waiting for the committee.');
          }
          if (ix.outcome < 1 || ix.outcome > m.n) throw new VenueRuleError('BadOutcome', 'That outcome is not one of this market’s.');
          if (state.cvotes[key] !== undefined) throw new VenueRuleError('AlreadyVoted', 'This member has already voted on this market.');
          v.m = m;
          state.cvotes[key] = ix.outcome;
          return { paid: 0n, taken: 0n };
        }
        case 'finalize_committee_vote': {
          const m = advance(v.m, r, at);
          if (m.status !== VENUE_STATUS.DISPUTED || m.escalationTier !== TIER_COMMITTEE) throw new VenueRuleError('WrongStage', 'This market is not waiting for the committee.');
          const committee = mockVenueCommittee(wallet);
          const tally = new Map<number, number>();
          for (const member of committee.members) {
            const o = state.cvotes[`${v.pda}:${member}`];
            if (o !== undefined) tally.set(o, (tally.get(o) ?? 0) + 1);
          }
          const ranked = [...tally.entries()].sort((a, b) => b[1] - a[1]);
          const top = ranked[0];
          if (!top || top[1] < committee.quorum) throw new VenueRuleError('NoQuorum', 'The committee has not reached its quorum yet.');
          if (ranked[1] && ranked[1][1] === top[1]) throw new VenueRuleError('NoMajority', 'The committee is tied.');
          v.m = advance({ ...m, committeeOutcome: top[0], committeeAt: at, flags: m.flags | FLAG.COMMITTEE_FINALIZED }, r, at);
          return { paid: 0n, taken: 0n };
        }
        case 'close_committee_vote': {
          if (state.cvotes[key] === undefined) throw new VenueRuleError('AccountNotInitialized', 'This member has no committee vote here.');
          if (!isFinal(advance(v.m, r, at))) throw new VenueRuleError('NotFinal', 'The committee vote closes once the market is final.');
          delete state.cvotes[key];
          return { paid: 0n, taken: 0n };
        }
      }
    } catch (e) {
      return refuse(e);
    }
  });
}
