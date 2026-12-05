// The LP notes a wallet holds, in the shape the liquidity panel reads.
//
// NEAR-origin: fetchLPTokenRecords and ParsedLPToken of src/lib/credits-record.ts. On Solana an LP position is a
// kind-3 note (NEAR-PORT §2.2, asset = the venue market's decimal id), minted by the venue's LP_ADD (sub 0) and
// MKT_CREATE (sub 1: the creator's founder LP, which alone earns the market's creator fee).
import { KIND } from './config';
import { FEES } from './market-constants';
import { lpRecord } from './records';
import { cachedKeys, refreshNotes, type Note } from './private';

/** What a Creator LP entry (LP class 1) is, in one line: the creator fee is its alone (devnet VenueConfig 0.5%). */
export const CREATOR_LP_NOTE = `Your liquidity from creating this market: it alone earns the market's ${Number(FEES.CREATOR_FEE_BPS) / 100}% creator fee on every trade.`;

export interface ParsedLPToken {
  plaintext: string;
  marketId: string | null;
  lpShares: bigint;
  lpNonce: string | null;
  tokenType: number;
  owner: string | null;
  /** The LP class (the notes' sub): LP_CLASS.REGULAR, or LP_CLASS.FOUNDER for the creator's LP ("Creator LP"). */
  lpClass: number;
}

/**
 * The unspent LP notes of a venue market, one entry per LP class: a withdrawal spends every note of one class (one
 * proof never mixes them), so the entry shows their total. Its record names the class's largest note.
 */
export function lpTokensOf(notes: readonly Note[], marketId: string, owner: string): ParsedLPToken[] {
  const byClass = new Map<number, Note[]>();
  for (const n of notes) {
    if (n.kind !== KIND.LP || n.status === 'spent' || n.amount === 0n || n.asset.toString() !== marketId) continue;
    byClass.set(n.sub, [...(byClass.get(n.sub) ?? []), n]);
  }
  return [...byClass.entries()]
    .sort(([a], [b]) => a - b)
    .map(([lpClass, list]) => {
      const top = list.reduce((a, b) => (b.amount > a.amount ? b : a));
      return {
        plaintext: lpRecord(top, owner, 3),
        marketId,
        lpShares: list.reduce((s, n) => s + n.amount, 0n),
        lpNonce: top.commitment.toString(),
        tokenType: 3,
        owner,
        lpClass,
      };
    });
}

/** The unspent LP notes of a venue market, per LP class. */
export async function fetchLPTokenRecords(_programId: string, marketId: string): Promise<ParsedLPToken[]> {
  const keys = cachedKeys();
  if (!keys) return [];
  const notes = await refreshNotes(false).catch(() => []);
  return lpTokensOf(notes, marketId, keys.wallet);
}
