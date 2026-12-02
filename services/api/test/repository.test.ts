// The repository on SQLite (always) and Postgres (when PG_TEST_URL is set, e.g. a throwaway postgres:16 container;
// the suite drops and recreates its own schema).
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { Repository, type IndexedTx } from '../src/db/repository.js';

const hex = (n: number) => n.toString(16).padStart(64, '0');
function tx(sig: string, slot: number, firstLeaf: number, nfs: string[] = [], finalized = false): IndexedTx {
  return {
    signature: sig,
    slot,
    blockTime: 1_800_000_000 + slot,
    finalized,
    leaves: [
      { index: firstLeaf, commitment: hex(firstLeaf + 1000), memo: 'aa', mintedAmount: null, action: 1, market: 'M', side: 1 },
      { index: firstLeaf + 1, commitment: hex(firstLeaf + 2000), memo: 'bb', mintedAmount: '42', action: 1, market: 'M', side: 1 },
    ],
    roots: [{ leafCount: firstLeaf + 2, root: hex(firstLeaf + 9000) }],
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
      expect(await repo.contiguousLeafCount()).toBe(6);
      expect((await repo.leaves(4, 1)).map((l) => l.index)).toEqual([4]);
      expect(await repo.latestRoot()).toMatchObject({ root: hex(9004), leafCount: 6, slot: 12 });
      expect(await repo.recentRoots(2)).toEqual([hex(9004), hex(9002)]);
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
  });
}
