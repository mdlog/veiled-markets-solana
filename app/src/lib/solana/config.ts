// The chain-specific settings the whole UI reads, for Veiled Markets on Solana (devnet).
//
// NEAR-origin: src/lib/near/config.ts exported these names on NEAR. This file keeps every name the pages import, so a
// page only changes its import path. What changed with the chain:
//   - the one collateral is USDC (mUSDC on devnet), so the token slots collapse to a single USDC slot;
//   - there is no NEAR token, no USAD slot and no NEAR Connect account: the wallet is a Solana wallet (base58);
//   - explorer links point at Solana Explorer with ?cluster=devnet;
//   - FEATURES gains one flag per NEAR feature group that Solana does not serve yet (all false in this stage).
const env = import.meta.env as Record<string, string | undefined>;

/** The cluster this build talks to. */
export const CLUSTER = 'devnet' as const;
export const SOLANA_NETWORK = CLUSTER;

/** The Veiled program (docs/solana/ARCHITECTURE.md §2) and the pm-AMM program it trades. */
export const VEILED_PROGRAM = env.VITE_VEILED_PROGRAM || 'DUq696n6cmdxBbsggBAz83792mAwGZ3RAdEY7bj9Ss4i';
/** The pool's collateral mint: mUSDC on devnet, USDC on mainnet. */
export const USDC_MINT = env.VITE_USDC_MINT || '3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ';
export const PMAMM_PROGRAM = env.VITE_PMAMM_PROGRAM || 'GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y';
/** The program's PDAs (seeds in ARCHITECTURE §5.1), as /v1/config reports them. */
export const VEILED_PDA_AUTHORITY = 'Fb5wScKZAejJq25W6miCmfwg1cfhgnRyrtBYiw5s97bW';
export const VEILED_PDA_CONFIG = '2pwebnmi3JPNqNMwuwCe9g5LGx7P2Cb8622eWc7y5bCm';
export const VEILED_PDA_TREASURY = 'CpNd5VxBvNnvbmF4wGQiZgN2uyc9m2TNCiLPM6jLgw85';
export const VEILED_PDA_POOL_USDC = '6SxNVxKNixcw3Lnz5RyT7jLkgwaTXs7Vx8p2WxKzcutU';
/** pm-AMM's own program and DAO fee owner. */
export const PMAMM_DAO = '4qXyczAr5DuBVaHUwmZT5Xt6hgQ6RwqBYcFGtrv8QEph';
/** The SPL token program (p-token on clusters). */
export const SPL_TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
/** pm-AMM's swap fee on the USDC leg, in basis points, split between the DAO and the creator. */
export const SWAP_FEE_BPS = 200;
/** The collateral's decimals (USDC and mUSDC both use 6). */
export const USDC_DECIMALS = 6;
/** Trusted setup level of the shipped proving key (circuits/build/MANIFEST.json says "ceremony"). */
export const SETUP_LEVEL: 'local-insecure' | 'single-contributor' | 'ceremony' = 'ceremony';

/**
 * The contract the pages name. On NEAR it was the market contract's account id; on Solana the program id plays that
 * part (explorer links, the relayer's program check, the "which program is this" tests).
 */
export const VEILED_CONTRACT = VEILED_PROGRAM;

/**
 * The services API (the relayer, the indexer, markets and Radar). Empty means this site's own origin: the dev and
 * preview servers (vite.config.ts) and scripts/deploy/serve-web.mjs proxy /v1/* to the API, so the browser never
 * needs a second origin. Set VITE_API_URL to call an API elsewhere.
 */
export const API_URL = (env.VITE_API_URL || '').replace(/\/$/, '');
export const RELAYER_URL = API_URL;
/** The relayer's fee payer, shown as the signer of private trades. */
export const RELAYER_ACCOUNT = env.VITE_RELAYER_ACCOUNT || 'WryP7sK5uBoqWAg5kWW9onr34xydpoSC2JCehbdqaBd';
/** The RPC the browser reads (balances, deposits, chain reads). */
export const RPC_URL = env.VITE_RPC_URL || 'https://api.devnet.solana.com';


/** The devnet faucet for test mUSDC: the pm-AMM devnet app's faucet (web's deposit dialog). */
export const USDC_FAUCET_URL = 'https://pm-amm-devnet.vercel.app';

export const EXPLORER_URL = 'https://explorer.solana.com';
/** A Solana transaction on devnet. */
export const txUrl = (hash: string) => `${EXPLORER_URL}/tx/${hash}?cluster=devnet`;
/** An address (wallet, market, mint) on devnet. */
export const accountUrl = (id: string) => `${EXPLORER_URL}/address/${id}?cluster=devnet`;

/** A Solana signature: base58, 64 bytes (87-88 characters). */
export const isSolanaSignature = (id?: string | null): id is string => !!id && /^[1-9A-HJ-NP-Za-km-z]{80,90}$/.test(id);
/** A Solana public key: base58, 32 bytes (32-44 characters). */
export const isSolanaAddress = (id?: string | null): id is string => !!id && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(id);
/** An id the explorer can show: a Solana signature (not a wallet event id). */
export const isChainTxId = (id?: string | null): id is string => isSolanaSignature(id);

/**
 * The seconds one chain "tick" stands for. Solana has no tick: /latest/height is unix seconds / 4 so the NEAR pages'
 * tick arithmetic keeps working unchanged (NEAR-PORT §2.3), and one tick is 4 seconds.
 */
export const SECONDS_PER_TICK = 4;

/**
 * One collateral, one token slot. The NEAR app numbered NEAR=1, USAD=2, USDCX=3; pages index these maps by slot, so
 * every slot that was USDC keeps its number (3) and the maps have one entry.
 */
export const TOKEN = { USDCX: 3 } as const;
export type TokenId = (typeof TOKEN)[keyof typeof TOKEN];
/** Note kinds (ARCHITECTURE §3 and NEAR-PORT §2.2): 1 USDC, 2 pm-AMM shares; 3-6 are venue kinds (not served yet). */
export const KIND = { BALANCE: 1, SHARE: 2, LP: 3, TURBO: 4, PARLAY: 5 } as const;

export const TOKEN_SYMBOL: Record<number, string> = { 3: 'USDC' };
/** Internal key of an on-chain token slot: the app's own name for the USDC slot. */
export const TOKEN_KEY: Record<number, 'USDCX'> = { 3: 'USDCX' };
/** Tokens a user can pick: USDC only. */
export const ENABLED_TOKEN_KEYS = ['USDCX'] as const;
/** Display label for the app's internal token keys. */
export const tokenLabel = (key?: string | null): string => (key === 'USDCX' || key === 'USAD' ? 'USDC' : 'USDC');
export const tokenAccount = (token: number): string | null => (token === TOKEN.USDCX ? USDC_MINT : null);

/** The browser prover's artifacts (copied from circuits/build by scripts/copy-zk.mjs). */
export const ZK_WASM_URL = '/zk/spend_v2.wasm';
export const ZK_ZKEY_URL = '/zk/spend_v2_final.zkey';

/** Lamport/rent budgets a public action needs, in SOL, kept for the panels that show them. */
export const GAS_DEFAULT = 100_000_000_000_000n;
export const GAS_MAX = 300_000_000_000_000n;
/** Public actions are paid by the relayer or the wallet in SOL; this is what the panels quote as the reserve. */
export const PUBLIC_CALL_GAS_MICRO = 10_000n;

/**
 * What the app can do on this deployment. Every NEAR feature group Solana does not serve yet is false here, so its
 * routes, nav entries and tabs do not render (NEAR-PORT §4.3). A flag is flipped only after its devnet e2e passes.
 */
export const FEATURES = {
  /** pm-AMM markets: the market list, market pages, private BUY/SELL/REDEEM. */
  pmamm: true,
  /** Venue markets (veiled_venue): decimal market ids, LP, resolution, committee. */
  venueMarkets: false,
  create: false,
  liquidity: false,
  resolution: false,
  committee: false,
  turbo: false,
  parlays: false,
  proposals: false,
  aiResolver: false,
} as const;
export type FeatureFlag = keyof typeof FEATURES;

/**
 * Turbo rounds and the AI resolver are venue features that Solana does not serve yet (§4.3). Their service URLs stay
 * empty while the flag is off, so no page calls the NEAR deployment's turbo oracle or resolver.
 */
export const TURBO_ORACLE_URL = FEATURES.turbo ? (env.VITE_TURBO_ORACLE_URL || '').replace(/\/$/, '') : '';
export const AI_RESOLVER_URL = FEATURES.aiResolver ? (env.VITE_AI_RESOLVER_URL || '').replace(/\/$/, '') : '';
