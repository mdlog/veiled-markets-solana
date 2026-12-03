// Bonded votes and the cranks after them, on one venue market (devnet): the human side of a resolution next to the AI
// resolver's vote (services/keeper/src/ai-voter.ts). Votes are public by design: each voter signs with its own key.
//
//   source scripts/devnet/env.sh
//   node scripts/devnet/run.mjs venue-vote status <market id>
//   node scripts/devnet/run.mjs venue-vote vote <market id> <outcome 1..n> <voter 1|2|3> [evidence, ≤ 300 bytes]
//   node scripts/devnet/run.mjs venue-vote finalize <market id>       # after the vote window (anyone; the deployer signs)
//   node scripts/devnet/run.mjs venue-vote settle <market id>         # after the dispute window
//   node scripts/devnet/run.mjs venue-vote claim-bond <market id> <voter 1|2|3>
//
// Voter keys are $DEVNET_KEYS/devnet-voter-<n>.json (made by venue-resolution.mts), read by path and never printed.
import { readFileSync } from 'node:fs';
import { ComputeBudgetProgram, Keypair, PublicKey, Transaction, sendAndConfirmTransaction, type TransactionInstruction } from '@solana/web3.js';
import { VeiledApi } from '../../packages/sdk/src/api/index.js';
import { VENUE_PROGRAM_ID } from '../../packages/sdk/src/constants.js';
import { PM_AMM_USDC } from '../../packages/sdk/src/pmamm/index.js';
import { parseVenueEvents } from '../../packages/sdk/src/program/index.js';
import { claimVoterBond, finalizeVotes, settleMarket, voteOutcome } from '../../packages/sdk/src/venue/instructions.js';
import { patientConnection } from './rpc.mjs';

const KEYS = process.env.DEVNET_KEYS ?? '/media/mdlog/mdlog/build-cache/veiled-solana/keys';
const RPC = process.env.DEVNET_RPC ?? 'https://api.devnet.solana.com';
const API = process.env.DEVNET_API ?? 'https://veiled.mdloglabs.org';
const MUSDC = new PublicKey(PM_AMM_USDC.devnet);
const conn = patientConnection(RPC);
const api = new VeiledApi({ baseUrl: API, timeoutMs: 60_000 });
const explorer = (sig: string) => `https://explorer.solana.com/tx/${sig}?cluster=devnet`;
const key = (name: string) => Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(`${KEYS}/${name}.json`, 'utf8')) as number[]));
const iso = (s: number | string | null | undefined) => (s ? new Date(Number(s) * 1000).toISOString() : '-');

async function send(what: string, ixs: TransactionInstruction[], signer: Keypair) {
  const tx = new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: 300_000 }), ...ixs);
  tx.feePayer = signer.publicKey;
  const sig = await sendAndConfirmTransaction(conn, tx, [signer], { commitment: 'confirmed', maxRetries: 5 });
  const t = await conn.getTransaction(sig, { commitment: 'confirmed', maxSupportedTransactionVersion: 0 });
  const events = parseVenueEvents(t?.meta?.logMessages ?? [], VENUE_PROGRAM_ID).map((e) => e.name);
  console.log(`ok  ${what}: ${explorer(sig)}${events.length ? ` [${events.join(', ')}]` : ''}`);
}

async function status(id: string) {
  const m = await api.venueMarket(BigInt(id));
  const v = await api.venueVotes(id);
  console.log(`market ${id}: ${m.metadata?.question ?? m.market} [${m.metadata?.outcomeLabels?.join(' | ') ?? m.n}]`);
  console.log(`status ${m.status}, closes ${iso(m.close_ts)}, winner ${m.winner ?? '-'}, resolution ${JSON.stringify(m.resolution ?? null).slice(0, 300)}`);
  console.log(`voting deadline ${iso(v.resolution?.voting_deadline)}; votes:`);
  for (const x of v.votes ?? []) console.log(`  ${x.voter} → ${x.outcome} bond ${Number(x.bond) / 1e6}${x.evidence ? ` (${x.evidence.slice(0, 120)})` : ''}`);
}

async function main() {
  const [cmd, id, a, b, ...rest] = process.argv.slice(2);
  if (!id || !/^\d+$/.test(id)) throw new Error('a market id (decimal) is required');
  const market = BigInt(id);
  const deployer = () => key('devnet-deployer');
  if (cmd === 'status') return status(id);
  if (cmd === 'vote') {
    const outcome = Number(a);
    if (!/^[123]$/.test(b ?? '')) throw new Error('voter must be 1, 2 or 3');
    const v = key(`devnet-voter-${b}`);
    const evidence = rest.join(" ").trim();
    return send(`voter ${b} votes ${outcome}`, [voteOutcome({ market, voter: v.publicKey, outcome, evidence, usdcMint: MUSDC })], v);
  }
  if (cmd === 'finalize') return send('finalize_votes', [finalizeVotes({ market, caller: deployer().publicKey })], deployer());
  if (cmd === 'settle') return send('settle_market', [settleMarket({ market, caller: deployer().publicKey })], deployer());
  if (cmd === 'claim-bond') {
    if (!/^[123]$/.test(a ?? '')) throw new Error('voter must be 1, 2 or 3');
    const v = key(`devnet-voter-${a}`);
    return send(`voter ${a} claims its bond`, [claimVoterBond({ market, voter: v.publicKey, usdcMint: MUSDC })], v);
  }
  throw new Error('usage: venue-vote status|vote|finalize|settle|claim-bond <market id> …');
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
});
