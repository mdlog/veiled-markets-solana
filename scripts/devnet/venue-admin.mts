// Devnet admin chores on veiled_venue, signed by the admin (devnet-deployer). Reads use the venue IDL.
//
//   source scripts/devnet/env.sh
//   node scripts/devnet/run.mjs venue-admin status                    # config, pending change, committee (read-only)
//   node scripts/devnet/run.mjs venue-admin propose-bond-floor 100    # timelocked (600 s on devnet)
//   node scripts/devnet/run.mjs venue-admin apply                     # once the timelock has passed
//   node scripts/devnet/run.mjs venue-admin committee                 # 3 operator-held members, quorum 2 (R-9)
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
  };
}

async function status() {
  const c = await readConfig();
  const eta = Number(c.pending_eta.toString());
  const pending = Object.entries(c.pending).filter(([, v]) => v !== null).map(([k, v]) => `${k}=${String(v)}`);
  console.log(`config ${config.toBase58()}: bond_floor_bps ${c.bond_floor_bps}, vote_bond ${c.vote_bond.toString()}, committee_quorum ${c.committee_quorum}`);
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

const [cmd, arg] = process.argv.slice(2);
const run = { status, apply, committee: setCommittee, 'propose-bond-floor': () => proposeBondFloor(Number(arg)) }[cmd ?? 'status'];
if (!run) throw new Error('usage: venue-admin status | propose-bond-floor <bps> | apply | committee');
await run();
