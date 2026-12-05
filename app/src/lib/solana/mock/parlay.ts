// The demo parlay pool (?source=mock): the house pool, the approved legs, quotes and tickets, simulated in this browser
// so the parlay pages run offline. It answers what /v1/venue/parlay, /legs, /quote and /tickets/:address answer on
// devnet, in the same shapes, and applies the program's checks in the program's order with the SDK's twin of its
// maths (packages/sdk/src/venue/parlay.ts): minimum stake, leg approval and status, leg odds less the house margin,
// combined odds, slippage, the largest payout, 110 % pool backing, each leg's cap of its depth, and the aggregate cap
// on what a market's open tickets pay together.
//
// The legs are the demo venue's seeded markets (mock/venue.ts), approved as legs while they trade. A ticket settles
// from its legs' markets on read, as PARLAY_CLAIM settles it on use: any lost leg loses, any open leg keeps it active,
// a cancelled leg (and no lost one) refunds the stake, and every leg won pays the payout less the 2 % win fee.
import type { ParlayLeg, ParlayLegState, ParlayPoolResponse, ParlayQuoteResponse, ParlayStatus, ParlayTicketResponse, VenueMarketSummary } from '@veiled/sdk/api/types';
import { DataError } from '../errors';
import { venueIds, venueParlay } from '../venue-sdk';
import { mockChain } from './chain';
import { mockConfig } from './source';
import { mockVenueMarkets } from './venue';

const now = () => Math.floor(Date.now() / 1000);
const BPS = 10_000n;
/** Legs close to the market's close are refused (the relayer's RELAYER_MARKET_END_MARGIN_SEC on devnet). */
const END_MARGIN = 60;

/**
 * The demo pool's limits: the program defaults, with a leg cap a demo stake fits under, the 3 % house margin mainnet
 * uses, and open tickets on one market paying at most its whole depth together.
 */
export const MOCK_PARLAY = {
  funding: 300_000_000n,
  minStake: 100_000n,
  maxPayout: 100_000_000n,
  feeBps: 200,
  defaultLegCapBps: 2_000,
  maxCombinedOddsBps: 10_000_000n,
  minLegs: 2,
  maxLegs: 4,
  legMarginBps: 300,
  legExposureCapBps: 10_000,
} as const;

interface StoredTicket {
  address: string;
  ticketId: string;
  assetId: string;
  legs: { marketId: string; market: string; outcome: number; oddsBps: string }[];
  stake: string;
  payout: string;
  combined: string;
  createdTs: number;
  createdSlot: number;
  claimed: boolean;
  settledTs: number;
}

interface MockParlayState {
  tickets: Record<string, StoredTicket>;
  /** USDC paid out by claims, and the win fees kept. */
  paid: string;
  fees: string;
}

function mockParlay(): MockParlayState {
  const raw = (mockChain.get() as { parlay?: MockParlayState }).parlay;
  return { tickets: raw?.tickets ?? {}, paid: raw?.paid ?? '0', fees: raw?.fees ?? '0' };
}

function updateParlay<T>(fn: (p: MockParlayState) => T): T {
  const p = mockParlay();
  const out = fn(p);
  mockChain.update((s) => {
    (s as { parlay?: MockParlayState }).parlay = p;
  });
  return out;
}

// ------------------------------------------------------------------ legs

/** The seeded venue markets are the approved legs (a market created in this browser is not, as on devnet). */
const approved = (m: VenueMarketSummary) => m.metadata?.question !== undefined && SEEDED_QUESTIONS.has(m.metadata.question);
const SEEDED_QUESTIONS = new Set([
  'Which chain settles the most stablecoin volume in December 2026?',
  'Will an open-weights model top the LMArena text leaderboard before February 2027?',
]);
const reservesOf = (m: VenueMarketSummary) => [0, 1, 2, 3].map((k) => BigInt(m.reserves[k] ?? '0')) as [bigint, bigint, bigint, bigint];
const open = (m: VenueMarketSummary, at = now()) => m.status === 'active' && at < m.close_ts - END_MARGIN;

/** What a room under the aggregate cap reads as: `depth × cap` less the market's open payouts, 0 when at or over it. */
function roomOf(depth: bigint, exposure: bigint): bigint {
  const cap = venueParlay.legExposureCap(depth, BigInt(MOCK_PARLAY.legExposureCapBps));
  return cap > exposure ? cap - exposure : 0n;
}

function legOf(m: VenueMarketSummary): ParlayLeg {
  const reserves = reservesOf(m);
  const depth = venueParlay.legDepth(reserves, m.n);
  const exposure = marketExposure(mockParlay(), m.market_id);
  return {
    market_id: m.market_id,
    market: m.market,
    n: m.n,
    close_ts: m.close_ts,
    cap_bps: MOCK_PARLAY.defaultLegCapBps,
    own_cap: false,
    depth: depth.toString(),
    max_payout: ((depth * BigInt(MOCK_PARLAY.defaultLegCapBps)) / BPS).toString(),
    exposure: exposure.toString(),
    exposure_room: roomOf(depth, exposure).toString(),
    outcomes: Array.from({ length: m.n }, (_, i) => {
      const fair = venueParlay.legOddsBps(reserves, m.n, i + 1);
      const odds = venueParlay.marginOdds(fair, BigInt(MOCK_PARLAY.legMarginBps));
      const eligible = fair > venueParlay.ODDS_PRECISION && fair <= venueParlay.MAX_LEG_ODDS && odds > venueParlay.ODDS_PRECISION;
      return { outcome: i + 1, odds_bps: odds.toString(), fair_odds_bps: fair.toString(), eligible };
    }),
    reserves: m.reserves,
    metadata: m.metadata,
  };
}

export function mockParlayLegs(): ParlayLeg[] {
  return mockVenueMarkets()
    .filter((m) => approved(m) && open(m))
    .sort((a, b) => a.close_ts - b.close_ts)
    .map(legOf);
}

// ------------------------------------------------------------------ pool

function exposure(p: MockParlayState): bigint {
  return Object.values(p.tickets)
    .filter((t) => !t.claimed && settle(t).status !== 'lost')
    .reduce((s, t) => s + BigInt(t.payout), 0n);
}

/** `Market.parlay_exposure`: the payouts of the open (unsettled) tickets with this market as a leg. */
function marketExposure(p: MockParlayState, marketId: string): bigint {
  return Object.values(p.tickets)
    .filter((t) => !t.claimed && settle(t).status === 'active' && t.legs.some((l) => l.marketId === marketId))
    .reduce((s, t) => s + BigInt(t.payout), 0n);
}

function poolBalance(p: MockParlayState): bigint {
  const staked = Object.values(p.tickets).reduce((s, t) => s + BigInt(t.stake), 0n);
  return MOCK_PARLAY.funding + staked - BigInt(p.paid) - BigInt(p.fees);
}

export function mockParlayPool(): ParlayPoolResponse {
  const p = mockParlay();
  const pool = poolBalance(p);
  const exp = exposure(p);
  const reserved = (exp * 11_000n + BPS - 1n) / BPS;
  const tickets = Object.values(p.tickets);
  return {
    address: venueIds.parlayGlobalsPda().toBase58(),
    enabled: true,
    paused: false,
    pool: pool.toString(),
    exposure: exp.toString(),
    fees: p.fees,
    reserved: reserved.toString(),
    headroom: (pool > reserved ? pool - reserved : 0n).toString(),
    min_stake: MOCK_PARLAY.minStake.toString(),
    max_payout: MOCK_PARLAY.maxPayout.toString(),
    fee_bps: MOCK_PARLAY.feeBps,
    default_leg_cap_bps: MOCK_PARLAY.defaultLegCapBps,
    max_combined_odds_bps: MOCK_PARLAY.maxCombinedOddsBps.toString(),
    min_legs: MOCK_PARLAY.minLegs,
    max_legs: MOCK_PARLAY.maxLegs,
    leg_margin_bps: MOCK_PARLAY.legMarginBps,
    leg_exposure_cap_bps: MOCK_PARLAY.legExposureCapBps,
    tickets: String(tickets.length),
    active_tickets: String(tickets.filter((t) => settle(t).status === 'active').length),
    slot: mockChain.get().slot,
    read_at: now(),
  };
}

// ------------------------------------------------------------------ quote and buy

/** The SDK twin's error codes as the program names them (as services/api venue/parlay.ts maps them). */
const PROGRAM_NAME: Record<string, string> = {
  LegCount: 'ParlayLegCount', DuplicateLeg: 'ParlayDuplicateLeg', LegOdds: 'ParlayLegOdds', CombinedOdds: 'ParlayCombinedOdds',
  MaxPayout: 'ParlayMaxPayout', PoolCapacity: 'ParlayPoolCapacity', LegLiquidity: 'ParlayLegLiquidity', MinStake: 'ParlayMinStake',
  BadOutcome: 'BadOutcome', Slippage: 'Slippage', LegOddsTooLow: 'ParlayLegOddsTooLow', LegExposure: 'ParlayLegExposure',
};

type Slip = readonly { marketId: bigint | string; outcome: number }[];

/** The slip priced and checked as PARLAY_BUY checks it now; `refusal` is the program error a buy would fail with. */
export function mockParlayQuote(q: { legs: Slip; stake: bigint; minPayout?: bigint; slippageBps?: number }): ParlayQuoteResponse {
  const p = mockParlay();
  const pool = poolBalance(p);
  const exp = exposure(p);
  const markets = new Map(mockVenueMarkets().map((m) => [m.market_id, m]));
  const slip = q.legs.map((l) => ({ id: l.marketId.toString(), outcome: l.outcome, m: markets.get(l.marketId.toString()) }));
  const slippage = q.slippageBps ?? 100;
  const fee = BigInt(mockConfig().minFee);
  const base = {
    stake: q.stake.toString(),
    fee_bps: MOCK_PARLAY.feeBps,
    leg_margin_bps: MOCK_PARLAY.legMarginBps,
    slippage_bps: slippage,
    pool: pool.toString(),
    exposure: exp.toString(),
    slot: mockChain.get().slot,
    read_at: now(),
  };
  const empty = { combined_odds_bps: null, payout: null, fee_if_won: null, net_if_won: null, max_stake: null, min_payout: null, relayer_fee: null, out_amount: null };
  const legsOut = (priced?: { oddsBps: bigint; depth: bigint }[]) =>
    slip.map((l, i) => ({
      market_id: l.id,
      market: l.m?.market ?? venueIds.marketPda(BigInt(l.id)).toBase58(),
      outcome: l.outcome,
      odds_bps: priced?.[i]?.oddsBps.toString() ?? null,
      depth: priced?.[i]?.depth.toString() ?? null,
      cap_bps: priced ? MOCK_PARLAY.defaultLegCapBps : null,
      max_payout: priced ? (((priced[i]?.depth ?? 0n) * BigInt(MOCK_PARLAY.defaultLegCapBps)) / BPS).toString() : null,
      exposure: priced ? marketExposure(p, l.id).toString() : null,
      exposure_room: priced ? roomOf(priced[i]?.depth ?? 0n, marketExposure(p, l.id)).toString() : null,
    }));
  const refuse = (refusal: string, leg: number | null, priced?: { oddsBps: bigint; depth: bigint }[], numbers: Partial<ParlayQuoteResponse> = {}): ParlayQuoteResponse => ({
    ok: false, refusal, refusal_code: refusal, refusal_leg: leg, ...base, ...empty, ...numbers, legs: legsOut(priced),
  });
  if (q.stake < MOCK_PARLAY.minStake) return refuse('ParlayMinStake', null);
  if (slip.length < MOCK_PARLAY.minLegs || slip.length > MOCK_PARLAY.maxLegs) return refuse('ParlayLegCount', null);
  for (let i = 0; i < slip.length; i++) {
    const l = slip[i]!;
    if (!l.m) return refuse('MarketMismatch', i);
    if (slip.findIndex((x) => x.id === l.id) !== i) return refuse('ParlayDuplicateLeg', i);
    if (!approved(l.m)) return refuse('ParlayLegNotApproved', i);
    if (!open(l.m)) return refuse('ParlayLegClosed', i);
  }
  const input = {
    stake: q.stake,
    legs: slip.map((l) => ({
      marketId: BigInt(l.id), outcome: l.outcome, reserves: reservesOf(l.m!), numOutcomes: l.m!.n, exposure: marketExposure(p, l.id),
    })),
    pool,
    exposure: exp,
    config: {
      minStake: MOCK_PARLAY.minStake, maxPayout: MOCK_PARLAY.maxPayout, feeBps: BigInt(MOCK_PARLAY.feeBps), maxCombinedOddsBps: MOCK_PARLAY.maxCombinedOddsBps,
      legPayoutBps: BigInt(MOCK_PARLAY.defaultLegCapBps), legMarginBps: BigInt(MOCK_PARLAY.legMarginBps), legExposureCapBps: BigInt(MOCK_PARLAY.legExposureCapBps),
    },
  };
  let quote: ReturnType<typeof venueParlay.quoteParlay>;
  try {
    quote = venueParlay.quoteParlay(input);
  } catch (e) {
    const code = e instanceof venueParlay.ParlayError ? e.code : 'Overflow';
    return refuse(PROGRAM_NAME[code] ?? 'Overflow', null);
  }
  const minPayout = q.minPayout ?? (quote.potentialPayout * (BPS - BigInt(slippage))) / BPS;
  const numbers: Partial<ParlayQuoteResponse> = {
    combined_odds_bps: quote.combinedOddsBps.toString(),
    payout: quote.potentialPayout.toString(),
    fee_if_won: quote.feeIfWon.toString(),
    net_if_won: quote.netIfWon.toString(),
    max_stake: quote.maxStake.toString(),
    min_payout: minPayout.toString(),
    relayer_fee: fee.toString(),
    out_amount: (q.stake + fee).toString(),
  };
  try {
    venueParlay.checkParlayBuy({ ...input, minPayout });
  } catch (e) {
    const code = e instanceof venueParlay.ParlayError ? e.code : 'Overflow';
    return refuse(PROGRAM_NAME[code] ?? 'Overflow', null, quote.legs, numbers);
  }
  return { ok: true, refusal: null, refusal_code: null, refusal_leg: null, ...base, ...empty, ...numbers, legs: legsOut(quote.legs) };
}

const words = (refusal: string): never => {
  throw new DataError('relayer-refused', `The venue would refuse this parlay (${refusal}).`, `${refusal}. Nothing was spent.`);
};

/** PARLAY_BUY on the demo pool: the ticket the planner derived, its stake (after the relayer fee) and min payout. */
export function mockParlayBuy(p: { ticket: string; ticketId: string; assetId: string; legs: Slip; stake: bigint; minPayout: bigint; dryRun?: boolean }): bigint {
  const q = mockParlayQuote({ legs: p.legs, stake: p.stake, minPayout: p.minPayout });
  if (!q.ok || !q.payout) return words(q.refusal ?? 'Overflow');
  if (mockParlay().tickets[p.ticket]) return words('ParlayTicketExists');
  const payout = BigInt(q.payout);
  if (p.dryRun) return payout;
  updateParlay((s) => {
    s.tickets[p.ticket] = {
      address: p.ticket,
      ticketId: p.ticketId,
      assetId: p.assetId,
      legs: q.legs.map((l) => ({ marketId: l.market_id, market: l.market, outcome: l.outcome, oddsBps: l.odds_bps ?? '0' })),
      stake: p.stake.toString(),
      payout: payout.toString(),
      combined: q.combined_odds_bps ?? '0',
      createdTs: now(),
      createdSlot: mockChain.get().slot,
      claimed: false,
      settledTs: 0,
    };
  });
  return payout;
}

// ------------------------------------------------------------------ tickets

function legState(t: StoredTicket['legs'][number], markets: Map<string, VenueMarketSummary>): { state: ParlayLegState; status: VenueMarketSummary['status'] | null; winner: number } {
  const m = markets.get(t.marketId);
  if (!m) return { state: 'pending', status: null, winner: 0 };
  if (m.status === 'resolved') return { state: m.winner === t.outcome ? 'won' : 'lost', status: m.status, winner: m.winner ?? 0 };
  if (m.status === 'cancelled') return { state: 'cancelled', status: m.status, winner: 0 };
  return { state: 'pending', status: m.status, winner: 0 };
}

const STATE_NUMBER: Record<ParlayLegState, number> = { pending: 0, won: 1, lost: 2, cancelled: 3 };
const STATUS_NAME: Record<number, ParlayStatus> = { 1: 'active', 2: 'won', 3: 'lost', 4: 'cancelled' };

function settle(t: StoredTicket): { status: ParlayStatus; legs: ReturnType<typeof legState>[] } {
  const markets = new Map(mockVenueMarkets().map((m) => [m.market_id, m]));
  const legs = t.legs.map((l) => legState(l, markets));
  return { status: STATUS_NAME[venueParlay.parlaySettleStatus(legs.map((l) => STATE_NUMBER[l.state]))] ?? 'active', legs };
}

function ticketOf(t: StoredTicket): ParlayTicketResponse {
  const s = settle(t);
  const paid = !t.claimed && (s.status === 'won' || s.status === 'cancelled')
    ? venueParlay.parlayClaimAmount(s.status === 'won' ? venueParlay.PARLAY_WON : venueParlay.PARLAY_CANCELLED, BigInt(t.payout), BigInt(t.stake), BigInt(MOCK_PARLAY.feeBps))
    : null;
  const refusal = t.claimed ? 'ParlayAlreadyClaimed' : s.status === 'lost' ? 'TicketLost' : s.status === 'active' ? 'ParlayNotFinal' : null;
  return {
    address: t.address,
    ticket_id: t.ticketId,
    asset_id: t.assetId,
    n: t.legs.length,
    legs: t.legs.map((l, i) => ({ market_id: l.marketId, market: l.market, outcome: l.outcome, odds_bps: l.oddsBps, market_status: s.legs[i]?.status ?? null, winner: s.legs[i]?.winner ?? 0, state: s.legs[i]?.state ?? 'pending' })),
    stake: t.stake,
    payout: t.payout,
    combined_odds_bps: t.combined,
    fee_bps: MOCK_PARLAY.feeBps,
    status: t.claimed ? s.status : 'active',
    settled_status: s.status,
    claimed: t.claimed,
    created_ts: t.createdTs,
    created_slot: t.createdSlot,
    settled_ts: t.settledTs,
    claim: {
      claimable: refusal === null,
      paid: paid?.toString() ?? null,
      fee: s.status === 'won' && paid !== null ? (BigInt(t.payout) - paid).toString() : s.status === 'cancelled' ? '0' : null,
      refusal,
      refusal_code: refusal,
    },
    read_at: now(),
  };
}

/** One demo ticket by PDA or 64-hex ticket id, or null (none, or closed after its claim, as on devnet: a 404). */
export function mockParlayTicket(id: string): ParlayTicketResponse | null {
  const t = Object.values(mockParlay().tickets).find((x) => x.address === id || x.ticketId === id);
  return t && !t.claimed ? ticketOf(t) : null;
}

/** PARLAY_CLAIM: the whole ticket note (`amount` = the payout); returns the USDC paid before the relayer fee. */
export function mockParlayClaim(p: { ticket: string; amount: bigint; dryRun?: boolean }): bigint {
  const t = mockParlay().tickets[p.ticket];
  if (!t) return words('ParlayBadTicket');
  if (p.amount !== BigInt(t.payout)) return words('ParlayWrongAmount');
  const view = ticketOf(t);
  if (!view.claim.claimable || view.claim.paid === null) return words(view.claim.refusal ?? 'ParlayNotFinal');
  const paid = BigInt(view.claim.paid);
  if (p.dryRun) return paid;
  updateParlay((s) => {
    const x = s.tickets[p.ticket]!;
    x.claimed = true;
    x.settledTs = now();
    s.paid = (BigInt(s.paid) + paid).toString();
    s.fees = (BigInt(s.fees) + BigInt(view.claim.fee ?? '0')).toString();
  });
  return paid;
}
