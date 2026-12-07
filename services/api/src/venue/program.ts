// The `veiled_venue` program (NEAR-PORT §2.1–2.3) as the service sees it: its IDL coder (SDK copy), PDAs, account
// decoders and the constants the relayer mirrors. The venue's own rules live in solana/programs/veiled_venue; every
// number here is copied from there (constants.rs, state.rs, advance.rs, turbo/constants.rs) and pinned by tests,
// since the IDL carries no constants.
import { BorshCoder, type Idl } from '@anchor-lang/core';
import { PublicKey } from '@solana/web3.js';
import {
  assetIdFromHash, marketLaunchLpRate, parlayGlobalsPda, parlayTicketPda, turboFeedPda, turboRoundPda, VENUE_IDL, venueCommitteePda, venueConfigPda,
  venueLaunchPda, venueVotePda, venueMarketPda, venueVaultPda, type VenueReserves,
} from '../sdk.js';
import { hex } from '../util/bytes.js';

/**
 * Private venue actions (I-2, NEAR-PORT §2.2; 16–17 evidence pots, EVIDENCE-DESIGN §3.4). 1–4 are `veiled`'s pm-AMM actions. One row per action in
 * VENUE_ACTION_SPECS below, plus its relay checks (relayer/venue.ts).
 */
export const VENUE_ACTION = {
  MKT_BUY: 5, MKT_SELL: 6, MKT_REDEEM: 7, MKT_REFUND: 8, LP_ADD: 9, LP_WITHDRAW: 10, MKT_CREATE: 11, TURBO_BET: 12, TURBO_CLAIM: 13,
  PARLAY_BUY: 14, PARLAY_CLAIM: 15, EVIDENCE_COMMIT: 16, EVIDENCE_CLAIM: 17,
} as const;
export type VenueActionName =
  | 'mkt_buy' | 'mkt_sell' | 'mkt_redeem' | 'mkt_refund' | 'lp_add' | 'lp_withdraw' | 'mkt_create' | 'turbo_bet' | 'turbo_claim'
  | 'parlay_buy' | 'parlay_claim' | 'evidence_commit' | 'evidence_claim';

/** What the relayer needs to know about one venue action. */
export interface VenueActionSpec {
  code: number;
  name: VenueActionName;
  /**
   * `veiled_venue::spends_usdc` / `veiled::venue_spends_usdc`: `out_amount` is USDC the pool pays into the vault (the
   * relayer fee comes off it first). The others spend shares, LP units or turbo stake and pay the fee from the USDC
   * they release.
   */
  spendsUsdc: boolean;
  /**
   * The venue account `veiled` passes as `venue_market`: a Market, the new Market's PDA, a TurboRound, the new
   * Ticket's PDA (PARLAY_BUY), a Ticket (PARLAY_CLAIM), the new EvidenceItem's PDA (EVIDENCE_COMMIT) or an
   * EvidenceItem (EVIDENCE_CLAIM).
   */
  account: 'market' | 'new_market' | 'round' | 'new_ticket' | 'ticket' | 'new_item' | 'item';
}

export const VENUE_ACTION_SPECS: readonly VenueActionSpec[] = [
  { code: 5, name: 'mkt_buy', spendsUsdc: true, account: 'market' },
  { code: 6, name: 'mkt_sell', spendsUsdc: false, account: 'market' },
  { code: 7, name: 'mkt_redeem', spendsUsdc: false, account: 'market' },
  { code: 8, name: 'mkt_refund', spendsUsdc: false, account: 'market' },
  { code: 9, name: 'lp_add', spendsUsdc: true, account: 'market' },
  { code: 10, name: 'lp_withdraw', spendsUsdc: false, account: 'market' },
  { code: 11, name: 'mkt_create', spendsUsdc: true, account: 'new_market' },
  { code: 12, name: 'turbo_bet', spendsUsdc: true, account: 'round' },
  { code: 13, name: 'turbo_claim', spendsUsdc: false, account: 'round' },
  { code: 14, name: 'parlay_buy', spendsUsdc: true, account: 'new_ticket' },
  { code: 15, name: 'parlay_claim', spendsUsdc: false, account: 'ticket' },
  { code: 16, name: 'evidence_commit', spendsUsdc: true, account: 'new_item' },
  { code: 17, name: 'evidence_claim', spendsUsdc: false, account: 'item' },
];
const SPEC_BY_CODE = new Map(VENUE_ACTION_SPECS.map((s) => [s.code, s]));
export const venueActionSpec = (a: number): VenueActionSpec | undefined => SPEC_BY_CODE.get(a);
export const VENUE_ACTION_NAMES: Record<number, VenueActionName> = Object.fromEntries(VENUE_ACTION_SPECS.map((s) => [s.code, s.name]));
/** Quote action name → action code. */
export const VENUE_ACTION_CODES = Object.fromEntries(VENUE_ACTION_SPECS.map((s) => [s.name, s.code])) as Record<VenueActionName, number>;
export const isVenueAction = (a: number): boolean => SPEC_BY_CODE.has(a);
/** Actions whose `out_amount` is USDC the pool pays into the vault (the fee comes off it): `veiled_venue::spends_usdc`. */
export const venueSpendsUsdc = (a: number): boolean => SPEC_BY_CODE.get(a)?.spendsUsdc ?? false;
/** Actions whose venue account is a TurboRound (12, 13). */
export const isTurboAction = (a: number): boolean => SPEC_BY_CODE.get(a)?.account === 'round';
/** Actions whose venue account is a parlay Ticket (14 creates it, 15 claims it). */
export const isParlayAction = (a: number): boolean => {
  const k = SPEC_BY_CODE.get(a)?.account;
  return k === 'new_ticket' || k === 'ticket';
};
/** Actions whose venue account is an EvidenceItem (16 creates it, 17 claims it). */
export const isEvidenceAction = (a: number): boolean => {
  const k = SPEC_BY_CODE.get(a)?.account;
  return k === 'new_item' || k === 'item';
};

/** Market status (constants.rs STATUS_*). */
export const VENUE_STATUS = {
  ACTIVE: 1, CLOSED: 2, RESOLVED: 3, CANCELLED: 4, PENDING_RESOLUTION: 5, PENDING_FINALIZATION: 6, DISPUTED: 7,
} as const;
export type VenueStatusName = 'active' | 'closed' | 'resolved' | 'cancelled' | 'pending_resolution' | 'pending_finalization' | 'disputed';
export const VENUE_STATUS_NAMES: Record<number, VenueStatusName> = {
  1: 'active', 2: 'closed', 3: 'resolved', 4: 'cancelled', 5: 'pending_resolution', 6: 'pending_finalization', 7: 'disputed',
};
/** `VenueConfig.paused` bits. Exits (redeem, refund, LP withdraw) are never pausable (D-8). */
export const VENUE_PAUSE = { TRADING: 1, CREATE: 2, LP_ADD: 4, TURBO: 8, PARLAY: 16 } as const;
/** MKT_CREATE bounds (constants.rs): close_ts − now in [1 h, 366 d]; deadline − close_ts ≤ 90 d (min from the config). */
export const CREATE_CLOSE_MIN_DELAY = 3_600;
export const CREATE_CLOSE_MAX_DELAY = 366 * 86_400;
export const CREATE_RESOLUTION_MAX_DELAY = 90 * 86_400;
/**
 * The least time between a metadata's `decidesAt` (the earliest moment the result can be final) and the market's
 * resolution deadline: room for the AI's two readings and the team's votes, none of which lands after the deadline.
 * A rule of this relayer and the app, not of the program.
 */
export const CREATE_DECIDE_MIN_GAP = 3 * 3_600;
/** `Market` account bytes (8 + Market::INIT_SPACE, pinned by the program's `reserved_space_is_zero_and_sizes_are_fixed`). */
export const MARKET_ACCOUNT_BYTES = 472;
export const VENUE_CONFIG_BYTES = 526;
export const MAX_OUTCOMES = 4;
/** `Resolved.by` / `Market.resolved_by` (constants.rs BY_*). */
export const RESOLVED_BY_NAMES: Record<number, 'admin' | 'votes' | 'committee' | 'dispute'> = { 1: 'admin', 2: 'votes', 3: 'committee', 4: 'dispute' };
/** `Cancelled.reason` (constants.rs CANCEL_*). */
export const CANCEL_REASON_NAMES: Record<number, 'admin' | 'resolution_deadline' | 'committee_timeout'> = {
  1: 'admin', 2: 'resolution_deadline', 3: 'committee_timeout',
};
/** `Escalated.reason` (constants.rs ESCALATE_*). */
export const ESCALATE_REASON_NAMES: Record<number, 'manual' | 'dispute_timeout' | 'tie'> = { 1: 'manual', 2: 'dispute_timeout', 3: 'tie' };
/** `BondClaimed.kind`. */
export const BOND_KIND_NAMES: Record<number, 'vote' | 'dispute'> = { 1: 'vote', 2: 'dispute' };
const BPS = 10_000n;

/** Turbo (turbo/constants.rs): sides, round status, the bet fee and minimum, the claim timeout. */
export const TURBO = {
  UP: 1, DOWN: 2,
  ACTIVE: 1, RESOLVED: 2, CANCELLED: 3,
  FEE_BPS: 50n, MIN_TRADE: 1_000n,
  /** Bets close at `close_ts − (close_ts − open_ts) / 5`. */
  BET_CUTOFF_DIVISOR: 5,
  /** After it, unclaimed stakes are forfeited and the round can be closed. */
  CLAIM_TIMEOUT: 30 * 86_400,
} as const;
export const TURBO_SIDE_NAMES: Record<number, 'up' | 'down'> = { 1: 'up', 2: 'down' };
export type RoundStatusName = 'active' | 'resolved' | 'cancelled';
export const ROUND_STATUS_NAMES: Record<number, RoundStatusName> = { 1: 'active', 2: 'resolved', 3: 'cancelled' };
/**
 * Pyth's receiver program: the owner of every PriceUpdateV2 account a feed may name (turbo/constants.rs). The other
 * owner a feed may name is the Chainlink store (venue/chainlink.ts `CHAINLINK_STORE`).
 */
export const PYTH_RECEIVER = 'rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ';

/** A venue `Market` account, decoded. Amounts are bigint (u64); times are unix seconds. */
export interface VenueMarket {
  address: string;
  id: bigint;
  bump: number;
  n: number;
  status: number;
  /** 1..n once resolved, else 0. */
  winner: number;
  resolutionFlags: number;
  reserves: VenueReserves;
  totalLp: bigint;
  outcomeCollateral: VenueReserves;
  outcomeShares: VenueReserves;
  traderCollateral: bigint;
  marketCredits: bigint;
  protocolFees: bigint;
  creatorFees: bigint;
  lpFees: bigint;
  createdAt: number;
  resolvedAt: number;
  closeTs: number;
  resolutionDeadline: number;
  /** 64-char hex. */
  metadataHash: string;
  trades: bigint;
  votingDeadline: number;
  disputeDeadline: number;
  bonds: VenueReserves;
  totalVoters: number;
  totalBonded: bigint;
  tallyFinalized: boolean;
  votedOutcome: number;
  refundsOwed: bigint;
  /** The disputer's wallet, or null when the vote was not disputed. */
  disputer: string | null;
  disputeBond: bigint;
  disputedAt: number;
  disputeOutcome: number;
  disputeClaimed: boolean;
  /** 0 none, else the committee tier. */
  escalationTier: number;
  escalatedAt: number;
  /** The committee's decided outcome (0 = none yet). */
  committeeOutcome: number;
  committeeAt: number;
  /** 1 admin, 2 votes, 3 committee, 4 dispute; 0 until resolved. */
  resolvedBy: number;
  bondPool: bigint;
  resolverReward: bigint;
  winClaimed: bigint;
  /** K-1: the reserves at the first trade (or LP add) of slot `snapSlot`; parlay legs are priced on them in that slot. */
  snapReserves: VenueReserves;
  snapSlot: number;
  /** Approved as a parlay leg by the admin (`set_parlay_leg`). */
  parlayLeg: boolean;
  /** This market's cap of one ticket's payout, in bps of its depth; 0 = ParlayGlobals.default_leg_cap_bps. */
  parlayLegCapBps: number;
  /**
   * Founder LP units outstanding: the creator's MKT_CREATE LP (kind-3 notes, sub 1), the only units the creator fee
   * pays. 0 on a market created before the founder tranche (its creator fees go to every LP unit, as before).
   */
  founderLp: bigint;
  /** Creator fees already paid out to founder LP withdrawals. */
  creatorPaid: bigint;
  /** Σ payout of the ACTIVE parlay tickets with this market as a leg (the aggregate cap's running total). */
  parlayExposure: bigint;
  /**
   * Founder LP units per pledged micro-USDC of each side (Yes, No) × 1e8: the last 8 bytes, carved from `reserved` by
   * the launch stage (read raw: the IDL this service ships may still call them `reserved`). `[0n, 0n]` unless the
   * market graduated from a crowd-seeded launch; then every founder LP unit is a pledger's.
   */
  launchLpRate: [bigint, bigint];
}

/** Parlay constants (veiled_venue src/parlay/constants.rs, state.rs). */
export const PARLAY = {
  MIN_LEGS: 2,
  MAX_LEGS: 4,
  ACTIVE: 1,
  WON: 2,
  LOST: 3,
  CANCELLED: 4,
  LEG_PENDING: 0,
  LEG_WON: 1,
  LEG_LOST: 2,
  LEG_CANCELLED: 3,
  /** `8 + Ticket::INIT_SPACE`: the account PARLAY_BUY creates, its rent paid by the relayer. */
  TICKET_BYTES: 218,
  /** `8 + ParlayGlobals::INIT_SPACE`. */
  GLOBALS_BYTES: 110,
  /** The pool must hold 110 % of its exposure (`SAFETY_BPS`). */
  SAFETY_BPS: 11_000n,
  ODDS_PRECISION: 10_000n,
} as const;
export type ParlayStatusName = 'active' | 'won' | 'lost' | 'cancelled';
export const PARLAY_STATUS_NAMES: Record<number, ParlayStatusName> = { 1: 'active', 2: 'won', 3: 'lost', 4: 'cancelled' };
export type LegStateName = 'pending' | 'won' | 'lost' | 'cancelled';
export const LEG_STATE_NAMES: Record<number, LegStateName> = { 0: 'pending', 1: 'won', 2: 'lost', 3: 'cancelled' };

/** The parlay house pool (`ParlayGlobals`, `["parlay"]`). Amounts are micro-USDC. */
export interface ParlayGlobalsAccount {
  address: string;
  bump: number;
  enabled: boolean;
  pool: bigint;
  exposure: bigint;
  fees: bigint;
  minStake: bigint;
  maxPayout: bigint;
  feeBps: number;
  defaultLegCapBps: number;
  maxCombinedOddsBps: bigint;
  tickets: bigint;
  activeTickets: bigint;
  /** The house margin per leg (bps of the fair odds); 0 = fair odds. */
  legMarginBps: number;
  /** The aggregate cap per leg market, bps of its depth; 0 = none. */
  legExposureCapBps: number;
}

/** One parlay `Ticket` (`["ticket", ticket_id]`). It holds no owner: the kind-5 note is the claim right. */
export interface ParlayTicketAccount {
  address: string;
  assetId: bigint;
  /** 64-char hex. */
  ticketId: string;
  bump: number;
  n: number;
  legs: { marketId: bigint; outcome: number; oddsBps: bigint }[];
  stake: bigint;
  payout: bigint;
  combinedOddsBps: bigint;
  feeBps: number;
  status: number;
  claimed: boolean;
  createdTs: number;
  createdSlot: number;
  settledTs: number;
}

/**
 * A `TurboRound` account (turbo/state.rs). Prices carry the oracle exponent `expo` (Pyth's, or −decimals for a
 * Chainlink round, whose confs are 0).
 */
export interface TurboRoundAccount {
  address: string;
  assetId: bigint;
  /** 64 hex. */
  roundId: string;
  bump: number;
  status: number;
  /** 1 UP, 2 DOWN once settled (a tie is DOWN); 0 before. */
  winner: number;
  symbol: string;
  opener: string;
  priceAccount: string;
  /** 64 hex. */
  feedId: string;
  closeWindow: number;
  baselinePrice: bigint;
  baselineConf: bigint;
  expo: number;
  baselinePublishTime: number;
  openTs: number;
  closeTs: number;
  bettingDeadline: number;
  poolUp: bigint;
  poolDown: bigint;
  feePot: bigint;
  betsUp: number;
  betsDown: number;
  closePrice: bigint;
  closeConf: bigint;
  closePublishTime: number;
  payoutPool: bigint;
  winningStake: bigint;
  claimedUp: bigint;
  claimedDown: bigint;
  paidOut: bigint;
  settledAt: number;
}

/**
 * A `TurboFeed` account: one tradable symbol, its price account (Pyth or Chainlink, told apart by owner on chain;
 * a Chainlink feed's feed_id is the account's own bytes) and round shape.
 */
export interface TurboFeedAccount {
  address: string;
  symbol: string;
  priceAccount: string;
  /** 64 hex. */
  feedId: string;
  /** Seconds a round runs. */
  duration: number;
  /** Seconds after close_ts in which the round can be settled. */
  closeWindow: number;
  enabled: boolean;
}

/** The resolution `Committee` (one per venue). */
export interface CommitteeAccount {
  quorum: number;
  members: string[];
  updatedAt: number;
}

/** `VenueConfig` (the fields the service uses). */
export interface VenueConfigInfo {
  version: number;
  cluster: number;
  admin: string;
  guardian: string;
  callerAuthority: string;
  usdcMint: string;
  vault: string;
  tradingCloser: string;
  protocolFeeBps: number;
  creatorFeeBps: number;
  lpFeeBps: number;
  minTrade: bigint;
  minLiquidity: bigint;
  /** What every new market pays into its fee pot out of the create amount (micro-USDC; 0 = none, as before the fee). */
  creationFee: bigint;
  maxBuyBps: number;
  paused: number;
  voteWindow: number;
  disputeWindow: number;
  disputedTimeout: number;
  voteBond: bigint;
  minVoters: number;
  disputeBondMultiplier: number;
  committeeQuorum: number;
  resolverRewardBps: number;
  /** A vote bond is at least this share of the market's collateral (bps, rounded up). */
  bondFloorBps: number;
  winnerClaimPriority: number;
  pendingEta: number;
}

/** The bond a vote on `m` costs now: `max(vote_bond, ceil(market_credits × bond_floor_bps / 10_000))` (advance.rs). */
export function requiredVoteBond(m: Pick<VenueMarket, 'marketCredits'>, cfg: Pick<VenueConfigInfo, 'voteBond' | 'bondFloorBps'>): bigint {
  const floor = (m.marketCredits * BigInt(cfg.bondFloorBps) + BPS - 1n) / BPS;
  return cfg.voteBond > floor ? cfg.voteBond : floor;
}

/** The bond a dispute on `m` costs: `dispute_bond_multiplier × total_bonded` (advance.rs). */
export function requiredDisputeBond(m: Pick<VenueMarket, 'totalBonded'>, cfg: Pick<VenueConfigInfo, 'disputeBondMultiplier'>): bigint {
  return m.totalBonded * BigInt(cfg.disputeBondMultiplier);
}

/** Bets close at `close_ts − (close_ts − open_ts) / 5` (turbo/constants.rs `betting_deadline`, integer division). */
export const turboBettingDeadline = (openTs: number, closeTs: number): number => closeTs - Math.trunc((closeTs - openTs) / TURBO.BET_CUTOFF_DIVISOR);

function pick(o: Record<string, unknown>, name: string): unknown {
  if (name in o) return o[name];
  const camel = name.replace(/_([a-z0-9])/g, (_m, c: string) => c.toUpperCase());
  return o[camel];
}
const big = (v: unknown): bigint => (v === undefined || v === null ? 0n : BigInt(String(v)));
const num = (v: unknown): number => Number(big(v));
const key = (v: unknown): string => (v instanceof PublicKey ? v.toBase58() : new PublicKey(v as Uint8Array).toBase58());
const quad = (v: unknown): VenueReserves => {
  const a = (v as unknown[]) ?? [];
  return [big(a[0]), big(a[1]), big(a[2]), big(a[3])];
};
const bytes = (v: unknown): Uint8Array => Uint8Array.from(v as number[]);
const symbolOf = (raw: unknown, len: unknown): string => new TextDecoder().decode(bytes(raw).slice(0, Math.min(16, num(len))));

export type VenueAccountName =
  | 'Market' | 'VenueConfig' | 'TurboRound' | 'TurboFeed' | 'Committee' | 'Vote' | 'CommitteeVote' | 'ParlayGlobals' | 'Ticket';

/** Bytes of one fixed-size IDL type (the venue's accounts hold no vec, string or option). */
function idlSize(t: unknown): number {
  if (typeof t === 'string') {
    const sizes: Record<string, number> = { bool: 1, u8: 1, i8: 1, u16: 2, i16: 2, u32: 4, i32: 4, u64: 8, i64: 8, u128: 16, i128: 16, pubkey: 32 };
    const n = sizes[t];
    if (n === undefined) throw new Error(`IDL type ${t} has no fixed size`);
    return n;
  }
  const o = t as { array?: [unknown, number]; defined?: { name: string } | string };
  if (o.array) return idlSize(o.array[0]) * o.array[1];
  if (o.defined) {
    const name = typeof o.defined === 'string' ? o.defined : o.defined.name;
    return structFields(name).reduce((n, f) => n + idlSize(f.type), 0);
  }
  throw new Error(`IDL type ${JSON.stringify(t)} has no fixed size`);
}
function structFields(name: string): { name: string; type: unknown }[] {
  const def = (VENUE_IDL.types as unknown as { name: string; type: { fields?: { name: string; type: unknown }[] } }[]).find((d) => d.name === name);
  if (!def?.type.fields) throw new Error(`venue IDL has no struct ${name}`);
  return def.type.fields;
}
/** Byte offset of `field` in a venue account (the 8-byte discriminator included), for getProgramAccounts filters. */
export function accountFieldOffset(account: VenueAccountName, field: string): number {
  let at = 8;
  for (const f of structFields(account)) {
    if (f.name === field) return at;
    at += idlSize(f.type);
  }
  throw new Error(`${account} has no field ${field}`);
}

export class VenueProgram {
  readonly coder: BorshCoder;
  readonly configPda: PublicKey;
  readonly vaultPda: PublicKey;

  constructor(readonly programId: PublicKey) {
    this.coder = new BorshCoder({ ...(VENUE_IDL as unknown as Idl), address: programId.toBase58() });
    this.configPda = venueConfigPda(programId);
    this.vaultPda = venueVaultPda(programId);
  }

  /** `["market", id u64 LE]` of the venue program. */
  marketPda(id: bigint): PublicKey {
    return venueMarketPda(id, this.programId);
  }

  /** `["launch", market_id u64 LE]`: the crowd-seeded launch of the market `id` will be. */
  launchPda(id: bigint): PublicKey {
    return venueLaunchPda(id, this.programId);
  }

  /** `["round", round_id]`. */
  roundPda(roundId: Uint8Array): PublicKey {
    return turboRoundPda(roundId, this.programId);
  }

  /** `["feed", symbol]`. */
  feedPda(symbol: string): PublicKey {
    return turboFeedPda(symbol, this.programId);
  }

  /** `["committee"]`. */
  get committeePda(): PublicKey {
    return venueCommitteePda(this.programId);
  }

  /** `["vote", market, voter]`: a voter's bond on one market (closed when the bond is claimed). */
  votePda(market: PublicKey, voter: PublicKey): PublicKey {
    return venueVotePda(market, voter, this.programId);
  }

  /** The id a metadata hash gives a market (`derive_market_id`: low 63 bits, big-endian). */
  marketIdFromHash(hash: Uint8Array): bigint {
    return assetIdFromHash(hash);
  }

  accountDiscriminator(name: VenueAccountName): Uint8Array {
    const a = (VENUE_IDL.accounts as unknown as { name: string; discriminator: number[] }[]).find((x) => x.name === name);
    if (!a) throw new Error(`venue IDL has no account ${name}`);
    return Uint8Array.from(a.discriminator);
  }

  /** Bytes of an account type as the coder lays it out (discriminator included). */
  accountSize(name: VenueAccountName): number {
    return this.coder.accounts.size(name);
  }

  /** Decodes a `Market` (throws on another account type). `address` is where it was read. */
  decodeMarket(address: PublicKey | string, data: Buffer): VenueMarket {
    const m = this.coder.accounts.decode('Market', data) as Record<string, unknown>;
    return {
      address: typeof address === 'string' ? address : address.toBase58(),
      id: big(pick(m, 'id')),
      bump: num(pick(m, 'bump')),
      n: num(pick(m, 'n')),
      status: num(pick(m, 'status')),
      winner: num(pick(m, 'winner')),
      resolutionFlags: num(pick(m, 'resolution_flags')),
      reserves: quad(pick(m, 'reserves')),
      totalLp: big(pick(m, 'total_lp')),
      outcomeCollateral: quad(pick(m, 'outcome_collateral')),
      outcomeShares: quad(pick(m, 'outcome_shares')),
      traderCollateral: big(pick(m, 'trader_collateral')),
      marketCredits: big(pick(m, 'market_credits')),
      protocolFees: big(pick(m, 'protocol_fees')),
      creatorFees: big(pick(m, 'creator_fees')),
      lpFees: big(pick(m, 'lp_fees')),
      createdAt: num(pick(m, 'created_at')),
      resolvedAt: num(pick(m, 'resolved_at')),
      closeTs: num(pick(m, 'close_ts')),
      resolutionDeadline: num(pick(m, 'resolution_deadline')),
      metadataHash: hex(Uint8Array.from(pick(m, 'metadata_hash') as number[])),
      trades: big(pick(m, 'trades')),
      votingDeadline: num(pick(m, 'voting_deadline')),
      disputeDeadline: num(pick(m, 'dispute_deadline')),
      bonds: quad(pick(m, 'bonds')),
      totalVoters: num(pick(m, 'total_voters')),
      totalBonded: big(pick(m, 'total_bonded')),
      tallyFinalized: !!pick(m, 'tally_finalized'),
      votedOutcome: num(pick(m, 'voted_outcome')),
      refundsOwed: big(pick(m, 'refunds_owed')),
      disputer: ((d) => (d === PublicKey.default.toBase58() ? null : d))(key(pick(m, 'disputer'))),
      disputeBond: big(pick(m, 'dispute_bond')),
      disputedAt: num(pick(m, 'disputed_at')),
      disputeOutcome: num(pick(m, 'dispute_outcome')),
      disputeClaimed: !!pick(m, 'dispute_claimed'),
      escalationTier: num(pick(m, 'escalation_tier')),
      escalatedAt: num(pick(m, 'escalated_at')),
      committeeOutcome: num(pick(m, 'committee_outcome')),
      committeeAt: num(pick(m, 'committee_at')),
      resolvedBy: num(pick(m, 'resolved_by')),
      bondPool: big(pick(m, 'bond_pool')),
      resolverReward: big(pick(m, 'resolver_reward')),
      winClaimed: big(pick(m, 'win_claimed')),
      snapReserves: quad(pick(m, 'snap_reserves')),
      snapSlot: num(pick(m, 'snap_slot')),
      parlayLeg: !!pick(m, 'parlay_leg'),
      parlayLegCapBps: num(pick(m, 'parlay_leg_cap_bps')),
      founderLp: big(pick(m, 'founder_lp')),
      creatorPaid: big(pick(m, 'creator_paid')),
      parlayExposure: big(pick(m, 'parlay_exposure')),
      launchLpRate: data.length === MARKET_ACCOUNT_BYTES ? marketLaunchLpRate(data) : [0n, 0n],
    };
  }

  /** `["parlay"]`: ParlayGlobals. */
  get parlayGlobalsPda(): PublicKey {
    return parlayGlobalsPda(this.programId);
  }

  /** `["ticket", ticket_id]`. */
  ticketPda(ticketId: Uint8Array): PublicKey {
    return parlayTicketPda(ticketId, this.programId);
  }

  /** Decodes `ParlayGlobals` (throws on another account type). */
  decodeParlayGlobals(address: PublicKey | string, data: Buffer): ParlayGlobalsAccount {
    const g = this.coder.accounts.decode('ParlayGlobals', data) as Record<string, unknown>;
    return {
      address: typeof address === 'string' ? address : address.toBase58(),
      bump: num(pick(g, 'bump')),
      enabled: !!pick(g, 'enabled'),
      pool: big(pick(g, 'pool')),
      exposure: big(pick(g, 'exposure')),
      fees: big(pick(g, 'fees')),
      minStake: big(pick(g, 'min_stake')),
      maxPayout: big(pick(g, 'max_payout')),
      feeBps: num(pick(g, 'fee_bps')),
      defaultLegCapBps: num(pick(g, 'default_leg_cap_bps')),
      maxCombinedOddsBps: big(pick(g, 'max_combined_odds_bps')),
      tickets: big(pick(g, 'tickets')),
      activeTickets: big(pick(g, 'active_tickets')),
      legMarginBps: num(pick(g, 'leg_margin_bps')),
      legExposureCapBps: num(pick(g, 'leg_exposure_cap_bps')),
    };
  }

  /** Decodes a `Ticket` (throws on another account type). Only its first `n` legs are kept. */
  decodeTicket(address: PublicKey | string, data: Buffer): ParlayTicketAccount {
    const t = this.coder.accounts.decode('Ticket', data) as Record<string, unknown>;
    const n = num(pick(t, 'n'));
    const legs = ((pick(t, 'legs') as Record<string, unknown>[]) ?? []).slice(0, Math.min(n, PARLAY.MAX_LEGS)).map((l) => ({
      marketId: big(pick(l, 'market_id')),
      outcome: num(pick(l, 'outcome')),
      oddsBps: big(pick(l, 'odds_bps')),
    }));
    return {
      address: typeof address === 'string' ? address : address.toBase58(),
      assetId: big(pick(t, 'asset_id')),
      ticketId: hex(bytes(pick(t, 'ticket_id'))),
      bump: num(pick(t, 'bump')),
      n,
      legs,
      stake: big(pick(t, 'stake')),
      payout: big(pick(t, 'payout')),
      combinedOddsBps: big(pick(t, 'combined_odds_bps')),
      feeBps: num(pick(t, 'fee_bps')),
      status: num(pick(t, 'status')),
      claimed: !!pick(t, 'claimed'),
      createdTs: num(pick(t, 'created_ts')),
      createdSlot: num(pick(t, 'created_slot')),
      settledTs: num(pick(t, 'settled_ts')),
    };
  }

  /** Decodes a `TurboRound` (throws on another account type). */
  decodeRound(address: PublicKey | string, data: Buffer): TurboRoundAccount {
    const r = this.coder.accounts.decode('TurboRound', data) as Record<string, unknown>;
    return {
      address: typeof address === 'string' ? address : address.toBase58(),
      assetId: big(pick(r, 'asset_id')),
      roundId: hex(bytes(pick(r, 'round_id'))),
      bump: num(pick(r, 'bump')),
      status: num(pick(r, 'status')),
      winner: num(pick(r, 'winner')),
      symbol: symbolOf(pick(r, 'symbol'), pick(r, 'symbol_len')),
      opener: key(pick(r, 'opener')),
      priceAccount: key(pick(r, 'price_account')),
      feedId: hex(bytes(pick(r, 'feed_id'))),
      closeWindow: num(pick(r, 'close_window')),
      baselinePrice: big(pick(r, 'baseline_price')),
      baselineConf: big(pick(r, 'baseline_conf')),
      expo: num(pick(r, 'baseline_expo')),
      baselinePublishTime: num(pick(r, 'baseline_publish_time')),
      openTs: num(pick(r, 'open_ts')),
      closeTs: num(pick(r, 'close_ts')),
      bettingDeadline: num(pick(r, 'betting_deadline')),
      poolUp: big(pick(r, 'pool_up')),
      poolDown: big(pick(r, 'pool_down')),
      feePot: big(pick(r, 'fee_pot')),
      betsUp: num(pick(r, 'bets_up')),
      betsDown: num(pick(r, 'bets_down')),
      closePrice: big(pick(r, 'close_price')),
      closeConf: big(pick(r, 'close_conf')),
      closePublishTime: num(pick(r, 'close_publish_time')),
      payoutPool: big(pick(r, 'payout_pool')),
      winningStake: big(pick(r, 'winning_stake')),
      claimedUp: big(pick(r, 'claimed_up')),
      claimedDown: big(pick(r, 'claimed_down')),
      paidOut: big(pick(r, 'paid_out')),
      settledAt: num(pick(r, 'settled_at')),
    };
  }

  /** Decodes a `TurboFeed`. */
  decodeFeed(address: PublicKey | string, data: Buffer): TurboFeedAccount {
    const f = this.coder.accounts.decode('TurboFeed', data) as Record<string, unknown>;
    return {
      address: typeof address === 'string' ? address : address.toBase58(),
      symbol: symbolOf(pick(f, 'symbol'), pick(f, 'symbol_len')),
      priceAccount: key(pick(f, 'price_account')),
      feedId: hex(bytes(pick(f, 'feed_id'))),
      duration: num(pick(f, 'duration')),
      closeWindow: num(pick(f, 'close_window')),
      enabled: !!pick(f, 'enabled'),
    };
  }

  /** Decodes the `Committee`. */
  decodeCommittee(data: Buffer): CommitteeAccount {
    const c = this.coder.accounts.decode('Committee', data) as Record<string, unknown>;
    return {
      quorum: num(pick(c, 'quorum')),
      members: ((pick(c, 'members') as unknown[]) ?? []).map(key),
      updatedAt: num(pick(c, 'updated_at')),
    };
  }

  decodeConfig(data: Buffer): VenueConfigInfo {
    const c = this.coder.accounts.decode('VenueConfig', data) as Record<string, unknown>;
    return {
      version: num(pick(c, 'version')),
      cluster: num(pick(c, 'cluster')),
      admin: key(pick(c, 'admin')),
      guardian: key(pick(c, 'guardian')),
      callerAuthority: key(pick(c, 'caller_authority')),
      usdcMint: key(pick(c, 'usdc_mint')),
      vault: key(pick(c, 'vault')),
      tradingCloser: key(pick(c, 'trading_closer')),
      protocolFeeBps: num(pick(c, 'protocol_fee_bps')),
      creatorFeeBps: num(pick(c, 'creator_fee_bps')),
      lpFeeBps: num(pick(c, 'lp_fee_bps')),
      minTrade: big(pick(c, 'min_trade')),
      minLiquidity: big(pick(c, 'min_liquidity')),
      creationFee: big(pick(c, 'creation_fee')),
      maxBuyBps: num(pick(c, 'max_buy_bps')),
      paused: num(pick(c, 'paused')),
      voteWindow: num(pick(c, 'vote_window')),
      disputeWindow: num(pick(c, 'dispute_window')),
      disputedTimeout: num(pick(c, 'disputed_timeout')),
      voteBond: big(pick(c, 'vote_bond')),
      minVoters: num(pick(c, 'min_voters')),
      disputeBondMultiplier: num(pick(c, 'dispute_bond_multiplier')),
      committeeQuorum: num(pick(c, 'committee_quorum')),
      resolverRewardBps: num(pick(c, 'resolver_reward_bps')),
      bondFloorBps: num(pick(c, 'bond_floor_bps')),
      winnerClaimPriority: num(pick(c, 'winner_claim_priority')),
      pendingEta: num(pick(c, 'pending_eta')),
    };
  }

  /** Venue error names by code (6000 + index), for naming a failed simulation. */
  errorName(code: number): string | undefined {
    return (VENUE_IDL.errors as unknown as { code: number; name: string }[]).find((e) => e.code === code)?.name;
  }
}

/** True when trading (buy, sell, LP add) is open: status ACTIVE. The relayer also stops at close_ts (see relayer). */
export const isActive = (m: VenueMarket): boolean => m.status === VENUE_STATUS.ACTIVE;
