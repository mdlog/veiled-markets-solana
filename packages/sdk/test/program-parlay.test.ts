// The parlay PDAs and ids of `program/pda.ts` and the `transact` builder for the venue actions 12–15.
//
// The vectors below were computed outside this codebase by an independent re-implementation (Python, hashlib and an
// ed25519 on-curve check) of veiled_venue `src/parlay/constants.rs`: `ticket_id` (sha256 of `id u64 LE ‖ outcome u8`
// per leg, then nf1), `asset_id` (the low 63 bits of the big-endian bytes 24..32), `ticket_address` and
// `globals_address` (`find_program_address` under the venue program). The first slip is the input of the program's
// own unit test `math.rs::ticket_id_is_the_sdk_preimage`; the others cover four legs, a u64::MAX id and an all-0xff
// nullifier. They reproduce the program's constants; the program's tests themselves are not run here.
import { PublicKey } from '@solana/web3.js';
import { describe, expect, it } from 'vitest';
import { bytesToHex, hexToBytes } from '../src/bytes.js';
import { VENUE_PROGRAM_ID } from '../src/constants.js';
import { transact, transactAccounts, transactRemainingAccounts, type TransactParams } from '../src/program/instructions.js';
import { parlayAssetId, parlayGlobalsPda, parlayTicketId, parlayTicketPda } from '../src/program/pda.js';
import { assetIdFromHash, marketPda, parlayGlobalsPda as twinGlobals, ticketId, ticketPda, turboRoundPda } from '../src/venue/ids.js';
import type { TransactArgs } from '../src/wallet.js';

const VECTORS = [
  {
    legs: [{ marketId: 1n, outcome: 2 }, { marketId: 0x0102_0304_0506_0708n, outcome: 3 }],
    nf1: new Uint8Array(32).fill(7),
    id: 'c4af6040855a54194fe1e04511bbf8fce3c609dcee3c84e2d909e740e1c2db9d',
    asset: 6_415_913_410_017_549_213n,
    pda: '7CzVEkvah4gQRjQY4RYMaP9T6GW1M46JDoYtejQ8Gr7a',
  },
  {
    legs: [{ marketId: 5n, outcome: 1 }, { marketId: 6n, outcome: 2 }, { marketId: 7n, outcome: 3 }, { marketId: 2n ** 64n - 1n, outcome: 4 }],
    nf1: Uint8Array.from({ length: 32 }, (_, i) => i),
    id: '23a913ebe79fb69ed05aa2cad13b67076dc42a2ca95bd7abe955a0305ad76783',
    asset: 7_590_148_876_545_779_587n,
    pda: 'DZPKh3W7zFB3jTdvwtTzGVUk5mVv2YCTV8sTKJuZLkNm',
  },
  {
    legs: [{ marketId: 424_242n, outcome: 3 }, { marketId: 777n, outcome: 1 }, { marketId: 2n ** 63n - 1n, outcome: 2 }],
    nf1: new Uint8Array(32).fill(0xff),
    id: 'f8238d63b08711505dfa5691e80f5eb70188f79296e59d9c3a437083fa530b4a',
    asset: 4_198_322_989_782_207_306n,
    pda: '3biahcuvCQqAoHbPRTRXszHJiLGkHdP69EenQQCWKMcW',
  },
];
const GLOBALS = 'Hi5VpSi9LmLuHNMRumVjr4BKJY8KW7pQomQYbCTQbZes';

describe('parlay PDAs and ids (veiled_venue src/parlay/constants.rs)', () => {
  it('ParlayGlobals is ["parlay"] of the venue program', () => {
    expect(parlayGlobalsPda().toBase58()).toBe(GLOBALS);
    expect(parlayGlobalsPda(VENUE_PROGRAM_ID).toBase58()).toBe(GLOBALS);
    expect(twinGlobals().toBase58()).toBe(GLOBALS);
    // Another venue deployment derives its own.
    expect(parlayGlobalsPda(PublicKey.default).toBase58()).not.toBe(GLOBALS);
  });

  it('ticket id, PDA and asset id match the program rule for 2, 3 and 4 legs', () => {
    for (const v of VECTORS) {
      const id = parlayTicketId(v.legs, v.nf1);
      expect(bytesToHex(id)).toBe(v.id);
      expect(parlayAssetId(id)).toBe(v.asset);
      expect(parlayTicketPda(id).toBase58()).toBe(v.pda);
      // The venue twin (venue/ids.ts) agrees byte for byte.
      expect(ticketId(v.legs, v.nf1)).toEqual(id);
      expect(assetIdFromHash(id)).toBe(v.asset);
      expect(ticketPda(id).toBase58()).toBe(v.pda);
    }
  });

  it('the id binds every leg, outcome, the order and nf1', () => {
    const v = VECTORS[1]!;
    const base = bytesToHex(parlayTicketId(v.legs, v.nf1));
    const swapped = [v.legs[1]!, v.legs[0]!, v.legs[2]!, v.legs[3]!];
    const nf = Uint8Array.from(v.nf1);
    nf[31] = (nf[31] ?? 0) ^ 1;
    for (const other of [
      parlayTicketId(swapped, v.nf1),
      parlayTicketId([v.legs[0]!, v.legs[1]!, v.legs[2]!, { marketId: v.legs[3]!.marketId, outcome: 3 }], v.nf1),
      parlayTicketId([v.legs[0]!, v.legs[1]!, v.legs[2]!], v.nf1),
      parlayTicketId(v.legs, nf),
    ]) {
      expect(bytesToHex(other)).not.toBe(base);
    }
  });

  it('refuses what veiled refuses before hashing: leg count, outcomes, nf1 and id sizes, ids above u64', () => {
    const nf1 = new Uint8Array(32);
    const leg = { marketId: 1n, outcome: 1 };
    expect(() => parlayTicketId([leg], nf1)).toThrow(/2 to 4 legs/);
    expect(() => parlayTicketId([leg, leg, leg, leg, leg], nf1)).toThrow(/2 to 4 legs/);
    expect(() => parlayTicketId([leg, { marketId: 2n, outcome: 0 }], nf1)).toThrow(/outcome must be 1\.\.4/);
    expect(() => parlayTicketId([leg, { marketId: 2n, outcome: 5 }], nf1)).toThrow(/outcome must be 1\.\.4/);
    expect(() => parlayTicketId([leg, { marketId: 2n ** 64n, outcome: 1 }], nf1)).toThrow(/u64/);
    expect(() => parlayTicketId([leg, leg], new Uint8Array(31))).toThrow(/nf1 must be 32 bytes/);
    expect(() => parlayTicketPda(new Uint8Array(31))).toThrow(/32 bytes/);
    expect(() => parlayAssetId(new Uint8Array(33))).toThrow(/32 bytes/);
    // The asset id reads bytes 24..32 big-endian and drops the top bit.
    expect(parlayAssetId(hexToBytes('00'.repeat(24) + 'ffffffffffffffff'))).toBe(2n ** 63n - 1n);
    expect(parlayAssetId(hexToBytes('ff'.repeat(24) + '0000000000000001'))).toBe(1n);
  });
});

// ---- transact for 12–15 ----

const key = (i: number) => new PublicKey(new Uint8Array(32).fill(i));
function args(action: number, side: number): TransactArgs {
  return {
    proof: new Uint8Array(128).fill(1),
    root: new Uint8Array(32).fill(2),
    treeId: 0,
    changeCommitment: new Uint8Array(32).fill(3),
    outAmount: 1_000_000n,
    action,
    side,
    minOutput: 0n,
    fee: 10_000n,
    mintOwnerBlind: new Uint8Array(32).fill(4),
    revealOrigin: 0,
    originOut: new Uint8Array(32),
    validUntil: 1_900_000_000n,
    recipient: new Uint8Array(32),
    newMemo: new Uint8Array(79),
    changeMemo: new Uint8Array(79),
  };
}
const params = (action: number, side: number, venue: TransactParams['venue']): TransactParams => ({
  relayer: key(9),
  usdcMint: key(8),
  activeTree: 0,
  nf1: new Uint8Array(32).fill(5),
  nf2: new Uint8Array(32).fill(6),
  args: args(action, side),
  venue,
});
const metas = (ix: ReturnType<typeof transact>) => ix.keys.map((k) => [k.pubkey.toBase58(), k.isSigner, k.isWritable]);
const LEGS = [marketPda(11n), marketPda(12n), marketPda(13n), marketPda(14n)];

describe('transact for the venue actions 12–15', () => {
  // MKT_BUY on one market: the reference layout every venue action shares.
  const ref = transact(params(5, 1, { market: marketPda(11n) }));
  const named = ref.keys.length;

  it('turbo 12–13: the round is the venue account; the layout is MKT_BUY\'s with no remaining accounts', () => {
    const round = turboRoundPda(new Uint8Array(32).fill(3));
    for (const action of [12, 13]) {
      const ix = transact(params(action, 1, { market: round }));
      expect(ix.keys).toHaveLength(named);
      const base = transact(params(5, 1, { market: round }));
      expect(metas(ix)).toEqual(metas(base));
      expect(transactAccounts(params(action, 1, { market: round })).venue_market).toBe(round);
      // Only the action byte differs from MKT_BUY's data.
      const diff = [...ix.data].flatMap((b, i) => (b === base.data[i] ? [] : [i]));
      expect(diff).toHaveLength(1);
      expect(ix.data[diff[0]!]).toBe(action);
    }
  });

  it('PARLAY_BUY: the ticket is the venue account, then [ParlayGlobals (w), legs (read-only)] in slip order', () => {
    const ticket = parlayTicketPda(new Uint8Array(32).fill(1));
    for (const n of [2, 3, 4]) {
      const legs = LEGS.slice(0, n);
      const ix = transact(params(14, n, { market: ticket, legs }));
      expect(ix.keys).toHaveLength(named + 1 + n);
      // The named accounts are the same as for every venue action.
      expect(metas(ix).slice(0, named)).toEqual(metas(transact(params(5, 1, { market: ticket }))));
      expect(metas(ix).slice(named)).toEqual([
        [parlayGlobalsPda().toBase58(), false, true],
        ...legs.map((l) => [l.toBase58(), false, false]),
      ]);
    }
  });

  it('PARLAY_CLAIM: [ParlayGlobals (w), legs (w)], or the globals alone for a ticket already settled', () => {
    const ticket = parlayTicketPda(new Uint8Array(32).fill(2));
    const ix = transact(params(15, 0, { market: ticket, legs: LEGS }));
    expect(metas(ix).slice(named)).toEqual([[parlayGlobalsPda().toBase58(), false, true], ...LEGS.map((l) => [l.toBase58(), false, true])]);
    const settled = transact(params(15, 0, { market: ticket }));
    expect(metas(settled).slice(named)).toEqual([[parlayGlobalsPda().toBase58(), false, true]]);
    expect(transactRemainingAccounts({ args: args(15, 0), venue: { market: ticket, legs: [] } })).toHaveLength(1);
  });

  it('another venue program derives its own globals', () => {
    const venue = key(77);
    const [globals] = transactRemainingAccounts({ args: args(14, 2), venue: { market: key(1), programId: venue, legs: LEGS.slice(0, 2) } });
    expect(globals!.pubkey.equals(parlayGlobalsPda(venue))).toBe(true);
  });

  it('refuses a slip veiled would refuse, legs on other actions, and actions above 15', () => {
    const ticket = key(1);
    expect(() => transact(params(14, 2, { market: ticket }))).toThrow(/2 to 4 leg markets/);
    expect(() => transact(params(14, 1, { market: ticket, legs: LEGS.slice(0, 1) }))).toThrow(/2 to 4 leg markets/);
    expect(() => transact(params(14, 3, { market: ticket, legs: LEGS.slice(0, 2) }))).toThrow(/side must be the leg count/);
    expect(() => transact(params(15, 0, { market: ticket, legs: LEGS.slice(0, 1) }))).toThrow(/2 to 4 leg markets, or none/);
    expect(() => transact(params(5, 1, { market: ticket, legs: LEGS.slice(0, 2) }))).toThrow(/takes no parlay legs/);
    expect(() => transact(params(12, 1, { market: ticket, legs: LEGS.slice(0, 2) }))).toThrow(/takes no parlay legs/);
    expect(() => transact(params(18, 0, { market: ticket }))).toThrow(/not a venue action \(5\.\.17\)/);
  });

  it('keeps every earlier layout: a pm-AMM BUY and a WITHDRAW have no remaining accounts', () => {
    const buy = transact({
      ...params(1, 1, undefined),
      market: { market: key(20), daoUsdc: key(21), creatorUsdc: key(22) },
    });
    const withdraw = transact({ ...params(4, 0, undefined), args: { ...args(4, 0), recipient: key(30).toBytes(), revealOrigin: 1 } });
    for (const ix of [buy, withdraw, ref]) expect(ix.keys).toHaveLength(named);
  });
});
