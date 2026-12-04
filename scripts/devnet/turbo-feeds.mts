// Configures veiled_venue's turbo feeds on devnet (admin `set_turbo_feed`): SOL/USD and BTC/USD from Pyth's sponsored
// push-oracle accounts, with the addresses, feed ids and close windows of docs/solana/research/pyth-devnet.md §1–§2
// (SOL updates every 31–35 s: 60 s window; BTC every 62–89 s: 150 s, the program's floor for the BTC feed id).
// ETH/USD is not configured: its account was ~15 days stale on 2 Dec, and on 4 Dec it updated only every ~300 s
// (4 updates in 9 min), too slow for open_round (baseline ≤ 60 s old) and a close window of ≤ 300 s. The keeper
// (services/keeper) then opens a round per symbol every 300 s.
//
//   source scripts/devnet/env.sh && node scripts/devnet/run.mjs turbo-feeds --check   # read-only, no key read
//   source scripts/devnet/env.sh && node scripts/devnet/run.mjs turbo-feeds           # send (the venue admin signs)
//
// Both modes check each price account (owner = the Pyth receiver, the expected feed id, Full, its age), compare the
// TurboFeed PDAs with the settings below, and simulate set_turbo_feed unsigned, which shows whether the deployed
// program has the turbo instructions at all. A send skips feeds that already match and re-reads them afterwards.
// The instruction is encoded by hand and checked against solana/idl/veiled_venue.json first. Keys are read by path
// from $DEVNET_KEYS and never printed.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction, TransactionMessage, VersionedTransaction,
  sendAndConfirmTransaction,
} from '@solana/web3.js';
import { PYTH_RECEIVER, decodePriceUpdate, formatPrice } from '../../services/keeper/src/pyth.js';
import { patientConnection } from './rpc.mjs';

const KEYS = process.env.DEVNET_KEYS ?? '/media/mdlog/mdlog/build-cache/veiled-solana/keys';
const RPC = process.env.DEVNET_RPC ?? 'https://api.devnet.solana.com';
const check = process.argv.includes('--check');

const VENUE = new PublicKey(process.env.VENUE_PROGRAM_ID ?? '8SBHdDfBtEo9BniaiM7oi5gJFdVK2W5rZxYBjnknqNos');
const ADMIN_KEY = 'devnet-deployer';
const ADMIN = 'DcrXynXFRoyh1g5LHqPWHFGigXPTh2LuHYAm8ehXX29R';

interface FeedSettings {
  symbol: string;
  priceAccount: string;
  feedId: string;
  duration: number;
  closeWindow: number;
  enabled: boolean;
}

/** docs/solana/research/pyth-devnet.md §1 (addresses, feed ids) and §2/§4 (windows). */
const FEEDS: FeedSettings[] = [
  {
    symbol: 'SOL',
    priceAccount: '7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE',
    feedId: 'ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d',
    duration: 300,
    closeWindow: 60,
    enabled: true,
  },
  {
    symbol: 'BTC',
    priceAccount: '4cSM2e6rvbGQUFiJbqytoVMi5GgghSMr8LwVrT9VPSPo',
    feedId: 'e62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43',
    duration: 300,
    closeWindow: 150,
    enabled: true,
  },
];

const log = (s: string) => console.log(s);
const explorer = (sig: string) => `https://explorer.solana.com/tx/${sig}?cluster=devnet`;
const pda = (seeds: Uint8Array[]) => PublicKey.findProgramAddressSync(seeds, VENUE)[0];
const enc = (s: string) => Buffer.from(s, 'utf8');
const CONFIG = pda([enc('venue')]);
const feedPda = (symbol: string) => pda([enc('feed'), enc(symbol)]);

// ---------------------------------------------------------------- the instruction, checked against the IDL

const sighash = (name: string) => createHash('sha256').update(`global:${name}`).digest().subarray(0, 8);
const accountDisc = (name: string) => createHash('sha256').update(`account:${name}`).digest().subarray(0, 8);

type IdlField = { name: string; type: unknown };
type IdlIx = { name: string; discriminator: number[]; accounts: Array<{ name: string; writable?: boolean; signer?: boolean; address?: string }>; args: IdlField[] };
type Idl = { address: string; instructions: IdlIx[]; types: Array<{ name: string; type: { kind: string; fields: IdlField[] } }> };

function checkIdl(): void {
  const path = new URL('../../solana/idl/veiled_venue.json', import.meta.url);
  const idl = JSON.parse(readFileSync(path, 'utf8')) as Idl;
  const ix = idl.instructions.find((i) => i.name === 'set_turbo_feed');
  if (!ix) throw new Error('solana/idl/veiled_venue.json has no set_turbo_feed: regenerate the IDL');
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  if (!same(ix.discriminator, [...sighash('set_turbo_feed')])) throw new Error('set_turbo_feed discriminator differs from the IDL');
  const accounts = ix.accounts.map((a) => [a.name, Boolean(a.writable), Boolean(a.signer)]);
  if (!same(accounts, [['admin', true, true], ['config', false, false], ['feed', true, false], ['system_program', false, false]])) {
    throw new Error(`set_turbo_feed accounts changed in the IDL: ${JSON.stringify(accounts)}`);
  }
  const shape = (fields: IdlField[] | undefined) => fields?.map((f) => ({ name: f.name, type: f.type }));
  if (!same(shape(ix.args), [{ name: 'symbol', type: 'string' }, { name: 'params', type: { defined: { name: 'TurboFeedParams' } } }])) {
    throw new Error('set_turbo_feed arguments changed in the IDL');
  }
  const params = idl.types.find((t) => t.name === 'TurboFeedParams')?.type.fields;
  const want = [
    { name: 'price_account', type: 'pubkey' }, { name: 'feed_id', type: { array: ['u8', 32] } }, { name: 'duration', type: 'i64' },
    { name: 'close_window', type: 'i64' }, { name: 'enabled', type: 'bool' },
  ];
  if (!same(shape(params), want)) throw new Error('TurboFeedParams changed in the IDL');
  if (idl.address !== VENUE.toBase58()) log(`  note: the IDL names ${idl.address}; sending to ${VENUE.toBase58()} (VENUE_PROGRAM_ID)`);
}

/** set_turbo_feed(symbol: String, params: TurboFeedParams) — Borsh: u32 LE length + UTF-8, then the struct. */
function setTurboFeed(admin: PublicKey, f: FeedSettings): TransactionInstruction {
  const sym = enc(f.symbol);
  const len = Buffer.alloc(4);
  len.writeUInt32LE(sym.length);
  const i64 = (v: number) => {
    const b = Buffer.alloc(8);
    b.writeBigInt64LE(BigInt(v));
    return b;
  };
  const data = Buffer.concat([
    sighash('set_turbo_feed'), len, sym, new PublicKey(f.priceAccount).toBuffer(), Buffer.from(f.feedId, 'hex'),
    i64(f.duration), i64(f.closeWindow), Buffer.from([f.enabled ? 1 : 0]),
  ]);
  return new TransactionInstruction({
    programId: VENUE,
    keys: [
      { pubkey: admin, isSigner: true, isWritable: true },
      { pubkey: CONFIG, isSigner: false, isWritable: false },
      { pubkey: feedPda(f.symbol), isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data,
  });
}

// ---------------------------------------------------------------- reading

/** TurboFeed: disc 8 | bump u8 | symbol_len u8 | symbol [16] | price_account 32 | feed_id 32 | duration i64 | close_window i64 | enabled bool | reserved [32]. */
function decodeFeed(data: Buffer): FeedSettings {
  if (data.length !== 139 || !data.subarray(0, 8).equals(accountDisc('TurboFeed'))) throw new Error('not a TurboFeed account');
  const len = data[9]!;
  return {
    symbol: data.subarray(10, 10 + len).toString('latin1'),
    priceAccount: new PublicKey(data.subarray(26, 58)).toBase58(),
    feedId: data.subarray(58, 90).toString('hex'),
    duration: Number(data.readBigInt64LE(90)),
    closeWindow: Number(data.readBigInt64LE(98)),
    enabled: data[106] === 1,
  };
}

const conn = patientConnection(RPC);

async function checkPriceAccount(f: FeedSettings): Promise<void> {
  const acc = await conn.getAccountInfo(new PublicKey(f.priceAccount));
  if (!acc) throw new Error(`${f.symbol}: price account ${f.priceAccount} not found`);
  if (acc.owner.toBase58() !== PYTH_RECEIVER) throw new Error(`${f.symbol}: price account owner is ${acc.owner}, not the Pyth receiver`);
  const u = decodePriceUpdate(acc.data);
  if (u.feedId !== f.feedId) throw new Error(`${f.symbol}: price account carries feed ${u.feedId}, not ${f.feedId}`);
  const age = Math.floor(Date.now() / 1000) - u.publishTime;
  const note = age > 120 ? `  ⚠ older than 120 s: the keeper reports it stale and opens nothing until it updates` : '';
  log(`· ${f.symbol}: ${f.priceAccount} ${u.verification.level}, $${formatPrice(u.price, u.exponent)} ± ${formatPrice(u.conf, u.exponent)}, ${age} s old${note}`);
}

/** Simulated without a signature: errors tell whether the program has set_turbo_feed and accepts the settings. */
async function simulate(admin: PublicKey, f: FeedSettings): Promise<string> {
  const { blockhash } = await conn.getLatestBlockhash('confirmed');
  const msg = new TransactionMessage({ payerKey: admin, recentBlockhash: blockhash, instructions: [setTurboFeed(admin, f)] }).compileToV0Message();
  const sim = await conn.simulateTransaction(new VersionedTransaction(msg), { sigVerify: false, replaceRecentBlockhash: true, commitment: 'confirmed' });
  if (!sim.value.err) return `simulation ok (${sim.value.unitsConsumed ?? '?'} CU)`;
  const logs = sim.value.logs ?? [];
  if (logs.some((l) => /InstructionFallbackNotFound|Error Number: 101\b/.test(l))) {
    return 'simulation: the deployed veiled_venue has no set_turbo_feed — deploy the turbo upgrade first';
  }
  const code = logs.map((l) => /Error Code: (\w+)/.exec(l)?.[1]).find(Boolean);
  return `simulation failed: ${code ?? JSON.stringify(sim.value.err)}`;
}

// ---------------------------------------------------------------- run

checkIdl();
log(`venue ${VENUE}  config ${CONFIG}`);
const cfg = await conn.getAccountInfo(CONFIG);
if (!cfg || !cfg.owner.equals(VENUE)) throw new Error('VenueConfig not found: run venue-init first');
// VenueConfig: disc 8 | version | cluster | bump | vault_bump | admin 32 (state.rs).
const admin = new PublicKey(cfg.data.subarray(12, 44));
log(`admin ${admin}${admin.toBase58() === ADMIN ? '' : `  ⚠ expected ${ADMIN}`}`);

const todo: FeedSettings[] = [];
for (const f of FEEDS) {
  await checkPriceAccount(f);
  const address = feedPda(f.symbol);
  const acc = await conn.getAccountInfo(address);
  if (acc && acc.owner.equals(VENUE)) {
    const have = decodeFeed(Buffer.from(acc.data));
    const diff = (Object.keys(f) as Array<keyof FeedSettings>).filter((k) => have[k] !== f[k]);
    if (!diff.length) {
      log(`  ✓ ${f.symbol} feed ${address} matches`);
      continue;
    }
    log(`  ${f.symbol} feed ${address} differs: ${diff.map((k) => `${k} ${have[k]} → ${f[k]}`).join(', ')}`);
  } else {
    log(`  ${f.symbol} feed ${address} not set`);
  }
  log(`  ${await simulate(admin, f)}`);
  todo.push(f);
}

if (!todo.length) {
  log('every feed matches: nothing to send');
  process.exit(0);
}
if (check) {
  log(`--check: would send set_turbo_feed for ${todo.map((f) => f.symbol).join(', ')} (nothing sent)`);
  process.exit(0);
}

const signer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(`${KEYS}/${ADMIN_KEY}.json`, 'utf8')) as number[]));
if (!signer.publicKey.equals(admin)) throw new Error(`${ADMIN_KEY}.json is not the venue admin ${admin}`);
for (const f of todo) {
  const sig = await sendAndConfirmTransaction(conn, new Transaction().add(setTurboFeed(signer.publicKey, f)), [signer], {
    commitment: 'confirmed', maxRetries: 5,
  });
  log(`  ✓ set_turbo_feed ${f.symbol}: ${explorer(sig)}`);
  const after = await conn.getAccountInfo(feedPda(f.symbol), 'confirmed');
  const have = after ? decodeFeed(Buffer.from(after.data)) : null;
  if (!have || JSON.stringify(have) !== JSON.stringify(f)) throw new Error(`${f.symbol}: the feed reads back ${JSON.stringify(have)}`);
}
log('done: start (or restart) the keeper with scripts/devnet/run-keeper.sh');
