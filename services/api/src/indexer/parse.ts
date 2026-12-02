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
  const eventAuthority = program.eventAuthorityPda.toBase58();
  const isMe = (i: number) => keys.get(i)?.toBase58() === me;

  // emit_cpi! events (ARCHITECTURE §12): an inner instruction to this program, signed by its event-authority PDA,
  // data = EVENT_IX_TAG ‖ discriminator ‖ borsh. Only the program can sign for that PDA, so a top-level instruction
  // or one with another first account is not our event (the program would also have failed it).
  const cpiEvents: DecodedEvent[] = [];
  const ixNullifiers: string[] = [];
  const visit = (programIdIndex: number, accounts: readonly number[], data: Uint8Array, inner: boolean) => {
    if (!isMe(programIdIndex)) return;
    const ev = program.eventFromCpiData(data);
    if (ev) {
      if (inner && keys.get(accounts[0])?.toBase58() === eventAuthority) cpiEvents.push(ev);
      return;
    }
    const nfs = program.decodeTransactNullifiers(data);
    if (nfs) ixNullifiers.push(...nfs);
  };
  for (const c of msg.compiledInstructions) visit(c.programIdIndex, c.accountKeyIndexes, c.data, false);
  for (const inner of tx.meta.innerInstructions ?? []) {
    for (const c of inner.instructions) visit(c.programIdIndex, c.accounts, bs58.decode(c.data), true);
  }

  // `emit!` events from the logs: MarketRegistered and ConfigChanged (and every event of a program that predates
  // emit_cpi!). emit_cpi! events never appear in the logs, so the two sources do not overlap. Logs are capped at
  // 10 KB: with tree events in CPIs a truncated log only risks log events (reported); without, it could hide a
  // leaf, so the transaction blocks the indexer instead of leaving a hole in the tree.
  const warnings: string[] = [];
  const fromLogs = program.eventsFromLogs(tx.meta.logMessages ?? []);
  if (fromLogs.truncated) {
    if (!program.emitsCpiEvents) {
      throw new TruncatedLogsError(`logs truncated in ${signature}: switch the program to emit_cpi!`);
    }
    warnings.push(`logs truncated in ${signature}: a MarketRegistered/ConfigChanged event may be missing`);
  }
  const events = [...cpiEvents, ...fromLogs.events];

  // Spent nullifiers: from Leaves/Withdrawn (nf1, nf2) when the program emits them; the transact instruction data
  // is then only a cross-check, and the source while the events do not carry them.
  const fromEvents = [...new Set(events.flatMap((e) => ('nf1' in e && e.nf1 && e.nf2 ? [e.nf1, e.nf2] : [])))];
  const fromIx = [...new Set(ixNullifiers)];
  if (fromEvents.length) {
    base.nullifiers = fromEvents;
    const same = fromIx.length === fromEvents.length && fromIx.every((n) => fromEvents.includes(n));
    if (fromIx.length && !same) {
      warnings.push(`nullifier cross-check failed in ${signature}: events ${fromEvents.join(',')} vs instructions ${fromIx.join(',')}`);
    }
  } else {
    base.nullifiers = fromIx;
  }
  if (warnings.length) base.warnings = warnings;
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
