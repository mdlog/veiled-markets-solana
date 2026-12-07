// The evidence pot opener against the fake chain (test/helpers/evidence-fake.ts applies `open_evidence_pot` with the
// program's rules: one pot per market, the subsidy out of the admin's USDC): which listed markets get a pot, with which
// terms, and the bounds on what it spends (per round, per day, the admin's mUSDC and SOL); a pot someone else opened,
// a key that is not the admin, a failed open retried after an hour, the dry run; the config. No network.
import { Keypair, LAMPORTS_PER_SOL, PublicKey } from '@solana/web3.js';
import { beforeEach, describe, expect, test } from 'vitest';
import { ConfigError, DEFAULT_POT_JUDGE, loadConfig, loadPotOpenerConfig } from '../src/config.js';
import { memoryLogger } from '../src/log.js';
import {
  POT_DEFAULTS, POT_RETRY_AFTER, PotOpener, type ListedMarket, type PotTerms, associatedTokenAccount, equalSplit,
  fetchListedMarkets, potCandidates, potSkip,
} from '../src/pot-opener.js';
import { evidencePotAddress } from '../src/sdk.js';
import { FakeEvidenceChain, STATUS, USDC_MINT, venue } from './helpers/evidence-fake.js';

const NOW = 1_800_000_000;
const HOUR = 3_600;
const JUDGE = new PublicKey(DEFAULT_POT_JUDGE);
const M = (n: number) => 1_000_000_000_000_000n + BigInt(n);

const listed = (id: bigint, o: Partial<ListedMarket> = {}): ListedMarket => ({
  market_id: id.toString(), status: 'active', phase: 'trading', listed: true, n: 2, close_ts: NOW + 48 * HOUR,
  created_at: NOW - 1_000 + Number(id % 1_000n), standards: { status: 'passed' }, ...o,
});

describe('which listed markets want a pot', () => {
  test('listed, passed the standards, trading, 2 to 4 outcomes and at least the window left', () => {
    const w = 6 * HOUR;
    expect(potSkip(listed(M(1)), NOW, w)).toBeNull();
    expect(potSkip(listed(M(1), { n: 4 }), NOW, w)).toBeNull();
    expect(potSkip(listed(M(1), { listed: false }), NOW, w)).toBe('unlisted');
    expect(potSkip(listed(M(1), { market_id: 'abc' }), NOW, w)).toBe('unlisted');
    expect(potSkip(listed(M(1), { standards: { status: 'unchecked' } }), NOW, w)).toBe('standards');
    expect(potSkip(listed(M(1), { standards: null }), NOW, w)).toBe('standards');
    expect(potSkip(listed(M(1), { phase: 'closed' }), NOW, w)).toBe('not_trading');
    expect(potSkip(listed(M(1), { status: 'resolved', phase: 'resolved' }), NOW, w)).toBe('not_trading');
    expect(potSkip(listed(M(1), { n: 5 }), NOW, w)).toBe('outcomes');
    expect(potSkip(listed(M(1), { close_ts: NOW + w - 1 }), NOW, w)).toBe('closes_soon');
    expect(potSkip(listed(M(1), { close_ts: String(NOW + w) }), NOW, w)).toBeNull();
  });

  test('oldest first: by created_at, then by id', () => {
    const list = [listed(M(3), { created_at: 30 }), listed(M(1), { created_at: 10 }), listed(M(2), { created_at: 10 }), listed(M(9), { n: 9 })];
    expect(potCandidates(list, NOW, 6 * HOUR).map((m) => m.market_id)).toEqual([M(1), M(2), M(3)].map(String));
  });

  test('the admin\'s USDC account is its associated token account (as on devnet)', () => {
    const admin = new PublicKey('DcrXynXFRoyh1g5LHqPWHFGigXPTh2LuHYAm8ehXX29R');
    expect(associatedTokenAccount(admin, USDC_MINT).toBase58()).toBe('UEcbfce8RWHu39MvmTVJ26LHmMJr4PpAEsRojzACPp6');
  });

  test('the opening forecast is an equal split of 10,000 bps', () => {
    expect(equalSplit(2)).toEqual([5000, 5000]);
    expect(equalSplit(3)).toEqual([3334, 3333, 3333]);
    expect(equalSplit(4)).toEqual([2500, 2500, 2500, 2500]);
  });
});

describe('PotOpener', () => {
  let admin: Keypair;
  let chain: FakeEvidenceChain;
  let log: ReturnType<typeof memoryLogger>;
  let markets: ListedMarket[];
  let now: number;
  let terms: PotTerms;

  const usdcOf = (k: PublicKey) => Buffer.from(chain.accounts.get(associatedTokenAccount(k, USDC_MINT).toBase58())!.data).readBigUInt64LE(64);
  const opener = (o: Partial<PotTerms> = {}) => new PotOpener({
    markets: async () => markets, chain, sender: chain, venue, log, everySec: 600, now: () => now, terms: { ...terms, ...o },
  });
  async function market(id: bigint, o: { n?: number; status?: number; closeTs?: number } = {}, l: Partial<ListedMarket> = {}) {
    const closeTs = o.closeTs ?? NOW + 48 * HOUR;
    await chain.setMarket({ id, n: o.n ?? 2, status: o.status ?? STATUS.ACTIVE, closeTs, resolutionDeadline: closeTs + 2 * 86_400, metadataHash: new Uint8Array(32) });
    markets.push(listed(id, { n: o.n ?? 2, close_ts: closeTs, ...l }));
  }

  beforeEach(async () => {
    admin = Keypair.generate();
    chain = new FakeEvidenceChain(admin.publicKey, []);
    log = memoryLogger();
    markets = [];
    now = NOW;
    terms = { ...POT_DEFAULTS, judge: JUDGE };
    await chain.setConfig(USDC_MINT, admin.publicKey);
    chain.setWallet(admin.publicKey, 2 * LAMPORTS_PER_SOL);
    chain.setTokenAccount(associatedTokenAccount(admin.publicKey, USDC_MINT), admin.publicKey, 384_000_000n);
  });

  test('opens a pot on each due market with the devnet terms; the next round sends nothing', async () => {
    await market(M(1));
    await market(M(2), { n: 3, closeTs: NOW + 100 * HOUR });
    const o = opener();
    expect(await o.round()).toEqual([M(1), M(2)].map(String));
    const p1 = chain.pot(M(1));
    expect([p1.n, p1.judge.toBase58(), p1.funder.toBase58(), p1.stake, p1.subsidy, p1.cutoff, p1.forecast])
      .toEqual([2, JUDGE.toBase58(), admin.publicKey.toBase58(), 5_000_000n, 50_000_000n, NOW + 48 * HOUR, [5000, 5000, 0, 0]]);
    expect([chain.pot(M(2)).cutoff, chain.pot(M(2)).forecast]).toEqual([NOW + 100 * HOUR, [3334, 3333, 3333, 0]]);
    expect(usdcOf(admin.publicKey)).toBe(284_000_000n);
    expect(chain.sent.map((s) => [s.req.action, s.req.deadline])).toEqual([['open_pot', NOW + 48 * HOUR], ['open_pot', NOW + 100 * HOUR]]);
    expect(log.entries.filter((e) => e.msg === 'opened an evidence pot').map((e) => e.fields.marketId)).toEqual([M(1), M(2)].map(String));

    expect(await o.round()).toEqual([]);
    expect(chain.sent).toHaveLength(2);
    expect(o.health()).toMatchObject({ opened: 2, failed: 0, waiting: null, lastOpen: { marketId: M(2).toString(), pot: evidencePotAddress(M(2)).toBase58() } });
  });

  test('skips a market that has a pot already, or that the chain says no longer trades or closes too soon', async () => {
    await market(M(1));
    chain.setPot({ marketId: M(1) });
    await market(M(2), { status: STATUS.CLOSED });
    await market(M(3), { closeTs: NOW + HOUR }, { close_ts: NOW + 48 * HOUR }); // the API's copy is stale
    await market(M(4));
    expect(await opener().round()).toEqual([M(4).toString()]);
    expect(chain.sent).toHaveLength(1);
  });

  test('a listed market the API marks unchecked, unlisted or closing is never read or sent', async () => {
    await market(M(1), {}, { standards: { status: 'unchecked' } });
    await market(M(2), {}, { listed: false });
    await market(M(3), { closeTs: NOW + 5 * HOUR });
    const o = opener();
    expect(await o.round()).toEqual([]);
    expect(o.health().candidates).toBe(0);
    expect(chain.sent).toHaveLength(0);
  });

  test('at most POT_PER_ROUND a round: the rest in the next round', async () => {
    for (let i = 1; i <= 5; i++) await market(M(i));
    const o = opener();
    expect(await o.round()).toHaveLength(3);
    expect(await o.round()).toEqual([M(4), M(5)].map(String));
  });

  test('at most POT_PER_DAY in any 24 hours: then it waits, logged once, and opens again a day later', async () => {
    for (let i = 1; i <= 4; i++) await market(M(i), { closeTs: NOW + 72 * HOUR });
    const o = opener({ perDay: 2 });
    expect(await o.round()).toHaveLength(2);
    expect(await o.round()).toEqual([]);
    expect(await o.round()).toEqual([]);
    expect(log.entries.filter((e) => e.msg === 'evidence pots wait')).toEqual([expect.objectContaining({ fields: expect.objectContaining({ reason: 'daily_cap' }) })]);
    expect(o.health().waiting).toBe('daily_cap');
    now += 86_400;
    expect(await o.round()).toEqual([M(3), M(4)].map(String));
    expect(log.entries.some((e) => e.msg === 'evidence pots can open again')).toBe(true);
  });

  test('never takes the admin\'s mUSDC below the subsidy plus the reserve, nor its SOL below the floor', async () => {
    chain.setTokenAccount(associatedTokenAccount(admin.publicKey, USDC_MINT), admin.publicKey, 100_000_000n);
    for (let i = 1; i <= 3; i++) await market(M(i));
    const o = opener({ reserve: 20_000_000n });
    expect(await o.round()).toEqual([M(1).toString()]);
    expect(o.health().waiting).toBe('low_usdc');
    expect(usdcOf(admin.publicKey)).toBe(50_000_000n);

    chain.setTokenAccount(associatedTokenAccount(admin.publicKey, USDC_MINT), admin.publicKey, 500_000_000n);
    chain.setWallet(admin.publicKey, 0.01 * LAMPORTS_PER_SOL);
    expect(await o.round()).toEqual([]);
    expect(o.health().waiting).toBe('low_sol');
    expect(chain.sent).toHaveLength(1);
  });

  test('a key that is not the venue admin sends nothing', async () => {
    await chain.setConfig(USDC_MINT, Keypair.generate().publicKey);
    await market(M(1));
    const o = opener();
    expect(await o.round()).toEqual([]);
    expect(o.health().waiting).toBe('not_admin');
    expect(chain.sent).toHaveLength(0);
  });

  test('a failed open is tried again after an hour, not before', async () => {
    await market(M(1));
    chain.failNext.push({ stage: 'confirm', error: 'blockhash expired' });
    const o = opener();
    expect(await o.round()).toEqual([]);
    expect(o.health().failed).toBe(1);
    now += POT_RETRY_AFTER - 1;
    expect(await o.round()).toEqual([]);
    expect(chain.sent).toHaveLength(1);
    now += 1;
    expect(await o.round()).toEqual([M(1).toString()]);
  });

  test('dry run: each open simulated once, nothing opened', async () => {
    await market(M(1));
    chain.dryRun = true;
    const o = opener();
    expect(await o.round()).toEqual([]);
    expect(await o.round()).toEqual([]);
    expect(chain.sent).toHaveLength(1);
    expect(chain.pots.has(M(1))).toBe(false);
    expect(log.entries.some((e) => e.msg === 'dry run: would open an evidence pot')).toBe(true);
  });
});

describe('fetchListedMarkets', () => {
  test('reads GET /v1/venue/markets?limit=200 of the API; any other status throws', async () => {
    const urls: string[] = [];
    const ok = (async (u: string) => {
      urls.push(u);
      return new Response(JSON.stringify({ markets: [listed(M(1))] }), { status: 200 });
    }) as unknown as typeof fetch;
    expect((await fetchListedMarkets('https://veiledmarkets.xyz/', ok)).map((m) => m.market_id)).toEqual([M(1).toString()]);
    expect(urls).toEqual(['https://veiledmarkets.xyz/v1/venue/markets?limit=200']);
    const down = (async () => new Response('{}', { status: 503 })) as unknown as typeof fetch;
    await expect(fetchListedMarkets('https://veiledmarkets.xyz', down)).rejects.toThrow('HTTP 503');
  });
});

describe('loadPotOpenerConfig', () => {
  test('the venue admin key is required unless it is a dry run; the defaults are the devnet terms', () => {
    expect(() => loadPotOpenerConfig({})).toThrow(ConfigError);
    const c = loadPotOpenerConfig({ POT_OPENER_KEYPAIR: '/keys/admin.json' });
    expect([c.keypairPath, c.apiUrl, c.rpcUrl, c.judge.toBase58(), c.stake, c.subsidy, c.minWindowSec, c.perRound, c.perDay, c.reserve, c.minLamports, c.everySec, c.dryRun])
      .toEqual(['/keys/admin.json', 'https://veiledmarkets.xyz', 'https://api.devnet.solana.com', DEFAULT_POT_JUDGE, 5_000_000n, 50_000_000n, 6 * HOUR, 3, 10, 0n, 20_000_000, 600, false]);
    expect(loadPotOpenerConfig({ KEEPER_DRY_RUN: '1' }).keypairPath).toBeUndefined();
  });

  test('amounts in mUSDC, hours and counts are checked, naming the variable', () => {
    const c = loadPotOpenerConfig({
      POT_OPENER_KEYPAIR: 'k', POT_SUBSIDY_USDC: '25.5', POT_STAKE_USDC: '2', POT_RESERVE_USDC: '100', POT_MIN_WINDOW_H: '12', POT_PER_DAY: '4', POT_MIN_SOL: '0.5',
    });
    expect([c.subsidy, c.stake, c.reserve, c.minWindowSec, c.perDay, c.minLamports]).toEqual([25_500_000n, 2_000_000n, 100_000_000n, 12 * HOUR, 4, 500_000_000]);
    expect(() => loadPotOpenerConfig({ POT_OPENER_KEYPAIR: 'k', POT_SUBSIDY_USDC: '0' })).toThrow('POT_SUBSIDY_USDC');
    expect(() => loadPotOpenerConfig({ POT_OPENER_KEYPAIR: 'k', POT_SUBSIDY_USDC: '1.1234567' })).toThrow('POT_SUBSIDY_USDC');
    expect(() => loadPotOpenerConfig({ POT_OPENER_KEYPAIR: 'k', POT_PER_DAY: '0' })).toThrow('POT_PER_DAY');
    expect(() => loadPotOpenerConfig({ POT_OPENER_KEYPAIR: 'k', POT_JUDGE: 'nope' })).toThrow('POT_JUDGE');
    expect(() => loadPotOpenerConfig({ POT_OPENER_KEYPAIR: 'k', POT_MIN_SOL: '-1' })).toThrow('POT_MIN_SOL');
  });
});

describe('the pot opener inside the keeper (loadConfig)', () => {
  const base = { KEEPER_KEYPAIR_PATH: '/keys/keeper.json' };
  test('off without POT_OPENER_KEYPAIR; on with it, with the same terms and the API of VEILED_API_URL', () => {
    expect(loadConfig(base).pots).toEqual({ enabled: false });
    const c = loadConfig({ ...base, POT_OPENER_KEYPAIR: '/keys/admin.json', VEILED_API_URL: 'http://api.railway.internal:8080', POT_PER_DAY: '5' });
    expect(c.pots).toMatchObject({
      enabled: true, keypairPath: '/keys/admin.json', apiUrl: 'http://api.railway.internal:8080', everySec: 600, stake: 5_000_000n,
      subsidy: 50_000_000n, minWindowSec: 6 * HOUR, perRound: 3, perDay: 5, reserve: 0n,
    });
    expect(c.pots.enabled && c.pots.judge.toBase58()).toBe(DEFAULT_POT_JUDGE);
    expect(() => loadConfig({ ...base, POT_OPENER_KEYPAIR: 'k', POT_SUBSIDY_USDC: 'x' })).toThrow('POT_SUBSIDY_USDC');
  });
});
