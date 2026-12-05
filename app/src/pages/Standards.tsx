// Market standards: the kinds of market Veiled refuses before they exist (lib/market-standards.ts, the same list the
// resolver checks), where each layer enforces them, and what they do not cover. The full text is
// docs/solana/MARKET-STANDARDS.md.
import { Link } from 'react-router-dom'
import { ExternalLink } from 'lucide-react'
import { PAGE_CONTAINER } from '@/lib/layout'
import { DashboardHeader } from '@/components/DashboardHeader'
import { Footer } from '@/components/Footer'
import { MARKET_STANDARDS, MARKET_STANDARDS_DOC_URL } from '@/lib/market-standards'

/** Each layer that refuses a market breaking a standard, in the order a new market meets them. */
const ENFORCED: [string, string][] = [
  [
    'The create page',
    'The AI review checks the market against every standard and names each one it breaks, with the reason. A market that breaks one cannot be published from the page. Describe it to AI drafts nothing for an idea that breaks one.',
  ],
  [
    'The API',
    "Before it stores a market's question, rules, source and outcomes, the API checks them against the standards. It refuses to store the text of a market that breaks one, so that market is never listed. If the check cannot run, it stores nothing.",
  ],
  [
    'The relayer',
    'The relayer refuses to create a market whose text did not pass the check, before it signs anything.',
  ],
]

export function Standards() {
  return (
    <div className="min-h-screen bg-surface-950 flex flex-col">
      <DashboardHeader />
      <main className="flex-1 pt-20 pb-20 md:pb-0">
        <div className={`${PAGE_CONTAINER} w-full pt-8`} data-testid="page-body">
          <header className="mb-8 max-w-3xl">
            <p className="mb-3 font-mono text-xs uppercase tracking-wider text-surface-400">What Veiled will not list</p>
            <h1 className="font-display text-4xl text-white">Market standards</h1>
            <p className="mt-4 text-base text-surface-200">
              Some markets should not exist. Veiled refuses them before they exist: a market that breaks one of these standards is not created through Veiled and is never
              listed, instead of trading first and being cancelled later.
            </p>
          </header>
          <div className="space-y-8">
            <section id="list" aria-labelledby="list-h" className="scroll-mt-24">
              <h2 id="list-h" className="mb-4 text-xl text-white">The standards</h2>
              <ul className="grid gap-3 md:grid-cols-2" data-testid="standards-list">
                {MARKET_STANDARDS.map(({ id, title, rule }) => (
                  <li key={id} id={id} className="panel flex gap-4 p-4 scroll-mt-24">
                    <span className="font-mono text-xs text-brand-300">{id}</span>
                    <div>
                      <p className="text-base text-white">{title}</p>
                      <p className="mt-1 text-sm text-surface-200">{rule}</p>
                    </div>
                  </li>
                ))}
              </ul>
            </section>

            <section id="enforced" aria-labelledby="enforced-h" className="scroll-mt-24">
              <h2 id="enforced-h" className="mb-4 text-xl text-white">Where it is enforced</h2>
              <ul className="divide-y divide-white/10 rounded-xl border border-white/10">
                {ENFORCED.map(([k, v]) => (
                  <li key={k} className="grid gap-1 p-4 sm:grid-cols-[16rem_1fr]">
                    <p className="font-semibold text-white">{k}</p>
                    <p className="text-sm text-surface-200">{v}</p>
                  </li>
                ))}
              </ul>
              <p className="mt-3 max-w-3xl text-sm text-surface-400">A market whose text passed the check says so on its page, with the date of the check.</p>
            </section>

            <section id="limits" aria-labelledby="limits-h" className="scroll-mt-24">
              <h2 id="limits-h" className="mb-4 text-xl text-white">Limits</h2>
              <ul className="divide-y divide-white/10 rounded-xl border border-white/10">
                <li className="grid gap-1 p-4 sm:grid-cols-[16rem_1fr]">
                  <p className="font-semibold text-white">The program does not enforce this</p>
                  <p className="text-sm text-surface-200">
                    The checks run off chain, in the API and the relayer. The veiled_venue program does not check the standards, so anyone can still create a market on chain
                    by relaying it themselves. With no market text stored by the API, that market is not listed in the app: no list or search shows it, and a direct link to it
                    says it is not listed and not checked.
                  </p>
                </li>
                <li className="grid gap-1 p-4 sm:grid-cols-[16rem_1fr]">
                  <p className="font-semibold text-white">The AI can be wrong</p>
                  <p className="text-sm text-surface-200">
                    An AI model reads the question, rules, source and outcomes and decides. It can miss a market that breaks a standard, or refuse one that does not.
                  </p>
                </li>
                <li className="grid gap-1 p-4 sm:grid-cols-[16rem_1fr]">
                  <p className="font-semibold text-white">A market that slips through</p>
                  <p className="text-sm text-surface-200">
                    The admin hides it from the market list and cancels it before anyone casts a bonded vote, and the cancel refunds every position. This is the admin power
                    disclosed on{' '}
                    <Link to="/trust" className="text-brand-400 hover:text-brand-300">Trust &amp; Safety</Link>.
                  </p>
                </li>
              </ul>
            </section>

            <p className="text-sm text-surface-400">
              The standards and how they are checked are written down in{' '}
              <a href={MARKET_STANDARDS_DOC_URL} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-brand-400 hover:text-brand-300">
                docs/solana/MARKET-STANDARDS.md <ExternalLink aria-hidden className="h-3 w-3" />
              </a>
              .
            </p>
          </div>
        </div>
      </main>
      <Footer />
    </div>
  )
}
