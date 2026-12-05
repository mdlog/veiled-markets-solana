// Devnet admin chores on veiled_venue, signed by the admin (devnet-deployer). Reads use the venue IDL.
//
//   source scripts/devnet/env.sh
//   node scripts/devnet/run.mjs venue-admin status                    # config, pending change, committee (read-only)
//   node scripts/devnet/run.mjs venue-admin propose-bond-floor 100    # timelocked (600 s on devnet)
//   node scripts/devnet/run.mjs venue-admin apply                     # once the timelock has passed
//   node scripts/devnet/run.mjs venue-admin committee                 # 3 operator-held members, quorum 2 (R-9)
//   node scripts/devnet/run.mjs venue-admin creation-fee 5            # mUSDC every new market pays into its fee pot (immediate; 0 = none)
//   node scripts/devnet/run.mjs venue-admin parlay-status             # ParlayGlobals (read-only)
//   node scripts/devnet/run.mjs venue-admin parlay-init               # NEAR defaults, max payout 250 mUSDC (devnet)
//   node scripts/devnet/run.mjs venue-admin parlay-fund 300           # mUSDC from the admin's ATA into the pool
//   node scripts/devnet/run.mjs venue-admin parlay-leg <market id|address> [cap_bps] [--revoke]
//   node scripts/devnet/run.mjs venue-admin parlay-risk 300 2000      # house margin per leg, aggregate cap per leg market
//   node scripts/devnet/run.mjs venue-admin pause create,parlay       # set pause bits (trading, create, lp_add, turbo, parlay)
//   node scripts/devnet/run.mjs venue-admin unpause create,parlay     # clear them; exits (sell aside) are never paused
//
// Parlay limits on devnet: NEAR's defaults (min stake 0.1, win fee 2 %, combined odds ≤ 1,000×, leg cap 1 % of a
// leg's depth) except `max_payout`, 250 mUSDC instead of 100,000, since the devnet pool holds hundreds. The demo legs
// get a 25 % cap (`parlay-leg <id> 2500`): at 1 % a 100 mUSDC market caps a ticket's payout near 2 mUSDC.
// `parlay-risk <margin_bps> <exposure_cap_bps>` (set_parlay_risk): each leg is sold at its fair odds less the margin
// (≤ 2,000 bps), and the open tickets on one leg market may pay at most the cap's share of its depth together
// (≤ 10,000 bps, 0 = no cap). Both 0 until set; they apply to tickets bought afterwards.
//
// The committee members on devnet are keys this operator holds (devnet-committee-{1,2,3}.json, created here with
// mode 600, never printed). That is disclosed: on mainnet the committee needs distinct signers or a multisig.
// Keys are read by path and never printed.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { Idl } from '@anchor-lang/core';
import {
  Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction, TransactionInstruction, sendAndConfirmTransaction,
} from '@solana/web3.js';
import { getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID } from '@solana/spl-token';
import { patientConnection } from './rpc.mjs';

const KEYS = process.env.DEVNET_KEYS ?? '/media/mdlog/mdlog/build-cache/veiled-solana/keys';
const RPC = process.env.DEVNET_RPC ?? 'https://api.devnet.solana.com';
const REPO = process.env.REPO ?? new URL('../..', import.meta.url).pathname;
const VENUE = new PublicKey('8SBHdDfBtEo9BniaiM7oi5gJFdVK2W5rZxYBjnknqNos');
const ADMIN = 'DcrXynXFRoyh1g5LHqPWHFGigXPTh2LuHYAm8ehXX29R';
const conn = patientConnection(RPC);
const idl = JSON.parse(readFileSync(`${REPO}/solana/idl/veiled_venue.json`, 'utf8')) as Idl;
// The package's ESM build has extensionless imports that Node refuses; its CommonJS build loads.
const { BorshAccountsCoder } = createRequire(import.meta.url)('@anchor-lang/core') as typeof import('@anchor-lang/core');
const coder = new BorshAccountsCoder(idl);

const pda = (seed: string) => PublicKey.findProgramAddressSync([Buffer.from(seed)], VENUE)[0];
const config = pda('venue');
const committee = pda('committee');
const globals = pda('parlay');
const vault = pda('vault');
const MUSDC = new PublicKey('3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ');
const disc = (name: string) => createHash('sha256').update(`global:${name}`).digest().subarray(0, 8);

function load(name: string): Keypair {
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(`${KEYS}/${name}.json`, 'utf8')) as number[]));
}
const admin = load('devnet-deployer');
if (admin.publicKey.toBase58() !== ADMIN) throw new Error('devnet-deployer.json is not the venue admin');

async function send(what: string, ixs: TransactionInstruction[], signers: Keypair[] = [admin]) {
  const sig = await sendAndConfirmTransaction(conn, new Transaction().add(...ixs), signers, { commitment: 'confirmed', maxRetries: 5 });
  console.log(`${what}: https://explorer.solana.com/tx/${sig}?cluster=devnet`);
}

async function readConfig() {
  const info = await conn.getAccountInfo(config, 'confirmed');
  if (!info) throw new Error('VenueConfig is missing: run venue-init first');
  return coder.decode('VenueConfig', info.data) as Record<string, unknown> & {
    bond_floor_bps: number; pending_eta: { toString(): string }; pending: Record<string, unknown>; committee_quorum: number; vote_bond: { toString(): string };
    creation_fee: { toString(): string };
    paused: number;
  };
}

async function status() {
  const c = await readConfig();
  const eta = Number(c.pending_eta.toString());
  const pending = Object.entries(c.pending).filter(([, v]) => v !== null).map(([k, v]) => `${k}=${String(v)}`);
  console.log(
    `config ${config.toBase58()}: bond_floor_bps ${c.bond_floor_bps}, vote_bond ${c.vote_bond.toString()}, committee_quorum ${c.committee_quorum}, creation_fee ${c.creation_fee.toString()}, paused ${pausedNames(c.paused)}`,
  );
  console.log(eta ? `pending: ${pending.join(', ')}; applies after ${new Date(eta * 1000).toISOString()}` : 'pending: none');
  const ci = await conn.getAccountInfo(committee, 'confirmed');
  if (!ci) console.log('committee: not set');
  else {
    const k = coder.decode('Committee', ci.data) as { members: PublicKey[]; quorum: number };
    console.log(`committee ${committee.toBase58()}: ${k.members.length} members, quorum ${k.quorum}: ${k.members.map((m) => m.toBase58()).join(', ')}`);
  }
}

/** Borsh TimelockedUpdate: 15 `None`s, then `bond_floor_bps: Some(bps)` (the struct's last field). */
async function proposeBondFloor(bps: number) {
  if (!Number.isInteger(bps) || bps < 0 || bps > 10_000) throw new Error('bond floor must be 0..10000 bps');
  const update = Buffer.concat([Buffer.alloc(15), Buffer.from([1]), Buffer.from(Uint16Array.of(bps).buffer)]);
  await send(`propose_config bond_floor_bps=${bps}`, [new TransactionInstruction({
    programId: VENUE,
    keys: [{ pubkey: admin.publicKey, isSigner: true, isWritable: false }, { pubkey: config, isSigner: false, isWritable: true }],
    data: Buffer.concat([disc('propose_config'), update]),
  })]);
  await status();
}

async function apply() {
  const c = await readConfig();
  const eta = Number(c.pending_eta.toString());
  if (!eta) throw new Error('nothing pending');
  const wait = eta - Math.floor(Date.now() / 1000);
  if (wait > 0) throw new Error(`timelock: ${wait} s left`);
  await send('apply_config', [new TransactionInstruction({
    programId: VENUE,
    keys: [{ pubkey: admin.publicKey, isSigner: true, isWritable: false }, { pubkey: config, isSigner: false, isWritable: true }],
    data: disc('apply_config'),
  })]);
  await status();
}

/** `set_creation_fee(fee)`: immediate (no timelock); the program caps it at 100 mUSDC (MAX_CREATION_FEE). */
async function setCreationFee(fee: bigint) {
  if (fee > 100_000_000n) throw new Error('the creation fee is at most 100 mUSDC');
  await send(`set_creation_fee ${fee}`, [new TransactionInstruction({
    programId: VENUE,
    keys: [{ pubkey: admin.publicKey, isSigner: true, isWritable: false }, { pubkey: config, isSigner: false, isWritable: true }],
    data: Buffer.concat([disc('set_creation_fee'), u64le(fee)]),
  })]);
  await status();
}

// The venue's pause bits (constants.rs PAUSE_*). The admin may set them as the guardian can.
const PAUSE: Record<string, number> = { trading: 1, create: 2, lp_add: 4, turbo: 8, parlay: 16 };

function pausedNames(bits: number) {
  const on = Object.entries(PAUSE).filter(([, b]) => bits & b).map(([n]) => n);
  return on.length ? on.join(',') : 'none';
}

async function setPaused(paused: boolean, names: string) {
  let bits = 0;
  for (const n of names.split(',').filter(Boolean)) {
    const b = PAUSE[n];
    if (!b) throw new Error(`unknown pause bit ${n}: one of ${Object.keys(PAUSE).join(', ')}`);
    bits |= b;
  }
  if (!bits) throw new Error('name the actions: trading, create, lp_add, turbo, parlay (comma-separated)');
  await send(`set_paused ${paused} ${pausedNames(bits)}`, [new TransactionInstruction({
    programId: VENUE,
    keys: [{ pubkey: admin.publicKey, isSigner: true, isWritable: false }, { pubkey: config, isSigner: false, isWritable: true }],
    data: Buffer.concat([disc('set_paused'), Buffer.from([paused ? 1 : 0, bits])]),
  })]);
  await status();
}

async function setCommittee() {
  const members: PublicKey[] = [];
  for (const i of [1, 2, 3]) {
    const path = `${KEYS}/devnet-committee-${i}.json`;
    if (!existsSync(path)) writeFileSync(path, JSON.stringify(Array.from(Keypair.generate().secretKey)), { mode: 0o600, flag: 'wx' });
    members.push(load(`devnet-committee-${i}`).publicKey);
  }
  const quorum = 2;
  const data = Buffer.alloc(8 + 4 + 32 * members.length + 1);
  disc('set_committee').copy(data, 0);
  data.writeUInt32LE(members.length, 8);
  members.forEach((m, i) => m.toBuffer().copy(data, 12 + 32 * i));
  data.writeUInt8(quorum, 12 + 32 * members.length);
  // Each member pays its CommitteeVote rent and fees: 0.05 SOL each from the admin, only when below that.
  const fund: TransactionInstruction[] = [];
  for (const m of members) {
    const bal = await conn.getBalance(m, 'confirmed');
    if (bal < 0.05 * LAMPORTS_PER_SOL) fund.push(SystemProgram.transfer({ fromPubkey: admin.publicKey, toPubkey: m, lamports: 0.05 * LAMPORTS_PER_SOL - bal }));
  }
  await send(`set_committee (3 members, quorum ${quorum})${fund.length ? ` + fund ${fund.length}` : ''}`, [...fund, new TransactionInstruction({
    programId: VENUE,
    keys: [
      { pubkey: admin.publicKey, isSigner: true, isWritable: true },
      { pubkey: config, isSigner: false, isWritable: true },
      { pubkey: committee, isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data,
  })]);
  await status();
}

const u16le = (n: number) => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
const u64le = (n: bigint) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(n); return b; };
const musdc = (x: string) => {
  if (!/^\d+(\.\d{1,6})?$/.test(x)) throw new Error(`not a mUSDC amount: ${x}`);
  const [w, f = ''] = x.split('.');
  return BigInt(w!) * 1_000_000n + BigInt(f.padEnd(6, '0'));
};
const fmt = (v: { toString(): string }) => (Number(v.toString()) / 1e6).toLocaleString('en-US', { maximumFractionDigits: 6 });

async function parlayStatus() {
  const info = await conn.getAccountInfo(globals, 'confirmed');
  if (!info) return console.log(`parlay ${globals.toBase58()}: not initialized (parlay-init)`);
  const g = coder.decode('ParlayGlobals', info.data) as Record<string, { toString(): string }> & { enabled: boolean };
  console.log(`parlay ${globals.toBase58()}: enabled ${g.enabled}, pool ${fmt(g.pool!)} mUSDC, exposure ${fmt(g.exposure!)}, fees ${fmt(g.fees!)}`);
  console.log(`  min_stake ${fmt(g.min_stake!)}, max_payout ${fmt(g.max_payout!)}, fee ${g.fee_bps} bps, max combined ${g.max_combined_odds_bps} bps, default leg cap ${g.default_leg_cap_bps} bps`);
  console.log(`  leg margin ${g.leg_margin_bps} bps, leg exposure cap ${g.leg_exposure_cap_bps} bps of depth (0 = none)`);
  console.log(`  tickets ${g.tickets}, active ${g.active_tickets}`);
}

/** NEAR's defaults (parlay/constants.rs) except max_payout: 250 mUSDC on devnet. */
async function parlayInit() {
  if (await conn.getAccountInfo(globals, 'confirmed')) throw new Error('ParlayGlobals exists already (set_parlay_config changes it)');
  const params = Buffer.concat([
    Buffer.from([1]), u64le(100_000n), u64le(250_000_000n), u16le(200), u64le(10_000_000n), u16le(100),
  ]);
  await send('init_parlay', [new TransactionInstruction({
    programId: VENUE,
    keys: [
      { pubkey: admin.publicKey, isSigner: true, isWritable: true },
      { pubkey: config, isSigner: false, isWritable: false },
      { pubkey: globals, isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: Buffer.concat([disc('init_parlay'), params]),
  })]);
  await parlayStatus();
}

async function parlayFund(amount: bigint) {
  if (amount <= 0n) throw new Error('amount must be > 0');
  const from = getAssociatedTokenAddressSync(MUSDC, admin.publicKey);
  const bal = await conn.getTokenAccountBalance(from, 'confirmed');
  if (BigInt(bal.value.amount) < amount) throw new Error(`the admin's mUSDC account holds ${bal.value.uiAmountString}, less than ${fmt(amount)}`);
  await send(`fund_parlay_pool ${fmt(amount)} mUSDC`, [new TransactionInstruction({
    programId: VENUE,
    keys: [
      { pubkey: admin.publicKey, isSigner: true, isWritable: false },
      { pubkey: config, isSigner: false, isWritable: false },
      { pubkey: globals, isSigner: false, isWritable: true },
      { pubkey: from, isSigner: false, isWritable: true },
      { pubkey: vault, isSigner: false, isWritable: true },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
    ],
    data: Buffer.concat([disc('fund_parlay_pool'), u64le(amount)]),
  })]);
  await parlayStatus();
}

/** A market id (decimal) or the Market's address. */
async function parlayLeg(ref: string, capBps: number, approved: boolean) {
  if (!Number.isInteger(capBps) || capBps < 0 || capBps > 10_000) throw new Error('cap_bps must be 0..10000 (0 = the default cap)');
  const market = /^\d+$/.test(ref) ? PublicKey.findProgramAddressSync([Buffer.from('market'), u64le(BigInt(ref))], VENUE)[0] : new PublicKey(ref);
  const info = await conn.getAccountInfo(market, 'confirmed');
  if (!info || !info.owner.equals(VENUE)) throw new Error(`${market.toBase58()} is not a venue Market`);
  const m = coder.decode('Market', info.data) as { id: { toString(): string }; status: number; close_ts: { toString(): string } };
  const left = Number(m.close_ts.toString()) - Math.floor(Date.now() / 1000);
  if (approved && left <= 0) throw new Error(`market ${m.id.toString()} closed ${-left} s ago: a leg must be open`);
  await send(`set_parlay_leg market ${m.id.toString()} approved=${approved} cap_bps=${capBps}`, [new TransactionInstruction({
    programId: VENUE,
    keys: [
      { pubkey: admin.publicKey, isSigner: true, isWritable: false },
      { pubkey: config, isSigner: false, isWritable: false },
      { pubkey: market, isSigner: false, isWritable: true },
    ],
    data: Buffer.concat([disc('set_parlay_leg'), Buffer.from([approved ? 1 : 0]), u16le(capBps)]),
  })]);
  console.log(`market ${m.id.toString()} (${market.toBase58()}): status ${m.status}, closes in ${Math.round(left / 3600)} h`);
}

/** set_parlay_risk: the house margin per leg and the aggregate cap per leg market, both in bps (the program bounds them). */
async function parlayRisk(marginBps: number, capBps: number) {
  if (!Number.isInteger(marginBps) || marginBps < 0 || marginBps > 2_000) throw new Error('margin_bps must be 0..2000');
  if (!Number.isInteger(capBps) || capBps < 0 || capBps > 10_000) throw new Error('exposure_cap_bps must be 0..10000 (0 = no aggregate cap)');
  await send(`set_parlay_risk leg_margin_bps=${marginBps} leg_exposure_cap_bps=${capBps}`, [new TransactionInstruction({
    programId: VENUE,
    keys: [
      { pubkey: admin.publicKey, isSigner: true, isWritable: false },
      { pubkey: config, isSigner: false, isWritable: false },
      { pubkey: globals, isSigner: false, isWritable: true },
    ],
    data: Buffer.concat([disc('set_parlay_risk'), u16le(marginBps), u16le(capBps)]),
  })]);
  await parlayStatus();
}

const argv = process.argv.slice(2);
const revoke = argv.includes('--revoke');
const [cmd, arg, arg2] = argv.filter((a) => a !== '--revoke');
const run = {
  status, apply, committee: setCommittee, 'propose-bond-floor': () => proposeBondFloor(Number(arg)),
  'creation-fee': () => setCreationFee(musdc(arg ?? '')),
  'parlay-status': parlayStatus, 'parlay-init': parlayInit, 'parlay-fund': () => parlayFund(musdc(arg ?? '')),
  'parlay-leg': () => parlayLeg(arg ?? '', Number(arg2 ?? 0), !revoke),
  'parlay-risk': () => parlayRisk(Number(arg ?? NaN), Number(arg2 ?? NaN)),
  pause: () => setPaused(true, arg ?? ''), unpause: () => setPaused(false, arg ?? ''),
}[cmd ?? 'status'];
if (!run) {
  throw new Error('usage: venue-admin status | propose-bond-floor <bps> | apply | committee | creation-fee <mUSDC> | parlay-status | parlay-init '
    + '| parlay-fund <mUSDC> | parlay-leg <id|address> [cap_bps] [--revoke] | parlay-risk <margin_bps> <exposure_cap_bps> | pause|unpause <bits>');
}
await run();
