// The bytes of the files an evidence item attaches, kept in this browser until the API has stored the item's content
// (lib/solana/evidence.ts). The item's manifest (each file's name, type, size and sha256) stays with its content in
// localStorage; the bytes, up to 2 MiB an item, would not fit there (about 5 MB in all), so they wait in IndexedDB and
// are dropped once the API takes the content. Where IndexedDB is unavailable (some private windows, the unit tests) they
// are kept in this tab's memory only: a later visit then finds them gone, and the item reads "content not stored".

/** One attached file with its bytes, as the send reads it and the POST encodes it. */
export interface EvidenceFileBytes {
  name: string;
  type: string;
  data: Uint8Array;
}

const DB_NAME = 'veiled-evidence-files';
const STORE = 'files';
/** How long an IndexedDB request may take before this tab keeps the bytes in memory instead. */
const IDB_WAIT_MS = 3_000;

/** This tab's copy, keyed by the item's content hash: what a retry reads first, and all there is without IndexedDB. */
const memory = new Map<string, EvidenceFileBytes[]>();
let opening: Promise<IDBDatabase | null> | null = null;

const timeout = <T>(p: Promise<T>, ms: number): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('IndexedDB did not answer')), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      },
    );
  });

/** The database, or null where this browser has no IndexedDB or refuses to open it. */
function db(): Promise<IDBDatabase | null> {
  if (opening) return opening;
  opening = new Promise<IDBDatabase | null>((resolve) => {
    let factory: IDBFactory | undefined;
    try {
      factory = globalThis.indexedDB;
    } catch {
      factory = undefined;
    }
    if (!factory) return resolve(null);
    let req: IDBOpenDBRequest;
    try {
      req = factory.open(DB_NAME, 1);
    } catch {
      return resolve(null);
    }
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
    req.onblocked = () => resolve(null);
  });
  opening = timeout(opening, IDB_WAIT_MS).catch(() => null);
  return opening;
}

/** One request in its own transaction; resolves once the transaction commits. */
async function request<T>(mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const d = await db();
  if (!d) throw new Error('IndexedDB is unavailable');
  return timeout(
    new Promise<T>((resolve, reject) => {
      const tx = d.transaction(STORE, mode);
      const req = f(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(req.result);
      tx.onerror = () => reject(tx.error ?? new Error('IndexedDB failed'));
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB aborted'));
    }),
    IDB_WAIT_MS,
  );
}

/**
 * Keeps an item's file bytes until its content is stored: in IndexedDB ('saved', a later visit can send them again)
 * or, when that fails, in this tab's memory only ('memory').
 */
export async function keepEvidenceFiles(hash: string, marketId: string, files: EvidenceFileBytes[]): Promise<'saved' | 'memory'> {
  memory.set(hash, files);
  try {
    await request('readwrite', (s) => s.put({ marketId, files, at: Date.now() }, hash));
    return 'saved';
  } catch {
    return 'memory';
  }
}

/** The bytes kept for an item (by its content hash), or null when this browser no longer has them. */
export async function loadEvidenceFiles(hash: string): Promise<EvidenceFileBytes[] | null> {
  const here = memory.get(hash);
  if (here) return here;
  try {
    const v = (await request('readonly', (s) => s.get(hash))) as { files?: EvidenceFileBytes[] } | undefined;
    return Array.isArray(v?.files) ? v.files : null;
  } catch {
    return null;
  }
}

/** Forgets an item's bytes (its content is stored, so a retry will not need them). */
export async function dropEvidenceFiles(hash: string): Promise<void> {
  memory.delete(hash);
  try {
    await request('readwrite', (s) => s.delete(hash));
  } catch {
    // no IndexedDB: the memory copy was all there was
  }
}

/** Base64 of the bytes, as POST /v1/evidence/:marketId/content takes a file's `data`. */
export function bytesToBase64(b: Uint8Array): string {
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}

/** The bytes of a base64 string (the demo API decodes a posted file with it). */
export function base64ToBytes(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
