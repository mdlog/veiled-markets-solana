// Turns one confirmed transaction of the Veiled program into rows: tree leaves (pairs), roots, spent nullifiers,
// registered markets and the decoded event list. Pure, so it is tested against recorded transactions.
import bs58 from 'bs58';
import type { VersionedTransactionResponse } from '@solana/web3.js';
import type { IndexedTx } from '../db/repository.js';
import type { DecodedEvent, VeiledProgram } from '../veiled/program.js';

const ZERO_LEAF = '0'.repeat(64);
const MINTING = new Set([1, 2, 3]);

export class TruncatedLogsError extends Error {}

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

  const msg = tx.transaction.message;
  const keys = msg.getAccountKeys({ accountKeysFromLookups: tx.meta.loadedAddresses ?? undefined });
  const me = program.programId.toBase58();
  const isMe = (i: number) => keys.get(i)?.toBase58() === me;

  const cpiEvents: DecodedEvent[] = [];
  const nullifiers: string[] = [];
  const visit = (programIdIndex: number, data: Uint8Array) => {
    if (!isMe(programIdIndex)) return;
    const ev = program.eventFromCpiData(data);
    if (ev) {
      cpiEvents.push(ev);
      return;
    }
    const nfs = program.decodeTransactNullifiers(data);
    if (nfs) nullifiers.push(...nfs);
  };
  for (const c of msg.compiledInstructions) visit(c.programIdIndex, c.data);
  for (const inner of tx.meta.innerInstructions ?? []) for (const c of inner.instructions) visit(c.programIdIndex, bs58.decode(c.data));

  // emit_cpi! events are complete by construction; `emit!` logs can be truncated (10 KB log cap).
  let events = cpiEvents;
  if (!events.length) {
    const fromLogs = program.eventsFromLogs(tx.meta.logMessages ?? []);
    if (fromLogs.truncated) throw new TruncatedLogsError(`logs truncated in ${signature}: switch the program to emit_cpi!`);
    events = fromLogs.events;
  }

  base.nullifiers = nullifiers;
  base.events = events.map((e) => ({ name: e.name, data: e }));
  for (const e of events) {
    if (e.name === 'Deposited' && 'commitment' in e) {
      base.leaves.push(
        { index: e.index, commitment: e.commitment, memo: e.memo, mintedAmount: null, action: 0, market: null, side: null },
        { index: e.index + 1, commitment: ZERO_LEAF, memo: '', mintedAmount: null, action: 0, market: null, side: null },
      );
      base.roots.push({ leafCount: e.index + 2, root: e.root });
    } else if (e.name === 'Leaves' && 'left' in e) {
      const side = e.side || null;
      base.leaves.push(
        { index: e.index, commitment: e.left, memo: e.memoA, mintedAmount: null, action: e.action, market: e.market, side },
        {
          index: e.index + 1,
          commitment: e.right || ZERO_LEAF,
          memo: e.memoB,
          mintedAmount: MINTING.has(e.action) ? e.mintedAmount.toString() : null,
          action: e.action,
          market: e.market,
          side,
        },
      );
      base.roots.push({ leafCount: e.index + 2, root: e.root });
    } else if (e.name === 'MarketRegistered' && 'marketId' in e) {
      base.registered.push({ market: e.market, marketId: e.marketId.toString(), curated: e.curated });
    }
  }
  return base;
}
