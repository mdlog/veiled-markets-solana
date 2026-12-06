// Instruction encoding against the generated venue IDL (solana/idl/veiled_venue.json): every keeper instruction's
// discriminator and account list are pinned here, with the PDAs derived independently of the SDK, so an IDL or
// program change that moves an account breaks this test instead of a devnet transaction. Accounts are decoded from
// bytes the IDL's coder built.
import { createHash } from 'node:crypto';
import anchor from '@anchor-lang/core';
import { Keypair, PublicKey, SystemProgram } from '@solana/web3.js';
import { describe, expect, test } from 'vitest';
import { TURBO_ACTIVE, TURBO_CANCELLED, TURBO_DOWN, TURBO_RESOLVED, TURBO_UP, assetIdFromHash } from '../src/sdk.js';
import {
  CLAIM_TIMEOUT, KEEPER_INSTRUCTIONS, TURBO_FEED_SIZE, TURBO_ROUND_SIZE, VENUE_IDL, Venue, VenueDecodeError, closable,
  outstanding,
} from '../src/venue.js';
import { FakeChain, FakeClock } from './helpers/fake-chain.js';
import { SOL_FEED_ID, SOL_PRICE_ACCOUNT } from './helpers/pyth.js';

const { BN } = anchor as unknown as { BN: new (v: string | number) => unknown };
const PROGRAM = new PublicKey('8SBHdDfBtEo9BniaiM7oi5gJFdVK2W5rZxYBjnknqNos');
const VEILED = new PublicKey('DUq696n6cmdxBbsggBAz83792mAwGZ3RAdEY7bj9Ss4i');
const TOKEN = new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA');
const venue = new Venue(PROGRAM);
const sha = (s: string | Uint8Array) => createHash('sha256').update(s).digest();
const pda = (seeds: Uint8Array[], program = PROGRAM) => PublicKey.findProgramAddressSync(seeds, program)[0];
const enc = (s: string) => Buffer.from(s, 'utf8');
const i64le = (v: number) => {
  const b = Buffer.alloc(8);
  b.writeBigInt64LE(BigInt(v));
  return b;
};

// Independent derivations (turbo/constants.rs, constants.rs).
const CONFIG = pda([enc('venue')]);
const roundIdOf = (symbol: string, openTs: number) => sha(Buffer.concat([enc(symbol), i64le(openTs)]));
const ROUND = (symbol: string, openTs: number) => pda([enc('round'), roundIdOf(symbol, openTs)]);
const FEED = (symbol: string) => pda([enc('feed'), enc(symbol)]);
const TREASURY = pda([enc('treasury')], VEILED);

const meta = (ix: { keys: Array<{ pubkey: PublicKey; isSigner: boolean; isWritable: boolean }> }) =>
  ix.keys.map((k) => [k.pubkey.toBase58(), k.isSigner, k.isWritable]);

describe('instruction discriminators', () => {
  const pinned: Record<string, number[]> = {
    open_round: [66, 235, 123, 240, 8, 35, 185, 159],
    settle_round: [40, 101, 18, 1, 31, 129, 52, 77],
    cancel_round: [82, 70, 134, 54, 46, 96, 148, 8],
    close_round: [149, 14, 81, 88, 230, 226, 234, 37],
  };
  test.each(KEEPER_INSTRUCTIONS)('%s: sha256("global:<name>")[..8], as in the IDL', (name) => {
    expect([...sha(`global:${name}`).subarray(0, 8)]).toEqual(pinned[name]);
    expect([...venue.instructionDiscriminator(name)]).toEqual(pinned[name]);
  });
  test('the IDL names this program', () => {
    expect((VENUE_IDL as { address: string }).address).toBe(PROGRAM.toBase58());
  });
});

describe('instruction account lists', () => {
  const keeper = Keypair.generate().publicKey;
  const sol = new PublicKey(SOL_PRICE_ACCOUNT);

  test('open_round(symbol, open_ts): opener, config, feed, price_update, round, system_program', () => {
    const ix = venue.openRound({ opener: keeper, symbol: 'SOL', openTs: 1_800_000_000, priceAccount: sol });
    expect(ix.programId.equals(PROGRAM)).toBe(true);
    expect(meta(ix)).toEqual([
      [keeper.toBase58(), true, true],
      [CONFIG.toBase58(), false, false],
      [FEED('SOL').toBase58(), false, false],
      [SOL_PRICE_ACCOUNT, false, false],
      [ROUND('SOL', 1_800_000_000).toBase58(), false, true],
      [SystemProgram.programId.toBase58(), false, false],
    ]);
    // discriminator ‖ symbol (u32 LE length ‖ utf8) ‖ open_ts i64 LE
    const want = Buffer.concat([sha('global:open_round').subarray(0, 8), Buffer.from([3, 0, 0, 0]), enc('SOL'), i64le(1_800_000_000)]);
    expect(Buffer.from(ix.data).toString('hex')).toBe(want.toString('hex'));
  });

  test('settle_round: round, price_update', () => {
    const round = ROUND('SOL', 1_800_000_000);
    const ix = venue.settleRound({ round, priceAccount: sol });
    expect(meta(ix)).toEqual([
      [round.toBase58(), false, true],
      [SOL_PRICE_ACCOUNT, false, false],
    ]);
    expect(Buffer.from(ix.data)).toEqual(sha('global:settle_round').subarray(0, 8));
  });

  test('cancel_round: signer, config, round', () => {
    const round = ROUND('BTC', 1_800_000_300);
    const ix = venue.cancelRound({ signer: keeper, round });
    expect(meta(ix)).toEqual([
      [keeper.toBase58(), true, false],
      [CONFIG.toBase58(), false, false],
      [round.toBase58(), false, true],
    ]);
    expect(Buffer.from(ix.data)).toEqual(sha('global:cancel_round').subarray(0, 8));
  });

  test("close_round: round, opener (rent), config, vault, veiled's Treasury USDC, SPL Token", () => {
    const round = ROUND('SOL', 1_800_000_000);
    const vault = pda([enc('vault')]);
    const ix = venue.closeRound({ round, opener: keeper, vault });
    expect(TREASURY.toBase58()).toBe('CpNd5VxBvNnvbmF4wGQiZgN2uyc9m2TNCiLPM6jLgw85');
    expect(meta(ix)).toEqual([
      [round.toBase58(), false, true],
      [keeper.toBase58(), false, true],
      [CONFIG.toBase58(), false, false],
      [vault.toBase58(), false, true],
      [TREASURY.toBase58(), false, true],
      [TOKEN.toBase58(), false, false],
    ]);
    expect(Buffer.from(ix.data)).toEqual(sha('global:close_round').subarray(0, 8));
  });

  test('the SDK derivations the keeper uses match the independent ones', () => {
    expect(venue.config.equals(CONFIG)).toBe(true);
    expect(venue.feedAddress('BTC').equals(FEED('BTC'))).toBe(true);
    expect(venue.roundAddress('BTC', 1_800_000_300).equals(ROUND('BTC', 1_800_000_300))).toBe(true);
  });

  test('a missing, extra or wrongly fixed account is an error, never a silently wrong instruction', () => {
    const round = ROUND('SOL', 1_800_000_000);
    expect(() => venue.build('settle_round', {}, { round })).toThrow(/price_update is missing/);
    expect(() => venue.build('settle_round', {}, { round, price_update: sol, oracle: sol })).toThrow(/no account oracle/);
    expect(() => venue.build('close_round', {}, { round, opener: keeper, config: CONFIG, vault: sol, treasury: keeper })).toThrow(/treasury must be/);
    expect(() => venue.openRound({ opener: keeper, symbol: 'S O L', openTs: 300, priceAccount: sol })).toThrow(/invalid symbol/);
    expect(() => venue.openRound({ opener: keeper, symbol: 'SOL', openTs: 0, priceAccount: sol })).toThrow(/openTs/);
  });
});

describe('accounts', () => {
  test('account discriminators are sha256("account:<Name>")[..8]', () => {
    for (const name of ['TurboFeed', 'TurboRound', 'VenueConfig'] as const) {
      expect(Buffer.from(venue.accountDiscriminator(name))).toEqual(sha(`account:${name}`).subarray(0, 8));
    }
  });

  test('decodes a TurboRound built with the coder', async () => {
    const chain = new FakeChain(venue, new FakeClock(0));
    const address = await chain.putRound({
      symbol: 'SOL', openTs: 1_800_000_000, priceAccount: new PublicKey(SOL_PRICE_ACCOUNT), feedId: SOL_FEED_ID,
      status: TURBO_RESOLVED, winner: TURBO_UP, closeWindow: 60, baselinePrice: 7_220_847_169n, baselineConf: 4_538_331n,
      baselineExpo: -8, baselinePublishTime: 1_799_999_990, poolUp: 3_000_000n, poolDown: 1_000_000n, feePot: 20_100n,
      betsUp: 3, betsDown: 1, closePrice: 7_300_000_000n, closePublishTime: 1_800_000_302, payoutPool: 4_000_000n,
      winningStake: 3_000_000n, claimedUp: 1_000_000n, paidOut: 1_333_333n, settledAt: 1_800_000_305,
    });
    const acc = chain.accounts.get(address.toBase58())!;
    expect(acc.data.length).toBe(TURBO_ROUND_SIZE);
    expect(Buffer.from(acc.data.subarray(0, 8))).toEqual(sha('account:TurboRound').subarray(0, 8));
    const r = venue.decodeRound(address, acc.data);
    const rid = roundIdOf('SOL', 1_800_000_000);
    expect(r).toMatchObject({
      status: TURBO_RESOLVED, winner: TURBO_UP, symbol: 'SOL', feedId: SOL_FEED_ID, closeWindow: 60,
      baselinePrice: 7_220_847_169n, baselineConf: 4_538_331n, baselineExpo: -8, baselinePublishTime: 1_799_999_990,
      openTs: 1_800_000_000, closeTs: 1_800_000_300, bettingDeadline: 1_800_000_240, poolUp: 3_000_000n, poolDown: 1_000_000n,
      feePot: 20_100n, betsUp: 3, betsDown: 1, closePrice: 7_300_000_000n, closePublishTime: 1_800_000_302,
      payoutPool: 4_000_000n, winningStake: 3_000_000n, claimedUp: 1_000_000n, claimedDown: 0n, paidOut: 1_333_333n,
      settledAt: 1_800_000_305,
    });
    expect(Buffer.from(r.roundId)).toEqual(rid);
    expect(r.assetId).toBe(assetIdFromHash(rid));
    // asset_id sits right after the discriminator, where veiled's market_id_of reads it (u64 LE).
    expect(Buffer.from(acc.data).readBigUInt64LE(8)).toBe(r.assetId);
    expect(r.priceAccount.toBase58()).toBe(SOL_PRICE_ACCOUNT);
    expect(r.opener.equals(chain.payer)).toBe(true);
    expect(outstanding(r)).toBe(2_000_000n);
  });

  test('a round at the wrong address, of the wrong size or with a foreign discriminator is refused', async () => {
    const chain = new FakeChain(venue, new FakeClock(0));
    const address = await chain.putRound({ symbol: 'SOL', openTs: 1_800_000_000, priceAccount: PROGRAM, feedId: SOL_FEED_ID });
    const data = chain.accounts.get(address.toBase58())!.data;
    expect(() => venue.decodeRound(ROUND('SOL', 1_800_000_300), data)).toThrow(VenueDecodeError);
    expect(() => venue.decodeRound(address, data.subarray(0, 300))).toThrow(/344/);
    const feedBytes = Uint8Array.from(data);
    feedBytes.set(sha('account:TurboFeed').subarray(0, 8), 0);
    expect(() => venue.decodeRound(address, feedBytes)).toThrow();
  });

  test('decodes a TurboFeed built with the coder, and refuses out-of-range settings', async () => {
    const chain = new FakeChain(venue, new FakeClock(0));
    const address = await chain.putFeed({ symbol: 'BTC', priceAccount: '4cSM2e6rvbGQUFiJbqytoVMi5GgghSMr8LwVrT9VPSPo', feedId: SOL_FEED_ID, closeWindow: 150 });
    const data = chain.accounts.get(address.toBase58())!.data;
    expect(data.length).toBe(TURBO_FEED_SIZE);
    expect(venue.decodeFeed(address, data)).toMatchObject({ symbol: 'BTC', duration: 300, closeWindow: 150, enabled: true, feedId: SOL_FEED_ID });
    expect(() => venue.decodeFeed(FEED('SOL'), data)).toThrow(/not the feed PDA/);
    const bad = await venue.coder.accounts.encode('TurboFeed', {
      bump: 1, symbol_len: 3, symbol: [...enc('BTC'), ...new Array(13).fill(0)], price_account: PROGRAM, feed_id: new Array(32).fill(1),
      duration: new BN(30), close_window: new BN(60), enabled: true, reserved: new Array(32).fill(0),
    });
    expect(() => venue.decodeFeed(address, bad)).toThrow(/duration 30/);
  });

  test('close_window floors: 20 s for a Chainlink feed (feed_id = the price account bytes), 60 s for Pyth', async () => {
    const chain = new FakeChain(venue, new FakeClock(0));
    const clEth = '669U43LNHx7LsVj95uYksnhXUfWKDsdzVqev3V4Jpw3P';
    const clFeed = Buffer.from(new PublicKey(clEth).toBytes()).toString('hex');
    const decode = async (p: { priceAccount: string; feedId: string; closeWindow: number }) => {
      const address = await chain.putFeed({ symbol: 'ETH', ...p });
      return venue.decodeFeed(address, chain.accounts.get(address.toBase58())!.data);
    };
    expect(await decode({ priceAccount: clEth, feedId: clFeed, closeWindow: 30 })).toMatchObject({ closeWindow: 30, feedId: clFeed });
    expect((await decode({ priceAccount: clEth, feedId: clFeed, closeWindow: 20 })).closeWindow).toBe(20);
    await expect(decode({ priceAccount: clEth, feedId: clFeed, closeWindow: 19 })).rejects.toThrow(/close_window 19/);
    await expect(decode({ priceAccount: SOL_PRICE_ACCOUNT, feedId: SOL_FEED_ID, closeWindow: 30 })).rejects.toThrow(/close_window 30/);
    await expect(decode({ priceAccount: clEth, feedId: SOL_FEED_ID, closeWindow: 30 })).rejects.toThrow(/close_window 30/);
  });
});

describe('the close rule (turbo/state.rs outstanding, instructions.rs close_round)', () => {
  const base = {
    status: TURBO_RESOLVED, winner: TURBO_UP, poolUp: 1_000n, poolDown: 500n, claimedUp: 0n, claimedDown: 0n,
    closeTs: 1_000, settledAt: 1_010,
  };
  const view = (over: Partial<typeof base>) => ({ ...base, ...over }) as unknown as Parameters<typeof closable>[0];

  test('resolved: only the winning side is owed', () => {
    expect(outstanding(view({}))).toBe(1_000n);
    expect(outstanding(view({ claimedUp: 1_000n }))).toBe(0n);
    expect(outstanding(view({ winner: TURBO_DOWN, claimedDown: 500n }))).toBe(0n);
  });
  test('cancelled: both sides are owed their refunds', () => {
    expect(outstanding(view({ status: TURBO_CANCELLED, claimedUp: 1_000n }))).toBe(500n);
    expect(outstanding(view({ status: TURBO_CANCELLED, claimedUp: 1_000n, claimedDown: 500n }))).toBe(0n);
  });
  test('active rounds owe nothing yet and are never closable', () => {
    expect(outstanding(view({ status: TURBO_ACTIVE }))).toBeNull();
    expect(closable(view({ status: TURBO_ACTIVE }), 10 ** 9)).toBe(false);
  });
  test('closable once nothing is owed and now > close_ts, or 30 days after settled_at', () => {
    expect(closable(view({ claimedUp: 1_000n }), 1_011)).toBe(true);
    expect(closable(view({ claimedUp: 1_000n, closeTs: 1_011 }), 1_011)).toBe(false);
    expect(closable(view({}), 1_010 + CLAIM_TIMEOUT - 1)).toBe(false);
    expect(closable(view({}), 1_010 + CLAIM_TIMEOUT)).toBe(true);
  });
});
