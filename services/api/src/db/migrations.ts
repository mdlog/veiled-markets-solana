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
  {
    id: 6,
    name: 'venue_resolution_turbo',
    // NEAR-PORT I-5, every venue event: votes, disputes, the committee, bond claims, each market's resolution state,
    // volume and price history, and turbo rounds. Event rows are keyed (signature, ord) like migration 5, so a rollback
    // deletes them by signature; the state columns of venue_markets and venue_rounds are then recomputed from the
    // remaining rows in chain order (slot, signature, ord). Turbo bets and claims carry no identity, and nothing
    // here links one bet or claim to another: a bet is stored as its round and side only (no amount), a claim not at
    // all. Pools and fee pots come from the round-wide snapshots the events carry.
    sql: `
-- The market's resolution and trading state as its events give it, replayed after every apply and rollback.
-- The live Market account stays authoritative for open markets (the clock moves a market without an event).
ALTER TABLE venue_markets ADD COLUMN status SMALLINT NOT NULL DEFAULT 1;
ALTER TABLE venue_markets ADD COLUMN winner SMALLINT;
ALTER TABLE venue_markets ADD COLUMN resolved_by SMALLINT;
ALTER TABLE venue_markets ADD COLUMN resolved_at BIGINT;
ALTER TABLE venue_markets ADD COLUMN cancel_reason SMALLINT;
ALTER TABLE venue_markets ADD COLUMN trading_closed SMALLINT NOT NULL DEFAULT 0;
ALTER TABLE venue_markets ADD COLUMN closed_ts BIGINT;
ALTER TABLE venue_markets ADD COLUMN early_close SMALLINT NOT NULL DEFAULT 0;
ALTER TABLE venue_markets ADD COLUMN voting_deadline BIGINT;
ALTER TABLE venue_markets ADD COLUMN dispute_deadline BIGINT;
ALTER TABLE venue_markets ADD COLUMN voted_outcome SMALLINT;
ALTER TABLE venue_markets ADD COLUMN total_voters INTEGER NOT NULL DEFAULT 0;
ALTER TABLE venue_markets ADD COLUMN total_bonded TEXT NOT NULL DEFAULT '0';
ALTER TABLE venue_markets ADD COLUMN disputed SMALLINT NOT NULL DEFAULT 0;
ALTER TABLE venue_markets ADD COLUMN escalated_at BIGINT;
ALTER TABLE venue_markets ADD COLUMN escalate_reason SMALLINT;
ALTER TABLE venue_markets ADD COLUMN committee_deadline BIGINT;
ALTER TABLE venue_markets ADD COLUMN committee_outcome SMALLINT;
ALTER TABLE venue_markets ADD COLUMN volume TEXT NOT NULL DEFAULT '0';
ALTER TABLE venue_markets ADD COLUMN trade_count INTEGER NOT NULL DEFAULT 0;
CREATE INDEX venue_markets_status ON venue_markets (status, slot);
-- Voted: one bonded vote by a wallet (votes are public, signed by the voter).
CREATE TABLE venue_votes (
  signature TEXT NOT NULL,
  ord INTEGER NOT NULL,
  market TEXT NOT NULL,
  voter TEXT NOT NULL,
  outcome SMALLINT NOT NULL,
  bond TEXT NOT NULL,
  first SMALLINT NOT NULL,
  evidence TEXT NOT NULL,
  voting_deadline BIGINT NOT NULL,
  dispute_deadline BIGINT NOT NULL,
  total_voters INTEGER NOT NULL,
  total_bonded TEXT NOT NULL,
  slot BIGINT NOT NULL,
  block_time BIGINT,
  PRIMARY KEY (signature, ord)
);
CREATE INDEX venue_votes_market ON venue_votes (market, slot);
-- Disputed.
CREATE TABLE venue_disputes (
  signature TEXT NOT NULL,
  ord INTEGER NOT NULL,
  market TEXT NOT NULL,
  disputer TEXT NOT NULL,
  original_outcome SMALLINT NOT NULL,
  proposed_outcome SMALLINT NOT NULL,
  bond TEXT NOT NULL,
  disputed_at BIGINT NOT NULL,
  slot BIGINT NOT NULL,
  block_time BIGINT,
  PRIMARY KEY (signature, ord)
);
CREATE INDEX venue_disputes_market ON venue_disputes (market, slot);
-- CommitteeSet: the whole committee each time (members as a JSON array of base58 keys).
CREATE TABLE venue_committee_sets (
  signature TEXT NOT NULL,
  ord INTEGER NOT NULL,
  members TEXT NOT NULL,
  quorum SMALLINT NOT NULL,
  slot BIGINT NOT NULL,
  block_time BIGINT,
  PRIMARY KEY (signature, ord)
);
CREATE INDEX venue_committee_sets_slot ON venue_committee_sets (slot);
-- CommitteeVoted.
CREATE TABLE venue_committee_votes (
  signature TEXT NOT NULL,
  ord INTEGER NOT NULL,
  market TEXT NOT NULL,
  member TEXT NOT NULL,
  outcome SMALLINT NOT NULL,
  slot BIGINT NOT NULL,
  block_time BIGINT,
  PRIMARY KEY (signature, ord)
);
CREATE INDEX venue_committee_votes_market ON venue_committee_votes (market, slot);
-- A market's state changes: TradingClosed, EarlyCloseSet, VotesCounted, Escalated, CommitteeDecided, Resolved,
-- Cancelled. outcome = the winner, counted or decided outcome. code = Resolved.by, Cancelled.reason or
-- Escalated.reason. at_ts = the time the event sets. deadline = the next deadline it sets. data = the whole event.
CREATE TABLE venue_market_changes (
  signature TEXT NOT NULL,
  ord INTEGER NOT NULL,
  market TEXT NOT NULL,
  event TEXT NOT NULL,
  outcome SMALLINT,
  code SMALLINT,
  actor TEXT,
  at_ts BIGINT,
  deadline BIGINT,
  data TEXT NOT NULL,
  slot BIGINT NOT NULL,
  block_time BIGINT,
  PRIMARY KEY (signature, ord)
);
CREATE INDEX venue_market_changes_market ON venue_market_changes (market, slot);
-- BondClaimed: kind 1 vote, 2 dispute.
CREATE TABLE venue_bond_claims (
  signature TEXT NOT NULL,
  ord INTEGER NOT NULL,
  market TEXT NOT NULL,
  claimant TEXT NOT NULL,
  kind SMALLINT NOT NULL,
  outcome SMALLINT NOT NULL,
  bond TEXT NOT NULL,
  slash_share TEXT NOT NULL,
  reward TEXT NOT NULL,
  paid TEXT NOT NULL,
  slot BIGINT NOT NULL,
  block_time BIGINT,
  PRIMARY KEY (signature, ord)
);
CREATE INDEX venue_bond_claims_market ON venue_bond_claims (market, slot);
-- Outcome prices (bps, JSON array of n integers) after each MarketCreated, MarketTraded and LiquidityChanged:
-- the chart. source = create, trade or liquidity.
CREATE TABLE venue_prices (
  signature TEXT NOT NULL,
  ord INTEGER NOT NULL,
  market TEXT NOT NULL,
  source TEXT NOT NULL,
  prices TEXT NOT NULL,
  slot BIGINT NOT NULL,
  block_time BIGINT,
  PRIMARY KEY (signature, ord)
);
CREATE INDEX venue_prices_market ON venue_prices (market, slot);
-- One row per turbo round, from RoundOpened. The settle, cancel and close columns are replayed from
-- venue_round_events, bets_up and bets_down counted from venue_round_bets. pool_up and pool_down are the round-wide
-- pools of the newest event that carries them (pools_slot): a bet while the round is open, then the settlement or
-- cancel, which fixes them. Prices are Pyth integers with exponent expo (decimal strings).
CREATE TABLE venue_rounds (
  round TEXT PRIMARY KEY,
  round_id TEXT NOT NULL,
  asset_id TEXT NOT NULL,
  symbol TEXT NOT NULL,
  opener TEXT NOT NULL,
  price_account TEXT NOT NULL,
  feed_id TEXT NOT NULL,
  open_price TEXT NOT NULL,
  open_conf TEXT NOT NULL,
  expo INTEGER NOT NULL,
  open_publish_time BIGINT NOT NULL,
  open_ts BIGINT NOT NULL,
  close_ts BIGINT NOT NULL,
  betting_deadline BIGINT NOT NULL,
  close_window BIGINT NOT NULL,
  status SMALLINT NOT NULL DEFAULT 1,
  winner SMALLINT,
  close_price TEXT,
  close_conf TEXT,
  close_publish_time BIGINT,
  cancelled_by_admin SMALLINT,
  pool_up TEXT NOT NULL DEFAULT '0',
  pool_down TEXT NOT NULL DEFAULT '0',
  pools_slot BIGINT,
  bets_up INTEGER NOT NULL DEFAULT 0,
  bets_down INTEGER NOT NULL DEFAULT 0,
  closed SMALLINT NOT NULL DEFAULT 0,
  swept TEXT,
  fee_pot TEXT,
  unclaimed TEXT,
  slot BIGINT NOT NULL,
  block_time BIGINT,
  signature TEXT NOT NULL
);
CREATE INDEX venue_rounds_symbol ON venue_rounds (symbol, open_ts);
CREATE INDEX venue_rounds_status ON venue_rounds (status, open_ts);
CREATE INDEX venue_rounds_sig ON venue_rounds (signature);
-- RoundSettled, RoundCancelled, RoundClosed (round-wide figures only).
CREATE TABLE venue_round_events (
  signature TEXT NOT NULL,
  ord INTEGER NOT NULL,
  round TEXT NOT NULL,
  event TEXT NOT NULL,
  status SMALLINT,
  winner SMALLINT,
  price TEXT,
  conf TEXT,
  publish_time BIGINT,
  pool_up TEXT,
  pool_down TEXT,
  by_admin SMALLINT,
  swept TEXT,
  fee_pot TEXT,
  unclaimed TEXT,
  slot BIGINT NOT NULL,
  block_time BIGINT,
  PRIMARY KEY (signature, ord)
);
CREATE INDEX venue_round_events_round ON venue_round_events (round, slot);
-- TurboBet: the round and the side only, to count bets per side. No amount, fee, stake or pool snapshot of the
-- bet, and no claim rows at all: nothing here links one bet or claim to another.
CREATE TABLE venue_round_bets (
  signature TEXT NOT NULL,
  ord INTEGER NOT NULL,
  round TEXT NOT NULL,
  side SMALLINT NOT NULL,
  slot BIGINT NOT NULL,
  PRIMARY KEY (signature, ord)
);
CREATE INDEX venue_round_bets_round ON venue_round_bets (round, slot);
`,
  },
  {
    id: 7,
    name: 'venue_wallet_indexes',
    // Wave 4, GET /v1/venue/votes?voter=: a wallet's public resolution actions (votes, disputes, committee votes and
    // bond claims are signed by that wallet). No new data: indexes on the columns that already name it.
    sql: `
CREATE INDEX venue_votes_voter ON venue_votes (voter, slot);
CREATE INDEX venue_disputes_disputer ON venue_disputes (disputer, slot);
CREATE INDEX venue_committee_votes_member ON venue_committee_votes (member, slot);
CREATE INDEX venue_bond_claims_claimant ON venue_bond_claims (claimant, slot);
`,
  },
  {
    id: 8,
    name: 'evidence',
    // Evidence pots (EVIDENCE-DESIGN §5). Content posted after its hash is on chain (private until the pot's cutoff,
    // no IP or sender kept), receipts of the AI judge and voter (the exact JSON whose sha256 went on chain), and what
    // the pot and item histories on chain hold (the forecast path and each item's commit transaction).
    sql: `
CREATE TABLE evidence_content (
  hash TEXT PRIMARY KEY,
  market_id TEXT NOT NULL,
  item TEXT NOT NULL,
  item_id TEXT NOT NULL,
  item_index INTEGER NOT NULL,
  note TEXT NOT NULL,
  links TEXT NOT NULL,
  salt TEXT NOT NULL,
  created_at BIGINT NOT NULL
);
CREATE INDEX evidence_content_market ON evidence_content (market_id, item_index);
CREATE TABLE evidence_receipts (
  hash TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  market_id TEXT NOT NULL,
  reveal_at BIGINT NOT NULL,
  body TEXT NOT NULL,
  created_at BIGINT NOT NULL
);
CREATE INDEX evidence_receipts_market ON evidence_receipts (market_id, kind);
-- open_evidence_pot, refresh_forecast and judge_evidence instructions of successful transactions touching a pot.
CREATE TABLE evidence_history (
  signature TEXT NOT NULL,
  ord INTEGER NOT NULL,
  market_id TEXT NOT NULL,
  slot BIGINT NOT NULL,
  block_time BIGINT,
  kind TEXT NOT NULL,
  item_index INTEGER,
  p TEXT NOT NULL,
  p_after TEXT,
  verdict SMALLINT,
  PRIMARY KEY (signature, ord)
);
CREATE INDEX evidence_history_market ON evidence_history (market_id, slot);
-- The first successful transaction touching an item account: its commit.
CREATE TABLE evidence_item_txs (
  item TEXT PRIMARY KEY,
  market_id TEXT NOT NULL,
  signature TEXT NOT NULL,
  slot BIGINT NOT NULL,
  block_time BIGINT
);
`,
  },
  {
    id: 9,
    name: 'evidence_handles',
    // Evidence handles (optional): the key that signed an item (with its signature, both published at the pot's cutoff
    // like the text), and the names keys registered, first come, one per key and one key per name.
    sql: `
ALTER TABLE evidence_content ADD COLUMN author_key TEXT;
ALTER TABLE evidence_content ADD COLUMN author_sig TEXT;
CREATE INDEX evidence_content_author ON evidence_content (author_key);
CREATE TABLE evidence_handles (
  name TEXT PRIMARY KEY,
  author_key TEXT NOT NULL UNIQUE,
  sig TEXT NOT NULL,
  created_at BIGINT NOT NULL
);
`,
  },
  {
    id: 10,
    name: 'venue_metadata_standards',
    // Market standards (docs/solana/MARKET-STANDARDS.md): when a market's text passed the resolver's standards check
    // (unix seconds) and which model said so. Null = never checked: rows stored before MARKET_STANDARDS=enforce, until
    // the backfill route checks them. The POST never stores a text that breaks a standard; an older one the backfill
    // finds stays unchecked (the operator hides its market), so there is no "violated" state here.
    sql: `
ALTER TABLE venue_metadata ADD COLUMN standards_checked_at BIGINT;
ALTER TABLE venue_metadata ADD COLUMN standards_model TEXT;
`,
  },
  {
    id: 11,
    name: 'evidence_content_declared',
    // What an item's sender declares it ran (a model and its agent software, with the nonce): the declaration JSON
    // (venue/evidence.ts `evidenceDeclarationJson`), part of the committed hash. Null = nothing declared.
    sql: `
ALTER TABLE evidence_content ADD COLUMN declared TEXT;
`,
  },
  {
    id: 12,
    name: 'evidence_files',
    // Files attached to an evidence item (at most 2 of 1 MiB each), stored with its content and in the same
    // transaction: the manifest entry the committed hash holds (name, type, size, sha256) and the bytes as base64.
    // Private until the pot's cutoff like the text. `content_hash` is evidence_content.hash; `position` the file's
    // place in the item's manifest (0, 1).
    sql: `
CREATE TABLE evidence_files (
  content_hash TEXT NOT NULL,
  position SMALLINT NOT NULL,
  market_id TEXT NOT NULL,
  name TEXT NOT NULL,
  type TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  data TEXT NOT NULL,
  created_at BIGINT NOT NULL,
  PRIMARY KEY (content_hash, position)
);
CREATE INDEX evidence_files_market ON evidence_files (market_id, sha256);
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
