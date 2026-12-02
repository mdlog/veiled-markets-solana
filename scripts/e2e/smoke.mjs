#!/usr/bin/env node
// Smoke checks of services/api against the harness localnet: every read endpoint, against the market and trades
// setup-market.mjs created. Exits non-zero on the first failed check; prints a short JSON summary on success.
import { readFileSync } from 'node:fs';

const E2E_DIR = process.env.E2E_DIR;
const API = process.env.E2E_API;
if (!E2E_DIR || !API) throw new Error('source scripts/e2e/env.sh first');
const net = JSON.parse(readFileSync(`${E2E_DIR}/localnet.json`, 'utf8'));

async function get(path, expectStatus = 200) {
  const r = await fetch(`${API}${path}`);
  const body = await r.json();
  if (r.status !== expectStatus) throw new Error(`${path}: HTTP ${r.status} ${JSON.stringify(body).slice(0, 300)}`);
  return body;
}
function check(cond, what) {
  if (!cond) throw new Error(`check failed: ${what}`);
  console.log(`ok  ${what}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function bs58decode(s) {
  const A = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  let n = 0n;
  for (const c of s) n = n * 58n + BigInt(A.indexOf(c));
  const hex = n.toString(16).padStart(64, '0');
  return Uint8Array.from(Buffer.from(hex.slice(-64), 'hex'));
}

const health = await get('/v1/health');
check(health.rpc.ok && health.db.ok, 'health: rpc and db ok');
check(health.relayer.enabled && health.relayer.balance_sol >= 1, 'health: relayer funded');

const config = await get('/v1/config');
check(config.cluster === 'localnet' && config.usdc_mint === net.usdcMint, 'config: localnet + harness mint');

// The index refreshes every 5 s: wait for the new market.
let mk;
for (let i = 0; i < 20 && !mk; i++) {
  mk = (await get('/v1/markets?status=live')).markets.find((m) => m.address === net.market);
  if (!mk) await sleep(1000);
}
check(!!mk, 'markets: harness market listed as live');
check(mk.tradable && Number(mk.liquidity) > 0 && mk.price_yes > 0.5, `markets: tradable, liquidity ${mk.liquidity}, price_yes ${mk.price_yes} (> 0.5 after YES buys)`);

let detail;
for (let i = 0; i < 10; i++) {
  detail = await get(`/v1/markets/${net.market}`);
  if (detail.swaps.length >= 3) break;
  await sleep(1500);
}
check(detail.swaps.length === 3, 'market detail: 3 public swaps indexed');
check(detail.history.some((h) => h.source === 'swap'), 'market detail: price history from swaps');

const radar = await get(`/v1/radar/market/${net.market}`);
const owners = new Map(radar.holders.map((h) => [`${h.owner}:${h.side}`, h]));
check(owners.has(`${net.trader}:1`) && owners.has(`${net.trader}:2`), 'radar market: trader holds YES and NO');

const wallet = await get(`/v1/radar/wallet/${net.trader}`);
check(wallet.positions.length === 2 && wallet.positions.every((p) => p.market === net.market), 'radar wallet: two positions in the harness market');

const quote = await get(`/v1/quote?action=buy&market=${net.market}&side=1&amount=10000000&slippage_bps=100`);
check(BigInt(quote.expected_output) > 0n && BigInt(quote.min_output) < BigInt(quote.expected_output), `quote: buy 10 USDC → ${quote.expected_output} YES`);
check(quote.network_rent_lamports === String(2 * 946_560), `quote: fee split, network rent ${quote.network_rent_lamports} lamports (2 nullifier PDAs)`);

// Relayer-paid registration: refused until Veiled is initialized on this localnet, then registers (idempotently).
const reg = await fetch(`${API}/v1/markets/${net.market}/register`, { method: 'POST' });
const regBody = await reg.json();
if (config.deployed) check(reg.status === 200 && regBody.market === net.market, `register: ${regBody.idempotent ? 'already registered' : regBody.signature}`);
else check(reg.status === 503 && regBody.error.code === 'program_not_initialized', 'register: refused until the program is initialized');

const screen = await get(`/v1/screen?address=${net.trader}`);
check(screen.message.length === 178 && screen.cluster === 3 && screen.message.slice(32, 96) === Buffer.from(bs58decode(config.program_id ?? '')).toString('hex'), 'screen: 89-byte attestation bound to the program id, localnet');

const tree = await get('/v1/tree?from=0');
check(Array.isArray(tree.leaves), `tree: ${tree.leaves.length} leaves`);
await get('/v1/tree/root');
await get('/v1/nullifiers');
await get('/v1/radar/market/11111111111111111111111111111111', 404);

console.log(JSON.stringify({
  smoke: 'passed',
  market: { address: mk.address, name: mk.name, price_yes: mk.price_yes, liquidity: mk.liquidity, swaps: detail.swaps.length },
  radar: radar.totals,
  program_deployed: config.deployed,
}));
