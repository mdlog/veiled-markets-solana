// Resolves a curated devnet market by its written rule (docs/solana/DEVNET.md), settles it, and redeems the demo
// user's winning shares privately through the relayer.
//
//   source scripts/devnet/env.sh && node scripts/devnet/run.mjs resolve [short|long] [--check]   (default: short)
//   --check: preflight only (indexer vs chain, the demo user's share notes); sends nothing, writes nothing.
//
// Rule: YES if the close of the Coinbase Exchange SOL-USD 1-minute candle that ends at the market's end time is at or
// above the threshold, otherwise NO. Cross-check: Pyth SOL/USD. Pyth's HTTP APIs (Hermes, Benchmarks) now need an
// API key, so the cross-check reads Pyth on chain instead: the sponsored SOL/USD PriceUpdateV2 account on devnet,
// sampled around the end time (the update whose publish_time is closest to it, at or before). Coinbase decides if the
// two fall on different sides of the threshold.
//
// Idempotent: resolve, settle and redeem are each skipped when already done. Evidence (raw candle JSON, Pyth samples)
// and signatures: $DEVNET_DIR/resolve-<key>.json. Keys are read by path, never printed.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { ed25519 } from '@noble/curves/ed25519';
import {
  ComputeBudgetProgram, Connection, Keypair, PublicKey, Transaction, sendAndConfirmTransaction, type TransactionInstruction,
  type VersionedTransactionResponse,
} from '@solana/web3.js';
import * as spl from '@solana/spl-token';
import { ApiClientError, VeiledApi, toRelayRequest, toWalletLeaves } from '../../packages/sdk/src/api/index.js';
import { bigIntToBytes, bytesToHex } from '../../packages/sdk/src/bytes.js';
import { ACTION, KIND } from '../../packages/sdk/src/constants.js';
import { deriveKeys, keyMessageBytes, origin } from '../../packages/sdk/src/notes.js';
import { PM_AMM_USDC, decodeMarket } from '../../packages/sdk/src/pmamm/index.js';
import {
  PROGRAM_ID, decodeMarketRecord, decodeTree, eventsFromTransaction, ix, marketAccounts, treePda, type LeavesEvent,
  type SettledEvent,
} from '../../packages/sdk/src/program/index.js';
import { proveSpend, terminateProver } from '../../packages/sdk/src/prover.js';
import { TreeSet } from '../../packages/sdk/src/tree.js';
import { type OwnedNote, type SpendingKeys, planTransact, scanNotes, withProof } from '../../packages/sdk/src/wallet.js';
import { patientConnection } from './rpc.mjs';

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
const ARGS = process.argv.slice(2);
const CHECK = ARGS.includes('--check');
const WHICH = (ARGS.find((a) => !a.startsWith('--')) ?? 'short') as 'short' | 'long' | 'demo';
const OUT = CHECK ? '/dev/null' : `${DIR}/resolve-${WHICH}.json`;
const conn = patientConnection(RPC);
const api = new VeiledApi({ baseUrl: API, timeoutMs: 180_000 });
const MUSDC = new PublicKey(PM_AMM_USDC.devnet);
const CLUSTER = 1;
const ARTIFACTS = { wasmUrl: `${REPO}/circuits/build/spend_v2.wasm`, zkeyUrl: `${REPO}/circuits/build/spend_v2_final.zkey` };
/** Pyth sponsored SOL/USD price feed account (PriceUpdateV2, owner rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ). */
const PYTH_SOL_USD = new PublicKey('7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE');
const PYTH_FEED_ID = 'ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d';
const UA = { 'user-agent': 'veiled-devnet-resolve' };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const explorer = (sig: string) => `https://explorer.solana.com/tx/${sig}?cluster=devnet`;
const chainNow = async () => (await conn.getBlockTime(await conn.getSlot('confirmed'))) ?? Math.floor(Date.now() / 1000);

const out: Record<string, unknown> = !CHECK && existsSync(OUT) ? JSON.parse(readFileSync(OUT, 'utf8')) : {};
const save = () => writeFileSync(OUT, JSON.stringify(out, null, 2));
const key = (name: string) => Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(`${KEYS}/${name}.json`, 'utf8')) as number[]));

async function waitFor<T>(what: string, fn: () => Promise<T | null | undefined | false>, timeoutMs = 180_000, stepMs = 2_000): Promise<T> {
  const t0 = Date.now();
  for (;;) {
    const v = await fn().catch(() => null);
    if (v) return v;
    if (Date.now() - t0 > timeoutMs) throw new Error(`timed out waiting for ${what}`);
    await sleep(stepMs);
  }
}

// ---------------------------------------------------------------- evidence

interface PythSample { price: number; conf: number; publishTime: number; readAt: string; slot: number }

async function readPyth(): Promise<PythSample | null> {
  const res = await conn.getAccountInfoAndContext(PYTH_SOL_USD, 'confirmed');
  const acc = res.value;
  if (!acc || acc.owner.toBase58() !== 'rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ') return null;
  const d = Buffer.from(acc.data);
  let o = 8 + 32;
  o += d[o] === 0 ? 2 : 1; // VerificationLevel: Partial { num_signatures } | Full
  if (d.subarray(o, o + 32).toString('hex') !== PYTH_FEED_ID) return null;
  o += 32;
  const price = d.readBigInt64LE(o);
  const conf = d.readBigUInt64LE(o + 8);
  const expo = d.readInt32LE(o + 16);
  const publishTime = Number(d.readBigInt64LE(o + 20));
  return { price: Number(price) * 10 ** expo, conf: Number(conf) * 10 ** expo, publishTime, readAt: new Date().toISOString(), slot: res.context.slot };
}

/** Samples Pyth until `until` (unix s); returns every distinct update seen. */
async function samplePyth(until: number): Promise<PythSample[]> {
  const seen = new Map<number, PythSample>();
  while (Date.now() / 1000 < until) {
    const s = await readPyth().catch(() => null);
    if (s && !seen.has(s.publishTime)) seen.set(s.publishTime, s);
    await sleep(2_000);
  }
  return [...seen.values()].sort((a, b) => a.publishTime - b.publishTime);
}

async function coinbaseCandle(endTs: number): Promise<{ url: string; raw: unknown; candle: number[] }> {
  const url = `https://api.exchange.coinbase.com/products/SOL-USD/candles?granularity=60&start=${endTs - 60}&end=${endTs}`;
  return waitFor('the Coinbase candle', async () => {
    const r = await fetch(url, { headers: UA });
    if (!r.ok) return null;
    const raw = (await r.json()) as number[][];
    // Rows are [time (bucket start), low, high, open, close, volume]; the candle ending at endTs starts at endTs - 60.
    const candle = Array.isArray(raw) ? raw.find((c) => c[0] === endTs - 60) : undefined;
    return candle ? { url, raw, candle } : null;
  }, 300_000, 5_000);
}

// ---------------------------------------------------------------- the demo user's private view

const user = key('devnet-demo-user');
if (user.publicKey.toBase58() !== '7dyU4skZiCFd7UgogT2431wKpVoVpvHwaPwurdTqZ5M4') throw new Error('devnet-demo-user.json is not the expected key');
const userUsdc = spl.getAssociatedTokenAddressSync(MUSDC, user.publicKey);
const keys: SpendingKeys = { ...deriveKeys(ed25519.sign(keyMessageBytes(), user.secretKey.subarray(0, 32))), origin: origin(user.publicKey) };

async function sync() {
  const leaves = toWalletLeaves(await api.allTrees());
  const trees = TreeSet.fromLeaves(leaves);
  const active = (await api.treeRoot()).active_tree;
  const chain = decodeTree((await conn.getAccountInfo(treePda(active)))!.data);
  const tree = trees.has(active) ? trees.get(active) : null;
  if (!tree || BigInt(tree.size) !== chain.nextIndex || bytesToHex(bigIntToBytes(tree.root(), 32)) !== bytesToHex(chain.root)) {
    throw new Error(`indexer tree ${active} does not match the chain (${chain.nextIndex} leaves)`);
  }
  return { trees, notes: scanNotes(keys, leaves, { spent: (await api.allNullifiers()).nullifiers }) };
}

function inspect(tx: VersionedTransactionResponse) {
  const msg = tx.transaction.message;
  const wire = Buffer.from(msg.serialize());
  const loaded = [...(tx.meta?.loadedAddresses?.writable ?? []), ...(tx.meta?.loadedAddresses?.readonly ?? [])];
  const accounts = [...msg.staticAccountKeys, ...loaded];
  const has = (k: PublicKey) => accounts.some((a) => a.equals(k)) || wire.includes(Buffer.from(k.toBytes()));
  return { signer: msg.staticAccountKeys[0]!.toBase58(), userKeyInTx: has(user.publicKey), userUsdcInTx: has(userUsdc), bytes: wire.length + 1 + 64 * tx.transaction.signatures.length };
}

async function send(step: string, ixs: TransactionInstruction[], signer: Keypair): Promise<string> {
  const tx = new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }), ...ixs);
  try {
    const sig = await sendAndConfirmTransaction(conn, tx, [signer], { commitment: 'confirmed', maxRetries: 5 });
    console.log(`  ✓ ${step}: ${explorer(sig)}`);
    return sig;
  } catch (e) {
    const logs = (e as { logs?: string[] }).logs;
    throw new Error(`${step}: ${(e as Error).message}${logs ? `\n${logs.slice(-15).join('\n')}` : ''}`);
  }
}

// ---------------------------------------------------------------- main

async function main() {
  const boot = JSON.parse(readFileSync(`${DIR}/bootstrap.json`, 'utf8')) as {
    curated: { key: string; address: string; marketId: string; name: string; endTs: number; threshold: string }[];
  };
  const c = boot.curated.find((x) => x.key === WHICH);
  if (!c) throw new Error(`no ${WHICH} curated market in bootstrap.json`);
  const market = new PublicKey(c.address);
  const marketId = BigInt(c.marketId);
  const threshold = Number(c.threshold);
  const admin = key('devnet-deployer');
  if (admin.publicKey.toBase58() !== 'DcrXynXFRoyh1g5LHqPWHFGigXPTh2LuHYAm8ehXX29R') throw new Error('devnet-deployer.json is not the admin');
  if (CHECK) {
    // Preflight only: the indexer matches the chain and the demo user's private share notes in this market.
    const { notes } = await sync();
    const mine = notes.filter((n) => n.status === 'unspent' && n.kind === KIND.SHARES && n.asset === marketId);
    const usdc = notes.filter((n) => n.status === 'unspent' && n.kind === KIND.USDC).reduce((s, n) => s + n.amount, 0n);
    console.log(`  ✓ indexer matches the chain; demo user: ${mine.map((n) => `${n.amount} ${n.sub === 1 ? 'YES' : 'NO'}`).join(', ') || 'no shares'} in this market, ${Number(usdc) / 1e6} private mUSDC`);
    const pm = decodeMarket(market.toBase58(), (await conn.getAccountInfo(market))!.data);
    console.log(`  · pm-AMM market resolved=${pm.resolved} winningSide=${pm.winningSide}; chain time ${new Date((await chainNow()) * 1000).toISOString()}`);
    return;
  }
  Object.assign(out, { market: c.address, name: c.name, endTs: c.endTs, endIso: new Date(c.endTs * 1000).toISOString(), threshold: c.threshold });
  save();
  console.log(`${c.name} (${c.address}), ends ${new Date(c.endTs * 1000).toISOString()}`);

  // 1. Evidence: Pyth on chain around the end (sampled live), then the Coinbase candle once published.
  if (!out.pyth) {
    const now = Date.now() / 1000;
    if (now > c.endTs + 30) throw new Error('too late to sample Pyth around the end time; record the Pyth cross-check by hand');
    if (now < c.endTs - 45) {
      console.log(`  · waiting ${Math.round(c.endTs - 45 - now)} s to sample Pyth from end − 45 s`);
      await sleep((c.endTs - 45 - now) * 1000);
    }
    const samples = await samplePyth(c.endTs + 20);
    const before = samples.filter((s) => s.publishTime <= c.endTs).at(-1) ?? null;
    const after = samples.find((s) => s.publishTime > c.endTs) ?? null;
    out.pyth = { account: PYTH_SOL_USD.toBase58(), feedId: PYTH_FEED_ID, atOrBeforeEnd: before, firstAfterEnd: after, samples };
    save();
    console.log(`  ✓ Pyth on chain: ${before ? `$${before.price.toFixed(4)} ± ${before.conf.toFixed(4)} published ${new Date(before.publishTime * 1000).toISOString()}` : 'no update at or before the end'}`);
  }
  if (!out.coinbase) {
    await waitFor('the market end on chain', async () => (await chainNow()) > c.endTs, 300_000, 3_000);
    // Let late trades settle into the bucket, then require two identical reads 10 s apart.
    const settleAt = c.endTs + 30 - Date.now() / 1000;
    if (settleAt > 0) await sleep(settleAt * 1000);
    let cb = await coinbaseCandle(c.endTs);
    for (;;) {
      await sleep(10_000);
      const again = await coinbaseCandle(c.endTs);
      if (JSON.stringify(again.candle) === JSON.stringify(cb.candle)) break;
      cb = again;
    }
    const [time, low, high, open, close, volume] = cb.candle as [number, number, number, number, number, number];
    out.coinbase = { url: cb.url, response: cb.raw, candle: { time, timeIso: new Date(time * 1000).toISOString(), low, high, open, close, volume }, fetchedAt: new Date().toISOString() };
    save();
    console.log(`  ✓ Coinbase candle ${new Date(time * 1000).toISOString()}–${new Date((time + 60) * 1000).toISOString()}: close $${close}`);
  }
  const close = (out.coinbase as { candle: { close: number } }).candle.close;
  const pyth = (out.pyth as { atOrBeforeEnd: PythSample | null }).atOrBeforeEnd;
  const side = close >= threshold ? 1 : 2;
  const pythSide = pyth ? (pyth.price >= threshold ? 1 : 2) : null;
  out.outcome = {
    side, sideName: side === 1 ? 'YES' : 'NO', rule: `Coinbase close $${close} ${side === 1 ? '>=' : '<'} $${c.threshold}`,
    pythAgrees: pythSide === null ? null : pythSide === side,
    note: pythSide !== null && pythSide !== side ? 'Pyth falls on the other side of the threshold; Coinbase decides (DEVNET.md rule)' : undefined,
  };
  save();
  console.log(`  ✓ outcome ${side === 1 ? 'YES' : 'NO'}: ${(out.outcome as { rule: string }).rule}; Pyth ${pythSide === null ? 'n/a' : pythSide === side ? 'agrees' : 'disagrees (Coinbase decides)'}`);

  // 2. Resolve (admin) and settle (anyone; the admin pays the fee here).
  const pm = decodeMarket(market.toBase58(), (await conn.getAccountInfo(market))!.data);
  if (!pm.resolved) {
    out.resolveSignature = await send(`resolve_curated_market (${side === 1 ? 'YES' : 'NO'})`, [ix.resolveCuratedMarket({ admin: admin.publicKey, market, side })], admin);
    save();
  } else {
    console.log(`  · already resolved (winning side ${pm.winningSide})`);
    if (pm.winningSide !== side) throw new Error(`market resolved ${pm.winningSide}, the rule gives ${side}`);
  }
  const recKey = marketAccounts(market).record;
  if (!decodeMarketRecord((await conn.getAccountInfo(recKey))!.data).settled) {
    const sig = await send('settle', [ix.settle({ market, usdcMint: MUSDC })], admin);
    out.settleSignature = sig;
    const tx = await waitFor('settle tx', () => conn.getTransaction(sig, { commitment: 'confirmed', maxSupportedTransactionVersion: 0 }));
    const settled = eventsFromTransaction(tx).find((e): e is SettledEvent => e.name === 'Settled');
    out.settled = settled ? { winningSide: settled.winningSide, amount: String(settled.amount) } : null;
    save();
    console.log(`  ✓ settled: the pool claimed ${settled ? Number(settled.amount) / 1e6 : '?'} mUSDC`);
  } else {
    console.log('  · already settled');
  }

  // 3. REDEEM the demo user's winning shares, privately (relayer-signed).
  if (out.redeemSignature) {
    console.log('  · already redeemed');
    return;
  }
  const { trees, notes } = await sync();
  const cls = { kind: KIND.SHARES, asset: marketId, sub: side };
  const winning = notes.filter((n: OwnedNote) => n.status === 'unspent' && n.amount > 0n && n.kind === cls.kind && n.asset === cls.asset && n.sub === cls.sub);
  const losing = notes.filter((n: OwnedNote) => n.status === 'unspent' && n.amount > 0n && n.kind === KIND.SHARES && n.asset === marketId && n.sub !== side);
  out.demoUserShares = { winning: winning.map((n) => String(n.amount)), losing: losing.map((n) => String(n.amount)) };
  save();
  if (!winning.length) {
    console.log(`  · the demo user holds no ${side === 1 ? 'YES' : 'NO'} shares in this market (its ${losing.map((n) => n.amount).join(', ')} losing shares pay nothing): no REDEEM`);
    return;
  }
  if (Date.now() > Date.UTC(2026, 11, 2, 11, 0, 0)) throw new Error('past 11:00 UTC: no new proofs before the coordinator swaps the zkey');
  const note = winning.sort((a, b) => (a.amount > b.amount ? -1 : 1))[0]!;
  const cfg = await api.config();
  const q = await waitFor('a REDEEM quote', async () => {
    try {
      return await api.quote({ action: 'redeem', market: market.toBase58(), side: side as 1 | 2, amount: note.amount, slippageBps: 0 });
    } catch (e) {
      if (e instanceof ApiClientError && e.code === 'market_not_resolved') return null;
      throw e;
    }
  }, 120_000, 5_000);
  const plan = planTransact({
    keys, tree: trees.get(note.tree), notes: [note], action: ACTION.REDEEM, side, market, marketId, outAmount: note.amount,
    fee: BigInt(q.relayer_fee), maxFee: BigInt(cfg.fees.max_fee!), minOutput: BigInt(q.min_output), recipient: null, programId: PROGRAM_ID,
    cluster: CLUSTER, feeRecipient: cfg.relayer.fee_account!, validUntil: BigInt(q.valid_until_suggested), now: BigInt(await chainNow()),
  });
  const proof = await proveSpend(plan.built.inputs, ARTIFACTS);
  const res = await api.relay(toRelayRequest(withProof(plan, proof.proof128), plan.nf1, plan.nf2, market));
  out.redeemSignature = res.signature;
  save();
  const tx = await waitFor('REDEEM tx', () => conn.getTransaction(res.signature, { commitment: 'confirmed', maxSupportedTransactionVersion: 0 }));
  const leaves = eventsFromTransaction(tx).find((e): e is LeavesEvent => e.name === 'Leaves');
  const seen = inspect(tx);
  out.redeem = {
    shares: String(note.amount), fee: q.relayer_fee, mintedUsdc: leaves ? String(leaves.mintedAmount) : null, cu: tx.meta?.computeUnitsConsumed ?? null, ...seen,
  };
  save();
  console.log(`  ✓ REDEEM ${note.amount} shares → ${leaves ? Number(leaves.mintedAmount) / 1e6 : '?'} mUSDC note: ${explorer(res.signature)}`);
  if (seen.signer === user.publicKey.toBase58() || seen.userKeyInTx || seen.userUsdcInTx) throw new Error('the demo user appears in the REDEEM transaction');
  console.log(`  ✓ REDEEM: relayer-signed (${seen.signer}); the user's key and mUSDC account appear nowhere in it (${seen.bytes} B)`);
  await waitFor('the indexer', async () => (await api.treeRoot()).next_index >= Number((leaves?.index ?? 0n) + 2n), 120_000);
  const after = await sync();
  const usdc = after.notes.filter((n) => n.status === 'unspent' && n.kind === KIND.USDC).reduce((s, n) => s + n.amount, 0n);
  out.demoUserPrivateUsdcAfter = String(usdc);
  save();
  console.log(`  ✓ the demo user's private mUSDC: ${Number(usdc) / 1e6}`);
}

main()
  .catch((e) => {
    console.error(`\nresolve FAILED: ${(e as Error).message}`);
    process.exitCode = 1;
  })
  .finally(async () => {
    await terminateProver();
    console.log(`state: ${OUT}`);
  });
