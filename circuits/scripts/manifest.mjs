// node scripts/manifest.mjs <r1cs> <ptau>
// Verifies build/spend_v2_final.zkey against the R1CS and the ptau (snarkjs zkey verify), then writes
// build/MANIFEST.json: SHA-256 of every artifact other workstreams consume, the constraint count, the circuit hash,
// the phase-2 contribution hashes and the setup kind.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { r1cs as r1csApi, zKey } from 'snarkjs';

const [r1csPath, ptauPath] = process.argv.slice(2);
if (!r1csPath || !ptauPath) throw new Error('usage: manifest.mjs <r1cs> <ptau>');
const build = path.join(path.dirname(fileURLToPath(import.meta.url)), '../build');
const sha = (p) => createHash('sha256').update(readFileSync(p)).digest('hex');

const lines = [];
const capture = { info: (m) => lines.push(String(m)), debug() {}, warn: (m) => lines.push(String(m)), error: (m) => lines.push(String(m)) };
const silent = { info() {}, debug() {}, warn() {}, error() {} };
const info = await r1csApi.info(r1csPath, silent);
const ok = await zKey.verifyFromR1cs(r1csPath, ptauPath, path.join(build, 'spend_v2_final.zkey'), capture);
if (!ok) {
  console.error(lines.join('\n'));
  throw new Error('zkey does not verify against the r1cs and ptau');
}
const text = lines.join('\n');
const vk = JSON.parse(readFileSync(path.join(build, 'verification_key.json'), 'utf8'));
const setupKind = vk.veiled_setup;
if (!setupKind) throw new Error('verification_key.json has no veiled_setup');
const hashAfter = (label) => {
  const i = text.indexOf(label);
  if (i < 0) return null;
  return text.slice(i + label.length).split('\n').slice(1, 5).join('').replace(/\s+/g, '');
};
const contributions = [];
for (const m of text.matchAll(/contribution #(\d+) ([^\n]*):\n((?:\s+[0-9a-f ]+\n?){4})/g)) {
  contributions.push({ index: Number(m[1]), name: m[2].trim(), hash: m[3].replace(/\s+/g, '') });
}
contributions.sort((a, b) => a.index - b.index);

const files = ['spend_v2.wasm', 'spend_v2_final.zkey', 'verification_key.json', 'vk.rs'];
const manifest = {
  circuit: 'circuits/spend_v2.circom',
  compiler: 'circom 2.2.3 --O2 (circomlib 2.0.5)',
  constraints: info.nConstraints,
  publicInputs: info.nPubInputs,
  privateInputs: info.nPrvInputs,
  wires: info.nVars,
  nPublicInVk: vk.nPublic,
  circuitHash: hashAfter('Circuit Hash:'),
  setup: setupKind,
  setupNote:
    setupKind === 'single-contributor'
      ? 'DEV key: one phase-2 contribution from discarded OS randomness. Devnet and tests only; the multi-party ceremony (circuits/ceremony) replaces it at the same path.'
      : 'Multi-party phase-2 ceremony with a Solana slot-hash beacon; transcript in circuits/ceremony/transcript.json.',
  ptau: {
    file: path.basename(ptauPath),
    sha256: sha(ptauPath),
    source: 'https://pse-trusted-setup-ppot.s3.eu-central-1.amazonaws.com/pot28_0080/' + path.basename(ptauPath),
  },
  contributions,
  sha256: Object.fromEntries(files.map((f) => [f, sha(path.join(build, f))])),
};
writeFileSync(path.join(build, 'MANIFEST.json'), JSON.stringify(manifest, null, 2) + '\n');
console.log(`constraints: ${info.nConstraints}, public inputs: ${info.nPubInputs}, contributions: ${contributions.length}, setup: ${setupKind}`);
if (globalThis.curve_bn128) await globalThis.curve_bn128.terminate();
process.exit(0);
