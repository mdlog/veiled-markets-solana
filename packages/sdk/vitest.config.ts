import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    environment: 'node',
    testTimeout: 60_000,
    hookTimeout: 60_000,
    // snarkjs proving spawns its own worker threads; one test file at a time keeps timings honest.
    fileParallelism: false,
  },
});
