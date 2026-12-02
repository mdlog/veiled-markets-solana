import { ArrowRight } from 'lucide-react'
import { Link } from 'react-router-dom'
import { Address } from '@/components/Address'
import { EyeGlyph, VeilGlyph } from '@/components/glyphs'
import { PricePair } from '@/components/market-bits'
import { Button, RecordPanel, Seam, SetupBadge, VisibilityTag } from '@/components/primitives'
import { HoldersSkeleton, HoldersTable } from '@/components/radar'
import { config, CONSTANTS } from '@/config'
import { useMarkets, useRadarMarket } from '@/data/hooks'
import { usePrivateConfig } from '@/private/mode'
import { formatUsdc } from '@/lib/format'

function RadarTeaser() {
  const { data: markets } = useMarkets()
  const market =
    (config.heroMarket ? markets?.find((m) => m.address === config.heroMarket) : undefined) ??
    markets?.find((m) => m.curated && !m.resolved && m.endTs > Date.now() / 1000) ??
    markets?.[0]
  const radar = useRadarMarket(market?.address)
  return (
    <RecordPanel
      title={market ? <span className="line-clamp-1">{market.name}</span> : 'Live holders'}
      className="enter"
      actions={market && <PricePair price={market.price} className="hidden text-caption lg:inline-flex" />}
    >
      {!market || radar.isLoading ? (
        <HoldersSkeleton rows={5} />
      ) : radar.data ? (
        <HoldersTable data={radar.data} market={market} limit={5} compact caption={`Top holders of ${market.name}`} />
      ) : (
        <p className="text-body-sm text-muted">Holders could not be read right now.</p>
      )}
      <div className="mt-4 flex items-center justify-between gap-3">
        <p className="text-caption text-muted">Read from chain. Every wallet in daylight, except one.</p>
        {market && (
          <Link to={`/radar?market=${market.address}`} className="inline-flex items-center gap-1 text-body-sm text-day hover:underline">
            Open Radar <ArrowRight aria-hidden className="h-3.5 w-3.5" />
          </Link>
        )}
      </div>
    </RecordPanel>
  )
}

const STEPS = [
  { n: '01', title: 'Deposit USDC', ink: 'public' as const, body: 'From your wallet into the pool, in daylight: the chain sees your wallet and the amount. Screened and capped.' },
  { n: '02', title: 'Unlock', ink: 'private' as const, body: 'Sign one message. Your private keys are derived in the browser tab and never leave it.' },
  { n: '03', title: 'Trade privately', ink: 'private' as const, body: 'Your browser proves you own the funds. A relayer submits; the pool trades on pm-AMM. Your wallet signs nothing.' },
  { n: '04', title: 'Withdraw home', ink: 'public' as const, body: 'Money goes back only to the wallet it came from. Nobody can see which trades it came from.' },
]

export default function Landing() {
  const cfg = usePrivateConfig()
  return (
    <>
      <section className="relative overflow-hidden">
        <div className="hero-light" aria-hidden />
        <div className="relative mx-auto grid max-w-page grid-cols-1 items-center gap-12 px-5 pb-16 pt-14 sm:px-8 lg:grid-cols-[minmax(0,1.05fr)_minmax(0,1fr)] lg:pt-24">
          <div>
            <p className="mb-5 font-mono text-tag uppercase text-muted">Private trading for Solana prediction markets</p>
            <h1 className="font-serif text-display-xl text-ivory">
              Trade the market.
              <br />
              <em className="text-lamp">Keep your hand.</em>
            </h1>
            <p className="mt-6 max-w-xl text-[1.125rem] leading-relaxed text-text">
              Every pm-AMM position on Solana is readable by anyone: your wallet, your side, your size. Veiled trades the
              same public markets for you through one pool, so nobody can link a position to your wallet. Money only
              returns to the wallet it came from.
            </p>
            <div className="mt-8 flex flex-wrap gap-3">
              <Button asChild variant="primary" size="lg">
                <Link to="/markets">
                  Trade privately <ArrowRight aria-hidden className="h-4 w-4" />
                </Link>
              </Button>
              <Button asChild variant="day" size="lg">
                <Link to="/radar">See what is public</Link>
              </Button>
            </div>
            <div className="mt-8 flex flex-wrap items-center gap-3 text-caption text-muted">
              <SetupBadge />
              <span>Devnet. Unaudited. Read the limits on the Trust page.</span>
            </div>
          </div>
          <RadarTeaser />
        </div>
      </section>

      <section aria-labelledby="turn" className="mx-auto max-w-page px-5 py-16 sm:px-8">
        <h2 id="turn" className="max-w-3xl font-serif text-display-md text-ivory">
          The same trade, two ways. One of them tells everyone who you are.
        </h2>
        <div className="mt-10 grid overflow-hidden rounded-panel border border-line md:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]">
          <div className="bg-day/[0.03] p-6">
            <div className="mb-4 flex items-center justify-between">
              <p className="text-heading text-ivory">Straight on pm-AMM</p>
              <VisibilityTag kind="public" />
            </div>
            <dl className="space-y-3 font-mono text-ledger">
              <div className="flex justify-between gap-4"><dt className="text-muted">Signer</dt><dd className="text-ivory">your wallet</dd></div>
              <div className="flex justify-between gap-4"><dt className="text-muted">Holder</dt><dd className="text-ivory">your wallet</dd></div>
              <div className="flex justify-between gap-4"><dt className="text-muted">Side, size, time</dt><dd className="text-ivory">public, forever</dd></div>
              <div className="flex justify-between gap-4"><dt className="text-muted">Your other bets</dt><dd className="text-ivory">one click away</dd></div>
            </dl>
          </div>
          <Seam className="hidden md:block" />
          <Seam orientation="horizontal" className="md:hidden" />
          <div className="bg-lamp/[0.04] p-6">
            <div className="mb-4 flex items-center justify-between">
              <p className="text-heading text-ivory">Through Veiled</p>
              <VisibilityTag kind="private" />
            </div>
            <dl className="space-y-3 font-mono text-ledger">
              <div className="flex justify-between gap-4"><dt className="text-muted">Signer</dt><dd className="text-ivory">the relayer</dd></div>
              <div className="flex justify-between gap-4"><dt className="text-muted">Holder</dt><dd className="text-lamp">Veiled pool</dd></div>
              <div className="flex justify-between gap-4"><dt className="text-muted">Side, size, time</dt><dd className="text-ivory">public, but whose?</dd></div>
              <div className="flex justify-between gap-4"><dt className="text-muted">Your position</dt><dd className="text-lamp">only in your browser</dd></div>
            </dl>
          </div>
        </div>
      </section>

      <section aria-labelledby="how" className="mx-auto max-w-page px-5 py-16 sm:px-8">
        <div className="mb-10 flex flex-wrap items-end justify-between gap-4">
          <h2 id="how" className="font-serif text-display-md text-ivory">How it works</h2>
          <Link to="/docs" className="text-body-sm text-day hover:underline">The full explanation</Link>
        </div>
        <ol className="grid gap-4 md:grid-cols-4">
          {STEPS.map((s) => (
            <li key={s.n} className={s.ink === 'public' ? 'frame-record p-5' : 'frame-hand p-5'}>
              <div className="mb-6 flex items-center justify-between">
                <span className="font-mono text-ledger text-muted">{s.n}</span>
                {s.ink === 'public' ? <EyeGlyph className="text-day" /> : <VeilGlyph className="text-lamp" />}
              </div>
              <h3 className="mb-2 text-heading">{s.title}</h3>
              <p className="text-body-sm text-text">{s.body}</p>
            </li>
          ))}
        </ol>
      </section>

      <section aria-labelledby="solana" className="mx-auto max-w-page px-5 py-16 sm:px-8">
        <div className="grid gap-10 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)]">
          <div>
            <h2 id="solana" className="font-serif text-display-md text-ivory">Why this works on Solana</h2>
            <p className="mt-4 text-body text-text">
              Private trades settle against the public pm-AMM liquidity that already exists, in one transaction each.
            </p>
          </div>
          <dl className="grid gap-px overflow-hidden rounded-panel border border-line bg-line sm:grid-cols-2">
            {[
              ['~113k CU', 'to verify a Groth16 proof with the alt_bn128 and Poseidon syscalls'],
              ['1 transaction', 'per private action: verify, nullify, swap on pm-AMM, insert notes'],
              ['0 SOL', 'needed in your wallet to trade: the relayer pays and takes a USDC fee'],
              ['Any market', 'every pm-AMM binary market on the cluster, not a separate venue'],
            ].map(([k, v]) => (
              <div key={k} className="bg-ink-1 p-5">
                <dt className="font-serif text-[1.75rem] leading-none text-ivory">{k}</dt>
                <dd className="mt-2 text-body-sm text-muted">{v}</dd>
              </div>
            ))}
          </dl>
        </div>
      </section>

      <section aria-labelledby="trust" className="mx-auto max-w-page px-5 py-16 sm:px-8">
        <div className="frame-record grid gap-8 p-6 sm:p-8 md:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
          <div>
            <h2 id="trust" className="font-serif text-display-md text-ivory">Private, not anonymous money</h2>
            <p className="mt-4 text-body text-text">
              Deposits and withdrawals are public and screened. Amounts are capped. Value never moves between people
              inside the pool, and you can disclose any note or your whole history to anyone you choose.
            </p>
            <Link to="/trust" className="mt-5 inline-flex items-center gap-1 text-body-sm text-day hover:underline">
              Trust &amp; Safety <ArrowRight aria-hidden className="h-3.5 w-3.5" />
            </Link>
          </div>
          <dl className="space-y-3 text-body-sm">
            <div className="flex justify-between gap-4 border-b border-line pb-3"><dt className="text-muted">Per deposit</dt><dd className="font-mono text-ivory">{cfg ? formatUsdc(cfg.maxDeposit) : '…'}</dd></div>
            <div className="flex justify-between gap-4 border-b border-line pb-3"><dt className="text-muted">Per wallet, 24 h</dt><dd className="font-mono text-ivory">{cfg ? formatUsdc(cfg.walletCap24h) : '…'}</dd></div>
            <div className="flex justify-between gap-4 border-b border-line pb-3"><dt className="text-muted">Pool cap</dt><dd className="font-mono text-ivory">{cfg ? formatUsdc(cfg.tvlCap, { compact: true }) : '…'}</dd></div>
            <div className="flex items-center justify-between gap-4"><dt className="text-muted">Program</dt><dd><Address value={CONSTANTS.veiledProgram} copy={false} /></dd></div>
          </dl>
        </div>
      </section>
    </>
  )
}
