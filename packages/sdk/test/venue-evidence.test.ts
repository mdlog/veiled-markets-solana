// Evidence pots (docs/solana/EVIDENCE-DESIGN.md §3, §4.2): the scoring and payout twin of veiled_venue
// `src/evidence/math.rs` (the same vectors as its unit tests), the item id, and the content hash. The id and hash
// vectors were recomputed outside this codebase (Python hashlib / json) from the rules in the design.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { BN, BorshCoder, type Idl } from '@anchor-lang/core';
import { PublicKey, type TransactionInstruction } from '@solana/web3.js';
import { describe, expect, it } from 'vitest';
import { bigIntToBytes, bytesToHex, hexToBytes, u64ToLeBytes } from '../src/bytes.js';
import { ACTION, KIND, VENUE_PROGRAM_ID } from '../src/constants.js';
import { encodeExt } from '../src/ext.js';
import { commitment, nullifier, ownerBlindFor } from '../src/notes.js';
import { transact, transactAccounts, transactRemainingAccounts, type TransactParams } from '../src/program/instructions.js';
import { VENUE_IDL } from '../src/program/venue-idl.js';
import { IncrementalTree } from '../src/tree.js';
import {
  EVIDENCE_ADVANCE_BPS, EVIDENCE_ITEM_BYTES, EVIDENCE_ITEM_LEGACY_BYTES, EVIDENCE_POT_BYTES, EVIDENCE_SCORE_ONE, VERDICT, decodeEvidenceItem,
  decodeEvidencePot, evidenceAccountDiscriminator, evidenceAdvance, evidenceAdvanceDue, evidenceClaimPayout, evidenceContentHash,
  evidenceDeltas, evidenceGainsOwed, evidenceItemAddress, evidenceItemId, evidenceItemPayout, evidencePayout, evidencePotAddress,
  evidenceScore, isValidForecast,
} from '../src/venue/evidence.js';
import { marketPda, vaultPda, venueConfigPda } from '../src/venue/ids.js';
import { evidence } from '../src/venue/index.js';
import { closeEvidencePotIx, judgeEvidenceIx, openEvidencePotIx, refreshForecastIx } from '../src/venue/instructions.js';
import { type OwnedNote, type TransactArgs, planTransact, scanNotes } from '../src/wallet.js';
import { FIXTURE_NOW, chainLeaves, common, fx, keysFor, spentNullifiers } from './helpers.js';

const S = 5_000_000n;

describe('evidence score and deltas (math.rs)', () => {
  it('score is the rescaled Brier score, times 1e8', () => {
    expect(evidenceScore([7000, 3000], 1)).toBe(91_000_000n);
    expect(evidenceScore([7000, 3000], 2)).toBe(51_000_000n);
    expect(evidenceScore([5000, 3000, 2000], 1)).toBe(81_000_000n);
    expect(evidenceScore([5000, 3000, 2000], 3)).toBe(51_000_000n);
    expect(evidenceScore([10000, 0], 1)).toBe(EVIDENCE_SCORE_ONE);
    expect(evidenceScore([10000, 0], 2)).toBe(0n);
    // Trailing zero slots (a decoded [u16; 4]) score the same.
    expect(evidenceScore([7000, 3000, 0, 0], 1)).toBe(91_000_000n);
  });

  it('a move and its reverse give deltas that cancel', () => {
    const d = evidenceDeltas([5000, 5000], [7000, 3000]);
    expect(d).toEqual([16_000_000n, -24_000_000n]);
    const back = evidenceDeltas([7000, 3000], [5000, 5000]);
    expect(d.map((x, i) => x + back[i]!)).toEqual([0n, 0n]);
    // With the on-chain [u16; 4] layout, pass n: the slots past n are 0 as the program stores them.
    expect(evidenceDeltas([5000, 5000, 0, 0], [7000, 3000, 0, 0], 2)).toEqual([16_000_000n, -24_000_000n]);
  });

  it('validates a forecast as the program does', () => {
    expect(isValidForecast([5000, 5000, 0, 0], 2)).toBe(true);
    expect(isValidForecast([2500, 2500, 2500, 2500], 4)).toBe(true);
    expect(isValidForecast([5000, 4999], 2)).toBe(false);
    expect(isValidForecast([5000, 4999, 1, 0], 2)).toBe(false);
    expect(isValidForecast([5000, 5000], 1)).toBe(false);
    expect(isValidForecast([5000, 5000.5], 2)).toBe(false);
  });
});

describe('evidence payout (gains from the subsidy only)', () => {
  it('matches the program vectors', () => {
    expect(evidencePayout(S, 16_000_000n, 50_000_000n, 16_000_000n, 0n)).toBe(5_800_000n);
    expect(evidencePayout(S, -24_000_000n, 50_000_000n, 16_000_000n, 0n)).toBe(3_800_000n);
    // r = 0.4
    expect(evidencePayout(S, 50_000_000n, 1_000_000n, 50_000_000n, 0n)).toBe(6_000_000n);
    // Forfeits never fund gains.
    expect(evidencePayout(S, 50_000_000n, 1_000_000n, 50_000_000n, 900_000_000n)).toBe(6_000_000n);
    expect(evidencePayout(S, -100_000_000n, 50_000_000n, 16_000_000n, 0n)).toBe(0n);
    expect(evidencePayout(S, 0n, 50_000_000n, 16_000_000n, 0n)).toBe(S);
    expect(evidencePayout(S, 10_000_000n, 50_000_000n, 0n, 0n)).toBe(5_500_000n);
    const big = (1n << 64n) / 2n - 1n;
    expect(evidencePayout(big, EVIDENCE_SCORE_ONE, (1n << 64n) - 1n, (1n << 64n) - 1n, 0n)).toBe(big + 100_000_000n);
  });

  it('gains owed bound every claimable gain and the subsidy', () => {
    expect(evidenceGainsOwed(S, 1_000_000n, 50_000_000n)).toBe(1_000_000n);
    expect(evidenceGainsOwed(S, 50_000_000n, 50_000_000n)).toBe(2_500_000n);
    expect(evidenceGainsOwed(S, 50_000_000n, 0n)).toBe(0n);
    expect(evidenceGainsOwed(3n, 50_000_000n, 1n)).toBe(1n);
    const ds = [33_333_333n, 33_333_334n, 1n, 7n];
    const pos = ds.reduce((a, b) => a + b, 0n);
    for (const subsidy of [1n, 999n, 1_000_000n, 50_000_000n]) {
      const paid = ds.reduce((a, d) => a + evidencePayout(S, d, subsidy, pos, 0n) - S, 0n);
      expect(paid <= evidenceGainsOwed(S, subsidy, pos)).toBe(true);
      expect(evidenceGainsOwed(S, subsidy, pos) <= subsidy).toBe(true);
    }
  });
});

describe('evidence advance (math.rs advance, design §3.5)', () => {
  it('is a tenth of the stake, capped by what the worst outcome pays', () => {
    expect(EVIDENCE_ADVANCE_BPS).toBe(1_000n);
    // The Slovenia item (+44.24 / −11.76 points): No still pays 4.41, so a tenth.
    expect(evidenceAdvance(S, [44_240_000n, -11_760_000n])).toBe(500_000n);
    // A bold call 100/0 → 5/95: Δ(Yes) = −90.25 points, so Yes pays 0.4875 and caps the advance.
    const bold = evidenceDeltas([10000, 0], [500, 9500]);
    expect(bold[0]).toBe(-90_250_000n);
    expect(evidenceAdvance(S, bold)).toBe(487_500n);
    // All in on the wrong side pays 0: no advance.
    expect(evidenceAdvance(S, [-EVIDENCE_SCORE_ONE, EVIDENCE_SCORE_ONE])).toBe(0n);
    // No loss anywhere: a tenth; too small a stake rounds to 0.
    expect(evidenceAdvance(S, [0n, 0n, 0n, 0n])).toBe(500_000n);
    expect(evidenceAdvance(7n, [0n, 0n])).toBe(0n);
  });

  it('never exceeds any outcome\'s payout, so the claim after it is never negative', () => {
    for (const before of [[5000, 5000], [9000, 1000], [2000, 8000], [10000, 0], [3400, 3300, 3300]]) {
      for (const after of [[5000, 5000], [9900, 100], [100, 9900], [0, 10000], [6000, 2000, 2000], [0, 0, 10000]]) {
        if (after.length !== before.length) continue;
        const d = evidenceDeltas(before, after);
        const a = evidenceAdvance(S, d);
        for (const subsidy of [0n, 1_000_000n, 50_000_000n]) {
          for (const delta of d) expect(evidencePayout(S, delta, subsidy, 1n << 40n, 0n) >= a).toBe(true);
        }
        expect(a <= S / 10n).toBe(true);
      }
    }
  });

  it('what is due: an advance only for a NEW verdict not yet advanced or claimed; the claim pays the rest', () => {
    const item = { stake: S, judged: true, verdict: VERDICT.NEW, delta: [16_000_000n, -24_000_000n, 0n, 0n], prepaid: 0n, claimed: false };
    expect(evidenceAdvanceDue(item)).toBe(500_000n);
    expect(evidenceAdvanceDue({ ...item, judged: false })).toBe(0n);
    expect(evidenceAdvanceDue({ ...item, verdict: VERDICT.DUPLICATE })).toBe(0n);
    expect(evidenceAdvanceDue({ ...item, prepaid: 500_000n })).toBe(0n);
    expect(evidenceAdvanceDue({ ...item, claimed: true })).toBe(0n);
    const pot = { subsidy: 50_000_000n, pos: [16_000_000n, 0n, 0n, 0n], neg: [0n, 24_000_000n, 0n, 0n] };
    const taken = { ...item, prepaid: 500_000n };
    expect(evidenceClaimPayout(pot, taken, 1)).toBe(5_300_000n);
    expect(evidenceClaimPayout(pot, taken, 2)).toBe(3_300_000n);
    expect(evidenceClaimPayout(pot, taken, 0)).toBe(S - 500_000n);
    expect(evidenceClaimPayout(pot, item, 2)).toBe(3_800_000n);
  });
});

describe('evidence ids and content hash', () => {
  it('item id = low 63 bits of sha256("veiled-evidence" ‖ market_id LE ‖ nf1)[24..32]', () => {
    const nf1 = Uint8Array.from({ length: 32 }, (_, i) => i);
    expect(evidenceItemId(6_900_538_206_191_021_275n, nf1)).toBe(4_698_460_035_404_779_765n);
    expect(() => evidenceItemId(1n, new Uint8Array(31))).toThrow();
  });

  it('content hash is sha256 of the UTF-8 JSON {v, market, note, links, salt} in that key order', () => {
    const salt = bytesToHex(Uint8Array.from({ length: 32 }, (_, i) => i + 1));
    const c = {
      market: '6900538206191021275',
      note: 'Reuters, 2 Dec: "the vote" moved to 9 Dec.\nCosts rose 3 % (€).',
      links: ['https://example.com/a', 'https://example.org/b?x=1&y=é'],
      salt,
    };
    expect(bytesToHex(evidenceContentHash(c))).toBe('b6d338c659629ef8d642ed9402e6af794c9339f3378ee6f6f9dc99c6d7e82943');
    // Key order of the input object does not matter: the canonical order is fixed.
    expect(evidenceContentHash({ salt, links: c.links, note: c.note, market: c.market })).toEqual(evidenceContentHash(c));
    expect(bytesToHex(evidenceContentHash({ market: '1', note: '', links: [], salt: '00'.repeat(32) }))).toBe(
      '18d0518fac7860cc4f362376c5a744b074d864b913d0a2fe2c19f2b6882532e6',
    );
  });

  it('is exported from the venue index', () => {
    expect(evidence.evidenceItemId).toBe(evidenceItemId);
  });
});

describe('evidence files (attachments committed by sha256)', () => {
  const enc = (t: string) => new TextEncoder().encode(t);
  const salt = '00'.repeat(32);
  const base = { market: '1', note: 'n', links: [] as string[], salt };

  it('an item without files hashes exactly as before (no "files" key, also for an empty list)', () => {
    expect(evidence.evidenceContentJson(base)).toBe('{"v":1,"market":"1","note":"n","links":[],"salt":"' + salt + '"}');
    expect(evidenceContentHash({ ...base, files: [] })).toEqual(evidenceContentHash(base));
    expect(bytesToHex(evidenceContentHash({ market: '1', note: '', links: [], salt, files: [] }))).toBe(
      '18d0518fac7860cc4f362376c5a744b074d864b913d0a2fe2c19f2b6882532e6',
    );
  });

  it('the manifest commits each file by name, type, size and sha256, in the canonical key order', () => {
    const csv = enc('date,value\n2026-12-06,61.15\n');
    const f = evidence.evidenceFileManifest('sol-close.csv', csv);
    expect(f).toEqual({ name: 'sol-close.csv', type: 'text/csv', bytes: csv.length, sha256: createHash('sha256').update(csv).digest('hex') });
    const json = evidence.evidenceContentJson({ ...base, files: [{ sha256: f.sha256, bytes: f.bytes, type: f.type, name: f.name }] });
    expect(json).toBe(`{"v":1,"market":"1","note":"n","links":[],"salt":"${salt}","files":[{"name":"sol-close.csv","type":"text/csv","bytes":${csv.length},"sha256":"${f.sha256}"}]}`);
    const h = evidenceContentHash({ ...base, files: [f] });
    expect(bytesToHex(h)).toBe(createHash('sha256').update(json).digest('hex'));
    // A different file, or the same file under another name, is another hash.
    expect(evidenceContentHash({ ...base, files: [evidence.evidenceFileManifest('sol-close.csv', enc('date,value\n2026-12-06,61.16\n'))] })).not.toEqual(h);
    expect(evidenceContentHash({ ...base, files: [{ ...f, name: 'other.csv' }] })).not.toEqual(h);
  });

  it('types come from the extension and the bytes must match them', () => {
    expect(evidence.evidenceFileType('A.CSV')).toBe('text/csv');
    expect(evidence.evidenceFileType('scan.jpeg')).toBe('image/jpeg');
    expect(evidence.evidenceFileType('page.html')).toBeNull();
    expect(evidence.evidenceFileManifest('r.pdf', enc('%PDF-1.7\n…')).type).toBe('application/pdf');
    expect(evidence.evidenceFileManifest('c.png', Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]))).toMatchObject({ type: 'image/png', bytes: 9 });
    expect(evidence.evidenceFileManifest('c.jpg', Uint8Array.from([0xff, 0xd8, 0xff, 0xe0]))).toMatchObject({ type: 'image/jpeg' });
    expect(() => evidence.evidenceFileManifest('r.pdf', enc('<html>'))).toThrow(/PDF/);
    expect(() => evidence.evidenceFileManifest('c.png', enc('png'))).toThrow(/PNG/);
    expect(() => evidence.evidenceFileManifest('d.json', enc('{"a":'))).toThrow(/JSON/);
    expect(() => evidence.evidenceFileManifest('t.txt', Uint8Array.from([0xc3, 0x28]))).toThrow(/UTF-8/);
    expect(() => evidence.evidenceFileManifest('t.txt', Uint8Array.from([0x61, 0x00]))).toThrow(/NUL/);
    expect(() => evidence.evidenceFileManifest('x.svg', enc('<svg/>'))).toThrow(/attach/);
    expect(() => evidence.evidenceFileManifest('../x.csv', enc('a'))).toThrow(/file name/);
    expect(() => evidence.evidenceFileManifest('e.txt', new Uint8Array(0))).toThrow(/bytes/);
    expect(() => evidence.evidenceFileManifest('big.txt', new Uint8Array(evidence.EVIDENCE_LIMITS.FILE_BYTES + 1).fill(0x61))).toThrow(/bytes/);
    expect(evidence.evidenceFileManifest('max.txt', new Uint8Array(evidence.EVIDENCE_LIMITS.FILE_BYTES).fill(0x61)).bytes).toBe(1_048_576);
  });

  it('checkEvidenceFiles takes a well-formed manifest of at most two files and refuses the rest', () => {
    const a = evidence.evidenceFileManifest('a.csv', enc('x'));
    const b = evidence.evidenceFileManifest('b.txt', enc('y'));
    expect(() => evidence.checkEvidenceFiles([a, b])).not.toThrow();
    expect(() => evidence.checkEvidenceFiles([])).not.toThrow();
    expect(() => evidence.checkEvidenceFiles([a, b, { ...a, name: 'c.csv' }])).toThrow(/at most 2/);
    expect(() => evidence.checkEvidenceFiles([a, { ...a, name: 'A.CSV', type: 'text/csv' }])).toThrow(/repeats/);
    expect(() => evidence.checkEvidenceFiles([{ ...a, type: 'text/plain' }])).toThrow(/type/);
    expect(() => evidence.checkEvidenceFiles([{ ...a, bytes: 0 }])).toThrow(/bytes/);
    expect(() => evidence.checkEvidenceFiles([{ ...a, sha256: 'AB'.repeat(32) }])).toThrow(/sha256/);
    expect(() => evidence.checkEvidenceFiles([{ ...a, data: 'x' }])).toThrow(/unknown field/);
    expect(() => evidence.checkEvidenceFiles('a.csv')).toThrow(/list/);
  });

  it('limits: a 6,000-character note, 2 links, 2 files of 1 MiB', () => {
    expect(evidence.EVIDENCE_LIMITS).toMatchObject({ NOTE_CHARS: 6_000, LINKS: 2, LINK_CHARS: 500, FILES: 2, FILE_BYTES: 1_048_576 });
  });
});

// ------------------------------------------------------------------ Task 4: constants, PDAs, decoders, builders

describe('evidence constants and PDAs', () => {
  it('kind 7 and actions 16-17', () => {
    expect(KIND.EVIDENCE).toBe(7);
    expect(ACTION.EVIDENCE_COMMIT).toBe(16);
    expect(ACTION.EVIDENCE_CLAIM).toBe(17);
  });

  it('the program\'s seeds (constants.rs, when the sources are present)', () => {
    const rs = fileURLToPath(new URL('../../../solana/programs/veiled_venue/src/constants.rs', import.meta.url));
    if (!existsSync(rs)) return;
    const src = readFileSync(rs, 'utf8');
    expect(src).toContain('pub const EVIDENCE_POT_SEED: &[u8] = b"evidence_pot";');
    expect(src).toContain('pub const EVIDENCE_ITEM_SEED: &[u8] = b"evidence_item";');
    expect(src).toMatch(/pub const KIND_EVIDENCE: u(8|64) = 7;/);
  });

  it('["evidence_pot", market_id LE] and ["evidence_item", item_id LE] of the venue program', () => {
    const program = new PublicKey(VENUE_PROGRAM_ID);
    const le = (x: bigint) => Buffer.from(u64ToLeBytes(x));
    const id = 6_900_538_206_191_021_275n;
    expect(evidencePotAddress(id).equals(PublicKey.findProgramAddressSync([Buffer.from('evidence_pot'), le(id)], program)[0])).toBe(true);
    const item = evidenceItemId(id, new Uint8Array(32).fill(9));
    expect(evidenceItemAddress(item).equals(PublicKey.findProgramAddressSync([Buffer.from('evidence_item'), le(item)], program)[0])).toBe(true);
    const other = new PublicKey(new Uint8Array(32).fill(3));
    expect(evidencePotAddress(id, other).equals(PublicKey.findProgramAddressSync([Buffer.from('evidence_pot'), le(id)], other)[0])).toBe(true);
    expect(() => evidencePotAddress(-1n)).toThrow();
  });
});

// Accounts the real program wrote in the LiteSVM suite (solana/tests/tests/evidence.rs `account_layouts_are_the_design`,
// run with EVIDENCE_VECTORS_OUT): the raw bytes and the fields as the program's own Anchor deserializer read them.
interface Vec4 { [k: string]: unknown }
const VECTORS = JSON.parse(readFileSync(new URL('./vectors/evidence-accounts.json', import.meta.url), 'utf8')) as {
  pot: Vec4 & { address: string; marketId: string; dataHex: string };
  items: (Vec4 & { address: string; itemId: string; dataHex: string })[];
};
/** The vector's expected fields in the decoder's shape (u64/i64 as bigint, bytes as hex, keys as base58). */
const norm = (v: unknown): unknown => {
  if (v instanceof PublicKey) return v.toBase58();
  if (v instanceof Uint8Array) return bytesToHex(v);
  if (typeof v === 'bigint') return v.toString();
  if (Array.isArray(v)) return v.map(norm);
  return v;
};
const fields = (o: object) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, norm(v)]));
const vectorFields = (v: Vec4) => Object.fromEntries(Object.entries(v).filter(([k]) => k !== 'address' && k !== 'dataHex'));

describe('evidence account decoders (bytes written by the program)', () => {
  it('EvidencePot: 199 bytes, every field of design §4.2 in order', () => {
    const data = hexToBytes(VECTORS.pot.dataHex);
    expect(data.length).toBe(EVIDENCE_POT_BYTES);
    const pot = decodeEvidencePot(data);
    expect(fields(pot)).toEqual(vectorFields(VECTORS.pot));
    expect(evidencePotAddress(BigInt(VECTORS.pot.marketId)).toBase58()).toBe(VECTORS.pot.address);
    expect(pot.items).toBeGreaterThan(0);
    expect(pot.judged).toBeGreaterThan(0);
  });

  it('EvidenceItem: 176 bytes, item_id at offset 8, the bump then prepaid last', () => {
    expect(VECTORS.items.length).toBeGreaterThanOrEqual(2);
    for (const v of VECTORS.items) {
      const data = hexToBytes(v.dataHex);
      expect(data.length).toBe(EVIDENCE_ITEM_BYTES);
      const it = decodeEvidenceItem(data);
      expect(fields(it)).toEqual(vectorFields(v));
      expect(new DataView(data.buffer, data.byteOffset + 8, 8).getBigUint64(0, true)).toBe(it.itemId);
      expect(data[EVIDENCE_ITEM_LEGACY_BYTES - 1]).toBe(it.bump);
      expect(new DataView(data.buffer, data.byteOffset + EVIDENCE_ITEM_LEGACY_BYTES, 8).getBigUint64(0, true)).toBe(it.prepaid);
      expect(evidenceItemAddress(it.itemId).toBase58()).toBe(v.address);
    }
    expect(VECTORS.items.some((v) => v.judged === true) && VECTORS.items.some((v) => v.judged === false)).toBe(true);
  });

  it('a legacy item (168 bytes, committed before the advance existed) reads prepaid 0', () => {
    const v = VECTORS.items.find((x) => x.judged === true)!;
    const full = hexToBytes(v.dataHex);
    const legacy = full.slice(0, EVIDENCE_ITEM_LEGACY_BYTES);
    const it = decodeEvidenceItem(legacy);
    expect({ ...fields(it), prepaid: undefined }).toEqual({ ...vectorFields(v), prepaid: undefined });
    expect(it.prepaid).toBe(0n);
    // An advance written in the last 8 bytes is read back.
    const taken = full.slice();
    new DataView(taken.buffer).setBigUint64(EVIDENCE_ITEM_LEGACY_BYTES, 487_500n, true);
    expect(decodeEvidenceItem(taken).prepaid).toBe(487_500n);
  });

  it('the discriminators are the IDL\'s, and Anchor\'s coder reads the same bytes', () => {
    const idlAccounts = VENUE_IDL.accounts as unknown as { name: string; discriminator: number[] }[];
    for (const name of ['EvidencePot', 'EvidenceItem'] as const) {
      expect(Array.from(evidenceAccountDiscriminator(name))).toEqual(idlAccounts.find((a) => a.name === name)!.discriminator);
    }
    const coder = new BorshCoder(VENUE_IDL as unknown as Idl);
    const pot = coder.accounts.decode('EvidencePot', Buffer.from(hexToBytes(VECTORS.pot.dataHex)));
    expect([pot.market_id.toString(), pot.judge.toBase58(), pot.pos.map(String), pot.closed]).toEqual([VECTORS.pot.marketId, VECTORS.pot.judge, VECTORS.pot.pos, VECTORS.pot.closed]);
    const v = VECTORS.items.find((x) => x.judged === true)!;
    const item = coder.accounts.decode('EvidenceItem', Buffer.from(hexToBytes(v.dataHex)));
    expect([item.item_id.toString(), item.delta.map(String), item.p_after, item.bump]).toEqual([v.itemId, v.delta, v.pAfter, v.bump]);
  });

  it('refuses another account type or a short buffer', () => {
    const pot = hexToBytes(VECTORS.pot.dataHex);
    const item = hexToBytes(VECTORS.items[0]!.dataHex);
    expect(() => decodeEvidencePot(item)).toThrow(/not an EvidencePot/);
    expect(() => decodeEvidenceItem(pot)).toThrow(/not an EvidenceItem/);
    expect(() => decodeEvidencePot(pot.subarray(0, 100))).toThrow();
    expect(() => decodeEvidenceItem(item.subarray(0, 100))).toThrow();
  });

  it('what an item claims: its score payout, or its stake when unjudged or cancelled', () => {
    const pot = { subsidy: 50_000_000n, pos: [16_000_000n, 0n, 0n, 0n], neg: [0n, 24_000_000n, 0n, 0n] };
    const judged = { stake: S, judged: true, delta: [16_000_000n, -24_000_000n, 0n, 0n] };
    expect(evidenceItemPayout(pot, judged, 1)).toBe(5_800_000n);
    expect(evidenceItemPayout(pot, judged, 2)).toBe(3_800_000n);
    expect(evidenceItemPayout(pot, judged, 0)).toBe(S);
    expect(evidenceItemPayout(pot, { ...judged, judged: false }, 2)).toBe(S);
    expect(() => evidenceItemPayout(pot, judged, 5)).toThrow();
  });
});

describe('evidence instruction builders (IDL discriminators, accounts, args)', () => {
  const program = new PublicKey(VENUE_PROGRAM_ID);
  const coder = new BorshCoder(VENUE_IDL as unknown as Idl);
  const admin = new PublicKey(new Uint8Array(32).fill(1));
  const judge = new PublicKey(new Uint8Array(32).fill(2));
  const usdc = new PublicKey(new Uint8Array(32).fill(4));
  const marketId = 6_900_538_206_191_021_275n;
  const itemId = evidenceItemId(marketId, new Uint8Array(32).fill(5));
  const market = marketPda(marketId);
  const pot = evidencePotAddress(marketId);
  const item = evidenceItemAddress(itemId);
  const idl = (name: string) => (VENUE_IDL.instructions as unknown as { name: string; discriminator: number[]; accounts: { name: string; writable?: boolean; signer?: boolean }[] }[]).find((i) => i.name === name)!;
  /** Anchor's decoded args with BN as decimal strings and keys as base58. */
  const plain = (v: unknown): unknown =>
    BN.isBN(v) ? (v as BN).toString(10)
      : v instanceof PublicKey ? v.toBase58()
        : Array.isArray(v) ? v.map(plain)
          : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x)])) : v;
  const check = (ix: TransactionInstruction, name: string, named: Record<string, PublicKey>, args: Record<string, unknown>) => {
    expect(ix.programId.equals(program)).toBe(true);
    const spec = idl(name);
    expect(Array.from(ix.data.subarray(0, 8))).toEqual(Array.from(createHash('sha256').update(`global:${name}`).digest().subarray(0, 8)));
    expect(Array.from(ix.data.subarray(0, 8))).toEqual(spec.discriminator);
    expect(ix.keys.map((k) => [k.isSigner, k.isWritable])).toEqual(spec.accounts.map((a) => [!!a.signer, !!a.writable]));
    for (const [i, a] of spec.accounts.entries()) if (named[a.name]) expect(ix.keys[i]!.pubkey.toBase58(), a.name).toBe(named[a.name]!.toBase58());
    // Anchor's own instruction coder reads the same arguments back.
    const back = coder.instruction.decode(Buffer.from(ix.data));
    expect(back?.name).toBe(name);
    expect(plain(back?.data)).toEqual(args);
  };

  it('open_evidence_pot(stake, subsidy, cutoff, judge, p0): admin, config, market, pot, admin_usdc, vault, token, system', () => {
    const ix = openEvidencePotIx({ admin, marketId, stake: S, subsidy: 50_000_000n, cutoff: 1_900_000_000n, judge, p0: [6000, 4000, 0, 0], adminUsdc: usdc });
    check(ix, 'open_evidence_pot', { admin, market, pot, admin_usdc: usdc, config: venueConfigPda(), vault: vaultPda() }, {
      stake: '5000000', subsidy: '50000000', cutoff: '1900000000', judge: judge.toBase58(), p0: [6000, 4000, 0, 0],
    });
    expect(ix.data.length).toBe(8 + 8 + 8 + 8 + 32 + 8);
    expect(() => openEvidencePotIx({ admin, marketId, stake: S, subsidy: 1n, cutoff: 1n, judge, p0: [5000, 4999, 0, 0], adminUsdc: usdc })).toThrow(/forecast/);
    expect(() => openEvidencePotIx({ admin, marketId, stake: S, subsidy: 1n, cutoff: 1n, judge, p0: [6000, 4000, 0, 0] })).toThrow(/USDC/);
  });

  it('refresh_forecast(p, receipt_hash): judge, market, pot', () => {
    const receipt = new Uint8Array(32).fill(7);
    const ix = refreshForecastIx({ judge, marketId, p: [2500, 2500, 5000, 0], receiptHash: receipt });
    check(ix, 'refresh_forecast', { judge, market, pot }, { p: [2500, 2500, 5000, 0], receipt_hash: Array.from(receipt) });
    expect(() => refreshForecastIx({ judge, marketId, p: [2500, 2500, 5000, 0], receiptHash: new Uint8Array(31) })).toThrow(/32 bytes/);
  });

  it('judge_evidence(index, p_refresh, p_after, verdict, receipt_hash): judge, market, pot, item', () => {
    const receipt = new Uint8Array(32).fill(8);
    const ix = judgeEvidenceIx({ judge, marketId, itemId, index: 3, pRefresh: [5000, 5000, 0, 0], pAfter: [7000, 3000, 0, 0], verdict: VERDICT.NEW, receiptHash: receipt });
    check(ix, 'judge_evidence', { judge, market, pot, item }, {
      index: 3, p_refresh: [5000, 5000, 0, 0], p_after: [7000, 3000, 0, 0], verdict: 1, receipt_hash: Array.from(receipt),
    });
    // The item may be given by its address.
    expect(judgeEvidenceIx({ judge, marketId, item, index: 3, pRefresh: [5000, 5000, 0, 0], pAfter: [5000, 5000, 0, 0], verdict: VERDICT.DUPLICATE, receiptHash: receipt }).keys[3]!.pubkey.equals(item)).toBe(true);
    // The program's rules, refused before signing: any verdict but NEW keeps the forecast.
    expect(() => judgeEvidenceIx({ judge, marketId, itemId, index: 3, pRefresh: [5000, 5000, 0, 0], pAfter: [7000, 3000, 0, 0], verdict: VERDICT.DUPLICATE, receiptHash: receipt })).toThrow(/p_after == p_refresh/);
    expect(() => judgeEvidenceIx({ judge, marketId, itemId, index: 3, pRefresh: [5000, 5000, 0, 0], pAfter: [5000, 5000, 0, 0], verdict: 5, receiptHash: receipt })).toThrow(/verdict/);
  });

  it('close_evidence_pot(): admin, config, market (w), pot (w), funder_usdc, vault, token', () => {
    const ix = closeEvidencePotIx({ admin, marketId, funderUsdc: usdc });
    check(ix, 'close_evidence_pot', { admin, market, pot, funder_usdc: usdc }, {});
    expect(ix.data.length).toBe(8);
  });
});

describe('private actions 16-17: planTransact, ext and transact accounts', () => {
  const alice = keysFor('alice');
  const usdcNotes = scanNotes(alice, chainLeaves(), { spent: spentNullifiers() });
  const usdcTree = IncrementalTree.fromLeaves(fx.tree.leaves.map(BigInt), { id: 0 });
  const inputs = usdcNotes.filter((n) => n.kind === 1 && n.status === 'unspent' && n.amount >= 6_000_000n).slice(0, 1);
  const marketId = 6_900_538_206_191_021_275n;
  const contentHash = evidenceContentHash({ market: marketId.toString(), note: 'a fact', links: [], salt: '11'.repeat(32) });
  type Over = Partial<{ side: number; outAmount: bigint; minOutput: bigint; market: PublicKey | null; marketId: bigint | null; contentHash: Uint8Array; stake: bigint; action: number }>;
  const commit = (o: Over = {}) =>
    planTransact({
      ...common(alice, usdcTree), notes: inputs, action: o.action ?? ACTION.EVIDENCE_COMMIT, side: o.side ?? 0,
      market: o.market === undefined ? null : o.market, marketId: o.marketId === undefined ? null : o.marketId,
      outAmount: o.outAmount ?? S + 10_000n, fee: 10_000n, minOutput: o.minOutput ?? 0n, recipient: null, now: FIXTURE_NOW,
      evidence: { marketId, contentHash: o.contentHash ?? contentHash, ...(o.stake === undefined ? {} : { stake: o.stake }) },
    });

  it('EVIDENCE_COMMIT: spends USDC, mints (7, item id, 0); the item is the PDA of (market id, nf1); recipient = content hash', () => {
    expect(inputs).toHaveLength(1);
    const p = commit();
    const nf1 = bigIntToBytes(nullifier(alice.sk, inputs[0]!.commitment), 32);
    expect(Array.from(p.nf1)).toEqual(Array.from(nf1));
    const itemId = evidenceItemId(marketId, nf1);
    expect(p.evidence?.itemId).toBe(itemId);
    expect(p.evidence?.item.equals(evidenceItemAddress(itemId))).toBe(true);
    expect(p.evidence?.marketId).toBe(marketId);
    expect(p.evidence?.remaining.map((k) => k.toBase58())).toEqual([evidencePotAddress(marketId), marketPda(marketId)].map((k) => k.toBase58()));
    expect(p.ext.market).toEqual(evidenceItemAddress(itemId));
    expect(p.mint).toMatchObject({ kind: KIND.EVIDENCE, asset: itemId, sub: 0 });
    expect(p.change).toMatchObject({ kind: KIND.USDC, asset: 1n, sub: 0 });
    expect(p.args).toMatchObject({ action: 16, side: 0, minOutput: 0n, revealOrigin: 0, outAmount: S + 10_000n });
    expect(Array.from(p.args.recipient)).toEqual(Array.from(contentHash));
    expect(() => encodeExt(p.ext)).not.toThrow();
    // The ids may be passed, if they are the derived ones; the pot's stake is checked when given.
    expect(commit({ marketId: itemId, market: evidenceItemAddress(itemId), stake: S }).evidence?.itemId).toBe(itemId);
    // Refusals (each is what the pool or the venue would refuse after the proof).
    expect(() => commit({ side: 1 })).toThrow(/side must be 0/);
    expect(() => commit({ minOutput: 1n })).toThrow(/minOutput must be 0/);
    expect(() => commit({ contentHash: new Uint8Array(32) })).toThrow(/content hash/);
    expect(() => commit({ contentHash: new Uint8Array(31).fill(1) })).toThrow(/content hash/);
    expect(() => commit({ stake: S + 1n })).toThrow(/stake/);
    expect(() => commit({ marketId: itemId + 1n })).toThrow(/item id/);
    expect(() => commit({ market: marketPda(marketId) })).toThrow(/item PDA/);
    expect(() => commit({ action: ACTION.MKT_BUY, side: 1, marketId, market: marketPda(marketId) })).toThrow(/only for EVIDENCE_COMMIT/);
    expect(() => planTransact({
      ...common(alice, usdcTree), notes: inputs, action: ACTION.EVIDENCE_COMMIT, side: 0, market: null, marketId: null,
      outAmount: S + 10_000n, fee: 10_000n, minOutput: 0n, recipient: null, now: FIXTURE_NOW,
    })).toThrow(/needs `evidence`/);
  });

  it('EVIDENCE_CLAIM: spends the whole kind-7 note, mints USDC; remaining [pot, market]', () => {
    const itemId = evidenceItemId(marketId, new Uint8Array(32).fill(5));
    const blinding = 987_654_321n;
    const c = commitment({ kind: KIND.EVIDENCE, asset: itemId, sub: 0, amount: S, ownerBlind: ownerBlindFor(alice.pk, blinding, alice.origin) });
    const tree = IncrementalTree.fromLeaves([c, 0n], { id: 0 });
    const note: OwnedNote = { tree: 0, index: 0, commitment: c, kind: KIND.EVIDENCE, asset: itemId, sub: 0, amount: S, blinding, nullifier: 1n, status: 'unspent', minted: false };
    const claim = (o: Over & { notes?: OwnedNote[]; noEvidence?: boolean } = {}) =>
      planTransact({
        ...common(alice, tree), notes: o.notes ?? [note], action: ACTION.EVIDENCE_CLAIM, side: o.side ?? 0,
        market: o.market === undefined ? evidenceItemAddress(itemId) : o.market, marketId: o.marketId === undefined ? itemId : o.marketId,
        outAmount: o.outAmount ?? S, fee: 10_000n, minOutput: o.minOutput ?? 0n, recipient: null, now: FIXTURE_NOW,
        ...(o.noEvidence ? {} : { evidence: { marketId, ...(o.contentHash ? { contentHash: o.contentHash } : {}) } }),
      });
    const p = claim();
    expect(p.change).toMatchObject({ kind: KIND.EVIDENCE, asset: itemId, sub: 0, amount: 0n });
    expect(p.mint).toMatchObject({ kind: KIND.USDC, asset: 1n, sub: 0 });
    expect(p.args).toMatchObject({ action: 17, side: 0, minOutput: 0n, outAmount: S });
    expect(p.args.recipient.every((b) => b === 0)).toBe(true);
    expect(p.ext.market).toEqual(evidenceItemAddress(itemId));
    expect(p.evidence?.remaining.map((k) => k.toBase58())).toEqual([evidencePotAddress(marketId), marketPda(marketId)].map((k) => k.toBase58()));
    expect(() => claim({ side: 1 })).toThrow(/side must be 0/);
    expect(() => claim({ outAmount: S - 1n })).toThrow(/whole evidence note/);
    expect(() => claim({ minOutput: 1n })).toThrow(/minOutput must be 0/);
    expect(() => claim({ market: marketPda(marketId) })).toThrow(/item PDA/);
    expect(() => claim({ noEvidence: true })).toThrow(/needs `evidence`/);
    expect(() => claim({ contentHash })).toThrow(/only for EVIDENCE_COMMIT/);
    expect(() => claim({ market: null })).toThrow(/item PDA/);
  });

  it('EVIDENCE_CLAIM as an advance: spends exactly the advance; the change note keeps the rest of the stake', () => {
    const itemId = evidenceItemId(marketId, new Uint8Array(32).fill(5));
    const blinding = 987_654_321n;
    const c = commitment({ kind: KIND.EVIDENCE, asset: itemId, sub: 0, amount: S, ownerBlind: ownerBlindFor(alice.pk, blinding, alice.origin) });
    const tree = IncrementalTree.fromLeaves([c, 0n], { id: 0 });
    const note: OwnedNote = { tree: 0, index: 0, commitment: c, kind: KIND.EVIDENCE, asset: itemId, sub: 0, amount: S, blinding, nullifier: 1n, status: 'unspent', minted: false };
    const advance = (outAmount: bigint, adv: bigint) =>
      planTransact({
        ...common(alice, tree), notes: [note], action: ACTION.EVIDENCE_CLAIM, side: 0, market: evidenceItemAddress(itemId), marketId: itemId,
        outAmount, fee: 10_000n, minOutput: 0n, recipient: null, now: FIXTURE_NOW, evidence: { marketId, advance: adv },
      });
    const p = advance(500_000n, 500_000n);
    expect(p.change).toMatchObject({ kind: KIND.EVIDENCE, asset: itemId, sub: 0, amount: S - 500_000n });
    expect(p.mint).toMatchObject({ kind: KIND.USDC, asset: 1n, sub: 0 });
    expect(p.args).toMatchObject({ action: 17, outAmount: 500_000n });
    expect(() => advance(500_001n, 500_000n)).toThrow(/exactly the advance/);
    expect(() => advance(S, S)).toThrow(/less than the evidence note/);
    expect(() => advance(0n, 0n)).toThrow(/positive|more than 0/);
    expect(() => commit({ ...{}, action: ACTION.EVIDENCE_COMMIT })).not.toThrow();
    expect(() => planTransact({
      ...common(alice, usdcTree), notes: inputs, action: ACTION.EVIDENCE_COMMIT, side: 0, market: null, marketId: null,
      outAmount: S + 10_000n, fee: 10_000n, minOutput: 0n, recipient: null, now: FIXTURE_NOW,
      evidence: { marketId, contentHash, advance: 1n },
    })).toThrow(/only for EVIDENCE_CLAIM/);
  });

  it('encodeExt: EVIDENCE_COMMIT binds a non-zero content hash; EVIDENCE_CLAIM a zero recipient', () => {
    const p = commit();
    expect(() => encodeExt({ ...p.ext, recipient: new Uint8Array(32) })).toThrow(/content hash/);
    expect(() => encodeExt({ ...p.ext, action: ACTION.EVIDENCE_CLAIM })).toThrow(/except for WITHDRAW, MKT_CREATE, PARLAY_BUY and EVIDENCE_COMMIT/);
  });

  const key = (i: number) => new PublicKey(new Uint8Array(32).fill(i));
  const txArgs = (action: number): TransactArgs => ({
    proof: new Uint8Array(128).fill(1), root: new Uint8Array(32).fill(2), treeId: 0, changeCommitment: new Uint8Array(32).fill(3),
    outAmount: S + 10_000n, action, side: 0, minOutput: 0n, fee: 10_000n, mintOwnerBlind: new Uint8Array(32).fill(4), revealOrigin: 0,
    originOut: new Uint8Array(32), validUntil: 1_900_000_000n, recipient: action === 16 ? contentHash : new Uint8Array(32),
    newMemo: new Uint8Array(79), changeMemo: new Uint8Array(79),
  });
  const params = (action: number, venue: TransactParams['venue']): TransactParams => ({
    relayer: key(9), usdcMint: key(8), activeTree: 0, nf1: new Uint8Array(32).fill(5), nf2: new Uint8Array(32).fill(6), args: txArgs(action), venue,
  });
  const metas = (ix: ReturnType<typeof transact>) => ix.keys.map((k) => [k.pubkey.toBase58(), k.isSigner, k.isWritable]);

  it('transact: the item is the venue account, then [EvidencePot (w), Market] (writable for a claim: settled on use)', () => {
    const item = evidenceItemAddress(7n);
    const named = transact(params(5, { market: item })).keys.length;
    for (const action of [16, 17]) {
      const ix = transact(params(action, { market: item, evidenceMarketId: marketId }));
      expect(ix.keys).toHaveLength(named + 2);
      expect(metas(ix).slice(0, named)).toEqual(metas(transact(params(5, { market: item }))));
      expect(transactAccounts(params(action, { market: item, evidenceMarketId: marketId })).venue_market).toBe(item);
      expect(metas(ix).slice(named)).toEqual([
        [evidencePotAddress(marketId).toBase58(), false, true],
        [marketPda(marketId).toBase58(), false, action === 17],
      ]);
    }
    const venueProgram = key(77);
    const [pot] = transactRemainingAccounts({ args: txArgs(16), venue: { market: item, programId: venueProgram, evidenceMarketId: marketId } });
    expect(pot!.pubkey.equals(evidencePotAddress(marketId, venueProgram))).toBe(true);
    expect(() => transact(params(16, { market: item }))).toThrow(/evidenceMarketId/);
    expect(() => transact(params(17, { market: item, evidenceMarketId: marketId, legs: [key(1), key(2)] }))).toThrow(/parlay legs/);
    expect(() => transact(params(5, { market: item, evidenceMarketId: marketId }))).toThrow(/evidenceMarketId/);
    expect(() => transact(params(18, { market: item }))).toThrow(/not a venue action \(5\.\.17\)/);
  });
});
