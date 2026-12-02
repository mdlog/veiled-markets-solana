// Bundles the resolver service into dist/. Every npm package stays external, so at
// runtime all bare imports resolve from services/resolver/node_modules.
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));

await build({
  entryPoints: { server: here('./src/server.ts') },
  outdir: here('./dist'),
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  sourcemap: true,
  packages: 'external',
  tsconfigRaw: { compilerOptions: {} },
  logLevel: 'info',
});
