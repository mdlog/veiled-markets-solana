// What this browser remembers about the header's notifications, per wallet: which items were read, and when each was
// first seen (the time an item shows when its data has none, and how a new item is told from one already shown).
//
// Kept in localStorage under a hash of the wallet's address (never the address), and each item id is stored hashed
// with that key, so the storage does not list the markets a wallet holds. Without a wallet (public items only) the
// key is a fixed guest key. The watchlist is read here too: it is the dashboard's, kept under 'veiled_bookmarks'.
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils';

const PREFIX = 'veiled_notifications_';
/** The key without a wallet. */
export const GUEST_KEY = `${PREFIX}guest`;
/** The watchlist the market page and the dashboard keep (an array of market ids). */
export const BOOKMARKS_KEY = 'veiled_bookmarks';
/** At most this many items are remembered (the newest seen); older ones are forgotten. */
export const MAX_REMEMBERED = 400;

type Storage = Pick<globalThis.Storage, 'getItem' | 'setItem'>;

const hex = (s: string) => bytesToHex(sha256(utf8ToBytes(s)));

/** The storage key of a wallet: a hash of its address, or the guest key without one. */
export function storageKey(address: string | null | undefined): string {
  return address ? `${PREFIX}${hex(`veiled-notifications:${address}`).slice(0, 24)}` : GUEST_KEY;
}

/** An item id as stored under `key`. */
export function storedId(key: string, id: string): string {
  return hex(`${key}|${id}`).slice(0, 24);
}

export interface ReadState {
  /** Stored ids of the items read. */
  read: ReadonlySet<string>;
  /** Stored id → when this browser first listed it (ms). */
  seen: ReadonlyMap<string, number>;
}

export const EMPTY_STATE: ReadState = { read: new Set(), seen: new Map() };

/** The state kept under `key` (empty when there is none or it is unreadable). */
export function loadReadState(storage: Storage | null | undefined, key: string): ReadState {
  try {
    const raw = JSON.parse(storage?.getItem(key) ?? 'null') as { read?: unknown; seen?: unknown } | null;
    if (!raw || typeof raw !== 'object') return EMPTY_STATE;
    const read = Array.isArray(raw.read) ? raw.read.filter((x): x is string => typeof x === 'string') : [];
    const seen = raw.seen && typeof raw.seen === 'object' ? Object.entries(raw.seen as Record<string, unknown>).filter((e): e is [string, number] => typeof e[1] === 'number') : [];
    return { read: new Set(read), seen: new Map(seen) };
  } catch {
    return EMPTY_STATE;
  }
}

/** Writes `s` under `key`, keeping the newest MAX_REMEMBERED seen items (and only the read marks among them). */
export function saveReadState(storage: Storage | null | undefined, key: string, s: ReadState): void {
  const seen = [...s.seen.entries()].sort((a, b) => b[1] - a[1]).slice(0, MAX_REMEMBERED);
  const kept = new Set(seen.map(([id]) => id));
  const read = [...s.read].filter((id) => kept.has(id));
  try {
    storage?.setItem(key, JSON.stringify({ v: 1, read, seen: Object.fromEntries(seen) }));
  } catch {
    // Storage full or blocked: the state lives for this page only.
  }
}

/** `s` with `ids` (stored ids) marked read. */
export function withRead(s: ReadState, ids: readonly string[]): ReadState {
  if (ids.every((id) => s.read.has(id))) return s;
  return { read: new Set([...s.read, ...ids]), seen: s.seen };
}

/** `s` with `ids` (stored ids) seen at `atMs` unless seen before, and the ids that were new. */
export function withSeen(s: ReadState, ids: readonly string[], atMs: number): { state: ReadState; fresh: string[] } {
  const fresh = ids.filter((id) => !s.seen.has(id));
  if (!fresh.length) return { state: s, fresh };
  const seen = new Map(s.seen);
  for (const id of fresh) seen.set(id, atMs);
  return { state: { read: s.read, seen }, fresh };
}

/** How many of `ids` (stored ids) are not read. */
export function unreadOf(s: ReadState, ids: readonly string[]): number {
  return ids.filter((id) => !s.read.has(id)).length;
}

/** The watchlist's market ids (empty when there is none or it is unreadable). */
export function readWatchlist(storage: Storage | null | undefined): string[] {
  try {
    const list = JSON.parse(storage?.getItem(BOOKMARKS_KEY) ?? '[]') as unknown;
    return Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}
