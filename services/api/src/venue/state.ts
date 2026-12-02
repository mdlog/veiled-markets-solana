// On-chain state of the venue program, read directly (authoritative, independent of the indexer): VenueConfig, single
// Market accounts (fresh, for relays and quotes) and the list of every Market (cached, for /v1/venue/markets); turbo
// rounds and feeds, the committee, and the Pyth prices the feeds name (short caches); the parlay pool, its approved
// legs and tickets (fresh with the slot they were read at, for quotes, relays and claims: K-1 prices on that slot).
import { PublicKey, type AccountInfo, type Connection } from '@solana/web3.js';
import { assetIdFromHash, base58 } from '../sdk.js';
import { unhex } from '../util/bytes.js';
import {
  accountFieldOffset, MARKET_ACCOUNT_BYTES, PARLAY, PYTH_RECEIVER, type CommitteeAccount, type ParlayGlobalsAccount, type ParlayTicketAccount,
  type TurboFeedAccount, type TurboRoundAccount, type VenueConfigInfo, type VenueMarket, type VenueProgram,
} from './program.js';
import { parsePriceUpdate, PythParseError, type PythPrice } from './pyth.js';

type Rpc = Pick<Connection, 'getAccountInfo' | 'getProgramAccounts' | 'getMinimumBalanceForRentExemption' | 'getMultipleAccountsInfoAndContext'>;
type Info = Pick<AccountInfo<Buffer>, 'owner' | 'data'>;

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

/** What the ParlayGlobals address holds: nothing before `init_parlay`, else the pool. */
export type GlobalsRead = { kind: 'missing' } | { kind: 'foreign'; owner: string; reason: string } | { kind: 'globals'; globals: ParlayGlobalsAccount };

/** What a ticket address holds (as the venue's `load_ticket` tells them apart). */
export type TicketRead =
  | { kind: 'missing' }
  | { kind: 'foreign'; owner: string; reason: string }
  | { kind: 'ticket'; ticket: ParlayTicketAccount };

/** The parlay accounts of one slip, read in one call at one slot (K-1 prices the legs on that slot). */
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
  private readonly ticketRent: Cached<number>;
  private readonly parlayGlobals: Cached<{ slot: number; read: GlobalsRead }>;
  private readonly parlayLegs: Cached<ParlayLegsRead>;
  private readonly priceTtl: number;

  constructor(
    readonly program: VenueProgram,
    private readonly rpc: Rpc,
    ttl: { configMs?: number; marketsMs?: number; roundsMs?: number; feedsMs?: number; priceMs?: number; parlayMs?: number } = {},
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
    // Rent of a new Ticket (PARLAY_BUY: the relayer pays it, `close_ticket` returns it once the ticket is finished).
    this.ticketRent = new Cached(3_600_000, () => this.rpc.getMinimumBalanceForRentExemption(PARLAY.TICKET_BYTES, 'confirmed'));
    this.parlayGlobals = new Cached(ttl.parlayMs ?? 5_000, async () => {
      const r = await this.rpc.getMultipleAccountsInfoAndContext([this.program.parlayGlobalsPda], 'confirmed');
      return { slot: r.context.slot, read: this.classifyGlobals(r.value[0] ?? null) };
    });
    // Approved legs only: the discriminator and `Market.parlay_leg` = 1, filtered by the RPC node.
    this.parlayLegs = new Cached(ttl.parlayMs ?? 5_000, async () => {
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
        const r = this.classify(pubkey, account);
        if (r.kind === 'market' && r.market.parlayLeg) markets.push(r.market);
      }
      return { slot: res.context.slot, markets };
    });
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

  /** ParlayGlobals as of a few seconds ago (GET /v1/venue/parlay), with the slot it was read at. */
  getParlayGlobals(force = false): Promise<{ slot: number; read: GlobalsRead }> {
    return this.parlayGlobals.get(force);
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
   * ParlayGlobals, the leg markets and (optionally) the ticket address in one RPC call, read now (never cached): what
   * a parlay quote, relay or claim depends on, all at the slot the node answered for.
   */
  async readSlip(legs: readonly PublicKey[], ticket: PublicKey | null = null): Promise<SlipRead> {
    const keys = [this.program.parlayGlobalsPda, ...legs, ...(ticket ? [ticket] : [])];
    const r = await this.rpc.getMultipleAccountsInfoAndContext(keys, 'confirmed');
    const infos = r.value;
    return {
      slot: r.context.slot,
      globals: this.classifyGlobals(infos[0] ?? null),
      legs: legs.map((k, i) => {
        const info = infos[i + 1] ?? null;
        return info ? this.classify(k, info) : { kind: 'missing' as const };
      }),
      ticket: ticket ? (infos[keys.length - 1] ?? null) : null,
    };
  }

  /** One ticket account, read now (never cached). */
  async readTicket(address: PublicKey): Promise<TicketRead> {
    const info = await this.rpc.getAccountInfo(address, 'confirmed');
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
    this.parlayGlobals.invalidate();
    this.parlayLegs.invalidate();
  }
  invalidateConfig(): void {
    this.config.invalidate();
    this.feeds.invalidate();
    this.committee.invalidate();
  }
}
