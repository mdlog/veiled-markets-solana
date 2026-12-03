// SHIM, swapped for the SDK at merge. The evidence exports EVIDENCE-PLAN.md Tasks 1 and 4 give packages/sdk, with the
// exact planned names and signatures, written here so the app builds and its demo runs before the SDK worker's
// packages/sdk/src/venue/evidence.ts lands. At merge the reviewer replaces every import of './evidence-sdk-shim' with
// the SDK's (`@veiled/sdk/constants` for KIND and ACTION, the venue evidence module for the rest, `@veiled/sdk/wallet`
// for planTransact and proveAndSubmit) and deletes this file and its test.
//
// What is here:
//   - KIND.EVIDENCE = 7, ACTION.EVIDENCE_COMMIT = 16, ACTION.EVIDENCE_CLAIM = 17 on top of the SDK's tables;
//   - the scoring and payout maths (design §3.2–3.3), the item id and the content hash (§4.2, §5), the two PDAs;
//   - planTransact and proveAndSubmit that also plan actions 16 and 17 (the planner in packages/sdk refuses them until
//     the SDK worker adds them). The request field `evidence` and the plan field `evidence` follow PARLAY_BUY's
//     `parlay`; their final shape is the SDK worker's, so the two engine call sites (engine.ts, mock-engine.ts) are
//     where the reviewer reconciles them.
import { sha256 } from '@noble/hashes/sha256';
import { PublicKey } from '@solana/web3.js';
import { ACTION as SDK_ACTION, DEFAULT_VALID_FOR, EXT_DOMAIN, EXT_VERSION, KIND as SDK_KIND, MAX_FEE_CEILING, MAX_VALID_FOR, MEMO_MAX_BYTES, USDC_ASSET, VENUE_PROGRAM_ID } from '@veiled/sdk/constants';
import { bigIntToBytes, bytesToBigInt, concatBytes, i64ToLeBytes, pubkeyBytes, randomField, u16ToLeBytes, u64ToLeBytes } from '@veiled/sdk/bytes';
import { encryptMemo } from '@veiled/sdk/memo';
import { nullifier } from '@veiled/sdk/notes';
import type { BuildSpendRequest, SpendNoteInput } from '@veiled/sdk/spend';
import type { IncrementalTree } from '@veiled/sdk/tree';
import type { ExtFields } from '@veiled/sdk/ext';
import {
  InsufficientBalanceError,
  PlanExpiredError,
  UnknownRootError,
  isUnknownRootError,
  planTransact as sdkPlanTransact,
  proveAndSubmit as sdkProveAndSubmit,
  withProof,
  type ProveAndSubmitOptions,
  type ProveAndSubmitResult,
  type TransactPlan,
  type TransactRequest,
} from '@veiled/sdk/wallet';
// The spend builder with explicit blindings: internal to the SDK (planTransact uses it; no package export). Its
// declarations are emitted by scripts/sdk-types.mjs as a dependency of spend.ts. Gone with the shim.
import { buildSpendCore, type NewNoteBlindings } from '@veiled/sdk/internal/spend-core';
import type { RelayRequest } from '@veiled/sdk/api/types';
import { venueIds } from './venue-sdk';

/** The SDK's note kinds plus the evidence note (design §4.1). */
export const KIND = { ...SDK_KIND, EVIDENCE: 7 } as const;
/** The SDK's private actions plus the two evidence actions (design §4.1). */
export const ACTION = { ...SDK_ACTION, EVIDENCE_COMMIT: 16, EVIDENCE_CLAIM: 17 } as const;

/** Scores and deltas are scaled by this (EVIDENCE-PLAN Global Constraints). */
export const SCORE_ONE = 100_000_000n;
const BPS = 10_000n;

// ------------------------------------------------------------------ maths (design §3.2–3.3)

/** Q(p, o)·1e8 = (1e8 + 2e4·p_o − Σ p_k²) / 2 for a forecast `p` in bps and the winner `o` (1-based). Exact. */
export function evidenceScore(p: number[], o: number): bigint {
  const po = BigInt(p[o - 1] ?? 0);
  const sq = p.reduce((s, x) => s + BigInt(x) * BigInt(x), 0n);
  return (SCORE_ONE + 2n * BPS * po - sq) / 2n;
}

/** Δ(o) = Q(after, o) − Q(before, o) for every outcome o (slot o − 1). */
export function evidenceDeltas(before: number[], after: number[]): bigint[] {
  return before.map((_, i) => evidenceScore(after, i + 1) - evidenceScore(before, i + 1));
}

/**
 * What an item is paid when outcome w wins, with `delta` = Δ(w) and `pos` = P_w: the stake less the loss when the
 * item moved the forecast away from w, the stake plus r·gain when toward it, r = min(1, B / (S·P_w)). `neg` is in the
 * signature for the record only: gains come from the subsidy, never from forfeits. Rounds down.
 */
export function evidencePayout(stake: bigint, delta: bigint, subsidy: bigint, pos: bigint, neg: bigint): bigint {
  void neg;
  if (delta <= 0n) {
    const loss = (stake * -delta) / SCORE_ONE;
    return loss >= stake ? 0n : stake - loss;
  }
  const sp = stake * pos;
  if (sp === 0n) return stake + (stake * delta) / SCORE_ONE;
  const cap = subsidy * SCORE_ONE;
  const scaled = sp < cap ? sp : cap;
  return stake + (stake * delta * scaled) / (sp * SCORE_ONE);
}

// ------------------------------------------------------------------ ids (design §4.2, §5)

const LOW63 = (1n << 63n) - 1n;
const enc = (s: string) => new TextEncoder().encode(s);

/** Low 63 bits of sha256("veiled-evidence" ‖ market_id u64 LE ‖ nf1). */
export function evidenceItemId(marketId: bigint, nf1: Uint8Array): bigint {
  if (nf1.length !== 32) throw new RangeError('nf1 must be 32 bytes');
  return bytesToBigInt(sha256(concatBytes(enc('veiled-evidence'), u64ToLeBytes(marketId), nf1))) & LOW63;
}

/** sha256 of the UTF-8 JSON {"v":1,"market":…,"note":…,"links":[…],"salt":…}, keys in that order. */
export function evidenceContentHash(c: { market: string; note: string; links: string[]; salt: string }): Uint8Array {
  return sha256(enc(JSON.stringify({ v: 1, market: c.market, note: c.note, links: c.links, salt: c.salt })));
}

const venue = new PublicKey(VENUE_PROGRAM_ID);
/** EvidencePot PDA ["evidence_pot", market_id u64 LE] of veiled_venue. */
export const evidencePotAddress = (marketId: bigint, programId: PublicKey = venue): PublicKey =>
  PublicKey.findProgramAddressSync([enc('evidence_pot'), u64ToLeBytes(marketId)], programId)[0];
/** EvidenceItem PDA ["evidence_item", item_id u64 LE] of veiled_venue. */
export const evidenceItemAddress = (itemId: bigint, programId: PublicKey = venue): PublicKey =>
  PublicKey.findProgramAddressSync([enc('evidence_item'), u64ToLeBytes(itemId)], programId)[0];

// ------------------------------------------------------------------ planning actions 16 and 17

/** What actions 16 and 17 add to a TransactRequest: `req.evidence = {marketId, contentHash?, stake?}` (SDK wallet.ts). */
export interface EvidenceRequest {
  /** The venue market the pot is on (EVIDENCE_CLAIM: the item id, as `marketId` of the claim). */
  marketId: bigint;
  /** EVIDENCE_COMMIT only: sha256 of the content (evidenceContentHash), bound through `recipient`. */
  contentHash?: Uint8Array;
  /** EVIDENCE_COMMIT only: the pot's stake; the planner checks outAmount = stake + fee when it is given. */
  stake?: bigint;
}

export type EvidenceTransactRequest = TransactRequest & { evidence?: EvidenceRequest };

/** The item a commit creates, or the one a claim pays, as the planner derived it. */
export interface PlannedEvidence {
  itemId: bigint;
  /** The EvidenceItem PDA (`ext.market`, the venue account). */
  item: PublicKey;
  /** The venue market the pot is on (for a claim planned without it: the item id the request named). */
  marketId: bigint;
  /** The EvidencePot PDA. */
  pot: PublicKey;
  /** The accounts `transact` passes after its own: the pot, then the market. */
  remaining: PublicKey[];
}

export type EvidencePlan = TransactPlan & { evidence?: PlannedEvidence };

/**
 * POST /v1/relay for actions 16 and 17 (SHIM until the SDK's RelayRequest type has the field): the relayer cannot derive
 * the pot's market from the item address, so the request names the venue market id, as a decimal string.
 */
export type EvidenceRelayRequest = RelayRequest & { evidence_market_id: string };

interface ShimState {
  request: BuildSpendRequest;
  blindings: NewNoteBlindings;
}
/** Plans of actions 16 and 17 this module made; anything else goes to the SDK unchanged. */
const shimPlans = new WeakMap<TransactPlan, ShimState>();

const U64_MAX = (1n << 64n) - 1n;
const ZERO32 = new Uint8Array(32);
const nowSeconds = (): bigint => BigInt(Math.floor(Date.now() / 1000));
const isEvidence = (action: number) => action === ACTION.EVIDENCE_COMMIT || action === ACTION.EVIDENCE_CLAIM;

/** The ext-hash preimage of design §4.1: the SDK's layout, with the content hash allowed in `recipient` for 16. */
function evidenceExtHash(f: ExtFields): bigint {
  const market = f.market === null ? ZERO32 : pubkeyBytes(f.market);
  const recipient = f.recipient === null ? ZERO32 : pubkeyBytes(f.recipient);
  if (market.every((b) => b === 0)) throw new Error(`action ${f.action} needs a market`);
  if (f.action === ACTION.EVIDENCE_CLAIM && recipient.some((b) => b !== 0)) throw new Error('recipient must be zero for EVIDENCE_CLAIM');
  for (const m of [f.newMemo, f.changeMemo]) if (m.length > MEMO_MAX_BYTES) throw new RangeError(`memo longer than ${MEMO_MAX_BYTES} bytes`);
  const h = sha256(concatBytes(
    new TextEncoder().encode(EXT_DOMAIN),
    pubkeyBytes(f.programId),
    new Uint8Array([f.cluster, EXT_VERSION, f.action, f.side]),
    market,
    u64ToLeBytes(f.minOutput),
    u64ToLeBytes(f.fee),
    pubkeyBytes(f.feeRecipient),
    recipient,
    i64ToLeBytes(f.validUntil),
    u16ToLeBytes(f.newMemo.length),
    f.newMemo,
    u16ToLeBytes(f.changeMemo.length),
    f.changeMemo,
  ));
  h[0] = (h[0] ?? 0) & 0x1f;
  return bytesToBigInt(h);
}

/**
 * The SDK's planTransact, plus EVIDENCE_COMMIT (16) and EVIDENCE_CLAIM (17) planned the way PARLAY_BUY and
 * PARLAY_CLAIM are: 16 spends `stake + fee` of USDC, derives the item from (market id, nf1), puts the content hash in
 * `recipient` and mints the kind-7 note `(7, item id, 0)`; 17 spends the whole kind-7 note and mints USDC.
 */
export function planTransact(req: EvidenceTransactRequest): EvidencePlan {
  if (!isEvidence(req.action)) {
    if (req.evidence !== undefined) throw new Error('`evidence` is only for EVIDENCE_COMMIT / EVIDENCE_CLAIM');
    const { evidence: _drop, ...rest } = req;
    void _drop;
    return sdkPlanTransact(rest);
  }
  const { keys, action } = req;
  const commit = action === ACTION.EVIDENCE_COMMIT;
  const ev = req.evidence;
  if (!ev) throw new Error('EVIDENCE_COMMIT / EVIDENCE_CLAIM need `evidence` (the market id, and the content hash to commit)');
  if (ev.marketId < 0n || ev.marketId > U64_MAX) throw new Error('evidence.marketId must be a u64');
  if (req.side !== 0) throw new Error('side must be 0 for EVIDENCE_COMMIT / EVIDENCE_CLAIM');
  if (req.minOutput !== 0n) throw new Error('minOutput must be 0 for EVIDENCE_COMMIT / EVIDENCE_CLAIM');
  if (req.fee < 0n) throw new Error('fee must not be negative');
  if (req.maxFee < 0n || req.maxFee > MAX_FEE_CEILING) throw new Error(`maxFee must be between 0 and ${MAX_FEE_CEILING} (Config.max_fee)`);
  if (req.fee > req.maxFee) throw new Error(`fee ${req.fee} is above the program's max_fee ${req.maxFee}`);
  if (req.outAmount <= 0n) throw new Error('outAmount must be positive');
  const now = req.now ?? nowSeconds();
  const validUntil = req.validUntil ?? now + DEFAULT_VALID_FOR;
  if (validUntil <= now) throw new Error('validUntil must be in the future');
  if (validUntil > now + MAX_VALID_FOR) throw new Error(`validUntil may be at most ${MAX_VALID_FOR} s ahead (the program rejects it)`);
  if (req.notes.length < 1 || req.notes.length > 2) throw new Error('spend one or two notes');
  const first = req.notes[0]!;

  let itemId: bigint;
  let recipient: Uint8Array | null = null;
  if (commit) {
    const hash = ev.contentHash;
    if (!hash || hash.length !== 32 || hash.every((b) => b === 0)) throw new Error('EVIDENCE_COMMIT needs the content hash (32 non-zero bytes)');
    if (req.outAmount <= req.fee) throw new Error('outAmount (stake plus fee) must exceed the fee');
    if (ev.stake !== undefined && req.outAmount !== ev.stake + req.fee) throw new Error('outAmount must be the pot\'s stake plus the fee');
    itemId = evidenceItemId(ev.marketId, bigIntToBytes(nullifier(keys.sk, first.commitment), 32));
    if (req.marketId !== null && req.marketId !== itemId) throw new Error('marketId must be the item id (or null) for EVIDENCE_COMMIT');
    recipient = hash.slice();
  } else {
    if (ev.contentHash !== undefined || ev.stake !== undefined) throw new Error('EVIDENCE_CLAIM takes no content hash and no stake');
    if (req.marketId === null || req.marketId < 0n || req.marketId > U64_MAX) throw new Error('marketId (the item id) required for EVIDENCE_CLAIM');
    itemId = req.marketId;
    const total = req.notes.reduce((a, n) => a + n.amount, 0n);
    if (req.outAmount !== total) throw new Error('EVIDENCE_CLAIM spends the whole evidence note (outAmount = the notes\' total)');
  }
  const item = evidenceItemAddress(itemId);
  if (req.market !== null && !item.equals(new PublicKey(pubkeyBytes(req.market)))) {
    throw new Error(`market must be the evidence item PDA${commit ? ' (or null)' : ''}`);
  }

  const usdc = { kind: KIND.USDC, asset: USDC_ASSET, sub: 0 };
  const spends = commit ? usdc : { kind: KIND.EVIDENCE, asset: itemId, sub: 0 };
  const mintClass = commit ? { kind: KIND.EVIDENCE, asset: itemId, sub: 0 } : usdc;
  const treeId = req.tree.id;
  for (const n of req.notes) {
    if (n.tree !== treeId) throw new Error(`note ${n.tree}:${n.index} is not in tree ${treeId}; one proof spends notes of one tree`);
    if (n.kind !== spends.kind || n.asset !== spends.asset || n.sub !== spends.sub) throw new Error(`note ${n.index} is not a ${spends.kind}:${spends.asset}:${spends.sub} note`);
    if (n.status === 'spent') throw new Error(`note ${n.index} is already spent`);
  }
  if (req.notes.length === 2 && req.notes[0]?.index === req.notes[1]?.index) throw new Error('the same note twice');
  const total = req.notes.reduce((s, n) => s + n.amount, 0n);
  if (req.outAmount > total) throw new InsufficientBalanceError(total, req.outAmount);
  const changeAmount = total - req.outAmount;

  const blindings: NewNoteBlindings = { changeBlinding: randomField(), mintBlinding: randomField() };
  const changeMemo = encryptMemo(keys.memoKey, { ...spends, amount: changeAmount, blinding: blindings.changeBlinding });
  const newMemo = encryptMemo(keys.memoKey, { ...mintClass, amount: 0n, blinding: blindings.mintBlinding });
  const ext: ExtFields = {
    programId: req.programId,
    cluster: req.cluster,
    action,
    side: 0,
    market: item,
    minOutput: 0n,
    fee: req.fee,
    feeRecipient: req.feeRecipient,
    recipient,
    validUntil,
    newMemo,
    changeMemo,
  };
  const hash = evidenceExtHash(ext);
  const notes: SpendNoteInput[] = req.notes.map((n) => ({ amount: n.amount, blinding: n.blinding, index: n.index }));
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
    revealOrigin: false,
    extDataHash: hash,
  };
  const built = buildSpendCore(request, blindings);
  if (commit && evidenceItemId(ev.marketId, bigIntToBytes(built.nullifiers[0], 32)) !== itemId) {
    throw new Error('internal: the spend\'s nf1 is not the one the item id was derived from');
  }
  const b32 = (x: bigint) => bigIntToBytes(x, 32);
  const plan: EvidencePlan = {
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
      side: 0,
      minOutput: 0n,
      fee: req.fee,
      mintOwnerBlind: b32(built.mintOwnerBlind),
      revealOrigin: 0,
      originOut: b32(built.inputs.originOut),
      validUntil,
      recipient: recipient ?? new Uint8Array(32),
      newMemo,
      changeMemo,
    },
    change: { ...spends, amount: changeAmount, blinding: blindings.changeBlinding, commitment: built.changeCommitment },
    mint: { ...mintClass, blinding: blindings.mintBlinding, ownerBlind: built.mintOwnerBlind },
    evidence: { itemId, item, marketId: ev.marketId, pot: evidencePotAddress(ev.marketId), remaining: [evidencePotAddress(ev.marketId), venueIds.marketPda(ev.marketId)] },
  };
  shimPlans.set(plan, { request, blindings });
  return plan;
}

/** rebasePlan for a plan of actions 16 and 17: the same spend against a newer root of the same tree. */
function rebaseEvidencePlan(plan: EvidencePlan, tree: IncrementalTree): EvidencePlan {
  const st = shimPlans.get(plan);
  if (!st) throw new Error('rebase takes a plan returned by planTransact');
  if (tree.id !== plan.args.treeId) throw new Error(`tree ${tree.id} is not the plan's tree ${plan.args.treeId}`);
  const request: BuildSpendRequest = { ...st.request, tree };
  const built = buildSpendCore(request, st.blindings);
  if (built.nullifiers[0] !== plan.built.nullifiers[0] || built.changeCommitment !== plan.built.changeCommitment || built.inputs.extDataHash !== plan.extDataHash) {
    throw new Error('internal: the rebased spend differs from the plan');
  }
  const next: EvidencePlan = { ...plan, built, args: { ...plan.args, root: bigIntToBytes(built.inputs.root, 32) } };
  shimPlans.set(next, { request, blindings: st.blindings });
  return next;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The SDK's proveAndSubmit, which also takes the plans of actions 16 and 17 (same retry rules). */
export async function proveAndSubmit<R>(plan: EvidencePlan, opts: ProveAndSubmitOptions<R>): Promise<ProveAndSubmitResult<R>> {
  if (!shimPlans.has(plan)) return sdkProveAndSubmit(plan, opts);
  const maxAttempts = opts.maxAttempts ?? 3;
  const isUnknown = opts.isUnknownRoot ?? isUnknownRootError;
  const now = opts.now ?? nowSeconds;
  let current = plan;
  let args: ReturnType<typeof withProof> | null = null;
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
        current = rebaseEvidencePlan(current, tree);
        args = null;
        opts.onRetry?.({ attempt, reproved: true, root: tree.root(), error: err });
      }
    }
  }
}
