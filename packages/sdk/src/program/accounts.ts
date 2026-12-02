// Decoders for the program's accounts (§5.1) and events (§5.4, §12). Discriminators come from the IDL.
import { PublicKey } from '@solana/web3.js';
import { type PublicKeyLike, base58Decode, equalBytes } from '../bytes.js';
import { Reader } from './borsh.js';
import { EVENT_IX_TAG, PROGRAM_ID } from './constants.js';
import { IDL } from './idl.js';
import { eventAuthorityPda, pk } from './pda.js';

const TREE_DEPTH = 20;
const ROOT_HISTORY = 128;

interface Named {
  name: string;
  discriminator: readonly number[];
}
const disc = (list: readonly Named[], name: string): Uint8Array => {
  const x = list.find((a) => a.name === name);
  if (!x) throw new Error(`${name} not in the IDL`);
  return Uint8Array.from(x.discriminator);
};
const ACC = IDL.accounts as unknown as readonly Named[];
const EV = IDL.events as unknown as readonly Named[];

function check(data: Uint8Array, name: string): Reader {
  const d = disc(ACC, name);
  if (data.length < 8 || !equalBytes(data.subarray(0, 8), d)) throw new Error(`not a ${name} account`);
  return new Reader(data, 8);
}
const key = (r: Reader) => new PublicKey(r.fixed(32));

export interface Config {
  version: number;
  cluster: number;
  bump: number;
  authorityBump: number;
  admin: PublicKey;
  pendingAdmin: PublicKey;
  guardian: PublicKey;
  screeningSigner: PublicKey;
  usdcMint: PublicKey;
  pmammProgram: PublicKey;
  daoUsdc: PublicKey;
  tree: PublicKey;
  authority: PublicKey;
  poolUsdc: PublicKey;
  treasuryUsdc: PublicKey;
  minFee: bigint;
  maxDeposit: bigint;
  walletCap24h: bigint;
  tvlCap: bigint;
  tvl: bigint;
  attestationMaxTtl: bigint;
  depositsPaused: boolean;
}

export function decodeConfig(data: Uint8Array): Config {
  const r = check(data, 'Config');
  return {
    version: r.u8(),
    cluster: r.u8(),
    bump: r.u8(),
    authorityBump: r.u8(),
    admin: key(r),
    pendingAdmin: key(r),
    guardian: key(r),
    screeningSigner: key(r),
    usdcMint: key(r),
    pmammProgram: key(r),
    daoUsdc: key(r),
    tree: key(r),
    authority: key(r),
    poolUsdc: key(r),
    treasuryUsdc: key(r),
    minFee: r.u64(),
    maxDeposit: r.u64(),
    walletCap24h: r.u64(),
    tvlCap: r.u64(),
    tvl: r.u64(),
    attestationMaxTtl: r.i64(),
    depositsPaused: r.bool(),
  };
}

export interface MarketRecord {
  market: PublicKey;
  marketId: bigint;
  yesMint: PublicKey;
  noMint: PublicKey;
  poolYes: PublicKey;
  poolNo: PublicKey;
  curated: boolean;
  listed: boolean;
  settled: boolean;
  /** 0 until settled, then 1 YES / 2 NO. */
  winningSide: number;
  bump: number;
}

export function decodeMarketRecord(data: Uint8Array): MarketRecord {
  const r = check(data, 'MarketRecord');
  return {
    market: key(r),
    marketId: r.u64(),
    yesMint: key(r),
    noMint: key(r),
    poolYes: key(r),
    poolNo: key(r),
    curated: r.bool(),
    listed: r.bool(),
    settled: r.bool(),
    winningSide: r.u8(),
    bump: r.u8(),
  };
}

export interface Depositor {
  windowStart: bigint;
  amountInWindow: bigint;
  bump: number;
}

export function decodeDepositor(data: Uint8Array): Depositor {
  const r = check(data, 'Depositor');
  return { windowStart: r.i64(), amountInWindow: r.u64(), bump: r.u8() };
}

export interface TreeState {
  nextIndex: bigint;
  rootIndex: number;
  /** The newest root (32-byte big-endian). */
  root: Uint8Array;
  /** The ring of recent roots, newest first (unused slots skipped). */
  recentRoots: Uint8Array[];
}

/** Zero-copy Tree: next_index u64, root_index u64, filled[20], zeros[21], roots[128] (32 bytes each). */
export function decodeTree(data: Uint8Array): TreeState {
  const r = check(data, 'Tree');
  const nextIndex = r.u64();
  const rootIndex = Number(r.u64());
  r.fixed(32 * TREE_DEPTH);
  r.fixed(32 * (TREE_DEPTH + 1));
  const roots: Uint8Array[] = [];
  for (let i = 0; i < ROOT_HISTORY; i++) roots.push(r.fixed(32));
  const zero = new Uint8Array(32);
  const recentRoots: Uint8Array[] = [];
  for (let k = 0; k < ROOT_HISTORY; k++) {
    const x = roots[(rootIndex - k + ROOT_HISTORY) % ROOT_HISTORY] as Uint8Array;
    if (!equalBytes(x, zero)) recentRoots.push(x);
  }
  return { nextIndex, rootIndex, root: roots[rootIndex] as Uint8Array, recentRoots };
}

// ---------------------------------------------------------------- events

export interface DepositedEvent {
  name: 'Deposited';
  index: bigint;
  commitment: Uint8Array;
  amount: bigint;
  depositor: PublicKey;
  memo: Uint8Array;
  root: Uint8Array;
}
export interface LeavesEvent {
  name: 'Leaves';
  index: bigint;
  /** The two nullifiers this action spent (32-byte big-endian). */
  nf1: Uint8Array;
  nf2: Uint8Array;
  /** Change note (memoA). */
  left: Uint8Array;
  /** Minted note (memoB); zero for WITHDRAW. */
  right: Uint8Array;
  action: number;
  market: PublicKey;
  side: number;
  mintedAmount: bigint;
  root: Uint8Array;
  memoA: Uint8Array;
  memoB: Uint8Array;
}
export interface WithdrawnEvent {
  name: 'Withdrawn';
  nf1: Uint8Array;
  nf2: Uint8Array;
  recipient: PublicKey;
  /** Paid to the recipient (out_amount − fee). */
  amount: bigint;
  fee: bigint;
}
export interface SettledEvent {
  name: 'Settled';
  market: PublicKey;
  winningSide: number;
  amount: bigint;
}
export interface MarketRegisteredEvent {
  name: 'MarketRegistered';
  market: PublicKey;
  marketId: bigint;
  curated: boolean;
}
export interface ConfigChangedEvent {
  name: 'ConfigChanged';
  field: string;
}
export type VeiledEvent = DepositedEvent | LeavesEvent | WithdrawnEvent | SettledEvent | MarketRegisteredEvent | ConfigChangedEvent;

/** Events the program emits as self-CPIs (inner instructions); the others are log events. */
export const CPI_EVENTS = ['Deposited', 'Leaves', 'Withdrawn', 'Settled'] as const;

/** Decodes one event payload (discriminator + Borsh); null if it is not a veiled event. */
export function decodeEvent(data: Uint8Array): VeiledEvent | null {
  for (const e of EV) {
    if (data.length < 8 || !equalBytes(data.subarray(0, 8), Uint8Array.from(e.discriminator))) continue;
    const r = new Reader(data, 8);
    switch (e.name) {
      case 'Deposited':
        return { name: 'Deposited', index: r.u64(), commitment: r.fixed(32), amount: r.u64(), depositor: key(r), memo: r.bytes(), root: r.fixed(32) };
      case 'Leaves':
        return {
          name: 'Leaves', index: r.u64(), nf1: r.fixed(32), nf2: r.fixed(32), left: r.fixed(32), right: r.fixed(32), action: r.u8(),
          market: key(r), side: r.u8(), mintedAmount: r.u64(), root: r.fixed(32), memoA: r.bytes(), memoB: r.bytes(),
        };
      case 'Withdrawn':
        return { name: 'Withdrawn', nf1: r.fixed(32), nf2: r.fixed(32), recipient: key(r), amount: r.u64(), fee: r.u64() };
      case 'Settled':
        return { name: 'Settled', market: key(r), winningSide: r.u8(), amount: r.u64() };
      case 'MarketRegistered':
        return { name: 'MarketRegistered', market: key(r), marketId: r.u64(), curated: r.bool() };
      case 'ConfigChanged':
        return { name: 'ConfigChanged', field: r.string() };
      default:
        return null;
    }
  }
  return null;
}

/** Decodes the data of an event self-CPI instruction (EVENT_IX_TAG || discriminator || Borsh); null otherwise. */
export function decodeEventInstruction(data: Uint8Array): VeiledEvent | null {
  if (data.length < 16 || !equalBytes(data.subarray(0, 8), EVENT_IX_TAG)) return null;
  return decodeEvent(data.subarray(8));
}

/** One inner instruction as RPC `getTransaction` returns it (data base58 or raw bytes). */
export interface InnerInstructionLike {
  programIdIndex: number;
  accounts: readonly number[];
  data: string | Uint8Array;
  stackHeight?: number | null;
}

/**
 * Events the veiled program emitted as self-CPIs, in order. `accountKeys` is the transaction's full key list as the
 * runtime indexes it (static keys, then loaded writable, then loaded readonly addresses); `innerInstructions` is
 * `meta.innerInstructions`. Only instructions of the veiled program whose single account is its event authority
 * count: the runtime only lets the program itself sign for that PDA, so these cannot be forged (a direct call with
 * the event tag fails with ConstraintSigner).
 */
export function parseCpiEvents(
  accountKeys: readonly PublicKeyLike[],
  innerInstructions: readonly { index: number; instructions: readonly InnerInstructionLike[] }[],
  programId: PublicKeyLike = PROGRAM_ID,
): VeiledEvent[] {
  const keys = accountKeys.map((k) => pk(k).toBase58());
  const prog = pk(programId).toBase58();
  const authority = eventAuthorityPda(programId).toBase58();
  const out: VeiledEvent[] = [];
  const sorted = [...innerInstructions].sort((a, b) => a.index - b.index);
  for (const group of sorted) {
    for (const ix of group.instructions) {
      if (keys[ix.programIdIndex] !== prog) continue;
      if (ix.stackHeight != null && ix.stackHeight < 2) continue;
      if (ix.accounts.length !== 1 || keys[ix.accounts[0] as number] !== authority) continue;
      const data = typeof ix.data === 'string' ? base58Decode(ix.data) : ix.data;
      const ev = decodeEventInstruction(data);
      if (ev) out.push(ev);
    }
  }
  return out;
}

/** Minimal shape of a web3.js `VersionedTransactionResponse` / `TransactionResponse` used by eventsFromTransaction. */
export interface TransactionResponseLike {
  transaction: { message: { getAccountKeys(args?: { accountKeysFromLookups?: LoadedAddresses | null }): MessageAccountKeysLike } };
  meta: {
    innerInstructions?: readonly { index: number; instructions: readonly InnerInstructionLike[] }[] | null;
    loadedAddresses?: LoadedAddresses | null;
    logMessages?: readonly string[] | null;
  } | null;
}
interface LoadedAddresses {
  writable: PublicKey[];
  readonly: PublicKey[];
}
interface MessageAccountKeysLike {
  staticAccountKeys: readonly PublicKey[];
  accountKeysFromLookups?: LoadedAddresses | null;
}

/** All veiled events of a confirmed transaction: self-CPI events, then log events (MarketRegistered, ConfigChanged). */
export function eventsFromTransaction(tx: TransactionResponseLike, programId: PublicKeyLike = PROGRAM_ID): VeiledEvent[] {
  if (!tx.meta) return [];
  const k = tx.transaction.message.getAccountKeys({ accountKeysFromLookups: tx.meta.loadedAddresses ?? null });
  const lookups = k.accountKeysFromLookups;
  const keys = [...k.staticAccountKeys, ...(lookups?.writable ?? []), ...(lookups?.readonly ?? [])];
  const cpi = parseCpiEvents(keys, tx.meta.innerInstructions ?? [], programId);
  const logs = parseEvents(tx.meta.logMessages ?? [], pk(programId).toBase58());
  return [...cpi, ...logs];
}

const b64 = (s: string): Uint8Array => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/**
 * Log events ("Program data:" lines: MarketRegistered, ConfigChanged) printed while the veiled program is the
 * innermost running program, so another program in the same transaction cannot forge one. Deposited / Leaves /
 * Withdrawn / Settled are not in the logs: use parseCpiEvents / eventsFromTransaction.
 */
export function parseEvents(logs: readonly string[], programId: string = PROGRAM_ID): VeiledEvent[] {
  const stack: string[] = [];
  const out: VeiledEvent[] = [];
  for (const line of logs) {
    const inv = /^Program (\w+) invoke \[\d+\]$/.exec(line);
    if (inv) {
      stack.push(inv[1] as string);
      continue;
    }
    if (/^Program \w+ (success|failed)/.test(line)) {
      stack.pop();
      continue;
    }
    if (line.startsWith('Program data: ') && stack[stack.length - 1] === programId) {
      const ev = decodeEvent(b64(line.slice('Program data: '.length)));
      if (ev) out.push(ev);
    }
  }
  return out;
}
