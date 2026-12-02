// Web Worker entry: proves spend_v2 off the main thread. Load it as a module worker and talk to it with
// `createWorkerProver` (src/spend.ts, re-exported by src/prover.ts). The worker never sees anything the page did not send it; the page sends
// the circuit inputs (which include sk) and receives the proof.
import { type ProverRequest, type ProverResponse, deserializeInputs, proveSpend } from './prover.js';

interface WorkerScope {
  addEventListener(type: 'message', listener: (e: { data: ProverRequest }) => void): void;
  postMessage(message: ProverResponse): void;
}

const scope = globalThis as unknown as WorkerScope;

scope.addEventListener('message', (e: { data: ProverRequest }) => {
  const { id, inputs, wasmUrl, zkeyUrl, singleThread } = e.data;
  void (async () => {
    try {
      const { proof, publicSignals } = await proveSpend(deserializeInputs(inputs), {
        wasmUrl,
        zkeyUrl,
        ...(singleThread ? { singleThread } : {}),
        onProgress: (progress) => scope.postMessage({ id, type: 'progress', progress }),
      });
      scope.postMessage({ id, type: 'result', proof, publicSignals });
    } catch (err) {
      scope.postMessage({ id, type: 'error', message: err instanceof Error ? err.message : String(err) });
    }
  })();
});
