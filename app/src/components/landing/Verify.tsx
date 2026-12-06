import { AlertTriangle, ArrowUpRight } from 'lucide-react'
import { RELAYER_ACCOUNT, VEILED_CONTRACT } from '@/lib/solana/config'
import { accountUrl, FEATURES, PMAMM_PROGRAM } from '@/lib/solana/config'
import { Container, Reveal, Rule, SectionHeading, Stagger, StaggerItem } from './shared'
import { LINKS, ORACLE_ACCOUNT } from './data'

const ITEMS: { label: string; id: string; text: string; links: { href: string; text: string }[] }[] = [
  {
    label: 'Contract',
    id: VEILED_CONTRACT,
    text: 'The Veiled program: the note pool, the proofs it checks, and the private trades it routes to pm-AMM.',
    links: [{ href: LINKS.contract, text: 'Solana Explorer' }],
  },
  {
    label: 'Relayer',
    id: RELAYER_ACCOUNT,
    text: 'Signs private trades and pays their gas. The proof stops it from changing them.',
    links: [{ href: LINKS.relayer, text: 'Solana Explorer' }],
  },
  {
    label: 'Turbo oracle',
    id: ORACLE_ACCOUNT,
    text: 'Opens and settles every Turbo round, and logs each price it used.',
    links: [
      { href: LINKS.oracle, text: 'Solana Explorer' },
      { href: LINKS.auditLog, text: 'Audit log' },
    ],
  },
  {
    label: 'Source code',
    id: 'hevDev7/veiled-markets-near',
    text: 'Circuit, contract, relayer, oracle and app, under the MIT license.',
    links: [{ href: LINKS.github, text: 'GitHub' }],
  },
]

// Solana: the first card is a program, the relayer pays Solana fees rather than gas, and the code is the Solana
// repository. There is no Turbo oracle operator on Solana: rounds settle from Chainlink feed accounts (Pyth before 6 Dec 2026) in veiled_venue
// (veiled_venue/REPORT.md, Turbo). Until Veiled's own markets run (FEATURES.venueMarkets, NEAR-PORT §4.3), the third
// card shows the market maker every market here trades on.
/** veiled_venue on devnet (docs/solana/DEVNET.md, Addresses). */
const VENUE_PROGRAM = '8SBHdDfBtEo9BniaiM7oi5gJFdVK2W5rZxYBjnknqNos'
ITEMS[0].label = 'Program'
// pm-AMM is being sunset (FEATURES.pmamm): without it the pool routes private actions to the venue program only.
if (!FEATURES.pmamm) ITEMS[0].text = 'The Veiled program: the note pool, the proofs it checks, and the private actions it routes to Veiled’s own markets.'
ITEMS[1].text = 'Signs every private trade and pays its Solana fees and rent, for a USDC fee the program caps. The proof stops it from changing a trade.'
ITEMS.splice(
  2,
  1,
  FEATURES.venueMarkets || !FEATURES.pmamm
    ? {
        label: 'Venue program',
        id: VENUE_PROGRAM,
        text: `veiled_venue: ${FEATURES.pmamm || !FEATURES.evidence ? 'Veiled’s own markets and their resolution' : 'Veiled’s own markets, their resolution and their evidence pots'}${FEATURES.turbo ? ', and Turbo rounds settled from Chainlink price feeds on chain' : ''}. The Veiled pool trades on it by CPI.`,
        links: [{ href: accountUrl(VENUE_PROGRAM), text: 'Solana Explorer' }],
      }
    : {
        label: 'pm-AMM program',
        id: PMAMM_PROGRAM,
        text: 'The market maker every market here trades on. The Veiled pool trades on it like any other wallet.',
        links: [{ href: accountUrl(PMAMM_PROGRAM), text: 'Solana Explorer' }],
      },
)
ITEMS[3].id = 'mdlog/veiled-markets-solana'
ITEMS[3].text = 'Circuit, programs, services and app, under the MIT license.'

export function Verify() {
  return (
    <section id="verify" aria-labelledby="verify-title" className="relative py-24 sm:py-32">
      <Rule />
      <Container>
        <SectionHeading
          id="verify-title"
          index="05"
          eyebrow="Verify"
          title="Don’t take our word for it. Check the chain."
          lead={
            FEATURES.pmamm
              ? 'Everything on this page runs in the open on Solana devnet. Inspect the accounts, read the code, or check any private trade on Radar.'
              : // Radar is hidden with pm-AMM; a venue market's Settlement report links each step's transaction.
                `Everything on this page runs in the open on Solana devnet. Inspect the accounts, read the code, or open any market’s settlement report${FEATURES.evidence ? ', where each step links its transaction and the AI’s receipts' : ', where each step links its transaction'}.`
          }
        />

        <Stagger as="ul" gap={0.1} className="mt-14 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {ITEMS.map((item) => (
            <StaggerItem as="li" key={item.label}>
              <div className="flex h-full flex-col rounded-2xl border border-white/[0.08] bg-vl-panel p-6 transition-colors duration-300 hover:border-brand-400/30">
                <p className="font-mono text-[10.5px] uppercase tracking-[0.2em] text-brand-300">{item.label}</p>
                <p className="mt-3 break-all font-mono text-[13px] text-vl-ivory">{item.id}</p>
                <p className="mt-3 text-[14px] leading-relaxed text-vl-text">{item.text}</p>
                <div className="mt-auto flex flex-wrap gap-x-5 gap-y-2 pt-6">
                  {item.links.map((l) => (
                    <a
                      key={l.href}
                      href={l.href}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-[14px] font-medium text-brand-300 hover:text-brand-200"
                    >
                      {l.text}
                      <ArrowUpRight className="h-3.5 w-3.5" aria-hidden />
                      <span className="sr-only">(opens in a new tab)</span>
                    </a>
                  ))}
                </div>
              </div>
            </StaggerItem>
          ))}
        </Stagger>

        <Reveal from="scale" delay={0.1}>
          <div className="mt-5 flex gap-4 rounded-2xl border border-[#ffa502]/25 bg-[#ffa502]/[0.04] p-6">
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-vl-warn" aria-hidden />
            <div className="text-[14.5px] leading-relaxed text-vl-text">
              <p className="font-semibold text-vl-ivory">Devnet beta. Test tokens only.</p>
              <p className="mt-1">
                The program, circuit and relayer have not had an external audit. The proving key comes from a phase-2
                ceremony whose three contributions came from one party; mainnet waits on independent contributors and an audit.
              </p>
            </div>
          </div>
        </Reveal>
      </Container>
    </section>
  )
}
