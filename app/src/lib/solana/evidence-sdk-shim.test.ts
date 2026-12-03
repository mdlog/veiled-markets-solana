// The evidence SDK stand-in (evidence-sdk-shim.ts) against the values EVIDENCE-PLAN.md Task 1 pins for the SDK and the
// program. The reviewer deletes this file with the shim once packages/sdk/src/venue/evidence.ts is merged (the SDK has
// the same vectors in packages/sdk/test/venue-evidence.test.ts).
import { describe, expect, it } from 'vitest';
import { sha256 } from '@noble/hashes/sha256';
import { venueIds } from './venue-sdk';
import {
  ACTION,
  KIND,
  SCORE_ONE,
  evidenceContentHash,
  evidenceDeltas,
  evidenceItemAddress,
  evidenceItemId,
  evidencePayout,
  evidencePotAddress,
  evidenceScore,
} from './evidence-sdk-shim';

describe('kind and actions', () => {
  it('numbers the evidence note and its two private actions as the pool does', () => {
    expect(KIND.EVIDENCE).toBe(7);
    expect(ACTION.EVIDENCE_COMMIT).toBe(16);
    expect(ACTION.EVIDENCE_CLAIM).toBe(17);
    // The SDK's own numbers are kept.
    expect(KIND.PARLAY).toBe(5);
    expect(ACTION.PARLAY_CLAIM).toBe(15);
    expect(SCORE_ONE).toBe(100_000_000n);
  });
});

describe('the quadratic score (design §3.2)', () => {
  it('scores a binary and a three-outcome forecast', () => {
    expect(evidenceScore([7000, 3000], 1)).toBe(91_000_000n);
    expect(evidenceScore([7000, 3000], 2)).toBe(51_000_000n);
    expect(evidenceScore([5000, 3000, 2000], 1)).toBe(81_000_000n);
    expect(evidenceScore([5000, 3000, 2000], 3)).toBe(51_000_000n);
  });

  it('gives each outcome the change in score a move makes; a move and its reverse cancel', () => {
    const there = evidenceDeltas([5000, 5000], [7000, 3000]);
    expect(there).toEqual([16_000_000n, -24_000_000n]);
    const back = evidenceDeltas([7000, 3000], [5000, 5000]);
    expect(there.map((d, i) => d + (back[i] ?? 0n))).toEqual([0n, 0n]);
  });
});

describe('the payout (design §3.3)', () => {
  it('pays a gain from the subsidy and takes a loss from the stake', () => {
    expect(evidencePayout(5_000_000n, 16_000_000n, 50_000_000n, 16_000_000n, 0n)).toBe(5_800_000n);
    expect(evidencePayout(5_000_000n, -24_000_000n, 50_000_000n, 16_000_000n, 0n)).toBe(3_800_000n);
  });

  it('scales gains down when the subsidy cannot pay them all (r = 0.4), and forfeits never fund gains', () => {
    expect(evidencePayout(5_000_000n, 50_000_000n, 1_000_000n, 50_000_000n, 0n)).toBe(6_000_000n);
    expect(evidencePayout(5_000_000n, 50_000_000n, 1_000_000n, 50_000_000n, 900_000_000n)).toBe(6_000_000n);
  });

  it('pays nothing for a full loss and the stake back for no move', () => {
    expect(evidencePayout(5_000_000n, -100_000_000n, 50_000_000n, 0n, 0n)).toBe(0n);
    expect(evidencePayout(5_000_000n, 0n, 50_000_000n, 16_000_000n, 0n)).toBe(5_000_000n);
  });
});

describe('ids and addresses', () => {
  it('derives the item id from the market id and the first nullifier', () => {
    const nf1 = Uint8Array.from({ length: 32 }, (_, i) => i);
    expect(evidenceItemId(6900538206191021275n, nf1)).toBe(4698460035404779765n);
  });

  it('derives the pot and item PDAs of the venue program', () => {
    const pot = evidencePotAddress(42n);
    expect(pot.toBase58()).toMatch(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
    expect(pot.equals(evidencePotAddress(42n))).toBe(true);
    expect(pot.equals(evidencePotAddress(43n))).toBe(false);
    expect(evidenceItemAddress(42n).equals(pot)).toBe(false);
    // Not the Market PDA of the same id: a different seed.
    expect(pot.equals(venueIds.marketPda(42n))).toBe(false);
  });
});

describe('the content hash (design §5)', () => {
  const content = { market: '6900538206191021275', note: 'Visa reports Solana at 41% of adjusted volume for 1–20 Dec.', links: ['https://visaonchainanalytics.com/'], salt: 'ab'.repeat(32) };

  it('is sha256 of the JSON with the keys in the order v, market, note, links, salt', () => {
    const json = `{"v":1,"market":"6900538206191021275","note":"Visa reports Solana at 41% of adjusted volume for 1–20 Dec.","links":["https://visaonchainanalytics.com/"],"salt":"${'ab'.repeat(32)}"}`;
    expect(evidenceContentHash(content)).toEqual(sha256(new TextEncoder().encode(json)));
  });

  it('is stable for a fixed input and changes with any field', () => {
    const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
    expect(hex(evidenceContentHash(content))).toBe(hex(evidenceContentHash({ ...content })));
    expect(hex(evidenceContentHash(content))).toMatch(/^[0-9a-f]{64}$/);
    expect(hex(evidenceContentHash({ ...content, salt: 'cd'.repeat(32) }))).not.toBe(hex(evidenceContentHash(content)));
    expect(hex(evidenceContentHash({ ...content, links: [] }))).not.toBe(hex(evidenceContentHash(content)));
  });
});

// ------------------------------------------------------------------ planning actions 16 and 17

import { IncrementalTree } from '@veiled/sdk/tree';
import { commitment, deriveKeys, nullifier, origin, ownerBlindFor } from '@veiled/sdk/notes';
import { bigIntToBytes, randomField } from '@veiled/sdk/bytes';
import { USDC_ASSET } from '@veiled/sdk/constants';
import type { OwnedNote } from '@veiled/sdk/wallet';
import { planTransact, proveAndSubmit, type EvidencePlan } from './evidence-sdk-shim';

const WALLET = '7i4wuhmGJJDh6Ew2tvMAv9JhxrzRws4sfLsqTjngeWnS';
const KEYS = { ...deriveKeys(new Uint8Array(64).fill(7)), origin: origin(WALLET) };
const PROGRAM = 'DUq696n6cmdxBbsggBAz83792mAwGZ3RAdEY7bj9Ss4i';
const FEE_ACCOUNT = 'CpNd5VxBvNnvbmF4wGQiZgN2uyc9m2TNCiLPM6jLgw85';
const MARKET_ID = 6900538206191021275n;

/** A note of this wallet at leaf `index`, and the tree holding it. */
function noteOf(kind: number, asset: bigint, amount: bigint, index = 0): OwnedNote {
  const blinding = randomField();
  const c = commitment({ kind, asset, sub: 0, amount, ownerBlind: ownerBlindFor(KEYS.pk, blinding, KEYS.origin) });
  return { tree: 0, index, commitment: c, kind, asset, sub: 0, amount, blinding, nullifier: nullifier(KEYS.sk, c), status: 'unspent', minted: false };
}
/** The tree of these notes, in leaf order (leaves come in pairs: an odd count gets an empty right leaf). */
const treeOf = (...notes: OwnedNote[]) => {
  const leaves = notes.map((n) => n.commitment);
  return IncrementalTree.fromLeaves(leaves.length % 2 ? [...leaves, 0n] : leaves, { id: 0 });
};
const base = { keys: KEYS, recipient: null, programId: PROGRAM, cluster: 1, feeRecipient: FEE_ACCOUNT, maxFee: 1_000_000n, minOutput: 0n };

describe('planTransact plans EVIDENCE_COMMIT (16)', () => {
  const note = noteOf(KIND.USDC, USDC_ASSET, 20_000_000n);
  const hash = Uint8Array.from({ length: 32 }, (_, i) => 200 - i);
  const plan = planTransact({
    ...base, tree: treeOf(note), notes: [note], action: ACTION.EVIDENCE_COMMIT, side: 0, market: null, marketId: null,
    outAmount: 5_050_000n, fee: 50_000n, evidence: { marketId: MARKET_ID, contentHash: hash },
  });
  const itemId = evidenceItemId(MARKET_ID, bigIntToBytes(note.nullifier as bigint, 32));

  it('derives the item from the market and the first note, and makes it the venue account', () => {
    expect(plan.evidence?.itemId).toBe(itemId);
    expect(plan.evidence?.item.equals(evidenceItemAddress(itemId))).toBe(true);
    expect(new PublicKeyOf(plan.ext.market).equals(evidenceItemAddress(itemId))).toBe(true);
  });

  it('binds the content hash through the recipient and passes the pot and the market as extra accounts', () => {
    expect(plan.args.recipient).toEqual(hash);
    expect(plan.evidence?.remaining.map((k) => k.toBase58())).toEqual([evidencePotAddress(MARKET_ID).toBase58(), venueIds.marketPda(MARKET_ID).toBase58()]);
  });

  it('spends USDC (stake plus fee) and mints the kind-7 note of the item', () => {
    expect(plan.args.action).toBe(16);
    expect(plan.args.outAmount).toBe(5_050_000n);
    expect(plan.change).toMatchObject({ kind: KIND.USDC, amount: 14_950_000n });
    expect(plan.mint).toMatchObject({ kind: KIND.EVIDENCE, asset: itemId, sub: 0 });
    expect(plan.built.inputs.kind).toBe(BigInt(KIND.USDC));
  });

  it('refuses a commit without the market and the hash, and the field on another action', () => {
    expect(() => planTransact({ ...base, tree: treeOf(note), notes: [note], action: ACTION.EVIDENCE_COMMIT, side: 0, market: null, marketId: null, outAmount: 5_050_000n, fee: 50_000n })).toThrow(/evidence/);
    expect(() => planTransact({ ...base, tree: treeOf(note), notes: [note], action: ACTION.EVIDENCE_COMMIT, side: 0, market: null, marketId: null, outAmount: 5_050_000n, fee: 50_000n, evidence: { marketId: MARKET_ID, contentHash: new Uint8Array(32) } })).toThrow(/hash/);
  });

  it('returns the pot with the item, and checks the stake when the request names it', () => {
    expect(plan.evidence?.pot.equals(evidencePotAddress(MARKET_ID))).toBe(true);
    expect(plan.evidence?.marketId).toBe(MARKET_ID);
    const req = { ...base, tree: treeOf(note), notes: [note], action: ACTION.EVIDENCE_COMMIT, side: 0, market: null, marketId: null, outAmount: 5_050_000n, fee: 50_000n };
    expect(() => planTransact({ ...req, evidence: { marketId: MARKET_ID, contentHash: hash, stake: 5_000_000n } })).not.toThrow();
    expect(() => planTransact({ ...req, evidence: { marketId: MARKET_ID, contentHash: hash, stake: 4_000_000n } })).toThrow(/stake/);
  });
});

describe('planTransact plans EVIDENCE_CLAIM (17)', () => {
  const itemId = 4698460035404779765n;
  const note = noteOf(KIND.EVIDENCE, itemId, 5_000_000n);
  const req = { ...base, tree: treeOf(note), notes: [note], action: ACTION.EVIDENCE_CLAIM, side: 0, market: evidenceItemAddress(itemId).toBase58(), marketId: itemId, outAmount: 5_000_000n, fee: 50_000n, evidence: { marketId: MARKET_ID } };

  it('spends the whole evidence note for USDC, with the item as the venue account', () => {
    const plan = planTransact(req);
    expect(plan.built.inputs.kind).toBe(BigInt(KIND.EVIDENCE));
    expect(plan.built.inputs.asset).toBe(itemId);
    expect(plan.mint).toMatchObject({ kind: KIND.USDC });
    expect(plan.change.amount).toBe(0n);
    expect(plan.evidence?.remaining.map((k) => k.toBase58())).toEqual([evidencePotAddress(MARKET_ID).toBase58(), venueIds.marketPda(MARKET_ID).toBase58()]);
  });

  it('refuses a partial claim and another item’s account', () => {
    expect(() => planTransact({ ...req, outAmount: 4_000_000n })).toThrow(/whole/);
    expect(() => planTransact({ ...req, market: evidenceItemAddress(itemId + 1n).toBase58() })).toThrow(/item/);
  });
});

describe('the other actions are the SDK’s', () => {
  it('plans a venue buy exactly as the SDK does', () => {
    const note = noteOf(KIND.USDC, USDC_ASSET, 20_000_000n);
    const plan = planTransact({ ...base, tree: treeOf(note), notes: [note], action: ACTION.MKT_BUY, side: 1, market: venueIds.marketPda(MARKET_ID).toBase58(), marketId: MARKET_ID, outAmount: 5_000_000n, fee: 50_000n, minOutput: 1n });
    expect(plan.mint).toMatchObject({ kind: KIND.VENUE_SHARES, asset: MARKET_ID, sub: 1 });
    expect(plan.evidence).toBeUndefined();
  });
});

describe('proveAndSubmit takes an evidence plan', () => {
  it('proves, submits, and re-plans against the newer tree when the root is unknown', async () => {
    const note = noteOf(KIND.USDC, USDC_ASSET, 20_000_000n);
    const tree = treeOf(note);
    const plan = planTransact({ ...base, tree, notes: [note], action: ACTION.EVIDENCE_COMMIT, side: 0, market: null, marketId: null, outAmount: 5_050_000n, fee: 50_000n, evidence: { marketId: MARKET_ID, contentHash: Uint8Array.from({ length: 32 }, () => 9) } });
    const newer = treeOf(note, noteOf(KIND.USDC, USDC_ASSET, 1n, 1));
    const roots: bigint[] = [];
    let calls = 0;
    const r = await proveAndSubmit(plan, {
      prove: async (inputs) => {
        roots.push(inputs.root);
        return { proof128: new Uint8Array(128) };
      },
      submit: async (args, current: EvidencePlan) => {
        calls++;
        if (calls === 1) throw new Error('UnknownRoot');
        return { args, item: current.evidence?.itemId };
      },
      latestTree: async () => newer,
      isUnknownRoot: (e) => /UnknownRoot/.test(String(e)),
      retryDelayMs: 0,
    });
    expect(roots).toEqual([tree.root(), newer.root()]);
    expect(r.attempts).toBe(2);
    expect(r.result.item).toBe(plan.evidence?.itemId);
    expect(r.result.args.proof).toHaveLength(128);
  });
});

class PublicKeyOf {
  constructor(private readonly k: unknown) {}
  equals(other: { toBase58(): string }) {
    const k = this.k as { toBase58?: () => string } | string;
    return (typeof k === 'string' ? k : k.toBase58?.()) === other.toBase58();
  }
}
