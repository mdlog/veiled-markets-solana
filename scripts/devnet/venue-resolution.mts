// Devnet run of the venue's resolution, end to end, on a fresh market whose answer is a public Pyth price:
//
//   1. private MKT_CREATE (2 outcomes, 20 mUSDC creator liquidity), then a private MKT_BUY of 2 mUSDC on each outcome;
//   2. at the observation time (= close_ts) the script samples the Pyth SOL/USD account on chain and keeps the update
//      published closest to it: that decides Yes or No;
//   3. three bonded votes (public, signed by their voters): two for the true outcome, one deliberately wrong;
//   4. after the vote window, a dispute for the wrong outcome (bond = 3 × the bonded total), then an escalation;
//   5. two of the three committee members vote the true outcome, the vote is counted and the market settles;
//   6. the voters claim their bonds: the two right ones are paid the slashed bonds, the wrong one gets nothing, and a
//      simulated claim by the disputer is refused (LosingDispute); the committee members take back their vote rent;
//   7. private MKT_REDEEM of the winning shares and private LP_WITHDRAW of the creator's liquidity, both relayed:
//      neither transaction may carry the demo user's key or mUSDC account.
//
//   source scripts/devnet/env.sh && node scripts/devnet/run.mjs venue-resolution
//
// The voters and the disputer are new devnet keys (devnet-voter-{1,2,3}, devnet-disputer), made on the first run with
// mode 0600 and funded by the deployer with SOL for rent and fees and mUSDC for the bonds. Keys are read by path and
// never printed. The run takes about 1 h 40 min (trading closes ≥ 1 h after creation, then the 30-min vote window); it
// records every step in $DEVNET_DIR/venue-resolution.json and resumes from there when started again.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { ed25519 } from '@noble/curves/ed25519';
import * as spl from '@solana/spl-token';
import {
  ComputeBudgetProgram, Keypair, PublicKey, SystemProgram, Transaction, sendAndConfirmTransaction, type TransactionInstruction,
} from '@solana/web3.js';
import { VeiledApi, toRelayRequest, toWalletLeaves } from '../../packages/sdk/src/api/index.js';
import type { ActionName } from '../../packages/sdk/src/api/types.js';
import { hexToBytes } from '../../packages/sdk/src/bytes.js';
import { ACTION, KIND, LP_CLASS, USDC_ASSET, VENUE_PROGRAM_ID } from '../../packages/sdk/src/constants.js';
import { deriveKeys, keyMessageBytes, origin } from '../../packages/sdk/src/notes.js';
import { PM_AMM_USDC } from '../../packages/sdk/src/pmamm/index.js';
import { PROGRAM_ID, eventsFromTransaction, ix, parseVenueEvents, screeningInstruction, type LeavesEvent } from '../../packages/sdk/src/program/index.js';
import { proveSpend, terminateProver } from '../../packages/sdk/src/prover.js';
import { TreeSet } from '../../packages/sdk/src/tree.js';
import {
  claimDisputeBond, claimVoterBond, closeCommitteeVote, committeeVoteResolve, disputeResolution, finalizeCommitteeVote,
  initiateEscalation, settleMarket, voteOutcome,
} from '../../packages/sdk/src/venue/instructions.js';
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
const USDC_CLASS = { kind: KIND.USDC, asset: USDC_ASSET, sub: 0 };
const LIQUIDITY = 20_000_000n;
const BUY = 2_000_000n;
const DEPOSIT = 50_000_000n;
const OUT = `${DIR}/venue-resolution.json`;
const PYTH_SOL_USD = new PublicKey('7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE');
const PYTH_OWNER = 'rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ';
const PYTH_FEED_ID = 'ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d';
const YES = 1;
const NO = 2;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const explorer = (sig: string) => `https://explorer.solana.com/tx/${sig}?cluster=devnet`;
const chainNow = async () => (await conn.getBlockTime(await conn.getSlot('confirmed'))) ?? Math.floor(Date.now() / 1000);
const iso = (t: number | bigint) => new Date(Number(t) * 1000).toISOString().replace('.000Z', 'Z');

// ---------------------------------------------------------------- state (resumable)

interface Step { signature?: string; explorer?: string; events?: string[]; note?: string; [k: string]: unknown }
interface State {
  market?: string; marketId?: string; question?: string; threshold?: number; closeTs?: number; resolutionDeadline?: number;
  truth?: number; pyth?: { price: number; conf: number; publishTime: number; slot: number; samples: number };
  steps: Record<string, Step>;
}
const state: State = existsSync(OUT) ? (JSON.parse(readFileSync(OUT, 'utf8')) as State) : { steps: {} };
const save = () => writeFileSync(OUT, JSON.stringify({ ...state, updated: new Date().toISOString() }, null, 2));
function ok(cond: unknown, what: string): asserts cond {
  if (!cond) throw new Error(`check failed: ${what}`);
  console.log(`ok  ${what}`);
}
async function once(name: string, f: () => Promise<Step>): Promise<Step> {
  if (state.steps[name]) {
    console.log(`--  ${name}: done before (${state.steps[name]!.explorer ?? state.steps[name]!.note ?? ''})`);
    return state.steps[name]!;
  }
  const s = await f();
  state.steps[name] = s;
  save();
  return s;
}
async function waitFor<T>(what: string, fn: () => Promise<T | null | undefined | false>, timeoutMs = 120_000, stepMs = 2_000): Promise<T> {
  const t0 = Date.now();
  for (;;) {
    const v = await fn().catch(() => null);
    if (v) return v;
    if (Date.now() - t0 > timeoutMs) throw new Error(`timed out waiting for ${what}`);
    await sleep(stepMs);
  }
}
/** Retries a service call refused before anything was sent because the public RPC rate-limits it. */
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
async function untilChain(ts: number, what: string) {
  for (;;) {
    const now = await chainNow().catch(() => Math.floor(Date.now() / 1000));
    if (now >= ts) return now;
    const left = ts - now;
    console.log(`..  waiting ${left} s for ${what} (${iso(ts)})`);
    await sleep(Math.min(left, 300) * 1000 + 1_000);
  }
}

// ---------------------------------------------------------------- keys

const read = (name: string) => Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(`${KEYS}/${name}.json`, 'utf8')) as number[]));
/** A devnet role key: made on first use (mode 0600), never printed. */
function role(name: string): Keypair {
  const path = `${KEYS}/${name}.json`;
  if (!existsSync(path)) {
    const k = Keypair.generate();
    writeFileSync(path, JSON.stringify(Array.from(k.secretKey)), { mode: 0o600, flag: 'wx' });
    console.log(`new key ${name}: ${k.publicKey.toBase58()}`);
  }
  return read(name);
}
const deployer = read('devnet-deployer');
const user = read('devnet-demo-user');
if (user.publicKey.toBase58() !== '7dyU4skZiCFd7UgogT2431wKpVoVpvHwaPwurdTqZ5M4') throw new Error('devnet-demo-user.json is not the expected key');
const userUsdc = spl.getAssociatedTokenAddressSync(MUSDC, user.publicKey);
const keys: SpendingKeys = { ...deriveKeys(ed25519.sign(keyMessageBytes(), user.secretKey.subarray(0, 32))), origin: origin(user.publicKey) };
const voters = [role('devnet-voter-1'), role('devnet-voter-2'), role('devnet-voter-3')];
const disputer = role('devnet-disputer');
const committee = [read('devnet-committee-1'), read('devnet-committee-2')];

// ---------------------------------------------------------------- public transactions

/** Signs and sends public instructions; retries a dropped send with a fresh blockhash. Returns the signature and venue events. */
async function send(what: string, ixs: TransactionInstruction[], signers: Keypair[]): Promise<Step> {
  for (let i = 0; ; i++) {
    try {
      const tx = new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: 300_000 }), ...ixs);
      tx.feePayer = signers[0]!.publicKey;
      const sig = await sendAndConfirmTransaction(conn, tx, signers, { commitment: 'confirmed', maxRetries: 5 });
      const t = await waitFor(`transaction ${sig}`, () => conn.getTransaction(sig, { commitment: 'confirmed', maxSupportedTransactionVersion: 0 }));
      const events = parseVenueEvents(t.meta?.logMessages ?? [], VENUE_PROGRAM_ID).map((e) => e.name);
      console.log(`ok  ${what}: ${explorer(sig)}${events.length ? ` [${events.join(', ')}]` : ''}`);
      return { signature: sig, explorer: explorer(sig), events };
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      // A program error is final; transport failures and a blockhash an RPC node has not seen yet are retried.
      const transient = /Blockhash not found|block height exceeded|429|Too Many Requests|fetch failed|ECONNRESET|timed out/i.test(msg);
      if (i >= 4 || (!transient && /custom program error|Simulation failed|InstructionError/.test(msg))) throw e;
      console.log(`${what}: ${msg.slice(0, 120)}; retry in 10 s`);
      await sleep(10_000);
    }
  }
}
const ata = (owner: PublicKey) => spl.getAssociatedTokenAddressSync(MUSDC, owner);
async function usdcOf(owner: PublicKey): Promise<bigint> {
  return (await spl.getAccount(conn, ata(owner), 'confirmed').catch(() => null))?.amount ?? 0n;
}

// ---------------------------------------------------------------- the demo user's private side

async function sync() {
  const leaves = toWalletLeaves(await again('trees', () => api.allTrees()));
  const spent = (await again('nullifiers', () => api.allNullifiers())).nullifiers;
  return { trees: TreeSet.fromLeaves(leaves), notes: scanNotes(keys, leaves, { spent }) };
}
const unspentOf = (notes: OwnedNote[], cls: { kind: number; asset: bigint; sub: number }) =>
  notes.filter((n) => n.status === 'unspent' && n.amount > 0n && n.kind === cls.kind && n.asset === cls.asset && n.sub === cls.sub)
    .sort((a, b) => (b.amount > a.amount ? 1 : b.amount < a.amount ? -1 : 0));

async function ensureNote(amount: bigint) {
  const { notes } = await sync();
  if ((unspentOf(notes, USDC_CLASS)[0]?.amount ?? 0n) >= amount) return;
  const bal = await usdcOf(user.publicKey);
  ok(bal >= DEPOSIT, `the demo user holds ${Number(bal) / 1e6} mUSDC for a ${Number(DEPOSIT) / 1e6} mUSDC deposit`);
  const cfg = await again('config', () => api.config());
  const screen = await again('screen', () => api.screen(user.publicKey.toBase58()));
  const dep = prepareDeposit(keys, DEPOSIT);
  const s = await send(`deposit ${Number(DEPOSIT) / 1e6} mUSDC (screened, public by design)`, [
    screeningInstruction({ signer: screen.signer, signature: hexToBytes(screen.signature), subject: user.publicKey, expiresAt: BigInt(screen.expires_at), cluster: screen.cluster }),
    ix.deposit({ depositor: user.publicKey, usdcMint: MUSDC, activeTree: cfg.active_tree, amount: dep.amount, inner: dep.innerBytes, memo: dep.memo }) as TransactionInstruction,
  ], [user]);
  const t = await waitFor('the deposit', () => conn.getTransaction(s.signature!, { commitment: 'confirmed', maxSupportedTransactionVersion: 0 }));
  const d = eventsFromTransaction(t).find((e) => e.name === 'Deposited');
  ok(d && d.name === 'Deposited', 'Deposited event');
  await waitFor('the indexer to serve the deposit', async () => (await api.treeRoot()).next_index > Number(d.index));
}

const NAMES: Record<number, ActionName> = {
  [ACTION.MKT_CREATE]: 'mkt_create', [ACTION.MKT_BUY]: 'mkt_buy', [ACTION.MKT_REDEEM]: 'mkt_redeem', [ACTION.LP_WITHDRAW]: 'lp_withdraw',
};

/** Quote → plan → prove → relay → read back. The transaction must not carry the user's key or mUSDC account. */
async function privately(what: string, p: {
  action: number; side: number; market: PublicKey; marketId: bigint; cls: { kind: number; asset: bigint; sub: number }; outAmount: bigint;
  create?: { metadataHash: Uint8Array; closeTs: bigint; resolutionDeadline: bigint };
}): Promise<Step> {
  const { trees, notes } = await sync();
  const note = unspentOf(notes, p.cls).find((n) => n.amount >= p.outAmount);
  ok(note, `${what}: a note of ${p.cls.kind}:${p.cls.asset}:${p.cls.sub} holding ≥ ${p.outAmount}`);
  const cfg = await again('config', () => api.config());
  const q = await again('quote', () => api.quote({ action: NAMES[p.action]!, amount: p.outAmount, market: p.market.toBase58(), side: p.side, slippageBps: 300 }));
  const plan = planTransact({
    keys, tree: trees.get(note.tree), notes: [note], action: p.action, side: p.side, market: p.market, marketId: p.marketId,
    outAmount: p.outAmount, fee: BigInt(q.relayer_fee), maxFee: BigInt(cfg.fees.max_fee!),
    minOutput: p.create ? 0n : BigInt(q.min_output), recipient: null, programId: PROGRAM_ID, cluster: CLUSTER,
    feeRecipient: cfg.relayer.fee_account!, validUntil: BigInt(q.valid_until_suggested), now: BigInt(await chainNow()),
    ...(p.create ? { create: p.create } : {}),
  });
  const proof = await proveSpend(plan.built.inputs, ARTIFACTS);
  const res = await again('relay', () => api.relay(toRelayRequest(withProof(plan, proof.proof128), plan.nf1, plan.nf2, p.market)));
  ok(res.status === 'confirmed', `${what}: relayed (fee ${Number(q.relayer_fee) / 1e6} mUSDC, expected out ${q.expected_output})`);
  const tx = await waitFor(`transaction ${res.signature}`, () => conn.getTransaction(res.signature, { commitment: 'confirmed', maxSupportedTransactionVersion: 0 }));
  ok(!tx.meta?.err, `${what}: succeeded on chain`);
  const msg = tx.transaction.message;
  const wire = Buffer.from(msg.serialize());
  const loaded = [...(tx.meta?.loadedAddresses?.writable ?? []), ...(tx.meta?.loadedAddresses?.readonly ?? [])];
  const has = (k: PublicKey) => [...msg.staticAccountKeys, ...loaded].some((a) => a.equals(k)) || wire.includes(Buffer.from(k.toBytes()));
  ok(!has(user.publicKey) && !has(userUsdc), `${what}: relayer-signed; the user's key and mUSDC account appear nowhere in the transaction`);
  const leaves = eventsFromTransaction(tx).find((e): e is LeavesEvent => e.name === 'Leaves');
  ok(leaves, `${what}: Leaves event decoded`);
  await waitFor(`indexer at ${leaves.index + 2n} leaves`, async () => (await api.treeRoot()).next_index >= Number(leaves.index + 2n));
  const events = parseVenueEvents(tx.meta?.logMessages ?? [], VENUE_PROGRAM_ID).map((e) => e.name);
  console.log(`    ${explorer(res.signature)} [${events.join(', ')}] ${tx.meta?.computeUnitsConsumed} CU`);
  return { signature: res.signature, explorer: explorer(res.signature), events, cu: tx.meta?.computeUnitsConsumed ?? null };
}

// ---------------------------------------------------------------- Pyth on chain

interface PythSample { price: number; conf: number; publishTime: number; slot: number }
async function readPyth(): Promise<PythSample | null> {
  const res = await conn.getAccountInfoAndContext(PYTH_SOL_USD, 'confirmed');
  const acc = res.value;
  if (!acc || acc.owner.toBase58() !== PYTH_OWNER) return null;
  const d = Buffer.from(acc.data);
  let o = 8 + 32;
  o += d[o] === 0 ? 2 : 1; // VerificationLevel: Partial { num_signatures } | Full
  if (d.subarray(o, o + 32).toString('hex') !== PYTH_FEED_ID) return null;
  o += 32;
  const price = d.readBigInt64LE(o);
  const conf = d.readBigUInt64LE(o + 8);
  const expo = d.readInt32LE(o + 16);
  return { price: Number(price) * 10 ** expo, conf: Number(conf) * 10 ** expo, publishTime: Number(d.readBigInt64LE(o + 20)), slot: res.context.slot };
}

// ---------------------------------------------------------------- the run

async function main() {
  // 0. Keys and funding: SOL for rent and fees, mUSDC for the bonds (a vote bonds max(1 mUSDC, 1 % of the collateral);
  //    the dispute bonds 3 × the three votes).
  await once('fund', async () => {
    const plan: [Keypair, number, bigint][] = [
      [voters[0]!, 0.02, 2_000_000n], [voters[1]!, 0.02, 2_000_000n], [voters[2]!, 0.02, 2_000_000n], [disputer, 0.02, 10_000_000n],
    ];
    const sigs: string[] = [];
    for (const [k, sol, usdc] of plan) {
      const lamports = Math.round(sol * 1e9) - (await conn.getBalance(k.publicKey, 'confirmed'));
      const top = usdc - (await usdcOf(k.publicKey));
      const ixs: TransactionInstruction[] = [];
      if (lamports > 0) ixs.push(SystemProgram.transfer({ fromPubkey: deployer.publicKey, toPubkey: k.publicKey, lamports }));
      ixs.push(spl.createAssociatedTokenAccountIdempotentInstruction(deployer.publicKey, ata(k.publicKey), k.publicKey, MUSDC));
      if (top > 0n) ixs.push(spl.createTransferCheckedInstruction(ata(deployer.publicKey), MUSDC, ata(k.publicKey), deployer.publicKey, top, 6));
      sigs.push((await send(`fund ${k.publicKey.toBase58().slice(0, 6)}…`, ixs, [deployer])).signature!);
    }
    return { note: 'voters and disputer funded by the deployer', signatures: sigs };
  });

  // 1. The market: a price question whose observation time is the close.
  if (!state.market) {
    const now = await chainNow();
    const closeTs = Math.ceil((now + 3_600 + 360) / 300) * 300;
    const px = await waitFor('a Pyth SOL/USD price', readPyth);
    const threshold = Math.round(px.price * 2) / 2;
    const hhmm = iso(closeTs).slice(11, 16);
    const day = new Date(closeTs * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
    const question = `Will the Pyth SOL/USD price published closest to ${hhmm} UTC on ${day} be above $${threshold.toFixed(2)}?`;
    const description = `Resolves Yes if the SOL/USD price in Pyth's on-chain PriceUpdateV2 account ${PYTH_SOL_USD.toBase58()} (devnet), `
      + `published closest to ${iso(closeTs)}, is above $${threshold.toFixed(2)}; otherwise No. Trading closes at that time. `
      + 'Devnet resolution test: bonded votes, a dispute and the committee. Toy collateral (mUSDC).';
    const meta = await again('metadata', () => api.postVenueMetadata({
      question, outcomeLabels: ['Yes', 'No'], description, category: 3, resolutionSource: 'https://pyth.network/price-feeds/crypto-sol-usd',
    }));
    Object.assign(state, {
      market: meta.market_pda, marketId: meta.market_id, question, threshold, closeTs, resolutionDeadline: closeTs + 2 * 86_400,
      metadataHash: meta.hash,
    });
    save();
    console.log(`market ${state.marketId} ${state.market}: ${question}`);
  }
  const market = new PublicKey(state.market!);
  const marketId = BigInt(state.marketId!);
  await once('create', async () => {
    await ensureNote(LIQUIDITY + 2n * BUY + 2_000_000n);
    return privately('MKT_CREATE 2 outcomes, 20 mUSDC creator liquidity', {
      action: ACTION.MKT_CREATE, side: 2, market, marketId, cls: USDC_CLASS, outAmount: LIQUIDITY,
      create: {
        metadataHash: hexToBytes((state as unknown as { metadataHash: string }).metadataHash),
        closeTs: BigInt(state.closeTs!), resolutionDeadline: BigInt(state.resolutionDeadline!),
      },
    });
  });
  await waitFor('the market in /v1/venue/markets/:id', () => api.venueMarket(marketId), 120_000);
  await once('buy-yes', () => privately('MKT_BUY Yes 2 mUSDC', { action: ACTION.MKT_BUY, side: YES, market, marketId, cls: USDC_CLASS, outAmount: BUY }));
  await once('buy-no', () => privately('MKT_BUY No 2 mUSDC', { action: ACTION.MKT_BUY, side: NO, market, marketId, cls: USDC_CLASS, outAmount: BUY }));

  // 2. The answer: sample Pyth on chain around the close and keep the update published closest to it.
  if (state.truth === undefined) {
    const close = state.closeTs!;
    await untilChain(close - 90, 'the Pyth sampling window');
    const seen = new Map<number, PythSample>();
    while (Date.now() / 1000 < close + 90 || ![...seen.keys()].some((t) => t >= close)) {
      const s = await readPyth().catch(() => null);
      if (s && !seen.has(s.publishTime)) seen.set(s.publishTime, s);
      await sleep(3_000);
      if (Date.now() / 1000 > close + 900) break;
    }
    const best = [...seen.values()].sort((a, b) => Math.abs(a.publishTime - close) - Math.abs(b.publishTime - close))[0];
    ok(best, `${seen.size} Pyth updates sampled around ${iso(close)}`);
    state.pyth = { ...best, samples: seen.size };
    state.truth = best.price > state.threshold! ? YES : NO;
    save();
    console.log(`ok  Pyth SOL/USD published ${iso(best.publishTime)} (${best.publishTime - close} s from the close): $${best.price.toFixed(4)} ± ${best.conf.toFixed(4)} → ${state.truth === YES ? 'Yes' : 'No'} (threshold $${state.threshold})`);
  }
  const truth = state.truth!;
  const wrong = truth === YES ? NO : YES;
  const evidence = `Pyth SOL/USD ${PYTH_SOL_USD.toBase58()} published ${iso(state.pyth!.publishTime)}: $${state.pyth!.price.toFixed(4)} vs $${state.threshold!.toFixed(2)}`;

  // 3. Three bonded votes, from the close on: the window opens at the first one.
  await untilChain(state.closeTs! + 5, 'trading to close');
  for (const [i, v] of voters.entries()) {
    const outcome = i < 2 ? truth : wrong;
    await once(`vote-${i + 1}`, () => send(`vote ${i + 1}: ${outcome === YES ? 'Yes' : 'No'}${i < 2 ? '' : ' (deliberately wrong)'}`, [
      voteOutcome({ market, voter: v.publicKey, outcome, evidence: i < 2 ? evidence : 'Devnet resolution test: a deliberately wrong vote, to show a losing bond is slashed.', usdcMint: MUSDC }),
    ], [v]));
  }

  // 4. The dispute, after the vote window (the dispute counts the vote first), then the escalation.
  const votes = await again('votes', () => api.venueVotes(marketId.toString()));
  const vd = Number(votes.resolution?.voting_deadline ?? 0);
  ok(vd > 0, `voting deadline ${iso(vd)}; required dispute bond ${Number(votes.required_dispute_bond) / 1e6} mUSDC`);
  await untilChain(vd + 5, 'the vote window to end');
  await once('dispute', () => send(`dispute for ${wrong === YES ? 'Yes' : 'No'} (wrong, bonded)`, [
    disputeResolution({ market, disputer: disputer.publicKey, outcome: wrong, usdcMint: MUSDC }),
  ], [disputer]));
  await once('escalate', () => send('initiate_escalation (anyone)', [initiateEscalation({ market, caller: deployer.publicKey })], [deployer]));

  // 5. The committee: two of three vote the true outcome; the count, then the settle.
  for (const [i, m] of committee.entries()) {
    await once(`committee-${i + 1}`, () => send(`committee member ${i + 1}: ${truth === YES ? 'Yes' : 'No'}`, [
      committeeVoteResolve({ market, member: m.publicKey, outcome: truth }),
    ], [m]));
  }
  await once('committee-finalize', () => send('finalize_committee_vote (2 of 3)', [
    finalizeCommitteeVote({ market, caller: deployer.publicKey, members: committee.map((m) => m.publicKey) }),
  ], [deployer]));
  await once('settle', () => send('settle_market', [settleMarket({ market, caller: deployer.publicKey })], [deployer]));
  const settled = await waitFor('the resolved market in the API', async () => {
    const m = await api.venueMarket(marketId);
    return m.resolution?.status === 'resolved' ? m : null;
  }, 180_000, 5_000);
  ok(settled.resolution?.status === 'resolved', `market resolved (${JSON.stringify({ winner: settled.winner, by: settled.resolution?.resolved_by })})`);

  // 6. Bond claims.
  for (const [i, v] of voters.entries()) {
    await once(`claim-${i + 1}`, async () => {
      const before = await usdcOf(v.publicKey);
      const s = await send(`voter ${i + 1} claims its bond`, [claimVoterBond({ market, voter: v.publicKey, usdcMint: MUSDC })], [v]);
      const paid = (await usdcOf(v.publicKey)) - before;
      console.log(`    voter ${i + 1} was paid ${Number(paid) / 1e6} mUSDC`);
      return { ...s, paid: paid.toString() };
    });
  }
  await once('dispute-claim-refused', async () => {
    const tx = new Transaction().add(claimDisputeBond({ market, disputer: disputer.publicKey, usdcMint: MUSDC }));
    tx.feePayer = disputer.publicKey;
    tx.recentBlockhash = (await conn.getLatestBlockhash('confirmed')).blockhash;
    tx.sign(disputer);
    const sim = await conn.simulateTransaction(tx);
    const refused = sim.value.err !== null && (sim.value.logs ?? []).some((l) => /LosingDispute/.test(l));
    ok(refused, `the losing disputer's claim is refused (simulated, not sent): ${(sim.value.logs ?? []).find((l) => /Error/.test(l)) ?? JSON.stringify(sim.value.err)}`);
    return { note: 'simulated: LosingDispute' };
  });
  for (const [i, m] of committee.entries()) {
    await once(`committee-close-${i + 1}`, () => send(`committee member ${i + 1} closes its vote (rent back)`, [closeCommitteeVote({ market, member: m.publicKey })], [m]));
  }

  // 7. The demo user's private side: redeem the winning shares, withdraw the creator's liquidity.
  await once('redeem', async () => {
    const { notes } = await sync();
    const shares = unspentOf(notes, { kind: KIND.VENUE_SHARES, asset: marketId, sub: truth })[0];
    ok(shares, `a winning share note (${shares?.amount} shares of ${truth === YES ? 'Yes' : 'No'})`);
    return privately(`MKT_REDEEM ${shares.amount} winning shares`, {
      action: ACTION.MKT_REDEEM, side: truth, market, marketId, cls: { kind: KIND.VENUE_SHARES, asset: marketId, sub: truth }, outAmount: shares.amount,
    });
  });
  await once('lp-withdraw', async () => {
    const { notes } = await sync();
    // The creator's LP is a founder note (sub 1: it also takes the creator fee); a market created before the founder
    // tranche minted it as sub 0. The side is the note's class.
    const of = (sub: number) => unspentOf(notes, { kind: KIND.LP, asset: marketId, sub })[0];
    const lp = of(LP_CLASS.FOUNDER) ?? of(LP_CLASS.REGULAR);
    ok(lp, `the creator's LP note (${lp?.amount} units, class ${lp?.sub})`);
    return privately(`LP_WITHDRAW ${lp.amount} LP units`, {
      action: ACTION.LP_WITHDRAW, side: lp.sub, market, marketId, cls: { kind: KIND.LP, asset: marketId, sub: lp.sub }, outAmount: lp.amount,
    });
  });

  console.log('\nstep | explorer | events');
  for (const [k, s] of Object.entries(state.steps)) console.log(`${k} | ${s.explorer ?? s.note ?? ''} | ${(s.events ?? []).join(', ')}`);
  console.log(JSON.stringify({ venueResolution: 'passed', report: OUT }));
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.stack ?? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => terminateProver());
