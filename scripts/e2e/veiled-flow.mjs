#!/usr/bin/env node
// Runs the private flow (veiled-flow.mts) with vite-node against the SDK sources (packages/sdk/src), so the flow,
// A's wallet/prover and B's program client share one copy of @solana/web3.js (packages/sdk/node_modules, linked as
// scripts/e2e/node_modules the way solana/scripts/test-sdk.sh links solana/sdk-tests).
//
//   source scripts/e2e/env.sh && node scripts/e2e/veiled-flow.mjs     (after start-localnet, setup-market, run-service)
import { spawnSync } from 'node:child_process';
import { existsSync, symlinkSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
const sdkModules = new URL('../../packages/sdk/node_modules', import.meta.url);
if (!existsSync(sdkModules)) throw new Error('packages/sdk/node_modules is missing: npm ci in packages/sdk first');
if (!existsSync(`${here}node_modules`)) symlinkSync('../../packages/sdk/node_modules', `${here}node_modules`);

const r = spawnSync(fileURLToPath(new URL('.bin/vite-node', sdkModules.href + '/')), ['--root', here, `${here}veiled-flow.mts`], {
  stdio: 'inherit',
  env: process.env,
});
process.exit(r.status ?? 1);
