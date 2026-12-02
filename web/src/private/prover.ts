/**
 * Client for the prover worker. Same shape as the SDK contract (ARCHITECTURE section 9:
 * proveSpend(inputs, { wasmUrl, zkeyUrl, onProgress }) → { proof256, publicSignals }), plus the download stage and
 * local verification the UI shows.
 */
import { serializeInputs, type SpendCircuitInputs } from '@veiled/sdk/spend'
import { config } from '@/config'
import { DataError } from '@/data/types'
import type { ProverMessage, ProverStage } from '@/workers/prover.worker'

export type { ProverStage }

export interface ProveProgress {
  stage: ProverStage
  pct: number
  loaded?: number
  total?: number
}

export interface ProveResult {
  proof256: Uint8Array
  publicSignals: string[]
  verified: boolean
  ms: number
}

export type Prover = (
  inputs: SpendCircuitInputs,
  opts?: { onProgress?: (p: ProveProgress) => void },
) => Promise<ProveResult>

let worker: Worker | null = null
let nextId = 1

function getWorker(): Worker {
  worker ??= new Worker(new URL('../workers/prover.worker.ts', import.meta.url), { type: 'module' })
  return worker
}

const absolute = (u: string) => new URL(u, window.location.href).href

export const proveSpend: Prover = (inputs, opts = {}) => {
  const w = getWorker()
  const id = nextId++
  const base = config.zkBaseUrl
  return new Promise((resolve, reject) => {
    const onMessage = (e: MessageEvent<ProverMessage>) => {
      const m = e.data
      if (m.id !== id) return
      if (m.type === 'progress') {
        opts.onProgress?.({ stage: m.stage, pct: m.pct, ...(m.loaded ? { loaded: m.loaded, total: m.total } : {}) })
        return
      }
      w.removeEventListener('message', onMessage)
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
        )
        return
      }
      if (!m.verified) {
        reject(new DataError('proof-failed', 'The proof did not verify locally, so it was not sent.'))
        return
      }
      resolve({ proof256: m.proof256, publicSignals: m.publicSignals, verified: m.verified, ms: m.ms })
    }
    w.addEventListener('message', onMessage)
    w.postMessage({
      id,
      inputs: serializeInputs(inputs),
      wasmUrl: absolute(`${base}spend_v2.wasm`),
      zkeyUrl: absolute(`${base}spend_v2_final.zkey`),
      vkeyUrl: absolute(`${base}verification_key.json`),
    })
  })
}
