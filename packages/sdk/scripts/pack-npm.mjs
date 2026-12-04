#!/usr/bin/env node
// Packs the SDK for npm under its public name, without changing the name the repository's own code imports
// (`@veiled/sdk`, a workspace alias): it builds dist/, stages a public package.json, the npm README (NPM-README.md)
// and the repository's LICENSE, and runs `npm pack`. It publishes nothing.
//
//   node packages/sdk/scripts/pack-npm.mjs [--name @veiled-markets/solana] [--version 0.1.0] [--out <dir>]
//   npm publish <the printed .tgz> --access public          # by the package's owner, logged in to npm
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SDK = fileURLToPath(new URL('..', import.meta.url));
const REPO = join(SDK, '../..');
const args = process.argv.slice(2);
const flag = (n, d) => {
  const i = args.indexOf(n);
  return i >= 0 && args[i + 1] ? args[i + 1] : d;
};
const src = JSON.parse(readFileSync(join(SDK, 'package.json'), 'utf8'));
const name = flag('--name', '@veiled-markets/solana');
const version = flag('--version', src.version);
const out = flag('--out', join(SDK, 'dist-npm'));
const stage = join(out, 'stage');

// 1. A clean build of dist/ from src/.
rmSync(join(SDK, 'dist'), { recursive: true, force: true });
execFileSync(join(SDK, 'node_modules/.bin/tsc'), ['-p', 'tsconfig.build.json'], { cwd: SDK, stdio: 'inherit' });
if (!readFileSync(join(SDK, 'dist/agent/cli.js'), 'utf8').startsWith('#!/usr/bin/env node')) throw new Error('dist/agent/cli.js lost its shebang');

// 2. The staged package: dist, src (for the source maps), README, LICENSE and a public package.json.
rmSync(stage, { recursive: true, force: true });
mkdirSync(stage, { recursive: true });
cpSync(join(SDK, 'dist'), join(stage, 'dist'), { recursive: true });
cpSync(join(SDK, 'src'), join(stage, 'src'), { recursive: true });
cpSync(join(SDK, 'NPM-README.md'), join(stage, 'README.md'));
cpSync(join(REPO, 'LICENSE'), join(stage, 'LICENSE'));
chmodSync(join(stage, 'dist/agent/cli.js'), 0o755);
const exportsOut = Object.fromEntries(
  Object.entries(src.exports).map(([k, v]) => [k, typeof v === 'string' ? v : Object.fromEntries(Object.entries(v).filter(([c]) => c !== 'source'))]),
);
const pkg = {
  name,
  version,
  description: 'Veiled Markets on Solana: private prediction markets through a shielded note pool. Notes, Groth16 proving, wallet scan, program and API clients, and the veiled-agent command for evidence pots.',
  license: src.license,
  type: 'module',
  sideEffects: false,
  engines: src.engines,
  main: src.main,
  types: src.types,
  bin: src.bin,
  exports: exportsOut,
  files: ['dist', 'src', 'README.md', 'LICENSE'],
  dependencies: src.dependencies,
  keywords: ['solana', 'prediction-markets', 'zero-knowledge', 'groth16', 'privacy', 'ai-agents', 'evidence'],
  homepage: 'https://veiled.mdloglabs.org',
  repository: { type: 'git', url: 'git+https://github.com/mdlog/veiled-markets-solana.git', directory: 'packages/sdk' },
  publishConfig: { access: 'public' },
};
writeFileSync(join(stage, 'package.json'), `${JSON.stringify(pkg, null, 2)}\n`);

// 3. npm pack (no publish).
const file = execFileSync('npm', ['pack', '--pack-destination', out, '--silent'], { cwd: stage, encoding: 'utf8' }).trim().split('\n').pop();
const tgz = join(out, file);
if (!existsSync(tgz)) throw new Error(`npm pack wrote no ${tgz}`);
const bytes = readFileSync(tgz);
console.log(`${pkg.name}@${pkg.version}: ${tgz}`);
console.log(`  ${(bytes.length / 1024).toFixed(0)} KiB, sha256 ${createHash('sha256').update(bytes).digest('hex')}`);
console.log(`  publish (logged in to npm as an owner of the scope): npm publish ${tgz} --access public`);
