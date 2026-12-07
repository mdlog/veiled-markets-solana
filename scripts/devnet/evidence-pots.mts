// Evidence pots on devnet (EVIDENCE-DESIGN §3.1, EVIDENCE-PLAN Task 8): open one on a live venue market, or list them.
// Since 7 Dec 2026 the keeper's pot opener (scripts/devnet/run-pot-opener.sh) opens them on every new listed market;
// `open` remains for other terms or a market it skips.
//
//   source scripts/devnet/env.sh
//   node scripts/devnet/run.mjs evidence-pots status                         # every pot (read-only)
//   node scripts/devnet/run.mjs evidence-pots open <market id> [options]     # admin signs; subsidy from its mUSDC
//   node scripts/devnet/run.mjs evidence-pots sweep <market id> [--dry-run]  # a closed pot's rest to Treasury (anyone may)
//
// open options (devnet defaults of the design):
//   --stake <mUSDC>        what one item puts at risk (default 5)
//   --subsidy <mUSDC>      the most the pot pays beyond the stakes (default 50)
//   --cutoff <unix s>      last moment to commit (default: the market's close_ts; never after it)
//   --judge <pubkey>       the key allowed to post forecasts (default: the AI judge, AI_JUDGE_PUBKEY or the devnet AI key)
//   --p0 <bps,bps[,…]>     the initial forecast, n values summing to 10,000 (default: equal)
//   --dry-run              print what would be sent and simulate it; send nothing
//
// sweep: once the pot is closed, and every item claimed or 30 days (EVIDENCE_SWEEP_DELAY) passed since the market became
// final, what the pot holds goes to Treasury USDC and unclaimed items can no longer claim. Permissionless; the admin key
// signs and pays here.
//
// The admin key is read by path (EVIDENCE_ADMIN_KEYPAIR, default $DEVNET_KEYS/devnet-deployer.json) and never printed;
// only public keys, amounts and transaction links are. The judge is given as a public key: this script never reads the
// AI key file.
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import type { Idl } from '@anchor-lang/core';
import { getAssociatedTokenAddressSync } from '@solana/spl-token';
import { ComputeBudgetProgram, Keypair, PublicKey, Transaction, sendAndConfirmTransaction } from '@solana/web3.js';
import { decodeEvidencePot, evidenceAccountDiscriminator, evidencePotAddress } from '../../packages/sdk/src/venue/evidence.js';
import { openEvidencePotIx, sweepEvidencePotIx } from '../../packages/sdk/src/venue/instructions.js';
import { patientConnection } from './rpc.mjs';

const KEYS = process.env.DEVNET_KEYS ?? '/media/mdlog/mdlog/build-cache/veiled-solana/keys';
const RPC = process.env.DEVNET_RPC ?? 'https://api.devnet.solana.com';
const REPO = process.env.REPO ?? new URL('../..', import.meta.url).pathname;
const ADMIN_KEY_PATH = process.env.EVIDENCE_ADMIN_KEYPAIR ?? `${KEYS}/devnet-deployer.json`;
const VENUE = new PublicKey('8SBHdDfBtEo9BniaiM7oi5gJFdVK2W5rZxYBjnknqNos');
const MUSDC = new PublicKey('3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ');
/** The devnet AI key (judge and voter), as the app's VITE_AI_VOTER names it. */
const AI_JUDGE = process.env.AI_JUDGE_PUBKEY ?? '2W4b5Vx3xyaBPsTTsiUBn12aUWxke2zqvcc2krvFi7VQ';
const STATUS = ['', 'active', 'closed', 'resolved', 'cancelled', 'pending_resolution', 'pending_finalization', 'disputed'];
const conn = patientConnection(RPC);
const idl = JSON.parse(readFileSync(`${REPO}/solana/idl/veiled_venue.json`, 'utf8')) as Idl;
// The package's ESM build has extensionless imports that Node refuses; its CommonJS build loads.
const { BorshAccountsCoder } = createRequire(import.meta.url)('@anchor-lang/core') as typeof import('@anchor-lang/core');
const coder = new BorshAccountsCoder(idl);
const explorer = (sig: string) => `https://explorer.solana.com/tx/${sig}?cluster=devnet`;
const usdc = (v: bigint) => `${Number(v) / 1e6} mUSDC`;
const iso = (t: number | bigint) => new Date(Number(t) * 1000).toISOString().replace('.000Z', 'Z');

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
}

/** A decimal mUSDC amount → micro-units. */
function micro(v: string, what: string): bigint {
  if (!/^\d+(\.\d{1,6})?$/.test(v)) throw new Error(`${what} must be a mUSDC amount (up to 6 decimals)`);
  const [w, f = ''] = v.split('.');
  return BigInt(w!) * 1_000_000n + BigInt(f.padEnd(6, '0'));
}

function equalSplit(n: number): number[] {
  const base = Math.floor(10_000 / n);
  return Array.from({ length: n }, (_, i) => base + (i < 10_000 - base * n ? 1 : 0));
}

interface MarketView {
  n: number;
  status: number;
  closeTs: number;
  resolutionDeadline: number;
  resolvedAt: number;
  escalationTier: number;
  escalatedAt: number;
}
async function readMarket(id: bigint): Promise<MarketView | null> {
  const id8 = Buffer.alloc(8);
  id8.writeBigUInt64LE(id);
  const address = PublicKey.findProgramAddressSync([Buffer.from('market'), id8], VENUE)[0];
  const info = await conn.getAccountInfo(address, 'confirmed');
  if (!info) return null;
  type N = { toString(): string };
  const m = coder.decode('Market', info.data) as {
    n: number; status: number; close_ts: N; resolution_deadline: N; resolved_at: N; escalation_tier: number; escalated_at: N;
  };
  return {
    n: m.n,
    status: m.status,
    closeTs: Number(m.close_ts.toString()),
    resolutionDeadline: Number(m.resolution_deadline.toString()),
    resolvedAt: Number(m.resolved_at.toString()),
    escalationTier: m.escalation_tier,
    escalatedAt: Number(m.escalated_at.toString()),
  };
}

async function status() {
  const list = await conn.getProgramAccounts(VENUE, {
    commitment: 'confirmed',
    filters: [{ memcmp: { offset: 0, encoding: 'base64', bytes: Buffer.from(evidenceAccountDiscriminator('EvidencePot')).toString('base64') } }],
  });
  if (!list.length) {
    console.log('no evidence pots');
    return;
  }
  for (const { pubkey, account } of list) {
    try {
      const p = decodeEvidencePot(account.data);
      console.log(
        `pot ${pubkey.toBase58()}  market ${p.marketId}  judge ${p.judge.toBase58()}  stake ${usdc(p.stake)}  subsidy ${usdc(p.subsidy)}  `
          + `balance ${usdc(p.balance)}  cutoff ${iso(p.cutoff)}  items ${p.items} (judged ${p.judged})  forecast ${p.forecast.slice(0, p.n).join('/')}  `
          + `${p.closed ? 'closed' : 'open'}`,
      );
    } catch (e) {
      console.log(`pot ${pubkey.toBase58()}: cannot decode (${(e as Error).message})`);
    }
  }
}

async function open(idText: string | undefined) {
  if (!idText || !/^\d{1,19}$/.test(idText)) throw new Error('usage: evidence-pots open <market id> [--stake 5] [--subsidy 50] [--cutoff <unix s>] [--judge <pubkey>] [--p0 5000,5000] [--dry-run]');
  const marketId = BigInt(idText);
  const market = await readMarket(marketId);
  if (!market) throw new Error(`market ${marketId} not found on the venue`);
  const now = Math.floor(Date.now() / 1000);
  if (market.status !== 1 || now >= market.closeTs) throw new Error(`market ${marketId} is not trading (${STATUS[market.status] ?? market.status}, closes ${iso(market.closeTs)})`);
  const pot = evidencePotAddress(marketId);
  const existing = await conn.getAccountInfo(pot, 'confirmed');
  if (existing) {
    console.log(`market ${marketId} already has a pot: ${pot.toBase58()}`);
    return;
  }

  const stake = micro(arg('stake') ?? '5', '--stake');
  const subsidy = micro(arg('subsidy') ?? '50', '--subsidy');
  const cutoff = BigInt(arg('cutoff') ?? market.closeTs);
  if (cutoff > BigInt(market.closeTs) || cutoff <= BigInt(now)) throw new Error(`--cutoff must be after now and at most close_ts (${market.closeTs})`);
  const judge = new PublicKey(arg('judge') ?? AI_JUDGE);
  const p0 = arg('p0') ? arg('p0')!.split(',').map((x) => Number(x.trim())) : equalSplit(market.n);
  if (p0.length !== market.n || !p0.every((x) => Number.isInteger(x) && x >= 0) || p0.reduce((a, b) => a + b, 0) !== 10_000) {
    throw new Error(`--p0 must be ${market.n} whole bps values summing to 10,000`);
  }

  const admin = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(ADMIN_KEY_PATH, 'utf8')) as number[]));
  const adminUsdc = getAssociatedTokenAddressSync(MUSDC, admin.publicKey);
  const ix = openEvidencePotIx({ admin: admin.publicKey, marketId, stake, subsidy, cutoff, judge, p0, adminUsdc });
  const tx = new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: 200_000 }), ix);
  console.log(`open pot ${pot.toBase58()} on market ${marketId} (${market.n} outcomes, closes ${iso(market.closeTs)})`);
  console.log(`  admin ${admin.publicKey.toBase58()}  judge ${judge.toBase58()}  stake ${usdc(stake)}  subsidy ${usdc(subsidy)}  cutoff ${iso(cutoff)}  p0 ${p0.join('/')}`);
  if (process.argv.includes('--dry-run')) {
    tx.feePayer = admin.publicKey;
    tx.recentBlockhash = (await conn.getLatestBlockhash('confirmed')).blockhash;
    const sim = await conn.simulateTransaction(tx);
    console.log(sim.value.err ? `simulation failed: ${JSON.stringify(sim.value.err)}\n${(sim.value.logs ?? []).slice(-8).join('\n')}` : 'simulation ok; not sent (--dry-run)');
    return;
  }
  const sig = await sendAndConfirmTransaction(conn, tx, [admin], { commitment: 'confirmed', maxRetries: 5 });
  console.log(`opened: ${explorer(sig)}`);
  const info = await conn.getAccountInfo(pot, 'confirmed');
  if (info) {
    const p = decodeEvidencePot(info.data);
    console.log(`pot ${pot.toBase58()}: balance ${usdc(p.balance)}, forecast ${p.forecast.slice(0, p.n).join('/')}, judge ${p.judge.toBase58()}`);
  }
}

/** EVIDENCE_SWEEP_DELAY (program constants.rs): 30 days after the market became final. */
const SWEEP_DELAY = 30 * 86_400;

/**
 * When the market became final, as `sweep_evidence_pot` counts it (evidence/instructions.rs `final_since`): a resolved
 * market's resolved_at; a cancelled one has no stored time, so the latest the clock could have cancelled it.
 */
async function finalSince(m: MarketView): Promise<number> {
  if (m.status === 3) return m.resolvedAt;
  let t = m.resolutionDeadline;
  if (m.escalationTier !== 0) {
    const cfg = await conn.getAccountInfo(PublicKey.findProgramAddressSync([Buffer.from('venue')], VENUE)[0], 'confirmed');
    const timeout = cfg ? Number((coder.decode('VenueConfig', cfg.data) as { disputed_timeout: { toString(): string } }).disputed_timeout.toString()) : 0;
    t = Math.max(t, m.escalatedAt + timeout);
  }
  return t + 1;
}

async function sweep(idText: string | undefined) {
  if (!idText || !/^\d{1,19}$/.test(idText)) throw new Error('usage: evidence-pots sweep <market id> [--dry-run]');
  const marketId = BigInt(idText);
  const pot = evidencePotAddress(marketId);
  const info = await conn.getAccountInfo(pot, 'confirmed');
  if (!info) throw new Error(`market ${marketId} has no evidence pot`);
  const p = decodeEvidencePot(info.data);
  const market = await readMarket(marketId);
  if (!market) throw new Error(`market ${marketId} not found on the venue`);
  if (!p.closed) throw new Error(`pot ${pot.toBase58()} is still open: close it first (close_evidence_pot)`);
  if (market.status !== 3 && market.status !== 4) throw new Error(`market ${marketId} is not final (${STATUS[market.status] ?? market.status})`);
  if (p.balance === 0n) {
    console.log(`pot ${pot.toBase58()} holds nothing (already swept, or nothing was left)`);
    return;
  }
  const since = await finalSince(market);
  const opens = since + SWEEP_DELAY;
  const now = Math.floor(Date.now() / 1000);
  console.log(`pot ${pot.toBase58()}: balance ${usdc(p.balance)}, ${p.claimed}/${p.items} items claimed, market final since ${iso(since)}`);
  if (p.claimed < p.items && now < opens) throw new Error(`${p.items - p.claimed} item(s) have not claimed: the sweep opens at ${iso(opens)}`);
  const caller = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(ADMIN_KEY_PATH, 'utf8')) as number[]));
  const tx = new Transaction().add(sweepEvidencePotIx({ caller: caller.publicKey, marketId }));
  if (process.argv.includes('--dry-run')) {
    tx.feePayer = caller.publicKey;
    tx.recentBlockhash = (await conn.getLatestBlockhash('confirmed')).blockhash;
    const sim = await conn.simulateTransaction(tx);
    console.log(sim.value.err ? `simulation failed: ${JSON.stringify(sim.value.err)}\n${(sim.value.logs ?? []).slice(-8).join('\n')}` : 'simulation ok; not sent (--dry-run)');
    return;
  }
  const sig = await sendAndConfirmTransaction(conn, tx, [caller], { commitment: 'confirmed', maxRetries: 5 });
  console.log(`swept ${usdc(p.balance)} to Treasury: ${explorer(sig)}`);
}

const cmd = process.argv[2];
if (cmd === 'status') await status();
else if (cmd === 'open') await open(process.argv[3]);
else if (cmd === 'sweep') await sweep(process.argv[3]);
else throw new Error('usage: node scripts/devnet/run.mjs evidence-pots status | open <market id> [options] | sweep <market id> [--dry-run]');
