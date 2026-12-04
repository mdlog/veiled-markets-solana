// Every root-relative image the components name (src="/x.svg") must be a file in app/public: a missing one is not a
// build error, only a broken image on the live site (the SOL logo in the balance menu was one, 4 Dec 2026).
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SRC = fileURLToPath(new URL('..', import.meta.url));
const PUBLIC = fileURLToPath(new URL('../../public', import.meta.url));

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

describe('public assets', () => {
  it('every src="/…" image a component names is in app/public', () => {
    const missing: string[] = [];
    for (const file of sources(SRC)) {
      for (const m of readFileSync(file, 'utf8').matchAll(/src=["'](\/[^"'?#]+\.(?:svg|png|jpe?g|webp|gif))["']/g)) {
        if (!existsSync(join(PUBLIC, m[1]))) missing.push(`${file.slice(SRC.length)}: ${m[1]}`);
      }
    }
    expect(missing).toEqual([]);
  });
});
