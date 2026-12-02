#!/usr/bin/env node
// The private half of the harness: initialize Veiled, register the harness market, deposit, prove a BUY with the
// circuit, relay it through POST /v1/relay, and check the indexer saw it. Each step runs when its prerequisite
// exists and otherwise prints what it is waiting on, so `run.sh` stays green while workstreams land.
//
// Status (2 Dec): the Veiled program loads on localnet (B's build), the relayer/indexer side is ready and tested
// against the circuit fixtures. Steps 1 and 3 need B's builders in packages/sdk/src/program; step 2 is the
// relayer-paid POST /v1/markets/:market/register (ARCHITECTURE §12); step 4 needs A's wallet planner to prove
// against the live tree. They are listed, not faked.
import { readFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(new URL('../../services/api/package.json', import.meta.url));
const { Connection, PublicKey } = require('@solana/web3.js');

const { E2E_DIR, E2E_RPC, E2E_API, VEILED_PROGRAM_ID, REPO } = process.env;
if (!E2E_DIR || !E2E_RPC || !E2E_API) throw new Error('source scripts/e2e/env.sh first');
const conn = new Connection(E2E_RPC, 'confirmed');
const net = JSON.parse(readFileSync(`${E2E_DIR}/localnet.json`, 'utf8'));
const pending = [];
const step = (n, what, ok, waiting) => {
  console.log(`${ok ? 'ok ' : '-- '} ${n}. ${what}${ok ? '' : `  (waiting: ${waiting})`}`);
  if (!ok) pending.push(`${n}. ${what}: ${waiting}`);
};

const programInfo = await conn.getAccountInfo(new PublicKey(VEILED_PROGRAM_ID));
step(0, `Veiled program ${VEILED_PROGRAM_ID} loaded on localnet`, !!programInfo?.executable, 'build solana/ (B) so $VEILED_SO exists');

const config = await (await fetch(`${E2E_API}/v1/config`)).json();
step(1, 'initialize (admin = harness admin, screening signer = harness screening key, usdc = harness mint)', config.deployed, "B's initialize builder in packages/sdk/src/program");

const registered = await (await fetch(`${E2E_API}/v1/markets/${net.market}`)).json();
step(2, 'POST /v1/markets/:market/register (relayer-paid) → indexer MarketRegistered → lookup table extended', registered.market?.registered === true, 'step 1');

const tree = await (await fetch(`${E2E_API}/v1/tree/root`)).json();
step(3, 'deposit 100 USDC with a /v1/screen attestation → leaves 0-1 indexed', tree.next_index >= 2, 'step 1 + B deposit builder');

const prover = REPO && existsSync(`${REPO}/circuits/scripts/prove-cli.mjs`) && existsSync(`${REPO}/circuits/build/MANIFEST.json`);
step(4, 'prove a BUY against /v1/tree (prove-cli / @veiled/sdk wallet.planTransact) and POST /v1/relay', false, prover ? 'step 3 (a live deposit to spend)' : 'circuits/build');
step(5, 'indexer records the Leaves event + both nullifiers; /v1/radar shows the Veiled pool holding YES', false, 'step 4');

if (pending.length) console.log(JSON.stringify({ veiled_flow: 'pending', steps: pending.length }));
else console.log(JSON.stringify({ veiled_flow: 'passed' }));
