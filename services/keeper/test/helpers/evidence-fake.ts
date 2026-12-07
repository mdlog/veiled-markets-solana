// Fakes for the AI judge and voter tests: an in-memory chain holding EvidencePot / EvidenceItem accounts (the layout of
// EVIDENCE-DESIGN.md §4.2, the item's bump last: what the SDK's decoders read), venue Market and VenueConfig accounts (encoded with the
// venue IDL's coder, so the keeper's decoders run), a Sender that applies judge_evidence and vote_outcome, a fake API
// (content, receipts, metadata, evidence views) and a fake AI. Every side effect is appended to one `events` list so
// tests can check the order (receipt stored before the transaction). No network, no model.
import { createHash } from 'node:crypto';
import anchor, { type Idl } from '@anchor-lang/core';
import { Keypair, PublicKey } from '@solana/web3.js';
import type { AccountData } from '../../src/chain.js';
import type {
  ApiContent, ApiEvidenceView, EvidenceAi, EvidenceApi, EvidenceChain, JudgeDecision, JudgeInput, JudgeUnread, MarketMetadata, ReceiptPost,
  VoteDecision, VoteInput,
} from '../../src/evidence-agent.js';
import type { SendRequest, SendResult, Sender } from '../../src/sender.js';
import {
  type EvidenceFile, evidenceContentHash, evidenceItemAddress, evidencePotAddress, marketPda, venueConfigPda, votePda,
} from '../../src/sdk.js';
import { evidenceFileManifest } from '../../../../packages/sdk/src/venue/evidence.js';
import { Venue } from '../../src/venue.js';

const { BN } = anchor as unknown as { BN: new (v: string | number) => unknown };
const sha = (s: string | Uint8Array) => createHash('sha256').update(s).digest();
const disc = (kind: 'account' | 'global', name: string) => sha(`${kind}:${name}`).subarray(0, 8);
export const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');

export const PROGRAM = new PublicKey('8SBHdDfBtEo9BniaiM7oi5gJFdVK2W5rZxYBjnknqNos');
export const USDC_MINT = new PublicKey('3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ');
export const venue = new Venue(PROGRAM);

class W {
  parts: Buffer[] = [];
  u8(v: number) { this.parts.push(Buffer.of(v)); return this; }
  bool(v: boolean) { return this.u8(v ? 1 : 0); }
  u16(v: number) { const b = Buffer.alloc(2); b.writeUInt16LE(v); this.parts.push(b); return this; }
  u32(v: number) { const b = Buffer.alloc(4); b.writeUInt32LE(v); this.parts.push(b); return this; }
  u64(v: bigint) { const b = Buffer.alloc(8); b.writeBigUInt64LE(v); this.parts.push(b); return this; }
  i64(v: bigint) { const b = Buffer.alloc(8); b.writeBigInt64LE(v); this.parts.push(b); return this; }
  bytes(v: Uint8Array) { this.parts.push(Buffer.from(v)); return this; }
  done() { return Buffer.concat(this.parts); }
}
const quad = (a: readonly number[]) => [0, 1, 2, 3].map((i) => a[i] ?? 0);
const quadBig = (a: readonly bigint[]) => [0, 1, 2, 3].map((i) => a[i] ?? 0n);

export interface PotFields {
  marketId: bigint; n: number; judge: PublicKey; funder: PublicKey; stake: bigint; subsidy: bigint; balance: bigint; cutoff: number;
  items: number; judged: number; forecast: number[]; pos: bigint[]; neg: bigint[]; claimed: number; closed: boolean;
}
export interface ItemFields {
  itemId: bigint; marketId: bigint; index: number; contentHash: Uint8Array; committedSlot: number; committedAt: number; stake: bigint;
  verdict: number; judged: boolean; delta: bigint[]; pRefresh: number[]; pAfter: number[]; receiptHash: Uint8Array; claimed: boolean;
}
function encodePot(f: PotFields): Buffer {
  const w = new W().bytes(disc('account', 'EvidencePot')).u64(f.marketId).u8(255).u8(f.n).bytes(f.judge.toBytes()).bytes(f.funder.toBytes())
    .u64(f.stake).u64(f.subsidy).u64(f.balance).i64(BigInt(f.cutoff)).u32(f.items).u32(f.judged);
  quad(f.forecast).forEach((x) => w.u16(x));
  quadBig(f.pos).forEach((x) => w.u64(x));
  quadBig(f.neg).forEach((x) => w.u64(x));
  return w.u32(f.claimed).bool(f.closed).done();
}
function encodeItem(f: ItemFields): Buffer {
  const w = new W().bytes(disc('account', 'EvidenceItem')).u64(f.itemId).u64(f.marketId).u32(f.index).bytes(f.contentHash)
    .u64(BigInt(f.committedSlot)).i64(BigInt(f.committedAt)).u64(f.stake).u8(f.verdict).bool(f.judged);
  quadBig(f.delta).forEach((x) => w.i64(x));
  quad(f.pRefresh).forEach((x) => w.u16(x));
  quad(f.pAfter).forEach((x) => w.u16(x));
  // Then the bump, and `prepaid` last (176 bytes in all; the keeper never reads it).
  return w.bytes(f.receiptHash).bool(f.claimed).u8(254).u64(0n).done();
}

// A zeroed value of any IDL type, so a Market or VenueConfig can be encoded with a few fields set.
type IdlType = string | { array?: [IdlType, number]; defined?: { name: string }; option?: IdlType; vec?: IdlType };
function zero(idl: Idl, t: IdlType): unknown {
  if (typeof t === 'string') {
    if (['u64', 'i64', 'u128', 'i128'].includes(t)) return new BN(0);
    if (t === 'bool') return false;
    if (t === 'pubkey') return PublicKey.default;
    if (t === 'string') return '';
    return 0;
  }
  if (t.array) return Array.from({ length: t.array[1] }, () => zero(idl, t.array![0]));
  if (t.option !== undefined) return null;
  if (t.vec !== undefined) return [];
  if (t.defined) return zeroStruct(idl, t.defined.name);
  throw new Error(`unknown IDL type ${JSON.stringify(t)}`);
}
function zeroStruct(idl: Idl, name: string): Record<string, unknown> {
  const def = (idl.types ?? []).find((x) => x.name === name) as { type: { kind: string; fields?: Array<{ name: string; type: IdlType }>; variants?: Array<{ name: string }> } } | undefined;
  if (!def) throw new Error(`no IDL type ${name}`);
  if (def.type.kind === 'enum') return { [def.type.variants![0]!.name]: {} };
  return Object.fromEntries((def.type.fields ?? []).map((f) => [f.name, zero(idl, f.type)]));
}

export interface MarketFields {
  id: bigint; n: number; status: number; closeTs: number; resolutionDeadline: number; votingDeadline?: number; disputeDeadline?: number; metadataHash: Uint8Array;
  totalVoters?: number;
}
export const STATUS = { ACTIVE: 1, CLOSED: 2, RESOLVED: 3, CANCELLED: 4, PENDING_RESOLUTION: 5, PENDING_FINALIZATION: 6, DISPUTED: 7 } as const;

/** An attached file: its manifest entry (committed in the hash) and its bytes, base64, as the internal route serves them. */
export type FileWithData = EvidenceFile & { data: string };
/** An item's content; its files' manifest entries go into the hash (evidenceContentHash ignores `data`). */
export interface Content { note: string; links: string[]; salt: string; blind?: string; files?: FileWithData[] }
/** What the internal content route serves: the content, and for a declared item the declaration's hash (hex). */
export type ServedContent = Content & { declared?: string };

/** A file to attach: the SDK's manifest entry for `bytes` under `name`, and the bytes as base64. */
export function attach(name: string, bytes: Uint8Array): FileWithData {
  return { ...evidenceFileManifest(name, bytes), data: Buffer.from(bytes).toString('base64') };
}

/** The fake cluster and Sender (its payer is the AI key). */
export class FakeEvidenceChain implements EvidenceChain, Sender {
  readonly accounts = new Map<string, AccountData>();
  readonly sent: Array<{ req: SendRequest; result: SendResult }> = [];
  readonly pots = new Map<bigint, PotFields>();
  readonly items = new Map<string, ItemFields>();
  /** Results to return from the next sends, before the program runs; `landed` applies the instruction anyway. */
  readonly failNext: Array<{ stage: 'simulate' | 'send' | 'confirm'; error: string; landed?: boolean }> = [];
  dryRun = false;
  findCalls = 0;

  constructor(readonly payer: PublicKey, readonly events: string[]) {}

  private put(key: PublicKey, data: Buffer) {
    this.accounts.set(key.toBase58(), { owner: PROGRAM, data: Uint8Array.from(data), lamports: 1_000_000 });
  }

  setPot(over: Partial<PotFields> & { marketId: bigint }): PublicKey {
    const f: PotFields = {
      n: 2, judge: this.payer, funder: Keypair.generate().publicKey, stake: 5_000_000n, subsidy: 50_000_000n, balance: 50_000_000n,
      cutoff: 1_850_000_000, items: 0, judged: 0, forecast: [5000, 5000], pos: [], neg: [], claimed: 0, closed: false, ...over,
    };
    this.pots.set(f.marketId, f);
    const key = evidencePotAddress(f.marketId);
    this.put(key, encodePot(f));
    return key;
  }

  /** An item with this content committed (its hash), at `committedAt`. Returns the item address. */
  addItem(marketId: bigint, index: number, content: Content, committedAt: number, over: Partial<ItemFields> = {}): PublicKey {
    const f: ItemFields = {
      itemId: 1_000n * marketId + BigInt(index) + 1n, marketId, index, contentHash: evidenceContentHash({ market: marketId.toString(), ...content }),
      committedSlot: 100 + index, committedAt, stake: 5_000_000n, verdict: 0, judged: false, delta: [], pRefresh: [], pAfter: [],
      receiptHash: new Uint8Array(32), claimed: false, ...over,
    };
    const key = evidenceItemAddress(f.itemId);
    this.items.set(key.toBase58(), f);
    this.put(key, encodeItem(f));
    const pot = this.pots.get(marketId);
    if (pot && pot.items <= index) this.setPot({ ...pot, items: index + 1 });
    return key;
  }

  async setMarket(f: MarketFields): Promise<PublicKey> {
    const raw = zeroStruct(venue.idl, 'Market');
    Object.assign(raw, {
      id: new BN(f.id.toString()), n: f.n, status: f.status, close_ts: new BN(f.closeTs), resolution_deadline: new BN(f.resolutionDeadline),
      voting_deadline: new BN(f.votingDeadline ?? 0), dispute_deadline: new BN(f.disputeDeadline ?? 0), metadata_hash: [...f.metadataHash],
      total_voters: f.totalVoters ?? 0,
    });
    const key = marketPda(f.id, PROGRAM);
    this.accounts.set(key.toBase58(), { owner: PROGRAM, data: Uint8Array.from(await venue.coder.accounts.encode('Market', raw)), lamports: 1 });
    return key;
  }

  /** A Vote account of `voter` on market `id` for `outcome` (the market's total_voters is not changed). */
  async setVote(id: bigint, voter: PublicKey, outcome: number): Promise<void> {
    const market = marketPda(id, PROGRAM);
    const raw = zeroStruct(venue.idl, 'Vote');
    Object.assign(raw, { market, voter, outcome });
    this.accounts.set(votePda(market, voter, PROGRAM).toBase58(), { owner: PROGRAM, data: Uint8Array.from(await venue.coder.accounts.encode('Vote', raw)), lamports: 1 });
  }

  /** Edits fields of the Market account (IDL names). */
  async patchMarket(id: bigint, fields: Record<string, unknown>): Promise<void> {
    const key = marketPda(id, PROGRAM).toBase58();
    const raw = venue.coder.accounts.decode<Record<string, unknown>>('Market', Buffer.from(this.accounts.get(key)!.data));
    Object.assign(raw, fields);
    this.accounts.set(key, { owner: PROGRAM, data: Uint8Array.from(await venue.coder.accounts.encode('Market', raw)), lamports: 1 });
  }

  market(id: bigint): Record<string, unknown> {
    return venue.coder.accounts.decode<Record<string, unknown>>('Market', Buffer.from(this.accounts.get(marketPda(id, PROGRAM).toBase58())!.data));
  }

  /** A Sender on this chain whose payer is `payer` (the team voters each sign with their own key). */
  as(payer: PublicKey): Sender {
    return { payer, send: (req) => this.send(req) };
  }

  async setConfig(usdcMint: PublicKey = USDC_MINT, admin?: PublicKey): Promise<void> {
    const raw = zeroStruct(venue.idl, 'VenueConfig');
    Object.assign(raw, { usdc_mint: usdcMint, ...(admin ? { admin } : {}) });
    this.accounts.set(venueConfigPda(PROGRAM).toBase58(), { owner: PROGRAM, data: Uint8Array.from(await venue.coder.accounts.encode('VenueConfig', raw)), lamports: 1 });
  }

  /** An SPL token account (165 bytes: mint, owner, amount at 64) holding `amount`. */
  setTokenAccount(address: PublicKey, owner: PublicKey, amount: bigint, mint: PublicKey = USDC_MINT): void {
    const data = Buffer.alloc(165);
    mint.toBuffer().copy(data, 0);
    owner.toBuffer().copy(data, 32);
    data.writeBigUInt64LE(amount, 64);
    this.accounts.set(address.toBase58(), { owner: new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'), data: Uint8Array.from(data), lamports: 2_039_280 });
  }

  /** A system account (a wallet) holding `lamports`. */
  setWallet(address: PublicKey, lamports: number): void {
    this.accounts.set(address.toBase58(), { owner: PublicKey.default, data: new Uint8Array(0), lamports });
  }

  // ---- EvidenceChain ----

  async getAccounts(keys: PublicKey[]): Promise<(AccountData | null)[]> {
    return keys.map((k) => this.accounts.get(k.toBase58()) ?? null);
  }

  async findAccounts(programId: PublicKey, filters: Array<{ offset: number; bytes: Uint8Array }>) {
    this.findCalls++;
    const out: Array<{ pubkey: PublicKey; account: AccountData }> = [];
    for (const [k, a] of this.accounts) {
      if (!a.owner.equals(programId)) continue;
      if (filters.every((f) => Buffer.from(a.data.subarray(f.offset, f.offset + f.bytes.length)).equals(Buffer.from(f.bytes)))) out.push({ pubkey: new PublicKey(k), account: a });
    }
    return out;
  }

  // ---- Sender ----

  async send(req: SendRequest): Promise<SendResult> {
    this.events.push(`send:${req.action}`);
    const fail = this.failNext.shift();
    if (fail && !fail.landed) return this.record(req, { ok: false, stage: fail.stage, error: fail.error, code: null, signature: null });
    if (this.dryRun) return this.record(req, { ok: true, dryRun: true, computeUnitLimit: 10_000, simulationError: null });
    const d = Buffer.from(req.ix.data);
    if (d.subarray(0, 8).equals(disc('global', 'judge_evidence'))) {
      const marketId = [...this.pots.values()].find((p) => evidencePotAddress(p.marketId).equals(req.ix.keys[2]!.pubkey))!.marketId;
      const pot = this.pots.get(marketId)!;
      const index = d.readUInt32LE(8);
      if (index !== pot.judged) return this.record(req, { ok: false, stage: 'simulate', error: 'WrongIndex', code: 'WrongIndex', signature: null });
      const pRefresh = [0, 1, 2, 3].map((i) => d.readUInt16LE(12 + 2 * i));
      const pAfter = [0, 1, 2, 3].map((i) => d.readUInt16LE(20 + 2 * i));
      const item = this.items.get(req.ix.keys[3]!.pubkey.toBase58())!;
      this.setPot({ ...pot, judged: pot.judged + 1, forecast: pAfter });
      const updated = { ...item, verdict: d.readUInt8(28), judged: true, pRefresh, pAfter, receiptHash: Uint8Array.from(d.subarray(29, 61)) };
      this.items.set(req.ix.keys[3]!.pubkey.toBase58(), updated);
      this.put(req.ix.keys[3]!.pubkey, encodeItem(updated));
    } else if (d.subarray(0, 8).equals(disc('global', 'vote_outcome'))) {
      // vote_outcome accounts: voter, config, market, vote, ...; a second vote by the same key is refused.
      const voteKey = req.ix.keys[3]!.pubkey;
      if (this.accounts.has(voteKey.toBase58())) return this.record(req, { ok: false, stage: 'simulate', error: 'already in use', code: null, signature: null });
      const raw = zeroStruct(venue.idl, 'Vote');
      Object.assign(raw, { market: req.ix.keys[2]!.pubkey, voter: req.ix.keys[0]!.pubkey, outcome: d.readUInt8(8) });
      this.accounts.set(voteKey.toBase58(), { owner: PROGRAM, data: Uint8Array.from(await venue.coder.accounts.encode('Vote', raw)), lamports: 1 });
      const marketKey = req.ix.keys[2]!.pubkey.toBase58();
      const acc = this.accounts.get(marketKey);
      if (acc) {
        const m = venue.coder.accounts.decode<Record<string, unknown>>('Market', Buffer.from(acc.data));
        m.total_voters = Number(m.total_voters) + 1;
        this.accounts.set(marketKey, { owner: PROGRAM, data: Uint8Array.from(await venue.coder.accounts.encode('Market', m)), lamports: 1 });
      }
    } else if (d.subarray(0, 8).equals(disc('global', 'finalize_votes'))) {
      // finalize_votes accounts: caller, config, market. The votes are counted: the dispute window opens.
      const marketKey = req.ix.keys[2]!.pubkey.toBase58();
      const m = venue.coder.accounts.decode<Record<string, unknown>>('Market', Buffer.from(this.accounts.get(marketKey)!.data));
      m.status = STATUS.PENDING_FINALIZATION;
      m.tally_finalized = true;
      m.dispute_deadline = new BN(Number(m.voting_deadline) + 1_800);
      this.accounts.set(marketKey, { owner: PROGRAM, data: Uint8Array.from(await venue.coder.accounts.encode('Market', m)), lamports: 1 });
    } else if (d.subarray(0, 8).equals(disc('global', 'claim_voter_bond'))) {
      // The claim closes the voter's Vote account.
      const vote = req.ix.keys.find((k) => Buffer.from(this.accounts.get(k.pubkey.toBase58())?.data ?? []).subarray(0, 8).equals(disc('account', 'Vote')));
      if (vote) this.accounts.delete(vote.pubkey.toBase58());
    } else if (d.subarray(0, 8).equals(disc('global', 'open_evidence_pot'))) {
      // open_evidence_pot accounts: admin, config, market, pot, admin_usdc, vault, ...; the pot's PDA must be empty and
      // the admin's USDC must cover the subsidy, which moves out of it.
      const [admin, , marketKey, potKey, adminUsdc] = req.ix.keys.map((k) => k.pubkey);
      if (this.accounts.has(potKey!.toBase58())) return this.record(req, { ok: false, stage: 'simulate', error: 'already in use', code: null, signature: null });
      const m = venue.coder.accounts.decode<Record<string, unknown>>('Market', Buffer.from(this.accounts.get(marketKey!.toBase58())!.data));
      const subsidy = d.readBigUInt64LE(16);
      const usdc = this.accounts.get(adminUsdc!.toBase58());
      const balance = usdc ? Buffer.from(usdc.data).readBigUInt64LE(64) : 0n;
      if (balance < subsidy) return this.record(req, { ok: false, stage: 'simulate', error: 'insufficient funds', code: null, signature: null });
      this.setTokenAccount(adminUsdc!, admin!, balance - subsidy);
      this.setPot({
        marketId: BigInt(String(m.id)), n: Number(m.n), judge: new PublicKey(d.subarray(32, 64)), funder: admin!, stake: d.readBigUInt64LE(8),
        subsidy, balance: subsidy, cutoff: Number(d.readBigInt64LE(24)), forecast: [0, 1, 2, 3].map((i) => d.readUInt16LE(64 + 2 * i)),
      });
    } else {
      throw new Error('the fake chain applies judge_evidence, vote_outcome, finalize_votes, claim_voter_bond and open_evidence_pot only');
    }
    if (fail?.landed) return this.record(req, { ok: false, stage: fail.stage, error: fail.error, code: null, signature: null });
    return this.record(req, { ok: true, dryRun: false, signature: `sig${this.sent.length}`, computeUnitLimit: 10_000 });
  }

  private record(req: SendRequest, result: SendResult): SendResult {
    this.sent.push({ req, result });
    return result;
  }

  pot(marketId: bigint): PotFields {
    return this.pots.get(marketId)!;
  }
}

/** The fake API: internal content, receipts, market metadata and the public evidence view. */
export class FakeApi implements EvidenceApi {
  readonly contents = new Map<string, ServedContent>();
  readonly receipts: ReceiptPost[] = [];
  readonly metadata_ = new Map<string, MarketMetadata>();
  readonly views = new Map<string, ApiEvidenceView>();
  contentCalls = 0;
  failReceipts = false;
  onReceipt: ((r: ReceiptPost) => void) | null = null;

  constructor(readonly events: string[]) {}

  addContent(marketId: bigint, c: Content): void {
    this.contents.set(`${marketId}:${hex(evidenceContentHash({ market: marketId.toString(), ...c }))}`, c);
  }

  async content(marketId: string, hash: string): Promise<ApiContent | null> {
    this.contentCalls++;
    return this.contents.get(`${marketId}:${hash}`) ?? null;
  }

  /** Set to fail GET /internal/receipts/:hash. */
  failJudgeReceipt = false;
  async judgeReceipt(hash: string): Promise<Record<string, unknown> | null> {
    if (this.failJudgeReceipt) throw new Error('API down');
    const r = this.receipts.find((x) => x.hash === hash && x.kind === 'evidence');
    return r ? (JSON.parse(r.body) as Record<string, unknown>) : null;
  }

  async postReceipt(r: ReceiptPost): Promise<void> {
    if (this.failReceipts) throw new Error('API down');
    this.events.push(`receipt:${r.kind}`);
    this.receipts.push(r);
    this.onReceipt?.(r);
  }

  async evidence(marketId: string): Promise<ApiEvidenceView> {
    return this.views.get(marketId) ?? { pot: null, items: [] };
  }

  async metadata(hash: string): Promise<MarketMetadata | null> {
    return this.metadata_.get(hash) ?? null;
  }

  /** The API's listed markets (ids); `failListed` makes the call fail. */
  listed: string[] = [];
  failListed = false;
  async listedMarkets(): Promise<string[]> {
    if (this.failListed) throw new Error('API down');
    return this.listed;
  }
}

/** The fake AI: answers from functions, records every input. */
export class FakeAi implements EvidenceAi {
  readonly judgeInputs: JudgeInput[] = [];
  readonly voteInputs: VoteInput[] = [];
  judgeAnswer: (input: JudgeInput) => JudgeDecision | JudgeUnread | Promise<JudgeDecision | JudgeUnread> = (input) => judgeDecision(input);
  voteAnswer: (input: VoteInput) => VoteDecision | Promise<VoteDecision> = () => voteDecision();

  constructor(readonly events: string[]) {}

  async judge(input: JudgeInput): Promise<JudgeDecision | JudgeUnread> {
    this.events.push('ai:judge');
    this.judgeInputs.push(input);
    return this.judgeAnswer(input);
  }

  async voteDecision(input: VoteInput): Promise<VoteDecision> {
    this.events.push('ai:vote');
    this.voteInputs.push(input);
    return this.voteAnswer(input);
  }
}

/** A "new" verdict moving 60/40 → 75/25, or "unverifiable" without content; it lists the item's files as read. */
export function judgeDecision(input: JudgeInput, over: Partial<JudgeDecision> = {}): JudgeDecision {
  const pRefresh = [6000, 4000];
  return {
    model: 'claude-opus-5-5', pRefresh, pAfter: input.item ? [7500, 2500] : pRefresh, verdict: input.item ? 1 : 3, duplicateOf: null,
    refresh: { reasoning: 'refresh' }, item: input.item ? { reasoning: 'item' } : null, promptSha256: ['aa'.repeat(32)],
    sources: input.item?.links.map((url) => ({ url, sha256: 'bb'.repeat(32), fetchedAt: '2026-12-03T00:00:00.000Z' })) ?? [],
    files: input.item?.files?.map(({ name, type, sha256 }) => ({ name, type, sha256, read: true })) ?? [], ...over,
  };
}

export function voteDecision(over: Partial<VoteDecision> = {}): VoteDecision {
  return {
    model: 'claude-opus-5-5', outcome: 1, confidence: 0.95, reasoning: 'The source states it.', promptSha256: ['cc'.repeat(32)],
    sources: [{ url: 'https://example.org/source', sha256: 'dd'.repeat(32), fetchedAt: '2026-12-03T00:00:00.000Z' }], ...over,
  };
}

export const META_HASH = new Uint8Array(32).fill(9);
export const METADATA: MarketMetadata = {
  question: 'Will the ECB cut its deposit rate at the 2026-12-17 meeting?',
  outcomeLabels: ['Yes', 'No'],
  description: 'Resolves Yes if the ECB announces a deposit rate cut on 2026-12-17.',
  resolutionSource: 'https://www.ecb.europa.eu/press/pr/html/index.en.html',
};

export const content = (i: number): Content => ({
  note: `Item ${i}: a dated fact.`,
  links: [`https://example.org/${i}`],
  salt: (i + 1).toString(16).padStart(2, '0').repeat(32),
});
