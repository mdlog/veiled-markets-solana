// A RelayService wired to fakes for the chain, with the real proof verifier and the real circuit fixtures
// (circuits/fixtures/v2.json: cluster 3, fee recipient = Treasury USDC of the fixture program, market id 7).
// The relayer's clock is the fixtures' clock (valid_until − 30 min), since valid_until ≤ now + 3600 (§12 I-07).
import { AddressLookupTableAccount, Keypair, PublicKey } from '@solana/web3.js';
import { vi } from 'vitest';
import { Repository } from '../../src/db/repository.js';
import { RelayService, type RelayerOptions } from '../../src/relayer/relayer.js';
import { parseRelayBody } from '../../src/relayer/request.js';
import { ScreeningSigner } from '../../src/screening/attestation.js';
import { DenylistProvider, ScreeningService, type ScreeningProvider } from '../../src/screening/screening.js';
import type { PmAmmMarket } from '../../src/sdk.js';
import { ProofVerifier } from '../../src/veiled/ext.js';
import type { MarketRecordInfo, VeiledConfig } from '../../src/veiled/program.js';
import type { VeiledState } from '../../src/veiled/state.js';
import { FIX_MARKET, fx, VK_PATH } from './fixtures.js';
import { program } from './program.js';

export const USDC = Keypair.generate().publicKey.toBase58();
export const verifier = ProofVerifier.fromFile(VK_PATH);
export const NOW = Number(fx.transacts.BUY.args.valid_until) - 1800;

/** The relay body a wallet would POST for a fixture transact (hex encoding, as produced by the SDK). */
export function body(t: any, patch: Record<string, unknown> = {}, argsPatch: Record<string, unknown> = {}) {
  const withdraw = t.action === 4;
  return {
    nf1: t.nf1Hex,
    nf2: t.nf2Hex,
    ...(withdraw ? {} : { market: FIX_MARKET }),
    args: { ...t.args, ...argsPatch },
    ...patch,
  };
}

export function fixtureMarket(over: Partial<PmAmmMarket> = {}): PmAmmMarket {
  const k = () => Keypair.generate().publicKey.toBase58();
  return {
    address: FIX_MARKET,
    authority: k(),
    marketId: 7n,
    collateralMint: USDC,
    yesMint: k(),
    noMint: k(),
    vault: k(),
    startTs: NOW - 3600,
    endTs: NOW + 86_400,
    // On the pm-AMM curve at price 0.5: x = y = L_eff·φ(0) with 500 USDC each, L_eff = L0·√(end − last accrual).
    lZero: BigInt(Math.round((500e6 / (0.3989422804014327 * Math.sqrt(86_400 + 60))) * 2 ** 16)) * 2n ** 32n,
    reserveYes: 500n * 2n ** 48n * 1_000_000n,
    reserveNo: 500n * 2n ** 48n * 1_000_000n,
    lastAccrualTs: NOW - 60,
    totalLpShares: 0n,
    resolved: false,
    winningSide: 0,
    name: 'fixture market',
    initialPriceBps: 5000,
    group: null,
    ...over,
  };
}

export interface Env {
  svc: RelayService;
  repo: Repository;
  state: {
    config: VeiledConfig | null;
    roots: string[];
    /** Trees by id (default: tree 0 = 16 leaves with `roots`); null = the account does not exist / decode. */
    trees: Record<number, { nextIndex: number; capacity: number; roots: string[] } | null>;
    record: MarketRecordInfo | null;
    spent: boolean;
  };
  market: PmAmmMarket | null;
  /** `tokenAmount`: what every token account holds (the BUY cap reads the market vault). */
  rpc: { balanceLamports: number; missing: Set<string>; tokenAmount: bigint; accounts: Map<string, Buffer>; rent: null | ((bytes: number) => number) };
  run: ReturnType<typeof vi.fn>;
  screeningProvider: ScreeningProvider;
  relay: (b: unknown) => ReturnType<RelayService['relay']>;
}

export async function makeEnv(opts: Partial<RelayerOptions> = {}, provider?: ScreeningProvider): Promise<Env> {
  const repo = await Repository.open('sqlite::memory:');
  const pk = () => Keypair.generate().publicKey.toBase58();
  const env = {
    repo,
    state: {
      config: {
        admin: pk(), guardian: null, screeningSigner: null, usdcMint: USDC, pmammProgram: null, daoUsdc: pk(), activeTree: 0,
        authority: null, poolUsdc: program.poolUsdcPda.toBase58(), treasuryUsdc: program.treasuryUsdcPda.toBase58(),
        minFee: 10_000n, maxFee: null, maxBuyBps: null, minDeposit: null,
        maxDeposit: null, walletCap24h: null, tvlCap: null, tvl: null, depositsPaused: false, attestationMaxTtl: 900, cluster: 3, version: 2, pending: null,
      } as VeiledConfig | null,
      roots: (fx.tree.roots as { rootHex: string }[]).map((r) => r.rootHex).reverse(),
      trees: {},
      record: {
        market: FIX_MARKET, marketId: 7n, yesMint: null, noMint: null, poolYes: pk(), poolNo: pk(),
        curated: false, listed: true, settled: false, winningSide: 0,
      } as MarketRecordInfo | null,
      spent: false,
    },
    market: fixtureMarket() as PmAmmMarket | null,
    rpc: {
      balanceLamports: 5e9, missing: new Set<string>(), tokenAmount: 1_000_000_000n, accounts: new Map<string, Buffer>(),
      /** The cluster's rent by account size; null: the read fails and the relayer keeps the original rate. */
      rent: null as null | ((bytes: number) => number),
    },
  } as Env;

  const state = {
    getConfig: async () => env.state.config,
    getTree: async (_force?: boolean, id?: number) => {
      const t = id ?? env.state.config?.activeTree ?? 0;
      if (t in env.state.trees) return env.state.trees[t] ? { id: t, ...env.state.trees[t] } : null;
      return t === 0 ? { id: 0, nextIndex: 16, capacity: 2 ** 20, roots: env.state.roots } : null;
    },
    getRecord: async () => env.state.record,
    getPoolBalance: async () => 123_000_000n,
    spentOnChain: async (nfs: Uint8Array[]) => nfs.map(() => env.state.spent),
    invalidateTree: () => undefined,
    invalidateConfig: () => undefined,
    invalidateRecords: () => undefined,
  } as unknown as VeiledState;
  const rpc = {
    getBalance: async () => env.rpc.balanceLamports,
    getMinimumBalanceForRentExemption: async (bytes: number) => {
      if (!env.rpc.rent) throw new Error('rent unavailable');
      return env.rpc.rent(bytes);
    },
    getAccountInfo: async (k: PublicKey) => {
      if (env.rpc.missing.has(k.toBase58())) return null;
      const set = env.rpc.accounts.get(k.toBase58());
      if (set) return { data: set };
      const data = Buffer.alloc(165);
      data.writeBigUInt64LE(env.rpc.tokenAmount, 64);
      return { data };
    },
    getTokenAccountsByOwner: async () => ({ value: [] }),
  };
  env.run = vi.fn(async () => ({ signature: '5'.repeat(88), slot: 1234, unitsConsumed: 610_000, size: 979 }));
  const table = new AddressLookupTableAccount({
    key: Keypair.generate().publicKey,
    state: { deactivationSlot: BigInt('18446744073709551615'), lastExtendedSlot: 1, lastExtendedSlotStartIndex: 0, addresses: [] },
  });
  env.screeningProvider = provider ?? new DenylistProvider(new Set());
  const screening = new ScreeningService(env.screeningProvider, new ScreeningSigner(Keypair.generate().secretKey), { ttlSec: 600, cluster: 3, programId: program.programId });
  const silent = { info() {}, warn() {}, error() {}, debug() {} } as unknown as RelayerOptions['log'];

  env.svc = new RelayService({
    program,
    state,
    rpc: rpc as unknown as RelayerOptions['rpc'],
    repo,
    payer: Keypair.generate(),
    sender: { run: env.run } as unknown as RelayerOptions['sender'],
    alts: { addresses: async () => [], table: async () => table, ensureMarket: async () => table } as unknown as RelayerOptions['alts'],
    screening,
    verifier,
    readMarket: async () => env.market,
    log: silent,
    clusterCode: 3,
    fees: { solUsd: 0, marginBps: 2000, priorityMicroLamports: 20_000, cuLimit: 1_000_000, minFee: 10_000n },
    minValiditySec: 20,
    marketEndMarginSec: 30,
    maxInflight: 8,
    refuseSol: 0.05,
    alertSol: 0.5,
    ataCreatesPerHour: 30,
    nullifierPer10Min: 100,
    paused: false,
    now: () => NOW,
    ...opts,
  });
  env.relay = async (b: unknown) => env.svc.relay(parseRelayBody(b, { proofBytes: env.svc.opts.program.proofBytes }));
  return env;
}
