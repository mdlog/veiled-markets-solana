// Every HTTP endpoint (ARCHITECTURE §8) through Fastify's inject, with the real market index / Radar / relayer /
// repository over a fake RPC that serves pm-AMM accounts recorded from devnet and mainnet.
import { readFileSync } from 'node:fs';
import bs58 from 'bs58';
import { Keypair, PublicKey, Transaction } from '@solana/web3.js';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, type AppDeps } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { MarketIndex } from '../src/markets/market-index.js';
import { Radar } from '../src/markets/radar.js';
import { ScreeningSigner, verifyAttestation } from '../src/screening/attestation.js';
import { DenylistProvider, ScreeningService } from '../src/screening/screening.js';
import { NULLIFIER_RENT } from '../src/relayer/fees.js';
import { decodeMarket, deriveMarketPda, PM_AMM_PROGRAM_ID, TOKEN_PROGRAM_ID } from '../src/sdk.js';
import { stopProofWorkers } from '../src/veiled/ext.js';
import { fx } from './helpers/fixtures.js';
import { coder, program } from './helpers/program.js';
import { body, fixtureMarket, makeEnv, type Env } from './helpers/relay-env.js';

const rec = JSON.parse(readFileSync(new URL('./fixtures/pmamm-markets.json', import.meta.url), 'utf8')) as {
  accounts: { address: string; dataBase64: string }[];
};
const accounts = rec.accounts.map((a) => ({ address: a.address, data: Buffer.from(a.dataBase64, 'base64') }));
const LIVE = accounts.find((a) => a.address.startsWith('8zHWRg'))!;
const liveMarket = decodeMarket(LIVE.address, LIVE.data);
const WALLET = Keypair.generate().publicKey;
const DENIED = Keypair.generate().publicKey;
const tokenAcct = (mint: string, owner: PublicKey, amount: bigint) => {
  const d = Buffer.alloc(165);
  new PublicKey(mint).toBuffer().copy(d, 0);
  owner.toBuffer().copy(d, 32);
  d.writeBigUInt64LE(amount, 64);
  return d;
};

let rpcFail = false;
const rpc = {
  getProgramAccounts: async (pid: PublicKey, cfg: { filters?: { memcmp?: { offset: number; bytes: string } }[] }) => {
    if (rpcFail) throw new Error('429 Too Many Requests: {"error":{"code":429}}');
    if (pid.toBase58() === PM_AMM_PROGRAM_ID) return accounts.map((a) => ({ pubkey: new PublicKey(a.address), account: { data: a.data, owner: pid, lamports: 1, executable: false } }));
    if (pid.toBase58() === TOKEN_PROGRAM_ID) {
      const mint = cfg.filters?.find((f) => f.memcmp)?.memcmp?.bytes;
      const slice = (owner: PublicKey, amount: bigint) => {
        const d = Buffer.alloc(40);
        owner.toBuffer().copy(d, 0);
        d.writeBigUInt64LE(amount, 32);
        return { pubkey: Keypair.generate().publicKey, account: { data: d, owner: pid, lamports: 1, executable: false } };
      };
      if (mint === liveMarket.yesMint) return [slice(WALLET, 5_000_000n), slice(program.authorityPda, 2_000_000n)];
      if (mint === liveMarket.noMint) return [slice(new PublicKey(liveMarket.authority), 1_000_000n)];
      return [];
    }
    return [];
  },
  getMultipleAccountsInfo: async (keys: PublicKey[]) =>
    keys.map((k) => {
      const m = accounts.find((x) => x.address === k.toBase58());
      if (m) return { data: m.data, owner: new PublicKey(PM_AMM_PROGRAM_ID), lamports: 1, executable: false };
      if (k.toBase58() === WALLET.toBase58()) return null;
      return { data: tokenAcct(liveMarket.collateralMint, WALLET, 10_000_000n), owner: new PublicKey(TOKEN_PROGRAM_ID), lamports: 1, executable: false };
    }),
  getAccountInfo: async (k: PublicKey) => {
    const a = accounts.find((x) => x.address === k.toBase58());
    return a ? { data: a.data, owner: new PublicKey(PM_AMM_PROGRAM_ID), lamports: 1, executable: false } : null;
  },
  getTokenAccountsByOwner: async (owner: PublicKey) => ({
    value: owner.equals(WALLET) ? [{ pubkey: Keypair.generate().publicKey, account: { data: tokenAcct(liveMarket.yesMint, WALLET, 5_000_000n) } }] : [],
  }),
};

let app: FastifyInstance;
let env: Env;
const logs: string[] = [];
const screenKey = Keypair.generate();
const ADMIN = 'test-admin-token-0123456789';

beforeAll(async () => {
  const cfg = loadConfig({
    RPC_URL: 'http://rpc.invalid',
    CLUSTER: 'localnet',
    USDC_MINT: liveMarket.collateralMint,
    SCREENING_SECRET_KEY: bs58.encode(screenKey.secretKey),
    ADMIN_TOKEN: ADMIN,
    RATE_SCREEN_PER_MIN: '5',
    LOG_LEVEL: 'info',
  });
  env = await makeEnv();
  const index = new MarketIndex({ cluster: 'localnet', rpc: rpc as never, usdcMint: liveMarket.collateralMint, repo: env.repo, refreshSec: 3600, now: () => liveMarket.lastAccrualTs });
  await index.refresh();
  const screening = new ScreeningService(new DenylistProvider(new Set([DENIED.toBase58()])), new ScreeningSigner(screenKey.secretKey), { ttlSec: 600, cluster: 3, programId: program.programId });
  const deps: AppDeps = {
    config: cfg,
    repo: env.repo,
    clusters: { localnet: { index, radar: new Radar({ index, rpc: rpc as never, veiledAuthority: program.authorityPda.toBase58(), cacheSec: 0 }) } },
    screening,
    program,
    state: env.svc.opts.state,
    relayer: env.svc,
    rpcStatus: async () => ({ ok: true, latencyMs: 3, slot: 42 }),
    latestBlockhash: async () => ({ blockhash: '9'.repeat(43), lastValidBlockHeight: 777 }),
    version: 'test',
    logStream: { write: (l: string) => void logs.push(l) },
  };
  app = await buildApp(deps);
  // Indexed state for the tree endpoints: the BUY pair and a deposit.
  await env.repo.applyTx({
    signature: 'S0', slot: 9, blockTime: null, finalized: true, nullifiers: [], events: [], registered: [],
    leaves: [
      { tree: 0, index: 0, commitment: 'aa'.repeat(32), memo: 'm0', mintedAmount: null, action: 0, market: null, side: null },
      { tree: 0, index: 1, commitment: '00'.repeat(32), memo: '', mintedAmount: null, action: 0, market: null, side: null },
    ],
    roots: [{ tree: 0, leafCount: 2, root: 'cc'.repeat(32) }],
  });
  await env.repo.applyTx({
    signature: 'S1', slot: 10, blockTime: 1_796_256_391, finalized: false, nullifiers: ['n1', 'n2'], events: [], registered: [],
    leaves: [
      { tree: 0, index: 2, commitment: 'bb'.repeat(32), memo: 'm2', mintedAmount: null, action: 1, market: LIVE.address, side: 1 },
      { tree: 0, index: 3, commitment: 'dd'.repeat(32), memo: 'm3', mintedAmount: '123', action: 1, market: LIVE.address, side: 1 },
    ],
    roots: [{ tree: 0, leafCount: 4, root: 'ee'.repeat(32) }],
  });
});
afterAll(async () => {
  await app?.close();
  await stopProofWorkers();
});

const get = (url: string) => app.inject({ method: 'GET', url });

describe('GET /v1/health and /v1/config', () => {
  it('health reports rpc, db, indexer, relayer and markets', async () => {
    const r = await get('/v1/health');
    expect(r.statusCode).toBe(200);
    const h = r.json();
    expect(h).toMatchObject({ version: 'test', cluster: 'localnet', rpc: { ok: true, slot: 42 }, db: { ok: true } });
    expect(h.relayer).toMatchObject({ enabled: true, paused: false, balance_sol: 5, low_balance: false });
    expect(h.markets.count).toBe(3);
    expect(h.indexer.leaves).toBe(4);
    expect(h.screening.signer).toBe(screenKey.publicKey.toBase58());
    expect(h.tree).toEqual({ active: 0, next_index: 16, capacity: 2 ** 20, fill: 0.000015, alarm: false });
  });

  it('health: degraded with an ALERT from 75 % of the active tree (§12 F-02)', async () => {
    const saved = env.state.trees;
    env.state.trees = { 0: { nextIndex: 786_432, capacity: 2 ** 20, roots: env.state.roots } };
    try {
      const h = (await get('/v1/health')).json();
      expect(h.tree).toMatchObject({ next_index: 786_432, fill: 0.75, alarm: true });
      expect(h.status).toBe('degraded');
      expect(logs.join('')).toContain('ALERT active tree is 75 % full');
    } finally {
      env.state.trees = saved;
    }
  });

  it('config: program, PDAs, fee account bound in proofs, relayer', async () => {
    const c = (await get('/v1/config')).json();
    expect(c).toMatchObject({ cluster: 'localnet', cluster_code: 3, program_id: fx.placeholders.programId.base58, deployed: true });
    expect(c.pdas.authority).toBe(program.authorityPda.toBase58());
    // §12 F-01: fees go to Treasury USDC (the fixtures' bound fee account), capped by max_fee.
    expect(c.relayer.fee_account).toBe(fx.placeholders.feeRecipientTokenAccount.base58);
    expect(c.relayer.fee_account).toBe(program.treasuryUsdcPda.toBase58());
    expect(c.fees).toEqual({ min_fee: '10000', max_fee: '1000000' });
    expect(c).toMatchObject({ active_tree: 0, max_valid_for: 3600 });
    expect(c.pdas.tree).toBe(program.treeAddress(0).toBase58());
    expect(c.caps).toMatchObject({ tvl: '123000000', min_deposit: null, max_buy_bps: null });
    expect(c.pending_change).toBeNull();
  });

  it('config: the timelocked change waiting in Config.pending, amounts as strings, unchanged values null (§12 F-04)', async () => {
    const saved = env.state.config;
    const signer = Keypair.generate().publicKey.toBase58();
    env.state.config = { ...saved!, pending: { eta: 1_796_300_000, screeningSigner: signer, attestationMaxTtl: 600, minFee: null, maxFee: 500_000n } };
    try {
      expect((await get('/v1/config')).json().pending_change).toEqual({
        eta: 1_796_300_000, min_fee: null, max_fee: '500000', screening_signer: signer, attestation_max_ttl: 600,
      });
      env.state.config = { ...saved!, pending: null };
      expect((await get('/v1/config')).json().pending_change).toBeNull();
    } finally {
      env.state.config = saved;
    }
  });
});

describe('GET /v1/screen', () => {
  it('returns a verifiable attestation', async () => {
    const r = await get(`/v1/screen?address=${WALLET.toBase58()}`);
    expect(r.statusCode).toBe(200);
    const a = r.json();
    expect(a).toMatchObject({ address: WALLET.toBase58(), signer: screenKey.publicKey.toBase58(), cluster: 3 });
    expect(a.signature).toMatch(/^[0-9a-f]{128}$/);
    expect(Buffer.from(a.message, 'hex').length).toBe(89);
    const sig = Buffer.from(a.signature, 'hex');
    const ok = verifyAttestation({ programId: program.programId, address: WALLET, expiresAt: a.expires_at, cluster: 3, signature: sig }, screenKey.publicKey, Math.floor(Date.now() / 1000));
    expect(ok).toBe(true);
    // Bound to this deployment: the same signature does not verify for another program id.
    expect(verifyAttestation({ programId: Keypair.generate().publicKey, address: WALLET, expiresAt: a.expires_at, cluster: 3, signature: sig }, screenKey.publicKey, 0)).toBe(false);
  });

  it('403 for a denied address, 400 for garbage, 429 past the per-IP limit', async () => {
    const d = await get(`/v1/screen?address=${DENIED.toBase58()}`);
    expect(d.statusCode).toBe(403);
    expect(d.json().error.code).toBe('screening_refused');
    expect((await get('/v1/screen?address=nope')).statusCode).toBe(400);
    let last = 0;
    for (let i = 0; i < 4; i++) last = (await get(`/v1/screen?address=${WALLET.toBase58()}`)).statusCode;
    expect(last).toBe(429);
  });
});

describe('POST /v1/relay and GET /v1/quote', () => {
  it('maps rejections to status codes with a machine-readable code', async () => {
    const bad = await app.inject({ method: 'POST', url: '/v1/relay', payload: body(fx.negative.fee_tampered) });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error).toMatchObject({ code: 'invalid_proof' });
    const malformed = await app.inject({ method: 'POST', url: '/v1/relay', payload: { nf1: 'x' } });
    expect(malformed.statusCode).toBe(400);
    expect(malformed.json().error.code).toBe('bad_input');
    const notJson = await app.inject({ method: 'POST', url: '/v1/relay', payload: 'x', headers: { 'content-type': 'application/json' } });
    expect(notJson.statusCode).toBe(400);
  });

  it('relays a valid BUY and is idempotent', async () => {
    const r = await app.inject({ method: 'POST', url: '/v1/relay', payload: body(fx.transacts.BUY) });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ status: 'confirmed', idempotent: false });
    const again = await app.inject({ method: 'POST', url: '/v1/relay', payload: body(fx.transacts.BUY) });
    expect(again.json()).toMatchObject({ idempotent: true });
  });

  it('quote', async () => {
    const q = await get(`/v1/quote?action=withdraw&amount=1000000&recipient=${WALLET.toBase58()}`);
    expect(q.statusCode).toBe(200);
    expect(q.json()).toMatchObject({
      action: 'withdraw', relayer_fee: '10000', expected_output: '990000',
      network_rent_lamports: String(2 * NULLIFIER_RENT), network_fee_lamports: '30000', creates_token_account: false,
      fee_recipient: program.treasuryUsdcPda.toBase58(), max_fee: '1000000', listed: null, buy_cap: null,
    });
    const buy = (await get(`/v1/quote?action=buy&market=${fx.placeholders.market.base58}&side=1&amount=10000000`)).json();
    expect(buy).toMatchObject({ listed: true, max_fee: '1000000' });
    expect((await get('/v1/quote?action=steal&amount=1')).json().error.code).toBe('bad_action');
    expect((await get('/v1/quote?action=buy&amount=-1')).statusCode).toBe(400);
  });
});

describe('POST /v1/markets/:market/register (relayer-paid)', () => {
  it('registers once, then answers idempotently; bad input is 400; rate-limited per IP', async () => {
    const market = deriveMarketPda(31_337n);
    const saved = { market: env.market, record: env.state.record };
    env.market = fixtureMarket({ address: market, marketId: 31_337n });
    env.state.record = null;
    env.run.mockImplementationOnce(async () => {
      env.state.record = { ...saved.record!, market, marketId: 31_337n };
      return { signature: '3'.repeat(88), slot: 55, unitsConsumed: 60_000, size: 400 };
    });
    try {
      const r = await app.inject({ method: 'POST', url: `/v1/markets/${market}/register` });
      expect(r.statusCode).toBe(200);
      expect(r.json()).toMatchObject({ market, status: 'confirmed', idempotent: false, signature: '3'.repeat(88) });
      const again = await app.inject({ method: 'POST', url: `/v1/markets/${market}/register` });
      expect(again.json()).toMatchObject({ idempotent: true, signature: null });
      expect((await app.inject({ method: 'POST', url: '/v1/markets/not-a-key/register' })).json().error.code).toBe('bad_input');
      let last = 0;
      for (let i = 0; i < 3; i++) last = (await app.inject({ method: 'POST', url: `/v1/markets/${market}/register` })).statusCode;
      expect(last).toBe(429); // RATE_REGISTER_PER_MIN = 5
    } finally {
      env.market = saved.market;
      env.state.record = saved.record;
    }
  });
});

describe('tree, root, nullifiers', () => {
  it('GET /v1/tree pages leaves in order', async () => {
    const t = (await get('/v1/tree?from=1&limit=2')).json();
    expect(t).toMatchObject({ tree: 0, from: 1, next: 3, complete: false });
    expect(t.leaves[0].tree).toBe(0);
    expect(t.leaves.map((l: { index: number }) => l.index)).toEqual([1, 2]);
    expect(t.leaves[1]).toMatchObject({ commitment: 'bb'.repeat(32), memo: 'm2', market: LIVE.address, side: 1, finalized: false });
    expect((await get('/v1/tree?from=3')).json()).toMatchObject({ next: 4, complete: true });
    expect((await get('/v1/tree?from=x')).statusCode).toBe(400);
    // ?tree= picks a tree; one past the active tree does not exist yet.
    expect((await get('/v1/tree?tree=0&from=0')).json().leaves).toHaveLength(4);
    const missing = await get('/v1/tree?tree=1');
    expect(missing.statusCode).toBe(404);
    expect(missing.json().error.code).toBe('unknown_tree');
  });

  it('GET /v1/tree gives each leaf its transaction\'s block time (unix seconds), null when the RPC gave none', async () => {
    const t = (await get('/v1/tree?from=0')).json();
    // Both leaves of a pair come from one transaction: S0 (no block time), then S1.
    expect(t.leaves.map((l: { index: number; signature: string; block_time: number | null }) => [l.index, l.signature, l.block_time])).toEqual([
      [0, 'S0', null], [1, 'S0', null], [2, 'S1', 1_796_256_391], [3, 'S1', 1_796_256_391],
    ]);
    // Only a field was added: every field clients already read is still there.
    expect(Object.keys(t.leaves[2]).sort()).toEqual(
      ['action', 'block_time', 'commitment', 'finalized', 'index', 'market', 'memo', 'minted_amount', 'side', 'signature', 'slot', 'tree'],
    );
    expect(t.leaves[2]).toMatchObject({ slot: 10, signature: 'S1', finalized: false, minted_amount: null });
  });

  it('GET /v1/tree/root and /v1/nullifiers', async () => {
    expect((await get('/v1/tree/root')).json()).toMatchObject({
      tree: 0, active_tree: 0, root: 'ee'.repeat(32), next_index: 4, capacity: 2 ** 20, fill: 0.000004, recent_roots: ['ee'.repeat(32), 'cc'.repeat(32)],
    });
    expect((await get('/v1/tree/root?tree=0')).json().root).toBe('ee'.repeat(32));
    expect((await get('/v1/tree/root?tree=2')).statusCode).toBe(404);
    const n = (await get('/v1/nullifiers?from=0')).json();
    expect(n.nullifiers.map((x: { nullifier: string }) => x.nullifier)).toEqual(['n1', 'n2']);
    expect(n.next).toBe(3);
  });
});

describe('pool activity', () => {
  it('GET /v1/pool/activity: the deposits and distinct depositors of the last day and month, with no wallet named', async () => {
    const now = Math.floor(Date.now() / 1000);
    const deposit = (signature: string, ago: number, depositor: PublicKey, amount: bigint) =>
      env.repo.applyTx({
        signature, slot: 20, blockTime: now - ago, finalized: true, nullifiers: [], registered: [], leaves: [], roots: [],
        events: [{ name: 'Deposited', data: { amount, depositor: depositor.toBase58() } }],
      });
    await deposit('PA1', 120, WALLET, 25_000_000n);
    await deposit('PA2', 3600, DENIED, 25_000_000n);
    await deposit('PA3', 5 * 86_400, WALLET, 10_000_000n);
    await deposit('PA4', 40 * 86_400, DENIED, 10_000_000n); // older than the month
    const r = await get('/v1/pool/activity');
    expect(r.statusCode).toBe(200);
    const b = r.json();
    expect(b.day).toMatchObject({ window_s: 86_400, deposits: 2, depositors: 2 });
    expect(b.day.times).toEqual([now - 120, now - 3600]);
    expect(b.month).toMatchObject({ window_s: 30 * 86_400, deposits: 3, depositors: 2 });
    expect(b.month.amounts).toEqual([
      { amount: '25000000', deposits: 2, depositors: 2 },
      { amount: '10000000', deposits: 1, depositors: 1 },
    ]);
    expect(r.body).not.toContain(WALLET.toBase58());
    expect(r.body).not.toContain(DENIED.toBase58());
    // Cached for 30 s: a deposit that lands right after is in the next answer, not this one.
    await deposit('PA5', 10, WALLET, 50_000_000n);
    expect((await get('/v1/pool/activity')).json().day.deposits).toBe(2);
  });
});

describe('markets and Radar', () => {
  it('GET /v1/markets lists every recorded market, live first, with filters', async () => {
    const all = (await get('/v1/markets')).json();
    expect(all.count).toBe(3);
    expect(all.markets[0]).toMatchObject({ address: LIVE.address, status: 'live', liquidity: '10000000', tradable: true });
    expect(all.markets[0].price_yes).toBeGreaterThan(0);
    expect((await get('/v1/markets?status=resolved')).json().markets.every((m: { status: string }) => m.status === 'resolved')).toBe(true);
    expect((await get('/v1/markets?q=predict')).json().count).toBe(1);
    expect((await get('/v1/markets?cluster=mainnet')).statusCode).toBe(400);
    expect((await get('/v1/markets?status=bogus')).statusCode).toBe(400);
  });

  it('GET /v1/markets: listed / registered / market_id filters and paging (the response keeps count and markets)', async () => {
    const all = (await get('/v1/markets')).json();
    // Every match by default; the page served is echoed.
    expect(all).toMatchObject({ count: 3, offset: 0, limit: 3 });
    // No Veiled record here: nothing is registered or listed.
    expect((await get('/v1/markets?listed=true')).json()).toMatchObject({ count: 0, markets: [] });
    expect((await get('/v1/markets?listed=false')).json().count).toBe(3);
    expect((await get('/v1/markets?registered=1')).json().count).toBe(0);
    const one = (await get(`/v1/markets?market_id=${liveMarket.marketId}`)).json();
    expect(one.count).toBe(1);
    expect(one.markets[0].address).toBe(LIVE.address);
    expect((await get('/v1/markets?market_id=99999999999')).json().count).toBe(0);
    const page = (await get('/v1/markets?offset=1&limit=1')).json();
    expect(page).toMatchObject({ count: 3, offset: 1, limit: 1 });
    expect(page.markets.map((m: { address: string }) => m.address)).toEqual([all.markets[1].address]);
    for (const bad of ['listed=maybe', 'registered=2', 'market_id=abc', 'market_id=-1', 'offset=-1']) {
      const r = await get(`/v1/markets?${bad}`);
      expect(r.statusCode).toBe(400);
      expect(r.json().error.code).toBe('bad_input');
    }
  });

  it('MarketIndex.list puts listed markets first, then live before ended, and filters on listed', async () => {
    const ended = accounts.find((a) => a.address !== LIVE.address)!;
    const record = (market: string, listed: boolean) => ({
      market, marketId: 0n, yesMint: null, noMint: null, poolYes: '', poolNo: '', curated: listed, listed, settled: false, winningSide: 0,
    });
    const registrations = {
      getRecords: async () => new Map([[ended.address, record(ended.address, true)], [LIVE.address, record(LIVE.address, false)]]) as never,
    };
    const index = new MarketIndex({ cluster: 'localnet', rpc: rpc as never, usdcMint: liveMarket.collateralMint, registrations, refreshSec: 3600, now: () => liveMarket.lastAccrualTs });
    await index.refresh();
    const list = index.list();
    expect(list[0]).toMatchObject({ address: ended.address, listed: true });
    expect(list[1]).toMatchObject({ address: LIVE.address, listed: false, status: 'live' });
    expect(index.list({ listed: true }).map((m) => m.address)).toEqual([ended.address]);
    expect(index.list({ registered: true })).toHaveLength(2);
    expect(index.list({ marketId: liveMarket.marketId.toString() }).map((m) => m.address)).toEqual([LIVE.address]);
  });

  it('GET /v1/markets/:market detail with price history; 404 / 400', async () => {
    const d = (await get(`/v1/markets/${LIVE.address}`)).json();
    expect(d.market.address).toBe(LIVE.address);
    expect(d.history.length).toBeGreaterThan(0);
    expect((await get(`/v1/markets/${WALLET.toBase58()}`)).statusCode).toBe(404);
    expect((await get('/v1/markets/0xdead')).statusCode).toBe(400);
  });

  it('GET /v1/radar/market/:market labels the Veiled pool and the creator', async () => {
    const r = (await get(`/v1/radar/market/${LIVE.address}`)).json();
    expect(r.totals).toMatchObject({ yes: '7000000', no: '1000000', holders: 3, veiled_pool: { yes: '2000000', no: '0' } });
    const labels = Object.fromEntries(r.holders.map((h: { owner: string; label: string | null }) => [h.owner, h.label]));
    expect(labels[program.authorityPda.toBase58()]).toBe('veiled_pool');
    expect(labels[liveMarket.authority]).toBe('market_creator');
    expect(labels[WALLET.toBase58()]).toBeNull();
  });

  it('GET /v1/radar/wallet/:wallet lists pm-AMM positions', async () => {
    const w = (await get(`/v1/radar/wallet/${WALLET.toBase58()}`)).json();
    expect(w.positions).toHaveLength(1);
    expect(w.positions[0]).toMatchObject({ market: LIVE.address, side: 1, amount: '5000000' });
  });

  it('an RPC rate limit becomes 503 rpc_rate_limited, not a 500', async () => {
    rpcFail = true;
    const r = await get(`/v1/radar/market/${LIVE.address}`);
    rpcFail = false;
    expect(r.statusCode).toBe(503);
    expect(r.json().error.code).toBe('rpc_rate_limited');
  });
});

describe('operator and hygiene', () => {
  it('pause needs the admin token; a paused relayer refuses', async () => {
    expect((await app.inject({ method: 'POST', url: '/v1/admin/relayer/pause', payload: { paused: true } })).statusCode).toBe(401);
    const wrong = await app.inject({ method: 'POST', url: '/v1/admin/relayer/pause', payload: { paused: true }, headers: { authorization: 'Bearer nope' } });
    expect(wrong.statusCode).toBe(401);
    const ok = await app.inject({ method: 'POST', url: '/v1/admin/relayer/pause', payload: { paused: true }, headers: { authorization: `Bearer ${ADMIN}` } });
    expect(ok.json()).toEqual({ paused: true });
    const r = await app.inject({ method: 'POST', url: '/v1/relay', payload: body(fx.transacts.SELL) });
    expect(r.statusCode).toBe(503);
    expect(r.json().error.code).toBe('relayer_paused');
    await app.inject({ method: 'POST', url: '/v1/admin/relayer/pause', payload: { paused: false }, headers: { authorization: `Bearer ${ADMIN}` } });
  });

  it('global lookup table: admin token required; the relayer creates it with the global keys and the active tree', async () => {
    const url = '/v1/admin/alts/global';
    expect((await app.inject({ method: 'POST', url, payload: {} })).statusCode).toBe(401);
    const calls: { market: string; global: string[]; keys: string[] }[] = [];
    const alts = env.svc.opts.alts as unknown as Record<string, unknown>;
    const saved = alts.ensureMarket;
    alts.ensureMarket = async (market: string, global: PublicKey[], keys: PublicKey[]) => {
      calls.push({ market, global: global.map(String), keys: keys.map(String) });
      return (saved as (...a: unknown[]) => Promise<unknown>)(market, global, keys);
    };
    try {
      const r = await app.inject({ method: 'POST', url, payload: {}, headers: { authorization: `Bearer ${ADMIN}` } });
      expect(r.statusCode).toBe(200);
      expect(r.json()).toMatchObject({ entries: 0, tables: [] });
      expect(calls).toHaveLength(1);
      expect(calls[0]!.market).toBe('__global__');
      expect(calls[0]!.global).toContain(program.configPda.toBase58());
      expect(calls[0]!.global).toContain(program.treasuryUsdcPda.toBase58());
      expect(calls[0]!.keys).toEqual([program.activeTreeAddress(env.state.config!).toBase58()]);
    } finally {
      alts.ensureMarket = saved;
    }
  });

  it('list a market: admin token required; returns set_market_listed unsigned, for Config.admin to sign', async () => {
    const url = `/v1/admin/markets/${fx.placeholders.market.base58}/list`;
    expect((await app.inject({ method: 'POST', url, payload: {} })).statusCode).toBe(401);
    const r = await app.inject({ method: 'POST', url, payload: {}, headers: { authorization: `Bearer ${ADMIN}` } });
    expect(r.statusCode).toBe(200);
    const b = r.json();
    const admin = env.state.config!.admin;
    expect(b).toMatchObject({ market: fx.placeholders.market.base58, listed: true, admin, recent_blockhash: '9'.repeat(43), last_valid_block_height: 777 });
    expect(b.record).toBe(program.marketRecordPda(new PublicKey(fx.placeholders.market.base58)).toBase58());
    const tx = Transaction.from(Buffer.from(b.transaction, 'base64'));
    expect(tx.feePayer!.toBase58()).toBe(admin);
    expect(tx.signatures.every((s) => s.signature === null)).toBe(true);
    expect(tx.instructions).toHaveLength(1);
    const ix = tx.instructions[0];
    expect(ix.programId.equals(program.programId)).toBe(true);
    expect(coder.instruction.decode(ix.data)).toEqual({ name: 'set_market_listed', data: { listed: true } });
    // (a deserialized message marks the fee payer writable; the instruction itself only needs admin's signature)
    expect(ix.keys.map((k) => [k.pubkey.toBase58(), k.isSigner])).toEqual([[admin, true], [program.configPda.toBase58(), false], [b.record, false]]);
    expect(ix.keys[1].isWritable).toBe(false);
    expect(ix.keys[2].isWritable).toBe(true);
    // Delisting, bad bodies, unregistered markets.
    const off = await app.inject({ method: 'POST', url, payload: { listed: false }, headers: { authorization: `Bearer ${ADMIN}` } });
    expect(coder.instruction.decode(Transaction.from(Buffer.from(off.json().transaction, 'base64')).instructions[0].data)).toMatchObject({ data: { listed: false } });
    expect((await app.inject({ method: 'POST', url, payload: { listed: 'yes' }, headers: { authorization: `Bearer ${ADMIN}` } })).statusCode).toBe(400);
    const saved = env.state.record;
    env.state.record = null;
    try {
      expect((await app.inject({ method: 'POST', url, payload: {}, headers: { authorization: `Bearer ${ADMIN}` } })).json().error.code).toBe('market_not_registered');
    } finally {
      env.state.record = saved;
    }
  });

  it('unknown routes are 404 JSON', async () => {
    const r = await get('/v1/nope');
    expect(r.statusCode).toBe(404);
    expect(r.json().error.code).toBe('not_found');
  });

  it('logs carry route patterns only: no client IP, no wallet address, no secret', async () => {
    const text = logs.join('');
    expect(text).toContain('"route":"/v1/radar/wallet/:wallet"');
    expect(text).not.toContain(WALLET.toBase58());
    expect(text).not.toContain('127.0.0.1');
    expect(text).not.toContain('remoteAddress');
    expect(text).not.toContain(ADMIN);
    expect(text).not.toContain(bs58.encode(screenKey.secretKey));
  });
});
