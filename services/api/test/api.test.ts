// Every HTTP endpoint (ARCHITECTURE §8) through Fastify's inject, with the real market index / Radar / relayer /
// repository over a fake RPC that serves pm-AMM accounts recorded from devnet and mainnet.
import { readFileSync } from 'node:fs';
import bs58 from 'bs58';
import { Keypair, PublicKey } from '@solana/web3.js';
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
import { program } from './helpers/program.js';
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
  const screening = new ScreeningService(new DenylistProvider(new Set([DENIED.toBase58()])), new ScreeningSigner(screenKey.secretKey), { ttlSec: 600, cluster: 3 });
  const deps: AppDeps = {
    config: cfg,
    repo: env.repo,
    clusters: { localnet: { index, radar: new Radar({ index, rpc: rpc as never, veiledAuthority: program.authorityPda.toBase58(), cacheSec: 0 }) } },
    screening,
    program,
    state: { getConfig: async () => env.state.config } as never,
    relayer: env.svc,
    rpcStatus: async () => ({ ok: true, latencyMs: 3, slot: 42 }),
    version: 'test',
    logStream: { write: (l: string) => void logs.push(l) },
  };
  app = await buildApp(deps);
  // Indexed state for the tree endpoints: the BUY pair and a deposit.
  await env.repo.applyTx({
    signature: 'S0', slot: 9, blockTime: null, finalized: true, nullifiers: [], events: [], registered: [],
    leaves: [
      { index: 0, commitment: 'aa'.repeat(32), memo: 'm0', mintedAmount: null, action: 0, market: null, side: null },
      { index: 1, commitment: '00'.repeat(32), memo: '', mintedAmount: null, action: 0, market: null, side: null },
    ],
    roots: [{ leafCount: 2, root: 'cc'.repeat(32) }],
  });
  await env.repo.applyTx({
    signature: 'S1', slot: 10, blockTime: null, finalized: false, nullifiers: ['n1', 'n2'], events: [], registered: [],
    leaves: [
      { index: 2, commitment: 'bb'.repeat(32), memo: 'm2', mintedAmount: null, action: 1, market: LIVE.address, side: 1 },
      { index: 3, commitment: 'dd'.repeat(32), memo: 'm3', mintedAmount: '123', action: 1, market: LIVE.address, side: 1 },
    ],
    roots: [{ leafCount: 4, root: 'ee'.repeat(32) }],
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
  });

  it('config: program, PDAs, fee account bound in proofs, relayer', async () => {
    const c = (await get('/v1/config')).json();
    expect(c).toMatchObject({ cluster: 'localnet', cluster_code: 3, program_id: fx.placeholders.programId.base58, deployed: true });
    expect(c.pdas.authority).toBe(program.authorityPda.toBase58());
    expect(c.relayer.fee_account).toBe(fx.placeholders.feeRecipientTokenAccount.base58);
    expect(c.fees.min_fee).toBe('10000');
  });
});

describe('GET /v1/screen', () => {
  it('returns a verifiable attestation', async () => {
    const r = await get(`/v1/screen?address=${WALLET.toBase58()}`);
    expect(r.statusCode).toBe(200);
    const a = r.json();
    expect(a).toMatchObject({ address: WALLET.toBase58(), signer: screenKey.publicKey.toBase58(), cluster: 3 });
    expect(a.signature).toMatch(/^[0-9a-f]{128}$/);
    expect(Buffer.from(a.message, 'hex').length).toBe(57);
    const ok = verifyAttestation({ address: WALLET, expiresAt: a.expires_at, cluster: 3, signature: Buffer.from(a.signature, 'hex') }, screenKey.publicKey, Math.floor(Date.now() / 1000));
    expect(ok).toBe(true);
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
    });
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
    expect(t).toMatchObject({ from: 1, next: 3, complete: false });
    expect(t.leaves.map((l: { index: number }) => l.index)).toEqual([1, 2]);
    expect(t.leaves[1]).toMatchObject({ commitment: 'bb'.repeat(32), memo: 'm2', market: LIVE.address, side: 1, finalized: false });
    expect((await get('/v1/tree?from=3')).json()).toMatchObject({ next: 4, complete: true });
    expect((await get('/v1/tree?from=x')).statusCode).toBe(400);
  });

  it('GET /v1/tree/root and /v1/nullifiers', async () => {
    expect((await get('/v1/tree/root')).json()).toMatchObject({ root: 'ee'.repeat(32), next_index: 4, recent_roots: ['ee'.repeat(32), 'cc'.repeat(32)] });
    const n = (await get('/v1/nullifiers?from=0')).json();
    expect(n.nullifiers.map((x: { nullifier: string }) => x.nullifier)).toEqual(['n1', 'n2']);
    expect(n.next).toBe(3);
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
