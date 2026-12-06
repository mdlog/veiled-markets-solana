// Private crowd-seeded launches on devnet (docs/solana/LAUNCH-DESIGN.md, the minimal cut of §7). A launch is proposed in
// public by the team key, funded by private pledges (TURBO_BET with the Launch as the venue account, through veiled's
// relayed transact), graduated in public into a venue Market that opens at the pledged odds, and left privately: a
// withdrawal before graduation (TURBO_CLAIM against the Launch) or an exit once the market is final (TURBO_CLAIM
// against the Market).
//
//   source scripts/devnet/env.sh && export DEVNET_API=https://veiledmarkets.xyz
//   node scripts/devnet/run.mjs venue-launch propose --question "…" --source <url> [--description "…"] [--category N]
//        [--threshold <mUSDC>=100] [--funding <minutes>=60] [--close <ISO|+hours>] [--resolution <ISO|+hours>]
//   node scripts/devnet/run.mjs venue-launch pledge <market id> yes|no <mUSDC> --wallet demo-user|web-tester|evidence-agent
//   node scripts/devnet/run.mjs venue-launch withdraw <market id> --wallet <name>   # every launch note of the market
//   node scripts/devnet/run.mjs venue-launch graduate <market id>
//   node scripts/devnet/run.mjs venue-launch exit <market id> --wallet <name>       # once the market is final
//   node scripts/devnet/run.mjs venue-launch status [<market id>]
//   node scripts/devnet/run.mjs venue-launch demo --question "…" --source <url> [propose's options]
//
// --dry-run (any command) builds, quotes and plans and prints what would be sent: no metadata POST, no deposit, no
// proof, no signature. The public instructions are simulated unsigned instead.
//
// The proposer and the graduation's payer is the team key devnet-keeper.json: public on chain by design, never a
// pledger. Pledgers are the team wallets $DEVNET_KEYS/devnet-<name>.json; a wallet deposits (public, screened) only
// when its private balance cannot cover the pledge plus the relayer fee. Every relayed transaction is checked to name
// neither the wallet nor its mUSDC account. Keys are read by path and never printed; no keypair is ever created.
//
// Signatures and explorer links: $DEVNET_DIR/venue-launch.json. It names no wallet for a private action, so the rows
// can be published as they are.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { ed25519 } from '@noble/curves/ed25519';
import * as spl from '@solana/spl-token';
import {
  ComputeBudgetProgram, Keypair, LAMPORTS_PER_SOL, PublicKey, Transaction, TransactionMessage, VersionedTransaction,
  sendAndConfirmTransaction, type TransactionInstruction, type VersionedTransactionResponse,
} from '@solana/web3.js';
import { ApiClientError, VeiledApi, toRelayRequest, toWalletLeaves } from '../../packages/sdk/src/api/index.js';
import type { ConfigResponse, QuoteResponse, TreeLeaf, VenueLaunch, VenueMetadata } from '../../packages/sdk/src/api/types.js';
import { bytesToHex, hexToBytes } from '../../packages/sdk/src/bytes.js';
import { ACTION, KIND, USDC_ASSET, VENUE_PROGRAM_ID } from '../../packages/sdk/src/constants.js';
import { deriveKeys, keyMessageBytes, origin } from '../../packages/sdk/src/notes.js';
import { PM_AMM_USDC } from '../../packages/sdk/src/pmamm/index.js';
import { PROGRAM_ID, eventsFromTransaction, ix, parseVenueEvents, screeningInstruction, type LeavesEvent } from '../../packages/sdk/src/program/index.js';
import type { LaunchExitedEvent, LaunchGraduatedEvent, LaunchPledgedEvent, LaunchWithdrawnEvent, VenueEvent } from '../../packages/sdk/src/program/venue-events.js';
import { proveSpend, terminateProver } from '../../packages/sdk/src/prover.js';
import { TreeSet } from '../../packages/sdk/src/tree.js';
import { assetIdFromHash, launchPda, marketPda, metadataBytes, metadataHash } from '../../packages/sdk/src/venue/ids.js';
import { graduateLaunchIx, proposeLaunchIx } from '../../packages/sdk/src/venue/instructions.js';
import * as L from '../../packages/sdk/src/venue/launch.js';
import { type OwnedNote, type SpendingKeys, planTransact, prepareDeposit, scanNotes, selectInputs, withProof } from '../../packages/sdk/src/wallet.js';
import { patientConnection } from './rpc.mjs';

const need = (k: string) => {
  const v = process.env[k];
  if (!v) throw new Error(`${k} is not set: source scripts/devnet/env.sh first`);
  return v;
};
const KEYS = need('DEVNET_KEYS');
const DIR = need('DEVNET_DIR');
const REPO = need('REPO');
const conn = patientConnection(need('DEVNET_RPC'));
const api = new VeiledApi({ baseUrl: need('DEVNET_API'), timeoutMs: 180_000 });
const MUSDC = new PublicKey(PM_AMM_USDC.devnet);
const VENUE = new PublicKey(VENUE_PROGRAM_ID);
const CLUSTER = 1;
const ARTIFACTS = { wasmUrl: `${REPO}/circuits/build/spend_v2.wasm`, zkeyUrl: `${REPO}/circuits/build/spend_v2_final.zkey` };
const STATE_FILE = `${DIR}/venue-launch.json`;
const USDC = { kind: KIND.USDC, asset: USDC_ASSET, sub: 0 };

// ------------------------------------------------------------------ pure helpers (no I/O)

export const ONE = 1_000_000n;
/** A deposit is rounded up to this, so its size does not repeat the pledge's (LAUNCH-DESIGN §1, privacy limits). */
export const DEPOSIT_STEP = 10n * ONE;
/** A signer that deposits or proposes needs this much SOL for fees and rent (Launch ≈ 0.0022, Market ≈ 0.0042). */
export const MIN_SOL = 0.01;
/** propose_launch lands a little after it is built: the funding window must still be ≥ 1 h when it does. */
export const LAND_MARGIN_SEC = 120;
/** Defaults: trading closes a day after the funding deadline, the resolution deadline a week after the close. */
export const DEFAULT_TRADING_SEC = 86_400;
export const DEFAULT_RESOLUTION_SEC = 7 * 86_400;
export const SIDE: Record<number, string> = { [L.LAUNCH_YES]: 'Yes', [L.LAUNCH_NO]: 'No' };
/** The team wallets that may pledge ($DEVNET_KEYS/devnet-<name>.json). The proposer key is never one of them. */
export const PLEDGERS = ['demo-user', 'web-tester', 'evidence-agent'] as const;
export type PledgerName = (typeof PLEDGERS)[number];
/** Category ids as the API validates them (services/api/src/venue/metadata.ts VENUE_CATEGORIES). */
export const CATEGORIES: Record<number, string> = {
  1: 'Politics', 2: 'Sports', 3: 'Crypto', 4: 'Culture', 5: 'AI & Tech', 6: 'Macro', 7: 'Science', 8: 'Climate',
};
const METADATA_MAX_BYTES = 4096;
const CONTROL = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/;
const CONTROL_OR_NL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/;

/** A refusal already explained in its message: printed without a stack, exit code 1. */
export class Stop extends Error {}

const VALUE_FLAGS = new Set(['question', 'source', 'description', 'category', 'threshold', 'funding', 'close', 'resolution', 'wallet']);
const BOOL_FLAGS = new Set(['dry-run']);

/** `--name value`, `--name=value` and the boolean `--dry-run`; everything else is positional. */
export function parseArgs(argv: readonly string[]): { pos: string[]; flags: Map<string, string> } {
  const pos: string[] = [];
  const flags = new Map<string, string>();
  for (let i = 0; i < argv.length; i++) {
    const s = argv[i]!;
    if (!s.startsWith('--')) {
      pos.push(s);
      continue;
    }
    const eq = s.indexOf('=');
    const name = s.slice(2, eq < 0 ? undefined : eq);
    if (flags.has(name)) throw new Stop(`--${name} is given twice`);
    if (BOOL_FLAGS.has(name)) {
      if (eq >= 0) throw new Stop(`--${name} takes no value`);
      flags.set(name, 'true');
    } else if (VALUE_FLAGS.has(name)) {
      const v = eq >= 0 ? s.slice(eq + 1) : argv[++i];
      if (v === undefined) throw new Stop(`--${name} needs a value`);
      flags.set(name, v);
    } else {
      throw new Stop(`unknown option --${name}`);
    }
  }
  return { pos, flags };
}

/** Decimal mUSDC ("40", "2.5", at most 6 decimals) to micro-mUSDC, exactly. */
export function parseUsdc(v: string, what = 'amount'): bigint {
  const m = /^(\d+)(?:\.(\d{1,6}))?$/.exec(v.trim());
  if (!m) throw new Stop(`${what} must be a positive mUSDC amount with at most 6 decimals (got "${v}")`);
  const micro = BigInt(m[1]!) * ONE + BigInt((m[2] ?? '').padEnd(6, '0') || '0');
  if (micro <= 0n) throw new Stop(`${what} must be more than 0`);
  return micro;
}

/** "+N" hours from `now` (decimals allowed) or an ISO time, as Unix seconds. */
export function parseWhen(v: string, now: number, what: string): number {
  const rel = /^\+(\d+(?:\.\d+)?)$/.exec(v.trim());
  if (rel) return now + Math.round(Number(rel[1]) * 3_600);
  const ms = Date.parse(v);
  if (!Number.isFinite(ms)) throw new Stop(`${what} must be an ISO time or +hours (got "${v}")`);
  return Math.floor(ms / 1000);
}

/** A decimal market id (u63, the low 63 bits of the metadata hash). */
export function parseMarketId(v: string | undefined): bigint {
  if (!v || !/^\d{1,19}$/.test(v) || BigInt(v) >= 1n << 63n) throw new Stop(`expected a decimal market id (got "${v ?? ''}")`);
  return BigInt(v);
}

export function parseSide(v: string | undefined): 1 | 2 {
  const s = (v ?? '').toLowerCase();
  if (s === 'yes') return L.LAUNCH_YES as 1;
  if (s === 'no') return L.LAUNCH_NO as 2;
  throw new Stop(`the side must be yes or no (got "${v ?? ''}")`);
}

export function parsePledger(v: string | undefined): PledgerName {
  if (!v || !(PLEDGERS as readonly string[]).includes(v)) throw new Stop(`--wallet must be one of ${PLEDGERS.join(', ')}`);
  return v as PledgerName;
}

/** One text field as the API's validateMetadata accepts it: trimmed and NFC here, then its bounds. */
function field(v: string, name: string, o: { min: number; max: number; multiline?: boolean }): string {
  const s = v.trim().normalize('NFC');
  const len = [...s].length;
  if (len < o.min) throw new Stop(`${name} must not be empty`);
  if (len > o.max) throw new Stop(`${name} must be at most ${o.max} characters (it has ${len})`);
  if ((o.multiline ? CONTROL : CONTROL_OR_NL).test(s)) throw new Stop(`${name} must not contain control characters${o.multiline ? '' : ' or line breaks'}`);
  return s;
}

/**
 * The launch's metadata, built to pass the API's strict check unchanged (services/api/src/venue/metadata.ts: the server
 * hashes the document as posted and never rewrites it): a Yes/No market, so outcomeLabels ["Yes", "No"].
 */
export function buildMetadata(o: { question: string; source: string; description?: string; category?: number }): VenueMetadata {
  const category = o.category ?? 3;
  if (!Number.isInteger(category) || !CATEGORIES[category]) {
    throw new Stop(`--category must be one of ${Object.entries(CATEGORIES).map(([k, v]) => `${k} ${v}`).join(', ')}`);
  }
  const doc: VenueMetadata = {
    question: field(o.question, '--question', { min: 1, max: 300 }),
    outcomeLabels: ['Yes', 'No'],
    description: field(o.description ?? '', '--description', { min: 0, max: 2000, multiline: true }),
    category,
    resolutionSource: field(o.source, '--source', { min: 1, max: 500 }),
  };
  const bytes = metadataBytes(doc).length;
  if (bytes > METADATA_MAX_BYTES) throw new Stop(`the metadata is ${bytes} bytes; at most ${METADATA_MAX_BYTES}: shorten the description`);
  return doc;
}

export interface LaunchTimes { fundingDeadline: number; closeTs: number; resolutionDeadline: number }
export interface TimeBounds { closeMinDelay: number; closeMaxDelay: number; minResolutionDelay: number; maxResolutionDelay: number }

/**
 * `propose_launch`'s times from `now` (chain seconds), checked against the program's bounds (launch/instructions.rs):
 * funding_deadline − now ∈ [1 h, 14 d] when it lands; close_ts ≥ funding_deadline + 1 h and ≤ now + 366 d; the
 * resolution deadline (2 × vote window + dispute window) to 90 d after the close.
 */
export function launchTimes(now: number, o: { fundingMin: number; close?: string; resolution?: string }, b: TimeBounds): LaunchTimes {
  const funding = Math.round(o.fundingMin * 60);
  if (!Number.isFinite(funding) || funding < L.LAUNCH_MIN_FUNDING || funding > L.LAUNCH_MAX_FUNDING) {
    throw new Stop(`--funding must be ${L.LAUNCH_MIN_FUNDING / 60} to ${L.LAUNCH_MAX_FUNDING / 60} minutes`);
  }
  const fundingDeadline = now + Math.min(Math.max(funding, L.LAUNCH_MIN_FUNDING + LAND_MARGIN_SEC), L.LAUNCH_MAX_FUNDING);
  const closeTs = o.close !== undefined ? parseWhen(o.close, now, '--close') : fundingDeadline + DEFAULT_TRADING_SEC;
  if (closeTs < fundingDeadline + b.closeMinDelay) {
    throw new Stop(`--close must be at least ${b.closeMinDelay / 3_600} h after the funding deadline, so not before ${iso(fundingDeadline + b.closeMinDelay)}`);
  }
  if (closeTs - now > b.closeMaxDelay) throw new Stop(`--close must be at most ${b.closeMaxDelay / 86_400} days from now`);
  const resolutionDeadline =
    o.resolution !== undefined
      ? parseWhen(o.resolution, now, '--resolution')
      : closeTs + Math.min(Math.max(DEFAULT_RESOLUTION_SEC, b.minResolutionDelay), b.maxResolutionDelay);
  const delay = resolutionDeadline - closeTs;
  if (delay < b.minResolutionDelay || delay > b.maxResolutionDelay) {
    throw new Stop(`--resolution must be ${hours(b.minResolutionDelay)} to ${hours(b.maxResolutionDelay)} after the close (${iso(closeTs)})`);
  }
  return { fundingDeadline, closeTs, resolutionDeadline };
}

const ceilTo = (v: bigint, step: bigint) => ((v + step - 1n) / step) * step;

/**
 * The deposit that covers `needed`: a round DEPOSIT_STEP when the public balance allows it, else the needed amount
 * rounded up to whole mUSDC; null when the public balance cannot cover even that.
 */
export function depositAmount(needed: bigint, publicBalance: bigint): bigint | null {
  const round = ceilTo(needed, DEPOSIT_STEP);
  if (publicBalance >= round) return round;
  const whole = ceilTo(needed, ONE);
  return publicBalance >= whole ? whole : null;
}

export interface DemoPledge { wallet: PledgerName; side: 1 | 2; amount: bigint }

/**
 * The demo's four pledges: the design's worked example (§2.3) scaled to the threshold. A pledges 40 Yes, B 25 No and
 * C splits 40 into 10 Yes + 30 No, so Y = 50, N = 55 per 100 of threshold and the market opens at 47.6 % Yes.
 */
export function demoPledges(threshold: bigint): DemoPledge[] {
  const base: [PledgerName, 1 | 2, bigint][] = [['demo-user', 1, 40n], ['web-tester', 2, 25n], ['evidence-agent', 1, 10n], ['evidence-agent', 2, 30n]];
  return base.map(([wallet, side, a]) => ({ wallet, side, amount: ceilTo((a * threshold) / 100n, ONE) }));
}

/** The opening Yes price of a two-outcome FPMM, `r_NO / (r_YES + r_NO)`, in parts per million. */
export function openingYesPpm(reserves: readonly bigint[]): bigint {
  const [rYes, rNo] = [reserves[0]!, reserves[1]!];
  return (rNo * 1_000_000n) / (rYes + rNo);
}

/** The pledged Yes share Y/A, in parts per million. */
export const pledgedYesPpm = (yes: bigint, no: bigint): bigint => (yes * 1_000_000n) / (yes + no);

/**
 * What `units` of a `side` launch note pay if `winner` wins with no trading after the graduation (the twin's exit on
 * the freshly graduated market, first in line).
 */
export function payoutIf(g: L.Graduation, side: number, units: bigint, winner: number): bigint {
  const m = g.market;
  try {
    return L.exitPayout(
      {
        status: 3, winner, resolvedAt: 0, outcomeShares: m.outcomeShares, outcomeCollateral: m.outcomeCollateral, marketCredits: m.marketCredits,
        refundsOwed: m.refundsOwed, totalLp: m.totalLp, founderLp: m.founderLp, creatorFees: m.creatorFees, creatorPaid: m.creatorPaid,
        launchLpRate: m.launchLpRate,
      },
      side, units, { now: 0, winnerClaimPriority: 0 },
    ).total;
  } catch {
    return 0n;
  }
}

/** A wallet's launch notes of `marketId`, per side, in spendable groups: at most two notes, both of one tree. */
export function claimGroups(notes: readonly OwnedNote[], marketId: bigint): { side: 1 | 2; tree: number; notes: OwnedNote[]; units: bigint }[] {
  const out: { side: 1 | 2; tree: number; notes: OwnedNote[]; units: bigint }[] = [];
  for (const side of [L.LAUNCH_YES, L.LAUNCH_NO] as (1 | 2)[]) {
    const mine = notes
      .filter((n) => n.status === 'unspent' && n.amount > 0n && n.kind === KIND.TURBO && n.asset === marketId && n.sub === side)
      .sort((a, b) => (b.amount > a.amount ? 1 : b.amount < a.amount ? -1 : 0));
    for (const tree of [...new Set(mine.map((n) => n.tree))]) {
      const of = mine.filter((n) => n.tree === tree);
      for (let i = 0; i < of.length; i += 2) {
        const pair = of.slice(i, i + 2);
        out.push({ side, tree, notes: pair, units: pair.reduce((s, n) => s + n.amount, 0n) });
      }
    }
  }
  return out;
}

/** Exact decimal mUSDC. */
export function usdc(v: bigint | string): string {
  const x = BigInt(v);
  const a = x < 0n ? -x : x;
  const frac = a % ONE;
  return `${x < 0n ? '-' : ''}${a / ONE}${frac === 0n ? '' : `.${frac.toString().padStart(6, '0').replace(/0+$/, '')}`} mUSDC`;
}
export const pct = (ppm: bigint): string => `${(Number(ppm) / 10_000).toFixed(2)} %`;
export const iso = (t: number | bigint): string => new Date(Number(t) * 1000).toISOString().replace('.000Z', 'Z');
const hours = (s: number) => (s % 86_400 === 0 ? `${s / 86_400} d` : `${(s / 3_600).toFixed(1)} h`);

// ------------------------------------------------------------------ chain, API and state

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const explorer = (sig: string) => `https://explorer.solana.com/tx/${sig}?cluster=devnet`;
const chainNow = async () => (await conn.getBlockTime(await conn.getSlot('confirmed'))) ?? Math.floor(Date.now() / 1000);

function ok(cond: unknown, what: string): asserts cond {
  if (!cond) throw new Error(`check failed: ${what}`);
  console.log(`ok  ${what}`);
}
async function waitFor<T>(what: string, fn: () => Promise<T | null | undefined | false>, timeoutMs = 120_000): Promise<T> {
  const t0 = Date.now();
  for (;;) {
    const v = await fn().catch(() => null);
    if (v) return v;
    if (Date.now() - t0 > timeoutMs) throw new Error(`timed out waiting for ${what}`);
    await sleep(2_000);
  }
}
async function again<T>(what: string, f: () => Promise<T>): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await f();
    } catch (e) {
      const code = (e as { code?: string }).code ?? '';
      if (i >= 8 || !/^rpc_(rate_limited|unavailable)$/.test(code)) throw e;
      console.log(`${what}: ${code}; retry in 10 s`);
      await sleep(10_000);
    }
  }
}
/** An API refusal as a plain Stop: its code, message and details. */
function refused(what: string, e: unknown): never {
  if (!(e instanceof ApiClientError)) throw e;
  const details = e.details === undefined ? '' : ` ${JSON.stringify(e.details)}`;
  throw new Stop(`${what}: the API refused (${e.status} ${e.code}): ${e.message}${details}${e.retryAfter ? `; retry in ${e.retryAfter} s` : ''}`);
}

interface Wallet { name: string; kp: Keypair; usdc: PublicKey; keys: SpendingKeys }
const loaded = new Map<string, Keypair>();
function keypair(name: string): Keypair {
  let kp = loaded.get(name);
  if (!kp) {
    const path = `${KEYS}/devnet-${name}.json`;
    if (!existsSync(path)) throw new Stop(`${path} is missing: this script never creates a keypair`);
    kp = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(path, 'utf8')) as number[]));
    if (name === 'demo-user' && kp.publicKey.toBase58() !== '7dyU4skZiCFd7UgogT2431wKpVoVpvHwaPwurdTqZ5M4') throw new Error('devnet-demo-user.json is not the expected key');
    loaded.set(name, kp);
  }
  return kp;
}
/** The team key that proposes and graduates (public on chain by design). */
const proposer = () => keypair('keeper');
/** A pledging team wallet (never the proposer: `--wallet` takes only PLEDGERS, and the demo checks the keys differ). */
function pledger(name: PledgerName): Wallet {
  const kp = keypair(name);
  return {
    name, kp, usdc: spl.getAssociatedTokenAddressSync(MUSDC, kp.publicKey),
    keys: { ...deriveKeys(ed25519.sign(keyMessageBytes(), kp.secretKey.subarray(0, 32))), origin: origin(kp.publicKey) },
  };
}

interface Row {
  at: string; step: string; marketId: string | null; signature: string; explorer: string; signer: string; cu: number | null; bytes: number;
  /** Private actions: whether a pledger's key or mUSDC account appears anywhere in the transaction (must be false). */
  walletKeyInTx?: boolean; walletUsdcInTx?: boolean;
  error?: string;
}
interface LaunchRecord {
  question: string; metadataHash: string; launch: string; market: string; threshold: string;
  fundingDeadline: number; closeTs: number; resolutionDeadline: number; proposedAt: string;
  graduatedAt?: string; reserves?: string[]; openYesPpm?: string; pledgedYesPpm?: string;
}
interface State { updatedAt: string; launches: Record<string, LaunchRecord>; rows: Row[] }
const state: State = existsSync(STATE_FILE) ? (JSON.parse(readFileSync(STATE_FILE, 'utf8')) as State) : { updatedAt: '', launches: {}, rows: [] };
function save() {
  state.updatedAt = new Date().toISOString();
  writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
}

/** Reads a landed transaction back, records it, and checks that none of `watch` appears in it. */
async function record(step: string, signature: string, marketId: bigint | null, watch: Wallet[] = []): Promise<VersionedTransactionResponse> {
  const tx = await waitFor(`transaction ${signature}`, () => conn.getTransaction(signature, { commitment: 'confirmed', maxSupportedTransactionVersion: 0 }));
  const msg = tx.transaction.message;
  const wire = Buffer.from(msg.serialize());
  const lookups = [...(tx.meta?.loadedAddresses?.writable ?? []), ...(tx.meta?.loadedAddresses?.readonly ?? [])];
  const accounts = [...msg.staticAccountKeys, ...lookups];
  const has = (k: PublicKey) => accounts.some((a) => a.equals(k)) || wire.includes(Buffer.from(k.toBytes()));
  const row: Row = {
    at: new Date().toISOString(), step, marketId: marketId?.toString() ?? null, signature, explorer: explorer(signature),
    signer: msg.staticAccountKeys[0]!.toBase58(), cu: tx.meta?.computeUnitsConsumed ?? null, bytes: wire.length + 1 + 64 * tx.transaction.signatures.length,
  };
  if (watch.length) {
    row.walletKeyInTx = watch.some((w) => has(w.kp.publicKey));
    row.walletUsdcInTx = watch.some((w) => has(w.usdc));
  }
  if (tx.meta?.err) row.error = JSON.stringify(tx.meta.err);
  state.rows.push(row);
  save();
  console.log(`    ${step}: ${explorer(signature)}`);
  if (row.error) throw new Error(`${step} failed on chain: ${row.error}`);
  return tx;
}

async function config(): Promise<ConfigResponse & { venue: NonNullable<ConfigResponse['venue']> }> {
  const cfg = await again('config', () => api.config());
  if (!cfg.venue_deployed || !cfg.venue) throw new Stop('the venue is not deployed or not served by this API');
  if (cfg.venue_program !== VENUE_PROGRAM_ID) throw new Stop(`the API serves venue ${cfg.venue_program}, the SDK builds for ${VENUE_PROGRAM_ID}`);
  return cfg as ConfigResponse & { venue: NonNullable<ConfigResponse['venue']> };
}

async function readLaunch(id: bigint): Promise<L.LaunchAccount | null> {
  const info = await conn.getAccountInfo(launchPda(id), 'confirmed');
  if (!info) return null;
  if (!info.owner.equals(VENUE)) throw new Stop(`${launchPda(id).toBase58()} is not a venue account`);
  return L.decodeLaunch(info.data);
}
async function launchOrStop(id: bigint): Promise<L.LaunchAccount> {
  const l = await readLaunch(id);
  if (!l) throw new Stop(`no launch of market ${id} on chain (${launchPda(id).toBase58()})`);
  return l;
}
function describe(l: L.LaunchAccount, now: number): string {
  const open = L.openYesBps(l.pledged[0], l.pledged[1]);
  return (
    `${L.launchState(l, now)}: Yes ${usdc(l.pledged[0])} · No ${usdc(l.pledged[1])} = ${usdc(L.launchTotal(l))} of ${usdc(l.threshold)}` +
    ` (${(L.progressBps(L.launchTotal(l), l.threshold) / 100).toFixed(2)} %), ${l.pledgeCount} pledge(s), opens at ${open === null ? '–' : `${(open / 100).toFixed(2)} %`} Yes,` +
    ` funding until ${iso(l.fundingDeadline)}`
  );
}

async function solOf(k: PublicKey): Promise<number> {
  return (await conn.getBalance(k, 'confirmed')) / LAMPORTS_PER_SOL;
}
async function publicUsdc(w: Wallet): Promise<bigint> {
  return (await spl.getAccount(conn, w.usdc, 'confirmed').catch(() => null))?.amount ?? 0n;
}

/** The pool's leaves and spent nullifiers, fetched once per step and scanned per wallet. */
async function pool(): Promise<{ trees: TreeSet; leaves: ReturnType<typeof toWalletLeaves>; spent: string[] }> {
  const raw: TreeLeaf[] = await again('trees', () => api.allTrees());
  const leaves = toWalletLeaves(raw);
  const spent = (await again('nullifiers', () => api.allNullifiers())).nullifiers;
  return { trees: TreeSet.fromLeaves(leaves), leaves, spent };
}
async function sync(w: Wallet, p?: Awaited<ReturnType<typeof pool>>) {
  const q = p ?? (await pool());
  return { trees: q.trees, notes: scanNotes(w.keys, q.leaves, { spent: q.spent }) };
}

/** Simulates public instructions unsigned (the dry run of a propose or a graduation). */
async function simulate(what: string, ixs: TransactionInstruction[], payer: PublicKey) {
  const { blockhash } = await conn.getLatestBlockhash('confirmed');
  const msg = new TransactionMessage({ payerKey: payer, recentBlockhash: blockhash, instructions: ixs }).compileToV0Message();
  const r = await conn.simulateTransaction(new VersionedTransaction(msg), { sigVerify: false, replaceRecentBlockhash: true, commitment: 'confirmed' });
  if (!r.value.err) {
    console.log(`ok  simulated ${what}: succeeds, ${r.value.unitsConsumed ?? '?'} CU`);
    return;
  }
  console.log(`--  simulated ${what}: fails with ${JSON.stringify(r.value.err)}`);
  for (const line of (r.value.logs ?? []).slice(-8)) console.log(`      ${line}`);
}

// ------------------------------------------------------------------ deposits

interface Funding {
  wallet: Wallet;
  needed: bigint;
  /** The deposit to make first; null when the private balance covers `needed` (or when it cannot be made). */
  deposit: bigint | null;
  /** What the wallet lacks for that deposit, in words; null when nothing. */
  shortfall: string | null;
}
interface DepositBounds { minDeposit: bigint; maxDeposit: bigint }

/**
 * Whether `w`'s private USDC covers `needed` in one action (one or two notes of one tree), else the deposit it takes:
 * sized for `needed + headroom`, so a fee that rises before the last pledge does not need a second deposit.
 */
async function fundingOf(w: Wallet, needed: bigint, b: DepositBounds, p?: Awaited<ReturnType<typeof pool>>, headroom = 0n): Promise<Funding> {
  const { notes } = await sync(w, p);
  if (selectInputs(notes, USDC, needed).status === 'ready') return { wallet: w, needed, deposit: null, shortfall: null };
  const [pub, sol] = await Promise.all([publicUsdc(w), solOf(w.kp.publicKey)]);
  const floor = needed + headroom > b.minDeposit ? needed + headroom : b.minDeposit;
  let deposit = depositAmount(floor, pub);
  const lacks: string[] = [];
  if (deposit === null) {
    const want = ceilTo(floor, ONE);
    lacks.push(`${usdc(want - pub)} more public mUSDC (it holds ${usdc(pub)}; the deposit is ${usdc(want)})`);
  } else if (deposit > b.maxDeposit) {
    lacks.push(`a deposit of ${usdc(deposit)} is above the pool's max deposit ${usdc(b.maxDeposit)}`);
    deposit = null;
  }
  if (sol < MIN_SOL) lacks.push(`${(MIN_SOL - sol).toFixed(4)} SOL more for the deposit's fees (it holds ${sol.toFixed(4)} SOL)`);
  const shortfall = lacks.length ? `wallet ${w.name} (${w.kp.publicKey.toBase58()}) needs ${lacks.join(' and ')}` : null;
  return { wallet: w, needed, deposit, shortfall };
}

const depositBounds = (cfg: ConfigResponse): DepositBounds => ({
  minDeposit: BigInt(cfg.caps?.min_deposit ?? '0'),
  maxDeposit: cfg.caps ? BigInt(cfg.caps.max_deposit) : 1n << 62n,
});

/** A public, screened deposit of `amount` from `w` into one private note (the one public step of a pledger). */
async function deposit(w: Wallet, amount: bigint, o: { dry: boolean }) {
  console.log(`>>  deposit ${usdc(amount)} from ${w.name} (${w.kp.publicKey.toBase58()}) into the pool: public and screened, signed by the wallet`);
  if (o.dry) {
    console.log('    dry run: not sent');
    return;
  }
  const cfg = await config();
  const screen = await again('screen', () => api.screen(w.kp.publicKey.toBase58())).catch((e: unknown) => refused('screening', e));
  const dep = prepareDeposit(w.keys, amount);
  const tx = new Transaction().add(
    ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }),
    screeningInstruction({ signer: screen.signer, signature: hexToBytes(screen.signature), subject: w.kp.publicKey, expiresAt: BigInt(screen.expires_at), cluster: screen.cluster }),
    ix.deposit({ depositor: w.kp.publicKey, usdcMint: MUSDC, activeTree: cfg.active_tree, amount: dep.amount, inner: dep.innerBytes, memo: dep.memo }) as TransactionInstruction,
  );
  const sig = await sendAndConfirmTransaction(conn, tx, [w.kp], { commitment: 'confirmed', maxRetries: 5 });
  const t = await record(`deposit ${usdc(amount)} (public by design)`, sig, null);
  const d = eventsFromTransaction(t).find((e) => e.name === 'Deposited');
  ok(d && d.name === 'Deposited', 'deposit: Deposited event');
  await waitFor('the indexer to serve the deposit', async () => (await api.treeRoot()).next_index > Number(d.index));
}

/** Deposits for `w` only when its private balance cannot cover `needed`; a shortfall stops before anything is sent. */
async function ensureFunded(w: Wallet, needed: bigint, o: { dry: boolean }): Promise<'covered' | 'deposited' | 'would-deposit'> {
  const f = await fundingOf(w, needed, depositBounds(await config()));
  if (f.shortfall) throw new Stop(`${f.shortfall}. Fund it, then run this again (no faucet is called from here).`);
  if (f.deposit === null) {
    console.log(`ok  ${w.name}'s private mUSDC covers ${usdc(needed)}: no deposit`);
    return 'covered';
  }
  console.log(`..  ${w.name}'s private mUSDC does not cover ${usdc(needed)} in one action: it deposits ${usdc(f.deposit)} first`);
  await deposit(w, f.deposit, o);
  return o.dry ? 'would-deposit' : 'deposited';
}

// ------------------------------------------------------------------ private actions

interface PrivateAction {
  step: string;
  w: Wallet;
  action: typeof ACTION.TURBO_BET | typeof ACTION.TURBO_CLAIM;
  side: 1 | 2;
  /** The venue account: the Launch (pledge, withdrawal) or the Market (exit). */
  venue: PublicKey;
  marketId: bigint;
  notes: OwnedNote[];
  outAmount: bigint;
  q: QuoteResponse;
  /** Wallets that must not appear in the relayed transaction. */
  watch: Wallet[];
  /** The pool's trees as of now (the notes' tree gives the Merkle paths). */
  trees: TreeSet;
}

/** Plan → (prove → relay → read back). The relayed transaction is the relayer's: no watched wallet may appear in it. */
async function privately(a: PrivateAction, o: { dry: boolean }): Promise<VersionedTransactionResponse | null> {
  const cfg = await config();
  const fee = BigInt(a.q.relayer_fee);
  const plan = planTransact({
    keys: a.w.keys, tree: a.trees.get(a.notes[0]!.tree), notes: a.notes, action: a.action, side: a.side, market: a.venue, marketId: a.marketId,
    outAmount: a.outAmount, fee, maxFee: BigInt(cfg.fees.max_fee!), minOutput: 0n, recipient: null, programId: PROGRAM_ID, cluster: CLUSTER,
    feeRecipient: cfg.relayer.fee_account!, validUntil: BigInt(a.q.valid_until_suggested), now: BigInt(await chainNow()),
  });
  const spent = a.notes.reduce((s, n) => s + n.amount, 0n);
  console.log(
    `>>  ${a.step}: relay ${a.action === ACTION.TURBO_BET ? 'TURBO_BET' : 'TURBO_CLAIM'} (${a.action}) side ${a.side} against ${a.venue.toBase58()};` +
      ` out_amount ${a.outAmount}, relayer fee ${fee}, from ${a.notes.length} private note(s) of ${a.w.name} holding ${spent}` +
      ` (change ${plan.change.amount}); mints ${plan.mint ? `(${plan.mint.kind}, ${plan.mint.asset}, ${plan.mint.sub})` : 'nothing'}` +
      ` of ${a.q.expected_output}; valid until ${iso(plan.args.validUntil)}`,
  );
  if (o.dry) {
    console.log('    dry run: planned, not proven, not relayed');
    return null;
  }
  const t0 = Date.now();
  const proof = await proveSpend(plan.built.inputs, ARTIFACTS);
  const res = await again('relay', () => api.relay(toRelayRequest(withProof(plan, proof.proof128), plan.nf1, plan.nf2, a.venue))).catch((e: unknown) => refused(a.step, e));
  ok(res.status === 'confirmed' || res.status === 'sent', `${a.step}: relayed in ${Date.now() - t0} ms`);
  const tx = await record(a.step, res.signature, a.marketId, a.watch);
  const r = state.rows.at(-1)!;
  ok(!cfg.relayer.fee_payer || r.signer === cfg.relayer.fee_payer, `${a.step}: signed by the relayer (${r.signer})`);
  ok(!r.walletKeyInTx && !r.walletUsdcInTx, `${a.step}: no pledger's key or mUSDC account appears anywhere in the transaction`);
  const leaves = eventsFromTransaction(tx).find((e): e is LeavesEvent => e.name === 'Leaves');
  ok(leaves, `${a.step}: Leaves event decoded`);
  await waitFor(`indexer at ${leaves.index + 2n} leaves`, async () => (await api.treeRoot()).next_index >= Number(leaves.index + 2n));
  return tx;
}

/** The venue event of `name` the transaction emitted. */
function venueEvent<E extends VenueEvent>(tx: VersionedTransactionResponse, name: E['name']): E | undefined {
  return parseVenueEvents(tx.meta?.logMessages ?? [], VENUE).find((e): e is E => e.name === name);
}

/**
 * A TURBO_BET quote for a pledge of `amount`: `out_amount = amount + fee` (the fee comes off first, the rest is the
 * pledge). The fee does not depend on the amount, so a second quote settles it.
 */
async function quotePledge(launch: PublicKey, side: 1 | 2, amount: bigint, fee0: bigint): Promise<{ q: QuoteResponse; fee: bigint }> {
  let fee = fee0;
  for (let i = 0; i < 3; i++) {
    const q = await again('quote', () => api.quote({ action: 'turbo_bet', amount: amount + fee, market: launch.toBase58(), side })).catch((e: unknown) => refused('quote', e));
    if (BigInt(q.relayer_fee) === fee) return { q, fee };
    fee = BigInt(q.relayer_fee);
  }
  throw new Stop('the relayer fee kept moving between quotes; try again');
}
async function turboBetFee(cfg: ConfigResponse): Promise<bigint> {
  const fees = await again('fees', () => api.relayerFees()).catch(() => null);
  return BigInt(fees?.actions.turbo_bet?.fee ?? cfg.fees.max_fee ?? '0');
}

async function pledge(id: bigint, side: 1 | 2, amount: bigint, w: Wallet, o: { dry: boolean; watch?: Wallet[] }) {
  if (amount < L.LAUNCH_MIN_PLEDGE) throw new Stop(`a pledge is at least ${usdc(L.LAUNCH_MIN_PLEDGE)}`);
  const cfg = await config();
  const l = await launchOrStop(id);
  const now = await chainNow();
  console.log(`..  launch ${id} ${describe(l, now)}`);
  if (L.launchState(l, now) !== 'funding') throw new Stop(`launch ${id} is ${L.launchState(l, now)}: it takes no pledge`);
  if (cfg.venue.paused.create) throw new Stop('creation is paused on the venue (PAUSE_CREATE): pledges are refused until venue-admin unpause create');
  const launch = launchPda(id);
  // Quote first: a pledge the relayer would refuse costs no deposit.
  let { q, fee } = await quotePledge(launch, side, amount, await turboBetFee(cfg));
  const funding = await ensureFunded(w, amount + fee, o);
  if (funding === 'would-deposit') {
    console.log(`..  quote: ${usdc(amount)} on ${SIDE[side]} for out_amount ${usdc(amount + fee)} (relayer fee ${usdc(fee)})`);
    console.log('    dry run: the plan needs the deposit\'s note; run this again without --dry-run');
    return null;
  }
  if (funding === 'deposited') ({ q, fee } = await quotePledge(launch, side, amount, fee));
  ok(BigInt(q.expected_output) === amount, `quote: ${usdc(amount)} on ${SIDE[side]} for out_amount ${usdc(amount + fee)} (relayer fee ${usdc(fee)})`);
  const { trees, notes } = await sync(w);
  const pick = selectInputs(notes, USDC, amount + fee);
  if (pick.status !== 'ready') throw new Stop(`${w.name}'s private mUSDC no longer covers ${usdc(amount + fee)} in one action (${pick.status})`);
  const tx = await privately(
    {
      step: `pledge ${usdc(amount)} ${SIDE[side]} on launch ${id}`, w, action: ACTION.TURBO_BET, side, venue: launch, marketId: id, notes: pick.notes,
      outAmount: amount + fee, q, watch: o.watch ?? [w], trees,
    },
    o,
  );
  if (!tx) return null;
  const ev = venueEvent<LaunchPledgedEvent>(tx, 'LaunchPledged');
  ok(ev && ev.amount === amount && ev.side === side, `LaunchPledged ${usdc(amount)} on ${SIDE[side]}`);
  console.log(`..  launch ${id} totals now Yes ${usdc(ev.pledged[0]!)} · No ${usdc(ev.pledged[1]!)}`);
  const held = claimGroups((await sync(w)).notes, id).filter((g) => g.side === side).reduce((s, g) => s + g.units, 0n);
  ok(held >= amount, `${w.name} finds its launch note(s) (4, ${id}, ${side}): ${usdc(held)} on ${SIDE[side]}`);
  return tx;
}

/** Every launch note of `id` in `w`, as withdrawals (TURBO_CLAIM on the Launch) or exits (TURBO_CLAIM on the Market). */
async function claimAll(kind: 'withdraw' | 'exit', id: bigint, w: Wallet, o: { dry: boolean }) {
  const l = await launchOrStop(id);
  const now = await chainNow();
  console.log(`..  launch ${id} ${describe(l, now)}`);
  let venue: PublicKey;
  if (kind === 'withdraw') {
    if (l.status === L.LAUNCH_GRADUATED) throw new Stop(`launch ${id} graduated: its notes exit through the market once it is final (exit ${id})`);
    venue = launchPda(id);
  } else {
    if (l.status !== L.LAUNCH_GRADUATED) throw new Stop(`launch ${id} did not graduate: its notes are withdrawn instead (withdraw ${id})`);
    const m = await again('market', () => api.venueMarket(id)).catch((e: unknown) => refused(`market ${id}`, e));
    const phase = m.phase ?? m.status;
    if (phase !== 'resolved' && phase !== 'cancelled') throw new Stop(`market ${id} is ${phase}: a launch note exits once it is resolved or cancelled`);
    console.log(`..  market ${id} is ${phase}${m.winner ? ` (winner ${SIDE[m.winner] ?? m.winner})` : ''}`);
    venue = marketPda(id);
  }
  const first = await sync(w);
  const groups = claimGroups(first.notes, id);
  if (!groups.length) {
    console.log(`--  ${w.name} holds no launch note of market ${id}`);
    return;
  }
  console.log(`..  ${w.name} holds ${groups.map((g) => `${usdc(g.units)} ${SIDE[g.side]}`).join(', ')} of launch ${id} (${groups.length} action(s))`);
  for (const [i, g] of groups.entries()) {
    const what = `${kind} ${usdc(g.units)} ${SIDE[g.side]} of launch ${id}`;
    let q: QuoteResponse;
    try {
      q = await again('quote', () => api.quote({ action: 'turbo_claim', amount: g.units, market: venue.toBase58(), side: g.side }));
    } catch (e) {
      if (e instanceof ApiClientError && e.code === 'proceeds_below_fee') {
        console.log(`--  ${what}: pays no more than the relayer fee; left in the wallet`);
        continue;
      }
      refused(what, e);
    }
    console.log(`..  ${what}: pays ${usdc(q.expected_output)} after the relayer fee ${usdc(q.relayer_fee)}`);
    // Each relay moves the tree: plan every group after the first on the current one.
    const { trees } = i === 0 || o.dry ? first : await sync(w);
    const tx = await privately({ step: what, w, action: ACTION.TURBO_CLAIM, side: g.side, venue, marketId: id, notes: g.notes, outAmount: g.units, q, watch: [w], trees }, o);
    if (!tx) continue;
    if (kind === 'withdraw') {
      const ev = venueEvent<LaunchWithdrawnEvent>(tx, 'LaunchWithdrawn');
      ok(ev && ev.amount === g.units, `LaunchWithdrawn ${usdc(g.units)} on ${SIDE[g.side]}`);
      console.log(`..  launch ${id} totals now Yes ${usdc(ev.pledged[0]!)} · No ${usdc(ev.pledged[1]!)}`);
    } else {
      const ev = venueEvent<LaunchExitedEvent>(tx, 'LaunchExited');
      ok(ev && ev.units === g.units, `LaunchExited ${g.units} units of ${SIDE[g.side]}`);
      console.log(`..  paid: shares ${usdc(ev.sharesPaid)} + LP ${usdc(ev.lpPaid)} (before the relayer fee)`);
    }
  }
}

// ------------------------------------------------------------------ public instructions

interface Proposal {
  doc: VenueMetadata;
  hash: Uint8Array;
  id: bigint;
  threshold: bigint;
  /** The times are taken again when the proposal is sent: the standards check and deposits before it take minutes. */
  timing: { fundingMin: number; close?: string; resolution?: string };
  bounds: TimeBounds;
}

/** The metadata and terms of a launch, checked against the program's bounds; POSTed to the API unless a dry run. */
async function prepareProposal(f: Map<string, string>, o: { dry: boolean }): Promise<Proposal> {
  const question = f.get('question');
  const source = f.get('source');
  if (!question || !source) throw new Stop('--question and --source are required');
  const cfg = await config();
  if (cfg.venue.paused.create) throw new Stop('creation is paused on the venue (PAUSE_CREATE): propose_launch is refused until venue-admin unpause create');
  const category = f.has('category') ? Number(f.get('category')) : undefined;
  const doc = buildMetadata({ question, source, description: f.get('description'), category });
  const hash = metadataHash(doc);
  const id = assetIdFromHash(hash);
  const ct = cfg.venue.close_time;
  const timing = { fundingMin: f.has('funding') ? Number(f.get('funding')) : 60, close: f.get('close'), resolution: f.get('resolution') };
  const bounds: TimeBounds = { closeMinDelay: ct.min_delay_sec, closeMaxDelay: ct.max_delay_sec, minResolutionDelay: ct.min_resolution_delay_sec, maxResolutionDelay: ct.max_resolution_delay_sec };
  const times = launchTimes(await chainNow(), timing, bounds);
  const threshold = parseUsdc(f.get('threshold') ?? '100', '--threshold');
  const min = L.minThreshold(BigInt(cfg.venue.creation_fee));
  if (threshold < min) throw new Stop(`--threshold must be at least ${usdc(min)} (100 mUSDC and 20 × the creation fee ${usdc(cfg.venue.creation_fee)})`);
  console.log(`..  metadata (${metadataBytes(doc).length} bytes, category ${doc.category} ${CATEGORIES[doc.category]}): ${JSON.stringify(doc)}`);
  console.log(`..  hash ${bytesToHex(hash)}, market id ${id}; Launch ${launchPda(id).toBase58()}, Market ${marketPda(id).toBase58()}`);
  console.log(`..  threshold ${usdc(threshold)}; if sent now: funding until ${iso(times.fundingDeadline)}, close ${iso(times.closeTs)}, resolution deadline ${iso(times.resolutionDeadline)}`);
  const [launchInfo, marketInfo] = await Promise.all([conn.getAccountInfo(launchPda(id), 'confirmed'), conn.getAccountInfo(marketPda(id), 'confirmed')]);
  if (launchInfo) throw new Stop(`a launch of this text exists already: ${describe(await launchOrStop(id), await chainNow())} (status ${id} shows it)`);
  if (marketInfo) throw new Stop(`a market of this text exists already (${marketPda(id).toBase58()}): change the text`);
  console.log(`>>  POST /v1/venue/metadata with that document (the server checks the market standards and stores it only if it passes)`);
  if (o.dry) {
    console.log('    dry run: not posted');
    return { doc, hash, id, threshold, timing, bounds };
  }
  let posted;
  try {
    posted = await again('metadata', () => api.postVenueMetadata(doc));
  } catch (e) {
    if (e instanceof ApiClientError && e.code === 'breaks_market_standards') {
      const violated = ((e.details as { violated?: { id: string; title: string; why: string }[] } | undefined)?.violated ?? []);
      throw new Stop(`refused by the market standards, nothing stored or sent: ${e.message}${violated.map((v) => `\n    ${v.id} ${v.title}: ${v.why}`).join('')}`);
    }
    refused('POST /v1/venue/metadata', e);
  }
  ok(posted.hash === bytesToHex(hash) && posted.market_id === id.toString(), `metadata ${posted.created ? 'stored' : 'already stored'} and passed: the API's hash and market id are this script's`);
  return { doc, hash, id, threshold, timing, bounds };
}

/** `propose_launch`, signed and paid by the team key: the proposer is public on chain, so no pledger signs it. */
async function sendProposal(p: Proposal, o: { dry: boolean }) {
  const payer = proposer();
  const sol = await solOf(payer.publicKey);
  const t = launchTimes(await chainNow(), p.timing, p.bounds);
  console.log(
    `>>  propose_launch for market ${p.id}: payer and proposer devnet-keeper.json ${payer.publicKey.toBase58()} (${sol.toFixed(4)} SOL),` +
      ` Launch ${launchPda(p.id).toBase58()}, metadata_hash ${bytesToHex(p.hash)}, threshold ${p.threshold},` +
      ` funding_deadline ${t.fundingDeadline} (${iso(t.fundingDeadline)}), close_ts ${t.closeTs} (${iso(t.closeTs)}),` +
      ` resolution_deadline ${t.resolutionDeadline} (${iso(t.resolutionDeadline)})`,
  );
  const ixn = proposeLaunchIx({
    payer: payer.publicKey, metadataHash: p.hash, closeTs: BigInt(t.closeTs), resolutionDeadline: BigInt(t.resolutionDeadline),
    fundingDeadline: BigInt(t.fundingDeadline), threshold: p.threshold,
  });
  if (o.dry) {
    await simulate('propose_launch', [ixn], payer.publicKey);
    return;
  }
  if (sol < MIN_SOL) throw new Stop(`devnet-keeper.json (${payer.publicKey.toBase58()}) needs ${(MIN_SOL - sol).toFixed(4)} SOL more for the Launch's rent and fees`);
  const sig = await sendAndConfirmTransaction(conn, new Transaction().add(ixn), [payer], { commitment: 'confirmed', maxRetries: 5 });
  await record('propose_launch (public: the team key proposes)', sig, p.id);
  const l = await launchOrStop(p.id);
  ok(
    l.marketId === p.id && l.status === L.LAUNCH_FUNDING && bytesToHex(l.metadataHash) === bytesToHex(p.hash) && l.threshold === p.threshold &&
      l.fundingDeadline === BigInt(t.fundingDeadline) && l.closeTs === BigInt(t.closeTs) && l.resolutionDeadline === BigInt(t.resolutionDeadline) &&
      l.proposer.equals(payer.publicKey),
    `Launch on chain: funding, its terms as sent, proposer ${l.proposer.toBase58()}`,
  );
  state.launches[p.id.toString()] = {
    question: p.doc.question, metadataHash: bytesToHex(p.hash), launch: launchPda(p.id).toBase58(), market: marketPda(p.id).toBase58(),
    threshold: p.threshold.toString(), fundingDeadline: t.fundingDeadline, closeTs: t.closeTs, resolutionDeadline: t.resolutionDeadline,
    proposedAt: new Date().toISOString(),
  };
  save();
  const view = await waitFor('the launch in /v1/venue/launches/:id', () => api.venueLaunch(p.id), 60_000).catch((e: unknown) => {
    console.log(`--  the API does not serve the launch yet: ${(e as Error).message}`);
    return null;
  });
  if (view) {
    console.log(`ok  API: ${view.status}, ${view.listed ? 'listed' : 'NOT listed (the relayer refuses its pledges)'}, standards ${view.standards.status}`);
    if (!view.listed) throw new Stop(`launch ${p.id} is not listed by the API: its relayer takes no pledge to it`);
  }
}

async function graduate(id: bigint, o: { dry: boolean }) {
  const cfg = await config();
  const l = await launchOrStop(id);
  const now = await chainNow();
  console.log(`..  launch ${id} ${describe(l, now)}`);
  const check = L.canGraduate(l, { paused: cfg.venue.paused.bits }, now);
  if (!check.ok) {
    const why: Record<L.GraduateBlock, string> = {
      not_funding: `the launch is ${L.launchState(l, now)}`,
      funding_closed: `the funding deadline passed at ${iso(l.fundingDeadline)}: pledgers withdraw`,
      paused: 'creation is paused on the venue (PAUSE_CREATE)',
      below_threshold: `the pledges are ${usdc(check.needed ?? 0n)} short of the threshold (either side)`,
      side_below_min: `${SIDE[check.side ?? 1]} needs ${usdc(check.needed ?? 0n)} more to hold 5 % of the pledges`,
    };
    throw new Stop(`launch ${id} cannot graduate now: ${why[check.reason]} (${check.reason})`);
  }
  if (await conn.getAccountInfo(marketPda(id), 'confirmed')) throw new Stop(`launch ${id} cannot graduate: a market of its text exists already (market_exists); pledgers withdraw`);
  const g = L.graduation(l.pledged[0], l.pledged[1]);
  const payer = proposer();
  const sol = await solOf(payer.publicKey);
  console.log(
    `>>  graduate_launch for market ${id}: payer devnet-keeper.json ${payer.publicKey.toBase58()} (${sol.toFixed(4)} SOL) pays the Market's rent;` +
      ` expected (SDK twin): launch fee ${usdc(g.launchFee)}, net Yes ${usdc(g.net[0])} · No ${usdc(g.net[1])}, reserves [${g.market.reserves.slice(0, 2).join(', ')}],` +
      ` opening ${pct(openingYesPpm(g.market.reserves))} Yes`,
  );
  const ixn = graduateLaunchIx({ payer: payer.publicKey, marketId: id });
  if (o.dry) {
    await simulate('graduate_launch', [ixn], payer.publicKey);
    return null;
  }
  if (sol < MIN_SOL) throw new Stop(`devnet-keeper.json (${payer.publicKey.toBase58()}) needs ${(MIN_SOL - sol).toFixed(4)} SOL more for the Market's rent and fees`);
  const sig = await sendAndConfirmTransaction(conn, new Transaction().add(ixn), [payer], { commitment: 'confirmed', maxRetries: 5 });
  const tx = await record('graduate_launch (public)', sig, id);
  const ev = venueEvent<LaunchGraduatedEvent>(tx, 'LaunchGraduated');
  ok(ev, 'LaunchGraduated event decoded');
  ok(
    ev.reserves.every((r, i) => r === g.market.reserves[i]) && ev.launchFee === g.launchFee && ev.gross[0] === l.pledged[0] && ev.gross[1] === l.pledged[1],
    `the chain's graduation is the SDK twin's: reserves [${ev.reserves.slice(0, 2).join(', ')}], launch fee ${usdc(ev.launchFee)}`,
  );
  const info = await conn.getAccountInfo(marketPda(id), 'confirmed');
  ok(info, `Market ${marketPda(id).toBase58()} exists`);
  const rate = L.marketLaunchLpRate(info.data);
  ok(rate[0] === g.market.launchLpRate[0] && rate[1] === g.market.launchLpRate[1], `Market.launch_lp_rate [${rate.join(', ')}] is the twin's`);
  const opening = openingYesPpm(ev.reserves);
  const pledged = pledgedYesPpm(l.pledged[0], l.pledged[1]);
  console.log(
    `ok  opening Yes price ${pct(opening)} from the reserves (r_No / (r_Yes + r_No) = ${ev.reserves[1]} / ${ev.reserves[0]! + ev.reserves[1]!});` +
      ` pledged Y/A ${pct(pledged)} (${usdc(l.pledged[0])} of ${usdc(L.launchTotal(l))}); difference ${((Number(opening) - Number(pledged)) / 100).toFixed(2)} bp`,
  );
  const r = state.launches[id.toString()];
  if (r) {
    Object.assign(r, { graduatedAt: new Date().toISOString(), reserves: ev.reserves.slice(0, 2).map(String), openYesPpm: opening.toString(), pledgedYesPpm: pledged.toString() });
    save();
  }
  const m = await waitFor('the market in /v1/venue/markets/:id', () => api.venueMarket(id), 60_000).catch(() => null);
  if (m) console.log(`ok  API market ${id}: ${m.phase ?? m.status}, prices ${m.prices.map((x) => `${(x * 100).toFixed(2)} %`).join(' / ')}, reserves ${m.reserves.join(' / ')}`);
  else console.log('--  the API does not serve the market yet');
  return { g, opening, pledged };
}

// ------------------------------------------------------------------ status and demo

function launchLine(v: VenueLaunch): string {
  const open = v.open_yes_bps === null ? '–' : `${(v.open_yes_bps / 100).toFixed(2)} % Yes`;
  const grad = v.can_graduate
    ? 'can graduate now'
    : `graduation: ${v.graduate_reason ?? '–'}${v.graduate_needed ? ` (${usdc(v.graduate_needed)} more${v.graduate_side ? ` on ${SIDE[v.graduate_side]}` : ''})` : ''}`;
  return (
    `${v.market_id} ${v.status}${v.listed ? '' : ' (unlisted)'} | Yes ${usdc(v.pledged_yes)} · No ${usdc(v.pledged_no)} of ${usdc(v.threshold)}` +
    ` (${(v.progress_bps / 100).toFixed(2)} %) | opens ${open} | ${v.pledge_count} pledge(s) | funding until ${iso(v.funding_deadline)} | ${grad}` +
    ` | ${(v.metadata?.question ?? '(no metadata)').slice(0, 80)}`
  );
}

async function status(ref?: string) {
  if (ref) {
    const v = await again('launch', () => api.venueLaunch(ref)).catch((e: unknown) => refused(`launch ${ref}`, e));
    console.log(launchLine(v));
    console.log(JSON.stringify(v, null, 2));
    if (v.status === 'graduated') {
      const m = await again('market', () => api.venueMarket(v.market_id)).catch((e: unknown) => refused(`market ${v.market_id}`, e));
      console.log(`market ${m.market_id}: ${m.phase ?? m.status}${m.winner ? `, winner ${SIDE[m.winner] ?? m.winner}` : ''}, prices ${m.prices.map((x) => `${(x * 100).toFixed(2)} %`).join(' / ')}, reserves ${m.reserves.join(' / ')}, trades ${m.trades}`);
    }
    return;
  }
  const r = await again('launches', () => api.venueLaunches({ limit: 200 })).catch((e: unknown) => refused('GET /v1/venue/launches', e));
  console.log(`${r.count} listed launch(es)`);
  for (const v of r.launches) console.log(launchLine(v));
  // Launches this script proposed that the API does not list (unlisted, hidden or not stored).
  const listed = new Set(r.launches.map((v) => v.market_id));
  for (const id of Object.keys(state.launches).filter((k) => !listed.has(k))) {
    const v = await api.venueLaunch(id).catch(() => null);
    console.log(v ? launchLine(v) : `${id} (proposed by this script; the API does not serve it)`);
  }
}

async function demo(f: Map<string, string>, o: { dry: boolean }) {
  const cfg = await config();
  const threshold = parseUsdc(f.get('threshold') ?? '100', '--threshold');
  const plan = demoPledges(threshold);
  const ws = new Map(PLEDGERS.map((n) => [n, pledger(n)] as const));
  const keys = [proposer().publicKey, ...[...ws.values()].map((w) => w.kp.publicKey)].map((k) => k.toBase58());
  ok(new Set(keys).size === keys.length, `four distinct keys: proposer ${keys[0]}, pledgers ${PLEDGERS.map((n, i) => `${n} ${keys[i + 1]}`).join(', ')}`);
  const yes = plan.filter((p) => p.side === 1).reduce((s, p) => s + p.amount, 0n);
  const no = plan.filter((p) => p.side === 2).reduce((s, p) => s + p.amount, 0n);
  const g = L.graduation(yes, no);
  console.log(`..  the plan: ${plan.map((p) => `${p.wallet} ${usdc(p.amount)} ${SIDE[p.side]}`).join(' · ')}`);
  console.log(`..  Y ${usdc(yes)}, N ${usdc(no)} of ${usdc(threshold)}: opens at ${pct(openingYesPpm(g.market.reserves))} Yes (Y/A ${pct(pledgedYesPpm(yes, no))}), launch fee ${usdc(g.launchFee)}`);

  // Preflight, read only: every shortfall is reported before anything is posted or sent.
  // A wallet deposits only when its private mUSDC cannot cover its pledges at today's fee; a deposit it does make is
  // sized for max_fee per pledge, so a fee that moves mid-demo never needs a second one.
  const fee = await turboBetFee(cfg);
  const maxFee = BigInt(cfg.fees.max_fee ?? '0');
  const p = await pool();
  const bounds = depositBounds(cfg);
  const fundings = await Promise.all(
    [...ws.values()].map((w) => {
      const mine = plan.filter((x) => x.wallet === w.name);
      const headroom = maxFee > fee ? BigInt(mine.length) * (maxFee - fee) : 0n;
      return fundingOf(w, mine.reduce((s, x) => s + x.amount + fee, 0n), bounds, p, headroom);
    }),
  );
  const shortfalls = fundings.flatMap((x) => (x.shortfall ? [x.shortfall] : []));
  const sol = await solOf(proposer().publicKey);
  if (sol < MIN_SOL) shortfalls.push(`devnet-keeper.json (${proposer().publicKey.toBase58()}) needs ${(MIN_SOL - sol).toFixed(4)} SOL more for the Launch's and the Market's rent`);
  if (shortfalls.length) throw new Stop(`not enough funds for the demo; nothing was posted or sent:\n  ${shortfalls.join('\n  ')}\nFund them, then run the demo again (no faucet is called from here).`);
  for (const x of fundings) console.log(`ok  ${x.wallet.name}: needs ${usdc(x.needed)} private; ${x.deposit === null ? 'covered, no deposit' : `deposits ${usdc(x.deposit)} first`}`);

  const firstRow = state.rows.length;
  const proposal = await prepareProposal(f, o);
  for (const x of fundings) if (x.deposit !== null) await deposit(x.wallet, x.deposit, o);
  await sendProposal(proposal, o);
  const id = proposal.id;
  if (o.dry) {
    console.log(`..  the pledges are quoted and planned once the launch exists: after propose, run pledge ${id} yes|no <mUSDC> --wallet <name> --dry-run`);
    for (const x of plan) console.log(`>>  pledge ${usdc(x.amount)} ${SIDE[x.side]} from ${x.wallet}: TURBO_BET out_amount ≈ ${usdc(x.amount + fee)} (fee ≈ ${usdc(fee)})`);
    console.log('>>  graduate_launch, signed by devnet-keeper.json');
    return;
  }
  for (const x of plan) await pledge(id, x.side, x.amount, ws.get(x.wallet)!, { dry: false, watch: [...ws.values()] });
  const l = await launchOrStop(id);
  if (l.pledged[0] !== yes || l.pledged[1] !== no) console.log(`--  the launch holds Yes ${usdc(l.pledged[0])} · No ${usdc(l.pledged[1])}, not only this demo's pledges`);
  const grad = await graduate(id, o);
  if (!grad) return;

  console.log(`\nlaunch ${id}: ${proposal.doc.question}`);
  console.log(`  Launch ${launchPda(id).toBase58()} → Market ${marketPda(id).toBase58()}`);
  console.log(`  pledged Yes ${usdc(l.pledged[0])} · No ${usdc(l.pledged[1])} = ${usdc(L.launchTotal(l))} (threshold ${usdc(threshold)}); launch fee ${usdc(grad.g.launchFee)}`);
  console.log(`  opening Yes ${pct(grad.opening)} from the reserves vs Y/A ${pct(grad.pledged)}`);
  console.log('  positions with no trading after the launch (SDK twin):');
  for (const w of ws.values()) {
    const mine = plan.filter((x) => x.wallet === w.name);
    const shares = mine.map((x) => `${usdc(L.pledgeShares(x.amount))} ${SIDE[x.side]} shares`).join(' + ');
    const lp = mine.reduce((s, x) => s + L.pledgeLp(x.amount, grad.g.market.launchLpRate[x.side - 1]!), 0n);
    const ifYes = mine.reduce((s, x) => s + payoutIf(grad.g, x.side, x.amount, 1), 0n);
    const ifNo = mine.reduce((s, x) => s + payoutIf(grad.g, x.side, x.amount, 2), 0n);
    console.log(`    ${w.name}: ${shares} + ${lp} LP units → ${usdc(ifYes)} if Yes, ${usdc(ifNo)} if No`);
  }
  console.log('\nstep | signer | pledger key / mUSDC acct in tx | CU | bytes | explorer');
  for (const r of state.rows.slice(firstRow)) {
    console.log(`${r.step} | ${r.signer.slice(0, 6)}… | ${r.walletKeyInTx ?? '-'} / ${r.walletUsdcInTx ?? '-'} | ${r.cu} | ${r.bytes} | ${r.explorer}`);
  }
  console.log(JSON.stringify({ venueLaunchDemo: 'passed', marketId: id.toString(), report: STATE_FILE }));
}

// ------------------------------------------------------------------ CLI

const USAGE = `usage: venue-launch <command> [--dry-run]
  propose --question "…" --source <url> [--description "…"] [--category 1-8] [--threshold <mUSDC>] [--funding <minutes>] [--close <ISO|+hours>] [--resolution <ISO|+hours>]
  pledge <market id> yes|no <mUSDC> --wallet ${PLEDGERS.join('|')}
  withdraw <market id> --wallet <name>
  graduate <market id>
  exit <market id> --wallet <name>
  status [<market id>]
  demo --question "…" --source <url> [propose's options]`;
const PROPOSE_FLAGS = ['question', 'source', 'description', 'category', 'threshold', 'funding', 'close', 'resolution', 'dry-run'];

function only(flags: Map<string, string>, allowed: string[], cmd: string) {
  for (const k of flags.keys()) if (!allowed.includes(k)) throw new Stop(`${cmd} takes no --${k}`);
}

async function main(argv: string[]) {
  const { pos, flags } = parseArgs(argv);
  const [cmd, ...rest] = pos;
  const o = { dry: flags.has('dry-run') };
  if (o.dry) console.log('dry run: nothing is posted, signed, proven or relayed');
  switch (cmd) {
    case 'propose':
      only(flags, PROPOSE_FLAGS, cmd);
      return sendProposal(await prepareProposal(flags, o), o);
    case 'pledge': {
      only(flags, ['wallet', 'dry-run'], cmd);
      const [id, side, amount] = rest;
      if (amount === undefined) throw new Stop(USAGE);
      return pledge(parseMarketId(id), parseSide(side), parseUsdc(amount), pledger(parsePledger(flags.get('wallet'))), o);
    }
    case 'withdraw':
    case 'exit':
      only(flags, ['wallet', 'dry-run'], cmd);
      return claimAll(cmd, parseMarketId(rest[0]), pledger(parsePledger(flags.get('wallet'))), o);
    case 'graduate':
      only(flags, ['dry-run'], cmd);
      return graduate(parseMarketId(rest[0]), o);
    case 'status':
      only(flags, ['dry-run'], cmd);
      return status(rest[0]);
    case 'demo':
      only(flags, PROPOSE_FLAGS, cmd);
      return demo(flags, o);
    case 'help':
    case undefined:
      console.log(USAGE);
      if (cmd === undefined) process.exitCode = 1;
      return;
    default:
      throw new Stop(`unknown command ${cmd}\n${USAGE}`);
  }
}

main(process.argv.slice(2))
  .catch((e) => {
    console.error(e instanceof Stop ? e.message : e instanceof Error ? e.stack ?? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => terminateProver());
