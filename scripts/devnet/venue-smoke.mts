// Devnet smoke test of the venue (veiled_venue through veiled's private transact), as the demo user: post market
// metadata → private MKT_CREATE (3 outcomes, creator liquidity) → MKT_BUY outcome 1 → MKT_SELL part of it → LP_ADD.
// Every action is planned with the SDK, proven with the real circuit and relayed through the local service; none of the
// venue transactions may carry the user's key or mUSDC account. A deposit runs first only when the private USDC
// balance is too small for the run (that step is public by design).
//
//   source scripts/devnet/env.sh && node scripts/devnet/run.mjs venue-smoke
//
// Signatures and explorer links: $DEVNET_DIR/venue-smoke.json. The demo user's key is read by path, never printed.
import { readFileSync, writeFileSync } from 'node:fs';
import { ed25519 } from '@noble/curves/ed25519';
import * as spl from '@solana/spl-token';
import {
  ComputeBudgetProgram, Keypair, PublicKey, Transaction, sendAndConfirmTransaction,
  type TransactionInstruction, type VersionedTransactionResponse,
} from '@solana/web3.js';
import { VeiledApi, toRelayRequest, toWalletLeaves } from '../../packages/sdk/src/api/index.js';
import type { ActionName } from '../../packages/sdk/src/api/types.js';
import { hexToBytes } from '../../packages/sdk/src/bytes.js';
import { ACTION, KIND, LP_CLASS, USDC_ASSET } from '../../packages/sdk/src/constants.js';
import { deriveKeys, keyMessageBytes, origin } from '../../packages/sdk/src/notes.js';
import { PM_AMM_USDC } from '../../packages/sdk/src/pmamm/index.js';
import { PROGRAM_ID, eventsFromTransaction, ix, screeningInstruction, type LeavesEvent } from '../../packages/sdk/src/program/index.js';
import { proveSpend, terminateProver } from '../../packages/sdk/src/prover.js';
import { TreeSet } from '../../packages/sdk/src/tree.js';
import { type OwnedNote, type SpendingKeys, planTransact, prepareDeposit, scanNotes, withProof } from '../../packages/sdk/src/wallet.js';
import { patientConnection } from './rpc.mjs';

const need = (k: string) => {
  const v = process.env[k];
  if (!v) throw new Error(`${k} is not set: source scripts/devnet/env.sh first`);
  return v;
};
const RPC = need('DEVNET_RPC');
const KEYS = need('DEVNET_KEYS');
const DIR = need('DEVNET_DIR');
const API = need('DEVNET_API');
const REPO = need('REPO');
const conn = patientConnection(RPC);
const api = new VeiledApi({ baseUrl: API, timeoutMs: 180_000 });
const MUSDC = new PublicKey(PM_AMM_USDC.devnet);
const CLUSTER = 1;
const ARTIFACTS = { wasmUrl: `${REPO}/circuits/build/spend_v2.wasm`, zkeyUrl: `${REPO}/circuits/build/spend_v2_final.zkey` };
const LIQUIDITY = 20_000_000n; // MKT_CREATE out_amount (liquidity = this − relayer fee − creation fee ≥ min_liquidity 10)
const BUY = 3_000_000n;
const LP = 11_000_000n;
const NEEDED = LIQUIDITY + BUY + LP;
const USDC_CLASS = { kind: KIND.USDC, asset: USDC_ASSET, sub: 0 };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const explorer = (sig: string) => `https://explorer.solana.com/tx/${sig}?cluster=devnet`;

interface Row { step: string; signature: string; explorer: string; signer: string; cu: number | null; bytes: number; userKeyInTx: boolean; userUsdcInTx: boolean }
const rows: Row[] = [];
function ok(cond: unknown, what: string): asserts cond {
  if (!cond) throw new Error(`check failed: ${what}`);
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
  return { trees: TreeSet.fromLeaves(leaves), notes: scanNotes(keys, leaves, { spent: (await api.allNullifiers()).nullifiers }) };
}
const unspentOf = (notes: OwnedNote[], cls: { kind: number; asset: bigint; sub: number }) =>
  notes.filter((n) => n.status === 'unspent' && n.amount > 0n && n.kind === cls.kind && n.asset === cls.asset && n.sub === cls.sub)
    .sort((a, b) => (b.amount > a.amount ? 1 : b.amount < a.amount ? -1 : 0));

const NAMES: Record<number, ActionName> = {
  [ACTION.MKT_BUY]: 'mkt_buy', [ACTION.MKT_SELL]: 'mkt_sell', [ACTION.LP_ADD]: 'lp_add', [ACTION.MKT_CREATE]: 'mkt_create',
};

/** Quote → plan → prove → relay → read back; the venue transaction must not carry the user's key or mUSDC account. */
async function privately(step: string, p: {
  action: number; side: number; market: PublicKey; marketId: bigint; cls: { kind: number; asset: bigint; sub: number }; outAmount: bigint;
  create?: { metadataHash: Uint8Array; closeTs: bigint; resolutionDeadline: bigint };
}) {
  const { trees, notes } = await sync();
  const note = unspentOf(notes, p.cls).find((n) => n.amount >= p.outAmount);
  ok(note, `${step}: a single note of ${p.cls.kind}:${p.cls.asset}:${p.cls.sub} holding ≥ ${p.outAmount}`);
  const cfg = await api.config();
  const q = await api.quote({ action: NAMES[p.action]!, amount: p.outAmount, market: p.market.toBase58(), side: p.side, slippageBps: 300 });
  const plan = planTransact({
    keys, tree: trees.get(note.tree), notes: [note], action: p.action, side: p.side, market: p.market, marketId: p.marketId,
    outAmount: p.outAmount, fee: BigInt(q.relayer_fee), maxFee: BigInt(cfg.fees.max_fee!),
    minOutput: p.create ? 0n : BigInt(q.min_output), recipient: null, programId: PROGRAM_ID, cluster: CLUSTER,
    feeRecipient: cfg.relayer.fee_account!, validUntil: BigInt(q.valid_until_suggested), now: BigInt(await chainNow()),
    ...(p.create ? { create: p.create } : {}),
  });
  const t0 = Date.now();
  const proof = await proveSpend(plan.built.inputs, ARTIFACTS);
  const res = await api.relay(toRelayRequest(withProof(plan, proof.proof128), plan.nf1, plan.nf2, p.market));
  ok(res.status === 'confirmed', `${step}: relayed in ${Date.now() - t0} ms (fee ${q.relayer_fee} micro-mUSDC, expected ${q.expected_output})`);
  const tx = await record(step, res.signature);
  const r = rows.at(-1)!;
  ok(!r.userKeyInTx && !r.userUsdcInTx, `${step}: relayer-signed; the user's key and mUSDC account appear nowhere in the transaction`);
  const leaves = eventsFromTransaction(tx).find((e): e is LeavesEvent => e.name === 'Leaves');
  ok(leaves, `${step}: Leaves event decoded`);
  await waitFor(`indexer at ${leaves.index + 2n} leaves`, async () => (await api.treeRoot()).next_index >= Number(leaves.index + 2n));
  return { tx, quote: q };
}

async function ensureBalance() {
  const { notes } = await sync();
  const best = unspentOf(notes, USDC_CLASS)[0]?.amount ?? 0n;
  if (best >= NEEDED) return;
  // One deposit note large enough for the whole run (the steps chain through its change notes).
  const amount = 50_000_000n;
  const bal = (await spl.getAccount(conn, userUsdc, 'confirmed').catch(() => null))?.amount ?? 0n;
  ok(bal >= amount, `user holds ${Number(bal) / 1e6} mUSDC for a ${Number(amount) / 1e6} mUSDC deposit`);
  const cfg = await api.config();
  const screen = await api.screen(user.publicKey.toBase58());
  const dep = prepareDeposit(keys, amount);
  const tx = new Transaction().add(
    ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }),
    screeningInstruction({ signer: screen.signer, signature: hexToBytes(screen.signature), subject: user.publicKey, expiresAt: BigInt(screen.expires_at), cluster: screen.cluster }),
    ix.deposit({ depositor: user.publicKey, usdcMint: MUSDC, activeTree: cfg.active_tree, amount: dep.amount, inner: dep.innerBytes, memo: dep.memo }) as TransactionInstruction,
  );
  const sig = await sendAndConfirmTransaction(conn, tx, [user], { commitment: 'confirmed', maxRetries: 5 });
  const depTx = await record('deposit 50 mUSDC (screened, public by design)', sig);
  const d = eventsFromTransaction(depTx).find((e) => e.name === 'Deposited');
  ok(d && d.name === 'Deposited', 'deposit: Deposited event');
  await waitFor('the indexer to serve the deposit', async () => (await api.treeRoot()).next_index > Number(d.index));
}

async function main() {
  const cfg = await api.config();
  ok(cfg.venue_deployed && cfg.venue_program, `venue ${cfg.venue_program} is deployed and served by the API`);
  await ensureBalance();

  // 1. Metadata, then a private MKT_CREATE with 3 outcomes.
  const now = BigInt(await chainNow());
  const meta = await api.postVenueMetadata({
    question: `Devnet smoke ${new Date(Number(now) * 1000).toISOString()}: where will SOL/USD close on the next Sunday?`,
    outcomeLabels: ['Above $250', '$200 to $250', 'Below $200'],
    description: 'A smoke-test market created privately through veiled → veiled_venue on devnet. Toy collateral (mUSDC).',
    category: 3,
    resolutionSource: 'https://pyth.network/price-feeds/crypto-sol-usd',
  });
  const market = new PublicKey(meta.market_pda);
  const marketId = BigInt(meta.market_id);
  ok(meta.hash.length === 64, `metadata posted: hash ${meta.hash.slice(0, 16)}…, market ${market.toBase58()} (id ${marketId})`);
  const closeTs = now + 3n * 3_600n;
  const resolutionDeadline = closeTs + 7n * 86_400n;
  await privately('MKT_CREATE 3 outcomes, 20 mUSDC liquidity', {
    action: ACTION.MKT_CREATE, side: 3, market, marketId, cls: USDC_CLASS, outAmount: LIQUIDITY,
    create: { metadataHash: hexToBytes(meta.hash), closeTs, resolutionDeadline },
  });
  const created = await waitFor('the venue market in /v1/venue/markets/:id', () => api.venueMarket(marketId), 90_000);
  ok(created.market === market.toBase58() && created.n === 3, `venue market served by the indexer: n ${created.n}, status ${created.status}, prices ${JSON.stringify(created.prices)}`);

  // 2. BUY outcome 1, then SELL half the shares back.
  await privately('MKT_BUY outcome 1 with 3 mUSDC', { action: ACTION.MKT_BUY, side: 1, market, marketId, cls: USDC_CLASS, outAmount: BUY });
  const { notes } = await sync();
  const shares = unspentOf(notes, { kind: KIND.VENUE_SHARES, asset: marketId, sub: 1 })[0];
  ok(shares, `MKT_BUY: the wallet finds its venue share note (${shares?.amount} shares)`);
  await privately('MKT_SELL half the outcome-1 shares', {
    action: ACTION.MKT_SELL, side: 1, market, marketId, cls: { kind: KIND.VENUE_SHARES, asset: marketId, sub: 1 }, outAmount: shares.amount / 2n,
  });

  // 3. LP_ADD.
  await privately('LP_ADD 11 mUSDC', { action: ACTION.LP_ADD, side: 0, market, marketId, cls: USDC_CLASS, outAmount: LP });
  const after = await sync();
  // MKT_CREATE minted the creator's founder LP (sub 1, which takes the creator fee); LP_ADD a regular one (sub 0).
  const founder = unspentOf(after.notes, { kind: KIND.LP, asset: marketId, sub: LP_CLASS.FOUNDER });
  const lp = unspentOf(after.notes, { kind: KIND.LP, asset: marketId, sub: LP_CLASS.REGULAR });
  ok(founder.length >= 1 && lp.length >= 1, `LP notes: creator (founder) ${founder.map((n) => n.amount).join(' + ')} units, added ${lp.map((n) => n.amount).join(' + ')} units`);

  console.log('\nstep | signer | user key / mUSDC acct in tx | CU | bytes | explorer');
  for (const r of rows) console.log(`${r.step} | ${r.signer.slice(0, 6)}… | ${r.userKeyInTx} / ${r.userUsdcInTx} | ${r.cu} | ${r.bytes} | ${r.explorer}`);
  writeFileSync(`${DIR}/venue-smoke.json`, JSON.stringify({ at: new Date().toISOString(), market: market.toBase58(), marketId: marketId.toString(), metadataHash: meta.hash, rows }, null, 2));
  console.log(JSON.stringify({ venueSmoke: 'passed', report: `${DIR}/venue-smoke.json` }));
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.stack ?? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => terminateProver());
