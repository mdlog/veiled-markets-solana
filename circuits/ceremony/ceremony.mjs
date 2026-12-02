#!/usr/bin/env node
// Phase-2 trusted-setup ceremony for spend_v2 (ARCHITECTURE §10). See circuits/ceremony/README.md.
//
//   node ceremony/ceremony.mjs init       --r1cs <file> --ptau <file> --dir <workdir>
//   node ceremony/ceremony.mjs contribute --dir <workdir> --name "<public name>" [--entropy <text>]
//   node ceremony/ceremony.mjs announce   --dir <workdir> --slot <N> [--rpc <url>] [--min-lead 9000]
//   node ceremony/ceremony.mjs beacon     --dir <workdir> --slot <N> [--rpc <url>] [--hash <hex>] [--iterations 10]
//   node ceremony/ceremony.mjs verify     --dir <workdir> --r1cs <file> --ptau <file> [--rpc <url>] [--offline]
//   node ceremony/ceremony.mjs finalize   --dir <workdir> --r1cs <file> --ptau <file> --out <dir> [--offline]
//
// Dry runs only: --min-contributions <n> (beacon/verify/finalize), --min-lead <slots> (announce/verify/finalize)
// lower the production limits (3 contributions, 9,000 slots ≈ 1 hour); --allow-unannounced (verify/finalize)
// accepts a --hash beacon without an announcement. Overrides used at beacon time are recorded in transcript.json.
import { createHash, randomBytes } from 'node:crypto';
import { copyFileSync, existsSync, readFileSync, writeFileSync, mkdirSync, realpathSync, createReadStream } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { zKey } from 'snarkjs';
import * as binFileUtils from '@iden3/binfileutils';
import Blake2b from 'blake2b-wasm';
import * as zkeyUtils from '../node_modules/snarkjs/src/zkey_utils.js';
import { getCurveFromQ } from '../node_modules/snarkjs/src/curves.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CIRCUITS = path.resolve(HERE, '..');
const FORMAT = 'veiled-v2-ceremony/1';
const MIN_CONTRIBUTIONS = 3;
const MIN_LEAD_SLOTS = 9000; // ≈ 1 hour at ~400 ms per slot
const DEFAULT_RPC = 'https://api.devnet.solana.com';
const INITIAL = 'spend_v2_0000.zkey';
const BEACON = 'spend_v2_beacon.zkey';
const TRANSCRIPT = 'transcript.json';

// ------------------------------------------------------------------ helpers

class CeremonyError extends Error {}
const fail = (msg) => {
  throw new CeremonyError(msg);
};

async function sha256File(file) {
  const h = createHash('sha256');
  await new Promise((resolve, reject) => {
    createReadStream(file).on('data', (d) => h.update(d)).on('end', resolve).on('error', reject);
  });
  return h.digest('hex');
}

const toHex = (u8) => Buffer.from(u8).toString('hex');
const now = () => new Date().toISOString();
const zkeyName = (i) => `spend_v2_${String(i).padStart(4, '0')}.zkey`;
const quietLogger = (lines = []) => ({
  info: (m) => lines.push(String(m)),
  debug() {},
  warn: (m) => lines.push(String(m)),
  error: (m) => lines.push(String(m)),
  lines,
});

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function base58Decode(s) {
  let n = 0n;
  for (const c of s) {
    const i = B58.indexOf(c);
    if (i < 0) fail(`not base58: ${s}`);
    n = n * 58n + BigInt(i);
  }
  let hex = n === 0n ? '' : n.toString(16);
  if (hex.length % 2) hex = '0' + hex;
  const zeros = s.match(/^1*/)[0].length;
  return new Uint8Array([...new Uint8Array(zeros), ...Buffer.from(hex, 'hex')]);
}

function readTranscript(dir) {
  const file = path.join(dir, TRANSCRIPT);
  if (!existsSync(file)) fail(`${file} not found (run init first, or point --dir at the ceremony directory)`);
  const t = JSON.parse(readFileSync(file, 'utf8'));
  if (t.format !== FORMAT) fail(`${file}: unknown format ${t.format}`);
  return t;
}
const writeTranscript = (dir, t) => writeFileSync(path.join(dir, TRANSCRIPT), JSON.stringify(t, null, 2) + '\n');

/** The zkey at the end of the chain: the beacon zkey if applied, else the last contribution, else the initial key. */
function latestEntry(t) {
  if (t.beacon) return { file: t.beacon.file, sha256: t.beacon.sha256 };
  const last = t.contributions.at(-1);
  return last ? { file: last.file, sha256: last.sha256 } : { file: t.initial.file, sha256: t.initial.sha256 };
}

/** Circuit hash and the contribution list stored inside a zkey, with each contribution hash as snarkjs computes it. */
async function readMpc(zkeyFile) {
  await Blake2b.ready();
  const { fd, sections } = await binFileUtils.readBinFile(zkeyFile, 'zkey', 2);
  try {
    const header = await zkeyUtils.readHeader(fd, sections, false);
    if (header.protocol !== 'groth16') fail(`${zkeyFile} is not a groth16 zkey`);
    const curve = await getCurveFromQ(header.q);
    const mpc = await zkeyUtils.readMPCParams(fd, curve, sections);
    const contributions = mpc.contributions.map((c, i) => {
      const hasher = Blake2b(64);
      zkeyUtils.hashPubKey(hasher, curve, c);
      return {
        index: i + 1,
        name: c.name ?? '',
        type: c.type === 1 ? 'beacon' : 'contribution',
        contributionHash: toHex(hasher.digest()),
        ...(c.type === 1 ? { beaconHash: toHex(c.beaconHash), numIterationsExp: c.numIterationsExp } : {}),
      };
    });
    return { circuitHash: toHex(mpc.csHash), nPublic: header.nPublic, contributions };
  } finally {
    await fd.close();
  }
}

async function terminate() {
  if (globalThis.curve_bn128) await globalThis.curve_bn128.terminate();
}

// ------------------------------------------------------------------ Solana RPC

async function rpc(url, method, params) {
  for (let attempt = 0; ; attempt++) {
    let res;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        signal: AbortSignal.timeout(20_000),
      });
    } catch (e) {
      if (attempt < 4) {
        await sleep(1000 * (attempt + 1));
        continue;
      }
      fail(`RPC ${method} at ${url} failed: ${e.message}`);
    }
    if (res.status === 429 && attempt < 6) {
      await sleep(2000 * (attempt + 1));
      continue;
    }
    if (!res.ok) fail(`RPC ${method} at ${url}: HTTP ${res.status}`);
    return res.json();
  }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const BLOCK_OPTS = { encoding: 'json', transactionDetails: 'none', rewards: false, commitment: 'finalized', maxSupportedTransactionVersion: 0 };
// Errors that mean "no block was produced in this slot" (as opposed to "not available yet").
const SKIPPED = new Set([-32007, -32009]);

async function finalizedSlot(url) {
  const r = await rpc(url, 'getSlot', [{ commitment: 'finalized' }]);
  if (r.error) fail(`getSlot: ${r.error.message}`);
  return r.result;
}

/** getBlock at a finalized slot: {block} | {skipped: true}. */
async function blockAt(url, slot) {
  for (let attempt = 0; ; attempt++) {
    const r = await rpc(url, 'getBlock', [slot, BLOCK_OPTS]);
    if (r.result) return { block: r.result };
    if (r.error && SKIPPED.has(r.error.code)) return { skipped: true, reason: r.error.message };
    // -32004 "block not available" right after finalization: retry briefly.
    if (attempt < 10) {
      await sleep(1500);
      continue;
    }
    fail(`getBlock(${slot}): ${r.error ? r.error.message : 'no result'}`);
  }
}

/** Waits until `slot` is finalized, then returns the first produced block at or after it. */
async function beaconBlock(url, slot) {
  let fin = await finalizedSlot(url);
  if (fin < slot) console.log(`waiting for slot ${slot} to be finalized (finalized now: ${fin}, ~${Math.ceil(((slot - fin) * 0.4) / 60)} min)`);
  while (fin < slot) {
    await sleep(Math.min(30_000, Math.max(2_000, (slot - fin) * 400)));
    fin = await finalizedSlot(url);
  }
  const skipped = [];
  for (let s = slot; s < slot + 1000; s++) {
    while ((await finalizedSlot(url)) < s) await sleep(2000);
    const b = await blockAt(url, s);
    if (b.block) return { slotUsed: s, block: b.block, skipped };
    skipped.push(s);
  }
  fail(`no block found in 1000 slots from ${slot}`);
}

// ------------------------------------------------------------------ commands

async function init(o) {
  const dir = need(o, 'dir');
  const r1cs = need(o, 'r1cs');
  const ptau = need(o, 'ptau');
  mkdirSync(dir, { recursive: true });
  if (existsSync(path.join(dir, TRANSCRIPT))) fail(`${dir} already has a transcript; use a new directory`);
  const out = path.join(dir, INITIAL);
  const log = quietLogger();
  const t0 = Date.now();
  await zKey.newZKey(r1cs, ptau, out, log);
  const mpc = await readMpc(out);
  const t = {
    format: FORMAT,
    circuit: 'circuits/spend_v2.circom',
    circuitHash: mpc.circuitHash,
    nPublic: mpc.nPublic,
    r1cs: { file: path.basename(r1cs), sha256: await sha256File(r1cs) },
    ptau: {
      file: path.basename(ptau),
      sha256: await sha256File(ptau),
      source: `https://pse-trusted-setup-ppot.s3.eu-central-1.amazonaws.com/pot28_0080/${path.basename(ptau)}`,
    },
    initial: { file: INITIAL, sha256: await sha256File(out), createdAt: now() },
    contributions: [],
    beaconAnnouncements: [],
    beacon: null,
    final: null,
  };
  writeTranscript(dir, t);
  console.log(`initial key ${out} (${((Date.now() - t0) / 1000).toFixed(1)} s)\ncircuit hash ${t.circuitHash}`);
}

async function askEntropy() {
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: process.stdin.isTTY });
  const answer = await new Promise((resolve) => rl.question('Type some random text (it is mixed with 128 random bytes and never stored), then Enter: ', resolve));
  rl.close();
  return answer;
}

async function contribute(o) {
  const dir = need(o, 'dir');
  const name = need(o, 'name');
  if (Buffer.byteLength(name, 'utf8') > 64) fail('--name must be at most 64 bytes (the zkey stores 64)');
  const t = readTranscript(dir);
  if (t.beacon) fail('the beacon has been applied; the ceremony is closed to contributions');
  const prev = latestEntry(t);
  const prevFile = path.join(dir, prev.file);
  if (!existsSync(prevFile)) fail(`${prevFile} not found: you need the latest zkey of the chain (${prev.file})`);
  const prevSha = await sha256File(prevFile);
  if (prevSha !== prev.sha256) fail(`${prev.file} sha256 ${prevSha} does not match the transcript (${prev.sha256})`);
  const index = t.contributions.length + 1;
  const file = zkeyName(index);
  const out = path.join(dir, file);
  if (existsSync(out)) fail(`${out} already exists`);

  // snarkjs mixes this with another 64 bytes of OS randomness (misc.getRandomRng); the text alone never decides it.
  let text = o.entropy ?? (await askEntropy());
  let entropy = `${randomBytes(64).toString('hex')}:${text}`;
  const log = quietLogger();
  const t0 = Date.now();
  const hash = await zKey.contribute(prevFile, out, name, entropy, log);
  entropy = text = undefined; // best effort: drop references to the secret
  if (!hash) fail(`contribution failed:\n${log.lines.join('\n')}`);
  const seconds = (Date.now() - t0) / 1000;

  const mpc = await readMpc(out);
  const mine = mpc.contributions.at(-1);
  if (mine.contributionHash !== toHex(hash)) fail('contribution hash read back from the zkey differs');
  const entry = {
    index,
    name,
    file,
    prevSha256: prev.sha256,
    sha256: await sha256File(out),
    contributionHash: mine.contributionHash,
    date: now(),
  };
  t.contributions.push(entry);
  writeTranscript(dir, t);
  const attestation = [
    `Veiled Markets spend_v2 Phase-2 ceremony: contribution #${index}`,
    `Name: ${name}`,
    `Circuit hash: ${t.circuitHash}`,
    `Previous zkey (${prev.file}) sha256: ${entry.prevSha256}`,
    `New zkey (${file}) sha256: ${entry.sha256}`,
    `Contribution hash: ${entry.contributionHash}`,
    `Date: ${entry.date}`,
    'My entropy was generated on my own machine, combined with 64 bytes of OS randomness, and never recorded or shared.',
    '',
  ].join('\n');
  writeFileSync(path.join(dir, `attestation_${String(index).padStart(4, '0')}.txt`), attestation);
  console.log(`\n${attestation}`);
  console.log(`(${seconds.toFixed(1)} s) Send ${file} and ${TRANSCRIPT} to the coordinator; sign and publish the attestation above.`);
}

async function announce(o) {
  const dir = need(o, 'dir');
  const slot = Number(need(o, 'slot'));
  const url = o.rpc ?? DEFAULT_RPC;
  const minLead = o['min-lead'] !== undefined ? Number(o['min-lead']) : MIN_LEAD_SLOTS;
  const t = readTranscript(dir);
  if (t.beacon) fail('the beacon has already been applied');
  const current = await finalizedSlot(url);
  if (slot < current + minLead) fail(`slot ${slot} is less than ${minLead} slots after the current finalized slot ${current}; pick ≥ ${current + minLead}`);
  const a = { slot, announcedAt: now(), finalizedSlotAtAnnouncement: current, rpc: url, minLeadSlots: minLead };
  if (minLead !== MIN_LEAD_SLOTS) a.dryRunOverride = `--min-lead ${minLead}`;
  t.beaconAnnouncements.push(a);
  writeTranscript(dir, t);
  console.log(`announced beacon slot ${slot} (finalized now ${current}, ~${Math.round(((slot - current) * 0.4) / 60)} min ahead). Publish this before the last contribution.`);
}

function minContributions(o) {
  return o['min-contributions'] !== undefined ? Number(o['min-contributions']) : MIN_CONTRIBUTIONS;
}

async function beacon(o) {
  const dir = need(o, 'dir');
  const slot = Number(need(o, 'slot'));
  const url = o.rpc ?? DEFAULT_RPC;
  const iterations = Number(o.iterations ?? 10);
  const t = readTranscript(dir);
  if (t.beacon) fail('the beacon has already been applied');
  const min = minContributions(o);
  if (t.contributions.length < min) fail(`${t.contributions.length} contributions; at least ${min} are required before the beacon`);
  const prev = latestEntry(t);
  const prevFile = path.join(dir, prev.file);
  if ((await sha256File(prevFile)) !== prev.sha256) fail(`${prev.file} does not match the transcript`);

  let rec;
  if (o.hash) {
    // Replay or manual mode: the hash is given (e.g. to reproduce a published beacon offline). verify re-fetches it.
    const hex = o.hash.replace(/^0x/, '').toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(hex)) fail('--hash must be 32 bytes of hex (a base58-decoded blockhash)');
    rec = { source: 'manual --hash', slotRequested: slot, slotUsed: Number(o['slot-used'] ?? slot), skippedSlots: [], blockhashHex: hex, blockhash: null, blockTime: null };
  } else {
    const a = t.beaconAnnouncements.at(-1);
    if (!a || a.slot !== slot) fail(`slot ${slot} was not announced (latest announcement: ${a ? a.slot : 'none'}); run announce first`);
    const last = t.contributions.at(-1);
    if (last && Date.parse(a.announcedAt) >= Date.parse(last.date)) {
      fail(`slot ${slot} was announced (${a.announcedAt}) after the last contribution (${last.date}); announce first, then take one more contribution`);
    }
    const found = await beaconBlock(url, slot);
    const bytes = base58Decode(found.block.blockhash);
    if (bytes.length !== 32) fail('blockhash is not 32 bytes');
    rec = {
      source: 'rpc',
      announcedAt: a.announcedAt,
      slotRequested: slot,
      slotUsed: found.slotUsed,
      skippedSlots: found.skipped,
      blockhash: found.block.blockhash,
      blockhashHex: toHex(bytes),
      blockTime: found.block.blockTime ?? null,
    };
    if (rec.blockTime !== null && last && Date.parse(last.date) >= rec.blockTime * 1000) {
      fail(`the last contribution (${last.date}) is not earlier than the beacon block (${new Date(rec.blockTime * 1000).toISOString()}); announce a later slot`);
    }
  }
  const out = path.join(dir, BEACON);
  const name = `veiled-v2 beacon: solana slot ${rec.slotUsed}`;
  const log = quietLogger();
  const t0 = Date.now();
  const hash = await zKey.beacon(prevFile, out, name, rec.blockhashHex, iterations, log);
  if (!hash) fail(`beacon failed:\n${log.lines.join('\n')}`);
  t.beacon = {
    ...rec,
    iterationsExp: iterations,
    rpc: rec.source === 'rpc' ? url : null,
    name,
    file: BEACON,
    prevSha256: prev.sha256,
    sha256: await sha256File(out),
    contributionHash: toHex(hash),
    date: now(),
    ...(min !== MIN_CONTRIBUTIONS ? { dryRunOverride: `--min-contributions ${min}` } : {}),
  };
  writeTranscript(dir, t);
  console.log(`beacon applied (${((Date.now() - t0) / 1000).toFixed(1)} s): slot ${rec.slotUsed}, blockhash ${rec.blockhash ?? rec.blockhashHex}`);
}

/** Full check of a ceremony directory. Returns {ok, problems, summary}. */
async function verifyDir(o) {
  const dir = need(o, 'dir');
  const r1cs = need(o, 'r1cs');
  const ptau = need(o, 'ptau');
  const t = readTranscript(dir);
  const url = o.rpc ?? t.beacon?.rpc ?? DEFAULT_RPC;
  const problems = [];
  const check = (cond, msg) => {
    if (!cond) problems.push(msg);
  };
  const lines = [];

  check((await sha256File(r1cs)) === t.r1cs.sha256, `r1cs sha256 differs from the transcript (${t.r1cs.file})`);
  check((await sha256File(ptau)) === t.ptau.sha256, `ptau sha256 differs from the transcript (${t.ptau.file})`);

  // sha256 chain over the files that are present (contributors only need the latest one).
  const chain = [{ ...t.initial, label: 'initial' }, ...t.contributions.map((c) => ({ ...c, label: `#${c.index}` })), ...(t.beacon ? [{ ...t.beacon, label: 'beacon' }] : [])];
  for (let i = 1; i < chain.length; i++) check(chain[i].prevSha256 === chain[i - 1].sha256, `${chain[i].label}: prevSha256 does not chain to ${chain[i - 1].label}`);
  for (const c of chain) {
    const f = path.join(dir, c.file);
    if (existsSync(f)) check((await sha256File(f)) === c.sha256, `${c.label}: ${c.file} sha256 differs from the transcript`);
  }

  const min = minContributions(o);
  check(t.contributions.length >= min, `${t.contributions.length} contributions (< ${min})`);
  check(Boolean(t.beacon), 'no beacon applied yet');

  const latest = latestEntry(t);
  const latestFile = path.join(dir, latest.file);
  if (!existsSync(latestFile)) {
    problems.push(`${latest.file} (end of the chain) is missing`);
    return { ok: false, problems, lines };
  }
  const mpc = await readMpc(latestFile);
  check(mpc.circuitHash === t.circuitHash, 'circuit hash in the zkey differs from the transcript');
  const expected = [...t.contributions.map((c) => ({ name: c.name, hash: c.contributionHash, type: 'contribution' })), ...(t.beacon ? [{ name: t.beacon.name, hash: t.beacon.contributionHash, type: 'beacon' }] : [])];
  check(mpc.contributions.length === expected.length, `zkey holds ${mpc.contributions.length} contributions, transcript ${expected.length}`);
  for (let i = 0; i < Math.min(expected.length, mpc.contributions.length); i++) {
    const z = mpc.contributions[i];
    const e = expected[i];
    check(z.type === e.type && z.name === e.name && z.contributionHash === e.hash, `contribution ${i + 1} (${e.name}) differs between zkey and transcript`);
  }
  if (t.beacon) {
    const zb = mpc.contributions.at(-1);
    check(zb.beaconHash === t.beacon.blockhashHex, 'beacon hash in the zkey differs from the transcript blockhash');
    check(zb.numIterationsExp === t.beacon.iterationsExp, 'beacon iterations differ');
    if (t.beacon.blockhash) check(toHex(base58Decode(t.beacon.blockhash)) === t.beacon.blockhashHex, 'beacon blockhash base58/hex mismatch');
    if (!o.offline) {
      const b = await blockAt(url, t.beacon.slotUsed);
      if (!b.block) problems.push(`slot ${t.beacon.slotUsed} has no block on ${url}`);
      else check(toHex(base58Decode(b.block.blockhash)) === t.beacon.blockhashHex, `blockhash of slot ${t.beacon.slotUsed} on ${url} differs from the beacon`);
      for (let s = t.beacon.slotRequested; s < t.beacon.slotUsed; s++) {
        const sb = await blockAt(url, s);
        check(sb.skipped === true, `slot ${s} has a block, so the beacon must have used it (not ${t.beacon.slotUsed})`);
      }
    }
    // The beacon slot must have been fixed in public, far enough ahead, before the last contribution, and the beacon
    // block must come after the last contribution: neither the coordinator nor the last contributor could choose it.
    const a = t.beaconAnnouncements.at(-1);
    const lastC = t.contributions.at(-1);
    if (o['allow-unannounced']) {
      lines.push('WARNING: --allow-unannounced (dry run): beacon announcement not checked');
    } else if (!a || a.slot !== t.beacon.slotRequested) {
      problems.push(`beacon slot ${t.beacon.slotRequested} is not the latest announced slot (${a ? a.slot : 'none'})`);
    } else {
      const lead = o['min-lead'] !== undefined ? Number(o['min-lead']) : MIN_LEAD_SLOTS;
      check(a.slot - a.finalizedSlotAtAnnouncement >= lead, `beacon slot announced only ${a.slot - a.finalizedSlotAtAnnouncement} slots ahead (< ${lead})`);
      check(!lastC || Date.parse(a.announcedAt) < Date.parse(lastC.date), 'beacon slot announced after the last contribution');
    }
    if (t.beacon.blockTime && lastC) check(Date.parse(lastC.date) < t.beacon.blockTime * 1000, 'last contribution is not earlier than the beacon block');
  }

  // The cryptographic check: every delta update from the initial key (rebuilt from r1cs + ptau) to the final key.
  const log = quietLogger(lines);
  const t0 = Date.now();
  const ok = await zKey.verifyFromR1cs(r1cs, ptau, latestFile, log);
  const verifySeconds = (Date.now() - t0) / 1000;
  check(ok === true, `snarkjs zkey verify failed for ${latest.file}`);
  return { ok: problems.length === 0, problems, lines, t, verifySeconds, latest };
}

async function verify(o) {
  const r = await verifyDir(o);
  const t = r.t;
  if (t) {
    console.log(`circuit hash   ${t.circuitHash}`);
    console.log(`r1cs           ${t.r1cs.file} ${t.r1cs.sha256}`);
    console.log(`ptau           ${t.ptau.file} ${t.ptau.sha256}`);
    for (const c of t.contributions) console.log(`#${c.index} ${c.name}\n               ${c.contributionHash}`);
    if (t.beacon) console.log(`beacon         slot ${t.beacon.slotUsed} (requested ${t.beacon.slotRequested}) blockhash ${t.beacon.blockhash ?? t.beacon.blockhashHex}, 2^${t.beacon.iterationsExp} iterations\n               ${t.beacon.contributionHash}`);
    console.log(`snarkjs verify ${r.verifySeconds?.toFixed(1)} s on ${r.latest?.file}${o.offline ? ' (offline: beacon blockhash not re-fetched)' : ''}`);
  }
  if (!r.ok) {
    console.error(`\nFAILED:\n- ${r.problems.join('\n- ')}`);
    if (r.lines.length) console.error(r.lines.filter((l) => /INVALID|error/i.test(l)).join('\n'));
    process.exitCode = 1;
  } else {
    console.log('\nOK: transcript, sha256 chain, contribution hashes, beacon and zkey verify.');
  }
}

async function finalize(o) {
  const dir = need(o, 'dir');
  const outDir = path.resolve(need(o, 'out'));
  const r = await verifyDir(o);
  if (!r.ok) fail(`verification failed; not finalizing:\n- ${r.problems.join('\n- ')}`);
  const t = r.t;
  mkdirSync(outDir, { recursive: true });
  const real = realpathSync(outDir) === realpathSync(path.join(CIRCUITS, 'build'));
  if (real) {
    const manifestFile = path.join(CIRCUITS, 'build', 'MANIFEST.json');
    if (existsSync(manifestFile)) {
      const m = JSON.parse(readFileSync(manifestFile, 'utf8'));
      if (m.circuitHash && m.circuitHash !== t.circuitHash) fail(`circuits/build is for circuit hash ${m.circuitHash}, the ceremony for ${t.circuitHash}: rebuild the wasm from the same r1cs first`);
    }
  }
  const zkeyOut = path.join(outDir, 'spend_v2_final.zkey');
  copyFileSync(path.join(dir, r.latest.file), zkeyOut);
  const vk = await zKey.exportVerificationKey(zkeyOut, quietLogger());
  const vkFile = path.join(outDir, 'verification_key.json');
  writeFileSync(vkFile, JSON.stringify(vk, null, 1) + '\n');
  run('node', [path.join(CIRCUITS, 'scripts/set-setup-level.mjs'), vkFile, 'ceremony']);
  run('bash', [path.join(CIRCUITS, 'scripts/gen-vk-rs.sh'), vkFile, zkeyOut, path.join(outDir, 'vk.rs')]);
  t.final = {
    file: 'spend_v2_final.zkey',
    sha256: await sha256File(zkeyOut),
    verificationKeySha256: await sha256File(vkFile),
    vkRsSha256: await sha256File(path.join(outDir, 'vk.rs')),
    setupLevel: 'ceremony',
    finalizedAt: now(),
  };
  writeTranscript(dir, t);
  if (real) {
    copyFileSync(path.join(dir, TRANSCRIPT), path.join(HERE, TRANSCRIPT));
    console.log(`copied ${TRANSCRIPT} to circuits/ceremony/. Next: cd circuits && node scripts/manifest.mjs <r1cs> <ptau> && node scripts/gen-fixtures.mjs`);
  }
  console.log(`final key ${zkeyOut}\n  sha256 ${t.final.sha256}\n  vk ${vkFile} (veiled_setup = ceremony)\n  vk.rs ${path.join(outDir, 'vk.rs')} (SETUP_LEVEL = "ceremony")`);
}

function run(cmd, args) {
  const r = spawnSync(cmd, args, { stdio: ['ignore', 'inherit', 'inherit'] });
  if (r.status !== 0) fail(`${cmd} ${args.join(' ')} exited with ${r.status}`);
}

function need(o, key) {
  if (o[key] === undefined || o[key] === '') fail(`--${key} is required`);
  return o[key];
}

// ------------------------------------------------------------------ main

const COMMANDS = { init, contribute, announce, beacon, verify, finalize };
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    dir: { type: 'string' }, r1cs: { type: 'string' }, ptau: { type: 'string' }, name: { type: 'string' },
    entropy: { type: 'string' }, slot: { type: 'string' }, 'slot-used': { type: 'string' }, rpc: { type: 'string' },
    hash: { type: 'string' }, iterations: { type: 'string' }, out: { type: 'string' }, offline: { type: 'boolean' },
    'min-contributions': { type: 'string' }, 'min-lead': { type: 'string' }, 'allow-unannounced': { type: 'boolean' },
  },
});
const cmd = COMMANDS[positionals[0]];
if (!cmd) {
  console.error(`usage: ceremony.mjs <${Object.keys(COMMANDS).join('|')}> [options] (see circuits/ceremony/README.md)`);
  process.exit(2);
}
try {
  await cmd(values);
} catch (e) {
  console.error(e instanceof CeremonyError ? `error: ${e.message}` : e);
  process.exitCode = 1;
} finally {
  await terminate();
}
process.exit(process.exitCode ?? 0);
