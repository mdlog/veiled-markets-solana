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
  {
    id: 5,
    name: 'venue',
    // NEAR-PORT §2.2 / I-5: the venue's markets and history from its log events, the generic log of every venue
    // event (later stages add Voted, Disputed, TurboBet, ...), and the posted market metadata.
    sql: `
-- One row per venue market, from MarketCreated. Its metadata, if posted, joins on metadata_hash.
CREATE TABLE venue_markets (
  market TEXT PRIMARY KEY,
  market_id TEXT NOT NULL,
  n SMALLINT NOT NULL,
  metadata_hash TEXT NOT NULL,
  close_ts BIGINT NOT NULL,
  resolution_deadline BIGINT NOT NULL,
  liquidity TEXT NOT NULL,
  lp TEXT NOT NULL,
  slot BIGINT NOT NULL,
  block_time BIGINT,
  signature TEXT NOT NULL
);
CREATE INDEX venue_markets_hash ON venue_markets (metadata_hash);
CREATE INDEX venue_markets_sig ON venue_markets (signature);
-- MarketTraded: direction 1 buy, 2 sell, with the reserves after the trade (JSON array of 4 decimal strings).
CREATE TABLE venue_trades (
  signature TEXT NOT NULL,
  ord INTEGER NOT NULL,
  market TEXT NOT NULL,
  outcome SMALLINT NOT NULL,
  direction SMALLINT NOT NULL,
  usdc TEXT NOT NULL,
  shares TEXT NOT NULL,
  reserves TEXT NOT NULL,
  fee_protocol TEXT NOT NULL,
  fee_creator TEXT NOT NULL,
  fee_lp TEXT NOT NULL,
  slot BIGINT NOT NULL,
  block_time BIGINT,
  PRIMARY KEY (signature, ord)
);
CREATE INDEX venue_trades_market ON venue_trades (market, slot);
-- LiquidityChanged: added = 1 for LP_ADD, 0 for LP_WITHDRAW.
CREATE TABLE venue_liquidity (
  signature TEXT NOT NULL,
  ord INTEGER NOT NULL,
  market TEXT NOT NULL,
  added SMALLINT NOT NULL,
  usdc TEXT NOT NULL,
  lp TEXT NOT NULL,
  total_lp TEXT NOT NULL,
  reserves TEXT NOT NULL,
  slot BIGINT NOT NULL,
  block_time BIGINT,
  PRIMARY KEY (signature, ord)
);
CREATE INDEX venue_liquidity_market ON venue_liquidity (market, slot);
-- Resolved (kind 'resolved', winner, resolved_by 1 admin / 2 vote / 3 committee) and Cancelled (kind 'cancelled').
CREATE TABLE venue_outcomes (
  signature TEXT NOT NULL,
  ord INTEGER NOT NULL,
  market TEXT NOT NULL,
  kind TEXT NOT NULL,
  winner SMALLINT,
  resolved_by SMALLINT,
  slot BIGINT NOT NULL,
  block_time BIGINT,
  PRIMARY KEY (signature, ord)
);
CREATE INDEX venue_outcomes_market ON venue_outcomes (market, slot);
-- Every venue log event in order, known or not (unknown ones keep their raw bytes): the audit trail.
CREATE TABLE venue_events (
  signature TEXT NOT NULL,
  ord INTEGER NOT NULL,
  name TEXT NOT NULL,
  known SMALLINT NOT NULL,
  market TEXT,
  data TEXT NOT NULL,
  slot BIGINT NOT NULL,
  block_time BIGINT,
  PRIMARY KEY (signature, ord)
);
CREATE INDEX venue_events_market ON venue_events (market, slot);
CREATE INDEX venue_events_name ON venue_events (name, slot);
-- POST /v1/venue/metadata: the canonical JSON (the exact bytes whose sha256 is the market's metadata_hash).
CREATE TABLE venue_metadata (
  hash TEXT PRIMARY KEY,
  market_id TEXT NOT NULL,
  market TEXT NOT NULL,
  body TEXT NOT NULL,
  category INTEGER NOT NULL,
  created_at BIGINT NOT NULL
);
CREATE INDEX venue_metadata_market ON venue_metadata (market);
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
