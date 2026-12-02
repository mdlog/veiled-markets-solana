// Upgrades `veiled` or `veiled_venue` on devnet straight through the BPF upgradeable loader (buffer, write, upgrade),
// for SBPFv3 ELFs that the installed `solana` CLI (3.1.14) cannot parse ("invalid file header"). Devnet itself checks
// the ELF at the Upgrade instruction; nothing here is skipped on chain.
//
//   source scripts/devnet/env.sh
//   node scripts/devnet/run.mjs upgrade-program venue  <path/to/veiled_venue.so>
//   node scripts/devnet/run.mjs upgrade-program veiled <path/to/veiled.so>
//   ... [--buffer <address>]   resume into a buffer left by an interrupted run (rewrites only differing chunks)
//
// Why: devnet activated `disable_sbpf_v0_v1_v2_deployment` (B8JJXCy5…, slot 528,768,000), so deploys need SBPFv3
// (solana/scripts/build.sh). The upgrade authority is devnet-deployer.json; keys are read by path and never printed.
// The ProgramData account must already hold the new length (extend it first otherwise). The buffer's lamports go back
// to the authority at the upgrade; a failed upgrade leaves the buffer for `solana program close <buffer>`.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  ComputeBudgetProgram, Keypair, PublicKey, SYSVAR_CLOCK_PUBKEY, SYSVAR_RENT_PUBKEY, SystemProgram, Transaction,
  TransactionInstruction, sendAndConfirmTransaction,
} from '@solana/web3.js';
import { patientConnection } from './rpc.mjs';

const KEYS = process.env.DEVNET_KEYS ?? '/media/mdlog/mdlog/build-cache/veiled-solana/keys';
const RPC = process.env.DEVNET_RPC ?? 'https://api.devnet.solana.com';
const LOADER = new PublicKey('BPFLoaderUpgradeab1e11111111111111111111111');
const PROGRAMS: Record<string, PublicKey> = {
  veiled: new PublicKey('DUq696n6cmdxBbsggBAz83792mAwGZ3RAdEY7bj9Ss4i'),
  venue: new PublicKey('8SBHdDfBtEo9BniaiM7oi5gJFdVK2W5rZxYBjnknqNos'),
};
const BUFFER_META = 37; // enum tag u32 + Option<Pubkey> authority
const PROGRAMDATA_META = 45; // enum tag u32 + slot u64 + Option<Pubkey> authority
const CHUNK = 900; // a Write tx with a compute-unit price stays under the 1,232-byte packet
const SEND_PER_SECOND = 3; // the public devnet RPC rate-limits per IP, and the live API shares this IP

const args = process.argv.slice(2);
const flag = (name: string) => {
  const i = args.indexOf(name);
  return i < 0 ? undefined : args.splice(i, 2)[1];
};
const resume = flag('--buffer');
const [which, path] = args;
const program = PROGRAMS[which ?? ''];
if (!program || !path) throw new Error('usage: upgrade-program veiled|venue <path.so> [--buffer <address>]');

const conn = patientConnection(RPC);
/** Retries a read the public RPC refused (429 "Connection rate limits exceeded"), backing off up to ~2 min in all. */
async function retry<T>(what: string, f: () => Promise<T>): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await f();
    } catch (e) {
      if (i >= 8) throw e;
      const wait = Math.min(30_000, 1_000 * 2 ** i);
      console.log(`${what}: ${(e as Error).message.slice(0, 80)}; retry in ${wait / 1000} s`);
      await new Promise((r) => setTimeout(r, wait));
    }
  }
}
const authority = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(`${KEYS}/devnet-deployer.json`, 'utf8')) as number[]));
const elf = readFileSync(path);
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const eFlags = elf.readUInt32LE(48);
if (elf.readUInt32BE(0) !== 0x7f454c46) throw new Error(`${path} is not an ELF`);
if (eFlags !== 3) throw new Error(`${path} is SBPFv${eFlags}; devnet deploys only SBPFv3 now (SBF_ARCH=v3 in build.sh)`);
console.log(`${which} ${program.toBase58()}: ${path}, ${elf.length} B, SBPFv${eFlags}, sha256 ${sha(elf).slice(0, 16)}…`);

const [programData] = PublicKey.findProgramAddressSync([program.toBuffer()], LOADER);
const pd = await conn.getAccountInfo(programData, 'confirmed');
if (!pd) throw new Error(`ProgramData ${programData.toBase58()} is missing`);
const pdAuthority = pd.data[12] === 1 ? new PublicKey(pd.data.subarray(13, 45)) : null;
if (!pdAuthority?.equals(authority.publicKey)) throw new Error(`the upgrade authority is ${pdAuthority?.toBase58() ?? 'none'}, not devnet-deployer`);
const capacity = pd.data.length - PROGRAMDATA_META;
if (elf.length > capacity) throw new Error(`ProgramData holds ${capacity} B < ${elf.length} B: extend it first (solana program extend)`);
console.log(`ProgramData ${programData.toBase58()}: ${capacity} B, last deployed in slot ${pd.data.readBigUInt64LE(4)}`);

const price = ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 20_000 });
const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
const u64 = (n: number) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };

let buffer: PublicKey;
if (resume) {
  buffer = new PublicKey(resume);
  const info = await conn.getAccountInfo(buffer, 'confirmed');
  if (!info || !info.owner.equals(LOADER) || info.data.length !== BUFFER_META + elf.length) throw new Error(`${resume} is not a buffer of ${elf.length} B`);
  if (!new PublicKey(info.data.subarray(5, 37)).equals(authority.publicKey)) throw new Error('the buffer authority is not devnet-deployer');
  console.log(`resuming buffer ${buffer.toBase58()}`);
} else {
  const kp = Keypair.generate();
  buffer = kp.publicKey;
  const space = BUFFER_META + elf.length;
  const lamports = await conn.getMinimumBalanceForRentExemption(space);
  await sendAndConfirmTransaction(conn, new Transaction().add(
    price,
    SystemProgram.createAccount({ fromPubkey: authority.publicKey, newAccountPubkey: buffer, lamports, space, programId: LOADER }),
    new TransactionInstruction({
      programId: LOADER,
      keys: [{ pubkey: buffer, isSigner: false, isWritable: true }, { pubkey: authority.publicKey, isSigner: false, isWritable: false }],
      data: u32(0), // InitializeBuffer
    }),
  ), [authority, kp], { commitment: 'confirmed' });
  console.log(`buffer ${buffer.toBase58()} created (${(lamports / 1e9).toFixed(4)} SOL rent; returned at the upgrade)`);
}

const write = (offset: number, bytes: Buffer) => new TransactionInstruction({
  programId: LOADER,
  keys: [{ pubkey: buffer, isSigner: false, isWritable: true }, { pubkey: authority.publicKey, isSigner: true, isWritable: false }],
  data: Buffer.concat([u32(1), u32(offset), u64(bytes.length), bytes]), // Write { offset, bytes }
});

const offsets = Array.from({ length: Math.ceil(elf.length / CHUNK) }, (_, i) => i * CHUNK);
async function pendingChunks(): Promise<number[]> {
  const info = await retry('read buffer', () => conn.getAccountInfo(buffer, 'confirmed'));
  if (!info) throw new Error('the buffer vanished');
  const on = info.data.subarray(BUFFER_META);
  return offsets.filter((o) => !on.subarray(o, o + CHUNK).equals(elf.subarray(o, o + CHUNK)));
}

let pending = await pendingChunks();
for (let round = 1; pending.length > 0; round++) {
  if (round > 12) throw new Error(`${pending.length} chunks still differ after 12 rounds; resume with --buffer ${buffer.toBase58()}`);
  console.log(`round ${round}: writing ${pending.length} of ${offsets.length} chunks`);
  const latest = () => retry('blockhash', () => conn.getLatestBlockhash('confirmed'));
  let { blockhash } = await latest();
  let fetched = Date.now();
  let sent = 0;
  for (let i = 0; i < pending.length; i++) {
    if (Date.now() - fetched > 30_000) ({ blockhash } = await latest()), (fetched = Date.now());
    const o = pending[i]!;
    const tx = new Transaction({ feePayer: authority.publicKey, recentBlockhash: blockhash }).add(price, write(o, elf.subarray(o, o + CHUNK)));
    tx.sign(authority);
    // One send at a time, awaited: a fire-and-forget send that the RPC refuses (429) is lost silently, and parallel
    // sends open connections the public endpoint counts against "Connection rate limits".
    try {
      await retry(`write @${o}`, () => conn.sendRawTransaction(tx.serialize(), { skipPreflight: true, maxRetries: 3 }));
      sent++;
    } catch (e) {
      console.log(`write @${o} not sent: ${(e as Error).message.slice(0, 80)} (next round)`);
    }
    if ((i + 1) % 100 === 0) console.log(`  ${i + 1}/${pending.length} (${sent} accepted)`);
    await new Promise((r) => setTimeout(r, 1000 / SEND_PER_SECOND));
  }
  await new Promise((r) => setTimeout(r, 25_000));
  pending = await pendingChunks();
}
console.log(`buffer ${buffer.toBase58()} matches ${path} (sha256 ${sha(elf).slice(0, 16)}…)`);

try {
  const sig = await sendAndConfirmTransaction(conn, new Transaction().add(price, new TransactionInstruction({
    programId: LOADER,
    keys: [
      { pubkey: programData, isSigner: false, isWritable: true },
      { pubkey: program, isSigner: false, isWritable: true },
      { pubkey: buffer, isSigner: false, isWritable: true },
      { pubkey: authority.publicKey, isSigner: false, isWritable: true }, // spill: the buffer's lamports
      { pubkey: SYSVAR_RENT_PUBKEY, isSigner: false, isWritable: false },
      { pubkey: SYSVAR_CLOCK_PUBKEY, isSigner: false, isWritable: false },
      { pubkey: authority.publicKey, isSigner: true, isWritable: false },
    ],
    data: u32(3), // Upgrade
  })), [authority], { commitment: 'confirmed' });
  console.log(`upgrade: https://explorer.solana.com/tx/${sig}?cluster=devnet`);
} catch (e) {
  const logs = (e as { logs?: string[] }).logs ?? (e as { transactionLogs?: string[] }).transactionLogs;
  console.error(`upgrade failed: ${(e as Error).message}`);
  if (logs) console.error(logs.join('\n'));
  console.error(`the buffer is kept: solana program close ${buffer.toBase58()} --recipient ${authority.publicKey.toBase58()}`);
  process.exit(1);
}

const after = await conn.getAccountInfo(programData, 'confirmed');
const live = after!.data.subarray(PROGRAMDATA_META, PROGRAMDATA_META + elf.length);
const same = sha(live) === sha(elf);
console.log(`ProgramData slot ${after!.data.readBigUInt64LE(4)}; first ${elf.length} B ${same ? 'match' : 'DO NOT match'} the ELF`);
if (!same) process.exit(1);
