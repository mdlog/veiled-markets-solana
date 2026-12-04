// Evidence pots for the API tests: EvidencePot and EvidenceItem accounts written in the program's layout (EVIDENCE-
// DESIGN.md §4.2, the item's bump last: what the SDK's decoders read), venue transactions carrying open_evidence_pot / refresh_forecast /
// judge_evidence (instruction data as Task 2 lays out the arguments), and a fake RPC serving them with
// getSignaturesForAddress (newest first, `until` honoured) and getTransaction. No network.
import { createHash } from 'node:crypto';
import bs58 from 'bs58';
import { Keypair, PublicKey, TransactionInstruction, TransactionMessage, type VersionedTransactionResponse } from '@solana/web3.js';
import { evidenceItemAddress, evidencePotAddress } from '../../src/sdk.js';
import { DEFAULT_VENUE_PROGRAM_ID } from '../../src/config.js';

export const VENUE = new PublicKey(DEFAULT_VENUE_PROGRAM_ID);
const sha = (s: string | Uint8Array) => createHash('sha256').update(s).digest();
const disc = (kind: 'account' | 'global', name: string) => sha(`${kind}:${name}`).subarray(0, 8);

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
export function potFields(over: Partial<PotFields> = {}): PotFields {
  return {
    marketId: 424_242n, n: 2, judge: Keypair.generate().publicKey, funder: Keypair.generate().publicKey, stake: 5_000_000n, subsidy: 50_000_000n,
    balance: 50_000_000n, cutoff: 1_900_000_000, items: 0, judged: 0, forecast: [5000, 5000], pos: [], neg: [], claimed: 0, closed: false, ...over,
  };
}
export function encodePot(f: PotFields): Buffer {
  const w = new W().bytes(disc('account', 'EvidencePot')).u64(f.marketId).u8(255).u8(f.n).bytes(f.judge.toBytes()).bytes(f.funder.toBytes())
    .u64(f.stake).u64(f.subsidy).u64(f.balance).i64(BigInt(f.cutoff)).u32(f.items).u32(f.judged);
  quad(f.forecast).forEach((x) => w.u16(x));
  quadBig(f.pos).forEach((x) => w.u64(x));
  quadBig(f.neg).forEach((x) => w.u64(x));
  return w.u32(f.claimed).bool(f.closed).done();
}

export interface ItemFields {
  itemId: bigint; marketId: bigint; index: number; contentHash: Uint8Array; committedSlot: number; committedAt: number; stake: bigint;
  verdict: number; judged: boolean; delta: bigint[]; pRefresh: number[]; pAfter: number[]; receiptHash: Uint8Array; claimed: boolean;
  /** The advance taken (design §3.5). */
  prepaid: bigint;
  /** Written as committed before `prepaid` existed (168 bytes, no prepaid). */
  legacy?: boolean;
}
export function itemFields(over: Partial<ItemFields> = {}): ItemFields {
  return {
    itemId: 77n, marketId: 424_242n, index: 0, contentHash: new Uint8Array(32).fill(1), committedSlot: 500, committedAt: 1_850_000_000,
    stake: 5_000_000n, verdict: 0, judged: false, delta: [], pRefresh: [], pAfter: [], receiptHash: new Uint8Array(32), claimed: false, prepaid: 0n,
    ...over,
  };
}
export function encodeItem(f: ItemFields): Buffer {
  const w = new W().bytes(disc('account', 'EvidenceItem')).u64(f.itemId).u64(f.marketId).u32(f.index).bytes(f.contentHash)
    .u64(BigInt(f.committedSlot)).i64(BigInt(f.committedAt)).u64(f.stake).u8(f.verdict).bool(f.judged);
  quadBig(f.delta).forEach((x) => w.i64(x));
  quad(f.pRefresh).forEach((x) => w.u16(x));
  quad(f.pAfter).forEach((x) => w.u16(x));
  // Then the bump, and `prepaid` last (176 bytes in all; a legacy item ends at the bump, 168 bytes).
  w.bytes(f.receiptHash).bool(f.claimed).u8(254);
  return f.legacy ? w.done() : w.u64(f.prepaid).done();
}

/** Venue instruction data: sha256("global:<name>")[..8] ‖ Borsh args (Task 2 signatures). */
export const ixData = {
  open: (stake: bigint, subsidy: bigint, cutoff: number, judge: PublicKey, p0: number[]) => {
    const w = new W().bytes(disc('global', 'open_evidence_pot')).u64(stake).u64(subsidy).i64(BigInt(cutoff)).bytes(judge.toBytes());
    quad(p0).forEach((x) => w.u16(x));
    return w.done();
  },
  refresh: (p: number[], receipt: Uint8Array) => {
    const w = new W().bytes(disc('global', 'refresh_forecast'));
    quad(p).forEach((x) => w.u16(x));
    return w.bytes(receipt).done();
  },
  judge: (index: number, pRefresh: number[], pAfter: number[], verdict: number, receipt: Uint8Array) => {
    const w = new W().bytes(disc('global', 'judge_evidence')).u32(index);
    quad(pRefresh).forEach((x) => w.u16(x));
    quad(pAfter).forEach((x) => w.u16(x));
    return w.u8(verdict).bytes(receipt).done();
  },
};

interface StoredTx { signature: string; slot: number; blockTime: number | null; err: unknown; keys: PublicKey[]; data: Buffer | null }

/** The fake cluster: accounts, and transactions by the addresses they touch. */
export class EvidenceChain {
  readonly accounts = new Map<string, { owner: PublicKey; data: Buffer }>();
  readonly txs: StoredTx[] = [];
  calls = { signatures: 0, transactions: 0 };
  slot = 1_000;

  setPot(f: PotFields): PublicKey {
    const a = evidencePotAddress(f.marketId);
    this.accounts.set(a.toBase58(), { owner: VENUE, data: encodePot(f) });
    return a;
  }
  setItem(f: ItemFields): PublicKey {
    const a = evidenceItemAddress(f.itemId);
    this.accounts.set(a.toBase58(), { owner: VENUE, data: encodeItem(f) });
    return a;
  }

  /** A transaction touching `keys`; `data` (when set) is one top-level venue instruction over those keys. */
  addTx(t: { slot: number; blockTime: number | null; keys: PublicKey[]; data?: Buffer; err?: unknown }): string {
    const signature = bs58.encode(sha(`tx${this.txs.length}`).subarray(0, 32)) + bs58.encode(sha(`sig${this.txs.length}`).subarray(0, 32));
    this.txs.push({ signature, slot: t.slot, blockTime: t.blockTime, err: t.err ?? null, keys: t.keys, data: t.data ?? null });
    return signature;
  }

  readonly rpc = {
    getMultipleAccountsInfoAndContext: async (keys: PublicKey[]) => ({
      context: { slot: this.slot },
      value: keys.map((k) => {
        const a = this.accounts.get(k.toBase58());
        return a ? { owner: a.owner, data: a.data, lamports: 1, executable: false } : null;
      }),
    }),
    getProgramAccounts: async (owner: PublicKey, cfg?: { filters?: { memcmp: { offset: number; bytes: string } }[] }) => {
      const filters = (cfg?.filters ?? []).map((f) => ({ offset: f.memcmp.offset, bytes: Buffer.from(bs58.decode(f.memcmp.bytes)) }));
      return [...this.accounts.entries()]
        .filter(([, a]) => a.owner.equals(owner) && filters.every((f) => a.data.subarray(f.offset, f.offset + f.bytes.length).equals(f.bytes)))
        .map(([k, a]) => ({ pubkey: new PublicKey(k), account: { owner: a.owner, data: a.data, lamports: 1, executable: false } }));
    },
    getSignaturesForAddress: async (address: PublicKey, opts?: { until?: string; before?: string; limit?: number }) => {
      this.calls.signatures++;
      const mine = this.txs.filter((t) => t.keys.some((k) => k.equals(address))).sort((a, b) => b.slot - a.slot);
      const out = [];
      for (const t of mine) {
        if (opts?.until && t.signature === opts.until) break;
        out.push({ signature: t.signature, slot: t.slot, blockTime: t.blockTime, err: t.err, memo: null, confirmationStatus: 'confirmed' as const });
      }
      return out.slice(0, opts?.limit ?? 1000);
    },
    getTransaction: async (signature: string): Promise<VersionedTransactionResponse | null> => {
      this.calls.transactions++;
      const t = this.txs.find((x) => x.signature === signature);
      if (!t) return null;
      const payer = Keypair.generate().publicKey;
      const ixs = t.data
        ? [new TransactionInstruction({ programId: VENUE, keys: t.keys.map((pubkey) => ({ pubkey, isSigner: false, isWritable: true })), data: t.data })]
        : [new TransactionInstruction({ programId: Keypair.generate().publicKey, keys: t.keys.map((pubkey) => ({ pubkey, isSigner: false, isWritable: true })), data: Buffer.alloc(0) })];
      const message = new TransactionMessage({ payerKey: payer, recentBlockhash: bs58.encode(sha('bh')), instructions: ixs }).compileToV0Message();
      return {
        slot: t.slot,
        blockTime: t.blockTime,
        version: 0,
        transaction: { message, signatures: [signature] },
        meta: { err: t.err, fee: 5000, preBalances: [], postBalances: [], innerInstructions: [], loadedAddresses: { writable: [], readonly: [] }, logMessages: [] },
      } as unknown as VersionedTransactionResponse;
    },
  };
}
