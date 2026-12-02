// Parlays: kept as typed functions behind FEATURES.parlays = false.
//
// NEAR-origin: src/lib/near/parlay.ts. On NEAR the contract priced every leg from the live FPMM pools. On Solana the
// parlay is a veiled_venue feature (PARLAY_BUY / PARLAY_CLAIM, kind 5) that this deployment does not serve yet, so
// each function throws VenueUnavailableError instead of returning anything made up. The types are the ones the
// parlay pages read, so they compile unchanged behind their flag.
import type { PrivateStep } from './private';
import { unavailable } from './venue-unavailable';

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
  paused: boolean;
  count: string;
}

export interface ParlayQuote {
  leg_odds_bps: string[];
  combined_odds_bps: string;
  potential_payout: string;
  fee_if_won: string;
  net_if_won: string;
  max_stake: string;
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

/** The contract's own words for a parlay error code (ERR_…), when it gives one. */
export function parlayErrorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Status name the parlay pages use, from what settlement gives now (the venue settles on claim). */
export function parlayStatusName(p: NearParlay): 'active' | 'won' | 'lost' | 'cancelled' {
  const s = p.status === PARLAY_STATUS.ACTIVE ? p.settle_status : p.status;
  return s === PARLAY_STATUS.WON ? 'won' : s === PARLAY_STATUS.LOST ? 'lost' : s === PARLAY_STATUS.CANCELLED ? 'cancelled' : 'active';
}

export const getParlayPool = unavailable<() => Promise<NearParlayPool>>('The parlay pool');
export const quoteParlay = unavailable<(token: number, stake: bigint, legs: { marketId: string; outcome: number }[]) => Promise<ParlayQuote>>('Parlay quotes');
export const placeParlay = unavailable<(params: { token: number; stake: bigint; legs: { marketId: string; outcome: number }[]; minPayout: bigint; onStep?: (s: PrivateStep) => void }) => Promise<PlacedParlay>>('Placing a parlay');
export const claimParlay = unavailable<(parlayId: string, onStep?: (s: PrivateStep) => void) => Promise<{ txHash: string; amount: bigint }>>('Claiming a parlay');
export const getNearParlay = unavailable<(id: string | number | bigint) => Promise<NearParlay | null>>('Reading a parlay');
export const ticketNote = unavailable<(parlayId: string) => Promise<import('./private').Note | null>>('A parlay ticket');
export const ownedParlays = unavailable<() => Promise<OwnedParlay[]>>('Listing your parlays');
