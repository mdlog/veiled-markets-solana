// Copy the browser prover artifacts from circuits/build into public/zk (gitignored) and check them against the
// circuit MANIFEST's sha256. Runs before `dev` and `build`. Missing artifacts are a warning, not a failure, so the app
// still builds for mock-only work; the prover then reports "proving key unavailable" in the UI.
//
// NEAR-origin: web/scripts/copy-zk.mjs (the NEAR app served spend.wasm from public/zk; Solana proves with spend_v2).
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync, unlinkSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const src = join(here, '..', '..', 'circuits', 'build')
const dst = join(here, '..', 'public', 'zk')
const files = ['spend_v2.wasm', 'spend_v2_final.zkey', 'verification_key.json', 'MANIFEST.json']
// The NEAR circuit's artifacts have no role on Solana (the prover uses spend_v2).
const stale = ['spend.wasm', 'spend_final.zkey']

if (!existsSync(join(src, 'MANIFEST.json'))) {
  console.warn(`[copy-zk] ${src} has no MANIFEST.json; skipping (prover artifacts unavailable)`)
  process.exit(0)
}
const manifest = JSON.parse(readFileSync(join(src, 'MANIFEST.json'), 'utf8'))
mkdirSync(dst, { recursive: true })
const sha = (p) => createHash('sha256').update(readFileSync(p)).digest('hex')

for (const f of files) {
  const from = join(src, f)
  const to = join(dst, f)
  if (!existsSync(from)) {
    console.warn(`[copy-zk] missing ${f}`)
    continue
  }
  const expected = manifest.sha256?.[f]
  if (expected && sha(from) !== expected) {
    console.error(`[copy-zk] ${f} does not match MANIFEST sha256; refusing to serve it`)
    process.exit(1)
  }
  if (existsSync(to) && statSync(to).size === statSync(from).size && (!expected || sha(to) === expected)) continue
  copyFileSync(from, to)
  console.log(`[copy-zk] ${f} (${(statSync(to).size / 1e6).toFixed(1)} MB)`)
}
for (const f of stale) {
  const p = join(dst, f)
  if (existsSync(p)) {
    unlinkSync(p)
    console.log(`[copy-zk] removed the NEAR circuit's ${f}`)
  }
}
// The NEAR app also shipped a verification key of its own: the one above replaces it.
const oldVk = join(dst, 'verification_key.near.json')
if (existsSync(oldVk)) unlinkSync(oldVk)
console.log(`[copy-zk] setup level: ${manifest.setup}`)
