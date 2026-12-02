// Forward-only migrations, identical SQL for SQLite and Postgres. Add a new entry; never edit an applied one.
import type { SqlDriver } from './driver.js';

export interface Migration {
  id: number;
  name: string;
  sql: string;
}

export const MIGRATIONS: Migration[] = [
  {
    id: 1,
    name: 'indexer',
    sql: `
CREATE TABLE cursors (
  name TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at BIGINT NOT NULL
);
-- One row per indexed transaction of the Veiled program (confirmed, later finalized).
CREATE TABLE txs (
  signature TEXT PRIMARY KEY,
  slot BIGINT NOT NULL,
  block_time BIGINT,
  finalized SMALLINT NOT NULL DEFAULT 0,
  seen_at BIGINT NOT NULL
);
CREATE INDEX txs_slot ON txs (finalized, slot);
-- Tree leaves in insertion order (pairs: Deposited inserts (commitment, 0), Leaves inserts (left, right)).
CREATE TABLE leaves (
  idx BIGINT PRIMARY KEY,
  commitment TEXT NOT NULL,
  memo TEXT NOT NULL,
  minted_amount TEXT,
  action SMALLINT NOT NULL,
  market TEXT,
  side SMALLINT,
  slot BIGINT NOT NULL,
  signature TEXT NOT NULL
);
CREATE INDEX leaves_sig ON leaves (signature);
-- Root after each insert: leaf_count = next_index after the pair.
CREATE TABLE roots (
  leaf_count BIGINT PRIMARY KEY,
  root TEXT NOT NULL,
  slot BIGINT NOT NULL,
  signature TEXT NOT NULL
);
CREATE INDEX roots_root ON roots (root);
CREATE TABLE nullifiers (
  nullifier TEXT PRIMARY KEY,
  seq BIGINT NOT NULL,
  slot BIGINT NOT NULL,
  signature TEXT NOT NULL
);
CREATE INDEX nullifiers_seq ON nullifiers (seq);
CREATE INDEX nullifiers_sig ON nullifiers (signature);
-- Every decoded program event, the audit trail (Withdrawn, Settled and ConfigChanged are only kept here).
CREATE TABLE events (
  signature TEXT NOT NULL,
  ord INTEGER NOT NULL,
  name TEXT NOT NULL,
  data TEXT NOT NULL,
  slot BIGINT NOT NULL,
  PRIMARY KEY (signature, ord)
);
CREATE TABLE registered_markets (
  market TEXT PRIMARY KEY,
  market_id TEXT NOT NULL,
  curated SMALLINT NOT NULL,
  slot BIGINT NOT NULL,
  signature TEXT NOT NULL
);
`,
  },
  {
    id: 2,
    name: 'relayer',
    sql: `
-- No client IP or other request metadata is stored: only what is public on chain anyway.
CREATE TABLE relays (
  id TEXT PRIMARY KEY,
  nf1 TEXT NOT NULL,
  nf2 TEXT NOT NULL,
  action SMALLINT NOT NULL,
  market TEXT,
  status TEXT NOT NULL,
  signature TEXT,
  error TEXT,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL
);
CREATE INDEX relays_updated ON relays (updated_at);
CREATE TABLE alts (
  address TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  entries INTEGER NOT NULL,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL
);
CREATE TABLE market_alts (
  market TEXT PRIMARY KEY,
  alt TEXT NOT NULL,
  extended_slot BIGINT NOT NULL,
  created_at BIGINT NOT NULL
);
CREATE TABLE ata_creations (
  address TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  mint TEXT NOT NULL,
  signature TEXT NOT NULL,
  created_at BIGINT NOT NULL
);
`,
  },
  {
    id: 3,
    name: 'market-history',
    sql: `
CREATE TABLE swaps (
  cluster TEXT NOT NULL,
  signature TEXT NOT NULL,
  ix INTEGER NOT NULL,
  market TEXT NOT NULL,
  slot BIGINT NOT NULL,
  block_time BIGINT,
  trader TEXT NOT NULL,
  direction TEXT NOT NULL,
  amount_in TEXT NOT NULL,
  amount_out TEXT NOT NULL,
  price_yes DOUBLE PRECISION,
  PRIMARY KEY (cluster, signature, ix)
);
CREATE INDEX swaps_market ON swaps (cluster, market, slot);
CREATE TABLE price_snapshots (
  cluster TEXT NOT NULL,
  market TEXT NOT NULL,
  ts BIGINT NOT NULL,
  price_yes DOUBLE PRECISION NOT NULL,
  PRIMARY KEY (cluster, market, ts)
);
`,
  },
  {
    id: 4,
    name: 'tree-rollover',
    // ARCHITECTURE §12 F-02: one tree per id, leaf indexes restart at 0 in each. Existing rows are tree 0.
    sql: `
CREATE TABLE leaves_v4 (
  tree INTEGER NOT NULL,
  idx BIGINT NOT NULL,
  commitment TEXT NOT NULL,
  memo TEXT NOT NULL,
  minted_amount TEXT,
  action SMALLINT NOT NULL,
  market TEXT,
  side SMALLINT,
  slot BIGINT NOT NULL,
  signature TEXT NOT NULL,
  PRIMARY KEY (tree, idx)
);
INSERT INTO leaves_v4 (tree, idx, commitment, memo, minted_amount, action, market, side, slot, signature)
  SELECT 0, idx, commitment, memo, minted_amount, action, market, side, slot, signature FROM leaves;
DROP TABLE leaves;
ALTER TABLE leaves_v4 RENAME TO leaves;
CREATE INDEX leaves_sig ON leaves (signature);
CREATE TABLE roots_v4 (
  tree INTEGER NOT NULL,
  leaf_count BIGINT NOT NULL,
  root TEXT NOT NULL,
  slot BIGINT NOT NULL,
  signature TEXT NOT NULL,
  PRIMARY KEY (tree, leaf_count)
);
INSERT INTO roots_v4 (tree, leaf_count, root, slot, signature) SELECT 0, leaf_count, root, slot, signature FROM roots;
DROP TABLE roots;
ALTER TABLE roots_v4 RENAME TO roots;
CREATE INDEX roots_root ON roots (root);
`,
  },
];

export async function migrate(db: SqlDriver): Promise<number[]> {
  await db.exec(
    'CREATE TABLE IF NOT EXISTS schema_migrations (id INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at BIGINT NOT NULL)',
  );
  const done = new Set((await db.all<{ id: number }>('SELECT id FROM schema_migrations')).map((r) => Number(r.id)));
  const applied: number[] = [];
  for (const m of MIGRATIONS) {
    if (done.has(m.id)) continue;
    await db.tx(async (q) => {
      for (const stmt of m.sql.split(';').map((s) => s.trim()).filter(Boolean)) {
        await q.run(stmt.replace(/^--.*$/gm, '').trim());
      }
      await q.run('INSERT INTO schema_migrations (id, name, applied_at) VALUES ($1, $2, $3)', [m.id, m.name, Date.now()]);
    });
    applied.push(m.id);
  }
  return applied;
}
