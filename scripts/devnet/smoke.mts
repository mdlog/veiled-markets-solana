// Devnet smoke test of the bootstrapped deployment, as the demo user (devnet-demo-user): screened deposit of 50 mUSDC
// → private BUY on a curated market → SELL part of it → WITHDRAW to the origin wallet. Every private action is planned
// with the SDK wallet, proven with the real circuit and relayed through the local service (run-service.sh).
//
//   source scripts/devnet/env.sh && node scripts/devnet/run.mjs smoke            (after bootstrap)
//
// It checks that the user's wallet (its key and its mUSDC account) appears only in the deposit and the withdrawal:
// the BUY and SELL transactions are signed and paid by the relayer and carry neither, in any account or data byte.
// Signatures and explorer links: $DEVNET_DIR/smoke.json. The demo user's key is read by path, never printed.
import { readFileSync, writeFileSync } from 'node:fs';
import { ed25519 } from '@noble/curves/ed25519';
import * as spl from '@solana/spl-token';
import {
  ComputeBudgetProgram, Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, Transaction, sendAndConfirmTransaction,
  type TransactionInstruction, type VersionedTransactionResponse,
} from '@solana/web3.js';
import { VeiledApi, toRelayRequest, toWalletLeaves } from '../../packages/sdk/src/api/index.js';
import { bigIntToBytes, bytesToHex, hexToBytes } from '../../packages/sdk/src/bytes.js';
import { ACTION, KIND, USDC_ASSET } from '../../packages/sdk/src/constants.js';
import { deriveKeys, keyMessageBytes, origin } from '../../packages/sdk/src/notes.js';
import { PM_AMM_USDC } from '../../packages/sdk/src/pmamm/index.js';
import {
  PROGRAM_ID, decodeMarketRecord, decodeTree, eventsFromTransaction, ix, marketAccounts, screeningInstruction, treePda,
  type LeavesEvent, type WithdrawnEvent,
} from '../../packages/sdk/src/program/index.js';
import { proveSpend, terminateProver } from '../../packages/sdk/src/prover.js';
import { TreeSet } from '../../packages/sdk/src/tree.js';
import {
  type OwnedNote, type SpendingKeys, planTransact, prepareDeposit, scanNotes, selectNotes, withProof,
} from '../../packages/sdk/src/wallet.js';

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
const conn = new Connection(RPC, { commitment: 'confirmed', confirmTransactionInitialTimeout: 90_000 });
const api = new VeiledApi({ baseUrl: API, timeoutMs: 180_000 });
const MUSDC = new PublicKey(PM_AMM_USDC.devnet);
const CLUSTER = 1;
const ARTIFACTS = { wasmUrl: `${REPO}/circuits/build/spend_v2.wasm`, zkeyUrl: `${REPO}/circuits/build/spend_v2_final.zkey` };
const FAUCET = 'https://pm-amm-devnet.vercel.app/api/faucet';
const DEPOSIT = 50_000_000n;
const BUY = 5_000_000n;
const WITHDRAW = 40_000_000n;
const USDC_CLASS = { kind: KIND.USDC, asset: USDC_ASSET, sub: 0 };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const explorer = (sig: string) => `https://explorer.solana.com/tx/${sig}?cluster=devnet`;

interface Row { step: string; signature: string; explorer: string; signer: string; cu: number | null; bytes: number; userKeyInTx: boolean; userUsdcInTx: boolean }
const rows: Row[] = [];
let failures = 0;
function ok(cond: unknown, what: string): asserts cond {
  if (!cond) {
    failures++;
    throw new Error(`check failed: ${what}`);
  }
  console.log(`ok  ${what}`);
}

async function waitFor<T>(what: string, fn: () => Promise<T | null | undefined | false>, timeoutMs = 120_000): Promise<T> {
  const t0 = Date.now();
  for (;;) {
    const v = await fn().catch(() => null);
    if (v) return v;
    if (Date.now() - t0 > timeoutMs) throw new Error(`timed out waiting for ${what}`);
    await sleep(2_000);
  }
}

const chainNow = async () => (await conn.getBlockTime(await conn.getSlot('confirmed'))) ?? Math.floor(Date.now() / 1000);

const user = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(`${KEYS}/devnet-demo-user.json`, 'utf8')) as number[]));
if (user.publicKey.toBase58() !== '7dyU4skZiCFd7UgogT2431wKpVoVpvHwaPwurdTqZ5M4') throw new Error('devnet-demo-user.json is not the expected key');
const userUsdc = spl.getAssociatedTokenAddressSync(MUSDC, user.publicKey);
const keys: SpendingKeys = { ...deriveKeys(ed25519.sign(keyMessageBytes(), user.secretKey.subarray(0, 32))), origin: origin(user.publicKey) };

/** Reads a landed transaction back: who signed, size, and whether the user's key / mUSDC account appear anywhere. */
async function record(step: string, signature: string): Promise<VersionedTransactionResponse> {
  const tx = await waitFor(`transaction ${signature}`, () => conn.getTransaction(signature, { commitment: 'confirmed', maxSupportedTransactionVersion: 0 }));
  if (tx.meta?.err) throw new Error(`${step} failed on chain: ${JSON.stringify(tx.meta.err)}`);
  const msg = tx.transaction.message;
  const wire = Buffer.from(msg.serialize());
  const loaded = [...(tx.meta?.loadedAddresses?.writable ?? []), ...(tx.meta?.loadedAddresses?.readonly ?? [])];
  const accounts = [...msg.staticAccountKeys, ...loaded];
  const has = (k: PublicKey) => accounts.some((a) => a.equals(k)) || wire.includes(Buffer.from(k.toBytes()));
  rows.push({
    step, signature, explorer: explorer(signature), signer: msg.staticAccountKeys[0]!.toBase58(), cu: tx.meta?.computeUnitsConsumed ?? null,
    bytes: wire.length + 1 + 64 * tx.transaction.signatures.length, userKeyInTx: has(user.publicKey), userUsdcInTx: has(userUsdc),
  });
  console.log(`    ${step}: ${explorer(signature)}`);
  return tx;
}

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

const unspentOf = (notes: OwnedNote[], cls: { kind: number; asset: bigint; sub: number }) =>
  notes.filter((n) => n.status === 'unspent' && n.amount > 0n && n.kind === cls.kind && n.asset === cls.asset && n.sub === cls.sub);

type Action = { action: number; side: number; market: PublicKey | null; marketId: bigint | null; notes: OwnedNote[]; outAmount: bigint; recipient?: PublicKey };

/** Quote → plan (fee ≤ max_fee, Treasury as fee account) → prove (128-byte proof) → relay → read back. */
async function privately(step: string, p: Action) {
  const { trees } = await sync();
  const cfg = await api.config();
  const name = ({ 1: 'buy', 2: 'sell', 3: 'redeem', 4: 'withdraw' } as const)[p.action as 1 | 2 | 3 | 4];
  const q = await api.quote({
    action: name, amount: p.outAmount, slippageBps: 100,
    ...(p.market ? { market: p.market.toBase58(), side: p.side as 1 | 2 } : {}),
    ...(p.recipient ? { recipient: p.recipient.toBase58() } : {}),
  });
  const plan = planTransact({
    keys, tree: trees.get(p.notes[0]!.tree), notes: p.notes, action: p.action, side: p.side, market: p.market, marketId: p.marketId,
    outAmount: p.outAmount, fee: BigInt(q.relayer_fee), maxFee: BigInt(cfg.fees.max_fee!), minOutput: BigInt(q.min_output),
    recipient: p.recipient ?? null, programId: PROGRAM_ID, cluster: CLUSTER, feeRecipient: cfg.relayer.fee_account!,
    validUntil: BigInt(q.valid_until_suggested), now: BigInt(await chainNow()),
  });
  const t0 = Date.now();
  const proof = await proveSpend(plan.built.inputs, ARTIFACTS);
  const body = toRelayRequest(withProof(plan, proof.proof128), plan.nf1, plan.nf2, p.market);
  const res = await api.relay(body);
  ok(res.status === 'confirmed', `${step}: relayed (proved in ${Date.now() - t0} ms incl. relay, fee ${q.relayer_fee} micro-mUSDC)`);
  const tx = await record(step, res.signature);
  const events = eventsFromTransaction(tx);
  const leaves = events.find((e): e is LeavesEvent => e.name === 'Leaves');
  ok(leaves, `${step}: Leaves event decoded`);
  await waitFor(`indexer at ${leaves.index + 2n} leaves`, async () => (await api.treeRoot()).next_index >= Number(leaves.index + 2n));
  return { tx, events, fee: BigInt(q.relayer_fee) };
}

async function main() {
  const boot = JSON.parse(readFileSync(`${DIR}/bootstrap.json`, 'utf8')) as { curated: { key: string; address: string; marketId: string; name: string; endTs: number }[] };
  const now = await chainNow();
  // The short market if it has time left (its YES change can be redeemed after the demo resolution), else the long one.
  const curated = boot.curated.find((c) => c.key === 'short' && c.endTs - now > 15 * 60) ?? boot.curated.find((c) => c.key === 'long');
  if (!curated) throw new Error('no curated market in bootstrap.json: run bootstrap first');
  const market = new PublicKey(curated.address);
  const marketId = BigInt(curated.marketId);
  ok(decodeMarketRecord((await conn.getAccountInfo(marketAccounts(market).record))!.data).listed, `market: ${curated.name} (${market.toBase58()}), listed`);
  const sol0 = await conn.getBalance(user.publicKey);

  // 0. mUSDC from the pm-AMM devnet faucet when the user has less than the deposit.
  const bal = async () => (await spl.getAccount(conn, userUsdc, 'confirmed').catch(() => null))?.amount ?? 0n;
  if ((await bal()) < DEPOSIT) {
    const r = await fetch(FAUCET, { method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': 'veiled-devnet-smoke' }, body: JSON.stringify({ wallet: user.publicKey.toBase58() }) });
    console.log(`    faucet: HTTP ${r.status}`);
    await waitFor('faucet mUSDC', async () => (await bal()) >= DEPOSIT, 120_000);
  }
  const usdc0 = await bal();
  ok(usdc0 >= DEPOSIT, `user holds ${Number(usdc0) / 1e6} mUSDC`);

  // 1. Screened deposit (the only public step besides the withdrawal).
  const cfg = await api.config();
  const screen = await api.screen(user.publicKey.toBase58());
  const dep = prepareDeposit(keys, DEPOSIT);
  const tx = new Transaction().add(
    ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }),
    screeningInstruction({ signer: screen.signer, signature: hexToBytes(screen.signature), subject: user.publicKey, expiresAt: BigInt(screen.expires_at), cluster: screen.cluster }),
    ix.deposit({ depositor: user.publicKey, usdcMint: MUSDC, activeTree: cfg.active_tree, amount: dep.amount, inner: dep.innerBytes, memo: dep.memo }) as TransactionInstruction,
  );
  const depSig = await sendAndConfirmTransaction(conn, tx, [user], { commitment: 'confirmed', maxRetries: 5 });
  const depTx = await record('deposit 50 mUSDC (screened)', depSig);
  const deposited = eventsFromTransaction(depTx).find((e) => e.name === 'Deposited');
  ok(deposited && deposited.name === 'Deposited', 'deposit: Deposited event');
  await waitFor('the indexer to serve the deposit', async () => (await api.treeRoot()).next_index > Number(deposited.index));
  let { notes } = await sync();
  const depNote = unspentOf(notes, USDC_CLASS).find((n) => n.amount === DEPOSIT);
  ok(depNote, 'deposit: the wallet finds its 50 mUSDC note from /v1/tree; indexer root = chain root');

  // 2. Private BUY of YES (under the cap: max_buy_bps × vault).
  const quote = await api.quote({ action: 'buy', market: market.toBase58(), side: 1, amount: BUY });
  ok(quote.listed && BigInt(quote.buy_cap ?? '0') >= BUY, `quote: listed, buy cap ${Number(quote.buy_cap) / 1e6} mUSDC ≥ ${Number(BUY) / 1e6}`);
  const buy = await privately('BUY 5 mUSDC → YES', { action: ACTION.BUY, side: 1, market, marketId, notes: [depNote], outAmount: BUY });
  ({ notes } = await sync());
  const yes = unspentOf(notes, { kind: KIND.SHARES, asset: marketId, sub: 1 });
  const shares = yes.reduce((s, n) => s + n.amount, 0n);
  ok(shares > 0n, `BUY: a private YES note of ${shares} shares`);

  // 3. SELL half of the YES shares.
  const sellAmount = shares / 2n;
  const sell = await privately('SELL half the YES', { action: ACTION.SELL, side: 1, market, marketId, notes: selectNotes(yes, { kind: KIND.SHARES, asset: marketId, sub: 1 }, sellAmount)!, outAmount: sellAmount });

  // 4. WITHDRAW to the origin wallet.
  ({ notes } = await sync());
  const before = await bal();
  const wd = await privately('WITHDRAW 40 mUSDC to origin', {
    action: ACTION.WITHDRAW, side: 0, market: null, marketId: null, notes: selectNotes(unspentOf(notes, USDC_CLASS), USDC_CLASS, WITHDRAW)!,
    outAmount: WITHDRAW, recipient: user.publicKey,
  });
  const withdrawn = wd.events.find((e): e is WithdrawnEvent => e.name === 'Withdrawn')!;
  const after = await bal();
  ok(after - before === withdrawn.amount && withdrawn.amount === WITHDRAW - withdrawn.fee, `WITHDRAW: the wallet received ${Number(withdrawn.amount) / 1e6} mUSDC (40 − fee ${Number(withdrawn.fee) / 1e6})`);

  // 5. Where the user's wallet appears.
  const [d, b, s, w] = rows;
  ok(d!.signer === user.publicKey.toBase58() && d!.userKeyInTx && d!.userUsdcInTx, 'deposit: signed by the user, from its mUSDC account (public by design)');
  for (const r of [b!, s!]) {
    ok(r.signer !== user.publicKey.toBase58() && !r.userKeyInTx && !r.userUsdcInTx, `${r.step}: relayer-signed; the user's key and mUSDC account appear nowhere in the transaction`);
  }
  ok(w!.signer !== user.publicKey.toBase58() && w!.userUsdcInTx, 'WITHDRAW: relayer-signed, paid to the origin wallet (public by design)');
  ok(buy.fee + sell.fee + wd.fee > 0n, `fees: ${Number(buy.fee + sell.fee + wd.fee) / 1e6} mUSDC to Treasury`);

  const sol1 = await conn.getBalance(user.publicKey);
  const summary = {
    smoke: 'passed', at: new Date().toISOString(), market: market.toBase58(), marketName: curated.name, user: user.publicKey.toBase58(),
    userSolSpent: (sol0 - sol1) / LAMPORTS_PER_SOL, transactions: rows, fees: { buy: String(buy.fee), sell: String(sell.fee), withdraw: String(wd.fee) },
  };
  writeFileSync(`${DIR}/smoke.json`, JSON.stringify(summary, null, 2));
  console.log('\nstep | signer | user key / mUSDC acct in tx | CU | bytes | explorer');
  for (const r of rows) console.log(`${r.step} | ${r.signer.slice(0, 6)}… | ${r.userKeyInTx} / ${r.userUsdcInTx} | ${r.cu ?? '-'} | ${r.bytes} | ${r.explorer}`);
  console.log(`\n${JSON.stringify({ smoke: 'passed', report: `${DIR}/smoke.json` })}`);
}

main()
  .catch((e) => {
    console.error(`\nsmoke FAILED: ${(e as Error).message}`);
    for (const r of rows) console.error(`  ${r.step} | ${r.explorer}`);
    process.exitCode = 1;
  })
  .finally(async () => {
    await terminateProver();
    if (failures) process.exitCode = 1;
  });
