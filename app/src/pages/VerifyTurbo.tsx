// ============================================================================
// VerifyTurbo — Public on-chain verification page for a turbo market
// ============================================================================
// URL: /verify/turbo/:marketId
//
// Reads two things and lets the user cross-check them:
//   1. The on-chain attestations the operator submitted (from the oracle's
//      audit log + NEAR explorer link)
//   2. Pyth Hermes historical data at the same timestamps
//
// The point: anyone can independently verify that the price the operator
// committed on-chain matches what Pyth was actually publishing at that
// instant. If they don't match → operator misbehavior → bug bounty.
//
// NEAR-origin. On Solana there is no operator price: veiled_venue reads both
// prices on chain from the round's price account (open_round: the baseline,
// RoundOpened; settle_round: the close, RoundSettled), and no instruction
// takes a price argument. The page shows the two prices the API serves for
// the round (/v1/venue/rounds/:id) and links the round and the price account.
//
// The price account is the round's oracle (turbo-oracle.ts): a Chainlink feed
// for rounds opened since 6 Dec 2026, a Pyth account before.
//   - Pyth: each price is checked against Pyth Hermes at its publish time (with
//     the verifier's own key). A settler may submit any Full update published
//     within [close_ts, close_ts + close_window], so the close is one of those
//     updates, not necessarily the first.
//   - Chainlink: the feed account keeps only its latest answer, so a past price
//     cannot be read back from it. The page checks the close's timing against
//     the round's window, and reads the feed account now (getAccountInfo,
//     straight from this browser): its owner must be the Chainlink store
//     program, and its decimals and latest answer are shown.
// ============================================================================

import { useEffect, useState } from 'react'
import { useParams } from 'react-router-dom'
import { CheckCircle2, Clock, XCircle, ExternalLink, Loader2, ShieldCheck } from 'lucide-react'
import { cn } from '@/lib/utils'
import { DashboardHeader } from '@/components/DashboardHeader'
import { Footer } from '@/components/Footer'
import { explorerAddress } from '@/lib/solana/explorer'
import { pythNumber, readTurboRound, roundOracle, type TurboPrice } from '@/lib/solana/turbo'
import {
  CHAINLINK_DOCS_URL,
  CHAINLINK_FEEDS_URL,
  CHAINLINK_STORE,
  CHAINLINK_SWITCH_DATE,
  chainlinkNumber,
  OPEN_PRICE_MAX_AGE,
  readChainlinkFeed,
  type ChainlinkFeedRead,
  type TurboOracle,
} from '@/lib/solana/turbo-oracle'
import { RPC_URL } from '@/lib/solana/config'
import { isMockData } from '@/lib/solana/mode'

/** Explorer link for an account on this cluster (the price account, the round). */
const getTransactionUrl = (address: string) => explorerAddress(address)

const PYTH_FEED_IDS: Record<string, string> = {
  BTC: '0xe62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43',
  ETH: '0xff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace',
  SOL: '0xef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d',
}

interface AuditEntry {
  id: number
  event: 'create' | 'resolve' | 'cancel'
  market_id: string
  symbol: string
  pyth_price: number
  pyth_conf: number
  /** The price as the API's exact decimal (`price × 10^expo`): a Chainlink answer to its 8 decimals. */
  exact?: string
  pyth_publish_time: string
  aleo_block: string
  aleo_tx_id: string
  operator_address: string
  metadata: Record<string, unknown>
  created_at: string
  /** Where the oracle took this price from; rows written before it was recorded have none. */
  price_source?: 'pyth' | 'chainlink' | 'coingecko'
}

/** What the page needs of the round beside its two prices. */
interface RoundFacts {
  oracle: TurboOracle
  symbol: string
  priceAccount: string
  round: string
  openTs: number
  closeTs: number
  closeWindow: number
}

interface PythHistorical {
  price: number
  conf: number
  publishTime: number
}


// Hermes answers only with an API key since Pyth's 2026 Core upgrade. The verifier brings their own key (free at
// app.pyth.com); it stays in this browser and goes only to Hermes, so the check never passes through the operator.
const PYTH_KEY_STORAGE = 'veiled.pythApiKey'
const PYTH_REFUSED = 'pyth-refused'

function readPythKey(): string {
  try {
    return localStorage.getItem(PYTH_KEY_STORAGE) ?? ''
  } catch {
    return ''
  }
}

function savePythKey(key: string): void {
  try {
    if (key) localStorage.setItem(PYTH_KEY_STORAGE, key)
    else localStorage.removeItem(PYTH_KEY_STORAGE)
  } catch {
    /* storage unavailable: the key still works for this visit */
  }
}

/**
 * The round's two on-chain prices as the page's entries: RoundOpened (the baseline) and, once settled, RoundSettled
 * (the close); a cancelled round has a cancel entry with no close. `aleo_tx_id` carries the price account (the only
 * account either price can come from) and `operator_address` the round account.
 */
async function fetchAuditEntries(marketId: string): Promise<{ entries: AuditEntry[]; facts: RoundFacts | null }> {
  const r = await readTurboRound(marketId)
  if (!r) return { entries: [], facts: null }
  const oracle = roundOracle(r)
  const row = (id: number, event: AuditEntry['event'], p: TurboPrice, at: number): AuditEntry => ({
    id,
    event,
    market_id: r.round,
    symbol: r.symbol,
    pyth_price: pythNumber(p),
    exact: p.value,
    // Chainlink has no confidence interval (the API sends conf 0).
    pyth_conf: oracle === 'chainlink' ? 0 : Number(p.conf) * 10 ** p.expo,
    pyth_publish_time: new Date(p.publish_time * 1000).toISOString(),
    aleo_block: '',
    aleo_tx_id: r.price_account,
    operator_address: r.round,
    metadata: { feed_id: r.feed_id, open_ts: r.open_ts, close_ts: r.close_ts, close_window: r.close_window, winner: r.winner, status: r.status },
    created_at: new Date(at * 1000).toISOString(),
    price_source: oracle,
  })
  const out = [row(1, 'create', r.open_price, r.open_ts)]
  if (r.close_price) out.push(row(2, 'resolve', r.close_price, r.close_ts))
  else if (r.status === 'cancelled') out.push({ ...row(2, 'cancel', r.open_price, r.close_ts), pyth_price: 0, pyth_conf: 0 })
  if (oracle === 'pyth') FEED_OF[r.symbol] = r.feed_id.startsWith('0x') ? r.feed_id : `0x${r.feed_id}`
  const facts: RoundFacts = {
    oracle,
    symbol: r.symbol,
    priceAccount: r.price_account,
    round: r.round,
    openTs: r.open_ts,
    closeTs: r.close_ts,
    closeWindow: r.close_window,
  }
  return { entries: out, facts }
}

/** Seconds between two unix times as words: "2 s before", "1 s after", "at". */
export function offsetWords(publishTs: number, refTs: number): string {
  const d = publishTs - refTs
  return d === 0 ? 'exactly at' : `${Math.abs(d)} s ${d < 0 ? 'before' : 'after'}`
}

/** The close rule the program applies: published at or after the close and at most `window` seconds after it. */
export const closeInWindow = (publishTs: number, closeTs: number, window: number): boolean =>
  publishTs >= closeTs && publishTs <= closeTs + window

/** Feed ids as the rounds name them (the round copies its feed's id at open). */
const FEED_OF: Record<string, string> = {}

/**
 * Deterministic Pyth Hermes historical URL for a given symbol + publish
 * time, the same request the self-check commands below describe.
 *
 * Returns null when we don't have a feed id for the symbol (non-BTC/ETH/SOL).
 */
function buildPythHermesUrl(symbol: string, publishTimeIso: string): string | null {
  const feedId = FEED_OF[symbol] ?? PYTH_FEED_IDS[symbol]
  if (!feedId) return null
  const ts = Math.floor(new Date(publishTimeIso).getTime() / 1000)
  if (!Number.isFinite(ts) || ts <= 0) return null
  return `https://hermes.pyth.network/v2/updates/price/${ts}?ids[]=${feedId}&parsed=true`
}

async function fetchPythHistorical(symbol: string, publishTimeIso: string, apiKey: string): Promise<PythHistorical | null> {
  const url = buildPythHermesUrl(symbol, publishTimeIso)
  if (!url) {
    console.warn('[VerifyTurbo] buildPythHermesUrl returned null for', symbol, publishTimeIso)
    return null
  }
  console.log('[VerifyTurbo] Fetching Pyth:', url)
  const res = await fetch(url, apiKey ? { headers: { authorization: `Bearer ${apiKey}` } } : undefined)
  // 401: no key or a bad one. 403: the key's plan does not cover this feed.
  if (res.status === 401 || res.status === 403) throw new Error(PYTH_REFUSED)
  if (!res.ok) {
    console.warn('[VerifyTurbo] Pyth fetch failed:', res.status, await res.text().catch(() => ''))
    return null
  }
  const data = await res.json()
  const p = data?.parsed?.[0]?.price
  if (!p) {
    console.warn('[VerifyTurbo] No parsed price in Pyth response:', JSON.stringify(data).slice(0, 200))
    return null
  }
  const expo = Number(p.expo)
  const scale = Math.pow(10, expo)
  return {
    price: Number(p.price) * scale,
    conf: Number(p.conf) * scale,
    publishTime: Number(p.publish_time) * 1000,
  }
}

export function VerifyTurbo() {
  const { marketId } = useParams<{ marketId: string }>()
  const [entries, setEntries] = useState<AuditEntry[] | null>(null)
  const [facts, setFacts] = useState<RoundFacts | null>(null)
  const [pythCheck, setPythCheck] = useState<Record<number, PythHistorical | null>>({})
  const [checking, setChecking] = useState(false)
  const [pythRefused, setPythRefused] = useState(false)
  const [apiKey, setApiKey] = useState(readPythKey)
  const [keyDraft, setKeyDraft] = useState(apiKey)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [feedRead, setFeedRead] = useState<ChainlinkFeedRead | null>(null)
  const [feedError, setFeedError] = useState<string | null>(null)
  const [feedReading, setFeedReading] = useState(false)

  useEffect(() => {
    if (!marketId) return
    let cancelled = false
    ;(async () => {
      try {
        setLoading(true)
        const { entries: list, facts: f } = await fetchAuditEntries(marketId)
        if (!cancelled) {
          setEntries(list)
          setFacts(f)
        }
      } catch (err: any) {
        if (!cancelled) setError(err?.message || String(err))
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => { cancelled = true }
  }, [marketId])

  const oracle = facts?.oracle ?? 'pyth'

  // Fan out: fetch Pyth historical for each Pyth-priced entry in parallel, with the verifier's key (Pyth rounds only).
  useEffect(() => {
    if (!entries?.length || oracle !== 'pyth') return
    setPythCheck({})
    setPythRefused(false)
    if (!apiKey) {
      setChecking(false)
      return
    }
    let cancelled = false
    let refused = false
    setChecking(true)
    ;(async () => {
      const checks = await Promise.all(
        entries.map(async (e) => {
          if (e.price_source === 'coingecko') return [e.id, null] as const
          const ph = await fetchPythHistorical(e.symbol, e.pyth_publish_time, apiKey).catch((err) => {
            // Hermes sends its 401/403 without CORS headers, so the browser usually reports a refused key as a
            // failed fetch (TypeError) rather than a status code.
            if (err?.message === PYTH_REFUSED || err instanceof TypeError) refused = true
            else console.error('[VerifyTurbo] Pyth fetch error for', e.event, e.symbol, ':', err)
            return null
          })
          return [e.id, ph] as const
        }),
      )
      if (cancelled) return
      setPythCheck(Object.fromEntries(checks))
      setPythRefused(refused)
      setChecking(false)
    })()
    return () => { cancelled = true }
  }, [entries, apiKey, oracle])

  // A Chainlink round: read its feed account now, from this browser (owner, decimals, latest answer).
  const readFeed = async (account: string) => {
    setFeedReading(true)
    setFeedError(null)
    try {
      setFeedRead(await readChainlinkFeed(account))
    } catch (err: any) {
      setFeedError(err?.message || String(err))
    } finally {
      setFeedReading(false)
    }
  }
  useEffect(() => {
    if (facts?.oracle === 'chainlink') void readFeed(facts.priceAccount)
  }, [facts])

  // Shared page chrome: navbar + footer + bg. Every render path (loading,
  // error, success) wraps its body with this so the page looks consistent
  // with the rest of the app instead of showing a bare centered block.
  const Shell = ({ children }: { children: React.ReactNode }) => (
    <div className="min-h-screen bg-surface-950 text-white flex flex-col">
      <DashboardHeader />
      <main className="flex-1 pt-20">
        <div className="max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 py-8">
          {children}
        </div>
      </main>
      <Footer />
    </div>
  )

  if (loading) {
    return (
      <Shell>
        <div className="max-w-3xl mx-auto py-20 flex items-center justify-center text-surface-400 gap-2">
          <Loader2 className="w-4 h-4 animate-spin" /> Loading verification data…
        </div>
      </Shell>
    )
  }
  if (error || !entries || entries.length === 0) {
    return (
      <Shell>
        <div className="max-w-3xl mx-auto py-20 text-center">
          <XCircle className="w-12 h-12 text-rose-400 mx-auto mb-4" />
          <div className="text-lg text-white font-semibold">No round found</div>
          <div className="text-sm text-surface-400 mt-2">{error || 'This id is not a turbo round on this cluster'}</div>
        </div>
      </Shell>
    )
  }

  const chainlink = oracle === 'chainlink'
  const oracleLabel = chainlink ? 'Chainlink' : 'Pyth'
  const accountLabel = chainlink ? 'Chainlink feed account' : 'Pyth price account'

  // Fallback operator address for rows whose own `operator_address` column
  // is null. Historical resolve events (before the backend fix that added
  // operator_address to the resolve audit payload) can have a missing value
  // here. Since every entry in `entries` belongs to the SAME market_id, any
  // non-null operator_address in this list refers to the same operator that
  // signed all of this market's txs — safe to use as a fallback.
  const fallbackOperator = entries.find((e) => !!e.operator_address)?.operator_address || ''

  // Market-level direction (UP / DOWN). Derived from the create row's
  // baseline price vs the resolve row's closing price — both stored in
  // `pyth_price` depending on event type. Applied to BOTH the create card
  // and the resolve card so the whole verification view is color-coded by
  // the round's outcome: round went up → both cards green, went down →
  // both red. Neutral gray when the market hasn't resolved yet (only a
  // create row exists) or when data is incomplete.
  const createRow = entries.find((e) => e.event === 'create')
  const resolveRow = entries.find((e) => e.event === 'resolve')
  const marketDirection: 'UP' | 'DOWN' | null =
    createRow && resolveRow && createRow.pyth_price > 0
      ? resolveRow.pyth_price > createRow.pyth_price
        ? 'UP'
        : 'DOWN'
      : null

  return (
    <Shell>
      <div className="max-w-4xl mx-auto space-y-6">
      <div className="flex items-center gap-3">
        <ShieldCheck className="w-7 h-7 text-emerald-400" />
        <div>
          <div className="text-2xl font-bold text-white">Verify Turbo Market</div>
          <div className="text-xs text-surface-400 break-all">Market ID: {marketId}</div>
        </div>
      </div>

      <div className="bg-surface-900/40 rounded-xl border border-surface-700/30 p-4">
        {chainlink && facts ? (
          <div className="space-y-2 text-sm text-surface-300 leading-relaxed" data-testid="verify-oracle" data-oracle="chainlink">
            <p>
              This round was priced by a Chainlink Data Feed. Below are the two prices the program read on chain from
              its feed account (the open price at open_round, the close at settle_round). No instruction takes a price
              as an argument.
            </p>
            <ul className="list-disc space-y-1 pl-5 text-[13px] text-surface-400">
              <li>
                The price account is the {facts.symbol}/USD Chainlink feed account, owned by the Chainlink store program
                (<span className="font-mono text-[12px]">{CHAINLINK_STORE.slice(0, 8)}…</span>). The program reads an
                account by its owner and refuses any other.
              </li>
              <li>
                Open price: the feed&apos;s latest answer when the round was opened, at most {OPEN_PRICE_MAX_AGE} s old at
                that moment.
              </li>
              <li>
                Close price: an answer published inside [close, close + {facts.closeWindow} s]; the keeper settles on the
                first one. Close above open is UP; otherwise (a tie too) DOWN.
              </li>
              <li>
                Each answer has 8 decimals and the time Chainlink wrote it. Chainlink has no confidence interval, so
                there is no ± to show.
              </li>
            </ul>
            <p className="text-[13px] text-surface-400">
              If anything here does not match the chain, please file a report at{' '}
              <a href="/bug-bounty" className="text-blue-400 hover:underline">/bug-bounty</a>.
            </p>
          </div>
        ) : (
          <div className="text-sm text-surface-300 leading-relaxed" data-testid="verify-oracle" data-oracle="pyth">
            Below are the two prices the program read on chain for this round, from its Pyth price
            account (the baseline at open_round, the close at settle_round), cross-checked against
            Pyth Hermes historical data. A settler may submit any update published within the
            round's close window, so the close is one of those updates. Turbo moved to Chainlink on{' '}
            {CHAINLINK_SWITCH_DATE}; rounds opened before then, like this one, open and settle on Pyth. If
            any row shows a mismatch between the recorded price and Pyth's, please file a report at{' '}
            <a href="/bug-bounty" className="text-blue-400 hover:underline">/bug-bounty</a>.
          </div>
        )}
      </div>

      {/* How the round ended, when it did not pay a winning side: both ways refund every stake. */}
      {resolveRow?.metadata.status === 'cancelled' && (
        <p data-testid="round-outcome" className="rounded-xl border border-amber-500/20 bg-amber-500/[0.06] p-4 text-sm text-amber-200">
          Settled {marketDirection ?? ''} at the price below, with no stake on the winning side: the program cancelled the
          round, and every stake refunds.
        </p>
      )}
      {entries.some((e) => e.event === 'cancel') && (
        <p data-testid="round-outcome" className="rounded-xl border border-amber-500/20 bg-amber-500/[0.06] p-4 text-sm text-amber-200">
          Cancelled before a settle: no {oracleLabel} price was settled inside the close window (or the venue admin
          cancelled it). Every stake refunds.
        </p>
      )}

      <div className="space-y-4">
        {entries.map((e) => {
          const pyth = pythCheck[e.id]
          const fromCoinGecko = e.price_source === 'coingecko'
          const matched = !chainlink && !!pyth && Math.abs(pyth.price - e.pyth_price) / e.pyth_price < 0.001
          const mismatched = !chainlink && !!pyth && !matched
          const publishTs = Math.floor(new Date(e.pyth_publish_time).getTime() / 1000)
          // Chainlink: the close's timing is checked here against the round's window (the open's bound is relative to
          // when open_round ran, which the round does not record, so it is shown, not checked).
          const closeOk = chainlink && facts && e.event === 'resolve' ? closeInWindow(publishTs, facts.closeTs, facts.closeWindow) : null
          // `getTransactionUrl` picks the correct explorer subdomain based
          // on the configured network (testnet.explorer.provable.com vs
          // explorer.provable.com). Hardcoding the path was routing users
          // to mainnet even on testnet deployments.
          const explorerUrl = getTransactionUrl(e.aleo_tx_id)

          return (
            <div
              key={e.id}
              data-testid={`verify-${e.event}`}
              className={cn(
                'rounded-xl border p-4',
                // Card background follows the MARKET DIRECTION (UP/DOWN),
                // not the per-row Pyth match result. The match status is
                // still communicated via the Check/X icon in the header
                // row below — so verification feedback isn't lost, just
                // de-emphasized relative to the round's outcome.
                marketDirection === 'UP'
                  ? 'border-emerald-700/40 bg-emerald-500/5'
                  : marketDirection === 'DOWN'
                    ? 'border-rose-700/40 bg-rose-500/5'
                    : 'border-surface-700/40 bg-surface-900/40',
              )}
            >
              <div className="flex items-center justify-between mb-3">
                <div className="flex items-center gap-2">
                  {matched || closeOk === true ? (
                    <CheckCircle2 className="w-5 h-5 text-emerald-400" />
                  ) : mismatched || closeOk === false ? (
                    <XCircle className="w-5 h-5 text-rose-400" />
                  ) : chainlink ? (
                    <Clock className="w-5 h-5 text-surface-400" />
                  ) : (
                    <Loader2 className={cn('w-5 h-5 text-surface-400', checking && !fromCoinGecko && 'animate-spin')} />
                  )}
                  <span className="text-sm font-bold text-white uppercase tracking-wide">
                    {e.event} · {e.symbol}
                  </span>
                </div>
                <span className="text-[11px] text-surface-500 tabular-nums">
                  {e.event === 'create' ? 'RoundOpened' : e.event === 'resolve' ? 'RoundSettled' : 'Cancelled'} · {new Date(e.created_at).toLocaleString()}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-4 text-xs">
                <div>
                  <div className="text-surface-400 mb-1">Read on chain by the program</div>
                  <div className="font-mono text-white tabular-nums">
                    {/* Chainlink: the answer to its 8 decimals, as the round stores it (no confidence interval). */}
                    {e.event === 'cancel' ? '—' : chainlink ? `$${e.exact ?? e.pyth_price.toFixed(2)}` : `$${e.pyth_price.toFixed(2)} ±$${e.pyth_conf.toFixed(2)}`}
                  </div>
                  <div className="text-surface-500 text-[10px] mt-0.5">
                    @ {new Date(e.pyth_publish_time).toISOString()}
                  </div>
                </div>
                {chainlink && facts ? (
                  <div>
                    <div className="text-surface-400 mb-1">Timing (checked here from the round)</div>
                    {e.event === 'create' ? (
                      <div className="text-surface-300">
                        Published {offsetWords(publishTs, facts.openTs)} the open. The program takes the feed&apos;s
                        latest answer and refuses one more than {OPEN_PRICE_MAX_AGE} s old.
                      </div>
                    ) : e.event === 'resolve' ? (
                      <div className={closeOk ? 'text-emerald-300' : 'text-rose-300'}>
                        Published {offsetWords(publishTs, facts.closeTs)} the close:{' '}
                        {closeOk ? 'inside' : 'outside'} the {facts.closeWindow} s close window.
                      </div>
                    ) : (
                      <div className="text-surface-500">No close price: the round was cancelled before a settle.</div>
                    )}
                  </div>
                ) : (
                  <div>
                    <div className="text-surface-400 mb-1">Pyth Hermes (independent)</div>
                    {pyth ? (
                      <>
                        <div className="font-mono text-white tabular-nums">
                          ${pyth.price.toFixed(2)} ±${pyth.conf.toFixed(2)}
                        </div>
                        <div className="text-surface-500 text-[10px] mt-0.5">
                          @ {new Date(pyth.publishTime).toISOString()}
                        </div>
                      </>
                    ) : (
                      <div className="text-surface-500">
                        {fromCoinGecko
                          ? 'Priced from CoinGecko (the oracle had no Pyth key then), so there is no Pyth price to compare.'
                          : !apiKey
                            ? 'Add your Pyth API key below to check this price.'
                            : checking
                              ? 'Checking…'
                              : pythRefused
                                ? 'Pyth Hermes refused the request. Check that the key is valid and covers this feed.'
                                : 'No historical data available'}
                      </div>
                    )}
                  </div>
                )}
              </div>

              <div className="mt-3 pt-3 border-t border-surface-700/30 flex items-center flex-wrap gap-x-3 gap-y-1 text-[11px]">
                <a
                  href={explorerUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-blue-400 hover:text-blue-300 flex items-center gap-1"
                >
                  <ExternalLink className="w-3 h-3" /> {accountLabel}
                </a>
                <span className="text-surface-600">·</span>
                <a
                  href={getTransactionUrl(e.operator_address || fallbackOperator)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-blue-400 hover:text-blue-300 flex items-center gap-1"
                >
                  <ExternalLink className="w-3 h-3" /> Round account
                </a>
                <span className="text-surface-600">·</span>
                <span className="text-surface-500">
                  Round:{' '}
                  <span className="font-mono">
                    {/* Prefer this row's own operator_address; fall back
                        to the market-level fallback (computed from the
                        create row) for historical resolve rows written
                        before the backend started populating this field. */}
                    {(e.operator_address || fallbackOperator).slice(0, 12)}…
                  </span>
                </span>
              </div>
            </div>
          )
        })}
      </div>

      {chainlink && facts ? (
        <ChainlinkFeedPanel facts={facts} read={feedRead} error={feedError} reading={feedReading} onRead={() => void readFeed(facts.priceAccount)} />
      ) : (
      <div className="bg-surface-900/40 rounded-xl border border-surface-700/30 p-4 text-xs text-surface-400 leading-relaxed">
        <div className="font-semibold text-white mb-2">How to verify yourself</div>
        <form
          className="mb-3 flex flex-wrap items-center gap-2"
          onSubmit={(ev) => {
            ev.preventDefault()
            const key = keyDraft.trim()
            savePythKey(key)
            setApiKey(key)
          }}
        >
          <label htmlFor="pyth-api-key" className="text-surface-300">Pyth API key</label>
          <input
            id="pyth-api-key"
            type="password"
            autoComplete="off"
            value={keyDraft}
            onChange={(ev) => setKeyDraft(ev.target.value)}
            placeholder="pyth_…"
            className="min-w-[14rem] flex-1 rounded-lg border border-surface-700/50 bg-black/40 px-3 py-1.5 font-mono text-[11px] text-white placeholder:text-surface-600 focus:border-brand-400/60 focus:outline-none"
          />
          <button
            type="submit"
            className="rounded-lg bg-brand-500/15 px-3 py-1.5 font-medium text-brand-300 hover:bg-brand-500/25"
          >
            Check with Pyth
          </button>
          <span className="w-full text-surface-500">
            Free at app.pyth.com. The key stays in this browser and is sent only to Pyth Hermes.
          </span>
        </form>
        <pre className="bg-black/40 rounded p-3 text-[11px] overflow-x-auto">
{`# 1. Read the round the program wrote (prices read on chain from the Pyth account)
ROUND=<round account from above>
curl -s "$VEILED_API/v1/venue/rounds/$ROUND" | jq '{open_price, close_price, price_account, feed_id}'

# 2. Ask Pyth Hermes for the price at the same moment (needs your own API key)
TS=<pyth_publish_time as unix seconds>
FEED=0xe62df6c8...  # BTC/USD (see PYTH_FEED_IDS)
curl -H "Authorization: Bearer $PYTH_API_KEY" \\
  "https://hermes.pyth.network/v2/updates/price/$TS?ids[]=$FEED&parsed=true"

# 3. Compare: the round stores Pyth's own price, conf and expo (price × 10^expo).
#    The close may be any Full update published in [close_ts, close_ts + close_window].`}
        </pre>
      </div>
      )}
      </div>
    </Shell>
  )
}

/** The RPC node's host only (an RPC URL may carry an API key in its path or query). */
function rpcHost(): string {
  try {
    return new URL(RPC_URL).host
  } catch {
    return 'the configured RPC'
  }
}

/**
 * A Chainlink round's feed account, read now from this browser: who owns it (the Chainlink store program, or the
 * program would not read it), its decimals and latest answer, and how to check it yourself.
 */
function ChainlinkFeedPanel({ facts, read, error, reading, onRead }: {
  facts: RoundFacts
  read: ChainlinkFeedRead | null
  error: string | null
  reading: boolean
  onRead: () => void
}) {
  const owned = read?.owner === CHAINLINK_STORE
  const feed = read?.feed ?? null
  const now = Math.floor(Date.now() / 1000)
  return (
    <div className="bg-surface-900/40 rounded-xl border border-surface-700/30 p-4 text-xs text-surface-400 leading-relaxed" data-testid="chainlink-feed">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className="font-semibold text-white">The feed account now</div>
        <button
          type="button"
          onClick={onRead}
          disabled={reading}
          className="rounded-lg bg-brand-500/15 px-3 py-1.5 font-medium text-brand-300 hover:bg-brand-500/25 disabled:opacity-60"
        >
          {reading ? 'Reading…' : 'Read again'}
        </button>
      </div>
      <p className="mb-3">
        Read straight from a Solana RPC node ({rpcHost()}) by this browser, not through the Veiled API. The account keeps {feed && feed.liveLength > 1 ? `only its latest ${feed.liveLength} answers` : 'only its latest answer'},
        so a past price cannot be read back from it; the round account keeps both prices the program read.
      </p>
      {isMockData() && (
        <p className="mb-3 text-amber-300/90">
          Demo data: the round&apos;s prices above are simulated in this browser; the feed account below is the real
          devnet one, so its answer will not match them.
        </p>
      )}
      {error ? (
        <p className="text-rose-300">Could not read the account: {error}</p>
      ) : !read ? (
        <p className="flex items-center gap-2"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Reading the feed account…</p>
      ) : (
        <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-1.5">
          <dt>Owner</dt>
          <dd className={cn('flex items-center gap-1.5 break-all font-mono', owned ? 'text-emerald-300' : 'text-rose-300')}>
            {owned ? <CheckCircle2 className="h-3.5 w-3.5 shrink-0" /> : <XCircle className="h-3.5 w-3.5 shrink-0" />}
            {read.owner || 'none'} {owned ? '(Chainlink store program)' : ''}
          </dd>
          {read.error && (
            <>
              <dt>Problem</dt>
              <dd className="text-rose-300">{read.error}</dd>
            </>
          )}
          {feed && (
            <>
              <dt>Feed</dt>
              <dd className="text-surface-200">{feed.description}</dd>
              <dt>Decimals</dt>
              <dd className="font-mono text-surface-200">{feed.decimals}</dd>
              <dt>Latest answer</dt>
              <dd className="font-mono text-surface-200">
                {feed.latest
                  ? `$${chainlinkNumber(feed.latest.answer, feed.decimals).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} · ${new Date(feed.latest.timestamp * 1000).toISOString()} (${Math.max(0, now - feed.latest.timestamp)} s ago) · slot ${feed.latest.slot}`
                  : 'none yet'}
              </dd>
            </>
          )}
        </dl>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1">
        <a href={explorerAddress(facts.priceAccount)} target="_blank" rel="noopener noreferrer" className="flex items-center gap-1 text-blue-400 hover:text-blue-300">
          <ExternalLink className="h-3 w-3" /> {facts.symbol}/USD feed account on Solana Explorer
        </a>
        <span className="text-surface-600">·</span>
        <a href={CHAINLINK_DOCS_URL} target="_blank" rel="noopener noreferrer" className="flex items-center gap-1 text-blue-400 hover:text-blue-300">
          <ExternalLink className="h-3 w-3" /> Chainlink Data Feeds on Solana
        </a>
        <span className="text-surface-600">·</span>
        <a href={CHAINLINK_FEEDS_URL} target="_blank" rel="noopener noreferrer" className="flex items-center gap-1 text-blue-400 hover:text-blue-300">
          <ExternalLink className="h-3 w-3" /> Chainlink&apos;s Solana feed addresses
        </a>
      </div>
      <div className="mt-4 font-semibold text-white">How to verify yourself</div>
      <pre className="mt-2 bg-black/40 rounded p-3 text-[11px] overflow-x-auto">
{`# 1. The round as the program wrote it: both prices, their times, the window and the price account
ROUND=${facts.round}
curl -s "$VEILED_API/v1/venue/rounds/$ROUND" | jq '{open_ts, close_ts, close_window, open_price, close_price, price_account, feed_id}'
#    feed_id is the price account's own 32 bytes in hex (that is how a Chainlink feed is named).

# 2. The feed account: its owner must be the Chainlink store program
SOLANA_RPC=https://api.devnet.solana.com
curl -s $SOLANA_RPC -H 'content-type: application/json' \\
  -d '{"jsonrpc":"2.0","id":1,"method":"getAccountInfo","params":["${facts.priceAccount}",{"encoding":"base64"}]}' \\
  | jq -r '.result.value.owner'      # ${CHAINLINK_STORE}

# 3. Decode it with Chainlink's reader (the chainlink_solana crate, read_feed_v2), or by its layout:
#    decimals = byte 138; with one answer kept, its timestamp = u32 at byte 208 and answer = i128 at byte 216
#    (little-endian); price = answer / 10^decimals.

# 4. Compare: close_price.publish_time must be in [close_ts, close_ts + close_window];
#    close above open is UP, otherwise DOWN.`}
      </pre>
    </div>
  )
}
