// Emit declaration files for the @veiled/sdk modules the web imports (packages/sdk, workstream A) into
// node_modules/.veiled-sdk-types, so web's typecheck reads the SDK's public types (.d.ts, skipLibCheck) instead of
// re-checking the SDK's sources under web's stricter lint flags. Vite still bundles the SDK from source.
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const web = join(dirname(fileURLToPath(import.meta.url)), '..')
const sdk = join(web, '..', 'packages', 'sdk')
const out = join(web, 'node_modules', '.veiled-sdk-types')
const modules = ['bytes', 'constants', 'notes', 'memo', 'ext', 'tree', 'spend', 'prover', 'prover-worker', 'wallet', 'api/types', 'api/client', 'api/index', 'program/index']

if (!existsSync(join(sdk, 'src', 'notes.ts'))) {
  console.error('[sdk-types] packages/sdk/src not found')
  process.exit(1)
}
const tsc = join(web, 'node_modules', 'typescript', 'bin', 'tsc')
execFileSync(
  process.execPath,
  [
    tsc,
    ...modules.map((m) => join(sdk, 'src', `${m}.ts`)),
    '--declaration', '--emitDeclarationOnly', '--skipLibCheck',
    '--target', 'ES2022', '--module', 'ESNext', '--moduleResolution', 'Bundler', '--strict',
    '--rootDir', join(sdk, 'src'), '--outDir', out,
    '--typeRoots', join(web, 'node_modules', '@types'), '--types', 'node,snarkjs',
  ],
  { stdio: 'inherit', cwd: web },
)
console.log(`[sdk-types] ${modules.length} modules -> node_modules/.veiled-sdk-types`)
