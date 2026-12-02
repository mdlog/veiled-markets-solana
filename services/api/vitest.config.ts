import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// packages/sdk sources are imported by relative path; their bare imports must resolve to this service's
// node_modules (one copy of @solana/web3.js), whether or not packages/sdk has its own node_modules yet.
const nm = (p: string) => fileURLToPath(new URL(`./node_modules/${p}`, import.meta.url));

export default defineConfig({
  resolve: {
    alias: [
      { find: /^@solana\/web3\.js$/, replacement: nm('@solana/web3.js/lib/index.cjs.js') },
      { find: /^@pm-amm\/sdk\/math$/, replacement: nm('@pm-amm/sdk/dist/math.js') },
    ],
    dedupe: ['@solana/web3.js'],
  },
  test: {
    include: ['test/**/*.test.ts'],
    environment: 'node',
    testTimeout: 20_000,
    hookTimeout: 30_000,
    pool: 'forks',
    server: { deps: { inline: [/packages\/sdk/] } },
  },
});
