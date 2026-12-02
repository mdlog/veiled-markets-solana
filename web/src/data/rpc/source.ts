/**
 * Live public data from the cluster RPC: every unresolved pm-AMM market and its holders, read directly from chain.
 * Used before the services API is deployed (`VITE_DATA_SOURCE=chain`). Private actions still run on the in-browser
 * mock chain; trades made there appear as a labelled demo "Veiled pool" row.
 */
import { config as appConfig, CONSTANTS } from '@/config'
import { MICRO } from '@/lib/format'
import { mockChain } from '../mock/chain'
import { MOCK_CONFIG } from '../mock/fixtures'
import { mockConfig, quoteFor, withDemoListing, withVeiledRow } from '../mock/source'
import type { PublicDataSource, QuoteParams } from '../source'
import {
  DataError,
  type ApiConfig,
  type Health,
  type Market,
  type MarketDetail,
  type Quote,
  type RadarMarket,
  type RadarPosition,
  type RadarWallet,
} from '../types'
import {
  fetchMarketAccount,
  fetchMarketAccounts,
  fetchMintHolders,
  fetchWalletTokenBalances,
  isReadableName,
  mergeHolders,
  rpc,
  toMarket,
  type DecodedMarket,
  type RpcOptions,
} from './pmamm'

const TTL_MS = 30_000

export class ChainDataSource implements PublicDataSource {
  readonly kind = 'chain' as const
  private cache: { at: number; value: Promise<{ markets: Market[]; decoded: Map<string, DecodedMarket> }> } | null =
    null

  constructor(private readonly opts: RpcOptions = { url: appConfig.rpcUrl }) {}

  private veiledAuthority() {
    return appConfig.veiledAuthority || undefined
  }

  private applyMockPool(m: Market): Market {
    const override = mockChain.get().pools[m.address]
    if (!override || !m.pool || override.lastAccrualTs < m.pool.lastAccrualTs) return m
    return toMarket(
      {
        authority: m.authority,
        marketId: m.marketId,
        collateralMint: '',
        yesMint: m.yesMint,
        noMint: m.noMint,
        vault: '',
        startTs: m.startTs,
        endTs: m.endTs,
        pool: override,
        resolved: m.resolved,
        winningSide: m.winningSide,
        name: m.name,
      },
      this.ctx(m.address),
    )
  }

  private ctx(address: string) {
    const traded = mockChain.get().pools
    return {
      address,
      nowSec: Math.floor(Date.now() / 1000),
      curatedAuthorities: appConfig.curatedAuthorities,
      veiledAuthority: this.veiledAuthority(),
      registered: (a: string) => a in traded,
    }
  }

  private load() {
    if (this.cache && Date.now() - this.cache.at < TTL_MS) return this.cache.value
    const value = (async () => {
      const rows = await fetchMarketAccounts(this.opts, CONSTANTS.devnetUsdcMint)
      const decoded = new Map<string, DecodedMarket>()
      const markets: Market[] = []
      for (const r of rows) {
        decoded.set(r.address, r.decoded)
        if (!isReadableName(r.decoded.name)) continue
        markets.push(this.applyMockPool(toMarket(r.decoded, this.ctx(r.address))))
      }
      return { markets, decoded }
    })()
    this.cache = { at: Date.now(), value }
    value.catch(() => {
      this.cache = null
    })
    return value
  }

  async config(): Promise<ApiConfig> {
    return { ...mockConfig(), authority: this.veiledAuthority() ?? MOCK_CONFIG.authority }
  }

  async markets(): Promise<Market[]> {
    // Listing lives in the Veiled program; until it is deployed, the demo program in this browser decides.
    return (await this.load()).markets.map((m) => withDemoListing(m, { vet: true }))
  }

  private async findMarket(address: string): Promise<{ market: Market; decoded: DecodedMarket }> {
    const { markets, decoded } = await this.load()
    const cached = markets.find((m) => m.address === address)
    const d = decoded.get(address)
    if (cached && d) return { market: cached, decoded: d }
    const fresh = await fetchMarketAccount(this.opts, address)
    if (!fresh) throw new DataError('not-found', 'No pm-AMM market with that address on this cluster.')
    return { market: this.applyMockPool(toMarket(fresh, this.ctx(address))), decoded: fresh }
  }

  async market(address: string): Promise<MarketDetail> {
    const { market: found } = await this.findMarket(address)
    const market = withDemoListing(found, { vet: true })
    const trades = mockChain
      .get()
      .trades.filter((t) => t.market === address)
      .map(({ market: _m, ...t }) => t)
    // Price history needs the Veiled indexer (indexed swaps); the chain alone only has the current state.
    return { ...market, history: [], trades }
  }

  async quote(p: QuoteParams): Promise<Quote> {
    const { market } = await this.findMarket(p.market)
    return quoteFor(market, p, mockConfig().minFee)
  }

  async radarMarket(address: string): Promise<RadarMarket> {
    const { market, decoded } = await this.findMarket(address)
    const ctx = {
      marketAddress: address,
      authority: decoded.authority,
      vault: decoded.vault,
      veiledAuthority: this.veiledAuthority(),
    }
    const yes = await fetchMintHolders(this.opts, decoded.yesMint)
    let no = new Map<string, number>()
    let partial = false
    try {
      no = await fetchMintHolders(this.opts, decoded.noMint)
    } catch (e) {
      if (!(e instanceof DataError) || e.code !== 'rate-limited') throw e
      partial = true
    }
    let holders = mergeHolders(yes, no, ctx)
    if (appConfig.privateEngine === 'mock') {
      const demo = mockChain.get().poolPositions[market.address]
      if (demo) holders = withVeiledRow(holders, demo, MOCK_CONFIG.authority ?? '')
    }
    return { market: address, holders, readAt: Math.floor(Date.now() / 1000), ...(partial ? { partial } : {}) }
  }

  async radarWallet(wallet: string): Promise<RadarWallet> {
    const [{ markets }, balances] = await Promise.all([this.load(), fetchWalletTokenBalances(this.opts, wallet)])
    const byMint = new Map<string, { m: Market; side: 'yes' | 'no' }>()
    for (const m of markets) {
      byMint.set(m.yesMint, { m, side: 'yes' })
      byMint.set(m.noMint, { m, side: 'no' })
    }
    const positions: RadarPosition[] = []
    let unrecognised = 0
    for (const [mint, amount] of balances) {
      const hit = byMint.get(mint)
      if (!hit) {
        if (mint !== CONSTANTS.devnetUsdcMint && amount >= MICRO / 100) unrecognised++
        continue
      }
      const price = hit.side === 'yes' ? hit.m.price : 1 - hit.m.price
      positions.push({
        market: hit.m.address,
        marketId: hit.m.marketId,
        name: hit.m.name,
        side: hit.side,
        amount,
        price,
        value: Math.round(amount * price),
      })
    }
    const poolEvents = mockChain.get().poolEvents.filter((e) => e.wallet === wallet)
    return {
      wallet,
      positions: positions.sort((a, b) => b.value - a.value),
      unrecognised,
      poolEvents,
      readAt: Math.floor(Date.now() / 1000),
    }
  }

  async health(): Promise<Health> {
    try {
      await rpc<number>(this.opts, 'getSlot', [])
      return { indexerLagSlots: 0, relayerBalanceSol: 0, lastRelayAt: null, rpc: 'ok' }
    } catch (e) {
      return {
        indexerLagSlots: 0,
        relayerBalanceSol: 0,
        lastRelayAt: null,
        rpc: e instanceof DataError && e.code === 'rate-limited' ? 'degraded' : 'down',
      }
    }
  }
}
