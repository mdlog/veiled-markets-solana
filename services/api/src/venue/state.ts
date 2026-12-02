// On-chain state of the venue program, read directly (authoritative, independent of the indexer): VenueConfig, single
// Market accounts (fresh, for relays and quotes) and the list of every Market (cached, for /v1/venue/markets).
import type { AccountInfo, Connection, PublicKey } from '@solana/web3.js';
import { base58 } from '../sdk.js';
import { MARKET_ACCOUNT_BYTES, type VenueConfigInfo, type VenueMarket, type VenueProgram } from './program.js';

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

export class VenueState {
  private readonly config: Cached<VenueConfigInfo | null>;
  private readonly markets: Cached<Map<string, VenueMarket>>;
  private readonly rent: Cached<number>;

  constructor(
    readonly program: VenueProgram,
    private readonly rpc: Rpc,
    ttl: { configMs?: number; marketsMs?: number } = {},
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

  invalidateMarkets(): void {
    this.markets.invalidate();
  }
  invalidateConfig(): void {
    this.config.invalidate();
  }
}
