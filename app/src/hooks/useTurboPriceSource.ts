import { useEffect, useState } from 'react'
import { listTurboFeeds } from '@/lib/solana/turbo'
import { CHAINLINK_FEEDS_URL, oraclesName, type TurboOracle } from '@/lib/solana/turbo-oracle'
import { explorerAddress } from '@/lib/solana/explorer'
import { FEATURES } from '@/lib/solana/config'

/**
 * Where a turbo round's price comes from: a Chainlink feed (since 6 Dec 2026) or a Pyth account (rounds opened before),
 * both read on chain by the program. CoinGecko only for the NEAR-era oracle, which is gone.
 */
export type TurboPriceSource = TurboOracle | 'coingecko'

const COINGECKO_SLUGS: Record<string, string> = {
  BTC: 'bitcoin', ETH: 'ethereum', SOL: 'solana', DOGE: 'dogecoin', XRP: 'xrp',
  BNB: 'bnb', ADA: 'cardano', AVAX: 'avalanche', LINK: 'chainlink', DOT: 'polkadot',
}

export interface TurboSourceInfo {
  /** "Chainlink Data Feeds" */
  name: string
  /** Short form for tight spots: "Chainlink" */
  short: string
  /** Header tag: "Chainlink-resolved" */
  label: string
  /** A page for the symbol's feed: the price account on the explorer when it is known. */
  feedUrl: (symbol: string, priceAccount?: string) => string
  feedText: (symbol: string, priceAccount?: string) => string
  /** One sentence on what the source is. */
  about: string
}

const shortAddress = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`

export const TURBO_SOURCES: Record<TurboPriceSource, TurboSourceInfo> = {
  chainlink: {
    name: 'Chainlink Data Feeds',
    short: 'Chainlink',
    label: 'Chainlink-resolved',
    // The feed account itself (owned by the Chainlink store program) when known, else Chainlink's Solana feed list.
    feedUrl: (_s, account) => (account ? explorerAddress(account) : CHAINLINK_FEEDS_URL),
    feedText: (_s, account) => (account ? `explorer.solana.com/address/${shortAddress(account)}` : 'docs.chain.link (Solana feed addresses)'),
    about:
      'Chainlink Data Feeds are run by independent node operators who agree on each price off chain and write it to a feed account on Solana, which anyone can read. On devnet a feed updates about every 3 seconds.',
  },
  pyth: {
    name: 'Pyth Network',
    short: 'Pyth',
    label: 'Pyth-resolved',
    feedUrl: (s) => `https://www.pyth.network/price-feeds/crypto-${s.toLowerCase()}-usd`,
    feedText: (s) => `pyth.network/price-feeds/crypto-${s.toLowerCase()}-usd`,
    about:
      'Pyth Network aggregates prices from 90+ institutional publishers including major exchanges, market makers, and trading firms.',
  },
  coingecko: {
    name: 'CoinGecko',
    short: 'CoinGecko',
    label: 'CoinGecko-priced',
    feedUrl: (s) => `https://www.coingecko.com/en/coins/${COINGECKO_SLUGS[s] ?? s.toLowerCase()}`,
    feedText: (s) => `coingecko.com/en/coins/${COINGECKO_SLUGS[s] ?? s.toLowerCase()}`,
    about:
      "CoinGecko aggregates spot prices across many exchanges and refreshes about once a minute; the oracle records each price it used in the audit trail.",
  },
}

/** The source info for a set of feeds: one oracle's, or both named when the feeds use both. */
export function sourceForOracles(oracles: readonly TurboOracle[]): TurboSourceInfo {
  const set = [...new Set(oracles)]
  if (set.length === 1) return TURBO_SOURCES[set[0]]
  if (set.length === 0) return TURBO_SOURCES.chainlink
  const both = oraclesName(set)
  return { ...TURBO_SOURCES.chainlink, name: both, short: both, label: `${both} prices` }
}

export interface TurboPriceSourceState extends TurboSourceInfo {
  /** The oracle of the symbol's feed (or of every enabled feed when they share one); null until read, or when mixed. */
  oracle: TurboOracle | null
  /** Each oracle the feeds use, once (['chainlink'] until the feeds are read). */
  oracles: TurboOracle[]
  /** The symbol's price account, once read. */
  priceAccount: string | null
}

/**
 * The price source of a symbol's rounds (its feed's oracle), or of every enabled feed when no symbol is given. Until
 * the feeds are read it says Chainlink, the oracle every round opened since 6 Dec 2026 uses.
 */
export function useTurboPriceSource(symbol?: string): TurboPriceSourceState {
  const [state, setState] = useState<{ oracles: TurboOracle[]; priceAccount: string | null } | null>(null)
  useEffect(() => {
    // Turbo off (FEATURES.turbo): no feeds to read; the landing copy still names the oracle.
    if (!FEATURES.turbo) return
    let cancelled = false
    listTurboFeeds()
      .then((feeds) => {
        if (cancelled) return
        const picked = symbol ? feeds.filter((f) => f.symbol === symbol.toUpperCase()) : feeds.filter((f) => f.enabled)
        setState({ oracles: picked.map((f) => f.oracle), priceAccount: symbol ? picked[0]?.price_account ?? null : null })
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [symbol])
  const oracles: TurboOracle[] = state?.oracles.length ? [...new Set(state.oracles)] : ['chainlink']
  const oracle = state && oracles.length === 1 ? oracles[0] : null
  return { ...sourceForOracles(oracles), oracle, oracles, priceAccount: state?.priceAccount ?? null }
}
