// Devnet smoke test of parlays, as the demo user: price a 2-leg slip on two demo markets, then a private PARLAY_BUY
// (action 14) through veiled → veiled_venue, relayed by the local service. Checks that the user's key and mUSDC account
// appear nowhere in the transaction, that the venue emitted ParlayPlaced for the planned ticket, that the wallet finds
// its kind-5 ticket note (amount = the payout), and that /v1/venue/parlay/tickets/:address serves the ticket ACTIVE.
// A claim needs the legs resolved (15 Dec and 1 Jan): not part of this run.
//
//   source scripts/devnet/env.sh && node scripts/devnet/run.mjs parlay-smoke
//
// Needs the demo markets (venue-demo-markets) approved as legs (venue-admin parlay-leg). Report:
// $DEVNET_DIR/parlay-smoke.json. Keys are read by path, never printed.
import { readFileSync, writeFileSync } from 'node:fs';
import { ed25519 } from '@noble/curves/ed25519';
import * as spl from '@solana/spl-token';
import { Keypair, PublicKey } from '@solana/web3.js';
import { VeiledApi, toRelayRequest, toWalletLeaves } from '../../packages/sdk/src/api/index.js';
import { ACTION, KIND, USDC_ASSET } from '../../packages/sdk/src/constants.js';
import { deriveKeys, keyMessageBytes, origin } from '../../packages/sdk/src/notes.js';
import { PM_AMM_USDC } from '../../packages/sdk/src/pmamm/index.js';
import { VENUE_PROGRAM_ID } from '../../packages/sdk/src/constants.js';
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
const RPC = need('DEVNET_RPC');
const KEYS = need('DEVNET_KEYS');
const DIR = need('DEVNET_DIR');
const API = need('DEVNET_API');
const REPO = need('REPO');
const conn = patientConnection(RPC);
const api = new VeiledApi({ baseUrl: API, timeoutMs: 180_000 });
const MUSDC = new PublicKey(PM_AMM_USDC.devnet);
const ARTIFACTS = { wasmUrl: `${REPO}/circuits/build/spend_v2.wasm`, zkeyUrl: `${REPO}/circuits/build/spend_v2_final.zkey` };
const STAKE = 2_000_000n;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const explorer = (sig: string) => `https://explorer.solana.com/tx/${sig}?cluster=devnet`;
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
      if (i >= 6 || !/^rpc_(rate_limited|unavailable)$/.test(code)) throw e;
      console.log(`${what}: ${code}; retry in 10 s`);
      await sleep(10_000);
    }
  }
}

const user = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(`${KEYS}/devnet-demo-user.json`, 'utf8')) as number[]));
if (user.publicKey.toBase58() !== '7dyU4skZiCFd7UgogT2431wKpVoVpvHwaPwurdTqZ5M4') throw new Error('devnet-demo-user.json is not the expected key');
const userUsdc = spl.getAssociatedTokenAddressSync(MUSDC, user.publicKey);
const keys: SpendingKeys = { ...deriveKeys(ed25519.sign(keyMessageBytes(), user.secretKey.subarray(0, 32))), origin: origin(user.publicKey) };

async function sync() {
  const leaves = toWalletLeaves(await api.allTrees());
  return { trees: TreeSet.fromLeaves(leaves), notes: scanNotes(keys, leaves, { spent: (await api.allNullifiers()).nullifiers }) };
}
const unspent = (notes: OwnedNote[], kind: number, asset: bigint) =>
  notes.filter((n) => n.status === 'unspent' && n.amount > 0n && n.kind === kind && n.asset === asset)
    .sort((a, b) => (b.amount > a.amount ? 1 : b.amount < a.amount ? -1 : 0));

async function main() {
  const demo = JSON.parse(readFileSync(`${DIR}/venue-demo-markets.json`, 'utf8')) as { markets: { key: string; marketId: string; outcomes: string[] }[] };
  const pick = (key: string) => demo.markets.find((m) => m.key === key) ?? (() => { throw new Error(`demo market ${key} is missing`); })();
  const sol = pick('sol-70-dec15');
  const btc = pick('btc-buckets-jan1');
  const legs = [{ marketId: BigInt(sol.marketId), outcome: 1 }, { marketId: BigInt(btc.marketId), outcome: 2 }];
  const label = `${sol.outcomes[0]} on "SOL > $70 on 15 Dec" + "${btc.outcomes[1]}" on BTC 1 Jan`;

  const pool = await again('pool', () => api.parlayPool());
  ok(pool.enabled, `parlay pool ${pool.address} enabled: pool ${Number(pool.pool) / 1e6} mUSDC, exposure ${Number(pool.exposure) / 1e6}`);
  const q = await again('quote', () => api.parlayQuote({ legs, stake: STAKE, slippageBps: 200 }));
  ok(q.ok && q.payout && q.min_payout && q.relayer_fee && q.out_amount,
    `quote ${label}: ${Number(q.combined_odds_bps) / 1e4}×, payout ${Number(q.payout) / 1e6} mUSDC, relayer fee ${Number(q.relayer_fee) / 1e6} (refusal ${q.refusal})`);

  const { trees, notes } = await sync();
  const note = unspent(notes, KIND.USDC, USDC_ASSET).find((n) => n.amount >= BigInt(q.out_amount!));
  ok(note, `a private USDC note ≥ ${Number(q.out_amount) / 1e6} mUSDC`);
  const cfg = await again('config', () => api.config());
  const now = BigInt(Math.floor(Date.now() / 1000));
  const plan = planTransact({
    keys, tree: trees.get(note.tree), notes: [note], action: ACTION.PARLAY_BUY, side: legs.length, market: null, marketId: null,
    outAmount: BigInt(q.out_amount!), fee: BigInt(q.relayer_fee), maxFee: BigInt(cfg.fees.max_fee!), minOutput: BigInt(q.min_payout),
    recipient: null, programId: PROGRAM_ID, cluster: 1, feeRecipient: cfg.relayer.fee_account!, validUntil: now + 600n, now,
    parlay: { legs },
  } as Parameters<typeof planTransact>[0]);
  const ticket = plan.parlay!;
  console.log(`    ticket ${ticket.ticket.toBase58()} (asset ${ticket.assetId})`);
  const t0 = Date.now();
  const proof = await proveSpend(plan.built.inputs, ARTIFACTS);
  const res = await again('relay', () =>
    api.relay(toRelayRequest(withProof(plan, proof.proof128), plan.nf1, plan.nf2, ticket.ticket, ticket.remaining.slice(1))));
  ok(res.status === 'confirmed', `PARLAY_BUY relayed in ${Date.now() - t0} ms: ${explorer(res.signature)}`);

  const tx = await waitFor(`transaction ${res.signature}`, () => conn.getTransaction(res.signature, { commitment: 'confirmed', maxSupportedTransactionVersion: 0 }));
  ok(!tx.meta?.err, 'PARLAY_BUY succeeded on chain');
  const msg = tx.transaction.message;
  const wire = Buffer.from(msg.serialize());
  const loaded = [...(tx.meta?.loadedAddresses?.writable ?? []), ...(tx.meta?.loadedAddresses?.readonly ?? [])];
  const accounts = [...msg.staticAccountKeys, ...loaded];
  const has = (k: PublicKey) => accounts.some((a) => a.equals(k)) || wire.includes(Buffer.from(k.toBytes()));
  ok(!has(user.publicKey) && !has(userUsdc), `relayer-signed (${msg.staticAccountKeys[0]!.toBase58().slice(0, 6)}…); the user's key and mUSDC account appear nowhere in the transaction`);
  const bytes = wire.length + 1 + 64 * tx.transaction.signatures.length;
  const placed = parseVenueEvents(tx.meta?.logMessages ?? [], VENUE_PROGRAM_ID).find((e) => e.name === 'ParlayPlaced');
  ok(placed && placed.name === 'ParlayPlaced' && placed.ticket.equals(ticket.ticket) && placed.payout >= BigInt(q.min_payout!),
    `ParlayPlaced for the planned ticket: stake ${placed && 'stake' in placed ? Number(placed.stake) / 1e6 : '?'} mUSDC, payout ${placed && 'payout' in placed ? Number(placed.payout) / 1e6 : '?'} mUSDC, ${tx.meta?.computeUnitsConsumed} CU, ${bytes} B`);
  const leaves = eventsFromTransaction(tx).find((e): e is LeavesEvent => e.name === 'Leaves');
  ok(leaves, 'Leaves event decoded');
  await waitFor('the indexer', async () => (await api.treeRoot()).next_index >= Number(leaves.index + 2n));

  const after = await sync();
  const ticketNote = unspent(after.notes, KIND.PARLAY, ticket.assetId)[0];
  ok(ticketNote && placed.name === 'ParlayPlaced' && ticketNote.amount === placed.payout, `the wallet finds its kind-5 ticket note: ${Number(ticketNote?.amount ?? 0n) / 1e6} mUSDC = the payout`);
  const served = await waitFor('the ticket route', () => again('ticket', () => api.parlayTicket(ticket.ticket.toBase58())));
  ok(served.status === 'active' && served.legs.length === 2, `/v1/venue/parlay/tickets/${ticket.ticket.toBase58().slice(0, 8)}…: ${served.status}, claim refusal now ${served.claim.refusal}`);

  writeFileSync(`${DIR}/parlay-smoke.json`, JSON.stringify({
    at: new Date().toISOString(), ticket: ticket.ticket.toBase58(), assetId: ticket.assetId.toString(), legs: legs.map((l) => ({ ...l, marketId: l.marketId.toString() })),
    stake: STAKE.toString(), payout: q.payout, signature: res.signature, explorer: explorer(res.signature), cu: tx.meta?.computeUnitsConsumed ?? null, bytes,
  }, null, 2));
  console.log(JSON.stringify({ parlaySmoke: 'passed', report: `${DIR}/parlay-smoke.json` }));
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.stack ?? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => terminateProver());
