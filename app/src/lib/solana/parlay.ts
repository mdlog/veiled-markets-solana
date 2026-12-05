// Parlays on the venue's house pool (veiled_venue, actions 14–15): the pool, the approved legs and the live quote from
// /v1/venue/parlay/*, and private buys and claims through the engine (kind-5 ticket notes). In demo mode
// (?source=mock) the same reads come from the demo pool (mock/parlay.ts).
//
// NEAR-origin: src/lib/near/parlay.ts (same exported names). On NEAR the contract priced every leg from the live FPMM
// pools and kept the ticket by id. On Solana a ticket is a Ticket PDA derived from the legs and the first spent note's
// nullifier; it carries no owner: the kind-5 note (asset = the ticket's asset id, amount = the payout) is the claim
// right. The buy follows scripts/devnet/parlay-smoke.mts: quote, plan with `parlay.legs`, prove, relay with `market` =
// the ticket and `legs`, then find the kind-5 note. The ticket address is stored with the note's asset in this browser
// at buy time; another browser finds it from the note's leaf (the indexer records the venue account a leaf names).
import type { ParlayLeg, ParlayPoolResponse, ParlayQuoteResponse, ParlayTicketResponse } from '@veiled/sdk/api/types';
import { createApi, toDataError } from './api';
import { KIND, TOKEN } from './config';
import { DataError } from './errors';
import { getEngine, VENUE_REFUSAL_TEXT } from './engine';
import { isMockData } from './mode';
import { cachedView, invalidateViews } from './rpc';
import { mockParlayLegs, mockParlayPool, mockParlayQuote, mockParlayTicket } from './mock/parlay';
import { noteKeys, refreshNotes, type Note, type PrivateStep } from './private';
import { ContractRefusal } from './relayer';
import { listVenueMarkets, venueDisplay } from './venue';

const api = createApi();

async function call<T>(path: string, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    throw toDataError(e, path);
  }
}

export const PARLAY_STATUS = { ACTIVE: 1, WON: 2, LOST: 3, CANCELLED: 4 } as const;
export const LEG_STATE = { PENDING: 0, WON: 1, LOST: 2, CANCELLED: 3 } as const;

export interface LegArg {
  market_id: string;
  outcome: number;
}

export interface NearParlayLeg {
  market_id: string;
  outcome: number;
  odds_bps: string;
  state: number;
}

export interface NearParlay {
  id: string;
  token_type: number;
  num_legs: number;
  legs: NearParlayLeg[];
  stake: string;
  combined_odds_bps: string;
  potential_payout: string;
  status: number;
  settle_status: number;
  created_at: string;
  settled_at: string;
  claimed: boolean;
}

export interface NearParlayPool {
  pool: string[];
  exposure: string[];
  min_stake: string;
  max_payout: string;
  fee_bps: string;
  max_combined_odds_bps: string;
  max_leg_odds_bps: string;
  safety_bps: string;
  leg_payout_bps?: string;
  /** The house margin each leg is sold at, bps of its fair odds (0 = fair odds). */
  leg_margin_bps?: string;
  paused: boolean;
  count: string;
}

export interface ParlayQuote {
  /** The odds each leg is sold at: its fair odds less the house margin (what the ticket stores and pays). */
  leg_odds_bps: string[];
  combined_odds_bps: string;
  potential_payout: string;
  fee_if_won: string;
  net_if_won: string;
  max_stake: string;
  /** The house margin per leg, bps of its fair odds. */
  leg_margin_bps: number;
}

/** One ticket this wallet owns, with what the pages show around it. */
export interface OwnedParlay {
  parlay: NearParlay;
  /** The ticket note is unspent (not yet claimed by this wallet). */
  unclaimed: boolean;
  questions: string[];
  outcomeLabels: string[];
  marketTokens: number[];
}

/** A parlay this wallet placed, as the confirm modal reports it. */
export interface PlacedParlay {
  txHash: string;
  parlayId: string;
  grossPayout: bigint;
}

/** The venue's refusal of a parlay in plain words (the program's error name, as /quote and /tickets give it). */
export function parlayRefusalText(name: string | null | undefined): string {
  return (name && VENUE_REFUSAL_TEXT[name]) || (name ? `The venue would refuse this parlay (${name}).` : 'The venue would refuse this parlay now.');
}

/** The contract's own words for a parlay error code (ERR_…), when it gives one. */
export function parlayErrorText(err: unknown): string {
  if (err instanceof DataError) return err.detail && !/Nothing was spent/.test(err.message) ? `${err.message} ${err.detail}` : err.message;
  return err instanceof Error ? err.message : String(err);
}

/** Status name the parlay pages use, from what settlement gives now (the venue settles on claim). */
export function parlayStatusName(p: NearParlay): 'active' | 'won' | 'lost' | 'cancelled' {
  const s = p.status === PARLAY_STATUS.ACTIVE ? p.settle_status : p.status;
  return s === PARLAY_STATUS.WON ? 'won' : s === PARLAY_STATUS.LOST ? 'lost' : s === PARLAY_STATUS.CANCELLED ? 'cancelled' : 'active';
}

// ------------------------------------------------------------------ reads

/** The house pool (ParlayGlobals) as the API serves it. */
export function readParlayPool(): Promise<ParlayPoolResponse> {
  if (isMockData()) return Promise.resolve(mockParlayPool());
  return cachedView('parlay:pool', 5000, () => call('/v1/venue/parlay', () => api.parlayPool()));
}

/** The markets a slip may use now (approved, active, open), soonest close first. */
export function listParlayLegs(): Promise<ParlayLeg[]> {
  if (isMockData()) return Promise.resolve(mockParlayLegs());
  return cachedView('parlay:legs', 5000, async () => {
    const out: ParlayLeg[] = [];
    for (let offset = 0; offset < 1000; offset += 200) {
      const page = await call('/v1/venue/parlay/legs', () => api.parlayLegs({ offset, limit: 200 }));
      out.push(...page.legs);
      if (out.length >= page.count || page.legs.length < 200) break;
    }
    return out;
  });
}

/** The slip priced now; `refusal` names what a buy would fail with. */
export function readParlayQuote(legs: readonly { marketId: string; outcome: number }[], stake: bigint, slippageBps = 200): Promise<ParlayQuoteResponse> {
  if (isMockData()) return Promise.resolve(mockParlayQuote({ legs, stake, slippageBps }));
  return call('/v1/venue/parlay/quote', () => api.parlayQuote({ legs, stake, slippageBps }));
}

/** One ticket by PDA, or null (none, or closed after its claim). */
export function readParlayTicket(address: string): Promise<ParlayTicketResponse | null> {
  if (isMockData()) return Promise.resolve(mockParlayTicket(address));
  return cachedView(`parlay:ticket:${address}`, 3000, async () => {
    try {
      return await call(`/v1/venue/parlay/tickets/${address}`, () => api.parlayTicket(address));
    } catch (e) {
      if (e instanceof DataError && (e.code === 'not-found' || /ticket_not_found|not_a_parlay_ticket/i.test(e.detail ?? ''))) return null;
      throw e;
    }
  });
}

export function invalidateParlays(): void {
  invalidateViews('parlay:');
}

/** The pool in the NEAR view's shape (one collateral, USDC, in the USDC slot). */
export async function getParlayPool(): Promise<NearParlayPool> {
  const p = await readParlayPool();
  const slot = (x: string) => {
    const out = ['0', '0', '0', '0'];
    out[TOKEN.USDCX] = x;
    return out;
  };
  return {
    pool: slot(p.pool),
    exposure: slot(p.exposure),
    min_stake: p.min_stake,
    max_payout: p.max_payout,
    fee_bps: String(p.fee_bps),
    max_combined_odds_bps: p.max_combined_odds_bps,
    max_leg_odds_bps: '1000000',
    safety_bps: '11000',
    leg_payout_bps: String(p.default_leg_cap_bps),
    leg_margin_bps: String(p.leg_margin_bps ?? 0),
    paused: p.paused || !p.enabled,
    count: p.tickets,
  };
}

/**
 * The live quote in the NEAR view's shape. A slip the venue would refuse throws ContractRefusal with the refusal in
 * plain words (the slip and checkout show it as is).
 */
export async function quoteParlay(_token: number, stake: bigint, legs: { marketId: string; outcome: number }[]): Promise<ParlayQuote> {
  const q = await readParlayQuote(legs, stake);
  // A stake above max_stake is the caller's to show (the slip shows the limit); a refusal of the legs is not.
  const stakeOnly = ['ParlayMaxPayout', 'ParlayPoolCapacity', 'ParlayLegLiquidity', 'ParlayLegExposure', 'ParlayMinStake', 'Slippage'];
  if (!q.ok && (!q.combined_odds_bps || !stakeOnly.includes(q.refusal ?? ''))) throw new ContractRefusal(parlayRefusalText(q.refusal));
  return {
    leg_odds_bps: q.legs.map((l) => l.odds_bps ?? '0'),
    combined_odds_bps: q.combined_odds_bps ?? '0',
    potential_payout: q.payout ?? '0',
    fee_if_won: q.fee_if_won ?? '0',
    net_if_won: q.net_if_won ?? '0',
    max_stake: q.max_stake ?? '0',
    leg_margin_bps: q.leg_margin_bps ?? 0,
  };
}

// ------------------------------------------------------------------ tickets this browser bought

const TICKETS_KEY = 'veiled:parlay-tickets:v1';

/** asset id → ticket PDA, stored at buy time (the note's asset is the ticket's; the leaf names the PDA too). */
function storedTickets(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(TICKETS_KEY) ?? '{}') as Record<string, string>;
  } catch {
    return {};
  }
}

export function rememberTicket(assetId: string, ticket: string): void {
  try {
    localStorage.setItem(TICKETS_KEY, JSON.stringify({ ...storedTickets(), [assetId]: ticket }));
  } catch {
    // Storage blocked: the note's leaf still names the ticket.
  }
}

/** The ticket PDA a kind-5 note is the claim right of: its leaf's venue account, else the one stored at buy time. */
export const ticketOfNote = (n: Pick<Note, 'asset' | 'market'>): string | null => n.market ?? storedTickets()[n.asset.toString()] ?? null;

// ------------------------------------------------------------------ the NEAR view of a ticket

const STATUS_NUMBER = { active: 1, won: 2, lost: 3, cancelled: 4 } as const;
const STATE_NUMBER = { pending: 0, won: 1, lost: 2, cancelled: 3 } as const;

function nearParlayOf(t: ParlayTicketResponse): NearParlay {
  return {
    id: t.address,
    token_type: TOKEN.USDCX,
    num_legs: t.n,
    legs: t.legs.map((l) => ({ market_id: l.market_id, outcome: l.outcome, odds_bps: l.odds_bps, state: STATE_NUMBER[l.state] })),
    stake: t.stake,
    combined_odds_bps: t.combined_odds_bps,
    potential_payout: t.payout,
    status: STATUS_NUMBER[t.status],
    settle_status: STATUS_NUMBER[t.settled_status],
    created_at: String(t.created_ts),
    settled_at: String(t.settled_ts),
    claimed: t.claimed,
  };
}

/** A ticket by PDA in the NEAR view's shape, or null. */
export async function getNearParlay(id: string | number | bigint): Promise<NearParlay | null> {
  const t = await readParlayTicket(String(id));
  return t ? nearParlayOf(t) : null;
}

/** The unspent ticket note for a parlay (ticket PDA), if this account holds it. */
export async function ticketNote(parlayId: string): Promise<Note | null> {
  const notes = await refreshNotes(true);
  const t = await readParlayTicket(parlayId).catch(() => null);
  return notes.find((n) => n.kind === KIND.PARLAY && n.status === 'unspent' && (ticketOfNote(n) === parlayId || (t !== null && n.asset.toString() === t.asset_id))) ?? null;
}

const stepOf = (id: string): PrivateStep =>
  id === 'relay' || id === 'confirm' ? 'relaying' : id === 'prove' || id === 'witness' || id === 'download' || id === 'verify' ? 'proving' : 'syncing';

/**
 * Places a parlay privately: the stake (plus the relayer fee) comes from the private balance, the proof is built here,
 * and the relayer submits it. The wallet signs nothing. `minPayout` is checked against the fresh quote: the buy binds
 * the quote's own slippage floor, never less than the caller's.
 */
export async function placeParlay(params: {
  token: number;
  stake: bigint;
  legs: { marketId: string; outcome: number }[];
  minPayout: bigint;
  onStep?: (s: PrivateStep) => void;
}): Promise<PlacedParlay> {
  try {
    const engine = await getEngine();
    params.onStep?.('unlocking');
    const keys = await noteKeys();
    params.onStep?.('syncing');
    const snapshot = await engine.sync(keys, keys.wallet);
    const q = await readParlayQuote(params.legs, params.stake);
    if (q.payout && BigInt(q.payout) < params.minPayout) throw new ContractRefusal(parlayRefusalText('Slippage'));
    const r = await engine.parlay(
      { keys, wallet: keys.wallet, snapshot, action: 'buy', legs: params.legs, stake: params.stake, slippageBps: 200 },
      (e) => params.onStep?.(stepOf(e.step)),
    );
    rememberTicket(r.assetId, r.ticket);
    invalidateParlays();
    // As parlay-smoke: find the kind-5 note (amount = the payout) once the indexer has the leaves.
    let payout = r.payout ?? 0n;
    for (let i = 0; i < 6; i++) {
      const note = (await refreshNotes(false).catch(() => [] as Note[])).find((n) => n.kind === KIND.PARLAY && n.asset.toString() === r.assetId && n.status === 'unspent');
      if (note) {
        payout = note.amount;
        break;
      }
      await new Promise((res) => setTimeout(res, isMockData() ? 100 : 2000));
    }
    params.onStep?.('done');
    return { txHash: r.signature, parlayId: r.ticket, grossPayout: payout };
  } catch (err) {
    throw err instanceof ContractRefusal ? err : new Error(parlayErrorText(err));
  }
}

/** Claims a won parlay (payout − fee) or a cancelled one (the stake) into the private balance. */
export async function claimParlay(parlayId: string, onStep?: (s: PrivateStep) => void): Promise<{ txHash: string; amount: bigint }> {
  const note = await ticketNote(parlayId);
  if (!note) throw new Error('The private ticket for this parlay is not in this wallet, or it was already claimed.');
  const t = await readParlayTicket(parlayId);
  if (!t) throw new Error('This ticket is not on this cluster (or it was already claimed).');
  if (!t.claim.claimable) throw new ContractRefusal(parlayRefusalText(t.claim.refusal));
  try {
    const engine = await getEngine();
    onStep?.('unlocking');
    const keys = await noteKeys();
    onStep?.('syncing');
    const snapshot = await engine.sync(keys, keys.wallet);
    const r = await engine.parlay({ keys, wallet: keys.wallet, snapshot, action: 'claim', ticket: { address: parlayId, assetId: t.asset_id } }, (e) => onStep?.(stepOf(e.step)));
    invalidateParlays();
    void refreshNotes(false).catch(() => undefined);
    onStep?.('done');
    return { txHash: r.signature, amount: BigInt(t.claim.paid ?? '0') };
  } catch (err) {
    throw new Error(parlayErrorText(err));
  }
}

/** Every parlay whose ticket note this account owns (spent tickets included, so claimed parlays still show). */
export async function ownedParlays(): Promise<OwnedParlay[]> {
  const notes = await refreshNotes(false);
  const tickets = new Map<string, Note>();
  for (const n of notes) {
    if (n.kind !== KIND.PARLAY) continue;
    const key = n.asset.toString();
    const seen = tickets.get(key);
    if (!seen || (seen.status !== 'unspent' && n.status === 'unspent')) tickets.set(key, n);
  }
  if (tickets.size === 0) return [];
  const markets = new Map((await listVenueMarkets({ includeHidden: true }).catch(() => [])).map((m) => [m.market_id, m]));
  const out: OwnedParlay[] = [];
  for (const note of tickets.values()) {
    const address = ticketOfNote(note);
    if (!address) continue;
    const t = await readParlayTicket(address).catch(() => null);
    // A claimed ticket's account is closed (404): the store keeps the record it had, marked claimed.
    if (!t || t.asset_id !== note.asset.toString()) continue;
    const parlay = nearParlayOf(t);
    const questions: string[] = [];
    const outcomeLabels: string[] = [];
    for (const leg of t.legs) {
      const m = markets.get(leg.market_id);
      const d = m ? venueDisplay(m) : null;
      questions.push(d?.question ?? `Venue market #${leg.market_id}`);
      outcomeLabels.push(d?.labels[leg.outcome - 1] ?? `Outcome ${leg.outcome}`);
    }
    out.push({ parlay, unclaimed: note.status === 'unspent', questions, outcomeLabels, marketTokens: t.legs.map(() => TOKEN.USDCX) });
  }
  return out;
}
