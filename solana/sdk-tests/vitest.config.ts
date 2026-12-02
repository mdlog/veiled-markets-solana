import { defineConfig } from 'vitest/config';

// Tests of packages/sdk/src/program (workstream B). They live here, next to the program, and resolve packages through
// a node_modules symlink to packages/sdk/node_modules (created by solana/scripts/test-sdk.sh).
export default defineConfig({
  test: {
    include: ['*.test.ts'],
    environment: 'node',
    testTimeout: 60_000,
  },
});
