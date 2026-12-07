import { Link } from 'react-router-dom'
import { useEffect, useMemo, useRef, useState, type ComponentType, type ReactNode } from 'react'
import {
  AlertTriangle, ArrowLeft, BookOpen, ChevronRight, Code, Coins, Cpu, Database, ExternalLink, FileSearch, FlaskConical,
  Gavel, Globe, Info, Layers, Lightbulb, ListOrdered, MapPin, Network, Radio, Rocket, Scale, Send, Server, Shield, Terminal, Wallet,
} from 'lucide-react'
import { Footer } from '../components/Footer'
import { FEATURES, PMAMM_PROGRAM, SETUP_LEVEL, TEAM_VOTERS, USDC_FAUCET_URL, VEILED_PROGRAM } from '@/lib/solana/config'
import { AGENT_NPX } from '@/lib/agent-package'

// ============================================================================
// Docs: the developer reference for Veiled Markets on Solana devnet. Route /docs (/api-docs redirects here).
// Facts follow docs/solana/ARCHITECTURE.md, DEVNET.md, EVIDENCE-DESIGN.md and NEAR-PORT.md,
// solana/programs/veiled_venue/REPORT.md, services/api (src/app.ts, VENUE-REPORT.md), circuits/build/MANIFEST.json and
// circuits/ceremony/RESULT.md. The API examples are real output of the devnet API's read-only GETs (3 and 5 Dec 2026).
// FEATURES says what the app shows today; the venue features are deployed on devnet and switched on in the app one by
// one (NEAR-PORT §4.3). With FEATURES.pmamm on, the page reads as it did before the pm-AMM sunset (pm-AMM markets,
// curated and external, and their recipes); with it off, it documents the venue alone: markets, resolution with the AI
// resolver, evidence pots, turbo rounds and parlays, and recipes on the venue's routes.
// ============================================================================

/** veiled_venue on devnet (docs/solana/DEVNET.md, Addresses). */
const VENUE_PROGRAM = '8SBHdDfBtEo9BniaiM7oi5gJFdVK2W5rZxYBjnknqNos'
const MUSDC = '3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ'
/** The AI judge of the evidence pots, which is also the AI resolver's voting key (DEVNET.md; GET /v1/evidence/:id). */
const AI_JUDGE = '2W4b5Vx3xyaBPsTTsiUBn12aUWxke2zqvcc2krvFi7VQ'
/** The parlay pool, ParlayGlobals `["parlay"]` (DEVNET.md; GET /v1/venue/parlay). */
const PARLAY_POOL = 'Hi5VpSi9LmLuHNMRumVjr4BKJY8KW7pQomQYbCTQbZes'
const SITE = 'https://veiledmarkets.xyz'
const REPO = 'https://github.com/mdlog/veiled-markets-solana'
const EXPLORER = 'https://explorer.solana.com'
const addressUrl = (id: string) => `${EXPLORER}/address/${id}?cluster=devnet`
/** A venue feature's state on this deployment. */
const status = (on: boolean) => (on ? 'In the app.' : 'Deployed on devnet, not in the app yet.')

// ---------------------------------------------------------------- building blocks

function CodeBlock({ children, title }: { children: string; title?: string }) {
  return (
    <div className="rounded-xl overflow-hidden border border-white/[0.04] not-prose mb-4">
      {title && (
        <div className="px-4 py-2 bg-white/[0.04] border-b border-white/[0.04]">
          <span className="text-xs font-mono text-surface-400">{title}</span>
        </div>
      )}
      <pre className="p-4 bg-white/[0.02] overflow-x-auto">
        <code className="text-sm font-mono text-surface-300 leading-relaxed">{children}</code>
      </pre>
    </div>
  )
}

function SectionHeader({
  id,
  icon: Icon,
  title,
}: {
  id: string
  icon: ComponentType<{ className?: string }>
  title: string
}) {
  return (
    <div id={id} className="flex items-center gap-3 mb-4 scroll-mt-24">
      <Icon className="w-5 h-5 text-brand-400 shrink-0" />
      <h2 className="text-xl font-semibold text-white">{title}</h2>
    </div>
  )
}

function GroupHeading({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="mb-10 border-t border-white/[0.04] pt-10">
      <h2 className="text-2xl font-display text-white mb-2">{title}</h2>
      {children && <p className="text-sm text-surface-400 leading-relaxed">{children}</p>}
    </div>
  )
}

function H3({ children, id }: { children: ReactNode; id?: string }) {
  return <h3 id={id} className="text-sm font-semibold text-white mt-8 mb-3 scroll-mt-24">{children}</h3>
}

function P({ children, muted = false }: { children: ReactNode; muted?: boolean }) {
  return <p className={`text-sm leading-relaxed mb-4 ${muted ? 'text-surface-400' : ''}`}>{children}</p>
}

/** Inline code. */
function C({ children }: { children: ReactNode }) {
  return <code className="text-surface-300 bg-white/[0.04] px-1.5 py-0.5 rounded font-mono text-[0.85em] break-words">{children}</code>
}

function A({ href, children }: { href: string; children: ReactNode }) {
  const external = href.startsWith('http')
  return (
    <a
      href={href}
      {...(external ? { target: '_blank', rel: 'noopener noreferrer' } : {})}
      className="text-brand-400 hover:text-brand-300 transition-colors"
    >
      {children}
      {external && <ExternalLink className="inline w-3 h-3 ml-0.5 -mt-0.5" />}
    </a>
  )
}

function Bullets({ children }: { children: ReactNode }) {
  return <ul className="list-disc pl-5 space-y-2 text-sm text-surface-400 leading-relaxed mb-4 marker:text-surface-600">{children}</ul>
}

function B({ children }: { children: ReactNode }) {
  return <strong className="text-surface-300 font-semibold">{children}</strong>
}

function Table({ head, rows }: { head?: string[]; rows: ReactNode[][] }) {
  return (
    <div className="overflow-x-auto rounded-xl border border-white/[0.04] mb-4">
      <table className="w-full text-xs">
        {head && (
          <thead>
            <tr className="bg-white/[0.03]">
              {head.map((h) => (
                <th key={h} className="px-3 py-2 text-left font-semibold text-surface-400 whitespace-nowrap">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
        )}
        <tbody>
          {rows.map((row, i) => (
            <tr key={i} className="border-t border-white/[0.04]">
              {row.map((cell, j) => (
                <td key={j} className={`px-3 py-2 align-top leading-relaxed ${!head && j === 0 ? 'text-surface-400 whitespace-nowrap' : 'text-surface-300'}`}>
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

const calloutStyles = {
  info: { icon: Info, box: 'border-brand-500/20 bg-brand-500/[0.05]', iconClass: 'text-brand-400' },
  tip: { icon: Lightbulb, box: 'border-emerald-700/30 bg-emerald-500/5', iconClass: 'text-emerald-400' },
  warn: { icon: AlertTriangle, box: 'border-yellow-500/[0.15] bg-yellow-500/[0.06]', iconClass: 'text-yellow-400' },
} as const

function Callout({ tone = 'info', children }: { tone?: keyof typeof calloutStyles; children: ReactNode }) {
  const s = calloutStyles[tone]
  return (
    <div className={`flex items-start gap-3 rounded-xl border px-4 py-3 mb-4 ${s.box}`}>
      <s.icon className={`mt-0.5 h-4 w-4 shrink-0 ${s.iconClass}`} />
      <div className="text-sm text-surface-300 leading-relaxed">{children}</div>
    </div>
  )
}

interface Method {
  name: string
  tag?: string
  desc: ReactNode
}

function MethodList({ methods }: { methods: Method[] }) {
  return (
    <div className="space-y-2 mb-4">
      {methods.map((m) => (
        <div key={m.name} className="p-3 rounded-lg bg-white/[0.02] border border-white/[0.04]">
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 mb-1">
            <code className="text-sm font-mono text-brand-400 break-all">{m.name}</code>
            {m.tag && <span className="text-[10px] uppercase tracking-wider text-surface-500">{m.tag}</span>}
          </div>
          <p className="text-xs text-surface-400 leading-relaxed">{m.desc}</p>
        </div>
      ))}
    </div>
  )
}

function Steps({ steps }: { steps: { title: string; body: ReactNode }[] }) {
  return (
    <ol className="space-y-3 mb-4">
      {steps.map((s, i) => (
        <li key={s.title} className="flex gap-3 p-4 rounded-xl bg-white/[0.02] border border-white/[0.04]">
          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-brand-500/15 text-[11px] font-semibold text-brand-400 tabular-nums">
            {i + 1}
          </span>
          <div className="min-w-0">
            <div className="text-sm font-semibold text-white mb-1">{s.title}</div>
            <div className="text-[13px] text-surface-400 leading-relaxed">{s.body}</div>
          </div>
        </li>
      ))}
    </ol>
  )
}

// ---------------------------------------------------------------- table of contents

interface TocGroup {
  group: string
  items: { id: string; label: string }[]
}

/**
 * The sidebar. Keep in sync with the SectionHeader ids below. A pm-AMM build keeps the list it always had; a venue-only
 * build adds the evidence pots and their recipe.
 */
function tocFor(pmamm: boolean): TocGroup[] {
  return [
    {
      group: 'Getting started',
      items: [
        { id: 'overview', label: 'Overview' },
        { id: 'use-the-app', label: 'Use the app' },
        { id: 'architecture', label: 'Architecture' },
      ],
    },
    {
      group: 'Protocol',
      items: [
        { id: 'privacy', label: 'Privacy model' },
        { id: 'markets', label: 'Prediction markets' },
        { id: 'resolution', label: 'Resolution' },
        ...(pmamm ? [] : [{ id: 'evidence', label: 'Evidence pots' }]),
        { id: 'turbo', label: 'Turbo rounds' },
        { id: 'parlays', label: 'Multis' },
        ...(FEATURES.launches ? [{ id: 'launches', label: 'Crowd launches' }] : []),
        { id: 'tokens', label: 'Token' },
      ],
    },
    {
      group: 'Reference',
      items: [
        { id: 'program-api', label: 'Program instructions' },
        { id: 'circuit', label: 'Circuit' },
        { id: 'api', label: 'Services API (/v1)' },
        { id: 'addresses', label: 'Devnet addresses' },
      ],
    },
    {
      group: 'Recipes',
      items: [
        { id: 'recipe-read-markets', label: 'Read markets and prices' },
        { id: 'recipe-pool-state', label: 'Read the note pool' },
        { id: 'recipe-quote', label: 'Quote a private trade' },
        ...(pmamm ? [] : [{ id: 'recipe-evidence', label: 'Read an evidence pot' }]),
        { id: 'recipe-run-locally', label: 'Run it locally' },
      ],
    },
    {
      group: 'Deployment',
      items: [
        { id: 'deployment', label: 'Devnet deployment' },
        { id: 'limits', label: 'Limits and what is missing' },
      ],
    },
  ]
}

/** The section whose header has scrolled past the sticky page header (the last one at the bottom of the page). */
function useScrollSpy(ids: string[], offset = 120): string {
  const [active, setActive] = useState(ids[0])
  useEffect(() => {
    let frame = 0
    const update = () => {
      frame = 0
      const doc = document.documentElement
      if (window.innerHeight + window.scrollY >= doc.scrollHeight - 4) {
        setActive(ids[ids.length - 1])
        return
      }
      let current = ids[0]
      for (const id of ids) {
        const el = document.getElementById(id)
        if (el && el.getBoundingClientRect().top - offset <= 0) current = id
      }
      setActive(current)
    }
    const onScroll = () => {
      if (!frame) frame = window.requestAnimationFrame(update)
    }
    update()
    window.addEventListener('scroll', onScroll, { passive: true })
    window.addEventListener('resize', onScroll)
    return () => {
      window.removeEventListener('scroll', onScroll)
      window.removeEventListener('resize', onScroll)
      if (frame) window.cancelAnimationFrame(frame)
    }
  }, [ids, offset])
  return active
}

function TocLinks({ toc, active, onPick }: { toc: TocGroup[]; active: string; onPick?: () => void }) {
  return (
    <>
      {toc.map((group) => (
        <div key={group.group} className="mb-6 last:mb-0">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-surface-500 mb-2">{group.group}</div>
          <ul className="space-y-1">
            {group.items.map((item) => (
              <li key={item.id}>
                <a
                  href={`#${item.id}`}
                  onClick={onPick}
                  aria-current={active === item.id ? 'location' : undefined}
                  className={`block text-sm py-1 border-l-2 pl-3 transition-colors ${
                    active === item.id
                      ? 'border-brand-400 text-white'
                      : 'border-transparent text-surface-400 hover:text-white hover:border-white/[0.08]'
                  }`}
                >
                  {item.label}
                </a>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </>
  )
}

// ---------------------------------------------------------------- code samples

const READ_MARKETS = `// Lists live pm-AMM markets that Veiled has registered, with their YES price. Node 18+: node read-markets.mjs
const API = 'https://veiledmarkets.xyz' // or http://127.0.0.1:18790 for a services API of your own

const { count, markets } = await fetch(API + '/v1/markets?status=live&registered=true&limit=5').then((r) => r.json())
console.log(count + ' live registered markets')
for (const m of markets) {
  const yes = (m.price_yes * 100).toFixed(1) + '%'
  const hours = Math.round(m.seconds_left / 3600)
  console.log(m.address.slice(0, 8) + '…  YES ' + yes + '  ' + hours + ' h left  ' + (m.listed ? 'listed' : 'not listed') + '  ' + m.name)
}`

const POOL_STATE = `// The note pool as anyone can read it: program, caps, fee bounds, the tree and its first leaves. Node 18+.
const API = 'https://veiledmarkets.xyz'
const get = (path) => fetch(API + path).then((r) => r.json())

const cfg = await get('/v1/config')
const root = await get('/v1/tree/root')
const usdc = (s) => Number(s) / 1e6
console.log('program', cfg.program_id, 'on', cfg.cluster)
console.log('pool holds', usdc(cfg.caps.tvl), 'mUSDC; cap', usdc(cfg.caps.tvl_cap))
console.log('relayer fee', usdc(cfg.fees.min_fee), 'to', usdc(cfg.fees.max_fee), 'mUSDC, paid to', cfg.relayer.fee_account)
console.log('tree', root.tree, 'leaves', root.next_index, 'of', root.capacity, 'root', root.root.slice(0, 16) + '…')

// Each leaf is a commitment plus an encrypted memo. Only the owner's key decrypts the memo.
const { leaves } = await get('/v1/tree?from=0&limit=3')
for (const l of leaves) console.log('leaf', l.index, l.commitment.slice(0, 16) + '…', 'memo', l.memo.length / 2, 'bytes')`

const QUOTE = `// What a private buy of 5 mUSDC of YES would get now, and every fee on it. Read-only. Node 18+.
const API = 'https://veiledmarkets.xyz'
const MARKET = 'aNn5LN8ttmxAymucEnAGMDrMDSHxACivXKJ5B25X71C' // a listed external market (ends 20 Dec)

const q = await fetch(API + '/v1/quote?action=buy&market=' + MARKET + '&side=1&amount=5000000').then((r) => r.json())
if (q.error) throw new Error(q.error.code + ': ' + q.error.message)
const usdc = (s) => (Number(s) / 1e6).toFixed(6)
console.log('shares out    ', usdc(q.expected_output), '(at least', usdc(q.min_output) + ' with', q.slippage_bps, 'bps slippage)')
console.log('relayer fee   ', usdc(q.relayer_fee), 'mUSDC, to', q.fee_recipient)
console.log('pm-AMM fee    ', usdc(q.pmamm_fee), 'mUSDC')
console.log('price YES     ', q.price_before.toFixed(4), '→', q.price_after.toFixed(4))
console.log('buy cap       ', usdc(q.buy_cap), 'mUSDC per private buy')`

// The venue-only build's recipes (FEATURES.pmamm off). Their outputs below are real runs against the devnet API.

const VENUE_MARKETS = `// Lists Veiled's markets open for trading with each outcome's price, then reads one by its id. Node 18+.
const API = 'https://veiledmarkets.xyz' // or http://127.0.0.1:18790 for a services API of your own
const get = (path) => fetch(API + path).then((r) => r.json())

// phase=trading: open for trading now (status=active also lists markets whose trading closed and no vote came yet)
const { count, markets } = await get('/v1/venue/markets?phase=trading&limit=5')
console.log(count + ' markets open for trading')
for (const m of markets) {
  const labels = m.metadata?.outcomeLabels ?? m.prices.map((_, i) => 'outcome ' + (i + 1))
  const odds = m.prices.map((p, i) => labels[i] + ' ' + (p * 100).toFixed(1) + '%').join(', ')
  const hours = Math.round((m.close_ts - Date.now() / 1000) / 3600)
  console.log(m.market_id + '  ' + hours + ' h left  ' + odds + '  ' + (m.metadata?.question ?? '(no text on this API)'))
}

// One market by its id (or its address): where its result is read, its stage, and the venue's limits now.
const m = await get('/v1/venue/markets/' + markets[0].market_id)
console.log('\\nsource  ', m.metadata?.resolutionSource)
console.log('phase   ', m.phase + ' until', new Date(m.close_ts * 1000).toISOString())
console.log('trades  ', m.trades + ', volume', Number(m.volume) / 1e6, 'mUSDC; one private buy at most', Number(m.max_buy) / 1e6, 'mUSDC')`

const VENUE_QUOTE = `// What a private buy of 5 mUSDC of Yes would get now, and every fee on it. Read-only. Node 18+.
const API = 'https://veiledmarkets.xyz'
const get = (path) => fetch(API + path).then((r) => r.json())

// A market open for trading now. The relayer quotes by the market's address, which the list gives.
const { markets } = await get('/v1/venue/markets?phase=trading&limit=1')
if (!markets.length) throw new Error('no market is open for trading')
const { market, market_id, metadata } = markets[0]
const q = await get('/v1/quote?action=mkt_buy&market=' + market + '&side=1&amount=5000000')
if (q.error) throw new Error(q.error.code + ': ' + q.error.message)
const usdc = (s) => (Number(s) / 1e6).toFixed(6)
console.log('market        ', market_id, metadata?.question ?? '')
console.log('shares out    ', usdc(q.expected_output), '(at least', usdc(q.min_output) + ' with', q.slippage_bps, 'bps slippage)')
console.log('relayer fee   ', usdc(q.relayer_fee), 'mUSDC at SOL $' + q.sol_usd.toFixed(2) + ', to', q.fee_recipient)
console.log('venue fees    ', usdc(q.venue_fee), 'mUSDC')
console.log('price Yes     ', q.price_before.toFixed(4), '→', q.price_after.toFixed(4))
console.log('buy cap       ', usdc(q.buy_cap), 'mUSDC per private buy')`

const EVIDENCE_POT = `// One market's evidence pot: its terms, the AI judge's forecast and every item with its verdict. Read-only. Node 18+.
const API = 'https://veiledmarkets.xyz'
const MARKET = '3046565608907295194' // "Will SOL be above $67 at 07:40 UTC on 3 December 2026?" (settled: No)

const { pot, forecast, items } = await fetch(API + '/v1/evidence/' + MARKET).then((r) => r.json())
const usdc = (s) => Number(s) / 1e6
const pct = (p) => (p ? p.slice(0, pot.n).map((x) => x / 100 + '%').join(' / ') : '—')
const VERDICT = ['not judged yet', 'new information', 'duplicate', 'unverifiable', 'irrelevant']
console.log('stake', usdc(pot.stake), 'mUSDC, subsidy', usdc(pot.subsidy), 'mUSDC, judge', pot.judge)
console.log('forecast', pct(pot.forecast), 'after', forecast.length, 'updates on chain;', pot.judged, 'of', pot.items, 'items judged')
for (const i of items) {
  // The text and its salt are public from the pot's cutoff; before it, only the hash, the verdict and the numbers.
  const text = i.content ? i.content.note.slice(0, 48) + '…' : 'hash ' + i.contentHash.slice(0, 16) + '…'
  console.log('#' + i.index, VERDICT[i.verdict].padEnd(16), pct(i.pRefresh), '→', pct(i.pAfter), ' ', text)
}`

// ---------------------------------------------------------------- page

export function Docs() {
  // pm-AMM builds keep every pm-AMM section and recipe; venue-only builds document the venue alone.
  const pm = FEATURES.pmamm
  const toc = useMemo(() => tocFor(pm), [pm])
  const sectionIds = useMemo(() => toc.flatMap((g) => g.items.map((i) => i.id)), [toc])
  const active = useScrollSpy(sectionIds)
  const mobileToc = useRef<HTMLDetailsElement>(null)

  return (
    <div className="min-h-screen bg-surface-950 text-surface-300">
      <header className="border-b border-white/[0.04] sticky top-0 bg-surface-950/95 backdrop-blur-sm z-10">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-4 flex items-center justify-between">
          <Link to="/" className="inline-flex items-center gap-2 text-sm text-surface-500 hover:text-white transition-colors">
            <ArrowLeft className="w-4 h-4" />
            Back to Home
          </Link>
          <div className="flex items-center gap-3">
            <span className="text-sm text-white font-semibold">Documentation</span>
            <span className="px-2.5 py-1 rounded-lg bg-brand-500/15 text-brand-400 text-[11px] font-medium whitespace-nowrap">
              Solana devnet
            </span>
          </div>
        </div>
      </header>

      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-10 grid grid-cols-1 lg:grid-cols-[240px_minmax(0,1fr)] gap-10">
        {/* Sticky TOC sidebar */}
        <aside className="hidden lg:block">
          <nav aria-label="Table of contents" className="sticky top-24 max-h-[calc(100vh-6rem)] overflow-y-auto pr-2 pb-6">
            <TocLinks toc={toc} active={active} />
          </nav>
        </aside>

        {/* Main content */}
        <main className="max-w-3xl min-w-0">
          <h1 className="font-display text-3xl sm:text-4xl text-white mb-3">Veiled Markets Documentation</h1>
          <p className="text-surface-400 mb-8 leading-relaxed">
            How Veiled Markets works on Solana devnet: the app, the Veiled program <C>{VEILED_PROGRAM}</C> and the
            venue program, the zero-knowledge circuit, the services API, and recipes that read live devnet data.
          </p>

          {/* Mobile TOC */}
          <details ref={mobileToc} className="group lg:hidden mb-10 rounded-xl border border-white/[0.06] bg-white/[0.02]">
            <summary className="flex cursor-pointer select-none list-none items-center justify-between px-4 py-3 text-sm font-medium text-white [&::-webkit-details-marker]:hidden">
              On this page
              <ChevronRight className="w-4 h-4 text-surface-500 transition-transform group-open:rotate-90" />
            </summary>
            <nav aria-label="Table of contents" className="px-4 pb-4 pt-1">
              <TocLinks
                toc={toc}
                active={active}
                onPick={() => {
                  if (mobileToc.current) mobileToc.current.open = false
                }}
              />
            </nav>
          </details>

          {/* ══════════════ GETTING STARTED ══════════════ */}
          <section className="mb-16">
            <SectionHeader id="overview" icon={BookOpen} title="Overview" />
            {pm ? (
              <P>
                Veiled Markets is a private account on Solana&apos;s public prediction markets. Your balance and your
                positions are notes in a pool held by the Veiled program, <C>{VEILED_PROGRAM}</C>, and every trade is
                made by that pool, so the market sees the pool, never your wallet.
              </P>
            ) : (
              <P>
                Veiled Markets is a private prediction market on Solana. Its markets live in the venue program,{' '}
                <C>veiled_venue</C>. Your balance and your positions are notes in a pool held by the Veiled program,{' '}
                <C>{VEILED_PROGRAM}</C>, and every trade is made by that pool, so the market sees the pool, never your
                wallet.
              </P>
            )}
            <div className="grid sm:grid-cols-2 gap-3 mb-4">
              {[
                ...(pm
                  ? [
                      {
                        icon: Layers,
                        title: 'pm-AMM markets',
                        desc: 'Binary YES/NO markets on pm-AMM, the on-chain prediction market maker on Solana. The Veiled pool trades on Veiled’s curated markets and on external markets it vetted and listed. In the app.',
                      },
                    ]
                  : []),
                {
                  icon: Gavel,
                  title: pm ? 'Veiled’s own markets' : 'Veiled’s markets',
                  desc: `The veiled_venue program: Yes/No FPMM markets (the program takes up to 4 outcomes; the app creates two), created privately, with liquidity from the private balance and resolution by bonded vote, dispute and committee. ${status(FEATURES.venueMarkets)}`,
                },
                ...(pm
                  ? []
                  : [
                      {
                        icon: Scale,
                        title: 'Evidence pots',
                        desc: `Anyone, typically an AI agent, stakes on a dated, sourced fact. An AI judge moves a public forecast, and the program pays each fact by how far it moved that forecast toward the outcome. ${status(FEATURES.evidence)}`,
                      },
                    ]),
                {
                  icon: Radio,
                  title: 'Turbo rounds',
                  desc: `5-minute UP/DOWN rounds on SOL, BTC, ETH and LINK in veiled_venue, opened and settled from Chainlink price feeds read on chain. Winners split the pool; the fee is 0.5% of each bet. ${status(FEATURES.turbo)}`,
                },
                ...(FEATURES.launches
                  ? [
                      {
                        icon: Rocket,
                        title: 'Launching (devnet)',
                        desc: 'A market can start as a launch that collects private pledges on Yes or No. Once the pledges reach its threshold, with each side at least 5%, it opens at the odds they imply (Yes = Yes pledges ÷ all pledges), and each pledger holds shares and liquidity in it. The dashboard lists the launches still funding; a launch\'s page takes a private pledge, split between Yes and No as you choose, and shows what it would pay either way. A pledge can be withdrawn in full until the market opens, and exits from Portfolio once the market is resolved or cancelled. Anyone can propose a launch from the create page; the relayer pays for it.',
                      },
                    ]
                  : []),
                {
                  icon: Shield,
                  title: 'Private note pool',
                  desc: 'Balances and positions are notes in a Poseidon Merkle tree. Each private action carries a Groth16 proof and is submitted by a relayer.',
                },
              ].map((f) => (
                <div key={f.title} className="p-4 rounded-xl bg-white/[0.02] border border-white/[0.04]">
                  <div className="flex items-center gap-2 mb-2">
                    <f.icon className="w-4 h-4 text-brand-400" />
                    <span className="text-sm font-semibold text-white">{f.title}</span>
                  </div>
                  <p className="text-xs text-surface-400 leading-relaxed">{f.desc}</p>
                </div>
              ))}
            </div>
            {pm ? (
              <P muted>
                Trades, redemptions, liquidity, market creation and turbo bets all go through one instruction,{' '}
                <C>transact</C>: your browser proves that you own the notes it spends, and the relayer signs and pays for
                the transaction, so your wallet never signs it. Deposits are ordinary public transactions from your
                wallet, and a withdrawal can only pay the wallet that deposited. Votes, disputes and bond claims on
                Veiled&apos;s own markets are public transactions from the voter&apos;s wallet.
              </P>
            ) : (
              <P muted>
                Trades, redemptions, liquidity, market creation, turbo bets, multis and evidence all go through one
                instruction, <C>transact</C>: your browser proves that you own the notes it spends, and the relayer signs
                and pays for the transaction, so your wallet never signs it. Deposits are ordinary public transactions
                from your wallet, and a withdrawal can only pay the wallet that deposited. Votes, disputes and bond
                claims are public transactions from the voter&apos;s wallet.
              </P>
            )}
            <Table
              rows={[
                ['Network', 'Solana devnet (tokens have no monetary value; there is no mainnet deployment)'],
                ['Veiled program', <A key="v" href={addressUrl(VEILED_PROGRAM)}>{VEILED_PROGRAM}</A>],
                ['Venue program', <A key="vv" href={addressUrl(VENUE_PROGRAM)}>{VENUE_PROGRAM}</A>],
                ...(pm ? [['pm-AMM program', <A key="p" href={addressUrl(PMAMM_PROGRAM)}>{PMAMM_PROGRAM}</A>]] : []),
                ['Token', pm ? 'mUSDC, pm-AMM’s devnet USDC (6 decimals)' : 'mUSDC, a devnet test dollar (6 decimals)'],
                ['Wallet', 'Phantom, Solflare, Backpack or another Wallet Standard wallet'],
                ['App and API', <A key="s" href={SITE}>veiledmarkets.xyz</A>],
                ['Source', <A key="g" href={REPO}>github.com/mdlog/veiled-markets-solana</A>],
                ['Explorer', <A key="e" href={EXPLORER}>explorer.solana.com</A>],
              ]}
            />
            <Callout>
              Devnet only and unaudited. The proving key comes from a phase-2 ceremony whose three contributions all came
              from one party (see <A href="#circuit">Circuit</A>), the venue&apos;s committee on devnet is three keys the
              operator holds, and Veiled&apos;s admin is a single key. The full list is under{' '}
              <A href="#limits">Limits</A>.
            </Callout>
          </section>

          <section className="mb-16">
            <SectionHeader id="use-the-app" icon={Wallet} title="Use the app" />
            <Steps
              steps={[
                {
                  title: 'Connect a wallet',
                  body: 'Phantom, Solflare, Backpack or another Wallet Standard wallet, on Solana devnet. A deposit needs a little devnet SOL for its transaction fee; private actions need none, because the relayer pays them.',
                },
                {
                  title: 'Unlock your private balance',
                  body: (
                    <>
                      <Link to="/portfolio" className="text-brand-400 hover:text-brand-300">Portfolio</Link> →{' '}
                      <B>Unlock private balance</B>. Your wallet signs a fixed message (no transaction, no
                      fee). Your note keys are derived from that signature, so the same wallet finds its notes on any
                      device; a wallet that signs the same message differently each time is refused. The first time in a browser
                      your wallet asks twice for the same message, to check it signs it the same way each time; after
                      that, once. The keys stay in this tab&apos;s memory.
                    </>
                  ),
                },
                {
                  title: 'Get test mUSDC',
                  body: pm ? (
                    <>
                      <B>Get test mUSDC</B>, under Portfolio&apos;s summary, asks pm-AMM&apos;s devnet faucet to send mUSDC to
                      your wallet. If the browser cannot reach it, a link to the <A href={USDC_FAUCET_URL}>pm-AMM devnet app</A> appears instead.
                    </>
                  ) : (
                    <>
                      <B>Get test mUSDC</B>, under Portfolio&apos;s summary, asks the devnet faucet to send mUSDC, a test
                      dollar with no value, to your wallet. If the browser cannot reach it, a link to the{' '}
                      <A href={USDC_FAUCET_URL}>faucet&apos;s web page</A> appears instead.
                    </>
                  ),
                },
                {
                  title: 'Deposit',
                  body: 'Deposit opens Deposit USDC: mUSDC moves from your wallet into your private balance, 1 to 1,000 per deposit on devnet and at most 5,000 per wallet in 24 hours. The API screens your wallet first and signs an attestation that the program checks. The deposit is one public transaction from your wallet.',
                },
                {
                  title: 'Trade privately',
                  body: pm
                    ? 'Open a market, pick YES or NO and an amount, and confirm. Your browser builds the zero-knowledge proof and the relayer submits the trade; your wallet approves nothing. Trades spend only your private balance: if it is too small, the app asks you to deposit more first. You can sell at any time while the market is open.'
                    : 'Open a market, pick an outcome and an amount, and confirm. Your browser builds the zero-knowledge proof and the relayer submits the trade; your wallet approves nothing. Trades spend only your private balance: if it is too small, the app asks you to deposit more first. You can sell at any time while the market is open.',
                },
                {
                  title: 'Redeem',
                  body: pm
                    ? 'When a market resolves, claim the position from Portfolio (the Claimable tab) or redeem it on its market page. The payout, less the relayer fee, goes into your private balance.'
                    : 'When a market resolves, claim the position from Portfolio (the Claimable tab) or redeem it on its market page. A cancelled market refunds each position pro rata, claimed the same way. The payout, less the relayer fee, goes into your private balance.',
                },
                {
                  title: 'Withdraw',
                  body: 'Withdraw on Portfolio, next to your private cash. The proof allows only the wallet that deposited as the recipient, and the API screens that wallet again. A withdrawal is public: wallet and amount.',
                },
              ]}
            />
            <Callout tone="tip">
              Deposit a standard amount (10, 25, 50 or 100 USDC) and wait before your first private action. The pool
              hides who trades, not when or how much: a deposit of 13.70 followed a minute later by a 13.70 trade is
              easy to link. The Deposit dialog shows how many deposits of the last 30 days your amount matches and how
              many wallets deposited in the last 24 hours, and a ticket that is short offers a standard amount.
            </Callout>
          </section>

          <section className="mb-16">
            <SectionHeader id="architecture" icon={Network} title="Architecture" />
            {pm ? (
              <>
                <CodeBlock title="components">{`Browser (React + Vite): app/src/lib/solana/ and packages/sdk
  wallet   Solana Wallet Adapter (Wallet Standard): Phantom, Solflare, Backpack …
  notes    note keys from one signature; trial-decrypts the memos served by /v1/tree
  prover   snarkjs Groth16 in a web worker (/zk/spend_v2.wasm, /zk/spend_v2_final.zkey)
   │
   ├─ deposit + screening attestation, signed by your wallet ───────────────┐
   │                                                                         ▼
   └─ proof + args ─▶ POST /v1/relay ─▶ relayer signs transact ─▶  veiled  DUq696…Ss4i
                                                                    ├─ note pool: trees, roots, nullifier PDAs
                                                                    ├─ CPI pm-AMM  GV1FMG…N16y: buy, sell, claim
                                                                    └─ CPI veiled_venue  8SBHdD…qNos: execute
                                                                         markets, LP, resolution, turbo

services/api, on the app's origin (scripts/deploy/serve-web.mjs proxies /v1/*)
  market index   every pm-AMM market on the cluster, prices, history
  screening      deposit and withdrawal attestations (a deny list on devnet)
  relayer        fee payer WryP7…aBd: quotes, signs and sends transact
  indexer        the programs' events: tree leaves, memos, nullifiers, venue markets
  radar          holders by market and positions by wallet, read from chain`}</CodeBlock>
                <P>
                  The Veiled program holds the note pool and makes every trade: its Authority PDA trades on pm-AMM and calls{' '}
                  <C>veiled_venue::execute</C> by CPI, so the market programs see one pool account, never a user. A private
                  action is one transaction signed only by the relayer. On devnet a pm-AMM buy or sell took 0.63 to 0.68M
                  compute units, and a venue action 223k to 247k.
                </P>
              </>
            ) : (
              <>
                <CodeBlock title="components">{`Browser (React + Vite): app/src/lib/solana/ and packages/sdk
  wallet   Solana Wallet Adapter (Wallet Standard): Phantom, Solflare, Backpack …
  notes    note keys from one signature; trial-decrypts the memos served by /v1/tree
  prover   snarkjs Groth16 in a web worker (/zk/spend_v2.wasm, /zk/spend_v2_final.zkey)
   │
   ├─ deposit + screening attestation, signed by your wallet ───────────────┐
   │                                                                         ▼
   └─ proof + args ─▶ POST /v1/relay ─▶ relayer signs transact ─▶  veiled  DUq696…Ss4i
                                                                    ├─ note pool: trees, roots, nullifier PDAs
                                                                    └─ CPI veiled_venue  8SBHdD…qNos: execute
                                                                         markets, LP, turbo, multis, evidence

services/api, on the app's origin (scripts/deploy/serve-web.mjs proxies /v1/*)
  screening      deposit and withdrawal attestations (a deny list on devnet)
  relayer        fee payer WryP7…aBd: quotes, signs and sends transact
  indexer        the programs' events: tree leaves, memos, nullifiers, venue markets, votes
  venue          markets and their metadata, quotes, turbo rounds, multis
  evidence       pots, item text after its commit, the judge's and the AI resolver's receipts
services/resolver (/ai)   Claude: drafting, review, source check, forecasts, verdicts and vote decisions
services/keeper           turbo rounds; with AI_AGENT=1 it sends the judge's forecasts and the AI resolver's votes,
                          and with TEAM_VOTER_KEYPAIRS the team voters' votes`}</CodeBlock>
                <P>
                  The Veiled program holds the note pool and makes every trade: its Authority PDA calls{' '}
                  <C>veiled_venue::execute</C> by CPI, so the venue sees one pool account, never a user. A private action
                  is one transaction signed only by the relayer. On devnet a venue action took 223k to 247k compute units.
                </P>
              </>
            )}
            <P muted>
              The app and the API share one origin. <C>scripts/deploy/serve-web.mjs</C> serves the built app and
              proxies <C>/v1/*</C> to the services API and <C>/ai/*</C> to the AI resolver. Both run on Railway&apos;s
              private network; only the web server is public.
            </P>
            <Table
              head={['Call', 'Signed by', 'Public']}
              rows={
                pm
                  ? [
                      ['deposit, with the Ed25519 screening attestation before it', 'your wallet', 'wallet, amount'],
                      ['transact: BUY, SELL, REDEEM, WITHDRAW and venue actions 5–17', 'the relayer (fee payer)', 'the action, market, outcome and amounts, not your wallet; a WITHDRAW names its recipient'],
                      ['register_market, settle, settle_market, open_round, settle_round, initiate_escalation', 'anyone', 'everything'],
                      ['vote_outcome, dispute_resolution, claim_voter_bond, claim_dispute_bond', 'the voter or disputer', 'everything'],
                      ['committee_vote_resolve', 'a committee member (on devnet, keys the operator holds)', 'everything'],
                      ['create_curated_market, resolve_curated_market, set_market_listed, admin_resolve, set_committee, config changes', 'the admin', 'everything'],
                    ]
                  : [
                      ['deposit, with the Ed25519 screening attestation before it', 'your wallet', 'wallet, amount'],
                      ['transact: WITHDRAW and venue actions 5–17', 'the relayer (fee payer)', 'the action, market, outcome and amounts, not your wallet; a WITHDRAW names its recipient'],
                      ['close_market (after the close), settle_market, initiate_escalation, open_round, settle_round, settle_ticket, sweep_evidence_pot', 'anyone', 'everything'],
                      ['vote_outcome, dispute_resolution, claim_voter_bond, claim_dispute_bond', 'the voter or disputer, the AI resolver and the team voters included', 'everything'],
                      ['refresh_forecast, judge_evidence', 'the pot’s judge (the AI judge’s key)', 'everything on chain; the receipt behind each hash is public from the pot’s cutoff'],
                      ['committee_vote_resolve', 'a committee member (on devnet, keys the operator holds)', 'everything'],
                      ['admin_resolve, set_committee, open_evidence_pot, the multi pool and its legs, config changes', 'the admin', 'everything'],
                    ]
              }
            />
          </section>

          {/* ══════════════ PROTOCOL ══════════════ */}
          <GroupHeading title="Protocol">
            How the programs behave, with the values the devnet deployment uses. Amounts are in micro-USDC (6
            decimals), and times are Unix seconds from the Solana clock.
          </GroupHeading>

          <section className="mb-16">
            <SectionHeader id="privacy" icon={Shield} title="Privacy model" />
            <P>
              A note is a hidden UTXO: a commitment in a depth-20 Poseidon Merkle tree held by the Veiled program. Only
              the holder of the note key can spend it, and spending publishes a nullifier, not the note.
            </P>
            <CodeBlock title="note scheme v2 (circomlib Poseidon on BN254)">{`sk          = field(sha256(your wallet's signature of the unlock message))
pk          = Poseidon(sk)
origin      = Poseidon(hi128(wallet), lo128(wallet))   computed by the program at deposit
inner       = Poseidon(pk, blinding)
ownerBlind  = Poseidon(inner, origin)
commitment  = Poseidon(kind, asset, sub, amount, ownerBlind)
nullifier   = Poseidon(sk, commitment)                 published when the note is spent`}</CodeBlock>
            <Table
              head={['kind', 'Note', 'asset', 'sub', 'amount']}
              rows={
                pm
                  ? [
                      ['1', 'Private balance', '1 (USDC)', '0', 'micro-USDC'],
                      ['2', 'pm-AMM shares', 'pm-AMM market id', '1 YES, 2 NO', 'shares'],
                      ['3', 'Venue LP', 'venue market id', '0 regular, 1 founder (the creator’s)', 'LP units'],
                      ['4', 'Turbo stake', 'round id', '1 UP, 2 DOWN', 'stake after the fee'],
                      ['5', 'Multi ticket', 'ticket id', '0', 'the potential payout'],
                      ['6', 'Venue shares', 'venue market id', 'outcome 1–4', 'shares'],
                    ]
                  : [
                      ['1', 'Private balance', '1 (USDC)', '0', 'micro-USDC'],
                      ['3', 'Venue LP', 'venue market id', '0 regular, 1 founder (the creator’s)', 'LP units'],
                      ['4', 'Turbo stake', 'round id', '1 UP, 2 DOWN', 'stake after the fee'],
                      ['5', 'Multi ticket', 'ticket id', '0', 'the potential payout'],
                      ['6', 'Venue shares', 'venue market id', 'outcome 1–4', 'shares'],
                      ['7', 'Evidence item', 'item id', '0', 'the pot’s stake'],
                    ]
              }
            />
            <P muted>
              Every private action spends up to two notes of the same kind, asset, sub and origin, uses{' '}
              <C>out_amount</C> of their total, and returns the rest as a change note. The program then mints one note
              for the result (shares, a balance, an LP position) with the same owner. Value never changes owner inside
              the pool, and a withdrawal reveals the origin, so it can only pay the wallet that deposited (B1).
            </P>
            <div className="grid sm:grid-cols-2 gap-3 mb-4">
              <div className="p-4 rounded-xl bg-emerald-500/5 border border-emerald-700/30">
                <div className="text-xs font-semibold text-emerald-400 uppercase tracking-wider mb-2">Private</div>
                {pm ? (
                  <ul className="text-xs text-surface-300 space-y-1 leading-relaxed">
                    <li>• Which wallet holds which shares, LP note or turbo stake</li>
                    <li>• Which wallet placed each trade, redemption or bet</li>
                    <li>• Your private balance</li>
                    <li>• Your history of trades and claims</li>
                  </ul>
                ) : (
                  <ul className="text-xs text-surface-300 space-y-1 leading-relaxed">
                    <li>• Which wallet holds which shares, LP note, turbo stake, multi ticket or evidence item</li>
                    <li>• Which wallet placed each trade, redemption, bet or ticket, or sent each piece of evidence</li>
                    <li>• Your private balance</li>
                    <li>• Your history of trades and claims</li>
                  </ul>
                )}
              </div>
              <div className="p-4 rounded-xl bg-rose-500/5 border border-rose-700/30">
                <div className="text-xs font-semibold text-rose-400 uppercase tracking-wider mb-2">Public</div>
                {pm ? (
                  <ul className="text-xs text-surface-300 space-y-1 leading-relaxed">
                    <li>• Deposits and withdrawals: wallet, amount</li>
                    <li>• Each pool trade: market, side, amount, time (the market maker is public)</li>
                    <li>• Each venue action and turbo bet: market or round, outcome, amount</li>
                    <li>• Votes, disputes and bonds on Veiled&apos;s own markets</li>
                    <li>• To the relayer: the IP address a request comes from</li>
                    <li>• To the API: your wallet&apos;s address when it screens a deposit or a withdrawal and when you open your own votes; never for a balance (the app reads the Solana RPC) or a trade</li>
                  </ul>
                ) : (
                  <ul className="text-xs text-surface-300 space-y-1 leading-relaxed">
                    <li>• Deposits and withdrawals: wallet, amount</li>
                    <li>• Each venue action and turbo bet: market or round, outcome, amount, time</li>
                    <li>• Each multi ticket: legs, outcomes, stake and payout</li>
                    <li>• Each evidence item: content hash, stake, verdict and the forecasts around it; its text from the pot&apos;s cutoff</li>
                    <li>• Votes, disputes and bonds, the AI resolver&apos;s and the team voters&apos; included</li>
                    <li>• To the relayer: the IP address a request comes from</li>
                    <li>• To the API: your wallet&apos;s address when it screens a deposit or a withdrawal and when you open your own votes; never for a balance (the app reads the Solana RPC) or a trade</li>
                  </ul>
                )}
              </div>
            </div>
            <H3>Finding your notes</H3>
            <P muted>
              Each leaf carries a memo of at most 96 bytes, encrypted with AES-256-GCM under a key derived (HKDF-SHA256)
              from your signature. Your browser reads the leaves in order from <C>/v1/tree</C> and keeps the ones it can
              decrypt, so your notes can be recovered from the chain alone. The memo key is also the viewing key you
              can export to disclose your history (<Link to="/verify" className="text-brand-400 hover:text-brand-300">Verify a disclosure</Link>).
            </P>
            <Callout tone="warn">
              Timing and amounts are not hidden. With few users, a position is hidden among few, and a deposit followed
              a minute later by a trade of the same size is easy to link. The screening service can refuse a
              wallet&apos;s attestation, and with it that wallet&apos;s withdrawal: the compliance trade-off of screened
              exits.
            </Callout>
          </section>

          <section className="mb-16">
            <SectionHeader id="markets" icon={Layers} title="Prediction markets" />
            {pm ? (
              <>
                <P>
                  Two market makers sit behind the pool: pm-AMM for binary markets, which the app trades today, and the FPMM
                  in <C>veiled_venue</C> for Veiled&apos;s own markets. {status(FEATURES.venueMarkets)}
                </P>
                <H3>pm-AMM markets</H3>
                <P muted>
                  pm-AMM is Solana&apos;s on-chain market maker for binary markets, and anyone can create a market on it. The
                  pool trades a market once it is registered (<C>register_market</C> creates its MarketRecord and the
                  pool&apos;s YES and NO accounts). Private buys also need the market to be listed. Selling, redeeming and
                  withdrawing never depend on the listing.
                </P>
                <Table
                  head={['Market', 'Created by', 'Resolved by']}
                  rows={[
                    ['Curated', <>Veiled&apos;s admin, with <C>create_curated_market</C> (liquidity from the Treasury)</>, <>Veiled&apos;s admin, with <C>resolve_curated_market</C>, from the source written into the market</>],
                    ['External', 'anyone, on pm-AMM; listed after Veiled vets its resolver, liquidity and time to expiry', 'the market’s own authority'],
                  ]}
                />
                <Bullets>
                  <li>Fees: pm-AMM&apos;s 2% swap fee on the USDC side of every buy and sell, split between the pm-AMM DAO and the market&apos;s creator. On curated markets the creator half goes to the Veiled Treasury.</li>
                  <li>One private buy can put at most 10% of the market&apos;s liquidity into the swap (<C>max_buy_bps</C> 1,000).</li>
                  <li>The relayer refuses a BUY or SELL after the market&apos;s end time; pm-AMM would revert it.</li>
                  <li>After resolution anyone can call <C>settle</C>, which claims the pool&apos;s whole winning position in one CPI. A REDEEM settles inline if nobody has yet. Settlement is all or nothing per market.</li>
                </Bullets>
              </>
            ) : (
              <P>
                Veiled&apos;s markets run on the FPMM in <C>veiled_venue</C>: Yes/No questions in USDC, created
                privately, traded and given liquidity from the private balance, and resolved by bonded vote.{' '}
                {status(FEATURES.venueMarkets)}
              </P>
            )}
            {!pm && (
              <P muted>
                Until 3 December 2026 the pool also traded pm-AMM markets (actions 1–3, note kind 2). The app no longer
                lists them or takes new buys. Shares you already hold can still be sold from their market page and
                redeemed on Portfolio.
              </P>
            )}
            <H3>{pm ? <>Veiled&apos;s own markets (FPMM)</> : <>Veiled&apos;s markets (FPMM)</>}</H3>
            <P muted>
              A venue market in the app is a Yes/No question, with one reserve for Yes and one for No (the program takes up
              to 4 outcomes; the app creates and lists two). Its text (question, outcome labels,
              description, category, resolution source) is stored by the API, and the chain keeps only its hash; the
              market id is the low 63 bits of that hash. A market is created privately (<C>MKT_CREATE</C>): the
              venue&apos;s creation fee (<C>creation_fee</C>, 5 mUSDC by default) goes into the new market&apos;s fee pot,
              which pays its resolution; the rest of the creator&apos;s USDC becomes the first liquidity and comes back as
              a private creator LP note. There is no creator account on chain, so the creator fee goes to that note
              alone: withdrawing it pays its share of the pool plus the creator fee not yet paid. Liquidity added later
              shares the pool, not the creator fee. Markets created before the venue&apos;s 5 December 2026 upgrade
              (<C>founder_lp</C> &quot;0&quot; in the API) share the creator fee across all LP units.
            </P>
            {!pm && (
              <>
                <H3>Creating a market</H3>
                <Bullets>
                  <li><B>Describe it to AI.</B> One sentence becomes a draft: the question, the rules, a source the resolver can read, and the deadlines.</li>
                  <li><B>AI review.</B> The draft is scored 1 to 10 on clarity, verifiability, timing, source and manipulation resistance, with the text the resolver reads from the source today, checked against the open markets for a duplicate, and checked against the market standards. Create opens when every score is 7 or more and it breaks no standard.</li>
                  <li><B>Market standards.</B> Veiled refuses seven kinds of market before they exist (a named person&apos;s death or health, violence, crimes against a named target, private people and minors, outcomes a trader controls, sexual or hateful content, no public answer): the AI review flags one, the API will not store its text, so it is never listed, and the relayer will not create it. The program does not check them. See <Link to="/standards" className="text-brand-400 hover:text-brand-300">Market standards</Link>.</li>
                  <li><B>Opening price.</B> A new market starts at an equal price per outcome. The success screen asks the AI forecaster (the model and prompt that start the market&apos;s evidence pot) for an opening forecast, and the creator moves the market there with ordinary private buys.</li>
                  <li><B>Rules locked.</B> Before a trade, the market page hashes the rules it shows and checks them against the Market account and the market id, then states who settles the market and when.</li>
                </Bullets>
                <P muted>
                  The AI steps run off chain, on <C>services/resolver</C> with Claude.
                  {FEATURES.aiResolver ? '' : ' They are not in the app yet.'}
                </P>
              </>
            )}
            <CodeBlock title="FPMM (solana/crates/veiled-fpmm, checked against 2,400 shared test vectors)">{`price_i = (1 / r_i) / Σ_k (1 / r_k)

buy outcome i with a tokens (after fees):
  x = r_i
  for every other outcome k:   x = x × r_k / (r_k + a)
  shares_out = r_i + a − x
  new reserves:  r_i = x,  r_k = r_k + a

sell outcome i, releasing t (gross) for the shares offered:
  x = r_i
  for every other outcome k:   x = x × r_k / (r_k − t)
  shares_needed = x − r_i + t
  new reserves:  r_i = x,  r_k = r_k − t
  seller receives t − protocol fee − creator fee − LP fee`}</CodeBlock>
            <H3>{pm ? <>Fees on Veiled&apos;s own markets (devnet)</> : 'Fees (devnet)'}</H3>
            <Table
              head={['', 'Protocol', 'Creator (to the creator’s LP)', 'LP', 'Total']}
              rows={[
                ['Buy (of the amount in)', '0.5%', '0.5%', '—', '1.0%'],
                ['Sell (of the amount released)', '0.5%', '0.5%', '1.0%', '2.0%'],
              ]}
            />
            <P muted>
              The creator fee goes to the creator&apos;s founder LP; on markets created before the 5 December 2026
              upgrade it goes to every LP unit. The admin moves a market&apos;s protocol fees with <C>withdraw_fees</C>, only once the
              market is final (resolved or cancelled), and only to Veiled&apos;s Treasury. Fee changes are timelocked
              (10 minutes on devnet), and the program caps the total at 10%.
            </P>
            <H3>Trading rules</H3>
            <Bullets>
              <li>Minimum trade 0.1 mUSDC. Creating a market needs at least 15 mUSDC (the 5 mUSDC creation fee plus 10 of liquidity) plus the relayer fee; adding liquidity needs at least 10 mUSDC.</li>
              <li>One private buy can use at most 20% of the market&apos;s reserves (<C>max_buy_bps</C> 2,000).</li>
              <li>Buying, selling and adding liquidity stop at the market&apos;s close time, even if nobody has written Closed yet.</li>
              <li>Create bounds: the close at least 1 hour and at most 366 days away; the resolution deadline at least two vote windows plus one dispute window after the close, and at most 90 days.</li>
              <li>Pauses (admin or guardian) stop buys and sells, market creation, adding liquidity, turbo opens and bets, and multi buys. Redeem, refund, LP withdrawal and turbo and multi claims have no pause.</li>
              <li>LP withdrawal opens when the market is resolved (after the winner-claim priority window, 0 on devnet) or cancelled.</li>
            </Bullets>
            <H3>Market statuses</H3>
            <Table
              head={['status', 'Name', 'Meaning']}
              rows={[
                ['1', 'Active', 'trading open until the close'],
                ['2', 'Closed', 'trading has ended: close_market at or after the close, or close_trading before it'],
                ['5', 'Pending resolution', 'at least one vote; the voting window is running'],
                ['6', 'Pending finalization', 'the vote is counted; the dispute window is running'],
                ['7', 'Disputed', 'waiting for the committee or the timeout'],
                ['3', 'Resolved', 'the winning outcome is final; redeem is open'],
                ['4', 'Cancelled', 'refunds are open'],
              ]}
            />
          </section>

          <section className="mb-16">
            <SectionHeader id="resolution" icon={Gavel} title="Resolution" />
            {pm ? (
              <P>
                A pm-AMM market is resolved by its authority: Veiled&apos;s admin for a curated market, the creator for an
                external one. On devnet the curated markets name a Coinbase SOL-USD one-minute candle as their source,
                cross-checked with Pyth on chain. Veiled&apos;s own markets resolve by bonded vote, dispute and committee.{' '}
                {status(FEATURES.resolution)}
              </P>
            ) : (
              <P>
                Veiled&apos;s markets resolve by bonded vote, dispute and committee, in public, wallet-signed
                instructions. The AI resolver takes part as one bonded voter with a public receipt, and on devnet three
                team voter keys the operator holds can add the votes a market still needs. Each market page has
                a Settlement report tab: the decision as a timeline, with its transactions, the AI&apos;s receipt, the
                votes and the evidence. {status(FEATURES.resolution)}
              </P>
            )}
            <H3>How a result is decided</H3>
            <Table
              head={['Stage', 'What happens']}
              rows={[
                ['Vote', <>From the close to the resolution deadline, any wallet calls <C>vote_outcome</C> with a USDC bond and up to 300 bytes of evidence. The first vote opens the voting window; one vote per wallet.</>],
                ['Count', 'When the window ends with at least min_voters voters, the outcome with the most bond is counted. A window short of voters reopens with the next vote. A tie goes to the committee.'],
                ['Dispute', <>Until the dispute deadline, anyone can call <C>dispute_resolution</C> for another outcome, posting dispute_bond_multiplier × the total bonded. One dispute per market.</>],
                ['Final', 'Without a dispute, the result is final when the dispute window ends. No transaction is needed: the next action on the market applies it.'],
                ['Committee', <>A dispute goes to the committee at once with <C>initiate_escalation</C>, or by itself after disputed_timeout. Members vote with <C>committee_vote_resolve</C>; one outcome needs the quorum and no tie.</>],
                ['Cancel', 'If the committee has not decided within another disputed_timeout, or nobody decided by the resolution deadline, the market is cancelled.'],
                ['Admin', <>Before any bonded vote, the admin can cancel the market, or resolve it once trading is over (<C>admin_resolve</C>). With a bonded vote, it can only write the committee&apos;s decision.</>],
              ]}
            />
            <Callout tone="warn">
              On devnet the committee is three keys the operator holds, with a quorum of 2, so the operator can decide a
              disputed market. Mainnet needs distinct signers or a multisig (risk R-9 in <C>docs/solana/NEAR-PORT.md</C>).
            </Callout>
            {!pm && (
              <>
                <H3>The AI resolver</H3>
                <Bullets>
                  <li>It votes on the markets of the <A href="#evidence">evidence pots</A> it judges and on every other market the API lists. After the close it reads the resolution source, with the evidence revealed at the cutoff on a market with a pot and alone on one without, and casts an ordinary bonded <C>vote_outcome</C> only at a confidence of 0.9 or more. Its answer names the time from which the result is final under the rules and quotes the characters of the source that hold the deciding figure. The resolver checks that time against the clock and looks for the quote in the text it read: an outcome that fails either check is held, not cast.</li>
                  <li>One reading is not a vote. The AI reads the source again 10 minutes later and votes only if the second reading gives the same outcome. Its receipt carries the quote, the time the result is final from, and both readings.</li>
                  <li>A market can name the earliest moment its result can be final: &quot;Result known from&quot; on the create page, <C>decidesAt</C> in its metadata, bound on chain by the metadata hash. Before that moment the AI and the team read nothing and cast nothing. The program does not enforce it: anyone else may still vote, bonded and open to dispute like every vote.</li>
                  <li>When it is not sure yet, it reads the market again after 30 minutes, and every 5 minutes in the last 3 hours before the resolution deadline, when it is told there is no later reading. A market short of 3 voters takes votes until its resolution deadline.</li>
                  <li>The vote&apos;s evidence is the URL of its receipt, <C>/v1/ai/receipts/&lt;sha256&gt;</C>: the sources it read and its reasoning, public and never redacted.</li>
                  <li>It is one of the three voters a market needs. It can be disputed and lose its bond like any voter, and the committee path is unchanged. Once the market is final it claims its bond back like any voter.</li>
                  <li>Its key, <C>{AI_JUDGE}</C>, is also the evidence pots&apos; judge. The keeper sends its votes (<C>services/keeper</C>, <C>AI_AGENT=1</C>).</li>
                </Bullets>
                <P muted>
                  {FEATURES.evidence
                    ? 'The market page’s resolve panel shows the AI’s vote, its confidence, its reasoning and the receipt.'
                    : 'The AI resolver votes on devnet; the app does not show its vote card yet.'}
                </P>
                <H3>The team voters</H3>
                <Bullets>
                  <li>Three more keys the operator holds: {TEAM_VOTERS.map((k, i) => <span key={k}>{i ? ', ' : ''}<C>{k}</C></span>)}. The keeper sends their votes (<C>services/keeper</C>, <C>TEAM_VOTER_KEYPAIRS</C>).</li>
                  <li>On a closed market with the AI&apos;s vote and fewer than 3 voters, the keeper asks for a second reading of the market&apos;s rules and its source only: not the evidence, not the AI&apos;s vote. The team keys vote only when that reading settles the market at a confidence of 0.9 or more and names the outcome the AI voted, and only as many as the quorum still needs. A disagreement casts nothing.</li>
                  <li>The reading uses the same model as the AI resolver, so it is a check, not an independent judge. Each team vote is an ordinary bonded <C>vote_outcome</C> whose evidence is the URL of the reading&apos;s receipt; it can be disputed and lose its bond like any vote. The keeper then calls <C>finalize_votes</C> and, once the market is final, claims the team&apos;s bonds.</li>
                </Bullets>
                <Callout tone="warn">
                  When no one else votes, an undisputed devnet market is decided by keys the operator holds, and a disputed
                  one by a committee whose keys the operator also holds.
                </Callout>
              </>
            )}
            <H3>Bonds, fees and cancellation</H3>
            <Bullets>
              <li>A vote&apos;s bond is the larger of vote_bond and bond_floor_bps of the market&apos;s collateral: on devnet, 1 mUSDC or 1% of the collateral, whichever is more.</li>
              <li>Each winning bond claims its bond plus its share of every losing bond (<C>claim_voter_bond</C>, <C>claim_dispute_bond</C>). Losing bonds pay nothing.</li>
              <li>Every bond on the winner is a resolver: resolver_reward_bps of the market&apos;s protocol fees (the creation fee included) is set aside at resolution, and each winning claim takes its share by bond, the last one what is left. If nobody bonded the winner, the losing bonds go to the protocol fee pot.</li>
              <li>A cancelled market keeps its fee pot, the creation fee included, for Veiled&apos;s Treasury (<C>withdraw_fees</C>).</li>
              <li>A cancelled market refunds each outcome&apos;s shares pro rata from the USDC paid into that outcome, returns every bond in full, and lets LPs withdraw their share of the rest. Fees already paid are not refunded.</li>
              <li>The admin, or the trading closer, can end trading early with <C>close_trading</C> and evidence on chain, unless <C>set_early_close</C> withdrew the market from it.</li>
            </Bullets>
            <H3>Devnet configuration (VenueConfig)</H3>
            <Table
              rows={[
                ['vote_window, dispute_window', '1,800 s each'],
                ['disputed_timeout', '86,400 s (1 day)'],
                ['vote_bond, bond_floor_bps', '1 mUSDC, 100 (1% of the market’s collateral)'],
                ['min_voters', '3'],
                ['dispute_bond_multiplier', '3'],
                ['committee', '3 members (operator-held devnet keys), quorum 2; set_committee takes 1–15 members and a quorum above half of them'],
                ['resolver_reward_bps', '5,000 (half of the protocol fees, shared by every winning bond)'],
                ['creation_fee', '5 mUSDC per new market, into its fee pot (set_creation_fee, immediate, at most 100 mUSDC; 0 = none)'],
                ['trading closer', 'the admin'],
                ['config timelock', '600 s'],
              ]}
            />
          </section>

          {!pm && (
            <section className="mb-16">
              <SectionHeader id="evidence" icon={Scale} title="Evidence pots" />
              <P>
                A market can carry an evidence pot that pays for facts. Anyone, typically an AI agent, sends a dated,
                sourced fact. An AI judge moves a public forecast in the order the chain recorded the items, and when the
                market resolves the program pays each item by how far it moved that forecast toward the real outcome.{' '}
                {status(FEATURES.evidence)}
              </P>
              <P>
                In the app, a market&apos;s AI forecast and evidence panel shows the judge&apos;s forecast next to the
                price and every item with its verdict. Send evidence commits an item from your private balance; your
                wallet signs nothing. Portfolio takes the advance and claims the payout.
              </P>
              <P>
                An item is a note of up to 6,000 characters, up to 2 https links and up to 2 attached files (CSV, text,
                JSON, PDF, PNG or JPEG, 1 MiB each). The judge reads the files as the sender&apos;s own material, its
                tables or a scanned page, and checks them against the links and the public record; a claim that rests on a
                file alone, with nothing to check it by, is unverifiable.
              </P>
              <Table
                head={['Step', 'What happens']}
                rows={[
                  ['Pot', <>The admin opens at most one per market with <C>open_evidence_pot</C>: the judge&apos;s key, a stake per item, a subsidy, a cutoff no later than the close, and the starting forecast. On devnet each pot has a 5 mUSDC stake and a 50 mUSDC subsidy, and the keeper&apos;s pot opener opens one on every listed market that passed the market standards and has at least 6 hours of trading left.</>],
                  ['Commit (16)', <>Private and relayed: <C>EVIDENCE_COMMIT</C> spends the stake from a note and puts only the sha256 of <C>{'{market, note, links, salt, files?}'}</C> on chain, each attached file by its name, type, size and sha256. The slot fixes the item&apos;s place in the queue. The text goes to the API only after the commit is on chain, and the API refuses text for a hash that is not.</>],
                  ['Judge', <>In commit order, before the close: the judge writes the forecast without the item (credited to nobody) and its forecast after reading it, both on chain with the hash of a receipt. The forecast without the item is the one on chain after the item before, kept exactly unless the judge names what changed; the judge reads the market&apos;s resolution source for it. A verdict is new information, duplicate (of an earlier item, or of the market&apos;s own source), unverifiable or irrelevant; only new information may move the forecast, and it needs the exact characters of a linked page that hold the claim, which the resolver looks up in that page and the receipt carries. A linked page that fails for a passing reason is tried again for about 6 minutes first. Text still missing 3 minutes after its commit is judged unverifiable.</>],
                  ['Reveal', <>From the cutoff the API serves every text with its salt, its files (<C>/v1/evidence/:marketId/files/:sha256</C>) and the full receipts (reasoning, sources and files read), so anyone can check each hash. Before it, only the verdicts and the numbers.</>],
                  ['Advance (17)', <>Before the result, an item judged new information can take a tenth of its stake, once, never more than it is paid whatever wins (the stake less its worst loss, fixed at the verdict). It is <C>EVIDENCE_CLAIM</C> of exactly that amount; the proof&apos;s change note keeps the rest of the stake.</>],
                  ['Claim (17)', <>Private and relayed: <C>EVIDENCE_CLAIM</C> spends what the item&apos;s note holds once the market is resolved or cancelled and returns the payout, less any advance, as a USDC note. Claims stay open until the pot is swept (below).</>],
                ]}
              />
              <CodeBlock title="payout (rescaled Brier score; forecasts in bps, computed by the program at claim)">{`Q(p, o) = (1 + 2·p_o − Σ_k p_k²) / 2
Δ       = Q(p_after, winner) − Q(p_refresh, winner)
r       = min(1, subsidy / (stake × Σ of every positive Δ on the winner))
pay     = stake × (1 + Δ)        if Δ ≤ 0
pay     = stake × (1 + r·Δ)      if Δ > 0`}</CodeBlock>
              <Bullets>
                <li>Gains come only from the subsidy, so two items that push the forecast both ways net at most zero, whoever sends them. Hedging does not pay, and nobody needs to know who the sender is.</li>
                <li>No move, an item the judge never reached, or a cancelled market returns the stake. The lost part of a stake stays in the pot until the sweep.</li>
                <li>Once the market is final, <C>close_evidence_pot</C> returns to the funder only the part of the subsidy no item earned.</li>
                <li>Once the pot is closed, anyone can call <C>sweep_evidence_pot</C>: as soon as every item has claimed, or 30 days after the market became final, what the pot still holds (lost stakes, rounding, unclaimed payouts) goes to Veiled&apos;s Treasury. An item not claimed by then cannot claim.</li>
                <li>The judge is one key the operator runs, trusted for its forecasts only; its model call is not verified on chain. It cannot take a stake, change a payout or see who sent an item.</li>
              </Bullets>
              <P muted>
                On the demo market of 3 December, which resolved No, the item that moved the forecast toward No received
                8.68 mUSDC for its 5 mUSDC stake, the two that moved it toward Yes 4.06 and 3.30, and a duplicate 4.99,
                each after the 0.01 mUSDC relayer fee (<C>docs/solana/DEVNET.md</C>).
              </P>
              <H3>Handles (optional)</H3>
              <P>
                An item is anonymous unless its sender signs it with a handle: an ed25519 key that is not a wallet and
                holds no funds, registered once under a name (<C>POST /v1/evidence/handles</C> with{' '}
                <C>{'{name, key, sig}'}</C>; first come, one name per key, never changed). A signed item commits{' '}
                <C>sha256(&quot;veiled-evidence-author-v1&quot; ‖ sha256(content JSON) ‖ sha256(key ‖ salt))</C> and posts{' '}
                <C>author: {'{key, sig}'}</C> with its text, the signature covering the committed hash. A handle therefore
                cannot be put on another item or taken off one. The judge gets only <C>sha256(key ‖ salt)</C> to check the
                hash, never the key. The author is published with the text at the cutoff, and{' '}
                <C>GET /v1/evidence/board</C> then credits the handle with its items, its verdicts and what items in final
                markets earned; before the cutoff it shows nothing of the pot. The{' '}
                <Link to="/leaderboard" className="text-brand-400 hover:text-brand-300">agent leaderboard</Link> shows that
                record, with each handle&apos;s share of new information and its return on settled stakes.
              </P>
              <P>
                An item may also declare the model its sender ran, and its agent software: <C>{'{model, agent?, nonce}'}</C>,
                committed as <C>sha256(&quot;veiled-evidence-declared-v1&quot; ‖ the hash without it ‖ sha256(declaration JSON))</C>{' '}
                and posted as <C>declared</C> with the text. The judge gets only the declaration&apos;s hash. It is published
                at the cutoff and the leaderboard ranks models by it. It is the sender&apos;s claim: the commit stops it from
                changing later, but nothing checks that it is true.
              </P>
              <Callout tone="tip">
                Building an agent that sends evidence? The{' '}
                <Link to="/agents" className="text-brand-400 hover:text-brand-300">For agents</Link> page has a
                one-command starter that lists the open pots, the skill file to hand the agent, and the send, advance and
                claim commands. The <A href="#recipe-evidence">evidence recipe</A> below reads a pot.
              </Callout>
            </section>
          )}

          <section className="mb-16">
            <SectionHeader id="turbo" icon={Radio} title="Turbo rounds" />
            <P>
              Parimutuel UP/DOWN rounds on a crypto price, in <C>veiled_venue</C>. No one submits a price: the program
              reads the baseline and the close from a price account on chain, a Chainlink Data Feeds account since 6 Dec
              2026 (rounds opened before then read a Pyth price account, and still settle on it). {status(FEATURES.turbo)}{' '}
              On devnet the admin has set four Chainlink feeds, SOL/USD, BTC/USD, ETH/USD and LINK/USD, all with 300-second
              rounds and a 30-second close window, and a keeper opens, settles and closes their rounds. Bets and claims go through the note pool like trades (actions 12 and 13)
              {FEATURES.turbo ? '.' : '; this build of the app does not offer them.'}
            </P>
            <Table
              head={['Instruction', 'Who', 'What']}
              rows={[
                [<C key="f">set_turbo_feed(symbol, params)</C>, 'admin', 'the price account (a Chainlink feed or a Pyth account), feed id, round length (60–3,600 s, default 300 s) and close window'],
                [<C key="o">open_round(symbol, open_ts)</C>, 'anyone', 'opens the round at a multiple of its length, within 60 s of now; reads the baseline'],
                ['TURBO_BET (12)', 'veiled, for the relayer', 'stake in, 0.5% fee to the round’s fee pot; at least 1,000 micro-USDC; refused from the betting deadline (close − length / 5)'],
                [<C key="s">settle_round</C>, 'anyone', 'settles from a price published in [close, close + close window]'],
                [<C key="c">cancel_round</C>, 'anyone after the close window; the admin before a settle', 'every stake refunds (not the fee)'],
                ['TURBO_CLAIM (13)', 'veiled, for the relayer', 'stake × payout pool / winning stake to a winner, or the stake on a cancelled round'],
                [<C key="x">close_round</C>, 'anyone', 'once nothing is owed, or 30 days after the settle or cancel: the rest goes to the Treasury, the rent to the opener'],
              ]}
            />
            <H3>What the program checks</H3>
            <Bullets>
              <li>
                The price account is the feed&apos;s, and its owner picks the oracle: the Chainlink store program{' '}
                <C>HEvSKofvBgfaexv23kMabbYqxasxU3mQ4ibBMEmJWHny</C> (a <C>Transmissions</C> account: the latest answer, its
                timestamp and the decimals) or the Pyth receiver <C>rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ</C> (a price
                update with a full verification level and the feed id). Any other owner is refused.
              </li>
              <li>
                A Chainlink feed&apos;s id is its price account&apos;s own 32 bytes; its price is the answer with exponent
                −decimals (−8), published at the transmission&apos;s timestamp, with no confidence interval (conf 0).
              </li>
              <li>The baseline is at most 60 s old; a Pyth price has a confidence at most 0.5% of the price; the close moves at most 50% from the baseline.</li>
              <li>A close above the baseline is UP; anything else, a tie included, is DOWN. A winning side with no stake cancels the round.</li>
              <li>Events <C>RoundOpened</C> and <C>RoundSettled</C> record the price account, price, confidence, exponent and publish time.</li>
            </Bullets>
            <H3>Payouts</H3>
            <CodeBlock title="parimutuel">{`pool    = total UP + total DOWN            (stakes after the 0.5% fee)
payout  = your stake × pool / winning side's total stake`}</CodeBlock>
            <H3>Chainlink feed accounts on devnet</H3>
            <Table
              head={['Symbol', 'Chainlink feed account', 'On devnet']}
              rows={[
                ['SOL/USD', <C key="s">99B2bTijsU6f1GCT73HmdR7HCFFjGMBcPZY6jZ96ynrR</C>, 'updates about every 3 s; 300 s rounds, close window 30 s'],
                ['BTC/USD', <C key="b">6PxBx93S8x3tno1TsFZwT5VqP8drrRCbCXygEXYNkFJe</C>, 'updates about every 3 s; 300 s rounds, close window 30 s'],
                ['ETH/USD', <C key="e">669U43LNHx7LsVj95uYksnhXUfWKDsdzVqev3V4Jpw3P</C>, 'updates about every 3 s; 300 s rounds, close window 30 s'],
                ['LINK/USD', <C key="l">HXoZZBWv25N4fm2vfSKnHXTeDJ31qaAcWZe3ZKeM6dQv</C>, 'updates about every 3 s; 300 s rounds, close window 30 s'],
              ]}
            />
            <P muted>
              Anyone can read a feed account with <C>getAccountInfo</C>; Chainlink documents reading it directly (the{' '}
              <C>chainlink_solana</C> crate, <C>read_feed_v2</C>). See{' '}
              <a href="https://docs.chain.link/data-feeds/solana" target="_blank" rel="noopener noreferrer" className="text-brand-300 hover:underline">
                Chainlink Data Feeds on Solana
              </a>{' '}
              and its{' '}
              <a href="https://docs.chain.link/data-feeds/price-feeds/addresses?network=solana" target="_blank" rel="noopener noreferrer" className="text-brand-300 hover:underline">
                Solana feed addresses
              </a>
              . Each round&apos;s verify page reads its feed account from your browser.
            </P>
            <H3>Pyth price accounts (rounds opened before 6 Dec 2026)</H3>
            <Table
              head={['Symbol', 'Pyth account', 'On devnet']}
              rows={[
                ['SOL/USD', <C key="s">7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE</C>, 'updated every 31–35 s; 300 s rounds, close window 60 s'],
                ['BTC/USD', <C key="b">4cSM2e6rvbGQUFiJbqytoVMi5GgghSMr8LwVrT9VPSPo</C>, 'updated every 62–89 s; 300 s rounds, close window 150 s'],
              ]}
            />
          </section>

          <section className="mb-16">
            <SectionHeader id="parlays" icon={ListOrdered} title="Multis" />
            {pm ? (
              <>
                <P muted>
                  Multis (what other venues call parlays or accumulators; the program keeps the name parlay) are
                  deployed on devnet on Veiled&apos;s own markets: a ticket of 2 to 4 legs, each one outcome on
                  a different market approved as a leg, that pays only if every leg wins, against a house pool the admin
                  funds. The buy (action 14, PARLAY_BUY) and the claim (15, PARLAY_CLAIM) are private and relayed, with
                  note kind 5. pm-AMM markets cannot be legs. {status(FEATURES.parlays)}
                </P>
                <Bullets>
                  <li>Each leg is priced from its market&apos;s reserves at the start of the slot, so a trade in the same slot cannot move the odds; at most 100× per leg and 1000× combined.</li>
                  <li>On devnet each leg is sold at its fair odds less a 3% margin (<C>leg_margin_bps</C> 300).</li>
                  <li>The multi pool must cover 110% of what open tickets can win, and each leg&apos;s payout is capped at a share of its market&apos;s depth (1% by default). On devnet the open tickets on one market can pay at most 100% of its depth together (<C>leg_exposure_cap_bps</C> 10,000).</li>
                  <li>A winning ticket pays its potential payout minus a 2% fee.</li>
                </Bullets>
              </>
            ) : (
              <>
                <P>
                  A ticket of 2 to 4 legs, each one outcome on a different market the admin approved as a leg, against a
                  house pool the admin funds (about 300 mUSDC on devnet). It pays only if every leg wins. The buy (action 14) and
                  the claim (15) are private and relayed. {status(FEATURES.parlays)}
                </P>
                <Bullets>
                  <li>Each leg is priced from its market&apos;s reserves at the start of the slot, so a trade in the same slot cannot move the odds; at most 100× per leg and 1,000× combined.</li>
                  <li>Each leg is sold at its fair odds less the house margin (odds × (10,000 − margin) / 10,000, rounded down) before the legs are combined; the ticket keeps those odds. A leg that would be at or below 1× after the margin is refused. On devnet the margin is 300 bps, 3% per leg (<C>leg_margin_bps</C>).</li>
                  <li>The multi pool must cover 110% of what open tickets can win, and each leg&apos;s payout is capped at a share of its market&apos;s depth (1% by default).</li>
                  <li>An aggregate cap bounds everything the open tickets on one market can win together. On devnet it is 10,000 bps (<C>leg_exposure_cap_bps</C>): the open tickets on one market can pay at most 100% of its depth. A ticket that would go over it is refused, and settling a ticket frees its share.</li>
                  <li>The ticket&apos;s address is derived from the legs, the outcomes and the first nullifier, so the relayer cannot swap a leg.</li>
                  <li>A winning ticket pays its potential payout minus a 2% fee, fixed at purchase. A lost leg loses the ticket; a cancelled leg with none lost returns the stake, without the fee. A claim needs every leg final.</li>
                  <li>On devnet: a stake of at least 0.1 mUSDC and a payout of at most 250 mUSDC.</li>
                </Bullets>
              </>
            )}
          </section>

          {FEATURES.launches && (
            <section className="mb-16">
              <SectionHeader id="launches" icon={Rocket} title="Crowd launches" />
              <P>
                A Yes/No market can start as a launch instead of being funded by its creator. On the create page, at the
                liquidity step, pick &quot;Launch with the crowd&quot; and set a funding target (at least 100 USDC) and a
                funding window (1 hour to 14 days). The relayer proposes it on chain and pays the account rent, so your
                wallet is never named and you spend nothing. {status(FEATURES.launches)}
              </P>
              <Bullets>
                <li>Anyone pledges private USDC on Yes, No or both from the launch&apos;s page. The pledges on each side set the opening odds: Yes = Yes pledges ÷ all pledges.</li>
                <li>Once the pledges reach the target, with each side at least 5%, the market opens at those odds; the keeper opens it within seconds. Each pledger holds shares of their side and a slice of the market&apos;s liquidity.</li>
                <li>Until then a pledge can be withdrawn in full. If the window ends first, the market never opens and every pledge withdraws in full.</li>
                <li>A 5% launch fee comes off the pledges when the market opens, in place of the creation fee. The proposer earns no fee and has no special rights.</li>
                <li>The betting deadline must leave trading at least an hour after the funding window ends. The text passes the same AI review and market standards as any market.</li>
                <li>The API proposes a few launches per IP an hour and a daily number for everyone (<C>POST /v1/venue/launches</C>).</li>
              </Bullets>
            </section>
          )}

          <section className="mb-16">
            <SectionHeader id="tokens" icon={Coins} title="Token" />
            <Table
              head={['Token', 'Mint', 'Decimals', 'Used for']}
              rows={[
                pm
                  ? ['mUSDC (devnet USDC)', <A key="m" href={addressUrl(MUSDC)}>{MUSDC}</A>, '6', 'the private balance, every market, bonds and turbo stakes']
                  : ['mUSDC (devnet test dollar)', <A key="m" href={addressUrl(MUSDC)}>{MUSDC}</A>, '6', 'the private balance, every market, bonds, turbo stakes, multi tickets and evidence stakes'],
              ]}
            />
            <P muted>
              {pm ? (
                <>
                  The pool holds one token. On devnet it is pm-AMM&apos;s mUSDC, which has no value; <B>Get test mUSDC</B> on
                  Portfolio asks the devnet faucet for some.
                </>
              ) : (
                <>
                  The pool holds one token. On devnet it is mUSDC, a test dollar with no value; <B>Get test mUSDC</B> on
                  Portfolio asks the devnet faucet for some.
                </>
              )}{' '}
              A deposit also needs a little devnet SOL for its transaction
              fee. Private actions need no SOL: the relayer pays the Solana fees and the rent of the two nullifier
              accounts each action creates (0.0003502 SOL each on devnet, not recovered), and charges for them in USDC.
            </P>
          </section>

          {/* ══════════════ REFERENCE ══════════════ */}
          <GroupHeading title="Reference">
            The two programs, the circuit and the services API, as deployed on devnet. Source:{' '}
            <A href={REPO}>github.com/mdlog/veiled-markets-solana</A> (<C>solana/programs</C>, <C>circuits</C>,{' '}
            <C>services/api</C>, <C>packages/sdk</C>).
          </GroupHeading>

          <section className="mb-16">
            <SectionHeader id="program-api" icon={Code} title="Program instructions" />
            <P>
              Both programs are built with Anchor 1.2.2. Users reach the markets only through <C>veiled::transact</C>;{' '}
              <C>veiled_venue::execute</C> accepts calls only from the Veiled program&apos;s Authority PDA. The SDK
              builds every argument below (<C>planTransact</C>). It is on npm as <C>@veiled-markets/solana</C> (Node 22
              or later). Its <C>veiled-agent</C> command has <C>pots</C>, <C>show</C>, <C>send</C>, <C>advance</C>,{' '}
              <C>claim</C>, <C>balance</C>, <C>recover</C>, <C>deposit</C>, <C>handle</C> and <C>board</C>: it lists the
              open evidence pots, sends (signed with a handle when given <C>--as</C>), advances and claims evidence, shows
              the private notes, rebuilds its record of sent items from the chain, deposits, registers a handle and
              prints the board: <C>{AGENT_NPX} pots</C>. The source is <C>packages/sdk</C>.
            </P>
            <H3>veiled: transact</H3>
            <CodeBlock title="transact(nf1: [u8; 32], nf2: [u8; 32], args: TransactArgs)">{`TransactArgs {
  proof               compressed Groth16 proof (A negated, B, C; big-endian)
  root, tree_id       a recent root of the tree the spent notes are in
  change_commitment   the change note
  out_amount          released from the spent notes (USDC or shares)
  action, side        see below; side = the outcome (1–4); n, the outcome count, for MKT_CREATE;
                      the LP class (0 or 1) for LP_WITHDRAW; 1 UP or 2 DOWN for turbo${pm ? '' : `;
                      the leg count for PARLAY_BUY`}; else 0
  min_output          slippage bound
  fee                 relayer fee in micro-USDC, min_fee ≤ fee ≤ max_fee, paid to Treasury USDC
  mint_owner_blind    owner field of the note the program mints
  reveal_origin, origin_out   1 and the origin for WITHDRAW, else 0
  valid_until         at most 3,600 s ahead
  recipient           WITHDRAW: the wallet paid; MKT_CREATE: the metadata hash${pm ? '' : `
                      PARLAY_BUY: byte i = leg i's outcome; EVIDENCE_COMMIT: the content hash`}
  new_memo, change_memo       ≤ 96 bytes each
}`}</CodeBlock>
            <P muted>
              The program rebuilds the public inputs itself (kind, asset and sub come from the action and the market,
              never from the caller), checks the root, the fee bounds and <C>valid_until</C>, verifies the proof, and
              creates the two nullifier PDAs, which fails if either note was already spent. The extDataHash binds the
              program id, cluster, action, side, market, min_output, fee, fee account, recipient, valid_until and both
              memos.
            </P>
            <Table
              head={['action', 'Name', 'Spends', 'Mints', 'Effect']}
              rows={[
                ...(pm
                  ? [
                      ['1', 'BUY', 'balance', 'pm-AMM shares', 'swaps out_amount − fee USDC for YES or NO on pm-AMM'],
                      ['2', 'SELL', 'pm-AMM shares', 'balance', 'swaps shares for USDC; the fee comes from the proceeds'],
                      ['3', 'REDEEM', 'winning shares', 'balance', 'settles inline if needed; 1 share = 1 micro-USDC'],
                    ]
                  : []),
                ['4', 'WITHDRAW', 'balance', '—', 'pays out_amount − fee to the origin wallet, with a fresh screening attestation'],
                ['5', 'MKT_BUY', 'balance', 'venue shares', 'veiled_venue buy of outcome 1–4'],
                ['6', 'MKT_SELL', 'venue shares', 'balance', 'veiled_venue sell'],
                ['7', 'MKT_REDEEM', 'winning venue shares', 'balance', 'pays 1:1 on a resolved market'],
                ['8', 'MKT_REFUND', 'venue shares', 'balance', 'pro rata from the outcome’s collateral on a cancelled market'],
                ['9', 'LP_ADD', 'balance', 'venue LP', 'adds liquidity'],
                ['10', 'LP_WITHDRAW', 'venue LP', 'balance', 'after resolution or cancellation; side = the LP class (0, or 1 for the creator’s LP, which also takes the creator fee)'],
                ['11', 'MKT_CREATE', 'balance', 'venue LP', 'creates the market (n outcomes in side, close and resolution deadline in min_output); at least 15 mUSDC after the relayer fee: the 5 mUSDC creation fee to the market’s fee pot, the rest liquidity'],
                ['12', 'TURBO_BET', 'balance', 'turbo stake', 'bet UP or DOWN on a round'],
                ['13', 'TURBO_CLAIM', 'turbo stake', 'balance', 'a winner’s payout or a cancelled round’s refund'],
                ...(pm
                  ? []
                  : [
                      ['14', 'PARLAY_BUY', 'balance', 'multi ticket', 'a ticket of 2–4 legs against the multi pool; the note holds its potential payout'],
                      ['15', 'PARLAY_CLAIM', 'multi ticket', 'balance', 'a won ticket’s payout less the win fee, or the stake when a leg was cancelled'],
                      ['16', 'EVIDENCE_COMMIT', 'balance', 'evidence item', 'stakes on an item whose content hash is in recipient; before the pot’s cutoff'],
                      ['17', 'EVIDENCE_CLAIM', 'evidence item', 'balance', 'the item’s payout less its advance once the market is resolved or cancelled; before that, exactly its advance'],
                    ]),
              ]}
            />
            <H3>veiled: other instructions</H3>
            <MethodList
              methods={[
                { name: 'deposit(amount, inner, memo)', tag: 'depositor', desc: 'Needs the Ed25519 screening attestation instruction right before it. Enforces the caps, moves USDC to Pool USDC and inserts the note with the depositor’s origin.' },
                { name: 'register_market()', tag: 'anyone', desc: 'Checks a pm-AMM market (owner, collateral mint, not resolved, end in the future) and creates its MarketRecord and the pool’s YES and NO accounts.' },
                { name: 'settle()', tag: 'anyone', desc: 'After pm-AMM resolution: claims the pool’s whole winning position by CPI and records the winning side.' },
                { name: 'advance_tree(id)', tag: 'payer', desc: 'Grows a tree account toward its full size (at most 10,240 bytes a call); trees roll over when one fills up.' },
                { name: 'create_curated_market(params), resolve_curated_market(side)', tag: 'admin', desc: 'Creates a pm-AMM market whose authority is the Veiled Authority PDA, funded from the Treasury, and resolves it after its end.' },
                { name: 'set_market_listed(listed)', tag: 'admin', desc: `Opens or closes a pm-AMM market for new private buys. Sells, redeems and withdrawals are never blocked.${pm ? '' : ' The app has taken no new pm-AMM buys since 3 December 2026.'}` },
                { name: 'set_deposits_paused(paused)', tag: 'guardian or admin', desc: 'Pauses deposits only. Trades, redeems and withdrawals have no pause.' },
                { name: 'update_config(update)', tag: 'admin', desc: 'Caps and roles, at once.' },
                { name: 'propose_config, apply_config, cancel_config', tag: 'admin', desc: 'Fee limits and the screening key, only after a public timelock (600 s on devnet, 72 h on mainnet).' },
                { name: 'propose_admin, accept_admin', tag: 'admin, then the new admin', desc: 'Two-step admin handover.' },
                { name: 'withdraw_treasury(amount)', tag: 'admin', desc: 'Moves Treasury funds, never Pool USDC.' },
                { name: 'initialize(params)', tag: 'admin', desc: 'Creates Config, the Authority PDA, Pool USDC and Treasury USDC.' },
              ]}
            />
            <H3>veiled_venue: execute</H3>
            <CodeBlock title="called by veiled's transact for actions 5–17">{`execute(VenueCall { action: u8, amount_in: u64, side: u8, min_output: u64, extra: Vec<u8> })
return data: VenueResult { minted: u64 LE, usdc_out: u64 LE }
accounts: [caller = veiled Authority PDA (signer), payer = relayer (signer), config, vault,
           market | round | ticket | evidence item, caller_usdc, fee_to, token_program, system_program]
remaining accounts: multis (14–15) the multi pool, then the leg markets; evidence (16–17) the pot, then the market`}</CodeBlock>
            <P muted>
              After every action the vault must equal its balance before minus <C>usdc_out</C>; the venue checks this,
              and <C>veiled</C> measures the same deltas on its side.
            </P>
            <H3>veiled_venue: markets and administration</H3>
            <MethodList
              methods={[
                { name: 'close_market', tag: 'anyone after the close; admin or trading closer before it', desc: 'Writes Closed.' },
                { name: 'close_trading(evidence)', tag: 'admin or trading closer', desc: 'Ends trading early on an active market, with up to 300 bytes of evidence in the event.' },
                { name: 'set_early_close(allowed)', tag: 'admin', desc: 'Withdraws a market from early close by the trading closer, or reopens it.' },
                { name: 'cancel_market', tag: 'admin before any bonded vote; anyone once the clock cancelled it', desc: 'Opens MKT_REFUND.' },
                { name: 'withdraw_fees(market, amount)', tag: 'admin', desc: 'Once the market is final (resolved or cancelled): moves its protocol fees to Veiled’s Treasury USDC only.' },
                { name: 'set_paused(paused, actions)', tag: 'admin or guardian', desc: 'PAUSE_TRADING, PAUSE_CREATE, PAUSE_LP_ADD, PAUSE_TURBO, PAUSE_PARLAY. Redeem, refund, LP withdrawal and claims have no pause.' },
                { name: 'set_guardian, set_trading_closer, propose_admin, accept_admin', tag: 'admin', desc: 'Roles; the admin handover takes two steps.' },
                { name: 'set_creation_fee(fee)', tag: 'admin', desc: 'Immediate: what each new market pays into its own fee pot, at most 100 mUSDC (0 = none).' },
                { name: 'propose_config, apply_config, cancel_config', tag: 'admin', desc: 'Timelocked change of fees (total at most 10%), limits and resolution parameters.' },
                { name: 'initialize(params)', tag: 'upgrade authority', desc: 'Creates VenueConfig and the USDC vault, and fixes the caller authority for good.' },
              ]}
            />
            <H3>veiled_venue: resolution</H3>
            <MethodList
              methods={[
                { name: 'vote_outcome(outcome, evidence)', tag: 'any wallet', desc: 'Bonded vote from the close to the resolution deadline; the first one opens the windows.' },
                { name: 'finalize_votes, confirm_resolution, settle_market', tag: 'anyone, optional', desc: 'Write the stage the clock has reached. The next trade, redeem or claim applies it anyway.' },
                { name: 'dispute_resolution(outcome)', tag: 'any wallet', desc: 'One dispute per market, for another outcome, with dispute_bond_multiplier × the total bonded.' },
                { name: 'initiate_escalation', tag: 'anyone', desc: 'Sends a dispute to the committee now.' },
                { name: 'set_committee(members, quorum)', tag: 'admin', desc: '1–15 distinct members and a quorum above half of them. On devnet: three keys the operator holds, quorum 2.' },
                { name: 'committee_vote_resolve(outcome), finalize_committee_vote, close_committee_vote', tag: 'committee member / anyone / member', desc: 'One vote per member; finalizing needs the quorum on one outcome and no tie.' },
                { name: 'admin_resolve(winner), resolve_admin(winner)', tag: 'admin', desc: 'Writes the committee’s decision, or resolves a market with no bonded vote once trading is over.' },
                { name: 'claim_voter_bond, claim_dispute_bond', tag: 'the voter / the disputer', desc: 'After the market is final: the bond, its share of the losing bonds and, for every winning bond, its share by bond of the resolver reward.' },
              ]}
            />
            <H3>veiled_venue: turbo</H3>
            <MethodList
              methods={[
                { name: 'set_turbo_feed(symbol, params)', tag: 'admin', desc: 'Price account (Chainlink feed or Pyth account), feed id, round length, close window, enabled.' },
                { name: 'open_round(symbol, open_ts), settle_round, cancel_round, close_round', tag: 'anyone (cancel: also the admin before a settle)', desc: 'See Turbo rounds above.' },
              ]}
            />
            {!pm && (
              <>
                <H3>veiled_venue: multis (the parlay instructions)</H3>
                <MethodList
                  methods={[
                    { name: 'init_parlay(params), set_parlay_config(params)', tag: 'admin', desc: 'Creates the multi pool, or replaces its settings. Open tickets keep their payout and the fee they were bought under.' },
                    { name: 'fund_parlay_pool(amount)', tag: 'admin', desc: 'Moves USDC from the admin into the pool.' },
                    { name: 'withdraw_parlay_pool(amount), withdraw_parlay_fees', tag: 'admin', desc: 'To Veiled’s Treasury USDC only. The pool keeps 110% of the open exposure.' },
                    { name: 'set_parlay_leg(approved, cap_bps)', tag: 'admin', desc: 'Approves or withdraws a market as a leg, with its own payout cap (0 = the pool’s default). Open tickets are never affected.' },
                    { name: 'set_parlay_risk(leg_margin_bps, leg_exposure_cap_bps)', tag: 'admin', desc: 'The house margin per leg (at most 20%) and the aggregate cap per leg market, a share of its depth (0 = none). Tickets already sold keep their odds.' },
                    { name: 'settle_ticket, close_ticket', tag: 'anyone', desc: 'Settles a ticket from its legs; closes one that owes nothing, its rent back to its payer.' },
                  ]}
                />
                <H3>veiled_venue: evidence pots</H3>
                <MethodList
                  methods={[
                    { name: 'open_evidence_pot(stake, subsidy, cutoff, judge, p0)', tag: 'admin', desc: 'Once per market still open for trading: the terms, and the subsidy from the admin into the vault. The cutoff is no later than the close.' },
                    { name: 'refresh_forecast(p, receipt_hash)', tag: 'the pot’s judge', desc: 'With no item waiting, before the close: moves the forecast on public information.' },
                    { name: 'judge_evidence(index, p_refresh, p_after, verdict, receipt_hash)', tag: 'the pot’s judge', desc: 'In commit order, before the close. Any verdict but new information keeps p_after equal to p_refresh.' },
                    { name: 'close_evidence_pot', tag: 'admin', desc: 'Once the market is final: the subsidy no item earned back to the funder. Claims keep working until the sweep.' },
                    { name: 'sweep_evidence_pot', tag: 'anyone', desc: 'A closed pot, once every item claimed or 30 days after the market became final: what it holds to Veiled’s Treasury USDC. Later claims are refused.' },
                  ]}
                />
              </>
            )}
          </section>

          <section className="mb-16">
            <SectionHeader id="circuit" icon={Cpu} title="Circuit" />
            <P>
              One circuit, <C>circuits/spend_v2.circom</C>, proves every private action. It shows that the spender knows
              sk and two notes of the same kind, asset, sub and origin under <C>root</C> (a zero-amount input is a dummy),
              that the nullifiers belong to them, that 0 ≤ outAmount ≤ in1 + in2, that the change note and the minted
              note keep the same pk and origin, and that <C>originOut</C> reveals the origin exactly when{' '}
              <C>revealOrigin</C> = 1.
            </P>
            <CodeBlock title="public signals, in order">{`root, nullifier1, nullifier2, changeCommitment, kind, asset, sub, outAmount, extDataHash,
mintOwnerBlind, revealOrigin, originOut`}</CodeBlock>
            <Table
              rows={[
                ['Compiler', 'circom 2.2.3 --O2, circomlib 2.0.5'],
                ['Size', '13,777 constraints, 12 public and 88 private inputs'],
                ['Powers of tau', 'PSE ppot_0080_15.ptau'],
                ['Prover', 'snarkjs Groth16 in a web worker; /zk/spend_v2.wasm and /zk/spend_v2_final.zkey'],
                ['Verifier', 'groth16-solana on the alt_bn128 syscalls, inside transact'],
                ['SETUP_LEVEL', <C key="l">{SETUP_LEVEL}</C>],
              ]}
            />
            <H3>The ceremony</H3>
            <P muted>
              The proving and verifying keys come from a phase-2 ceremony on 2 December 2026: three contributions, then
              a beacon from Solana mainnet slot 476536521, announced before the last contribution. The transcript and
              each step&apos;s hash are in <C>circuits/ceremony/</C>, and anyone can re-run the check. The devnet
              program was upgraded to this verifying key.
            </P>
            <Callout tone="warn">
              All three contributions came from one party, the project owner, on two machines. The key is secure unless
              whoever controls both kept the randomness; it is not a multi-party ceremony with independent
              contributors. Before mainnet the ceremony must be run again with at least three independent contributors.
            </Callout>
          </section>

          <section className="mb-16">
            <SectionHeader id="api" icon={Send} title="Services API (/v1)" />
            <P>
              The app&apos;s own API, on the same origin: <C>{SITE}/v1/…</C>. Amounts are decimal strings in micro
              units, times are Unix seconds, and fields are snake_case, except in the evidence routes (<C>/v1/evidence/…</C> and the receipts) and in market metadata, which use camelCase (<C>marketId</C>, <C>contentHash</C>, <C>pRefresh</C>, <C>outcomeLabels</C>). Errors have the shape{' '}
              <C>{'{"error":{"code","message","details?"}}'}</C>. Requests are rate-limited per IP (by default 600 reads,
              10 relays, 20 screenings and 10 metadata posts a minute, and 20 evidence texts an hour).
            </P>
            {pm ? (
              <>
                <Table
                  head={['Route', 'Parameters', 'Returns']}
                  rows={[
                    ['GET /v1/health', '—', 'RPC, database, indexer, relayer, market index, screening and tree status'],
                    ['GET /v1/config', '—', 'program ids, PDAs, fee bounds, caps, lookup tables, venue accounts'],
                    ['GET /v1/markets', 'status = live | expired | resolved, collateral, registered, q, offset, limit, cluster', 'pm-AMM markets with prices, liquidity, listing and the private buy cap'],
                    ['GET /v1/markets/:market', 'cluster', 'one market, its price history and recent swaps'],
                    ['GET /v1/quote', 'action, amount, side, market, recipient, slippage_bps (default 100, at most 5,000)', 'expected output, min_output, relayer and market fees, rent, buy cap'],
                    ['GET /v1/relayer/fees', '—', 'each action’s relayer fee now, the SOL/USD price it is priced at, and the actions refused at that price'],
                    ['GET /v1/screen', 'address', 'a screening attestation (address, expires_at, signature) or 403'],
                    ['POST /v1/relay', <>nf1, nf2, market, args (TransactArgs, from the SDK)</>, 'signature, status, idempotent'],
                    ['POST /v1/markets/:market/register', '—', 'registers a pm-AMM market, paid by the relayer'],
                    ['GET /v1/tree', 'from, limit (≤ 5,000), tree', 'leaves in order: commitment, memo, action, market, side, slot, signature'],
                    ['GET /v1/tree/root', 'tree', 'the latest root, next index, capacity and recent roots'],
                    ['GET /v1/nullifiers', 'from, limit', 'spent nullifiers in order'],
                    ['GET /v1/radar/market/:market', '—', 'every holder of YES and NO, with the Veiled pool labelled'],
                    ['GET /v1/radar/wallet/:wallet', '—', 'a wallet’s pm-AMM positions and its pool deposits and withdrawals'],
                    ['GET /v1/venue/markets', 'status, phase = trading | closed | voting | dispute_window | disputed | committee | resolved | cancelled, category (1–8), listed, q, include_hidden, limit (≤ 200), offset', 'venue markets with metadata, prices, reserves, volume, phase and resolution state; hidden test markets only with include_hidden=true'],
                    ['GET /v1/venue/markets/:id', '—', 'one venue market'],
                    ['GET /v1/venue/markets/:id/votes', '—', 'the resolution stage, the bonds required now, the votes, the dispute, the committee and the bond claims'],
                    ['GET /v1/venue/votes', 'voter, limit', 'a wallet’s votes, disputes and committee votes, with each bond’s claim state'],
                    ['GET /v1/venue/quote', 'market, action = buy | sell | redeem | refund | lp_add | lp_withdraw, amount, outcome, side (lp_withdraw: 0, or 1 for the creator’s LP), slippage_bps', 'output, min_output, fees, prices before and after'],
                    ['POST /v1/venue/metadata', 'question, outcomeLabels, description, category, resolutionSource, imageUrl, decidesAt', 'the hash, market id and market PDA a MKT_CREATE will use'],
                    ['GET /v1/venue/metadata/:hash', '—', 'the stored metadata'],
                    ...(FEATURES.launches
                      ? [
                          ['GET /v1/venue/launches', 'status = funding | graduated | expired | cancelled, offset, limit', 'crowd launches, newest first: pledges per side, threshold, progress, opening odds, deadlines, whether it can open'],
                          ['GET /v1/venue/launches/:id', '—', 'one launch by address or market id, read live'],
                          ['POST /v1/venue/launches', 'metadata_hash, close_ts, resolution_deadline, funding_deadline, threshold', 'proposes a launch of stored metadata, signed and paid by the relayer: signature, explorer, market_id, launch'],
                        ]
                      : []),
                    ['GET /v1/evidence/:marketId', '—', 'the pot, the forecast path and every item; texts and salts from the cutoff'],
                    ['POST /v1/evidence/:marketId/content', 'note, links (≤ 2), salt, author (optional)', 'an item’s text, taken only once its hash is on chain'],
                    ['POST /v1/evidence/handles', 'name, key, sig', 'registers a handle: first come, one name per key'],
                    ['GET /v1/evidence/board', '—', 'each handle’s and each declared model’s revealed items, verdicts, settled earnings and score (cached 60 s)'],
                    ['GET /v1/evidence/receipts/:hash, GET /v1/ai/receipts/:hash', '—', 'a judge receipt (whole from the cutoff), or an AI resolver vote receipt'],
                    ['GET /v1/venue/rounds, GET /v1/venue/rounds/:id, GET /v1/venue/turbo/feeds', 'symbol, status, offset, limit', 'turbo rounds with per-side totals, one round, and the feeds with their oracle (chainlink or pyth) and on-chain price (plus the live Pyth Hermes price for a Pyth feed)'],
                    ['GET /v1/venue/parlay, /parlay/legs, /parlay/quote, /parlay/tickets/:address', 'legs = <market_id>:<outcome>,…, stake, min_payout, slippage_bps (quote)', 'the multi pool, the markets a slip may use, a slip priced as PARLAY_BUY would price it, and a ticket'],
                  ]}
                />
                <P muted>
                  <C>/v1/quote</C> takes <C>action</C> = buy, sell, redeem, withdraw, mkt_buy, mkt_sell, mkt_redeem,
                  mkt_refund, lp_add, lp_withdraw, mkt_create, turbo_bet, turbo_claim, parlay_buy, parlay_claim,
                  evidence_commit or evidence_claim. The <C>/v1/admin/*</C> routes (relayer pause, lookup tables,
                  listing) need the operator&apos;s bearer token.
                </P>
                <CodeBlock title="GET /v1/quote?action=buy&market=aNn5LN8ttmxAymucEnAGMDrMDSHxACivXKJ5B25X71C&amount=5000000&side=1">{`{"action":"buy","market":"aNn5LN8ttmxAymucEnAGMDrMDSHxACivXKJ5B25X71C","side":1,"amount":"5000000",
 "expected_output":"8541754","min_output":"8456336","slippage_bps":100,
 "relayer_fee":"49928","pmamm_fee":"99001","network_rent_lamports":"700400","network_fee_lamports":"29000",
 "network_cost_usdc":"41606","relayer_margin_usdc":"8322","sol_usd":57.04131187,"creates_token_account":false,
 "price_before":0.5659816211809274,"price_after":0.5698663892673506,"avg_price":0.5795146992058071,
 "fee_recipient":"CpNd5VxBvNnvbmF4wGQiZgN2uyc9m2TNCiLPM6jLgw85","valid_until_suggested":1796466589,
 "max_fee":"1000000","listed":true,"buy_cap":"87684233"}`}</CodeBlock>
                <P muted>
                  The relayer fee is the action&apos;s network cost, priced at Pyth&apos;s SOL/USD (<C>sol_usd</C>) and
                  multiplied by 1.2: the rent of the two nullifier accounts at the cluster&apos;s rate (700,400 lamports
                  on devnet) plus the transaction fees (29,000 lamports for a pm-AMM buy), at least 0.01 and at most 1
                  mUSDC. That quote was taken on 5 December 2026 at 10:19 UTC, at SOL $57.04; at $150 the same buy
                  would pay 0.131292 mUSDC.
                </P>
                <CodeBlock title="GET /v1/venue/quote?market=4009151831334233383&action=buy&outcome=1&amount=1000000">{`{"market":"33nMFd8KFgsA8vHpzf2twmhyDC1s4Bk4NGx7MfogoXhd","action":"buy","outcome":1,"amount_in":"1000000",
 "out":"2037343","gross":null,"min_output":"2016969","slippage_bps":100,
 "fees":{"protocol":"5000","creator":"5000","lp":"0"},
 "prices_before":[0.4568,0.2715,0.2715],"prices_after":[0.5154,0.2422,0.2422],"avg_price":0.490835}`}</CodeBlock>
                <CodeBlock title="GET /v1/health (excerpt)">{`{"status":"ok","version":"0.1.0","cluster":"devnet",
 "indexer":{"enabled":true,"lag_slots":0,"leaves":54},
 "relayer":{"enabled":true,"paused":false,"fee_payer":"WryP7sK5uBoqWAg5kWW9onr34xydpoSC2JCehbdqaBd","low_balance":false},
 "screening":{"signer":"FjtjukKPmJeRwwtmiH7qJx7eoz8G4PD6RGT8gst83Ke6","provider":"denylist"},
 "tree":{"active":0,"next_index":54,"capacity":1048576,"fill":0.000051,"alarm":false}}`}</CodeBlock>
              </>
            ) : (
              <>
                <Table
                  head={['Route', 'Parameters', 'Returns']}
                  rows={[
                    ['GET /v1/health', '—', 'RPC, database, indexer, relayer, screening and tree status'],
                    ['GET /v1/config', '—', 'program ids, PDAs, fee bounds, caps, lookup tables, the venue’s accounts, fees, limits and resolution rules'],
                    ['GET /v1/venue/markets', 'status, phase = trading | closed | voting | dispute_window | disputed | committee | resolved | cancelled, category (1–8), listed, q, include_hidden, limit (≤ 200), offset', 'markets with metadata, prices, reserves, volume, phase and resolution state; hidden test markets only with include_hidden=true'],
                    ['GET /v1/venue/markets/:id', 'id = decimal market id or address', 'one market: the list fields, its limits and fees, and the last 20 trades'],
                    ['GET /v1/venue/markets/:id/trades', 'limit (≤ 200), before', 'trades and liquidity changes, newest first; no wallet'],
                    ['GET /v1/venue/markets/:id/history', 'limit (≤ 2,000), from_slot', 'outcome prices after each trade or liquidity change'],
                    ['GET /v1/venue/markets/:id/votes', '—', 'the resolution stage, the bonds required now, the votes, the dispute, the committee and the bond claims'],
                    ['GET /v1/venue/votes', 'voter, limit', 'a wallet’s votes, disputes and committee votes, with each bond’s claim state'],
                    ['GET /v1/venue/quote', 'market, action = buy | sell | redeem | refund | lp_add | lp_withdraw, amount, outcome, side (lp_withdraw: 0, or 1 for the creator’s LP), slippage_bps', 'output, min_output, fees, prices before and after'],
                    ['GET /v1/quote', 'action, amount, side, market (address), recipient, legs (parlay_buy only), slippage_bps (default 100, at most 5,000)', 'the relayer’s figures: expected output, min_output, relayer and venue fees, rent, buy cap'],
                    ['GET /v1/relayer/fees', '—', 'each action’s relayer fee now, the SOL/USD price it is priced at, and the actions refused at that price'],
                    ['POST /v1/venue/metadata', 'question, outcomeLabels, description, category, resolutionSource, imageUrl, decidesAt', 'the hash, market id and market PDA a MKT_CREATE will use'],
                    ['GET /v1/venue/metadata/:hash', '—', 'the stored metadata'],
                    ...(FEATURES.launches
                      ? [
                          ['GET /v1/venue/launches', 'status = funding | graduated | expired | cancelled, offset, limit', 'crowd launches, newest first: pledges per side, threshold, progress, opening odds, deadlines, whether it can open'],
                          ['GET /v1/venue/launches/:id', '—', 'one launch by address or market id, read live'],
                          ['POST /v1/venue/launches', 'metadata_hash, close_ts, resolution_deadline, funding_deadline, threshold', 'proposes a launch of stored metadata, signed and paid by the relayer: signature, explorer, market_id, launch'],
                        ]
                      : []),
                    ['GET /v1/evidence/:marketId', '—', 'the pot, the forecast path and every item; texts and salts from the cutoff'],
                    ['POST /v1/evidence/:marketId/content', 'note, links (≤ 2), salt, author (optional)', 'an item’s text, taken only once its hash is on chain'],
                    ['POST /v1/evidence/handles', 'name, key, sig', 'registers a handle: first come, one name per key'],
                    ['GET /v1/evidence/board', '—', 'each handle’s and each declared model’s revealed items, verdicts, settled earnings and score (cached 60 s)'],
                    ['GET /v1/evidence/receipts/:hash', '—', 'a judge receipt: verdict and numbers until the cutoff, whole after'],
                    ['GET /v1/ai/receipts/:hash', '—', 'an AI resolver vote receipt: sources read and reasoning, never redacted'],
                    ['GET /v1/venue/rounds', 'symbol, status = active | resolved | cancelled, offset, limit', 'turbo rounds, newest first, with per-side totals only'],
                    ['GET /v1/venue/rounds/:id', '—', 'one round: open and close prices, pools, betting deadline'],
                    ['GET /v1/venue/turbo/feeds', '—', 'the turbo feeds with their oracle (chainlink or pyth), the on-chain price rounds settle on, and for a Pyth feed the live Pyth Hermes price'],
                    ['GET /v1/venue/parlay', '—', 'the multi pool: balance, open exposure, limits'],
                    ['GET /v1/venue/parlay/legs', 'offset, limit', 'the markets a slip may use, with odds and caps'],
                    ['GET /v1/venue/parlay/quote', 'legs = <market_id>:<outcome>,…, stake, min_payout, slippage_bps', 'the slip priced as PARLAY_BUY would price it now, with the relayer fee'],
                    ['GET /v1/venue/parlay/tickets/:address', '—', 'a ticket, its legs and what a claim would get now'],
                    ['GET /v1/screen', 'address', 'a screening attestation (address, expires_at, signature) or 403'],
                    ['POST /v1/relay', <>nf1, nf2, market, legs, evidence_market_id, args (TransactArgs, from the SDK)</>, 'signature, status, idempotent'],
                    ['GET /v1/tree', 'from, limit (≤ 5,000), tree', 'leaves in order: commitment, memo, action, market, side, slot, signature'],
                    ['GET /v1/tree/root', 'tree', 'the latest root, next index, capacity and recent roots'],
                    ['GET /v1/nullifiers', 'from, limit', 'spent nullifiers in order'],
                    ['GET /v1/pool/activity', '—', 'the pool’s deposits of the last 24 hours and 30 days: counts, distinct depositing wallets, deposit times and counts by amount (no wallet named)'],
                    ['GET /v1/wallet/:address/balances', '—', 'a wallet’s SOL and mUSDC, read through the server’s RPC (the app never calls it: it reads the Solana RPC itself)'],
                  ]}
                />
                <P muted>
                  <C>/v1/quote</C> takes <C>action</C> = withdraw, mkt_buy, mkt_sell, mkt_redeem, mkt_refund, lp_add,
                  lp_withdraw, mkt_create, turbo_bet, turbo_claim, parlay_buy, parlay_claim, evidence_commit or
                  evidence_claim{pm ? '' : ' (sell and redeem also still quote, for pm-AMM shares already held)'}. The <C>/v1/admin/*</C> routes (relayer pause, lookup tables) need the operator&apos;s
                  bearer token.
                </P>
                <CodeBlock title="GET /v1/quote?action=mkt_buy&market=3mCrMZKy5G5L4RwDKXKaKiLeRZMhmWKBzmPyDd16YkWH&side=1&amount=5000000 (excerpt)">{`{"action":"mkt_buy","market":"3mCrMZKy5G5L4RwDKXKaKiLeRZMhmWKBzmPyDd16YkWH","side":1,"amount":"5000000",
 "expected_output":"10180450","min_output":"10078645","slippage_bps":100,
 "relayer_fee":"48818","venue_fee":"49510","network_rent_lamports":"700400","network_fee_lamports":"11000",
 "network_cost_usdc":"40682","relayer_margin_usdc":"8136","sol_usd":57.18500117,
 "price_before":0.4701,"price_after":0.4927,"avg_price":0.486342,
 "fee_recipient":"CpNd5VxBvNnvbmF4wGQiZgN2uyc9m2TNCiLPM6jLgw85","valid_until_suggested":1796466400,
 "max_fee":"1000000","buy_cap":"45011821","cu_limit":300000}`}</CodeBlock>
                <P muted>
                  The relayer fee is the action&apos;s network cost, priced at Pyth&apos;s SOL/USD (<C>sol_usd</C>) and
                  multiplied by 1.2: the rent of the two nullifier accounts at the cluster&apos;s rate (700,400 lamports
                  on devnet, plus the rent of any account the action creates) and the transaction fees (11,000
                  lamports for a venue action), at least 0.01 and at most 1 mUSDC. That quote was taken on 5 December
                  2026 at 10:16 UTC, at SOL $57.19. <C>GET /v1/relayer/fees</C> lists every action&apos;s fee at the
                  current price.
                </P>
                <CodeBlock title="GET /v1/venue/quote?market=3103259059688688541&action=buy&outcome=1&amount=1000000">{`{"market":"9fjasR5g58uDE9MW7DqKcbTkxLwvqhZGH19EybR2i7bR","action":"buy","outcome":1,"amount_in":"1000000",
 "out":"1767422","gross":null,"min_output":"1749747","slippage_bps":100,
 "fees":{"protocol":"5000","creator":"5000","lp":"0"},
 "prices_before":[0.5514,0.4485],"prices_after":[0.5687,0.4312],"avg_price":0.565795}`}</CodeBlock>
                <CodeBlock title="GET /v1/health (excerpt)">{`{"status":"ok","version":"0.1.0","cluster":"devnet",
 "indexer":{"enabled":true,"lag_slots":0,"leaves":274},
 "relayer":{"enabled":true,"paused":false,"fee_payer":"WryP7sK5uBoqWAg5kWW9onr34xydpoSC2JCehbdqaBd","low_balance":false},
 "screening":{"signer":"FjtjukKPmJeRwwtmiH7qJx7eoz8G4PD6RGT8gst83Ke6","provider":"denylist"},
 "tree":{"active":0,"next_index":274,"capacity":1048576,"fill":0.000261,"alarm":false}}`}</CodeBlock>
              </>
            )}
          </section>

          <section className="mb-16">
            <SectionHeader id="addresses" icon={MapPin} title="Devnet addresses" />
            <Table
              head={['Account', 'Address']}
              rows={[
                ['Veiled program', <A key="1" href={addressUrl(VEILED_PROGRAM)}>{VEILED_PROGRAM}</A>],
                ['Veiled ProgramData', <C key="2">EHWBKXqWwEboTuXSFovjS8W5DmeQbD6P3h1FaAWHUqTR</C>],
                ['Admin and upgrade authority', <C key="3">DcrXynXFRoyh1g5LHqPWHFGigXPTh2LuHYAm8ehXX29R</C>],
                ['Guardian', <C key="4">HdpqoXu6VoV9V4uBCgyMJdY36BGF7VaB59kNWt4Jom2M</C>],
                ['Screening signer', <C key="5">FjtjukKPmJeRwwtmiH7qJx7eoz8G4PD6RGT8gst83Ke6</C>],
                ['Relayer fee payer', <C key="6">WryP7sK5uBoqWAg5kWW9onr34xydpoSC2JCehbdqaBd</C>],
                ['Config', <C key="7">2pwebnmi3JPNqNMwuwCe9g5LGx7P2Cb8622eWc7y5bCm</C>],
                ['Authority PDA (the pool)', <C key="8">Fb5wScKZAejJq25W6miCmfwg1cfhgnRyrtBYiw5s97bW</C>],
                ['Pool USDC', <C key="9">6SxNVxKNixcw3Lnz5RyT7jLkgwaTXs7Vx8p2WxKzcutU</C>],
                ['Treasury USDC', <C key="10">CpNd5VxBvNnvbmF4wGQiZgN2uyc9m2TNCiLPM6jLgw85</C>],
                ['Tree 0', <C key="11">FfgSh7EobtPYyAGY4tCvdry4cjwWMQut6E9hvdgoRb1c</C>],
                ['Global lookup table', <C key="12">3YgJQeVc3muzmV2uSAo7ZBdKxASuEkQxNkGo2Z1qxkVW</C>],
                ['mUSDC mint', <A key="13" href={addressUrl(MUSDC)}>{MUSDC}</A>],
                ...(pm
                  ? [
                      ['pm-AMM program', <A key="14" href={addressUrl(PMAMM_PROGRAM)}>{PMAMM_PROGRAM}</A>],
                      ['pm-AMM DAO mUSDC', <C key="15">8b3zL2mXyVC33xuobCRcDhSGxzFHm61HJvZWDEyYm7Dp</C>],
                    ]
                  : []),
                ['Venue program (veiled_venue)', <A key="16" href={addressUrl(VENUE_PROGRAM)}>{VENUE_PROGRAM}</A>],
                ['Venue ProgramData', <C key="17">7a8qLumXMCZCfaDmWRbDF2XDu9vEg9wTDVnr6XqY7dWM</C>],
                ['VenueConfig', <C key="18">fS5RpBUikiyLWo1ZCQ252aFmN3ix1bU4zJyVYNiejgB</C>],
                ['Venue vault', <C key="19">C5NwwBJ5CBtwayrKvRvYcwjmZp97VW2wEjWCURHuyNmz</C>],
                ['Venue committee (3 operator-held keys, quorum 2)', <C key="20">BCNiToqHjkSTsf3JxzPQcav7dbny7LczLNaVyyDW7u5m</C>],
                ['Turbo feed SOL', <C key="21">DtTYpS6W36s41TR2icN1wbAiVM3grT7WFtJrGV3ZQCAA</C>],
                ['Turbo feed BTC', <C key="22">HWnPwGYmWRexw4w51EpmVKDaq7DkLHXbDw53YetJU6Vk</C>],
                ['Turbo keeper', <C key="23">DVss8NtavX2i5JPUYmjZqpHdvrHyGLE728vFBM6jQo3r</C>],
                ...(pm
                  ? []
                  : [
                      ['Multi pool', <A key="24" href={addressUrl(PARLAY_POOL)}>{PARLAY_POOL}</A>],
                      ['AI judge and AI resolver (one key)', <A key="25" href={addressUrl(AI_JUDGE)}>{AI_JUDGE}</A>],
                      ['Team voters (3 operator-held keys)', <span key="26">{TEAM_VOTERS.map((k, i) => <span key={k}>{i ? ', ' : ''}<A href={addressUrl(k)}>{k}</A></span>)}</span>],
                    ]),
              ]}
            />
            <P muted>
              Source: <C>docs/solana/DEVNET.md</C>, and <C>GET /v1/config</C> for the live values. Both programs&apos;
              upgrade authority is the admin.
            </P>
          </section>

          {/* ══════════════ RECIPES ══════════════ */}
          <GroupHeading title="Recipes">
            Small scripts that read live devnet data through the services API. They only send GET requests and need no
            wallet or key.
          </GroupHeading>

          <section className="mb-16">
            <SectionHeader id="recipe-read-markets" icon={Terminal} title="Read markets and prices" />
            <P muted>
              Building an agent? The <Link to="/agents" className="text-brand-400 hover:text-brand-300">For agents</Link> page
              has a one-command starter for the venue's markets and evidence pots, the skill file to hand the agent
              (<C>/skill.md</C>), the <C>veiled-agent</C> commands from the npm package, and the limits it will meet.
            </P>
            {pm ? (
              <>
                <P muted>
                  Every pm-AMM market the index knows, filtered to the live ones Veiled has registered. A listed market is
                  open for private buys.
                </P>
                <CodeBlock title="read-markets.mjs">{READ_MARKETS}</CodeBlock>
                <CodeBlock title="output (devnet, 3 Dec 2026)">{`9 live registered markets
2zeVJPBK…  YES 77.6%  21 h left  listed  Crowd Vault: SOL Holds Above $69.00 (48h Perp Liq Shield)
DKnQ1azW…  YES 32.1%  28 h left  listed  SOL > $73 on Dec 3 20:00 UTC
8e1grmPx…  YES 50.9%  40 h left  listed  SOL>=87.50 by 2026-12-04 08:00Z
Fzkx1tzT…  YES 51.1%  138 h left  listed  Will SOL be >= $72 on Coinbase at 10:00 UTC, 8 Dec 2026?
aNn5LN8t…  YES 45.4%  437 h left  listed  Sutli demo: SOL above $74 at 12-20 21:00 UTC?`}</CodeBlock>
              </>
            ) : (
              <>
                <P muted>
                  Every market open for trading, newest first, with each outcome&apos;s price, then one market by its
                  id. A market&apos;s question, rules and source are stored by the API that took them; the chain keeps
                  their hash, and the market page checks one against the other.
                </P>
                <CodeBlock title="read-markets.mjs">{VENUE_MARKETS}</CodeBlock>
                <CodeBlock title="output (devnet, 3 Dec 2026)">{`12 markets open for trading
8877569551314935789  146 h left  Yes 60.0%, No 40.0%  Will the upper limit of the Fed funds target range (FRED DFEDTARU) be 4.00% for 10 December 2026?
5556459122724637314  142 h left  Yes 80.0%, No 20.0%  Will the Bank of Canada's overnight rate target be 2.50% for 10 December 2026, after its 9 December decision?
8937046106035693382  79 h left  Yes 56.0%, No 44.0%  Will SOL-USD close at or above $65.00 on Coinbase on Sunday 6 December 2026 (UTC)?
5701732483348338111  86 h left  Yes 43.8%, No 56.2%  Will the Rhine at Kaub read below 85 cm at 12:00 UTC on 7 December 2026?
6496814324861347077  68 h left  Yes 58.0%, No 42.0%  Will George Russell finish third in the 2026 Formula 1 Drivers' Championship?

source   https://fred.stlouisfed.org/graph/fredgraph.csv?id=DFEDTARU&cosd=2026-11-01
phase    trading until 2026-12-09T18:00:00.000Z
trades   1, volume 5.66424 mUSDC; one private buy at most 10.203506 mUSDC`}</CodeBlock>
              </>
            )}
          </section>

          <section className="mb-16">
            <SectionHeader id="recipe-pool-state" icon={Database} title="Read the note pool" />
            <P muted>
              What anyone can see of the pool: its configuration, the tree and the leaves. A deposit inserts its note
              and a zero leaf, because leaves go in pairs; the memos are opaque without the owner&apos;s key.
            </P>
            <CodeBlock title="pool-state.mjs">{POOL_STATE}</CodeBlock>
            {pm ? (
              <CodeBlock title="output (devnet, 5 Dec 2026, 10:19 UTC)">{`program DUq696n6cmdxBbsggBAz83792mAwGZ3RAdEY7bj9Ss4i on devnet
pool holds 412.131861 mUSDC; cap 100000
relayer fee 0.01 to 1 mUSDC, paid to CpNd5VxBvNnvbmF4wGQiZgN2uyc9m2TNCiLPM6jLgw85
tree 0 leaves 412 of 1048576 root 142208bf96876dcb…
leaf 0 0a6605fee9c4766b… memo 79 bytes
leaf 1 0000000000000000… memo 0 bytes
leaf 2 25356dbe7b42cf2b… memo 79 bytes`}</CodeBlock>
            ) : (
              <CodeBlock title="output (devnet, 5 Dec 2026, 10:19 UTC)">{`program DUq696n6cmdxBbsggBAz83792mAwGZ3RAdEY7bj9Ss4i on devnet
pool holds 412.131861 mUSDC; cap 100000
relayer fee 0.01 to 1 mUSDC, paid to CpNd5VxBvNnvbmF4wGQiZgN2uyc9m2TNCiLPM6jLgw85
tree 0 leaves 412 of 1048576 root 142208bf96876dcb…
leaf 0 0a6605fee9c4766b… memo 79 bytes
leaf 1 0000000000000000… memo 0 bytes
leaf 2 25356dbe7b42cf2b… memo 79 bytes`}</CodeBlock>
            )}
          </section>

          <section className="mb-16">
            <SectionHeader id="recipe-quote" icon={FlaskConical} title="Quote a private trade" />
            {pm ? (
              <>
                <P muted>
                  The relayer&apos;s quote for a private buy: what the proof will commit to as <C>min_output</C> and{' '}
                  <C>fee</C>. Nothing is signed or sent.
                </P>
                <CodeBlock title="quote.mjs">{QUOTE}</CodeBlock>
                <CodeBlock title="output (devnet, 5 Dec 2026, 10:19 UTC)">{`shares out     8.541754 (at least 8.456336 with 100 bps slippage)
relayer fee    0.049928 mUSDC, to CpNd5VxBvNnvbmF4wGQiZgN2uyc9m2TNCiLPM6jLgw85
pm-AMM fee     0.099001 mUSDC
price YES      0.5660 → 0.5699
buy cap        87.684233 mUSDC per private buy`}</CodeBlock>
              </>
            ) : (
              <>
                <P muted>
                  The relayer&apos;s quote for a private buy (<C>action=mkt_buy</C>): what the proof will commit to as{' '}
                  <C>min_output</C> and <C>fee</C>. The relayer takes its fee from the amount first, so the venue trades
                  the rest. <C>GET /v1/venue/quote</C> gives the venue&apos;s own figures for the same trade: every
                  outcome&apos;s price and the fee split, without the relayer. Nothing is signed or sent.
                </P>
                <CodeBlock title="quote.mjs">{VENUE_QUOTE}</CodeBlock>
                <CodeBlock title="output (devnet, 5 Dec 2026, 10:16 UTC)">{`market         1363010329361028415 Will Broadcom (AVGO) close at or above $320.00 on Wednesday 9 December 2026?
shares out     10.180450 (at least 10.078645 with 100 bps slippage)
relayer fee    0.048818 mUSDC at SOL $57.19, to CpNd5VxBvNnvbmF4wGQiZgN2uyc9m2TNCiLPM6jLgw85
venue fees     0.049510 mUSDC
price Yes      0.4701 → 0.4927
buy cap        45.011821 mUSDC per private buy`}</CodeBlock>
              </>
            )}
          </section>

          {!pm && (
            <section className="mb-16">
              <SectionHeader id="recipe-evidence" icon={FileSearch} title="Read an evidence pot" />
              <P muted>
                A pot&apos;s terms, the forecast the AI judge has written on chain, and every item with its verdict.
                Before the pot&apos;s cutoff the API serves each item&apos;s hash, verdict and numbers; the text and the
                full receipts follow at the cutoff. To send evidence and claim, see{' '}
                <Link to="/agents" className="text-brand-400 hover:text-brand-300">For agents</Link>.
              </P>
              <CodeBlock title="evidence.mjs">{EVIDENCE_POT}</CodeBlock>
              <CodeBlock title="output (devnet, 3 Dec 2026)">{`stake 5 mUSDC, subsidy 50 mUSDC, judge 2W4b5Vx3xyaBPsTTsiUBn12aUWxke2zqvcc2krvFi7VQ
forecast 27% / 73% after 8 updates on chain; 4 of 4 items judged
#0 new information  50% / 50% → 66% / 34%   Coinbase SOL-USD last traded at $67.41 at 06:12 …
#1 duplicate        73% / 27% → 73% / 27%   SOL is trading at about $67.4 on Coinbase this m…
#2 new information  70% / 30% → 91% / 9%   Coinbase SOL-USD rose to $68.27 at 06:32 UTC on …
#3 new information  90% / 10% → 27% / 73%   Coinbase SOL-USD fell to $66.62 at 07:18 UTC on …`}</CodeBlock>
            </section>
          )}

          <section className="mb-16">
            <SectionHeader id="recipe-run-locally" icon={Server} title="Run it locally" />
            {pm ? (
              <P muted>
                The services API and the app against devnet. With only <C>RPC_URL</C> set, the API runs the market
                index, Radar and the indexer; the relayer is off unless you give it a fee-payer key, so this setup reads
                and quotes but does not relay.
              </P>
            ) : (
              <P muted>
                The services API and the app against devnet. With only <C>RPC_URL</C> set, the API reads the
                venue&apos;s markets, venue quotes and evidence pots from the chain. The relayer and the indexer stay off
                until you turn them on (<C>RELAYER_ENABLED</C> with a fee-payer key, <C>INDEXER_ENABLED</C>), so this
                setup reads but does not relay. A market&apos;s question and rules live in the API that took them, so a
                fresh local API lists the markets without their text.
              </P>
            )}
            <CodeBlock title="terminal">{`# 0. The SDK's dependencies: the app and the API import packages/sdk from source
(cd packages/sdk && npm ci)

# 1. Services API (Node ≥ 22.12), read-only against devnet
cd services/api
npm ci && npm run build
PORT=18790 RPC_URL=https://api.devnet.solana.com npm start
curl -s localhost:18790/v1/health

# 2. The app on http://localhost:3100 (Vite proxies /v1 to 127.0.0.1:18790)
cd app
npm install
npm run dev          # copies the circuit build (circuits/build) into public/zk first

# Any page with ?source=mock runs on the built-in demo data instead of the API.`}</CodeBlock>
            {pm ? (
              <P muted>
                The devnet deployment itself is run with <C>scripts/devnet/</C> (<C>run.mjs bootstrap</C>,{' '}
                <C>smoke</C>, <C>venue-init</C>, <C>venue-smoke</C>, <C>resolve</C>, and <C>run-service.sh</C>), which
                need the operator&apos;s keys. A full private round trip on a local validator, with the real pm-AMM
                binary, runs with <C>scripts/e2e/run.sh</C>.
              </P>
            ) : (
              <P muted>
                The devnet deployment is set up with <C>scripts/devnet/</C> (<C>run.mjs bootstrap</C>,{' '}
                <C>venue-init</C>, <C>venue-smoke</C>, <C>venue-demo-markets</C>, <C>venue-resolution</C>,{' '}
                <C>evidence-pots</C>), which need the operator&apos;s keys. It runs as four Railway services that{' '}
                <C>deploy/railway/stage.mjs</C> builds. Both programs&apos; instructions run on a local runtime in the LiteSVM suite,
                from a clean clone as CI runs it:{' '}
                <C>(cd circuits &amp;&amp; npm ci) &amp;&amp; ./solana/scripts/fetch-programs.sh &amp;&amp; ./solana/scripts/build.sh &amp;&amp; ./solana/scripts/test.sh</C>.
              </P>
            )}
          </section>

          {/* ══════════════ DEPLOYMENT ══════════════ */}
          <GroupHeading title="Deployment" />

          <section className="mb-16">
            <SectionHeader id="deployment" icon={Globe} title="Devnet deployment" />
            <Table
              head={['Config (Veiled program)', 'Devnet value']}
              rows={[
                ['cluster', '1 (devnet)'],
                ['relayer fee (min_fee, max_fee)', '0.01 to 1 mUSDC (1 is the program’s ceiling). In between, the fee is the network cost (rent at the cluster’s rate plus transaction fees) × SOL/USD from Pyth × 1.2'],
                ['deposit (min, max)', '1 to 1,000 mUSDC'],
                ['wallet_cap_24h', '5,000 mUSDC'],
                ['tvl_cap', '100,000 mUSDC'],
                ...(pm ? [['max_buy_bps', '1,000 (10% of a market’s liquidity per private buy)']] : []),
                ['valid_until', 'at most 3,600 s ahead'],
                ['config timelock', '600 s (72 h on mainnet)'],
                ['screening', 'a local deny list (the Range risk API when a key is configured)'],
              ]}
            />
            <Table
              head={['Feature', 'On chain', 'In the app']}
              rows={
                pm
                  ? [
                      ['Private pm-AMM trading, deposit, withdraw', 'deployed', 'yes'],
                      ['Veiled’s own markets (veiled_venue)', 'deployed', FEATURES.venueMarkets ? 'yes' : 'not yet'],
                      ['Private market creation', 'deployed', FEATURES.create ? 'yes' : 'not yet'],
                      ['Liquidity from the private balance', 'deployed', FEATURES.liquidity ? 'yes' : 'not yet'],
                      ['Bonded resolution, disputes', 'deployed', FEATURES.resolution ? 'yes' : 'not yet'],
                      ['Committee', 'deployed: 3 operator-held keys, quorum 2', FEATURES.governance ? 'yes' : 'no: its desk is not in this build; escalation and votes go through scripts/devnet/venue-resolution.mts'],
                      ['Turbo rounds', 'deployed: SOL, BTC, ETH and LINK feeds on Chainlink, run by a keeper', FEATURES.turbo ? 'yes' : 'not yet'],
                      ['Multis', 'deployed: a house pool of about 300 mUSDC from the admin', FEATURES.parlays ? 'yes' : 'not yet'],
                    ]
                  : [
                      ['Note pool: deposit, withdraw', 'deployed', 'yes'],
                      ['Veiled’s markets (veiled_venue): private trading', 'deployed', FEATURES.venueMarkets ? 'yes' : 'not yet'],
                      ['Private market creation', 'deployed', FEATURES.create ? 'yes' : 'not yet'],
                      ['AI drafting, review and opening forecast', 'off chain: services/resolver', FEATURES.aiResolver ? 'yes' : 'not yet'],
                      ['Liquidity from the private balance', 'deployed', FEATURES.liquidity ? 'yes' : 'not yet'],
                      ['Bonded resolution, disputes', 'deployed', FEATURES.resolution ? 'yes' : 'not yet'],
                      ['Committee', 'deployed: 3 operator-held keys, quorum 2', FEATURES.governance ? 'yes' : 'no: its desk is not in this release; escalation and votes go through scripts/devnet/venue-resolution.mts'],
                      ['Evidence pots and the AI judge', 'deployed: the judge runs in the keeper', FEATURES.evidence ? 'yes' : 'not yet'],
                      ['The AI resolver’s bonded vote', 'deployed: the keeper votes with the AI key', FEATURES.evidence ? 'yes' : 'not yet'],
                      ['Turbo rounds', 'deployed: SOL, BTC, ETH and LINK feeds on Chainlink, run by a keeper', FEATURES.turbo ? 'yes' : 'not yet'],
                      ['Multis', 'deployed: a house pool of about 300 mUSDC from the admin', FEATURES.parlays ? 'yes' : 'not yet'],
                    ]
              }
            />
            {pm ? (
              <P muted>
                On devnet a private BUY took 679,988 compute units, a SELL 633,091, a WITHDRAW 200,864 and a deposit 47,399;
                each relayed transaction is a v0 transaction with one lookup table, signed only by the relayer. The
                venue smoke test (private MKT_CREATE, MKT_BUY, MKT_SELL, LP_ADD) passed with 960-byte transactions of 223k
                to 247k compute units.
              </P>
            ) : (
              <P muted>
                On devnet a WITHDRAW took 200,864 compute units, a deposit 47,399 and a 2-leg PARLAY_BUY 228,957; each
                relayed transaction is a v0 transaction with lookup tables, signed only by the relayer. The venue smoke
                test (private MKT_CREATE, MKT_BUY, MKT_SELL, LP_ADD) passed with 960-byte transactions of 223k to 247k
                compute units.
              </P>
            )}
            <P muted>
              The app is built with <C>npm run build</C> in <C>app/</C> and served with the API on one origin by{' '}
              <C>scripts/deploy/serve-web.mjs</C> at <A href={SITE}>veiledmarkets.xyz</A>. The web server, the API, the AI
              resolver and the keeper run as four Railway services (<C>deploy/railway</C>); only the web server is public.
            </P>
          </section>

          <section className="mb-16">
            <SectionHeader id="limits" icon={AlertTriangle} title="Limits and what is missing" />
            <H3>Not in the app, or not built yet</H3>
            {pm ? (
              <P muted>
                Veiled&apos;s own markets, private creation, liquidity, bonded resolution, the committee, Turbo,
                multis, evidence pots and the AI resolver&apos;s votes are deployed on devnet, and turbo bets and
                multis are relayed like trades; the app switches them on one at a time, and the table above shows
                which are on. Governance proposals are not on Solana.
              </P>
            ) : (
              <P muted>
                Every feature in the table above is on devnet and switched on in the app one at a time; the table shows
                which are on.
                {FEATURES.governance
                  ? ''
                  : ' The committee runs on devnet, but its desk is not in this release: escalation and committee votes go through scripts/devnet/venue-resolution.mts.'}{' '}
                Governance proposals are not on Solana. Not built: NEAR&apos;s gasless deposits and
                cross-chain USDC, an exit to Privacy Rings, and perps.
              </P>
            )}
            <H3>Known limits</H3>
            {pm ? (
              <Bullets>
                <li><B>Unaudited.</B> The programs, the circuit and the relayer have had internal review and tests only. An external audit is a condition for mainnet.</li>
                <li><B>Devnet only.</B> No real money. A new ceremony, an external audit and a legal review come before mainnet. Today only the relayer&apos;s refusal to run on mainnet, and the operator, hold it back.</li>
                <li><B>Trusted setup.</B> The proving key comes from a ceremony whose three contributions came from one party. See <A href="#circuit">Circuit</A>.</li>
                <li><B>Resolution trust.</B> Veiled&apos;s admin, a single key on devnet, resolves curated markets. On Veiled&apos;s own markets the committee is three keys the operator holds (quorum 2). See <A href="#resolution">Resolution</A>.</li>
                <li><B>Central roles.</B> The admin lists and delists markets, changes caps at once and fees or the screening key after the timelock, pauses deposits and venue trading, and upgrades both programs. It cannot freeze withdrawals, take more than the capped fee, send fees anywhere but the Treasury, or spend notes.</li>
                <li><B>One relayer.</B> If it is down, private actions wait. It pays the fees and cannot alter a trade.</li>
                <li><B>Small anonymity set.</B> With few users, a position is hidden among few. The pool hides who trades, not when or how much. See <A href="#privacy">Privacy model</A>.</li>
                <li><B>Screened exits.</B> The screening service can refuse a wallet&apos;s attestation, and with it that wallet&apos;s withdrawal.</li>
                <li><B>Pooled settlement.</B> The pool claims a resolved market&apos;s winnings for every private holder at once; if that claim fails, no private winner of that market can redeem until it succeeds. A market that is never resolved locks its shares.</li>
                <li><B>Your note key.</B> It is derived from your wallet&apos;s signature. If you lose the wallet, you lose the notes.</li>
              </Bullets>
            ) : (
              <Bullets>
                <li><B>Unaudited.</B> The programs, the circuit and the relayer have had internal review and tests only. An external audit is a condition for mainnet.</li>
                <li><B>Devnet only.</B> No real money. A new ceremony, an external audit and a legal review come before mainnet. Today only the relayer&apos;s refusal to run on mainnet, and the operator, hold it back.</li>
                <li><B>Trusted setup.</B> The proving key comes from a ceremony whose three contributions came from one party. See <A href="#circuit">Circuit</A>.</li>
                <li><B>Resolution trust.</B> The committee is three keys the operator holds (quorum 2), so the operator can decide a disputed market. The AI resolver and the three team voters are keys the operator holds too: when no one else votes, an undisputed market is decided by those keys, and a disputed one by the committee. See <A href="#resolution">Resolution</A>.</li>
                <li><B>The AI judge.</B> One key the operator runs, trusted for its forecasts only; its model call is not verified on chain. Every forecast is on chain before the outcome is known, with a receipt that is public from the cutoff. See <A href="#evidence">Evidence pots</A>.</li>
                <li><B>Central roles.</B> The admin changes caps at once and fees or the screening key after the timelock, pauses deposits and venue trading, opens evidence pots, funds the multi pool and approves its legs, and upgrades both programs. Some venue settings take effect at once, without the timelock: the creation fee (<C>set_creation_fee</C>, at most 100 mUSDC) and the multi pool&apos;s settings and risk limits (<C>set_parlay_config</C>, <C>set_parlay_risk</C>). It cannot freeze withdrawals, take more than the capped fee, send fees anywhere but the Treasury, or spend notes.</li>
                <li><B>One relayer.</B> If it is down, private actions wait. It pays the fees and cannot alter a trade.</li>
                <li><B>Small anonymity set.</B> With few users, a position is hidden among few. The pool hides who trades, not when or how much. See <A href="#privacy">Privacy model</A>.</li>
                <li><B>Screened exits.</B> The screening service can refuse a wallet&apos;s attestation, and with it that wallet&apos;s withdrawal.</li>
                <li><B>The multi house.</B> The multi pool takes the other side of every ticket. Leg caps bound one ticket, and on devnet the open tickets on one market can pay at most 100% of its depth together (<C>leg_exposure_cap_bps</C> 10,000; tickets bought before the 5 December 2026 upgrade are not counted). A run of winning tickets across markets can still drain the pool down to what the 110% rule allows.</li>
                <li><B>Your note key.</B> It is derived from your wallet&apos;s signature. If you lose the wallet, you lose the notes.</li>
              </Bullets>
            )}

            <div className="mt-8 p-4 rounded-xl bg-brand-500/[0.04] border border-brand-500/[0.1] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <div className="text-sm font-semibold text-white mb-1">Try it on devnet</div>
                <div className="text-xs text-surface-400">Connect a Solana devnet wallet, unlock your private balance and place a trade.</div>
              </div>
              <Link
                to="/dashboard"
                className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-brand-500 text-on-accent text-xs font-semibold hover:bg-brand-400 transition-colors whitespace-nowrap"
              >
                Open the app <ChevronRight className="w-3.5 h-3.5" />
              </Link>
            </div>
          </section>
        </main>
      </div>

      <Footer />
    </div>
  )
}
