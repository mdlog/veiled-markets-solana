// The spend_v2 prover files an agent needs to prove a private action in Node: fetched once from the Veiled site
// (`<site>/zk/…`, the same files the web app proves with), checked against the ceremony's sha256 below, and cached.
// A file whose hash differs is refused, not cached.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** The ceremony's spend_v2 files (app/public/zk/MANIFEST.json). */
export const SPEND_ARTIFACTS = {
  wasm: { file: 'spend_v2.wasm', sha256: '4d7a4c140f72193ba40a273783c5e73d5a6eb7fdb13237b6dfcee043383c6ddd', bytes: 2_806_975 },
  zkey: { file: 'spend_v2_final.zkey', sha256: '67002d7712ab63d2893d84e851219ec9ef41bf43e0072aed82e242c40fc6acbe', bytes: 8_699_825 },
} as const;

export interface ProverFiles {
  wasmUrl: string;
  zkeyUrl: string;
}

const sha256 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

/**
 * The local paths of the prover files, fetching each from `${site}/zk/` the first time (or when the cached copy does
 * not match its hash). Throws on a download whose hash differs.
 */
export async function loadProverFiles(
  site: string,
  dir: string,
  opts: { fetch?: typeof fetch; log?: (line: string) => void } = {},
): Promise<ProverFiles> {
  const get = opts.fetch ?? fetch;
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const paths: string[] = [];
  for (const a of [SPEND_ARTIFACTS.wasm, SPEND_ARTIFACTS.zkey]) {
    const path = join(dir, a.file);
    paths.push(path);
    if (existsSync(path) && sha256(readFileSync(path)) === a.sha256) continue;
    const url = `${site.replace(/\/$/, '')}/zk/${a.file}`;
    opts.log?.(`fetching ${url} (${(a.bytes / 1e6).toFixed(1)} MB, once)`);
    const r = await get(url);
    if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
    const body = new Uint8Array(await r.arrayBuffer());
    const got = sha256(body);
    if (got !== a.sha256) throw new Error(`${url} has sha256 ${got}, not the ceremony's ${a.sha256}: refused`);
    writeFileSync(`${path}.part`, body, { mode: 0o600 });
    renameSync(`${path}.part`, path);
  }
  return { wasmUrl: paths[0]!, zkeyUrl: paths[1]! };
}
