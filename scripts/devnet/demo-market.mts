// A short curated market for showing a winning REDEEM on devnet when the real short market resolves against the demo
// user's position. It creates "Will SOL be >= $<threshold> on Coinbase at <end>?" with a threshold far above spot, so
// NO is all but certain, then BUYs NO privately from the demo user's existing private mUSDC (no new deposit).
//
//   source scripts/devnet/env.sh && node scripts/devnet/run.mjs demo-market [minutes=10] [threshold=100]
//   node scripts/devnet/run.mjs resolve demo          # then: evidence → resolve → settle → private REDEEM of NO
//
// The market goes into $DEVNET_DIR/bootstrap.json as curated key "demo" (bootstrap ignores it). Same resolution rule
// as the other curated markets. Keys are read by path, never printed.
import { readFileSync, writeFileSync } from 'node:fs';
import { ed25519 } from '@noble/curves/ed25519';
import { ComputeBudgetProgram, Keypair, PublicKey, Transaction, sendAndConfirmTransaction, type VersionedTransactionResponse } from '@solana/web3.js';
import * as spl from '@solana/spl-token';
import { VeiledApi, toRelayRequest, toWalletLeaves } from '../../packages/sdk/src/api/index.js';
import { bigIntToBytes, bytesToHex } from '../../packages/sdk/src/bytes.js';
import { ACTION, KIND } from '../../packages/sdk/src/constants.js';
import { deriveKeys, keyMessageBytes, origin } from '../../packages/sdk/src/notes.js';
import { PM_AMM_USDC } from '../../packages/sdk/src/pmamm/index.js';
import {
  PROGRAM_ID, authorityPda, decodeMarketRecord, decodeTree, eventsFromTransaction, ix, marketAccounts, pmammMarketPda, treePda,
  type LeavesEvent,
} from '../../packages/sdk/src/program/index.js';
import { proveSpend, terminateProver } from '../../packages/sdk/src/prover.js';
import { TreeSet } from '../../packages/sdk/src/tree.js';
import { type SpendingKeys, planTransact, scanNotes, withProof } from '../../packages/sdk/src/wallet.js';
import { patientConnection } from './rpc.mjs';

const need = (k: string) => {
  const v = process.env[k];
  if (!v) throw new Error(`${k} is not set: source scripts/devnet/env.sh`);
  return v;
};
const KEYS = need('DEVNET_KEYS');
const DIR = need('DEVNET_DIR');
const REPO = need('REPO');
const conn = patientConnection(need('DEVNET_RPC'));
const api = new VeiledApi({ baseUrl: need('DEVNET_API'), timeoutMs: 180_000 });
const MINUTES = Number(process.argv[2] ?? 10);
const THRESHOLD = String(Number(process.argv[3] ?? 100));
const LIQUIDITY = 20_000_000n; // 20 mUSDC from Treasury
const BUY = 1_500_000n; // 1.5 mUSDC of NO (under the cap: 10 % of the vault)
const AUTHORITY_TARGET = 80_000_000n;
const MUSDC = new PublicKey(PM_AMM_USDC.devnet);
const ARTIFACTS = { wasmUrl: `${REPO}/circuits/build/spend_v2.wasm`, zkeyUrl: `${REPO}/circuits/build/spend_v2_final.zkey` };
const BOOT = `${DIR}/bootstrap.json`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const explorer = (sig: string) => `https://explorer.solana.com/tx/${sig}?cluster=devnet`;
const chainNow = async () => (await conn.getBlockTime(await conn.getSlot('confirmed'))) ?? Math.floor(Date.now() / 1000);
const key = (name: string) => Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(`${KEYS}/${name}.json`, 'utf8')) as number[]));
async function waitFor<T>(what: string, fn: () => Promise<T | null | undefined | false>, timeoutMs = 180_000): Promise<T> {
  const t0 = Date.now();
  for (;;) {
    const v = await fn().catch(() => null);
    if (v) return v;
    if (Date.now() - t0 > timeoutMs) throw new Error(`timed out waiting for ${what}`);
    await sleep(2_000);
  }
}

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

async function main() {
  if (Date.now() > Date.UTC(2026, 11, 2, 10, 58, 0)) throw new Error('too close to the 11:00 UTC proof cut-off');
  const admin = key('devnet-deployer');
  if (admin.publicKey.toBase58() !== 'DcrXynXFRoyh1g5LHqPWHFGigXPTh2LuHYAm8ehXX29R') throw new Error('devnet-deployer.json is not the admin');
  const boot = JSON.parse(readFileSync(BOOT, 'utf8')) as { curated: Record<string, unknown>[] };
  let c = boot.curated.find((x) => x.key === 'demo') as Record<string, unknown> | undefined;
  if (!c) {
    const now = await chainNow();
    const endTs = Math.ceil((now + MINUTES * 60) / 60) * 60;
    let marketId: bigint;
    for (;;) {
      marketId = BigInt(Math.floor(Math.random() * 2 ** 48));
      if (!(await conn.getAccountInfo(pmammMarketPda(marketId)))) break;
    }
    const d = new Date(endTs * 1000);
    const when = `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')} UTC, ${d.getUTCDate()} Dec ${d.getUTCFullYear()}`;
    const name = `Will SOL be >= $${THRESHOLD} on Coinbase at ${when}?`;
    if (new TextEncoder().encode(name).length > 64) throw new Error(`market name over 64 bytes: ${name}`);
    c = {
      key: 'demo', marketId: marketId.toString(), address: pmammMarketPda(marketId).toBase58(), name, endTs, endIso: d.toISOString(), threshold: THRESHOLD,
      spotAtCreation: null, liquidity: LIQUIDITY.toString(), signature: null,
      resolution: `YES if the close of the Coinbase Exchange SOL-USD 1-minute candle ending at ${d.toISOString()} ` +
        `(GET https://api.exchange.coinbase.com/products/SOL-USD/candles?granularity=60&start=${endTs - 60}&end=${endTs}) is >= $${THRESHOLD}, otherwise NO. ` +
        'Cross-check: Pyth SOL/USD on chain; Coinbase decides. A demo market for a winning REDEEM: the threshold is far above spot, so NO is all but certain.',
    };
    boot.curated.push(c);
    writeFileSync(BOOT, JSON.stringify(boot, null, 2));
  }
  const market = new PublicKey(c.address as string);
  const marketId = BigInt(c.marketId as string);
  console.log(`${c.name} (${market.toBase58()}), ends ${c.endIso}`);
  if (!c.signature) {
    const authority = await conn.getBalance(authorityPda(), 'confirmed');
    const funding = AUTHORITY_TARGET > BigInt(authority) ? AUTHORITY_TARGET - BigInt(authority) : 0n;
    const tx = new Transaction().add(
      ComputeBudgetProgram.setComputeUnitLimit({ units: 1_000_000 }),
      ix.createCuratedMarket({
        admin: admin.publicKey, usdcMint: MUSDC, market,
        params: { marketId, endTs: BigInt(c.endTs as number), name: c.name as string, initialPriceBps: 5000, liquidity: LIQUIDITY, authorityFunding: funding },
      }),
    );
    try {
      c.signature = await sendAndConfirmTransaction(conn, tx, [admin], { commitment: 'confirmed', maxRetries: 5 });
    } catch (e) {
      const logs = (e as { logs?: string[] }).logs;
      throw new Error(`create_curated_market: ${(e as Error).message}${logs ? `\n${logs.slice(-15).join('\n')}` : ''}`);
    }
    writeFileSync(BOOT, JSON.stringify(boot, null, 2));
    console.log(`  ✓ create_curated_market (admin, 20 mUSDC from Treasury): ${explorer(c.signature as string)}`);
  }
  const rec = await waitFor('the MarketRecord', () => conn.getAccountInfo(marketAccounts(market).record));
  if (!decodeMarketRecord(rec.data).listed) throw new Error('the demo market is not listed');

  // BUY NO privately from the existing private mUSDC.
  const { trees, notes } = await sync();
  const no = notes.filter((n) => n.status === 'unspent' && n.kind === KIND.SHARES && n.asset === marketId && n.sub === 2);
  if (no.length) {
    console.log(`  · the demo user already holds ${no.map((n) => n.amount).join(', ')} NO shares here`);
    return;
  }
  const usdc = notes.filter((n) => n.status === 'unspent' && n.kind === KIND.USDC).sort((a, b) => (a.amount > b.amount ? -1 : 1));
  const cfg = await api.config();
  const q = await waitFor('a BUY quote', () => api.quote({ action: 'buy', market: market.toBase58(), side: 2, amount: BUY, slippageBps: 100 }), 120_000);
  if (!q.listed || BigInt(q.buy_cap ?? '0') < BUY) throw new Error(`quote: listed ${q.listed}, cap ${q.buy_cap}`);
  const note = usdc[0];
  if (!note || note.amount < BUY + BigInt(q.relayer_fee)) throw new Error('no private mUSDC note large enough');
  const plan = planTransact({
    keys, tree: trees.get(note.tree), notes: [note], action: ACTION.BUY, side: 2, market, marketId, outAmount: BUY,
    fee: BigInt(q.relayer_fee), maxFee: BigInt(cfg.fees.max_fee!), minOutput: BigInt(q.min_output), recipient: null, programId: PROGRAM_ID,
    cluster: 1, feeRecipient: cfg.relayer.fee_account!, validUntil: BigInt(q.valid_until_suggested), now: BigInt(await chainNow()),
  });
  const proof = await proveSpend(plan.built.inputs, ARTIFACTS);
  const res = await api.relay(toRelayRequest(withProof(plan, proof.proof128), plan.nf1, plan.nf2, market));
  c.buySignature = res.signature;
  writeFileSync(BOOT, JSON.stringify(boot, null, 2));
  const tx = await waitFor('BUY tx', () => conn.getTransaction(res.signature, { commitment: 'confirmed', maxSupportedTransactionVersion: 0 }));
  const leaves = eventsFromTransaction(tx).find((e): e is LeavesEvent => e.name === 'Leaves');
  const seen = inspect(tx);
  c.buy = { usdc: String(BUY), fee: q.relayer_fee, cu: tx.meta?.computeUnitsConsumed ?? null, ...seen };
  writeFileSync(BOOT, JSON.stringify(boot, null, 2));
  console.log(`  ✓ BUY 1.5 mUSDC → NO, relayer-signed: ${explorer(res.signature)} (${seen.bytes} B, CU ${tx.meta?.computeUnitsConsumed})`);
  if (seen.signer === user.publicKey.toBase58() || seen.userKeyInTx || seen.userUsdcInTx) throw new Error('the demo user appears in the BUY transaction');
  console.log('  ✓ BUY: the user\'s key and mUSDC account appear nowhere in it');
  await waitFor('the indexer', async () => (await api.treeRoot()).next_index >= Number((leaves?.index ?? 0n) + 2n), 120_000);
  const after = await sync();
  const got = after.notes.filter((n) => n.status === 'unspent' && n.kind === KIND.SHARES && n.asset === marketId && n.sub === 2);
  console.log(`  ✓ private NO note: ${got.map((n) => n.amount).join(', ')} shares`);
}

main()
  .catch((e) => {
    console.error(`\ndemo-market FAILED: ${(e as Error).message}`);
    process.exitCode = 1;
  })
  .finally(() => terminateProver());
