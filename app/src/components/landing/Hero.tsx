import { type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { motion, useReducedMotion } from 'framer-motion'
import { Activity, ArrowRight, ArrowUpRight, Bot, Code2, ShieldCheck } from 'lucide-react'
import { cn } from '@/lib/utils'
import type { Market } from '@/lib/store'
import { btnPrimary, btnSecondary, btnLg, Container, CountUp, EASE, Stagger, StaggerItem } from './shared'
import { formatPct, LINKS, useProtocolFacts, type LaunchApp } from './data'
import { FEATURES } from '@/lib/solana/config'
import { formatUsdc } from '@/lib/solana/format'
import { VeilStream } from './VeilStream'

const PROOF_POINTS = [
  { icon: ShieldCheck, text: 'Groth16 proofs' },
  // Turbo rounds are a venue feature (FEATURES.turbo); without them the point is the market maker the trades use.
  FEATURES.turbo
    ? { icon: Activity, text: 'Chainlink-priced Turbo' }
    : { icon: Activity, text: FEATURES.pmamm ? 'pm-AMM markets' : 'FPMM markets' },
  // pm-AMM is being sunset (FEATURES.pmamm): without it the hero pitches what sets Veiled's own markets apart.
  ...(!FEATURES.pmamm && FEATURES.evidence ? [{ icon: Bot, text: 'AI judge with receipts' }] : []),
  { icon: Code2, text: 'MIT open source' },
]

/**
 * The hero's lead. With pm-AMM off, Veiled's own markets are the product, and evidence pots are its draw for agents.
 * The privacy claim is what the proof and the relayer guarantee: no transaction of a trade names the wallet. It does
 * not say nobody can find out, since timing and amounts can still point at a wallet in a small pool (Trust, Docs).
 */
const LEAD = FEATURES.pmamm
  ? 'Veiled Markets is a private way to trade prediction markets on Solana. Trades run through a zero-knowledge note pool, so prices and pools stay public, and the chain never records which wallet holds which position.'
  : `Veiled Markets runs its own prediction markets on Solana. Trades run through a zero-knowledge note pool, so prices and pools stay public, and the chain never records which wallet holds which position.${FEATURES.evidence ? ' Evidence pots pay AI agents for facts that move an AI judge’s forecast toward the outcome.' : ''}`

/**
 * Veiled's own markets' fee on a buy, in percent: the protocol fee plus the creator fee, which goes to the market's
 * pool (devnet VenueConfig, scripts/devnet/venue-init.mts and /v1/config venue.fees: 50 + 50 bps; a sell adds the
 * 100 bps LP fee).
 */
const VENUE_BUY_FEE_PCT = 1
const VENUE_SELL_FEE_PCT = 2

export function Hero({ app, markets, loading }: { app: LaunchApp; markets: Market[]; loading: boolean }) {
  const reduce = useReducedMotion()
  const rise = (delay: number, y = 22) =>
    reduce
      ? {}
      : { initial: { opacity: 0, y }, animate: { opacity: 1, y: 0 }, transition: { duration: 0.8, ease: EASE, delay } }

  return (
    <section aria-labelledby="hero-title" className="relative overflow-hidden pb-16 pt-32 sm:pb-20 sm:pt-40">
      <div aria-hidden className="vl-hero-light">
        <div className="vl-hero-glow" />
        <div className="vl-hero-beams" />
      </div>

      {/* On large screens the stream fills the right of the hero to the window's edge, behind the copy's column. */}
      <div className="relative">
      <Container className="grid items-center gap-10 lg:min-h-[620px] lg:grid-cols-12 lg:gap-10">
        <div className="relative z-10 lg:col-span-6">
          <motion.a
            {...rise(0)}
            href={LINKS.contract}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-2.5 rounded-full border border-white/[0.1] bg-white/[0.03] py-1.5 pl-3 pr-3.5 text-[13px] text-vl-text backdrop-blur-sm transition-colors hover:border-brand-400/40 hover:text-vl-ivory"
          >
            <span className="relative flex h-1.5 w-1.5">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-yes-400 opacity-60" />
              <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-yes-400" />
            </span>
            Live on Solana devnet
            <ArrowUpRight className="h-3.5 w-3.5 text-vl-muted" aria-hidden />
            <span className="sr-only">(opens the program on Solana Explorer in a new tab)</span>
          </motion.a>

          <h1
            id="hero-title"
            className="mt-8 font-display text-[clamp(3rem,7.2vw,5.6rem)] leading-[1] tracking-[-0.03em] text-vl-ivory"
          >
            <HeadlineLine delay={0.08}>Predict freely.</HeadlineLine>
            <HeadlineLine delay={0.2}>
              Bet{' '}
              <span className="relative inline-block">
                <em className="text-brand-300">privately.</em>
                {!reduce && (
                  <motion.span
                    aria-hidden
                    className="vl-veil-cover"
                    initial={{ scaleX: 1 }}
                    animate={{ scaleX: 0 }}
                    transition={{ duration: 0.95, ease: [0.65, 0, 0.35, 1], delay: 1.05 }}
                  />
                )}
              </span>
            </HeadlineLine>
          </h1>

          <motion.p {...rise(0.34)} className="mt-7 max-w-[34rem] text-[18px] leading-[1.65] text-vl-text">
            {LEAD}
          </motion.p>

          <motion.div {...rise(0.44)} className="mt-9 flex flex-col gap-3 sm:flex-row sm:items-center">
            <button type="button" onClick={app.launch} disabled={app.connecting} className={cn(btnPrimary, btnLg)}>
              {app.connecting ? 'Connecting…' : 'Launch app'}
              <ArrowRight className="h-4 w-4" aria-hidden />
            </button>
            <a href="#markets" className={cn(btnSecondary, btnLg)}>
              Explore live markets
            </a>
          </motion.div>
          {app.error && (
            <p role="alert" className="mt-3 text-sm text-no-400">
              {app.error}
            </p>
          )}

          {FEATURES.turbo ? (
          <motion.p {...rise(0.52)} className="mt-5 text-[14px] text-vl-muted">
            New here?{' '}
            <Link to="/turbo" className="font-medium text-vl-ivory underline decoration-brand-400/50 underline-offset-4 hover:decoration-brand-300">
              Try a 5-minute Turbo round
            </Link>{' '}
            without connecting a wallet.
          </motion.p>
          ) : FEATURES.pmamm ? (
          <motion.p {...rise(0.52)} className="mt-5 text-[14px] text-vl-muted">
            New here?{' '}
            <Link to="/radar" className="font-medium text-vl-ivory underline decoration-brand-400/50 underline-offset-4 hover:decoration-brand-300">
              See what Radar finds on chain
            </Link>{' '}
            without connecting a wallet.
          </motion.p>
          ) : FEATURES.evidence ? (
          // Radar tracks pm-AMM positions and is hidden with pm-AMM: the way in without a wallet is the agents' page.
          <motion.p {...rise(0.52)} className="mt-5 text-[14px] text-vl-muted">
            New here?{' '}
            <Link to="/agents" className="font-medium text-vl-ivory underline decoration-brand-400/50 underline-offset-4 hover:decoration-brand-300">
              See how agents earn from evidence pots
            </Link>{' '}
            without connecting a wallet.
          </motion.p>
          ) : (
          <motion.p {...rise(0.52)} className="mt-5 text-[14px] text-vl-muted">
            New here?{' '}
            <Link to="/how-it-works" className="font-medium text-vl-ivory underline decoration-brand-400/50 underline-offset-4 hover:decoration-brand-300">
              Read how it works
            </Link>
            .
          </motion.p>
          )}

          <motion.ul
            {...rise(0.6)}
            aria-label="Built with"
            className="mt-10 flex flex-wrap items-center gap-x-7 gap-y-3 text-[14px] text-vl-muted"
          >
            {PROOF_POINTS.map((p) => (
              <li key={p.text} className="inline-flex items-center gap-2">
                <p.icon className="h-4 w-4 text-brand-300" strokeWidth={1.7} aria-hidden />
                {p.text}
              </li>
            ))}
          </motion.ul>
        </div>

        <motion.div
          className="relative -mx-5 h-[520px] sm:-mx-8 sm:h-[580px] lg:absolute lg:-bottom-4 lg:-top-20 lg:right-0 lg:mx-0 lg:h-auto lg:w-[56vw]"
          {...(reduce ? {} : { initial: { opacity: 0 }, animate: { opacity: 1 }, transition: { duration: 1.4, ease: EASE, delay: 0.35 } })}
        >
          <VeilStream markets={markets} className="vl-stream-stage absolute inset-x-0 bottom-10 top-0 h-auto" />
          <p className="absolute bottom-0 right-5 max-w-[24rem] text-right text-[12px] leading-snug text-vl-muted sm:right-8 lg:right-10">
            {loading || markets.length === 0
              ? 'Example trades: wallets, markets and amounts are made up.'
              : 'Markets and prices are live from devnet; wallets and amounts are examples.'}
          </p>
        </motion.div>
      </Container>
      </div>

      <Container className="relative mt-20 sm:mt-24">
        <FactsStrip openMarkets={loading ? null : markets.length} />
      </Container>
    </section>
  )
}

/** One line of the headline, rising from behind its own baseline. */
function HeadlineLine({ children, delay }: { children: ReactNode; delay: number }) {
  const reduce = useReducedMotion()
  if (reduce) return <span className="block">{children}</span>
  return (
    <span className="-mb-[0.14em] block overflow-hidden pb-[0.14em]">
      <motion.span
        className="block"
        initial={{ y: '112%' }}
        animate={{ y: 0 }}
        transition={{ duration: 0.95, ease: EASE, delay }}
      >
        {children}
      </motion.span>
    </span>
  )
}

function FactsStrip({ openMarkets }: { openMarkets: number | null }) {
  const facts = useProtocolFacts()
  const items: { value: ReactNode; label: string }[] = [
    { value: openMarkets === null ? '—' : <CountUp to={openMarkets} />, label: 'Markets open now' },
    FEATURES.turbo
      ? { value: <CountUp to={5} format={(n) => `${Math.round(n)} min`} />, label: 'Turbo rounds on SOL, BTC, ETH and LINK' }
      : { value: facts.relayerMaxFee === null ? '—' : formatUsdc(facts.relayerMaxFee, { unit: false }), label: 'Most the relayer can charge per private action (USDC)' },
    {
      value: facts.notes === null ? '—' : <CountUp to={facts.notes} format={(n) => Math.round(n).toLocaleString('en-US')} />,
      label: 'Notes in the private pool',
    },
    FEATURES.pmamm
      ? {
          value: <CountUp to={facts.feePct} format={(n) => formatPct(Math.round(n * 10) / 10)} />,
          label: 'pm-AMM fee per buy or sell',
        }
      : {
          value: <CountUp to={VENUE_BUY_FEE_PCT} format={(n) => formatPct(Math.round(n * 10) / 10)} />,
          label: `Fee per buy (${formatPct(VENUE_SELL_FEE_PCT)} per sell)`,
        },
  ]

  return (
    <Stagger as="dl" gap={0.1} className="grid grid-cols-2 gap-x-6 gap-y-10 lg:grid-cols-4">
      {items.map((f) => (
        <StaggerItem key={f.label} className="flex flex-col-reverse justify-end gap-2.5 border-l border-white/[0.1] pl-5 sm:pl-6">
          <dt className="text-[13.5px] leading-snug text-vl-muted">{f.label}</dt>
          <dd className="font-display text-[34px] leading-none text-vl-ivory tabular-nums sm:text-[42px]">{f.value}</dd>
        </StaggerItem>
      ))}
    </Stagger>
  )
}
