// Indexer, venue (NEAR-PORT §2.2, I-5): the venue's `emit!` events decoded from getTransaction responses (encoded with
// the venue IDL's BorshCoder, independently of the SDK decoder), inside `veiled` transactions that CPI into the venue
// and in the venue's own transactions; venue actions 5–11 in the `veiled` Leaves decoding (minted amount); unknown
// events kept raw; the venue tables (migration 5), their rollback, and the metadata join (listed / unlisted).
import bs58 from 'bs58';
import BN from 'bn.js';
import { createHash } from 'node:crypto';
import { Keypair, PublicKey } from '@solana/web3.js';
import { describe, expect, it } from 'vitest';
import { Repository } from '../src/db/repository.js';
import { Indexer } from '../src/indexer/indexer.js';
import { parseVeiledTx } from '../src/indexer/parse.js';
import { canonicalMetadata } from '../src/venue/metadata.js';
import { leavesEvent, parse, rawTx, transactData } from './helpers/chain-tx.js';
import { fx, PROGRAM_ID } from './helpers/fixtures.js';
import { program } from './helpers/program.js';
import { MARKET, MARKET_ID, venueEventData, venueProgram } from './helpers/venue-env.js';

const T = fx.transacts;
const VENUE = venueProgram.programId.toBase58();
const VENUE_ID = { venueProgramId: VENUE };
const hash = new Uint8Array(32).fill(9);
const reserves = (a: number[]) => a.map((x) => new BN(x));

const EVENTS = {
  created: () =>
    venueEventData('MarketCreated', {
      market: MARKET, market_id: new BN(MARKET_ID.toString()), n: 3, metadata_hash: [...hash], close_ts: new BN(1_900_000_000),
      resolution_deadline: new BN(1_900_400_000), liquidity: new BN(49_000_000), lp: new BN(49_000_000),
    }),
  traded: (direction = 1) =>
    venueEventData('MarketTraded', {
      market: MARKET, outcome: 2, direction, usdc: new BN(9_990_000), shares: new BN(28_000_000), reserves: reserves([109_000_000, 81_000_000, 109_000_000, 0]),
      fee_protocol: new BN(99_900), fee_creator: new BN(99_900), fee_lp: new BN(0),
    }),
  liquidity: (added = true) =>
    venueEventData('LiquidityChanged', {
      market: MARKET, added, usdc: new BN(19_990_000), lp: new BN(19_990_000), total_lp: new BN(319_990_000), reserves: reserves([1, 2, 3, 0]),
    }),
  resolved: () => venueEventData('Resolved', { market: MARKET, winner: 2, by: 1 }),
  cancelled: () => venueEventData('Cancelled', { market: MARKET }),
  config: () => venueEventData('ConfigChanged', { field: 'paused' }),
};

/** An event this IDL does not have (a stand-in for a later stage's), with Anchor's discriminator rule sha256("event:<name>")[..8]. */
const votedPayload = () => {
  const disc = createHash('sha256').update('event:NotInThisIdl').digest().subarray(0, 8);
  return Buffer.concat([disc, MARKET.toBuffer(), Buffer.from([2])]).toString('base64');
};

const venueBlock = (payloads: string[]) => [
  `Program ${VENUE} invoke [2]`,
  'Program log: Instruction: Execute',
  ...payloads.map((p) => `Program data: ${p}`),
  `Program ${VENUE} consumed 120000 of 300000 compute units`,
  `Program ${VENUE} success`,
];

/** A `veiled` transact (action `action`) that CPIs into the venue, which emits `payloads`. */
function transactRaw(slot: number, action: number, payloads: string[], minted = 1_234n, side = 2) {
  const raw = rawTx({
    slot,
    ixData: transactData(T.BUY),
    events: [{ name: 'Leaves', data: leavesEvent(T.BUY, { action, market: MARKET, side, minted_amount: new BN(minted.toString()) }) }],
  });
  raw.meta.logMessages = [
    'Program ComputeBudget111111111111111111111111111111 invoke [1]',
    'Program ComputeBudget111111111111111111111111111111 success',
    `Program ${PROGRAM_ID} invoke [1]`,
    'Program log: Instruction: Transact',
    ...venueBlock(payloads),
    // The emit_cpi! self-CPI (its event rides in the inner instruction data, not the logs).
    `Program ${PROGRAM_ID} invoke [2]`,
    `Program ${PROGRAM_ID} consumed 5000 of 100000 compute units`,
    `Program ${PROGRAM_ID} success`,
    `Program ${PROGRAM_ID} consumed 250000 of 300000 compute units`,
    `Program ${PROGRAM_ID} success`,
  ];
  return raw;
}

/** One of the venue's own transactions (resolve, cancel, admin): the venue at depth 1, no `veiled` instruction. */
function venueOnlyRaw(slot: number, payloads: string[]) {
  const payer = Keypair.generate().publicKey.toBase58();
  return {
    slot,
    blockTime: 1_800_000_000 + slot,
    version: 'legacy',
    transaction: {
      signatures: [bs58.encode(Buffer.alloc(64, (slot % 250) + 1))],
      message: {
        accountKeys: [payer, VENUE],
        header: { numRequiredSignatures: 1, numReadonlySignedAccounts: 0, numReadonlyUnsignedAccounts: 1 },
        recentBlockhash: bs58.encode(Buffer.alloc(32, 7)),
        instructions: [{ programIdIndex: 1, accounts: [0], data: bs58.encode(Buffer.alloc(9, 3)), stackHeight: null }],
      },
    },
    meta: {
      err: null, status: { Ok: null }, fee: 5000, preBalances: [10_000_000, 1], postBalances: [9_995_000, 1], innerInstructions: [],
      logMessages: [`Program ${VENUE} invoke [1]`, 'Program log: Instruction: ResolveAdmin', ...payloads.map((p) => `Program data: ${p}`), `Program ${VENUE} success`],
      preTokenBalances: [], postTokenBalances: [], rewards: [], loadedAddresses: { writable: [], readonly: [] }, computeUnitsConsumed: 20_000,
    },
  };
}

describe('parseVeiledTx: venue events and actions 5–11', () => {
  it('MKT_BUY: the minted leaf carries the venue market, the outcome and the minted amount; MarketTraded becomes a trade row', async () => {
    const r = parseVeiledTx(program, 'v1', await parse(transactRaw(200, 5, [EVENTS.traded()])), false, VENUE_ID);
    expect(r.leaves[1]).toMatchObject({ action: 5, market: MARKET.toBase58(), side: 2, mintedAmount: '1234' });
    expect(r.leaves[0]).toMatchObject({ action: 5, mintedAmount: null });
    expect(r.nullifiers).toEqual([T.BUY.nf1Hex, T.BUY.nf2Hex]);
    expect(r.venue?.trades).toEqual([
      {
        ord: 0, market: MARKET.toBase58(), outcome: 2, direction: 1, usdc: '9990000', shares: '28000000',
        reserves: ['109000000', '81000000', '109000000', '0'], feeProtocol: '99900', feeCreator: '99900', feeLp: '0',
      },
    ]);
    expect(r.venue?.events).toEqual([{ name: 'MarketTraded', known: true, market: MARKET.toBase58(), data: expect.objectContaining({ outcome: 2, direction: 1 }) }]);
  });

  it('every venue action 5–15 records its minted amount (the right leaf): markets, turbo, parlay ticket and claim', async () => {
    for (const action of [5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]) {
      const r = parseVeiledTx(program, `a${action}`, await parse(transactRaw(300 + action, action, [], BigInt(1000 + action), action === 9 || action === 10 ? 0 : 2)), false, VENUE_ID);
      expect(r.leaves[1]?.mintedAmount).toBe(String(1000 + action));
      expect(r.leaves[1]?.action).toBe(action);
    }
  });

  it('evidence actions 16 (the kind-7 note: amount = the stake) and 17 (the USDC a claim pays) record their minted amount', async () => {
    for (const action of [16, 17]) {
      const r = parseVeiledTx(program, `e${action}`, await parse(transactRaw(400 + action, action, [], BigInt(2000 + action), 0)), false, VENUE_ID);
      expect(r.leaves[1]?.mintedAmount).toBe(String(2000 + action));
      expect(r.leaves[1]?.action).toBe(action);
    }
  });

  it('decodes each Stage 1 event: MarketCreated, MarketTraded (buy, sell), LiquidityChanged, Resolved, Cancelled, ConfigChanged', async () => {
    const payloads = [EVENTS.created(), EVENTS.traded(1), EVENTS.traded(2), EVENTS.liquidity(true), EVENTS.liquidity(false), EVENTS.resolved(), EVENTS.cancelled(), EVENTS.config()];
    const r = parseVeiledTx(program, 'all', await parse(transactRaw(210, 11, payloads)), false, VENUE_ID);
    const v = r.venue!;
    expect(v.events.map((e) => e.name)).toEqual(['MarketCreated', 'MarketTraded', 'MarketTraded', 'LiquidityChanged', 'LiquidityChanged', 'Resolved', 'Cancelled', 'ConfigChanged']);
    expect(v.events.every((e) => e.known)).toBe(true);
    expect(v.markets).toEqual([
      {
        market: MARKET.toBase58(), marketId: MARKET_ID.toString(), n: 3, metadataHash: '09'.repeat(32), closeTs: 1_900_000_000,
        resolutionDeadline: 1_900_400_000, liquidity: '49000000', lp: '49000000',
      },
    ]);
    expect(v.trades.map((t) => [t.ord, t.direction])).toEqual([[1, 1], [2, 2]]);
    expect(v.liquidity).toEqual([
      { ord: 3, market: MARKET.toBase58(), added: true, usdc: '19990000', lp: '19990000', totalLp: '319990000', reserves: ['1', '2', '3', '0'] },
      { ord: 4, market: MARKET.toBase58(), added: false, usdc: '19990000', lp: '19990000', totalLp: '319990000', reserves: ['1', '2', '3', '0'] },
    ]);
    expect(v.outcomes).toEqual([
      { ord: 5, market: MARKET.toBase58(), kind: 'resolved', winner: 2, resolvedBy: 1 },
      { ord: 6, market: MARKET.toBase58(), kind: 'cancelled', winner: null, resolvedBy: null },
    ]);
    expect(v.events[7]).toEqual({ name: 'ConfigChanged', known: true, market: null, data: { field: 'paused' } });
    expect(v.events[0]!.data).toMatchObject({ metadataHash: '09'.repeat(32), marketId: MARKET_ID });
  });

  it('an unknown event (a later stage) and an undecodable known one are kept raw, never fatal', async () => {
    const truncated = Buffer.from(EVENTS.traded(), 'base64').subarray(0, 20).toString('base64');
    const r = parseVeiledTx(program, 'u', await parse(transactRaw(220, 5, [votedPayload(), truncated, EVENTS.traded()])), false, VENUE_ID);
    const v = r.venue!;
    expect(v.events.map((e) => [e.name, e.known])).toEqual([['Unknown', false], ['Unknown:MarketTraded', false], ['MarketTraded', true]]);
    expect((v.events[0]!.data as { data: string }).data).toBe(Buffer.from(votedPayload(), 'base64').toString('hex'));
    expect(v.trades.map((t) => t.ord)).toEqual([2]);
    expect(r.leaves).toHaveLength(2); // the rest of the transaction is indexed as usual
  });

  it('only lines printed while the venue is the innermost program count (no forgery by another program)', async () => {
    const raw = transactRaw(230, 5, []);
    // `veiled` (depth 1) prints a venue-shaped line, and a third program CPI'd by the venue prints one too.
    const other = Keypair.generate().publicKey.toBase58();
    raw.meta.logMessages.splice(4, 0, `Program data: ${EVENTS.resolved()}`);
    raw.meta.logMessages.splice(
      raw.meta.logMessages.indexOf(`Program ${VENUE} success`),
      0,
      `Program ${other} invoke [3]`,
      `Program data: ${EVENTS.cancelled()}`,
      `Program ${other} success`,
    );
    const r = parseVeiledTx(program, 'f', await parse(raw), false, VENUE_ID);
    expect(r.venue).toBeUndefined();
  });

  it('without a venue program configured, venue events are not decoded', async () => {
    const r = parseVeiledTx(program, 'n', await parse(transactRaw(240, 5, [EVENTS.traded()])), false);
    expect(r.venue).toBeUndefined();
    expect(r.leaves[1]?.mintedAmount).toBe('1234');
  });

  it("the venue's own transaction (Resolved) has venue rows and nothing of veiled", async () => {
    const r = parseVeiledTx(program, 'r', await parse(venueOnlyRaw(250, [EVENTS.resolved()])), false, VENUE_ID);
    expect(r.leaves).toEqual([]);
    expect(r.nullifiers).toEqual([]);
    expect(r.warnings).toBeUndefined();
    expect(r.venue?.outcomes).toEqual([{ ord: 0, market: MARKET.toBase58(), kind: 'resolved', winner: 2, resolvedBy: 1 }]);
  });
});

describe('venue tables (migration 5)', () => {
  it('stores the rows once, serves trades, stats and the generic log, joins metadata by hash, and rolls back', async () => {
    const repo = await Repository.open('sqlite::memory:');
    const create = parseVeiledTx(program, 'C', await parse(transactRaw(300, 11, [EVENTS.created()])), false, VENUE_ID);
    const buy = parseVeiledTx(program, 'B', await parse(transactRaw(301, 5, [EVENTS.traded(1), votedPayload()])), false, VENUE_ID);
    expect(await repo.applyTx(create)).toBe(true);
    expect(await repo.applyTx(buy)).toBe(true);
    expect(await repo.applyTx(buy)).toBe(false); // idempotent by signature

    // The market was never described: unlisted, on-chain data only.
    let markets = await repo.indexedVenueMarkets();
    expect(markets).toHaveLength(1);
    expect(markets[0]).toMatchObject({ market: MARKET.toBase58(), marketId: MARKET_ID.toString(), n: 3, metadata: null, signature: 'C' });

    expect(await repo.venueTrades(MARKET.toBase58(), 10)).toEqual([
      expect.objectContaining({ signature: 'B', ord: 0, outcome: 2, direction: 1, usdc: '9990000', reserves: ['109000000', '81000000', '109000000', '0'], slot: 301 }),
    ]);
    expect((await repo.venueTradeStats()).get(MARKET.toBase58())).toEqual({ trades: 1, volume: '9990000' });
    const log = await repo.venueEvents({ limit: 10 });
    expect(log.map((e) => [e.signature, e.ord, e.name, e.known])).toEqual([
      ['B', 1, 'Unknown', false],
      ['B', 0, 'MarketTraded', true],
      ['C', 0, 'MarketCreated', true],
    ]);
    expect(await repo.venueEvents({ name: 'MarketCreated', limit: 10 })).toHaveLength(1);

    // Posting metadata whose hash is the market's lists it (the join is by hash).
    const doc = { question: 'Q?', outcomeLabels: ['A', 'B', 'C'], description: '', category: 2, resolutionSource: 'S' };
    const c = canonicalMetadata(doc, (id) => venueProgram.marketPda(id));
    await repo.putVenueMetadata({ hash: '09'.repeat(32), marketId: MARKET_ID.toString(), market: MARKET.toBase58(), body: c.body, category: 2 });
    markets = await repo.indexedVenueMarkets();
    expect(markets[0]!.metadata).toMatchObject({ hash: '09'.repeat(32), category: 2, body: c.body });

    // A dropped transaction takes all its venue rows with it.
    await repo.rollbackTx('B');
    expect(await repo.venueTrades(MARKET.toBase58(), 10)).toEqual([]);
    expect((await repo.venueEvents({ limit: 10 })).map((e) => e.signature)).toEqual(['C']);
    await repo.rollbackTx('C');
    expect(await repo.indexedVenueMarkets()).toEqual([]);
    // Metadata is not transaction data: it stays.
    expect(await repo.getVenueMetadata('09'.repeat(32))).not.toBeNull();
    await repo.close();
  });
});

describe('Indexer on the venue address', () => {
  it("walks the venue's signatures with its own cursors and reports venue events; a shared transaction is stored once", async () => {
    const repo = await Repository.open('sqlite::memory:');
    const txs = [
      { sig: 'V1', slot: 400, raw: venueOnlyRaw(400, [EVENTS.resolved()]) },
      { sig: 'V2', slot: 401, raw: transactRaw(401, 5, [EVENTS.traded()]) },
    ];
    const asked: string[] = [];
    const rpc = {
      getSlot: async () => 500,
      getSignaturesForAddress: async (addr: PublicKey) => {
        asked.push(addr.toBase58());
        return [...txs].reverse().map((t) => ({ signature: t.sig, slot: t.slot, err: null, blockTime: null, memo: null }));
      },
      getTransaction: async (sig: string) => parse(txs.find((t) => t.sig === sig)!.raw),
      getSignatureStatuses: async () => ({ value: [] }),
      onLogs: () => 0,
      removeOnLogsListener: async () => undefined,
    };
    const seen: string[][] = [];
    const log = { info() {}, warn() {}, error() {}, debug() {} } as never;
    const ix = new Indexer({
      program, rpc: rpc as never, repo, log, pollSec: 3600, finalizeSec: 3600, subscribe: false,
      address: venueProgram.programId, cursorPrefix: 'venue', venueProgramId: VENUE, onApplied: (i) => seen.push(i.venueEvents),
    });
    expect(await ix.sync()).toBe(2);
    expect(asked).toEqual([VENUE]);
    expect(seen).toEqual([['Resolved'], ['MarketTraded']]);
    expect(await repo.getCursor('venue:confirmed')).toBe('V2');
    expect(await repo.getCursor('indexer:confirmed')).toBeNull();
    // The veiled indexer meeting V2 later stores nothing new.
    const veiled = new Indexer({ program, rpc: rpc as never, repo, log, pollSec: 3600, finalizeSec: 3600, subscribe: false, venueProgramId: VENUE });
    expect(await veiled.index('V2', false)).toBe(false);
    expect(await repo.venueTrades(MARKET.toBase58(), 10)).toHaveLength(1);
    await repo.close();
  });
});
