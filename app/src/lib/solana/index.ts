// The one public data source for the app's Solana pages, chosen by VITE_DATA_SOURCE (or ?source=mock): the services
// API on devnet, or the deterministic demo data the e2e tests and offline demos run on.
//
// NEAR-origin: web/src/data/index.ts and web/src/data/source.ts (PublicDataSource). On NEAR the app read its contract
// through lib/near/rpc; here the record is served by the services API (lib/solana/api.ts). The market list of the NEAR
// pages (lib/market-store) reads the same choice through lib/solana/market-source.ts.
import { isMockData } from './mode';
import { MockDataSource } from './mock/source';
import { marketDetail, marketList, quote, readConfig, readHealth, readRadarMarket, readRadarWallet, type ApiConfig } from './api';
import { detailToMarket, summaryToMarket, type MarketDetailView } from './chain';
import type { Health, Market, Quote, QuoteAction, RadarMarket, RadarWallet, Side } from './types';

export interface QuoteParams {
  market: string;
  action: QuoteAction;
  side: Side;
  /** micro-USDC for buys, share base units for sells */
  amount: number;
  slippageBps?: number;
  /** The market as the page has it (the demo data prices from its curve). */
  marketData?: Market;
}

/** Public data: everything in the record. Implemented by the demo data and the services API. */
export interface PublicDataSource {
  readonly kind: 'mock' | 'api';
  config(): Promise<ApiConfig>;
  markets(): Promise<Market[]>;
  market(address: string): Promise<MarketDetailView>;
  quote(params: QuoteParams): Promise<Quote>;
  radarMarket(address: string): Promise<RadarMarket>;
  radarWallet(wallet: string): Promise<RadarWallet>;
  health(): Promise<Health>;
}

/** The services API (/v1/*), adapted to the domain types. */
export const apiDataSource: PublicDataSource = {
  kind: 'api',
  config: readConfig,
  markets: async () => (await marketList()).markets.map(summaryToMarket),
  market: async (address) => detailToMarket(await marketDetail(address)),
  quote: async (p) => {
    const q = await quote({ action: p.action, amount: BigInt(p.amount), market: p.market, side: p.side === 'yes' ? 1 : 2, ...(p.slippageBps !== undefined ? { slippageBps: p.slippageBps } : {}) });
    return { ...q, action: p.action, side: p.side, market: p.market };
  },
  radarMarket: readRadarMarket,
  radarWallet: readRadarWallet,
  health: readHealth,
};

/** The demo data: web's MockDataSource over the in-browser demo pool (lib/solana/mock). */
export function mockDataSource(): PublicDataSource {
  const m = new MockDataSource();
  return {
    kind: 'mock',
    config: () => m.config(),
    markets: () => m.markets(),
    market: (address) => m.market(address),
    quote: (p) => m.quote(p),
    radarMarket: (address) => m.radarMarket(address),
    radarWallet: (wallet) => m.radarWallet(wallet),
    health: () => m.health(),
  };
}

let mock: PublicDataSource | null = null;

/** The source for this page load (the choice is read once, lib/solana/mode.ts). */
export const dataSource = (): PublicDataSource => (isMockData() ? (mock ??= mockDataSource()) : apiDataSource);
