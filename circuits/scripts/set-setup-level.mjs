// node scripts/set-setup-level.mjs <verification_key.json> <ceremony|single-contributor|local-insecure>
// Writes the machine-readable setup level into the snarkjs verifying key (ARCHITECTURE §12). snarkjs and
// groth16-solana ignore unknown fields; gen-vk-rs copies it into vk.rs as SETUP_LEVEL.
import { readFileSync, writeFileSync } from 'node:fs';

const [file, level] = process.argv.slice(2);
const LEVELS = ['ceremony', 'single-contributor', 'local-insecure'];
if (!LEVELS.includes(level)) throw new Error(`setup level must be one of ${LEVELS.join(', ')}`);
const vk = JSON.parse(readFileSync(file, 'utf8'));
vk.veiled_setup = level;
writeFileSync(file, JSON.stringify(vk, null, 1) + '\n');
console.log(`${file}: veiled_setup = ${level}`);
