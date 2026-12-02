// On-chain state of the venue program, read directly (authoritative, independent of the indexer): VenueConfig, single
// Market accounts (fresh, for relays and quotes) and the list of every Market (cached, for /v1/venue/markets); turbo
// rounds and feeds, the committee, and the Pyth prices the feeds name (short caches).
import { PublicKey, type AccountInfo, type Connection } from '@solana/web3.js';
import { assetIdFromHash, base58 } from '../sdk.js';
import { unhex } from '../util/bytes.js';
import {
  MARKET_ACCOUNT_BYTES, PYTH_RECEIVER, type CommitteeAccount, type TurboFeedAccount, type TurboRoundAccount, type VenueConfigInfo,
  type VenueMarket, type VenueProgram,
} from './program.js';
import { parsePriceUpdate, PythParseError, type PythPrice } from './pyth.js';

type Rpc = Pick<Connection, 'getAccountInfo' | 'getProgramAccounts' | 'getMinimumBalanceForRentExemption'>;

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

/** The latest price of a Pyth account, or why there is none. */
export type PriceRead = { ok: true; price: PythPrice } | { ok: false; reason: 'missing' | 'not_pyth' | 'unparsable' };

/** Pyth accounts read at most this often each (the feed list holds a handful). */
const PRICE_TTL_MS = 5_000;
/** Distinct price accounts cached at once (feeds are admin-set, so this is never reached in practice). */
const MAX_PRICE_ENTRIES = 64;

export class VenueState {
  private readonly config: Cached<VenueConfigInfo | null>;
  private readonly markets: Cached<Map<string, VenueMarket>>;
  private readonly rounds: Cached<Map<string, TurboRoundAccount>>;
  private readonly feeds: Cached<TurboFeedAccount[]>;
  private readonly committee: Cached<CommitteeAccount | null>;
  private readonly prices = new Map<string, Cached<PriceRead>>();
  private readonly rent: Cached<number>;
  private readonly priceTtl: number;

  constructor(
    readonly program: VenueProgram,
    private readonly rpc: Rpc,
    ttl: { configMs?: number; marketsMs?: number; roundsMs?: number; feedsMs?: number; priceMs?: number } = {},
  ) {
    this.config = new Cached(ttl.configMs ?? 15_000, async () => {
      const info = await this.rpc.getAccountInfo(this.program.configPda, 'confirmed');
      if (!info || !info.owner.equals(this.program.programId)) return null;
      return this.program.decodeConfig(Buffer.from(info.data));
    });
    this.markets = new Cached(ttl.marketsMs ?? 10_000, async () => {
      const res = await this.rpc.getProgramAccounts(this.program.programId, {
        commitment: 'confirmed',
        filters: [{ memcmp: { offset: 0, bytes: base58(this.program.accountDiscriminator('Market')) } }],
      });
      const out = new Map<string, VenueMarket>();
      for (const { pubkey, account } of res) {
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
    this.committee = new Cached(ttl.configMs ?? 15_000, async () => {
      const info = await this.rpc.getAccountInfo(this.program.committeePda, 'confirmed');
      if (!info || !info.owner.equals(this.program.programId)) return null;
      return this.program.decodeCommittee(Buffer.from(info.data));
    });
    this.priceTtl = ttl.priceMs ?? PRICE_TTL_MS;
    // Rent of a new Market (MKT_CREATE pays it): read from the cluster, refreshed hourly.
    this.rent = new Cached(3_600_000, () => this.rpc.getMinimumBalanceForRentExemption(MARKET_ACCOUNT_BYTES, 'confirmed'));
  }

  /** VenueConfig, or null while the venue is not initialized on this cluster. */
  getConfig(force = false): Promise<VenueConfigInfo | null> {
    return this.config.get(force);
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

  /** The resolution committee, or null before it is set. */
  getCommittee(force = false): Promise<CommitteeAccount | null> {
    return this.committee.get(force);
  }

  /** The latest price in a Pyth `PriceUpdateV2` account (cached a few seconds per account). */
  getPrice(account: string): Promise<PriceRead> {
    let c = this.prices.get(account);
    if (!c) {
      if (this.prices.size >= MAX_PRICE_ENTRIES) this.prices.delete(this.prices.keys().next().value as string);
      c = new Cached(this.priceTtl, async (): Promise<PriceRead> => {
        const info = await this.rpc.getAccountInfo(new PublicKey(account), 'confirmed');
        if (!info) return { ok: false, reason: 'missing' };
        if (info.owner.toBase58() !== PYTH_RECEIVER) return { ok: false, reason: 'not_pyth' };
        try {
          return { ok: true, price: parsePriceUpdate(Uint8Array.from(info.data)) };
        } catch (e) {
          if (e instanceof PythParseError) return { ok: false, reason: 'unparsable' };
          throw e;
        }
      });
      this.prices.set(account, c);
    }
    return c.get();
  }

  /** One round account, read now (never cached): what the relayer and the turbo quotes check. */
  async readRound(address: PublicKey): Promise<RoundRead> {
    const info = await this.rpc.getAccountInfo(address, 'confirmed');
    if (!info) return { kind: 'missing' };
    return this.classifyRound(address, info);
  }

  /** Lamports a new Market account locks (the relayer pays them on MKT_CREATE). */
  marketRentLamports(): Promise<number> {
    return this.rent.get();
  }

  /** One market account, read now (never cached): what the relayer and the quote endpoints check. */
  async readMarket(address: PublicKey): Promise<MarketRead> {
    const info = await this.rpc.getAccountInfo(address, 'confirmed');
    if (!info) return { kind: 'missing' };
    return this.classify(address, info);
  }

  /** The market at `address`, or null when it is not a venue Market. */
  async getMarket(address: PublicKey): Promise<VenueMarket | null> {
    const r = await this.readMarket(address);
    return r.kind === 'market' ? r.market : null;
  }

  private classify(address: PublicKey, info: Pick<AccountInfo<Buffer>, 'owner' | 'data'>): MarketRead {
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

  /** The venue's (owner-checked) accounts of one type, by discriminator. */
  private async accountsOf(name: 'TurboRound' | 'TurboFeed') {
    return this.rpc.getProgramAccounts(this.program.programId, {
      commitment: 'confirmed',
      filters: [{ memcmp: { offset: 0, bytes: base58(this.program.accountDiscriminator(name)) } }],
    });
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

  invalidateMarkets(): void {
    this.markets.invalidate();
    this.rounds.invalidate();
  }
  invalidateConfig(): void {
    this.config.invalidate();
    this.feeds.invalidate();
    this.committee.invalidate();
  }
}
