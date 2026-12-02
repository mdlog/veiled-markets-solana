// The wallet's spendable records, as the NEAR pages ask for them.
//
// NEAR-origin: src/lib/near/wallet-records.ts. On NEAR a record was an Aleo record plaintext the wallet returned. On
// Solana the private balance is a set of notes the vault reads from the indexer (lib/solana/private.ts), so the
// "spendable record" for a token is the note selection's answer, and the executor picks the actual notes.
import { KIND } from './config';
import { noteKeys, refreshNotes } from './private';

/** SOL kept back from a deposit: the deposit transaction's fee. */
export const GAS_RESERVE_MICRO = 10_000n;

/**
 * A record covering `minAmount` of one token's private balance, or null. The pages pass it back to the executor,
 * which spends the notes behind it; the string is the note set's id, not a key.
 */
export async function spendableRecord(token: number, minAmount: bigint): Promise<string | null> {
  const keys = await noteKeys().catch(() => null);
  if (!keys) return null;
  const notes = await refreshNotes(false);
  const mine = notes.filter((n) => n.kind === KIND.BALANCE && n.asset === BigInt(token) && n.status !== 'spent');
  const total = mine.reduce((s, n) => s + n.amount, 0n);
  if (total < minAmount) return null;
  return `solana:usdc:${total}`;
}
