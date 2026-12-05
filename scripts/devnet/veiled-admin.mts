// Devnet admin chores on the `veiled` pool program's Config, signed by the admin (devnet-deployer). Fee bounds are
// timelocked (§12 F-04): propose, wait CONFIG_TIMELOCK (devnet 600 s, mainnet 72 h), then apply.
//
//   source scripts/devnet/env.sh
//   node scripts/devnet/run.mjs veiled-admin status                    # fees, pending change (read-only)
//   node scripts/devnet/run.mjs veiled-admin propose-fees 0.01 1        # min_fee 0.01, max_fee 1 mUSDC
//   node scripts/devnet/run.mjs veiled-admin propose-fees 0.01 1 --dry-run   # prints the instruction, reads no key
//   node scripts/devnet/run.mjs veiled-admin apply                     # once the timelock has passed
//   node scripts/devnet/run.mjs veiled-admin cancel                    # drops the pending change
//
// Why max_fee 1 mUSDC on devnet: the relayer prices its SOL at Pyth's SOL/USD (RELAYER_SOL_USD=pyth), and refuses an
// action whose created account costs more than max_fee in rent and fees (create_fee_above_max). At 0.2 that is
// MKT_CREATE above SOL $32.89, EVIDENCE_COMMIT above $49.75 and PARLAY_BUY above $46.38; at 1 (the program's ceiling,
// MAX_FEE_CEILING) above $164.47, $248.76 and $231.90. Amounts are mUSDC with up to 6 decimals. The admin key is read
// by path only to send, and never printed.
import { readFileSync } from 'node:fs';
import { Keypair, PublicKey, Transaction, sendAndConfirmTransaction, type TransactionInstruction } from '@solana/web3.js';
import { MAX_FEE_CEILING } from '../../packages/sdk/src/constants.js';
import { CONFIG_TIMELOCK, PROGRAM_ID, configPda, decodeConfig, ix } from '../../packages/sdk/src/program/index.js';
import { patientConnection } from './rpc.mjs';

const KEYS = process.env.DEVNET_KEYS ?? '/media/mdlog/mdlog/build-cache/veiled-solana/keys';
const RPC = process.env.DEVNET_RPC ?? 'https://api.devnet.solana.com';
const ADMIN = new PublicKey('DcrXynXFRoyh1g5LHqPWHFGigXPTh2LuHYAm8ehXX29R');
const conn = patientConnection(RPC);
const config = configPda();

const musdc = (x: string) => {
  if (!/^\d+(\.\d{1,6})?$/.test(x)) throw new Error(`not a mUSDC amount: ${x}`);
  const [w, f = ''] = x.split('.');
  return BigInt(w!) * 1_000_000n + BigInt(f.padEnd(6, '0'));
};
const fmt = (v: bigint) => (Number(v) / 1e6).toLocaleString('en-US', { maximumFractionDigits: 6 });

function admin(): Keypair {
  const k = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(`${KEYS}/devnet-deployer.json`, 'utf8')) as number[]));
  if (!k.publicKey.equals(ADMIN)) throw new Error('devnet-deployer.json is not the Veiled admin');
  return k;
}

async function readConfig() {
  const info = await conn.getAccountInfo(config, 'confirmed');
  if (!info) throw new Error('Config is missing: run bootstrap first');
  const c = decodeConfig(info.data);
  if (!c.admin.equals(ADMIN)) throw new Error(`Config.admin is ${c.admin.toBase58()}, not ${ADMIN.toBase58()}`);
  return c;
}

async function status() {
  const c = await readConfig();
  console.log(`config ${config.toBase58()} (program ${PROGRAM_ID}, cluster ${c.cluster}): min_fee ${fmt(c.minFee)}, max_fee ${fmt(c.maxFee)} mUSDC`);
  if (!c.pendingEta) return console.log('pending: none');
  const p = c.pending;
  const what = [
    p.minFee !== undefined ? `min_fee ${fmt(p.minFee)}` : '', p.maxFee !== undefined ? `max_fee ${fmt(p.maxFee)}` : '',
    p.screeningSigner ? `screening_signer ${p.screeningSigner.toBase58()}` : '', p.attestationMaxTtl !== undefined ? `attestation_max_ttl ${p.attestationMaxTtl}` : '',
  ].filter(Boolean);
  const left = Number(c.pendingEta) - Math.floor(Date.now() / 1000);
  console.log(`pending: ${what.join(', ')}; applies after ${new Date(Number(c.pendingEta) * 1000).toISOString()}${left > 0 ? ` (${left} s left)` : ' (apply now)'}`);
}

async function send(what: string, i: TransactionInstruction) {
  const sig = await sendAndConfirmTransaction(conn, new Transaction().add(i), [admin()], { commitment: 'confirmed', maxRetries: 5 });
  console.log(`${what}: https://explorer.solana.com/tx/${sig}?cluster=devnet`);
}

/** propose_config with both fee bounds: 0 < min ≤ max ≤ MAX_FEE_CEILING (1 USDC), as require_valid_config checks. */
async function proposeFees(min: bigint, max: bigint, dryRun: boolean) {
  if (!(min > 0n && min <= max && max <= MAX_FEE_CEILING)) throw new Error(`fees must satisfy 0 < min ≤ max ≤ ${fmt(MAX_FEE_CEILING)} mUSDC`);
  const c = await readConfig();
  // A proposal replaces the pending one: never drop a signer rotation or TTL change by accident.
  if (c.pendingEta) throw new Error('a change is pending: apply or cancel it first (veiled-admin status)');
  const i = ix.proposeConfig({ admin: ADMIN, update: { minFee: min, maxFee: max } });
  const delay = CONFIG_TIMELOCK[c.cluster] ?? 259_200;
  console.log(`propose_config: min_fee ${fmt(c.minFee)} → ${fmt(min)}, max_fee ${fmt(c.maxFee)} → ${fmt(max)} mUSDC; apply after ${delay} s`);
  if (dryRun) {
    console.log(`dry run, nothing sent: program ${i.programId.toBase58()}, accounts ${i.keys.map((k) => k.pubkey.toBase58()).join(', ')}, data ${Buffer.from(i.data).toString('hex')}`);
    return;
  }
  await send('propose_config', i);
  await status();
}

async function apply() {
  const c = await readConfig();
  if (!c.pendingEta) throw new Error('nothing pending');
  const wait = Number(c.pendingEta) - Math.floor(Date.now() / 1000);
  if (wait > 0) throw new Error(`timelock: ${wait} s left`);
  await send('apply_config', ix.applyConfig({ admin: ADMIN }));
  await status();
}

async function cancel() {
  if (!(await readConfig()).pendingEta) throw new Error('nothing pending');
  await send('cancel_config', ix.cancelConfig({ admin: ADMIN }));
  await status();
}

const argv = process.argv.slice(2);
const dryRun = argv.includes('--dry-run');
const [cmd, a, b] = argv.filter((x) => x !== '--dry-run');
const run = {
  status,
  'propose-fees': () => proposeFees(musdc(a ?? ''), musdc(b ?? ''), dryRun),
  apply,
  cancel,
}[cmd ?? 'status'];
if (!run) throw new Error('usage: veiled-admin status | propose-fees <min mUSDC> <max mUSDC> [--dry-run] | apply | cancel');
await run();
