// Not part of the package's public API (no entry point in package.json "exports"): the spend builder with explicit
// blindings for the new change and mint notes. Only spend.buildSpendInputs (fresh CSPRNG blindings), wallet.planTransact
// (same) and wallet.rebasePlan (re-proving one planned spend with its own blindings, so the same nullifiers) call it.
// Tests use it to rebuild the fixtures' exact public signals.
import { assertField, randomField } from '../bytes.js';
import { PUBLIC_SIGNALS } from '../constants.js';
import { commitment, nullifier, ownerBlindFor, pkOf } from '../notes.js';
import type { BuildSpendRequest, BuiltSpend, SpendCircuitInputs, SpendNoteInput } from '../spend.js';
import { type MerklePath, emptyPath, rootFromPath } from '../tree.js';

export interface NewNoteBlindings {
  changeBlinding: bigint;
  mintBlinding: bigint;
}

const U64_MAX = (1n << 64n) - 1n;

export function buildSpendCore(req: BuildSpendRequest, blindings: NewNoteBlindings): BuiltSpend {
  if (req.notes.length < 1 || req.notes.length > 2) throw new Error('spend one or two notes');
  if (req.outAmount < 0n || req.outAmount > U64_MAX) throw new RangeError('outAmount must be a u64');
  const pk = pkOf(req.sk);
  const asset = req.asset;
  const notes: SpendNoteInput[] = [...req.notes];
  if (notes.length === 1) notes.push({ amount: 0n, blinding: randomField(), index: null });
  const inAmount: bigint[] = [];
  const inBlinding: bigint[] = [];
  const pathElements: bigint[][] = [];
  const pathIndices: number[][] = [];
  const commitments: bigint[] = [];
  const nullifiers: bigint[] = [];
  const root = req.tree.root();
  for (const [i, n] of notes.entries()) {
    const c = commitment({ kind: req.kind, asset, sub: req.sub, amount: n.amount, ownerBlind: ownerBlindFor(pk, n.blinding, req.origin) });
    let path: MerklePath;
    if (n.index === null) {
      if (n.amount !== 0n) throw new Error(`note ${i}: a note without a leaf index must be a dummy with amount 0`);
      path = emptyPath(req.tree.depth);
    } else {
      if (req.tree.leaf(n.index) !== c) {
        throw new Error(`note ${i}: leaf ${n.index} is not this note (wrong keys, origin, blinding, amount or kind/asset/sub)`);
      }
      path = req.tree.pathFor(n.index);
      if (rootFromPath(c, path) !== root) throw new Error('internal: path does not reach the root');
    }
    commitments.push(c);
    nullifiers.push(nullifier(req.sk, c));
    inAmount.push(n.amount);
    inBlinding.push(n.blinding);
    pathElements.push(path.pathElements);
    pathIndices.push(path.pathIndices);
  }
  const total = (inAmount[0] as bigint) + (inAmount[1] as bigint);
  if (req.outAmount > total) throw new Error(`outAmount ${req.outAmount} exceeds the notes' ${total}`);
  const changeAmount = total - req.outAmount;
  const { changeBlinding, mintBlinding } = blindings;
  const changeCommitment = commitment({
    kind: req.kind, asset, sub: req.sub, amount: changeAmount, ownerBlind: ownerBlindFor(pk, changeBlinding, req.origin),
  });
  const mintOwnerBlind = ownerBlindFor(pk, mintBlinding, req.origin);
  const reveal = req.revealOrigin ? 1n : 0n;
  const inputs: SpendCircuitInputs = {
    root,
    nullifier1: nullifiers[0] as bigint,
    nullifier2: nullifiers[1] as bigint,
    changeCommitment,
    kind: BigInt(req.kind),
    asset,
    sub: BigInt(req.sub),
    outAmount: req.outAmount,
    extDataHash: assertField(req.extDataHash, 'extDataHash'),
    mintOwnerBlind,
    revealOrigin: reveal,
    originOut: reveal * req.origin,
    sk: req.sk,
    origin: req.origin,
    inAmount: inAmount as [bigint, bigint],
    inBlinding: inBlinding as [bigint, bigint],
    pathElements: pathElements as [bigint[], bigint[]],
    pathIndices: pathIndices as [number[], number[]],
    changeBlinding,
    mintBlinding,
  };
  return {
    inputs,
    publicSignals: PUBLIC_SIGNALS.map((k) => inputs[k]),
    changeAmount,
    changeBlinding,
    changeCommitment,
    mintBlinding,
    mintOwnerBlind,
    nullifiers: nullifiers as [bigint, bigint],
    inputCommitments: commitments as [bigint, bigint],
  };
}

