// Turns one confirmed transaction of the Veiled program into rows: tree leaves (pairs), roots, spent nullifiers,
// registered markets and the decoded event list. Pure, so it is tested against recorded transactions.
//
// One decoder for the whole project: events come from the SDK's `program.eventsFromTransaction` (workstream B), the
// same function wallets and tests use. It reads the self-CPI events (Deposited, Leaves, Withdrawn, Settled: an inner
// instruction of the program whose single account is its event authority, stack height ≥ 2, ALT-loaded keys
// resolved) and the `emit!` log events (MarketRegistered, ConfigChanged) printed while the program is the innermost
// running one, so no other program can forge either kind.
import bs58 from 'bs58';
import type { VersionedTransactionResponse } from '@solana/web3.js';
import type { IndexedTx } from '../db/repository.js';
import { eventsFromTransaction, type VeiledEvent } from '../sdk.js';
import { hex } from '../util/bytes.js';
import type { VeiledProgram } from '../veiled/program.js';

const ZERO_LEAF = '0'.repeat(64);
const DEFAULT_KEY = '11111111111111111111111111111111';
const MINTING = new Set([1, 2, 3]);
/** §12 F-02: Deposited and Leaves carry `tree: u32` (absent before tree rollover: tree 0). */
const treeOf = (e: VeiledEvent): number => Number((e as { tree?: number | bigint }).tree ?? 0);

type Json = string | number | boolean | bigint | null | Json[] | { [k: string]: Json };

/** An SDK event as storable JSON: bytes as hex, keys as base58 (u64 stay bigint; the repository writes strings). */
export function eventJson(e: VeiledEvent): { name: string; data: Record<string, Json> } {
  const data: Record<string, Json> = {};
  for (const [k, v] of Object.entries(e)) {
    if (k === 'name') continue;
    if (v instanceof Uint8Array) data[k] = hex(v);
    else if (v && typeof v === 'object' && 'toBase58' in v) data[k] = (v as { toBase58(): string }).toBase58();
    else data[k] = v as Json;
  }
  return { name: e.name, data };
}

export function parseVeiledTx(
  program: VeiledProgram,
  signature: string,
  tx: VersionedTransactionResponse,
  finalized: boolean,
): IndexedTx {
  const base: IndexedTx = {
    signature,
    slot: tx.slot,
    blockTime: tx.blockTime ?? null,
    finalized,
    leaves: [],
    roots: [],
    nullifiers: [],
    events: [],
    registered: [],
  };
  // A failed transaction changed nothing; it is stored (empty) only so it is not fetched again.
  if (!tx.meta || tx.meta.err) return base;

  const me = program.programId.toBase58();
  const events = eventsFromTransaction(tx, me);
  const warnings: string[] = [];
  // Self-CPI events cannot be truncated; only a log event (MarketRegistered, ConfigChanged) can be lost.
  if ((tx.meta.logMessages ?? []).includes('Log truncated')) {
    warnings.push(`logs truncated in ${signature}: a MarketRegistered/ConfigChanged event may be missing`);
  }

  // Spent nullifiers come from Leaves/Withdrawn (nf1, nf2). The transact instruction data is a cross-check.
  const fromEvents = [
    ...new Set(events.flatMap((e) => (e.name === 'Leaves' || e.name === 'Withdrawn' ? [hex(e.nf1), hex(e.nf2)] : []))),
  ];
  const fromIx = [...new Set(transactNullifiers(program, tx, me))];
  base.nullifiers = fromEvents.length ? fromEvents : fromIx;
  const same = fromIx.length === fromEvents.length && fromIx.every((n) => fromEvents.includes(n));
  if (!same && (fromIx.length || fromEvents.length)) {
    warnings.push(`nullifier cross-check failed in ${signature}: events [${fromEvents.join(',')}] vs instructions [${fromIx.join(',')}]`);
  }

  base.events = events.map(eventJson);
  for (const e of events) {
    if (e.name === 'Deposited') {
      const index = Number(e.index);
      const tree = treeOf(e);
      base.leaves.push(
        { tree, index, commitment: hex(e.commitment), memo: hex(e.memo), mintedAmount: null, action: 0, market: null, side: null },
        { tree, index: index + 1, commitment: ZERO_LEAF, memo: '', mintedAmount: null, action: 0, market: null, side: null },
      );
      base.roots.push({ tree, leafCount: index + 2, root: hex(e.root) });
    } else if (e.name === 'Leaves') {
      const index = Number(e.index);
      const tree = treeOf(e);
      const market = e.market.toBase58() === DEFAULT_KEY ? null : e.market.toBase58();
      const side = e.side || null;
      base.leaves.push(
        { tree, index, commitment: hex(e.left), memo: hex(e.memoA), mintedAmount: null, action: e.action, market, side },
        {
          tree,
          index: index + 1,
          commitment: hex(e.right),
          memo: hex(e.memoB),
          mintedAmount: MINTING.has(e.action) ? e.mintedAmount.toString() : null,
          action: e.action,
          market,
          side,
        },
      );
      base.roots.push({ tree, leafCount: index + 2, root: hex(e.root) });
    } else if (e.name === 'MarketRegistered') {
      base.registered.push({ market: e.market.toBase58(), marketId: e.marketId.toString(), curated: e.curated });
    }
  }
  if (warnings.length) base.warnings = warnings;
  return base;
}

/** Nullifiers in the transaction's `transact` instructions (top level or CPI'd), for the cross-check. */
function transactNullifiers(program: VeiledProgram, tx: VersionedTransactionResponse, me: string): string[] {
  const msg = tx.transaction.message;
  const keys = msg.getAccountKeys({ accountKeysFromLookups: tx.meta?.loadedAddresses ?? undefined });
  const out: string[] = [];
  const visit = (programIdIndex: number, data: Uint8Array) => {
    if (keys.get(programIdIndex)?.toBase58() !== me) return;
    const nfs = program.decodeTransactNullifiers(data);
    if (nfs) out.push(...nfs);
  };
  for (const c of msg.compiledInstructions) visit(c.programIdIndex, c.data);
  for (const inner of tx.meta?.innerInstructions ?? []) for (const c of inner.instructions) visit(c.programIdIndex, bs58.decode(c.data));
  return out;
}
