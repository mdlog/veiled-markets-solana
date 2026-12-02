// The `veiled_venue` program (NEAR-PORT §2.1–2.3) as the service sees it: its IDL coder (SDK copy), PDAs, account
// decoders and the constants the relayer mirrors. The venue's own rules live in solana/programs/veiled_venue; every
// number here is copied from there (constants.rs, state.rs) and pinned by tests, since the IDL carries no constants.
import { BorshCoder, type Idl } from '@anchor-lang/core';
import { PublicKey } from '@solana/web3.js';
import { assetIdFromHash, VENUE_IDL, venueConfigPda, venueMarketPda, venueVaultPda, type VenueReserves } from '../sdk.js';
import { hex } from '../util/bytes.js';

/** Private venue actions (I-2, NEAR-PORT §2.2). 1–4 are `veiled`'s pm-AMM actions. */
export const VENUE_ACTION = { MKT_BUY: 5, MKT_SELL: 6, MKT_REDEEM: 7, MKT_REFUND: 8, LP_ADD: 9, LP_WITHDRAW: 10, MKT_CREATE: 11 } as const;
export type VenueActionName = 'mkt_buy' | 'mkt_sell' | 'mkt_redeem' | 'mkt_refund' | 'lp_add' | 'lp_withdraw' | 'mkt_create';
export const VENUE_ACTION_NAMES: Record<number, VenueActionName> = {
  5: 'mkt_buy', 6: 'mkt_sell', 7: 'mkt_redeem', 8: 'mkt_refund', 9: 'lp_add', 10: 'lp_withdraw', 11: 'mkt_create',
};
export const isVenueAction = (a: number): boolean => a >= VENUE_ACTION.MKT_BUY && a <= VENUE_ACTION.MKT_CREATE;
/** Actions whose `out_amount` is USDC the pool pays into the vault (the fee comes off it): `veiled_venue::spends_usdc`. */
export const venueSpendsUsdc = (a: number): boolean => a === VENUE_ACTION.MKT_BUY || a === VENUE_ACTION.LP_ADD || a === VENUE_ACTION.MKT_CREATE;

/** Market status (constants.rs STATUS_*). */
export const VENUE_STATUS = {
  ACTIVE: 1, CLOSED: 2, RESOLVED: 3, CANCELLED: 4, PENDING_RESOLUTION: 5, PENDING_FINALIZATION: 6, DISPUTED: 7,
} as const;
export type VenueStatusName = 'active' | 'closed' | 'resolved' | 'cancelled' | 'pending_resolution' | 'pending_finalization' | 'disputed';
export const VENUE_STATUS_NAMES: Record<number, VenueStatusName> = {
  1: 'active', 2: 'closed', 3: 'resolved', 4: 'cancelled', 5: 'pending_resolution', 6: 'pending_finalization', 7: 'disputed',
};
/** `VenueConfig.paused` bits. Exits (redeem, refund, LP withdraw) are never pausable (D-8). */
export const VENUE_PAUSE = { TRADING: 1, CREATE: 2, LP_ADD: 4 } as const;
/** MKT_CREATE bounds (constants.rs): close_ts − now in [1 h, 366 d]; deadline − close_ts ≤ 90 d (min from the config). */
export const CREATE_CLOSE_MIN_DELAY = 3_600;
export const CREATE_CLOSE_MAX_DELAY = 366 * 86_400;
export const CREATE_RESOLUTION_MAX_DELAY = 90 * 86_400;
/** `Market` account bytes (8 + Market::INIT_SPACE, pinned by the program's `reserved_space_is_zero_and_sizes_are_fixed`). */
export const MARKET_ACCOUNT_BYTES = 472;
export const VENUE_CONFIG_BYTES = 526;
export const MAX_OUTCOMES = 4;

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
  maxBuyBps: number;
  paused: number;
  voteWindow: number;
  disputeWindow: number;
  disputedTimeout: number;
  voteBond: bigint;
  minVoters: number;
  winnerClaimPriority: number;
  pendingEta: number;
}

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

  /** The id a metadata hash gives a market (`derive_market_id`: low 63 bits, big-endian). */
  marketIdFromHash(hash: Uint8Array): bigint {
    return assetIdFromHash(hash);
  }

  accountDiscriminator(name: 'Market' | 'VenueConfig'): Uint8Array {
    const a = (VENUE_IDL.accounts as unknown as { name: string; discriminator: number[] }[]).find((x) => x.name === name);
    if (!a) throw new Error(`venue IDL has no account ${name}`);
    return Uint8Array.from(a.discriminator);
  }

  /** Bytes of an account type as the coder lays it out (discriminator included). */
  accountSize(name: 'Market' | 'VenueConfig'): number {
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
      maxBuyBps: num(pick(c, 'max_buy_bps')),
      paused: num(pick(c, 'paused')),
      voteWindow: num(pick(c, 'vote_window')),
      disputeWindow: num(pick(c, 'dispute_window')),
      disputedTimeout: num(pick(c, 'disputed_timeout')),
      voteBond: big(pick(c, 'vote_bond')),
      minVoters: num(pick(c, 'min_voters')),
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
