// Evidence pots (EVIDENCE-DESIGN §5, EVIDENCE-PLAN Task 5): the API's index of pots and items and its content and
// receipt store.
//
// - Pots and items are read from chain (EvidencePot at its PDA, EvidenceItem accounts by market id), never from the
//   index: they hold every number a payout uses.
// - The forecast path and each item's commit transaction come from the pot's and items' transaction histories
//   (getSignaturesForAddress + getTransaction, decoded by instruction: open_evidence_pot, refresh_forecast,
//   judge_evidence), stored once and read again only for what is new. They need no event layout.
// - Content (note, ≤ 2 https links, salt) is accepted only for an item of that market already on chain with its hash,
//   and stays private until the pot's cutoff. No IP and nothing about the sender is stored.
// - Receipts of the AI judge and voter are stored as the exact JSON whose sha256 went on chain. A judge receipt is
//   served redacted (verdict and numbers only) until its reveal time (the pot's cutoff); vote receipts are whole.
import { createHash } from 'node:crypto';
import bs58 from 'bs58';
import { PublicKey, type Connection, type VersionedTransactionResponse } from '@solana/web3.js';
import type { EvidenceContentRow, EvidenceHistoryRow, Repository } from '../db/repository.js';
import {
  decodeEvidenceItem, decodeEvidencePot, evidenceAccountDiscriminator, evidenceContentHash, evidencePotAddress, type EvidenceItem,
  type EvidencePot, evidenceAdvanceDue,
} from '../sdk.js';
import { badRequest, notFound } from '../util/errors.js';
import { hex, InputError } from '../util/bytes.js';

/** Content limits (EVIDENCE-PLAN Task 5). */
export const EVIDENCE_LIMITS = { NOTE_CHARS: 2_000, LINKS: 2, LINK_CHARS: 500, SALT_BYTES: 32, RECEIPT_BYTES: 64 * 1024 } as const;
/** EvidenceItem: item_id at byte 8, market_id at byte 16 (EVIDENCE-DESIGN §4.2). */
const ITEM_MARKET_OFFSET = 16;
const U63_MAX = (1n << 63n) - 1n;

const sha256 = (b: Uint8Array | string) => new Uint8Array(createHash('sha256').update(b).digest());
/** Anchor's instruction discriminator, sha256("global:<name>")[0..8]. */
const ixDisc = (name: string) => sha256(`global:${name}`).slice(0, 8);
const ITEM_DISC = evidenceAccountDiscriminator('EvidenceItem');
const IX = { open: ixDisc('open_evidence_pot'), refresh: ixDisc('refresh_forecast'), judge: ixDisc('judge_evidence') };

export type EvidenceRpc = Pick<Connection, 'getMultipleAccountsInfoAndContext' | 'getProgramAccounts' | 'getSignaturesForAddress' | 'getTransaction'>;

// ---------------------------------------------------------------- input

export interface EvidenceContent {
  note: string;
  links: string[];
  salt: string;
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

/** The body of POST /v1/evidence/:marketId/content. Kept exactly as sent: its hash must match the committed one. */
export function parseEvidenceContent(body: unknown): EvidenceContent {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new InputError('body', 'send {"note", "links", "salt"}');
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
  return { note: b.note, links: links as string[], salt: b.salt };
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
  content?: EvidenceContent;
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

export function itemView(r: ItemRead, n: number, tx: string | null, content: EvidenceContentRow | undefined, revealed: boolean): EvidenceItemView {
  const i = r.item;
  return {
    index: i.index, itemId: i.itemId.toString(), address: r.address.toBase58(), contentHash: hex(i.contentHash), committedAt: Number(i.committedAt),
    committedSlot: Number(i.committedSlot), tx, stake: i.stake.toString(), verdict: i.verdict, judged: i.judged,
    pRefresh: i.judged ? i.pRefresh.slice(0, n) : null, pAfter: i.judged ? i.pAfter.slice(0, n) : null, delta: i.delta.slice(0, n).map(String),
    receiptHash: i.judged ? hex(i.receiptHash) : null, claimed: i.claimed, prepaid: i.prepaid.toString(), advance: evidenceAdvanceDue(i).toString(),
    ...(revealed && content ? { content: { note: content.note, links: content.links, salt: content.salt } } : {}),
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
  /** Unix seconds (reveal decisions). */
  now?: () => number;
  /** How long a read waits for the history before it serves what is stored (ms). */
  historyWaitMs?: number;
}

export class EvidenceService {
  constructor(private readonly d: EvidenceServiceDeps) {}

  private now(): number {
    return this.d.now ? this.d.now() : Math.floor(Date.now() / 1000);
  }

  /** GET /v1/evidence/:marketId. */
  async view(marketId: bigint): Promise<EvidenceView> {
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
    return {
      pot,
      forecast: forecastPath(history, read.pot.n),
      items: items.map((r) => itemView(r, read.pot.n, txs.get(r.address.toBase58())?.signature ?? null, contents.get(hex(r.item.contentHash)), pot.revealed)),
    };
  }

  /** POST /v1/evidence/:marketId/content: stored only when an item of that market carries its hash on chain. */
  async postContent(marketId: bigint, body: unknown): Promise<{ created: boolean; hash: string; index: number }> {
    const c = parseEvidenceContent(body);
    const hash = hex(evidenceContentHash({ market: marketId.toString(), note: c.note, links: c.links, salt: c.salt }));
    const hit = (await this.d.state.items(marketId)).find((r) => hex(r.item.contentHash) === hash);
    if (!hit) throw notFound('evidence_item_not_found', 'no evidence item of this market carries this content hash on chain (commit first, then send the content)');
    const created = await this.d.repo.putEvidenceContent({
      hash, marketId: marketId.toString(), item: hit.address.toBase58(), itemId: hit.item.itemId.toString(), index: hit.item.index, ...c,
    });
    return { created, hash, index: hit.item.index };
  }

  /** GET /internal/evidence/:marketId/content/:hash (the judge, before the cutoff). */
  async internalContent(marketId: bigint, hash: string) {
    const row = await this.d.repo.evidenceContent(marketId.toString(), hash);
    if (!row) throw notFound('evidence_content_not_found', 'no content was posted for this item');
    return { hash: row.hash, marketId: row.marketId, index: row.index, itemId: row.itemId, item: row.item, note: row.note, links: row.links, salt: row.salt, createdAt: row.createdAt };
  }

  /** POST /internal/receipts. */
  async putReceipt(body: unknown): Promise<{ hash: string; created: boolean }> {
    const r = parseReceiptPost(body);
    return { hash: r.hash, created: await this.d.repo.putEvidenceReceipt(r) };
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
