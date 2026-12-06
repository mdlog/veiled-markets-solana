// What this browser keeps for the header's notifications: read marks and first-seen times per wallet, under a hash of
// the address, with each item id hashed too, so localStorage names neither the wallet nor the markets it holds.
import { describe, expect, it } from 'vitest';
import {
  BOOKMARKS_KEY, EMPTY_STATE, GUEST_KEY, loadReadState, MAX_REMEMBERED, readWatchlist, saveReadState, storageKey, storedId, unreadOf,
  withRead, withSeen,
} from './notifications-store';

const ADDRESS = 'Fb5wScKZAejJq25W6miCmfwg1cfhgnRyrtBYiw5s97bW';
const OTHER = '2pwebnmi3JPNqNMwuwCe9g5LGx7P2Cb8622eWc7y5bCm';

/** localStorage in memory. */
const memory = () => {
  const m = new Map<string, string>();
  return { m, getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
};

describe('storage keys', () => {
  it('a wallet is kept under a hash of its address, never the address; no wallet is the guest key', () => {
    const key = storageKey(ADDRESS);
    expect(key).toMatch(/^veiled_notifications_[0-9a-f]{24}$/);
    expect(key).not.toContain(ADDRESS);
    expect(key).not.toContain(ADDRESS.slice(-8));
    expect(storageKey(ADDRESS)).toBe(key);
    expect(storageKey(OTHER)).not.toBe(key);
    expect(storageKey(null)).toBe(GUEST_KEY);
    expect(storageKey('')).toBe(GUEST_KEY);
  });

  it('item ids are stored hashed with the wallet key: the same item under two wallets is two ids', () => {
    const key = storageKey(ADDRESS);
    const id = storedId(key, 'claim:venue:4009151831334233383:1');
    expect(id).toMatch(/^[0-9a-f]{24}$/);
    expect(storedId(key, 'claim:venue:4009151831334233383:1')).toBe(id);
    expect(storedId(storageKey(OTHER), 'claim:venue:4009151831334233383:1')).not.toBe(id);
  });
});

describe('read and unread', () => {
  const ids = ['a', 'b', 'c'];

  it('new items are unread; marking one or all reads them', () => {
    let s = withSeen(EMPTY_STATE, ids, 1_000).state;
    expect(unreadOf(s, ids)).toBe(3);
    s = withRead(s, ['b']);
    expect(unreadOf(s, ids)).toBe(2);
    s = withRead(s, ids);
    expect(unreadOf(s, ids)).toBe(0);
    // Marking what is already read changes nothing.
    expect(withRead(s, ['a'])).toBe(s);
  });

  it('an item is new once: its first-seen time stays, and a later item is the only fresh one', () => {
    const first = withSeen(EMPTY_STATE, ['a', 'b'], 1_000);
    expect(first.fresh).toEqual(['a', 'b']);
    const again = withSeen(first.state, ['a', 'b', 'c'], 5_000);
    expect(again.fresh).toEqual(['c']);
    expect(again.state.seen.get('a')).toBe(1_000);
    expect(again.state.seen.get('c')).toBe(5_000);
    // A read mark outlives the item leaving the list and coming back.
    const read = withRead(again.state, ['a']);
    expect(unreadOf(read, ['a'])).toBe(0);
  });

  it('kept per wallet in storage: what one wallet read is unread for another', () => {
    const store = memory();
    const mine = storageKey(ADDRESS);
    const theirs = storageKey(OTHER);
    const item = 'watch-resolved:4009151831334233383';
    saveReadState(store, mine, withRead(withSeen(EMPTY_STATE, [storedId(mine, item)], 1_000).state, [storedId(mine, item)]));
    expect(unreadOf(loadReadState(store, mine), [storedId(mine, item)])).toBe(0);
    expect(unreadOf(loadReadState(store, theirs), [storedId(theirs, item)])).toBe(1);
    // The stored text names neither the wallet nor the item.
    const raw = [...store.m.entries()].join('\n');
    expect(raw).not.toContain(ADDRESS);
    expect(raw).not.toContain('watch-resolved');
    expect(raw).not.toContain('4009151831334233383');
  });

  it('remembers the newest items only, with their read marks', () => {
    const store = memory();
    const key = storageKey(ADDRESS);
    const many = Array.from({ length: MAX_REMEMBERED + 10 }, (_, i) => `id${i}`);
    let s = EMPTY_STATE;
    for (const [i, id] of many.entries()) s = withSeen(s, [id], i).state;
    s = withRead(s, ['id0', `id${MAX_REMEMBERED + 9}`]);
    saveReadState(store, key, s);
    const back = loadReadState(store, key);
    expect(back.seen.size).toBe(MAX_REMEMBERED);
    expect(back.seen.has('id0')).toBe(false);
    expect([...back.read]).toEqual([`id${MAX_REMEMBERED + 9}`]);
  });

  it('unreadable storage is an empty state, and a full one does not throw', () => {
    const store = memory();
    store.m.set(GUEST_KEY, '{not json');
    expect(loadReadState(store, GUEST_KEY)).toEqual(EMPTY_STATE);
    store.m.set(GUEST_KEY, JSON.stringify({ read: [1, 'x'], seen: { y: 'z', w: 3 } }));
    const s = loadReadState(store, GUEST_KEY);
    expect([...s.read]).toEqual(['x']);
    expect([...s.seen]).toEqual([['w', 3]]);
    expect(loadReadState(null, GUEST_KEY)).toEqual(EMPTY_STATE);
    const full = { getItem: () => null, setItem: () => { throw new Error('QuotaExceededError') } };
    expect(() => saveReadState(full, GUEST_KEY, s)).not.toThrow();
  });
});

describe('readWatchlist', () => {
  it("reads the dashboard's bookmarks, ignoring anything else", () => {
    const store = memory();
    expect(readWatchlist(store)).toEqual([]);
    store.m.set(BOOKMARKS_KEY, JSON.stringify(['21', 22, '23']));
    expect(readWatchlist(store)).toEqual(['21', '23']);
    store.m.set(BOOKMARKS_KEY, '{"a":1}');
    expect(readWatchlist(store)).toEqual([]);
    store.m.set(BOOKMARKS_KEY, 'nope');
    expect(readWatchlist(store)).toEqual([]);
  });
});
