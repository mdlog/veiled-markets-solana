// Client for the spend_v2 prover worker: it proves off the main thread, reports the download with byte progress and
// verifies the proof locally against verification_key.json before anything is sent.
//
// NEAR-origin: web/src/private/prover.ts, with the app's ZK artifact URLs (lib/solana/config.ts).
import { serializeInputs, type SpendCircuitInputs } from '@veiled/sdk/spend';
import { ZK_WASM_URL, ZK_ZKEY_URL } from './config';
import { DataError } from './errors';
import type { ProverMessage, ProverStage } from '../../workers/prover.worker';

export type { ProverStage };

export interface ProveProgress {
  stage: ProverStage;
  pct: number;
  loaded?: number;
  total?: number;
}

export interface ProveResult {
  proof256: Uint8Array;
  publicSignals: string[];
  verified: boolean;
  ms: number;
}

export type Prover = (inputs: SpendCircuitInputs, opts?: { onProgress?: (p: ProveProgress) => void }) => Promise<ProveResult>;

let worker: Worker | null = null;
let nextId = 1;

function getWorker(): Worker {
  worker ??= new Worker(new URL('../../workers/prover.worker.ts', import.meta.url), { type: 'module' });
  return worker;
}

const absolute = (u: string) => new URL(u, window.location.href).href;

export const proveSpend: Prover = (inputs, opts = {}) => {
  const w = getWorker();
  const id = nextId++;
  return new Promise((resolve, reject) => {
    const onMessage = (e: MessageEvent<ProverMessage>) => {
      const m = e.data;
      if (m.id !== id) return;
      if (m.type === 'progress') {
        opts.onProgress?.({ stage: m.stage, pct: m.pct, ...(m.loaded ? { loaded: m.loaded, total: m.total } : {}) });
        return;
      }
      w.removeEventListener('message', onMessage);
      if (m.type === 'error') {
        reject(
          new DataError(
            'proof-failed',
            m.code === 'artifacts'
              ? 'Could not download the proving key.'
              : m.code === 'witness'
                ? 'These notes do not satisfy the circuit.'
                : 'Building the proof failed.',
            m.message,
          ),
        );
        return;
      }
      if (!m.verified) {
        reject(new DataError('proof-failed', 'The proof did not verify locally, so it was not sent.'));
        return;
      }
      resolve({ proof256: m.proof256, publicSignals: m.publicSignals, verified: m.verified, ms: m.ms });
    };
    w.addEventListener('message', onMessage);
    w.postMessage({
      id,
      inputs: serializeInputs(inputs),
      wasmUrl: absolute(ZK_WASM_URL),
      zkeyUrl: absolute(ZK_ZKEY_URL),
      vkeyUrl: absolute('/zk/verification_key.json'),
    });
  });
};
