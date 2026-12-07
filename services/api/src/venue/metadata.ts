// Venue market metadata (NEAR-PORT §2.2, N-16): only its sha256 lives on chain (`Market.metadata_hash`), the body lives
// here. The hash is the SDK's `metadataHash` over `metadataBytes` (canonical JSON: keys sorted, no whitespace, UTF-8),
// so a client and this server compute the same bytes from the same document. The server never rewrites a document:
// it validates it strictly (a rewrite would change the hash the client already bound in its proof) and refuses what
// does not fit.
import type { PublicKey } from '@solana/web3.js';
import { assetIdFromHash, decidesAtSeconds, metadataBytes, metadataHash, type VenueMetadata } from '../sdk.js';
import { ApiError, badRequest } from '../util/errors.js';
import { hex } from '../util/bytes.js';

/** Canonical bytes bound (brief: ≤ 4 KB). */
export const METADATA_MAX_BYTES = 4096;
/** Category ids (the create page's CATEGORIES). */
export const VENUE_CATEGORIES: Record<number, string> = {
  1: 'Politics', 2: 'Sports', 3: 'Crypto', 4: 'Culture', 5: 'AI & Tech', 6: 'Macro', 7: 'Science', 8: 'Climate',
};

const KEYS = new Set(['question', 'outcomeLabels', 'description', 'category', 'resolutionSource', 'imageUrl', 'decidesAt']);
// C0 controls, DEL, C1 controls, and the Unicode line/paragraph separators and bidi overrides (they make a question
// read differently from what was hashed).
const CONTROL = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/;
const CONTROL_OR_NL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/;

const bad = (field: string, message: string) => badRequest('bad_metadata', `${field}: ${message}`, { field });

function text(v: unknown, field: string, o: { min: number; max: number; multiline?: boolean }): string {
  if (typeof v !== 'string') throw bad(field, 'must be a string');
  if (v !== v.trim()) throw bad(field, 'must not start or end with whitespace (the server hashes it as posted)');
  // Length in code points (what a reader counts), not UTF-16 units.
  const len = [...v].length;
  if (len < o.min) throw bad(field, o.min === 1 ? 'must not be empty' : `must be at least ${o.min} characters`);
  if (len > o.max) throw bad(field, `must be at most ${o.max} characters`);
  if ((o.multiline ? CONTROL : CONTROL_OR_NL).test(v)) throw bad(field, 'must not contain control characters');
  if (v.normalize('NFC') !== v) throw bad(field, 'must be Unicode NFC (normalize it before hashing)');
  return v;
}

/**
 * Strict schema check of a posted document. Returns it unchanged (the exact object whose canonical bytes are hashed).
 */
export function validateMetadata(body: unknown): VenueMetadata {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw badRequest('bad_metadata', 'the body must be a JSON object');
  const o = body as Record<string, unknown>;
  for (const k of Object.keys(o)) if (!KEYS.has(k)) throw bad(k, 'unknown field');
  text(o.question, 'question', { min: 1, max: 300 });
  if (!Array.isArray(o.outcomeLabels)) throw bad('outcomeLabels', 'must be an array of 2 to 4 labels');
  const labels = o.outcomeLabels as unknown[];
  if (labels.length < 2 || labels.length > 4) throw bad('outcomeLabels', 'a market has 2 to 4 outcomes');
  const seen = new Set<string>();
  labels.forEach((l, i) => {
    const s = text(l, `outcomeLabels[${i}]`, { min: 1, max: 64 });
    const k = s.toLocaleLowerCase('en-US');
    if (seen.has(k)) throw bad(`outcomeLabels[${i}]`, 'labels must be distinct');
    seen.add(k);
  });
  text(o.description, 'description', { min: 0, max: 2000, multiline: true });
  if (typeof o.category !== 'number' || !Number.isInteger(o.category) || !VENUE_CATEGORIES[o.category]) {
    throw bad('category', `must be one of ${Object.keys(VENUE_CATEGORIES).join(', ')}`);
  }
  text(o.resolutionSource, 'resolutionSource', { min: 1, max: 500 });
  if (o.imageUrl !== undefined) {
    const u = text(o.imageUrl, 'imageUrl', { min: 1, max: 512 });
    if (!/^(https:\/\/|ipfs:\/\/)\S+$/.test(u)) throw bad('imageUrl', 'must be an https:// or ipfs:// URL without spaces');
    if (u.startsWith('https://')) {
      try {
        new URL(u);
      } catch {
        throw bad('imageUrl', 'is not a valid URL');
      }
    }
  }
  // The earliest moment the result can be final: one exact form, so every reader takes the same instant from it. It
  // is checked against the market's own times when the market is created (relayer/venue.ts checkCreate).
  if (o.decidesAt !== undefined && decidesAtSeconds(o.decidesAt) === null) {
    throw bad('decidesAt', 'must be an ISO 8601 UTC time to the second, such as 2026-12-07T12:00:00Z');
  }
  return o as unknown as VenueMetadata;
}

export interface CanonicalMetadata {
  doc: VenueMetadata;
  /** The canonical JSON (the exact bytes hashed, as UTF-8 text). */
  body: string;
  bytes: number;
  hash: Uint8Array;
  hashHex: string;
  marketId: bigint;
  marketPda: PublicKey;
}

/**
 * Validates, canonicalises (SDK `metadataBytes`) and hashes (SDK `metadataHash`) a document. `marketPda` derives the
 * venue Market PDA of an id. Too large → 413 `metadata_too_large`.
 */
export function canonicalMetadata(body: unknown, marketPda: (id: bigint) => PublicKey): CanonicalMetadata {
  const doc = validateMetadata(body);
  const bytes = metadataBytes(doc);
  if (bytes.length > METADATA_MAX_BYTES) {
    throw new ApiError(413, 'metadata_too_large', `the canonical metadata is ${bytes.length} bytes; at most ${METADATA_MAX_BYTES}`, {
      bytes: bytes.length,
      max_bytes: METADATA_MAX_BYTES,
    });
  }
  const hash = metadataHash(doc);
  const marketId = assetIdFromHash(hash);
  return { doc, body: new TextDecoder().decode(bytes), bytes: bytes.length, hash, hashHex: hex(hash), marketId, marketPda: marketPda(marketId) };
}

/** A path/query hash: 64 hex (an optional 0x prefix), lowercased. */
export function parseHashHex(v: unknown, field = 'hash'): string {
  if (typeof v !== 'string' || !/^(0x)?[0-9a-fA-F]{64}$/.test(v)) throw badRequest('bad_input', `${field} must be 64 hex characters`);
  return v.replace(/^0x/, '').toLowerCase();
}
