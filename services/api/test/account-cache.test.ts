// AccountCache (wave 4): batching (at most 100 keys per getMultipleAccounts call, one request's keys in one call),
// the short-lived display cache, coalescing of concurrent reads, fresh reads that never use the cache or a read in
// flight, invalidation, errors and the bound on entries. A fake reader records every call; a gate holds calls in
// flight when a test needs one there.
import { PublicKey } from '@solana/web3.js';
import { describe, expect, it } from 'vitest';
import { AccountCache, type AccountReader } from '../src/chain/account-cache.js';

const OWNER = new PublicKey(Buffer.alloc(32, 200));
const key = (i: number) => new PublicKey(Buffer.concat([Buffer.alloc(28, 9), Buffer.from(Uint32Array.of(i + 1).buffer)]));

interface Fake {
  reader: AccountReader;
  calls: string[][];
  /** What the next call answers per key (missing = no account). */
  data: Map<string, number>;
  slot: number;
  /** When set, calls wait for it. */
  gate: Promise<void> | null;
  fail: Error | null;
}

function fake(): Fake {
  const f: Fake = { reader: null as unknown as AccountReader, calls: [], data: new Map(), slot: 100, gate: null, fail: null };
  f.reader = {
    getMultipleAccountsInfoAndContext: (async (keys: PublicKey[]) => {
      if (keys.length > 100) throw new Error(`more than 100 keys in one call (${keys.length})`);
      f.calls.push(keys.map((k) => k.toBase58()));
      const slot = f.slot++;
      const values = keys.map((k) => {
        const v = f.data.get(k.toBase58());
        return v === undefined ? null : { owner: OWNER, data: Buffer.from([v]), lamports: 1, executable: false, rentEpoch: 0 };
      });
      const gate = f.gate;
      const fail = f.fail;
      if (gate) await gate;
      if (fail) throw fail;
      return { context: { slot }, value: values };
    }) as unknown as AccountReader['getMultipleAccountsInfoAndContext'],
  };
  return f;
}

const byte = (r: { infos: ({ data: Buffer } | null)[] }) => r.infos.map((i) => (i ? i.data[0]! : null));

function deferred() {
  let open!: () => void;
  const p = new Promise<void>((r) => {
    open = r;
  });
  return { p, open };
}

/** Lets the batch window (setTimeout 0) go out. */
const tick = () => new Promise((r) => setTimeout(r, 5));

describe('AccountCache: batching', () => {
  it('sends the reads asked for together in one call', async () => {
    const f = fake();
    for (let i = 0; i < 5; i++) f.data.set(key(i).toBase58(), i);
    const c = new AccountCache(f.reader, { ttlMs: 1_000, batchMs: 0 });
    const rs = await Promise.all([c.view([key(0), key(1)]), c.fresh([key(2)]), c.view([key(3), key(4), key(9)])]);
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0]).toHaveLength(6);
    expect(rs.map(byte)).toEqual([[0, 1], [2], [3, 4, null]]);
    expect(rs.every((r) => r.slot === 100)).toBe(true);
  });

  it('splits more than 100 keys of one request into calls of at most 100, in order, at the lowest slot', async () => {
    const f = fake();
    const keys = Array.from({ length: 250 }, (_, i) => key(i));
    keys.forEach((k, i) => f.data.set(k.toBase58(), i % 256));
    const c = new AccountCache(f.reader, { ttlMs: 1_000, batchMs: 0 });
    const r = await c.view(keys);
    expect(f.calls.map((x) => x.length)).toEqual([100, 100, 50]);
    expect(byte(r)).toEqual(keys.map((_, i) => i % 256));
    expect(r.slot).toBe(100);
  });

  it('keeps each request whole in one call (one slot) when it fits, packing requests up to 100 keys', async () => {
    const f = fake();
    const reqs = [0, 1, 2].map((j) => Array.from({ length: 60 }, (_, i) => key(j * 60 + i)));
    const c = new AccountCache(f.reader, { ttlMs: 1_000, batchMs: 0 });
    const rs = await Promise.all(reqs.map((r) => c.fresh(r)));
    expect(f.calls.map((x) => x.length)).toEqual([60, 60, 60]);
    reqs.forEach((r, j) => {
      const call = f.calls.find((x) => x.includes(r[0]!.toBase58()))!;
      expect(r.every((k) => call.includes(k.toBase58()))).toBe(true);
      expect(rs[j]!.slot).toBe(100 + f.calls.indexOf(call));
    });
    // Two of 40 fit one call.
    f.calls.length = 0;
    await Promise.all([c.fresh(reqs[0]!.slice(0, 40)), c.fresh(reqs[1]!.slice(0, 40))]);
    expect(f.calls.map((x) => x.length)).toEqual([80]);
  });

  it('asks for a key repeated in one request once and fills every position', async () => {
    const f = fake();
    f.data.set(key(1).toBase58(), 7);
    const c = new AccountCache(f.reader, { ttlMs: 0, batchMs: 0 });
    const r = await c.fresh([key(1), key(2), key(1)]);
    expect(f.calls).toEqual([[key(1).toBase58(), key(2).toBase58()]]);
    expect(byte(r)).toEqual([7, null, 7]);
    expect(await c.fresh([])).toEqual({ slot: 0, infos: [] });
    expect(f.calls).toHaveLength(1);
  });
});

describe('AccountCache: the display cache and coalescing', () => {
  it('serves a view from the cache while it is younger than the TTL, then reads again', async () => {
    const f = fake();
    f.data.set(key(1).toBase58(), 1);
    let now = 1_000_000;
    const c = new AccountCache(f.reader, { ttlMs: 3_000, batchMs: 0, now: () => now });
    expect(byte(await c.view([key(1)]))).toEqual([1]);
    f.data.set(key(1).toBase58(), 2);
    now += 2_999;
    expect(byte(await c.view([key(1)]))).toEqual([1]);
    expect(f.calls).toHaveLength(1);
    expect(c.stats.hits).toBe(1);
    // A shorter maxAge for one read.
    expect(byte(await c.view([key(1)], 1_000))).toEqual([2]);
    now += 3_000;
    expect(byte(await c.view([key(1)]))).toEqual([2]);
    expect(f.calls).toHaveLength(3);
  });

  it('caches a missing account too (null), and stores what fresh and put read', async () => {
    const f = fake();
    const c = new AccountCache(f.reader, { ttlMs: 60_000, batchMs: 0 });
    expect(byte(await c.view([key(5)]))).toEqual([null]);
    expect(byte(await c.view([key(5)]))).toEqual([null]);
    f.data.set(key(6).toBase58(), 6);
    await c.fresh([key(6)]);
    expect(byte(await c.view([key(6)]))).toEqual([6]);
    c.put(key(7), { owner: OWNER, data: Buffer.from([77]), lamports: 1 }, 5);
    expect(await c.view([key(7)])).toMatchObject({ slot: 5 });
    expect(f.calls).toHaveLength(2);
  });

  it('joins a view to a read of the same key already in flight', async () => {
    const f = fake();
    f.data.set(key(1).toBase58(), 1);
    const c = new AccountCache(f.reader, { ttlMs: 0, batchMs: 0 });
    const g = deferred();
    f.gate = g.p;
    const a = c.view([key(1)]);
    await tick();
    expect(f.calls).toHaveLength(1);
    const b = c.view([key(1)]);
    await tick();
    expect(f.calls).toHaveLength(1);
    g.open();
    expect((await Promise.all([a, b])).map(byte)).toEqual([[1], [1]]);
    expect(c.stats.joined).toBe(1);
  });

  it('never serves a fresh read from the cache or from a read already in flight', async () => {
    const f = fake();
    f.data.set(key(1).toBase58(), 1);
    const c = new AccountCache(f.reader, { ttlMs: 60_000, batchMs: 0 });
    const g = deferred();
    f.gate = g.p;
    const a = c.view([key(1)]);
    await tick();
    f.gate = null;
    f.data.set(key(1).toBase58(), 2);
    // The view above is still in flight: a fresh read makes its own call and sees the new value.
    expect(byte(await c.fresh([key(1)]))).toEqual([2]);
    expect(f.calls).toHaveLength(2);
    g.open();
    expect(byte(await a)).toEqual([1]);
    // Cached now (the newer read wins): fresh still reads.
    f.data.set(key(1).toBase58(), 3);
    expect(byte(await c.fresh([key(1)]))).toEqual([3]);
    expect(f.calls).toHaveLength(3);
    expect(byte(await c.view([key(1)]))).toEqual([3]);
    expect(f.calls).toHaveLength(3);
  });

  it('does not let an older read replace a newer one', async () => {
    const f = fake();
    let now = 1_000;
    const c = new AccountCache(f.reader, { ttlMs: 60_000, batchMs: 0, now: () => now });
    c.put(key(1), { owner: OWNER, data: Buffer.from([2]), lamports: 1 }, 20, 2_000);
    c.put(key(1), { owner: OWNER, data: Buffer.from([1]), lamports: 1 }, 10, 1_500);
    now = 2_500;
    expect(byte(await c.view([key(1)]))).toEqual([2]);
  });
});

describe('AccountCache: invalidation, errors and bounds', () => {
  it('reads again after invalidate, and does not keep a read sent before it', async () => {
    const f = fake();
    f.data.set(key(1).toBase58(), 1);
    f.data.set(key(2).toBase58(), 2);
    let now = 1_000;
    const c = new AccountCache(f.reader, { ttlMs: 60_000, batchMs: 0, now: () => now });
    await c.view([key(1), key(2)]);
    now += 1;
    c.invalidate([key(1)]);
    f.data.set(key(1).toBase58(), 11);
    expect(byte(await c.view([key(1), key(2)]))).toEqual([11, 2]);
    expect(f.calls).toHaveLength(2);
    // A read in flight across a full invalidate: answered, but not stored.
    const g = deferred();
    f.gate = g.p;
    now += 1;
    const a = c.view([key(3)]);
    await tick();
    now += 1;
    c.invalidate();
    g.open();
    expect(byte(await a)).toEqual([null]);
    f.gate = null;
    f.data.set(key(3).toBase58(), 3);
    now += 1;
    expect(byte(await c.view([key(3)]))).toEqual([3]);
    expect(f.calls).toHaveLength(4);
    // ... and not joined after it: a view then makes its own call.
    const g2 = deferred();
    f.gate = g2.p;
    now += 1;
    const d = c.view([key(4)]);
    await tick();
    now += 1;
    c.invalidate([key(4)]);
    f.gate = null;
    f.data.set(key(4).toBase58(), 4);
    now += 1;
    const e = c.view([key(4)]);
    await tick();
    expect(f.calls).toHaveLength(6);
    g2.open();
    expect((await Promise.all([d, e])).map(byte)).toEqual([[null], [4]]);
    expect(byte(await c.view([key(4)]))).toEqual([4]);
    expect(f.calls).toHaveLength(6);
  });

  it('rejects every request of a failed call and caches nothing from it', async () => {
    const f = fake();
    f.data.set(key(1).toBase58(), 1);
    const c = new AccountCache(f.reader, { ttlMs: 60_000, batchMs: 0 });
    f.fail = new Error('rpc down');
    const rs = await Promise.allSettled([c.view([key(1)]), c.fresh([key(1), key(2)])]);
    expect(rs.map((r) => r.status)).toEqual(['rejected', 'rejected']);
    f.fail = null;
    expect(byte(await c.view([key(1)]))).toEqual([1]);
    expect(f.calls).toHaveLength(2);
  });

  it('keeps at most maxEntries accounts, dropping the oldest', async () => {
    const f = fake();
    const c = new AccountCache(f.reader, { ttlMs: 60_000, batchMs: 0, maxEntries: 3 });
    for (let i = 0; i < 5; i++) c.put(key(i), null, 1);
    expect(c.size).toBe(3);
    await c.view([key(0), key(4)]);
    expect(f.calls).toEqual([[key(0).toBase58()]]);
  });
});
