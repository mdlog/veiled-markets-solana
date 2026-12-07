// Where an evidence item's file bytes wait until the API has stored its content (lib/solana/evidence-files.ts): in
// IndexedDB, so a later visit can still send them, and in this tab's memory when IndexedDB is unavailable. IndexedDB is
// replaced here by a small in-memory stand-in with its request and transaction events; a "new tab" is a fresh import of
// the module (its memory copy empty) over the same databases.
import { afterEach, describe, expect, it, vi } from 'vitest';

type Handler = (() => void) | null;
interface FakeRequest { result?: unknown; onsuccess?: Handler; onerror?: Handler; onupgradeneeded?: Handler; onblocked?: Handler }

/** Databases by name: their object stores, each a map of key to a structured clone of the value. */
const databases = new Map<string, Map<string, Map<string, unknown>>>();
const later = (f: () => void) => setTimeout(f, 0);

function fakeIndexedDb(): IDBFactory {
  return {
    open(name: string) {
      const req: FakeRequest = {};
      later(() => {
        const fresh = !databases.has(name);
        if (fresh) databases.set(name, new Map());
        const stores = databases.get(name)!;
        req.result = {
          objectStoreNames: { contains: (n: string) => stores.has(n) },
          createObjectStore: (n: string) => stores.set(n, new Map()),
          transaction: (storeName: string) => {
            const tx: { oncomplete?: Handler; onerror?: Handler; onabort?: Handler; error: null; objectStore: () => unknown } = { error: null, objectStore: () => store };
            const data = stores.get(storeName)!;
            const op = (f: () => unknown) => {
              const r: FakeRequest = {};
              later(() => {
                r.result = f();
                later(() => tx.oncomplete?.());
              });
              return r;
            };
            const store = {
              put: (v: unknown, k: string) => op(() => (data.set(k, structuredClone(v)), k)),
              get: (k: string) => op(() => structuredClone(data.get(k))),
              delete: (k: string) => op(() => void data.delete(k)),
            };
            return tx;
          },
        };
        if (fresh) req.onupgradeneeded?.();
        req.onsuccess?.();
      });
      return req;
    },
  } as unknown as IDBFactory;
}

/** The module as a new tab loads it: no memory copy, a new connection. */
const freshTab = async () => {
  vi.resetModules();
  return import('./evidence-files');
};

const HASH = 'ab'.repeat(32);
const FILES = [
  { name: 'sol.csv', type: 'text/csv', data: new TextEncoder().encode('date,close\n2026-12-06,61.15\n') },
  { name: 'scan.pdf', type: 'application/pdf', data: new TextEncoder().encode('%PDF-1.7\n') },
];

afterEach(() => {
  vi.unstubAllGlobals();
  databases.clear();
});

describe('the bytes of an item’s files until its content is stored', () => {
  it('saves them in IndexedDB, where a later visit finds them, and drops them once stored', async () => {
    vi.stubGlobal('indexedDB', fakeIndexedDb());
    const first = await freshTab();
    expect(await first.keepEvidenceFiles(HASH, '42', FILES)).toBe('saved');
    // The record holds the bytes as bytes (no base64), by the item's content hash.
    const kept = databases.get('veiled-evidence-files')!.get('files')!.get(HASH) as { marketId: string; files: typeof FILES };
    expect(kept.marketId).toBe('42');
    expect(kept.files[1]!.data).toBeInstanceOf(Uint8Array);

    const later = await freshTab();
    expect(await later.loadEvidenceFiles(HASH)).toEqual(FILES);
    await later.dropEvidenceFiles(HASH);
    expect(await later.loadEvidenceFiles(HASH)).toBeNull();
    expect(await (await freshTab()).loadEvidenceFiles(HASH)).toBeNull();
  });

  it('keeps them in this tab’s memory when IndexedDB is unavailable, and a new tab finds none', async () => {
    vi.stubGlobal('indexedDB', undefined);
    const tab = await freshTab();
    expect(await tab.keepEvidenceFiles(HASH, '42', FILES)).toBe('memory');
    expect(await tab.loadEvidenceFiles(HASH)).toEqual(FILES);
    expect(await (await freshTab()).loadEvidenceFiles(HASH)).toBeNull();
    await tab.dropEvidenceFiles(HASH);
    expect(await tab.loadEvidenceFiles(HASH)).toBeNull();
  });

  it('falls back to memory when IndexedDB refuses to open', async () => {
    vi.stubGlobal('indexedDB', { open: () => { throw new Error('SecurityError'); } });
    const tab = await freshTab();
    expect(await tab.keepEvidenceFiles(HASH, '42', FILES)).toBe('memory');
    expect(await tab.loadEvidenceFiles(HASH)).toEqual(FILES);
  });

  it('encodes base64 as the content route decodes it', async () => {
    const { base64ToBytes, bytesToBase64 } = await freshTab();
    const big = new Uint8Array(100_000).map((_, i) => (i * 31) & 0xff);
    expect(bytesToBase64(big)).toBe(Buffer.from(big).toString('base64'));
    expect(base64ToBytes(bytesToBase64(big))).toEqual(big);
    expect(bytesToBase64(new Uint8Array(0))).toBe('');
  });
});
