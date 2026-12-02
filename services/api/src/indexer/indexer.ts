// Indexer for the Veiled program (ARCHITECTURE.md §8): discovers signatures from a log subscription and from
// polling getSignaturesForAddress (which also backfills from the program's first transaction), fetches each
// transaction at `confirmed`, and stores leaves / roots / nullifiers / events atomically per signature.
// Reorg safety: rows are written at `confirmed` with finalized = 0; a sweep walks `finalized` signatures and promotes
// them; a confirmed transaction whose slot is already below the finalized tip and that the cluster no longer knows is
// rolled back (all its rows removed). The tree endpoint serves only contiguous leaves, so a gap is never skipped.
//
// The same class indexes the venue program (NEAR-PORT §2.2): a second instance polls the venue's address with its own
// cursors. Every transaction goes through the one parser (veiled and venue events), and the repository stores a
// signature once, so a `veiled` transact that CPIs into the venue is stored by whichever instance sees it first.
import type { Connection, Finality, PublicKey } from '@solana/web3.js';
import type { FastifyBaseLogger } from 'fastify';
import type { Repository } from '../db/repository.js';
import type { VeiledProgram } from '../veiled/program.js';
import { parseVeiledTx } from './parse.js';

type Rpc = Pick<
  Connection,
  'getSignaturesForAddress' | 'getTransaction' | 'getSlot' | 'getSignatureStatuses' | 'onLogs' | 'removeOnLogsListener'
>;

export interface IndexerOptions {
  program: VeiledProgram;
  rpc: Rpc;
  repo: Repository;
  log: FastifyBaseLogger;
  pollSec: number;
  finalizeSec: number;
  /** Called after new rows are stored (e.g. to refresh caches or extend ALTs on MarketRegistered). */
  onApplied?: (info: { signature: string; registered: string[]; leaves: number; events: string[]; venueEvents: string[] }) => void;
  subscribe?: boolean;
  /** The address whose signatures are walked (default: the veiled program; the venue program for the venue indexer). */
  address?: PublicKey;
  /** Cursor names prefix (default 'indexer'; 'venue' for the venue indexer). */
  cursorPrefix?: string;
  /** The venue program, whose log events the parser decodes (absent = venue events are not decoded). */
  venueProgramId?: string;
}

/** Passes a hint (log subscription, our own relay) is retried while the RPC cannot serve it, then dropped. */
const HINT_TRIES = 12;
/** logsSubscribe also reports simulated transactions, under the default signature: 64 zero bytes, "111…1". */
const SIMULATION_SIGNATURE = /^1{64}$/;

export class Indexer {
  private pollTimer?: NodeJS.Timeout;
  private finalizeTimer?: NodeJS.Timeout;
  private subscription?: number;
  private syncing?: Promise<number>;
  /** Hinted signatures → failed fetches so far. */
  private pending = new Map<string, number>();
  private stopped = false;
  /** Slot the last complete scan reached (lag = tip − scannedSlot). */
  scannedSlot: number | null = null;
  finalizedSlot: number | null = null;
  tipSlot: number | null = null;
  lastError: string | null = null;

  constructor(private readonly opts: IndexerOptions) {}

  get address(): PublicKey {
    return this.opts.address ?? this.opts.program.programId;
  }

  private get cursorConfirmed(): string {
    return `${this.opts.cursorPrefix ?? 'indexer'}:confirmed`;
  }

  private get cursorFinalized(): string {
    return `${this.opts.cursorPrefix ?? 'indexer'}:finalized`;
  }

  start(): void {
    this.stopped = false;
    if (this.opts.subscribe !== false) {
      try {
        this.subscription = this.opts.rpc.onLogs(
          this.address,
          (l) => {
            if (!l.err) this.notify(l.signature);
          },
          'confirmed',
        );
      } catch (e) {
        this.opts.log.warn({ err: (e as Error).message }, 'indexer: log subscription failed, polling only');
      }
    }
    const poll = () => void this.sync().catch(() => undefined);
    const fin = () => void this.finalize().catch(() => undefined);
    poll();
    this.pollTimer = setInterval(poll, this.opts.pollSec * 1000);
    this.finalizeTimer = setInterval(fin, this.opts.finalizeSec * 1000);
    this.pollTimer.unref();
    this.finalizeTimer.unref();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.pollTimer) clearInterval(this.pollTimer);
    if (this.finalizeTimer) clearInterval(this.finalizeTimer);
    if (this.subscription !== undefined) await this.opts.rpc.removeOnLogsListener(this.subscription).catch(() => undefined);
    await this.syncing?.catch(() => undefined);
  }

  /** A signature seen elsewhere (log subscription, our own relay): index it now instead of at the next poll. */
  notify(signature: string): void {
    if (SIMULATION_SIGNATURE.test(signature)) return;
    if (!this.pending.has(signature)) this.pending.set(signature, 0);
    void this.sync().catch(() => undefined);
  }

  /** One pass: new signatures since the confirmed cursor (all of them on first run), oldest first. */
  sync(): Promise<number> {
    if (this.syncing) return this.syncing;
    this.syncing = this.doSync().finally(() => {
      this.syncing = undefined;
    });
    return this.syncing;
  }

  private async signaturesSince(until: string | undefined, commitment: Finality): Promise<{ signature: string; slot: number; err: unknown }[]> {
    const out: { signature: string; slot: number; err: unknown }[] = [];
    let before: string | undefined;
    for (;;) {
      const page = await this.opts.rpc.getSignaturesForAddress(this.address, { until, before, limit: 1000 }, commitment);
      out.push(...page.map((s) => ({ signature: s.signature, slot: s.slot, err: s.err })));
      if (page.length < 1000 || this.stopped) break;
      before = page[page.length - 1].signature;
    }
    return out.reverse(); // oldest first
  }

  private async doSync(): Promise<number> {
    const tip = await this.opts.rpc.getSlot('confirmed');
    this.tipSlot = tip;
    try {
      const cursor = (await this.opts.repo.getCursor(this.cursorConfirmed)) ?? undefined;
      const sigs = await this.signaturesSince(cursor, 'confirmed');
      const failed = new Set(sigs.filter((s) => s.err).map((s) => s.signature));
      const listed = new Set(sigs.map((s) => s.signature));
      const queue = [...sigs.map((s) => s.signature), ...[...this.pending.keys()].filter((s) => !listed.has(s))];
      let applied = 0;
      for (const sig of queue) {
        if (this.stopped) break;
        if (failed.has(sig)) {
          // A failed transaction changed nothing: record it (so it is never fetched) without a getTransaction call.
          const slot = sigs.find((x) => x.signature === sig)!.slot;
          await this.opts.repo.applyTx({ signature: sig, slot, blockTime: null, finalized: false, leaves: [], roots: [], nullifiers: [], events: [], registered: [] });
        } else if (listed.has(sig)) {
          if (await this.index(sig, false)) applied++;
        } else {
          // A hint only: it must not block the scan. Retry it on later passes, then drop it; if it landed,
          // getSignaturesForAddress lists it and the strict path above indexes it.
          try {
            if (await this.index(sig, false)) applied++;
          } catch {
            const tries = (this.pending.get(sig) ?? 0) + 1;
            if (tries >= HINT_TRIES) this.pending.delete(sig);
            else this.pending.set(sig, tries);
            continue;
          }
        }
        this.pending.delete(sig);
      }
      // The cursor only moves past signatures that were all stored, so a crash mid-way re-reads them (idempotent).
      if (sigs.length) await this.opts.repo.setCursor(this.cursorConfirmed, sigs[sigs.length - 1].signature);
      this.scannedSlot = tip;
      this.lastError = null;
      return applied;
    } catch (e) {
      this.lastError = (e as Error).message;
      // Truncated logs block the scan on purpose: skipping the transaction would leave a hole in the tree.
      this.opts.log.warn({ err: this.lastError }, 'indexer sync failed');
      throw e;
    }
  }

  /** Fetches and stores one transaction. Returns true if new rows were written. */
  async index(signature: string, finalized: boolean): Promise<boolean> {
    const known = await this.opts.repo.getTx(signature);
    if (known && (known.finalized || !finalized)) return false;
    const tx = await this.opts.rpc.getTransaction(signature, {
      commitment: finalized ? 'finalized' : 'confirmed',
      maxSupportedTransactionVersion: 0,
    });
    if (!tx) throw new Error(`transaction ${signature} not available yet`);
    const parsed = parseVeiledTx(this.opts.program, signature, tx, finalized, { venueProgramId: this.opts.venueProgramId });
    for (const w of parsed.warnings ?? []) this.opts.log.error({ signature }, `ALERT ${w}`);
    const unknown = (parsed.venue?.events ?? []).filter((e) => !e.known).map((e) => e.name);
    // A later stage's event (Voted, TurboBet, ...): kept raw in venue_events; decode it once the SDK knows it.
    if (unknown.length) this.opts.log.warn({ signature, unknown }, 'indexer: venue event(s) this version cannot decode, kept raw');
    const isNew = await this.opts.repo.applyTx(parsed);
    if (isNew) {
      const venueEvents = (parsed.venue?.events ?? []).map((e) => e.name);
      this.opts.log.info(
        {
          signature, slot: parsed.slot, leaves: parsed.leaves.length, nullifiers: parsed.nullifiers.length, events: parsed.events.map((e) => e.name),
          ...(venueEvents.length ? { venueEvents } : {}),
        },
        'indexed',
      );
      this.opts.onApplied?.({
        signature,
        registered: parsed.registered.map((r) => r.market),
        leaves: parsed.leaves.length,
        events: parsed.events.map((e) => e.name),
        venueEvents,
      });
    }
    return isNew;
  }

  /** Finalized sweep: promote finalized signatures, roll back confirmed ones the cluster dropped. */
  async finalize(): Promise<{ promoted: number; rolledBack: number }> {
    const cursor = (await this.opts.repo.getCursor(this.cursorFinalized)) ?? undefined;
    const sigs = await this.signaturesSince(cursor, 'finalized');
    let promoted = 0;
    for (const s of sigs) {
      if (this.stopped) break;
      const known = await this.opts.repo.getTx(s.signature);
      if (known?.finalized) continue;
      if (known) promoted += await this.opts.repo.markFinalized([s.signature]);
      else if (await this.index(s.signature, true)) promoted++;
    }
    if (sigs.length) await this.opts.repo.setCursor(this.cursorFinalized, sigs[sigs.length - 1].signature);
    const finalizedTip = await this.opts.rpc.getSlot('finalized');
    this.finalizedSlot = finalizedTip;

    // Anything confirmed at or below the finalized tip but still not finalized: ask the cluster.
    let rolledBack = 0;
    const stale = await this.opts.repo.unfinalizedTxs(finalizedTip);
    for (let i = 0; i < stale.length; i += 256) {
      const batch = stale.slice(i, i + 256);
      const st = await this.opts.rpc.getSignatureStatuses(batch.map((b) => b.signature), { searchTransactionHistory: true });
      for (let j = 0; j < batch.length; j++) {
        const s = st.value[j];
        if (s?.confirmationStatus === 'finalized') {
          promoted += await this.opts.repo.markFinalized([batch[j].signature]);
        } else if (!s || s.err) {
          await this.opts.repo.rollbackTx(batch[j].signature);
          rolledBack++;
          this.opts.log.error({ signature: batch[j].signature, slot: batch[j].slot }, 'indexer: rolled back a transaction the cluster dropped');
        }
      }
    }
    return { promoted, rolledBack };
  }

  lag(): number | null {
    if (this.tipSlot === null || this.scannedSlot === null) return null;
    return Math.max(0, this.tipSlot - this.scannedSlot);
  }
}
