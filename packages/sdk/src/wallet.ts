// The user's notes, found from the chain alone: trial-decrypt every leaf's memo, rebuild the commitment, compute
// the nullifier, mark spent ones. Plus note selection, the planner that turns a private action into circuit inputs
// + transact arguments, and selective-disclosure receipts (ARCHITECTURE §3, §5.3, §7 A5).
import {
  type PublicKeyLike, bigIntToBytes, bytesToHex, hexToBytes, pubkeyBytes, randomField,
} from './bytes.js';
import { ACTION, DEFAULT_VALID_FOR, KIND, LP_CLASS, MAX_FEE_CEILING, MAX_VALID_FOR, USDC_ASSET } from './constants.js';
import { type ExtFields, extDataHash } from './ext.js';
import { type NewNoteBlindings, buildSpendCore } from './internal/spend-core.js';
import { decryptMemo, encryptMemo } from './memo.js';
import { commitment, inner as innerOf, nullifier, origin as originOf, ownerBlind, ownerBlindFor } from './notes.js';
import { type BuildSpendRequest, type BuiltSpend, type SpendCircuitInputs, type SpendNoteInput, proof256To128 } from './spend.js';
import type { IncrementalTree } from './tree.js';
import { PublicKey } from '@solana/web3.js';
import { assetIdFromHash, marketPda, packCreateTimes, parlayGlobalsPda, roundId, ticketId, ticketPda, turboRoundPda } from './venue/ids.js';
import { evidenceItemAddress, evidenceItemId, evidencePotAddress } from './venue/evidence.js';
import { TURBO_MIN_TRADE } from './venue/turbo.js';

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

/** One tree leaf as the indexer serves it (GET /v1/tree). A leaf is identified by (tree, index) (§12, F-02). */
export interface TreeLeaf {
  /** The program's tree id (u32). */
  tree: number;
  index: number;
  commitment: bigint;
  /** The memo bytes attached to this leaf (empty when none). */
  memo: Uint8Array;
  /** For the right leaf of a transact pair: the amount the program minted (from the Leaves event). */
  mintedAmount?: bigint | null;
  /**
   * Unix seconds (not milliseconds) of the block the leaf's transaction landed in (GET /v1/tree `block_time`); null or
   * absent when unknown. Not used by the scan; for showing when a note was made.
   */
  t?: number | null;
}

export type NoteStatus = 'unspent' | 'spent' | 'unknown';

export interface OwnedNote {
  /** The tree the note's leaf is in; a proof spends notes of one tree. */
  tree: number;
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
 * ignored (it is not this wallet's note). `leaves` may span several trees; notes come back ordered by (tree, index).
 */
export function scanNotes(keys: ViewingKeys | SpendingKeys, leaves: Iterable<TreeLeaf>, opts: ScanOptions = {}): OwnedNote[] {
  const isSpent = spentPredicate(opts.spent);
  const out: OwnedNote[] = [];
  for (const leaf of leaves) {
    if (typeof leaf.tree !== 'number' || !Number.isInteger(leaf.tree) || leaf.tree < 0) {
      throw new Error(`leaf ${leaf.index} has no tree id (TreeLeaf.tree)`);
    }
    if (leaf.memo.length === 0) continue;
    const plain = decryptMemo(keys.memoKey, leaf.memo);
    if (!plain) continue;
    const ob = ownerBlindFor(keys.pk, plain.blinding, keys.origin);
    const candidates: [bigint, boolean, number][] = [[plain.amount, false, plain.sub]];
    if (plain.amount === 0n && leaf.mintedAmount !== undefined && leaf.mintedAmount !== null) {
      candidates.push([leaf.mintedAmount, true, plain.sub]);
      // A MKT_CREATE planned by a client from before the founder class wrote sub 0 in its memo; the program minted
      // the founder class (sub 1). Without this its creator's LP would be found by nobody.
      if (plain.kind === KIND.LP && plain.sub === LP_CLASS.REGULAR) candidates.push([leaf.mintedAmount, true, LP_CLASS.FOUNDER]);
    }
    for (const [amount, minted, sub] of candidates) {
      let c: bigint;
      try {
        c = commitment({ kind: plain.kind, asset: plain.asset, sub, amount, ownerBlind: ob });
      } catch {
        break;
      }
      if (c !== leaf.commitment) continue;
      const nf = isSpending(keys) ? nullifier(keys.sk, c) : null;
      out.push({
        tree: leaf.tree,
        index: leaf.index,
        commitment: c,
        kind: plain.kind,
        asset: plain.asset,
        sub,
        amount,
        blinding: plain.blinding,
        nullifier: nf,
        status: nf === null ? 'unknown' : isSpent(nf) ? 'spent' : 'unspent',
        minted,
      });
      break;
    }
  }
  return out.sort((a, b) => a.tree - b.tree || a.index - b.index);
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

/** Unspent, non-zero notes of one class, largest first (then by tree, index). */
export const spendable = (notes: readonly OwnedNote[], cls: NoteClass): OwnedNote[] =>
  notes
    .filter((n) => n.status === 'unspent' && n.amount > 0n && sameClass(n, cls))
    .sort((a, b) => (a.amount < b.amount ? 1 : a.amount > b.amount ? -1 : a.tree - b.tree || a.index - b.index));

/** One action's inputs: one or two notes of one tree. */
export interface SelectionPart {
  tree: number;
  notes: OwnedNote[];
  /** What this action takes from its notes (its outAmount before fees); at most the notes' sum. */
  amount: bigint;
}

/**
 * How to cover an amount with the circuit's limits: two input notes, one tree (one root) per proof.
 * - `ready`: one action. `notes` are one or two notes of tree `tree`.
 * - `split`: no single action can. Do one action per part (each with its own fee and proof); the parts' amounts add
 *   up to the request. `reason` says why: the notes are spread over several trees, or one tree needs more than two
 *   notes. There is no fee-free merge in the program, so splitting is cheaper than consolidating first (which would
 *   itself be a BUY / WITHDRAW). Each action's change lands in the active tree, so after a split the balance tends to
 *   gather in fewer, larger notes.
 * - `insufficient`: the class's unspent total is short by `shortfall`.
 */
export type NoteSelection =
  | { status: 'ready'; tree: number; notes: OwnedNote[] }
  | { status: 'split'; reason: 'several-trees' | 'more-than-two-notes'; parts: SelectionPart[] }
  | { status: 'insufficient'; available: bigint; shortfall: bigint };

const sumOf = (ns: readonly OwnedNote[]) => ns.reduce((s, n) => s + n.amount, 0n);

/** The cheapest cover of `amount` by one action: smallest single note, else the covering same-tree pair with the least change. */
function bestCover(pool: readonly OwnedNote[], amount: bigint): OwnedNote[] | null {
  const single = [...pool].reverse().find((n) => n.amount >= amount);
  if (single) return [single];
  let best: OwnedNote[] | null = null;
  for (const tree of new Set(pool.map((n) => n.tree))) {
    const [a, b] = pool.filter((n) => n.tree === tree);
    if (a && b && a.amount + b.amount >= amount && (!best || a.amount + b.amount < sumOf(best))) best = [a, b];
  }
  return best;
}

/** Selects inputs for `amount` of class `cls`; see NoteSelection. */
export function selectInputs(notes: readonly OwnedNote[], cls: NoteClass, amount: bigint): NoteSelection {
  if (amount <= 0n) throw new RangeError('amount must be positive');
  let pool = spendable(notes, cls);
  const available = sumOf(pool);
  if (available < amount) return { status: 'insufficient', available, shortfall: amount - available };
  const one = bestCover(pool, amount);
  if (one) return { status: 'ready', tree: (one[0] as OwnedNote).tree, notes: one };
  const perTree = new Map<number, bigint>();
  for (const n of pool) perTree.set(n.tree, (perTree.get(n.tree) ?? 0n) + n.amount);
  const reason = [...perTree.values()].some((t) => t >= amount) ? 'more-than-two-notes' : 'several-trees';
  // Greedy: finish with the cheapest cover once one exists, else take the largest same-tree pair (or single).
  const parts: SelectionPart[] = [];
  let remaining = amount;
  while (remaining > 0n) {
    const last = bestCover(pool, remaining);
    if (last) {
      parts.push({ tree: (last[0] as OwnedNote).tree, notes: last, amount: remaining });
      break;
    }
    let take: OwnedNote[] = [];
    for (const tree of new Set(pool.map((n) => n.tree))) {
      const top = pool.filter((n) => n.tree === tree).slice(0, 2);
      if (sumOf(top) > sumOf(take)) take = top;
    }
    const got = sumOf(take);
    parts.push({ tree: (take[0] as OwnedNote).tree, notes: take, amount: got });
    remaining -= got;
    pool = pool.filter((n) => !take.includes(n));
  }
  return { status: 'split', reason, parts };
}

/**
 * One or two unspent notes of `cls` from one tree covering `amount` (selectInputs' `ready` case). Returns null when
 * one action cannot cover it (use selectInputs for the split); throws InsufficientBalanceError when the class total
 * is short.
 */
export function selectNotes(notes: readonly OwnedNote[], cls: NoteClass, amount: bigint): OwnedNote[] | null {
  const sel = selectInputs(notes, cls, amount);
  if (sel.status === 'insufficient') throw new InsufficientBalanceError(sel.available, amount);
  return sel.status === 'ready' ? sel.notes : null;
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

/**
 * Arguments for a public deposit into the private balance from the keys' origin wallet. The blinding and the memo IV
 * are always fresh from the CSPRNG and cannot be chosen (review I-02). The program inserts the leaf into its active
 * tree; the note's (tree, index) is known from the Deposited event.
 */
export function prepareDeposit(keys: ViewingKeys, amount: bigint): DepositPlan {
  if (amount <= 0n || amount > U64_MAX) throw new RangeError('amount must be a positive u64');
  const blinding = randomField();
  const innerValue = innerOf(keys.pk, blinding);
  const memo = encryptMemo(keys.memoKey, { kind: KIND.USDC, asset: USDC_ASSET, sub: 0, amount, blinding });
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
  /** The tree the notes are in, as current as you have it (TreeSet.get(notes[0].tree)); its id becomes `treeId`. */
  tree: IncrementalTree;
  /** The one or two notes to spend (same class, same tree, from scanNotes / selectInputs). */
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
  /** Relayer fee in micro-USDC, paid to Treasury USDC. Must be ≤ maxFee. */
  fee: bigint;
  /** `Config.max_fee` as /v1/config reports it (≤ MAX_FEE_CEILING). The proof binds the fee, so a larger one is refused here. */
  maxFee: bigint;
  minOutput: bigint;
  /** WITHDRAW: the wallet paid (must be the notes' origin wallet). */
  recipient: PublicKeyLike | null;
  programId: PublicKeyLike;
  cluster: number;
  /** /v1/config `fee_account`: always the program's Treasury USDC (§12 F-01); the program rejects any other. */
  feeRecipient: PublicKeyLike;
  /** Unix seconds; default now + DEFAULT_VALID_FOR (600). Must be after now and at most now + MAX_VALID_FOR (3600). */
  validUntil?: bigint;
  /** Unix seconds used for the validUntil checks; default the local clock. */
  now?: bigint;
  /**
   * MKT_CREATE only: the new market. `marketId` must be `assetIdFromHash(metadataHash)` and `market` its PDA. The
   * planner puts the hash in `recipient` and the packed times in `min_output` (packCreateTimes); pass
   * `minOutput: 0n`.
   */
  create?: { metadataHash: Uint8Array; closeTs: bigint; resolutionDeadline: bigint };
  /**
   * TURBO_BET / TURBO_CLAIM only, optional: the round as the keeper opened it. When given, the planner checks that
   * `marketId` is the round's asset id (`assetIdFromHash(roundId(symbol, openTs))`) and `market` its PDA, so a note
   * is never bet into, or claimed from, another round than the one the user picked.
   */
  round?: { symbol: string; openTs: bigint };
  /**
   * PARLAY_BUY only: the slip, 2..4 legs `(marketId, outcome 1..4)` in order. The ticket is `sha256(legs ‖ nf1)` with
   * nf1 the first input's nullifier (known before the proof: P(sk, commitment)), so the planner derives it: `market`
   * becomes the Ticket PDA and `marketId` its asset id (pass null, or exactly those), `recipient` the outcomes
   * (byte i = leg i) and `side` the leg count (pass it, or 0). `minOutput` is the minimum payout (slippage).
   * The transaction must pass `[parlayGlobalsPda(), marketPda(leg 1), …]` after transact's accounts (`remaining`).
   */
  parlay?: { legs: readonly { marketId: bigint; outcome: number }[] };
  /**
   * EVIDENCE_COMMIT / EVIDENCE_CLAIM only (docs/solana/EVIDENCE-DESIGN.md §3.4): `marketId` is the venue market of
   * the item's pot. EVIDENCE_COMMIT: the item id is `evidenceItemId(marketId, nf1)` with nf1 the first input's
   * nullifier, so the planner derives it: `market` becomes the EvidenceItem PDA and the request's `marketId` the item
   * id (pass null, or exactly those); `contentHash` (sha256 of the canonical content JSON, `evidenceContentHash`)
   * goes in `recipient`; `side` and `minOutput` are 0. `stake`, when given, is checked against `outAmount - fee`
   * (the venue takes exactly the pot's stake). EVIDENCE_CLAIM: the request's `marketId` is the kind-7 note's asset
   * (the item id) and `market` its EvidenceItem PDA; the whole note is spent, unless `advance` is given: then the
   * spend is the item's advance (design §3.5), exactly `advance` units (`evidenceAdvanceDue`, taken before the market
   * is final), `outAmount` must equal it, and the change note keeps the rest of the stake for the final claim.
   * The transaction passes `[evidencePotAddress(marketId), marketPda(marketId)]` after transact's accounts.
   */
  evidence?: { marketId: bigint; contentHash?: Uint8Array; stake?: bigint; advance?: bigint };
}

/** PARLAY_BUY's ticket, as the planner derived it (TransactPlan.parlay). */
export interface PlannedTicket {
  /** sha256(legs ‖ nf1). */
  ticketId: Uint8Array;
  /** The Ticket PDA (`ext.market`). */
  ticket: PublicKey;
  /** The kind-5 note's asset: assetIdFromHash(ticketId). */
  assetId: bigint;
  legs: { marketId: bigint; outcome: number }[];
  /** The remaining accounts `transact` needs: the parlay globals, then each leg market in order. */
  remaining: PublicKey[];
}

/** EVIDENCE_COMMIT / EVIDENCE_CLAIM's item, as the planner derived or checked it (TransactPlan.evidence). */
export interface PlannedEvidence {
  /** The kind-7 note's asset: evidenceItemId(marketId, nf1 of the commit). */
  itemId: bigint;
  /** The EvidenceItem PDA (`ext.market`; created by the commit). */
  item: PublicKey;
  /** The venue market of the pot. */
  marketId: bigint;
  pot: PublicKey;
  /** The remaining accounts `transact` needs: the EvidencePot, then the venue Market. */
  remaining: PublicKey[];
}

/** TransactArgs of `transact` (ARCHITECTURE §5.3), minus the proof. Byte fields are 32-byte big-endian. */
export interface TransactArgsDraft {
  root: Uint8Array;
  /** The tree `root` belongs to (`input_tree`, §12 F-02). Not in the ext hash: a root determines its tree. */
  treeId: number;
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
  /**
   * 32 bytes; all zero unless WITHDRAW (the wallet), MKT_CREATE (the metadata hash), PARLAY_BUY (the outcomes) or
   * EVIDENCE_COMMIT (the content hash).
   */
  recipient: Uint8Array;
  newMemo: Uint8Array;
  changeMemo: Uint8Array;
}

export interface TransactArgs extends TransactArgsDraft {
  /** The 128-byte compressed proof (§12): A negated || B || C, Solana alt_bn128 compressed, big-endian. */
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
  /** PARLAY_BUY: the ticket the legs and nf1 derive. */
  parlay?: PlannedTicket;
  /** EVIDENCE_COMMIT / EVIDENCE_CLAIM: the item and its pot. */
  evidence?: PlannedEvidence;
}

/** What rebasePlan needs to re-prove a plan: only planTransact creates entries (review I-02, see rebasePlan). */
interface PlanState {
  request: BuildSpendRequest;
  blindings: NewNoteBlindings;
}
const planStates = new WeakMap<TransactPlan, PlanState>();

/** A known action code the planner does not plan. Every action 1–17 is planned now; kept for callers that catch it. */
export class UnsupportedAction extends Error {
  readonly code = 'UnsupportedAction' as const;
  constructor(readonly action: number) {
    super(`action ${action} is not supported by planTransact`);
    this.name = 'UnsupportedAction';
  }
}

const VENUE_MARKET_ACTIONS: readonly number[] = [ACTION.MKT_BUY, ACTION.MKT_SELL, ACTION.MKT_REDEEM, ACTION.MKT_REFUND, ACTION.LP_ADD, ACTION.LP_WITHDRAW, ACTION.MKT_CREATE];
/** Turbo (§2.2): TURBO_BET spends USDC for a kind-4 stake note `(4, round asset id, side)`; TURBO_CLAIM spends it. */
const TURBO_ACTIONS: readonly number[] = [ACTION.TURBO_BET, ACTION.TURBO_CLAIM];
/** Parlays (§2.2): PARLAY_BUY spends USDC for a kind-5 ticket note `(5, ticket asset id, 0)`; PARLAY_CLAIM spends it. */
const PARLAY_ACTIONS: readonly number[] = [ACTION.PARLAY_BUY, ACTION.PARLAY_CLAIM];
/** Evidence pots: EVIDENCE_COMMIT spends USDC (the stake) for a kind-7 note `(7, item id, 0)`; EVIDENCE_CLAIM spends it. */
const EVIDENCE_ACTIONS: readonly number[] = [ACTION.EVIDENCE_COMMIT, ACTION.EVIDENCE_CLAIM];
const UNSUPPORTED_ACTIONS: readonly number[] = [];

const nowSeconds = (): bigint => BigInt(Math.floor(Date.now() / 1000));

/**
 * Builds memos, extDataHash, circuit inputs and transact arguments for one private action. Every new blinding (change
 * note, minted note, dummy input) and memo IV is fresh from the CSPRNG; none can be passed in (review I-02).
 */
export function planTransact(req: TransactRequest): TransactPlan {
  const { keys, action } = req;
  const withdraw = action === ACTION.WITHDRAW;
  if (UNSUPPORTED_ACTIONS.includes(action)) throw new UnsupportedAction(action);
  if (![ACTION.BUY, ACTION.SELL, ACTION.REDEEM, ACTION.WITHDRAW, ...VENUE_MARKET_ACTIONS, ...TURBO_ACTIONS, ...PARLAY_ACTIONS, ...EVIDENCE_ACTIONS].includes(action as 1)) {
    throw new Error(`unknown action ${action}`);
  }
  const turbo = TURBO_ACTIONS.includes(action);
  const venue = VENUE_MARKET_ACTIONS.includes(action);
  const parlayBuy = action === ACTION.PARLAY_BUY;
  const parlayClaim = action === ACTION.PARLAY_CLAIM;
  const evidenceCommit = action === ACTION.EVIDENCE_COMMIT;
  const evidenceClaim = action === ACTION.EVIDENCE_CLAIM;
  if (req.parlay !== undefined && !parlayBuy) throw new Error('`parlay` is only for PARLAY_BUY');
  if (req.evidence !== undefined && !evidenceCommit && !evidenceClaim) throw new Error('`evidence` is only for EVIDENCE_COMMIT / EVIDENCE_CLAIM');
  if (evidenceCommit || evidenceClaim) {
    const e = req.evidence;
    if (!e) throw new Error(`${evidenceCommit ? 'EVIDENCE_COMMIT' : 'EVIDENCE_CLAIM'} needs \`evidence\` (the pot's market id)`);
    if (e.marketId < 0n || e.marketId > U64_MAX) throw new Error('evidence.marketId must be a u64');
    if (evidenceClaim && e.contentHash !== undefined) throw new Error('`evidence.contentHash` is only for EVIDENCE_COMMIT');
    if (evidenceCommit && e.advance !== undefined) throw new Error('`evidence.advance` is only for EVIDENCE_CLAIM');
    if (evidenceCommit && (e.contentHash === undefined || e.contentHash.length !== 32 || e.contentHash.every((b) => b === 0))) {
      throw new Error('EVIDENCE_COMMIT needs `evidence.contentHash`: the content hash, 32 non-zero bytes');
    }
    if (req.side !== 0) throw new Error('side must be 0 for EVIDENCE_COMMIT / EVIDENCE_CLAIM');
    if (req.minOutput !== 0n) throw new Error('minOutput must be 0 for EVIDENCE_COMMIT / EVIDENCE_CLAIM');
  }
  const legs = parlayBuy ? (req.parlay?.legs ?? null) : null;
  if (parlayBuy) {
    if (legs === null) throw new Error('PARLAY_BUY needs `parlay` (the legs)');
    if (legs.length < 2 || legs.length > 4) throw new Error('a parlay has 2..4 legs');
    for (const [i, l] of legs.entries()) {
      if (!Number.isInteger(l.outcome) || l.outcome < 1 || l.outcome > 4) throw new Error('a leg outcome must be 1..4');
      if (l.marketId < 0n || l.marketId > U64_MAX) throw new Error('a leg marketId must be a u64');
      if (legs.slice(0, i).some((o) => o.marketId === l.marketId)) throw new Error('two legs on the same market');
    }
    if (req.side !== 0 && req.side !== legs.length) throw new Error('side must be the leg count (or 0) for PARLAY_BUY');
  }
  if (withdraw) {
    if (req.side !== 0) throw new Error(`side must be 0 for WITHDRAW (got ${req.side}): a withdrawal takes no outcome`);
  } else if (action === ACTION.MKT_CREATE) {
    if (!Number.isInteger(req.side) || req.side < 2 || req.side > 4) throw new Error('side must be the number of outcomes (2..4) for MKT_CREATE');
  } else if (action === ACTION.LP_ADD) {
    if (req.side !== 0) throw new Error('side must be 0 for LP_ADD');
  } else if (action === ACTION.LP_WITHDRAW) {
    // The side is the LP class the spent notes are (their sub): 0 regular, 1 founder (the creator's).
    if (req.side !== LP_CLASS.REGULAR && req.side !== LP_CLASS.FOUNDER) throw new Error('side must be the LP class (0 regular, 1 founder) for LP_WITHDRAW');
  } else if (turbo) {
    if (req.side !== 1 && req.side !== 2) throw new Error('side must be 1 (UP) or 2 (DOWN) for TURBO_BET / TURBO_CLAIM');
  } else if (parlayBuy) {
    // checked above with the legs
  } else if (parlayClaim) {
    if (req.side !== 0) throw new Error('side must be 0 for PARLAY_CLAIM');
  } else if (evidenceCommit || evidenceClaim) {
    // checked above with `evidence`
  } else if (venue) {
    if (!Number.isInteger(req.side) || req.side < 1 || req.side > 4) throw new Error('side must be an outcome (1..4) for this venue action');
  } else if (req.side !== 1 && req.side !== 2) {
    throw new Error(`side must be 1 (YES) or 2 (NO) for BUY, SELL and REDEEM (got ${req.side})`);
  }
  if (!withdraw && !parlayBuy && !evidenceCommit && (req.marketId === null || req.marketId < 0n || req.marketId > U64_MAX)) throw new Error('marketId (u64) required');
  // Amount rule (ARCHITECTURE §12). BUY/REDEEM/WITHDRAW: out_amount > fee (same unit). SELL: out_amount > 0 (shares)
  // and the proceeds must exceed the fee; the program checks the real proceeds, here min_output > fee guards it.
  // Either way at least one real input is spent, which binds pk and origin (circuits/NOTES.md #1).
  if (req.fee < 0n) throw new Error('fee must not be negative');
  if (req.maxFee < 0n || req.maxFee > MAX_FEE_CEILING) throw new Error(`maxFee must be between 0 and ${MAX_FEE_CEILING} (Config.max_fee)`);
  if (req.fee > req.maxFee) throw new Error(`fee ${req.fee} is above the program's max_fee ${req.maxFee}`);
  const now = req.now ?? nowSeconds();
  const validUntil = req.validUntil ?? now + DEFAULT_VALID_FOR;
  if (validUntil <= now) throw new Error('validUntil must be in the future');
  if (validUntil > now + MAX_VALID_FOR) throw new Error(`validUntil may be at most ${MAX_VALID_FOR} s ahead (the program rejects it)`);
  if (action === ACTION.SELL || action === ACTION.MKT_SELL) {
    if (req.outAmount <= 0n) throw new Error('outAmount must be positive');
    if (req.minOutput <= req.fee) throw new Error('minOutput (minimum proceeds) must exceed the fee');
  } else if (action === ACTION.MKT_REDEEM || action === ACTION.MKT_REFUND || action === ACTION.LP_WITHDRAW) {
    // Proceeds are USDC paid 1:1 (redeem/refund) or from the LP pool (LP withdraw); the fee comes out of
    // them, as on SELL, so the amount released must exceed it. `min_output` is 0 for redeem/refund (§2.2).
    if (req.outAmount <= 0n) throw new Error('outAmount must be positive');
    if (req.outAmount <= req.fee) throw new Error('outAmount must exceed the fee');
    if ((action === ACTION.MKT_REDEEM || action === ACTION.MKT_REFUND) && req.minOutput !== 0n) {
      throw new Error('minOutput must be 0 for MKT_REDEEM / MKT_REFUND');
    }
  } else if (action === ACTION.TURBO_CLAIM) {
    // `outAmount` is the stake claimed (kind-4 units). The payout (stake × pool / winning stake, or the stake back
    // on a cancelled round) is USDC from the venue; the fee comes out of it, and the program refuses a payout that
    // does not exceed the fee (AmountTooSmall), so a stake below the fee pays only on a winning, uneven pool.
    if (req.outAmount <= 0n) throw new Error('outAmount must be positive');
    if (req.minOutput !== 0n) throw new Error('minOutput must be 0 for TURBO_BET / TURBO_CLAIM');
  } else if (parlayClaim) {
    // A claim spends the whole ticket note: the venue pays only `amount_in = payout` (NEAR ERR_AMOUNT). The USDC
    // proceeds (payout less the win fee, or the stake back) must exceed the relayer fee; the program checks them.
    if (req.outAmount <= 0n) throw new Error('outAmount must be positive');
    if (req.minOutput !== 0n) throw new Error('minOutput must be 0 for PARLAY_CLAIM');
    const total = req.notes.reduce((a, n) => a + n.amount, 0n);
    if (req.outAmount !== total) throw new Error('PARLAY_CLAIM spends the whole ticket note (outAmount = the notes\' total)');
  } else if (evidenceClaim) {
    // A claim spends the whole kind-7 note: the venue pays only `amount_in = the item's stake`. The USDC paid (the
    // score-scaled amount, or the stake back) must exceed the relayer fee; the program checks it (AmountTooSmall).
    // An advance (design §3.5) spends exactly the advance; the change note keeps the rest for the claim.
    if (req.outAmount <= 0n) throw new Error('outAmount must be positive');
    const total = req.notes.reduce((a, n) => a + n.amount, 0n);
    const advance = req.evidence?.advance;
    if (advance !== undefined) {
      if (advance <= 0n || advance >= total) throw new Error('an advance is more than 0 and less than the evidence note');
      if (req.outAmount !== advance) throw new Error('an advance spends exactly the advance (outAmount = evidence.advance)');
    } else if (req.outAmount !== total) {
      throw new Error('EVIDENCE_CLAIM spends the whole evidence note (outAmount = the notes\' total)');
    }
  } else if (action === ACTION.TURBO_BET) {
    // The relayer fee comes off first; the venue then needs at least its minimum trade (TURBO_MIN_TRADE).
    if (req.outAmount - req.fee < TURBO_MIN_TRADE) throw new Error(`outAmount less the fee must be at least ${TURBO_MIN_TRADE} (the venue's minimum bet)`);
    if (req.minOutput !== 0n) throw new Error('minOutput must be 0 for TURBO_BET / TURBO_CLAIM');
  } else if (req.outAmount <= req.fee) {
    throw new Error('outAmount must exceed the fee');
  }
  if (evidenceCommit && req.evidence?.stake !== undefined && req.outAmount - req.fee !== req.evidence.stake) {
    throw new Error(`outAmount less the fee must be the pot's stake (${req.evidence.stake}) for EVIDENCE_COMMIT`);
  }
  let marketId = req.marketId ?? 0n;
  let market = req.market;
  let createRecipient: Uint8Array | null = null;
  let minOutput = req.minOutput;
  if (action === ACTION.MKT_CREATE) {
    const c = req.create;
    if (!c) throw new Error('MKT_CREATE needs `create` (metadata hash and times)');
    if (c.metadataHash.length !== 32 || c.metadataHash.every((b) => b === 0)) throw new Error('metadataHash must be 32 non-zero bytes');
    if (assetIdFromHash(c.metadataHash) !== marketId) throw new Error('marketId must be the id of the metadata hash');
    if (req.market === null || !marketPda(marketId).equals(new PublicKey(pubkeyBytes(req.market)))) {
      throw new Error('market must be the venue market PDA of marketId');
    }
    if (req.minOutput !== 0n) throw new Error('minOutput must be 0 for MKT_CREATE (the planner packs the times into it)');
    if (c.closeTs <= now) throw new Error('closeTs must be in the future');
    minOutput = packCreateTimes(c.closeTs, c.resolutionDeadline);
    createRecipient = c.metadataHash.slice();
  } else if (req.create !== undefined) {
    throw new Error('`create` is only for MKT_CREATE');
  }
  if (req.round !== undefined) {
    if (!turbo) throw new Error('`round` is only for TURBO_BET / TURBO_CLAIM');
    const rid = roundId(req.round.symbol, req.round.openTs);
    if (assetIdFromHash(rid) !== marketId) throw new Error('marketId must be the asset id of the round');
    if (req.market === null || !turboRoundPda(rid).equals(new PublicKey(pubkeyBytes(req.market)))) {
      throw new Error('market must be the turbo round PDA of the round');
    }
  }
  const usdcClass: NoteClass = { kind: KIND.USDC, asset: USDC_ASSET, sub: 0 };
  const spends: NoteClass =
    action === ACTION.BUY || withdraw || action === ACTION.MKT_BUY || action === ACTION.LP_ADD || action === ACTION.MKT_CREATE || action === ACTION.TURBO_BET || parlayBuy || evidenceCommit
      ? usdcClass
      : parlayClaim
        ? { kind: KIND.PARLAY, asset: marketId, sub: 0 }
      : evidenceClaim
        ? { kind: KIND.EVIDENCE, asset: marketId, sub: 0 }
      : action === ACTION.TURBO_CLAIM
        ? { kind: KIND.TURBO, asset: marketId, sub: req.side }
        : action === ACTION.LP_WITHDRAW
          ? { kind: KIND.LP, asset: marketId, sub: req.side }
          : action === ACTION.MKT_SELL || action === ACTION.MKT_REDEEM || action === ACTION.MKT_REFUND
            ? { kind: KIND.VENUE_SHARES, asset: marketId, sub: req.side }
            : { kind: KIND.SHARES, asset: marketId, sub: req.side };
  if (req.notes.length < 1 || req.notes.length > 2) throw new Error('spend one or two notes');
  const treeId = req.tree.id;
  for (const n of req.notes) {
    if (n.tree !== treeId) {
      throw new Error(`note ${n.tree}:${n.index} is not in tree ${treeId}; one proof spends notes of one tree (selectInputs)`);
    }
    if (!sameClass(n, spends)) throw new Error(`note ${n.index} is not a ${spends.kind}:${spends.asset}:${spends.sub} note`);
    if (n.status === 'spent') throw new Error(`note ${n.index} is already spent`);
  }
  if (req.notes.length === 2 && req.notes[0]?.index === req.notes[1]?.index) throw new Error('the same note twice');
  if (!(req.notes.every((n) => typeof n.tree === 'number'))) throw new Error('notes need their tree id');
  if (withdraw) {
    if (req.recipient === null) throw new Error('WITHDRAW needs a recipient');
    if (originOf(req.recipient) !== keys.origin) {
      throw new Error('withdrawals go only to the wallet the notes came from (origin mismatch)');
    }
  }
  // PARLAY_BUY: the ticket is sha256(legs ‖ nf1), nf1 = P(sk, commitment) of the first input, so it is known now.
  let parlay: PlannedTicket | undefined;
  let parlayRecipient: Uint8Array | null = null;
  if (parlayBuy && legs !== null) {
    const nf1 = bigIntToBytes(nullifier(keys.sk, req.notes[0]!.commitment), 32);
    const tid = ticketId(legs, nf1);
    const assetId = assetIdFromHash(tid);
    const ticket = ticketPda(tid);
    if (req.marketId !== null && req.marketId !== assetId) throw new Error('marketId must be the ticket asset id (or null) for PARLAY_BUY');
    if (req.market !== null && !ticket.equals(new PublicKey(pubkeyBytes(req.market)))) {
      throw new Error('market must be the ticket PDA (or null) for PARLAY_BUY');
    }
    marketId = assetId;
    market = ticket;
    parlayRecipient = new Uint8Array(32);
    legs.forEach((l, i) => { parlayRecipient![i] = l.outcome; });
    parlay = {
      ticketId: tid,
      ticket,
      assetId,
      legs: legs.map((l) => ({ marketId: l.marketId, outcome: l.outcome })),
      remaining: [parlayGlobalsPda(), ...legs.map((l) => marketPda(l.marketId))],
    };
  }
  // EVIDENCE_COMMIT: the item id is the low 63 bits of sha256("veiled-evidence" ‖ market id ‖ nf1), nf1 = P(sk,
  // commitment) of the first input, so it is known now. EVIDENCE_CLAIM: the note's asset is the item id.
  let evidence: PlannedEvidence | undefined;
  let evidenceRecipient: Uint8Array | null = null;
  if ((evidenceCommit || evidenceClaim) && req.evidence) {
    const potMarket = req.evidence.marketId;
    let itemId = marketId;
    if (evidenceCommit) {
      itemId = evidenceItemId(potMarket, bigIntToBytes(nullifier(keys.sk, req.notes[0]!.commitment), 32));
      if (req.marketId !== null && req.marketId !== itemId) throw new Error('marketId must be the item id (or null) for EVIDENCE_COMMIT');
      evidenceRecipient = req.evidence.contentHash!.slice();
    }
    const item = evidenceItemAddress(itemId);
    if (req.market !== null && !item.equals(new PublicKey(pubkeyBytes(req.market)))) {
      throw new Error(`market must be the item PDA${evidenceCommit ? ' (or null)' : ''} for ${evidenceCommit ? 'EVIDENCE_COMMIT' : 'EVIDENCE_CLAIM'}`);
    }
    if (evidenceClaim && req.market === null) throw new Error('market must be the item PDA for EVIDENCE_CLAIM');
    marketId = itemId;
    market = item;
    const pot = evidencePotAddress(potMarket);
    evidence = { itemId, item, marketId: potMarket, pot, remaining: [pot, marketPda(potMarket)] };
  }
  const side = parlayBuy && legs !== null ? legs.length : req.side;
  // The creator's LP is the founder class: the program mints MKT_CREATE's note as sub 1 (its side is n, not a class).
  const mintClass: NoteClass | null =
    parlayBuy
      ? { kind: KIND.PARLAY, asset: marketId, sub: 0 }
      : evidenceCommit
      ? { kind: KIND.EVIDENCE, asset: marketId, sub: 0 }
      : action === ACTION.BUY
      ? { kind: KIND.SHARES, asset: marketId, sub: req.side }
      : action === ACTION.MKT_BUY
        ? { kind: KIND.VENUE_SHARES, asset: marketId, sub: req.side }
        : action === ACTION.TURBO_BET
          ? { kind: KIND.TURBO, asset: marketId, sub: req.side }
          : action === ACTION.LP_ADD
            ? { kind: KIND.LP, asset: marketId, sub: LP_CLASS.REGULAR }
            : action === ACTION.MKT_CREATE
              ? { kind: KIND.LP, asset: marketId, sub: LP_CLASS.FOUNDER }
              : withdraw
                ? null
                : usdcClass;

  const total = req.notes.reduce((s, n) => s + n.amount, 0n);
  if (req.outAmount > total) throw new InsufficientBalanceError(total, req.outAmount);
  const changeAmount = total - req.outAmount;
  // Blindings first (the memos carry them), then memos, then the ext hash (binds the memos), then the inputs.
  const blindings: NewNoteBlindings = { changeBlinding: randomField(), mintBlinding: randomField() };
  const cb = blindings.changeBlinding;
  const mb = blindings.mintBlinding;
  const changeMemo = encryptMemo(keys.memoKey, { ...spends, amount: changeAmount, blinding: cb });
  const newMemo = mintClass ? encryptMemo(keys.memoKey, { ...mintClass, amount: 0n, blinding: mb }) : new Uint8Array(0);
  const ext: ExtFields = {
    programId: req.programId,
    cluster: req.cluster,
    action,
    side,
    market: withdraw ? null : market,
    minOutput,
    fee: req.fee,
    feeRecipient: req.feeRecipient,
    recipient: withdraw ? req.recipient : createRecipient ?? parlayRecipient ?? evidenceRecipient,
    validUntil,
    newMemo,
    changeMemo,
  };
  const hash = extDataHash(ext);
  const notes: SpendNoteInput[] = req.notes.map((n) => ({ amount: n.amount, blinding: n.blinding, index: n.index }));
  // A single note is padded with a dummy; fix its blinding here so a re-proof keeps the same nullifier2.
  if (notes.length === 1) notes.push({ amount: 0n, blinding: randomField(), index: null });
  const request: BuildSpendRequest = {
    sk: keys.sk,
    origin: keys.origin,
    tree: req.tree,
    kind: spends.kind,
    asset: spends.asset,
    sub: spends.sub,
    notes,
    outAmount: req.outAmount,
    revealOrigin: withdraw,
    extDataHash: hash,
  };
  const built = buildSpendCore(request, blindings);
  const b32 = (x: bigint) => bigIntToBytes(x, 32);
  if ((parlay || (evidence && evidenceCommit)) && built.nullifiers[0] !== nullifier(keys.sk, req.notes[0]!.commitment)) {
    throw new Error('internal: the spend\'s nf1 is not the one the ticket or item id was derived from');
  }
  const plan: TransactPlan = {
    built,
    ext,
    extDataHash: hash,
    nf1: b32(built.nullifiers[0]),
    nf2: b32(built.nullifiers[1]),
    args: {
      root: b32(built.inputs.root),
      treeId,
      changeCommitment: b32(built.changeCommitment),
      outAmount: req.outAmount,
      action,
      side,
      minOutput,
      fee: req.fee,
      mintOwnerBlind: b32(built.mintOwnerBlind),
      revealOrigin: withdraw ? 1 : 0,
      originOut: b32(built.inputs.originOut),
      validUntil,
      recipient: withdraw && req.recipient !== null ? pubkeyBytes(req.recipient) : createRecipient ?? parlayRecipient ?? evidenceRecipient ?? new Uint8Array(32),
      newMemo,
      changeMemo,
    },
    change: { ...spends, amount: changeAmount, blinding: cb, commitment: built.changeCommitment },
    mint: mintClass ? { ...mintClass, blinding: mb, ownerBlind: built.mintOwnerBlind } : null,
    ...(parlay ? { parlay } : {}),
    ...(evidence ? { evidence } : {}),
  };
  planStates.set(plan, { request, blindings });
  return plan;
}

/** The plan's arguments with the proof attached (the program's TransactArgs); a 256-byte proof is compressed. */
export function withProof(plan: TransactPlan, proof: Uint8Array): TransactArgs {
  if (proof.length === 256) return { ...plan.args, proof: proof256To128(proof) };
  if (proof.length !== 128) throw new Error('proof must be the 128-byte on-chain proof (or 256 bytes uncompressed)');
  return { ...plan.args, proof: proof.slice() };
}

// ------------------------------------------------------------------ re-proving on UnknownRoot (§12 F-03)

/**
 * The same planned spend against a newer root of the same tree: same notes, nullifiers, change and minted notes,
 * memos and ext hash; only `root` and the Merkle paths change. Use it when the program or relayer answers
 * `UnknownRoot` (the root left the program's 2,048-root window, or the client's view was not the program's).
 *
 * It reuses the plan's blindings. That is safe because they stay bound to the same nullifiers, which the program
 * accepts once, so the change and minted commitments can land at most once (review I-02). For that reason it only
 * accepts plans returned by planTransact or rebasePlan, never a plan object built or edited by hand.
 */
export function rebasePlan(plan: TransactPlan, tree: IncrementalTree): TransactPlan {
  const st = planStates.get(plan);
  if (!st) throw new Error('rebasePlan takes a plan returned by planTransact or rebasePlan (blindings cannot be supplied)');
  if (tree.id !== plan.args.treeId) throw new Error(`tree ${tree.id} is not the plan's tree ${plan.args.treeId}`);
  const request: BuildSpendRequest = { ...st.request, tree };
  const built = buildSpendCore(request, st.blindings);
  const same =
    built.nullifiers[0] === plan.built.nullifiers[0] &&
    built.nullifiers[1] === plan.built.nullifiers[1] &&
    built.changeCommitment === plan.built.changeCommitment &&
    built.mintOwnerBlind === plan.built.mintOwnerBlind &&
    built.inputs.extDataHash === plan.extDataHash;
  if (!same) throw new Error('internal: the rebased spend differs from the plan');
  const next: TransactPlan = { ...plan, built, args: { ...plan.args, root: bigIntToBytes(built.inputs.root, 32) } };
  planStates.set(next, { request, blindings: st.blindings });
  return next;
}

/**
 * True for a rejection because the proof's root is not in the tree's recent roots: the relayer's `unknown_root`
 * (api ApiClientError.code), a relayed simulation that failed with the program's `UnknownRoot`, or an Anchor error.
 */
export function isUnknownRootError(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const e = err as { code?: unknown; message?: unknown; logs?: unknown; details?: unknown; error?: { errorCode?: { code?: unknown } } };
  if (e.code === 'unknown_root' || e.code === 'UnknownRoot' || e.error?.errorCode?.code === 'UnknownRoot') return true;
  let text = typeof e.message === 'string' ? e.message : '';
  if (Array.isArray(e.logs)) text += '\n' + e.logs.join('\n');
  try {
    text += '\n' + JSON.stringify(e.details ?? null);
  } catch {
    // details that do not serialize carry no error code
  }
  return /\bUnknownRoot\b|\bunknown_root\b/.test(text);
}

/** `UnknownRoot` every time, maxAttempts times: the client cannot see a root the program accepts. */
export class UnknownRootError extends Error {
  constructor(readonly attempts: number, cause: unknown) {
    super(`the program rejected the proof's root ${attempts} times (UnknownRoot); re-sync the tree and try again`, { cause });
    this.name = 'UnknownRootError';
  }
}

/** The plan's validUntil has passed, so re-proving it is pointless: plan the action again. */
export class PlanExpiredError extends Error {
  constructor(readonly validUntil: bigint) {
    super(`the plan expired at ${validUntil}; plan the action again`);
    this.name = 'PlanExpiredError';
  }
}

export interface ProveAndSubmitOptions<R> {
  /** Proves circuit inputs, e.g. `(i) => workerProver.proveSpend(i, { wasmUrl, zkeyUrl, onProgress })`. */
  prove: (inputs: SpendCircuitInputs) => Promise<{ proof128: Uint8Array }>;
  /** Sends the proven action (POST /v1/relay or the program client) and throws on failure. */
  submit: (args: TransactArgs, plan: TransactPlan) => Promise<R>;
  /** The newest state of tree `treeId` you can get (from GET /v1/tree; TreeSet.fromLeaves(...).get(treeId)). */
  latestTree: (treeId: number) => Promise<IncrementalTree>;
  /** Submissions in total, the first included (default 3). */
  maxAttempts?: number;
  /** Wait before resending when the newest root you can see is the one just rejected (default 2,000 ms). */
  retryDelayMs?: number;
  /** Default isUnknownRootError. */
  isUnknownRoot?: (err: unknown) => boolean;
  /** Unix seconds (default the local clock): a plan past its validUntil is not retried. */
  now?: () => bigint;
  /** Called before each retry; `reproved` is false when the same proof is resent. */
  onRetry?: (e: { attempt: number; reproved: boolean; root: bigint; error: unknown }) => void;
}

export interface ProveAndSubmitResult<R> {
  result: R;
  /** The plan that was accepted (a rebased one after a retry). */
  plan: TransactPlan;
  attempts: number;
  proofs: number;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Proves `plan`, submits it, and on `UnknownRoot` rebuilds the paths against the latest root of the same tree and
 * proves again (rebasePlan), at most `maxAttempts` submissions in all. When the latest root it can fetch is the one
 * that was rejected, it waits and resends the same proof instead (the relayer's node may be behind the indexer). Any
 * other error is thrown at once; nullifiers stay unspent because the program rejected the action.
 */
export async function proveAndSubmit<R>(plan: TransactPlan, opts: ProveAndSubmitOptions<R>): Promise<ProveAndSubmitResult<R>> {
  const maxAttempts = opts.maxAttempts ?? 3;
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1) throw new RangeError('maxAttempts must be a positive integer');
  const isUnknown = opts.isUnknownRoot ?? isUnknownRootError;
  const now = opts.now ?? nowSeconds;
  if (!planStates.has(plan)) throw new Error('proveAndSubmit takes a plan returned by planTransact or rebasePlan');
  let current = plan;
  let args: TransactArgs | null = null;
  let proofs = 0;
  for (let attempt = 1; ; attempt++) {
    if (args === null) {
      const { proof128 } = await opts.prove(current.built.inputs);
      proofs++;
      args = withProof(current, proof128);
    }
    try {
      return { result: await opts.submit(args, current), plan: current, attempts: attempt, proofs };
    } catch (err) {
      if (!isUnknown(err)) throw err;
      if (attempt >= maxAttempts) throw new UnknownRootError(attempt, err);
      if (now() >= current.args.validUntil) throw new PlanExpiredError(current.args.validUntil);
      const tree = await opts.latestTree(current.args.treeId);
      if (tree.root() === current.built.inputs.root) {
        opts.onRetry?.({ attempt, reproved: false, root: tree.root(), error: err });
        await sleep(opts.retryDelayMs ?? 2_000);
      } else {
        current = rebasePlan(current, tree);
        args = null;
        opts.onRetry?.({ attempt, reproved: true, root: tree.root(), error: err });
      }
    }
  }
}

// ------------------------------------------------------------------ selective disclosure (A5)

/** Everything needed to show one note is in the tree and owned by a wallet, without the spending key. */
export interface NoteReceipt {
  version: 1;
  /** The leaf's position: (tree, index). */
  tree: number;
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
    tree: note.tree,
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
 * True when the receipt's opening rebuilds `leafCommitment` (read from chain at (receipt.tree, receipt.index)) with the receipt's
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
