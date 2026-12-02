// The market record types the pages import from the market client.
//
// NEAR-origin: the MarketData and MarketResolutionData interfaces of src/lib/aleo-client.ts. On Solana a pm-AMM market
// is binary and its resolution is a venue feature, so MarketResolutionData is the shape the venue will serve.
import { VEILED_PROGRAM } from './config';

/** The Veiled program id: the one program every market read goes through. */
export const PROGRAM_ID = VEILED_PROGRAM;

export interface MarketData {
  id: string;
  creator: string;
  resolver: string;
  question_hash: string;
  category: number;
  num_outcomes: number;
  deadline: bigint;
  resolution_deadline: bigint;
  status: number;
  created_at: bigint;
  token_type: number;
  /** The owner approved this market as a parlay leg (a venue feature). */
  parlay_leg: boolean;
  /** pm-AMM fields carried through the store (base58 address is also the id). */
  address?: string;
  listed?: boolean;
  curated?: boolean;
  registered?: boolean;
  tradable?: boolean;
  priceYes?: number;
  endTs?: number;
  startTs?: number;
  buyCap?: string | null;
  /** A venue market (veiled_venue): `address` is its Market PDA. */
  venue?: boolean;
}

export interface MarketResolutionData {
  market_id: string;
  winning_outcome: number;
  resolver: string;
  resolved_at: bigint;
  challenge_deadline: bigint;
  finalized: boolean;
  round: number;
  proposer: string;
  proposed_outcome: number;
  bond_amount: bigint;
  /** Every bond posted in the vote (the dispute bond is a multiple of it). */
  total_bonded: bigint;
}
