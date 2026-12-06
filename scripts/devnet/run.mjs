#!/usr/bin/env node
// Runs a devnet script (bootstrap.mts, smoke.mts) with vite-node against the SDK sources, the way
// scripts/e2e/veiled-flow.mjs does (one copy of @solana/web3.js: packages/sdk/node_modules, linked here).
//
//   source scripts/devnet/env.sh && node scripts/devnet/run.mjs bootstrap
//   source scripts/devnet/env.sh && node scripts/devnet/run.mjs smoke
//   source scripts/devnet/env.sh && node scripts/devnet/run.mjs resolve short
import { spawnSync } from 'node:child_process';
import { existsSync, symlinkSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const name = process.argv[2];
if (!['bootstrap', 'smoke', 'resolve', 'demo-market', 'venue-init', 'venue-smoke', 'venue-admin', 'veiled-admin', 'turbo-feeds', 'upgrade-program', 'venue-demo-markets', 'parlay-smoke', 'venue-resolution', 'evidence-pots', 'evidence-agent', 'venue-vote', 'venue-lp', 'venue-standards', 'venue-launch'].includes(name ?? '')) throw new Error('usage: node scripts/devnet/run.mjs bootstrap|smoke|resolve [short|long|demo]|demo-market|venue-init|venue-smoke|venue-admin|veiled-admin|turbo-feeds [--check]|upgrade-program veiled|venue <so>|evidence-pots status|open <market id>|venue-standards status|backfill|venue-launch propose|pledge|withdraw|graduate|exit|status|demo');
const here = fileURLToPath(new URL('.', import.meta.url));
const sdkModules = new URL('../../packages/sdk/node_modules', import.meta.url);
if (!existsSync(sdkModules)) throw new Error('packages/sdk/node_modules is missing: npm ci in packages/sdk first');
if (!existsSync(`${here}node_modules`)) symlinkSync('../../packages/sdk/node_modules', `${here}node_modules`);
const r = spawnSync(fileURLToPath(new URL('.bin/vite-node', sdkModules.href + '/')), ['--root', here, `${here}${name}.mts`, ...process.argv.slice(3)], {
  stdio: 'inherit',
  env: process.env,
});
process.exit(r.status ?? 1);
