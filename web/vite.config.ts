/// <reference types="vitest/config" />
import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'node:url'
import { realpathSync } from 'node:fs'

const src = fileURLToPath(new URL('./src', import.meta.url))
// @veiled/sdk (packages/sdk, workstream A) is consumed from source; its runtime deps are installed in web and deduped.
const sdk = fileURLToPath(new URL('../packages/sdk/src', import.meta.url))
// node_modules is a symlink to the external build cache; let the dev server read through it.
const modules = realpathSync(fileURLToPath(new URL('./node_modules', import.meta.url)))

/**
 * Preload the latin faces the first paint uses, so text is set in the brand fonts from the start and does not shift
 * when they arrive (CLS). The files are hashed by the build, so the tags are written after bundling.
 */
function preloadFonts(): Plugin {
  const wanted = [/instrument-serif-latin-400-(normal|italic)-.*\.woff2$/, /instrument-sans-latin-wght-normal-.*\.woff2$/, /jetbrains-mono-latin-wght-normal-.*\.woff2$/]
  return {
    name: 'veiled-preload-fonts',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler(_html, ctx) {
        const files = Object.keys(ctx.bundle ?? {}).filter((f) => wanted.some((w) => w.test(f)))
        return files.map((f) => ({
          tag: 'link',
          attrs: { rel: 'preload', as: 'font', type: 'font/woff2', href: `/${f}`, crossorigin: '' },
          injectTo: 'head' as const,
        }))
      },
    },
  }
}

export default defineConfig({
  plugins: [react(), preloadFonts()],
  resolve: {
    alias: [
      { find: /^@veiled\/sdk\/(.*)$/, replacement: `${sdk}/$1.ts` },
      { find: /^@sdk\/(.*)$/, replacement: `${sdk}/$1` },
      { find: /^poseidon-lite$/, replacement: `${src}/lib/poseidon-lite.ts` },
      { find: '@', replacement: src },
    ],
    dedupe: ['snarkjs', 'poseidon-lite', '@noble/curves', '@noble/hashes', '@noble/ciphers', '@pm-amm/sdk'],
  },
  server: { port: 5173, fs: { allow: ['.', modules, sdk] } },
  preview: { port: 4173 },
  worker: { format: 'es' },
  // Pre-bundle what only the prover worker imports, so the dev server does not reload mid-proof.
  optimizeDeps: { include: ['snarkjs', 'poseidon-lite/poseidon1', 'poseidon-lite/poseidon2', 'poseidon-lite/poseidon5'] },
  build: {
    target: 'es2022',
    sourcemap: true,
    chunkSizeWarningLimit: 900,
  },
  test: {
    include: ['tests/unit/**/*.test.{ts,tsx}'],
    environment: 'node',
    setupFiles: ['tests/unit/setup.ts'],
    css: false,
  },
})
