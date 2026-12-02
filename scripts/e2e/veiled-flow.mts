// The private half of the e2e harness, end to end on localnet with the real programs (pm-AMM, p-token, Metaplex,
// B's veiled.so) and services/api (indexer + relayer + screening) from run-service.sh:
//
//   initialize → relayer-paid register (POST /v1/markets/:market/register) → screened deposit → BUY → SELL
//   → (market ends) resolve → settle → REDEEM → WITHDRAW to the origin wallet
//   → negatives through the relayer: withdraw to a wrong recipient (tampered, and validly proven), replayed
//     nullifiers (same pair; a spent note in a new pair), an expired valid_until.
//
// Every private action is planned with A's wallet (planTransact), proven with the real spend_v2 circuit (proveSpend),
// and relayed through POST /v1/relay; the landed transaction is read back and decoded with B's
// program.eventsFromTransaction, checked against what the indexer serves, and its size asserted ≤ 1232 bytes.
// Run with `node scripts/e2e/veiled-flow.mjs` (after start-localnet.sh, setup-market.mjs, run-service.sh; run.sh does
// all of it).
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { ed25519 } from '@noble/curves/ed25519';
import * as spl from '@solana/spl-token';
import {
  ComputeBudgetProgram, Connection, Keypair, PublicKey, SystemProgram, Transaction, VersionedTransaction,
  TransactionInstruction, sendAndConfirmTransaction, type VersionedTransactionResponse,
} from '@solana/web3.js';
import { ApiClientError, VeiledApi, toRelayRequest, toWalletLeaves } from '../../packages/sdk/src/api/index.js';
import { base58Decode, bigIntToBytes, bytesToHex, hexToBytes, pubkeyBytes, randomField } from '../../packages/sdk/src/bytes.js';
import { ACTION, KIND, USDC_ASSET } from '../../packages/sdk/src/constants.js';
import { extDataHash, type ExtFields } from '../../packages/sdk/src/ext.js';
import { encryptMemo } from '../../packages/sdk/src/memo.js';
import { deriveKeys, keyMessageBytes, origin } from '../../packages/sdk/src/notes.js';
import {
  PACKET_BYTES, PMAMM_PROGRAM_ID, PROGRAM_ID, configPda, decodeConfig, decodeMarketRecord, decodeTree, eventsFromTransaction, ix,
  marketAccounts, screeningInstruction, transactionSize, treePda, type LeavesEvent, type SettledEvent,
  type VeiledEvent, type WithdrawnEvent,
} from '../../packages/sdk/src/program/index.js';
import { proveSpend, terminateProver } from '../../packages/sdk/src/prover.js';
import { buildSpendInputs } from '../../packages/sdk/src/spend.js';
import { IncrementalTree } from '../../packages/sdk/src/tree.js';
import {
  type OwnedNote, type SpendingKeys, type TransactArgs, planTransact, prepareDeposit, scanNotes, selectNotes, withProof,
} from '../../packages/sdk/src/wallet.js';

// @pm-amm/sdk's ESM build imports @anchor-lang/core's broken ESM dist, so it is loaded as CommonJS (as
// setup-market.mjs does). Its keys and instructions are converted at the boundary, so every transaction this flow
// builds uses the one ESM copy of web3.js that the SDK sources use.
const requireCjs = createRequire(import.meta.url);
const pm = requireCjs('@pm-amm/sdk') as typeof import('@pm-amm/sdk');
const cjsWeb3 = requireCjs('@solana/web3.js') as typeof import('@solana/web3.js');
const toCjs = (k: PublicKey) => new cjsWeb3.PublicKey(k.toBase58());
const fromCjs = (k: { toBase58(): string }) => new PublicKey(k.toBase58());
const pmIx = (i: TransactionInstruction) =>
  new TransactionInstruction({
    programId: fromCjs(i.programId),
    keys: i.keys.map((m) => ({ pubkey: fromCjs(m.pubkey), isSigner: m.isSigner, isWritable: m.isWritable })),
    data: Buffer.from(i.data),
  });

const need = (k: string) => {
  const v = process.env[k];
  if (!v) throw new Error(`${k} is not set: source scripts/e2e/env.sh first`);
  return v;
};
const E2E_DIR = need('E2E_DIR');
const REPO = need('REPO');
const conn = new Connection(need('E2E_RPC'), 'confirmed');
const api = new VeiledApi({ baseUrl: need('E2E_API'), timeoutMs: 120_000 });
const net = JSON.parse(readFileSync(`${E2E_DIR}/localnet.json`, 'utf8'));
const admin = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(`${E2E_DIR}/admin.json`, 'utf8'))));
const USDC = new PublicKey(net.usdcMint);
const PM_AMM = new PublicKey(PMAMM_PROGRAM_ID);
const CLUSTER = 3;
const ARTIFACTS = { wasmUrl: `${REPO}/circuits/build/spend_v2.wasm`, zkeyUrl: `${REPO}/circuits/build/spend_v2_final.zkey` };
/**
 * Lifetime of the market this flow trades: it must end inside the run to be resolved and redeemed. pm-AMM refuses a
 * market of 300 s or less (InvalidDuration, probed on localnet), so the run spends ~5 minutes waiting here.
 */
const MARKET_SECONDS = Number(process.env.E2E_MARKET_SECONDS ?? 320);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const USDC_CLASS = { kind: KIND.USDC, asset: USDC_ASSET, sub: 0 };

// ---------------------------------------------------------------- bookkeeping

interface Row { step: string; signature: string; cu: number | null; bytes: number | null; by: string }
const rows: Row[] = [];
const negatives: { check: string; status: number; code: string }[] = [];
let failures = 0;

function ok(cond: unknown, what: string): asserts cond {
  if (!cond) {
    failures++;
    throw new Error(`check failed: ${what}`);
  }
  console.log(`ok  ${what}`);
}

async function landed(signature: string): Promise<VersionedTransactionResponse> {
  for (let i = 0; i < 30; i++) {
    const tx = await conn.getTransaction(signature, { commitment: 'confirmed', maxSupportedTransactionVersion: 0 });
    if (tx) return tx;
    await sleep(500);
  }
  throw new Error(`transaction ${signature} not found`);
}

/** Records CU and wire size of a landed transaction (size rebuilt from the message, as B's transactionSize does). */
async function record(step: string, signature: string, by: string): Promise<VersionedTransactionResponse> {
  const tx = await landed(signature);
  if (tx.meta?.err) throw new Error(`${step} failed on chain: ${JSON.stringify(tx.meta.err)}\n${tx.meta.logMessages?.join('\n')}`);
  const vtx = new VersionedTransaction(tx.transaction.message, tx.transaction.signatures.map((s) => base58Decode(s)));
  rows.push({ step, signature, cu: tx.meta?.computeUnitsConsumed ?? null, bytes: transactionSize(vtx), by });
  return tx;
}

async function send(step: string, ixs: TransactionInstruction[], signers: Keypair[] = [admin]): Promise<VersionedTransactionResponse> {
  const tx = new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }), ...ixs);
  tx.feePayer = signers[0].publicKey;
  let sig: string;
  try {
    sig = await sendAndConfirmTransaction(conn, tx, signers, { commitment: 'confirmed' });
  } catch (e) {
    const logs = (e as { logs?: string[] }).logs;
    throw new Error(`${step}: ${(e as Error).message}${logs ? `\n${logs.slice(-20).join('\n')}` : ''}`);
  }
  return record(step, sig, signers[0] === admin ? 'admin' : 'user');
}

const chainNow = async () => (await conn.getBlockTime(await conn.getSlot('confirmed'))) ?? Math.floor(Date.now() / 1000);

async function waitFor<T>(what: string, fn: () => Promise<T | null | undefined | false>, timeoutMs = 60_000): Promise<T> {
  const t0 = Date.now();
  for (;;) {
    const v = await fn().catch(() => null);
    if (v) return v;
    if (Date.now() - t0 > timeoutMs) throw new Error(`timed out waiting for ${what}`);
    await sleep(1_000);
  }
}

// ---------------------------------------------------------------- the user's wallet view

interface Wallet { kp: Keypair; keys: SpendingKeys }

function wallet(kp: Keypair): Wallet {
  // The note keys come from the wallet's signature over KEY_MESSAGE (what the browser wallet signs).
  const k = deriveKeys(ed25519.sign(keyMessageBytes(), kp.secretKey.subarray(0, 32)));
  return { kp, keys: { ...k, origin: origin(kp.publicKey) } };
}

/** Tree + owned notes from the indexer alone (GET /v1/tree, /v1/nullifiers), checked against the chain's root. */
async function sync(w: Wallet): Promise<{ tree: IncrementalTree; notes: OwnedNote[] }> {
  const leaves = toWalletLeaves(await api.allLeaves());
  const tree = IncrementalTree.fromLeaves(leaves.map((l) => l.commitment));
  const chain = decodeTree((await conn.getAccountInfo(treePda()))!.data);
  if (BigInt(tree.size) !== chain.nextIndex || bytesToHex(bigIntToBytes(tree.root(), 32)) !== bytesToHex(chain.root)) {
    throw new Error(`indexer tree (${tree.size} leaves) does not match the chain (${chain.nextIndex})`);
  }
  const spent = (await api.allNullifiers()).nullifiers;
  return { tree, notes: scanNotes(w.keys, leaves, { spent }) };
}

/** Waits until the indexer serves at least `n` leaves. */
const indexed = (n: bigint | number) => waitFor(`indexer at ${n} leaves`, async () => (await api.treeRoot()).next_index >= Number(n));

const unspentOf = (notes: OwnedNote[], cls: { kind: number; asset: bigint; sub: number }) =>
  notes.filter((n) => n.status === 'unspent' && n.amount > 0n && n.kind === cls.kind && n.asset === cls.asset && n.sub === cls.sub);

/** Plans, proves and relays one private action; returns the decoded events of the landed transaction. */
async function privateAction(
  step: string,
  w: Wallet,
  p: { action: number; side: number; market: PublicKey | null; marketId: bigint | null; notes: OwnedNote[]; outAmount: bigint; slippageBps?: number; recipient?: PublicKey },
): Promise<{ events: VeiledEvent[]; signature: string; body: ReturnType<typeof toRelayRequest> }> {
  const { tree } = await sync(w);
  const cfg = await api.config();
  const actionName = ({ 1: 'buy', 2: 'sell', 3: 'redeem', 4: 'withdraw' } as const)[p.action as 1 | 2 | 3 | 4];
  const q = await api.quote({
    action: actionName,
    amount: p.outAmount,
    ...(p.market ? { market: p.market.toBase58(), side: p.side as 1 | 2 } : {}),
    ...(p.recipient ? { recipient: p.recipient.toBase58() } : {}),
    slippageBps: p.slippageBps ?? 100,
  });
  const plan = planTransact({
    keys: w.keys, tree, notes: p.notes, action: p.action, side: p.side, market: p.market, marketId: p.marketId,
    outAmount: p.outAmount, fee: BigInt(q.relayer_fee), minOutput: BigInt(q.min_output), recipient: p.recipient ?? null,
    programId: PROGRAM_ID, cluster: CLUSTER, feeRecipient: cfg.relayer.fee_account!, validUntil: BigInt(q.valid_until_suggested),
  });
  const t0 = Date.now();
  const proof = await proveSpend(plan.built.inputs, ARTIFACTS);
  const proveMs = Date.now() - t0;
  const body = toRelayRequest(withProof(plan, proof.proof256), plan.nf1, plan.nf2, p.market);
  const res = await api.relay(body);
  ok(res.status === 'confirmed' && !res.idempotent, `${step}: relayed (proof ${proveMs} ms, relayer fee ${q.relayer_fee}, network rent ${q.network_rent_lamports} lamports)`);
  const tx = await record(step, res.signature, 'relayer');
  ok(rows[rows.length - 1].bytes! <= PACKET_BYTES, `${step}: ${rows[rows.length - 1].bytes} bytes ≤ ${PACKET_BYTES}, ${tx.meta?.computeUnitsConsumed} CU`);
  // The relayer, not the user, signed and paid.
  ok(tx.transaction.message.staticAccountKeys[0].toBase58() === cfg.relayer.fee_payer && tx.transaction.signatures.length === 1, `${step}: only the relayer signed`);
  const events = eventsFromTransaction(tx);
  const leaves = events.find((e): e is LeavesEvent => e.name === 'Leaves');
  ok(leaves && bytesToHex(leaves.nf1) === bytesToHex(plan.nf1) && bytesToHex(leaves.nf2) === bytesToHex(plan.nf2), `${step}: Leaves event carries the spent pair`);
  // The indexer serves what B's decoder reads from the transaction.
  await indexed(leaves.index + 2n);
  const served = (await api.tree(Number(leaves.index), 2)).leaves;
  ok(
    served.length === 2 && served[0].commitment === bytesToHex(leaves.left) && served[1].commitment === bytesToHex(leaves.right) &&
      (served[1].minted_amount ?? '0') === (p.action === ACTION.WITHDRAW ? '0' : leaves.mintedAmount.toString()),
    `${step}: indexer leaves ${leaves.index}-${leaves.index + 1n} match the event`,
  );
  const spentNow = new Set((await api.allNullifiers()).nullifiers);
  ok(spentNow.has(bytesToHex(plan.nf1)) && spentNow.has(bytesToHex(plan.nf2)), `${step}: both nullifiers indexed as spent`);
  return { events, signature: res.signature, body };
}

async function refused(check: string, p: Promise<unknown>, status: number, code: string) {
  try {
    await p;
  } catch (e) {
    if (e instanceof ApiClientError) {
      ok(e.status === status && e.code === code, `negative: ${check} → ${e.status} ${e.code}`);
      negatives.push({ check, status: e.status, code: e.code });
      return;
    }
    throw e;
  }
  failures++;
  throw new Error(`negative: ${check} was accepted`);
}

// ---------------------------------------------------------------- the flow

async function main() {
  const prog = await conn.getAccountInfo(new PublicKey(PROGRAM_ID));
  ok(prog?.executable, `Veiled program ${PROGRAM_ID} is loaded`);
  const daoUsdc = new PublicKey(net.daoUsdc);

  // 1. initialize, with the service's screening key as the screening signer.
  const screenSigner = new PublicKey((await api.screen(admin.publicKey.toBase58())).signer);
  const existing = await conn.getAccountInfo(configPda());
  if (!existing) {
    await send('initialize', [
      ix.initialize({
        admin: admin.publicKey, usdcMint: USDC, daoUsdc,
        params: {
          cluster: CLUSTER, guardian: admin.publicKey, screeningSigner: screenSigner, minFee: 10_000n, maxDeposit: 10_000_000_000n,
          walletCap24h: 25_000_000_000n, tvlCap: 1_000_000_000_000n, attestationMaxTtl: 3_600n,
        },
      }),
    ]);
  } else if (!decodeConfig(existing.data).screeningSigner.equals(screenSigner)) {
    await send('update_config (screening signer)', [ix.updateConfig({ admin: admin.publicKey, update: { screeningSigner: screenSigner } })]);
  }
  await waitFor('service sees the program initialized', async () => (await api.config()).deployed, 40_000);
  const cfg = await api.config();
  ok(cfg.deployed && cfg.screening_signer === screenSigner.toBase58(), 'initialized: the service reads Config (screening signer = service key)');

  // The relayer's fee account (bound in every proof) must exist.
  const feePayer = new PublicKey(cfg.relayer.fee_payer!);
  const feeAccount = new PublicKey(cfg.relayer.fee_account!);
  if (!(await conn.getAccountInfo(feeAccount))) {
    await send('relayer USDC account', [spl.createAssociatedTokenAccountIdempotentInstruction(admin.publicKey, feeAccount, feePayer, USDC)]);
  }

  // 2. A short public pm-AMM market (USDC collateral, admin as creator), registered through the relayer.
  const client = pm.PmAmmClient.readOnly(conn, toCjs(PM_AMM), toCjs(USDC));
  const marketId = BigInt(pm.randomU48());
  const market = fromCjs(pm.deriveMarketPda(toCjs(PM_AMM), marketId));
  const endTs = (await chainNow()) + MARKET_SECONDS;
  await send('pm-AMM initialize_market', [
    pmIx(await pm.buildInitializeMarket(client.ctx, { authority: toCjs(admin.publicKey), marketId, endTs, name: 'e2e: private round trip', initialPriceBps: 5000 })),
  ]);
  await send('pm-AMM deposit_liquidity', [pmIx(await pm.buildDepositLiquidity(client.ctx, { signer: toCjs(admin.publicKey), market: toCjs(market), amount: 5_000_000_000n }))]);
  const reg = await api.registerMarket(market.toBase58());
  ok(reg.signature && !reg.idempotent, `register (relayer-paid): ${reg.signature}`);
  const regTx = await record('register_market (relayer-paid)', reg.signature!, 'relayer');
  ok(regTx.transaction.message.staticAccountKeys[0].equals(feePayer), 'register: the relayer paid and signed, no user wallet involved');
  const rec = decodeMarketRecord((await conn.getAccountInfo(marketAccounts(market).record))!.data);
  ok(rec.market.equals(market) && rec.listed, 'register: MarketRecord on chain, listed');
  ok((await api.registerMarket(market.toBase58())).idempotent, 'register: a second call is idempotent');

  // 3. Alice deposits 100 USDC with a screening attestation from GET /v1/screen.
  const alice = wallet(Keypair.generate());
  const aliceUsdc = spl.getAssociatedTokenAddressSync(USDC, alice.kp.publicKey);
  await send('fund alice (SOL + 100 USDC)', [
    SystemProgram.transfer({ fromPubkey: admin.publicKey, toPubkey: alice.kp.publicKey, lamports: 100_000_000 }),
    spl.createAssociatedTokenAccountIdempotentInstruction(admin.publicKey, aliceUsdc, alice.kp.publicKey, USDC),
    spl.createMintToInstruction(USDC, aliceUsdc, admin.publicKey, 100_000_000n),
  ]);
  const screen = await api.screen(alice.kp.publicKey.toBase58());
  const dep = prepareDeposit(alice.keys, 100_000_000n);
  const depTx = await send('deposit (screened)', [
    screeningInstruction({ signer: screen.signer, signature: hexToBytes(screen.signature), subject: alice.kp.publicKey, expiresAt: BigInt(screen.expires_at), cluster: screen.cluster }),
    ix.deposit({ depositor: alice.kp.publicKey, usdcMint: USDC, amount: dep.amount, inner: dep.innerBytes, memo: dep.memo }),
  ], [alice.kp]);
  const deposited = eventsFromTransaction(depTx).find((e) => e.name === 'Deposited');
  ok(deposited && deposited.name === 'Deposited' && bytesToHex(deposited.commitment) === bytesToHex(bigIntToBytes(dep.commitment, 32)), 'deposit: Deposited event with the planned commitment');
  await indexed(deposited.index + 2n);
  let { notes } = await sync(alice);
  ok(unspentOf(notes, USDC_CLASS).some((n) => n.amount === 100_000_000n), 'deposit: alice finds her 100 USDC note from /v1/tree; indexer root = chain root');

  // 4. BUY 40 USDC of YES.
  const buy = await privateAction('BUY 40 USDC → YES', alice, {
    action: ACTION.BUY, side: 1, market, marketId, notes: selectNotes(unspentOf(notes, USDC_CLASS), USDC_CLASS, 40_000_000n)!, outAmount: 40_000_000n,
  });
  const yesClass = { kind: KIND.SHARES, asset: marketId, sub: 1 };
  ({ notes } = await sync(alice));
  const yes = unspentOf(notes, yesClass);
  ok(yes.length === 1 && yes[0].minted && yes[0].amount > 0n, `BUY: alice holds a private YES note of ${yes[0]?.amount} shares`);
  ok((await api.relay(buy.body)).idempotent, 'BUY: re-posting the same body is idempotent (no second transaction)');

  // 5. SELL half of the YES shares.
  const half = yes[0].amount / 2n;
  const sell = await privateAction('SELL half the YES', alice, { action: ACTION.SELL, side: 1, market, marketId, notes: [yes[0]], outAmount: half });
  const sold = sell.events.find((e): e is LeavesEvent => e.name === 'Leaves')!;
  ok(sold.mintedAmount > 0n, `SELL: minted a USDC note of ${sold.mintedAmount} (proceeds − fee)`);

  // 6. The market ends; its creator resolves YES; anyone settles the pool's position.
  const wait = endTs - (await chainNow());
  if (wait > 0) console.log(`..  waiting ${wait + 2} s for the market to end`);
  await waitFor('market end', async () => (await chainNow()) > endTs, (wait + 60) * 1000);
  await send('pm-AMM resolve_market (YES)', [pmIx(await pm.buildResolveMarket(client.ctx, { signer: toCjs(admin.publicKey), market: toCjs(market), side: 'yes' }))]);
  const settleTx = await send('settle', [ix.settle({ market, usdcMint: USDC })]);
  const settled = eventsFromTransaction(settleTx).find((e): e is SettledEvent => e.name === 'Settled');
  ok(settled && settled.winningSide === 1 && settled.amount === yes[0].amount - half, `settle: the pool claimed ${settled?.amount} USDC for its YES position`);

  // 7. REDEEM the remaining YES shares.
  ({ notes } = await sync(alice));
  const left = unspentOf(notes, yesClass);
  ok(left.length === 1 && left[0].amount === yes[0].amount - half, 'REDEEM: the YES change note holds the other half');
  const redeem = await privateAction('REDEEM YES', alice, { action: ACTION.REDEEM, side: 1, market, marketId, notes: [left[0]], outAmount: left[0].amount, slippageBps: 0 });
  const redeemed = redeem.events.find((e): e is LeavesEvent => e.name === 'Leaves')!;

  // 8. WITHDRAW 50 USDC to alice (the notes' origin wallet).
  ({ notes } = await sync(alice));
  const usdcNotes = unspentOf(notes, USDC_CLASS);
  const total = usdcNotes.reduce((s, n) => s + n.amount, 0n);
  ok(total === 60_000_000n + sold.mintedAmount + redeemed.mintedAmount, `alice's private USDC: ${total} = deposit change + sale + redemption`);
  const before = (await spl.getAccount(conn, aliceUsdc)).amount;
  const wd = await privateAction('WITHDRAW 50 USDC to origin', alice, {
    action: ACTION.WITHDRAW, side: 0, market: null, marketId: null, notes: selectNotes(usdcNotes, USDC_CLASS, 50_000_000n)!, outAmount: 50_000_000n, recipient: alice.kp.publicKey,
  });
  const withdrawn = wd.events.find((e): e is WithdrawnEvent => e.name === 'Withdrawn')!;
  const after = (await spl.getAccount(conn, aliceUsdc)).amount;
  ok(withdrawn.recipient.equals(alice.kp.publicKey) && after - before === withdrawn.amount && withdrawn.amount === 50_000_000n - withdrawn.fee, `WITHDRAW: alice received ${withdrawn.amount} (50 USDC − fee ${withdrawn.fee})`);

  // 9. Negatives through the relayer: nothing may be sent.
  const balance0 = await conn.getBalance(feePayer);
  const relays0 = rows.length;
  ({ notes } = await sync(alice));
  const { tree } = await sync(alice);
  const spare = unspentOf(notes, USDC_CLASS).sort((a, b) => (a.amount > b.amount ? -1 : 1))[0];
  const bob = Keypair.generate().publicKey;
  const wq = await api.quote({ action: 'withdraw', amount: 2_000_000n, recipient: alice.kp.publicKey.toBase58() });
  const base = {
    keys: alice.keys, tree, notes: [spare], action: ACTION.WITHDRAW, side: 0, market: null, marketId: null, outAmount: 2_000_000n,
    fee: BigInt(wq.relayer_fee), minOutput: 0n, programId: PROGRAM_ID, cluster: CLUSTER, feeRecipient: feeAccount, validUntil: BigInt(wq.valid_until_suggested),
  };
  const proveRelay = async (plan: ReturnType<typeof planTransact>, args?: TransactArgs) =>
    toRelayRequest(args ?? withProof(plan, (await proveSpend(plan.built.inputs, ARTIFACTS)).proof256), plan.nf1, plan.nf2, null);

  // a. Wrong recipient, tampered: a valid withdrawal to alice re-addressed to bob breaks the proof.
  const toAlice = await proveRelay(planTransact({ ...base, recipient: alice.kp.publicKey }));
  await refused('withdrawal re-addressed to another wallet after proving', api.relay({ ...toAlice, args: { ...toAlice.args, recipient: bob.toBase58() } }), 400, 'invalid_proof');
  // b. Wrong recipient, validly proven (built below planTransact, which refuses it): the origin rule (B1) stops it.
  const toBob = await proveWrongRecipient(alice, tree, spare, bob, base.fee, feeAccount, base.validUntil);
  await refused('validly proven withdrawal to a wallet that is not the origin', api.relay(toBob), 400, 'origin_mismatch');
  // c. Replayed nullifier: the deposit note BUY spent, in a new pair with a fresh proof.
  const spentDeposit = notes.find((n) => n.status === 'spent' && n.kind === KIND.USDC && n.amount === 100_000_000n)!;
  ok(spentDeposit, 'the deposit note shows as spent in the wallet scan');
  const replay = await proveRelay(planTransact({ ...base, notes: [{ ...spentDeposit, status: 'unspent' }], recipient: alice.kp.publicKey }));
  await refused('a spent note in a new pair (replayed nullifier)', api.relay(replay), 409, 'nullifier_spent');
  // d. Expired valid_until.
  const stale = await proveRelay(planTransact({ ...base, recipient: alice.kp.publicKey, validUntil: BigInt((await chainNow()) - 5) }));
  await refused('expired valid_until', api.relay(stale), 400, 'expired');
  ok(rows.length === relays0 && (await conn.getBalance(feePayer)) === balance0, 'negatives: the relayer sent nothing and spent no SOL');
  ({ notes } = await sync(alice));
  ok(notes.find((n) => n.index === spare.index)?.status === 'unspent', 'negatives: the note they tried to spend is still unspent');

  // Summary.
  console.log('\nstep | signature | CU | bytes | signed by');
  for (const r of rows) console.log(`${r.step} | ${r.signature} | ${r.cu ?? '-'} | ${r.bytes ?? '-'} | ${r.by}`);
  const summary = { veiled_flow: 'passed', market: market.toBase58(), alice: alice.kp.publicKey.toBase58(), transactions: rows, negatives };
  writeFileSync(`${E2E_DIR}/veiled-flow.json`, JSON.stringify(summary, null, 2));
  console.log(`\n${JSON.stringify({ veiled_flow: 'passed', transactions: rows.length, negatives: negatives.length, report: `${E2E_DIR}/veiled-flow.json` })}`);
}

/** A WITHDRAW to `recipient` proven with the circuit directly (planTransact refuses a non-origin recipient). */
async function proveWrongRecipient(
  w: Wallet, tree: IncrementalTree, note: OwnedNote, recipient: PublicKey, fee: bigint, feeRecipient: PublicKey, validUntil: bigint,
) {
  const outAmount = 2_000_000n;
  const cb = randomField();
  const changeMemo = encryptMemo(w.keys.memoKey, { ...USDC_CLASS, amount: note.amount - outAmount, blinding: cb });
  const newMemo = new Uint8Array(0);
  const ext: ExtFields = {
    programId: PROGRAM_ID, cluster: CLUSTER, action: ACTION.WITHDRAW, side: 0, market: null, minOutput: 0n, fee, feeRecipient,
    recipient, validUntil, newMemo, changeMemo,
  };
  const built = buildSpendInputs({
    sk: w.keys.sk, origin: w.keys.origin, tree, ...USDC_CLASS, notes: [{ amount: note.amount, blinding: note.blinding, index: note.index }],
    outAmount, changeBlinding: cb, mintBlinding: randomField(), revealOrigin: true, extDataHash: extDataHash(ext),
  });
  const proof = await proveSpend(built.inputs, ARTIFACTS);
  const b32 = (x: bigint) => bigIntToBytes(x, 32);
  const args: TransactArgs = {
    proof: proof.proof256, root: b32(built.inputs.root), changeCommitment: b32(built.changeCommitment), outAmount, action: ACTION.WITHDRAW,
    side: 0, minOutput: 0n, fee, mintOwnerBlind: b32(built.mintOwnerBlind), revealOrigin: 1, originOut: b32(built.inputs.originOut),
    validUntil, recipient: pubkeyBytes(recipient), newMemo, changeMemo,
  };
  return toRelayRequest(args, b32(built.nullifiers[0]), b32(built.nullifiers[1]), null);
}

main()
  .catch((e) => {
    console.error(`\nveiled-flow FAILED: ${(e as Error).message}`);
    if (rows.length) for (const r of rows) console.error(`  ${r.step} | ${r.signature}`);
    process.exitCode = 1;
  })
  .finally(async () => {
    await terminateProver();
    if (failures) process.exitCode = 1;
  });
