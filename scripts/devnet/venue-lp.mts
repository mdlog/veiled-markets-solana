// The demo user's liquidity on finished venue markets (devnet): which resolved or cancelled markets still hold the
// creator's LP, and a private LP_WITHDRAW of it, relayed like every other private action (the user's key and mUSDC
// account never appear in the transaction).
//
//   export DEVNET_API=https://veiledmarkets.xyz && source scripts/devnet/env.sh
//   node scripts/devnet/run.mjs venue-lp status               # finished markets, the user's LP and winning share notes
//   node scripts/devnet/run.mjs venue-lp withdraw <market id> # LP_WITHDRAW every LP note of that market
//
// The key is $DEVNET_KEYS/devnet-demo-user.json, read by path and never printed.
import { readFileSync } from 'node:fs';
import { ed25519 } from '@noble/curves/ed25519';
import * as spl from '@solana/spl-token';
import { Keypair, PublicKey } from '@solana/web3.js';
import { VeiledApi, toRelayRequest, toWalletLeaves } from '../../packages/sdk/src/api/index.js';
import { ACTION, KIND, VENUE_PROGRAM_ID } from '../../packages/sdk/src/constants.js';
import { deriveKeys, keyMessageBytes, origin } from '../../packages/sdk/src/notes.js';
import { PM_AMM_USDC } from '../../packages/sdk/src/pmamm/index.js';
import { PROGRAM_ID, eventsFromTransaction, parseVenueEvents, type LeavesEvent } from '../../packages/sdk/src/program/index.js';
import { proveSpend, terminateProver } from '../../packages/sdk/src/prover.js';
import { TreeSet } from '../../packages/sdk/src/tree.js';
import { type OwnedNote, type SpendingKeys, planTransact, scanNotes, withProof } from '../../packages/sdk/src/wallet.js';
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

interface VenueMarket { market: string; market_id: string; status: string; winner: number | null; total_lp: string; collateral: string; metadata?: { question?: string } }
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
    const lp = unspent(notes, KIND.LP, id, 0).reduce((a, n) => a + n.amount, 0n);
    const shares = unspent(notes, KIND.VENUE_SHARES, id).map((n) => `${n.sub === m.winner ? 'winning' : 'losing'} outcome ${n.sub}: ${n.amount}`);
    console.log(`${m.market_id} ${m.status}${m.winner ? ` (outcome ${m.winner})` : ''} | pool LP ${m.total_lp} | user LP notes ${lp}${shares.length ? ` | shares ${shares.join(', ')}` : ''} | ${(m.metadata?.question ?? '').slice(0, 70)}`);
  }
}

async function withdraw(id: string) {
  const m = await venueMarket(id);
  ok(m.status === 'resolved' || m.status === 'cancelled', `market ${id} is ${m.status}`);
  const market = new PublicKey(m.market);
  const marketId = BigInt(m.market_id);
  for (;;) {
    const { trees, notes } = await sync();
    const note = unspent(notes, KIND.LP, marketId, 0).sort((a, b) => (b.amount > a.amount ? 1 : -1))[0];
    if (!note) {
      console.log(`--  no LP note of market ${id} left in the demo user's wallet`);
      break;
    }
    const cfg = await again('config', () => api.config());
    const q = await again('quote', () => api.quote({ action: 'lp_withdraw', amount: note.amount, market: market.toBase58(), side: 0, slippageBps: 300 }));
    console.log(`..  LP_WITHDRAW ${note.amount} LP units: expected ${usdc(q.expected_output)}, relayer fee ${usdc(q.relayer_fee)}`);
    const plan = planTransact({
      keys, tree: trees.get(note.tree), notes: [note], action: ACTION.LP_WITHDRAW, side: 0, market, marketId,
      outAmount: note.amount, fee: BigInt(q.relayer_fee), maxFee: BigInt(cfg.fees.max_fee!), minOutput: BigInt(q.min_output),
      recipient: null, programId: PROGRAM_ID, cluster: CLUSTER, feeRecipient: cfg.relayer.fee_account!,
      validUntil: BigInt(q.valid_until_suggested), now: BigInt(await chainNow()),
    });
    const proof = await proveSpend(plan.built.inputs, ARTIFACTS);
    const res = await again('relay', () => api.relay(toRelayRequest(withProof(plan, proof.proof128), plan.nf1, plan.nf2, market)));
    ok(res.status === 'confirmed', `LP_WITHDRAW relayed`);
    const tx = await waitFor(`transaction ${res.signature}`, () => conn.getTransaction(res.signature, { commitment: 'confirmed', maxSupportedTransactionVersion: 0 }));
    ok(!tx.meta?.err, 'LP_WITHDRAW succeeded on chain');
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
  const after = await venueMarket(id);
  console.log(`market ${id}: pool LP ${after.total_lp}, collateral ${usdc(after.collateral)}`);
}

const [cmd, id] = process.argv.slice(2);
(cmd === 'status' ? status() : cmd === 'withdraw' && id ? withdraw(id) : Promise.reject(new Error('usage: venue-lp status | withdraw <market id>')))
  .catch((e) => {
    console.error(e instanceof Error ? e.stack ?? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => terminateProver());
