// Bundles the keeper, the packages/sdk sources it imports and the venue IDL (solana/idl/veiled_venue.json) into
// dist/. Every npm package stays external, so at runtime all bare imports (including those written in packages/sdk)
// resolve from services/keeper/node_modules: one copy of @solana/web3.js.
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));

await build({
  // main: the keeper (Railway). pot-opener: the evidence pot opener, run where the venue admin key lives.
  entryPoints: { main: here('./src/main.ts'), 'pot-opener': here('./src/pot-opener-main.ts') },
  outdir: here('./dist'),
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  sourcemap: true,
  packages: 'external',
  // tsconfig.json `paths` exist for the type checker only; applied here they would turn bare imports into file
  // paths and bundle @solana/web3.js (CJS) into ESM output.
  tsconfigRaw: { compilerOptions: {} },
  logLevel: 'info',
});
