// The launch graduation crank against a fake clock and the fake chain (test/helpers/fake-chain.ts applies
// `graduate_launch` with the program's rules): one send per eligible launch, none for each reason it is not, a lost
// race logged once and never retried, the pause, a low balance, the switch, and the turbo keeper alongside. No network.
import { createHash } from 'node:crypto';
import { Keypair, PublicKey, SystemProgram } from '@solana/web3.js';
import { beforeEach, describe, expect, test } from 'vitest';
import type { Chain } from '../src/chain.js';
import { Keeper } from '../src/keeper.js';
import {
  GRADUATE_DEADLINE_MARGIN, GRADUATE_MIN_BALANCE, Graduator, createGraduator, withGraduation,
} from '../src/launches.js';
import { memoryLogger } from '../src/log.js';
import {
  LAUNCH_ACCOUNT_BYTES, LAUNCH_CANCELLED, LAUNCH_FUNDING, LAUNCH_GRADUATED, PAUSE_CREATE, decodeLaunch, graduateLaunchIx,
  launchAccountDiscriminator,
} from '../src/sdk.js';
import { Venue } from '../src/venue.js';
import { FakeChain, FakeClock } from './helpers/fake-chain.js';
import { SOL_FEED_ID, SOL_PRICE_ACCOUNT } from './helpers/pyth.js';

const PROGRAM = new PublicKey('8SBHdDfBtEo9BniaiM7oi5gJFdVK2W5rZxYBjnknqNos');
/** A 5-minute boundary, as in keeper.test.ts. */
const T0 = 1_800_000_000;
const ID = 4_242_424_242n;
const OTHER_ID = 5_151_515_151n;

const sha = (s: string) => createHash('sha256').update(s).digest();
const enc = (s: string) => Buffer.from(s, 'utf8');
const u64le = (v: bigint) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(v);
  return b;
};
// Independent derivations (constants.rs, launch/constants.rs).
const pda = (seeds: Uint8Array[]) => PublicKey.findProgramAddressSync(seeds, PROGRAM)[0];
const CONFIG = pda([enc('venue')]);
const LAUNCH = (id: bigint) => pda([enc('launch'), u64le(id)]);
const MARKET = (id: bigint) => pda([enc('market'), u64le(id)]);

let venue: Venue;
let clock: FakeClock;
let chain: FakeChain;
let log: ReturnType<typeof memoryLogger>;
let g: Graduator;

/** The chain the crank reads, with a hook after the scan (someone acting between the scan and the send). */
function readChain(afterScan?: () => Promise<void> | void): Chain & { scans: Array<{ discriminator: number[]; dataSize: number }> } {
  const scans: Array<{ discriminator: number[]; dataSize: number }> = [];
  return {
    scans,
    getAccounts: (keys) => chain.getAccounts(keys),
    getBalance: () => chain.getBalance(),
    subscribe: (key, cb) => chain.subscribe(key, cb),
    async getProgramAccounts(programId, discriminator, dataSize) {
      scans.push({ discriminator: [...discriminator], dataSize });
      const out = await chain.getProgramAccounts(programId, discriminator, dataSize);
      if (afterScan) await afterScan();
      return out;
    },
  };
}

function makeGraduator(c: Pick<Chain, 'getAccounts' | 'getProgramAccounts' | 'getBalance'> = chain) {
  g = new Graduator({ chain: c, sender: chain, venue, clock, log, everySec: 15 });
  return g;
}

/** Another signer's graduate_launch, applied with the program's rules. */
async function otherGraduates(id = ID) {
  const other = Keypair.generate().publicKey;
  await chain.apply('graduate_launch', {}, graduateLaunchIx({ payer: other, marketId: id, programId: PROGRAM }), other);
}

async function rounds(times: number[]) {
  for (const t of times) {
    clock.set(t);
    await g.round();
  }
}

const logged = (msg: string) => log.entries.filter((e) => e.msg === msg);
const crankWarnings = () => log.entries.filter((e) => e.level === 'warn' || e.level === 'error');

beforeEach(async () => {
  venue = new Venue(PROGRAM);
  clock = new FakeClock(T0);
  chain = new FakeChain(venue, clock);
  log = memoryLogger();
  await chain.putConfig();
  makeGraduator();
});

describe('graduate_launch', () => {
  test('the SDK builder against the keeper IDL: discriminator, accounts (PDAs derived independently), no args', () => {
    const payer = Keypair.generate().publicKey;
    const ix = graduateLaunchIx({ payer, marketId: ID, programId: PROGRAM });
    expect(ix.programId.equals(PROGRAM)).toBe(true);
    expect([...ix.data]).toEqual([...sha('global:graduate_launch').subarray(0, 8)]);
    expect([...venue.instructionDiscriminator('graduate_launch')]).toEqual([49, 31, 22, 11, 201, 190, 128, 183]);
    expect(venue.coder.instruction.decode(Buffer.from(ix.data))?.name).toBe('graduate_launch');
    expect(ix.keys.map((k) => [k.pubkey.toBase58(), k.isSigner, k.isWritable])).toEqual([
      [payer.toBase58(), true, true],
      [CONFIG.toBase58(), false, false],
      [LAUNCH(ID).toBase58(), false, true],
      [MARKET(ID).toBase58(), false, true],
      [SystemProgram.programId.toBase58(), false, false],
    ]);
  });

  test("a Launch encoded by the IDL's coder is the SDK's layout: 190 bytes, its discriminator, every field", async () => {
    const address = await chain.putLaunch({ marketId: ID, pledged: [70_000_000n, 30_000_000n], pledgeCount: 5 });
    expect(address.equals(LAUNCH(ID))).toBe(true);
    const data = chain.accounts.get(address.toBase58())!.data;
    expect(data.length).toBe(LAUNCH_ACCOUNT_BYTES);
    expect([...data.subarray(0, 8)]).toEqual([...sha('account:Launch').subarray(0, 8)]);
    expect([...launchAccountDiscriminator()]).toEqual([...sha('account:Launch').subarray(0, 8)]);
    expect(Buffer.from(data.subarray(8, 16)).readBigUInt64LE()).toBe(ID);
    expect(decodeLaunch(data)).toMatchObject({
      marketId: ID, status: LAUNCH_FUNDING, fundingDeadline: BigInt(T0 + 3_600), threshold: 100_000_000n,
      pledged: [70_000_000n, 30_000_000n], pledgeCount: 5, graduatedAt: 0n, launchFee: 0n,
    });
  });
});

describe('graduation', () => {
  test('an eligible launch: one graduate_launch, signed and paid by the keeper key; then nothing more', async () => {
    const c = readChain();
    makeGraduator(c);
    await chain.putLaunch({ marketId: ID });
    expect(await g.round()).toBe(1);
    // Read from the chain: the Launch discriminator and its 190 bytes.
    expect(c.scans).toEqual([{ discriminator: [...sha('account:Launch').subarray(0, 8)], dataSize: 190 }]);
    const sent = chain.sentOf('graduate_launch');
    expect(sent).toHaveLength(1);
    expect(sent[0]!.action).toBe('graduate');
    expect(sent[0]!.ix.keys[0]!.pubkey.equals(chain.payer)).toBe(true);
    expect(sent[0]!.ix.keys[0]!.isSigner).toBe(true);
    expect(sent[0]!.ix.keys[2]!.pubkey.equals(LAUNCH(ID))).toBe(true);
    expect(sent[0]!.ix.keys[3]!.pubkey.equals(MARKET(ID))).toBe(true);
    expect(chain.launch(LAUNCH(ID))).toMatchObject({ status: LAUNCH_GRADUATED, graduatedAt: BigInt(T0), launchFee: 5_000_000n });
    expect(chain.accounts.get(MARKET(ID).toBase58())?.data.length).toBe(472);
    expect(g.counts).toEqual({ graduated: 1, lostRace: 0, failed: 0, missed: 0 });

    await rounds([T0 + 15, T0 + 30, T0 + 45]);
    expect(chain.sent).toHaveLength(1);
    expect(logged('graduated')).toHaveLength(1);
    expect(crankWarnings()).toEqual([]);
    const h = g.health();
    expect(h).toMatchObject({
      enabled: true, everySec: 15, funding: 0, eligible: 0, paused: false, lastError: null, warnings: [],
      lastRound: { at: T0 + 45, ok: true, error: null },
      balance: { lamports: 2_000_000_000, low: false },
      lastGraduation: { marketId: ID.toString(), launch: LAUNCH(ID).toBase58(), market: MARKET(ID).toBase58(), at: T0, signature: 'sig-1', by: 'keeper' },
    });
  });

  test('several launches: each eligible one once, in the same pass', async () => {
    await chain.putLaunch({ marketId: ID });
    await chain.putLaunch({ marketId: OTHER_ID, pledged: [20_000_000n, 300_000_000n] });
    await chain.putLaunch({ marketId: 777n, pledged: [10_000_000n, 20_000_000n] }); // below its threshold
    expect(await g.round()).toBe(2);
    expect(chain.sentOf('graduate_launch').map((s) => s.ix.keys[2]!.pubkey.toBase58()).sort()).toEqual([LAUNCH(ID), LAUNCH(OTHER_ID)].map((k) => k.toBase58()).sort());
    expect(g.health()).toMatchObject({ funding: 3, eligible: 2 });
    await g.round();
    expect(chain.sent).toHaveLength(2);
    expect(g.health()).toMatchObject({ funding: 1, eligible: 0 });
  });

  test(`sends up to ${GRADUATE_DEADLINE_MARGIN + 1} s before the funding deadline`, async () => {
    await chain.putLaunch({ marketId: ID, fundingDeadline: BigInt(T0 + GRADUATE_DEADLINE_MARGIN + 1) });
    expect(await g.round()).toBe(1);
  });
});

describe('not eligible: nothing sent', () => {
  const cases: Array<[string, () => Promise<void>, string | null]> = [
    ['below the threshold', async () => void (await chain.putLaunch({ marketId: ID, pledged: [50_000_000n, 40_000_000n] })), 'below_threshold'],
    ['one side under 5 % of the total', async () => void (await chain.putLaunch({ marketId: ID, pledged: [97_000_000n, 3_000_000n] })), 'side_below_min'],
    [`within ${GRADUATE_DEADLINE_MARGIN} s of the funding deadline`, async () => void (await chain.putLaunch({ marketId: ID, fundingDeadline: BigInt(T0 + GRADUATE_DEADLINE_MARGIN) })), 'deadline_near'],
    ['past the funding deadline (expired)', async () => void (await chain.putLaunch({ marketId: ID, fundingDeadline: BigInt(T0) })), null],
    ['creation paused (PAUSE_CREATE)', async () => {
      await chain.putConfig(PAUSE_CREATE);
      await chain.putLaunch({ marketId: ID });
    }, 'paused'],
    ['cancelled by the admin', async () => void (await chain.putLaunch({ marketId: ID, status: LAUNCH_CANCELLED })), null],
    ['already graduated', async () => {
      await chain.putLaunch({ marketId: ID });
      await otherGraduates();
    }, null],
    ['its Market exists (a direct MKT_CREATE of the same text)', async () => {
      await chain.putLaunch({ marketId: ID });
      chain.putMarket(ID);
    }, 'market_exists'],
  ];
  test.each(cases)('%s', async (_name, setup, why) => {
    await setup();
    await rounds([T0, T0 + 15, T0 + 30, T0 + 45]);
    expect(chain.sent).toEqual([]);
    expect(g.counts).toEqual({ graduated: 0, lostRace: 0, failed: 0, missed: 0 });
    const waiting = logged('graduate waiting');
    // Why it waits, once, not every pass.
    expect(waiting.map((e) => e.fields.why)).toEqual(why ? [why] : []);
    expect(g.health().eligible).toBe(0);
  });

  test('every one of those is a refusal of the program too (the fake applies its rules)', async () => {
    const payer = chain.payer;
    const refusal = async () => {
      try {
        await chain.apply('graduate_launch', {}, graduateLaunchIx({ payer, marketId: ID, programId: PROGRAM }), payer);
        return null;
      } catch (e) {
        return (e as Error).message;
      }
    };
    await chain.putLaunch({ marketId: ID, pledged: [50_000_000n, 40_000_000n] });
    expect(await refusal()).toBe('LaunchBelowThreshold');
    await chain.putLaunch({ marketId: ID, pledged: [97_000_000n, 3_000_000n] });
    expect(await refusal()).toBe('LaunchSideTooSmall');
    await chain.putLaunch({ marketId: ID, fundingDeadline: BigInt(T0) });
    expect(await refusal()).toBe('LaunchExpired');
    await chain.putLaunch({ marketId: ID, status: LAUNCH_CANCELLED });
    expect(await refusal()).toBe('LaunchNotFunding');
    await chain.putLaunch({ marketId: ID });
    await chain.putConfig(PAUSE_CREATE);
    expect(await refusal()).toBe('Paused');
    await chain.putConfig();
    chain.putMarket(ID);
    expect(await refusal()).toBe('MarketExists');
  });
});

describe('races', () => {
  test('graduated by someone else between the scan and the send: nothing sent, logged once', async () => {
    await chain.putLaunch({ marketId: ID });
    let first = true;
    makeGraduator(readChain(async () => {
      if (!first) return;
      first = false;
      await otherGraduates();
    }));
    await rounds([T0, T0 + 15, T0 + 30]);
    expect(chain.sent).toEqual([]);
    expect(logged('graduate: someone else graduated it first')).toHaveLength(1);
    expect(g.counts).toEqual({ graduated: 0, lostRace: 1, failed: 0, missed: 0 });
    expect(g.health().lastGraduation).toMatchObject({ marketId: ID.toString(), signature: null, by: 'other', at: T0 });
  });

  test('graduated by someone else just before the read that precedes the send: nothing sent, logged once', async () => {
    await chain.putLaunch({ marketId: ID });
    let reads = 0;
    makeGraduator({
      getProgramAccounts: (...a) => chain.getProgramAccounts(...a),
      getBalance: () => chain.getBalance(),
      async getAccounts(keys) {
        // The pass's read (config, launches, markets) is the first; the read just before the send is the second.
        if (++reads === 2) await otherGraduates();
        return chain.getAccounts(keys);
      },
    });
    await rounds([T0, T0 + 15, T0 + 30]);
    expect(reads).toBe(2); // then the scan sees it graduated: no read for it any more
    expect(chain.sent).toEqual([]);
    expect(logged('graduate: someone else graduated it first')).toHaveLength(1);
    expect(g.counts).toEqual({ graduated: 0, lostRace: 1, failed: 0, missed: 0 });
  });

  test('another graduation lands just before ours: the program refuses; logged once, not an error, never retried', async () => {
    await chain.putLaunch({ marketId: ID });
    chain.beforeSend = async (_req, name) => {
      if (name !== 'graduate_launch') return;
      chain.beforeSend = null;
      await otherGraduates();
    };
    await rounds([T0, T0 + 15, T0 + 30, T0 + 45, T0 + 60, T0 + 300]);
    const sent = chain.sentOf('graduate_launch');
    expect(sent).toHaveLength(1);
    expect(sent[0]!.result).toMatchObject({ ok: false, stage: 'simulate', code: 'LaunchNotFunding' });
    expect(logged('graduate: someone else graduated it first')).toHaveLength(1);
    expect(logged('graduate: someone else graduated it first')[0]!.fields.refused).toBe('LaunchNotFunding');
    expect(logged('graduate not done')).toEqual([]);
    expect(crankWarnings()).toEqual([]);
    expect(g.counts).toEqual({ graduated: 0, lostRace: 1, failed: 0, missed: 0 });
    expect(g.health()).toMatchObject({ lastError: null, warnings: [], lastGraduation: { by: 'other', signature: null } });
  });

  test('both simulations pass and ours lands second (failed on chain, LaunchNotFunding): a lost race, once', async () => {
    await chain.putLaunch({ marketId: ID });
    chain.beforeSend = async () => {
      chain.beforeSend = null;
      await otherGraduates();
    };
    chain.failNext.push({ stage: 'confirm', error: '{"InstructionError":[2,{"Custom":6142}]}', code: 'LaunchNotFunding' });
    await rounds([T0, T0 + 15, T0 + 30]);
    expect(chain.sent).toHaveLength(1);
    expect(g.counts).toEqual({ graduated: 0, lostRace: 1, failed: 0, missed: 0 });
    expect(logged('graduate: someone else graduated it first')).toHaveLength(1);
  });

  test('not confirmed in time, and graduated when read back: neither ours nor a lost race for sure; not retried', async () => {
    await chain.putLaunch({ marketId: ID });
    chain.beforeSend = async () => {
      chain.beforeSend = null;
      await otherGraduates();
    };
    chain.failNext.push({ stage: 'confirm', error: 'not confirmed within 60 s' });
    await rounds([T0, T0 + 15, T0 + 30]);
    expect(chain.sent).toHaveLength(1);
    expect(g.counts).toEqual({ graduated: 0, lostRace: 0, failed: 0, missed: 0 });
    expect(g.health().lastGraduation).toMatchObject({ by: 'unknown', signature: null });
    expect(logged('graduate: not confirmed, but the launch is graduated (by this transaction or another)')).toHaveLength(1);
  });

  test('a market of its text created just before ours (MarketExists): noted once, not failed, not retried', async () => {
    await chain.putLaunch({ marketId: ID });
    chain.beforeSend = () => {
      chain.beforeSend = null;
      chain.putMarket(ID);
    };
    await rounds([T0, T0 + 15, T0 + 30, T0 + 45]);
    expect(chain.sent).toHaveLength(1);
    expect(chain.sent[0]!.result).toMatchObject({ ok: false, code: 'MarketExists' });
    expect(g.counts).toEqual({ graduated: 0, lostRace: 0, failed: 0, missed: 0 });
    expect(logged('graduate waiting').map((e) => e.fields.why)).toEqual(['market_exists']);
    expect(chain.launch(LAUNCH(ID))!.status).toBe(LAUNCH_FUNDING);
  });
});

describe('failures, pause, balance', () => {
  test('a send that fails for another reason: counted, in /health, retried after 15 s, 30 s, 60 s', async () => {
    await chain.putLaunch({ marketId: ID });
    for (let i = 0; i < 3; i++) chain.failNext.push({ stage: 'send', error: 'connection reset' });
    for (let t = T0; t <= T0 + 120; t += 5) {
      clock.set(t);
      await g.round();
    }
    expect(chain.sentOf('graduate_launch').map((s) => s.at)).toEqual([T0, T0 + 15, T0 + 45, T0 + 105]);
    expect(g.counts).toEqual({ graduated: 1, lostRace: 0, failed: 3, missed: 0 });
    expect(logged('graduate not done')).toHaveLength(3);
    expect(g.health()).toMatchObject({
      lastError: { marketId: ID.toString(), at: T0 + 45, stage: 'send', error: 'connection reset', code: null },
      lastGraduation: { at: T0 + 105, by: 'keeper', signature: 'sig-4' },
    });
  });

  test('paused: nothing sent while PAUSE_CREATE is set, /health says so; graduates once unpaused', async () => {
    await chain.putConfig(PAUSE_CREATE);
    await chain.putLaunch({ marketId: ID });
    await rounds([T0, T0 + 15]);
    expect(chain.sent).toEqual([]);
    expect(g.health()).toMatchObject({ paused: true, funding: 1, eligible: 0, warnings: ['market creation is paused on the venue (no graduations)'] });
    await chain.putConfig();
    await rounds([T0 + 30]);
    expect(chain.sentOf('graduate_launch')).toHaveLength(1);
    expect(g.health()).toMatchObject({ paused: false, warnings: [] });
  });

  test('a low balance: nothing sent, /health warns (and is not ok), logged once; graduates once funded', async () => {
    await chain.putLaunch({ marketId: ID });
    chain.balance = GRADUATE_MIN_BALANCE - 1;
    await rounds([T0, T0 + 15, T0 + 30]);
    expect(chain.sent).toEqual([]);
    expect(logged('launch graduation held: keeper balance below 0.01 SOL')).toHaveLength(1);
    const h = g.health();
    expect(h).toMatchObject({ eligible: 1, balance: { lamports: GRADUATE_MIN_BALANCE - 1, low: true } });
    expect(h.warnings).toEqual(['launch graduation held: keeper balance below 0.01 SOL']);
    const all = withGraduation({ ok: true, warnings: [] as string[], keeper: 'k' }, h);
    expect(all).toMatchObject({ ok: false, warnings: ['launch graduation held: keeper balance below 0.01 SOL'], keeper: 'k', launches: { enabled: true } });

    chain.balance = 2_000_000_000;
    await rounds([T0 + 45]);
    expect(chain.sentOf('graduate_launch')).toHaveLength(1);
    expect(g.health()).toMatchObject({ balance: { low: false }, warnings: [] });
  });

  test('an eligible launch left ungraduated past its deadline is counted missed, once', async () => {
    await chain.putLaunch({ marketId: ID, fundingDeadline: BigInt(T0 + 60) });
    chain.balance = 0;
    await rounds([T0, T0 + 15, T0 + 30, T0 + 45, T0 + 60, T0 + 75, T0 + 90]);
    expect(chain.sent).toEqual([]);
    expect(g.counts.missed).toBe(1);
    expect(logged('launch expired before it was graduated: pledgers withdraw')).toHaveLength(1);
    expect(g.health()).toMatchObject({ funding: 0, eligible: 0, warnings: [] });
  });

  test('dry run: simulated and logged once per launch, nothing graduated', async () => {
    chain.dryRun = true;
    await chain.putLaunch({ marketId: ID });
    await rounds([T0, T0 + 15, T0 + 30]);
    expect(chain.sentOf('graduate_launch')).toHaveLength(1);
    expect(chain.sent[0]!.result).toMatchObject({ ok: true, dryRun: true });
    expect(g.counts.graduated).toBe(0);
    expect(chain.launch(LAUNCH(ID))!.status).toBe(LAUNCH_FUNDING);
  });

  test('the RPC failing: the pass is reported in /health and logged once per error, and recovers', async () => {
    await chain.putLaunch({ marketId: ID });
    let down = true;
    makeGraduator({
      getAccounts: (keys) => chain.getAccounts(keys),
      getBalance: () => chain.getBalance(),
      getProgramAccounts: async (...a) => {
        if (down) throw new Error('fetch failed');
        return chain.getProgramAccounts(...a);
      },
    });
    await rounds([T0, T0 + 15, T0 + 30]);
    expect(chain.sent).toEqual([]);
    expect(logged('launch round failed')).toHaveLength(1);
    expect(g.health()).toMatchObject({ lastRound: { at: T0 + 30, ok: false, error: 'fetch failed' }, warnings: ['last launch round failed'] });
    down = false;
    await rounds([T0 + 45]);
    expect(chain.sentOf('graduate_launch')).toHaveLength(1);
    expect(g.health()).toMatchObject({ lastRound: { ok: true }, warnings: [] });
  });
});

describe('the switch, and the turbo keeper alongside', () => {
  test('KEEPER_GRADUATE=0: no crank, nothing graduated, /health says disabled', async () => {
    await chain.putLaunch({ marketId: ID });
    expect(createGraduator({ enabled: false, everySec: 15 }, { chain, sender: chain, venue, log })).toBeNull();
    const keeper = new Keeper({ chain, sender: chain, venue, clock, log });
    await keeper.discover();
    for (let t = T0; t <= T0 + 60; t += 2) {
      clock.set(t);
      await keeper.tick();
      await keeper.idle();
    }
    expect(chain.sentOf('graduate_launch')).toEqual([]);
    const h = withGraduation(keeper.health(), null);
    expect(h.launches).toEqual({ enabled: false });
    expect(h.warnings).toEqual(keeper.health().warnings);

    const on = createGraduator({ enabled: true, everySec: 30 }, { chain, sender: chain, venue, log, clock })!;
    expect(on.health().everySec).toBe(30);
    expect(await on.round()).toBe(1);
  });

  test('turbo unchanged: the keeper opens its round as before and sends only turbo; the crank only graduate_launch', async () => {
    await chain.putFeed({ symbol: 'SOL', priceAccount: SOL_PRICE_ACCOUNT, feedId: SOL_FEED_ID, duration: 300, closeWindow: 60 });
    chain.setPrice(SOL_PRICE_ACCOUNT, { feedId: SOL_FEED_ID, publishTime: T0 - 4 });
    await chain.putLaunch({ marketId: ID });
    const keeper = new Keeper({ chain, sender: chain, venue, clock, log });
    await keeper.discover();
    await keeper.tick();
    await keeper.idle();
    await g.round();
    expect(chain.sent.map((s) => [s.action, s.name])).toEqual([['open', 'open_round'], ['graduate', 'graduate_launch']]);
    expect(keeper.counts).toEqual({ opened: 1, settled: 0, cancelled: 0, closed: 0, failed: 0, skipped: 0 });
    await keeper.discover(); // the Launch and the new Market are not turbo accounts
    const h = withGraduation(keeper.health(), g.health());
    expect(h).toMatchObject({
      ok: true, warnings: [], rounds: { tracked: 1, active: 1 }, counts: { opened: 1 },
      launches: { enabled: true, counts: { graduated: 1 } },
    });
    expect(h.feeds[0]!.lastOpenedRound).toMatchObject({ openTs: T0, by: 'keeper', signature: 'sig-1' });
  });
});
