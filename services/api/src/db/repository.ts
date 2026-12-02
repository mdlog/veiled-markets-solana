// The service's single storage interface. One implementation over SqlDriver serves both SQLite (dev/tests) and
// Postgres (deployment). Everything stored here is public chain data or relayer bookkeeping: no IPs, no secrets.
import { migrate } from './migrations.js';
import { openDriver, type Queryable, type SqlDriver } from './driver.js';

export interface LeafRow {
  /** Tree id (§12 F-02); indexes restart at 0 in each tree. */
  tree: number;
  index: number;
  commitment: string;
  memo: string;
  mintedAmount: string | null;
  action: number;
  market: string | null;
  side: number | null;
  slot: number;
  signature: string;
  finalized: boolean;
}

export interface IndexedTx {
  signature: string;
  slot: number;
  blockTime: number | null;
  finalized: boolean;
  leaves: Omit<LeafRow, 'slot' | 'signature' | 'finalized'>[];
  /** Root after each inserted pair; leafCount = the tree's next_index after it. */
  roots: { tree: number; leafCount: number; root: string }[];
  nullifiers: string[];
  events: { name: string; data: unknown }[];
  registered: { market: string; marketId: string; curated: boolean }[];
  /** Venue log events (NEAR-PORT I-5), from the venue's own transactions or `veiled` transactions that CPI into it. */
  venue?: VenueRows;
  /** Consistency problems found while parsing (logged as ALERT by the indexer, not stored). */
  warnings?: string[];
}

/** One transaction's venue events: every event in order (`events`, ord = its index) and the typed rows built from them. */
export interface VenueRows {
  events: { name: string; known: boolean; market: string | null; data: unknown }[];
  markets: {
    market: string; marketId: string; n: number; metadataHash: string; closeTs: number; resolutionDeadline: number;
    liquidity: string; lp: string;
  }[];
  trades: {
    ord: number; market: string; outcome: number; direction: number; usdc: string; shares: string; reserves: string[];
    feeProtocol: string; feeCreator: string; feeLp: string;
  }[];
  liquidity: { ord: number; market: string; added: boolean; usdc: string; lp: string; totalLp: string; reserves: string[] }[];
  outcomes: { ord: number; market: string; kind: 'resolved' | 'cancelled'; winner: number | null; resolvedBy: number | null }[];
}

export interface VenueTradeRow {
  signature: string;
  ord: number;
  market: string;
  outcome: number;
  direction: number;
  usdc: string;
  shares: string;
  reserves: string[];
  feeProtocol: string;
  feeCreator: string;
  feeLp: string;
  slot: number;
  blockTime: number | null;
}

export interface VenueMetadataRow {
  hash: string;
  marketId: string;
  market: string;
  /** The canonical JSON (the exact bytes hashed). */
  body: string;
  category: number;
  createdAt: number;
}

/** A venue market as the indexer saw it created, joined with its posted metadata (null = unlisted). */
export interface IndexedVenueMarket {
  market: string;
  marketId: string;
  n: number;
  metadataHash: string;
  closeTs: number;
  resolutionDeadline: number;
  liquidity: string;
  slot: number;
  blockTime: number | null;
  signature: string;
  metadata: VenueMetadataRow | null;
}

export type RelayStatus = 'pending' | 'sent' | 'confirmed' | 'failed';

export interface RelayRecord {
  id: string;
  nf1: string;
  nf2: string;
  action: number;
  market: string | null;
  status: RelayStatus;
  signature: string | null;
  error: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface SwapRow {
  signature: string;
  ix: number;
  market: string;
  slot: number;
  blockTime: number | null;
  trader: string;
  direction: string;
  amountIn: string;
  amountOut: string;
  priceYes: number | null;
}

const n = (v: unknown): number => (v === null || v === undefined ? 0 : Number(v));
const nn = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));
const s = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));

/** Keeps placeholders portable: `inList(3, 1)` → `$1, $2, $3`. */
const inList = (count: number, start = 1) => Array.from({ length: count }, (_, i) => `$${i + start}`).join(', ');

export class Repository {
  private constructor(readonly db: SqlDriver) {}

  static async open(url: string, opts: { migrate?: boolean } = {}): Promise<Repository> {
    const repo = new Repository(await openDriver(url));
    if (opts.migrate !== false) await migrate(repo.db);
    return repo;
  }

  get dialect() {
    return this.db.dialect;
  }

  async close(): Promise<void> {
    await this.db.close();
  }

  async ping(): Promise<boolean> {
    try {
      await this.db.all('SELECT 1 AS ok');
      return true;
    } catch {
      return false;
    }
  }

  // ---- cursors ----

  async getCursor(name: string): Promise<string | null> {
    const [r] = await this.db.all<{ value: string }>('SELECT value FROM cursors WHERE name = $1', [name]);
    return r ? String(r.value) : null;
  }

  async setCursor(name: string, value: string, q: Queryable = this.db): Promise<void> {
    await q.run(
      'INSERT INTO cursors (name, value, updated_at) VALUES ($1, $2, $3) ON CONFLICT (name) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at',
      [name, value, Date.now()],
    );
  }

  // ---- indexer ----

  async getTx(signature: string): Promise<{ slot: number; finalized: boolean } | null> {
    const [r] = await this.db.all('SELECT slot, finalized FROM txs WHERE signature = $1', [signature]);
    return r ? { slot: n(r.slot), finalized: n(r.finalized) === 1 } : null;
  }

  /**
   * Stores everything one transaction produced, atomically. Idempotent: a signature already stored is only promoted
   * to finalized (when `tx.finalized`). Returns true when the transaction was new.
   */
  async applyTx(tx: IndexedTx): Promise<boolean> {
    return this.db.tx(async (q) => {
      const [existing] = await q.all('SELECT finalized FROM txs WHERE signature = $1', [tx.signature]);
      if (existing) {
        if (tx.finalized && n(existing.finalized) === 0) {
          await q.run('UPDATE txs SET finalized = 1 WHERE signature = $1', [tx.signature]);
        }
        return false;
      }
      await q.run('INSERT INTO txs (signature, slot, block_time, finalized, seen_at) VALUES ($1, $2, $3, $4, $5)', [
        tx.signature,
        tx.slot,
        tx.blockTime,
        tx.finalized ? 1 : 0,
        Date.now(),
      ]);
      for (const l of tx.leaves) {
        await q.run(
          'INSERT INTO leaves (tree, idx, commitment, memo, minted_amount, action, market, side, slot, signature) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) ON CONFLICT (tree, idx) DO NOTHING',
          [l.tree, l.index, l.commitment, l.memo, l.mintedAmount, l.action, l.market, l.side, tx.slot, tx.signature],
        );
      }
      for (const r of tx.roots) {
        await q.run(
          'INSERT INTO roots (tree, leaf_count, root, slot, signature) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (tree, leaf_count) DO NOTHING',
          [r.tree, r.leafCount, r.root, tx.slot, tx.signature],
        );
      }
      if (tx.nullifiers.length) {
        // seq never goes backwards, even after a rollback deleted the newest rows: clients page by seq.
        const [m] = await q.all('SELECT COALESCE(MAX(seq), 0) AS m FROM nullifiers');
        const [c] = await q.all("SELECT value FROM cursors WHERE name = 'nullifiers:seq'");
        let seq = Math.max(n(m?.m), c ? Number(c.value) : 0);
        for (const nf of tx.nullifiers) {
          seq += 1;
          await q.run(
            'INSERT INTO nullifiers (nullifier, seq, slot, signature) VALUES ($1, $2, $3, $4) ON CONFLICT (nullifier) DO NOTHING',
            [nf, seq, tx.slot, tx.signature],
          );
        }
        await this.setCursor('nullifiers:seq', String(seq), q);
      }
      let ord = 0;
      for (const e of tx.events) {
        await q.run('INSERT INTO events (signature, ord, name, data, slot) VALUES ($1, $2, $3, $4, $5)', [
          tx.signature,
          ord++,
          e.name,
          JSON.stringify(e.data, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)),
          tx.slot,
        ]);
      }
      for (const r of tx.registered) {
        await q.run(
          'INSERT INTO registered_markets (market, market_id, curated, slot, signature) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (market) DO NOTHING',
          [r.market, r.marketId, r.curated ? 1 : 0, tx.slot, tx.signature],
        );
      }
      if (tx.venue) await this.applyVenue(q, tx, tx.venue);
      return true;
    });
  }

  private async applyVenue(q: Queryable, tx: IndexedTx, v: VenueRows): Promise<void> {
    const json = (x: unknown) => JSON.stringify(x, (_k, val) => (typeof val === 'bigint' ? val.toString() : val));
    let ord = 0;
    for (const e of v.events) {
      await q.run(
        'INSERT INTO venue_events (signature, ord, name, known, market, data, slot, block_time) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (signature, ord) DO NOTHING',
        [tx.signature, ord++, e.name, e.known ? 1 : 0, e.market, json(e.data), tx.slot, tx.blockTime],
      );
    }
    for (const m of v.markets) {
      await q.run(
        'INSERT INTO venue_markets (market, market_id, n, metadata_hash, close_ts, resolution_deadline, liquidity, lp, slot, block_time, signature) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) ON CONFLICT (market) DO NOTHING',
        [m.market, m.marketId, m.n, m.metadataHash, m.closeTs, m.resolutionDeadline, m.liquidity, m.lp, tx.slot, tx.blockTime, tx.signature],
      );
    }
    for (const t of v.trades) {
      await q.run(
        'INSERT INTO venue_trades (signature, ord, market, outcome, direction, usdc, shares, reserves, fee_protocol, fee_creator, fee_lp, slot, block_time) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) ON CONFLICT (signature, ord) DO NOTHING',
        [tx.signature, t.ord, t.market, t.outcome, t.direction, t.usdc, t.shares, json(t.reserves), t.feeProtocol, t.feeCreator, t.feeLp, tx.slot, tx.blockTime],
      );
    }
    for (const l of v.liquidity) {
      await q.run(
        'INSERT INTO venue_liquidity (signature, ord, market, added, usdc, lp, total_lp, reserves, slot, block_time) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) ON CONFLICT (signature, ord) DO NOTHING',
        [tx.signature, l.ord, l.market, l.added ? 1 : 0, l.usdc, l.lp, l.totalLp, json(l.reserves), tx.slot, tx.blockTime],
      );
    }
    for (const o of v.outcomes) {
      await q.run(
        'INSERT INTO venue_outcomes (signature, ord, market, kind, winner, resolved_by, slot, block_time) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (signature, ord) DO NOTHING',
        [tx.signature, o.ord, o.market, o.kind, o.winner, o.resolvedBy, tx.slot, tx.blockTime],
      );
    }
  }

  async markFinalized(signatures: string[]): Promise<number> {
    let count = 0;
    for (let i = 0; i < signatures.length; i += 200) {
      const batch = signatures.slice(i, i + 200);
      count += await this.db.run(`UPDATE txs SET finalized = 1 WHERE finalized = 0 AND signature IN (${inList(batch.length)})`, batch);
    }
    return count;
  }

  /** Removes everything a (rolled back) transaction produced. */
  async rollbackTx(signature: string): Promise<void> {
    await this.db.tx(async (q) => {
      for (const t of [
        'leaves', 'roots', 'nullifiers', 'events', 'registered_markets',
        'venue_markets', 'venue_trades', 'venue_liquidity', 'venue_outcomes', 'venue_events', 'txs',
      ]) {
        await q.run(`DELETE FROM ${t} WHERE signature = $1`, [signature]);
      }
    });
  }

  async unfinalizedTxs(maxSlot: number): Promise<{ signature: string; slot: number }[]> {
    const rows = await this.db.all('SELECT signature, slot FROM txs WHERE finalized = 0 AND slot <= $1 ORDER BY slot', [maxSlot]);
    return rows.map((r) => ({ signature: String(r.signature), slot: n(r.slot) }));
  }

  async lastIndexedSlot(): Promise<{ confirmed: number | null; finalized: number | null }> {
    const [a] = await this.db.all('SELECT MAX(slot) AS m FROM txs');
    const [b] = await this.db.all('SELECT MAX(slot) AS m FROM txs WHERE finalized = 1');
    return { confirmed: nn(a?.m), finalized: nn(b?.m) };
  }

  /**
   * Leaves of `tree` from `from`, in order, stopping at the first gap (a backfill still in progress) so no client
   * skips one.
   */
  async leaves(from: number, limit: number, tree = 0): Promise<LeafRow[]> {
    const rows = await this.db.all(
      'SELECT l.*, t.finalized FROM leaves l JOIN txs t ON t.signature = l.signature WHERE l.tree = $1 AND l.idx >= $2 ORDER BY l.idx LIMIT $3',
      [tree, from, limit],
    );
    const out: LeafRow[] = [];
    let expect = from;
    for (const r of rows) {
      const idx = n(r.idx);
      if (idx !== expect) break;
      expect++;
      out.push({
        tree,
        index: idx,
        commitment: String(r.commitment),
        memo: String(r.memo),
        mintedAmount: s(r.minted_amount),
        action: n(r.action),
        market: s(r.market),
        side: nn(r.side),
        slot: n(r.slot),
        signature: String(r.signature),
        finalized: n(r.finalized) === 1,
      });
    }
    return out;
  }

  /** Number of leaves of `tree` stored contiguously from 0 (the tree size a client can safely sync to). */
  async contiguousLeafCount(tree = 0): Promise<number> {
    const [r] = await this.db.all('SELECT COUNT(*) AS c, MAX(idx) AS m FROM leaves WHERE tree = $1', [tree]);
    const c = n(r?.c);
    if (c === 0) return 0;
    if (n(r?.m) === c - 1) return c;
    // A gap exists: find the first missing index.
    const [g] = await this.db.all(
      'SELECT MIN(l.idx) + 1 AS g FROM leaves l WHERE l.tree = $1 AND NOT EXISTS (SELECT 1 FROM leaves x WHERE x.tree = l.tree AND x.idx = l.idx + 1)',
      [tree],
    );
    const [z] = await this.db.all('SELECT COUNT(*) AS c FROM leaves WHERE tree = $1 AND idx = 0', [tree]);
    return n(z?.c) === 0 ? 0 : n(g?.g);
  }

  /** Total leaves indexed over every tree (health). */
  async leafCount(): Promise<number> {
    const [r] = await this.db.all('SELECT COUNT(*) AS c FROM leaves');
    return n(r?.c);
  }

  /** Highest tree id with indexed leaves (null when none). */
  async maxTree(): Promise<number | null> {
    const [r] = await this.db.all('SELECT MAX(tree) AS m FROM leaves');
    return nn(r?.m);
  }

  async latestRoot(tree = 0): Promise<{ root: string; leafCount: number; slot: number } | null> {
    const [r] = await this.db.all('SELECT root, leaf_count, slot FROM roots WHERE tree = $1 ORDER BY leaf_count DESC LIMIT 1', [tree]);
    return r ? { root: String(r.root), leafCount: n(r.leaf_count), slot: n(r.slot) } : null;
  }

  async recentRoots(limit = 128, tree = 0): Promise<string[]> {
    const rows = await this.db.all('SELECT root FROM roots WHERE tree = $1 ORDER BY leaf_count DESC LIMIT $2', [tree, limit]);
    return rows.map((r) => String(r.root));
  }

  async spentNullifiers(nfs: string[]): Promise<Set<string>> {
    if (!nfs.length) return new Set();
    const rows = await this.db.all(`SELECT nullifier FROM nullifiers WHERE nullifier IN (${inList(nfs.length)})`, nfs);
    return new Set(rows.map((r) => String(r.nullifier)));
  }

  async nullifiersFrom(seq: number, limit: number) {
    const rows = await this.db.all('SELECT nullifier, seq, slot, signature FROM nullifiers WHERE seq >= $1 ORDER BY seq LIMIT $2', [
      seq,
      limit,
    ]);
    return rows.map((r) => ({ seq: n(r.seq), nullifier: String(r.nullifier), slot: n(r.slot), signature: String(r.signature) }));
  }

  async registeredMarkets(): Promise<Map<string, { marketId: string; curated: boolean }>> {
    const rows = await this.db.all('SELECT market, market_id, curated FROM registered_markets');
    return new Map(rows.map((r) => [String(r.market), { marketId: String(r.market_id), curated: n(r.curated) === 1 }]));
  }

  async eventCount(): Promise<number> {
    const [r] = await this.db.all('SELECT COUNT(*) AS c FROM events');
    return n(r?.c);
  }

  async lastEventAt(): Promise<number | null> {
    const [r] = await this.db.all('SELECT MAX(seen_at) AS m FROM txs');
    return nn(r?.m);
  }

  // ---- venue (NEAR-PORT §2.2) ----

  /** Stores posted metadata under its hash. Returns false when that hash was already stored (idempotent re-POST). */
  async putVenueMetadata(row: Omit<VenueMetadataRow, 'createdAt'>): Promise<boolean> {
    const changed = await this.db.run(
      'INSERT INTO venue_metadata (hash, market_id, market, body, category, created_at) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (hash) DO NOTHING',
      [row.hash, row.marketId, row.market, row.body, row.category, Date.now()],
    );
    return changed > 0;
  }

  private venueMetadataRow(r: Record<string, unknown>): VenueMetadataRow {
    return {
      hash: String(r.hash),
      marketId: String(r.market_id),
      market: String(r.market),
      body: String(r.body),
      category: n(r.category),
      createdAt: n(r.created_at),
    };
  }

  async getVenueMetadata(hash: string): Promise<VenueMetadataRow | null> {
    const [r] = await this.db.all('SELECT * FROM venue_metadata WHERE hash = $1', [hash]);
    return r ? this.venueMetadataRow(r) : null;
  }

  /** Metadata for many hashes at once (missing hashes are absent from the map). */
  async venueMetadataFor(hashes: string[]): Promise<Map<string, VenueMetadataRow>> {
    const out = new Map<string, VenueMetadataRow>();
    const unique = [...new Set(hashes)];
    for (let i = 0; i < unique.length; i += 200) {
      const batch = unique.slice(i, i + 200);
      const rows = await this.db.all(`SELECT * FROM venue_metadata WHERE hash IN (${inList(batch.length)})`, batch);
      for (const r of rows) out.set(String(r.hash), this.venueMetadataRow(r));
    }
    return out;
  }

  /** The indexer's join: every venue market it saw created, with its posted metadata (null = unlisted). */
  async indexedVenueMarkets(): Promise<IndexedVenueMarket[]> {
    const rows = await this.db.all(
      'SELECT m.*, md.hash AS md_hash, md.market_id AS md_market_id, md.market AS md_market, md.body AS md_body, md.category AS md_category, md.created_at AS md_created_at FROM venue_markets m LEFT JOIN venue_metadata md ON md.hash = m.metadata_hash ORDER BY m.slot DESC',
    );
    return rows.map((r) => ({
      market: String(r.market),
      marketId: String(r.market_id),
      n: n(r.n),
      metadataHash: String(r.metadata_hash),
      closeTs: n(r.close_ts),
      resolutionDeadline: n(r.resolution_deadline),
      liquidity: String(r.liquidity),
      slot: n(r.slot),
      blockTime: nn(r.block_time),
      signature: String(r.signature),
      metadata:
        r.md_hash === null || r.md_hash === undefined
          ? null
          : this.venueMetadataRow({ hash: r.md_hash, market_id: r.md_market_id, market: r.md_market, body: r.md_body, category: r.md_category, created_at: r.md_created_at }),
    }));
  }

  /** Most recent trades of a venue market, newest first. */
  async venueTrades(market: string, limit: number): Promise<VenueTradeRow[]> {
    const rows = await this.db.all('SELECT * FROM venue_trades WHERE market = $1 ORDER BY slot DESC, signature DESC, ord DESC LIMIT $2', [market, limit]);
    return rows.map((r) => ({
      signature: String(r.signature),
      ord: n(r.ord),
      market: String(r.market),
      outcome: n(r.outcome),
      direction: n(r.direction),
      usdc: String(r.usdc),
      shares: String(r.shares),
      reserves: JSON.parse(String(r.reserves)) as string[],
      feeProtocol: String(r.fee_protocol),
      feeCreator: String(r.fee_creator),
      feeLp: String(r.fee_lp),
      slot: n(r.slot),
      blockTime: nn(r.block_time),
    }));
  }

  /** Trade count and USDC volume per venue market (from the indexed MarketTraded events). */
  async venueTradeStats(): Promise<Map<string, { trades: number; volume: string }>> {
    const rows = await this.db.all('SELECT market, COUNT(*) AS c, SUM(CAST(usdc AS BIGINT)) AS v FROM venue_trades GROUP BY market');
    return new Map(rows.map((r) => [String(r.market), { trades: n(r.c), volume: BigInt(String(r.v ?? 0)).toString() }]));
  }

  /** The generic venue log, newest first (`name` filters). */
  async venueEvents(opts: { market?: string; name?: string; limit: number }): Promise<{ signature: string; ord: number; name: string; known: boolean; market: string | null; data: unknown; slot: number }[]> {
    const where: string[] = [];
    const args: unknown[] = [];
    if (opts.market) where.push(`market = $${args.push(opts.market)}`);
    if (opts.name) where.push(`name = $${args.push(opts.name)}`);
    const rows = await this.db.all(
      `SELECT * FROM venue_events ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY slot DESC, signature DESC, ord DESC LIMIT $${args.push(opts.limit)}`,
      args,
    );
    return rows.map((r) => ({
      signature: String(r.signature),
      ord: n(r.ord),
      name: String(r.name),
      known: n(r.known) === 1,
      market: s(r.market),
      data: JSON.parse(String(r.data)) as unknown,
      slot: n(r.slot),
    }));
  }

  // ---- relays ----

  private relay(r: Record<string, unknown>): RelayRecord {
    return {
      id: String(r.id),
      nf1: String(r.nf1),
      nf2: String(r.nf2),
      action: n(r.action),
      market: s(r.market),
      status: String(r.status) as RelayStatus,
      signature: s(r.signature),
      error: s(r.error),
      createdAt: n(r.created_at),
      updatedAt: n(r.updated_at),
    };
  }

  async getRelay(id: string): Promise<RelayRecord | null> {
    const [r] = await this.db.all('SELECT * FROM relays WHERE id = $1', [id]);
    return r ? this.relay(r) : null;
  }

  /**
   * Claims (nf1, nf2) for one relay attempt. Returns false when another attempt holds it (pending/sent/confirmed);
   * a failed attempt can be retried.
   */
  async claimRelay(rec: Omit<RelayRecord, 'createdAt' | 'updatedAt' | 'status' | 'signature' | 'error'>): Promise<boolean> {
    const now = Date.now();
    return this.db.tx(async (q) => {
      const [cur] = await q.all('SELECT status FROM relays WHERE id = $1', [rec.id]);
      if (cur && String(cur.status) !== 'failed') return false;
      if (cur) {
        await q.run("UPDATE relays SET status = 'pending', signature = NULL, error = NULL, updated_at = $2 WHERE id = $1", [rec.id, now]);
      } else {
        await q.run(
          "INSERT INTO relays (id, nf1, nf2, action, market, status, signature, error, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, 'pending', NULL, NULL, $6, $6)",
          [rec.id, rec.nf1, rec.nf2, rec.action, rec.market, now],
        );
      }
      return true;
    });
  }

  async updateRelay(id: string, patch: { status: RelayStatus; signature?: string | null; error?: string | null }): Promise<void> {
    await this.db.run('UPDATE relays SET status = $2, signature = COALESCE($3, signature), error = $4, updated_at = $5 WHERE id = $1', [
      id,
      patch.status,
      patch.signature ?? null,
      patch.error ?? null,
      Date.now(),
    ]);
  }

  async lastRelay(): Promise<RelayRecord | null> {
    const [r] = await this.db.all('SELECT * FROM relays ORDER BY updated_at DESC LIMIT 1');
    return r ? this.relay(r) : null;
  }

  /** Relays left pending by a crash: their outcome must be re-checked on chain at startup. */
  async staleRelays(olderThanMs: number): Promise<RelayRecord[]> {
    const rows = await this.db.all("SELECT * FROM relays WHERE status IN ('pending', 'sent') AND updated_at < $1", [Date.now() - olderThanMs]);
    return rows.map((r) => this.relay(r));
  }

  // ---- address lookup tables ----

  async listAlts(): Promise<{ address: string; kind: string; entries: number }[]> {
    const rows = await this.db.all('SELECT address, kind, entries FROM alts ORDER BY created_at');
    return rows.map((r) => ({ address: String(r.address), kind: String(r.kind), entries: n(r.entries) }));
  }

  async upsertAlt(address: string, kind: string, entries: number): Promise<void> {
    const now = Date.now();
    await this.db.run(
      'INSERT INTO alts (address, kind, entries, created_at, updated_at) VALUES ($1, $2, $3, $4, $4) ON CONFLICT (address) DO UPDATE SET entries = excluded.entries, updated_at = excluded.updated_at',
      [address, kind, entries, now],
    );
  }

  async getMarketAlt(market: string): Promise<{ alt: string; extendedSlot: number } | null> {
    const [r] = await this.db.all('SELECT alt, extended_slot FROM market_alts WHERE market = $1', [market]);
    return r ? { alt: String(r.alt), extendedSlot: n(r.extended_slot) } : null;
  }

  async setMarketAlt(market: string, alt: string, extendedSlot: number): Promise<void> {
    await this.db.run(
      'INSERT INTO market_alts (market, alt, extended_slot, created_at) VALUES ($1, $2, $3, $4) ON CONFLICT (market) DO UPDATE SET alt = excluded.alt, extended_slot = excluded.extended_slot',
      [market, alt, extendedSlot, Date.now()],
    );
  }

  async recordAtaCreation(address: string, owner: string, mint: string, signature: string): Promise<void> {
    await this.db.run(
      'INSERT INTO ata_creations (address, owner, mint, signature, created_at) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (address) DO NOTHING',
      [address, owner, mint, signature, Date.now()],
    );
  }

  async ataCreationsSince(ts: number): Promise<number> {
    const [r] = await this.db.all('SELECT COUNT(*) AS c FROM ata_creations WHERE created_at >= $1', [ts]);
    return n(r?.c);
  }

  // ---- market history ----

  async insertSwaps(cluster: string, swaps: SwapRow[]): Promise<number> {
    if (!swaps.length) return 0;
    return this.db.tx(async (q) => {
      let c = 0;
      for (const w of swaps) {
        c += await q.run(
          'INSERT INTO swaps (cluster, signature, ix, market, slot, block_time, trader, direction, amount_in, amount_out, price_yes) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) ON CONFLICT (cluster, signature, ix) DO NOTHING',
          [cluster, w.signature, w.ix, w.market, w.slot, w.blockTime, w.trader, w.direction, w.amountIn, w.amountOut, w.priceYes],
        );
      }
      return c;
    });
  }

  async swaps(cluster: string, market: string, limit: number): Promise<SwapRow[]> {
    const rows = await this.db.all(
      'SELECT * FROM swaps WHERE cluster = $1 AND market = $2 ORDER BY slot DESC, signature DESC, ix DESC LIMIT $3',
      [cluster, market, limit],
    );
    return rows.map((r) => ({
      signature: String(r.signature),
      ix: n(r.ix),
      market: String(r.market),
      slot: n(r.slot),
      blockTime: nn(r.block_time),
      trader: String(r.trader),
      direction: String(r.direction),
      amountIn: String(r.amount_in),
      amountOut: String(r.amount_out),
      priceYes: nn(r.price_yes),
    }));
  }

  /** Records a price sample unless the last one for this market has the same price. */
  async snapshotPrice(cluster: string, market: string, ts: number, priceYes: number): Promise<boolean> {
    const [last] = await this.db.all(
      'SELECT price_yes FROM price_snapshots WHERE cluster = $1 AND market = $2 ORDER BY ts DESC LIMIT 1',
      [cluster, market],
    );
    if (last && Math.abs(Number(last.price_yes) - priceYes) < 1e-6) return false;
    await this.db.run(
      'INSERT INTO price_snapshots (cluster, market, ts, price_yes) VALUES ($1, $2, $3, $4) ON CONFLICT (cluster, market, ts) DO NOTHING',
      [cluster, market, ts, priceYes],
    );
    return true;
  }

  async priceSnapshots(cluster: string, market: string, sinceTs: number): Promise<{ ts: number; priceYes: number }[]> {
    const rows = await this.db.all(
      'SELECT ts, price_yes FROM price_snapshots WHERE cluster = $1 AND market = $2 AND ts >= $3 ORDER BY ts',
      [cluster, market, sinceTs],
    );
    return rows.map((r) => ({ ts: n(r.ts), priceYes: Number(r.price_yes) }));
  }
}
