// The wallet's spendable records, as the NEAR pages ask for them.
//
// NEAR-origin: src/lib/near/wallet-records.ts. On NEAR a record was an Aleo record plaintext the wallet returned. On
// Solana the private balance is a set of notes the vault reads from the indexer (lib/solana/private.ts), so the
// "spendable record" for a token is the note selection's answer, and the executor picks the actual notes. Only private
// notes count: a private trade never spends the wallet's public mUSDC, and it never deposits on its own (a short
// balance is topped up by a separate, wallet-signed deposit: lib/solana/funding.ts).
import { KIND } from './config';

/** `asset` of a USDC note (the SDK's USDC_ASSET). */
const USDC_ASSET = 1n;
import { noteKeys, refreshNotes } from './private';

/** SOL kept back from a deposit: the deposit transaction's fee. */
export const GAS_RESERVE_MICRO = 10_000n;

/**
 * A record covering `minAmount` of one token's private balance, or null. The pages pass it back to the executor,
 * which spends the notes behind it; the string is the note set's id, not a key.
 */
/** The private USDC balance (unspent kind-1 notes), or null while the balance is locked. */
export async function privateUsdcBalance(): Promise<bigint | null> {
  const keys = await noteKeys().catch(() => null);
  if (!keys) return null;
  const notes = await refreshNotes(false);
  return notes.filter((n) => n.kind === KIND.BALANCE && n.asset === USDC_ASSET && n.status !== 'spent').reduce((s, n) => s + n.amount, 0n);
}

export async function spendableRecord(token: number, minAmount: bigint): Promise<string | null> {
  const keys = await noteKeys().catch(() => null);
  if (!keys) return null;
  const notes = await refreshNotes(false);
  // Solana has one collateral: every USDC note (kind 1) has asset 1, whichever NEAR token slot the page asks about.
  void token;
  const mine = notes.filter((n) => n.kind === KIND.BALANCE && n.asset === USDC_ASSET && n.status !== 'spent');
  const total = mine.reduce((s, n) => s + n.amount, 0n);
  if (total < minAmount) return null;
  return `solana:usdc:${total}`;
}
