/// <reference types="vitest/config" />
import { defineConfig, loadEnv, searchForWorkspaceRoot, type UserConfig } from 'vite'
import { realpathSync } from 'fs'
import { resolve } from 'path'
import react from '@vitejs/plugin-react'
import { secretEnvError, secretLikeViteEnv } from './src/lib/build-env-guard'

// @veiled/sdk (packages/sdk) is bundled from source, as web/vite.config.ts does: its runtime dependencies are installed
// in app/ and deduped, so the build does not depend on the SDK's gitignored dist/. The typecheck reads the SDK's
// declarations from node_modules/.veiled-sdk-types (scripts/sdk-types.mjs).
const sdk = resolve(__dirname, '../packages/sdk/src')

// node_modules may be a symlink to a build cache on another disk; let the dev server read from there.
const nodeModules = (() => {
  try {
    return realpathSync(resolve(__dirname, 'node_modules'))
  } catch {
    return resolve(__dirname, 'node_modules')
  }
})()

const config: UserConfig = {
  plugins: [react()],
  resolve: {
    alias: [
      { find: /^@veiled\/sdk\/(.*)$/, replacement: `${sdk}/$1.ts` },
      // poseidon-lite's root index ships all 16 arities; the SDK uses 1, 2 and 5 (src/lib/solana/poseidon-lite.ts).
      { find: /^poseidon-lite$/, replacement: resolve(__dirname, 'src/lib/solana/poseidon-lite.ts') },
      { find: '@', replacement: resolve(__dirname, 'src') },
      // lib/solana/boot.ts imports 'buffer': use the npm polyfill instead of Vite's empty browser stub.
      { find: /^buffer$/, replacement: 'buffer/' },
    ],
    dedupe: [
      'react',
      'react-dom',
      'snarkjs',
      'poseidon-lite',
      '@noble/curves',
      '@noble/hashes',
      '@noble/ciphers',
      '@pm-amm/sdk',
      '@solana/web3.js',
    ],
  },
  preview: {
    port: 8810,
    host: true,
    proxy: { '/v1': 'http://127.0.0.1:18790' },
  },
  worker: {
    format: 'es',
  },
  // Pre-bundle the packages the app only imports lazily (the prover worker). Otherwise the dev server discovers
  // them mid-session and reloads the page, which aborts a trade that is being proven.
  optimizeDeps: {
    include: ['snarkjs', 'poseidon-lite/poseidon1', 'poseidon-lite/poseidon2', 'poseidon-lite/poseidon5'],
  },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 900,
    rollupOptions: {
      output: {
        format: 'es',
      },
    },
  },
  server: {
    port: 3100,
    host: true,
    proxy: { '/v1': 'http://127.0.0.1:18790' },
    fs: {
      allow: [searchForWorkspaceRoot(process.cwd()), nodeModules, sdk],
    },
  },
  test: {
    // Unit tests live next to the code; tests/e2e is Playwright's (npx playwright test).
    include: ['src/**/*.test.{ts,tsx}'],
    environment: 'node',
    css: false,
  },
}

export default defineConfig(({ command, mode }) => {
  // Every VITE_* variable ends up in the public bundle. A build refuses one named like a credential
  // (src/lib/build-env-guard.ts); the dev server, which only this machine reads, does not check.
  if (command === 'build') {
    const secrets = secretLikeViteEnv(loadEnv(mode, __dirname, 'VITE_'))
    if (secrets.length) throw new Error(secretEnvError(secrets))
  }
  return config
})
