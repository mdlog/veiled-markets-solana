// Deterministic venue ids and PDA derivations (NEAR-PORT §2.2/§2.3). Pure functions; the encodings
// below are the contract the venue program must match byte-for-byte (see README "Venue"):
// - market id: low 63 bits of sha256(metadata bytes), as a u64. Metadata bytes are the exact bytes
//   whose hash the relayer/API store: a Uint8Array is hashed as-is, a string as UTF-8, any other value
//   as canonical JSON (object keys sorted recursively, no whitespace, UTF-8).
// - round id: sha256(symbol_utf8 || open_ts_i64_LE) — 32 bytes. No length prefix or terminator.
// - ticket id: sha256(legs || nf1) — 32 bytes. Each leg is market_id u64 LE (8 bytes) || outcome u8
//   (1 byte), in slip order; nf1 is the 32-byte big-endian nullifier from planTransact.
// - When a 32-byte id must fit the u64 `asset` of a note, its asset id is the low 63 bits of the hash
//   (assetIdFromHash), the same rule as the market id. PDAs always seed with the full id bytes.
// - PDA id seeds: market ids are u64 LE; round/ticket ids are the full 32-byte hash; `market` in vote
//   seeds is the 32-byte Market PDA; symbols seed feeds as UTF-8 (a numeric symbol is one u8 byte).

import { sha256 } from '@noble/hashes/sha256';
import { PublicKey } from '@solana/web3.js';
import { type PublicKeyLike, bytesToBigInt, pubkeyBytes, u64ToLeBytes } from '../bytes.js';
import { VENUE_PROGRAM_ID } from '../constants.js';

const enc = (s: string): Uint8Array => new TextEncoder().encode(s);
const LOW63_MASK = (1n << 63n) - 1n;

function canonicalJson(value: unknown): string {
  if (value === null || typeof value === 'number' || typeof value === 'boolean') return JSON.stringify(value) ?? 'null';
  if (typeof value === 'string') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
  }
  throw new TypeError('metadata value is not JSON-serializable');
}

/** The exact metadata bytes hashed for a market id (see header). */
export function metadataBytes(metadata: Uint8Array | string | unknown): Uint8Array {
  if (metadata instanceof Uint8Array) return metadata;
  if (typeof metadata === 'string') return enc(metadata);
  return enc(canonicalJson(metadata));
}

/** Market id: low 63 bits of sha256(metadata). */
export function marketIdFromMetadata(metadata: Uint8Array | string | unknown): bigint {
  return bytesToBigInt(sha256(metadataBytes(metadata))) & LOW63_MASK;
}

/** sha256 of the metadata bytes (the `metadata_hash` stored on the Market account). */
export function metadataHash(metadata: Uint8Array | string | unknown): Uint8Array {
  return sha256(metadataBytes(metadata));
}

/** A metadata `decidesAt`: ISO 8601 UTC to the second ("2026-12-07T12:00:00Z"), the one form every reader accepts. */
const DECIDES_AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

/**
 * Unix seconds of a market metadata's `decidesAt` (the earliest moment its result can be final), or null when it is
 * absent or not in the exact form "YYYY-MM-DDTHH:MM:SSZ" naming a real calendar time.
 */
export function decidesAtSeconds(value: unknown): number | null {
  if (typeof value !== 'string' || !DECIDES_AT.test(value)) return null;
  const ms = Date.parse(value);
  return Number.isNaN(ms) || new Date(ms).toISOString() !== `${value.slice(0, 19)}.000Z` ? null : ms / 1000;
}

/**
 * MKT_CREATE carries its create parameters in fields the proof already binds (no circuit change, no new
 * instruction argument): `recipient` = the metadata hash, `side` = n, and `min_output` = this packing of the close
 * time and resolution deadline, both Unix seconds that fit in a u32. `veiled` unpacks them for the venue.
 */
export function packCreateTimes(closeTs: bigint, resolutionDeadline: bigint): bigint {
  const U32 = 0xffff_ffffn;
  if (closeTs <= 0n || closeTs > U32) throw new RangeError('closeTs must be Unix seconds that fit in a u32');
  if (resolutionDeadline <= closeTs || resolutionDeadline > U32) {
    throw new RangeError('resolutionDeadline must be after closeTs and fit in a u32');
  }
  return (closeTs << 32n) | resolutionDeadline;
}

/** The inverse of packCreateTimes. */
export function unpackCreateTimes(minOutput: bigint): { closeTs: bigint; resolutionDeadline: bigint } {
  return { closeTs: minOutput >> 32n, resolutionDeadline: minOutput & 0xffff_ffffn };
}

/** Low 63 bits of a 32-byte hash id, for use as a note's u64 `asset`. */
export function assetIdFromHash(hash: Uint8Array): bigint {
  if (hash.length !== 32) throw new RangeError('hash id must be 32 bytes');
  return bytesToBigInt(hash) & LOW63_MASK;
}

function i64LeBytes(v: bigint): Uint8Array {
  if (v < -(1n << 63n) || v > (1n << 63n) - 1n) throw new RangeError('open_ts must be an i64');
  return u64ToLeBytes(v < 0n ? v + (1n << 64n) : v);
}

/** Round id: sha256(symbol_utf8 || open_ts_i64_LE), 32 bytes. `openTs` is unix seconds. */
export function roundId(symbol: string, openTs: bigint | number): Uint8Array {
  const ts = typeof openTs === 'bigint' ? openTs : BigInt(openTs);
  const pre = new Uint8Array(enc(symbol).length + 8);
  pre.set(enc(symbol), 0);
  pre.set(i64LeBytes(ts), enc(symbol).length);
  return sha256(pre);
}

export interface TicketLeg { marketId: bigint; outcome: number }

/** Ticket id: sha256(legs || nf1); each leg is market_id u64 LE || outcome u8, in order. */
export function ticketId(legs: readonly TicketLeg[], nf1: Uint8Array): Uint8Array {
  if (legs.length === 0) throw new RangeError('a ticket needs at least one leg');
  if (nf1.length !== 32) throw new RangeError('nf1 must be 32 bytes');
  const pre = new Uint8Array(legs.length * 9 + 32);
  legs.forEach((leg, i) => {
    if (!Number.isInteger(leg.outcome) || leg.outcome < 1 || leg.outcome > 255) throw new RangeError('leg outcome must be a u8 (1..4 on the venue)');
    pre.set(u64ToLeBytes(leg.marketId), i * 9);
    pre[i * 9 + 8] = leg.outcome;
  });
  pre.set(nf1, legs.length * 9);
  return sha256(pre);
}

// ------------------------------------------------------------------ PDAs (§2.3)

function find(seeds: Uint8Array[], program: PublicKeyLike): PublicKey {
  const pk = program instanceof PublicKey ? program : new PublicKey(pubkeyBytes(program));
  return PublicKey.findProgramAddressSync(seeds, pk)[0];
}
const venue = (program?: PublicKeyLike): PublicKeyLike => program ?? VENUE_PROGRAM_ID;
const idSeed = (id: bigint | Uint8Array): Uint8Array => (typeof id === 'bigint' ? u64ToLeBytes(id) : id);

export const venueConfigPda = (program?: PublicKeyLike): PublicKey => find([enc('venue')], venue(program));
export const committeePda = (program?: PublicKeyLike): PublicKey => find([enc('committee')], venue(program));
/** The venue vault token account address (SPL USDC owned by the venue PDA). */
export const vaultPda = (program?: PublicKeyLike): PublicKey => find([enc('vault')], venue(program));
export const marketPda = (marketId: bigint, program?: PublicKeyLike): PublicKey => find([enc('market'), u64ToLeBytes(marketId)], venue(program));
export const votePda = (market: PublicKeyLike, voter: PublicKeyLike, program?: PublicKeyLike): PublicKey =>
  find([enc('vote'), pubkeyBytes(market), pubkeyBytes(voter)], venue(program));
export const committeeVotePda = (market: PublicKeyLike, member: PublicKeyLike, program?: PublicKeyLike): PublicKey =>
  find([enc('cvote'), pubkeyBytes(market), pubkeyBytes(member)], venue(program));
/** `symbol` seeds as UTF-8 text ("SOL"), or as its single u8 symbol id when a number is passed. */
export const turboFeedPda = (symbol: string | number, program?: PublicKeyLike): PublicKey =>
  find([enc('feed'), typeof symbol === 'number' ? Uint8Array.of(symbol) : enc(symbol)], venue(program));
export const turboRoundPda = (round: bigint | Uint8Array, program?: PublicKeyLike): PublicKey =>
  find([enc('round'), idSeed(round)], venue(program));
export const parlayGlobalsPda = (program?: PublicKeyLike): PublicKey => find([enc('parlay')], venue(program));
export const ticketPda = (ticket: bigint | Uint8Array, program?: PublicKeyLike): PublicKey =>
  find([enc('ticket'), idSeed(ticket)], venue(program));
/** A crowd-seeded launch (LAUNCH-DESIGN §2.1): `["launch", market_id u64 LE]`, the id its graduated Market will have. */
export const launchPda = (marketId: bigint, program?: PublicKeyLike): PublicKey => find([enc('launch'), u64ToLeBytes(marketId)], venue(program));

/** Every §2.3 seed layout in one place, for tests and for the program to mirror. */
export const VENUE_SEEDS = {
  config: 'venue', committee: 'committee', vault: 'vault', market: 'market', vote: 'vote',
  committeeVote: 'cvote', feed: 'feed', round: 'round', parlay: 'parlay', ticket: 'ticket', launch: 'launch',
} as const;
