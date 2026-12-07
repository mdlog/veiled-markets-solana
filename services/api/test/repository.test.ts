// The repository on SQLite (always) and Postgres (when PG_TEST_URL is set, e.g. a throwaway postgres:16 container;
// the suite drops and recreates its own schema).
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { Repository, type IndexedTx } from '../src/db/repository.js';

const hex = (n: number) => n.toString(16).padStart(64, '0');
function tx(sig: string, slot: number, firstLeaf: number, nfs: string[] = [], finalized = false, tree = 0): IndexedTx {
  return {
    signature: sig,
    slot,
    blockTime: 1_800_000_000 + slot,
    finalized,
    leaves: [
      { tree, index: firstLeaf, commitment: hex(firstLeaf + 1000), memo: 'aa', mintedAmount: null, action: 1, market: 'M', side: 1 },
      { tree, index: firstLeaf + 1, commitment: hex(firstLeaf + 2000), memo: 'bb', mintedAmount: '42', action: 1, market: 'M', side: 1 },
    ],
    roots: [{ tree, leafCount: firstLeaf + 2, root: hex(firstLeaf + 9000 + tree * 100_000) }],
    nullifiers: nfs,
    events: [{ name: 'Leaves', data: { index: BigInt(firstLeaf) } }],
    registered: [],
  };
}

const targets: [string, string | undefined][] = [
  ['sqlite', 'sqlite::memory:'],
  ['postgres', process.env.PG_TEST_URL],
];

for (const [name, url] of targets) {
  describe.skipIf(!url)(`Repository (${name})`, () => {
    let repo: Repository;
    const opened: Repository[] = [];

    beforeEach(async () => {
      if (name === 'postgres') {
        const r = await Repository.open(url!, { migrate: false });
        await r.db.exec('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
        await r.close();
      }
      repo = await Repository.open(url!);
      opened.push(repo);
    });
    afterAll(async () => {
      for (const r of opened) await r.close().catch(() => undefined);
    });

    it('migrates idempotently and pings', async () => {
      expect(await repo.ping()).toBe(true);
      const again = await Repository.open(url!);
      opened.push(again);
      expect(await again.ping()).toBe(true);
    });

    it('applyTx is atomic and idempotent; a replay only promotes to finalized', async () => {
      expect(await repo.applyTx(tx('s1', 10, 0, ['n1', 'n2']))).toBe(true);
      expect(await repo.applyTx(tx('s1', 10, 0, ['n1', 'n2']))).toBe(false);
      expect(await repo.getTx('s1')).toEqual({ slot: 10, finalized: false });
      await repo.applyTx(tx('s1', 10, 0, ['n1', 'n2'], true));
      expect(await repo.getTx('s1')).toEqual({ slot: 10, finalized: true });
      expect(await repo.eventCount()).toBe(1);
      expect([...(await repo.spentNullifiers(['n1', 'n2', 'n3']))].sort()).toEqual(['n1', 'n2']);
    });

    it('serves leaves in order and stops at the first gap; roots newest first', async () => {
      await repo.applyTx(tx('s1', 10, 0));
      await repo.applyTx(tx('s3', 12, 4)); // leaves 2-3 not indexed yet
      expect((await repo.leaves(0, 100)).map((l) => l.index)).toEqual([0, 1]);
      expect(await repo.contiguousLeafCount()).toBe(2);
      await repo.applyTx(tx('s2', 11, 2));
      const all = await repo.leaves(0, 100);
      expect(all.map((l) => l.index)).toEqual([0, 1, 2, 3, 4, 5]);
      expect(all[1]).toMatchObject({ commitment: hex(2000), memo: 'bb', mintedAmount: '42', market: 'M', side: 1, signature: 's1', finalized: false });
      // Each leaf carries its transaction's block time (unix seconds, a number on both drivers).
      expect(all.map((l) => l.blockTime)).toEqual([1_800_000_010, 1_800_000_010, 1_800_000_011, 1_800_000_011, 1_800_000_012, 1_800_000_012]);
      expect(await repo.contiguousLeafCount()).toBe(6);
      expect((await repo.leaves(4, 1)).map((l) => l.index)).toEqual([4]);
      expect(await repo.latestRoot()).toMatchObject({ root: hex(9004), leafCount: 6, slot: 12 });
      expect(await repo.recentRoots(2)).toEqual([hex(9004), hex(9002)]);
    });

    it('one leaf sequence per tree (§12 F-02): indexes restart at 0, roots and gaps are per tree', async () => {
      await repo.applyTx(tx('a1', 10, 0));
      await repo.applyTx(tx('a2', 11, 2));
      await repo.applyTx(tx('b1', 12, 0, [], false, 1)); // tree 1, same indexes
      expect((await repo.leaves(0, 100, 0)).map((l) => [l.tree, l.index])).toEqual([[0, 0], [0, 1], [0, 2], [0, 3]]);
      expect((await repo.leaves(0, 100, 1)).map((l) => [l.tree, l.index])).toEqual([[1, 0], [1, 1]]);
      expect(await repo.contiguousLeafCount(0)).toBe(4);
      expect(await repo.contiguousLeafCount(1)).toBe(2);
      expect(await repo.leafCount()).toBe(6);
      expect(await repo.maxTree()).toBe(1);
      expect(await repo.latestRoot(1)).toMatchObject({ root: hex(109_000), leafCount: 2 });
      expect(await repo.recentRoots(10, 0)).toEqual([hex(9002), hex(9000)]);
      expect(await repo.recentRoots(10, 1)).toEqual([hex(109_000)]);
      await repo.applyTx(tx('b3', 13, 4, [], false, 1)); // gap at 2-3 in tree 1 only
      expect(await repo.contiguousLeafCount(1)).toBe(2);
      expect(await repo.contiguousLeafCount(0)).toBe(4);
    });

    it('migration 4 keeps the leaves and roots indexed before trees existed, as tree 0', async () => {
      if (name === 'postgres') {
        const r = await Repository.open(url!, { migrate: false });
        await r.db.exec('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
        await r.close();
      }
      const fresh = name === 'sqlite' ? await Repository.open('sqlite::memory:', { migrate: false }) : await Repository.open(url!, { migrate: false });
      opened.push(fresh);
      const { MIGRATIONS, migrate } = await import('../src/db/migrations.js');
      const all = MIGRATIONS.splice(0);
      try {
        MIGRATIONS.push(...all.filter((m) => m.id < 4));
        await migrate(fresh.db);
        await fresh.db.run("INSERT INTO txs (signature, slot, block_time, finalized, seen_at) VALUES ('old', 5, NULL, 1, 0)");
        await fresh.db.run("INSERT INTO leaves (idx, commitment, memo, minted_amount, action, market, side, slot, signature) VALUES (0, 'c0', 'm', NULL, 0, NULL, NULL, 5, 'old')");
        await fresh.db.run("INSERT INTO leaves (idx, commitment, memo, minted_amount, action, market, side, slot, signature) VALUES (1, 'c1', '', NULL, 0, NULL, NULL, 5, 'old')");
        await fresh.db.run("INSERT INTO roots (leaf_count, root, slot, signature) VALUES (2, 'r2', 5, 'old')");
        MIGRATIONS.splice(0, MIGRATIONS.length, ...all);
        expect(await migrate(fresh.db)).toEqual(all.filter((m) => m.id >= 4).map((m) => m.id));
      } finally {
        MIGRATIONS.splice(0, MIGRATIONS.length, ...all);
      }
      expect((await fresh.leaves(0, 10, 0)).map((l) => [l.tree, l.index, l.commitment, l.blockTime])).toEqual([[0, 0, 'c0', null], [0, 1, 'c1', null]]);
      expect(await fresh.latestRoot(0)).toMatchObject({ root: 'r2', leafCount: 2 });
      // The new key allows the same index in another tree.
      await fresh.applyTx(tx('new', 6, 0, [], false, 1));
      expect(await fresh.contiguousLeafCount(1)).toBe(2);
    });

    it('rollback removes a transaction; nullifier seq never goes backwards', async () => {
      await repo.applyTx(tx('s1', 10, 0, ['n1', 'n2']));
      await repo.applyTx(tx('s2', 11, 2, ['n3', 'n4']));
      expect((await repo.nullifiersFrom(0, 10)).map((x) => [x.seq, x.nullifier])).toEqual([[1, 'n1'], [2, 'n2'], [3, 'n3'], [4, 'n4']]);
      await repo.rollbackTx('s2');
      expect(await repo.getTx('s2')).toBeNull();
      expect(await repo.contiguousLeafCount()).toBe(2);
      expect(await repo.spentNullifiers(['n3'])).toEqual(new Set());
      await repo.applyTx(tx('s2b', 12, 2, ['n5', 'n6']));
      expect((await repo.nullifiersFrom(3, 10)).map((x) => [x.seq, x.nullifier])).toEqual([[5, 'n5'], [6, 'n6']]);
    });

    it('finalization bookkeeping', async () => {
      await repo.applyTx(tx('s1', 10, 0));
      await repo.applyTx(tx('s2', 20, 2));
      expect((await repo.unfinalizedTxs(15)).map((t) => t.signature)).toEqual(['s1']);
      expect(await repo.markFinalized(['s1', 'nope'])).toBe(1);
      expect(await repo.lastIndexedSlot()).toEqual({ confirmed: 20, finalized: 10 });
    });

    it('cursors and registered markets', async () => {
      expect(await repo.getCursor('c')).toBeNull();
      await repo.setCursor('c', 'a');
      await repo.setCursor('c', 'b');
      expect(await repo.getCursor('c')).toBe('b');
      await repo.applyTx({ ...tx('r', 5, 100), leaves: [], roots: [], registered: [{ market: 'MK', marketId: '7', curated: true }] });
      expect(await repo.registeredMarkets()).toEqual(new Map([['MK', { marketId: '7', curated: true }]]));
    });

    it('relay claims: one attempt at a time; failed attempts can be retried', async () => {
      const rec = { id: 'r1', nf1: 'a', nf2: 'b', action: 1, market: 'M' };
      expect(await repo.claimRelay(rec)).toBe(true);
      expect(await repo.claimRelay(rec)).toBe(false);
      await repo.updateRelay('r1', { status: 'failed', error: 'sim' });
      expect(await repo.claimRelay(rec)).toBe(true);
      await repo.updateRelay('r1', { status: 'confirmed', signature: 'SIG' });
      expect(await repo.claimRelay(rec)).toBe(false);
      expect(await repo.getRelay('r1')).toMatchObject({ status: 'confirmed', signature: 'SIG', error: null });
      expect((await repo.lastRelay())?.id).toBe('r1');
      expect(await repo.staleRelays(-1)).toEqual([]);
    });

    it('lookup tables, ATA budget, swaps and price snapshots', async () => {
      await repo.upsertAlt('ALT', 'combined', 12);
      await repo.upsertAlt('ALT', 'combined', 20);
      expect(await repo.listAlts()).toEqual([{ address: 'ALT', kind: 'combined', entries: 20 }]);
      await repo.setMarketAlt('M', 'ALT', 99);
      expect(await repo.getMarketAlt('M')).toEqual({ alt: 'ALT', extendedSlot: 99 });
      await repo.recordAtaCreation('ata', 'owner', 'mint', 'sig');
      expect(await repo.ataCreationsSince(Date.now() - 60_000)).toBe(1);
      const sw = { signature: 'x', ix: 1, market: 'M', slot: 5, blockTime: 100, trader: 'T', direction: 'usdcToYes', amountIn: '10', amountOut: '20', priceYes: 0.49 };
      expect(await repo.insertSwaps('devnet', [sw, sw])).toBe(1);
      expect(await repo.swaps('devnet', 'M', 10)).toEqual([sw]);
      expect(await repo.swaps('mainnet', 'M', 10)).toEqual([]);
      expect(await repo.snapshotPrice('devnet', 'M', 100, 0.5)).toBe(true);
      expect(await repo.snapshotPrice('devnet', 'M', 120, 0.5)).toBe(false); // unchanged price: skipped
      expect(await repo.snapshotPrice('devnet', 'M', 140, 0.6)).toBe(true);
      expect(await repo.priceSnapshots('devnet', 'M', 0)).toEqual([{ ts: 100, priceYes: 0.5 }, { ts: 140, priceYes: 0.6 }]);
    });

    it('migration 12 adds evidence files to a store with content; an item and its files are stored together, once', async () => {
      if (name === 'postgres') {
        const r = await Repository.open(url!, { migrate: false });
        await r.db.exec('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
        await r.close();
      }
      const fresh = name === 'sqlite' ? await Repository.open('sqlite::memory:', { migrate: false }) : await Repository.open(url!, { migrate: false });
      opened.push(fresh);
      const { MIGRATIONS, migrate } = await import('../src/db/migrations.js');
      const all = MIGRATIONS.splice(0);
      const old = { hash: 'aa'.repeat(32), marketId: '7', item: 'I0', itemId: '70', index: 0, note: 'no files', links: [], salt: '01'.repeat(32) };
      try {
        MIGRATIONS.push(...all.filter((m) => m.id < 12));
        await migrate(fresh.db);
        expect(await fresh.putEvidenceContent(old)).toBe(true);
        MIGRATIONS.splice(0, MIGRATIONS.length, ...all);
        expect(await migrate(fresh.db)).toEqual([12]);
        expect(await migrate(fresh.db)).toEqual([]);
      } finally {
        MIGRATIONS.splice(0, MIGRATIONS.length, ...all);
      }
      expect(all.at(-1)).toMatchObject({ id: 12, name: 'evidence_files' });
      // Content stored before the migration reads as before: no files.
      expect((await fresh.evidenceContent('7', old.hash))?.files).toBeUndefined();

      const csv = new Uint8Array(Buffer.from('date,close\n2026-12-06,61.15\n'));
      const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 255, 128]);
      const f0 = { name: 'close.csv', type: 'text/csv', bytes: csv.length, sha256: 'c0'.repeat(32), data: csv };
      const f1 = { name: 'chart.png', type: 'image/png', bytes: png.length, sha256: 'c1'.repeat(32), data: png };
      const row = { ...old, hash: 'bb'.repeat(32), item: 'I1', itemId: '71', index: 1, note: 'two files', files: [f0, f1] };
      expect(await fresh.putEvidenceContent(row)).toBe(true);
      // A repeat stores nothing (the hash commits the files).
      expect(await fresh.putEvidenceContent(row)).toBe(false);
      const meta = (f: typeof f0) => ({ name: f.name, type: f.type, bytes: f.bytes, sha256: f.sha256 });
      expect((await fresh.evidenceContent('7', row.hash))?.files).toEqual([meta(f0), meta(f1)]);
      const contents = await fresh.evidenceContents('7');
      expect(contents.get(row.hash)?.files).toEqual([meta(f0), meta(f1)]);
      expect(contents.get(old.hash)?.files).toBeUndefined();
      const stored = await fresh.evidenceFilesOf('7', row.hash);
      expect(stored.map((f) => [f.position, f.name, f.bytes, Buffer.from(f.data).equals(Buffer.from(f.name === 'close.csv' ? csv : png))])).toEqual([
        [0, 'close.csv', csv.length, true], [1, 'chart.png', png.length, true],
      ]);
      expect(await fresh.evidenceFilesOf('7', old.hash)).toEqual([]);
      expect(await fresh.evidenceFile('7', f1.sha256)).toMatchObject({ contentHash: row.hash, position: 1, marketId: '7', name: 'chart.png', type: 'image/png', bytes: png.length });
      expect(Buffer.from((await fresh.evidenceFile('7', f1.sha256))!.data).equals(Buffer.from(png))).toBe(true);
      // By market: the same sha256 under another market is not this market's file.
      expect(await fresh.evidenceFile('8', f1.sha256)).toBeNull();
      // The content and its files go in one transaction: a file that cannot be stored leaves no content either.
      const broken = { ...old, hash: 'cc'.repeat(32), index: 2, files: [{ ...f0, name: null as unknown as string }] };
      await expect(fresh.putEvidenceContent(broken)).rejects.toThrow();
      expect(await fresh.evidenceContent('7', broken.hash)).toBeNull();
    });

    it('poolDeposits lists the deposits since a time, newest first, with the depositor and the amount', async () => {
      // tx() gives each transaction the block time 1 800 000 000 + its slot.
      const deposit = (sig: string, slot: number, depositor: string, amount: bigint): IndexedTx => ({
        ...tx(sig, slot, slot * 2),
        events: [{ name: 'Deposited', data: { tree: 0, index: BigInt(slot * 2), amount, depositor } }],
      });
      await repo.applyTx(deposit('d1', 100, 'WalletA', 25_000_000n));
      await repo.applyTx(deposit('d2', 200, 'WalletB', 10_000_000n));
      await repo.applyTx(deposit('d3', 300, 'WalletA', 25_000_000n));
      await repo.applyTx(tx('t1', 400, 800)); // a relayed action: a Leaves event, no deposit
      await repo.applyTx({ ...deposit('d4', 500, 'WalletC', 5_000_000n), blockTime: null }); // no block time yet: left out
      expect(await repo.poolDeposits(1_800_000_000, 10)).toEqual([
        { blockTime: 1_800_000_300, depositor: 'WalletA', amount: '25000000' },
        { blockTime: 1_800_000_200, depositor: 'WalletB', amount: '10000000' },
        { blockTime: 1_800_000_100, depositor: 'WalletA', amount: '25000000' },
      ]);
      expect((await repo.poolDeposits(1_800_000_200, 10)).map((d) => d.blockTime)).toEqual([1_800_000_300, 1_800_000_200]);
      expect((await repo.poolDeposits(1_800_000_000, 2)).map((d) => d.blockTime)).toEqual([1_800_000_300, 1_800_000_200]);
      expect(await repo.poolDeposits(1_800_000_301, 10)).toEqual([]);
    });
  });
}
