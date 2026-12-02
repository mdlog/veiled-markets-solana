// One short-lived cache of accounts read with getMultipleAccounts, shared by every venue read (wave 4).
//
// - Batching: the reads asked for within `batchMs` go out together, at most `maxKeys` (100, the RPC limit) per call.
//   The keys of one request stay in one call when there are at most `maxKeys` of them, so they answer at one slot
//   (a parlay slip's K-1 pricing depends on that).
// - Caching: `view` serves an account read less than `maxAgeMs` ago (default `ttlMs`). It is for display only.
// - Coalescing: a `view` joins a read of the same key that is already in flight or waiting to go out.
// - `fresh` always reads now. It may share a call that has not gone out yet (that call starts after it was asked),
//   but never one already in flight. Quotes and relays read this way: they never act on a cached account.
//
// Results are stored either way (as of the time the call was sent), so a later `view` can use them; a read sent before
// an `invalidate` of its key is neither stored nor joined after it (a relay invalidates what it changed).
import type { AccountInfo, Commitment, Connection, PublicKey } from '@solana/web3.js';

export type AccountReader = Pick<Connection, 'getMultipleAccountsInfoAndContext'>;
export type CachedInfo = Pick<AccountInfo<Buffer>, 'owner' | 'data' | 'lamports'>;

/** What a read returns: one entry per key asked for (null = no account), and the slot it was read at. */
export interface AccountsRead {
  /** The slot of the call that answered (the lowest one when cached entries or a split request are mixed in). */
  slot: number;
  infos: (CachedInfo | null)[];
}

export interface AccountCacheOptions {
  /** How old an account `view` serves by default (ms). 0 = every view reads (but still joins reads in flight). */
  ttlMs: number;
  /** How long reads wait to go out together (ms). */
  batchMs?: number;
  /** Keys per getMultipleAccounts call (the RPC accepts at most 100). */
  maxKeys?: number;
  /** Accounts kept at most; the oldest go first. */
  maxEntries?: number;
  commitment?: Commitment;
  now?: () => number;
}

export interface AccountCacheStats {
  /** getMultipleAccounts calls made. */
  calls: number;
  /** Keys those calls asked for. */
  keys: number;
  /** Keys served from the cache. */
  hits: number;
  /** Keys that joined a read in flight or waiting to go out. */
  joined: number;
}

interface Entry {
  at: number;
  slot: number;
  info: CachedInfo | null;
}

interface Request {
  keys: string[];
  pubkeys: PublicKey[];
  result: Promise<AccountsRead>;
  resolve: (r: AccountsRead) => void;
  reject: (e: unknown) => void;
}

interface Call {
  keys: string[];
  pubkeys: PublicKey[];
  has: Set<string>;
}

interface CallResult {
  at: number;
  slot: number;
  byKey: Map<string, CachedInfo | null>;
}

const entryOf = (r: AccountsRead, i: number, at: number): Entry => ({ at, slot: r.slot, info: r.infos[i] ?? null });

export class AccountCache {
  readonly ttlMs: number;
  readonly stats: AccountCacheStats = { calls: 0, keys: 0, hits: 0, joined: 0 };
  private readonly entries = new Map<string, Entry>();
  /** When every key, and some keys, were last invalidated: reads sent at or before then are not stored. */
  private clearedAt = Number.NEGATIVE_INFINITY;
  private readonly clearedKeys = new Map<string, number>();
  /** Reads in flight, by key. */
  private readonly inflight = new Map<string, Promise<Entry>>();
  /** The open window: its requests, and the reads its keys will get (for views that join). */
  private waiting: { requests: Request[]; keys: Map<string, Promise<Entry>> } | null = null;
  private readonly batchMs: number;
  private readonly maxKeys: number;
  private readonly maxEntries: number;
  private readonly commitment: Commitment;
  private readonly now: () => number;

  constructor(
    private readonly rpc: AccountReader,
    opts: AccountCacheOptions,
  ) {
    this.ttlMs = Math.max(0, opts.ttlMs);
    this.batchMs = Math.max(0, opts.batchMs ?? 2);
    this.maxKeys = Math.min(100, Math.max(1, opts.maxKeys ?? 100));
    this.maxEntries = Math.max(1, opts.maxEntries ?? 5_000);
    this.commitment = opts.commitment ?? 'confirmed';
    this.now = opts.now ?? Date.now;
  }

  /** Accounts for display: from the cache when read less than `maxAgeMs` ago, else joined, else read. */
  async view(keys: readonly PublicKey[], maxAgeMs = this.ttlMs): Promise<AccountsRead> {
    const now = this.now();
    const out: (Promise<Entry> | Entry | null)[] = [];
    const missing: { i: number; key: PublicKey }[] = [];
    for (const [i, k] of keys.entries()) {
      const key = k.toBase58();
      const e = this.entries.get(key);
      if (e && now - e.at < maxAgeMs) {
        this.stats.hits++;
        out.push(e);
        continue;
      }
      const joined = this.waiting?.keys.get(key) ?? this.inflight.get(key);
      if (joined) {
        this.stats.joined++;
        out.push(joined);
        continue;
      }
      out.push(null);
      missing.push({ i, key: k });
    }
    if (missing.length > 0) {
      const read = this.enqueue(missing.map((m) => m.key));
      missing.forEach((m, j) => {
        out[m.i] = read.then((r) => entryOf(r, j, now));
      });
    }
    const entries = (await Promise.all(out)) as Entry[];
    return { slot: entries.length ? Math.min(...entries.map((e) => e.slot)) : 0, infos: entries.map((e) => e.info) };
  }

  /** Accounts read now (quotes and relays): never from the cache and never from a call already in flight. */
  fresh(keys: readonly PublicKey[]): Promise<AccountsRead> {
    return this.enqueue([...keys]);
  }

  /** Stores an account read another way (getProgramAccounts), as of `at`. */
  put(key: PublicKey, info: CachedInfo | null, slot: number, at = this.now()): void {
    this.store(key.toBase58(), { at, slot, info });
  }

  /** Forgets `keys`, or every account; views no longer join reads of them already in flight. */
  invalidate(keys?: readonly PublicKey[]): void {
    const now = this.now();
    if (!keys) {
      this.entries.clear();
      this.inflight.clear();
      this.clearedKeys.clear();
      this.clearedAt = now;
      return;
    }
    for (const k of keys) {
      const key = k.toBase58();
      this.entries.delete(key);
      this.inflight.delete(key);
      this.clearedKeys.set(key, now);
    }
    // Bounded: entries older than the last full clear say nothing more than it does.
    if (this.clearedKeys.size > this.maxEntries) this.clearedKeys.clear();
  }

  get size(): number {
    return this.entries.size;
  }

  private store(key: string, e: Entry): void {
    if (e.at <= this.clearedAt || e.at <= (this.clearedKeys.get(key) ?? Number.NEGATIVE_INFINITY)) return;
    const old = this.entries.get(key);
    // Never replace a newer read with an older one (sent earlier, or in the same ms at a lower slot).
    if (old && (old.at > e.at || (old.at === e.at && old.slot > e.slot))) return;
    this.entries.delete(key);
    this.entries.set(key, e);
    while (this.entries.size > this.maxEntries) this.entries.delete(this.entries.keys().next().value as string);
  }

  /** Adds a request to the open window (opening one if needed). */
  private enqueue(pubkeys: PublicKey[]): Promise<AccountsRead> {
    if (pubkeys.length === 0) return Promise.resolve({ slot: 0, infos: [] });
    if (!this.waiting) {
      this.waiting = { requests: [], keys: new Map() };
      setTimeout(() => this.flush(), this.batchMs);
    }
    const w = this.waiting;
    let resolve!: Request['resolve'];
    let reject!: Request['reject'];
    const result = new Promise<AccountsRead>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    const keys = pubkeys.map((k) => k.toBase58());
    w.requests.push({ keys, pubkeys, result, resolve, reject });
    const at = this.now();
    keys.forEach((k, i) => {
      if (w.keys.has(k)) return;
      const e = result.then((r) => entryOf(r, i, at));
      e.catch(() => undefined);
      w.keys.set(k, e);
    });
    return result;
  }

  /** Sends the window's requests: whole requests packed into calls of at most `maxKeys` distinct keys. */
  private flush(): void {
    const w = this.waiting;
    this.waiting = null;
    if (!w) return;
    const calls: Call[] = [];
    const plan = new Map<Request, Call[]>();
    const newCall = (): Call => {
      const c: Call = { keys: [], pubkeys: [], has: new Set() };
      calls.push(c);
      return c;
    };
    const add = (c: Call, key: string, pubkey: PublicKey) => {
      if (c.has.has(key)) return;
      c.has.add(key);
      c.keys.push(key);
      c.pubkeys.push(pubkey);
    };
    let cur: Call | null = null;
    for (const r of w.requests) {
      const unique = new Map<string, PublicKey>();
      r.keys.forEach((k, i) => unique.set(k, r.pubkeys[i]!));
      if (unique.size > this.maxKeys) {
        // Larger than one call: its own calls (its slot is then the lowest of them).
        const own: Call[] = [];
        let c = newCall();
        own.push(c);
        for (const [k, pk] of unique) {
          if (c.keys.length === this.maxKeys) {
            c = newCall();
            own.push(c);
          }
          add(c, k, pk);
        }
        plan.set(r, own);
        continue;
      }
      const extra = cur ? [...unique.keys()].filter((k) => !cur!.has.has(k)).length : unique.size;
      if (!cur || cur.keys.length + extra > this.maxKeys) cur = newCall();
      for (const [k, pk] of unique) add(cur, k, pk);
      plan.set(r, [cur]);
    }
    const results = new Map<Call, Promise<CallResult>>();
    for (const c of calls) results.set(c, this.send(c));
    for (const [r, cs] of plan) {
      Promise.all(cs.map((c) => results.get(c)!)).then(
        (rs) => {
          const all = new Map<string, CachedInfo | null>();
          for (const x of rs) for (const [k, v] of x.byKey) all.set(k, v);
          r.resolve({ slot: Math.min(...rs.map((x) => x.slot)), infos: r.keys.map((k) => all.get(k) ?? null) });
        },
        (e) => r.reject(e),
      );
    }
  }

  /** One getMultipleAccounts call; its keys count as in flight until it answers. */
  private send(c: Call): Promise<CallResult> {
    const at = this.now();
    this.stats.calls++;
    this.stats.keys += c.keys.length;
    const p = this.rpc.getMultipleAccountsInfoAndContext(c.pubkeys, this.commitment).then((res) => {
      const byKey = new Map<string, CachedInfo | null>();
      c.keys.forEach((k, i) => {
        const info = res.value[i] ?? null;
        byKey.set(k, info);
        this.store(k, { at, slot: res.context.slot, info });
      });
      return { at, slot: res.context.slot, byKey };
    });
    for (const k of c.keys) {
      const e = p.then((r) => ({ at, slot: r.slot, info: r.byKey.get(k) ?? null }));
      e.catch(() => undefined);
      this.inflight.set(k, e);
      const clear = () => {
        if (this.inflight.get(k) === e) this.inflight.delete(k);
      };
      e.then(clear, clear);
    }
    return p;
  }
}
