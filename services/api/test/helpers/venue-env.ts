// The venue (NEAR-PORT §2.1–2.3) for the relayer tests: Market, VenueConfig, TurboRound, TurboFeed, Committee,
// ParlayGlobals and Ticket accounts encoded with the venue IDL coder (as the program stores them), a fake RPC that
// serves them at a slot (honouring the memcmp filters of getProgramAccounts and `withContext`), and real spend proofs
// for actions 5–15 made with the SDK planner and
// prover (the fixture program, cluster 3, fee recipient = Treasury USDC), so the relayer's ext hash, public signals and
// Groth16 check run for real.
import BN from 'bn.js';
import bs58 from 'bs58';
import { Keypair, PublicKey } from '@solana/web3.js';
import { toRelayRequest } from '../../../../packages/sdk/src/api/convert.js';
import { bytesToHex, hexToBytes } from '../../../../packages/sdk/src/bytes.js';
import { KIND } from '../../../../packages/sdk/src/constants.js';
import { commitment, deriveKeys, origin, ownerBlindFor } from '../../../../packages/sdk/src/notes.js';
import { proveSpend } from '../../../../packages/sdk/src/prover.js';
import { IncrementalTree } from '../../../../packages/sdk/src/tree.js';
import { planTransact, withProof, type OwnedNote, type TransactPlan } from '../../../../packages/sdk/src/wallet.js';
import { DEFAULT_VENUE_PROGRAM_ID } from '../../src/config.js';
import type { RelayerOptions } from '../../src/relayer/relayer.js';
import { VenueProgram } from '../../src/venue/program.js';
import { VenueState } from '../../src/venue/state.js';
import { assetIdFromHash, launchAccountDiscriminator, launchMath, parlayAssetId, parlayTicketId, roundId, VENUE_IDL, type RelayRequest } from '../../src/sdk.js';
import { turboBettingDeadline } from '../../src/venue/program.js';
import { fx, PROGRAM_ID, REPO } from './fixtures.js';
import { program } from './program.js';
import { makeEnv, NOW, type Env } from './relay-env.js';

export const WASM = `${REPO}circuits/build/spend_v2.wasm`;
export const ZKEY = `${REPO}circuits/build/spend_v2_final.zkey`;

export const venueProgram = new VenueProgram(new PublicKey(DEFAULT_VENUE_PROGRAM_ID));
export const MARKET_ID = 424_242n;
export const MARKET = venueProgram.marketPda(MARKET_ID);
/** Rent the fake cluster charges: (bytes + 128) × 6,960 lamports (the real rent-exempt formula). */
export const rentFor = (bytes: number) => (bytes + 128) * 6_960;

const bn = (v: bigint | number) => new BN(v.toString());
const quad = (r: readonly (bigint | number)[]) => [0, 1, 2, 3].map((i) => bn(r[i] ?? 0));

type IdlTy = string | { array?: [IdlTy, number]; option?: IdlTy; defined?: { name: string } | string; vec?: IdlTy };
interface IdlTypeDef { name: string; type: { kind: string; fields?: { name: string; type: IdlTy }[] } }
const IDL_TYPES = (VENUE_IDL as unknown as { types: IdlTypeDef[] }).types;

/** The zero value of an IDL type, as the Borsh coder takes it (later stages add fields: zero = not set yet). */
function zeroOf(t: IdlTy): unknown {
  if (typeof t === 'string') {
    if (t === 'bool') return false;
    if (t === 'pubkey') return PublicKey.default;
    if (t === 'string') return '';
    if (/^[ui](8|16|32)$/.test(t)) return 0;
    return bn(0);
  }
  if (t.array) return Array.from({ length: t.array[1] }, () => zeroOf(t.array![0]));
  if (t.option !== undefined) return null;
  if (t.vec !== undefined) return [];
  if (t.defined) return zeroStruct(typeof t.defined === 'string' ? t.defined : t.defined.name, {});
  throw new Error(`no zero value for IDL type ${JSON.stringify(t)}`);
}

/** Every field of `name` from the IDL, zero unless `given` sets it (unknown keys are refused). */
function zeroStruct(name: string, given: Record<string, unknown>): Record<string, unknown> {
  const def = IDL_TYPES.find((d) => d.name === name);
  if (!def?.type.fields) throw new Error(`IDL has no struct ${name}`);
  const known = new Set(def.type.fields.map((f) => f.name));
  for (const k of Object.keys(given)) if (!known.has(k)) throw new Error(`${name} has no field ${k}`);
  return Object.fromEntries(def.type.fields.map((f) => [f.name, f.name in given ? given[f.name] : zeroOf(f.type)]));
}

export interface MarketFields {
  id: bigint;
  n: number;
  status: number;
  winner: number;
  reserves: bigint[];
  totalLp: bigint;
  outcomeCollateral: bigint[];
  outcomeShares: bigint[];
  traderCollateral: bigint;
  marketCredits: bigint;
  createdAt: number;
  resolvedAt: number;
  closeTs: number;
  resolutionDeadline: number;
  metadataHash: Uint8Array;
  refundsOwed: bigint;
  trades: bigint;
  /** Raw IDL fields (snake_case, as the coder takes them) over the ones above: the resolution stage's state. */
  raw?: Record<string, unknown>;
  /** `launch_lp_rate` (Yes, No): written into the account's last 8 bytes, whatever the IDL calls them. */
  launchLpRate?: [bigint, bigint];
}

/** An active 3-outcome market with 300 USDC of liquidity, closing a day after the relayer's clock. */
export function marketFields(over: Partial<MarketFields> = {}): MarketFields {
  return {
    id: MARKET_ID,
    n: 3,
    status: 1,
    winner: 0,
    reserves: [100_000_000n, 100_000_000n, 100_000_000n],
    totalLp: 300_000_000n,
    outcomeCollateral: [0n, 0n, 0n],
    outcomeShares: [0n, 0n, 0n],
    traderCollateral: 0n,
    marketCredits: 300_000_000n,
    createdAt: NOW - 3_600,
    resolvedAt: 0,
    closeTs: NOW + 86_400,
    resolutionDeadline: NOW + 86_400 + 8 * 86_400,
    metadataHash: new Uint8Array(32).fill(7),
    refundsOwed: 0n,
    trades: 0n,
    ...over,
  };
}

export async function encodeMarket(f: MarketFields): Promise<Buffer> {
  const id = f.id;
  return venueProgram.coder.accounts.encode('Market', zeroStruct('Market', {
    id: bn(id),
    bump: PublicKey.findProgramAddressSync([Buffer.from('market'), Buffer.from(new BN(id.toString()).toArray('le', 8))], venueProgram.programId)[1],
    n: f.n,
    status: f.status,
    winner: f.winner,
    resolution_flags: 0,
    reserves: quad(f.reserves),
    total_lp: bn(f.totalLp),
    outcome_collateral: quad(f.outcomeCollateral),
    outcome_shares: quad(f.outcomeShares),
    trader_collateral: bn(f.traderCollateral),
    market_credits: bn(f.marketCredits),
    protocol_fees: bn(0),
    creator_fees: bn(0),
    lp_fees: bn(0),
    created_at: bn(f.createdAt),
    resolved_at: bn(f.resolvedAt),
    close_ts: bn(f.closeTs),
    resolution_deadline: bn(f.resolutionDeadline),
    metadata_hash: Array.from(f.metadataHash),
    snap_reserves: quad([]),
    snap_slot: bn(0),
    trades: bn(f.trades),
    voting_deadline: bn(0),
    dispute_deadline: bn(0),
    bonds: quad([]),
    total_voters: 0,
    total_bonded: bn(0),
    tally_finalized: false,
    voted_outcome: 0,
    refunds_owed: bn(f.refundsOwed),
    ...(f.raw ?? {}),
  }));
}

/** encodeMarket, then `launch_lp_rate` in the last 8 bytes (two u32 LE), as the launch stage lays it out. */
async function encodeMarketAccount(f: MarketFields): Promise<Buffer> {
  const data = await encodeMarket(f);
  if (f.launchLpRate) {
    data.writeUInt32LE(Number(f.launchLpRate[0]), data.length - 8);
    data.writeUInt32LE(Number(f.launchLpRate[1]), data.length - 4);
  }
  return data;
}

// ---- launches (LAUNCH-DESIGN §2.1: the 190-byte Launch account, written field by field) ----

export interface LaunchFields {
  marketId: bigint;
  status: number;
  metadataHash: Uint8Array;
  closeTs: number;
  resolutionDeadline: number;
  fundingDeadline: number;
  threshold: bigint;
  pledged: [bigint, bigint];
  pledgeCount: number;
  proposer: PublicKey;
  createdAt: number;
  graduatedAt: number;
  launchFee: bigint;
}

export const LAUNCH_ID = 515_151n;

/** A funding launch of 100 USDC with 50 Yes and 55 No pledged (the design's worked example), a day to go. */
export const launchFields = (over: Partial<LaunchFields> = {}): LaunchFields => ({
  marketId: LAUNCH_ID,
  status: 1,
  metadataHash: new Uint8Array(32).fill(9),
  closeTs: NOW + 3 * 86_400,
  resolutionDeadline: NOW + 3 * 86_400 + 8 * 86_400,
  fundingDeadline: NOW + 86_400,
  threshold: 100_000_000n,
  pledged: [50_000_000n, 55_000_000n],
  pledgeCount: 4,
  proposer: Keypair.generate().publicKey,
  createdAt: NOW - 3_600,
  graduatedAt: 0,
  launchFee: 0n,
  ...over,
});

export function encodeLaunch(f: LaunchFields): Buffer {
  const [, bump] = PublicKey.findProgramAddressSync([Buffer.from('launch'), Buffer.from(new BN(f.marketId.toString()).toArray('le', 8))], venueProgram.programId);
  const b = Buffer.alloc(190);
  Buffer.from(launchAccountDiscriminator()).copy(b, 0);
  b.writeBigUInt64LE(f.marketId, 8);
  b.writeUInt8(bump, 16);
  b.writeUInt8(f.status, 17);
  Buffer.from(f.metadataHash).copy(b, 18);
  b.writeBigInt64LE(BigInt(f.closeTs), 50);
  b.writeBigInt64LE(BigInt(f.resolutionDeadline), 58);
  b.writeBigInt64LE(BigInt(f.fundingDeadline), 66);
  b.writeBigUInt64LE(f.threshold, 74);
  b.writeBigUInt64LE(f.pledged[0], 82);
  b.writeBigUInt64LE(f.pledged[1], 90);
  b.writeUInt32LE(f.pledgeCount, 98);
  Buffer.from(f.proposer.toBytes()).copy(b, 102);
  b.writeBigInt64LE(BigInt(f.createdAt), 134);
  b.writeBigInt64LE(BigInt(f.graduatedAt), 142);
  b.writeBigUInt64LE(f.launchFee, 150);
  return b;
}

/**
 * The Market a launch of `yes`/`no` pledges opens (the SDK twin's graduation: reserves [N′, Y′], the pledgers' shares
 * and refund ledger, founder LP = total LP = A′, launch_lp_rate), as MarketFields; `over` sets the rest.
 */
export function launchedMarketFields(yes: bigint, no: bigint, over: Partial<MarketFields> = {}): MarketFields {
  const g = launchMath.graduation(yes, no).market;
  return marketFields({
    id: LAUNCH_ID,
    n: 2,
    reserves: g.reserves.slice(0, 2),
    totalLp: g.totalLp,
    outcomeShares: g.outcomeShares.slice(0, 2),
    outcomeCollateral: g.outcomeCollateral.slice(0, 2),
    traderCollateral: g.traderCollateral,
    refundsOwed: g.refundsOwed,
    marketCredits: g.marketCredits,
    launchLpRate: g.launchLpRate,
    ...over,
    raw: { founder_lp: bn(g.founderLp), protocol_fees: bn(g.protocolFees), snap_reserves: quad(g.snapReserves), ...(over.raw ?? {}) },
  });
}

export interface ConfigFields {
  protocolFeeBps: number;
  creatorFeeBps: number;
  lpFeeBps: number;
  minTrade: bigint;
  minLiquidity: bigint;
  maxBuyBps: number;
  paused: number;
  voteWindow: number;
  disputeWindow: number;
  winnerClaimPriority: number;
  /** K-2: the vote bond floor, bps of the market's collateral (0 = the flat vote bond only). */
  bondFloorBps?: number;
  /** What every new market pays into its fee pot (micro-USDC; 0 = none). */
  creationFee?: bigint;
}

export const configFields = (over: Partial<ConfigFields> = {}): ConfigFields => ({
  protocolFeeBps: 100,
  creatorFeeBps: 100,
  lpFeeBps: 100,
  minTrade: 1_000_000n,
  minLiquidity: 10_000_000n,
  maxBuyBps: 1_000,
  paused: 0,
  voteWindow: 86_400,
  disputeWindow: 86_400,
  winnerClaimPriority: 3_600,
  ...over,
});

export async function encodeConfig(c: ConfigFields): Promise<Buffer> {
  const k = () => Keypair.generate().publicKey;
  return venueProgram.coder.accounts.encode('VenueConfig', zeroStruct('VenueConfig', {
    version: 1,
    cluster: 3,
    bump: 255,
    vault_bump: 255,
    admin: k(),
    pending_admin: PublicKey.default,
    guardian: k(),
    caller_authority: program.authorityPda,
    usdc_mint: k(),
    vault: venueProgram.vaultPda,
    trading_closer: k(),
    protocol_fee_bps: c.protocolFeeBps,
    creator_fee_bps: c.creatorFeeBps,
    lp_fee_bps: c.lpFeeBps,
    min_trade: bn(c.minTrade),
    min_liquidity: bn(c.minLiquidity),
    max_buy_bps: c.maxBuyBps,
    paused: c.paused,
    vote_window: bn(c.voteWindow),
    dispute_window: bn(c.disputeWindow),
    disputed_timeout: bn(7 * 86_400),
    vote_bond: bn(1_000_000),
    min_voters: 3,
    dispute_bond_multiplier: 2,
    committee_quorum: 3,
    resolver_reward_bps: 50,
    winner_claim_priority: bn(c.winnerClaimPriority),
    pending_eta: bn(0),
    bond_floor_bps: c.bondFloorBps ?? 0,
    creation_fee: bn(c.creationFee ?? 0n),
  }));
}

// ---- turbo ----

export interface RoundFields {
  symbol: string;
  openTs: number;
  /** Seconds the round runs (close_ts = open_ts + duration). */
  duration: number;
  closeWindow: number;
  status: number;
  winner: number;
  priceAccount: PublicKey;
  feedId: Uint8Array;
  baselinePrice: bigint;
  baselineConf: bigint;
  expo: number;
  closePrice: bigint;
  closeConf: bigint;
  closePublishTime: number;
  poolUp: bigint;
  poolDown: bigint;
  feePot: bigint;
  betsUp: number;
  betsDown: number;
  payoutPool: bigint;
  winningStake: bigint;
  claimedUp: bigint;
  claimedDown: bigint;
  paidOut: bigint;
}

/** The Pyth SOL/USD feed id (solana/crates/veiled-pyth fixture). */
export const SOL_FEED_ID = Uint8Array.from(Buffer.from('ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d', 'hex'));
export const PYTH_SOL = new PublicKey('7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE');

export const roundFields = (over: Partial<RoundFields> = {}): RoundFields => ({
  symbol: 'SOL',
  openTs: NOW - 60,
  duration: 300,
  closeWindow: 120,
  status: 1,
  winner: 0,
  priceAccount: PYTH_SOL,
  feedId: SOL_FEED_ID,
  baselinePrice: 15_000_000_000n,
  baselineConf: 7_000_000n,
  expo: -8,
  closePrice: 0n,
  closeConf: 0n,
  closePublishTime: 0,
  poolUp: 0n,
  poolDown: 0n,
  feePot: 0n,
  betsUp: 0,
  betsDown: 0,
  payoutPool: 0n,
  winningStake: 0n,
  claimedUp: 0n,
  claimedDown: 0n,
  paidOut: 0n,
  ...over,
});

/** The round's id, asset id and PDA (`["round", sha256(symbol ‖ open_ts)]`). */
export function roundKeys(f: Pick<RoundFields, 'symbol' | 'openTs'>): { id: Uint8Array; assetId: bigint; address: PublicKey } {
  const id = roundId(f.symbol, BigInt(f.openTs));
  return { id, assetId: assetIdFromHash(id), address: venueProgram.roundPda(id) };
}

const symbolBytes = (sym: string) => {
  const b = Buffer.alloc(16);
  Buffer.from(sym, 'ascii').copy(b);
  return [...b];
};

export async function encodeRound(f: RoundFields): Promise<Buffer> {
  const { id, assetId } = roundKeys(f);
  const closeTs = f.openTs + f.duration;
  return venueProgram.coder.accounts.encode('TurboRound', zeroStruct('TurboRound', {
    asset_id: bn(assetId),
    round_id: [...id],
    bump: 255,
    status: f.status,
    winner: f.winner,
    symbol_len: f.symbol.length,
    symbol: symbolBytes(f.symbol),
    opener: Keypair.generate().publicKey,
    price_account: f.priceAccount,
    feed_id: [...f.feedId],
    close_window: bn(f.closeWindow),
    baseline_price: bn(f.baselinePrice),
    baseline_conf: bn(f.baselineConf),
    baseline_expo: f.expo,
    baseline_publish_time: bn(f.openTs - 1),
    open_ts: bn(f.openTs),
    close_ts: bn(closeTs),
    betting_deadline: bn(turboBettingDeadline(f.openTs, closeTs)),
    pool_up: bn(f.poolUp),
    pool_down: bn(f.poolDown),
    fee_pot: bn(f.feePot),
    bets_up: f.betsUp,
    bets_down: f.betsDown,
    close_price: bn(f.closePrice),
    close_conf: bn(f.closeConf),
    close_publish_time: bn(f.closePublishTime),
    payout_pool: bn(f.payoutPool),
    winning_stake: bn(f.winningStake),
    claimed_up: bn(f.claimedUp),
    claimed_down: bn(f.claimedDown),
    paid_out: bn(f.paidOut),
    settled_at: bn(f.status === 1 ? 0 : closeTs + 5),
  }));
}

export async function encodeFeed(f: { symbol: string; priceAccount: PublicKey; feedId: Uint8Array; duration: number; closeWindow: number; enabled: boolean }): Promise<Buffer> {
  return venueProgram.coder.accounts.encode('TurboFeed', zeroStruct('TurboFeed', {
    bump: 255,
    symbol_len: f.symbol.length,
    symbol: symbolBytes(f.symbol),
    price_account: f.priceAccount,
    feed_id: [...f.feedId],
    duration: bn(f.duration),
    close_window: bn(f.closeWindow),
    enabled: f.enabled,
  }));
}

export async function encodeCommittee(members: PublicKey[], quorum: number): Promise<Buffer> {
  return venueProgram.coder.accounts.encode('Committee', zeroStruct('Committee', { version: 1, bump: 255, quorum, members, updated_at: bn(NOW - 1_000) }));
}

// ---- parlays ----

export interface GlobalsFields {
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
  /** set_parlay_risk: the house margin per leg and the aggregate cap per leg market (0 = fair odds / no cap). */
  legMarginBps?: number;
  legExposureCapBps?: number;
}

/** NEAR's defaults (min stake 0.1 USDC, 2 % win fee, 1 % leg cap, 1,000× combined) with a 500 USDC pool. */
export const globalsFields = (over: Partial<GlobalsFields> = {}): GlobalsFields => ({
  enabled: true,
  pool: 500_000_000n,
  exposure: 0n,
  fees: 0n,
  minStake: 100_000n,
  maxPayout: 100_000_000_000n,
  feeBps: 200,
  defaultLegCapBps: 100,
  maxCombinedOddsBps: 10_000_000n,
  tickets: 0n,
  activeTickets: 0n,
  ...over,
});

export async function encodeGlobals(g: GlobalsFields): Promise<Buffer> {
  return venueProgram.coder.accounts.encode('ParlayGlobals', zeroStruct('ParlayGlobals', {
    bump: PublicKey.findProgramAddressSync([Buffer.from('parlay')], venueProgram.programId)[1],
    enabled: g.enabled,
    pool: bn(g.pool),
    exposure: bn(g.exposure),
    fees: bn(g.fees),
    min_stake: bn(g.minStake),
    max_payout: bn(g.maxPayout),
    fee_bps: g.feeBps,
    default_leg_cap_bps: g.defaultLegCapBps,
    max_combined_odds_bps: bn(g.maxCombinedOddsBps),
    tickets: bn(g.tickets),
    active_tickets: bn(g.activeTickets),
    leg_margin_bps: g.legMarginBps ?? 0,
    leg_exposure_cap_bps: g.legExposureCapBps ?? 0,
  }));
}

export interface TicketFields {
  legs: { marketId: bigint; outcome: number; oddsBps: bigint }[];
  nf1: Uint8Array;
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

/** A ticket's id, asset id and PDA from its legs and nf1 (venue `ticket_id`, `asset_id`, `ticket_address`). */
export function ticketKeys(legs: readonly { marketId: bigint; outcome: number }[], nf1: Uint8Array): { id: Uint8Array; assetId: bigint; address: PublicKey } {
  const id = parlayTicketId(legs, nf1);
  return { id, assetId: parlayAssetId(id), address: venueProgram.ticketPda(id) };
}

export async function encodeTicket(t: TicketFields): Promise<Buffer> {
  const { id, assetId } = ticketKeys(t.legs, t.nf1);
  const legs = [0, 1, 2, 3].map((i) => {
    const l = t.legs[i];
    return { market_id: bn(l?.marketId ?? 0n), outcome: l?.outcome ?? 0, odds_bps: bn(l?.oddsBps ?? 0n) };
  });
  return venueProgram.coder.accounts.encode('Ticket', zeroStruct('Ticket', {
    asset_id: bn(assetId),
    ticket_id: [...id],
    bump: PublicKey.findProgramAddressSync([Buffer.from('ticket'), Buffer.from(id)], venueProgram.programId)[1],
    n: t.legs.length,
    legs,
    stake: bn(t.stake),
    payout: bn(t.payout),
    combined_odds_bps: bn(t.combinedOddsBps),
    fee_bps: t.feeBps,
    status: t.status,
    claimed: t.claimed,
    created_ts: bn(t.createdTs),
    created_slot: bn(t.createdSlot),
    settled_ts: bn(t.settledTs),
    payer: Keypair.generate().publicKey,
  }));
}

/** `Program data:` payload of a venue `emit!`. */
export function venueEventData(name: string, data: Record<string, unknown>): string {
  const ev = (venueProgram.coder as unknown as { types: { encode(n: string, d: unknown): Buffer } }).types.encode(name, data);
  const disc = (VENUE_IDL.events as unknown as { name: string; discriminator: number[] }[]).find((e) => e.name === name)!.discriminator;
  return Buffer.concat([Buffer.from(disc), ev]).toString('base64');
}

/** The venue accounts the fake cluster holds (address → owner + data); `rentCalls` counts rent lookups. */
export interface VenueChain {
  accounts: Map<string, { owner: PublicKey; data: Buffer }>;
  rentCalls: number[];
  /** The slot every read answers at (K-1 compares it with a market's snap_slot). */
  slot: number;
}

export interface VenueEnv extends Env {
  chain: VenueChain;
  venueState: VenueState;
  /** The fake RPC behind `venueState` (a test may wrap it, e.g. to count calls). */
  venueRpc: VenueRpc;
  /** Metadata outcome counts by hash, as the store answers the relayer. */
  metadata: Map<string, number>;
  /** Metadata hash → its decidesAt in Unix seconds (unset: the document has none). */
  decides: Map<string, number>;
  setMarket(f: MarketFields, address?: PublicKey): Promise<void>;
  /** Stores a Launch at its PDA and returns that address. */
  setLaunch(f: LaunchFields): PublicKey;
  setConfig(c: ConfigFields): Promise<void>;
  /** Stores a TurboRound at its PDA and returns that address. */
  setRound(f: RoundFields): Promise<PublicKey>;
  /** Stores ParlayGlobals at `["parlay"]`. */
  setGlobals(g: GlobalsFields): Promise<void>;
  /** Stores a Ticket at the PDA of its legs and nf1 and returns that address. */
  setTicket(t: TicketFields): Promise<PublicKey>;
}

/** The RPC methods the venue reads use. */
export type VenueRpc = ConstructorParameters<typeof VenueState>[1];

export async function makeVenueEnv(opts: Partial<RelayerOptions> = {}): Promise<VenueEnv> {
  const chain: VenueChain = { accounts: new Map(), rentCalls: [], slot: 1_000 };
  const info = (k: PublicKey) => {
    const a = chain.accounts.get(k.toBase58());
    return a ? { owner: a.owner, data: a.data, lamports: 1, executable: false } : null;
  };
  const rpc = {
    getAccountInfo: async (k: PublicKey) => info(k),
    getMultipleAccountsInfoAndContext: async (keys: PublicKey[]) => ({ context: { slot: chain.slot }, value: keys.map(info) }),
    // Every memcmp and dataSize filter VenueState sends (Market's discriminator without one, as the earlier callers
    // expect), and `withContext` (the slot the parlay legs are priced on).
    getProgramAccounts: async (owner: PublicKey, cfg?: { withContext?: boolean; filters?: ({ memcmp: { offset: number; bytes: string } } | { dataSize: number })[] }) => {
      const given = cfg?.filters ?? [];
      const sizes = given.flatMap((f) => ('dataSize' in f ? [f.dataSize] : []));
      const memcmps = given.flatMap((f) => ('memcmp' in f ? [f.memcmp] : []));
      const filters = given.length
        ? memcmps.map((f) => ({ offset: f.offset, bytes: Buffer.from(bs58.decode(f.bytes)) }))
        : [{ offset: 0, bytes: Buffer.from(venueProgram.accountDiscriminator('Market')) }];
      const value = [...chain.accounts.entries()]
        .filter(([, a]) => a.owner.equals(owner) && sizes.every((n) => a.data.length === n))
        .filter(([, a]) => filters.every((f) => a.data.subarray(f.offset, f.offset + f.bytes.length).equals(f.bytes)))
        .map(([k, a]) => ({ pubkey: new PublicKey(k), account: { owner: a.owner, data: a.data, lamports: 1, executable: false } }));
      return cfg?.withContext ? { context: { slot: chain.slot }, value } : value;
    },
    getMinimumBalanceForRentExemption: async (bytes: number) => {
      chain.rentCalls.push(bytes);
      return rentFor(bytes);
    },
  };
  const venueState = new VenueState(venueProgram, rpc as never, { configMs: 0, marketsMs: 0, roundsMs: 0, feedsMs: 0, priceMs: 0, chainlinkPriceMs: 0, parlayMs: 0, accountMs: 0 });
  const metadata = new Map<string, number>();
  const decides = new Map<string, number>();
  const env = (await makeEnv({
    venue: {
      program: venueProgram, state: venueState, metadataOutcomes: async (h) => metadata.get(h) ?? null,
      metadataDecidesAt: async (h) => decides.get(h) ?? null,
    },
    ...opts,
  })) as VenueEnv;
  env.chain = chain;
  env.venueState = venueState;
  env.venueRpc = rpc as unknown as VenueRpc;
  env.metadata = metadata;
  env.decides = decides;
  env.setMarket = async (f, address = venueProgram.marketPda(f.id)) => {
    chain.accounts.set(address.toBase58(), { owner: venueProgram.programId, data: await encodeMarketAccount(f) });
  };
  env.setLaunch = (f) => {
    const address = venueProgram.launchPda(f.marketId);
    chain.accounts.set(address.toBase58(), { owner: venueProgram.programId, data: encodeLaunch(f) });
    return address;
  };
  env.setConfig = async (c) => {
    chain.accounts.set(venueProgram.configPda.toBase58(), { owner: venueProgram.programId, data: await encodeConfig(c) });
    venueState.invalidateConfig();
  };
  env.setRound = async (f) => {
    const { address } = roundKeys(f);
    chain.accounts.set(address.toBase58(), { owner: venueProgram.programId, data: await encodeRound(f) });
    return address;
  };
  env.setGlobals = async (g) => {
    chain.accounts.set(venueProgram.parlayGlobalsPda.toBase58(), { owner: venueProgram.programId, data: await encodeGlobals(g) });
  };
  env.setTicket = async (t) => {
    const { address } = ticketKeys(t.legs, t.nf1);
    chain.accounts.set(address.toBase58(), { owner: venueProgram.programId, data: await encodeTicket(t) });
    return address;
  };
  await env.setConfig(configFields());
  await env.setMarket(marketFields());
  return env;
}

// ---- proofs ----

const alice = { ...deriveKeys(hexToBytes(fx.wallets.alice.signatureHex)), origin: origin(fx.wallets.alice.pubkey.base58) };

/** A note of any class that really sits in its own two-leaf tree (tree 0), so the planner can build its path. */
export function craftedNote(kind: number, asset: bigint, sub: number, amount: bigint, blinding = 987_654_321n): { note: OwnedNote; tree: IncrementalTree } {
  const c = commitment({ kind, asset, sub, amount, ownerBlind: ownerBlindFor(alice.pk, blinding, alice.origin) });
  const tree = IncrementalTree.fromLeaves([c, 0n], { id: 0 });
  return { tree, note: { tree: 0, index: 0, commitment: c, kind, asset, sub, amount, blinding, nullifier: 1n, status: 'unspent', minted: false } };
}

export interface Proven {
  plan: TransactPlan;
  body: RelayRequest;
  /** The crafted tree's root (hex), which the fake Veiled state must list as known. */
  rootHex: string;
}

/**
 * Plans and proves a venue action spending one crafted note, bound to the fixture program (cluster 3, Treasury USDC
 * fee recipient) and the relayer's clock.
 */
export async function proveVenue(p: {
  action: number;
  side: number;
  noteKind: number;
  noteAsset: bigint;
  noteSub: number;
  noteAmount: bigint;
  outAmount: bigint;
  fee: bigint;
  minOutput: bigint;
  market: PublicKey | null;
  marketId: bigint | null;
  create?: { metadataHash: Uint8Array; closeTs: bigint; resolutionDeadline: bigint };
  /** PARLAY_BUY: the slip; the planner derives the ticket (`market`, `marketId` null) and the body carries the legs. */
  parlay?: { legs: { marketId: bigint; outcome: number }[] };
  /**
   * EVIDENCE_COMMIT / EVIDENCE_CLAIM: the pot's market id (and the commit's content hash and stake). The planner
   * derives the commit's item (`market`, `marketId` null); the body carries `evidence_market_id`.
   */
  evidence?: { marketId: bigint; contentHash?: Uint8Array; stake?: bigint; advance?: bigint };
}): Promise<Proven> {
  const { note, tree } = craftedNote(p.noteKind, p.noteAsset, p.noteSub, p.noteAmount);
  const plan = planTransact({
    keys: alice,
    tree,
    programId: new PublicKey(PROGRAM_ID),
    cluster: 3,
    feeRecipient: program.treasuryUsdcPda,
    // The program's ceiling (the fake Config has no max_fee): a create's fee includes the Market rent.
    maxFee: 1_000_000n,
    now: BigInt(NOW),
    notes: [note],
    action: p.action,
    side: p.side,
    market: p.market,
    marketId: p.marketId,
    outAmount: p.outAmount,
    fee: p.fee,
    minOutput: p.minOutput,
    recipient: null,
    ...(p.create ? { create: p.create } : {}),
    ...(p.parlay ? { parlay: p.parlay } : {}),
    ...(p.evidence ? { evidence: p.evidence } : {}),
  });
  const proof = await proveSpend(plan.built.inputs, { wasmUrl: WASM, zkeyUrl: ZKEY, singleThread: true });
  const market = plan.parlay?.ticket ?? plan.evidence?.item ?? p.market;
  const legs = plan.parlay ? plan.parlay.remaining.slice(1) : null;
  const body = toRelayRequest(withProof(plan, proof.proof128), plan.nf1, plan.nf2, market, legs);
  // The relay body's evidence field (the SDK's RelayRequest does not carry it yet).
  if (plan.evidence) Object.assign(body, { evidence_market_id: plan.evidence.marketId.toString() });
  return { plan, body, rootHex: bytesToHex(plan.args.root) };
}

export { KIND };
