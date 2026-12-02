// A change signal for the private notes, in the shape the NEAR pages subscribe to.
//
// NEAR-origin: onNotesChanged of src/lib/near/notes/store.ts. On Solana the notes are read from the indexer on
// demand (lib/solana/private.ts), so there is no local ledger to change; this keeps the subscription for the pages
// and fires it when a vault action finishes (see notifyNotesChanged).

type Listener = () => void;
const listeners = new Set<Listener>();

/** Calls `cb` when the notes may have changed. Returns the unsubscribe. */
export function onNotesChanged(cb: Listener): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

/** Fires every subscriber (after a deposit, a trade or a scan). */
export function notifyNotesChanged(): void {
  for (const cb of [...listeners]) cb();
}
