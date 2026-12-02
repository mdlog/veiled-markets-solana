// Bundles the service and the packages/sdk sources it imports into dist/. Every npm package stays external, so at
// runtime all bare imports (including those written in packages/sdk) resolve from services/api/node_modules: one copy
// of @solana/web3.js, whether or not packages/sdk has its own node_modules.
import { build, context } from 'esbuild';
import { fileURLToPath } from 'node:url';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const watch = process.argv.includes('--watch');

const options = {
  entryPoints: { server: here('./src/server.ts'), cli: here('./src/cli.ts') },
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
};

if (watch) {
  const ctx = await context(options);
  await ctx.watch();
} else {
  await build(options);
}
