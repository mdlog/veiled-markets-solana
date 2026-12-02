// Index of every pm-AMM binary market on a cluster (one getProgramAccounts call per refresh), priced with pm-AMM's
// math rescaled to now, enriched with vault collateral for live markets and the Veiled registration (MarketRecord).
// Runs for the primary cluster and, read-only, for mainnet (the same pm-AMM program runs there).
import { PublicKey, type Connection } from '@solana/web3.js';
import type { FastifyBaseLogger } from 'fastify';
import type { Repository } from '../db/repository.js';
import {
  decodeTokenAccount,
  listMarkets,
  marketState,
  readMarket,
  type ClusterName,
  type MarketSummary,
  type PmAmmMarket,
} from '../sdk.js';
import type { MarketRecordInfo } from '../veiled/program.js';

type Rpc = Pick<Connection, 'getProgramAccounts' | 'getMultipleAccountsInfo' | 'getAccountInfo'>;

export interface RegistrationSource {
  getRecords(force?: boolean): Promise<Map<string, MarketRecordInfo>>;
  /** Veiled Config (for `max_buy_bps`, §12 F-05). */
  getConfig?(force?: boolean): Promise<{ maxBuyBps: number | null } | null>;
}

/** §12 F-05: the largest BUY swap (micro-USDC) the program accepts: max_buy_bps × vault USDC / 10_000. */
export const buyCap = (maxBuyBps: number | null | undefined, vaultUsdc: bigint | null | undefined): bigint | null =>
  maxBuyBps === null || maxBuyBps === undefined || vaultUsdc === null || vaultUsdc === undefined ? null : (vaultUsdc * BigInt(maxBuyBps)) / 10_000n;

export interface MarketIndexOptions {
  cluster: ClusterName;
  rpc: Rpc;
  usdcMint: string;
  repo?: Repository;
  registrations?: RegistrationSource;
  log?: FastifyBaseLogger;
  refreshSec: number;
  now?: () => number;
}

export interface MintRef {
  market: string;
  side: 1 | 2;
}

export class MarketIndex {
  private markets = new Map<string, PmAmmMarket>();
  private liquidity = new Map<string, bigint>();
  private records = new Map<string, MarketRecordInfo>();
  private mints = new Map<string, MintRef>();
  private lastPrice = new Map<string, number>();
  private maxBuyBps: number | null = null;
  private timer?: NodeJS.Timeout;
  private refreshing?: Promise<void>;
  updatedAt: number | null = null;
  lastError: string | null = null;

  constructor(private readonly opts: MarketIndexOptions) {}

  get cluster(): ClusterName {
    return this.opts.cluster;
  }

  private now(): number {
    return this.opts.now ? this.opts.now() : Math.floor(Date.now() / 1000);
  }

  start(): void {
    const tick = () => {
      this.refresh().catch(() => undefined);
    };
    tick();
    this.timer = setInterval(tick, this.opts.refreshSec * 1000);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** Re-reads every market; concurrent callers share one refresh. */
  refresh(): Promise<void> {
    if (!this.refreshing) {
      this.refreshing = this.doRefresh().finally(() => {
        this.refreshing = undefined;
      });
    }
    return this.refreshing;
  }

  /** Waits for the first successful load (or a failure) so the first request is not served empty. */
  async ready(): Promise<void> {
    if (this.updatedAt === null) await this.refresh();
  }

  private async doRefresh(): Promise<void> {
    const t0 = Date.now();
    try {
      const list = await listMarkets(this.opts.rpc);
      const now = this.now();
      const markets = new Map(list.map((m) => [m.address, m]));
      const mints = new Map<string, MintRef>();
      for (const m of list) {
        mints.set(m.yesMint, { market: m.address, side: 1 });
        mints.set(m.noMint, { market: m.address, side: 2 });
      }
      // Vault collateral only for markets that can still trade (devnet holds ~2.3k ended test markets).
      const live = list.filter((m) => !m.resolved && m.endTs > now);
      const liquidity = new Map(this.liquidity);
      for (let i = 0; i < live.length; i += 100) {
        const batch = live.slice(i, i + 100);
        const infos = await this.opts.rpc.getMultipleAccountsInfo(batch.map((m) => new PublicKey(m.vault)), 'confirmed');
        infos.forEach((info, j) => {
          if (info && info.data.length >= 72) liquidity.set(batch[j].address, decodeTokenAccount(info.data).amount);
        });
      }
      let records = this.records;
      if (this.opts.registrations) {
        try {
          records = await this.opts.registrations.getRecords(true);
          this.maxBuyBps = (await this.opts.registrations.getConfig?.())?.maxBuyBps ?? null;
        } catch (e) {
          this.opts.log?.warn({ err: (e as Error).message }, 'market index: could not read Veiled market records');
        }
      }
      this.markets = markets;
      this.mints = mints;
      this.liquidity = liquidity;
      this.records = records;
      this.updatedAt = now;
      this.lastError = null;
      await this.snapshotPrices(live, now);
      this.opts.log?.debug({ cluster: this.cluster, markets: list.length, live: live.length, ms: Date.now() - t0 }, 'market index refreshed');
    } catch (e) {
      this.lastError = (e as Error).message;
      this.opts.log?.warn({ cluster: this.cluster, err: this.lastError }, 'market index refresh failed');
      throw e;
    }
  }

  /** Price samples for the history chart, written only when a live market's price moved. */
  private async snapshotPrices(live: PmAmmMarket[], now: number): Promise<void> {
    if (!this.opts.repo) return;
    for (const m of live) {
      const p = marketState(m, now).price;
      const last = this.lastPrice.get(m.address);
      if (last !== undefined && Math.abs(last - p) < 1e-6) continue;
      this.lastPrice.set(m.address, p);
      try {
        await this.opts.repo.snapshotPrice(this.cluster, m.address, now, p);
      } catch {
        // history is best effort
      }
    }
  }

  get size(): number {
    return this.markets.size;
  }

  mintRef(mint: string): MintRef | undefined {
    return this.mints.get(mint);
  }

  raw(address: string): PmAmmMarket | undefined {
    return this.markets.get(address);
  }

  /** A market from the index, or read from chain when it is new since the last refresh. */
  async fetch(address: string, fresh = false): Promise<PmAmmMarket | null> {
    if (!fresh) {
      const m = this.markets.get(address);
      if (m) return m;
    }
    const m = await readMarket(this.opts.rpc, address);
    if (m) {
      this.markets.set(m.address, m);
      this.mints.set(m.yesMint, { market: m.address, side: 1 });
      this.mints.set(m.noMint, { market: m.address, side: 2 });
    }
    return m;
  }

  summarize(m: PmAmmMarket): MarketSummary {
    const now = this.now();
    const s = marketState(m, now);
    const rec = this.records.get(m.address);
    const status = m.resolved ? 'resolved' : s.expired ? 'expired' : 'live';
    const liq = this.liquidity.get(m.address);
    return {
      address: m.address,
      market_id: m.marketId.toString(),
      name: m.name,
      authority: m.authority,
      collateral_mint: m.collateralMint,
      yes_mint: m.yesMint,
      no_mint: m.noMint,
      vault: m.vault,
      start_ts: m.startTs,
      end_ts: m.endTs,
      status,
      resolved: m.resolved,
      winning_side: m.winningSide,
      price_yes: round(s.price),
      price_no: round(1 - s.price),
      liquidity: liq === undefined ? null : liq.toString(),
      pool_value: Math.round(s.poolValue),
      seconds_left: s.secondsLeft,
      group: m.group,
      tradable: status === 'live' && m.collateralMint === this.opts.usdcMint,
      registered: !!rec,
      curated: rec?.curated ?? false,
      listed: rec?.listed ?? false,
      buy_cap: buyCap(this.maxBuyBps, liq)?.toString() ?? null,
    };
  }

  record(address: string): MarketRecordInfo | undefined {
    return this.records.get(address);
  }

  /** Summaries, filtered. Default: every market; `status=live` is what the trading UI wants. */
  /**
   * The markets matching `filter`. Default order: listed markets first (what the app trades), then live before ended
   * (live soonest ending first, the rest newest first). `marketId` finds one market by its pm-AMM id (decimal).
   */
  list(filter: { status?: string; collateral?: string; registered?: boolean; listed?: boolean; marketId?: string; q?: string } = {}): MarketSummary[] {
    const out: MarketSummary[] = [];
    const q = filter.q?.toLowerCase();
    for (const m of this.markets.values()) {
      if (filter.collateral && m.collateralMint !== filter.collateral) continue;
      if (filter.marketId !== undefined && m.marketId.toString() !== filter.marketId) continue;
      if (q && !m.name.toLowerCase().includes(q)) continue;
      const s = this.summarize(m);
      if (filter.status && s.status !== filter.status) continue;
      if (filter.registered !== undefined && s.registered !== filter.registered) continue;
      if (filter.listed !== undefined && s.listed !== filter.listed) continue;
      out.push(s);
    }
    return out.sort((a, b) => {
      if (a.listed !== b.listed) return a.listed ? -1 : 1;
      if (a.status === 'live' && b.status !== 'live') return -1;
      if (b.status === 'live' && a.status !== 'live') return 1;
      if (a.status === 'live') return a.end_ts - b.end_ts || (a.address < b.address ? -1 : 1);
      return b.end_ts - a.end_ts || (a.address < b.address ? -1 : 1);
    });
  }
}

const round = (x: number) => Math.round(x * 1e6) / 1e6;
