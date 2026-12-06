// The demo user's venue liquidity (devnet): a private LP_ADD that deepens an open market (a parlay leg's cap is a
// share of its depth), which resolved or cancelled markets still hold the user's LP, and a private LP_WITHDRAW of
// it. Each is relayed like every other private action: the user's key and mUSDC account never appear in it.
//
//   export DEVNET_API=https://veiledmarkets.xyz && source scripts/devnet/env.sh
//   node scripts/devnet/run.mjs venue-lp balance                     # the user's private and public mUSDC
//   node scripts/devnet/run.mjs venue-lp add <market id> <mUSDC>     # LP_ADD to an open market (price unchanged)
//   node scripts/devnet/run.mjs venue-lp status                      # finished markets, the user's LP and winning share notes
//   node scripts/devnet/run.mjs venue-lp withdraw <market id>        # LP_WITHDRAW every LP note of that market
//   node scripts/devnet/run.mjs venue-lp redeem <market id>          # MKT_REDEEM every winning share note of that market
//
// LP notes come in two classes (the note's sub): LP_ADD mints regular LP (sub 0), MKT_CREATE the creator's founder LP
// (sub 1), which also takes the market's creator fee. LP_WITHDRAW names the class as its side; withdraw does both.
//
// add deposits the missing amount first when no single private note is large enough (a deposit is public by design).
//
// The key is $DEVNET_KEYS/devnet-demo-user.json, read by path and never printed.
import { readFileSync } from 'node:fs';
import { ed25519 } from '@noble/curves/ed25519';
import * as spl from '@solana/spl-token';
import { ComputeBudgetProgram, Keypair, PublicKey, Transaction, sendAndConfirmTransaction, type TransactionInstruction } from '@solana/web3.js';
import { VeiledApi, toRelayRequest, toWalletLeaves } from '../../packages/sdk/src/api/index.js';
import { hexToBytes } from '../../packages/sdk/src/bytes.js';
import { ACTION, KIND, LP_CLASS, USDC_ASSET, VENUE_PROGRAM_ID } from '../../packages/sdk/src/constants.js';
import { deriveKeys, keyMessageBytes, origin } from '../../packages/sdk/src/notes.js';
import { PM_AMM_USDC } from '../../packages/sdk/src/pmamm/index.js';
import { PROGRAM_ID, eventsFromTransaction, ix, parseVenueEvents, screeningInstruction, type LeavesEvent } from '../../packages/sdk/src/program/index.js';
import { proveSpend, terminateProver } from '../../packages/sdk/src/prover.js';
import { TreeSet } from '../../packages/sdk/src/tree.js';
import { type OwnedNote, type SpendingKeys, planTransact, prepareDeposit, scanNotes, selectInputs, withProof } from '../../packages/sdk/src/wallet.js';
import { patientConnection } from './rpc.mjs';

const need = (k: string) => {
  const v = process.env[k];
  if (!v) throw new Error(`${k} is not set: source scripts/devnet/env.sh first`);
  return v;
};
const KEYS = need('DEVNET_KEYS');
const REPO = need('REPO');
const conn = patientConnection(need('DEVNET_RPC'));
const api = new VeiledApi({ baseUrl: need('DEVNET_API'), timeoutMs: 180_000 });
const MUSDC = new PublicKey(PM_AMM_USDC.devnet);
const CLUSTER = 1;
const ARTIFACTS = { wasmUrl: `${REPO}/circuits/build/spend_v2.wasm`, zkeyUrl: `${REPO}/circuits/build/spend_v2_final.zkey` };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const explorer = (sig: string) => `https://explorer.solana.com/tx/${sig}?cluster=devnet`;
const chainNow = async () => (await conn.getBlockTime(await conn.getSlot('confirmed'))) ?? Math.floor(Date.now() / 1000);
const usdc = (v: bigint | string | number) => `${(Number(v) / 1e6).toFixed(6)} mUSDC`;

const user = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(`${KEYS}/devnet-demo-user.json`, 'utf8')) as number[]));
if (user.publicKey.toBase58() !== '7dyU4skZiCFd7UgogT2431wKpVoVpvHwaPwurdTqZ5M4') throw new Error('devnet-demo-user.json is not the expected key');
const userUsdc = spl.getAssociatedTokenAddressSync(MUSDC, user.publicKey);
const keys: SpendingKeys = { ...deriveKeys(ed25519.sign(keyMessageBytes(), user.secretKey.subarray(0, 32))), origin: origin(user.publicKey) };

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
async function again<T>(what: string, f: () => Promise<T>): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await f();
    } catch (e) {
      const code = (e as { code?: string }).code ?? '';
      if (i >= 8 || !/^rpc_(rate_limited|unavailable)$/.test(code)) throw e;
      console.log(`${what}: ${code}; retry in 10 s`);
      await sleep(10_000);
    }
  }
}

async function sync() {
  const leaves = toWalletLeaves(await again('trees', () => api.allTrees()));
  const spent = (await again('nullifiers', () => api.allNullifiers())).nullifiers;
  return { trees: TreeSet.fromLeaves(leaves), notes: scanNotes(keys, leaves, { spent }) };
}
const unspent = (notes: OwnedNote[], kind: number, asset: bigint, sub?: number) =>
  notes.filter((n) => n.status === 'unspent' && n.amount > 0n && n.kind === kind && n.asset === asset && (sub === undefined || n.sub === sub));

interface VenueMarket {
  market: string; market_id: string; status: string; winner: number | null; total_lp: string; collateral: string; close_ts?: number | string;
  reserves?: string[]; metadata?: { question?: string };
  /** Detail view only (absent from the list and from an older server). */
  founder_lp?: string; creator_paid?: string; fees?: { creator: string };
}
async function venueMarket(id: string): Promise<VenueMarket> {
  const r = await fetch(`${need('DEVNET_API')}/v1/venue/markets/${id}`);
  if (!r.ok) throw new Error(`market ${id}: HTTP ${r.status}`);
  return (await r.json()) as VenueMarket;
}

async function status() {
  const r = await fetch(`${need('DEVNET_API')}/v1/venue/markets?limit=200`);
  const list = ((await r.json()) as { markets: VenueMarket[] }).markets;
  const finished = list.filter((m) => m.status === 'resolved' || m.status === 'cancelled');
  const { notes } = await sync();
  for (const m of finished) {
    const id = BigInt(m.market_id);
    const sum = (sub: number) => unspent(notes, KIND.LP, id, sub).reduce((a, n) => a + n.amount, 0n);
    const [lp, founder] = [sum(LP_CLASS.REGULAR), sum(LP_CLASS.FOUNDER)];
    const shares = unspent(notes, KIND.VENUE_SHARES, id).map((n) => `${n.sub === m.winner ? 'winning' : 'losing'} outcome ${n.sub}: ${n.amount}`);
    console.log(
      `${m.market_id} ${m.status}${m.winner ? ` (outcome ${m.winner})` : ''} | pool LP ${m.total_lp} | user LP notes ${lp}` +
        `${founder > 0n ? ` + creator LP ${founder}` : ''}${shares.length ? ` | shares ${shares.join(', ')}` : ''} | ${(m.metadata?.question ?? '').slice(0, 70)}`,
    );
  }
}

/** Relays one private spend of `note` (LP_WITHDRAW or MKT_REDEEM) and checks it on chain. */
async function spendNote(p: {
  what: string; note: OwnedNote; trees: TreeSet; action: number; name: 'lp_withdraw' | 'mkt_redeem'; side: number;
  market: PublicKey; marketId: bigint;
}) {
  const cfg = await again('config', () => api.config());
  const q = await again('quote', () => api.quote({ action: p.name, amount: p.note.amount, market: p.market.toBase58(), side: p.side, slippageBps: 300 }));
  console.log(`..  ${p.what}: expected ${usdc(q.expected_output)}, relayer fee ${usdc(q.relayer_fee)}`);
  const plan = planTransact({
    keys, tree: p.trees.get(p.note.tree), notes: [p.note], action: p.action, side: p.side, market: p.market, marketId: p.marketId,
    outAmount: p.note.amount, fee: BigInt(q.relayer_fee), maxFee: BigInt(cfg.fees.max_fee!),
    // A redeem pays the fixed 1 mUSDC a share: the program takes no minimum.
    minOutput: p.action === ACTION.MKT_REDEEM ? 0n : BigInt(q.min_output),
    recipient: null, programId: PROGRAM_ID, cluster: CLUSTER, feeRecipient: cfg.relayer.fee_account!,
    validUntil: BigInt(q.valid_until_suggested), now: BigInt(await chainNow()),
  });
  const proof = await proveSpend(plan.built.inputs, ARTIFACTS);
  const res = await again('relay', () => api.relay(toRelayRequest(withProof(plan, proof.proof128), plan.nf1, plan.nf2, p.market)));
  const label = p.name === 'mkt_redeem' ? 'MKT_REDEEM' : 'LP_WITHDRAW';
  ok(res.status === 'confirmed', `${label} relayed`);
  const tx = await waitFor(`transaction ${res.signature}`, () => conn.getTransaction(res.signature, { commitment: 'confirmed', maxSupportedTransactionVersion: 0 }));
  ok(!tx.meta?.err, `${label} succeeded on chain`);
  const msg = tx.transaction.message;
  const wire = Buffer.from(msg.serialize());
  const loaded = [...(tx.meta?.loadedAddresses?.writable ?? []), ...(tx.meta?.loadedAddresses?.readonly ?? [])];
  const has = (k: PublicKey) => [...msg.staticAccountKeys, ...loaded].some((a) => a.equals(k)) || wire.includes(Buffer.from(k.toBytes()));
  ok(!has(user.publicKey) && !has(userUsdc), "relayer-signed; the user's key and mUSDC account appear nowhere in the transaction");
  const leaves = eventsFromTransaction(tx).find((e): e is LeavesEvent => e.name === 'Leaves');
  ok(leaves, 'Leaves event decoded');
  await waitFor(`indexer at ${leaves.index + 2n} leaves`, async () => (await api.treeRoot()).next_index >= Number(leaves.index + 2n));
  const events = parseVenueEvents(tx.meta?.logMessages ?? [], VENUE_PROGRAM_ID).map((e) => e.name);
  console.log(`ok  ${explorer(res.signature)} [${events.join(', ')}]`);
}
const byAmount = (a: OwnedNote, b: OwnedNote) => (b.amount > a.amount ? 1 : -1);

async function withdraw(id: string) {
  const m = await venueMarket(id);
  ok(m.status === 'resolved' || m.status === 'cancelled', `market ${id} is ${m.status}`);
  const market = new PublicKey(m.market);
  const marketId = BigInt(m.market_id);
  if (m.founder_lp !== undefined) console.log(`..  founder LP ${m.founder_lp}, creator fees ${m.fees?.creator ?? '?'} (paid ${m.creator_paid})`);
  for (;;) {
    const { trees, notes } = await sync();
    // Regular LP first, then the founder LP (side = the note's class).
    const note = [LP_CLASS.REGULAR, LP_CLASS.FOUNDER].map((sub) => unspent(notes, KIND.LP, marketId, sub).sort(byAmount)[0]).find((n) => n);
    if (!note) {
      console.log(`--  no LP note of market ${id} left in the demo user's wallet`);
      break;
    }
    const side = note.sub;
    const what = side === LP_CLASS.FOUNDER ? 'creator (founder) LP units' : 'LP units';
    await spendNote({ what: `LP_WITHDRAW ${note.amount} ${what}`, note, trees, action: ACTION.LP_WITHDRAW, name: 'lp_withdraw', side, market, marketId });
  }
  const after = await venueMarket(id);
  console.log(`market ${id}: pool LP ${after.total_lp}, collateral ${usdc(after.collateral)}`);
}

/** Redeems every winning share note the demo user holds in a resolved market (1 mUSDC a share, into a private note). */
async function redeem(id: string) {
  const m = await venueMarket(id);
  ok(m.status === 'resolved' && m.winner != null, `market ${id} is resolved (winning outcome ${m.winner})`);
  const winner = m.winner!;
  const market = new PublicKey(m.market);
  const marketId = BigInt(m.market_id);
  for (;;) {
    const { trees, notes } = await sync();
    const note = unspent(notes, KIND.VENUE_SHARES, marketId, winner).sort(byAmount)[0];
    if (!note) {
      console.log(`--  no winning share note of market ${id} left in the demo user's wallet`);
      break;
    }
    await spendNote({ what: `MKT_REDEEM ${note.amount} shares of outcome ${winner}`, note, trees, action: ACTION.MKT_REDEEM, name: 'mkt_redeem', side: winner, market, marketId });
  }
  const after = await venueMarket(id);
  console.log(`market ${id}: pool LP ${after.total_lp}, collateral ${usdc(after.collateral)}`);
}

const usdcNotes = (notes: OwnedNote[]) => unspent(notes, KIND.USDC, USDC_ASSET, 0).sort((a, b) => (b.amount > a.amount ? 1 : b.amount < a.amount ? -1 : 0));
const publicUsdc = async () => (await spl.getAccount(conn, userUsdc, 'confirmed').catch(() => null))?.amount ?? 0n;

async function balance() {
  const notes = usdcNotes((await sync()).notes);
  const sum = notes.reduce((a, n) => a + n.amount, 0n);
  console.log(`private mUSDC ${usdc(sum)} in ${notes.length} note(s), largest ${usdc(notes[0]?.amount ?? 0n)}; public mUSDC ${usdc(await publicUsdc())}`);
}

/** A public deposit of `amount` into a private note (screened, signed by the user: the one step that is public). */
async function deposit(amount: bigint) {
  const bal = await publicUsdc();
  if (bal < amount) throw new Error(`the demo user's public mUSDC is ${usdc(bal)}, less than the ${usdc(amount)} deposit`);
  const cfg = await again('config', () => api.config());
  const screen = await again('screen', () => api.screen(user.publicKey.toBase58()));
  const dep = prepareDeposit(keys, amount);
  const tx = new Transaction().add(
    ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }),
    screeningInstruction({ signer: screen.signer, signature: hexToBytes(screen.signature), subject: user.publicKey, expiresAt: BigInt(screen.expires_at), cluster: screen.cluster }),
    ix.deposit({ depositor: user.publicKey, usdcMint: MUSDC, activeTree: cfg.active_tree, amount: dep.amount, inner: dep.innerBytes, memo: dep.memo }) as TransactionInstruction,
  );
  const sig = await sendAndConfirmTransaction(conn, tx, [user], { commitment: 'confirmed', maxRetries: 5 });
  console.log(`ok  deposit ${usdc(amount)} (public by design): ${explorer(sig)}`);
  const t = await waitFor('the deposit', () => conn.getTransaction(sig, { commitment: 'confirmed', maxSupportedTransactionVersion: 0 }));
  const d = eventsFromTransaction(t).find((e) => e.name === 'Deposited');
  if (!d || d.name !== 'Deposited') throw new Error('no Deposited event');
  await waitFor('the indexer to serve the deposit', async () => (await api.treeRoot()).next_index > Number(d.index));
}

async function add(id: string, mUsdc: string) {
  const amount = BigInt(Math.round(Number(mUsdc) * 1e6));
  ok(amount > 0n, `adding ${usdc(amount)}`);
  const m = await venueMarket(id);
  ok(m.status === 'active' && Number(m.close_ts ?? 0) > (await chainNow()) + 60, `market ${id} is open (${m.status})`);
  const market = new PublicKey(m.market);
  const marketId = BigInt(m.market_id);
  const USDC = { kind: KIND.USDC, asset: USDC_ASSET, sub: 0 };
  if (selectInputs((await sync()).notes, USDC, amount).status !== 'ready') await deposit(amount);
  const { trees, notes } = await sync();
  const pick = selectInputs(notes, USDC, amount);
  if (pick.status !== 'ready') throw new Error(`no one or two private notes cover ${usdc(amount)} (${pick.status})`);
  ok(true, `private mUSDC note(s) ${pick.notes.map((n) => usdc(n.amount)).join(' + ')} cover it`);
  const cfg = await again('config', () => api.config());
  const q = await again('quote', () => api.quote({ action: 'lp_add', amount, market: market.toBase58(), side: 0, slippageBps: 300 }));
  console.log(`..  LP_ADD ${usdc(amount)}: expected ${q.expected_output} LP units, relayer fee ${usdc(q.relayer_fee)}`);
  const plan = planTransact({
    keys, tree: trees.get(pick.tree), notes: pick.notes, action: ACTION.LP_ADD, side: 0, market, marketId,
    outAmount: amount, fee: BigInt(q.relayer_fee), maxFee: BigInt(cfg.fees.max_fee!), minOutput: BigInt(q.min_output),
    recipient: null, programId: PROGRAM_ID, cluster: CLUSTER, feeRecipient: cfg.relayer.fee_account!,
    validUntil: BigInt(q.valid_until_suggested), now: BigInt(await chainNow()),
  });
  const proof = await proveSpend(plan.built.inputs, ARTIFACTS);
  const res = await again('relay', () => api.relay(toRelayRequest(withProof(plan, proof.proof128), plan.nf1, plan.nf2, market)));
  ok(res.status === 'confirmed', 'LP_ADD relayed');
  const tx = await waitFor(`transaction ${res.signature}`, () => conn.getTransaction(res.signature, { commitment: 'confirmed', maxSupportedTransactionVersion: 0 }));
  ok(!tx.meta?.err, 'LP_ADD succeeded on chain');
  const msg = tx.transaction.message;
  const wire = Buffer.from(msg.serialize());
  const loaded = [...(tx.meta?.loadedAddresses?.writable ?? []), ...(tx.meta?.loadedAddresses?.readonly ?? [])];
  const has = (k: PublicKey) => [...msg.staticAccountKeys, ...loaded].some((a) => a.equals(k)) || wire.includes(Buffer.from(k.toBytes()));
  ok(!has(user.publicKey) && !has(userUsdc), "relayer-signed; the user's key and mUSDC account appear nowhere in the transaction");
  const leaves = eventsFromTransaction(tx).find((e): e is LeavesEvent => e.name === 'Leaves');
  ok(leaves, 'Leaves event decoded');
  await waitFor(`indexer at ${leaves.index + 2n} leaves`, async () => (await api.treeRoot()).next_index >= Number(leaves.index + 2n));
  const after = await waitFor('the market to show the new depth', async () => {
    const a = await venueMarket(id);
    return a.total_lp !== m.total_lp ? a : null;
  });
  console.log(`ok  ${explorer(res.signature)}: reserves ${m.reserves?.join('/')} -> ${after.reserves?.join('/')}`);
}

const [cmd, id, arg] = process.argv.slice(2);
(cmd === 'status' ? status()
  : cmd === 'balance' ? balance()
  : cmd === 'withdraw' && id ? withdraw(id)
  : cmd === 'redeem' && id ? redeem(id)
  : cmd === 'add' && id && arg ? add(id, arg)
  : Promise.reject(new Error('usage: venue-lp balance | add <market id> <mUSDC> | status | withdraw <market id> | redeem <market id>')))
  .catch((e) => {
    console.error(e instanceof Error ? e.stack ?? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => terminateProver());
