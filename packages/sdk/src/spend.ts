// spend_v2 without snarkjs (ARCHITECTURE §4, §5): circuit input building, the program's 256-byte proof format
//   A (negated, 64) || B (x.c1, x.c0, y.c1, y.c0; 128) || C (64), all big-endian
// (the conversion spikes/solana-zk/native does for groth16-solana 0.3.1), and the main-thread client of the prover
// Web Worker. Proving itself (snarkjs) lives in prover.ts, so importing this module stays light.
import { BASE_FIELD, FIELD, assertField, bigIntToBytes, bytesToBigInt, concatBytes, randomField } from './bytes.js';
import { PUBLIC_SIGNALS, TREE_DEPTH } from './constants.js';
import { commitment, nullifier, ownerBlindFor, pkOf } from './notes.js';
import { type IncrementalTree, type MerklePath, emptyPath, rootFromPath } from './tree.js';

/** snarkjs Groth16 proof (decimal strings, projective coordinates). */
export interface Groth16Proof {
  pi_a: string[];
  pi_b: string[][];
  pi_c: string[];
  protocol: string;
  curve: string;
}

/** Every input signal of spend_v2, named as in the circuit (ARCHITECTURE §4). */
export interface SpendCircuitInputs {
  root: bigint;
  nullifier1: bigint;
  nullifier2: bigint;
  changeCommitment: bigint;
  kind: bigint;
  asset: bigint;
  sub: bigint;
  outAmount: bigint;
  extDataHash: bigint;
  mintOwnerBlind: bigint;
  revealOrigin: bigint;
  originOut: bigint;
  sk: bigint;
  origin: bigint;
  inAmount: [bigint, bigint];
  inBlinding: [bigint, bigint];
  pathElements: [bigint[], bigint[]];
  pathIndices: [number[], number[]];
  changeBlinding: bigint;
  mintBlinding: bigint;
}

/** One input note: a note in the tree (with its leaf index) or a dummy (amount 0, index null). */
export interface SpendNoteInput {
  amount: bigint;
  blinding: bigint;
  index: number | null;
}

export interface BuildSpendRequest {
  sk: bigint;
  /** Origin of the wallet the notes came from (notes.origin(pubkey)). */
  origin: bigint;
  /** The tree as the program has it; the proof uses its current root. */
  tree: IncrementalTree;
  kind: number;
  asset: bigint;
  sub: number;
  /** One or two notes; one is padded with a dummy. */
  notes: readonly SpendNoteInput[];
  outAmount: bigint;
  /** Fresh random values when omitted. */
  changeBlinding?: bigint;
  mintBlinding?: bigint;
  /** WITHDRAW only. */
  revealOrigin: boolean;
  extDataHash: bigint;
}

export interface BuiltSpend {
  inputs: SpendCircuitInputs;
  /** The 12 public signals in circuit order. */
  publicSignals: bigint[];
  changeAmount: bigint;
  changeBlinding: bigint;
  changeCommitment: bigint;
  mintBlinding: bigint;
  mintOwnerBlind: bigint;
  nullifiers: [bigint, bigint];
  /** Commitments of the two inputs (the dummy's too). */
  inputCommitments: [bigint, bigint];
}

const U64_MAX = (1n << 64n) - 1n;

/**
 * Builds the circuit inputs for spending up to two notes of one (kind, asset, sub) owned by (sk, origin). Checks
 * everything the circuit checks, so a bad request fails here with a clear message instead of in the prover.
 */
export function buildSpendInputs(req: BuildSpendRequest): BuiltSpend {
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
  const changeBlinding = req.changeBlinding ?? randomField();
  const mintBlinding = req.mintBlinding ?? randomField();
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
    publicSignals: publicSignalsOf(inputs),
    changeAmount,
    changeBlinding,
    changeCommitment,
    mintBlinding,
    mintOwnerBlind,
    nullifiers: nullifiers as [bigint, bigint],
    inputCommitments: commitments as [bigint, bigint],
  };
}

export const publicSignalsOf = (inputs: SpendCircuitInputs): bigint[] => PUBLIC_SIGNALS.map((k) => inputs[k]);

/** The inputs as snarkjs takes them (decimal strings). */
export function serializeInputs(inputs: SpendCircuitInputs): Record<string, string | string[] | string[][]> {
  const out: Record<string, string | string[] | string[][]> = {};
  for (const [k, v] of Object.entries(inputs) as [string, bigint | bigint[] | (bigint | number)[][]][]) {
    if (typeof v === 'bigint') out[k] = v.toString();
    else if (Array.isArray(v[0])) out[k] = (v as (bigint | number)[][]).map((row) => row.map(String));
    else out[k] = (v as bigint[]).map(String);
  }
  return out;
}

// ------------------------------------------------------------------ on-chain proof format

/** snarkjs proof -> the program's 256-byte proof (A negated, G2 limbs c1||c0, big-endian). */
export function proofTo256(proof: Groth16Proof): Uint8Array {
  const n = (s: string | undefined) => {
    if (s === undefined) throw new Error('malformed proof');
    return BigInt(s);
  };
  const ay = n(proof.pi_a[1]) % BASE_FIELD;
  const b = proof.pi_b;
  return concatBytes(
    bigIntToBytes(n(proof.pi_a[0])),
    bigIntToBytes(ay === 0n ? 0n : BASE_FIELD - ay),
    bigIntToBytes(n(b[0]?.[1])),
    bigIntToBytes(n(b[0]?.[0])),
    bigIntToBytes(n(b[1]?.[1])),
    bigIntToBytes(n(b[1]?.[0])),
    bigIntToBytes(n(proof.pi_c[0])),
    bigIntToBytes(n(proof.pi_c[1])),
  );
}

/** Inverse of proofTo256 (un-negates A): lets snarkjs verify what the program will verify. */
export function proofFrom256(bytes: Uint8Array): Groth16Proof {
  if (bytes.length !== 256) throw new Error('proof must be 256 bytes');
  const w = (i: number) => bytesToBigInt(bytes.subarray(i * 32, i * 32 + 32));
  const ay = w(1);
  return {
    pi_a: [w(0).toString(), (ay === 0n ? 0n : BASE_FIELD - ay).toString(), '1'],
    pi_b: [[w(3).toString(), w(2).toString()], [w(5).toString(), w(4).toString()], ['1', '0']],
    pi_c: [w(6).toString(), w(7).toString(), '1'],
    protocol: 'groth16',
    curve: 'bn128',
  };
}

/** The 12 public inputs as 32-byte big-endian arrays (what the program rebuilds and passes to the verifier). */
export const publicInputsBytes = (publicSignals: readonly (bigint | string)[]): Uint8Array[] =>
  publicSignals.map((s) => bigIntToBytes(assertField(BigInt(s), 'public signal')));

// ------------------------------------------------------------------ proving types

export type ProveStage = 'witness' | 'prove' | 'done';
export interface ProveProgress {
  stage: ProveStage;
  /** 0..1, coarse (driven by snarkjs's own log points). */
  fraction: number;
  message?: string;
}

/** A URL or file path (browser: URL; Node: path or file URL) or the file's bytes. */
export type Artifact = string | Uint8Array;

export interface ProveOptions {
  wasmUrl: Artifact;
  zkeyUrl: Artifact;
  onProgress?: (p: ProveProgress) => void;
  /** Force snarkjs to stay on this thread (no nested workers). */
  singleThread?: boolean;
}

export interface SpendProof {
  /** The program's 256-byte proof. */
  proof256: Uint8Array;
  /** Decimal strings in circuit order. */
  publicSignals: string[];
  /** Raw snarkjs proof. */
  proof: Groth16Proof;
}

// ------------------------------------------------------------------ Web Worker client

/** Messages between createWorkerProver and src/prover-worker.ts. */
export interface ProverRequest {
  id: number;
  inputs: Record<string, string | string[] | string[][]>;
  wasmUrl: Artifact;
  zkeyUrl: Artifact;
  singleThread?: boolean;
}
export type ProverResponse =
  | { id: number; type: 'progress'; progress: ProveProgress }
  | { id: number; type: 'result'; proof: Groth16Proof; publicSignals: string[] }
  | { id: number; type: 'error'; message: string };

/** The part of the DOM Worker interface the client uses. */
export interface WorkerLike {
  postMessage(message: ProverRequest): void;
  addEventListener(type: 'message', listener: (e: { data: ProverResponse }) => void): void;
  addEventListener(type: 'error', listener: (e: { message?: string }) => void): void;
  terminate(): void;
}

export interface WorkerProver {
  proveSpend(inputs: SpendCircuitInputs, opts: ProveOptions): Promise<SpendProof>;
  terminate(): void;
}

/** Parses snarkjs-serialized inputs back (the worker side). */
export function deserializeInputs(raw: Record<string, string | string[] | string[][]>): SpendCircuitInputs {
  const one = (k: string) => BigInt(raw[k] as string);
  const pair = (k: string) => (raw[k] as string[]).map(BigInt) as [bigint, bigint];
  return {
    root: one('root'), nullifier1: one('nullifier1'), nullifier2: one('nullifier2'),
    changeCommitment: one('changeCommitment'), kind: one('kind'), asset: one('asset'), sub: one('sub'),
    outAmount: one('outAmount'), extDataHash: one('extDataHash'), mintOwnerBlind: one('mintOwnerBlind'),
    revealOrigin: one('revealOrigin'), originOut: one('originOut'), sk: one('sk'), origin: one('origin'),
    inAmount: pair('inAmount'), inBlinding: pair('inBlinding'),
    pathElements: (raw.pathElements as string[][]).map((r) => r.map(BigInt)) as [bigint[], bigint[]],
    pathIndices: (raw.pathIndices as string[][]).map((r) => r.map(Number)) as [number[], number[]],
    changeBlinding: one('changeBlinding'), mintBlinding: one('mintBlinding'),
  };
}

/**
 * Main-thread client for a worker running `@veiled/sdk/prover-worker`. In Vite:
 *   const prover = createWorkerProver(new Worker(new URL('@veiled/sdk/prover-worker', import.meta.url), { type: 'module' }));
 *   const { proof256 } = await prover.proveSpend(built.inputs, { wasmUrl, zkeyUrl, onProgress });
 * Relative artifact URLs are resolved by the worker against its own location: pass absolute URLs.
 */
export function createWorkerProver(worker: WorkerLike): WorkerProver {
  let seq = 0;
  const waiting = new Map<number, { resolve: (p: SpendProof) => void; reject: (e: Error) => void; onProgress?: (p: ProveProgress) => void }>();
  worker.addEventListener('message', (e: { data: ProverResponse }) => {
    const msg = e.data;
    const w = waiting.get(msg.id);
    if (!w) return;
    if (msg.type === 'progress') {
      w.onProgress?.(msg.progress);
      return;
    }
    waiting.delete(msg.id);
    if (msg.type === 'error') w.reject(new Error(`proof failed: ${msg.message}`));
    else w.resolve({ proof256: proofTo256(msg.proof), publicSignals: msg.publicSignals, proof: msg.proof });
  });
  worker.addEventListener('error', (e: { message?: string }) => {
    for (const w of waiting.values()) w.reject(new Error(`prover worker crashed: ${e.message ?? 'unknown error'}`));
    waiting.clear();
  });
  return {
    proveSpend(inputs, opts) {
      const id = ++seq;
      return new Promise<SpendProof>((resolve, reject) => {
        waiting.set(id, opts.onProgress ? { resolve, reject, onProgress: opts.onProgress } : { resolve, reject });
        const req: ProverRequest = { id, inputs: serializeInputs(inputs), wasmUrl: opts.wasmUrl, zkeyUrl: opts.zkeyUrl };
        if (opts.singleThread) req.singleThread = true;
        worker.postMessage(req);
      });
    },
    terminate() {
      for (const w of waiting.values()) w.reject(new Error('prover worker terminated'));
      waiting.clear();
      worker.terminate();
    },
  };
}
