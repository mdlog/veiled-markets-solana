// The LP notes a wallet holds, in the shape the liquidity panel reads.
//
// NEAR-origin: fetchLPTokenRecords and ParsedLPToken of src/lib/credits-record.ts. On Solana an LP position is a
// kind-3 note (NEAR-PORT §2.2), minted by the venue's LP_ADD action: a venue feature this deployment does not serve
// yet, so there are none to find. The shape stays so the panel compiles behind FEATURES.liquidity.
import { lpRecord } from './records';
import { cachedKeys, refreshNotes } from './private';

export interface ParsedLPToken {
  plaintext: string;
  marketId: string | null;
  lpShares: bigint;
  lpNonce: string | null;
  tokenType: number;
  owner: string | null;
}

/** The unspent LP notes of a market (none until the venue's LP actions are live). */
export async function fetchLPTokenRecords(_programId: string, marketId: string): Promise<ParsedLPToken[]> {
  const keys = cachedKeys();
  if (!keys) return [];
  const notes = await refreshNotes(false).catch(() => []);
  return notes
    .filter((n) => n.kind === 3 && n.status !== 'spent' && n.asset.toString() === marketId)
    .map((n) => ({ plaintext: lpRecord(n, keys.wallet, 3), marketId: n.asset.toString(), lpShares: n.amount, lpNonce: n.commitment.toString(), tokenType: 3, owner: keys.wallet }));
}
