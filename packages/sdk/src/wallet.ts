// The user's notes, found from the chain alone: trial-decrypt every leaf's memo, rebuild the commitment, compute
// the nullifier, mark spent ones. Plus note selection, the planner that turns a private action into circuit inputs
// + transact arguments, and selective-disclosure receipts (ARCHITECTURE §3, §5.3, §7 A5).
import {
  type PublicKeyLike, bigIntToBytes, bytesToHex, hexToBytes, pubkeyBytes, randomField,
} from './bytes.js';
import { ACTION, KIND, USDC_ASSET } from './constants.js';
import { type ExtFields, extDataHash } from './ext.js';
import { decryptMemo, encryptMemo } from './memo.js';
import { commitment, inner as innerOf, nullifier, origin as originOf, ownerBlind, ownerBlindFor } from './notes.js';
import { type BuiltSpend, buildSpendInputs } from './spend.js';
import type { IncrementalTree } from './tree.js';

/** What a memo holder can see: decrypt memos and rebuild commitments, but not spend or compute nullifiers. */
export interface ViewingKeys {
  memoKey: Uint8Array;
  pk: bigint;
  /** origin of the wallet the notes came from. */
  origin: bigint;
}

/** Full keys: also computes nullifiers (spent status) and spends. */
export interface SpendingKeys extends ViewingKeys {
  sk: bigint;
}

/** One tree leaf as the indexer serves it (GET /v1/tree). */
export interface TreeLeaf {
  index: number;
  commitment: bigint;
  /** The memo bytes attached to this leaf (empty when none). */
  memo: Uint8Array;
  /** For the right leaf of a transact pair: the amount the program minted (from the Leaves event). */
  mintedAmount?: bigint | null;
}

export type NoteStatus = 'unspent' | 'spent' | 'unknown';

export interface OwnedNote {
  index: number;
  commitment: bigint;
  kind: number;
  asset: bigint;
  sub: number;
  amount: bigint;
  blinding: bigint;
  /** null when scanned with viewing keys only. */
  nullifier: bigint | null;
  status: NoteStatus;
  /** true when the amount came from the Leaves event (a note the program minted). */
  minted: boolean;
}

export interface ScanOptions {
  /**
   * Nullifiers already spent on chain: bigints, or 32-byte hex strings (with or without 0x), or a predicate.
   * Without it every note found with spending keys is 'unspent'.
   */
  spent?: Iterable<bigint | string> | ((nullifier: bigint) => boolean);
}

function spentPredicate(spent: ScanOptions['spent']): (nf: bigint) => boolean {
  if (!spent) return () => false;
  if (typeof spent === 'function') return spent;
  const set = new Set<bigint>();
  for (const x of spent) set.add(typeof x === 'bigint' ? x : BigInt('0x' + bytesToHex(hexToBytes(x))));
  return (nf) => set.has(nf);
}

const isSpending = (k: ViewingKeys | SpendingKeys): k is SpendingKeys => typeof (k as SpendingKeys).sk === 'bigint';

/**
 * The notes in `leaves` that belong to `keys`. A memo that opens but does not rebuild its leaf's commitment is
 * ignored (it is not this wallet's note). Notes are returned in leaf order.
 */
export function scanNotes(keys: ViewingKeys | SpendingKeys, leaves: Iterable<TreeLeaf>, opts: ScanOptions = {}): OwnedNote[] {
  const isSpent = spentPredicate(opts.spent);
  const out: OwnedNote[] = [];
  for (const leaf of leaves) {
    if (leaf.memo.length === 0) continue;
    const plain = decryptMemo(keys.memoKey, leaf.memo);
    if (!plain) continue;
    const ob = ownerBlindFor(keys.pk, plain.blinding, keys.origin);
    const candidates: [bigint, boolean][] = [[plain.amount, false]];
    if (plain.amount === 0n && leaf.mintedAmount !== undefined && leaf.mintedAmount !== null) {
      candidates.push([leaf.mintedAmount, true]);
    }
    for (const [amount, minted] of candidates) {
      let c: bigint;
      try {
        c = commitment({ kind: plain.kind, asset: plain.asset, sub: plain.sub, amount, ownerBlind: ob });
      } catch {
        break;
      }
      if (c !== leaf.commitment) continue;
      const nf = isSpending(keys) ? nullifier(keys.sk, c) : null;
      out.push({
        index: leaf.index,
        commitment: c,
        kind: plain.kind,
        asset: plain.asset,
        sub: plain.sub,
        amount,
        blinding: plain.blinding,
        nullifier: nf,
        status: nf === null ? 'unknown' : isSpent(nf) ? 'spent' : 'unspent',
        minted,
      });
      break;
    }
  }
  return out;
}

export class InsufficientBalanceError extends Error {
  constructor(readonly available: bigint, readonly needed: bigint) {
    super(`not enough private balance: ${available} available, ${needed} needed`);
    this.name = 'InsufficientBalanceError';
  }
}

export interface NoteClass {
  kind: number;
  asset: bigint;
  sub: number;
}

const U64_MAX = (1n << 64n) - 1n;

const sameClass = (n: NoteClass, c: NoteClass) => n.kind === c.kind && n.asset === c.asset && n.sub === c.sub;

/** Unspent, non-zero notes of one class, largest first. */
export const spendable = (notes: readonly OwnedNote[], cls: NoteClass): OwnedNote[] =>
  notes
    .filter((n) => n.status === 'unspent' && n.amount > 0n && sameClass(n, cls))
    .sort((a, b) => (a.amount < b.amount ? 1 : a.amount > b.amount ? -1 : a.index - b.index));

/**
 * One or two unspent notes of `cls` covering `amount`: the smallest single note that does, else the two largest.
 * Returns null when two notes are not enough (merge first: spend the two largest with outAmount 0); throws
 * InsufficientBalanceError when the class total is short.
 */
export function selectNotes(notes: readonly OwnedNote[], cls: NoteClass, amount: bigint): OwnedNote[] | null {
  const pool = spendable(notes, cls);
  const total = pool.reduce((s, n) => s + n.amount, 0n);
  if (total < amount) throw new InsufficientBalanceError(total, amount);
  const single = [...pool].reverse().find((n) => n.amount >= amount);
  if (single) return [single];
  const [a, b] = pool;
  if (a && b && a.amount + b.amount >= amount) return [a, b];
  return null;
}

/** Unspent totals per note class, keyed "kind:asset:sub". */
export function balances(notes: readonly OwnedNote[]): Map<string, bigint> {
  const m = new Map<string, bigint>();
  for (const n of notes) {
    if (n.status !== 'unspent') continue;
    const k = `${n.kind}:${n.asset}:${n.sub}`;
    m.set(k, (m.get(k) ?? 0n) + n.amount);
  }
  return m;
}

// ------------------------------------------------------------------ deposits

export interface DepositPlan {
  /** `deposit(amount, inner, memo)` arguments. */
  amount: bigint;
  inner: bigint;
  innerBytes: Uint8Array;
  memo: Uint8Array;
  blinding: bigint;
  /** The leaf the program will insert: P(1, 1, 0, amount, P(inner, origin(depositor))). */
  commitment: bigint;
}

/** Arguments for a public deposit into the private balance from the keys' origin wallet. */
export function prepareDeposit(keys: ViewingKeys, amount: bigint, opts: { blinding?: bigint; iv?: Uint8Array } = {}): DepositPlan {
  if (amount <= 0n || amount > U64_MAX) throw new RangeError('amount must be a positive u64');
  const blinding = opts.blinding ?? randomField();
  const innerValue = innerOf(keys.pk, blinding);
  const memo = encryptMemo(
    keys.memoKey,
    { kind: KIND.USDC, asset: USDC_ASSET, sub: 0, amount, blinding },
    opts.iv ? { iv: opts.iv } : {},
  );
  return {
    amount,
    inner: innerValue,
    innerBytes: bigIntToBytes(innerValue, 32),
    memo,
    blinding,
    commitment: commitment({ kind: KIND.USDC, asset: USDC_ASSET, sub: 0, amount, ownerBlind: ownerBlind(innerValue, keys.origin) }),
  };
}

// ------------------------------------------------------------------ planning one private action

export interface TransactRequest {
  keys: SpendingKeys;
  /** The program's tree, current. */
  tree: IncrementalTree;
  /** The one or two notes to spend (same class, from scanNotes / selectNotes). */
  notes: readonly OwnedNote[];
  action: number;
  /** 1 YES / 2 NO for BUY, SELL, REDEEM; 0 for WITHDRAW. */
  side: number;
  /** pm-AMM market account (BUY, SELL, REDEEM); null for WITHDRAW. */
  market: PublicKeyLike | null;
  /** pm-AMM market_id (the `asset` of shares notes); required unless WITHDRAW. */
  marketId: bigint | null;
  /** Value taken from the spent notes (USDC for BUY/WITHDRAW, shares for SELL/REDEEM). */
  outAmount: bigint;
  fee: bigint;
  minOutput: bigint;
  /** WITHDRAW: the wallet paid (must be the notes' origin wallet). */
  recipient: PublicKeyLike | null;
  programId: PublicKeyLike;
  cluster: number;
  feeRecipient: PublicKeyLike;
  validUntil: bigint;
  /** Deterministic blindings and memo IVs (tests only). */
  testing?: { changeBlinding: bigint; mintBlinding: bigint; changeIv: Uint8Array; mintIv: Uint8Array };
}

/** TransactArgs of `transact` (ARCHITECTURE §5.3), minus the proof. Byte fields are 32-byte big-endian. */
export interface TransactArgsDraft {
  root: Uint8Array;
  changeCommitment: Uint8Array;
  outAmount: bigint;
  action: number;
  side: number;
  minOutput: bigint;
  fee: bigint;
  mintOwnerBlind: Uint8Array;
  revealOrigin: number;
  originOut: Uint8Array;
  validUntil: bigint;
  /** 32 bytes; all zero unless WITHDRAW. */
  recipient: Uint8Array;
  newMemo: Uint8Array;
  changeMemo: Uint8Array;
}

export interface TransactArgs extends TransactArgsDraft {
  proof: Uint8Array;
}

export interface TransactPlan {
  /** Prove `built.inputs` with proveSpend / createWorkerProver. */
  built: BuiltSpend;
  ext: ExtFields;
  extDataHash: bigint;
  nf1: Uint8Array;
  nf2: Uint8Array;
  args: TransactArgsDraft;
  /** The change note the program inserts as the left leaf. */
  change: { kind: number; asset: bigint; sub: number; amount: bigint; blinding: bigint; commitment: bigint };
  /** The class of the note the program mints as the right leaf (amount known only after the swap). */
  mint: { kind: number; asset: bigint; sub: number; blinding: bigint; ownerBlind: bigint } | null;
}

/** Builds memos, extDataHash, circuit inputs and transact arguments for one private action. */
export function planTransact(req: TransactRequest): TransactPlan {
  const { keys, action } = req;
  const withdraw = action === ACTION.WITHDRAW;
  if (![ACTION.BUY, ACTION.SELL, ACTION.REDEEM, ACTION.WITHDRAW].includes(action as 1 | 2 | 3 | 4)) throw new Error(`unknown action ${action}`);
  if (withdraw ? req.side !== 0 : req.side !== 1 && req.side !== 2) throw new Error('side must be 1 (YES) or 2 (NO), or 0 for WITHDRAW');
  if (!withdraw && (req.marketId === null || req.marketId < 0n || req.marketId > U64_MAX)) throw new Error('marketId (u64) required');
  // Amount rule (ARCHITECTURE §12). BUY/REDEEM/WITHDRAW: out_amount > fee (same unit). SELL: out_amount > 0 (shares)
  // and the proceeds must exceed the fee; the program checks the real proceeds, here min_output > fee guards it.
  // Either way at least one real input is spent, which binds pk and origin (circuits/NOTES.md #1).
  if (req.fee < 0n) throw new Error('fee must not be negative');
  if (action === ACTION.SELL) {
    if (req.outAmount <= 0n) throw new Error('outAmount must be positive');
    if (req.minOutput <= req.fee) throw new Error('minOutput (minimum proceeds) must exceed the fee');
  } else if (req.outAmount <= req.fee) {
    throw new Error('outAmount must exceed the fee');
  }
  const marketId = req.marketId ?? 0n;
  const spends: NoteClass =
    action === ACTION.BUY || withdraw
      ? { kind: KIND.USDC, asset: USDC_ASSET, sub: 0 }
      : { kind: KIND.SHARES, asset: marketId, sub: req.side };
  if (req.notes.length < 1 || req.notes.length > 2) throw new Error('spend one or two notes');
  for (const n of req.notes) {
    if (!sameClass(n, spends)) throw new Error(`note ${n.index} is not a ${spends.kind}:${spends.asset}:${spends.sub} note`);
    if (n.status === 'spent') throw new Error(`note ${n.index} is already spent`);
  }
  if (req.notes.length === 2 && req.notes[0]?.index === req.notes[1]?.index) throw new Error('the same note twice');
  if (withdraw) {
    if (req.recipient === null) throw new Error('WITHDRAW needs a recipient');
    if (originOf(req.recipient) !== keys.origin) {
      throw new Error('withdrawals go only to the wallet the notes came from (origin mismatch)');
    }
  }
  const mintClass: NoteClass | null =
    action === ACTION.BUY ? { kind: KIND.SHARES, asset: marketId, sub: req.side } : withdraw ? null : { kind: KIND.USDC, asset: USDC_ASSET, sub: 0 };

  const total = req.notes.reduce((s, n) => s + n.amount, 0n);
  if (req.outAmount > total) throw new InsufficientBalanceError(total, req.outAmount);
  const changeAmount = total - req.outAmount;
  const t = req.testing;
  // Blindings first (the memos carry them), then memos, then the ext hash (binds the memos), then the inputs.
  const cb = t?.changeBlinding ?? randomField();
  const mb = t?.mintBlinding ?? randomField();
  const changeMemo = encryptMemo(keys.memoKey, { ...spends, amount: changeAmount, blinding: cb }, t ? { iv: t.changeIv } : {});
  const newMemo = mintClass
    ? encryptMemo(keys.memoKey, { ...mintClass, amount: 0n, blinding: mb }, t ? { iv: t.mintIv } : {})
    : new Uint8Array(0);
  const ext: ExtFields = {
    programId: req.programId,
    cluster: req.cluster,
    action,
    side: req.side,
    market: withdraw ? null : req.market,
    minOutput: req.minOutput,
    fee: req.fee,
    feeRecipient: req.feeRecipient,
    recipient: withdraw ? req.recipient : null,
    validUntil: req.validUntil,
    newMemo,
    changeMemo,
  };
  const hash = extDataHash(ext);
  const built = buildSpendInputs({
    sk: keys.sk,
    origin: keys.origin,
    tree: req.tree,
    kind: spends.kind,
    asset: spends.asset,
    sub: spends.sub,
    notes: req.notes.map((n) => ({ amount: n.amount, blinding: n.blinding, index: n.index })),
    outAmount: req.outAmount,
    changeBlinding: cb,
    mintBlinding: mb,
    revealOrigin: withdraw,
    extDataHash: hash,
  });
  const b32 = (x: bigint) => bigIntToBytes(x, 32);
  return {
    built,
    ext,
    extDataHash: hash,
    nf1: b32(built.nullifiers[0]),
    nf2: b32(built.nullifiers[1]),
    args: {
      root: b32(built.inputs.root),
      changeCommitment: b32(built.changeCommitment),
      outAmount: req.outAmount,
      action,
      side: req.side,
      minOutput: req.minOutput,
      fee: req.fee,
      mintOwnerBlind: b32(built.mintOwnerBlind),
      revealOrigin: withdraw ? 1 : 0,
      originOut: b32(built.inputs.originOut),
      validUntil: req.validUntil,
      recipient: withdraw && req.recipient !== null ? pubkeyBytes(req.recipient) : new Uint8Array(32),
      newMemo,
      changeMemo,
    },
    change: { ...spends, amount: changeAmount, blinding: cb, commitment: built.changeCommitment },
    mint: mintClass ? { ...mintClass, blinding: mb, ownerBlind: built.mintOwnerBlind } : null,
  };
}

/** The plan's arguments with the proof attached (the program's TransactArgs). */
export function withProof(plan: TransactPlan, proof256: Uint8Array): TransactArgs {
  if (proof256.length !== 256) throw new Error('proof must be 256 bytes');
  return { ...plan.args, proof: proof256 };
}

// ------------------------------------------------------------------ selective disclosure (A5)

/** Everything needed to show one note is in the tree and owned by a wallet, without the spending key. */
export interface NoteReceipt {
  version: 1;
  index: number;
  commitment: string;
  kind: number;
  asset: string;
  sub: number;
  amount: string;
  /** inner = P(pk, blinding): binds the note to its owner key without revealing pk's preimage. */
  inner: string;
  /** The origin wallet's public key, 32-byte hex. */
  wallet: string;
}

export function noteReceipt(keys: ViewingKeys, wallet: PublicKeyLike, note: OwnedNote): NoteReceipt {
  const walletBytes = pubkeyBytes(wallet);
  if (originOf(walletBytes) !== keys.origin) throw new Error('wallet is not the origin of these keys');
  const innerValue = innerOf(keys.pk, note.blinding);
  return {
    version: 1,
    index: note.index,
    commitment: note.commitment.toString(),
    kind: note.kind,
    asset: note.asset.toString(),
    sub: note.sub,
    amount: note.amount.toString(),
    inner: innerValue.toString(),
    wallet: bytesToHex(walletBytes),
  };
}

/**
 * True when the receipt's opening rebuilds `leafCommitment` (read from chain at receipt.index) with the receipt's
 * wallet as origin: the note of that amount and class came from that wallet.
 */
export function verifyNoteReceipt(receipt: NoteReceipt, leafCommitment: bigint): boolean {
  try {
    const c = commitment({
      kind: receipt.kind,
      asset: BigInt(receipt.asset),
      sub: receipt.sub,
      amount: BigInt(receipt.amount),
      ownerBlind: ownerBlind(BigInt(receipt.inner), originOf(hexToBytes(receipt.wallet))),
    });
    return c === leafCommitment && c === BigInt(receipt.commitment);
  } catch {
    return false;
  }
}

/** Viewing key export (A5 full history): decrypts memos and rebuilds commitments, cannot spend. */
export interface ViewingKeyExport {
  version: 1;
  memoKey: string;
  pk: string;
  origin: string;
}

export const exportViewingKey = (keys: ViewingKeys): ViewingKeyExport => ({
  version: 1,
  memoKey: bytesToHex(keys.memoKey),
  pk: keys.pk.toString(),
  origin: keys.origin.toString(),
});

export function importViewingKey(v: ViewingKeyExport): ViewingKeys {
  if (v.version !== 1) throw new Error('unknown viewing key version');
  const memoKey = hexToBytes(v.memoKey);
  if (memoKey.length !== 32) throw new Error('memo key must be 32 bytes');
  return { memoKey, pk: BigInt(v.pk), origin: BigInt(v.origin) };
}
