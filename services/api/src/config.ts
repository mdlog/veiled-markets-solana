// Configuration from the environment only (documented in .env.example). Secrets are parsed here into key objects and
// never kept as strings on the config object that gets logged; `describeConfig` prints a redacted summary.
import { readFileSync } from 'node:fs';
import { Keypair } from '@solana/web3.js';
import bs58 from 'bs58';
import { z } from 'zod';
import { PM_AMM_USDC } from './sdk.js';

export type Cluster = 'devnet' | 'mainnet' | 'localnet';
export const DEFAULT_VEILED_PROGRAM_ID = 'DUq696n6cmdxBbsggBAz83792mAwGZ3RAdEY7bj9Ss4i';
/** NEAR-PORT §2.1: the `veiled_venue` program (private actions 5–11 CPI into it; `veiled` pins this id, V5). */
export const DEFAULT_VENUE_PROGRAM_ID = '8SBHdDfBtEo9BniaiM7oi5gJFdVK2W5rZxYBjnknqNos';
/** Cluster tag bound in attestations and extDataHash (§6): 1 = devnet, 2 = mainnet, 3 = localnet. */
export const CLUSTER_CODE: Record<Cluster, number> = { devnet: 1, mainnet: 2, localnet: 3 };

const bool = z
  .enum(['1', '0', 'true', 'false', 'yes', 'no', ''])
  .optional()
  .transform((v) => v === '1' || v === 'true' || v === 'yes');
const int = (def: number, min = 0, max = Number.MAX_SAFE_INTEGER) =>
  z.coerce.number().int().min(min).max(max).default(def);
const num = (def: number, min = 0) => z.coerce.number().min(min).default(def);
const optStr = z
  .string()
  .optional()
  .transform((v) => (v && v.trim() ? v.trim() : undefined));
const pubkey = z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/, 'base58 public key');

const Env = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  HOST: z.string().default('0.0.0.0'),
  PORT: int(8787, 1, 65535),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  CLUSTER: z.enum(['devnet', 'mainnet', 'localnet']).default('devnet'),
  RPC_URL: z.string().url(),
  RPC_WS_URL: optStr,
  MAINNET_RPC_URL: optStr,
  DATABASE_URL: z.string().default('sqlite:./data/veiled-api.db'),
  USDC_MINT: optStr.pipe(pubkey.optional()),
  // ARCHITECTURE §2: the Veiled program (same ID on devnet and localnet). Set to "none" to run markets/Radar only.
  VEILED_PROGRAM_ID: z.string().trim().default(DEFAULT_VEILED_PROGRAM_ID),
  VEILED_IDL_PATH: optStr,
  // NEAR-PORT §2.1: the venue program. Set to "none" to turn the venue endpoints, venue relays and venue indexing off.
  VENUE_PROGRAM_ID: z.string().trim().default(DEFAULT_VENUE_PROGRAM_ID),
  // How long the venue market list (getProgramAccounts) is cached.
  VENUE_REFRESH_SEC: int(10, 1, 3_600),
  // Wave 4: how old a venue account read for display may be (0 = always read; quotes and relays always read now).
  VENUE_ACCOUNT_CACHE_MS: int(3_000, 0, 10_000),
  // Venue market ids (decimal, comma separated) left out of GET /v1/venue/markets unless ?include_hidden=true: test and
  // smoke markets an operator does not want on the market list. They stay readable by id, tradable and claimable.
  VENUE_HIDDEN_MARKETS: z.string().default(''),
  VK_PATH: optStr,
  CORS_ORIGINS: z.string().default('*'),
  TRUSTED_PROXIES: int(1, 0, 10),
  ADMIN_TOKEN: optStr,
  // Pyth Hermes (venue/hermes.ts): the live turbo price for display, about once a second. Rounds still open and settle
  // on the on-chain Pyth account. Hermes needs an API key since 2026; without one there is no live price.
  PYTH_API_KEY: optStr,
  PYTH_HERMES_URL: z.string().url().default('https://hermes.pyth.network'),

  // Market index + Radar
  MARKETS_REFRESH_SEC: int(20, 5),
  MARKET_HISTORY_MAX_TX: int(150, 0, 1000),
  RADAR_CACHE_SEC: int(30, 0),

  // Screening (A1/A3)
  SCREENING_SECRET_KEY: optStr,
  SCREENING_KEYPAIR_PATH: optStr,
  SCREEN_TTL_SEC: int(600, 30, 86_400),
  RANGE_API_KEY: optStr,
  RANGE_API_URL: z.string().url().default('https://api.range.org/v1'),
  RANGE_RISK_THRESHOLD: num(7, 0),
  RANGE_TIMEOUT_MS: int(5000, 100),
  SCREEN_DENYLIST: z.string().default(''),
  SCREEN_DENYLIST_FILE: optStr,

  // Indexer
  INDEXER_ENABLED: bool,
  INDEXER_POLL_SEC: int(10, 1),
  INDEXER_FINALIZE_SEC: int(30, 5),

  // Relayer
  RELAYER_ENABLED: bool,
  RELAYER_PAUSED: bool,
  RELAYER_SECRET_KEY: optStr,
  RELAYER_KEYPAIR_PATH: optStr,
  // SOL price used to convert the relayer's SOL costs to micro-USDC (relayer/sol-price.ts): `pyth` = Pyth's SOL/USD now
  // (Hermes's stream when PYTH_API_KEY is set, else the on-chain account), a number = that price, 0 = only the floors.
  RELAYER_SOL_USD: z
    .preprocess((v) => (typeof v === 'string' ? v.trim().toLowerCase() : v), z.union([z.literal('pyth'), z.coerce.number().min(0)]))
    .default(150),
  // `pyth`: the price used when Pyth has never answered (never 0), how old a Pyth price may be, how long a read is kept,
  // and the PriceUpdateV2 account read on chain (Pyth's SOL/USD push feed, the same address on devnet and mainnet).
  RELAYER_SOL_USD_FALLBACK: z.coerce.number().positive().default(150),
  RELAYER_SOL_USD_MAX_AGE_SEC: int(300, 10, 86_400),
  RELAYER_SOL_USD_CACHE_SEC: int(60, 1, 3_600),
  PYTH_SOL_USD_ACCOUNT: optStr.pipe(pubkey.optional()),
  // Removed (§12 F-01): fees go to Treasury USDC, which the program enforces. Set = refuse to start, so an operator
  // who expects fees in their own account finds out now.
  RELAYER_FEE_ACCOUNT: optStr.refine((v) => v === undefined, {
    message: 'RELAYER_FEE_ACCOUNT was removed: relay fees go to Treasury USDC (the ["treasury"] PDA) and the operator is reimbursed from Treasury; unset it',
  }),
  RELAYER_FEE_MARGIN_BPS: int(2000, 0, 100_000),
  RELAYER_MIN_FEE: int(10_000, 0),
  RELAYER_PRIORITY_MICROLAMPORTS: int(20_000, 0),
  RELAYER_CU_LIMIT: int(1_200_000, 200_000, 1_400_000),
  // How often the relayer checks whether the active tree needs a rollover (§12 F-02).
  RELAYER_TREE_CHECK_SEC: int(60, 5, 3_600),
  RELAYER_MIN_VALIDITY_SEC: int(20, 0),
  RELAYER_MARKET_END_MARGIN_SEC: int(30, 0),
  RELAYER_CONFIRM_TIMEOUT_SEC: int(45, 5),
  RELAYER_MAX_INFLIGHT: int(8, 1),
  RELAYER_ALERT_SOL: num(0.5, 0),
  RELAYER_REFUSE_SOL: num(0.05, 0),
  RELAYER_ATA_CREATES_PER_HOUR: int(30, 0),
  // Market registrations the relayer pays for (record + 2 pool token accounts, ~0.0055 SOL each), all clients.
  RELAYER_REGISTRATIONS_PER_HOUR: int(30, 0),
  // Crowd-seeded launches the relayer proposes (POST /v1/venue/launches: it pays the Launch's rent, ~0.0022 SOL), all
  // clients per UTC day. 0 turns proposals off (503 launch_proposals_disabled).
  RELAYER_LAUNCH_PROPOSALS_PER_DAY: int(20, 0),
  // Slippage band the relayer assumes when checking that a SELL's proceeds cover its fee.
  RELAYER_SELL_GUARD_BPS: int(100, 0, 5_000),
  ALERT_WEBHOOK_URL: optStr,

  // Rate limits (per client IP unless noted)
  RATE_READ_PER_MIN: int(600, 1),
  RATE_SCREEN_PER_MIN: int(20, 1),
  RATE_RELAY_PER_MIN: int(10, 1),
  RATE_RELAY_GLOBAL_PER_MIN: int(120, 1),
  RATE_NULLIFIER_PER_10MIN: int(6, 1),
  RATE_REGISTER_PER_MIN: int(5, 1),
  // POST /v1/venue/metadata, per client IP.
  RATE_METADATA_PER_MIN: int(10, 1),
  // MARKET_STANDARDS=enforce: metadata POSTs that reach the model (a new text; a stored one is free), per client IP per
  // hour and for all clients per UTC day. The resolver's internal budget is shared with the keeper's AI judge.
  MARKET_STANDARDS_PER_IP_HOUR: int(10, 1),
  MARKET_STANDARDS_DAILY_CAP: int(100, 1),
  // POST /v1/evidence/:marketId/content, per client IP per hour (EVIDENCE-DESIGN §5).
  RATE_EVIDENCE_PER_HOUR: int(20, 1),
  // POST /v1/venue/launches: proposals that pass every check (a refused one uses up nothing), per client IP per hour.
  // Every request also takes RATE_REGISTER_PER_MIN, like the market registration.
  RATE_LAUNCH_PROPOSE_PER_HOUR: int(3, 1),

  // Evidence pots (EVIDENCE-DESIGN §5): a file holding the token of the internal routes the AI judge and voter use
  // (GET /internal/evidence/…, POST /internal/receipts, header x-evidence-token). Unset = those routes answer 503.
  EVIDENCE_INTERNAL_TOKEN_FILE: optStr,

  // Market standards (docs/solana/MARKET-STANDARDS.md): `enforce` = POST /v1/venue/metadata asks the resolver's
  // POST /internal/standards (with the token above) before it stores a new market, and the relayer creates only markets
  // whose metadata passed. `off` = neither.
  MARKET_STANDARDS: z.preprocess((v) => (typeof v === 'string' ? v.trim().toLowerCase() || undefined : v), z.enum(['off', 'enforce']).default('off')),
  AI_RESOLVER_URL: z.preprocess(
    (v) => (typeof v === 'string' ? v.trim() || undefined : v),
    z.string().default('http://127.0.0.1:18791').refine((u) => URL.canParse(u) && /^https?:$/.test(new URL(u).protocol), 'must be an http:// or https:// URL'),
  ),
});

export interface Config {
  env: 'development' | 'production' | 'test';
  host: string;
  port: number;
  logLevel: string;
  cluster: Cluster;
  clusterCode: number;
  rpcUrl: string;
  rpcWsUrl?: string;
  mainnetRpcUrl?: string;
  databaseUrl: string;
  usdcMint: string;
  veiledProgramId?: string;
  /** The venue program (NEAR-PORT §2.1); undefined = venue support off. */
  venueProgramId?: string;
  venue: { refreshSec: number; accountCacheMs: number; hidden: ReadonlySet<string> };
  /** spend_v2 verifying key for the relayer's off-chain proof check (default circuits/build/verification_key.json). */
  vkPath?: string;
  veiledIdlPath?: string;
  corsOrigins: string[] | '*';
  trustedProxies: number;
  adminToken?: string;
  /** Pyth Hermes for the live turbo price (`apiKey` absent = off). The key is never logged. */
  pyth: { hermesUrl: string; apiKey?: string };
  /** Evidence pots: the token of the internal routes (read from EVIDENCE_INTERNAL_TOKEN_FILE; never logged). */
  evidence: { internalToken?: string };
  /** Market standards: `enforce` checks new metadata with the resolver and refuses unchecked creates; `off` does not. */
  marketStandards: 'off' | 'enforce';
  /** The resolver (services/resolver), for POST /internal/standards with `evidence.internalToken`. */
  aiResolverUrl: string;
  markets: { refreshSec: number; historyMaxTx: number; radarCacheSec: number };
  screening: {
    secretKey?: Uint8Array;
    ttlSec: number;
    range?: { apiKey: string; url: string; threshold: number; timeoutMs: number };
    denylist: Set<string>;
  };
  indexer: { enabled: boolean; pollSec: number; finalizeSec: number };
  relayer: {
    enabled: boolean;
    paused: boolean;
    keypair?: Keypair;
    /** A fixed SOL/USD price, or `pyth` (relayer/sol-price.ts). */
    solUsd: number | 'pyth';
    /** `pyth` only: the fallback price, the staleness limit, the cache time and the account read. */
    solUsdPyth: { fallbackUsd: number; maxAgeSec: number; cacheSec: number; account?: string };
    feeMarginBps: number;
    minFee: bigint;
    priorityMicroLamports: number;
    cuLimit: number;
    /** Seconds between active-tree rollover checks (§12 F-02). */
    treeCheckSec: number;
    minValiditySec: number;
    marketEndMarginSec: number;
    confirmTimeoutSec: number;
    maxInflight: number;
    alertSol: number;
    refuseSol: number;
    ataCreatesPerHour: number;
    registrationsPerHour: number;
    /** Launch proposals the relayer signs and pays, all clients per UTC day (0 = proposals off). */
    launchProposalsPerDay: number;
    sellGuardBps: number;
    alertWebhookUrl?: string;
  };
  rate: {
    readPerMin: number;
    screenPerMin: number;
    relayPerMin: number;
    relayGlobalPerMin: number;
    nullifierPer10Min: number;
    registerPerMin: number;
    metadataPerMin: number;
    evidencePerHour: number;
    /** POST /v1/venue/launches that pass every check, per client IP per hour. */
    launchProposePerHour: number;
    /** Metadata POSTs checked against the market standards (model calls): per client IP per hour, all per UTC day. */
    standardsPerIpHour: number;
    standardsDailyCap: number;
  };
}

export class ConfigError extends Error {}

/** A 64-byte ed25519 secret key from base58 or a JSON byte array (solana-keygen format). */
export function parseSecretKey(value: string, name: string): Uint8Array {
  const v = value.trim();
  let bytes: Uint8Array;
  try {
    bytes = v.startsWith('[') ? Uint8Array.from(JSON.parse(v) as number[]) : bs58.decode(v);
  } catch {
    throw new ConfigError(`${name} is not a base58 string or a JSON byte array`);
  }
  if (bytes.length !== 64) throw new ConfigError(`${name} must be a 64-byte ed25519 secret key (got ${bytes.length} bytes)`);
  return bytes;
}

function parseList(s: string): string[] {
  return s
    .split(/[\s,]+/)
    .map((x) => x.trim())
    .filter((x) => x && !x.startsWith('#'));
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = Env.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new ConfigError(`invalid environment: ${issues}`);
  }
  const e = parsed.data;
  const usdcMint = e.USDC_MINT ?? (e.CLUSTER === 'localnet' ? undefined : PM_AMM_USDC[e.CLUSTER]);
  if (!usdcMint) throw new ConfigError('USDC_MINT is required on localnet');

  const venueHidden = new Set(parseList(e.VENUE_HIDDEN_MARKETS));
  for (const id of venueHidden) if (!/^\d{1,20}$/.test(id)) throw new ConfigError(`VENUE_HIDDEN_MARKETS: ${id} is not a decimal market id`);
  const denylist = new Set(parseList(e.SCREEN_DENYLIST));
  if (e.SCREEN_DENYLIST_FILE) {
    for (const a of parseList(readFileSync(e.SCREEN_DENYLIST_FILE, 'utf8'))) denylist.add(a);
  }

  let keypair: Keypair | undefined;
  if (e.RELAYER_SECRET_KEY) keypair = Keypair.fromSecretKey(parseSecretKey(e.RELAYER_SECRET_KEY, 'RELAYER_SECRET_KEY'));
  else if (e.RELAYER_KEYPAIR_PATH) {
    keypair = Keypair.fromSecretKey(parseSecretKey(readFileSync(e.RELAYER_KEYPAIR_PATH, 'utf8'), 'RELAYER_KEYPAIR_PATH'));
  }
  const programId = e.VEILED_PROGRAM_ID === '' || e.VEILED_PROGRAM_ID.toLowerCase() === 'none' ? undefined : e.VEILED_PROGRAM_ID;
  if (programId !== undefined && !pubkey.safeParse(programId).success) throw new ConfigError('VEILED_PROGRAM_ID is not a base58 public key');
  const venueProgramId = e.VENUE_PROGRAM_ID === '' || e.VENUE_PROGRAM_ID.toLowerCase() === 'none' ? undefined : e.VENUE_PROGRAM_ID;
  if (venueProgramId !== undefined && !pubkey.safeParse(venueProgramId).success) throw new ConfigError('VENUE_PROGRAM_ID is not a base58 public key');
  if (e.RELAYER_ENABLED && !keypair) throw new ConfigError('RELAYER_ENABLED needs RELAYER_SECRET_KEY or RELAYER_KEYPAIR_PATH');
  if (e.RELAYER_ENABLED && !programId) throw new ConfigError('RELAYER_ENABLED needs VEILED_PROGRAM_ID');
  if (e.RELAYER_ENABLED && e.CLUSTER === 'mainnet') throw new ConfigError('the relayer is devnet/localnet only in v1');
  const screeningKey = e.SCREENING_SECRET_KEY
    ? parseSecretKey(e.SCREENING_SECRET_KEY, 'SCREENING_SECRET_KEY')
    : e.SCREENING_KEYPAIR_PATH
      ? parseSecretKey(readFileSync(e.SCREENING_KEYPAIR_PATH, 'utf8'), 'SCREENING_KEYPAIR_PATH')
      : undefined;
  if (e.RELAYER_ENABLED && !screeningKey) throw new ConfigError('RELAYER_ENABLED needs SCREENING_SECRET_KEY (withdrawals carry an attestation)');
  const internalToken = e.EVIDENCE_INTERNAL_TOKEN_FILE ? readToken(e.EVIDENCE_INTERNAL_TOKEN_FILE, 'EVIDENCE_INTERNAL_TOKEN_FILE') : undefined;

  return {
    env: e.NODE_ENV,
    host: e.HOST,
    port: e.PORT,
    logLevel: e.LOG_LEVEL,
    cluster: e.CLUSTER,
    clusterCode: CLUSTER_CODE[e.CLUSTER],
    rpcUrl: e.RPC_URL,
    rpcWsUrl: e.RPC_WS_URL,
    mainnetRpcUrl: e.MAINNET_RPC_URL ?? (e.CLUSTER === 'mainnet' ? e.RPC_URL : undefined),
    databaseUrl: e.DATABASE_URL,
    usdcMint,
    veiledProgramId: programId,
    venueProgramId,
    venue: { refreshSec: e.VENUE_REFRESH_SEC, accountCacheMs: e.VENUE_ACCOUNT_CACHE_MS, hidden: venueHidden },
    vkPath: e.VK_PATH,
    veiledIdlPath: e.VEILED_IDL_PATH,
    corsOrigins: e.CORS_ORIGINS.trim() === '*' ? '*' : parseList(e.CORS_ORIGINS),
    trustedProxies: e.TRUSTED_PROXIES,
    adminToken: e.ADMIN_TOKEN,
    pyth: { hermesUrl: e.PYTH_HERMES_URL, apiKey: e.PYTH_API_KEY },
    evidence: { internalToken },
    marketStandards: e.MARKET_STANDARDS,
    aiResolverUrl: e.AI_RESOLVER_URL.replace(/\/+$/, ''),
    markets: { refreshSec: e.MARKETS_REFRESH_SEC, historyMaxTx: e.MARKET_HISTORY_MAX_TX, radarCacheSec: e.RADAR_CACHE_SEC },
    screening: {
      secretKey: screeningKey,
      ttlSec: e.SCREEN_TTL_SEC,
      range: e.RANGE_API_KEY
        ? { apiKey: e.RANGE_API_KEY, url: e.RANGE_API_URL, threshold: e.RANGE_RISK_THRESHOLD, timeoutMs: e.RANGE_TIMEOUT_MS }
        : undefined,
      denylist,
    },
    indexer: { enabled: e.INDEXER_ENABLED && !!programId, pollSec: e.INDEXER_POLL_SEC, finalizeSec: e.INDEXER_FINALIZE_SEC },
    relayer: {
      enabled: e.RELAYER_ENABLED,
      paused: e.RELAYER_PAUSED,
      keypair,
      solUsd: e.RELAYER_SOL_USD,
      solUsdPyth: {
        fallbackUsd: e.RELAYER_SOL_USD_FALLBACK,
        maxAgeSec: e.RELAYER_SOL_USD_MAX_AGE_SEC,
        cacheSec: e.RELAYER_SOL_USD_CACHE_SEC,
        account: e.PYTH_SOL_USD_ACCOUNT,
      },
      feeMarginBps: e.RELAYER_FEE_MARGIN_BPS,
      minFee: BigInt(e.RELAYER_MIN_FEE),
      priorityMicroLamports: e.RELAYER_PRIORITY_MICROLAMPORTS,
      cuLimit: e.RELAYER_CU_LIMIT,
      treeCheckSec: e.RELAYER_TREE_CHECK_SEC,
      minValiditySec: e.RELAYER_MIN_VALIDITY_SEC,
      marketEndMarginSec: e.RELAYER_MARKET_END_MARGIN_SEC,
      confirmTimeoutSec: e.RELAYER_CONFIRM_TIMEOUT_SEC,
      maxInflight: e.RELAYER_MAX_INFLIGHT,
      alertSol: e.RELAYER_ALERT_SOL,
      refuseSol: e.RELAYER_REFUSE_SOL,
      ataCreatesPerHour: e.RELAYER_ATA_CREATES_PER_HOUR,
      registrationsPerHour: e.RELAYER_REGISTRATIONS_PER_HOUR,
      launchProposalsPerDay: e.RELAYER_LAUNCH_PROPOSALS_PER_DAY,
      sellGuardBps: e.RELAYER_SELL_GUARD_BPS,
      alertWebhookUrl: e.ALERT_WEBHOOK_URL,
    },
    rate: {
      readPerMin: e.RATE_READ_PER_MIN,
      screenPerMin: e.RATE_SCREEN_PER_MIN,
      relayPerMin: e.RATE_RELAY_PER_MIN,
      relayGlobalPerMin: e.RATE_RELAY_GLOBAL_PER_MIN,
      nullifierPer10Min: e.RATE_NULLIFIER_PER_10MIN,
      registerPerMin: e.RATE_REGISTER_PER_MIN,
      metadataPerMin: e.RATE_METADATA_PER_MIN,
      evidencePerHour: e.RATE_EVIDENCE_PER_HOUR,
      launchProposePerHour: e.RATE_LAUNCH_PROPOSE_PER_HOUR,
      standardsPerIpHour: e.MARKET_STANDARDS_PER_IP_HOUR,
      standardsDailyCap: e.MARKET_STANDARDS_DAILY_CAP,
    },
  };
}

/** A shared secret from a file (one line, at least 16 characters). Errors name the variable, never the content. */
function readToken(path: string, name: string): string {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    throw new ConfigError(`${name}: file not found or not readable`);
  }
  const token = text.trim();
  if (token.length < 16 || /\s/.test(token)) throw new ConfigError(`${name}: expected one token of at least 16 characters`);
  return token;
}

/** Summary safe to log: no secrets, no URLs with embedded API keys. */
export function describeConfig(c: Config): Record<string, unknown> {
  const host = (u?: string) => {
    if (!u) return undefined;
    try {
      return new URL(u).host;
    } catch {
      return 'invalid';
    }
  };
  return {
    env: c.env,
    cluster: c.cluster,
    rpc: host(c.rpcUrl),
    mainnetRpc: host(c.mainnetRpcUrl),
    db: c.databaseUrl.startsWith('postgres') ? 'postgres' : 'sqlite',
    usdcMint: c.usdcMint,
    veiledProgramId: c.veiledProgramId ?? null,
    venueProgramId: c.venueProgramId ?? null,
    indexer: c.indexer.enabled,
    relayer: c.relayer.enabled ? { paused: c.relayer.paused, feePayer: c.relayer.keypair?.publicKey.toBase58(), solUsd: c.relayer.solUsd } : false,
    pythHermes: c.pyth.apiKey ? host(c.pyth.hermesUrl) : false,
    screening: { signer: !!c.screening.secretKey, provider: c.screening.range ? 'range' : 'denylist', denylist: c.screening.denylist.size },
    marketStandards: c.marketStandards === 'enforce' ? { resolver: host(c.aiResolverUrl), token: !!c.evidence.internalToken } : 'off',
  };
}
