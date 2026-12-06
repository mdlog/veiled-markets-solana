// Contract test: the SDK's typed client (packages/sdk/src/api) against the real server over HTTP.
import type { AddressInfo } from 'node:net';
import { Keypair } from '@solana/web3.js';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ApiClientError, VeiledApi, toRelayRequest, toWalletLeaves } from '../../../packages/sdk/src/api/index.js';
import { parseRelayBody } from '../src/relayer/request.js';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { MarketIndex } from '../src/markets/market-index.js';
import { Radar } from '../src/markets/radar.js';
import { DenylistProvider, ScreeningService } from '../src/screening/screening.js';
import { ScreeningSigner } from '../src/screening/attestation.js';
import { stopProofWorkers } from '../src/veiled/ext.js';
import { fx } from './helpers/fixtures.js';
import { program } from './helpers/program.js';
import { deriveMarketPda } from '../src/sdk.js';
import { body, fixtureMarket, makeEnv, USDC, type Env } from './helpers/relay-env.js';

let app: FastifyInstance;
let api: VeiledApi;
let env: Env;
const DENIED = Keypair.generate().publicKey.toBase58();

beforeAll(async () => {
  env = await makeEnv();
  const rpc = { getProgramAccounts: async () => [], getMultipleAccountsInfo: async () => [], getAccountInfo: async () => null, getTokenAccountsByOwner: async () => ({ value: [] }) };
  const index = new MarketIndex({ cluster: 'localnet', rpc: rpc as never, usdcMint: USDC, refreshSec: 3600 });
  await index.refresh();
  const signer = Keypair.generate();
  app = await buildApp({
    config: loadConfig({ RPC_URL: 'http://rpc.invalid', CLUSTER: 'localnet', USDC_MINT: USDC, LOG_LEVEL: 'silent' }),
    repo: env.repo,
    clusters: { localnet: { index, radar: new Radar({ index, rpc: rpc as never, cacheSec: 0 }) } },
    screening: new ScreeningService(new DenylistProvider(new Set([DENIED])), new ScreeningSigner(signer.secretKey), { ttlSec: 600, cluster: 3, programId: program.programId }),
    program,
    state: env.svc.opts.state,
    relayer: env.svc,
    rpcStatus: async () => ({ ok: true, latencyMs: 1, slot: 1 }),
    version: 'client-test',
  });
  await app.listen({ host: '127.0.0.1', port: 0 });
  api = new VeiledApi({ baseUrl: `http://127.0.0.1:${(app.server.address() as AddressInfo).port}/` });
});
afterAll(async () => {
  await app.close();
  await stopProofWorkers();
});

describe('SDK api client ↔ services/api', () => {
  it('reads config, health, tree, root, nullifiers, markets', async () => {
    expect((await api.config()).program_id).toBe(fx.placeholders.programId.base58);
    expect((await api.health()).version).toBe('client-test');
    expect(await api.allLeaves()).toEqual([]);
    expect((await api.treeRoot()).next_index).toBe(0);
    expect(await api.treeRoot(0)).toMatchObject({ tree: 0, active_tree: 0, capacity: 2 ** 20 });
    expect(await api.allTrees()).toEqual([]);
    const c = await api.config();
    expect(c).toMatchObject({ active_tree: 0, max_valid_for: 3600, fees: { max_fee: '1000000' } });
    expect(c.relayer.fee_account).toBe(program.treasuryUsdcPda.toBase58());
    expect(await api.allNullifiers()).toEqual({ nullifiers: [], next: 0, spentBy: [] });
    expect((await api.markets({ status: 'live' })).count).toBe(0);
  });

  it('screens, quotes and relays', async () => {
    const me = Keypair.generate().publicKey.toBase58();
    expect((await api.screen(me)).address).toBe(me);
    const q = await api.quote({ action: 'withdraw', amount: 2_000_000n });
    expect(q.relayer_fee).toBe('10000');
    expect(q).toMatchObject({ network_rent_lamports: '1893120', relayer_margin_usdc: '10000', sol_usd: 0 });
    expect(q).toMatchObject({ max_fee: '1000000', fee_recipient: program.treasuryUsdcPda.toBase58() });
    const r = await api.relay(body(fx.transacts.SELL) as never);
    expect(r.status).toBe('confirmed');
    expect((await api.relay(body(fx.transacts.SELL) as never)).idempotent).toBe(true);
  });

  it('relayerFees: each action at the fixed price (0: the floors), the price source, the cap', async () => {
    const f = await api.relayerFees();
    expect(f).toMatchObject({ sol_usd: 0, sol_usd_source: 'fixed', sol_usd_publish_time: null, margin_bps: 2000, min_fee: '10000', max_fee: '1000000' });
    expect(f.actions.withdraw).toEqual({ fee: '10000', network_cost_usdc: '0', rent_lamports: '1893120', tx_fee_lamports: '30000', refused: null });
  });

  it('registerMarket: relayer-paid, idempotent', async () => {
    const market = deriveMarketPda(9_001n);
    env.market = fixtureMarket({ address: market, marketId: 9_001n });
    const rec = env.state.record;
    env.state.record = null;
    env.run.mockImplementationOnce(async () => {
      env.state.record = { ...rec!, market, marketId: 9_001n };
      return { signature: '2'.repeat(88), slot: 9, unitsConsumed: 1, size: 1 };
    });
    expect(await api.registerMarket(market)).toMatchObject({ market, idempotent: false, status: 'confirmed' });
    expect(await api.registerMarket(market)).toMatchObject({ idempotent: true, signature: null });
  });

  it('surfaces server errors as ApiClientError with the code', async () => {
    const e = await api.screen(DENIED).catch((x) => x);
    expect(e).toBeInstanceOf(ApiClientError);
    expect(e).toMatchObject({ status: 403, code: 'screening_refused', retryable: false });
    const p = await api.relay(body(fx.negative.withdraw_wrong_origin) as never).catch((x) => x);
    expect(p).toMatchObject({ status: 400, code: 'origin_mismatch' });
    // The re-prove signal A's SDK keys on.
    const saved = env.state.roots;
    env.state.roots = [];
    try {
      const stale = await api.relay(body(fx.transacts.BUY) as never).catch((x) => x);
      expect(stale).toMatchObject({ status: 400, code: 'unknown_root' });
      const { isUnknownRootError } = await import('../../../packages/sdk/src/wallet.js');
      expect(isUnknownRootError(stale)).toBe(true);
    } finally {
      env.state.roots = saved;
    }
    const nf = await api.market(Keypair.generate().publicKey.toBase58()).catch((x) => x);
    expect(nf).toMatchObject({ status: 404, code: 'not_a_market' });
    const down = await new VeiledApi({ baseUrl: 'http://127.0.0.1:1' }).health().catch((x) => x);
    expect(down).toMatchObject({ status: 0, code: 'network_error' });
  });
});

describe('SDK conversions (api/convert.ts)', () => {
  it('toRelayRequest encodes exactly what the relayer parses', () => {
    for (const t of [fx.transacts.BUY, fx.transacts.SELL, fx.transacts.WITHDRAW]) {
      const parsed = parseRelayBody(body(t), { proofBytes: program.proofBytes });
      const a = parsed.args;
      const again = toRelayRequest(
        { ...a, recipient: a.recipient.toBytes() },
        parsed.nf1,
        parsed.nf2,
        parsed.market,
      );
      expect(again.args.tree_id).toBe(t.args.tree_id);
      expect(parseRelayBody(again, { proofBytes: program.proofBytes })).toEqual(parsed);
      expect(again.market === undefined).toBe(t.action === 4);
    }
  });

  it('toWalletLeaves: hex to bigint, empty memo, minted amount, block time as `t` (unix seconds, null when unknown)', () => {
    const [l, dated] = toWalletLeaves([
      { tree: 2, index: 3, commitment: 'ff'.padStart(64, '0'), memo: '', minted_amount: '42', action: 1, market: null, side: 1, slot: 1, signature: 's', finalized: true },
      { tree: 2, index: 4, commitment: 'ff'.padStart(64, '0'), memo: '', minted_amount: null, action: 1, market: null, side: 1, slot: 2, signature: 't', block_time: 1_796_256_391, finalized: true },
    ]);
    expect(l).toEqual({ tree: 2, index: 3, commitment: 255n, memo: new Uint8Array(0), mintedAmount: 42n, t: null });
    expect(dated).toMatchObject({ index: 4, mintedAmount: null, t: 1_796_256_391 });
  });
});
