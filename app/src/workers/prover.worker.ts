/**
 * Groth16 prover for spend_v2, off the main thread, on @veiled/sdk/prover. On top of the SDK's own worker entry it
 * adds what the UI needs: the proving key download with byte progress (cached in Cache Storage after the first
 * time), and a local verification against verification_key.json, so a proof that would fail on chain is never sent.
 * Progress is determinate and moves only on real events (bytes received, snarkjs stage logs).
 */
import { deserializeInputs, proveSpend, verifySpendProof, type VerificationKey } from '@veiled/sdk/prover'

export type ProverStage = 'download' | 'witness' | 'prove' | 'verify'

export type ProverRequest = {
  id: number
  inputs: Record<string, string | string[] | string[][]>
  wasmUrl: string
  zkeyUrl: string
  vkeyUrl: string
}

export type ProverMessage =
  | { id: number; type: 'progress'; stage: ProverStage; pct: number; loaded?: number; total?: number }
  | { id: number; type: 'done'; proof256: Uint8Array; publicSignals: string[]; verified: boolean; ms: number }
  | { id: number; type: 'error'; code: 'artifacts' | 'witness' | 'prove'; message: string }

const post = (m: ProverMessage) => (self as unknown as Worker).postMessage(m)
const CACHE = 'veiled-zk-v2'
const memory = new Map<string, Uint8Array>()

async function fetchWithProgress(url: string, onBytes: (loaded: number, total: number) => void): Promise<Uint8Array> {
  const hit = memory.get(url)
  if (hit) {
    onBytes(hit.length, hit.length)
    return hit
  }
  let res: Response | undefined
  try {
    res = await (await caches.open(CACHE)).match(url)
  } catch {
    // Cache Storage unavailable (private mode): fetch every time.
  }
  const fromCache = !!res
  res ??= await fetch(url)
  if (!res.ok || !res.body) throw new Error(`${url}: HTTP ${res.status}`)
  const total = Number(res.headers.get('content-length') ?? 0)
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let loaded = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    chunks.push(value)
    loaded += value.length
    onBytes(loaded, total || loaded)
  }
  const bytes = new Uint8Array(loaded)
  let o = 0
  for (const c of chunks) {
    bytes.set(c, o)
    o += c.length
  }
  if (!fromCache) {
    try {
      await (await caches.open(CACHE)).put(url, new Response(bytes, { headers: { 'content-length': String(loaded) } }))
    } catch {
      // quota or private mode: keep it in memory only
    }
  }
  memory.set(url, bytes)
  return bytes
}

self.onmessage = async (e: MessageEvent<ProverRequest>) => {
  const { id, inputs, wasmUrl, zkeyUrl, vkeyUrl } = e.data
  const t0 = performance.now()
  let wasm: Uint8Array
  let zkey: Uint8Array
  let vkey: VerificationKey
  try {
    const sizes = { wasm: [0, 0], zkey: [0, 0] }
    const report = () => {
      const loaded = (sizes.wasm[0] ?? 0) + (sizes.zkey[0] ?? 0)
      const total = Math.max((sizes.wasm[1] ?? 0) + (sizes.zkey[1] ?? 0), 1)
      post({ id, type: 'progress', stage: 'download', pct: Math.min(loaded / total, 1), loaded, total })
    }
    ;[wasm, zkey, vkey] = await Promise.all([
      fetchWithProgress(wasmUrl, (l, t) => {
        sizes.wasm = [l, t]
        report()
      }),
      fetchWithProgress(zkeyUrl, (l, t) => {
        sizes.zkey = [l, t]
        report()
      }),
      fetch(vkeyUrl).then((r) => r.json() as Promise<VerificationKey>),
    ])
  } catch (err) {
    post({ id, type: 'error', code: 'artifacts', message: err instanceof Error ? err.message : String(err) })
    return
  }

  try {
    const result = await proveSpend(deserializeInputs(inputs), {
      wasmUrl: wasm,
      zkeyUrl: zkey,
      onProgress: (p) => {
        if (p.stage === 'witness') post({ id, type: 'progress', stage: 'witness', pct: 0 })
        else if (p.stage === 'prove') {
          post({ id, type: 'progress', stage: 'witness', pct: 1 })
          post({ id, type: 'progress', stage: 'prove', pct: Math.max(0, (p.fraction - 0.25) / 0.75) })
        } else post({ id, type: 'progress', stage: 'prove', pct: 1 })
      },
    })
    post({ id, type: 'progress', stage: 'verify', pct: 0 })
    const verified = await verifySpendProof(vkey, result.publicSignals, result.proof)
    post({ id, type: 'progress', stage: 'verify', pct: 1 })
    post({
      id,
      type: 'done',
      proof256: result.proof256,
      publicSignals: result.publicSignals,
      verified,
      ms: Math.round(performance.now() - t0),
    })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    post({ id, type: 'error', code: /assert|constraint|witness|Error in template/i.test(message) ? 'witness' : 'prove', message })
  }
}
