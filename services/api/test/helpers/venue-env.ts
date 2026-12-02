// The venue (NEAR-PORT §2.1–2.3) for the relayer tests: Market, VenueConfig, TurboRound, TurboFeed and Committee
// accounts encoded with the venue IDL coder (as the program stores them), a fake RPC that serves them (honouring the
// discriminator filter of getProgramAccounts), and real spend proofs for actions 5–13 made with the SDK planner and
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
import { assetIdFromHash, roundId, VENUE_IDL, type RelayRequest } from '../../src/sdk.js';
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
}

export interface VenueEnv extends Env {
  chain: VenueChain;
  venueState: VenueState;
  /** Metadata outcome counts by hash, as the store answers the relayer. */
  metadata: Map<string, number>;
  setMarket(f: MarketFields, address?: PublicKey): Promise<void>;
  setConfig(c: ConfigFields): Promise<void>;
  /** Stores a TurboRound at its PDA and returns that address. */
  setRound(f: RoundFields): Promise<PublicKey>;
}

export async function makeVenueEnv(opts: Partial<RelayerOptions> = {}): Promise<VenueEnv> {
  const chain: VenueChain = { accounts: new Map(), rentCalls: [] };
  const rpc = {
    getAccountInfo: async (k: PublicKey) => {
      const a = chain.accounts.get(k.toBase58());
      return a ? { owner: a.owner, data: a.data, lamports: 1, executable: false } : null;
    },
    // The discriminator filter VenueState sends (Market without one, as the earlier callers expect).
    getProgramAccounts: async (owner: PublicKey, cfg?: { filters?: { memcmp: { offset: number; bytes: string } }[] }) => {
      const f = cfg?.filters?.[0]?.memcmp;
      const disc = f ? Buffer.from(bs58.decode(f.bytes)) : Buffer.from(venueProgram.accountDiscriminator('Market'));
      return [...chain.accounts.entries()]
        .filter(([, a]) => a.owner.equals(owner) && a.data.subarray(f?.offset ?? 0, (f?.offset ?? 0) + disc.length).equals(disc))
        .map(([k, a]) => ({ pubkey: new PublicKey(k), account: { owner: a.owner, data: a.data, lamports: 1, executable: false } }));
    },
    getMinimumBalanceForRentExemption: async (bytes: number) => {
      chain.rentCalls.push(bytes);
      return rentFor(bytes);
    },
  };
  const venueState = new VenueState(venueProgram, rpc as never, { configMs: 0, marketsMs: 0, roundsMs: 0, feedsMs: 0, priceMs: 0 });
  const metadata = new Map<string, number>();
  const env = (await makeEnv({
    venue: { program: venueProgram, state: venueState, metadataOutcomes: async (h) => metadata.get(h) ?? null },
    ...opts,
  })) as VenueEnv;
  env.chain = chain;
  env.venueState = venueState;
  env.metadata = metadata;
  env.setMarket = async (f, address = venueProgram.marketPda(f.id)) => {
    chain.accounts.set(address.toBase58(), { owner: venueProgram.programId, data: await encodeMarket(f) });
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
  market: PublicKey;
  marketId: bigint;
  create?: { metadataHash: Uint8Array; closeTs: bigint; resolutionDeadline: bigint };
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
  });
  const proof = await proveSpend(plan.built.inputs, { wasmUrl: WASM, zkeyUrl: ZKEY, singleThread: true });
  return { plan, body: toRelayRequest(withProof(plan, proof.proof128), plan.nf1, plan.nf2, p.market), rootHex: bytesToHex(plan.args.root) };
}

export { KIND };
