// Creates the devnet demo markets on the venue, privately, as the demo user: post the metadata, then a private
// MKT_CREATE through veiled → veiled_venue, relayed by the local service (the user's key and mUSDC account never
// appear in the venue transactions). Every question resolves from a public Pyth price at a stated UTC time, and every
// market stays open past the hackathon's judging, so visitors and parlays have live legs.
//
//   source scripts/devnet/env.sh
//   node scripts/devnet/run.mjs venue-demo-markets --dry   # print the plan
//   node scripts/devnet/run.mjs venue-demo-markets         # create the ones not created yet
//   node scripts/devnet/run.mjs venue-demo-markets --short # one SOL market closing ~75 min from now, for a full
//                                                          # evidence + vote + claim cycle before the event deadline
//
// Created markets are recorded in $DEVNET_DIR/venue-demo-markets.json and skipped on a rerun. A deposit runs first
// only when the private USDC balance is too small (that step is public by design). Keys are read by path, never printed.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { ed25519 } from '@noble/curves/ed25519';
import * as spl from '@solana/spl-token';
import { ComputeBudgetProgram, Keypair, PublicKey, Transaction, sendAndConfirmTransaction, type TransactionInstruction } from '@solana/web3.js';
import { VeiledApi, toRelayRequest, toWalletLeaves } from '../../packages/sdk/src/api/index.js';
import { hexToBytes } from '../../packages/sdk/src/bytes.js';
import { ACTION, KIND, USDC_ASSET } from '../../packages/sdk/src/constants.js';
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
const DRY = process.argv.includes('--dry');
const SHORT = process.argv.includes('--short');
const conn = patientConnection(RPC);
const api = new VeiledApi({ baseUrl: API, timeoutMs: 180_000 });
const MUSDC = new PublicKey(PM_AMM_USDC.devnet);
const CLUSTER = 1;
const ARTIFACTS = { wasmUrl: `${REPO}/circuits/build/spend_v2.wasm`, zkeyUrl: `${REPO}/circuits/build/spend_v2_final.zkey` };
const USDC_CLASS = { kind: KIND.USDC, asset: USDC_ASSET, sub: 0 };
const LIQUIDITY = 50_000_000n; // per market: deep enough for 25 % parlay leg caps
const DEPOSIT = 250_000_000n;
const OUT = `${DIR}/venue-demo-markets.json`;
const utc = (iso: string) => BigInt(Date.parse(iso) / 1000);
const DAY = 86_400n;
const PYTH = {
  sol: 'https://pyth.network/price-feeds/crypto-sol-usd',
  btc: 'https://pyth.network/price-feeds/crypto-btc-usd',
  eth: 'https://pyth.network/price-feeds/crypto-eth-usd',
};

interface Spec {
  key: string;
  question: string;
  outcomeLabels: string[];
  description: string;
  resolutionSource: string;
  closeTs: bigint;
  resolutionDeadline: bigint;
}
const SPECS: Spec[] = [
  {
    key: 'sol-70-dec15',
    question: 'Will SOL/USD be above $70 at 00:00 UTC on 15 Dec 2026?',
    outcomeLabels: ['Yes', 'No'],
    description: 'Resolves Yes if the Pyth SOL/USD price published closest to 00:00 UTC on 15 December 2026 is above $70.00, else No. Trading closes at 23:00 UTC on 14 December. Devnet demo market with toy collateral (mUSDC).',
    resolutionSource: PYTH.sol,
    closeTs: utc('2026-12-14T23:00:00Z'),
    resolutionDeadline: utc('2026-12-14T23:00:00Z') + 7n * DAY,
  },
  {
    key: 'sol-80-dec31',
    question: 'Will SOL/USD be above $80 at 00:00 UTC on 31 Dec 2026?',
    outcomeLabels: ['Yes', 'No'],
    description: 'Resolves Yes if the Pyth SOL/USD price published closest to 00:00 UTC on 31 December 2026 is above $80.00, else No. Trading closes at 23:00 UTC on 30 December. Devnet demo market with toy collateral (mUSDC).',
    resolutionSource: PYTH.sol,
    closeTs: utc('2026-12-30T23:00:00Z'),
    resolutionDeadline: utc('2026-12-30T23:00:00Z') + 7n * DAY,
  },
  {
    key: 'btc-buckets-jan1',
    question: 'Where will BTC/USD be at 00:00 UTC on 1 Jan 2027?',
    outcomeLabels: [], // set from the live price in main(): three buckets around it
    description: '',
    resolutionSource: PYTH.btc,
    closeTs: utc('2026-12-31T23:00:00Z'),
    resolutionDeadline: utc('2026-12-31T23:00:00Z') + 7n * DAY,
  },
  {
    key: 'best-december',
    question: 'Which of SOL, BTC and ETH gains the most in December 2026?',
    outcomeLabels: ['SOL', 'BTC', 'ETH', 'None: all three fall'],
    description: 'Compares each Pyth USD price published closest to 00:00 UTC on 1 December 2026 with the one closest to 00:00 UTC on 31 December 2026. Resolves to the asset with the largest percentage gain, or to "None: all three fall" if none of the three gained. Trading closes at 23:00 UTC on 30 December. Devnet demo market with toy collateral (mUSDC).',
    resolutionSource: `${PYTH.sol} · ${PYTH.btc} · ${PYTH.eth}`,
    closeTs: utc('2026-12-30T23:00:00Z'),
    resolutionDeadline: utc('2026-12-30T23:00:00Z') + 7n * DAY,
  },
];

/** The latest BTC/USD price from its Pyth PriceUpdateV2 account (the turbo feed's), in whole dollars. */
async function btcUsd(): Promise<number> {
  return pythUsd('4cSM2e6rvbGQUFiJbqytoVMi5GgghSMr8LwVrT9VPSPo', 'BTC/USD');
}

/** The latest price of a Pyth PriceUpdateV2 account. */
async function pythUsd(account: string, name: string): Promise<number> {
  const info = await conn.getAccountInfo(new PublicKey(account), 'confirmed');
  if (!info) throw new Error(`the ${name} Pyth account is missing`);
  const d = info.data;
  let off = 8 + 32;
  off += d[off] === 0 ? 2 : 1; // VerificationLevel: Partial { num_signatures } or Full
  off += 32; // feed id
  const price = d.readBigInt64LE(off);
  const expo = d.readInt32LE(off + 16);
  const publish = Number(d.readBigInt64LE(off + 20));
  const age = Math.floor(Date.now() / 1000) - publish;
  if (age > 3_600) throw new Error(`the ${name} price is ${age} s old`);
  return Number(price) * 10 ** expo;
}

/**
 * A short SOL market for a full cycle on devnet: trading closes ~75 min from now (the venue needs ≥ 1 h), the price is
 * read 10 min after the close from Coinbase's 1-minute candles (a source the AI resolver can read), and votes run until
 * 4 h after that (the vote and dispute windows need ≥ 90 min). The line is today's price rounded to the dollar, so the
 * question is open.
 */
async function shortSpec(): Promise<Spec> {
  const sol = await pythUsd('7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE', 'SOL/USD');
  const line = Math.round(sol);
  const close = BigInt(Math.ceil((Date.now() / 1000 + 75 * 60) / 300) * 300);
  const at = close + 600n;
  const when = new Date(Number(at) * 1000);
  const hhmm = when.toISOString().slice(11, 16);
  const day = `${when.getUTCDate()} ${when.toLocaleString('en-US', { month: 'long', timeZone: 'UTC' })} ${when.getUTCFullYear()}`;
  const closeAt = new Date(Number(close) * 1000).toISOString().slice(11, 16);
  return {
    key: `sol-short-${when.toISOString().slice(0, 16).replace(/[-:T]/g, '')}`,
    question: `Will SOL be above $${line} at ${hhmm} UTC on ${day}?`,
    outcomeLabels: ['Yes', 'No'],
    description: `Resolves Yes if the open of the Coinbase SOL-USD 1-minute candle starting at ${hhmm} UTC on ${day} is above $${line}.00, else No. Trading closes at ${closeAt} UTC. Devnet demo market with toy collateral (mUSDC), made to show a full evidence, vote and claim cycle.`,
    resolutionSource: `https://api.exchange.coinbase.com/products/SOL-USD/candles?granularity=60&start=${at}&end=${at + 600n}`,
    closeTs: close,
    resolutionDeadline: at + 4n * 3_600n,
  };
}

/** Three buckets around the live price, at round $5,000 marks: the middle one is $10,000 wide and centred near today's price. */
function btcBuckets(spec: Spec, price: number): Spec {
  const step = 5_000;
  const lo = Math.round(price / step) * step - step;
  const hi = lo + 2 * step;
  const usd = (n: number) => `$${n.toLocaleString('en-US')}`;
  return {
    ...spec,
    outcomeLabels: [`Below ${usd(lo)}`, `${usd(lo)} to ${usd(hi)}`, `Above ${usd(hi)}`],
    description: `Resolves on the Pyth BTC/USD price published closest to 00:00 UTC on 1 January 2027: below ${usd(lo)}, from ${usd(lo)} up to ${usd(hi)}, or above ${usd(hi)}. Trading closes at 23:00 UTC on 31 December. Devnet demo market with toy collateral (mUSDC).`,
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Retries a call the service refused before sending anything because the public RPC rate-limits it (503/429). */
async function again<T>(what: string, f: () => Promise<T>): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await f();
    } catch (e) {
      const code = (e as { code?: string }).code ?? '';
      if (i >= 6 || !/^rpc_(rate_limited|unavailable)$/.test(code)) throw e;
      const wait = Math.max(10, (e as { retryAfter?: number }).retryAfter ?? 0) * 1000;
      console.log(`${what}: ${code}; retry in ${wait / 1000} s`);
      await sleep(wait);
    }
  }
}
const explorer = (sig: string) => `https://explorer.solana.com/tx/${sig}?cluster=devnet`;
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

async function sync() {
  const leaves = toWalletLeaves(await api.allTrees());
  return { trees: TreeSet.fromLeaves(leaves), notes: scanNotes(keys, leaves, { spent: (await api.allNullifiers()).nullifiers }) };
}
const usdcNotes = (notes: OwnedNote[]) =>
  notes.filter((n) => n.status === 'unspent' && n.amount > 0n && n.kind === USDC_CLASS.kind && n.asset === USDC_CLASS.asset && n.sub === USDC_CLASS.sub)
    .sort((a, b) => (b.amount > a.amount ? 1 : b.amount < a.amount ? -1 : 0));

async function ensureNote(amount: bigint) {
  const { notes } = await sync();
  if ((usdcNotes(notes)[0]?.amount ?? 0n) >= amount) return;
  const bal = (await spl.getAccount(conn, userUsdc, 'confirmed').catch(() => null))?.amount ?? 0n;
  if (bal < DEPOSIT) throw new Error(`the demo user holds ${Number(bal) / 1e6} mUSDC, less than the ${Number(DEPOSIT) / 1e6} mUSDC deposit`);
  const cfg = await api.config();
  const screen = await api.screen(user.publicKey.toBase58());
  const dep = prepareDeposit(keys, DEPOSIT);
  const tx = new Transaction().add(
    ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }),
    screeningInstruction({ signer: screen.signer, signature: hexToBytes(screen.signature), subject: user.publicKey, expiresAt: BigInt(screen.expires_at), cluster: screen.cluster }),
    ix.deposit({ depositor: user.publicKey, usdcMint: MUSDC, activeTree: cfg.active_tree, amount: dep.amount, inner: dep.innerBytes, memo: dep.memo }) as TransactionInstruction,
  );
  const sig = await sendAndConfirmTransaction(conn, tx, [user], { commitment: 'confirmed', maxRetries: 5 });
  console.log(`deposit ${Number(DEPOSIT) / 1e6} mUSDC (public by design): ${explorer(sig)}`);
  const t = await waitFor('the deposit', () => conn.getTransaction(sig, { commitment: 'confirmed', maxSupportedTransactionVersion: 0 }));
  const d = eventsFromTransaction(t).find((e) => e.name === 'Deposited');
  if (!d || d.name !== 'Deposited') throw new Error('no Deposited event');
  await waitFor('the indexer to serve the deposit', async () => (await api.treeRoot()).next_index > Number(d.index));
}

async function create(spec: Spec) {
  const meta = await again('metadata', () => api.postVenueMetadata({
    question: spec.question, outcomeLabels: spec.outcomeLabels, description: spec.description, category: 3, resolutionSource: spec.resolutionSource,
  }));
  const market = new PublicKey(meta.market_pda);
  const marketId = BigInt(meta.market_id);
  await ensureNote(LIQUIDITY);
  const { trees, notes } = await sync();
  const note = usdcNotes(notes).find((n) => n.amount >= LIQUIDITY)!;
  const cfg = await again('config', () => api.config());
  const n = spec.outcomeLabels.length;
  const q = await again('quote', () => api.quote({ action: 'mkt_create', amount: LIQUIDITY, market: market.toBase58(), side: n, slippageBps: 300 }));
  const plan = planTransact({
    keys, tree: trees.get(note.tree), notes: [note], action: ACTION.MKT_CREATE, side: n, market, marketId, outAmount: LIQUIDITY,
    fee: BigInt(q.relayer_fee), maxFee: BigInt(cfg.fees.max_fee!), minOutput: 0n, recipient: null, programId: PROGRAM_ID, cluster: CLUSTER,
    feeRecipient: cfg.relayer.fee_account!, validUntil: BigInt(q.valid_until_suggested), now: BigInt(await chainNow()),
    create: { metadataHash: hexToBytes(meta.hash), closeTs: spec.closeTs, resolutionDeadline: spec.resolutionDeadline },
  });
  const proof = await proveSpend(plan.built.inputs, ARTIFACTS);
  const res = await again('relay', () => api.relay(toRelayRequest(withProof(plan, proof.proof128), plan.nf1, plan.nf2, market)));
  if (res.status !== 'confirmed') throw new Error(`${spec.key}: relay ${res.status}`);
  const tx = await waitFor(`transaction ${res.signature}`, () => conn.getTransaction(res.signature, { commitment: 'confirmed', maxSupportedTransactionVersion: 0 }));
  if (tx.meta?.err) throw new Error(`${spec.key} failed on chain: ${JSON.stringify(tx.meta.err)}`);
  const signers = tx.transaction.message.staticAccountKeys;
  if (signers.some((k) => k.equals(user.publicKey) || k.equals(userUsdc))) throw new Error(`${spec.key}: the user's key or mUSDC account is in the transaction`);
  const leaves = eventsFromTransaction(tx).find((e): e is LeavesEvent => e.name === 'Leaves');
  if (leaves) await waitFor('the indexer', async () => (await api.treeRoot()).next_index >= Number(leaves.index + 2n));
  console.log(`${spec.key}: market ${marketId} ${market.toBase58()}, ${n} outcomes, ${Number(LIQUIDITY) / 1e6} mUSDC: ${explorer(res.signature)}`);
  return { key: spec.key, question: spec.question, outcomes: spec.outcomeLabels, market: market.toBase58(), marketId: marketId.toString(), signature: res.signature };
}

async function main() {
  const done: { key: string }[] = existsSync(OUT) ? (JSON.parse(readFileSync(OUT, 'utf8')) as { markets: { key: string }[] }).markets : [];
  const btc = await btcUsd();
  const specs = SHORT
    ? [await shortSpec()]
    : SPECS.map((s) => (s.key === 'btc-buckets-jan1' ? btcBuckets(s, btc) : s)).filter((s) => !done.some((d) => d.key === s.key));
  console.log(`BTC/USD now ${btc.toFixed(0)}; ${specs.length} market(s) to create`);
  for (const s of specs) console.log(`- ${s.key}: ${s.question} [${s.outcomeLabels.join(' | ')}] closes ${new Date(Number(s.closeTs) * 1000).toISOString()}`);
  if (DRY) return;
  const created = [...done];
  for (const s of specs) {
    created.push(await create(s));
    writeFileSync(OUT, JSON.stringify({ at: new Date().toISOString(), markets: created }, null, 2));
  }
  console.log(JSON.stringify({ venueDemoMarkets: 'done', report: OUT }));
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.stack ?? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => terminateProver());
