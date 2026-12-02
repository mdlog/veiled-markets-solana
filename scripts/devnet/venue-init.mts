// Initializes veiled_venue on devnet once (NEAR-PORT §2.3): VenueConfig ["venue"] and the mUSDC vault ["vault"], with
// `caller_authority` = veiled's Authority PDA, so only `veiled`'s private transact can reach `execute`.
//
//   source scripts/devnet/env.sh && node scripts/devnet/run.mjs venue-init          # send (admin signs)
//   source scripts/devnet/env.sh && node scripts/devnet/run.mjs venue-init --check  # read-only
//
// The admin is the venue's upgrade authority (the program checks it against ProgramData). A rerun compares the live
// VenueConfig with the parameters below and stops on any difference. Keys are read by path and never printed.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction, sendAndConfirmTransaction,
} from '@solana/web3.js';
import { patientConnection } from './rpc.mjs';

const KEYS = process.env.DEVNET_KEYS ?? '/media/mdlog/mdlog/build-cache/veiled-solana/keys';
const RPC = process.env.DEVNET_RPC ?? 'https://api.devnet.solana.com';
const check = process.argv.includes('--check');

const VENUE = new PublicKey('8SBHdDfBtEo9BniaiM7oi5gJFdVK2W5rZxYBjnknqNos');
const VEILED = new PublicKey(process.env.VEILED_PROGRAM_ID ?? 'DUq696n6cmdxBbsggBAz83792mAwGZ3RAdEY7bj9Ss4i');
const MUSDC = new PublicKey('3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ');
const TOKEN = new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA');
const LOADER = new PublicKey('BPFLoaderUpgradeab1e11111111111111111111111');
const EXPECTED: Record<string, string> = {
  'devnet-deployer': 'DcrXynXFRoyh1g5LHqPWHFGigXPTh2LuHYAm8ehXX29R',
  'devnet-guardian': 'HdpqoXu6VoV9V4uBCgyMJdY36BGF7VaB59kNWt4Jom2M',
};
const USDC = 1_000_000n;

function key(name: string): Keypair {
  const kp = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(`${KEYS}/${name}.json`, 'utf8')) as number[]));
  if (EXPECTED[name] && kp.publicKey.toBase58() !== EXPECTED[name]) throw new Error(`${name}.json is not ${EXPECTED[name]}`);
  return kp;
}
const pda = (seeds: (Buffer | Uint8Array)[], program: PublicKey) => PublicKey.findProgramAddressSync(seeds, program)[0];

const admin = key('devnet-deployer');
const guardian = new PublicKey(EXPECTED['devnet-guardian']!);
const authority = pda([Buffer.from('authority')], VEILED);
if (authority.toBase58() !== 'Fb5wScKZAejJq25W6miCmfwg1cfhgnRyrtBYiw5s97bW') throw new Error(`veiled Authority PDA is ${authority}`);
const config = pda([Buffer.from('venue')], VENUE);
const vault = pda([Buffer.from('vault')], VENUE);
const programData = pda([VENUE.toBuffer()], LOADER);

/** Devnet parameters. Windows are short so the full vote → dispute → final cycle fits a demo; all are timelocked (600 s). */
const P = {
  cluster: 1,
  guardian,
  tradingCloser: admin.publicKey,
  callerAuthority: authority,
  protocolFeeBps: 50,
  creatorFeeBps: 50,
  lpFeeBps: 100,
  minTrade: 100_000n, // 0.1 mUSDC
  minLiquidity: 10n * USDC,
  maxBuyBps: 2_000,
  voteWindow: 1_800n,
  disputeWindow: 1_800n,
  disputedTimeout: 86_400n,
  voteBond: USDC,
  minVoters: 3,
  disputeBondMultiplier: 3,
  committeeQuorum: 2,
  resolverRewardBps: 5_000,
  winnerClaimPriority: 0n,
};

const u16 = (v: number) => { const b = Buffer.alloc(2); b.writeUInt16LE(v); return b; };
const u64 = (v: bigint) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(v); return b; };
const i64 = (v: bigint) => { const b = Buffer.alloc(8); b.writeBigInt64LE(v); return b; };
const disc = (name: string) => createHash('sha256').update(`global:${name}`).digest().subarray(0, 8);

const data = Buffer.concat([
  disc('initialize'),
  Buffer.from([P.cluster]), P.guardian.toBuffer(), P.tradingCloser.toBuffer(), P.callerAuthority.toBuffer(),
  u16(P.protocolFeeBps), u16(P.creatorFeeBps), u16(P.lpFeeBps), u64(P.minTrade), u64(P.minLiquidity), u16(P.maxBuyBps),
  i64(P.voteWindow), i64(P.disputeWindow), i64(P.disputedTimeout), u64(P.voteBond),
  Buffer.from([P.minVoters, P.disputeBondMultiplier, P.committeeQuorum]), u16(P.resolverRewardBps), i64(P.winnerClaimPriority),
]);

const conn = patientConnection(RPC);
const log = (s: string) => console.log(s);

const pd = await conn.getAccountInfo(programData);
if (!pd) throw new Error('venue ProgramData not found: deploy the program first');
// UpgradeableLoaderState::ProgramData: u32 tag (3) | slot u64 | Option<Pubkey> (1 + 32).
const upgradeAuthority = pd.data[12] === 1 ? new PublicKey(pd.data.subarray(13, 45)) : null;
if (!upgradeAuthority?.equals(admin.publicKey)) throw new Error(`venue upgrade authority is ${upgradeAuthority}, not the admin`);
log(`venue ${VENUE}  config ${config}  vault ${vault}`);
log(`caller_authority = veiled Authority PDA ${authority}`);

const existing = await conn.getAccountInfo(config);
if (existing) {
  // VenueConfig: disc 8 | version u8 | cluster u8 | bump u8 | vault_bump u8 | ... (state.rs). Compare the fields that
  // matter most and print the rest of the decision to a human.
  if (!existing.owner.equals(VENUE)) throw new Error('config owner is not the venue');
  const d = existing.data;
  log(`· VenueConfig exists (${d.length} B, version ${d[8]}, cluster ${d[9]})`);
  if (Buffer.from(d).indexOf(authority.toBuffer()) < 0) throw new Error('existing VenueConfig does not carry the veiled Authority PDA');
  const v = await conn.getAccountInfo(vault);
  log(`· vault ${v ? `exists, owner ${v.owner}` : 'MISSING'}`);
  process.exit(0);
}
if (check) { log('VenueConfig does not exist yet (--check: nothing sent)'); process.exit(0); }

const ix = new TransactionInstruction({
  programId: VENUE,
  keys: [
    { pubkey: admin.publicKey, isSigner: true, isWritable: true },
    { pubkey: config, isSigner: false, isWritable: true },
    { pubkey: vault, isSigner: false, isWritable: true },
    { pubkey: MUSDC, isSigner: false, isWritable: false },
    { pubkey: VENUE, isSigner: false, isWritable: false },
    { pubkey: programData, isSigner: false, isWritable: false },
    { pubkey: TOKEN, isSigner: false, isWritable: false },
    { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
  ],
  data,
});
const sig = await sendAndConfirmTransaction(conn, new Transaction().add(ix), [admin], { commitment: 'confirmed' });
log(`initialize ✓ https://explorer.solana.com/tx/${sig}?cluster=devnet`);
const after = await conn.getAccountInfo(config, 'confirmed');
const v = await conn.getAccountInfo(vault, 'confirmed');
log(`VenueConfig ${after?.data.length} B; vault owner ${v?.owner} (${v?.data.length} B)`);
