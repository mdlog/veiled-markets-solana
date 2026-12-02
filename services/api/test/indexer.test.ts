// Indexer: event decoding against getTransaction responses shaped exactly as a validator returns them (parsed by
// web3.js), and the sync / finalize loop (ordering, idempotency, failed transactions, reorg rollback).
import BN from 'bn.js';
import { PublicKey } from '@solana/web3.js';
import { describe, expect, it } from 'vitest';
import { Repository } from '../src/db/repository.js';
import { Indexer } from '../src/indexer/indexer.js';
import { parseVeiledTx, TruncatedLogsError } from '../src/indexer/parse.js';
import { leavesEvent, parse, rawTx, transactData, withdrawnEvent } from './helpers/chain-tx.js';
import { FIX_MARKET, fx } from './helpers/fixtures.js';
import { coder, legacyProgram, program } from './helpers/program.js';

const T = fx.transacts;
const D = fx.deposits[0];
const hex32 = (dec: string) => BigInt(dec).toString(16).padStart(64, '0');

function depositRaw(slot: number, mode: 'cpi' | 'legacy' = 'cpi') {
  const ixData = coder.instruction.encode('deposit', {
    amount: new BN(D.amount),
    inner: [...Buffer.from(D.innerHex, 'hex')],
    memo: Buffer.from(D.memoHex, 'hex'),
  });
  return rawTx({
    slot,
    ixData,
    mode,
    events: [{
      name: 'Deposited',
      data: {
        index: new BN(D.index), commitment: [...Buffer.from(D.commitmentHex, 'hex')], amount: new BN(D.amount),
        depositor: new PublicKey(D.depositor.base58), memo: Buffer.from(D.memoHex, 'hex'),
        root: [...Buffer.from(hex32(D.rootAfter), 'hex')],
      },
    }],
  });
}
const buyRaw = (slot: number, extra: Partial<Parameters<typeof rawTx>[0]> = {}) =>
  rawTx({ slot, ixData: transactData(T.BUY), events: [{ name: 'Leaves', data: leavesEvent(T.BUY) }], ...extra });

describe('parseVeiledTx', () => {
  it('deposit → commitment + zero leaf, root after the pair', async () => {
    const r = parseVeiledTx(program, 'd1', await parse(depositRaw(100)), false);
    expect(r.leaves).toEqual([
      { index: 0, commitment: D.commitmentHex, memo: D.memoHex, mintedAmount: null, action: 0, market: null, side: null },
      { index: 1, commitment: '0'.repeat(64), memo: '', mintedAmount: null, action: 0, market: null, side: null },
    ]);
    expect(r.roots).toEqual([{ leafCount: 2, root: hex32(D.rootAfter) }]);
    expect(r.nullifiers).toEqual([]);
    expect(r).toMatchObject({ slot: 100, blockTime: 1_800_000_100, finalized: false });
  });

  it('transact (BUY) → change + minted leaves with memos, minted amount, market; nullifiers from the emit_cpi! Leaves event', async () => {
    const r = parseVeiledTx(program, 'b1', await parse(buyRaw(101)), true);
    expect(r.nullifiers).toEqual([T.BUY.nf1Hex, T.BUY.nf2Hex]);
    expect(r.warnings).toBeUndefined(); // the instruction data agrees
    expect(r.leaves).toEqual([
      { index: T.BUY.insert.index, commitment: T.BUY.insert.leftHex, memo: T.BUY.args.change_memo, mintedAmount: null, action: 1, market: FIX_MARKET, side: 1 },
      {
        index: T.BUY.insert.index + 1, commitment: T.BUY.insert.rightHex, memo: T.BUY.args.new_memo,
        mintedAmount: String(T.BUY.minted.assumedAmount), action: 1, market: FIX_MARKET, side: 1,
      },
    ]);
    expect(r.events.map((e) => e.name)).toEqual(['Leaves']);
    expect(r.finalized).toBe(true);
  });

  it('WITHDRAW → no market, no minted amount; Leaves + Withdrawn carry the same pair once', async () => {
    const raw = rawTx({
      slot: 5,
      ixData: transactData(T.WITHDRAW),
      events: [{ name: 'Withdrawn', data: withdrawnEvent(T.WITHDRAW) }, { name: 'Leaves', data: leavesEvent(T.WITHDRAW) }],
    });
    const r = parseVeiledTx(program, 'w', await parse(raw), false);
    expect(r.leaves[1]).toMatchObject({ market: null, mintedAmount: null, action: 4, side: null });
    expect(r.events.map((e) => e.name)).toEqual(['Withdrawn', 'Leaves']);
    expect(r.events[0].data).toMatchObject({ recipient: T.WITHDRAW.args.recipient, fee: BigInt(T.WITHDRAW.args.fee), nf1: T.WITHDRAW.nf1Hex });
    expect(r.nullifiers).toEqual([T.WITHDRAW.nf1Hex, T.WITHDRAW.nf2Hex]);
  });

  it('only self-CPIs signed by the event authority are events: a forged first account or a top-level tag is ignored', async () => {
    const forged = parseVeiledTx(program, 'x', await parse(buyRaw(9, { forgeAuthority: true })), false);
    expect(forged.leaves).toEqual([]);
    expect(forged.nullifiers).toEqual([T.BUY.nf1Hex, T.BUY.nf2Hex]); // still spent: the instruction data says so
    const top = rawTx({ slot: 10, ixData: transactData(T.SELL), events: [], topLevelEvent: { name: 'Leaves', data: leavesEvent(T.BUY) } });
    expect(parseVeiledTx(program, 'y', await parse(top), false).leaves).toEqual([]);
  });

  it('nullifiers: the events win over a disagreeing instruction decode, and the mismatch is reported', async () => {
    const other = { ...leavesEvent(T.BUY), nf1: [...Buffer.alloc(32, 0x11)] };
    const r = parseVeiledTx(program, 'm', await parse(rawTx({ slot: 11, ixData: transactData(T.BUY), events: [{ name: 'Leaves', data: other }] })), false);
    expect(r.nullifiers).toEqual(['11'.repeat(32), T.BUY.nf2Hex]);
    expect(r.warnings?.[0]).toMatch(/nullifier cross-check failed in m/);
  });

  it('legacy emit! program: events from the logs, nullifiers from the transact instruction', async () => {
    const raw = rawTx({ slot: 12, ixData: transactData(T.BUY), events: [{ name: 'Leaves', data: leavesEvent(T.BUY) }], mode: 'legacy' });
    const r = parseVeiledTx(legacyProgram, 'l', await parse(raw), false);
    expect(r.leaves.map((l) => l.commitment)).toEqual([T.BUY.insert.leftHex, T.BUY.insert.rightHex]);
    expect(r.nullifiers).toEqual([T.BUY.nf1Hex, T.BUY.nf2Hex]);
    expect((r.events[0].data as { nf1: unknown }).nf1).toBeNull();
  });

  it('register_market → registered market', async () => {
    const m = new PublicKey(FIX_MARKET);
    const raw = rawTx({ slot: 6, ixData: Buffer.from(coder.instruction.encode('register_market', {})), events: [{ name: 'MarketRegistered', data: { market: m, market_id: new BN(7), curated: false } }] });
    expect(parseVeiledTx(program, 'r', await parse(raw), false).registered).toEqual([{ market: FIX_MARKET, marketId: '7', curated: false }]);
  });

  it('a failed transaction yields nothing', async () => {
    const failed = parseVeiledTx(program, 'f', await parse(buyRaw(7, { err: { InstructionError: [0, { Custom: 6001 }] } })), false);
    expect(failed.leaves).toEqual([]);
    expect(failed.nullifiers).toEqual([]);
  });

  it('truncated logs: an error for an emit! program (never a silent gap); with emit_cpi! leaves are safe, only reported', async () => {
    const legacy = buyRaw(8, { truncated: true, mode: 'legacy' });
    await expect(parse(legacy).then((tx) => parseVeiledTx(legacyProgram, 't', tx, false))).rejects.toBeInstanceOf(TruncatedLogsError);
    const r = parseVeiledTx(program, 't2', await parse(buyRaw(8, { truncated: true })), false);
    expect(r.leaves).toHaveLength(2);
    expect(r.warnings?.[0]).toMatch(/logs truncated in t2/);
  });
});

// ---- the sync loop against a fake cluster ----

interface ChainTx { sig: string; slot: number; raw: unknown; finalized: boolean; dropped?: boolean; err?: unknown }

function fakeCluster(txs: ChainTx[]) {
  const visible = (c: string) => txs.filter((t) => !t.dropped && (c === 'confirmed' || t.finalized));
  const calls = { getTransaction: 0 };
  const rpc = {
    getSlot: async (c: string) => (c === 'finalized' ? Math.max(0, ...txs.filter((t) => t.finalized).map((t) => t.slot)) : Math.max(0, ...txs.map((t) => t.slot))),
    getSignaturesForAddress: async (_a: PublicKey, o: { until?: string; before?: string; limit?: number }, c: string) => {
      const list = visible(c).sort((a, b) => b.slot - a.slot);
      const out = [];
      let started = !o.before;
      for (const t of list) {
        if (t.sig === o.until) break;
        if (!started) { started = t.sig === o.before; continue; }
        out.push({ signature: t.sig, slot: t.slot, err: t.err ?? null, memo: null, blockTime: null });
        if (out.length === (o.limit ?? 1000)) break;
      }
      return out;
    },
    getTransaction: async (sig: string, o: { commitment: string }) => {
      calls.getTransaction++;
      const t = visible(o.commitment).find((x) => x.sig === sig);
      return t ? parse(t.raw) : null;
    },
    getSignatureStatuses: async (sigs: string[]) => ({
      value: sigs.map((s) => {
        const t = txs.find((x) => x.sig === s && !x.dropped);
        return t ? { slot: t.slot, confirmations: null, err: t.err ?? null, confirmationStatus: t.finalized ? 'finalized' : 'confirmed' } : null;
      }),
    }),
    onLogs: () => 0,
    removeOnLogsListener: async () => undefined,
  };
  return { rpc, calls };
}

async function indexer(txs: ChainTx[], prog = program) {
  const repo = await Repository.open('sqlite::memory:');
  const { rpc, calls } = fakeCluster(txs);
  const applied: string[] = [];
  const log = { info() {}, warn() {}, error() {}, debug() {} } as never;
  const ix = new Indexer({ program: prog, rpc: rpc as never, repo, log, pollSec: 3600, finalizeSec: 3600, subscribe: false, onApplied: (i) => applied.push(i.signature) });
  return { ix, repo, calls, applied };
}

describe('Indexer', () => {
  it('backfills oldest first, stores leaves/roots/nullifiers, and a second pass is a no-op', async () => {
    const txs: ChainTx[] = [
      { sig: 'S1', slot: 10, raw: depositRaw(10), finalized: true },
      { sig: 'S2', slot: 11, raw: buyRaw(11), finalized: false },
    ];
    const { ix, repo, applied } = await indexer(txs);
    expect(await ix.sync()).toBe(2);
    expect(applied).toEqual(['S1', 'S2']);
    expect(await repo.spentNullifiers([T.BUY.nf1Hex, T.BUY.nf2Hex])).toEqual(new Set([T.BUY.nf1Hex, T.BUY.nf2Hex]));
    expect((await repo.leaves(0, 10)).map((l) => l.index)).toEqual([0, 1]); // BUY leaves sit at index 10+: a gap
    expect(await ix.sync()).toBe(0);
    expect(ix.lag()).toBe(0);
  });

  it('failed transactions are recorded without fetching them', async () => {
    const { ix, repo, calls } = await indexer([{ sig: 'F', slot: 3, raw: null, finalized: true, err: { InstructionError: [0, 'x'] } }]);
    await ix.sync();
    expect(calls.getTransaction).toBe(0);
    expect(await repo.getTx('F')).toEqual({ slot: 3, finalized: false });
  });

  it('finalize: promotes finalized transactions and rolls back one the cluster dropped (reorg)', async () => {
    const txs: ChainTx[] = [
      { sig: 'S1', slot: 10, raw: depositRaw(10), finalized: false },
      { sig: 'S2', slot: 11, raw: buyRaw(11), finalized: false },
    ];
    const { ix, repo } = await indexer(txs);
    await ix.sync();
    // S1 finalizes; S2's fork is abandoned and the cluster finalizes past it.
    txs[0].finalized = true;
    txs[1].dropped = true;
    txs.push({ sig: 'S3', slot: 20, raw: depositRaw(20), finalized: true });
    const r = await ix.finalize();
    expect(r.rolledBack).toBe(1);
    expect(await repo.getTx('S1')).toMatchObject({ finalized: true });
    expect(await repo.getTx('S2')).toBeNull();
    expect(await repo.spentNullifiers([T.BUY.nf1Hex])).toEqual(new Set());
    expect(await repo.getTx('S3')).toMatchObject({ finalized: true });
  });

  it('emit! program: a truncated-log transaction blocks the scan (no hole) and is reported', async () => {
    const { ix, repo } = await indexer(
      [
        { sig: 'S1', slot: 10, raw: depositRaw(10, 'legacy'), finalized: true },
        { sig: 'T', slot: 11, raw: buyRaw(11, { truncated: true, mode: 'legacy' }), finalized: true },
      ],
      legacyProgram,
    );
    await expect(ix.sync()).rejects.toBeInstanceOf(TruncatedLogsError);
    expect(ix.lastError).toMatch(/truncated/);
    expect(await repo.getCursor('indexer:confirmed')).toBeNull(); // will retry from the start; S1 is idempotent
    expect(await repo.getTx('S1')).not.toBeNull();
  });

  it('notify() indexes a signature immediately (e.g. right after a relay)', async () => {
    const txs: ChainTx[] = [];
    const { ix, repo } = await indexer(txs);
    await ix.sync();
    txs.push({ sig: 'N', slot: 30, raw: depositRaw(30), finalized: false });
    ix.notify('N');
    await ix.sync();
    expect(await repo.getTx('N')).not.toBeNull();
  });
});
