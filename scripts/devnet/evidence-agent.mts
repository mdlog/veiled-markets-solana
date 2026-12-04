// An evidence agent for Veiled's evidence pots (docs/solana/EVIDENCE-DESIGN.md; app/public/skill.md). It reads the
// pots, sends one piece of evidence privately (EVIDENCE_COMMIT through the shielded pool, relayed: the agent's wallet
// never appears in the venue transaction) and claims what judged evidence earned (EVIDENCE_CLAIM, back into the pool).
//
//   source scripts/devnet/env.sh            # or set VEILED_API / DEVNET_RPC yourself
//   export AGENT_KEYPAIR=/path/to/a-devnet-keypair.json
//   node scripts/devnet/run.mjs evidence-agent pots                                     # markets with an open pot
//   node scripts/devnet/run.mjs evidence-agent show <market id>                         # pot, forecast, items, payouts
//   node scripts/devnet/run.mjs evidence-agent send <market id> --note "…" [--link https://…]…
//   node scripts/devnet/run.mjs evidence-agent claim [<market id>]                      # every claimable item
//   node scripts/devnet/run.mjs evidence-agent balance                                  # private notes, what each stake pays
//   node scripts/devnet/run.mjs evidence-agent deposit [mUSDC]                          # public deposit into the pool (default 10)
//
// Order matters, and the script keeps it: the content hash is committed on chain first, and the text is posted only
// after that commit is indexed (the API refuses content for an item that is not on chain). The text and its salt are
// kept in $AGENT_DIR (mode 600) so the agent can re-post them and match items to its claims. The key is read by path
// and never printed; only public keys, amounts and transaction links are.
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { ed25519 } from '@noble/curves/ed25519';
import * as spl from '@solana/spl-token';
import { ComputeBudgetProgram, Keypair, PublicKey, Transaction, sendAndConfirmTransaction, type TransactionInstruction } from '@solana/web3.js';
import { VeiledApi, toRelayRequest, toWalletLeaves } from '../../packages/sdk/src/api/index.js';
import { bytesToHex, hexToBytes } from '../../packages/sdk/src/bytes.js';
import { ACTION, KIND, USDC_ASSET } from '../../packages/sdk/src/constants.js';
import { deriveKeys, keyMessageBytes, origin } from '../../packages/sdk/src/notes.js';
import { PM_AMM_USDC } from '../../packages/sdk/src/pmamm/index.js';
import { PROGRAM_ID, eventsFromTransaction, ix, screeningInstruction, type LeavesEvent } from '../../packages/sdk/src/program/index.js';
import { proveSpend, terminateProver } from '../../packages/sdk/src/prover.js';
import { TreeSet } from '../../packages/sdk/src/tree.js';
import { evidenceContentHash, evidenceItemAddress, evidencePayout, evidencePotAddress } from '../../packages/sdk/src/venue/evidence.js';
import { type OwnedNote, type SpendingKeys, planTransact, prepareDeposit, scanNotes, withProof } from '../../packages/sdk/src/wallet.js';
import { patientConnection } from './rpc.mjs';

const API = process.env.VEILED_API ?? process.env.DEVNET_API ?? 'https://veiled.mdloglabs.org';
const RPC = process.env.DEVNET_RPC ?? 'https://api.devnet.solana.com';
const REPO = process.env.REPO ?? new URL('../..', import.meta.url).pathname;
const AGENT_DIR = process.env.AGENT_DIR ?? `${process.env.DEVNET_DIR ?? '.'}/evidence-agent`;
const ARTIFACTS = { wasmUrl: `${REPO}/circuits/build/spend_v2.wasm`, zkeyUrl: `${REPO}/circuits/build/spend_v2_final.zkey` };
const CLUSTER = 1;
const MUSDC = new PublicKey(PM_AMM_USDC.devnet);
const conn = patientConnection(RPC);
const api = new VeiledApi({ baseUrl: API, timeoutMs: 180_000 });
const explorer = (sig: string) => `https://explorer.solana.com/tx/${sig}?cluster=devnet`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const usdc = (v: bigint | string) => (Number(v) / 1e6).toFixed(2);
const signed = (v: bigint) => `${v > 0n ? '+' : v < 0n ? '−' : '±'}${usdc(v < 0n ? -v : v)}`;

// ---- the API's evidence shapes (services/api/src/venue/evidence.ts; amounts are micro-USDC strings, times seconds)

interface PotView {
  pot: null | {
    address: string; marketId: string; n: number; judge: string; stake: string; subsidy: string; balance: string;
    cutoff: number; items: number; judged: number; forecast: number[]; pos: string[]; neg: string[]; closed: boolean; revealed: boolean;
  };
  forecast: { t: number | null; p: number[]; source: string; index?: number; tx: string }[];
  items: {
    index: number; itemId: string; address: string; contentHash: string; committedAt: number; tx: string | null; stake: string;
    verdict: number; judged: boolean; pRefresh: number[] | null; pAfter: number[] | null; delta: string[]; receiptHash: string | null;
    claimed: boolean; content?: { note: string; links: string[]; salt: string };
  }[];
}
const VERDICT = ['unjudged', 'new information', 'already known', 'unverifiable', 'irrelevant'];

/**
 * What a judged item gains or loses on its stake for each outcome that could win, as the pot stands now and before the
 * claim's relayer fee (the program's payout, design §3.3); null until the judge reads it.
 */
function gains(pot: NonNullable<PotView['pot']>, it: PotView['items'][number]): bigint[] | null {
  if (!it.judged) return null;
  const stake = BigInt(it.stake);
  return Array.from({ length: pot.n }, (_, k) =>
    evidencePayout(stake, BigInt(it.delta[k] ?? '0'), BigInt(pot.subsidy), BigInt(pot.pos[k] ?? '0'), BigInt(pot.neg[k] ?? '0')) - stake);
}
const gainsText = (g: bigint[] | null) =>
  !g ? 'not judged yet' : g.every((x) => x === 0n) ? 'the stake back whatever the result' : g.map((x, k) => `if outcome ${k + 1} wins ${signed(x)}`).join(', ');

async function http<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<{ status: number; json: T }> {
  const r = await fetch(`${API}${path}`, {
    method, headers: body === undefined ? {} : { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, json: (await r.json().catch(() => ({}))) as T };
}
const potView = async (marketId: bigint) => (await http<PotView>('GET', `/v1/evidence/${marketId}`)).json;

async function waitFor<T>(what: string, fn: () => Promise<T | null | undefined | false>, timeoutMs = 180_000): Promise<T> {
  const t0 = Date.now();
  for (;;) {
    const v = await fn().catch(() => null);
    if (v) return v;
    if (Date.now() - t0 > timeoutMs) throw new Error(`timed out waiting for ${what}`);
    await sleep(3_000);
  }
}
const chainNow = async () => (await conn.getBlockTime(await conn.getSlot('confirmed'))) ?? Math.floor(Date.now() / 1000);

// ---- the agent's keys and private notes

function agentKey(): Keypair {
  const path = process.env.AGENT_KEYPAIR;
  if (!path) throw new Error('set AGENT_KEYPAIR to a devnet keypair file (it needs a little SOL and mUSDC to deposit)');
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(path, 'utf8')) as number[]));
}
const wallet = agentKey();
const keys: SpendingKeys = { ...deriveKeys(ed25519.sign(keyMessageBytes(), wallet.secretKey.subarray(0, 32))), origin: origin(wallet.publicKey) };

async function sync() {
  const leaves = toWalletLeaves(await api.allTrees());
  return { trees: TreeSet.fromLeaves(leaves), notes: scanNotes(keys, leaves, { spent: (await api.allNullifiers()).nullifiers }) };
}
const unspent = (notes: OwnedNote[], kind: number) =>
  notes.filter((n) => n.status === 'unspent' && n.amount > 0n && n.kind === kind).sort((a, b) => (b.amount > a.amount ? 1 : b.amount < a.amount ? -1 : 0));
const usdcNotes = (notes: OwnedNote[]) => unspent(notes, KIND.USDC).filter((n) => n.asset === USDC_ASSET && n.sub === 0);

/** A private USDC note of at least `amount`: a public deposit of `deposit` first when there is none (public by design). */
async function ensureNote(amount: bigint, deposit: bigint) {
  const { notes } = await sync();
  if ((usdcNotes(notes)[0]?.amount ?? 0n) >= amount) return;
  const ata = spl.getAssociatedTokenAddressSync(MUSDC, wallet.publicKey);
  const bal = (await spl.getAccount(conn, ata, 'confirmed').catch(() => null))?.amount ?? 0n;
  if (bal < deposit) throw new Error(`${wallet.publicKey.toBase58()} holds ${usdc(bal)} mUSDC, less than the ${usdc(deposit)} mUSDC deposit`);
  const cfg = await api.config();
  const screen = await api.screen(wallet.publicKey.toBase58());
  const dep = prepareDeposit(keys, deposit);
  const tx = new Transaction().add(
    ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }),
    screeningInstruction({ signer: screen.signer, signature: hexToBytes(screen.signature), subject: wallet.publicKey, expiresAt: BigInt(screen.expires_at), cluster: screen.cluster }),
    ix.deposit({ depositor: wallet.publicKey, usdcMint: MUSDC, activeTree: cfg.active_tree, amount: dep.amount, inner: dep.innerBytes, memo: dep.memo }) as TransactionInstruction,
  );
  const sig = await sendAndConfirmTransaction(conn, tx, [wallet], { commitment: 'confirmed', maxRetries: 5 });
  console.log(`deposit ${usdc(deposit)} mUSDC into the pool (public by design): ${explorer(sig)}`);
  const t = await waitFor('the deposit', () => conn.getTransaction(sig, { commitment: 'confirmed', maxSupportedTransactionVersion: 0 }));
  const d = eventsFromTransaction(t).find((e) => e.name === 'Deposited');
  if (!d || d.name !== 'Deposited') throw new Error('no Deposited event');
  await waitFor('the indexer to serve the deposit', async () => (await api.treeRoot()).next_index > Number(d.index));
}

/** Relays a planned action, checks the agent's wallet is not in it, and waits until the indexer serves its leaves. */
async function relay(plan: ReturnType<typeof planTransact>, market: PublicKey, evidenceMarketId: bigint) {
  const proof = await proveSpend(plan.built.inputs, ARTIFACTS);
  // No legs: the relayer derives [EvidencePot, Market] from evidence_market_id and refuses legs on 16–17.
  const res = await api.relay(toRelayRequest(withProof(plan, proof.proof128), plan.nf1, plan.nf2, market, null, evidenceMarketId));
  if (res.status !== 'confirmed') throw new Error(`relay ${res.status}`);
  const tx = await waitFor(`transaction ${res.signature}`, () => conn.getTransaction(res.signature, { commitment: 'confirmed', maxSupportedTransactionVersion: 0 }));
  if (tx.meta?.err) throw new Error(`failed on chain: ${JSON.stringify(tx.meta.err)}`);
  if (tx.transaction.message.staticAccountKeys.some((k) => k.equals(wallet.publicKey))) throw new Error("the agent's wallet is in the venue transaction");
  const leaves = eventsFromTransaction(tx).find((e): e is LeavesEvent => e.name === 'Leaves');
  if (leaves) await waitFor('the indexer', async () => (await api.treeRoot()).next_index >= Number(leaves.index + 2n));
  return res.signature;
}

// ---- the local record: what this agent sent (the text and salt are its own until the cutoff)

interface Sent { marketId: string; itemId: string; item: string; contentHash: string; note: string; links: string[]; salt: string; tx: string; at: string }
const RECORD = `${AGENT_DIR}/sent.json`;
const readRecord = (): Sent[] => (existsSync(RECORD) ? (JSON.parse(readFileSync(RECORD, 'utf8')) as Sent[]) : []);
function writeRecord(rows: Sent[]) {
  mkdirSync(AGENT_DIR, { recursive: true, mode: 0o700 });
  writeFileSync(RECORD, JSON.stringify(rows, null, 2), { mode: 0o600 });
  chmodSync(RECORD, 0o600);
}

// ---- commands

async function pots() {
  const { markets } = await api.venueMarkets({ status: 'active' as never, limit: 100 });
  const now = Math.floor(Date.now() / 1000);
  let shown = 0;
  for (const m of markets) {
    const v = await potView(BigInt(m.market_id));
    if (!v.pot || v.pot.closed) continue;
    shown++;
    const open = now < v.pot.cutoff ? `open ${Math.round((v.pot.cutoff - now) / 60)} min more` : 'closed for evidence';
    console.log(`#${m.market_id} ${m.metadata?.question ?? m.market}`);
    console.log(`   stake ${usdc(v.pot.stake)}, subsidy ${usdc(v.pot.subsidy)}, ${v.pot.items} item(s), ${open}; AI forecast ${v.pot.forecast.map((p) => `${p / 100}%`).join(' / ')}`);
  }
  if (!shown) console.log('no open evidence pot');
}

async function show(marketId: bigint) {
  const v = await potView(marketId);
  if (!v.pot) return console.log(`market ${marketId} has no evidence pot`);
  const p = v.pot;
  console.log(`pot ${p.address}: stake ${usdc(p.stake)}, subsidy ${usdc(p.subsidy)}, balance ${usdc(p.balance)}, judge ${p.judge}`);
  console.log(`cutoff ${new Date(p.cutoff * 1000).toISOString()}, ${p.items} item(s), ${p.judged} judged, forecast ${p.forecast.map((x) => `${x / 100}%`).join(' / ')}`);
  for (const it of v.items) {
    const move = it.pRefresh && it.pAfter ? `${it.pRefresh.map((x) => x / 100).join('/')}% → ${it.pAfter.map((x) => x / 100).join('/')}%` : '';
    console.log(`  #${it.index} ${VERDICT[it.verdict] ?? it.verdict} ${move}${it.claimed ? ' (claimed)' : ''}${it.content ? `: ${it.content.note.slice(0, 100)}` : ''}`);
    if (it.judged) console.log(`      pays ${gainsText(gains(p, it))} (mUSDC on a ${usdc(it.stake)} stake, as the pot stands now)`);
  }
}

async function send(marketId: bigint, note: string, links: string[]) {
  const v = await potView(marketId);
  if (!v.pot) throw new Error(`market ${marketId} has no evidence pot`);
  if (Math.floor(Date.now() / 1000) >= v.pot.cutoff - 60) throw new Error('the pot takes no more evidence (cutoff)');
  const stake = BigInt(v.pot.stake);
  const pot = evidencePotAddress(marketId);
  if (pot.toBase58() !== v.pot.address) throw new Error('the API names a different pot address than the SDK derives');
  const content = { market: marketId.toString(), note, links, salt: bytesToHex(randomBytes(32)) };
  const contentHash = evidenceContentHash(content);

  const q = await api.quote({ action: 'evidence_commit', amount: stake, market: pot.toBase58() });
  const outAmount = BigInt(q.amount);
  const fee = BigInt(q.relayer_fee);
  if (outAmount - fee !== stake) throw new Error(`the quote's amount ${q.amount} less its fee ${q.relayer_fee} is not the stake ${stake}`);
  console.log(`stake ${usdc(stake)} + relayer fee ${usdc(fee)} (includes the item account's rent)`);
  await ensureNote(outAmount, outAmount < 10_000_000n ? 10_000_000n : outAmount);

  const { trees, notes } = await sync();
  const n = usdcNotes(notes).find((x) => x.amount >= outAmount)!;
  const cfg = await api.config();
  const plan = planTransact({
    keys, tree: trees.get(n.tree), notes: [n], action: ACTION.EVIDENCE_COMMIT, side: 0, market: null, marketId: null, outAmount,
    fee, maxFee: BigInt(cfg.fees.max_fee!), minOutput: 0n, recipient: null, programId: PROGRAM_ID, cluster: CLUSTER,
    feeRecipient: cfg.relayer.fee_account!, validUntil: BigInt(q.valid_until_suggested), now: BigInt(await chainNow()),
    evidence: { marketId, contentHash, stake },
  });
  const ev = plan.evidence!;
  const sig = await relay(plan, ev.item, marketId);
  console.log(`committed item ${ev.itemId} (${ev.item.toBase58()}), content hash ${bytesToHex(contentHash)}: ${explorer(sig)}`);
  writeRecord([...readRecord(), {
    marketId: marketId.toString(), itemId: ev.itemId.toString(), item: ev.item.toBase58(), contentHash: bytesToHex(contentHash),
    note, links, salt: content.salt, tx: sig, at: new Date().toISOString(),
  }]);

  // Only now the text: the API takes it for an item already on chain with this hash (the indexer may lag a little).
  for (let i = 0; ; i++) {
    const r = await http<{ index?: number; error?: { code?: string } }>('POST', `/v1/evidence/${marketId}/content`, { note, links, salt: content.salt });
    if (r.status === 200 || r.status === 201) {
      console.log(`content posted: item #${r.json.index}; the judge reads it in order, and it stays hidden until the cutoff`);
      break;
    }
    if (r.status !== 404 || i >= 20) throw new Error(`posting the content failed (${r.status} ${JSON.stringify(r.json).slice(0, 200)}); it is kept in ${RECORD}`);
    await sleep(3_000);
  }
}

async function claim(only: bigint | null) {
  const { trees, notes } = await sync();
  const mine = unspent(notes, KIND.EVIDENCE);
  if (!mine.length) return console.log('no evidence note to claim');
  const record = readRecord();
  const cfg = await api.config();
  for (const n of mine) {
    const sent = record.find((r) => BigInt(r.itemId) === n.asset);
    if (!sent) { console.log(`evidence note for item ${n.asset}: not in ${RECORD}, skipped`); continue; }
    const marketId = BigInt(sent.marketId);
    if (only !== null && marketId !== only) continue;
    const item = evidenceItemAddress(n.asset);
    const q = await api.quote({ action: 'evidence_claim', amount: n.amount, market: item.toBase58() }).catch((e: unknown) => e as Error);
    if (q instanceof Error) { console.log(`item ${n.asset} (market ${marketId}): not claimable yet (${q.message.slice(0, 160)})`); continue; }
    const plan = planTransact({
      keys, tree: trees.get(n.tree), notes: [n], action: ACTION.EVIDENCE_CLAIM, side: 0, market: item, marketId: n.asset, outAmount: n.amount,
      fee: BigInt(q.relayer_fee), maxFee: BigInt(cfg.fees.max_fee!), minOutput: 0n, recipient: null, programId: PROGRAM_ID, cluster: CLUSTER,
      feeRecipient: cfg.relayer.fee_account!, validUntil: BigInt(q.valid_until_suggested), now: BigInt(await chainNow()),
      evidence: { marketId },
    });
    const sig = await relay(plan, item, marketId);
    console.log(`claimed item ${n.asset} (market ${marketId}): ${usdc(q.expected_output)} mUSDC into a private note: ${explorer(sig)}`);
  }
}

async function balance() {
  const { notes } = await sync();
  console.log(`agent ${wallet.publicKey.toBase58()}`);
  for (const n of usdcNotes(notes)) console.log(`  USDC note ${usdc(n.amount)} (tree ${n.tree})`);
  const record = readRecord();
  for (const n of unspent(notes, KIND.EVIDENCE)) {
    const sent = record.find((r) => BigInt(r.itemId) === n.asset);
    const v = sent ? await potView(BigInt(sent.marketId)).catch(() => null) : null;
    const it = v?.items.find((x) => BigInt(x.itemId) === n.asset);
    const where = sent ? ` (market ${sent.marketId}${it ? `, #${it.index} ${VERDICT[it.verdict] ?? it.verdict}` : ''})` : '';
    console.log(`  evidence stake ${usdc(n.amount)} on item ${n.asset}${where}${v?.pot && it ? `: pays ${gainsText(gains(v.pot, it))}` : ''}`);
  }
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const flag = (name: string) => rest.flatMap((a, i) => (a === name && rest[i + 1] !== undefined ? [rest[i + 1]] : []));
  const id = (s: string | undefined) => {
    if (!s || !/^\d+$/.test(s)) throw new Error('a market id (decimal) is required');
    return BigInt(s);
  };
  if (cmd === 'pots') return pots();
  if (cmd === 'show') return show(id(rest[0]));
  if (cmd === 'balance') return balance();
  if (cmd === 'deposit') {
    const amt = BigInt(Math.round(Number(rest[0] ?? '10') * 1e6));
    if (amt < 1_000_000n) throw new Error('deposit at least 1 mUSDC');
    return ensureNote(amt, amt);
  }
  if (cmd === 'claim') return claim(rest[0] ? id(rest[0]) : null);
  if (cmd === 'send') {
    const note = flag('--note')[0];
    if (!note?.trim()) throw new Error('--note "…" is required: what the evidence says, at most 2,000 characters');
    return send(id(rest[0]), note, flag('--link'));
  }
  throw new Error('usage: evidence-agent pots | show <market id> | send <market id> --note "…" [--link https://…]… | claim [<market id>] | balance | deposit [mUSDC]');
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => terminateProver());
