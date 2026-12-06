// On-chain state of the venue program, read directly (authoritative, independent of the indexer): VenueConfig, single
// Market accounts and the list of every Market (cached, for /v1/venue/markets); turbo rounds and feeds, the committee,
// and the Pyth or Chainlink prices the feeds name; the parlay pool, its approved legs and tickets, with the slot they
// were read at (K-1 prices on that slot); evidence pots and items (actions 16–17); crowd-seeded launches (LAUNCH-DESIGN
// §5), and what a turbo-coded relay names (a round, a launch, or a launched market: the alias of §4).
//
// Every single-account read goes through one AccountCache (wave 4): batched getMultipleAccounts calls, a short-lived
// cache, and concurrent reads of the same account joined. Each read says how it may be served:
// - 'fresh' (the default): read now. Relays, /v1/quote, /v1/venue/quote and /v1/venue/parlay/quote read this way, so
//   they never act on a cached account.
// - 'view': display reads (market detail, votes, history, rounds, parlay pool and tickets, /v1/config). They may be
//   served an account read up to `accountMs` ago (VENUE_ACCOUNT_CACHE_MS; VenueConfig and the committee up to
//   `configMs`).
import { PublicKey, SystemProgram, type AccountInfo, type Connection } from '@solana/web3.js';
import { AccountCache, type AccountCacheStats, type CachedInfo } from '../chain/account-cache.js';
import {
  assetIdFromHash, base58, decodeEvidenceItem, decodeEvidencePot, decodeLaunch, EVIDENCE_ITEM_BYTES, EVIDENCE_ITEM_LEGACY_BYTES, evidenceItemAddress,
  evidencePotAddress, isLaunchAccount, LAUNCH_ACCOUNT_BYTES, launchAccountDiscriminator,
  type EvidenceItem,
  type EvidencePot,
  type LaunchAccount,
} from '../sdk.js';
import { unhex } from '../util/bytes.js';
import {
  accountFieldOffset, MARKET_ACCOUNT_BYTES, PARLAY, type CommitteeAccount, type ParlayGlobalsAccount, type ParlayTicketAccount,
  type TurboFeedAccount, type TurboRoundAccount, type VenueConfigInfo, type VenueMarket, type VenueProgram,
} from './program.js';
import { CHAINLINK_STORE } from './chainlink.js';
import { readOraclePrice, type OracleName, type PriceRead } from './oracle.js';

export type { OraclePrice, PriceRead } from './oracle.js';

type Rpc = Pick<Connection, 'getProgramAccounts' | 'getMinimumBalanceForRentExemption' | 'getMultipleAccountsInfoAndContext'>;
type Info = Pick<AccountInfo<Buffer>, 'owner' | 'data'>;

const u64Le = (v: bigint): Uint8Array => {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, v, true);
  return b;
};

class Cached<T> {
  private value?: { at: number; v: T };
  private inflight?: Promise<T>;
  constructor(
    private readonly ttlMs: number,
    private readonly load: () => Promise<T>,
  ) {}
  get(force = false): Promise<T> {
    if (!force && this.value && Date.now() - this.value.at < this.ttlMs) return Promise.resolve(this.value.v);
    if (this.inflight) return this.inflight;
    this.inflight = this.load()
      .then((v) => {
        this.value = { at: Date.now(), v };
        return v;
      })
      .finally(() => {
        this.inflight = undefined;
      });
    return this.inflight;
  }
  invalidate() {
    this.value = undefined;
  }
}

/** What a market address holds, as the relayer needs to tell the cases apart. */
export type MarketRead =
  | { kind: 'missing' }
  /** Owned by another program, or not a Market of this program's layout, or not the PDA of its own id. */
  | { kind: 'foreign'; owner: string; reason: string }
  | { kind: 'market'; market: VenueMarket };

/** What a round address holds (the relayer tells the cases apart, as for markets). */
export type RoundRead =
  | { kind: 'missing' }
  | { kind: 'foreign'; owner: string; reason: string }
  | { kind: 'round'; round: TurboRoundAccount };

/** A Launch account (packages/sdk/src/venue/launch.ts) and where it was read. */
export interface VenueLaunchAccount extends LaunchAccount {
  address: string;
}

/** What a launch address holds (as the venue's `load_launch`: owner, layout, the PDA of its stored id and bump). */
export type LaunchRead =
  | { kind: 'missing' }
  | { kind: 'foreign'; owner: string; reason: string }
  | { kind: 'launch'; launch: VenueLaunchAccount };

/**
 * What the venue account of a TURBO_BET / TURBO_CLAIM is to the program's alias (`launch::execute::alias_of`): a Launch
 * (a pledge or a withdrawal), a Market that came from a launch (an exit), or else whatever `execute_turbo` sees, a
 * round or not.
 */
export type TurboTargetRead = RoundRead | { kind: 'launch'; launch: VenueLaunchAccount } | { kind: 'launched_market'; market: VenueMarket };

/** What the ParlayGlobals address holds: nothing before `init_parlay`, else the pool. */
export type GlobalsRead = { kind: 'missing' } | { kind: 'foreign'; owner: string; reason: string } | { kind: 'globals'; globals: ParlayGlobalsAccount };

/** What a ticket address holds (as the venue's `load_ticket` tells them apart). */
export type TicketRead =
  | { kind: 'missing' }
  | { kind: 'foreign'; owner: string; reason: string }
  | { kind: 'ticket'; ticket: ParlayTicketAccount };

/** The parlay accounts of one slip, read in one call at one slot (K-1 prices the legs on that slot). */
/** What an EvidencePot address holds (load_pot: owner, layout, the PDA of its stored market id). */
export type PotRead =
  | { kind: 'missing' }
  | { kind: 'foreign'; owner: string; reason: string }
  | { kind: 'pot'; address: PublicKey; pot: EvidencePot };

/**
 * What an EvidenceItem address holds (load_item: owner, layout, the PDA of its stored item id). 'missing' includes an
 * empty system-owned (pre-funded) account: EVIDENCE_COMMIT creates the item there all the same.
 */
export type ItemRead =
  | { kind: 'missing' }
  | { kind: 'foreign'; owner: string; reason: string }
  | { kind: 'item'; address: PublicKey; item: EvidenceItem; bytes: number };

/** A pot, its market and (optionally) an item, read in one call. */
export interface EvidenceRead {
  pot: PotRead;
  market: MarketRead;
  item: ItemRead | null;
}

export interface SlipRead {
  slot: number;
  globals: GlobalsRead;
  legs: MarketRead[];
  /** The ticket address, when asked: null = no account there (or an empty system account a buy may still use). */
  ticket: Info | null;
}

/** The approved parlay legs and the slot they were read at. */
export interface ParlayLegsRead {
  slot: number;
  markets: VenueMarket[];
}

/** Pyth accounts read at most this often each (the feed list holds a handful; devnet pushes every 30–60 s). */
const PRICE_TTL_MS = 5_000;
/** Chainlink accounts read at most this often each: devnet transmits about every 3 s and the app polls each second. */
export const CHAINLINK_PRICE_TTL_MS = 1_000;
/** How old a display read of a venue account may be by default (ms). */
export const DEFAULT_ACCOUNT_CACHE_MS = 3_000;

/** How a single-account read may be served: read now, or (display only) from the short-lived cache. */
export type ReadMode = 'fresh' | 'view';

export interface VenueStateTtl {
  /** VenueConfig and the committee, for display. */
  configMs?: number;
  /** The getProgramAccounts list of every Market. */
  marketsMs?: number;
  roundsMs?: number;
  feedsMs?: number;
  /** Pyth price accounts, for display. */
  priceMs?: number;
  /** Chainlink price accounts, for display. */
  chainlinkPriceMs?: number;
  /** ParlayGlobals (display) and the approved legs list. */
  parlayMs?: number;
  /** The getProgramAccounts list of every Launch. */
  launchesMs?: number;
  /** Any other account read for display (markets, rounds, tickets). */
  accountMs?: number;
  /** How long reads wait to go out together. */
  batchMs?: number;
}

export class VenueState {
  private readonly accounts: AccountCache;
  private readonly markets: Cached<Map<string, VenueMarket>>;
  private readonly rounds: Cached<Map<string, TurboRoundAccount>>;
  private readonly feeds: Cached<TurboFeedAccount[]>;
  private readonly rent: Cached<number>;
  private readonly ticketRent: Cached<number>;
  private readonly itemRent: Cached<number>;
  private readonly legacyItemRent: Cached<number>;
  private readonly parlayLegs: Cached<ParlayLegsRead>;
  private readonly launches: Cached<Map<string, VenueLaunchAccount>>;
  private readonly configMs: number;
  private readonly parlayMs: number;
  private readonly priceTtl: number;
  private readonly chainlinkPriceTtl: number;
  /** Price accounts seen owned by the Chainlink store: read on its shorter TTL even when the caller gives no hint. */
  private readonly chainlinkAccounts = new Set<string>();

  constructor(
    readonly program: VenueProgram,
    private readonly rpc: Rpc,
    ttl: VenueStateTtl = {},
  ) {
    this.accounts = new AccountCache(rpc, { ttlMs: ttl.accountMs ?? DEFAULT_ACCOUNT_CACHE_MS, batchMs: ttl.batchMs });
    this.configMs = ttl.configMs ?? 15_000;
    this.parlayMs = ttl.parlayMs ?? 5_000;
    this.markets = new Cached(ttl.marketsMs ?? 10_000, async () => {
      const out = new Map<string, VenueMarket>();
      for (const { pubkey, account } of await this.accountsOf('Market')) {
        const r = this.classify(pubkey, account);
        if (r.kind === 'market') out.set(pubkey.toBase58(), r.market);
      }
      return out;
    });
    this.rounds = new Cached(ttl.roundsMs ?? 5_000, async () => {
      const out = new Map<string, TurboRoundAccount>();
      for (const { pubkey, account } of await this.accountsOf('TurboRound')) {
        const r = this.classifyRound(pubkey, account);
        if (r.kind === 'round') out.set(pubkey.toBase58(), r.round);
      }
      return out;
    });
    this.feeds = new Cached(ttl.feedsMs ?? 30_000, async () => {
      const out: TurboFeedAccount[] = [];
      for (const { pubkey, account } of await this.accountsOf('TurboFeed')) {
        try {
          const f = this.program.decodeFeed(pubkey, Buffer.from(account.data));
          // A feed lives at `["feed", symbol]`: an account elsewhere is not one.
          if (this.program.feedPda(f.symbol).equals(pubkey)) out.push(f);
        } catch {
          // Not this layout: skipped.
        }
      }
      return out.sort((a, b) => a.symbol.localeCompare(b.symbol));
    });
    this.priceTtl = ttl.priceMs ?? PRICE_TTL_MS;
    this.chainlinkPriceTtl = ttl.chainlinkPriceMs ?? CHAINLINK_PRICE_TTL_MS;
    // Rent of a new Market (MKT_CREATE pays it): read from the cluster, refreshed hourly.
    this.rent = new Cached(3_600_000, () => this.rpc.getMinimumBalanceForRentExemption(MARKET_ACCOUNT_BYTES, 'confirmed'));
    // Rent of a new Ticket (PARLAY_BUY: the relayer pays it, `close_ticket` returns it once the ticket is finished).
    this.ticketRent = new Cached(3_600_000, () => this.rpc.getMinimumBalanceForRentExemption(PARLAY.TICKET_BYTES, 'confirmed'));
    // Rent of a new EvidenceItem (EVIDENCE_COMMIT: the relayer pays it; items are never closed).
    this.itemRent = new Cached(3_600_000, () => this.rpc.getMinimumBalanceForRentExemption(EVIDENCE_ITEM_BYTES, 'confirmed'));
    // Rent of an item committed before the advance existed: the advance grows it to EVIDENCE_ITEM_BYTES (the relayer
    // pays the difference).
    this.legacyItemRent = new Cached(3_600_000, () => this.rpc.getMinimumBalanceForRentExemption(EVIDENCE_ITEM_LEGACY_BYTES, 'confirmed'));
    // Approved legs only: the discriminator and `Market.parlay_leg` = 1, filtered by the RPC node.
    this.parlayLegs = new Cached(this.parlayMs, async () => {
      const at = Date.now();
      const res = await this.rpc.getProgramAccounts(this.program.programId, {
        commitment: 'confirmed',
        withContext: true,
        filters: [
          { memcmp: { offset: 0, bytes: base58(this.program.accountDiscriminator('Market')) } },
          { memcmp: { offset: accountFieldOffset('Market', 'parlay_leg'), bytes: base58(Uint8Array.of(1)) } },
        ],
      });
      const markets: VenueMarket[] = [];
      for (const { pubkey, account } of res.value) {
        this.accounts.put(pubkey, account, res.context.slot, at);
        const r = this.classify(pubkey, account);
        if (r.kind === 'market' && r.market.parlayLeg) markets.push(r.market);
      }
      return { slot: res.context.slot, markets };
    });
    // Every launch: the discriminator and the account's size, filtered by the RPC node.
    this.launches = new Cached(ttl.launchesMs ?? 5_000, async () => {
      const at = Date.now();
      const res = await this.rpc.getProgramAccounts(this.program.programId, {
        commitment: 'confirmed',
        withContext: true,
        filters: [{ dataSize: LAUNCH_ACCOUNT_BYTES }, { memcmp: { offset: 0, bytes: base58(launchAccountDiscriminator()) } }],
      });
      const out = new Map<string, VenueLaunchAccount>();
      for (const { pubkey, account } of res.value) {
        this.accounts.put(pubkey, account, res.context.slot, at);
        const r = this.classifyLaunch(pubkey, account);
        if (r.kind === 'launch') out.set(pubkey.toBase58(), r.launch);
      }
      return out;
    });
  }

  /** Reads `keys` as `mode` says. */
  private read(keys: readonly PublicKey[], mode: ReadMode, maxAgeMs?: number) {
    return mode === 'fresh' ? this.accounts.fresh(keys) : this.accounts.view(keys, maxAgeMs);
  }

  /** What the account cache has done (calls, keys, hits, joins). */
  get accountStats(): AccountCacheStats {
    return { ...this.accounts.stats };
  }

  /** VenueConfig, or null while the venue is not initialized on this cluster. `fresh` reads it now (relays, quotes). */
  async getConfig(fresh = false): Promise<VenueConfigInfo | null> {
    const info = (await this.read([this.program.configPda], fresh ? 'fresh' : 'view', this.configMs)).infos[0] ?? null;
    if (!info || !info.owner.equals(this.program.programId)) return null;
    return this.program.decodeConfig(Buffer.from(info.data));
  }

  /** Every Market of the venue (cached; `force` re-reads). */
  getMarkets(force = false): Promise<Map<string, VenueMarket>> {
    return this.markets.get(force);
  }

  /** Every TurboRound the venue holds now (closed rounds are gone from chain; the index keeps them). */
  getRounds(force = false): Promise<Map<string, TurboRoundAccount>> {
    return this.rounds.get(force);
  }

  /** The configured turbo feeds (enabled or not), by symbol. */
  getFeeds(force = false): Promise<TurboFeedAccount[]> {
    return this.feeds.get(force);
  }

  /** The resolution committee, or null before it is set (display: up to `configMs` old unless `fresh`). */
  async getCommittee(fresh = false): Promise<CommitteeAccount | null> {
    const info = (await this.read([this.program.committeePda], fresh ? 'fresh' : 'view', this.configMs)).infos[0] ?? null;
    if (!info || !info.owner.equals(this.program.programId)) return null;
    return this.program.decodeCommittee(Buffer.from(info.data));
  }

  /**
   * The latest price in a turbo price account, decoded by its owner as the program does: a Pyth `PriceUpdateV2` or a
   * Chainlink `Transmissions` account ('unknown_oracle' else). Display only: Pyth accounts up to `priceMs` old,
   * Chainlink ones up to `chainlinkPriceMs` (`oracle` is the caller's hint, from the feed's feed_id; an account once
   * seen owned by the Chainlink store keeps its TTL without one).
   */
  async getPrice(account: string, oracle?: OracleName): Promise<PriceRead> {
    const chainlink = oracle === 'chainlink' || this.chainlinkAccounts.has(account);
    const info = (await this.accounts.view([new PublicKey(account)], chainlink ? this.chainlinkPriceTtl : this.priceTtl)).infos[0] ?? null;
    if (info?.owner.toBase58() === CHAINLINK_STORE) this.chainlinkAccounts.add(account);
    else this.chainlinkAccounts.delete(account);
    return readOraclePrice(info);
  }

  /** One round account: read now by default (the relayer and the turbo quotes); 'view' for display. */
  async readRound(address: PublicKey, mode: ReadMode = 'fresh'): Promise<RoundRead> {
    const info = (await this.read([address], mode)).infos[0] ?? null;
    if (!info) return { kind: 'missing' };
    return this.classifyRound(address, info);
  }

  /** Every Launch of the venue (cached a few seconds; `force` re-reads). */
  getLaunches(force = false): Promise<Map<string, VenueLaunchAccount>> {
    return this.launches.get(force);
  }

  /** One launch account: read now by default (the relayer); 'view' for display. */
  async readLaunch(address: PublicKey, mode: ReadMode = 'fresh'): Promise<LaunchRead> {
    const info = (await this.read([address], mode)).infos[0] ?? null;
    if (!info) return { kind: 'missing' };
    return this.classifyLaunch(address, info);
  }

  /**
   * The venue account of a turbo-coded relay, read now, as the program's alias tells it apart: a venue-owned Launch,
   * a venue Market whose `launch_lp_rate` is not zero, and anything else exactly as `readRound` sees it.
   */
  async readTurboTarget(address: PublicKey, mode: ReadMode = 'fresh'): Promise<TurboTargetRead> {
    const info = (await this.read([address], mode)).infos[0] ?? null;
    if (!info) return { kind: 'missing' };
    if (info.owner.equals(this.program.programId) && info.data.length >= 8) {
      const disc = info.data.subarray(0, 8);
      if (Buffer.from(disc).equals(Buffer.from(launchAccountDiscriminator()))) return this.classifyLaunch(address, info);
      if (Buffer.from(disc).equals(Buffer.from(this.program.accountDiscriminator('Market')))) {
        const r = this.classify(address, info);
        if (r.kind === 'market' && (r.market.launchLpRate[0] !== 0n || r.market.launchLpRate[1] !== 0n)) return { kind: 'launched_market', market: r.market };
      }
    }
    return this.classifyRound(address, info);
  }

  /** As the venue loads a launch (`load_launch`): owner, layout, and the PDA of its stored market id and bump. */
  classifyLaunch(address: PublicKey, info: Info): LaunchRead {
    const owner = info.owner.toBase58();
    if (!info.owner.equals(this.program.programId)) return { kind: 'foreign', owner, reason: 'not owned by the venue program' };
    const data = Uint8Array.from(info.data);
    if (!isLaunchAccount(data)) return { kind: 'foreign', owner, reason: 'not a Launch account' };
    const launch = decodeLaunch(data);
    let pda: PublicKey;
    try {
      pda = PublicKey.createProgramAddressSync([Buffer.from('launch'), Buffer.from(u64Le(launch.marketId)), Uint8Array.of(launch.bump)], this.program.programId);
    } catch {
      return { kind: 'foreign', owner, reason: 'not the PDA of its market id' };
    }
    if (!pda.equals(address)) return { kind: 'foreign', owner, reason: 'not the PDA of its market id' };
    return { kind: 'launch', launch: { address: address.toBase58(), ...launch } };
  }

  /** ParlayGlobals for display (up to `parlayMs` old unless `fresh`), with the slot it was read at. */
  async getParlayGlobals(fresh = false): Promise<{ slot: number; read: GlobalsRead }> {
    const r = await this.read([this.program.parlayGlobalsPda], fresh ? 'fresh' : 'view', this.parlayMs);
    return { slot: r.slot, read: this.classifyGlobals(r.infos[0] ?? null) };
  }

  /** The markets approved as parlay legs (cached a few seconds), with the slot they were read at. */
  getParlayLegs(force = false): Promise<ParlayLegsRead> {
    return this.parlayLegs.get(force);
  }

  /** Lamports a new Ticket locks (the relayer pays them on PARLAY_BUY). */
  ticketRentLamports(): Promise<number> {
    return this.ticketRent.get();
  }

  /**
   * ParlayGlobals, the leg markets and (optionally) the ticket address in one RPC call: what a parlay quote, relay or
   * claim depends on, read now (the default) at the slot the node answered for. 'view' (the tickets route) may serve
   * them from the cache.
   */
  async readSlip(legs: readonly PublicKey[], ticket: PublicKey | null = null, mode: ReadMode = 'fresh'): Promise<SlipRead> {
    const keys = [this.program.parlayGlobalsPda, ...legs, ...(ticket ? [ticket] : [])];
    const r = await this.read(keys, mode);
    const infos = r.infos;
    return {
      slot: r.slot,
      globals: this.classifyGlobals(infos[0] ?? null),
      legs: legs.map((k, i) => {
        const info = infos[i + 1] ?? null;
        return info ? this.classify(k, info) : { kind: 'missing' as const };
      }),
      ticket: ticket ? (infos[keys.length - 1] ?? null) : null,
    };
  }

  /** One ticket account: read now by default (claims); 'view' for display. */
  async readTicket(address: PublicKey, mode: ReadMode = 'fresh'): Promise<TicketRead> {
    const info = (await this.read([address], mode)).infos[0] ?? null;
    if (!info) return { kind: 'missing' };
    return this.classifyTicket(address, info);
  }

  /** As the venue loads the globals (`load_globals`): owner, layout and the PDA of `["parlay"]`. */
  private classifyGlobals(info: Info | null): GlobalsRead {
    if (!info) return { kind: 'missing' };
    const owner = info.owner.toBase58();
    if (!info.owner.equals(this.program.programId)) return { kind: 'foreign', owner, reason: 'not owned by the venue program' };
    try {
      return { kind: 'globals', globals: this.program.decodeParlayGlobals(this.program.parlayGlobalsPda, Buffer.from(info.data)) };
    } catch {
      return { kind: 'foreign', owner, reason: 'not a ParlayGlobals account' };
    }
  }

  /** As the venue loads a ticket (`load_ticket`): owner, layout, the PDA of its stored id, and its asset id. */
  classifyTicket(address: PublicKey, info: Info): TicketRead {
    const owner = info.owner.toBase58();
    if (!info.owner.equals(this.program.programId)) return { kind: 'foreign', owner, reason: 'not owned by the venue program' };
    let ticket: ParlayTicketAccount;
    try {
      ticket = this.program.decodeTicket(address, Buffer.from(info.data));
    } catch {
      return { kind: 'foreign', owner, reason: 'not a parlay ticket account' };
    }
    const id = unhex(ticket.ticketId);
    if (!this.program.ticketPda(id).equals(address)) return { kind: 'foreign', owner, reason: 'not the PDA of its ticket id' };
    if (assetIdFromHash(id) !== ticket.assetId) return { kind: 'foreign', owner, reason: 'its asset id is not the one of its ticket id' };
    return { kind: 'ticket', ticket };
  }

  /** Lamports a new EvidenceItem locks (the relayer pays them on EVIDENCE_COMMIT). */
  itemRentLamports(): Promise<number> {
    return this.itemRent.get();
  }

  /** Lamports an item of `bytes` needs to grow to EVIDENCE_ITEM_BYTES (an advance on an item older than it); 0 when full. */
  async itemGrowLamports(bytes: number): Promise<number> {
    if (bytes >= EVIDENCE_ITEM_BYTES) return 0;
    const [full, legacy] = await Promise.all([this.itemRent.get(), this.legacyItemRent.get()]);
    return Math.max(0, full - legacy);
  }

  /** One EvidencePot account, read now (a quote names the pot). */
  async readEvidencePot(address: PublicKey): Promise<PotRead> {
    const info = (await this.read([address], 'fresh')).infos[0] ?? null;
    return this.classifyPot(address, info, null);
  }

  /** One EvidenceItem account, read now (a claim names the item). */
  async readEvidenceItem(address: PublicKey): Promise<ItemRead> {
    const info = (await this.read([address], 'fresh')).infos[0] ?? null;
    return this.classifyItem(address, info);
  }

  /**
   * The pot of `marketId`, its Market and (when given) an item, read now in one call: what EVIDENCE_COMMIT and
   * EVIDENCE_CLAIM depend on.
   */
  async readEvidence(marketId: bigint, item: PublicKey | null): Promise<EvidenceRead> {
    const pot = evidencePotAddress(marketId, this.program.programId);
    const market = this.program.marketPda(marketId);
    const keys = [pot, market, ...(item ? [item] : [])];
    const infos = (await this.read(keys, 'fresh')).infos;
    const m = infos[1] ?? null;
    return {
      pot: this.classifyPot(pot, infos[0] ?? null, marketId),
      market: m ? this.classify(market, m) : { kind: 'missing' },
      item: item ? this.classifyItem(item, infos[2] ?? null) : null,
    };
  }

  private classifyPot(address: PublicKey, info: Info | null, marketId: bigint | null): PotRead {
    if (!info) return { kind: 'missing' };
    const owner = info.owner.toBase58();
    if (!info.owner.equals(this.program.programId)) return { kind: 'foreign', owner, reason: 'not owned by the venue program' };
    let pot: EvidencePot;
    try {
      pot = decodeEvidencePot(Uint8Array.from(info.data));
    } catch {
      return { kind: 'foreign', owner, reason: 'not an EvidencePot account' };
    }
    if (marketId !== null && pot.marketId !== marketId) return { kind: 'foreign', owner, reason: 'not the pot of this market' };
    if (!evidencePotAddress(pot.marketId, this.program.programId).equals(address)) return { kind: 'foreign', owner, reason: 'not the PDA of its market id' };
    return { kind: 'pot', address, pot };
  }

  private classifyItem(address: PublicKey, info: Info | null): ItemRead {
    if (!info || (info.owner.equals(SystemProgram.programId) && info.data.length === 0)) return { kind: 'missing' };
    const owner = info.owner.toBase58();
    if (!info.owner.equals(this.program.programId)) return { kind: 'foreign', owner, reason: 'not owned by the venue program' };
    let item: EvidenceItem;
    try {
      item = decodeEvidenceItem(Uint8Array.from(info.data));
    } catch {
      return { kind: 'foreign', owner, reason: 'not an EvidenceItem account' };
    }
    if (!evidenceItemAddress(item.itemId, this.program.programId).equals(address)) return { kind: 'foreign', owner, reason: 'not the PDA of its item id' };
    return { kind: 'item', address, item, bytes: info.data.length };
  }

  /** Lamports a new Market account locks (the relayer pays them on MKT_CREATE). */
  marketRentLamports(): Promise<number> {
    return this.rent.get();
  }

  /**
   * Whether `propose_launch` would find its two PDAs taken (launch/instructions.rs), read now: the Market PDA holding
   * data (an MKT_CREATE of the same text), the Launch PDA holding data or owned by another program. Lamports alone (a
   * pre-funded PDA) do not count: the program creates over them.
   */
  async proposeTargets(market: PublicKey, launch: PublicKey): Promise<{ market: boolean; launch: boolean }> {
    const [m, l] = (await this.read([market, launch], 'fresh')).infos;
    return {
      market: !!m && m.data.length > 0,
      launch: !!l && (l.data.length > 0 || !l.owner.equals(SystemProgram.programId)),
    };
  }

  /** One market account: read now by default (the relayer and the quotes); 'view' for display. */
  async readMarket(address: PublicKey, mode: ReadMode = 'fresh'): Promise<MarketRead> {
    const info = (await this.read([address], mode)).infos[0] ?? null;
    if (!info) return { kind: 'missing' };
    return this.classify(address, info);
  }

  /** Several market accounts in one call (display), each as `readMarket` tells them apart. */
  async viewMarkets(addresses: readonly PublicKey[]): Promise<MarketRead[]> {
    const r = await this.accounts.view(addresses);
    return addresses.map((a, i) => {
      const info = r.infos[i] ?? null;
      return info ? this.classify(a, info) : { kind: 'missing' as const };
    });
  }

  /** Accounts of any kind for display (e.g. vote PDAs: null = closed), batched with the other reads. */
  async viewAccounts(addresses: readonly PublicKey[]): Promise<(CachedInfo | null)[]> {
    return (await this.accounts.view(addresses)).infos;
  }

  /** The market at `address`, or null when it is not a venue Market. */
  async getMarket(address: PublicKey, mode: ReadMode = 'fresh'): Promise<VenueMarket | null> {
    const r = await this.readMarket(address, mode);
    return r.kind === 'market' ? r.market : null;
  }

  private classify(address: PublicKey, info: Info): MarketRead {
    const owner = info.owner.toBase58();
    if (!info.owner.equals(this.program.programId)) return { kind: 'foreign', owner, reason: 'not owned by the venue program' };
    let market: VenueMarket;
    try {
      market = this.program.decodeMarket(address, Buffer.from(info.data));
    } catch {
      return { kind: 'foreign', owner, reason: 'not a venue Market account' };
    }
    // The venue re-derives every market's address from its id (load_market): an account elsewhere is not a market.
    if (!this.program.marketPda(market.id).equals(address)) return { kind: 'foreign', owner, reason: 'not the PDA of its market id' };
    return { kind: 'market', market };
  }

  /** The venue's accounts of one type, by discriminator; each also goes into the account cache. */
  private async accountsOf(name: 'Market' | 'TurboRound' | 'TurboFeed') {
    const at = Date.now();
    const res = await this.rpc.getProgramAccounts(this.program.programId, {
      commitment: 'confirmed',
      withContext: true,
      filters: [{ memcmp: { offset: 0, bytes: base58(this.program.accountDiscriminator(name)) } }],
    });
    for (const { pubkey, account } of res.value) this.accounts.put(pubkey, account, res.context.slot, at);
    return res.value;
  }

  /** As the venue loads a round (`load_round`): owner, layout, the PDA of its id and bump, and the asset id of its id. */
  private classifyRound(address: PublicKey, info: Pick<AccountInfo<Buffer>, 'owner' | 'data'>): RoundRead {
    const owner = info.owner.toBase58();
    if (!info.owner.equals(this.program.programId)) return { kind: 'foreign', owner, reason: 'not owned by the venue program' };
    let round: TurboRoundAccount;
    try {
      round = this.program.decodeRound(address, Buffer.from(info.data));
    } catch {
      return { kind: 'foreign', owner, reason: 'not a turbo round account' };
    }
    const id = unhex(round.roundId);
    if (!this.program.roundPda(id).equals(address)) return { kind: 'foreign', owner, reason: 'not the PDA of its round id' };
    if (assetIdFromHash(id) !== round.assetId) return { kind: 'foreign', owner, reason: 'its asset id is not the one of its round id' };
    return { kind: 'round', round };
  }

  /** After a relay: the lists and every cached account (the market, round, pool or ticket it changed). */
  invalidateMarkets(): void {
    this.markets.invalidate();
    this.rounds.invalidate();
    this.launches.invalidate();
    this.parlayLegs.invalidate();
    this.accounts.invalidate();
  }
  invalidateConfig(): void {
    this.feeds.invalidate();
    this.accounts.invalidate([this.program.configPda, this.program.committeePda]);
  }
}
