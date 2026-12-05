// Devnet bootstrap of the Veiled deployment (program DUq696…, deployed by the coordinator). Idempotent: each step
// reads chain (or service) state first and does only what is missing, so it can be rerun after any failure.
//
//   source scripts/devnet/env.sh && node scripts/devnet/run.mjs bootstrap
//
//   0. preflight: key files match the expected public keys, the program's upgrade authority is the admin, the pm-AMM
//      DAO's mUSDC account is its ATA (owner + mint checked on chain)
//   1. initialize (admin) with the devnet parameters below
//   2. tree 0: 7 × advance_tree(0) in one transaction, paid by the relayer
//   3. Treasury: 300 mUSDC from the admin, once
//   4. two curated markets from Treasury liquidity (create_curated_market): SOL price thresholds with a written
//      resolution source, one ending ~45 min after creation (demo resolve/settle/redeem), one ~6 days out
//   5. the service (run-service.sh) is started if it is not up
//   6. global lookup table: created and paid by the relayer (POST /v1/admin/alts/global)
//   7. external markets: live devnet pm-AMM markets vetted (liquidity, ≥ 24 h left, unresolved, not decided),
//      registered through the relayer (POST /v1/markets/:market/register) and listed (POST /v1/admin/markets/:market/
//      list, the returned transaction signed here by the admin). Rerun to top up: earlier listings stay, and new ones
//      are added until five listings outlast LIST_HORIZON_DAYS (default 7)
//
// State, signatures and SOL spent: $DEVNET_DIR/bootstrap.json. Keys are read by path from $DEVNET_KEYS, never printed.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import * as spl from '@solana/spl-token';
import {
  ComputeBudgetProgram, Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, Transaction, sendAndConfirmTransaction,
  type TransactionInstruction,
} from '@solana/web3.js';
import { ApiClientError, VeiledApi } from '../../packages/sdk/src/api/index.js';
import type { MarketSummary } from '../../packages/sdk/src/api/types.js';
import { PM_AMM_DAO, PM_AMM_USDC } from '../../packages/sdk/src/pmamm/index.js';
import {
  PROGRAM_ID, authorityPda, configPda, decodeConfig, decodeMarketRecord, decodeTree, ix, marketAccounts, pmammMarketPda,
  treasuryPda, treePda,
} from '../../packages/sdk/src/program/index.js';
import { patientConnection } from './rpc.mjs';

// ---------------------------------------------------------------- settings

const need = (k: string) => {
  const v = process.env[k];
  if (!v) throw new Error(`${k} is not set: source scripts/devnet/env.sh`);
  return v;
};
const RPC = need('DEVNET_RPC');
const KEYS = need('DEVNET_KEYS');
const DIR = need('DEVNET_DIR');
const API = need('DEVNET_API');
const REPO = need('REPO');
const STATE_FILE = `${DIR}/bootstrap.json`;
const conn = patientConnection(RPC);
const MUSDC = new PublicKey(PM_AMM_USDC.devnet);
const DAO = new PublicKey(PM_AMM_DAO);
const USDC = 1_000_000n;

/** Public keys the coordinator listed for each key file (checked before anything is signed). */
const EXPECTED: Record<string, string> = {
  'devnet-deployer': 'DcrXynXFRoyh1g5LHqPWHFGigXPTh2LuHYAm8ehXX29R',
  'devnet-guardian': 'HdpqoXu6VoV9V4uBCgyMJdY36BGF7VaB59kNWt4Jom2M',
  'devnet-screening': 'FjtjukKPmJeRwwtmiH7qJx7eoz8G4PD6RGT8gst83Ke6',
  'devnet-relayer': 'WryP7sK5uBoqWAg5kWW9onr34xydpoSC2JCehbdqaBd',
  'devnet-demo-user': '7dyU4skZiCFd7UgogT2431wKpVoVpvHwaPwurdTqZ5M4',
};

const PARAMS = {
  cluster: 1,
  minFee: 10_000n,
  // The program's ceiling: relay fees are priced at Pyth's SOL/USD (run-service.sh), and the rent of a new Market,
  // Ticket or evidence item crosses 0.2 mUSDC above SOL $33–50. Config held 0.2 until `veiled-admin propose-fees 0.01 1`
  // and `apply` (600 s timelock); this check refuses a Config still at 0.2.
  maxFee: 1_000_000n,
  minDeposit: 1_000_000n,
  maxDeposit: 1_000_000_000n,
  walletCap24h: 5_000_000_000n,
  tvlCap: 100_000_000_000n,
  maxBuyBps: 1_000,
  attestationMaxTtl: 3_600n,
};
const TREASURY_SEED = 300n * USDC;
const CURATED_LIQUIDITY = 100n * USDC;
/** Lamports the Authority PDA should hold before a curated market (it pays pm-AMM's rent; the rest stays there). */
const AUTHORITY_TARGET = 80_000_000n;

// External market vetting (§12 F-05: an external creator controls liquidity and resolution, so only markets with real
// liquidity, time left and an open outcome are listed).
// `target` listings must outlast the horizon (LIST_HORIZON_DAYS, default 7: past the submission deadline and into
// judging). Listings never get unlisted, so on a rerun the ones that end sooner stay too, on top of the target.
const VET = {
  minLiquidity: 100n * USDC, minSecondsLeft: 24 * 3600, minPrice: 0.03, maxPrice: 0.97, target: 5, min: 3,
  horizonSec: Number(process.env.LIST_HORIZON_DAYS ?? 7) * 86_400,
};
const HERO = 'EYuVxtd7rrMbx1yhWhMtnn8NaAdT5zbK7MfDash4EuZN';

// ---------------------------------------------------------------- state

interface Row { step: string; signature: string; by: string; cu: number | null; feeLamports: number | null; at: string }
interface Curated {
  key: 'short' | 'long';
  marketId: string;
  address: string;
  name: string;
  endTs: number;
  endIso: string;
  threshold: string;
  spotAtCreation: string;
  resolution: string;
  liquidity: string;
  signature: string | null;
}
interface External {
  address: string;
  name: string;
  liquidity: string;
  endIso: string;
  priceYes: number;
  why: string;
  register: string | null;
  list: string | null;
}
interface State {
  program: string;
  rpc: string;
  baseline?: { at: string; lamports: Record<string, number>; adminMusdc: string };
  steps: Row[];
  treasurySeed?: string;
  curated: Curated[];
  globalAlt?: string;
  external: External[];
  rejected: { address: string; name: string; reason: string }[];
  summary?: Record<string, unknown>;
}

const state: State = existsSync(STATE_FILE)
  ? JSON.parse(readFileSync(STATE_FILE, 'utf8'))
  : { program: PROGRAM_ID.toString(), rpc: process.env.DEVNET_RPC_NAME ?? 'public', steps: [], curated: [], external: [], rejected: [] };
const save = () => writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));

// ---------------------------------------------------------------- helpers

function key(name: string): Keypair {
  const kp = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(`${KEYS}/${name}.json`, 'utf8')) as number[]));
  if (EXPECTED[name] && kp.publicKey.toBase58() !== EXPECTED[name]) throw new Error(`${name}.json is not ${EXPECTED[name]}`);
  return kp;
}

const log = (s: string) => console.log(s);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const explorer = (sig: string) => `https://explorer.solana.com/tx/${sig}?cluster=devnet`;
const musdc = (x: bigint) => `${Number(x) / 1e6} mUSDC`;

async function landed(signature: string) {
  for (let i = 0; i < 20; i++) {
    const tx = await conn.getTransaction(signature, { commitment: 'confirmed', maxSupportedTransactionVersion: 0 }).catch(() => null);
    if (tx) return tx;
    await sleep(1_500);
  }
  return null;
}

async function record(step: string, signature: string, by: string): Promise<void> {
  const tx = await landed(signature);
  if (tx?.meta?.err) throw new Error(`${step} failed on chain: ${JSON.stringify(tx.meta.err)}`);
  state.steps.push({ step, signature, by, cu: tx?.meta?.computeUnitsConsumed ?? null, feeLamports: tx?.meta?.fee ?? null, at: new Date().toISOString() });
  save();
  log(`  ✓ ${step}: ${explorer(signature)}${tx?.meta?.computeUnitsConsumed ? ` (${tx.meta.computeUnitsConsumed} CU)` : ''}`);
}

async function send(step: string, ixs: TransactionInstruction[], signers: Keypair[], by: string, cu = 400_000): Promise<string> {
  const tx = new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: cu }), ...ixs);
  tx.feePayer = signers[0]!.publicKey;
  let sig: string;
  try {
    sig = await sendAndConfirmTransaction(conn, tx, signers, { commitment: 'confirmed', maxRetries: 5 });
  } catch (e) {
    const logs = (e as { logs?: string[] }).logs;
    throw new Error(`${step}: ${(e as Error).message}${logs ? `\n${logs.slice(-25).join('\n')}` : ''}`);
  }
  await record(step, sig, by);
  return sig;
}

const tokenAmount = async (account: PublicKey) => (await spl.getAccount(conn, account, 'confirmed').catch(() => null))?.amount ?? null;
const chainNow = async () => (await conn.getBlockTime(await conn.getSlot('confirmed'))) ?? Math.floor(Date.now() / 1000);

async function waitFor<T>(what: string, fn: () => Promise<T | null | undefined | false>, timeoutMs = 120_000): Promise<T> {
  const t0 = Date.now();
  for (;;) {
    const v = await fn().catch(() => null);
    if (v) return v;
    if (Date.now() - t0 > timeoutMs) throw new Error(`timed out waiting for ${what}`);
    await sleep(2_000);
  }
}

/** Retries a service call the public RPC's rate limit failed (429 / 5xx): nothing was sent on those. */
async function retryApi<T>(what: string, fn: () => Promise<T>): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (e) {
      const status = e instanceof ApiClientError ? e.status : 0;
      if (i >= 5 || ![429, 500, 502, 503].includes(status)) throw e;
      const wait = Math.max((e as ApiClientError).retryAfter ?? 0, 5 * (i + 1));
      log(`  … ${what}: HTTP ${status} ${(e as ApiClientError).code}, retrying in ${wait} s`);
      await sleep(wait * 1000);
    }
  }
}

// ---------------------------------------------------------------- curated market questions

async function solSpot(): Promise<number> {
  const r = await fetch('https://api.coinbase.com/v2/prices/SOL-USD/spot', { headers: { 'user-agent': 'veiled-devnet-bootstrap' } });
  if (!r.ok) throw new Error(`Coinbase spot price: HTTP ${r.status}`);
  const amount = Number(((await r.json()) as { data: { amount: string } }).data.amount);
  if (!(amount > 0)) throw new Error('Coinbase spot price: no amount');
  return amount;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const when = (ts: number) => {
  const d = new Date(ts * 1000);
  const hm = `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
  return `${hm} UTC, ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
};

function question(key: 'short' | 'long', spot: number, endTs: number): Pick<Curated, 'name' | 'threshold' | 'resolution'> {
  // Thresholds at today's price, so both markets open near 50 / 50.
  const threshold = key === 'short' ? (Math.round(spot * 10) / 10).toFixed(2) : String(Math.round(spot));
  const name = `Will SOL be >= $${threshold} on Coinbase at ${when(endTs)}?`;
  if (new TextEncoder().encode(name).length > 64) throw new Error(`market name over 64 bytes: ${name}`);
  const resolution =
    `YES if the close of the Coinbase Exchange SOL-USD 1-minute candle ending at ${new Date(endTs * 1000).toISOString()} ` +
    `(GET https://api.exchange.coinbase.com/products/SOL-USD/candles?granularity=60&start=${endTs - 60}&end=${endTs}) is ` +
    `>= $${threshold}, otherwise NO. Cross-check: Pyth SOL/USD (Hermes) at the same second; Coinbase decides if they differ. ` +
    'Resolved by the Veiled admin with resolve_curated_market after the end time.';
  return { name, threshold, resolution };
}

async function unusedMarketId(): Promise<bigint> {
  for (;;) {
    const id = BigInt(Math.floor(Math.random() * 2 ** 48));
    if (!(await conn.getAccountInfo(pmammMarketPda(id)))) return id;
  }
}

// ---------------------------------------------------------------- steps

async function main() {
  const admin = key('devnet-deployer');
  const relayer = key('devnet-relayer');
  const guardian = key('devnet-guardian').publicKey;
  const screening = key('devnet-screening').publicKey;
  const demo = key('devnet-demo-user').publicKey;
  log(`Veiled devnet bootstrap: program ${PROGRAM_ID.toString()}, ${state.rpc} RPC, state ${STATE_FILE}`);

  // 0. Preflight.
  const programInfo = await conn.getAccountInfo(new PublicKey(PROGRAM_ID.toString()));
  if (!programInfo?.executable) throw new Error('the Veiled program is not deployed on this cluster');
  const programData = PublicKey.findProgramAddressSync([new PublicKey(PROGRAM_ID.toString()).toBytes()], new PublicKey('BPFLoaderUpgradeab1e11111111111111111111111'))[0];
  const pd = await conn.getAccountInfo(programData);
  const upgradeAuthority = pd && pd.data[12] === 1 ? new PublicKey(pd.data.subarray(13, 45)) : null;
  if (!upgradeAuthority?.equals(admin.publicKey)) throw new Error(`upgrade authority is ${upgradeAuthority?.toBase58() ?? 'none'}, not the admin`);
  const daoUsdc = spl.getAssociatedTokenAddressSync(MUSDC, DAO, true);
  const dao = await spl.getAccount(conn, daoUsdc, 'confirmed');
  if (!dao.owner.equals(DAO) || !dao.mint.equals(MUSDC)) throw new Error('the pm-AMM DAO mUSDC account has the wrong owner or mint');
  const adminUsdc = spl.getAssociatedTokenAddressSync(MUSDC, admin.publicKey);
  if (!state.baseline) {
    const lamports: Record<string, number> = {};
    for (const [n, k] of [['admin', admin.publicKey], ['relayer', relayer.publicKey], ['demo_user', demo]] as const) {
      lamports[n] = await conn.getBalance(k, 'confirmed');
    }
    state.baseline = { at: new Date().toISOString(), lamports, adminMusdc: String((await tokenAmount(adminUsdc)) ?? 0n) };
    save();
  }
  log(`  ✓ preflight: keys match, upgrade authority = admin, DAO mUSDC ${daoUsdc.toBase58()} (owner ${DAO.toBase58()})`);

  // 1. initialize.
  let cfgInfo = await conn.getAccountInfo(configPda());
  if (!cfgInfo) {
    await send('initialize', [
      ix.initialize({ admin: admin.publicKey, usdcMint: MUSDC, daoUsdc, params: { ...PARAMS, guardian, screeningSigner: screening } }),
    ], [admin], 'admin');
    cfgInfo = await conn.getAccountInfo(configPda());
  } else {
    log('  · initialize: Config exists');
  }
  const cfg = decodeConfig(cfgInfo!.data);
  const drift = Object.entries({
    cluster: [cfg.cluster, PARAMS.cluster], guardian: [cfg.guardian.toBase58(), guardian.toBase58()],
    screeningSigner: [cfg.screeningSigner.toBase58(), screening.toBase58()], minFee: [cfg.minFee, PARAMS.minFee],
    maxFee: [cfg.maxFee, PARAMS.maxFee], minDeposit: [cfg.minDeposit, PARAMS.minDeposit], maxDeposit: [cfg.maxDeposit, PARAMS.maxDeposit],
    walletCap24h: [cfg.walletCap24h, PARAMS.walletCap24h], tvlCap: [cfg.tvlCap, PARAMS.tvlCap], maxBuyBps: [cfg.maxBuyBps, PARAMS.maxBuyBps],
    attestationMaxTtl: [cfg.attestationMaxTtl, PARAMS.attestationMaxTtl], usdcMint: [cfg.usdcMint.toBase58(), MUSDC.toBase58()],
    daoUsdc: [cfg.daoUsdc.toBase58(), daoUsdc.toBase58()], admin: [cfg.admin.toBase58(), admin.publicKey.toBase58()],
  }).filter(([, [a, b]]) => String(a) !== String(b));
  if (drift.length) throw new Error(`Config differs from the devnet parameters: ${drift.map(([k, [a, b]]) => `${k} ${a} ≠ ${b}`).join(', ')}`);
  log('  ✓ Config matches the devnet parameters');

  // 2. Tree 0 (relayer-paid).
  const tree0 = await conn.getAccountInfo(treePda(0));
  const treeBytes = 66_880;
  if (!tree0 || tree0.data.length < treeBytes) {
    const steps = ix.advanceTreeInstructions({ payer: relayer.publicKey, id: 0, currentDataLength: tree0?.data.length ?? 0 });
    await send(`advance_tree(0) × ${steps.length}: tree 0`, steps, [relayer], 'relayer', 1_400_000);
  } else {
    log('  · tree 0 exists');
  }
  const t0 = decodeTree((await conn.getAccountInfo(treePda(0)))!.data);
  log(`  ✓ tree 0: ${t0.nextIndex} leaves`);

  // 3. Treasury seed (once).
  const treasury = treasuryPda();
  if (!state.treasurySeed) {
    const have = (await tokenAmount(treasury)) ?? 0n;
    const amount = TREASURY_SEED > have ? TREASURY_SEED - have : 0n;
    if (amount > 0n) {
      state.treasurySeed = await send(`Treasury seed ${musdc(amount)}`, [
        spl.createTransferCheckedInstruction(adminUsdc, MUSDC, treasury, admin.publicKey, amount, 6),
      ], [admin], 'admin');
    } else {
      state.treasurySeed = 'already funded';
    }
    save();
  } else {
    log('  · Treasury already seeded');
  }
  log(`  ✓ Treasury USDC ${treasury.toBase58()}: ${musdc((await tokenAmount(treasury)) ?? 0n)}`);

  // 4. Curated markets.
  for (const k of ['short', 'long'] as const) {
    let c = state.curated.find((x) => x.key === k);
    if (c && (await conn.getAccountInfo(marketAccounts(new PublicKey(c.address)).record))) {
      log(`  · curated (${k}) exists: ${c.name}`);
      continue;
    }
    const now = await chainNow();
    if (!c || (k === 'short' && c.endTs - now < 30 * 60)) {
      // Plan it (saved before sending, so a rerun reuses the id instead of creating a second market).
      const endTs = k === 'short' ? Math.ceil((now + 45 * 60) / 300) * 300 : Math.ceil((now + 6 * 86_400) / 3600) * 3600;
      const spot = await solSpot();
      const marketId = await unusedMarketId();
      const q = question(k, spot, endTs);
      c = {
        key: k, marketId: marketId.toString(), address: pmammMarketPda(marketId).toBase58(), ...q, endTs,
        endIso: new Date(endTs * 1000).toISOString(), spotAtCreation: spot.toFixed(3), liquidity: CURATED_LIQUIDITY.toString(), signature: null,
      };
      state.curated = [...state.curated.filter((x) => x.key !== k), c];
      save();
    }
    const authority = await conn.getBalance(authorityPda(), 'confirmed');
    const funding = AUTHORITY_TARGET > BigInt(authority) ? AUTHORITY_TARGET - BigInt(authority) : 0n;
    c.signature = await send(`create_curated_market (${k}): ${c.name}`, [
      ix.createCuratedMarket({
        admin: admin.publicKey, usdcMint: MUSDC, market: new PublicKey(c.address),
        params: { marketId: BigInt(c.marketId), endTs: BigInt(c.endTs), name: c.name, initialPriceBps: 5000, liquidity: CURATED_LIQUIDITY, authorityFunding: funding },
      }),
    ], [admin], 'admin', 1_400_000);
    save();
    const rec = decodeMarketRecord((await conn.getAccountInfo(marketAccounts(new PublicKey(c.address)).record))!.data);
    if (!rec.curated || !rec.listed) throw new Error(`curated market ${c.address} is not curated + listed`);
  }

  // 5. The service.
  if (!(await fetch(`${API}/v1/health`).then((r) => r.ok).catch(() => false))) {
    log('  · starting the service (scripts/devnet/run-service.sh)');
    execFileSync('bash', [`${REPO}/scripts/devnet/run-service.sh`], { stdio: 'inherit' });
  }
  const api = new VeiledApi({ baseUrl: API, timeoutMs: 120_000 });
  const adminApi = new VeiledApi({
    baseUrl: API,
    timeoutMs: 120_000,
    headers: { authorization: `Bearer ${readFileSync(`${DIR}/admin-token`, 'utf8').trim()}` },
  });
  await waitFor('the service to read Config', async () => (await api.config()).deployed, 120_000);
  log(`  ✓ service up at ${API}`);

  // 6. Global lookup table (relayer-paid).
  const alt = await retryApi('global lookup table', () => adminApi.adminGlobalAlt());
  if (state.globalAlt !== alt.address) {
    state.globalAlt = alt.address;
    save();
  }
  log(`  ✓ global lookup table ${alt.address} (${alt.entries} entries; tables: ${alt.tables.length})`);

  // 7. External markets.
  const index = await waitFor('the market index', async () => {
    const r = await api.markets({ status: 'live', collateral: MUSDC.toBase58() });
    return r.count > 0 ? r : null;
  }, 180_000);
  const now = await chainNow();
  const authorityKey = authorityPda().toBase58();
  const reasonAgainst = (m: MarketSummary): string | null => {
    if (m.authority === authorityKey || m.curated) return 'curated (ours)';
    if (m.resolved) return 'resolved';
    if (!m.tradable) return 'not tradable (collateral or status)';
    if (m.end_ts - now < VET.minSecondsLeft) return `ends in ${((m.end_ts - now) / 3600).toFixed(1)} h (< 24 h)`;
    const liq = BigInt(m.liquidity ?? '0');
    if (liq < VET.minLiquidity) return `vault ${musdc(liq)} (< ${musdc(VET.minLiquidity)})`;
    if (m.price_yes < VET.minPrice || m.price_yes > VET.maxPrice) return `price ${m.price_yes.toFixed(3)}: outcome all but decided`;
    // A question a user can read (machine-coded names such as "RAIN:USW…:GE250:T…" are not).
    if (!m.name.trim() || /[^\x20-\x7e]/.test(m.name) || (m.name.match(/ /g)?.length ?? 0) < 2) return 'no readable question';
    return null;
  };
  const all = index.markets;
  const lasting = (m: MarketSummary) => m.end_ts - now >= VET.horizonSec;
  const liqOf = (m: MarketSummary) => BigInt(m.liquidity ?? '0');
  // Markets that outlast the horizon first, then the deepest vault.
  const ok = all.filter((m) => !reasonAgainst(m))
    .sort((a, b) => Number(lasting(b)) - Number(lasting(a)) || (liqOf(b) > liqOf(a) ? 1 : liqOf(b) < liqOf(a) ? -1 : 0));
  // Markets listed on an earlier run stay while live; new ones are added until VET.target listings outlast the
  // horizon, at most one per creator (the creator controls resolution, so the listing spreads that trust).
  const byAddress = new Map(all.map((m) => [m.address, m]));
  const chosen: MarketSummary[] = state.external.map((e) => byAddress.get(e.address)).filter((m): m is MarketSummary => !!m);
  const creators = new Set(chosen.map((m) => m.authority));
  for (const m of ok) {
    const lastingCount = chosen.filter(lasting).length;
    if (chosen.length >= VET.target && lastingCount >= VET.target) break;
    if (chosen.length >= VET.target && !lasting(m)) continue;
    if (creators.has(m.authority) || chosen.some((c) => c.address === m.address)) continue;
    chosen.push(m);
    creators.add(m.authority);
  }
  const hero = all.find((m) => m.address === HERO) ?? (await api.market(HERO).then((r) => r.market).catch(() => null));
  const heroWhy = hero ? reasonAgainst(hero) : 'not found by the market index';
  state.rejected = heroWhy
    ? [{ address: HERO, name: hero?.name ?? '', reason: `Radar hero market: ${heroWhy}${hero ? ` (status ${hero.status}, ended ${new Date(hero.end_ts * 1000).toISOString()})` : ''}` }]
    : [];
  save();
  const horizonIso = new Date((now + VET.horizonSec) * 1000).toISOString();
  log(`  · ${all.length} live mUSDC markets, ${ok.length} pass vetting; listing ${chosen.length} (one per creator), ${chosen.filter(lasting).length} live past ${horizonIso}${heroWhy ? `; hero EYuV…: ${heroWhy}` : ''}`);
  if (chosen.length < VET.min) log(`  ! only ${chosen.length} external markets pass vetting (wanted at least ${VET.min})`);
  if (chosen.filter(lasting).length < VET.target) log(`  ! only ${chosen.filter(lasting).length} listings outlast ${horizonIso} (wanted ${VET.target})`);
  for (const m of chosen) {
    let e = state.external.find((x) => x.address === m.address);
    if (!e) {
      e = {
        address: m.address, name: m.name, liquidity: m.liquidity ?? '0', endIso: new Date(m.end_ts * 1000).toISOString(), priceYes: m.price_yes,
        why: `vault ${musdc(BigInt(m.liquidity ?? '0'))}, ends ${new Date(m.end_ts * 1000).toISOString()} (${((m.end_ts - now) / 86_400).toFixed(1)} d left), ` +
          `unresolved, YES at ${m.price_yes.toFixed(3)}, mUSDC collateral, external creator ${m.authority}`,
        register: null, list: null,
      };
      state.external.push(e);
      save();
    }
    const recKey = marketAccounts(new PublicKey(m.address)).record;
    if (!(await conn.getAccountInfo(recKey))) {
      const reg = await retryApi(`register ${m.address}`, () => api.registerMarket(m.address));
      if (reg.signature) {
        e.register = reg.signature;
        await record(`register_market (relayer-paid): ${m.name}`, reg.signature, 'relayer');
      }
      await waitFor('the MarketRecord', () => conn.getAccountInfo(recKey));
    } else if (!e.register) {
      e.register = 'already registered';
    }
    const rec = decodeMarketRecord((await conn.getAccountInfo(recKey))!.data);
    if (!rec.listed) {
      const listing = await retryApi(`list ${m.address}`, () => adminApi.adminListMarket(m.address, true));
      if (listing.admin !== admin.publicKey.toBase58()) throw new Error(`the service prepared the listing for ${listing.admin}`);
      const tx = Transaction.from(Buffer.from(listing.transaction, 'base64'));
      tx.partialSign(admin);
      const sig = await conn.sendRawTransaction(tx.serialize(), { maxRetries: 5 });
      await conn.confirmTransaction({ signature: sig, blockhash: listing.recent_blockhash, lastValidBlockHeight: listing.last_valid_block_height }, 'confirmed');
      e.list = sig;
      await record(`set_market_listed (API-prepared, admin-signed): ${m.name}`, sig, 'admin');
    } else if (!e.list) {
      e.list = 'already listed';
    }
    save();
    await sleep(3_000); // gentle on the public RPC between registrations
  }

  // Summary: SOL spent since the first run, what is live.
  const lamports: Record<string, number> = {};
  for (const [n, k] of [['admin', admin.publicKey], ['relayer', relayer.publicKey], ['demo_user', demo]] as const) {
    lamports[n] = await conn.getBalance(k, 'confirmed');
  }
  const spent = Object.fromEntries(Object.entries(lamports).map(([n, v]) => [n, (state.baseline!.lamports[n]! - v) / LAMPORTS_PER_SOL]));
  const finalCfg = decodeConfig((await conn.getAccountInfo(configPda()))!.data);
  state.summary = {
    at: new Date().toISOString(),
    config: configPda().toBase58(),
    activeTree: finalCfg.activeTree,
    treasuryUsdc: treasury.toBase58(),
    treasuryBalance: String((await tokenAmount(treasury)) ?? 0n),
    poolUsdc: finalCfg.poolUsdc.toBase58(),
    authority: authorityPda().toBase58(),
    authorityLamports: await conn.getBalance(authorityPda(), 'confirmed'),
    daoUsdc: daoUsdc.toBase58(),
    globalAlt: state.globalAlt,
    lamportsNow: lamports,
    solSpentSinceBaseline: spent,
  };
  save();
  log(`\nbootstrap done: ${state.curated.length} curated + ${state.external.length} external markets listed; SOL spent ${JSON.stringify(spent)}`);
  log(`state: ${STATE_FILE}`);
}

main().catch((e) => {
  console.error(`\nbootstrap FAILED: ${(e as Error).message}`);
  process.exitCode = 1;
});
