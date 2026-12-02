// Outcome-share records as the market page and the winnings modal read them.
//
// NEAR-origin: ParsedOutcomeShare and fetchOutcomeShareRecords of src/lib/credits-record.ts. On Solana a share note is
// the position (kind 2, asset = pm-AMM market id, sub 1 YES / 2 NO): the records come from the unlocked notes, in the
// plaintext shape the sell and claim forms parse.
import { shareRecord } from './records';
import { noteKeys, refreshNotes } from './private';

export interface ParsedOutcomeShare {
  /** The note's record plaintext (what the sell form shows). */
  plaintext: string;
  marketId: string;
  outcome: number;
  quantity: bigint;
  /** A winning share redeems 1:1, so its claim units are its quantity. */
  claimUnits: bigint;
  /** A cancelled venue market refunds the shares through MKT_REFUND (the executor reads the pro-rata amount). */
  refundAmount: bigint;
  owner?: string;
}

/** The unspent share notes of `marketId` (or of every market when it is undefined), as parsed records. */
export async function fetchOutcomeShareRecords(_programId: string, marketId?: string): Promise<ParsedOutcomeShare[]> {
  const keys = await noteKeys().catch(() => null);
  if (!keys) return [];
  const notes = await refreshNotes(false);
  return notes
    // pm-AMM shares (kind 2) and venue shares (kind 6, asset = the venue market's decimal id).
    .filter((n) => (n.kind === 2 || n.kind === 6) && n.status !== 'spent' && (marketId === undefined || n.asset.toString() === marketId))
    .map((n) => ({
      plaintext: shareRecord(n, keys.wallet, 3),
      marketId: n.asset.toString(),
      outcome: n.sub,
      quantity: n.amount,
      claimUnits: n.amount,
      refundAmount: 0n,
      owner: keys.wallet,
    }));
}
