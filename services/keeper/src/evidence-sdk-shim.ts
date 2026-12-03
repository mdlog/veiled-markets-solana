// SHIM, to be removed at merge: the reviewer swaps this file for the `@veiled/sdk` import (packages/sdk/src/venue/
// evidence.ts, Task 1 and 4 of docs/solana/EVIDENCE-PLAN.md), re-exported from ./sdk.ts. Until then it holds minimal
// versions of the planned SDK functions this service uses, with the planned names: evidencePotAddress,
// evidenceItemAddress, decodeEvidencePot, decodeEvidenceItem, evidenceContentHash, judgeEvidenceIx (args as Task 2:
// `judge_evidence(index u32, p_refresh [u16; 4], p_after [u16; 4], verdict u8, receipt_hash [u8; 32])`).
// Layouts follow EVIDENCE-DESIGN.md §4.2 field by field after the 8-byte Anchor discriminator (Borsh, little-endian),
// seeds `["evidence_pot", market_id u64 LE]` and `["evidence_item", item_id u64 LE]` of the venue program.
// ASSUMED, check against the IDL at merge: judge_evidence's accounts are [judge (signer), market, pot (writable),
// item (writable)]; the discriminators are sha256("account:<Name>")[..8] and sha256("global:<name>")[..8].
import { createHash } from 'node:crypto';
import { PublicKey, TransactionInstruction } from '@solana/web3.js';

/** The deployed venue program (the SDK's VENUE_PROGRAM_ID). */
const VENUE = new PublicKey('8SBHdDfBtEo9BniaiM7oi5gJFdVK2W5rZxYBjnknqNos');
const sha256 = (b: Uint8Array | string): Uint8Array => new Uint8Array(createHash('sha256').update(b).digest());
const u64le = (v: bigint): Buffer => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(v);
  return b;
};
const disc = (name: string) => sha256(`account:${name}`).slice(0, 8);

export interface EvidencePot {
  marketId: bigint;
  bump: number;
  n: number;
  judge: PublicKey;
  funder: PublicKey;
  stake: bigint;
  subsidy: bigint;
  balance: bigint;
  cutoff: bigint;
  items: number;
  judged: number;
  forecast: number[];
  pos: bigint[];
  neg: bigint[];
  claimed: number;
  closed: boolean;
}

export interface EvidenceItem {
  itemId: bigint;
  marketId: bigint;
  index: number;
  contentHash: Uint8Array;
  committedSlot: bigint;
  committedAt: bigint;
  stake: bigint;
  verdict: number;
  judged: boolean;
  delta: bigint[];
  pRefresh: number[];
  pAfter: number[];
  receiptHash: Uint8Array;
  claimed: boolean;
}

export function evidencePotAddress(marketId: bigint): PublicKey {
  return PublicKey.findProgramAddressSync([Buffer.from('evidence_pot'), u64le(marketId)], VENUE)[0];
}

export function evidenceItemAddress(itemId: bigint): PublicKey {
  return PublicKey.findProgramAddressSync([Buffer.from('evidence_item'), u64le(itemId)], VENUE)[0];
}

class Reader {
  at = 8;
  constructor(private readonly b: Buffer) {}
  u8 = () => this.b.readUInt8(this.take(1));
  bool = () => this.u8() !== 0;
  u16 = () => this.b.readUInt16LE(this.take(2));
  u32 = () => this.b.readUInt32LE(this.take(4));
  u64 = () => this.b.readBigUInt64LE(this.take(8));
  i64 = () => this.b.readBigInt64LE(this.take(8));
  key = () => new PublicKey(this.bytes(32));
  bytes = (n: number) => new Uint8Array(this.b.subarray(this.take(n), this.at));
  private take(n: number) {
    if (this.at + n > this.b.length) throw new RangeError('account data is too short');
    const at = this.at;
    this.at += n;
    return at;
  }
}

function reader(data: Uint8Array, name: string): Reader {
  const b = Buffer.from(data);
  if (b.length < 8 || !b.subarray(0, 8).equals(Buffer.from(disc(name)))) throw new Error(`not an ${name} account`);
  return new Reader(b);
}

const four = <T>(f: () => T): T[] => [f(), f(), f(), f()];

export function decodeEvidencePot(data: Uint8Array): EvidencePot {
  const r = reader(data, 'EvidencePot');
  return {
    marketId: r.u64(), bump: r.u8(), n: r.u8(), judge: r.key(), funder: r.key(), stake: r.u64(), subsidy: r.u64(), balance: r.u64(),
    cutoff: r.i64(), items: r.u32(), judged: r.u32(), forecast: four(r.u16), pos: four(r.u64), neg: four(r.u64), claimed: r.u32(),
    closed: r.bool(),
  };
}

export function decodeEvidenceItem(data: Uint8Array): EvidenceItem {
  const r = reader(data, 'EvidenceItem');
  return {
    itemId: r.u64(), marketId: r.u64(), index: r.u32(), contentHash: r.bytes(32), committedSlot: r.u64(), committedAt: r.i64(),
    stake: r.u64(), verdict: r.u8(), judged: r.bool(), delta: four(r.i64), pRefresh: four(r.u16), pAfter: four(r.u16),
    receiptHash: r.bytes(32), claimed: r.bool(),
  };
}

/** sha256 of the UTF-8 JSON `{"v":1,"market":…,"note":…,"links":[…],"salt":…}`, keys in that order (design §5). */
export function evidenceContentHash(c: { market: string; note: string; links: string[]; salt: string }): Uint8Array {
  return sha256(JSON.stringify({ v: 1, market: c.market, note: c.note, links: c.links, salt: c.salt }));
}

/** Anchor discriminators of the evidence accounts (for getProgramAccounts filters). */
export const EVIDENCE_POT_DISCRIMINATOR = disc('EvidencePot');
export const EVIDENCE_ITEM_DISCRIMINATOR = disc('EvidenceItem');
/** EvidenceItem: market_id at byte 16 (after the discriminator and item_id). */
export const EVIDENCE_ITEM_MARKET_OFFSET = 16;

const quad = (p: readonly number[]): Buffer => {
  if (p.length < 1 || p.length > 4 || !p.every((x) => Number.isInteger(x) && x >= 0 && x <= 10_000)) throw new RangeError('a forecast is 1–4 bps values');
  const b = Buffer.alloc(8);
  p.forEach((x, i) => b.writeUInt16LE(x, 2 * i));
  return b;
};

/** `judge_evidence(index, p_refresh, p_after, verdict, receipt_hash)`, signed by the pot's judge. */
export function judgeEvidenceIx(p: {
  judge: PublicKey;
  /** The venue market id. */
  market: bigint;
  /** The EvidenceItem account at `index`. */
  item: PublicKey;
  index: number;
  pRefresh: readonly number[];
  pAfter: readonly number[];
  verdict: number;
  receiptHash: Uint8Array;
  programId?: PublicKey;
}): TransactionInstruction {
  const programId = p.programId ?? VENUE;
  if (p.receiptHash.length !== 32) throw new RangeError('receiptHash must be 32 bytes');
  const index = Buffer.alloc(4);
  index.writeUInt32LE(p.index);
  const data = Buffer.concat([Buffer.from(sha256('global:judge_evidence').slice(0, 8)), index, quad(p.pRefresh), quad(p.pAfter), Buffer.from([p.verdict]), Buffer.from(p.receiptHash)]);
  const market = PublicKey.findProgramAddressSync([Buffer.from('market'), u64le(p.market)], programId)[0];
  const pot = PublicKey.findProgramAddressSync([Buffer.from('evidence_pot'), u64le(p.market)], programId)[0];
  return new TransactionInstruction({
    programId,
    keys: [
      { pubkey: p.judge, isSigner: true, isWritable: false },
      { pubkey: market, isSigner: false, isWritable: false },
      { pubkey: pot, isSigner: false, isWritable: true },
      { pubkey: p.item, isSigner: false, isWritable: true },
    ],
    data,
  });
}
