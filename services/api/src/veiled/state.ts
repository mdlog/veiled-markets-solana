// On-chain state of the Veiled program, read directly (authoritative, independent of the indexer): Config, Tree,
// MarketRecords. Short TTL caches keep the hot paths (relay validation, /v1/config, /v1/markets) to a few RPC calls.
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
  private readonly tree: Cached<TreeInfo | null>;
  private readonly records: Cached<Map<string, MarketRecordInfo>>;

  constructor(
    readonly program: VeiledProgram,
    private readonly rpc: Rpc,
    ttl: { configMs?: number; treeMs?: number; recordsMs?: number } = {},
  ) {
    this.config = new Cached(ttl.configMs ?? 15_000, async () => {
      const info = await this.rpc.getAccountInfo(this.program.configPda, 'confirmed');
      return info && info.owner.equals(this.program.programId) ? this.program.decodeConfig(info.data) : null;
    });
    this.tree = new Cached(ttl.treeMs ?? 2_000, async () => {
      const cfg = await this.getConfig();
      const addr = cfg?.tree ? new PublicKey(cfg.tree) : this.program.treePda;
      const info = await this.rpc.getAccountInfo(addr, 'confirmed');
      return info && info.owner.equals(this.program.programId) ? this.program.decodeTree(info.data) : null;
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
  getTree(force = false) {
    return this.tree.get(force);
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
    this.tree.invalidate();
  }
  invalidateConfig() {
    this.config.invalidate();
  }
  invalidateRecords() {
    this.records.invalidate();
  }
}
