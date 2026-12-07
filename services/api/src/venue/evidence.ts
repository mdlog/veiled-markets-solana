// Evidence pots (EVIDENCE-DESIGN §5, EVIDENCE-PLAN Task 5): the API's index of pots and items and its content and
// receipt store.
//
// - Pots and items are read from chain (EvidencePot at its PDA, EvidenceItem accounts by market id), never from the
//   index: they hold every number a payout uses.
// - The forecast path and each item's commit transaction come from the pot's and items' transaction histories
//   (getSignaturesForAddress + getTransaction, decoded by instruction: open_evidence_pot, refresh_forecast,
//   judge_evidence), stored once and read again only for what is new. They need no event layout.
// - Content (note, ≤ 2 https links, salt, ≤ 2 attached files) is accepted only for an item of that market already on
//   chain with its hash, and stays private until the pot's cutoff. No IP and nothing about the sender is stored.
// - Files come base64 in the content body. The committed hash holds each file's manifest entry (name, type, size,
//   sha256), so a file cannot be swapped after the commit. From the cutoff they are served at
//   /v1/evidence/:marketId/files/:sha256 (a download, or inline for PNG, JPEG and PDF, under a sandboxing CSP); before
//   it that route answers 404 for every hash without reading the store, so it never tells whether a file exists.
// - A sender may sign an item with a handle key (evidence-author.ts): the key is inside the committed hash and its
//   signature comes with the text; both are published at the cutoff with the text. The judge gets only the item's
//   blind, never the key. The board (GET /v1/evidence/board) credits each key with its revealed items.
// - A sender may also declare the model (and agent software) it ran: self-declared, never checked, but inside the
//   committed hash, so it cannot change after the commit. It is published at the cutoff; the judge gets only its hash.
//   The board credits each declared model as it credits a handle.
// - Receipts of the AI judge and voter are stored as the exact JSON whose sha256 went on chain. A judge receipt is
//   served redacted (verdict and numbers only) until its reveal time (the pot's cutoff); vote receipts are whole.
import { createHash } from 'node:crypto';
import bs58 from 'bs58';
import { PublicKey, type Connection, type VersionedTransactionResponse } from '@solana/web3.js';
import type { EvidenceContentRow, EvidenceFileData, EvidenceHistoryRow, Repository } from '../db/repository.js';
import {
  decodeEvidenceItem, decodeEvidencePot, evidenceAccountDiscriminator, evidenceAuthorBlind, evidenceContentHash, evidenceItemPayout,
  evidencePotAddress, type EvidenceAuthor, type EvidenceItem, type EvidencePot, evidenceAdvanceDue, HANDLE_NAME, RESERVED_HANDLES,
  VERDICT, verifyEvidenceAuthor, verifyHandle, checkDeclaration, evidenceDeclarationHash, type EvidenceDeclaration,
  SDK_EVIDENCE_LIMITS, EVIDENCE_FILE_NAME, EVIDENCE_FILE_TYPES, checkEvidenceFiles, evidenceFileManifest, evidenceFileType, type EvidenceFile,
} from '../sdk.js';
import { badRequest, conflict, notFound } from '../util/errors.js';
import { hex, InputError } from '../util/bytes.js';

/**
 * Content limits: the SDK's (a 6,000-character note, 2 links of 500 characters, 2 files of 1 MiB with names of 100
 * characters), the salt, the receipt store's, and the body of POST /v1/evidence/:marketId/content (3.5 MiB: two files
 * of 1 MiB as base64 are 2.8 MB, the rest of the body at most about 45 KB).
 */
export const EVIDENCE_LIMITS = {
  ...SDK_EVIDENCE_LIMITS, SALT_BYTES: 32, RECEIPT_BYTES: 64 * 1024, CONTENT_BODY_BYTES: 3.5 * 1024 * 1024,
} as const;
/** The longest base64 of a file EVIDENCE_LIMITS allows (padded). */
const FILE_BASE64_CHARS = 4 * Math.ceil(EVIDENCE_LIMITS.FILE_BYTES / 3);
/** EvidenceItem: item_id at byte 8, market_id at byte 16 (EVIDENCE-DESIGN §4.2). */
const ITEM_MARKET_OFFSET = 16;
const U63_MAX = (1n << 63n) - 1n;

const sha256 = (b: Uint8Array | string) => new Uint8Array(createHash('sha256').update(b).digest());
/** Anchor's instruction discriminator, sha256("global:<name>")[0..8]. */
const ixDisc = (name: string) => sha256(`global:${name}`).slice(0, 8);
const ITEM_DISC = evidenceAccountDiscriminator('EvidenceItem');
const POT_DISC = evidenceAccountDiscriminator('EvidencePot');
const IX = { open: ixDisc('open_evidence_pot'), refresh: ixDisc('refresh_forecast'), judge: ixDisc('judge_evidence') };

export type EvidenceRpc = Pick<Connection, 'getMultipleAccountsInfoAndContext' | 'getProgramAccounts' | 'getSignaturesForAddress' | 'getTransaction'>;

// ---------------------------------------------------------------- input

export interface EvidenceContent {
  note: string;
  links: string[];
  salt: string;
  /** Attached files, decoded and checked: each one's manifest entry (what the hash commits) and its bytes. */
  files?: EvidenceFileData[];
  /** The handle key and its signature, for an item its sender signed. */
  author?: EvidenceAuthor;
  /** What the sender declares it ran, for an item that says so. */
  declared?: EvidenceDeclaration;
}

/** An attached file as GET /v1/evidence/:marketId lists it from the cutoff: its manifest entry and where to read it. */
export interface EvidenceFileView extends EvidenceFile {
  /** `/v1/evidence/<marketId>/files/<sha256>`, a path on the API's origin. */
  url: string;
}

/**
 * What GET /v1/evidence/:marketId publishes at the cutoff: the content, its files, its author's registered name, its
 * declaration.
 */
export interface EvidenceContentView {
  note: string;
  links: string[];
  salt: string;
  files?: EvidenceFileView[];
  author?: EvidenceAuthor & { name: string | null };
  declared?: EvidenceDeclaration;
}

/** The public path of a market's file. */
export const evidenceFileUrl = (marketId: bigint | string, sha256: string) => `/v1/evidence/${marketId}/files/${sha256}`;

/** File types a browser may show in place (the rest are downloads). */
const INLINE_FILE_TYPES = new Set(['image/png', 'image/jpeg', 'application/pdf']);

/**
 * The headers of GET /v1/evidence/:marketId/files/:sha256: the stored type, no sniffing, a CSP that runs nothing (a
 * PDF or an image opened directly cannot script the origin), a download for text and data files, and a day of caching
 * (a file under its sha256 never changes).
 */
export function evidenceFileHeaders(f: { name: string; type: string }): Record<string, string> {
  return {
    'content-type': f.type,
    'x-content-type-options': 'nosniff',
    'content-security-policy': "default-src 'none'; sandbox",
    // EVIDENCE_FILE_NAME allows no quote, backslash or control character: the name goes in as it is.
    'content-disposition': `${INLINE_FILE_TYPES.has(f.type) ? 'inline' : 'attachment'}; filename="${f.name}"`,
    'cache-control': 'public, max-age=86400, immutable',
  };
}

/** A market id in a path: a decimal u63 (the venue's ids are the low 63 bits of a hash). */
export function parseMarketId(v: unknown): bigint {
  if (typeof v !== 'string' || !/^\d{1,19}$/.test(v)) throw badRequest('bad_input', 'marketId must be a decimal venue market id');
  const id = BigInt(v);
  if (id > U63_MAX) throw badRequest('bad_input', 'marketId is at most 2^63 − 1');
  return id;
}

/** A 32-byte hash in a path: 64 hex digits (an optional 0x is dropped), returned lowercase. */
export function parseHash(v: unknown, field = 'hash'): string {
  const s = typeof v === 'string' ? v.replace(/^0x/i, '') : '';
  if (!/^[0-9a-fA-F]{64}$/.test(s)) throw badRequest('bad_input', `${field} must be 64 hex digits`);
  return s.toLowerCase();
}

/** An https link a reader can open: no credentials, default port, at most LINK_CHARS. */
function linkOk(v: unknown): v is string {
  if (typeof v !== 'string' || !v || v.length > EVIDENCE_LIMITS.LINK_CHARS) return false;
  let u: URL;
  try {
    u = new URL(v);
  } catch {
    return false;
  }
  return u.protocol === 'https:' && !u.username && !u.password && (u.port === '' || u.port === '443') && !!u.hostname;
}

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

/**
 * Base64 as RFC 4648 §4 writes it: the standard alphabet, padded to a multiple of 4, no spaces or line breaks, and the
 * unused bits of the last character zero (so one file has one encoding). Null otherwise.
 */
function strictBase64(s: string): Uint8Array | null {
  if (s.length % 4 !== 0 || !BASE64.test(s)) return null;
  const b = Buffer.from(s, 'base64');
  return b.toString('base64') === s ? new Uint8Array(b) : null;
}

/**
 * `files` of a content body: at most EVIDENCE_LIMITS.FILES of `{name, type, data}`, `data` the bytes as strict base64.
 * Each is decoded and checked as the SDK checks it (`evidenceFileManifest`: the name, the type its extension stands for,
 * the bytes against that type); the sent `type` must be that type.
 */
function parseEvidenceFiles(v: unknown): EvidenceFileData[] {
  const exts = Object.values(EVIDENCE_FILE_TYPES).flat().join(', ');
  if (!Array.isArray(v)) {
    throw new InputError('files', `a list of at most ${EVIDENCE_LIMITS.FILES} files, each {"name", "type", "data"} with data the file's bytes as base64`);
  }
  if (v.length > EVIDENCE_LIMITS.FILES) throw new InputError('files', `at most ${EVIDENCE_LIMITS.FILES} files`);
  const names = new Set<string>();
  const out: EvidenceFileData[] = [];
  for (const [i, f] of v.entries()) {
    const at = `files[${i}]`;
    if (!f || typeof f !== 'object' || Array.isArray(f)) throw new InputError(at, '{"name", "type", "data"}');
    const o = f as Record<string, unknown>;
    if (typeof o.name !== 'string' || !EVIDENCE_FILE_NAME.test(o.name)) {
      throw new InputError(`${at}.name`, `a letter or digit first, then letters, digits, . _ -; at most ${EVIDENCE_LIMITS.FILE_NAME_CHARS} characters`);
    }
    const type = evidenceFileType(o.name);
    if (!type) throw new InputError(`${at}.name`, `attach ${exts} files only`);
    if (names.has(o.name.toLowerCase())) throw new InputError(`${at}.name`, `repeats "${o.name}" (names are compared without case)`);
    names.add(o.name.toLowerCase());
    if (o.type !== type) throw new InputError(`${at}.type`, `must be ${type}, the type of "${o.name}"`);
    if (typeof o.data !== 'string') throw new InputError(`${at}.data`, "the file's bytes as base64");
    if (o.data.length > FILE_BASE64_CHARS) throw new InputError(`${at}.data`, `a file is at most ${EVIDENCE_LIMITS.FILE_BYTES} bytes`);
    const data = strictBase64(o.data);
    if (!data) throw new InputError(`${at}.data`, 'not base64 (the standard alphabet, = padding to a multiple of 4, no spaces or line breaks)');
    let m: EvidenceFile;
    try {
      m = evidenceFileManifest(o.name, data);
    } catch (e) {
      throw new InputError(`${at}.data`, (e as Error).message);
    }
    if (m.type !== o.type) throw new InputError(`${at}.type`, `must be ${m.type}, the type of "${o.name}"`);
    out.push({ ...m, data });
  }
  try {
    checkEvidenceFiles(out.map(({ name, type, bytes, sha256 }) => ({ name, type, bytes, sha256 })));
  } catch (e) {
    throw new InputError('files', (e as Error).message);
  }
  return out;
}

/** The body of POST /v1/evidence/:marketId/content. Kept exactly as sent: its hash must match the committed one. */
export function parseEvidenceContent(body: unknown): EvidenceContent {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new InputError('body', 'send {"note", "links", "salt", "files"?}');
  const b = body as Record<string, unknown>;
  if (typeof b.note !== 'string' || !b.note.trim() || b.note.length > EVIDENCE_LIMITS.NOTE_CHARS) {
    throw new InputError('note', `a non-empty string of at most ${EVIDENCE_LIMITS.NOTE_CHARS} characters`);
  }
  const links = b.links ?? [];
  if (!Array.isArray(links) || links.length > EVIDENCE_LIMITS.LINKS || !links.every(linkOk)) {
    throw new InputError('links', `at most ${EVIDENCE_LIMITS.LINKS} https URLs (no credentials, at most ${EVIDENCE_LIMITS.LINK_CHARS} characters each)`);
  }
  if (typeof b.salt !== 'string' || !new RegExp(`^[0-9a-f]{${EVIDENCE_LIMITS.SALT_BYTES * 2}}$`).test(b.salt)) {
    throw new InputError('salt', `${EVIDENCE_LIMITS.SALT_BYTES} bytes as lowercase hex`);
  }
  const out: EvidenceContent = { note: b.note, links: links as string[], salt: b.salt };
  if (b.files !== undefined) {
    const files = parseEvidenceFiles(b.files);
    // An empty list is no files: the item hashes as one without them.
    if (files.length) out.files = files;
  }
  if (b.author !== undefined) {
    const a = b.author as Record<string, unknown> | null;
    if (!a || typeof a !== 'object' || !isKey(a.key) || typeof a.sig !== 'string' || !/^[0-9a-f]{128}$/.test(a.sig)) {
      throw new InputError('author', '{"key": a base58 ed25519 key, "sig": 64 bytes as lowercase hex}, or no author');
    }
    out.author = { key: a.key, sig: a.sig };
  }
  if (b.declared !== undefined) {
    try {
      checkDeclaration(b.declared);
    } catch (e) {
      throw new InputError('declared', (e as Error).message.replace(/^declared(\.\w+)?:? ?/, ''));
    }
    const d = b.declared;
    out.declared = { model: d.model, ...(d.agent !== undefined ? { agent: d.agent } : {}), nonce: d.nonce };
  }
  return out;
}

/** A base58 32-byte public key. */
function isKey(v: unknown): v is string {
  if (typeof v !== 'string' || v.length < 32 || v.length > 44) return false;
  try {
    return new PublicKey(v).toBase58() === v;
  } catch {
    return false;
  }
}

/** POST /v1/evidence/handles: `{name, key, sig}`, the name under the rule and signed by its key. */
export function parseHandleRegistration(body: unknown): { name: string; key: string; sig: string } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new InputError('body', 'send {"name", "key", "sig"}');
  const b = body as Record<string, unknown>;
  if (typeof b.name !== 'string' || !HANDLE_NAME.test(b.name)) throw new InputError('name', '3–24 characters: lowercase letters, digits and inner hyphens');
  if (RESERVED_HANDLES.includes(b.name)) throw new InputError('name', `"${b.name}" is reserved`);
  if (!isKey(b.key)) throw new InputError('key', 'a base58 ed25519 public key');
  if (typeof b.sig !== 'string' || !/^[0-9a-f]{128}$/.test(b.sig)) throw new InputError('sig', '64 bytes as lowercase hex');
  const r = { name: b.name, key: b.key, sig: b.sig };
  if (!verifyHandle(r)) throw badRequest('bad_signature', 'sig is not the key\'s signature over this name');
  return r;
}

// ---------------------------------------------------------------- chain

/** What one pot transaction's venue instruction says about the forecast (instruction data of EVIDENCE-PLAN Task 2). */
export type EvidenceIx =
  | { kind: 'open'; p: number[] }
  | { kind: 'refresh'; p: number[] }
  | { kind: 'judge'; index: number; p: number[]; pAfter: number[]; verdict: number };

const quad = (b: Buffer, at: number) => [0, 1, 2, 3].map((i) => b.readUInt16LE(at + 2 * i));
const startsWith = (b: Buffer, d: Uint8Array) => b.length >= 8 && b.subarray(0, 8).equals(d);

/** Decodes open_evidence_pot, refresh_forecast and judge_evidence; null for any other instruction. */
export function decodeEvidenceIx(data: Uint8Array): EvidenceIx | null {
  const b = Buffer.from(data);
  try {
    // open_evidence_pot(stake u64, subsidy u64, cutoff i64, judge Pubkey, p0 [u16; 4])
    if (startsWith(b, IX.open)) return { kind: 'open', p: quad(b, 8 + 8 + 8 + 8 + 32) };
    // refresh_forecast(p [u16; 4], receipt_hash [u8; 32])
    if (startsWith(b, IX.refresh)) return { kind: 'refresh', p: quad(b, 8) };
    // judge_evidence(index u32, p_refresh [u16; 4], p_after [u16; 4], verdict u8, receipt_hash [u8; 32])
    if (startsWith(b, IX.judge)) return { kind: 'judge', index: b.readUInt32LE(8), p: quad(b, 12), pAfter: quad(b, 20), verdict: b.readUInt8(28) };
  } catch {
    return null;
  }
  return null;
}

/** The evidence instructions of `programId` over `pot` in a transaction (top level and CPI), in order. */
export function evidenceIxsOf(tx: VersionedTransactionResponse, programId: PublicKey, pot: PublicKey): EvidenceIx[] {
  const msg = tx.transaction.message;
  const keys = msg.getAccountKeys({ accountKeysFromLookups: tx.meta?.loadedAddresses ?? undefined });
  const out: EvidenceIx[] = [];
  const visit = (programIdIndex: number, accounts: readonly number[], data: Uint8Array) => {
    if (!keys.get(programIdIndex)?.equals(programId)) return;
    if (!accounts.some((i) => keys.get(i)?.equals(pot))) return;
    const ix = decodeEvidenceIx(data);
    if (ix) out.push(ix);
  };
  msg.compiledInstructions.forEach((c, i) => {
    visit(c.programIdIndex, c.accountKeyIndexes, c.data);
    for (const inner of tx.meta?.innerInstructions ?? []) {
      if (inner.index !== i) continue;
      for (const c2 of inner.instructions) visit(c2.programIdIndex, c2.accounts, bs58.decode(c2.data));
    }
  });
  return out;
}

export interface PotRead {
  address: PublicKey;
  pot: EvidencePot;
}
export interface ItemRead {
  address: PublicKey;
  item: EvidenceItem;
}

export interface EvidenceStateOptions {
  /** A market's history is read again at most this often (ms). */
  historyMinMs?: number;
  /** Transactions read per history sync (the rest on the next). */
  maxTxPerSync?: number;
  /** Item commit transactions looked up per sync. */
  maxItemLookups?: number;
}

/** Reads pots and items from chain, and keeps their histories in the repository. */
export class EvidenceState {
  private readonly synced = new Map<string, number>();
  private readonly inflight = new Map<string, Promise<void>>();

  constructor(
    readonly programId: PublicKey,
    private readonly rpc: EvidenceRpc,
    private readonly opts: EvidenceStateOptions = {},
  ) {}

  /** The pot of `marketId`, or null when there is none (or the account is not this program's pot). */
  async pot(marketId: bigint): Promise<PotRead | null> {
    const address = evidencePotAddress(marketId, this.programId);
    const info = (await this.rpc.getMultipleAccountsInfoAndContext([address], 'confirmed')).value[0];
    if (!info || !info.owner.equals(this.programId)) return null;
    try {
      const pot = decodeEvidencePot(Uint8Array.from(info.data));
      return pot.marketId === marketId ? { address, pot } : null;
    } catch {
      return null;
    }
  }

  /** Every pot of the program, by market id (the board reads them all at once). */
  async allPots(): Promise<Map<string, EvidencePot>> {
    const res = await this.rpc.getProgramAccounts(this.programId, { commitment: 'confirmed', filters: [{ memcmp: { offset: 0, bytes: bs58.encode(POT_DISC) } }] });
    const out = new Map<string, EvidencePot>();
    for (const { account } of res as readonly { pubkey: PublicKey; account: { owner: PublicKey; data: Buffer } }[]) {
      if (!account.owner.equals(this.programId)) continue;
      try {
        const pot = decodeEvidencePot(Uint8Array.from(account.data));
        out.set(pot.marketId.toString(), pot);
      } catch {
        // Not this layout: skipped.
      }
    }
    return out;
  }

  /** The items at `addresses` (missing or foreign accounts left out), by address. */
  async itemsAt(addresses: readonly PublicKey[]): Promise<Map<string, EvidenceItem>> {
    const out = new Map<string, EvidenceItem>();
    for (let i = 0; i < addresses.length; i += 100) {
      const part = addresses.slice(i, i + 100);
      const infos = (await this.rpc.getMultipleAccountsInfoAndContext([...part], 'confirmed')).value;
      infos.forEach((info, k) => {
        if (!info || !info.owner.equals(this.programId)) return;
        try {
          out.set(part[k]!.toBase58(), decodeEvidenceItem(Uint8Array.from(info.data)));
        } catch {
          // Not this layout: skipped.
        }
      });
    }
    return out;
  }

  /** Every item of `marketId` on chain, by index. */
  async items(marketId: bigint): Promise<ItemRead[]> {
    const id = Buffer.alloc(8);
    id.writeBigUInt64LE(marketId);
    const res = await this.rpc.getProgramAccounts(this.programId, {
      commitment: 'confirmed',
      filters: [{ memcmp: { offset: 0, bytes: bs58.encode(ITEM_DISC) } }, { memcmp: { offset: ITEM_MARKET_OFFSET, bytes: bs58.encode(id) } }],
    });
    const list = res as readonly { pubkey: PublicKey; account: { owner: PublicKey; data: Buffer } }[];
    const out: ItemRead[] = [];
    for (const { pubkey, account } of list) {
      if (!account.owner.equals(this.programId)) continue;
      try {
        const item = decodeEvidenceItem(Uint8Array.from(account.data));
        if (item.marketId === marketId) out.push({ address: pubkey, item });
      } catch {
        // Not this layout: skipped.
      }
    }
    return out.sort((a, b) => a.item.index - b.item.index);
  }

  /**
   * Reads what is new in the pot's history (oldest first, failed transactions skipped) and the commit transaction of
   * items not looked up yet, into `repo`. At most once per `historyMinMs` per market; concurrent calls join.
   */
  syncHistory(marketId: bigint, pot: PublicKey, items: readonly ItemRead[], repo: Repository): Promise<void> {
    const key = marketId.toString();
    const running = this.inflight.get(key);
    if (running) return running;
    const last = this.synced.get(key);
    if (last !== undefined && Date.now() - last < (this.opts.historyMinMs ?? 15_000)) return Promise.resolve();
    const p = this.sync(key, pot, items, repo).finally(() => {
      this.synced.set(key, Date.now());
      this.inflight.delete(key);
    });
    this.inflight.set(key, p);
    return p;
  }

  private async sync(marketId: string, pot: PublicKey, items: readonly ItemRead[], repo: Repository): Promise<void> {
    const until = (await repo.getCursor(`evidence:${marketId}`)) ?? undefined;
    const sigs = await this.rpc.getSignaturesForAddress(pot, { until, limit: 1_000 }, 'confirmed');
    const oldestFirst = sigs.slice().reverse().slice(0, this.opts.maxTxPerSync ?? 50);
    for (const s of oldestFirst) {
      const rows: Omit<EvidenceHistoryRow, 'signature' | 'marketId'>[] = [];
      if (s.err === null) {
        const tx = await this.rpc.getTransaction(s.signature, { commitment: 'confirmed', maxSupportedTransactionVersion: 0 });
        if (!tx) break; // not served yet: try again on the next sync
        if (!tx.meta?.err) {
          evidenceIxsOf(tx, this.programId, pot).forEach((ix, ord) => {
            rows.push({
              ord, slot: tx.slot, blockTime: tx.blockTime ?? null, kind: ix.kind, index: ix.kind === 'judge' ? ix.index : null, p: ix.p,
              pAfter: ix.kind === 'judge' ? ix.pAfter : null, verdict: ix.kind === 'judge' ? ix.verdict : null,
            });
          });
        }
      }
      await repo.putEvidenceHistory(marketId, s.signature, rows);
    }

    const known = await repo.evidenceItemTxs(marketId);
    let lookups = this.opts.maxItemLookups ?? 10;
    for (const { address } of items) {
      if (known.has(address.toBase58()) || lookups-- <= 0) continue;
      const list = await this.rpc.getSignaturesForAddress(address, { limit: 1_000 }, 'confirmed');
      const first = list.filter((x) => x.err === null).at(-1);
      if (first) {
        await repo.putEvidenceItemTx({ item: address.toBase58(), marketId, signature: first.signature, slot: first.slot, blockTime: first.blockTime ?? null });
      }
    }
  }
}

// ---------------------------------------------------------------- views

export interface ForecastPoint {
  t: number | null;
  p: number[];
  source: 'open' | 'refresh' | 'item';
  index?: number;
  tx: string;
}

/** The forecast after every move, oldest first: the open, each refresh, and each judgement (its p_refresh when it differs, then p_after). */
export function forecastPath(rows: readonly EvidenceHistoryRow[], n: number): ForecastPoint[] {
  const out: ForecastPoint[] = [];
  const cut = (p: number[]) => p.slice(0, n);
  const same = (a: number[], b: number[]) => a.length === b.length && a.every((x, i) => x === b[i]);
  for (const r of rows) {
    if (r.kind === 'open' || r.kind === 'refresh') {
      out.push({ t: r.blockTime, p: cut(r.p), source: r.kind, tx: r.signature });
      continue;
    }
    const last = out[out.length - 1];
    if (!last || !same(last.p, cut(r.p))) out.push({ t: r.blockTime, p: cut(r.p), source: 'refresh', index: r.index!, tx: r.signature });
    out.push({ t: r.blockTime, p: cut(r.pAfter ?? r.p), source: 'item', index: r.index!, tx: r.signature });
  }
  return out;
}

export interface EvidencePotView {
  address: string;
  marketId: string;
  n: number;
  judge: string;
  funder: string;
  stake: string;
  subsidy: string;
  balance: string;
  cutoff: number;
  items: number;
  judged: number;
  forecast: number[];
  pos: string[];
  neg: string[];
  claimed: number;
  closed: boolean;
  /** now ≥ cutoff: content, salts and judge receipts are public. */
  revealed: boolean;
}

export interface EvidenceItemView {
  index: number;
  itemId: string;
  address: string;
  contentHash: string;
  committedAt: number;
  committedSlot: number;
  /** The commit transaction (null until the history has it). */
  tx: string | null;
  stake: string;
  verdict: number;
  judged: boolean;
  pRefresh: number[] | null;
  pAfter: number[] | null;
  delta: string[];
  receiptHash: string | null;
  claimed: boolean;
  /** The advance this item already took (micro-USDC; design §3.5): its claim pays the payout less it. */
  prepaid: string;
  /**
   * The advance it can take now, while its market is not final (judged NEW, not taken, not claimed): EVIDENCE_CLAIM of
   * exactly this many units of its note. "0" when none.
   */
  advance: string;
  content?: EvidenceContentView;
}

export interface EvidenceView {
  pot: EvidencePotView | null;
  forecast: ForecastPoint[];
  items: EvidenceItemView[];
}

export function potView(address: PublicKey, p: EvidencePot, now: number): EvidencePotView {
  const n = p.n;
  return {
    address: address.toBase58(), marketId: p.marketId.toString(), n, judge: p.judge.toBase58(), funder: p.funder.toBase58(),
    stake: p.stake.toString(), subsidy: p.subsidy.toString(), balance: p.balance.toString(), cutoff: Number(p.cutoff), items: p.items,
    judged: p.judged, forecast: p.forecast.slice(0, n), pos: p.pos.slice(0, n).map(String), neg: p.neg.slice(0, n).map(String),
    claimed: p.claimed, closed: p.closed, revealed: now >= Number(p.cutoff),
  };
}

export function itemView(
  r: ItemRead, n: number, tx: string | null, content: EvidenceContentRow | undefined, revealed: boolean, names: ReadonlyMap<string, string> = new Map(),
): EvidenceItemView {
  const i = r.item;
  const author = content?.authorKey && content.authorSig
    ? { author: { key: content.authorKey, sig: content.authorSig, name: names.get(content.authorKey) ?? null } }
    : {};
  const files = content?.files?.length
    ? { files: content.files.map((f) => ({ name: f.name, type: f.type, bytes: f.bytes, sha256: f.sha256, url: evidenceFileUrl(i.marketId, f.sha256) })) }
    : {};
  return {
    index: i.index, itemId: i.itemId.toString(), address: r.address.toBase58(), contentHash: hex(i.contentHash), committedAt: Number(i.committedAt),
    committedSlot: Number(i.committedSlot), tx, stake: i.stake.toString(), verdict: i.verdict, judged: i.judged,
    pRefresh: i.judged ? i.pRefresh.slice(0, n) : null, pAfter: i.judged ? i.pAfter.slice(0, n) : null, delta: i.delta.slice(0, n).map(String),
    receiptHash: i.judged ? hex(i.receiptHash) : null, claimed: i.claimed, prepaid: i.prepaid.toString(), advance: evidenceAdvanceDue(i).toString(),
    ...(revealed && content
      ? { content: { note: content.note, links: content.links, salt: content.salt, ...files, ...author, ...(content.declared ? { declared: content.declared } : {}) } }
      : {}),
  };
}

// ---------------------------------------------------------------- receipts

export type ReceiptKind = 'evidence' | 'vote';
export interface ReceiptPost {
  hash: string;
  kind: ReceiptKind;
  marketId: string;
  revealAt: number;
  body: string;
}

/** POST /internal/receipts: the hash must be the sha256 of `body`, and the body a v1 receipt of that kind and market. */
export function parseReceiptPost(v: unknown): ReceiptPost {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw badRequest('bad_input', 'send {hash, kind, marketId, revealAt, body}');
  const b = v as Record<string, unknown>;
  const hash = parseHash(b.hash);
  if (b.kind !== 'evidence' && b.kind !== 'vote') throw badRequest('bad_input', 'kind must be evidence or vote');
  const marketId = parseMarketId(b.marketId).toString();
  if (typeof b.revealAt !== 'number' || !Number.isSafeInteger(b.revealAt) || b.revealAt < 0) throw badRequest('bad_input', 'revealAt must be unix seconds');
  if (typeof b.body !== 'string' || !b.body || Buffer.byteLength(b.body) > EVIDENCE_LIMITS.RECEIPT_BYTES) {
    throw badRequest('bad_input', `body must be the receipt JSON, at most ${EVIDENCE_LIMITS.RECEIPT_BYTES} bytes`);
  }
  if (hex(sha256(b.body)) !== hash) throw badRequest('receipt_hash_mismatch', 'hash is not the sha256 of body');
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(b.body) as Record<string, unknown>;
  } catch {
    throw badRequest('bad_receipt', 'body is not JSON');
  }
  if (!parsed || typeof parsed !== 'object' || parsed.v !== 1 || parsed.kind !== b.kind || parsed.market !== marketId) {
    throw badRequest('bad_receipt', 'body must be a v1 receipt of this kind and market');
  }
  return { hash, kind: b.kind, marketId, revealAt: b.revealAt, body: b.body };
}

/** A judge receipt before its reveal time: the verdict and the numbers, nothing of the reasoning or the sources. */
function redacted(body: Record<string, unknown>) {
  const a = (body.answer ?? {}) as Record<string, unknown>;
  return {
    index: typeof body.index === 'number' ? body.index : null,
    verdict: a.verdict ?? null,
    pRefresh: a.pRefresh ?? null,
    pAfter: a.pAfter ?? null,
    duplicateOf: a.duplicateOf ?? null,
  };
}

// ---------------------------------------------------------------- service

export interface EvidenceServiceDeps {
  state: EvidenceState;
  repo: Repository;
  /**
   * The result of each final venue market, by market id: the winning outcome 1..n, or 0 when cancelled. Markets not
   * final are left out. Absent: the board settles nothing.
   */
  outcomes?: () => Promise<Map<string, number>>;
  /** How long the board is kept before it is read again (ms). */
  boardTtlMs?: number;
  /**
   * How long one market's view is kept before it is read again (ms; 5 s by default, 0 reads every time). Each read is
   * a pot account, a getProgramAccounts of its items and a history sync; every open market page polls it, so viewers of
   * one market share one read and the RPC load follows the markets, not the visitors.
   */
  viewTtlMs?: number;
  /** Unix seconds (reveal decisions). */
  now?: () => number;
  /** How long a read waits for the history before it serves what is stored (ms). */
  historyWaitMs?: number;
}

/** One revealed, signed item on the board. */
export interface BoardItem {
  marketId: string;
  index: number;
  item: string;
  stake: string;
  verdict: number;
  judged: boolean;
  /** The market is final (resolved or cancelled): `pnl` is what the item's claim pays less its stake. */
  final: boolean;
  pnl: string | null;
  committedAt: number;
  /** The first 160 characters of the text. */
  note: string;
  /** The model the sender declared for this item (absent: none). */
  model?: string;
}

/** A record's summary numbers: null where there is nothing to divide by yet. */
export interface BoardScore {
  /** Judged items read as new information, of all judged items (0–1). */
  newShare: number | null;
  /** What settled items earned net of their stakes, over those stakes (e.g. 0.37 = +37 %). */
  returnOnStake: number | null;
}

/** One handle key's record: revealed items only, so nothing is credited before a pot's cutoff. */
export interface BoardHandle {
  /** The registered name, or null for a key that signed without registering one. */
  name: string | null;
  key: string;
  items: number;
  judged: number;
  verdicts: { new: number; duplicate: number; unverifiable: number; irrelevant: number };
  markets: number;
  staked: string;
  /** Items in final markets, and what they earned net of their stakes (micro-USDC, may be negative). */
  settled: number;
  earned: string;
  pending: number;
  last: number;
  /** The stakes of the settled items (what `earned` is over). */
  settledStaked: string;
  score: BoardScore;
  /** The models this handle declared, most used first. */
  models: string[];
  list: BoardItem[];
}

/** One declared model's record across every revealed item that declared it, signed or anonymous. */
export interface BoardModel {
  model: string;
  items: number;
  judged: number;
  verdicts: { new: number; duplicate: number; unverifiable: number; irrelevant: number };
  /** Distinct handles that declared it (anonymous items count in `items`, not here). */
  handles: number;
  staked: string;
  settled: number;
  settledStaked: string;
  earned: string;
  pending: number;
  score: BoardScore;
}

export interface BoardView {
  /** Unix seconds. */
  updatedAt: number;
  handles: BoardHandle[];
  /** Revealed items no handle signed. */
  anonymous: number;
  /** Declared models, ranked like the handles. */
  models: BoardModel[];
  /** Revealed items that declared no model. */
  undeclared: number;
}

const BOARD_ITEMS = 50;

type Verdicts = BoardHandle['verdicts'];
/** The running totals a handle's or a model's record is built from. */
interface Tally {
  items: number;
  judged: number;
  verdicts: Verdicts;
  staked: bigint;
  settled: number;
  settledStaked: bigint;
  earned: bigint;
  pending: number;
}
const newTally = (): Tally => ({
  items: 0, judged: 0, verdicts: { new: 0, duplicate: 0, unverifiable: 0, irrelevant: 0 }, staked: 0n, settled: 0, settledStaked: 0n, earned: 0n, pending: 0,
});

function count(t: Tally, item: EvidenceItem, pnl: bigint | null) {
  t.items++;
  t.staked += item.stake;
  if (item.judged) {
    t.judged++;
    if (item.verdict === VERDICT.NEW) t.verdicts.new++;
    else if (item.verdict === VERDICT.DUPLICATE) t.verdicts.duplicate++;
    else if (item.verdict === VERDICT.UNVERIFIABLE) t.verdicts.unverifiable++;
    else if (item.verdict === VERDICT.IRRELEVANT) t.verdicts.irrelevant++;
  }
  if (pnl === null) {
    t.pending++;
  } else {
    t.settled++;
    t.settledStaked += item.stake;
    t.earned += pnl;
  }
}

/** The share of new information and the return on settled stakes, rounded to 4 places. */
export function boardScore(t: Pick<Tally, 'judged' | 'verdicts' | 'settledStaked' | 'earned'>): BoardScore {
  const r4 = (x: number) => Math.round(x * 10_000) / 10_000;
  return {
    newShare: t.judged ? r4(t.verdicts.new / t.judged) : null,
    returnOnStake: t.settledStaked > 0n ? r4(Number(t.earned) / Number(t.settledStaked)) : null,
  };
}

const tallyView = (t: Tally) => ({
  items: t.items, judged: t.judged, verdicts: t.verdicts, staked: t.staked.toString(), settled: t.settled, settledStaked: t.settledStaked.toString(),
  earned: t.earned.toString(), pending: t.pending, score: boardScore(t),
});

export class EvidenceService {
  private boardCache: { at: number; view: BoardView } | null = null;
  private boardInflight: Promise<BoardView> | null = null;
  private views = new Map<string, { at: number; p: Promise<EvidenceView> }>();

  constructor(private readonly d: EvidenceServiceDeps) {}

  private now(): number {
    return this.d.now ? this.d.now() : Math.floor(Date.now() / 1000);
  }

  /** GET /v1/evidence/:marketId, kept `viewTtlMs` per market (one read in flight at a time). */
  view(marketId: bigint): Promise<EvidenceView> {
    const ttl = this.d.viewTtlMs ?? 5_000;
    const key = marketId.toString();
    const t = Date.now();
    const hit = this.views.get(key);
    if (hit && t - hit.at < ttl) return hit.p;
    if (this.views.size >= 1_000) {
      for (const [k, v] of this.views) if (t - v.at >= ttl) this.views.delete(k);
      if (this.views.size >= 1_000) this.views.clear();
    }
    const entry = { at: t, p: this.readView(marketId) };
    this.views.set(key, entry);
    entry.p.catch(() => {
      if (this.views.get(key) === entry) this.views.delete(key);
    });
    return entry.p;
  }

  /** Drops a market's kept view, so the next read shows what just changed. */
  private forget(marketId: bigint) {
    this.views.delete(marketId.toString());
  }

  private async readView(marketId: bigint): Promise<EvidenceView> {
    const read = await this.d.state.pot(marketId);
    if (!read) return { pot: null, forecast: [], items: [] };
    const items = await this.d.state.items(marketId);
    const id = marketId.toString();
    // The history is filled from chain; a slow RPC must not hold the page: what is stored is served.
    const sync = this.d.state.syncHistory(marketId, read.address, items, this.d.repo).catch(() => undefined);
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([sync, new Promise((r) => (timer = setTimeout(r, this.d.historyWaitMs ?? 4_000)))]);
    clearTimeout(timer);
    const now = this.now();
    const pot = potView(read.address, read.pot, now);
    const [history, contents, txs] = await Promise.all([this.d.repo.evidenceHistory(id), this.d.repo.evidenceContents(id), this.d.repo.evidenceItemTxs(id)]);
    const keys = pot.revealed ? [...contents.values()].flatMap((c) => (c.authorKey ? [c.authorKey] : [])) : [];
    const names = keys.length ? await this.d.repo.evidenceHandleNames(keys) : new Map<string, string>();
    return {
      pot,
      forecast: forecastPath(history, read.pot.n),
      items: items.map((r) => itemView(r, read.pot.n, txs.get(r.address.toBase58())?.signature ?? null, contents.get(hex(r.item.contentHash)), pot.revealed, names)),
    };
  }

  /**
   * POST /v1/evidence/:marketId/content: stored only when an item of that market carries its hash on chain. The hash
   * covers the files' manifest (name, type, size, sha256 of the bytes sent), so the files stored are the committed ones.
   */
  async postContent(marketId: bigint, body: unknown): Promise<{ created: boolean; hash: string; index: number }> {
    const c = parseEvidenceContent(body);
    const manifest = (c.files ?? []).map(({ name, type, bytes, sha256 }) => ({ name, type, bytes, sha256 }));
    const base = {
      market: marketId.toString(), note: c.note, links: c.links, salt: c.salt, ...(manifest.length ? { files: manifest } : {}),
      ...(c.declared ? { declared: c.declared } : {}),
    };
    const hashBytes = evidenceContentHash({ ...base, ...(c.author ? { authorKey: c.author.key } : {}) });
    const hash = hex(hashBytes);
    const hit = (await this.d.state.items(marketId)).find((r) => hex(r.item.contentHash) === hash);
    if (!hit) throw notFound('evidence_item_not_found', 'no evidence item of this market carries this content hash on chain (commit first, then send the content)');
    // Checked after the hash: a signature for an item that is not on chain says nothing.
    if (c.author && !verifyEvidenceAuthor(base, c.author, hashBytes)) throw badRequest('bad_signature', 'author.sig is not the key\'s signature over this item');
    const created = await this.d.repo.putEvidenceContent({
      hash, marketId: marketId.toString(), item: hit.address.toBase58(), itemId: hit.item.itemId.toString(), index: hit.item.index,
      note: c.note, links: c.links, salt: c.salt, ...(c.files ? { files: c.files } : {}), ...(c.author ? { authorKey: c.author.key, authorSig: c.author.sig } : {}),
      ...(c.declared ? { declared: c.declared } : {}),
    });
    if (created) this.forget(marketId);
    return { created, hash, index: hit.item.index };
  }

  /** GET /internal/evidence/:marketId/content/:hash (the judge, before the cutoff). */
  async internalContent(marketId: bigint, hash: string) {
    const row = await this.d.repo.evidenceContent(marketId.toString(), hash);
    if (!row) throw notFound('evidence_content_not_found', 'no content was posted for this item');
    // A signed item: the blind lets the judge check the hash; the key, and so the author, is never sent.
    const blind = row.authorKey ? { blind: hex(evidenceAuthorBlind(row.authorKey, row.salt)) } : {};
    // A declared item: the declaration's hash, never what it declares (the judge reads the evidence, not who made it).
    const declared = row.declared ? { declared: hex(evidenceDeclarationHash(row.declared)) } : {};
    // Attached files, with their bytes as base64: the keeper checks each against the manifest the hash commits.
    const stored = row.files?.length ? await this.d.repo.evidenceFilesOf(row.marketId, row.hash) : [];
    const files = stored.length
      ? { files: stored.map((f) => ({ name: f.name, type: f.type, bytes: f.bytes, sha256: f.sha256, data: Buffer.from(f.data).toString('base64') })) }
      : {};
    return {
      hash: row.hash, marketId: row.marketId, index: row.index, itemId: row.itemId, item: row.item, note: row.note, links: row.links, salt: row.salt,
      ...files, ...blind, ...declared, createdAt: row.createdAt,
    };
  }

  /**
   * GET /v1/evidence/:marketId/files/:sha256: a file of the market from its pot's cutoff. Before it, and without a
   * pot, every hash gets the same 404 and the store is not read, so the answer never tells whether a file exists.
   */
  async file(marketId: bigint, sha256: string): Promise<{ name: string; type: string; data: Uint8Array }> {
    const missing = () => notFound('file_not_found', 'no file of this market under this sha256 is public');
    if (!(await this.revealed(marketId))) throw missing();
    const row = await this.d.repo.evidenceFile(marketId.toString(), sha256);
    if (!row) throw missing();
    return { name: row.name, type: row.type, data: row.data };
  }

  /** Markets whose pot is past its cutoff: a pot's cutoff is fixed when it opens and its account is never closed. */
  private readonly revealedMarkets = new Set<string>();

  /** True once `marketId` has a pot and now ≥ its cutoff (read from chain until it is). */
  private async revealed(marketId: bigint): Promise<boolean> {
    const key = marketId.toString();
    if (this.revealedMarkets.has(key)) return true;
    const read = await this.d.state.pot(marketId);
    if (!read || this.now() < Number(read.pot.cutoff)) return false;
    if (this.revealedMarkets.size >= 10_000) this.revealedMarkets.clear();
    this.revealedMarkets.add(key);
    return true;
  }

  /** POST /v1/evidence/handles: 201 registered, 200 already this pair, 409 when the name or the key is taken. */
  async registerHandle(body: unknown): Promise<{ created: boolean; name: string; key: string }> {
    const r = parseHandleRegistration(body);
    const out = await this.d.repo.putEvidenceHandle(r);
    if (out === 'name_taken') throw conflict('handle_taken', `"${r.name}" belongs to another key`);
    if (out === 'key_named') throw conflict('key_has_handle', 'this key already has a name; a key keeps one name');
    return { created: out === 'created', name: r.name, key: r.key };
  }

  /** GET /v1/evidence/handles/:name. */
  async handle(name: string) {
    const row = HANDLE_NAME.test(name) ? await this.d.repo.evidenceHandle(name) : null;
    if (!row) throw notFound('handle_not_found', `no handle "${name}"`);
    return { name: row.name, key: row.key, sig: row.sig, createdAt: Math.floor(row.createdAt / 1000) };
  }

  /** GET /v1/evidence/board: kept `boardTtlMs` (60 s by default); one read at a time. */
  async board(): Promise<BoardView> {
    const ttl = this.d.boardTtlMs ?? 60_000;
    if (this.boardCache && Date.now() - this.boardCache.at < ttl) return this.boardCache.view;
    this.boardInflight ??= this.readBoard()
      .then((view) => {
        this.boardCache = { at: Date.now(), view };
        return view;
      })
      .finally(() => {
        this.boardInflight = null;
      });
    return this.boardInflight;
  }

  private async readBoard(): Promise<BoardView> {
    const now = this.now();
    const [rows, pots, outcomes] = await Promise.all([
      this.d.repo.boardEvidenceContents(), this.d.state.allPots(), this.d.outcomes ? this.d.outcomes() : Promise.resolve(new Map<string, number>()),
    ]);
    const revealedPot = (marketId: string) => {
      const p = pots.get(marketId);
      return p && now >= Number(p.cutoff) ? p : null;
    };
    // Only items whose pot has passed its cutoff: before it, even a count would tell who is sending to which market.
    const shown = rows.filter((r) => revealedPot(r.marketId));
    const items = await this.d.state.itemsAt(shown.map((r) => new PublicKey(r.item)));
    const names = await this.d.repo.evidenceHandleNames(shown.flatMap((r) => (r.authorKey ? [r.authorKey] : [])));
    const byKey = new Map<string, { t: Tally; key: string; marketSet: Set<string>; last: number; list: BoardItem[]; models: Map<string, number> }>();
    const byModel = new Map<string, { t: Tally; keys: Set<string> }>();
    const signedPerMarket = new Map<string, number>();
    const declaredPerMarket = new Map<string, number>();
    for (const r of shown) {
      const item = items.get(r.item);
      const pot = revealedPot(r.marketId)!;
      if (!item || item.marketId.toString() !== r.marketId) continue;
      const winner = outcomes.get(r.marketId);
      const final = winner !== undefined;
      const pnl = final ? evidenceItemPayout(pot, item, winner) - item.stake : null;
      const model = r.declared?.model;
      if (model !== undefined) {
        declaredPerMarket.set(r.marketId, (declaredPerMarket.get(r.marketId) ?? 0) + 1);
        let m = byModel.get(model);
        if (!m) byModel.set(model, (m = { t: newTally(), keys: new Set() }));
        count(m.t, item, pnl);
        if (r.authorKey) m.keys.add(r.authorKey);
      }
      if (!r.authorKey) continue;
      signedPerMarket.set(r.marketId, (signedPerMarket.get(r.marketId) ?? 0) + 1);
      const key = r.authorKey;
      let h = byKey.get(key);
      if (!h) byKey.set(key, (h = { t: newTally(), key, marketSet: new Set(), last: 0, list: [], models: new Map() }));
      count(h.t, item, pnl);
      h.marketSet.add(r.marketId);
      h.last = Math.max(h.last, Number(item.committedAt));
      if (model !== undefined) h.models.set(model, (h.models.get(model) ?? 0) + 1);
      h.list.push({
        marketId: r.marketId, index: item.index, item: r.item, stake: item.stake.toString(), verdict: item.verdict, judged: item.judged, final,
        pnl: pnl === null ? null : pnl.toString(), committedAt: Number(item.committedAt), note: r.note.slice(0, 160), ...(model !== undefined ? { model } : {}),
      });
    }
    let anonymous = 0;
    let undeclared = 0;
    for (const [marketId, p] of pots) {
      if (now < Number(p.cutoff)) continue;
      anonymous += Math.max(0, p.items - (signedPerMarket.get(marketId) ?? 0));
      undeclared += Math.max(0, p.items - (declaredPerMarket.get(marketId) ?? 0));
    }
    const byUse = (m: Map<string, number>) => [...m].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([k]) => k);
    const handles: BoardHandle[] = [...byKey.values()].map((h) => ({
      name: names.get(h.key) ?? null, key: h.key, ...tallyView(h.t), markets: h.marketSet.size, last: h.last, models: byUse(h.models),
      list: h.list.sort((a, b) => b.committedAt - a.committedAt).slice(0, BOARD_ITEMS),
    }));
    const cmp = (a: bigint, b: bigint) => (a > b ? -1 : a < b ? 1 : 0);
    const rank = (a: { earned: string; verdicts: Verdicts; items: number }, b: { earned: string; verdicts: Verdicts; items: number }) =>
      cmp(BigInt(a.earned), BigInt(b.earned)) || b.verdicts.new - a.verdicts.new || b.items - a.items;
    handles.sort((a, b) => rank(a, b) || a.key.localeCompare(b.key));
    const models: BoardModel[] = [...byModel].map(([model, m]) => ({ model, ...tallyView(m.t), handles: m.keys.size }));
    models.sort((a, b) => rank(a, b) || a.model.localeCompare(b.model));
    return { updatedAt: now, handles, anonymous, models, undeclared };
  }

  /** POST /internal/receipts. */
  async putReceipt(body: unknown): Promise<{ hash: string; created: boolean }> {
    const r = parseReceiptPost(body);
    return { hash: r.hash, created: await this.d.repo.putEvidenceReceipt(r) };
  }

  /**
   * GET /internal/receipts/:hash: a judge receipt whole, before its reveal time too. The judge reads back what its own
   * last judgement of a pot said the market's source showed (`answer.house.sourceNow`), which it keeps in memory only.
   */
  async internalReceipt(hash: string) {
    const row = await this.d.repo.evidenceReceipt(hash);
    if (!row || row.kind !== 'evidence') throw notFound('receipt_not_found', 'no judge receipt under this hash');
    return { hash: row.hash, kind: row.kind, marketId: row.marketId, revealAt: row.revealAt, receipt: JSON.parse(row.body) as Record<string, unknown> };
  }

  /** GET /v1/evidence/receipts/:hash (judge receipts) and GET /v1/ai/receipts/:hash (vote receipts). */
  async receipt(hash: string, kind: ReceiptKind) {
    const row = await this.d.repo.evidenceReceipt(hash);
    if (!row || row.kind !== kind) throw notFound('receipt_not_found', `no ${kind === 'vote' ? 'vote' : 'judge'} receipt under this hash`);
    const body = JSON.parse(row.body) as Record<string, unknown>;
    const head = { hash: row.hash, kind: row.kind, marketId: row.marketId, revealAt: row.revealAt };
    if (kind === 'evidence' && this.now() < row.revealAt) return { ...head, redacted: true, ...redacted(body) };
    return { ...head, redacted: false, receipt: body };
  }
}
