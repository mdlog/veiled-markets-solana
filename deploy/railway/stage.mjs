#!/usr/bin/env node
// Stages the four Railway services of the devnet deployment (deploy/railway/README.md) as small build contexts, one
// folder each, for `railway up <folder> --path-as-root`: the built bundle, its lockfile, the entry point and a
// Dockerfile. Nothing secret goes in: keys and tokens reach the containers as Railway variables (secrets.sh).
//
//   node deploy/railway/stage.mjs [--out <dir>] [--web <built app dir>] [--seed <api.db>] [--only api,web]
//
// --out defaults to $RAILWAY_STAGE_DIR, else .railway-stage/ in this checkout (git-ignored). --web defaults to
// $WEB_RELEASE_DIR, else app/dist (`npm run build` in app/). When the web dir is a symlink into a folder of releases
// (releases/current -> releases/app-<sha>), the last 3 releases' assets are kept beside the new ones.
//
// --seed bakes a snapshot of the API's SQLite database (taken with VACUUM INTO, so a live WAL database is read
// consistently) into the api image; start.sh copies it onto the volume once per snapshot id. Use it for the cutover
// only: an api image without a seed leaves the volume alone.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = fileURLToPath(new URL('../..', import.meta.url));
const args = process.argv.slice(2);
const flag = (n, d) => {
  const i = args.indexOf(n);
  return i >= 0 && args[i + 1] ? args[i + 1] : d;
};
const OUT = resolve(flag('--out', process.env.RAILWAY_STAGE_DIR || join(REPO, '.railway-stage')));
const WEB = resolve(flag('--web', process.env.WEB_RELEASE_DIR || join(REPO, 'app/dist')));
const SEED = flag('--seed', '');
const ONLY = new Set(flag('--only', 'api,resolver,keeper,web').split(','));

const node22 = 'FROM node:22-slim\nWORKDIR /app\nENV NODE_ENV=production\n';

function service(name, extra = []) {
  const src = join(REPO, 'services', name);
  execFileSync('node', ['build.mjs'], { cwd: src, stdio: 'ignore' });
  const dir = join(OUT, name);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  cpSync(join(src, 'dist'), join(dir, 'dist'), { recursive: true });
  for (const f of ['package.json', 'package-lock.json']) copyFileSync(join(src, f), join(dir, f));
  copyFileSync(join(REPO, 'deploy/railway/start.sh'), join(dir, 'start.sh'));
  const lines = [
    node22,
    'COPY package.json package-lock.json ./',
    'RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force',
    'COPY dist ./dist',
    ...extra.map((e) => `COPY ${e} ./${e}`),
    'COPY start.sh /start.sh',
    `CMD ["sh", "/start.sh", "${name}"]`,
  ];
  writeFileSync(join(dir, 'Dockerfile'), `${lines.join('\n')}\n`);
  return dir;
}

const done = [];
if (ONLY.has('api')) {
  const extra = ['vk'];
  const dir = service('api', SEED ? ['vk', 'seed'] : extra);
  mkdirSync(join(dir, 'vk'), { recursive: true });
  copyFileSync(join(REPO, 'circuits/build/verification_key.json'), join(dir, 'vk/verification_key.json'));
  if (SEED) {
    mkdirSync(join(dir, 'seed'), { recursive: true });
    const snap = join(dir, 'seed/api.db');
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(SEED, { readOnly: true });
    db.exec(`VACUUM INTO '${snap.replace(/'/g, "''")}'`);
    db.close();
    chmodSync(snap, 0o600);
    const id = `${new Date().toISOString().replace(/[-:]/g, '').slice(0, 15)}-${createHash('sha256').update(readFileSync(snap)).digest('hex').slice(0, 8)}`;
    writeFileSync(join(dir, 'seed/id'), id);
    done.push(`api (seed ${id})`);
  } else done.push('api');
}
if (ONLY.has('resolver')) service('resolver') && done.push('resolver');
if (ONLY.has('keeper')) service('keeper') && done.push('keeper');
if (ONLY.has('web')) {
  if (!existsSync(join(WEB, 'index.html'))) throw new Error(`no built app at ${WEB}`);
  const dir = join(OUT, 'web');
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  cpSync(WEB, join(dir, 'dist'), { recursive: true, dereference: true });
  // A tab opened before this deploy still asks for its build's lazily loaded files: keep the last few releases' assets
  // (hashed names, so nothing collides) next to this one's, so an open tab keeps working until it reloads.
  const kept = keepOlderAssets(join(dir, 'dist', 'assets'), 3);
  if (kept) console.log(`web: kept ${kept} asset file(s) of earlier releases`);
  copyFileSync(join(REPO, 'scripts/deploy/serve-web.mjs'), join(dir, 'serve-web.mjs'));
  copyFileSync(join(REPO, 'deploy/railway/start.sh'), join(dir, 'start.sh'));
  writeFileSync(join(dir, 'Dockerfile'), `${[node22, 'COPY dist ./dist', 'COPY serve-web.mjs ./', 'COPY start.sh /start.sh', 'ENV WEB_DIST=/app/dist', 'CMD ["sh", "/start.sh", "web"]'].join('\n')}\n`);
  done.push('web');
}
console.log(`staged in ${OUT}: ${done.join(', ')}`);

/**
 * Copies the assets of the `n` newest releases beside WEB's (by mtime, not WEB's own) into `assets`, never overwriting.
 * Only when WEB is a symlink into a folder of releases: a plain build folder (app/dist) has no earlier releases beside it.
 */
function keepOlderAssets(assets, n) {
  const cur = realpathSync(WEB);
  if (cur === WEB) return 0;
  const root = dirname(cur);
  const older = readdirSync(root)
    .map((d) => join(root, d))
    .filter((d) => d !== cur && existsSync(join(d, 'index.html')) && existsSync(join(d, 'assets')))
    .sort((a, b) => statSync(join(b, 'index.html')).mtimeMs - statSync(join(a, 'index.html')).mtimeMs)
    .slice(0, n);
  let count = 0;
  for (const d of older) {
    for (const f of readdirSync(join(d, 'assets'))) {
      if (!/\.(js|css)$/.test(f) || existsSync(join(assets, f))) continue;
      copyFileSync(join(d, 'assets', f), join(assets, f));
      count++;
    }
  }
  return count;
}

