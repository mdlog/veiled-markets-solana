// spend_v2 proving with snarkjs (ARCHITECTURE §4, §9 `prover`): runs in Node, on the browser main thread or inside
// a Web Worker (src/prover-worker.ts). Re-exports everything from spend.ts, so `prover` is the whole proving API.
import * as snarkjs from 'snarkjs';
import { FIELD } from './bytes.js';
import {
  type Groth16Proof, type ProveOptions, type ProveStage, type SpendCircuitInputs, type SpendProof, proof256To128,
  proofFrom128, proofFrom256, proofTo256, publicSignalsOf, serializeInputs,
} from './spend.js';

export * from './spend.js';

// snarkjs log lines -> progress (groth16_prove.js order).
const STEPS: [RegExp, number][] = [
  [/^Reading Wtns/, 0.3], [/^Reading Coeffs/, 0.35], [/^Building ABC/, 0.4], [/^Join ABC/, 0.55],
  [/^Reading A Points/, 0.6], [/^Reading B1 Points/, 0.68], [/^Reading B2 Points/, 0.75],
  [/^Reading C Points/, 0.85], [/^Reading H Points/, 0.92],
];

/**
 * Proves a spend. Runs wherever it is called: Node, the browser main thread, or inside a Web Worker (use
 * `createWorkerProver` from the main thread to keep the UI responsive).
 */
export async function proveSpend(inputs: SpendCircuitInputs, opts: ProveOptions): Promise<SpendProof> {
  const report = (stage: ProveStage, fraction: number, message?: string) =>
    opts.onProgress?.(message === undefined ? { stage, fraction } : { stage, fraction, message });
  report('witness', 0);
  const wtns = { type: 'mem' } as { type: 'mem'; data?: Uint8Array };
  await snarkjs.wtns.calculate(serializeInputs(inputs), opts.wasmUrl, wtns);
  report('prove', 0.25);
  const logger = {
    debug: (m: string) => {
      const step = STEPS.find(([re]) => re.test(m));
      if (step) report('prove', step[1], m);
    },
    info: () => undefined,
    warn: () => undefined,
    error: () => undefined,
  };
  const { proof, publicSignals } = await snarkjs.groth16.prove(
    opts.zkeyUrl, wtns as unknown as Uint8Array, logger, opts.singleThread ? { singleThread: true } : undefined,
  );
  const expected = publicSignalsOf(inputs).map(String);
  if (publicSignals.length !== expected.length || publicSignals.some((s, i) => s !== expected[i])) {
    throw new Error('prover returned unexpected public signals (wrong wasm/zkey for spend_v2?)');
  }
  const p = proof as unknown as Groth16Proof;
  report('done', 1);
  const proof256 = proofTo256(p);
  return { proof128: proof256To128(proof256), proof256, publicSignals: [...publicSignals], proof: p };
}

/** snarkjs verifying-key JSON (circuits/build/verification_key.json). */
export type VerificationKey = Record<string, unknown> & { protocol: string; curve: string; nPublic: number };

/** Verifies a snarkjs proof, a 128-byte on-chain proof or a 256-byte uncompressed one; false for an invalid point. */
export async function verifySpendProof(
  vk: VerificationKey, publicSignals: readonly (string | bigint)[], proof: Groth16Proof | Uint8Array,
): Promise<boolean> {
  let p: Groth16Proof;
  try {
    p = !(proof instanceof Uint8Array) ? proof : proof.length === 128 ? proofFrom128(proof) : proofFrom256(proof);
  } catch {
    return false;
  }
  for (const s of publicSignals) if (BigInt(s) >= FIELD) return false;
  return snarkjs.groth16.verify(vk, publicSignals.map(String), p as unknown as snarkjs.Groth16Proof);
}

/**
 * Stops snarkjs's curve worker threads so a Node process can exit (no-op in browsers or when nothing was proven).
 */
export async function terminateProver(): Promise<void> {
  const g = globalThis as { curve_bn128?: { terminate(): Promise<void> } };
  if (g.curve_bn128) {
    await g.curve_bn128.terminate();
    delete g.curve_bn128;
  }
}

