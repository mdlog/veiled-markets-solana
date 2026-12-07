// The chain-specific settings the whole UI reads, for Veiled Markets on Solana (devnet).
//
// NEAR-origin: src/lib/near/config.ts exported these names on NEAR. This file keeps every name the pages import, so a
// page only changes its import path. What changed with the chain:
//   - the one collateral is USDC (mUSDC on devnet), so the token slots collapse to a single USDC slot;
//   - there is no NEAR token, no USAD slot and no NEAR Connect account: the wallet is a Solana wallet (base58);
//   - explorer links point at Solana Explorer with ?cluster=devnet;
//   - FEATURES gains one flag per NEAR feature group; all false unless the build lists them in VITE_FEATURES.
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
/**
 * Note kinds (ARCHITECTURE §3 and NEAR-PORT §2.2): 1 USDC, 2 pm-AMM shares, 3 venue LP (asset = venue market id),
 * 4 turbo, 5 parlay, 6 venue outcome shares (asset = venue market id, sub = outcome 1..4), 7 evidence stake (asset =
 * the evidence item id, sub 0; EVIDENCE-DESIGN §4.1).
 */
export const KIND = { BALANCE: 1, SHARE: 2, LP: 3, TURBO: 4, PARLAY: 5, VENUE_SHARE: 6, EVIDENCE: 7 } as const;
/**
 * A venue LP note's sub is its class: LP_ADD mints regular units (0), MKT_CREATE the creator's founder units (1), the
 * "Creator LP" that alone earns the market's creator fee. LP_WITHDRAW's side names the class it spends.
 */
export const LP_CLASS = { REGULAR: 0, FOUNDER: 1 } as const;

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
 * What the app can do on this deployment. Every feature group is false by default, so its routes, nav entries and
 * tabs do not render (NEAR-PORT §4.3). A build turns a group on with VITE_FEATURES, a comma list of flag names (e.g.
 * `VITE_FEATURES=venueMarkets,create,liquidity,resolution,committee`), once its devnet e2e passes.
 */
const DEFAULT_FEATURES = {
  /**
   * pm-AMM markets listed and open for private buys, and Radar. Sunset on 3 Dec 2026: the entry is Veiled's own venue.
   * With it off, pm-AMM shares already held can still be sold on the market page (by direct link) and redeemed on
   * Portfolio; the default e2e build turns it on to keep testing those flows.
   */
  pmamm: false,
  /** Venue markets (veiled_venue): decimal market ids, private venue trades, the venue's own pages. */
  venueMarkets: false,
  /** Creating a venue market (MKT_CREATE, private, with the creator's liquidity). */
  create: false,
  /** Venue liquidity (LP_ADD / LP_WITHDRAW, kind-3 notes). */
  liquidity: false,
  /** Venue resolution: bonded votes, disputes, finalisation and bond claims (public, wallet-signed). */
  resolution: false,
  /** The resolution committee's escalation and votes (public, wallet-signed). */
  committee: false,
  /**
   * The Govern page (/governance) and its entries in the menus and footers: the dispute desk where a dispute is sent to
   * the committee and members vote. Off in releases since 5 Dec 2026 (hidden at the team's request); it needs
   * `committee`, whose resolve-panel steps stay on. Without the page, escalation and committee votes go through
   * scripts/devnet/venue-resolution.mts.
   */
  governance: false,
  /** Turbo rounds (veiled_venue, the keeper's SOL, BTC, ETH and LINK rounds on Chainlink feeds): private TURBO_BET / TURBO_CLAIM (kind-4 notes). */
  turbo: false,
  /** Parlays (veiled_venue's house pool): private PARLAY_BUY / PARLAY_CLAIM on approved venue legs (kind-5 notes). */
  parlays: false,
  proposals: false,
  aiResolver: false,
  /**
   * Evidence pots on venue markets (EVIDENCE-DESIGN): the AI forecast and evidence panel, private EVIDENCE_COMMIT /
   * EVIDENCE_CLAIM (actions 16–17, kind-7 notes), and the AI resolver's vote card on the resolve panel.
   */
  evidence: false,
  /**
   * Crowd-seeded launches (LAUNCH-DESIGN §5, on the minimal cut's turbo alias, §7): the Dashboard's Launching section
   * from /v1/venue/launches, the launch page (/launch/:id) with its private pledge panel, and Portfolio's withdrawal and
   * exit of a pledge. Pledge notes (kind 4 through the turbo alias) are told apart from turbo stakes whatever this flag
   * says (lib/solana/launch-notes).
   */
  launches: false,
};
export type FeatureFlag = keyof typeof DEFAULT_FEATURES;

/**
 * The flags a build may turn on. Proposals wait for their program, so VITE_FEATURES cannot turn them on yet. Turbo and
 * parlays read the venue routes (/v1/venue/rounds, /turbo/feeds, /parlay/*) and go through the engine (actions
 * 12–15). aiResolver points the create page at services/resolver (VITE_AI_RESOLVER_URL, /ai behind serve-web.mjs):
 * the source check works without a model key; "Describe it to AI" and the AI review show only when its /health
 * reports a key (drafting not off).
 */
export const BUILDABLE_FEATURES: readonly FeatureFlag[] = [
  'pmamm', 'venueMarkets', 'create', 'liquidity', 'resolution', 'committee', 'governance', 'turbo', 'parlays', 'aiResolver', 'evidence', 'launches',
];

/** The flags for a VITE_FEATURES value: the defaults, with each listed buildable flag turned on. Unknown names are ignored. */
export function parseFeatures(list: string | undefined | null): Readonly<Record<FeatureFlag, boolean>> {
  const on = new Set((list ?? '').split(',').map((s) => s.trim()).filter(Boolean));
  const out: Record<FeatureFlag, boolean> = { ...DEFAULT_FEATURES };
  for (const flag of BUILDABLE_FEATURES) if (on.has(flag)) out[flag] = true;
  // The Govern page is the committee's desk: without the committee there is nothing for it to show.
  out.governance = out.governance && out.committee;
  // Read-only by type only: the component tests wrap FEATURES in a Proxy to flip a flag, which a frozen object refuses.
  return out;
}

export const FEATURES = parseFeatures(env.VITE_FEATURES);

/**
 * The NEAR deployment's turbo oracle (its /chain, /stream and /audit endpoints). On Solana turbo is read from the
 * services API (lib/solana/turbo.ts): no page calls an oracle, so this stays empty whatever the flags say. The AI
 * resolver is a venue feature Solana does not serve yet (§4.3); its URL stays empty while its flag is off.
 */
export const TURBO_ORACLE_URL = '';
export const AI_RESOLVER_URL = FEATURES.aiResolver ? (env.VITE_AI_RESOLVER_URL || '').replace(/\/$/, '') : '';
/**
 * The AI resolver's voting key (services/resolver signs its venue votes with it). The resolve panel shows that voter's
 * vote as the AI's, with a link to the receipt its evidence string names. Empty when the build does not set it.
 */
export const AI_VOTER = (env.VITE_AI_VOTER || '').trim();
/**
 * The team's three voter keys on devnet, which the operator holds (docs/solana/DEVNET.md; services/keeper
 * team-voter.ts casts their votes since 6 Dec 2026). The settlement report labels their votes; Trust and Docs list them.
 */
export const TEAM_VOTERS: readonly string[] = [
  'BREBMpUhMhKWfQfMnme4ABGBiAydGiEukQrooDH3oGfr',
  '4fGMoNadt6989cyTB4gFx4buj4DbSdNGL54KKCjukwBL',
  'Fm6gGjfk4WvGkQKDkHgZFEg2pWWEV1gC4WdZfbXQ9432',
];
