// The AI judge (EVIDENCE-DESIGN §3.3 and §5): for each open pot this key judges, the next unjudged item, strictly at
// `pot.judged` (the program refuses any other index). One item per call:
//
// 1. The item's content from the API (internal route), checked against the committed hash: its attached files too
//    (each one's bytes against its manifest entry: size, sha256 and type; the manifest is part of the hash). Missing
//    or not matching: wait until CONTENT_GRACE_SEC after its commit, then judge it without content (verdict 3,
//    p_after == p_refresh).
// 2. The resolver's decision (POST /internal/judge): p_refresh from the market, its resolution source and the earlier
//    accepted items (their files named, not sent), then p_after and a verdict once item i is read, with its files'
//    bytes. Anything but "new" keeps p_after == p_refresh. From a pot's second judgement on, the request carries the
//    forecast on chain: the house keeps it exactly unless it names what changed, so an item is not scored against a
//    baseline that moved by itself. When a page the item links to could not be fetched for a reason that may pass,
//    the resolver answers `unread` without asking the model: the item waits UNREAD_RETRY_SEC and is tried again, at
//    most UNREAD_TRIES times (and not at all within UNREAD_HOLD_SEC of the close: the items behind it wait on it),
//    then judged as it stands.
// 3. The receipt (the exact JSON; an item's files by their manifest, no bytes) is stored in the API, then the pot is
//    read again (still at this index?), then judge_evidence carries the receipt's sha256.
//
// Bounds: at most MAX_PER_POT_PER_HOUR model calls per pot per rolling hour; a failure (model, API, refused
// simulation) puts the pot on a cooldown that doubles up to an hour, so a broken pot never costs a model call per
// tick; a send whose outcome is unknown (confirmation timed out) leaves that item alone for PENDING_SEC, after which
// the chain says whether it landed. A restart starts from `pot.judged` on chain, so it never posts an item twice. A
// pending item at close_ts is left alone (the program refunds it).
import { createHash } from 'node:crypto';
import type { PublicKey } from '@solana/web3.js';
import {
  type ApiContent, type EvidenceAi, type EvidenceApi, type EvidenceChain, type JudgeDecision, MAX_AI_NOTES, type MarketBrief, type MarketMetadata, aiFile,
  aiMarket, decodeMarket, receipt,
} from './evidence-agent.js';
import type { Logger } from './log.js';
import {
  type EvidenceFile, type EvidenceItem, type EvidencePot, checkEvidenceFileBytes, checkEvidenceFiles, decodeEvidenceItem, decodeEvidencePot,
  evidenceAccountDiscriminator, evidenceAuthoredHash, evidenceContentHash, evidenceDeclaredHash, judgeEvidenceIx, marketPda,
} from './sdk.js';
import type { Sender } from './sender.js';
import { Venue } from './venue.js';

export const MAX_PER_POT_PER_HOUR = 6;
export const CONTENT_GRACE_SEC = 180;
export const PENDING_SEC = 90;
export const COOLDOWN_SEC = 300;
export const MAX_COOLDOWN_SEC = 3_600;
/** An item whose linked page could not be fetched for now is tried again after this long. */
export const UNREAD_RETRY_SEC = 120;
/** After this many such answers the next try is the last: the item is judged as it stands. */
export const UNREAD_TRIES = 3;
/** Within this of the market's close there is no waiting: the first try is the last. */
export const UNREAD_HOLD_SEC = UNREAD_RETRY_SEC * (UNREAD_TRIES + 1);
const HOUR = 3_600;
const BPS = 10_000;
/** EvidencePot: the judge key after the discriminator, market_id u64, bump u8 and n u8. */
export const POT_JUDGE_OFFSET = 8 + 8 + 1 + 1;
/** EvidenceItem: market_id after the discriminator and item_id u64. */
const ITEM_MARKET_OFFSET = 8 + 8;
export const POT_DISCRIMINATOR = evidenceAccountDiscriminator('EvidencePot');
const ITEM_DISCRIMINATOR = evidenceAccountDiscriminator('EvidenceItem');
const VERDICT_NEW = 1;
const VERDICT_UNVERIFIABLE = 3;

export type JudgeResult = 'judged' | 'idle' | 'skipped';
type ContentStatus = 'ok' | 'missing' | 'mismatch';

/** An item's content once checked against its committed hash. */
export interface CheckedContent {
  note: string;
  links: string[];
  /** The committed manifest of its attached files (no bytes); empty when it has none. */
  files: EvidenceFile[];
}

/**
 * What a stored judge receipt says the market's source showed (`answer.house.sourceNow`), when the receipt is of this
 * market and left the forecast that is on chain now (its `answer.pAfter`); else undefined.
 */
export function sourceNowIn(body: Record<string, unknown> | null, marketId: string, onChain: readonly number[]): string | undefined {
  if (!body || body.market !== marketId) return undefined;
  const answer = body.answer as { pAfter?: unknown; house?: { sourceNow?: unknown } } | undefined;
  const after = answer?.pAfter;
  if (!Array.isArray(after) || after.length < onChain.length || !onChain.every((x, k) => after[k] === x)) return undefined;
  const said = answer?.house?.sourceNow;
  return typeof said === 'string' && said.trim() ? said.trim().slice(0, 400) : undefined;
}

/** In-memory bookkeeping of one judge process (the chain is the source of truth; this only bounds cost and retries). */
export class JudgeState {
  /** Pot → times of model calls (unix s) in the last hour. */
  readonly attempts = new Map<string, number[]>();
  /** `${pot}:${index}` → when its transaction was sent with an unknown outcome. */
  readonly pending = new Map<string, number>();
  /** `${pot}:${index}` judged in a dry run (nothing changed on chain): not asked again. */
  readonly done = new Set<string>();
  /** Pot → { until, failures }. */
  readonly cooldown = new Map<string, { until: number; failures: number }>();
  /** Pot → the index after the last judgement this process sent, and when: the time of the forecast on chain. */
  readonly judgedAt = new Map<string, { judged: number; at: number; sourceNow?: string }>();
  /** `${pot}:${index}` whose linked page could not be fetched for now → how often, and when it is tried again. */
  readonly unread = new Map<string, { tries: number; next: number }>();
  /** Content hash (hex) → content checked against it, without the files' bytes (only the judged item needs them). */
  readonly contents = new Map<string, CheckedContent>();
  /** Metadata hash (hex) → market metadata. */
  readonly metadata = new Map<string, MarketMetadata>();
  readonly counts = { judged: 0, failed: 0 };
  venue: Venue | undefined;

  recentAttempts(pot: string, now: number): number {
    const list = (this.attempts.get(pot) ?? []).filter((t) => now - t < HOUR);
    this.attempts.set(pot, list);
    return list.length;
  }
}

export interface JudgeDeps {
  chain: EvidenceChain;
  /** Signs judge_evidence: its payer is the judge key the pots name. */
  sender: Sender;
  programId: PublicKey;
  api: EvidenceApi;
  ai: EvidenceAi;
  log: Logger;
  state: JudgeState;
  /** Unix seconds. */
  now?: () => number;
}

const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');
const u64le = (v: bigint) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(v);
  return b;
};

/** A forecast from the resolver: n whole bps summing to 10,000. */
function forecastOk(p: unknown, n: number): p is number[] {
  return Array.isArray(p) && p.length === n && p.every((x) => Number.isInteger(x) && x >= 0 && x <= BPS) && p.reduce((a: number, b: number) => a + b, 0) === BPS;
}

function fail(d: JudgeDeps, pot: string, now: number, msg: string, fields: Record<string, unknown>): JudgeResult {
  const prev = d.state.cooldown.get(pot);
  const failures = (prev?.failures ?? 0) + 1;
  const wait = Math.min(MAX_COOLDOWN_SEC, COOLDOWN_SEC * 2 ** (failures - 1));
  d.state.cooldown.set(pot, { until: now + wait, failures });
  d.state.counts.failed++;
  d.log.warn(msg, { ...fields, retryInSec: wait });
  return 'skipped';
}

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

/**
 * The attached files of served content: the manifest (checkEvidenceFiles: at most 2, distinct names, each type its
 * extension's) and each file's bytes, base64 that decodes to exactly `bytes` bytes with that sha256 and of that type
 * (checkEvidenceFileBytes). Throws on the first that is not.
 */
function checkFiles(files: unknown): { manifest: EvidenceFile[]; data: string[] } {
  if (files === undefined) return { manifest: [], data: [] };
  if (!Array.isArray(files)) throw new Error('files is not a list');
  const served = files as Array<Record<string, unknown> | null>;
  const manifest: unknown[] = served.map((f) => (f && typeof f === 'object' ? { name: f.name, type: f.type, bytes: f.bytes, sha256: f.sha256 } : f));
  checkEvidenceFiles(manifest);
  const data = manifest.map((m, i) => {
    const b64 = served[i]!.data;
    if (typeof b64 !== 'string' || b64.length % 4 !== 0 || !BASE64.test(b64)) throw new Error(`file ${i} is not base64`);
    const bytes = Buffer.from(b64, 'base64');
    if (bytes.length !== m.bytes) throw new Error(`file ${i} is not ${m.bytes} bytes`);
    if (createHash('sha256').update(bytes).digest('hex') !== m.sha256) throw new Error(`file ${i} does not match its sha256`);
    checkEvidenceFileBytes(m.type, bytes);
    return b64;
  });
  return { manifest, data };
}

/** Served content checked against the committed hash `h`: the checked content and the files' bytes, or why not. */
function checkContent(c: ApiContent, marketId: bigint, h: string): { content: CheckedContent; data: string[] } | { problem: string } {
  if (!Array.isArray(c.links) || typeof c.note !== 'string' || typeof c.salt !== 'string') return { problem: 'not a note, links and salt' };
  const hex64 = (v: string | undefined) => v === undefined || /^[0-9a-f]{64}$/.test(v);
  if (!hex64(c.blind) || !hex64(c.declared)) return { problem: 'a blind or declaration hash that is not 32 bytes of hex' };
  let files: { manifest: EvidenceFile[]; data: string[] };
  try {
    files = checkFiles(c.files);
  } catch (e) {
    return { problem: (e as Error).message };
  }
  // The manifest is part of the hashed JSON (only when there are files, so an item without any hashes as it always did).
  const base = evidenceContentHash({ market: marketId.toString(), note: c.note, links: c.links, salt: c.salt, files: files.manifest });
  // A signed item commits sha256(domain ‖ base ‖ blind); the blind hides the author's key. A declared item wraps that
  // once more with the declaration's hash; what it declares is never read here.
  const inner = c.blind === undefined ? base : evidenceAuthoredHash(base, Buffer.from(c.blind, 'hex'));
  if (hex(c.declared === undefined ? inner : evidenceDeclaredHash(inner, Buffer.from(c.declared, 'hex'))) !== h) return { problem: 'not the committed hash' };
  return { content: { note: c.note, links: c.links, files: files.manifest }, data: files.data };
}

/**
 * The content of `item` if the API has it and it matches the committed hash, files included. `withData` (the item being
 * judged) also returns its files' bytes, base64 in manifest order; the cache keeps checked content without them, so an
 * item with files is read again when its bytes are needed.
 */
async function contentOf(
  d: JudgeDeps, marketId: bigint, item: EvidenceItem, withData = false,
): Promise<{ status: ContentStatus; content: CheckedContent | null; data: string[] }> {
  const h = hex(item.contentHash);
  const cached = d.state.contents.get(h);
  if (cached && !(withData && cached.files.length)) return { status: 'ok', content: cached, data: [] };
  const c = await d.api.content(marketId.toString(), h);
  if (!c) return { status: 'missing', content: null, data: [] };
  const checked = checkContent(c, marketId, h);
  if ('problem' in checked) {
    d.log.debug('evidence content does not match its hash', { market: marketId.toString(), hash: h, problem: checked.problem });
    return { status: 'mismatch', content: null, data: [] };
  }
  d.state.contents.set(h, checked.content);
  return { status: 'ok', content: checked.content, data: withData ? checked.data : [] };
}

/** Judges at most one item across this key's pots. */
export async function judgeNext(d: JudgeDeps): Promise<JudgeResult> {
  const now = d.now ? d.now() : Math.floor(Date.now() / 1000);
  const judge = d.sender.payer;
  const venue = (d.state.venue ??= new Venue(d.programId));
  const found = await d.chain.findAccounts(d.programId, [
    { offset: 0, bytes: POT_DISCRIMINATOR },
    { offset: POT_JUDGE_OFFSET, bytes: judge.toBytes() },
  ]);
  const pots: Array<{ address: PublicKey; pot: EvidencePot }> = [];
  for (const { pubkey, account } of found) {
    try {
      const pot = decodeEvidencePot(account.data);
      if (pot.judge.equals(judge) && !pot.closed && pot.judged < pot.items) pots.push({ address: pubkey, pot });
    } catch {
      // Not this layout.
    }
  }
  if (!pots.length) return 'idle';
  pots.sort((a, b) => (a.pot.marketId < b.pot.marketId ? -1 : a.pot.marketId > b.pot.marketId ? 1 : 0));
  const marketAccounts = await d.chain.getAccounts(pots.map((p) => marketPda(p.pot.marketId, d.programId)));

  let waiting = false;
  for (const [i, { address, pot }] of pots.entries()) {
    const acc = marketAccounts[i];
    if (!acc) continue;
    let market: MarketBrief;
    try {
      market = decodeMarket(venue, acc.data);
    } catch {
      continue;
    }
    if (now >= market.closeTs) continue; // past close_ts the program refuses judgements; the item is refunded
    const potKey = address.toBase58();
    const itemKey = `${potKey}:${pot.judged}`;
    if (d.state.done.has(itemKey)) continue;
    const sent = d.state.pending.get(itemKey);
    const cool = d.state.cooldown.get(potKey);
    const unread = d.state.unread.get(itemKey);
    if (
      (sent !== undefined && now - sent < PENDING_SEC) || (cool && now < cool.until) || (unread && now < unread.next)
      || d.state.recentAttempts(potKey, now) >= MAX_PER_POT_PER_HOUR
    ) {
      waiting = true;
      continue;
    }
    const r = await judgePot(d, { address, pot, market, now, potKey, itemKey });
    if (r === 'judged') return r;
    waiting = true;
  }
  return waiting ? 'skipped' : 'idle';
}

async function judgePot(
  d: JudgeDeps,
  p: { address: PublicKey; pot: EvidencePot; market: MarketBrief; now: number; potKey: string; itemKey: string },
): Promise<JudgeResult> {
  const { pot, market, now, potKey, itemKey } = p;
  const index = pot.judged;
  const marketId = pot.marketId.toString();
  const ctx = { market: marketId, index };
  try {
    const found = await d.chain.findAccounts(d.programId, [
      { offset: 0, bytes: ITEM_DISCRIMINATOR },
      { offset: ITEM_MARKET_OFFSET, bytes: u64le(pot.marketId) },
    ]);
    const items = new Map<number, { address: PublicKey; item: EvidenceItem }>();
    for (const { pubkey, account } of found) {
      try {
        const item = decodeEvidenceItem(account.data);
        if (item.marketId === pot.marketId) items.set(item.index, { address: pubkey, item });
      } catch {
        // Not this layout.
      }
    }
    const target = items.get(index);
    if (!target) {
      d.log.debug('evidence item not visible yet', ctx);
      return 'skipped';
    }

    const { status, content, data } = await contentOf(d, pot.marketId, target.item, true);
    if (status !== 'ok' && now - Number(target.item.committedAt) < CONTENT_GRACE_SEC) {
      d.log.debug('waiting for the content of an evidence item', { ...ctx, status });
      return 'skipped';
    }

    let meta = d.state.metadata.get(market.metadataHash);
    if (!meta) {
      const m = await d.api.metadata(market.metadataHash);
      if (!m) return fail(d, potKey, now, 'no metadata for the market of an evidence pot', ctx);
      d.state.metadata.set(market.metadataHash, m);
      meta = m;
    }

    // Earlier accepted items name their files (name, type, sha256); only the judged item's travel with their bytes.
    const earlier = [];
    for (const [k, { item }] of [...items.entries()].sort((a, b) => a[0] - b[0])) {
      if (k >= index || !item.judged || item.verdict !== VERDICT_NEW) continue;
      const c = await contentOf(d, pot.marketId, item);
      if (c.content) {
        earlier.push({ index: k, note: c.content.note, links: c.content.links, ...(c.content.files.length ? { files: c.content.files.map(aiFile) } : {}) });
      }
    }
    const files = content?.files ?? [];

    // From the second judgement on the pot holds the judge's own forecast (before it, the opening split): the house
    // starts from it. When it was posted is a help, not a need: this process knows it for a judgement it sent itself;
    // after a restart the API's forecast path gives it when it is up to date.
    const onChain = index > 0 ? pot.forecast.slice(0, pot.n) : null;
    let forecastAt: string | undefined;
    // What the house said the market's source showed at that judgement: the next house forecast compares the source
    // as it reads now with it. This process knows it for a judgement it sent itself; after a restart it reads it
    // back from that judgement's receipt (whole on the API's internal route; the public one hides it until the
    // cutoff). Without it the house goes by the dates, which works a live figure out afresh (8 Dec 2026: 48 to 42
    // on a price that had not moved, at the first judgement after a deploy).
    let sourceThen: string | undefined;
    const mine = d.state.judgedAt.get(potKey);
    if (onChain && mine?.judged === index) {
      forecastAt = new Date(mine.at * 1000).toISOString();
      sourceThen = mine.sourceNow;
    } else if (onChain) {
      let before: string | null | undefined;
      try {
        const view = await d.api.evidence(marketId);
        const last = view.forecast?.at(-1);
        if (last && Number.isInteger(last.t) && last.t > 0 && last.t <= now && last.p.length === onChain.length && last.p.every((x, k) => x === onChain[k])) {
          forecastAt = new Date(last.t * 1000).toISOString();
        }
        before = view.items.find((i) => i.index === index - 1)?.receiptHash;
      } catch {
        // Judged without the time.
      }
      if (typeof before === 'string' && /^[0-9a-f]{64}$/.test(before)) {
        try {
          sourceThen = sourceNowIn(await d.api.judgeReceipt(before), marketId, onChain);
        } catch {
          // Judged without it: the house goes by the dates.
        }
      }
    }
    const held = d.state.unread.get(itemKey);
    const lastTry = (held?.tries ?? 0) >= UNREAD_TRIES || market.closeTs - now <= UNREAD_HOLD_SEC;

    d.state.attempts.get(potKey)!.push(now);
    let decision: JudgeDecision;
    try {
      const answer = await d.ai.judge({
        market: aiMarket(market, meta),
        earlier: earlier.slice(-MAX_AI_NOTES),
        item: content
          ? { index, note: content.note, links: content.links, ...(files.length ? { files: files.map((f, i) => ({ ...aiFile(f), data: data[i]! })) } : {}) }
          : null,
        now: new Date(now * 1000).toISOString(),
        ...(onChain && forecastOk(onChain, pot.n) ? { forecast: onChain, ...(forecastAt ? { forecastAt } : {}), ...(sourceThen ? { sourceThen } : {}) } : {}),
        ...(earlier.length > MAX_AI_NOTES ? { earlierOmitted: earlier.length - MAX_AI_NOTES } : {}),
        ...(lastTry ? { lastTry: true } : {}),
      });
      if ('unread' in answer && answer.unread === true) {
        // Nobody was asked: no model call to count, and no failure. The item waits; the ones behind it wait on it.
        d.state.attempts.get(potKey)!.pop();
        if (lastTry) return fail(d, potKey, now, 'the AI judge did not judge an item on its last try', ctx);
        const tries = (held?.tries ?? 0) + 1;
        d.state.unread.set(itemKey, { tries, next: now + UNREAD_RETRY_SEC });
        // The reasons only: the item's links are hidden until the cutoff, and logs are not the place for them.
        const errors = Array.isArray(answer.sources) ? answer.sources.map((s) => s?.error).filter((x): x is string => typeof x === 'string').map((x) => x.replace(/https?:\/\/\S+/g, 'a link').slice(0, 120)) : [];
        d.log.info('a page an evidence item links to could not be read for now; the item is tried again', { ...ctx, tries, retryInSec: UNREAD_RETRY_SEC, errors });
        return 'skipped';
      }
      decision = answer as JudgeDecision;
    } catch (e) {
      return fail(d, potKey, now, 'the AI judge failed', { ...ctx, error: (e as Error).message });
    }
    // The receipt says which files the judge saw, so the resolver must list every one, in order, read or not (a PDF or
    // an image the model API refused is listed with read: false): one from before attached files would have judged
    // the note alone.
    const listed = Array.isArray(decision.files) ? decision.files : [];
    if (files.length && (listed.length !== files.length || files.some((f, i) => listed[i]?.sha256 !== f.sha256 || typeof listed[i]?.read !== 'boolean'))) {
      return fail(d, potKey, now, "the AI judge did not report reading the item's files", ctx);
    }
    const n = pot.n;
    if (!forecastOk(decision.pRefresh, n) || !forecastOk(decision.pAfter, n)) {
      return fail(d, potKey, now, 'the AI judge answered a forecast that is not n bps summing to 10,000', ctx);
    }
    const verdict = content ? decision.verdict : VERDICT_UNVERIFIABLE;
    if (!Number.isInteger(verdict) || verdict < 1 || verdict > 4) return fail(d, potKey, now, 'the AI judge answered no valid verdict', ctx);
    const pRefresh = decision.pRefresh;
    const pAfter = verdict === VERDICT_NEW ? decision.pAfter : pRefresh;
    const duplicateOf = verdict === 2 ? decision.duplicateOf : null;
    // What the verdict rests on, as the resolver gave it (one from before these fields gives none): how the forecast
    // before the item was reached, the claim the judge stated, and for a "new" verdict the characters of a linked page
    // that hold it. They are part of the receipt, so anyone can check the page against them after the cutoff.
    const house = decision.house && typeof decision.house.changed === 'boolean' ? decision.house : null;
    const claim = content && typeof decision.claim === 'string' && decision.claim ? decision.claim.slice(0, 400) : null;
    const support = verdict === VERDICT_NEW && decision.support && typeof decision.support.url === 'string' && typeof decision.support.quote === 'string'
      ? { url: decision.support.url, quote: decision.support.quote.slice(0, 600) }
      : null;

    const rec = receipt({
      v: 1,
      kind: 'evidence',
      market: marketId,
      index,
      model: decision.model,
      promptSha256: decision.promptSha256,
      sources: decision.sources,
      ...(decision.marketSource ? { marketSource: decision.marketSource } : {}),
      // The item's files by their committed manifest (name, type, bytes, sha256; no bytes of the files) and whether the
      // model read each, only when it has any, so the receipt of an item without files is what it always was.
      ...(files.length ? { files: files.map((f, i) => ({ ...f, read: listed[i]!.read })) } : {}),
      answer: {
        verdict, pRefresh, pAfter, duplicateOf, contentStatus: status, refresh: decision.refresh, item: content ? decision.item : null,
        ...(house ? { house } : {}), ...(claim ? { claim } : {}), ...(support ? { support } : {}),
        ...(content && decision.unsupported === true ? { unsupported: true } : {}),
        ...(content && decision.ofSource === true ? { ofSource: true } : {}),
        ...(content && typeof decision.adds === 'string' && decision.adds ? { adds: decision.adds.slice(0, 400) } : {}),
        ...(content && decision.addsNothing === true ? { addsNothing: true } : {}),
        ...(content && decision.declined === true ? { declined: true } : {}),
      },
      revealAt: Number(pot.cutoff),
    });
    try {
      await d.api.postReceipt({ hash: rec.hash, kind: 'evidence', marketId, revealAt: Number(pot.cutoff), body: rec.body });
    } catch (e) {
      return fail(d, potKey, now, 'could not store the judge receipt; not sending', { ...ctx, error: (e as Error).message });
    }

    // Another process (or a send that landed late) may have judged it meanwhile.
    const [again] = await d.chain.getAccounts([p.address]);
    if (!again || decodeEvidencePot(again.data).judged !== index) {
      d.log.info('the pot moved on before sending; not sent', ctx);
      return 'skipped';
    }

    d.state.pending.set(itemKey, now);
    const res = await d.sender.send({
      action: 'judge',
      ix: judgeEvidenceIx({ judge: d.sender.payer, marketId: pot.marketId, item: target.address, index, pRefresh, pAfter, verdict, receiptHash: rec.bytes, programId: d.programId }),
      deadline: market.closeTs,
      context: { ...ctx, verdict, receipt: rec.hash },
    });
    if (res.ok) {
      d.state.cooldown.delete(potKey);
      d.state.unread.delete(itemKey);
      d.state.counts.judged++;
      if (res.dryRun) d.state.done.add(itemKey);
      else {
        d.state.pending.delete(itemKey);
        const sourceNow = decision.house?.sourceNow;
        d.state.judgedAt.set(potKey, { judged: index + 1, at: now, ...(typeof sourceNow === 'string' && sourceNow ? { sourceNow: sourceNow.slice(0, 400) } : {}) });
      }
      d.log.info(res.dryRun ? 'dry run: evidence judged, not sent' : 'evidence judged', {
        ...ctx, verdict, pRefresh, pAfter, receipt: rec.hash, ...(res.dryRun ? {} : { signature: res.signature }),
      });
      return 'judged';
    }
    if (res.stage === 'confirm') {
      // It may have landed: the pending guard holds for PENDING_SEC, then the chain decides.
      d.log.warn('judge_evidence not confirmed in time', { ...ctx, error: res.error, signature: res.signature });
      return 'skipped';
    }
    d.state.pending.delete(itemKey);
    return fail(d, potKey, now, 'judge_evidence failed', { ...ctx, stage: res.stage, error: res.error, code: res.code });
  } catch (e) {
    return fail(d, potKey, now, 'judging an evidence item failed', { ...ctx, error: (e as Error).message });
  }
}
