// Radar (PRD F8): what anyone can read about pm-AMM positions. Holders of a market = owners of its YES/NO token
// accounts; a wallet's positions = its token accounts whose mint is a pm-AMM outcome mint. The Veiled pool (token
// accounts owned by the Authority PDA) is labelled: private positions show up only as that one holder.
import { PublicKey, type Connection } from '@solana/web3.js';
import {
  decodeTokenAccount,
  marketState,
  PM_AMM_DAO,
  sidePrice,
  tokenHolders,
  TOKEN_PROGRAM_ID,
  type HolderLabel,
  type RadarHolder,
  type RadarMarketResponse,
  type RadarPosition,
  type RadarWalletResponse,
} from '../sdk.js';
import type { MarketIndex } from './market-index.js';

type Rpc = Pick<Connection, 'getProgramAccounts' | 'getTokenAccountsByOwner' | 'getMultipleAccountsInfo'>;

export interface RadarOptions {
  index: MarketIndex;
  rpc: Rpc;
  /** Veiled Authority PDA (owner of the pool's YES/NO accounts), if the program is known. */
  veiledAuthority?: string;
  cacheSec: number;
  maxHolders?: number;
}

export class NotAMarket extends Error {}

export class Radar {
  private cache = new Map<string, { at: number; v: unknown }>();

  constructor(private readonly opts: RadarOptions) {}

  private label(owner: string, marketAuthority?: string): HolderLabel | null {
    if (this.opts.veiledAuthority && owner === this.opts.veiledAuthority) return 'veiled_pool';
    if (owner === PM_AMM_DAO) return 'pm_amm_dao';
    if (marketAuthority && owner === marketAuthority) return 'market_creator';
    return null;
  }

  private async cached<T>(key: string, load: () => Promise<T>): Promise<T> {
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < this.opts.cacheSec * 1000) return hit.v as T;
    const v = await load();
    this.cache.set(key, { at: Date.now(), v });
    if (this.cache.size > 2_000) this.cache.clear();
    return v;
  }

  market(address: string): Promise<RadarMarketResponse> {
    return this.cached(`m:${address}`, async () => {
      const m = await this.opts.index.fetch(address);
      if (!m) throw new NotAMarket(address);
      const state = marketState(m);
      const [yes, no] = await Promise.all([tokenHolders(this.opts.rpc, m.yesMint), tokenHolders(this.opts.rpc, m.noMint)]);
      const sum = (h: { amount: bigint }[]) => h.reduce((a, x) => a + x.amount, 0n);
      const totals = { 1: sum(yes), 2: sum(no) } as const;
      const pool = { yes: 0n, no: 0n };
      const holders: RadarHolder[] = [];
      for (const [side, list] of [[1, yes], [2, no]] as const) {
        const price = sidePrice(state, side);
        for (const h of list) {
          const label = this.label(h.owner, m.authority);
          if (label === 'veiled_pool') pool[side === 1 ? 'yes' : 'no'] += h.amount;
          holders.push({
            owner: h.owner,
            label,
            side,
            amount: h.amount.toString(),
            value_usdc: Math.round((Number(h.amount) / 1e6) * price * 100) / 100,
            share: totals[side] > 0n ? Math.round((Number(h.amount) / Number(totals[side])) * 1e6) / 1e6 : 0,
          });
        }
      }
      holders.sort((a, b) => b.value_usdc - a.value_usdc || (BigInt(b.amount) > BigInt(a.amount) ? 1 : -1));
      return {
        cluster: this.opts.index.cluster,
        market: m.address,
        name: m.name,
        price_yes: Math.round(state.price * 1e6) / 1e6,
        holders: holders.slice(0, this.opts.maxHolders ?? 500),
        totals: {
          yes: totals[1].toString(),
          no: totals[2].toString(),
          holders: new Set(holders.map((h) => h.owner)).size,
          veiled_pool: { yes: pool.yes.toString(), no: pool.no.toString() },
        },
        updated_at: Math.floor(Date.now() / 1000),
      };
    });
  }

  wallet(address: string): Promise<RadarWalletResponse> {
    return this.cached(`w:${address}`, async () => {
      const owner = new PublicKey(address);
      const res = await this.opts.rpc.getTokenAccountsByOwner(owner, { programId: new PublicKey(TOKEN_PROGRAM_ID) }, 'confirmed');
      const positions: RadarPosition[] = [];
      for (const { pubkey, account } of res.value) {
        const t = decodeTokenAccount(account.data);
        if (t.amount === 0n) continue;
        const ref = this.opts.index.mintRef(t.mint);
        if (!ref) continue;
        const m = this.opts.index.raw(ref.market);
        if (!m) continue;
        const s = marketState(m);
        const price = sidePrice(s, ref.side);
        positions.push({
          market: m.address,
          name: m.name,
          side: ref.side,
          amount: t.amount.toString(),
          price: Math.round(price * 1e6) / 1e6,
          value_usdc: Math.round((Number(t.amount) / 1e6) * price * 100) / 100,
          status: m.resolved ? 'resolved' : s.expired ? 'expired' : 'live',
          token_account: pubkey.toBase58(),
        });
      }
      positions.sort((a, b) => b.value_usdc - a.value_usdc);
      return {
        cluster: this.opts.index.cluster,
        wallet: address,
        label: this.label(address),
        positions,
        total_value_usdc: Math.round(positions.reduce((a, p) => a + p.value_usdc, 0) * 100) / 100,
        updated_at: Math.floor(Date.now() / 1000),
      };
    });
  }
}
