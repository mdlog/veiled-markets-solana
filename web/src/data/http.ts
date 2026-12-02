/**
 * The services API (services/api, ARCHITECTURE section 8) through the SDK's typed client, `VeiledApi`
 * (@veiled/sdk/api). This file only adapts: wire types to the app's domain types (api-adapter.ts), and the client's
 * `ApiClientError` to a `DataError` the UI can explain in plain language.
 *
 * While the Veiled program is not deployed (or the relayer is off), the private side runs as a demo pool in this
 * browser (src/private/mode-core.ts). Markets, prices and Radar holders stay real; the demo pool's own trades are
 * merged in and marked `simulated`, so the Radar and activity views still show where a private trade lands.
 */
import { ApiClientError, VeiledApi } from '@veiled/sdk/api/client'
import type {
  ActionName,
  MarketSummary,
  QuoteResponse,
  RegisterMarketResponse,
  RelayRequest as WireRelayRequest,
  TreeLeaf as WireTreeLeaf,
} from '@veiled/sdk/api/types'
import { config as appConfig } from '@/config'
import { resolvePrivateMode } from '@/private/mode-core'
import {
  adaptConfig,
  adaptHealth,
  adaptMarket,
  adaptMarketDetail,
  adaptQuote,
  adaptRadarMarket,
  adaptRadarWallet,
  adaptScreen,
  adaptTree,
} from './api-adapter'
import { rememberMarkets } from './market-registry'
import { mockChain } from './mock/chain'
import { mockConfig, quoteFor, withDemoListing, withVeiledRow } from './mock/source'
import type { PoolGateway, PublicDataSource, QuoteParams } from './source'
import {
  DataError,
  type ApiConfig,
  type DataErrorCode,
  type Health,
  type Market,
  type MarketDetail,
  type Quote,
  type RadarMarket,
  type RadarWallet,
  type RelayRequest,
  type RelayResult,
  type ScreenAttestation,
  type TreeLeaf,
  type TreeRoot,
} from './types'

/** Server codes (services/api) the UI has its own wording for. */
const CODES: Record<string, [DataErrorCode, string]> = {
  screening_refused: ['screening-refused', 'Screening refused this address.'],
  deposits_paused: ['deposits-paused', 'Deposits are paused.'],
  fee_too_low: ['relayer-refused', 'The relayer fee went up while your proof was built.'],
  unknown_root: ['stale-root', 'The pool moved on while your proof was built.'],
  nullifier_spent: ['relayer-refused', 'These notes were already spent.'],
  duplicate_nullifier: ['relayer-refused', 'These notes were already spent.'],
  expired: ['relayer-refused', 'This order expired before it was sent.'],
  market_closed: ['market-expired', 'This market has stopped trading.'],
  market_not_resolved: ['market-expired', 'This market has not been resolved yet.'],
  losing_side: ['relayer-refused', 'Only the winning side can be redeemed.'],
  slippage: ['slippage', 'The price moved past your limit.'],
  invalid_proof: ['relayer-refused', 'The relayer could not verify this proof.'],
  origin_mismatch: ['relayer-refused', 'Money can only go back to the wallet it came from.'],
  relayer_disabled: ['relayer-down', 'The relayer is not running on this server.'],
  relayer_paused: ['relayer-down', 'The relayer is paused.'],
  relayer_busy: ['relayer-down', 'The relayer is busy.'],
  relayer_underfunded: ['relayer-down', 'The relayer is low on SOL.'],
  rpc_rate_limited: ['rate-limited', 'The Solana RPC is rate limiting the Veiled API.'],
  rate_limited: ['rate-limited', 'Too many requests right now.'],
  rate_limited_global: ['rate-limited', 'Too many requests right now.'],
  nullifier_rate_limited: ['rate-limited', 'Too many attempts with these notes.'],
  not_a_market: ['not-found', 'No pm-AMM market at this address.'],
  market_delisted: ['market-unlisted', 'This market is not open for new private buys.'],
  market_not_listed: ['market-unlisted', 'This market is not yet open for private buys.'],
  market_unlisted: ['market-unlisted', 'This market is not yet open for private buys.'],
  buy_too_large: ['buy-too-large', 'This buy is larger than a private buy can be in this market.'],
  fee_too_high: ['fee-too-high', 'The relayer fee is above the program\'s fee cap.'],
  market_not_registered: ['market-not-registered', 'This market is not registered with Veiled yet.'],
  wrong_collateral: ['market-delisted', 'This market does not settle in the pool USDC.'],
  registration_budget_exhausted: ['rate-limited', 'The relayer has registered many markets just now.'],
  markets_unavailable: ['network', 'The market list is still loading on the server.'],
}

/** ApiClientError (or anything else) → DataError, keeping the server's message as the detail. */
export function toDataError(e: unknown, path = ''): DataError {
  if (e instanceof DataError) return e
  if (e instanceof ApiClientError) {
    const known = CODES[e.code]
    if (known) return new DataError(known[0], known[1], e.message)
    if (e.status === 0) return new DataError('network', 'Could not reach the Veiled API.', e.message)
    if (e.status === 429) return new DataError('rate-limited', 'Too many requests right now.', e.message)
    if (e.status === 404) return new DataError('not-found', 'Not found.', `${path} ${e.message}`.trim())
    if (path.startsWith('/v1/relay')) {
      return e.status >= 500
        ? new DataError('relayer-down', 'The relayer is unavailable.', e.message)
        : new DataError('relayer-refused', 'The relayer refused this transaction.', e.message)
    }
    return new DataError('network', `The Veiled API answered ${e.status}.`, `${e.code}: ${e.message}`)
  }
  return new DataError('network', 'Could not reach the Veiled API.', String(e))
}

async function call<T>(path: string, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn()
  } catch (e) {
    throw toDataError(e, path)
  }
}

export function createApi(baseUrl = appConfig.apiUrl, timeoutMs = 15_000): VeiledApi {
  return new VeiledApi({ baseUrl, timeoutMs })
}

/** How many ended markets the list carries (the API sorts them newest first). */
const ENDED_LIMIT = { expired: 40, resolved: 60 }

export class ApiDataSource implements PublicDataSource {
  readonly kind = 'api' as const
  private cfg: Promise<ApiConfig> | null = null

  constructor(private readonly api: VeiledApi = createApi()) {}

  config() {
    this.cfg ??= call('/v1/config', () => this.api.config()).then(adaptConfig)
    this.cfg.catch(() => {
      this.cfg = null
    })
    return this.cfg
  }

  /** True while private actions run against the in-browser demo pool (program not deployed or relayer off). */
  private async demoPool(): Promise<boolean> {
    const cfg = await this.config().catch(() => undefined)
    return resolvePrivateMode(cfg) === 'mock'
  }

  async markets(): Promise<Market[]> {
    const [live, expired, resolved] = await Promise.all([
      call('/v1/markets', () => this.api.markets({ status: 'live' })),
      call('/v1/markets', () => this.api.markets({ status: 'expired', limit: ENDED_LIMIT.expired })).catch(() => null),
      call('/v1/markets', () => this.api.markets({ status: 'resolved', limit: ENDED_LIMIT.resolved })).catch(() => null),
    ])
    const summaries: MarketSummary[] = [...live.markets, ...(expired?.markets ?? []), ...(resolved?.markets ?? [])]
    // The Radar hero market stays listed even after it ends.
    if (appConfig.heroMarket && !summaries.some((m) => m.address === appConfig.heroMarket)) {
      const hero = await this.api.market(appConfig.heroMarket).catch(() => null)
      if (hero) summaries.push(hero.market)
    }
    const now = Math.floor(Date.now() / 1000)
    const adapted = summaries.map((m) => adaptMarket(m, now))
    // Demo pool: the demo program's own registrations and listings (the admin's vetting, played in this browser).
    const out = (await this.demoPool()) ? adapted.map((m) => withDemoListing(m, { vet: true, nowSec: now })) : adapted
    rememberMarkets(out)
    return out
  }

  async market(address: string): Promise<MarketDetail> {
    const [r, c, demo] = await Promise.all([
      call(`/v1/markets/${address}`, () => this.api.market(address)),
      this.config().catch(() => null),
      this.demoPool(),
    ])
    const detail = adaptMarketDetail(r, c?.authority ?? appConfig.veiledAuthority, c?.relayer)
    rememberMarkets([detail])
    if (!demo) return detail
    // Demo pool: its trades in this market join the public activity, marked simulated. Prices stay the chain's.
    const s = mockChain.get()
    const mine = s.trades.filter((t) => t.market === address).map((t) => ({ ...t, simulated: true }))
    return {
      ...withDemoListing(detail, { vet: true }),
      trades: [...mine, ...detail.trades].sort((a, b) => b.t - a.t),
    }
  }

  async quote(p: QuoteParams): Promise<Quote> {
    const side = p.side === 'yes' ? 1 : 2
    if (await this.demoPool()) {
      // No relayer to ask: price the trade in the browser from the market's curve, with the demo relayer's fee.
      if (!p.marketData?.pool) throw new DataError('market-expired', 'This market is not trading.')
      return { ...quoteFor(p.marketData, p, mockConfig().minFee), local: true }
    }
    const r: QuoteResponse = await call('/v1/quote', () =>
      this.api.quote({
        action: p.action as ActionName,
        amount: String(p.amount),
        market: p.market,
        side,
        ...(p.slippageBps !== undefined ? { slippageBps: p.slippageBps } : {}),
      }),
    )
    return adaptQuote(r, p.market, p.side)
  }

  async radarMarket(address: string): Promise<RadarMarket> {
    const [r, c, demo] = await Promise.all([
      call(`/v1/radar/market/${address}`, () => this.api.radarMarket(address)),
      this.config().catch(() => null),
      this.demoPool(),
    ])
    const radar = adaptRadarMarket(r)
    if (!demo) return radar
    const pos = mockChain.get().poolPositions[address]
    if (!pos || pos.yes + pos.no <= 0) return radar
    const authority = c?.authority ?? appConfig.veiledAuthority
    const holders = withVeiledRow(radar.holders, pos, authority).map((h) =>
      h.label === 'veiled-pool' ? { ...h, simulated: true } : h,
    )
    return { ...radar, holders }
  }

  async radarWallet(wallet: string): Promise<RadarWallet> {
    const [r, demo] = await Promise.all([
      call(`/v1/radar/wallet/${wallet}`, () => this.api.radarWallet(wallet)),
      this.demoPool(),
    ])
    const radar = adaptRadarWallet(r)
    if (!demo) return radar
    const poolEvents = mockChain
      .get()
      .poolEvents.filter((e) => e.wallet === wallet)
      .map((e) => ({ ...e, simulated: true }))
    return { ...radar, poolEvents }
  }

  async health(): Promise<Health> {
    return adaptHealth(await call('/v1/health', () => this.api.health()))
  }
}

/** The pool's own services for the SDK engine: tree, nullifiers, screening, quotes, market registration, relay. */
export class HttpPoolGateway implements PoolGateway {
  constructor(private readonly api: VeiledApi = createApi(appConfig.apiUrl, 60_000)) {}

  /** Fresh config (never cached): the fee account bound into a proof must be the one the relayer uses now. */
  async config(): Promise<ApiConfig> {
    return adaptConfig(await call('/v1/config', () => this.api.config()))
  }
  /** One page of one tree's leaves (default: the active tree). */
  async treeLeaves(from: number, tree?: number): Promise<TreeLeaf[]> {
    const r = await call('/v1/tree', () => this.api.tree(from, undefined, tree))
    return adaptTree(r)
  }
  /** Every leaf of one tree. */
  async treeAllLeaves(tree: number): Promise<TreeLeaf[]> {
    const leaves: WireTreeLeaf[] = await call('/v1/tree', () => this.api.allLeaves(0, undefined, tree))
    return adaptTree({ tree, from: 0, leaves, next: leaves.length, complete: true })
  }
  /** Every leaf of every tree, oldest tree first (F-02: notes in closed trees stay spendable). */
  async allLeaves(): Promise<TreeLeaf[]> {
    const leaves: WireTreeLeaf[] = await call('/v1/tree', () => this.api.allTrees())
    return adaptTree({ tree: 0, from: 0, leaves, next: leaves.length, complete: true })
  }
  async spentNullifiers(): Promise<Set<string>> {
    const r = await call('/v1/nullifiers', () => this.api.allNullifiers(0))
    return new Set(r.nullifiers.map((n) => n.replace(/^0x/, '').toLowerCase()))
  }
  async treeRoot(tree?: number): Promise<TreeRoot & { recentRoots: string[]; tree: number; activeTree: number }> {
    const r = await call('/v1/tree/root', () => this.api.treeRoot(tree))
    return {
      root: r.root ?? '',
      nextIndex: r.next_index,
      recentRoots: r.recent_roots ?? [],
      tree: r.tree ?? 0,
      activeTree: r.active_tree ?? 0,
    }
  }
  async screen(address: string): Promise<ScreenAttestation> {
    return adaptScreen(await call('/v1/screen', () => this.api.screen(address)))
  }
  async quote(q: { action: ActionName; amount: bigint; market?: string; side?: 1 | 2; slippageBps?: number; recipient?: string }) {
    return call('/v1/quote', () => this.api.quote(q))
  }
  /**
   * §12 decision 1: the relayer registers a market with Veiled (and pays for it) before the first private trade.
   * The user's wallet never signs `register_market`. Idempotent on the server.
   */
  async registerMarket(market: string): Promise<RegisterMarketResponse> {
    return call(`/v1/markets/${market}/register`, () => this.api.registerMarket(market))
  }
  async relay(req: RelayRequest): Promise<RelayResult> {
    return this.relayWire(req as unknown as WireRelayRequest)
  }
  /** The wire request as the SDK types it (the engine builds it with `toRelayArgs`). */
  async relayWire(req: WireRelayRequest): Promise<RelayResult> {
    const r = await call('/v1/relay', () => this.api.relay(req))
    return { signature: r.signature }
  }
}
