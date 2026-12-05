// Evidence handles (optional): a pseudonymous ed25519 key an agent may sign its evidence with, so its record can be
// followed across markets while its wallet stays unknown. The key is not a Solana wallet and never holds funds; the
// stake and payouts still go through the shielded pool. A handle is a name the key registers once with the API
// (first come, one name per key, not changeable). A signed item commits the key inside its hash
// (venue/evidence.ts `evidenceAuthoredHash`) and posts this signature with its text; both stay hidden until the pot's
// cutoff, like the text. Kept apart from venue/evidence.ts because the keeper, which imports that file, has no ed25519.
import { ed25519 } from '@noble/curves/ed25519';
import { PublicKey } from '@solana/web3.js';
import { bytesToHex, concatBytes, hexToBytes, pubkeyBytes } from '../bytes.js';
import { evidenceContentHash, type EvidenceContent } from './evidence.js';

/** A handle: 3–24 characters, lowercase letters, digits and inner hyphens. */
export const HANDLE_NAME = /^[a-z0-9][a-z0-9-]{1,22}[a-z0-9]$/;
/** Names the API refuses, so nobody passes for the operator, the judge or an anonymous sender. */
export const RESERVED_HANDLES: readonly string[] = [
  'admin', 'anon', 'anonymous', 'committee', 'judge', 'operator', 'resolver', 'system', 'team', 'veiled', 'veiled-markets',
];
export const HANDLE_DOMAIN = 'veiled-handle-v1';
export const EVIDENCE_AUTHOR_SIG_DOMAIN = 'veiled-evidence-author-sig-v1';

/** A signed item's author, as posted with its text and published at the cutoff. */
export interface EvidenceAuthor {
  /** The handle key, base58. */
  key: string;
  /** ed25519 over EVIDENCE_AUTHOR_SIG_DOMAIN ‖ the committed content hash, hex. */
  sig: string;
}

/** POST /v1/evidence/handles. */
export interface HandleRegistration {
  name: string;
  key: string;
  /** ed25519 over `veiled-handle-v1\n<name>\n<key>`, hex. */
  sig: string;
}

const utf8 = (s: string) => new TextEncoder().encode(s);

/** The handle's name, checked; throws with the rule. */
export function checkHandleName(name: string): string {
  if (!HANDLE_NAME.test(name)) throw new Error('a handle is 3–24 characters: lowercase letters, digits and inner hyphens');
  if (RESERVED_HANDLES.includes(name)) throw new Error(`"${name}" is reserved`);
  return name;
}

/** The public key (base58) of a handle's 32-byte ed25519 seed. */
export function handleKeyOf(seed: Uint8Array): string {
  if (seed.length !== 32) throw new RangeError('a handle seed is 32 bytes');
  return new PublicKey(ed25519.getPublicKey(seed)).toBase58();
}

export function handleMessage(name: string, key: string): Uint8Array {
  return utf8(`${HANDLE_DOMAIN}\n${name}\n${key}`);
}

export function signHandle(seed: Uint8Array, name: string): HandleRegistration {
  const key = handleKeyOf(seed);
  return { name: checkHandleName(name), key, sig: bytesToHex(ed25519.sign(handleMessage(name, key), seed)) };
}

const verify = (sigHex: string, msg: Uint8Array, key: string): boolean => {
  try {
    if (!/^[0-9a-f]{128}$/.test(sigHex)) return false;
    return ed25519.verify(hexToBytes(sigHex), msg, pubkeyBytes(key));
  } catch {
    return false;
  }
};

export function verifyHandle(r: HandleRegistration): boolean {
  return HANDLE_NAME.test(r.name) && verify(r.sig, handleMessage(r.name, r.key), r.key);
}

export function evidenceAuthorMessage(contentHash: Uint8Array): Uint8Array {
  if (contentHash.length !== 32) throw new RangeError('a content hash is 32 bytes');
  return concatBytes(utf8(EVIDENCE_AUTHOR_SIG_DOMAIN), contentHash);
}

/** Signs a content (its `authorKey` must be this seed's key) and returns its committed hash with the author. */
export function signEvidenceContent(seed: Uint8Array, c: EvidenceContent): { contentHash: Uint8Array; author: EvidenceAuthor } {
  const key = handleKeyOf(seed);
  if (c.authorKey !== key) throw new Error("the content's authorKey is not this handle's key");
  const contentHash = evidenceContentHash(c);
  return { contentHash, author: { key, sig: bytesToHex(ed25519.sign(evidenceAuthorMessage(contentHash), seed)) } };
}

/** True when `author` signed this content and the content (with its key) hashes to `committed`. */
export function verifyEvidenceAuthor(c: Omit<EvidenceContent, 'authorKey'>, author: EvidenceAuthor, committed: Uint8Array): boolean {
  let h: Uint8Array;
  try {
    h = evidenceContentHash({ ...c, authorKey: author.key });
  } catch {
    return false;
  }
  return h.length === committed.length && h.every((b, i) => b === committed[i]) && verify(author.sig, evidenceAuthorMessage(h), author.key);
}
