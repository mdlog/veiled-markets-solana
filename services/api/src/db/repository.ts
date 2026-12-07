// The service's single storage interface. One implementation over SqlDriver serves both SQLite (dev/tests) and
// Postgres (deployment). Everything stored here is public chain data or relayer bookkeeping: no IPs, no secrets.
import { migrate } from './migrations.js';
import { openDriver, type Queryable, type SqlDriver } from './driver.js';
import { venueMath, type VenueReserves } from '../sdk.js';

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
  /**
   * Unix seconds of the block the leaf's transaction landed in (txs.block_time, as getTransaction gave it); null
   * when the RPC did not give one.
   */
  blockTime: number | null;
  finalized: boolean;
}

/** A public deposit as its `Deposited` event gives it. */
export interface PoolDepositRow {
  /** Unix seconds of its block. */
  blockTime: number;
  depositor: string;
  /** Micro-USDC. */
  amount: string;
}

export interface IndexedTx {
  signature: string;
  slot: number;
  blockTime: number | null;
  finalized: boolean;
  leaves: Omit<LeafRow, 'slot' | 'signature' | 'blockTime' | 'finalized'>[];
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
  // Migration 6 (every other venue event); the parser always fills them, absent = none.
  votes?: {
    ord: number; market: string; voter: string; outcome: number; bond: string; first: boolean; evidence: string; votingDeadline: number;
    disputeDeadline: number; totalVoters: number; totalBonded: string;
  }[];
  disputes?: { ord: number; market: string; disputer: string; originalOutcome: number; proposedOutcome: number; bond: string; disputedAt: number }[];
  committeeSets?: { ord: number; members: string[]; quorum: number }[];
  committeeVotes?: { ord: number; market: string; member: string; outcome: number }[];
  /** TradingClosed, EarlyCloseSet, VotesCounted, Escalated, CommitteeDecided, Resolved, Cancelled. */
  changes?: {
    ord: number; market: string; event: string; outcome: number | null; code: number | null; actor: string | null; atTs: number | null;
    deadline: number | null; data: unknown;
  }[];
  bondClaims?: {
    ord: number; market: string; claimant: string; kind: number; outcome: number; bond: string; slashShare: string; reward: string; paid: string;
  }[];
  /** RoundOpened. */
  rounds?: {
    round: string; roundId: string; assetId: string; symbol: string; opener: string; priceAccount: string; feedId: string; openPrice: string;
    openConf: string; expo: number; openPublishTime: number; openTs: number; closeTs: number; bettingDeadline: number; closeWindow: number;
  }[];
  /** RoundSettled, RoundCancelled, RoundClosed. */
  roundEvents?: {
    ord: number; round: string; event: string; status: number | null; winner: number | null; price: string | null; conf: string | null;
    publishTime: number | null; poolUp: string | null; poolDown: string | null; byAdmin: boolean | null; swept: string | null;
    feePot: string | null; unclaimed: string | null;
  }[];
  /** TurboBet: the side is stored (to count bets per side); the round-wide pools after it only update the round row. */
  roundBets?: { ord: number; round: string; side: number; poolUp: string; poolDown: string }[];
}

/** A venue market's state as its indexed events give it (migration 6). Times are unix seconds. */
export interface IndexedVenueState {
  market: string;
  /** Outcomes (from MarketCreated). */
  n: number;
  status: number;
  winner: number | null;
  resolvedBy: number | null;
  resolvedAt: number | null;
  cancelReason: number | null;
  tradingClosed: boolean;
  closedTs: number | null;
  earlyClose: boolean;
  votingDeadline: number | null;
  disputeDeadline: number | null;
  votedOutcome: number | null;
  totalVoters: number;
  totalBonded: string;
  disputed: boolean;
  escalatedAt: number | null;
  escalateReason: number | null;
  committeeDeadline: number | null;
  committeeOutcome: number | null;
  volume: string;
  tradeCount: number;
}

export interface VenueVoteRow {
  signature: string;
  voter: string;
  outcome: number;
  bond: string;
  first: boolean;
  evidence: string;
  slot: number;
  blockTime: number | null;
}

export interface VenueDisputeRow {
  signature: string;
  disputer: string;
  originalOutcome: number;
  proposedOutcome: number;
  bond: string;
  disputedAt: number;
  slot: number;
  blockTime: number | null;
}

export interface VenueCommitteeVoteRow {
  signature: string;
  member: string;
  outcome: number;
  slot: number;
  blockTime: number | null;
}

export interface VenueChangeRow {
  signature: string;
  event: string;
  outcome: number | null;
  code: number | null;
  actor: string | null;
  atTs: number | null;
  deadline: number | null;
  slot: number;
  blockTime: number | null;
}

export interface VenuePriceRow {
  source: 'create' | 'trade' | 'liquidity';
  /** Per outcome, bps (they sum to 10,000 up to rounding). */
  pricesBps: number[];
  slot: number;
  blockTime: number | null;
  signature: string;
}

/** A turbo round as the index holds it (migration 6). Prices are Pyth or Chainlink integers, exponent `expo`. */
export interface IndexedRound {
  round: string;
  roundId: string;
  assetId: string;
  symbol: string;
  opener: string;
  priceAccount: string;
  feedId: string;
  openPrice: string;
  openConf: string;
  expo: number;
  openPublishTime: number;
  openTs: number;
  closeTs: number;
  bettingDeadline: number;
  closeWindow: number;
  status: number;
  winner: number | null;
  closePrice: string | null;
  closeConf: string | null;
  closePublishTime: number | null;
  cancelledByAdmin: boolean | null;
  poolUp: string;
  poolDown: string;
  betsUp: number;
  betsDown: number;
  closed: boolean;
  swept: string | null;
  feePot: string | null;
  unclaimed: string | null;
  slot: number;
  blockTime: number | null;
}

/** A venue_trades row as the repository returns it. */
function tradeRow(r: Record<string, unknown>): VenueTradeRow {
  return {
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
  };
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

/** One row of a market's activity: a MarketTraded (buy, sell) or a LiquidityChanged (lp_add, lp_withdraw). */
export interface VenueActivityRow {
  signature: string;
  ord: number;
  kind: 'buy' | 'sell' | 'lp_add' | 'lp_withdraw';
  /** The outcome traded (null for LP). */
  outcome: number | null;
  usdc: string;
  /** Shares bought or sold (null for LP). */
  shares: string | null;
  /** LP units minted or burned, and the market's LP total after (null for trades). */
  lp: string | null;
  totalLp: string | null;
  /** Trade fees (null for LP). */
  fees: { protocol: string; creator: string; lp: string } | null;
  reserves: string[];
  slot: number;
  blockTime: number | null;
}

/** Where a page of activity starts: rows strictly older than this position (slot, then signature and ord). */
export interface ActivityCursor {
  slot: number;
  signature?: string;
  ord?: number;
}

/** A wallet's public resolution actions on one market (`/v1/venue/votes?voter=`). */
export interface VoterVoteRow extends VenueVoteRow {
  market: string;
}
export interface VoterDisputeRow extends VenueDisputeRow {
  market: string;
}
export interface VoterCommitteeVoteRow {
  market: string;
  signature: string;
  member: string;
  outcome: number;
  slot: number;
  blockTime: number | null;
}
export interface VoterBondClaimRow {
  signature: string;
  market: string;
  kind: number;
  outcome: number;
  bond: string;
  slashShare: string;
  reward: string;
  paid: string;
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
  /** Market standards (migration 10): unix seconds the text passed the check; null = never checked. */
  standardsCheckedAt: number | null;
  /** The model that checked it (null = never checked). */
  standardsModel: string | null;
}

/** What `putVenueMetadata` takes: the standards fields only when the text was checked before it was stored. */
export type NewVenueMetadata = Omit<VenueMetadataRow, 'createdAt' | 'standardsCheckedAt' | 'standardsModel'> &
  Partial<Pick<VenueMetadataRow, 'standardsCheckedAt' | 'standardsModel'>>;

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
    const at = [tx.slot, tx.blockTime];
    for (const x of v.votes ?? []) {
      await q.run(
        'INSERT INTO venue_votes (signature, ord, market, voter, outcome, bond, first, evidence, voting_deadline, dispute_deadline, total_voters, total_bonded, slot, block_time) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) ON CONFLICT (signature, ord) DO NOTHING',
        [tx.signature, x.ord, x.market, x.voter, x.outcome, x.bond, x.first ? 1 : 0, x.evidence, x.votingDeadline, x.disputeDeadline, x.totalVoters, x.totalBonded, ...at],
      );
    }
    for (const x of v.disputes ?? []) {
      await q.run(
        'INSERT INTO venue_disputes (signature, ord, market, disputer, original_outcome, proposed_outcome, bond, disputed_at, slot, block_time) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) ON CONFLICT (signature, ord) DO NOTHING',
        [tx.signature, x.ord, x.market, x.disputer, x.originalOutcome, x.proposedOutcome, x.bond, x.disputedAt, ...at],
      );
    }
    for (const x of v.committeeSets ?? []) {
      await q.run(
        'INSERT INTO venue_committee_sets (signature, ord, members, quorum, slot, block_time) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (signature, ord) DO NOTHING',
        [tx.signature, x.ord, JSON.stringify(x.members), x.quorum, ...at],
      );
    }
    for (const x of v.committeeVotes ?? []) {
      await q.run(
        'INSERT INTO venue_committee_votes (signature, ord, market, member, outcome, slot, block_time) VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (signature, ord) DO NOTHING',
        [tx.signature, x.ord, x.market, x.member, x.outcome, ...at],
      );
    }
    for (const x of v.changes ?? []) {
      await q.run(
        'INSERT INTO venue_market_changes (signature, ord, market, event, outcome, code, actor, at_ts, deadline, data, slot, block_time) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) ON CONFLICT (signature, ord) DO NOTHING',
        [tx.signature, x.ord, x.market, x.event, x.outcome, x.code, x.actor, x.atTs, x.deadline, json(x.data), ...at],
      );
    }
    for (const x of v.bondClaims ?? []) {
      await q.run(
        'INSERT INTO venue_bond_claims (signature, ord, market, claimant, kind, outcome, bond, slash_share, reward, paid, slot, block_time) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) ON CONFLICT (signature, ord) DO NOTHING',
        [tx.signature, x.ord, x.market, x.claimant, x.kind, x.outcome, x.bond, x.slashShare, x.reward, x.paid, ...at],
      );
    }
    for (const r of v.rounds ?? []) {
      await q.run(
        'INSERT INTO venue_rounds (round, round_id, asset_id, symbol, opener, price_account, feed_id, open_price, open_conf, expo, open_publish_time, open_ts, close_ts, betting_deadline, close_window, slot, block_time, signature) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18) ON CONFLICT (round) DO NOTHING',
        [r.round, r.roundId, r.assetId, r.symbol, r.opener, r.priceAccount, r.feedId, r.openPrice, r.openConf, r.expo, r.openPublishTime, r.openTs, r.closeTs, r.bettingDeadline, r.closeWindow, ...at, tx.signature],
      );
    }
    for (const x of v.roundEvents ?? []) {
      await q.run(
        'INSERT INTO venue_round_events (signature, ord, round, event, status, winner, price, conf, publish_time, pool_up, pool_down, by_admin, swept, fee_pot, unclaimed, slot, block_time) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17) ON CONFLICT (signature, ord) DO NOTHING',
        [tx.signature, x.ord, x.round, x.event, x.status, x.winner, x.price, x.conf, x.publishTime, x.poolUp, x.poolDown, x.byAdmin === null ? null : x.byAdmin ? 1 : 0, x.swept, x.feePot, x.unclaimed, ...at],
      );
    }
    for (const x of v.roundBets ?? []) {
      await q.run('INSERT INTO venue_round_bets (signature, ord, round, side, slot) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (signature, ord) DO NOTHING', [
        tx.signature, x.ord, x.round, x.side, tx.slot,
      ]);
      // The round-wide pools after the bet, unless a newer event already set them (the indexers may apply out of order).
      await q.run(
        'UPDATE venue_rounds SET pool_up = $1, pool_down = $2, pools_slot = $3 WHERE round = $4 AND status = 1 AND (pools_slot IS NULL OR pools_slot <= $3)',
        [x.poolUp, x.poolDown, tx.slot, x.round],
      );
    }
    // Price points: creation (the program splits the liquidity evenly), then the reserves after each trade or LP change.
    const nOf = new Map(v.markets.map((m) => [m.market, m.n]));
    const prices: { ord: number; market: string; source: string; reserves: string[] }[] = [
      ...v.markets.map((m) => ({
        ord: v.events.findIndex((e) => e.name === 'MarketCreated' && e.market === m.market),
        market: m.market,
        source: 'create',
        reserves: Array.from({ length: m.n }, () => (BigInt(m.liquidity) / BigInt(m.n)).toString()),
      })),
      ...v.trades.map((t) => ({ ord: t.ord, market: t.market, source: 'trade', reserves: t.reserves })),
      ...v.liquidity.map((l) => ({ ord: l.ord, market: l.market, source: 'liquidity', reserves: l.reserves })),
    ];
    for (const p of prices) {
      const n = nOf.get(p.market) ?? (await this.venueMarketN(q, p.market));
      // A trade of a market whose creation is not indexed (yet): its price row is added when the creation arrives.
      if (n === null || p.ord < 0) continue;
      await this.putPrice(q, tx.signature, p.ord, p.market, p.source, p.reserves, n, tx.slot, tx.blockTime);
    }
    const markets = new Set([...v.events.map((e) => e.market)].filter((m): m is string => m !== null));
    for (const m of markets) await this.refreshVenueMarket(q, m);
    for (const r of new Set([...(v.rounds ?? []).map((x) => x.round), ...(v.roundEvents ?? []).map((x) => x.round), ...(v.roundBets ?? []).map((x) => x.round)])) {
      await this.refreshVenueRound(q, r);
    }
  }

  private async venueMarketN(q: Queryable, market: string): Promise<number | null> {
    const [r] = await q.all('SELECT n FROM venue_markets WHERE market = $1', [market]);
    return r ? n(r.n) : null;
  }

  private async putPrice(
    q: Queryable, signature: string, ord: number, market: string, source: string, reserves: readonly string[], count: number, slot: number,
    blockTime: number | null,
  ): Promise<void> {
    const r = [0, 1, 2, 3].map((i) => BigInt(reserves[i] ?? 0)) as VenueReserves;
    let bps: number[];
    try {
      bps = venueMath.pricesBps(r, count).map(Number);
    } catch {
      return; // reserves the FPMM cannot price (never on chain): no point rather than a made-up one
    }
    await q.run(
      'INSERT INTO venue_prices (signature, ord, market, source, prices, slot, block_time) VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (signature, ord) DO NOTHING',
      [signature, ord, market, source, JSON.stringify(bps), slot, blockTime],
    );
  }

  /**
   * Recomputes a venue market's state columns from its indexed events, in chain order: what one apply or rollback
   * changed is never patched in place, so the two indexers (veiled and venue addresses) may store transactions in any
   * order and a rollback leaves the state the remaining events give. Also adds the price points of trades indexed
   * before the market's creation, and the volume and trade count.
   */
  private async refreshVenueMarket(q: Queryable, market: string): Promise<void> {
    const [row] = await q.all('SELECT n FROM venue_markets WHERE market = $1', [market]);
    if (!row) return;
    const count = n(row.n);
    const missing = await q.all(
      `SELECT x.signature, x.ord, x.reserves, x.slot, x.block_time, x.src FROM (
         SELECT signature, ord, reserves, slot, block_time, 'trade' AS src FROM venue_trades WHERE market = $1
         UNION ALL SELECT signature, ord, reserves, slot, block_time, 'liquidity' AS src FROM venue_liquidity WHERE market = $1
       ) x LEFT JOIN venue_prices p ON p.signature = x.signature AND p.ord = x.ord WHERE p.signature IS NULL LIMIT 1000`,
      [market],
    );
    for (const t of missing) {
      await this.putPrice(q, String(t.signature), n(t.ord), market, String(t.src), JSON.parse(String(t.reserves)) as string[], count, n(t.slot), nn(t.block_time));
    }

    // Votes and disputes are bounded by the program (≤ 255 voters, one dispute); state changes are a handful.
    type Ev = { slot: number; sig: string; ord: number; kind: string; r: Record<string, unknown> };
    const evs: Ev[] = [];
    const load = async (kind: string, sql: string) => {
      for (const r of await q.all(sql, [market])) evs.push({ slot: n(r.slot), sig: String(r.signature), ord: n(r.ord), kind: kind === 'change' ? String(r.event) : kind, r });
    };
    await load('Voted', 'SELECT * FROM venue_votes WHERE market = $1 ORDER BY slot, signature, ord LIMIT 1000');
    await load('Disputed', 'SELECT * FROM venue_disputes WHERE market = $1 ORDER BY slot, signature, ord LIMIT 100');
    await load('change', 'SELECT * FROM venue_market_changes WHERE market = $1 ORDER BY slot, signature, ord LIMIT 1000');
    evs.sort((a, b) => a.slot - b.slot || (a.sig < b.sig ? -1 : a.sig > b.sig ? 1 : 0) || a.ord - b.ord);

    const st = {
      status: 1, winner: null as number | null, resolvedBy: null as number | null, resolvedAt: null as number | null,
      cancelReason: null as number | null, tradingClosed: 0, closedTs: null as number | null, earlyClose: 0,
      votingDeadline: null as number | null, disputeDeadline: null as number | null, votedOutcome: null as number | null, totalVoters: 0,
      totalBonded: '0', disputed: 0, escalatedAt: null as number | null, escalateReason: null as number | null,
      committeeDeadline: null as number | null, committeeOutcome: null as number | null,
    };
    const final = () => st.status === 3 || st.status === 4;
    for (const e of evs) {
      const r = e.r;
      switch (e.kind) {
        case 'TradingClosed':
          st.tradingClosed = 1;
          st.closedTs = nn(r.at_ts);
          if (st.status === 1) st.status = 2;
          break;
        case 'EarlyCloseSet':
          st.earlyClose = n(r.code);
          break;
        case 'Voted':
          st.votingDeadline = n(r.voting_deadline);
          st.disputeDeadline = n(r.dispute_deadline);
          st.totalVoters = n(r.total_voters);
          st.totalBonded = String(r.total_bonded);
          if (!final()) st.status = 5;
          break;
        case 'VotesCounted': {
          const o = n(r.outcome);
          st.votedOutcome = o >= 1 ? o : null;
          st.disputeDeadline = nn(r.deadline);
          const d = JSON.parse(String(r.data)) as { totalVoters?: number; totalBonded?: string };
          if (d.totalVoters !== undefined) st.totalVoters = Number(d.totalVoters);
          if (d.totalBonded !== undefined) st.totalBonded = String(d.totalBonded);
          // A tie (outcome 0) goes straight to the committee (R-5): Escalated follows.
          if (!final()) st.status = o >= 1 ? 6 : 7;
          break;
        }
        case 'Disputed':
          st.disputed = 1;
          if (!final()) st.status = 7;
          break;
        case 'Escalated':
          st.escalatedAt = nn(r.at_ts);
          st.escalateReason = nn(r.code);
          st.committeeDeadline = nn(r.deadline);
          if (!final()) st.status = 7;
          break;
        case 'CommitteeDecided':
          st.committeeOutcome = nn(r.outcome);
          break;
        case 'Resolved':
          st.status = 3;
          st.winner = nn(r.outcome);
          st.resolvedBy = nn(r.code);
          // A Stage 1 payload has no resolved_at; 0 is the program's "not set".
          st.resolvedAt = nn(r.at_ts) || null;
          break;
        case 'Cancelled':
          st.status = 4;
          st.cancelReason = nn(r.code);
          break;
        default:
          break;
      }
    }
    const [stats] = await q.all('SELECT COUNT(*) AS c, SUM(CAST(usdc AS BIGINT)) AS v FROM venue_trades WHERE market = $1', [market]);
    await q.run(
      `UPDATE venue_markets SET status = $1, winner = $2, resolved_by = $3, resolved_at = $4, cancel_reason = $5, trading_closed = $6, closed_ts = $7,
         early_close = $8, voting_deadline = $9, dispute_deadline = $10, voted_outcome = $11, total_voters = $12, total_bonded = $13, disputed = $14,
         escalated_at = $15, escalate_reason = $16, committee_deadline = $17, committee_outcome = $18, volume = $19, trade_count = $20 WHERE market = $21`,
      [
        st.status, st.winner, st.resolvedBy, st.resolvedAt, st.cancelReason, st.tradingClosed, st.closedTs, st.earlyClose, st.votingDeadline,
        st.disputeDeadline, st.votedOutcome, st.totalVoters, st.totalBonded, st.disputed, st.escalatedAt, st.escalateReason, st.committeeDeadline,
        st.committeeOutcome, BigInt(String(stats?.v ?? 0)).toString(), n(stats?.c), market,
      ],
    );
  }

  /** Recomputes a round's settle / cancel / close columns and its bet counts from the indexed events (chain order). */
  private async refreshVenueRound(q: Queryable, round: string): Promise<void> {
    const [row] = await q.all('SELECT round FROM venue_rounds WHERE round = $1', [round]);
    if (!row) return;
    const evs = await q.all('SELECT * FROM venue_round_events WHERE round = $1 ORDER BY slot, signature, ord LIMIT 100', [round]);
    const st = {
      status: 1, winner: null as number | null, closePrice: null as string | null, closeConf: null as string | null,
      closePublishTime: null as number | null, byAdmin: null as number | null, closed: 0, swept: null as string | null,
      feePot: null as string | null, unclaimed: null as string | null, pools: null as [string, string, number] | null,
    };
    for (const r of evs) {
      if (r.event === 'RoundSettled') {
        st.status = n(r.status);
        st.winner = nn(r.winner);
        st.closePrice = s(r.price);
        st.closeConf = s(r.conf);
        st.closePublishTime = nn(r.publish_time);
        st.pools = [String(r.pool_up), String(r.pool_down), n(r.slot)];
      } else if (r.event === 'RoundCancelled') {
        st.status = 3;
        st.byAdmin = nn(r.by_admin);
        st.pools = [String(r.pool_up), String(r.pool_down), n(r.slot)];
      } else if (r.event === 'RoundClosed') {
        st.closed = 1;
        st.swept = s(r.swept);
        st.feePot = s(r.fee_pot);
        st.unclaimed = s(r.unclaimed);
      }
    }
    const counts = await q.all('SELECT side, COUNT(*) AS c FROM venue_round_bets WHERE round = $1 GROUP BY side', [round]);
    const bets = (side: number) => n(counts.find((c) => n(c.side) === side)?.c);
    await q.run(
      `UPDATE venue_rounds SET status = $1, winner = $2, close_price = $3, close_conf = $4, close_publish_time = $5, cancelled_by_admin = $6, closed = $7,
         swept = $8, fee_pot = $9, unclaimed = $10, bets_up = $11, bets_down = $12 WHERE round = $13`,
      [st.status, st.winner, st.closePrice, st.closeConf, st.closePublishTime, st.byAdmin, st.closed, st.swept, st.feePot, st.unclaimed, bets(1), bets(2), round],
    );
    // A settlement or cancel fixes the pools for good.
    if (st.pools) {
      await q.run('UPDATE venue_rounds SET pool_up = $1, pool_down = $2, pools_slot = $3 WHERE round = $4', [st.pools[0], st.pools[1], st.pools[2], round]);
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
      // The markets and rounds this transaction touched, before its rows go: their state is replayed without it.
      const touched = (await q.all('SELECT DISTINCT market FROM venue_events WHERE signature = $1 AND market IS NOT NULL', [signature])).map((r) => String(r.market));
      for (const t of [
        'leaves', 'roots', 'nullifiers', 'events', 'registered_markets',
        'venue_markets', 'venue_trades', 'venue_liquidity', 'venue_outcomes', 'venue_events',
        'venue_votes', 'venue_disputes', 'venue_committee_sets', 'venue_committee_votes', 'venue_market_changes', 'venue_bond_claims', 'venue_prices',
        'venue_rounds', 'venue_round_events', 'venue_round_bets', 'txs',
      ]) {
        await q.run(`DELETE FROM ${t} WHERE signature = $1`, [signature]);
      }
      for (const m of touched) {
        await this.refreshVenueMarket(q, m);
        await this.refreshVenueRound(q, m);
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
   * skips one. Each carries its transaction's finalized flag and block time (the same join on txs).
   */
  async leaves(from: number, limit: number, tree = 0): Promise<LeafRow[]> {
    const rows = await this.db.all(
      'SELECT l.*, t.finalized, t.block_time FROM leaves l JOIN txs t ON t.signature = l.signature WHERE l.tree = $1 AND l.idx >= $2 ORDER BY l.idx LIMIT $3',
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
        blockTime: nn(r.block_time),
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

  /**
   * The pool's deposits whose block time is `since` (unix seconds) or later, newest first: when each landed, the wallet
   * that made it and the amount, as its `Deposited` event says. A deposit is public and signed by that wallet.
   */
  async poolDeposits(since: number, limit: number): Promise<PoolDepositRow[]> {
    const rows = await this.db.all(
      "SELECT e.data AS data, t.block_time AS block_time FROM events e JOIN txs t ON t.signature = e.signature WHERE e.name = 'Deposited' AND t.block_time >= $1 ORDER BY t.block_time DESC, e.signature DESC LIMIT $2",
      [since, limit],
    );
    return rows.map((r) => {
      const d = JSON.parse(String(r.data)) as { depositor?: unknown; amount?: unknown };
      return { blockTime: n(r.block_time), depositor: String(d.depositor ?? ''), amount: String(d.amount ?? '0') };
    });
  }

  async lastEventAt(): Promise<number | null> {
    const [r] = await this.db.all('SELECT MAX(seen_at) AS m FROM txs');
    return nn(r?.m);
  }

  // ---- venue (NEAR-PORT §2.2) ----

  /** Stores posted metadata under its hash. Returns false when that hash was already stored (idempotent re-POST). */
  async putVenueMetadata(row: NewVenueMetadata): Promise<boolean> {
    const changed = await this.db.run(
      'INSERT INTO venue_metadata (hash, market_id, market, body, category, created_at, standards_checked_at, standards_model) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (hash) DO NOTHING',
      [row.hash, row.marketId, row.market, row.body, row.category, Date.now(), row.standardsCheckedAt ?? null, row.standardsModel ?? null],
    );
    return changed > 0;
  }

  /** Records that a stored text passed the market standards (the backfill); a row checked already is left as it is. */
  async markVenueMetadataChecked(hash: string, checkedAt: number, model: string): Promise<boolean> {
    const changed = await this.db.run(
      'UPDATE venue_metadata SET standards_checked_at = $2, standards_model = $3 WHERE hash = $1 AND standards_checked_at IS NULL',
      [hash, checkedAt, model],
    );
    return changed > 0;
  }

  /** Every stored text never checked against the market standards, by hash (the backfill's order and cursor). */
  async uncheckedVenueMetadata(): Promise<VenueMetadataRow[]> {
    const rows = await this.db.all('SELECT * FROM venue_metadata WHERE standards_checked_at IS NULL ORDER BY hash');
    return rows.map((r) => this.venueMetadataRow(r));
  }

  private venueMetadataRow(r: Record<string, unknown>): VenueMetadataRow {
    return {
      hash: String(r.hash),
      marketId: String(r.market_id),
      market: String(r.market),
      body: String(r.body),
      category: n(r.category),
      createdAt: n(r.created_at),
      standardsCheckedAt: nn(r.standards_checked_at),
      standardsModel: r.standards_model === null || r.standards_model === undefined ? null : String(r.standards_model),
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
      'SELECT m.*, md.hash AS md_hash, md.market_id AS md_market_id, md.market AS md_market, md.body AS md_body, md.category AS md_category, md.created_at AS md_created_at, md.standards_checked_at AS md_standards_checked_at, md.standards_model AS md_standards_model FROM venue_markets m LEFT JOIN venue_metadata md ON md.hash = m.metadata_hash ORDER BY m.slot DESC',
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
          : this.venueMetadataRow({
              hash: r.md_hash, market_id: r.md_market_id, market: r.md_market, body: r.md_body, category: r.md_category, created_at: r.md_created_at,
              standards_checked_at: r.md_standards_checked_at, standards_model: r.md_standards_model,
            }),
    }));
  }

  /** Most recent trades of a venue market, newest first. */
  async venueTrades(market: string, limit: number): Promise<VenueTradeRow[]> {
    const rows = await this.db.all('SELECT * FROM venue_trades WHERE market = $1 ORDER BY slot DESC, signature DESC, ord DESC LIMIT $2', [market, limit]);
    return rows.map(tradeRow);
  }

  /**
   * The newest trades across every venue market, newest first, each with its market's decimal id (null while the
   * market row is not indexed): the dashboard's activity. The trades are relayed: no row names a wallet.
   */
  async venueRecentTrades(limit: number): Promise<(VenueTradeRow & { marketId: string | null })[]> {
    const rows = await this.db.all(
      `SELECT t.*, m.market_id AS m_market_id FROM venue_trades t LEFT JOIN venue_markets m ON m.market = t.market
        ORDER BY t.slot DESC, t.signature DESC, t.ord DESC LIMIT $1`,
      [limit],
    );
    return rows.map((r) => ({ ...tradeRow(r), marketId: r.m_market_id == null ? null : String(r.m_market_id) }));
  }

  /**
   * A market's trades and LP changes, newest first (slot, signature, ord), strictly before `before`. The rows come
   * from relayed actions: they carry no wallet, and nothing here joins them to one.
   */
  async venueActivity(market: string, opts: { limit: number; before?: ActivityCursor }): Promise<VenueActivityRow[]> {
    const args: unknown[] = [market];
    let cursor = '';
    const b = opts.before;
    if (b) {
      const slot = `$${args.push(b.slot)}`;
      if (b.signature === undefined) {
        cursor = `WHERE slot < ${slot}`;
      } else {
        const sig = `$${args.push(b.signature)}`;
        const ord = `$${args.push(b.ord ?? 0)}`;
        cursor = `WHERE slot < ${slot} OR (slot = ${slot} AND (signature < ${sig} OR (signature = ${sig} AND ord < ${ord})))`;
      }
    }
    const rows = await this.db.all(
      `SELECT * FROM (
        SELECT signature, ord, slot, block_time, 1 AS src, outcome, direction, usdc, shares, reserves, fee_protocol, fee_creator, fee_lp,
               NULL AS added, NULL AS lp, NULL AS total_lp
          FROM venue_trades WHERE market = $1
        UNION ALL
        SELECT signature, ord, slot, block_time, 2 AS src, NULL, NULL, usdc, NULL, reserves, NULL, NULL, NULL, added, lp, total_lp
          FROM venue_liquidity WHERE market = $1
      ) a ${cursor} ORDER BY slot DESC, signature DESC, ord DESC LIMIT $${args.push(opts.limit)}`,
      args,
    );
    return rows.map((r) => {
      const trade = n(r.src) === 1;
      const kind: VenueActivityRow['kind'] = trade ? (n(r.direction) === 2 ? 'sell' : 'buy') : n(r.added) === 1 ? 'lp_add' : 'lp_withdraw';
      return {
        signature: String(r.signature),
        ord: n(r.ord),
        kind,
        outcome: trade ? n(r.outcome) : null,
        usdc: String(r.usdc),
        shares: trade ? String(r.shares) : null,
        lp: trade ? null : String(r.lp),
        totalLp: trade ? null : String(r.total_lp),
        fees: trade ? { protocol: String(r.fee_protocol), creator: String(r.fee_creator), lp: String(r.fee_lp) } : null,
        reserves: JSON.parse(String(r.reserves)) as string[],
        slot: n(r.slot),
        blockTime: nn(r.block_time),
      };
    });
  }

  /** A wallet's votes, newest first (votes are public: each is signed by the voter). */
  async venueVotesBy(voter: string, limit: number): Promise<VoterVoteRow[]> {
    const rows = await this.db.all('SELECT * FROM venue_votes WHERE voter = $1 ORDER BY slot DESC, signature DESC, ord DESC LIMIT $2', [voter, limit]);
    return rows.map((r) => ({
      market: String(r.market),
      signature: String(r.signature),
      voter: String(r.voter),
      outcome: n(r.outcome),
      bond: String(r.bond),
      first: n(r.first) === 1,
      evidence: String(r.evidence),
      slot: n(r.slot),
      blockTime: nn(r.block_time),
    }));
  }

  /** A wallet's disputes, newest first. */
  async venueDisputesBy(disputer: string, limit: number): Promise<VoterDisputeRow[]> {
    const rows = await this.db.all('SELECT * FROM venue_disputes WHERE disputer = $1 ORDER BY slot DESC, signature DESC, ord DESC LIMIT $2', [disputer, limit]);
    return rows.map((r) => ({
      market: String(r.market),
      signature: String(r.signature),
      disputer: String(r.disputer),
      originalOutcome: n(r.original_outcome),
      proposedOutcome: n(r.proposed_outcome),
      bond: String(r.bond),
      disputedAt: n(r.disputed_at),
      slot: n(r.slot),
      blockTime: nn(r.block_time),
    }));
  }

  /** A committee member's votes, newest first. */
  async venueCommitteeVotesBy(member: string, limit: number): Promise<VoterCommitteeVoteRow[]> {
    const rows = await this.db.all('SELECT * FROM venue_committee_votes WHERE member = $1 ORDER BY slot DESC, signature DESC, ord DESC LIMIT $2', [member, limit]);
    return rows.map((r) => ({ market: String(r.market), signature: String(r.signature), member: String(r.member), outcome: n(r.outcome), slot: n(r.slot), blockTime: nn(r.block_time) }));
  }

  /** A wallet's bond claims (votes and disputes) on `markets` (at most 400), newest first. */
  async venueBondClaimsBy(claimant: string, markets: readonly string[], limit: number): Promise<VoterBondClaimRow[]> {
    const unique = [...new Set(markets)].slice(0, 400);
    if (unique.length === 0) return [];
    const rows = await this.db.all(
      `SELECT * FROM venue_bond_claims WHERE claimant = $1 AND market IN (${inList(unique.length, 2)}) ORDER BY slot DESC, signature DESC, ord DESC LIMIT $${unique.length + 2}`,
      [claimant, ...unique, limit],
    );
    return rows.map((r) => ({
      signature: String(r.signature),
      market: String(r.market),
      kind: n(r.kind),
      outcome: n(r.outcome),
      bond: String(r.bond),
      slashShare: String(r.slash_share),
      reward: String(r.reward),
      paid: String(r.paid),
      slot: n(r.slot),
      blockTime: nn(r.block_time),
    }));
  }

  /** Trade count and USDC volume per venue market (from the indexed MarketTraded events). */
  async venueTradeStats(): Promise<Map<string, { trades: number; volume: string }>> {
    const rows = await this.db.all('SELECT market, COUNT(*) AS c, SUM(CAST(usdc AS BIGINT)) AS v FROM venue_trades GROUP BY market');
    return new Map(rows.map((r) => [String(r.market), { trades: n(r.c), volume: BigInt(String(r.v ?? 0)).toString() }]));
  }

  /**
   * Trade count and USDC volume of the given markets, from the indexed trades (bounded by the IN list): it counts a
   * market whose creation the index does not hold (venue_markets keeps the same figures once it does).
   */
  async venueTradeStatsFor(markets: string[]): Promise<Map<string, { trades: number; volume: string }>> {
    const out = new Map<string, { trades: number; volume: string }>();
    const unique = [...new Set(markets)];
    for (let i = 0; i < unique.length; i += 200) {
      const batch = unique.slice(i, i + 200);
      const rows = await this.db.all(
        `SELECT market, COUNT(*) AS c, SUM(CAST(usdc AS BIGINT)) AS v FROM venue_trades WHERE market IN (${inList(batch.length)}) GROUP BY market`,
        batch,
      );
      for (const r of rows) out.set(String(r.market), { trades: n(r.c), volume: BigInt(String(r.v ?? 0)).toString() });
    }
    return out;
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

  /** The indexed state of many venue markets (migration 6), by address (absent = never seen created). */
  async venueStates(markets: string[]): Promise<Map<string, IndexedVenueState>> {
    const out = new Map<string, IndexedVenueState>();
    const unique = [...new Set(markets)];
    for (let i = 0; i < unique.length; i += 200) {
      const batch = unique.slice(i, i + 200);
      for (const r of await this.db.all(`SELECT * FROM venue_markets WHERE market IN (${inList(batch.length)})`, batch)) {
        out.set(String(r.market), this.venueStateRow(r));
      }
    }
    return out;
  }

  private venueStateRow(r: Record<string, unknown>): IndexedVenueState {
    return {
      market: String(r.market),
      n: n(r.n),
      status: n(r.status),
      winner: nn(r.winner),
      resolvedBy: nn(r.resolved_by),
      resolvedAt: nn(r.resolved_at),
      cancelReason: nn(r.cancel_reason),
      tradingClosed: n(r.trading_closed) === 1,
      closedTs: nn(r.closed_ts),
      earlyClose: n(r.early_close) === 1,
      votingDeadline: nn(r.voting_deadline),
      disputeDeadline: nn(r.dispute_deadline),
      votedOutcome: nn(r.voted_outcome),
      totalVoters: n(r.total_voters),
      totalBonded: String(r.total_bonded ?? '0'),
      disputed: n(r.disputed) === 1,
      escalatedAt: nn(r.escalated_at),
      escalateReason: nn(r.escalate_reason),
      committeeDeadline: nn(r.committee_deadline),
      committeeOutcome: nn(r.committee_outcome),
      volume: String(r.volume ?? '0'),
      tradeCount: n(r.trade_count),
    };
  }

  /** A market's bonded votes in chain order (the program allows at most 255). */
  async venueVotes(market: string, limit: number): Promise<VenueVoteRow[]> {
    const rows = await this.db.all('SELECT * FROM venue_votes WHERE market = $1 ORDER BY slot, signature, ord LIMIT $2', [market, limit]);
    return rows.map((r) => ({
      signature: String(r.signature),
      voter: String(r.voter),
      outcome: n(r.outcome),
      bond: String(r.bond),
      first: n(r.first) === 1,
      evidence: String(r.evidence),
      slot: n(r.slot),
      blockTime: nn(r.block_time),
    }));
  }

  async venueDisputes(market: string, limit: number): Promise<VenueDisputeRow[]> {
    const rows = await this.db.all('SELECT * FROM venue_disputes WHERE market = $1 ORDER BY slot, signature, ord LIMIT $2', [market, limit]);
    return rows.map((r) => ({
      signature: String(r.signature),
      disputer: String(r.disputer),
      originalOutcome: n(r.original_outcome),
      proposedOutcome: n(r.proposed_outcome),
      bond: String(r.bond),
      disputedAt: n(r.disputed_at),
      slot: n(r.slot),
      blockTime: nn(r.block_time),
    }));
  }

  async venueCommitteeVotes(market: string, limit: number): Promise<VenueCommitteeVoteRow[]> {
    const rows = await this.db.all('SELECT * FROM venue_committee_votes WHERE market = $1 ORDER BY slot, signature, ord LIMIT $2', [market, limit]);
    return rows.map((r) => ({ signature: String(r.signature), member: String(r.member), outcome: n(r.outcome), slot: n(r.slot), blockTime: nn(r.block_time) }));
  }

  /** The newest indexed CommitteeSet (null when none was seen). */
  async latestCommitteeSet(): Promise<{ members: string[]; quorum: number; slot: number } | null> {
    const [r] = await this.db.all('SELECT * FROM venue_committee_sets ORDER BY slot DESC, signature DESC, ord DESC LIMIT 1');
    return r ? { members: JSON.parse(String(r.members)) as string[], quorum: n(r.quorum), slot: n(r.slot) } : null;
  }

  /** A market's state changes (TradingClosed ... Cancelled) in chain order. */
  async venueChanges(market: string, limit: number): Promise<VenueChangeRow[]> {
    const rows = await this.db.all('SELECT * FROM venue_market_changes WHERE market = $1 ORDER BY slot, signature, ord LIMIT $2', [market, limit]);
    return rows.map((r) => ({
      signature: String(r.signature),
      event: String(r.event),
      outcome: nn(r.outcome),
      code: nn(r.code),
      actor: s(r.actor),
      atTs: nn(r.at_ts),
      deadline: nn(r.deadline),
      slot: n(r.slot),
      blockTime: nn(r.block_time),
    }));
  }

  /** A market's claimed bonds (public: bonds are posted by wallets) in chain order. */
  async venueBondClaims(market: string, limit: number): Promise<{ signature: string; claimant: string; kind: number; outcome: number; bond: string; paid: string; slot: number }[]> {
    const rows = await this.db.all('SELECT * FROM venue_bond_claims WHERE market = $1 ORDER BY slot, signature, ord LIMIT $2', [market, limit]);
    return rows.map((r) => ({
      signature: String(r.signature),
      claimant: String(r.claimant),
      kind: n(r.kind),
      outcome: n(r.outcome),
      bond: String(r.bond),
      paid: String(r.paid),
      slot: n(r.slot),
    }));
  }

  /** The newest `limit` price points of a market (from slot `fromSlot` on), oldest first. */
  async venuePrices(market: string, opts: { fromSlot?: number; limit: number }): Promise<VenuePriceRow[]> {
    const rows = await this.db.all(
      'SELECT * FROM (SELECT * FROM venue_prices WHERE market = $1 AND slot >= $2 ORDER BY slot DESC, signature DESC, ord DESC LIMIT $3) p ORDER BY slot, signature, ord',
      [market, opts.fromSlot ?? 0, opts.limit],
    );
    return rows.map((r) => ({
      source: String(r.source) as VenuePriceRow['source'],
      pricesBps: JSON.parse(String(r.prices)) as number[],
      slot: n(r.slot),
      blockTime: nn(r.block_time),
      signature: String(r.signature),
    }));
  }

  private roundRow(r: Record<string, unknown>): IndexedRound {
    return {
      round: String(r.round),
      roundId: String(r.round_id),
      assetId: String(r.asset_id),
      symbol: String(r.symbol),
      opener: String(r.opener),
      priceAccount: String(r.price_account),
      feedId: String(r.feed_id),
      openPrice: String(r.open_price),
      openConf: String(r.open_conf),
      expo: n(r.expo),
      openPublishTime: n(r.open_publish_time),
      openTs: n(r.open_ts),
      closeTs: n(r.close_ts),
      bettingDeadline: n(r.betting_deadline),
      closeWindow: n(r.close_window),
      status: n(r.status),
      winner: nn(r.winner),
      closePrice: s(r.close_price),
      closeConf: s(r.close_conf),
      closePublishTime: nn(r.close_publish_time),
      cancelledByAdmin: r.cancelled_by_admin === null || r.cancelled_by_admin === undefined ? null : n(r.cancelled_by_admin) === 1,
      poolUp: String(r.pool_up),
      poolDown: String(r.pool_down),
      betsUp: n(r.bets_up),
      betsDown: n(r.bets_down),
      closed: n(r.closed) === 1,
      swept: s(r.swept),
      feePot: s(r.fee_pot),
      unclaimed: s(r.unclaimed),
      slot: n(r.slot),
      blockTime: nn(r.block_time),
    };
  }

  /** Indexed turbo rounds, newest open time first, with the total matching the filters. */
  async venueRounds(f: { symbol?: string; status?: number; offset: number; limit: number }): Promise<{ total: number; rounds: IndexedRound[] }> {
    const where: string[] = [];
    const args: unknown[] = [];
    if (f.symbol !== undefined) where.push(`symbol = $${args.push(f.symbol)}`);
    if (f.status !== undefined) where.push(`status = $${args.push(f.status)}`);
    const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const [c] = await this.db.all(`SELECT COUNT(*) AS c FROM venue_rounds ${w}`, args);
    const rows = await this.db.all(
      `SELECT * FROM venue_rounds ${w} ORDER BY open_ts DESC, round DESC LIMIT $${args.length + 1} OFFSET $${args.length + 2}`,
      [...args, f.limit, f.offset],
    );
    return { total: n(c?.c), rounds: rows.map((r) => this.roundRow(r)) };
  }

  async venueRound(round: string): Promise<IndexedRound | null> {
    const [r] = await this.db.all('SELECT * FROM venue_rounds WHERE round = $1', [round]);
    return r ? this.roundRow(r) : null;
  }

  /** Indexed rounds by address (for joining live round accounts with what the index keeps). */
  async venueRoundsByAddress(rounds: string[]): Promise<Map<string, IndexedRound>> {
    const out = new Map<string, IndexedRound>();
    const unique = [...new Set(rounds)];
    for (let i = 0; i < unique.length; i += 200) {
      const batch = unique.slice(i, i + 200);
      for (const r of await this.db.all(`SELECT * FROM venue_rounds WHERE round IN (${inList(batch.length)})`, batch)) out.set(String(r.round), this.roundRow(r));
    }
    return out;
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

  // ---- evidence pots (EVIDENCE-DESIGN §5) ----

  /**
   * Stores an item's content under its hash, with its files (in manifest order) in the same transaction. False when
   * that hash was already stored (content never changes, and the hash commits the files, so they are not written again).
   */
  async putEvidenceContent(row: Omit<EvidenceContentRow, 'createdAt' | 'files'> & { files?: readonly EvidenceFileData[] }): Promise<boolean> {
    const at = Date.now();
    return this.db.tx(async (q) => {
      const changed = await q.run(
        'INSERT INTO evidence_content (hash, market_id, item, item_id, item_index, note, links, salt, author_key, author_sig, declared, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) ON CONFLICT (hash) DO NOTHING',
        [
          row.hash, row.marketId, row.item, row.itemId, row.index, row.note, JSON.stringify(row.links), row.salt, row.authorKey ?? null, row.authorSig ?? null,
          row.declared ? JSON.stringify({ model: row.declared.model, ...(row.declared.agent ? { agent: row.declared.agent } : {}), nonce: row.declared.nonce }) : null,
          at,
        ],
      );
      if (changed === 0) return false;
      for (const [position, f] of (row.files ?? []).entries()) {
        await q.run(
          'INSERT INTO evidence_files (content_hash, position, market_id, name, type, bytes, sha256, data, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)',
          [row.hash, position, row.marketId, f.name, f.type, f.bytes, f.sha256, Buffer.from(f.data).toString('base64'), at],
        );
      }
      return true;
    });
  }

  /** The manifest entries of a market's items that have files (no bytes), by content hash, in manifest order. */
  private async evidenceFileLists(marketId: string, hash?: string): Promise<Map<string, EvidenceFileMeta[]>> {
    const rows = hash === undefined
      ? await this.db.all('SELECT content_hash, name, type, bytes, sha256 FROM evidence_files WHERE market_id = $1 ORDER BY content_hash, position', [marketId])
      : await this.db.all('SELECT content_hash, name, type, bytes, sha256 FROM evidence_files WHERE market_id = $1 AND content_hash = $2 ORDER BY position', [marketId, hash]);
    const out = new Map<string, EvidenceFileMeta[]>();
    for (const r of rows) {
      const key = String(r.content_hash);
      const list = out.get(key) ?? [];
      list.push({ name: String(r.name), type: String(r.type), bytes: n(r.bytes), sha256: String(r.sha256) });
      out.set(key, list);
    }
    return out;
  }

  private evidenceFileRow(r: Record<string, unknown>): EvidenceFileRow {
    return {
      contentHash: String(r.content_hash), position: n(r.position), marketId: String(r.market_id), name: String(r.name), type: String(r.type),
      bytes: n(r.bytes), sha256: String(r.sha256), data: new Uint8Array(Buffer.from(String(r.data), 'base64')), createdAt: n(r.created_at),
    };
  }

  /** An item's files with their bytes, in manifest order (what the judge reads). Empty for an item without files. */
  async evidenceFilesOf(marketId: string, hash: string): Promise<EvidenceFileRow[]> {
    const rows = await this.db.all('SELECT * FROM evidence_files WHERE market_id = $1 AND content_hash = $2 ORDER BY position', [marketId, hash]);
    return rows.map((r) => this.evidenceFileRow(r));
  }

  /**
   * A file of a market by its sha256, bytes included, or null. When two items attached the same bytes, the first
   * stored (its name is the one served).
   */
  async evidenceFile(marketId: string, sha256: string): Promise<EvidenceFileRow | null> {
    const [r] = await this.db.all(
      'SELECT * FROM evidence_files WHERE market_id = $1 AND sha256 = $2 ORDER BY created_at, content_hash, position LIMIT 1',
      [marketId, sha256],
    );
    return r ? this.evidenceFileRow(r) : null;
  }

  private evidenceContentRow(r: Record<string, unknown>): EvidenceContentRow {
    return {
      hash: String(r.hash), marketId: String(r.market_id), item: String(r.item), itemId: String(r.item_id), index: n(r.item_index),
      note: String(r.note), links: JSON.parse(String(r.links)) as string[], salt: String(r.salt), createdAt: n(r.created_at),
      ...(r.author_key != null && r.author_sig != null ? { authorKey: String(r.author_key), authorSig: String(r.author_sig) } : {}),
      ...(r.declared != null ? { declared: JSON.parse(String(r.declared)) as EvidenceContentRow['declared'] } : {}),
    };
  }

  /** Every content signed with a handle key (the board filters them to revealed pots). */
  async authoredEvidenceContents(): Promise<EvidenceContentRow[]> {
    const rows = await this.db.all('SELECT * FROM evidence_content WHERE author_key IS NOT NULL ORDER BY created_at');
    return rows.map((r) => this.evidenceContentRow(r));
  }

  /** Every content signed with a handle key or declaring a model (the board's rows; it filters them to revealed pots). */
  async boardEvidenceContents(): Promise<EvidenceContentRow[]> {
    const rows = await this.db.all('SELECT * FROM evidence_content WHERE author_key IS NOT NULL OR declared IS NOT NULL ORDER BY created_at');
    return rows.map((r) => this.evidenceContentRow(r));
  }

  /**
   * Registers a handle: first come, one name per key and one key per name, never changed. `same` when this exact pair
   * is already registered.
   */
  async putEvidenceHandle(row: Omit<EvidenceHandleRow, 'createdAt'>): Promise<'created' | 'same' | 'name_taken' | 'key_named'> {
    const check = async (): Promise<'same' | 'name_taken' | 'key_named' | null> => {
      const [byName] = await this.db.all('SELECT author_key FROM evidence_handles WHERE name = $1', [row.name]);
      if (byName) return String(byName.author_key) === row.key ? 'same' : 'name_taken';
      const [byKey] = await this.db.all('SELECT name FROM evidence_handles WHERE author_key = $1', [row.key]);
      return byKey ? 'key_named' : null;
    };
    const before = await check();
    if (before) return before;
    const changed = await this.db.run(
      'INSERT INTO evidence_handles (name, author_key, sig, created_at) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING',
      [row.name, row.key, row.sig, Date.now()],
    );
    return changed > 0 ? 'created' : ((await check()) ?? 'name_taken');
  }

  async evidenceHandle(name: string): Promise<EvidenceHandleRow | null> {
    const [r] = await this.db.all('SELECT * FROM evidence_handles WHERE name = $1', [name]);
    return r ? { name: String(r.name), key: String(r.author_key), sig: String(r.sig), createdAt: n(r.created_at) } : null;
  }

  /** The registered name of each of `keys` that has one. */
  async evidenceHandleNames(keys: readonly string[]): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    const uniq = [...new Set(keys)];
    for (let i = 0; i < uniq.length; i += 200) {
      const part = uniq.slice(i, i + 200);
      const rows = await this.db.all(`SELECT name, author_key FROM evidence_handles WHERE author_key IN (${part.map((_, k) => `$${k + 1}`).join(', ')})`, part);
      for (const r of rows) out.set(String(r.author_key), String(r.name));
    }
    return out;
  }

  /** A stored content, with its files' manifest entries (no bytes) when it has files. */
  async evidenceContent(marketId: string, hash: string): Promise<EvidenceContentRow | null> {
    const [r] = await this.db.all('SELECT * FROM evidence_content WHERE hash = $1 AND market_id = $2', [hash, marketId]);
    if (!r) return null;
    const files = (await this.evidenceFileLists(marketId, hash)).get(hash);
    return { ...this.evidenceContentRow(r), ...(files ? { files } : {}) };
  }

  /** Every stored content of a market, by hash, each with its files' manifest entries (no bytes) when it has files. */
  async evidenceContents(marketId: string): Promise<Map<string, EvidenceContentRow>> {
    const rows = await this.db.all('SELECT * FROM evidence_content WHERE market_id = $1', [marketId]);
    const files = rows.length ? await this.evidenceFileLists(marketId) : new Map<string, EvidenceFileMeta[]>();
    return new Map(rows.map((r) => {
      const list = files.get(String(r.hash));
      return [String(r.hash), { ...this.evidenceContentRow(r), ...(list ? { files: list } : {}) }];
    }));
  }

  /** Stores a receipt. False when that hash was already stored. */
  async putEvidenceReceipt(row: Omit<EvidenceReceiptRow, 'createdAt'>): Promise<boolean> {
    const changed = await this.db.run(
      'INSERT INTO evidence_receipts (hash, kind, market_id, reveal_at, body, created_at) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (hash) DO NOTHING',
      [row.hash, row.kind, row.marketId, row.revealAt, row.body, Date.now()],
    );
    return changed > 0;
  }

  async evidenceReceipt(hash: string): Promise<EvidenceReceiptRow | null> {
    const [r] = await this.db.all('SELECT * FROM evidence_receipts WHERE hash = $1', [hash]);
    return r
      ? { hash: String(r.hash), kind: String(r.kind), marketId: String(r.market_id), revealAt: n(r.reveal_at), body: String(r.body), createdAt: n(r.created_at) }
      : null;
  }

  /** Stores what one pot transaction holds (idempotent) and moves the market's history cursor to it, atomically. */
  async putEvidenceHistory(marketId: string, signature: string, rows: Omit<EvidenceHistoryRow, 'signature' | 'marketId'>[]): Promise<void> {
    await this.db.tx(async (q) => {
      for (const r of rows) {
        await q.run(
          'INSERT INTO evidence_history (signature, ord, market_id, slot, block_time, kind, item_index, p, p_after, verdict) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) ON CONFLICT (signature, ord) DO NOTHING',
          [signature, r.ord, marketId, r.slot, r.blockTime, r.kind, r.index, JSON.stringify(r.p), r.pAfter ? JSON.stringify(r.pAfter) : null, r.verdict],
        );
      }
      await this.setCursor(`evidence:${marketId}`, signature, q);
    });
  }

  async evidenceHistory(marketId: string): Promise<EvidenceHistoryRow[]> {
    const rows = await this.db.all('SELECT * FROM evidence_history WHERE market_id = $1 ORDER BY slot, signature, ord', [marketId]);
    return rows.map((r) => ({
      signature: String(r.signature), ord: n(r.ord), marketId: String(r.market_id), slot: n(r.slot), blockTime: nn(r.block_time),
      kind: String(r.kind) as EvidenceHistoryRow['kind'], index: nn(r.item_index), p: JSON.parse(String(r.p)) as number[],
      pAfter: r.p_after === null || r.p_after === undefined ? null : (JSON.parse(String(r.p_after)) as number[]), verdict: nn(r.verdict),
    }));
  }

  async putEvidenceItemTx(row: EvidenceItemTxRow): Promise<void> {
    await this.db.run(
      'INSERT INTO evidence_item_txs (item, market_id, signature, slot, block_time) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (item) DO NOTHING',
      [row.item, row.marketId, row.signature, row.slot, row.blockTime],
    );
  }

  async evidenceItemTxs(marketId: string): Promise<Map<string, EvidenceItemTxRow>> {
    const rows = await this.db.all('SELECT * FROM evidence_item_txs WHERE market_id = $1', [marketId]);
    return new Map(
      rows.map((r) => [String(r.item), { item: String(r.item), marketId: String(r.market_id), signature: String(r.signature), slot: n(r.slot), blockTime: nn(r.block_time) }]),
    );
  }
}

/** An evidence item's content (posted after its hash was committed on chain). */
export interface EvidenceContentRow {
  hash: string;
  marketId: string;
  /** The item account. */
  item: string;
  itemId: string;
  index: number;
  note: string;
  links: string[];
  salt: string;
  /** The handle key that signed the item, and its signature (absent: anonymous). */
  authorKey?: string;
  authorSig?: string;
  /** What the sender declares it ran (absent: nothing declared). Self-declared; committed with the item. */
  declared?: { model: string; agent?: string; nonce: string };
  /** Its attached files' manifest entries, in order (absent: none). Read by evidenceContent(s); the bytes are not. */
  files?: EvidenceFileMeta[];
  createdAt: number;
}

/** An attached file as an item's committed hash holds it: name, type, size and sha256 (lowercase hex). */
export interface EvidenceFileMeta {
  name: string;
  type: string;
  bytes: number;
  sha256: string;
}

/** A file to store with its item's content: its manifest entry and its bytes. */
export interface EvidenceFileData extends EvidenceFileMeta {
  data: Uint8Array;
}

/** A stored file: its item (content hash), its place in the item's manifest, and its bytes. */
export interface EvidenceFileRow extends EvidenceFileData {
  contentHash: string;
  position: number;
  marketId: string;
  createdAt: number;
}

/** A registered evidence handle. */
export interface EvidenceHandleRow {
  name: string;
  /** The ed25519 key, base58. */
  key: string;
  /** The key's signature over the registration (evidence-author.ts `handleMessage`), hex. */
  sig: string;
  createdAt: number;
}

/** A judge or vote receipt: `body` is the exact JSON whose sha256 is `hash`. */
export interface EvidenceReceiptRow {
  hash: string;
  kind: string;
  marketId: string;
  /** Unix seconds: a judge receipt is redacted before it. */
  revealAt: number;
  body: string;
  createdAt: number;
}

/** One forecast-moving instruction of a pot transaction (`p` = p0, the refreshed p, or p_refresh of a judgement). */
export interface EvidenceHistoryRow {
  signature: string;
  ord: number;
  marketId: string;
  slot: number;
  blockTime: number | null;
  kind: 'open' | 'refresh' | 'judge';
  index: number | null;
  p: number[];
  pAfter: number[] | null;
  verdict: number | null;
}

export interface EvidenceItemTxRow {
  item: string;
  marketId: string;
  signature: string;
  slot: number;
  blockTime: number | null;
}
