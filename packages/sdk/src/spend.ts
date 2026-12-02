// spend_v2 without snarkjs (ARCHITECTURE §4, §5): circuit input building, the proof formats, and the main-thread
// client of the prover Web Worker. Proving itself (snarkjs) lives in prover.ts, so importing this module stays light.
//   on-chain proof (128 B, §12): A negated, compressed G1 (32) || B compressed G2 (64) || C compressed G1 (32)
//                                 (what groth16-solana 0.3.1's decompress_g1 / decompress_g2 accept)
//   uncompressed (256 B, tools):  A negated (64) || B (x.c1, x.c0, y.c1, y.c0; 128) || C (64), all big-endian
import { BASE_FIELD, FIELD, assertField, bigIntToBytes, bytesToBigInt, concatBytes, randomField } from './bytes.js';
import { PUBLIC_SIGNALS, TREE_DEPTH } from './constants.js';
import { compressG1, compressG2, decompressG1, decompressG2 } from './internal/bn254.js';
import { buildSpendCore } from './internal/spend-core.js';
import type { IncrementalTree } from './tree.js';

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

/**
 * Builds the circuit inputs for spending up to two notes of one (kind, asset, sub) owned by (sk, origin). Checks
 * everything the circuit checks, so a bad request fails here with a clear message instead of in the prover.
 *
 * The change and mint blindings are always fresh from the CSPRNG (review I-02: a reused blinding with the same amount
 * gives the same commitment, hence the same nullifier, and one of the two notes could never be spent). No public API
 * takes a blinding for a new note; wallet.rebasePlan re-proves one planned spend with its own blindings.
 */
export function buildSpendInputs(req: BuildSpendRequest): BuiltSpend {
  return buildSpendCore(req, { changeBlinding: randomField(), mintBlinding: randomField() });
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

/** Solana alt_bn128 compression (big-endian, arkworks flags) of one point: 64 -> 32 bytes (G1), 128 -> 64 (G2). */
export { compressG1, compressG2, decompressG1, decompressG2 };

/** 256-byte uncompressed proof -> the 128-byte on-chain proof. Throws for a point that is not on the curve. */
export function proof256To128(p256: Uint8Array): Uint8Array {
  if (p256.length !== 256) throw new Error('proof must be 256 bytes');
  return concatBytes(compressG1(p256.subarray(0, 64)), compressG2(p256.subarray(64, 192)), compressG1(p256.subarray(192, 256)));
}

/** 128-byte on-chain proof -> 256-byte uncompressed proof (what groth16-solana verifies after decompressing). */
export function proof128To256(p128: Uint8Array): Uint8Array {
  if (p128.length !== 128) throw new Error('proof must be 128 bytes');
  return concatBytes(decompressG1(p128.subarray(0, 32)), decompressG2(p128.subarray(32, 96)), decompressG1(p128.subarray(96, 128)));
}

/** snarkjs proof -> the program's 128-byte proof (§12). */
export const proofTo128 = (proof: Groth16Proof): Uint8Array => proof256To128(proofTo256(proof));

/** Inverse of proofTo128: lets snarkjs verify what the program will verify. Throws for an invalid point. */
export const proofFrom128 = (bytes: Uint8Array): Groth16Proof => proofFrom256(proof128To256(bytes));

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
  /** The program's 128-byte proof (TransactArgs.proof). */
  proof128: Uint8Array;
  /** The same proof uncompressed (tools, logs). */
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
 *   const { proof128 } = await prover.proveSpend(built.inputs, { wasmUrl, zkeyUrl, onProgress });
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
    else {
      const proof256 = proofTo256(msg.proof);
      w.resolve({ proof128: proof256To128(proof256), proof256, publicSignals: msg.publicSignals, proof: msg.proof });
    }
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
