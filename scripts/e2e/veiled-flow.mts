// The private half of the e2e harness, end to end on localnet with the real programs (pm-AMM, p-token, Metaplex,
// B's veiled.so) and services/api (indexer + relayer + screening) from run-service.sh:
//
//   initialize → tree 0 (7 × advance_tree(0)) → relayer-paid register (POST /v1/markets/:market/register; the
//   record is unlisted) → screened deposit → BUY refused (unlisted) → admin lists it (POST /v1/admin/markets/:market/
//   list, signed by the admin) → BUY above the cap refused → BUY → SELL → (market ends) resolve → settle → REDEEM
//   → WITHDRAW to the origin wallet; every fee lands in Treasury USDC
//   → negatives through the relayer: withdraw to a wrong recipient (tampered, and validly proven), replayed
//     nullifiers (same pair; a spent note in a new pair), an expired valid_until, a valid_until past MAX_VALID_FOR.
//
// Every private action is planned with A's wallet (planTransact), proven with the real spend_v2 circuit (proveSpend),
// and relayed through POST /v1/relay; the landed transaction is read back and decoded with B's
// program.eventsFromTransaction, checked against what the indexer serves, and its size asserted ≤ B's measured size
// (954 B for BUY/SELL/REDEEM, 1100 B for WITHDRAW, +1 B when the input tree is not the active one) ≤ 1232 bytes.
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
import { type TreeLeaf as ApiLeaf } from '../../packages/sdk/src/api/types.js';
import { base58Decode, bigIntToBytes, bytesToHex, hexToBytes, pubkeyBytes, randomField } from '../../packages/sdk/src/bytes.js';
import { ACTION, KIND, USDC_ASSET } from '../../packages/sdk/src/constants.js';
import { extDataHash, type ExtFields } from '../../packages/sdk/src/ext.js';
import { encryptMemo } from '../../packages/sdk/src/memo.js';
import { deriveKeys, keyMessageBytes, origin } from '../../packages/sdk/src/notes.js';
import {
  PACKET_BYTES, PMAMM_PROGRAM_ID, PROGRAM_ID, configPda, decodeConfig, decodeMarketRecord, decodeTree, eventsFromTransaction, ix,
  marketAccounts, screenMessage, screeningInstruction, transactionSize, treasuryPda, treePda, type LeavesEvent, type SettledEvent,
  type VeiledEvent, type WithdrawnEvent,
} from '../../packages/sdk/src/program/index.js';
import { proveSpend, terminateProver } from '../../packages/sdk/src/prover.js';
import { buildSpendInputs } from '../../packages/sdk/src/spend.js';
import { IncrementalTree, TreeSet } from '../../packages/sdk/src/tree.js';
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
// The operator's view of the API (ADMIN_TOKEN written mode 600 by run-service.sh; never printed).
const adminApi = new VeiledApi({
  baseUrl: need('E2E_API'),
  timeoutMs: 60_000,
  headers: { authorization: `Bearer ${readFileSync(`${need('E2E_DIR')}/admin-token`, 'utf8').trim()}` },
});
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
/** Config.max_buy_bps for this run: 1 % of a 5,000 USDC vault = 50 USDC per BUY (the 60 USDC BUY is refused). */
const MAX_BUY_BPS = 100;
/** B's measured transact sizes (bytes): BUY / SELL / REDEEM, and WITHDRAW (adds the Ed25519 attestation). */
const TRADE_BYTES = 954;
const WITHDRAW_BYTES = 1100;
/** setComputeUnitPrice as compiled: program index, account count, data length, 9 data bytes. */
const PRICE_IX_BYTES = 12;
/** Tree account size (IDL constant TREE_ACCOUNT_BYTES). */
const TREE_ACCOUNT_BYTES = 66_880;

/** The 89-byte screening message, rebuilt from the /v1/screen response with B's builder. */
const screeningMessageOf = (s: { address: string; expires_at: number; cluster: number }) =>
  screenMessage(new PublicKey(s.address), BigInt(s.expires_at), s.cluster);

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

/**
 * Every tree + owned notes from the indexer alone (GET /v1/tree per tree, /v1/nullifiers), with the active tree's
 * root checked against the chain's.
 */
async function sync(w: Wallet): Promise<{ trees: TreeSet; tree: IncrementalTree; notes: OwnedNote[] }> {
  const leaves = toWalletLeaves(await api.allTrees());
  const trees = TreeSet.fromLeaves(leaves);
  const active = (await api.treeRoot()).active_tree;
  const tree = trees.has(active) ? trees.get(active) : new IncrementalTree({ id: active });
  const chain = decodeTree((await conn.getAccountInfo(treePda(active)))!.data);
  if (BigInt(tree.size) !== chain.nextIndex || bytesToHex(bigIntToBytes(tree.root(), 32)) !== bytesToHex(chain.root)) {
    throw new Error(`indexer tree ${active} (${tree.size} leaves) does not match the chain (${chain.nextIndex})`);
  }
  const spent = (await api.allNullifiers()).nullifiers;
  return { trees, tree, notes: scanNotes(w.keys, leaves, { spent }) };
}

/** Waits until the indexer serves at least `n` leaves of the active tree. */
const indexed = (n: bigint | number) => waitFor(`indexer at ${n} leaves`, async () => (await api.treeRoot()).next_index >= Number(n));

/** Treasury USDC balance (every relay fee lands there, §12 F-01). */
const treasuryBalance = async () => (await spl.getAccount(conn, treasuryPda())).amount;

const unspentOf = (notes: OwnedNote[], cls: { kind: number; asset: bigint; sub: number }) =>
  notes.filter((n) => n.status === 'unspent' && n.amount > 0n && n.kind === cls.kind && n.asset === cls.asset && n.sub === cls.sub);

/** Plans, proves and relays one private action; returns the decoded events of the landed transaction. */
async function privateAction(step: string, w: Wallet, p: ActionParams): Promise<{ events: VeiledEvent[]; signature: string; body: ReturnType<typeof toRelayRequest>; fee: bigint }> {
  const { body, q, proveMs } = await proven(w, p);
  const cfg = await api.config();
  const res = await api.relay(body);
  ok(res.status === 'confirmed' && !res.idempotent, `${step}: relayed (proof ${proveMs} ms, relayer fee ${q.relayer_fee}, network rent ${q.network_rent_lamports} lamports)`);
  const tx = await record(step, res.signature, 'relayer');
  // B's measured sizes with the SDK builder (§12, 128-byte proof, 79-byte memos, no priority fee): BUY/SELL/REDEEM
  // 954 B, WITHDRAW 1100 B, +1 B when the input tree is not the active one. The relayer adds a 12-byte
  // setComputeUnitPrice when it pays a priority fee; its per-market lookup table holds every market key, so trades
  // come out smaller than B's two-table measurement.
  const priced = tx.transaction.message.compiledInstructions.filter(
    (c) => tx.transaction.message.staticAccountKeys[c.programIdIndex]?.equals(ComputeBudgetProgram.programId) && c.data[0] === 3,
  ).length;
  const budget = (p.action === ACTION.WITHDRAW ? WITHDRAW_BYTES : TRADE_BYTES) + (body.args.tree_id === cfg.active_tree ? 0 : 1) + priced * PRICE_IX_BYTES;
  const bytes = rows[rows.length - 1].bytes!;
  ok(bytes <= budget && budget <= PACKET_BYTES, `${step}: ${bytes} bytes ≤ ${budget} (B's measured size${priced ? ' + priority fee ix' : ''}) ≤ ${PACKET_BYTES}, ${tx.meta?.computeUnitsConsumed} CU`);
  // The relayer, not the user, signed and paid.
  ok(tx.transaction.message.staticAccountKeys[0].toBase58() === cfg.relayer.fee_payer && tx.transaction.signatures.length === 1, `${step}: only the relayer signed`);
  const events = eventsFromTransaction(tx);
  const leaves = events.find((e): e is LeavesEvent => e.name === 'Leaves');
  ok(leaves && bytesToHex(leaves.nf1) === body.nf1 && bytesToHex(leaves.nf2) === body.nf2, `${step}: Leaves event carries the spent pair`);
  ok(leaves.tree === cfg.active_tree && body.args.tree_id === cfg.active_tree, `${step}: inserted into the active tree ${cfg.active_tree}; proof root from tree ${body.args.tree_id}`);
  // The indexer serves what B's decoder reads from the transaction.
  await indexed(leaves.index + 2n);
  const served: ApiLeaf[] = (await api.tree(Number(leaves.index), 2, leaves.tree)).leaves;
  ok(
    served.length === 2 && served[0].commitment === bytesToHex(leaves.left) && served[1].commitment === bytesToHex(leaves.right) &&
      (served[1].minted_amount ?? '0') === (p.action === ACTION.WITHDRAW ? '0' : leaves.mintedAmount.toString()),
    `${step}: indexer leaves ${leaves.index}-${leaves.index + 1n} match the event`,
  );
  const spentNow = new Set((await api.allNullifiers()).nullifiers);
  ok(spentNow.has(body.nf1) && spentNow.has(body.nf2), `${step}: both nullifiers indexed as spent`);
  return { events, signature: res.signature, body, fee: BigInt(q.relayer_fee) };
}

type ActionParams = { action: number; side: number; market: PublicKey | null; marketId: bigint | null; notes: OwnedNote[]; outAmount: bigint; slippageBps?: number; recipient?: PublicKey };

/** Quotes, plans (fee ≤ max_fee, Treasury as fee account, the notes' own tree) and proves one action. */
async function proven(w: Wallet, p: ActionParams) {
  const { trees } = await sync(w);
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
    keys: w.keys, tree: trees.get(p.notes[0]!.tree), notes: p.notes, action: p.action, side: p.side, market: p.market, marketId: p.marketId,
    outAmount: p.outAmount, fee: BigInt(q.relayer_fee), maxFee: BigInt(cfg.fees.max_fee!), minOutput: BigInt(q.min_output), recipient: p.recipient ?? null,
    programId: PROGRAM_ID, cluster: CLUSTER, feeRecipient: cfg.relayer.fee_account!, validUntil: BigInt(q.valid_until_suggested),
    now: BigInt(await chainNow()),
  });
  const t0 = Date.now();
  const proof = await proveSpend(plan.built.inputs, ARTIFACTS);
  const proveMs = Date.now() - t0;
  ok(proof.proof128.length === 128, 'proof: 128-byte compressed form');
  return { body: toRelayRequest(withProof(plan, proof.proof128), plan.nf1, plan.nf2, p.market), q, proveMs, plan };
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
          cluster: CLUSTER, guardian: admin.publicKey, screeningSigner: screenSigner, minFee: 10_000n, maxFee: 1_000_000n,
          minDeposit: 1_000_000n, maxDeposit: 10_000_000_000n, walletCap24h: 25_000_000_000n, tvlCap: 1_000_000_000_000n,
          maxBuyBps: MAX_BUY_BPS, attestationMaxTtl: 3_600n,
        },
      }),
    ]);
  } else if (!decodeConfig(existing.data).screeningSigner.equals(screenSigner)) {
    // A signer change is timelocked (§12 F-04); CONFIG_TIMELOCK_LOCALNET is 0, so apply right after proposing.
    await send('propose_config (screening signer)', [ix.proposeConfig({ admin: admin.publicKey, update: { screeningSigner: screenSigner } })]);
    await send('apply_config', [ix.applyConfig({ admin: admin.publicKey })]);
  }
  // Tree 0 is created right after initialize (§12 F-02): 7 × advance_tree(0) in one transaction. A repeat (or the
  // relayer having done it first) is a no-op.
  const tree0 = await conn.getAccountInfo(treePda(0));
  if (!tree0 || tree0.data.length < TREE_ACCOUNT_BYTES) {
    const steps = ix.advanceTreeInstructions({ payer: admin.publicKey, id: 0, currentDataLength: tree0?.data.length ?? 0 });
    await send(`advance_tree(0) × ${steps.length}: create tree 0`, steps);
  }
  ok(decodeTree((await conn.getAccountInfo(treePda(0)))!.data).nextIndex === 0n || existing, 'tree 0 exists (66,880 bytes, empty)');
  await waitFor('service sees the program initialized', async () => (await api.config()).deployed, 40_000);
  const cfg = await api.config();
  ok(cfg.deployed && cfg.screening_signer === screenSigner.toBase58(), 'initialized: the service reads Config (screening signer = service key)');

  // Fees are bound to Treasury USDC (§12 F-01): no relayer USDC account exists or is needed.
  const feePayer = new PublicKey(cfg.relayer.fee_payer!);
  const feeAccount = new PublicKey(cfg.relayer.fee_account!);
  ok(feeAccount.equals(treasuryPda()) && cfg.fees.max_fee === '1000000', `config: fee_account = Treasury USDC ${feeAccount.toBase58()}, max_fee ${cfg.fees.max_fee}`);
  ok(cfg.caps?.max_buy_bps === MAX_BUY_BPS && cfg.max_valid_for === 3600, `config: max_buy_bps ${cfg.caps?.max_buy_bps}, max_valid_for ${cfg.max_valid_for}`);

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
  ok(rec.market.equals(market) && !rec.listed, 'register: MarketRecord on chain, unlisted (an external market waits for the admin, §12 F-05)');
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
    ix.deposit({ depositor: alice.kp.publicKey, usdcMint: USDC, activeTree: cfg.active_tree, amount: dep.amount, inner: dep.innerBytes, memo: dep.memo }),
  ], [alice.kp]);
  ok(bytesToHex(screeningMessageOf(screen)) === screen.message && screen.message.length === 178, 'screen: the 89-byte message B builds (program id bound)');
  const deposited = eventsFromTransaction(depTx).find((e) => e.name === 'Deposited');
  ok(deposited && deposited.name === 'Deposited' && bytesToHex(deposited.commitment) === bytesToHex(bigIntToBytes(dep.commitment, 32)) && deposited.tree === 0, 'deposit: Deposited event in tree 0 with the planned commitment');
  await indexed(deposited.index + 2n);
  let { notes } = await sync(alice);
  ok(unspentOf(notes, USDC_CLASS).some((n) => n.amount === 100_000_000n), 'deposit: alice finds her 100 USDC note from /v1/tree; indexer root = chain root');

  // 4. Listing (§12 F-05): a BUY on the unlisted market is refused; the admin lists it; a BUY over the cap is refused.
  const treasury0 = await treasuryBalance();
  const relayerSol0 = await conn.getBalance(feePayer);
  const buyOf = (amount: bigint) => ({
    action: ACTION.BUY, side: 1, market, marketId, notes: selectNotes(unspentOf(notes, USDC_CLASS), USDC_CLASS, amount)!, outAmount: amount,
  });
  const unlistedQuote = await api.quote({ action: 'buy', market: market.toBase58(), side: 1, amount: 40_000_000n });
  ok(unlistedQuote.listed === false && unlistedQuote.buy_cap === String((5_000_000_000n * BigInt(MAX_BUY_BPS)) / 10_000n), `quote: listed false, buy_cap ${unlistedQuote.buy_cap} (max_buy_bps × vault)`);
  await refused('BUY on an unlisted market', api.relay((await proven(alice, buyOf(40_000_000n))).body), 400, 'market_not_listed');
  const listing = await adminApi.adminListMarket(market.toBase58(), true);
  ok(listing.admin === admin.publicKey.toBase58() && listing.listed, 'admin list: the service prepared set_market_listed for Config.admin, unsigned');
  const listTx = Transaction.from(Buffer.from(listing.transaction, 'base64'));
  ok(listTx.signatures.every((x) => x.signature === null), 'admin list: the transaction came back unsigned (the server holds no admin key)');
  listTx.partialSign(admin);
  const listSig = await conn.sendRawTransaction(listTx.serialize());
  await conn.confirmTransaction({ signature: listSig, blockhash: listing.recent_blockhash, lastValidBlockHeight: listing.last_valid_block_height }, 'confirmed');
  await record('set_market_listed (prepared by the API, admin-signed)', listSig, 'admin');
  ok(decodeMarketRecord((await conn.getAccountInfo(marketAccounts(market).record))!.data).listed, 'admin list: MarketRecord.listed = true on chain');
  await refused(`BUY of 60 USDC above the cap (${MAX_BUY_BPS / 100}% of the vault)`, api.relay((await proven(alice, buyOf(60_000_000n))).body), 400, 'buy_too_large');
  ok((await conn.getBalance(feePayer)) === relayerSol0 && (await treasuryBalance()) === treasury0, 'refusals: the relayer sent nothing and spent no SOL; Treasury unchanged');

  // 5. BUY 40 USDC of YES.
  const buy = await privateAction('BUY 40 USDC → YES', alice, {
    action: ACTION.BUY, side: 1, market, marketId, notes: selectNotes(unspentOf(notes, USDC_CLASS), USDC_CLASS, 40_000_000n)!, outAmount: 40_000_000n,
  });
  const yesClass = { kind: KIND.SHARES, asset: marketId, sub: 1 };
  ({ notes } = await sync(alice));
  const yes = unspentOf(notes, yesClass);
  ok(yes.length === 1 && yes[0].minted && yes[0].amount > 0n, `BUY: alice holds a private YES note of ${yes[0]?.amount} shares`);
  ok((await api.relay(buy.body)).idempotent, 'BUY: re-posting the same body is idempotent (no second transaction)');

  // 6. SELL half of the YES shares.
  const half = yes[0].amount / 2n;
  const sell = await privateAction('SELL half the YES', alice, { action: ACTION.SELL, side: 1, market, marketId, notes: [yes[0]], outAmount: half });
  const sold = sell.events.find((e): e is LeavesEvent => e.name === 'Leaves')!;
  ok(sold.mintedAmount > 0n, `SELL: minted a USDC note of ${sold.mintedAmount} (proceeds − fee)`);

  // 7. The market ends; its creator resolves YES; anyone settles the pool's position.
  const wait = endTs - (await chainNow());
  if (wait > 0) console.log(`..  waiting ${wait + 2} s for the market to end`);
  await waitFor('market end', async () => (await chainNow()) > endTs, (wait + 60) * 1000);
  await send('pm-AMM resolve_market (YES)', [pmIx(await pm.buildResolveMarket(client.ctx, { signer: toCjs(admin.publicKey), market: toCjs(market), side: 'yes' }))]);
  const settleTx = await send('settle', [ix.settle({ market, usdcMint: USDC })]);
  const settled = eventsFromTransaction(settleTx).find((e): e is SettledEvent => e.name === 'Settled');
  ok(settled && settled.winningSide === 1 && settled.amount === yes[0].amount - half, `settle: the pool claimed ${settled?.amount} USDC for its YES position`);

  // 8. REDEEM the remaining YES shares.
  ({ notes } = await sync(alice));
  const left = unspentOf(notes, yesClass);
  ok(left.length === 1 && left[0].amount === yes[0].amount - half, 'REDEEM: the YES change note holds the other half');
  const redeem = await privateAction('REDEEM YES', alice, { action: ACTION.REDEEM, side: 1, market, marketId, notes: [left[0]], outAmount: left[0].amount, slippageBps: 0 });
  const redeemed = redeem.events.find((e): e is LeavesEvent => e.name === 'Leaves')!;

  // 9. WITHDRAW 50 USDC to alice (the notes' origin wallet).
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
  const fees = buy.fee + sell.fee + redeem.fee + wd.fee;
  ok((await treasuryBalance()) - treasury0 === fees, `fees: Treasury USDC received exactly the 4 relay fees (${fees}); the relayer got none on chain`);

  // 10. Negatives through the relayer: nothing may be sent.
  const balance0 = await conn.getBalance(feePayer);
  const relays0 = rows.length;
  const synced = await sync(alice);
  notes = synced.notes;
  const spare = unspentOf(notes, USDC_CLASS).sort((a, b) => (a.amount > b.amount ? -1 : 1))[0];
  const bob = Keypair.generate().publicKey;
  const wq = await api.quote({ action: 'withdraw', amount: 2_000_000n, recipient: alice.kp.publicKey.toBase58() });
  const tree = synced.trees.get(spare.tree);
  const now = BigInt(await chainNow());
  const base = {
    keys: alice.keys, tree, notes: [spare], action: ACTION.WITHDRAW, side: 0, market: null, marketId: null, outAmount: 2_000_000n,
    fee: BigInt(wq.relayer_fee), maxFee: BigInt(cfg.fees.max_fee!), minOutput: 0n, programId: PROGRAM_ID, cluster: CLUSTER, feeRecipient: feeAccount,
    validUntil: BigInt(wq.valid_until_suggested), now,
  };
  const proveRelay = async (plan: ReturnType<typeof planTransact>, args?: TransactArgs) =>
    toRelayRequest(args ?? withProof(plan, (await proveSpend(plan.built.inputs, ARTIFACTS)).proof128), plan.nf1, plan.nf2, null);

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
  // d. Expired valid_until (planned with a clock in the past; planTransact refuses it otherwise).
  const stale = await proveRelay(planTransact({ ...base, recipient: alice.kp.publicKey, validUntil: now - 5n, now: now - 60n }));
  await refused('expired valid_until', api.relay(stale), 400, 'expired');
  // e. valid_until past MAX_VALID_FOR (§12 I-07): a proof cannot be held for later.
  const far = await proveRelay(planTransact({ ...base, recipient: alice.kp.publicKey, validUntil: now + 4_000n, now: now + 1_000n }));
  await refused('valid_until more than 3600 s ahead', api.relay(far), 400, 'valid_until_too_far');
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
  // (The change memo's blinding differs from the one buildSpendInputs draws: the relay is refused before it lands.)
  const built = buildSpendInputs({
    sk: w.keys.sk, origin: w.keys.origin, tree, ...USDC_CLASS, notes: [{ amount: note.amount, blinding: note.blinding, index: note.index }],
    outAmount, revealOrigin: true, extDataHash: extDataHash(ext),
  });
  const proof = await proveSpend(built.inputs, ARTIFACTS);
  const b32 = (x: bigint) => bigIntToBytes(x, 32);
  const args: TransactArgs = {
    proof: proof.proof128, root: b32(built.inputs.root), treeId: tree.id, changeCommitment: b32(built.changeCommitment), outAmount, action: ACTION.WITHDRAW,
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
