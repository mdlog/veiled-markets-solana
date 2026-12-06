import { Link } from 'react-router-dom'
import { Container, Reveal, Rule, Stagger, StaggerItem } from './shared'
import { Wordmark } from './LandingNav'
import { LINKS } from './data'
import { accountUrl, FEATURES } from '@/lib/solana/config'

type FooterLink = { label: string; to?: string; href?: string }

const COLUMNS: { title: string; links: FooterLink[] }[] = [
  {
    title: 'Product',
    links: [
      { label: 'Live markets', href: '#markets' },
      ...(FEATURES.pmamm ? [{ label: 'Radar', to: '/radar' }] : []),
      { label: 'Trust & Safety', to: '/trust' },
      { label: 'Market standards', to: '/standards' },
      // Venue features: listed only while their FEATURES flag is on (NEAR-PORT §4.3).
      ...(FEATURES.turbo ? [{ label: 'Turbo', to: '/turbo' }] : []),
      ...(FEATURES.governance ? [{ label: 'Governance', to: '/governance' }] : []),
    ],
  },
  {
    title: 'Learn',
    links: [
      { label: 'How it works', to: '/how-it-works' },
      { label: 'Docs', to: '/docs' },
      { label: 'FAQ', to: '/faq' },
      { label: 'API', to: '/docs#api' },
      { label: 'For agents', to: '/agents' },
    ],
  },
  {
    title: 'Verify',
    links: [
      { label: 'Pool program', href: LINKS.contract },
      { label: 'Verify a disclosure', to: '/verify' },
      // Solana has no Turbo oracle operator or audit log: rounds settle from Chainlink feeds (Pyth before 6 Dec 2026) in veiled_venue (devnet address).
      ...(FEATURES.venueMarkets ? [{ label: 'Venue program', href: accountUrl('8SBHdDfBtEo9BniaiM7oi5gJFdVK2W5rZxYBjnknqNos') }] : []),
      { label: 'Source code', href: LINKS.github },
      { label: 'Brand kit', to: '/brand-kit' },
    ],
  },
  {
    title: 'Legal',
    links: [
      { label: 'Terms', to: '/terms' },
      { label: 'Privacy', to: '/privacy' },
      { label: 'Risk disclosure', to: '/risk-disclosure' },
      { label: 'Cookies', to: '/cookies' },
    ],
  },
]

const linkClass = 'text-[14px] text-vl-muted transition-colors hover:text-vl-ivory'

export function LandingFooter() {
  return (
    <footer className="relative pb-10 pt-16">
      <Rule />
      <Container>
        <div className="grid gap-12 lg:grid-cols-[minmax(0,4fr)_minmax(0,8fr)]">
          <Reveal from="fade">
            <Wordmark />
            <p className="mt-5 max-w-xs text-[14px] leading-relaxed text-vl-muted">
              Private prediction markets on Solana. Predict freely, bet privately.
            </p>
          </Reveal>
          <nav aria-label="Footer">
            <Stagger gap={0.08} className="grid grid-cols-2 gap-8 sm:grid-cols-4">
            {COLUMNS.map((col) => (
              <StaggerItem key={col.title}>
                <p className="font-mono text-[10.5px] uppercase tracking-[0.2em] text-vl-text">{col.title}</p>
                <ul className="mt-4 space-y-3">
                  {col.links.map((l) => (
                    <li key={l.label}>
                      {l.to ? (
                        <Link to={l.to} className={linkClass}>
                          {l.label}
                        </Link>
                      ) : l.href?.startsWith('#') ? (
                        <a href={l.href} className={linkClass}>
                          {l.label}
                        </a>
                      ) : (
                        <a href={l.href} target="_blank" rel="noreferrer" className={linkClass}>
                          {l.label}
                        </a>
                      )}
                    </li>
                  ))}
                </ul>
              </StaggerItem>
            ))}
            </Stagger>
          </nav>
        </div>

        <div className="mt-14 flex flex-col gap-3 border-t border-white/[0.06] pt-6 text-[13px] text-vl-muted sm:flex-row sm:items-center sm:justify-between">
          <p>© 2026 Veiled Markets. Built on Solana.</p>
          <p className="font-mono text-[11px] uppercase tracking-[0.16em]">Solana devnet · test tokens only · unaudited</p>
        </div>
      </Container>
    </footer>
  )
}
