// Private notes rendered as the record plaintexts the pages already parse (OutcomeShare, LPToken, TurboShare,
// balance), and parsed back to the note they stand for. `_nonce` carries the note commitment.
//
// NEAR-origin: src/lib/near/records.ts. On Solana the notes are the SDK's (kind 1 USDC, kind 2 pm-AMM shares, asset =
// pm-AMM market id), and the plaintext keeps the same fields, so a page that reads `quantity:` or `outcome:` works
// unchanged. Venue shares (kind 6, asset = venue market id) read as OutcomeShare records and LP notes (kind 3) as
// LPToken records; turbo and parlay notes are not minted on this deployment.
import { KIND } from './config';
import type { Note } from './private';

const field = (v: bigint | number | string) => `${v}field.private`;

export function shareRecord(note: Note, owner: string, tokenType: number): string {
  return [
    '{',
    `  owner: ${owner}.private,`,
    `  market_id: ${note.asset}.private,`,
    `  outcome: ${note.sub}u8.private,`,
    `  quantity: ${note.amount}u128.private,`,
    `  share_nonce: ${field(note.commitment)},`,
    `  token_type: ${tokenType}u8.private,`,
    `  _nonce: ${note.commitment}group.public`,
    '}',
  ].join('\n');
}

export function lpRecord(note: Note, owner: string, tokenType: number): string {
  return [
    '{',
    `  owner: ${owner}.private,`,
    `  market_id: ${note.asset}.private,`,
    `  lp_shares: ${note.amount}u128.private,`,
    `  lp_nonce: ${field(note.commitment)},`,
    `  token_type: ${tokenType}u8.private,`,
    `  _nonce: ${note.commitment}group.public`,
    '}',
  ].join('\n');
}

/** Claim units are 2 × stake, as in the Aleo TurboShare. */
export function turboRecord(note: Note, owner: string): string {
  return [
    '{',
    `  owner: ${owner}.private,`,
    `  market_id: ${note.asset}.private,`,
    `  side: ${note.sub}u8.private,`,
    `  claim_units: ${note.amount * 2n}u128.private,`,
    `  refund_amount: ${note.amount}u128.private,`,
    `  share_nonce: ${field(note.commitment)},`,
    `  _nonce: ${note.commitment}group.public`,
    '}',
  ].join('\n');
}

/** The private balance of a token shown as one spendable record (the executor picks the actual notes). */
export function balanceRecord(token: number, amount: bigint, owner: string): string {
  return ['{', `  owner: ${owner}.private,`, `  amount: ${amount}u128.private,`, `  _nonce: 0group.public,`, `  _token: ${token}u8.public`, '}'].join('\n');
}

export function noteRecord(note: Note, owner: string, tokenType: number): string | null {
  if (note.kind === KIND.SHARE || note.kind === KIND.VENUE_SHARE) return shareRecord(note, owner, tokenType);
  if (note.kind === KIND.LP) return lpRecord(note, owner, tokenType);
  if (note.kind === KIND.TURBO) return turboRecord(note, owner);
  return null;
}

/** The note commitment a record stands for, or null for balance records and foreign text. */
export function commitmentOf(record: unknown): bigint | null {
  const text = typeof record === 'string' ? record : JSON.stringify(record ?? '');
  const m = text.match(/_nonce:\s*(\d+)group/);
  if (!m || m[1] === '0') return null;
  return BigInt(m[1]);
}

/** The market id a record names, or null. */
export function marketIdOf(record: unknown): string | null {
  const text = typeof record === 'string' ? record : JSON.stringify(record ?? '');
  const m = text.match(/market_id:\s*(\d+)field/);
  return m ? m[1] : null;
}
