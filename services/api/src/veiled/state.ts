// On-chain state of the Veiled program, read directly (authoritative, independent of the indexer): Config, Trees
// (one per id since §12 F-02 rollover), MarketRecords, the Pool USDC balance. Short TTL caches keep the hot paths (relay validation, /v1/config, /v1/markets) to a few RPC calls.
import { PublicKey, type Connection } from '@solana/web3.js';
import { base58 } from '../sdk.js';
import type { MarketRecordInfo, TreeInfo, VeiledConfig, VeiledProgram } from './program.js';

type Rpc = Pick<Connection, 'getAccountInfo' | 'getProgramAccounts' | 'getMultipleAccountsInfo'>;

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

export class VeiledState {
  private readonly config: Cached<VeiledConfig | null>;
  private readonly trees = new Map<number, Cached<TreeInfo | null>>();
  private readonly records: Cached<Map<string, MarketRecordInfo>>;
  private readonly pool: Cached<bigint | null>;
  private readonly treeMs: number;

  constructor(
    readonly program: VeiledProgram,
    private readonly rpc: Rpc,
    ttl: { configMs?: number; treeMs?: number; recordsMs?: number } = {},
  ) {
    this.treeMs = ttl.treeMs ?? 2_000;
    this.config = new Cached(ttl.configMs ?? 15_000, async () => {
      const info = await this.rpc.getAccountInfo(this.program.configPda, 'confirmed');
      return info && info.owner.equals(this.program.programId) ? this.program.decodeConfig(info.data) : null;
    });
    this.pool = new Cached(ttl.configMs ?? 15_000, async () => {
      const cfg = await this.getConfig();
      if (!cfg) return null;
      const info = await this.rpc.getAccountInfo(new PublicKey(cfg.poolUsdc), 'confirmed');
      return info && info.data.length >= 72 ? Buffer.from(info.data).readBigUInt64LE(64) : null;
    });
    this.records = new Cached(ttl.recordsMs ?? 30_000, async () => {
      const disc = this.program.accountDiscriminator('MarketRecord');
      const res = await this.rpc.getProgramAccounts(this.program.programId, {
        commitment: 'confirmed',
        filters: [{ memcmp: { offset: 0, bytes: base58(disc) } }],
      });
      const out = new Map<string, MarketRecordInfo>();
      for (const { account } of res) {
        try {
          const r = this.program.decodeMarketRecord(account.data);
          out.set(r.market, r);
        } catch {
          // not a record of the current layout
        }
      }
      return out;
    });
  }

  /** Config, or null while the program is not initialized on this cluster. */
  getConfig(force = false) {
    return this.config.get(force);
  }
  /** Tree `id` (default: the active tree), or null when it does not exist (yet). */
  async getTree(force = false, id?: number): Promise<TreeInfo | null> {
    const cfg = await this.getConfig();
    const t = id ?? cfg?.activeTree ?? 0;
    let c = this.trees.get(t);
    if (!c) {
      c = new Cached(this.treeMs, async () => {
        const addr = t === (cfg?.activeTree ?? 0) && cfg ? this.program.activeTreeAddress(cfg) : this.program.treeAddress(t);
        const info = await this.rpc.getAccountInfo(addr, 'confirmed');
        if (!info || !info.owner.equals(this.program.programId)) return null;
        try {
          return this.program.decodeTree(info.data, t);
        } catch {
          return null; // a next tree still being grown (§12 F-02: realloc steps) is not a tree yet
        }
      });
      this.trees.set(t, c);
    }
    return c.get(force);
  }
  /** Pool USDC balance: what the TVL cap measures (§12 F-06). */
  getPoolBalance(force = false) {
    return this.pool.get(force);
  }
  getRecords(force = false) {
    return this.records.get(force);
  }

  /** One market's record, read fresh from chain (null if the market is not registered). */
  async getRecord(market: PublicKey): Promise<MarketRecordInfo | null> {
    const info = await this.rpc.getAccountInfo(this.program.marketRecordPda(market), 'confirmed');
    return info && info.owner.equals(this.program.programId) ? this.program.decodeMarketRecord(info.data) : null;
  }

  /** Which of these nullifiers already have a PDA on chain (spent). */
  async spentOnChain(nullifiers: Uint8Array[]): Promise<boolean[]> {
    const infos = await this.rpc.getMultipleAccountsInfo(nullifiers.map((n) => this.program.nullifierPda(n)), 'confirmed');
    return infos.map((i) => i !== null);
  }

  invalidateTree() {
    for (const c of this.trees.values()) c.invalidate();
    this.pool.invalidate();
  }
  invalidateConfig() {
    this.config.invalidate();
  }
  invalidateRecords() {
    this.records.invalidate();
  }
}
