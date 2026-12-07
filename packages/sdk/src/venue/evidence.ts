// Evidence pots (docs/solana/EVIDENCE-DESIGN.md §3, §4.2): the scoring and payout twin of veiled_venue
// `src/evidence/math.rs`, integer for integer, plus the item id and the canonical content hash. Pure bigint, no I/O.
//   score(p, o)   = (1e8 + 2e4·p_o − Σ p_k²) / 2            (p in bps over the n outcomes, o 1-based)
//   Δ(o)          = score(after, o) − score(before, o)
//   payout        = S·(1 + Δ) for Δ ≤ 0 (the loss floored), S·(1 + r·Δ) for Δ > 0 with r = min(1, B / (S·P_w)), floored
//   gains owed    = ceil(min(S·P_w, B·1e8) / 1e8)             (what the funder's close leaves in the pot)
//   advance       = min(S·10 %, min over outcomes of the floored loss payout)   (design §3.5; NEW items, before final)
//   item id       = low 63 bits of sha256("veiled-evidence" ‖ market_id u64 LE ‖ nf1)[24..32]
//   content hash  = sha256(UTF-8 JSON {"v":1,"market":"<id>","note":…,"links":[…],"salt":"<hex>"}, keys in that order;
//                   an item with files adds "files":[{"name","type","bytes","sha256"},…] after "salt")
//                   signed: sha256("veiled-evidence-author-v1" ‖ that ‖ sha256(author key ‖ salt))
//                   declared: sha256("veiled-evidence-declared-v1" ‖ the hash above ‖ sha256(declaration JSON))
import { sha256 } from '@noble/hashes/sha256';
import { PublicKey } from '@solana/web3.js';
import { type PublicKeyLike, bytesToBigInt, bytesToHex, concatBytes, equalBytes, hexToBytes, pubkeyBytes, u64ToLeBytes } from '../bytes.js';
import { VENUE_PROGRAM_ID } from '../constants.js';
import { Reader } from '../program/borsh.js';

/** Scores and deltas are scaled by this (1e8 = a score of 1). */
export const EVIDENCE_SCORE_ONE = 100_000_000n;
/** A forecast's first n slots (basis points) sum to this. */
export const FORECAST_TOTAL = 10_000;
/** Verdicts (`EvidenceItem.verdict`); 0 while unjudged. Any verdict but NEW leaves the forecast unchanged. */
export const VERDICT = { NEW: 1, DUPLICATE: 2, UNVERIFIABLE: 3, IRRELEVANT: 4 } as const;
export type Verdict = (typeof VERDICT)[keyof typeof VERDICT];
/** The advance an item judged NEW may take before its market is final, in bps of its stake (program `EVIDENCE_ADVANCE_BPS`). */
export const EVIDENCE_ADVANCE_BPS = 1_000n;
/** The item id's domain (program `EVIDENCE_ITEM_DOMAIN`). */
export const EVIDENCE_ITEM_DOMAIN = 'veiled-evidence';

const LOW63 = (1n << 63n) - 1n;
const U64_MAX = (1n << 64n) - 1n;
const abs = (x: bigint): bigint => (x < 0n ? -x : x);
const minBig = (a: bigint, b: bigint): bigint => (a < b ? a : b);

/** True for a forecast the program accepts over `n` outcomes: 2 ≤ n ≤ 4, the first n sum to 10,000, the rest 0. */
export function isValidForecast(p: readonly number[], n: number): boolean {
  if (!Number.isInteger(n) || n < 2 || n > 4 || p.length < n || p.length > 4) return false;
  if (!p.every((v) => Number.isInteger(v) && v >= 0 && v <= 0xffff)) return false;
  return p.slice(0, n).reduce((a, b) => a + b, 0) === FORECAST_TOTAL && p.slice(n).every((v) => v === 0);
}

/** The rescaled quadratic score of forecast `p` (bps, one slot per outcome) when outcome `o` (1-based) wins, × 1e8. */
export function evidenceScore(p: readonly number[], o: number): bigint {
  const squares = p.reduce((a, v) => a + BigInt(v) * BigInt(v), 0n);
  const po = Number.isInteger(o) && o >= 1 && o <= p.length ? BigInt(p[o - 1]!) : 0n;
  return (EVIDENCE_SCORE_ONE + 2n * BigInt(FORECAST_TOTAL) * po - squares) / 2n;
}

/**
 * An item's credit for each possible winner, slot o−1 = `score(after, o) − score(before, o)`. `n` defaults to
 * `before.length`; pass it with the on-chain `[u16; 4]` layout (the result then has n entries, as the program's
 * slots past n are 0).
 */
export function evidenceDeltas(before: readonly number[], after: readonly number[], n: number = before.length): bigint[] {
  const b = before.slice(0, n);
  const a = after.slice(0, n);
  return Array.from({ length: n }, (_, k) => evidenceScore(a, k + 1) - evidenceScore(b, k + 1));
}

/**
 * What an item of stake `stake` with credit `delta` (for the winner) is paid at resolution (math.rs `payout`):
 * the stake less `floor(stake·|Δ| / 1e8)` when Δ ≤ 0; the stake plus `floor(stake·Δ / 1e8)` while the subsidy
 * covers every gain (stake·pos ≤ subsidy·1e8, or pos = 0), else plus `floor(Δ·subsidy / pos)`. `neg` is unused
 * (gains come from the subsidy only) and kept for the record.
 */
export function evidencePayout(stake: bigint, delta: bigint, subsidy: bigint, pos: bigint, _neg: bigint): bigint {
  if (delta <= 0n) {
    const loss = minBig((stake * abs(delta)) / EVIDENCE_SCORE_ONE, stake);
    return stake - loss;
  }
  const gain = stake * pos <= subsidy * EVIDENCE_SCORE_ONE ? (stake * delta) / EVIDENCE_SCORE_ONE : (delta * subsidy) / pos;
  return minBig(stake + gain, U64_MAX);
}

/** The gains the items can still claim once the winner is known: `ceil(min(stake·pos, subsidy·1e8) / 1e8)`. */
export function evidenceGainsOwed(stake: bigint, subsidy: bigint, pos: bigint): bigint {
  const covered = minBig(stake * pos, subsidy * EVIDENCE_SCORE_ONE);
  return (covered + EVIDENCE_SCORE_ONE - 1n) / EVIDENCE_SCORE_ONE;
}

/**
 * The advance (math.rs `advance`, design §3.5): what an item of stake `stake` and credits `delta` may take before its
 * market is final, once judged NEW. `EVIDENCE_ADVANCE_BPS` of the stake, capped by what the item is paid in its worst
 * outcome (its largest loss, floored as at the claim; the stake when no outcome loses), so the final claim, the payout
 * less the advance, is never negative. 0 means none (the program refuses an advance of 0).
 */
export function evidenceAdvance(stake: bigint, delta: readonly bigint[]): bigint {
  let worst = stake;
  for (const d of delta) {
    const p = evidencePayout(stake, d < 0n ? d : 0n, 0n, 0n, 0n);
    if (p < worst) worst = p;
  }
  return minBig((stake * EVIDENCE_ADVANCE_BPS) / 10_000n, worst);
}

/** The item id (also the kind-7 note's `asset`): low 63 bits of sha256("veiled-evidence" ‖ market_id LE ‖ nf1)[24..32]. */
export function evidenceItemId(marketId: bigint, nf1: Uint8Array): bigint {
  if (nf1.length !== 32) throw new RangeError('nf1 must be 32 bytes');
  const h = sha256(concatBytes(new TextEncoder().encode(EVIDENCE_ITEM_DOMAIN), u64ToLeBytes(marketId), nf1));
  return bytesToBigInt(h.subarray(24, 32)) & LOW63;
}

/**
 * What one item may carry. The note and the links are read by the AI judge (a linked page whole up to 20,000
 * characters, a longer one by its start, its end and the parts that mention the note's figures); files are sent with the content and committed by their sha256 in the hash, so a file cannot be swapped after
 * the commit. All of it stays private until the pot's cutoff.
 */
export const EVIDENCE_LIMITS = {
  /** Characters of the note. */
  NOTE_CHARS: 6_000,
  LINKS: 2,
  /** Characters of one link. */
  LINK_CHARS: 500,
  FILES: 2,
  /** Bytes of one file (1 MiB). */
  FILE_BYTES: 1_048_576,
  /** Characters of a file's name. */
  FILE_NAME_CHARS: 100,
} as const;

/** The file types an item may attach, with the extensions each name may end in. */
export const EVIDENCE_FILE_TYPES: Readonly<Record<string, readonly string[]>> = {
  'text/csv': ['.csv'],
  'text/plain': ['.txt'],
  'application/json': ['.json'],
  'application/pdf': ['.pdf'],
  'image/png': ['.png'],
  'image/jpeg': ['.jpg', '.jpeg'],
};

/** A file name: a letter or digit first, then letters, digits, dots, hyphens and underscores; at most 100 characters. */
export const EVIDENCE_FILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

/** An attached file as the hash commits it: its name, type, size and sha256 (lowercase hex), never its bytes. */
export interface EvidenceFile {
  name: string;
  /** One of EVIDENCE_FILE_TYPES. */
  type: string;
  /** Size in bytes, 1..EVIDENCE_LIMITS.FILE_BYTES. */
  bytes: number;
  /** sha256 of the bytes, lowercase hex. */
  sha256: string;
}

/** The type a file name's extension stands for (case-insensitive), or null for a type an item cannot attach. */
export function evidenceFileType(name: string): string | null {
  const lower = name.toLowerCase();
  for (const [type, exts] of Object.entries(EVIDENCE_FILE_TYPES)) if (exts.some((e) => lower.endsWith(e))) return type;
  return null;
}

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const startsWith = (b: Uint8Array, magic: readonly number[]) => b.length >= magic.length && magic.every((m, i) => b[i] === m);

/**
 * Throws unless `data` is a file of `type` as an item may attach it: a PDF starts with "%PDF-", a PNG and a JPEG with
 * their signatures, and a CSV, text or JSON file is UTF-8 with no NUL (JSON must also parse).
 */
export function checkEvidenceFileBytes(type: string, data: Uint8Array): void {
  if (!EVIDENCE_FILE_TYPES[type]) throw new Error(`file type ${type} cannot be attached (${Object.keys(EVIDENCE_FILE_TYPES).join(', ')})`);
  if (data.length < 1 || data.length > EVIDENCE_LIMITS.FILE_BYTES) throw new Error(`a file is 1 to ${EVIDENCE_LIMITS.FILE_BYTES} bytes`);
  if (type === 'application/pdf') {
    if (!startsWith(data, [0x25, 0x50, 0x44, 0x46, 0x2d])) throw new Error('not a PDF: it does not start with %PDF-');
    return;
  }
  if (type === 'image/png') {
    if (!startsWith(data, PNG_MAGIC)) throw new Error('not a PNG image');
    return;
  }
  if (type === 'image/jpeg') {
    if (!startsWith(data, [0xff, 0xd8, 0xff])) throw new Error('not a JPEG image');
    return;
  }
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(data);
  } catch {
    throw new Error('a CSV, text or JSON file must be UTF-8');
  }
  if (text.includes('\u0000')) throw new Error('a CSV, text or JSON file cannot hold a NUL character');
  if (type === 'application/json') {
    try {
      JSON.parse(text);
    } catch {
      throw new Error('the JSON file does not parse');
    }
  }
}

/** The manifest entry of a file to attach: its type from the name's extension, after checkEvidenceFileBytes. */
export function evidenceFileManifest(name: string, data: Uint8Array): EvidenceFile {
  if (!EVIDENCE_FILE_NAME.test(name)) throw new Error(`file name "${name}": a letter or digit first, then letters, digits, . _ -; at most ${EVIDENCE_LIMITS.FILE_NAME_CHARS} characters`);
  const type = evidenceFileType(name);
  if (!type) throw new Error(`file "${name}": attach ${Object.values(EVIDENCE_FILE_TYPES).flat().join(', ')} files only`);
  checkEvidenceFileBytes(type, data);
  return { name, type, bytes: data.length, sha256: bytesToHex(sha256(data)) };
}

/** Throws unless `files` is a manifest an item may commit: at most 2 entries, distinct names, each well formed. */
export function checkEvidenceFiles(files: unknown): asserts files is EvidenceFile[] {
  if (!Array.isArray(files)) throw new Error('files must be a list');
  if (files.length > EVIDENCE_LIMITS.FILES) throw new Error(`at most ${EVIDENCE_LIMITS.FILES} files`);
  const names = new Set<string>();
  for (const [i, f] of files.entries()) {
    if (!f || typeof f !== 'object' || Array.isArray(f)) throw new Error(`files[${i}] must be {"name", "type", "bytes", "sha256"}`);
    const o = f as Record<string, unknown>;
    for (const k of Object.keys(o)) if (!['name', 'type', 'bytes', 'sha256'].includes(k)) throw new Error(`files[${i}] has an unknown field "${k}"`);
    if (typeof o.name !== 'string' || !EVIDENCE_FILE_NAME.test(o.name)) throw new Error(`files[${i}].name is not a file name an item may use`);
    if (names.has(o.name.toLowerCase())) throw new Error(`files[${i}].name repeats "${o.name}"`);
    names.add(o.name.toLowerCase());
    if (typeof o.type !== 'string' || evidenceFileType(o.name) !== o.type) throw new Error(`files[${i}].type must be the type of its name's extension`);
    if (typeof o.bytes !== 'number' || !Number.isSafeInteger(o.bytes) || o.bytes < 1 || o.bytes > EVIDENCE_LIMITS.FILE_BYTES) {
      throw new Error(`files[${i}].bytes must be 1 to ${EVIDENCE_LIMITS.FILE_BYTES}`);
    }
    if (typeof o.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(o.sha256)) throw new Error(`files[${i}].sha256 must be 32 bytes as lowercase hex`);
  }
}

/** One item's content, as the sender writes it and the API publishes it at the cutoff. */
export interface EvidenceContent {
  /** The venue market id, decimal. */
  market: string;
  note: string;
  links: string[];
  /** 32 random bytes, lowercase hex. */
  salt: string;
  /**
   * Attached files, by their manifest entries (at most EVIDENCE_LIMITS.FILES). They are part of the canonical JSON, so
   * the commit fixes each file's bytes by its sha256. Absent or empty: the JSON is the plain five keys.
   */
  files?: EvidenceFile[];
  /**
   * An evidence handle's ed25519 public key (base58), for an item its sender chose to sign; absent for an anonymous
   * item. It changes the committed hash (`evidenceAuthoredHash`), so a handle cannot be added to an item later, nor
   * taken off it.
   */
  authorKey?: string;
  /**
   * What the sender declares it ran (a model and, optionally, its agent software), for an item that says so; absent:
   * nothing declared. Self-declared and never checked, but committed: it changes the hash (`evidenceDeclaredHash`), so
   * it cannot be added, changed or removed after the commit. Published at the cutoff; the judge gets only its hash.
   */
  declared?: EvidenceDeclaration;
}

/** What an item's sender says it ran. Nobody can verify it; the commit only fixes it in time. */
export interface EvidenceDeclaration {
  /** The model, as the sender names it, e.g. "claude-sonnet-5-5": 1–64 characters (DECLARATION_TEXT). */
  model: string;
  /** The agent software and its version, e.g. "veiled-agent/0.4.0" (DECLARATION_TEXT); optional. */
  agent?: string;
  /** 32 random bytes, lowercase hex: without it, the hash the judge gets could be matched by trying model names. */
  nonce: string;
}

/** A declared model or agent: 1–64 characters, a letter or digit first, then letters, digits, spaces and . _ : / @ + ( ) -. */
export const DECLARATION_TEXT = /^[A-Za-z0-9](?:[A-Za-z0-9 ._:/@+()-]{0,62}[A-Za-z0-9._:/@+()-])?$/;

/** Throws unless `d` is a declaration the API takes: model and agent under DECLARATION_TEXT, a 32-byte hex nonce. */
export function checkDeclaration(d: unknown): asserts d is EvidenceDeclaration {
  if (!d || typeof d !== 'object' || Array.isArray(d)) throw new Error('declared must be {"model", "agent"?, "nonce"}');
  const o = d as Record<string, unknown>;
  for (const k of Object.keys(o)) if (k !== 'model' && k !== 'agent' && k !== 'nonce') throw new Error(`declared has an unknown field "${k}"`);
  if (typeof o.model !== 'string' || !DECLARATION_TEXT.test(o.model)) throw new Error('declared.model: 1–64 characters, letters, digits, spaces and . _ : / @ + ( ) -');
  if (o.agent !== undefined && (typeof o.agent !== 'string' || !DECLARATION_TEXT.test(o.agent))) {
    throw new Error('declared.agent: 1–64 characters, letters, digits, spaces and . _ : / @ + ( ) -, or absent');
  }
  if (typeof o.nonce !== 'string' || !/^[0-9a-f]{64}$/.test(o.nonce)) throw new Error('declared.nonce: 32 bytes as lowercase hex');
}

/** The canonical JSON of a declaration (keys in this order; no agent = ""). */
export function evidenceDeclarationJson(d: EvidenceDeclaration): string {
  return JSON.stringify({ v: 1, model: d.model, agent: d.agent ?? '', nonce: d.nonce });
}

/** sha256 of the declaration's canonical JSON: what the judge gets in its place. */
export function evidenceDeclarationHash(d: EvidenceDeclaration): Uint8Array {
  return sha256(new TextEncoder().encode(evidenceDeclarationJson(d)));
}

/** The domain of a declared item's committed hash. */
export const EVIDENCE_DECLARED_DOMAIN = 'veiled-evidence-declared-v1';

/** The committed hash of a declared item: sha256(EVIDENCE_DECLARED_DOMAIN ‖ the hash without it ‖ the declaration's hash). */
export function evidenceDeclaredHash(inner: Uint8Array, declaration: Uint8Array): Uint8Array {
  if (inner.length !== 32 || declaration.length !== 32) throw new RangeError('inner and declaration are 32 bytes each');
  return sha256(concatBytes(new TextEncoder().encode(EVIDENCE_DECLARED_DOMAIN), inner, declaration));
}

/**
 * The canonical JSON whose sha256 is committed (EVIDENCE_COMMIT's `recipient`) for an anonymous item: the five keys
 * in order, and "files" (each entry's keys in order) only when the item attaches files.
 */
export function evidenceContentJson(c: EvidenceContent): string {
  const base = { v: 1, market: c.market, note: c.note, links: [...c.links], salt: c.salt };
  if (!c.files || c.files.length === 0) return JSON.stringify(base);
  return JSON.stringify({ ...base, files: c.files.map((f) => ({ name: f.name, type: f.type, bytes: f.bytes, sha256: f.sha256 })) });
}

/** The domain of an authored item's committed hash. */
export const EVIDENCE_AUTHOR_DOMAIN = 'veiled-evidence-author-v1';

/**
 * sha256(author key ‖ salt): what binds a signed item to its author without naming the author. The AI judge is given
 * this, never the key, so it can check the hash and still not tell who sent the item; each item's salt makes each blind
 * different, so blinds do not link one author's items either.
 */
export function evidenceAuthorBlind(authorKey: PublicKeyLike, salt: string): Uint8Array {
  return sha256(concatBytes(pubkeyBytes(authorKey), hexToBytes(salt)));
}

/** The committed hash of a signed item: sha256(EVIDENCE_AUTHOR_DOMAIN ‖ sha256(content JSON) ‖ blind). */
export function evidenceAuthoredHash(base: Uint8Array, blind: Uint8Array): Uint8Array {
  if (base.length !== 32 || blind.length !== 32) throw new RangeError('base and blind are 32 bytes each');
  return sha256(concatBytes(new TextEncoder().encode(EVIDENCE_AUTHOR_DOMAIN), base, blind));
}

/**
 * The hash an item commits: sha256 of the canonical content JSON (UTF-8), its authored form when it is signed, and that
 * in its declared form when it declares a model.
 */
export function evidenceContentHash(c: EvidenceContent): Uint8Array {
  const base = sha256(new TextEncoder().encode(evidenceContentJson(c)));
  const inner = c.authorKey ? evidenceAuthoredHash(base, evidenceAuthorBlind(c.authorKey, c.salt)) : base;
  return c.declared ? evidenceDeclaredHash(inner, evidenceDeclarationHash(c.declared)) : inner;
}

// ------------------------------------------------------------------ accounts (design §4.2)

/** PDA seeds (program `EVIDENCE_POT_SEED`, `EVIDENCE_ITEM_SEED`). */
export const EVIDENCE_SEEDS = { pot: 'evidence_pot', item: 'evidence_item' } as const;
/** Account sizes, discriminator included. A new item is `EVIDENCE_ITEM_BYTES`; one committed before `prepaid` existed
 * is `EVIDENCE_ITEM_LEGACY_BYTES` (it reads `prepaid` as 0, and grows the first time it takes an advance). */
export const EVIDENCE_POT_BYTES = 199;
export const EVIDENCE_ITEM_BYTES = 176;
export const EVIDENCE_ITEM_LEGACY_BYTES = 168;

const enc = (s: string): Uint8Array => new TextEncoder().encode(s);
const programKey = (p: PublicKeyLike): PublicKey => (p instanceof PublicKey ? p : new PublicKey(pubkeyBytes(p)));

/** The market's EvidencePot: `["evidence_pot", market_id u64 LE]` of the venue program. */
export function evidencePotAddress(marketId: bigint, programId: PublicKeyLike = VENUE_PROGRAM_ID): PublicKey {
  return PublicKey.findProgramAddressSync([enc(EVIDENCE_SEEDS.pot), u64ToLeBytes(marketId)], programKey(programId))[0];
}

/** An EvidenceItem: `["evidence_item", item_id u64 LE]` (the item id of `evidenceItemId`). */
export function evidenceItemAddress(itemId: bigint, programId: PublicKeyLike = VENUE_PROGRAM_ID): PublicKey {
  return PublicKey.findProgramAddressSync([enc(EVIDENCE_SEEDS.item), u64ToLeBytes(itemId)], programKey(programId))[0];
}

/** One pot per venue market (program `EvidencePot`, fields in the program's order). */
export interface EvidencePot {
  marketId: bigint;
  bump: number;
  /** The market's outcome count: the forecasts' length. */
  n: number;
  /** The only key that may post forecasts. */
  judge: PublicKey;
  /** Gets back what the items did not earn at close. */
  funder: PublicKey;
  /** Every commit is exactly this (micro-USDC). */
  stake: bigint;
  /** B: the most the pot pays beyond the stakes. */
  subsidy: bigint;
  /** USDC the vault holds for this pot. */
  balance: bigint;
  /** Commits are taken while now < cutoff (Unix seconds). */
  cutoff: bigint;
  items: number;
  /** The judge's next index. */
  judged: number;
  /** The judge's current forecast, bps over the first n slots. */
  forecast: number[];
  /** Per outcome (slot o−1): Σ max(Δ, 0) and Σ max(−Δ, 0) over the judged items, ×1e8. */
  pos: bigint[];
  neg: bigint[];
  claimed: number;
  closed: boolean;
}

/** One committed item (program `EvidenceItem`; `bump` is last, after the design's fields). */
export interface EvidenceItem {
  /** At byte offset 8; also the kind-7 note's asset. */
  itemId: bigint;
  marketId: bigint;
  /** Commit order within the pot. */
  index: number;
  /** sha256 of the canonical content JSON. */
  contentHash: Uint8Array;
  committedSlot: bigint;
  committedAt: bigint;
  stake: bigint;
  /** 0 until judged, then a VERDICT. */
  verdict: number;
  judged: boolean;
  /** Δ(o) per outcome (slot o−1), ×1e8. */
  delta: bigint[];
  pRefresh: number[];
  pAfter: number[];
  /** sha256 of the judge's published reasoning. */
  receiptHash: Uint8Array;
  claimed: boolean;
  bump: number;
  /** The advance the item took before its market was final (design §3.5); 0 when none, and for a legacy item. */
  prepaid: bigint;
}

/**
 * Anchor's account discriminator, sha256("account:<Name>")[0..8] (the IDL's `accounts[].discriminator`; computed
 * here so the wallet's import graph does not carry the venue IDL).
 */
export const evidenceAccountDiscriminator = (name: 'EvidencePot' | 'EvidenceItem'): Uint8Array => sha256(enc(`account:${name}`)).slice(0, 8);
function reader(data: Uint8Array, name: 'EvidencePot' | 'EvidenceItem'): Reader {
  if (data.length < 8 || !equalBytes(data.subarray(0, 8), evidenceAccountDiscriminator(name))) throw new Error(`not an ${name} account`);
  return new Reader(data, 8);
}
const four = <T>(f: () => T): T[] => [f(), f(), f(), f()];

/** Decodes an EvidencePot account's data (discriminator checked; bytes after the known fields are ignored). */
export function decodeEvidencePot(data: Uint8Array): EvidencePot {
  const r = reader(data, 'EvidencePot');
  return {
    marketId: r.u64(),
    bump: r.u8(),
    n: r.u8(),
    judge: new PublicKey(r.fixed(32)),
    funder: new PublicKey(r.fixed(32)),
    stake: r.u64(),
    subsidy: r.u64(),
    balance: r.u64(),
    cutoff: r.i64(),
    items: r.u32(),
    judged: r.u32(),
    forecast: four(() => r.u16()),
    pos: four(() => r.u64()),
    neg: four(() => r.u64()),
    claimed: r.u32(),
    closed: r.bool(),
  };
}

/** Decodes an EvidenceItem account's data (discriminator checked; bytes after the known fields are ignored). */
export function decodeEvidenceItem(data: Uint8Array): EvidenceItem {
  const r = reader(data, 'EvidenceItem');
  return {
    itemId: r.u64(),
    marketId: r.u64(),
    index: r.u32(),
    contentHash: r.fixed(32),
    committedSlot: r.u64(),
    committedAt: r.i64(),
    stake: r.u64(),
    verdict: r.u8(),
    judged: r.bool(),
    delta: four(() => r.i64()),
    pRefresh: four(() => r.u16()),
    pAfter: four(() => r.u16()),
    receiptHash: r.fixed(32),
    claimed: r.bool(),
    bump: r.u8(),
    // A legacy item ends at the bump (EVIDENCE_ITEM_LEGACY_BYTES): it has taken no advance.
    prepaid: data.length >= EVIDENCE_ITEM_BYTES ? r.u64() : 0n,
  };
}

/**
 * What EVIDENCE_CLAIM pays an item once its market is final (program `execute::claim`): `winner` is the resolved
 * outcome (1-based), 0 for a cancelled market. A judged item on a resolved market gets `evidencePayout` for the
 * winner's slot; an unjudged item or a cancelled market gets its stake back.
 */
export function evidenceItemPayout(
  pot: Pick<EvidencePot, 'subsidy' | 'pos' | 'neg'>,
  item: Pick<EvidenceItem, 'stake' | 'judged' | 'delta'>,
  winner: number,
): bigint {
  if (!Number.isInteger(winner) || winner < 0 || winner > 4) throw new RangeError('winner must be 1..4, or 0 for a cancelled market');
  if (winner === 0 || !item.judged) return item.stake;
  const k = winner - 1;
  return evidencePayout(item.stake, item.delta[k] ?? 0n, pot.subsidy, pot.pos[k] ?? 0n, pot.neg[k] ?? 0n);
}

/**
 * What the final EVIDENCE_CLAIM pays (program `execute::claim`): the item's payout for `winner` (0 = cancelled) less
 * the advance it already took. Its note then holds `stake − prepaid` units, all of which the claim spends.
 */
export function evidenceClaimPayout(
  pot: Pick<EvidencePot, 'subsidy' | 'pos' | 'neg'>,
  item: Pick<EvidenceItem, 'stake' | 'judged' | 'delta' | 'prepaid'>,
  winner: number,
): bigint {
  const pay = evidenceItemPayout(pot, item, winner);
  return pay > item.prepaid ? pay - item.prepaid : 0n;
}

/**
 * The advance `item` can take now (EVIDENCE_CLAIM of exactly this many units before its market is final), or 0: it must
 * be judged NEW, not claimed, and not have taken one yet. The caller checks the market is not final.
 */
export function evidenceAdvanceDue(item: Pick<EvidenceItem, 'stake' | 'judged' | 'verdict' | 'delta' | 'prepaid' | 'claimed'>): bigint {
  if (!item.judged || item.verdict !== VERDICT.NEW || item.prepaid > 0n || item.claimed) return 0n;
  return evidenceAdvance(item.stake, item.delta);
}
