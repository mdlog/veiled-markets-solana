// The keeper's configuration, from the environment. Every value is validated; a bad value stops the service with a
// message naming the variable (never its content when it is a path to key material). The keypair is read by path,
// checked for shape, and never printed.
import { readFileSync, statSync } from 'node:fs';
import { Keypair, PublicKey } from '@solana/web3.js';
import { type Level, parseLevel } from './log.js';
import { validSymbol } from './venue.js';

export const DEFAULT_RPC_URL = 'https://api.devnet.solana.com';
export const DEFAULT_PROGRAM_ID = '8SBHdDfBtEo9BniaiM7oi5gJFdVK2W5rZxYBjnknqNos';
export const DEFAULT_PORT = 18792;
export const HOST = '127.0.0.1';
/** Micro-lamports per compute unit. */
export const DEFAULT_PRIORITY_FEE = 10_000;
export const MAX_PRIORITY_FEE = 1_000_000;
/** RPC requests per 10 s this keeper allows itself (the public devnet endpoint allows 100 per IP, shared). */
export const DEFAULT_RPC_BUDGET = 40;
/** The AI agent's defaults: the API (services/api PORT) and the resolver (services/resolver PORT) on this host. */
export const DEFAULT_API_URL = 'http://127.0.0.1:8787';
export const DEFAULT_RESOLVER_URL = 'http://127.0.0.1:18791';
/** The launch graduation crank's period (KEEPER_GRADUATE_EVERY_S), seconds. */
export const DEFAULT_GRADUATE_EVERY_S = 15;

/**
 * The AI judge and voter (EVIDENCE-DESIGN §5), behind AI_AGENT=1. The key (AI_JUDGE_KEYPAIR, the judge the pots name
 * and the voter, one key) and the token file (AI_INTERNAL_TOKEN_FILE: x-evidence-token for the API's internal routes
 * and x-internal-token for the resolver's) are read by path, never printed.
 */
export type AiAgentConfig =
  | { enabled: false }
  | {
    enabled: true; judgeKeypairPath: string; tokenFile: string; apiUrl: string; resolverUrl: string;
    /** TEAM_VOTER_KEYPAIRS: the team voters' key files (team-voter.ts), comma-separated, at most 3; empty = off. */
    teamVoterKeypairPaths: string[];
  };

export interface KeeperConfig {
  rpcUrl: string;
  wsUrl: string | undefined;
  keypairPath: string | undefined;
  programId: PublicKey;
  /** Only these symbols, when set (KEEPER_SYMBOLS). */
  symbols: string[] | null;
  dryRun: boolean;
  port: number;
  host: string;
  priorityFeeMicroLamports: number;
  rpcRequestsPer10s: number;
  logLevel: Level;
  ai: AiAgentConfig;
  /** The launch graduation crank (launches.ts): on unless KEEPER_GRADUATE=0, every KEEPER_GRADUATE_EVERY_S. */
  graduate: { enabled: boolean; everySec: number };
  /**
   * The evidence pot opener (pot-opener.ts), on when POT_OPENER_KEYPAIR names the venue admin's key file: the same
   * settings as its own process (loadPotOpenerConfig), the listed markets read from VEILED_API_URL.
   */
  pots: { enabled: false } | ({ enabled: true } & PotOpenerSettings);
}

/** What the pot opener needs besides the connection: its key, the API, the period and the terms. */
export type PotOpenerSettings = Pick<
  PotOpenerConfig,
  'keypairPath' | 'apiUrl' | 'everySec' | 'judge' | 'stake' | 'subsidy' | 'minWindowSec' | 'perRound' | 'perDay' | 'reserve' | 'minLamports'
> & { keypairPath: string };

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

function intIn(env: NodeJS.ProcessEnv, name: string, fallback: number, min: number, max: number): number {
  const v = env[name];
  if (v === undefined || v.trim() === '') return fallback;
  if (!/^\d+$/.test(v.trim())) throw new ConfigError(`${name} must be an integer`);
  const n = Number(v.trim());
  if (n < min || n > max) throw new ConfigError(`${name} must be between ${min} and ${max}`);
  return n;
}

function url(env: NodeJS.ProcessEnv, name: string, protocols: string[]): string | undefined {
  const v = env[name]?.trim();
  if (!v) return undefined;
  let u: URL;
  try {
    u = new URL(v);
  } catch {
    throw new ConfigError(`${name} is not a URL`);
  }
  // The URL may carry an API key (Helius): name the variable, never echo it.
  if (!protocols.includes(u.protocol)) throw new ConfigError(`${name} must use ${protocols.join(' or ')}`);
  return v;
}

function flag(env: NodeJS.ProcessEnv, name: string, fallback = false): boolean {
  const v = env[name]?.trim().toLowerCase();
  if (v === undefined || v === '') return fallback;
  if (v === '0' || v === 'false' || v === 'no') return false;
  if (v === '1' || v === 'true' || v === 'yes') return true;
  throw new ConfigError(`${name} must be 1 or 0`);
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): KeeperConfig {
  const dryRun = flag(env, 'KEEPER_DRY_RUN');
  const keypairPath = env.KEEPER_KEYPAIR_PATH?.trim() || undefined;
  if (!keypairPath && !dryRun) throw new ConfigError('KEEPER_KEYPAIR_PATH is required (or set KEEPER_DRY_RUN=1)');
  let programId: PublicKey;
  try {
    programId = new PublicKey(env.VENUE_PROGRAM_ID?.trim() || DEFAULT_PROGRAM_ID);
  } catch {
    throw new ConfigError('VENUE_PROGRAM_ID is not a base58 public key');
  }
  let symbols: string[] | null = null;
  const list = env.KEEPER_SYMBOLS?.trim();
  if (list) {
    symbols = [...new Set(list.split(',').map((s) => s.trim()).filter(Boolean))];
    const bad = symbols.filter((s) => !validSymbol(s));
    if (bad.length) throw new ConfigError(`KEEPER_SYMBOLS has invalid symbols: ${bad.map((s) => JSON.stringify(s)).join(', ')}`);
    if (!symbols.length) symbols = null;
  }
  let ai: AiAgentConfig = { enabled: false };
  if (flag(env, 'AI_AGENT')) {
    const judgeKeypairPath = env.AI_JUDGE_KEYPAIR?.trim();
    if (!judgeKeypairPath) throw new ConfigError('AI_JUDGE_KEYPAIR is required with AI_AGENT=1');
    const tokenFile = env.AI_INTERNAL_TOKEN_FILE?.trim();
    if (!tokenFile) throw new ConfigError('AI_INTERNAL_TOKEN_FILE is required with AI_AGENT=1');
    ai = {
      enabled: true,
      judgeKeypairPath,
      teamVoterKeypairPaths: teamVoterPaths(env),
      tokenFile,
      apiUrl: url(env, 'VEILED_API_URL', ['https:', 'http:']) ?? DEFAULT_API_URL,
      resolverUrl: url(env, 'AI_RESOLVER_URL', ['https:', 'http:']) ?? DEFAULT_RESOLVER_URL,
    };
  }
  return {
    rpcUrl: url(env, 'RPC_URL', ['https:', 'http:']) ?? DEFAULT_RPC_URL,
    wsUrl: url(env, 'RPC_WS_URL', ['wss:', 'ws:']),
    keypairPath,
    programId,
    symbols,
    dryRun,
    port: intIn(env, 'KEEPER_PORT', DEFAULT_PORT, 1, 65_535),
    host: HOST,
    priorityFeeMicroLamports: intIn(env, 'KEEPER_PRIORITY_FEE', DEFAULT_PRIORITY_FEE, 0, MAX_PRIORITY_FEE),
    rpcRequestsPer10s: intIn(env, 'KEEPER_RPC_PER_10S', DEFAULT_RPC_BUDGET, 5, 100),
    logLevel: parseLevel(env.LOG_LEVEL),
    ai,
    graduate: {
      enabled: flag(env, 'KEEPER_GRADUATE', true),
      everySec: intIn(env, 'KEEPER_GRADUATE_EVERY_S', DEFAULT_GRADUATE_EVERY_S, 5, 600),
    },
    pots: potSettings(env),
  };
}

function potSettings(env: NodeJS.ProcessEnv): KeeperConfig['pots'] {
  const keypairPath = env.POT_OPENER_KEYPAIR?.trim();
  if (!keypairPath) return { enabled: false };
  const c = loadPotOpenerConfig(env);
  return {
    enabled: true, keypairPath, apiUrl: c.apiUrl, everySec: c.everySec, judge: c.judge, stake: c.stake, subsidy: c.subsidy,
    minWindowSec: c.minWindowSec, perRound: c.perRound, perDay: c.perDay, reserve: c.reserve, minLamports: c.minLamports,
  };
}

/** A token from a file: trimmed, at least 16 characters, no whitespace. Errors name the variable, never the token. */
export function readTokenFile(path: string, name: string): string {
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch {
    throw new ConfigError(`${name}: file not found or not readable`);
  }
  const token = raw.trim();
  if (token.length < 16 || /\s/.test(token)) throw new ConfigError(`${name}: the file must hold one token of at least 16 characters`);
  return token;
}

/**
 * Reads a Solana CLI keypair file (a JSON array of 64 bytes). Errors name the variable (`name`), never the content.
 * `warn` receives a note when the file is readable by group or others.
 */
function teamVoterPaths(env: NodeJS.ProcessEnv): string[] {
  const paths = (env.TEAM_VOTER_KEYPAIRS ?? '').split(',').map((p) => p.trim()).filter(Boolean);
  if (paths.length > 3) throw new ConfigError('TEAM_VOTER_KEYPAIRS names at most 3 key files');
  if (new Set(paths).size !== paths.length) throw new ConfigError('TEAM_VOTER_KEYPAIRS names a key file twice');
  return paths;
}

export function readKeypair(path: string, warn: (msg: string) => void = () => {}, name = 'KEEPER_KEYPAIR_PATH'): Keypair {
  let st;
  try {
    st = statSync(path);
  } catch {
    throw new ConfigError(`${name}: file not found or not readable`);
  }
  if (!st.isFile()) throw new ConfigError(`${name}: not a regular file`);
  if (st.size > 4_096) throw new ConfigError(`${name}: file is too large for a keypair`);
  if ((st.mode & 0o077) !== 0) warn(`${name} is readable by group or others (chmod 600 it)`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    throw new ConfigError(`${name}: not a JSON keypair file`);
  }
  if (!Array.isArray(parsed) || parsed.length !== 64 || !parsed.every((b) => Number.isInteger(b) && b >= 0 && b <= 255)) {
    throw new ConfigError(`${name}: expected a JSON array of 64 bytes`);
  }
  const secret = Uint8Array.from(parsed as number[]);
  try {
    return Keypair.fromSecretKey(secret);
  } catch {
    throw new ConfigError(`${name}: the secret key does not match its public half`);
  } finally {
    parsed.fill(0);
  }
}

/** The devnet AI key, the judge every pot names (scripts/devnet/evidence-pots.mts AI_JUDGE, the app's VITE_AI_VOTER). */
export const DEFAULT_POT_JUDGE = '2W4b5Vx3xyaBPsTTsiUBn12aUWxke2zqvcc2krvFi7VQ';
/** The public API the pot opener reads the listed markets from. */
export const DEFAULT_PUBLIC_API_URL = 'https://veiledmarkets.xyz';

/**
 * The evidence pot opener (pot-opener.ts, pot-opener-main.ts): its own process, signed by the venue admin's key
 * (POT_OPENER_KEYPAIR, read by path, never printed). Amounts are in mUSDC (up to 6 decimals).
 */
export interface PotOpenerConfig {
  rpcUrl: string;
  keypairPath: string | undefined;
  programId: PublicKey;
  apiUrl: string;
  dryRun: boolean;
  priorityFeeMicroLamports: number;
  rpcRequestsPer10s: number;
  logLevel: Level;
  everySec: number;
  judge: PublicKey;
  stake: bigint;
  subsidy: bigint;
  minWindowSec: number;
  perRound: number;
  perDay: number;
  reserve: bigint;
  minLamports: number;
}

function micro(env: NodeJS.ProcessEnv, name: string, fallback: bigint, min: bigint): bigint {
  const v = env[name]?.trim();
  if (!v) return fallback;
  if (!/^\d+(\.\d{1,6})?$/.test(v)) throw new ConfigError(`${name} must be a mUSDC amount (up to 6 decimals)`);
  const [w, f = ''] = v.split('.');
  const out = BigInt(w!) * 1_000_000n + BigInt(f.padEnd(6, '0'));
  if (out < min) throw new ConfigError(`${name} must be at least ${Number(min) / 1e6}`);
  return out;
}

export function loadPotOpenerConfig(env: NodeJS.ProcessEnv = process.env): PotOpenerConfig {
  const dryRun = flag(env, 'KEEPER_DRY_RUN');
  const keypairPath = env.POT_OPENER_KEYPAIR?.trim() || undefined;
  if (!keypairPath && !dryRun) throw new ConfigError('POT_OPENER_KEYPAIR is required (the venue admin key; or set KEEPER_DRY_RUN=1)');
  const pubkey = (name: string, fallback: string): PublicKey => {
    try {
      return new PublicKey(env[name]?.trim() || fallback);
    } catch {
      throw new ConfigError(`${name} is not a base58 public key`);
    }
  };
  const sol = env.POT_MIN_SOL?.trim();
  if (sol && !/^\d+(\.\d{1,9})?$/.test(sol)) throw new ConfigError('POT_MIN_SOL must be a SOL amount');
  return {
    rpcUrl: url(env, 'RPC_URL', ['https:', 'http:']) ?? DEFAULT_RPC_URL,
    keypairPath,
    programId: pubkey('VENUE_PROGRAM_ID', DEFAULT_PROGRAM_ID),
    apiUrl: url(env, 'VEILED_API_URL', ['https:', 'http:']) ?? DEFAULT_PUBLIC_API_URL,
    dryRun,
    priorityFeeMicroLamports: intIn(env, 'KEEPER_PRIORITY_FEE', DEFAULT_PRIORITY_FEE, 0, MAX_PRIORITY_FEE),
    rpcRequestsPer10s: intIn(env, 'KEEPER_RPC_PER_10S', 10, 5, 100),
    logLevel: parseLevel(env.LOG_LEVEL),
    everySec: intIn(env, 'POT_EVERY_S', 600, 60, 86_400),
    judge: pubkey('POT_JUDGE', DEFAULT_POT_JUDGE),
    stake: micro(env, 'POT_STAKE_USDC', 5_000_000n, 1n),
    subsidy: micro(env, 'POT_SUBSIDY_USDC', 50_000_000n, 1n),
    minWindowSec: intIn(env, 'POT_MIN_WINDOW_H', 6, 0, 24 * 30) * 3_600,
    perRound: intIn(env, 'POT_PER_ROUND', 3, 1, 20),
    perDay: intIn(env, 'POT_PER_DAY', 10, 1, 200),
    reserve: micro(env, 'POT_RESERVE_USDC', 0n, 0n),
    minLamports: Math.round(Number(sol || '0.02') * 1e9),
  };
}
