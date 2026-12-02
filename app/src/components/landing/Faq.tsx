import { Link } from 'react-router-dom'
import { ArrowRight, Plus } from 'lucide-react'
import { Container, Eyebrow, Reveal, Rule, Stagger, StaggerItem } from './shared'
import { formatPct, useProtocolFacts } from './data'
import { FEATURES } from '@/lib/solana/config'
import { formatUsdc } from '@/lib/solana/format'

export function Faq() {
  const facts = useProtocolFacts()
  // Solana: pm-AMM's swap fee on every buy and sell, and the relayer's fee for submitting a private action.
  const fee =
    `A buy or a sell pays pm-AMM’s ${formatPct(facts.feePct)} swap fee, split between the pm-AMM DAO and the market’s creator.`
  const relayer =
    facts.relayerMaxFee === null
      ? 'The relayer submits each private action and pays its Solana fees and rent; it charges for them in USDC, within a cap the program enforces.'
      : `The relayer submits each private action and pays its Solana fees and rent; it charges for them in USDC, never more than ${formatUsdc(facts.relayerMaxFee)} per action.`

  const items = [
    {
      q: 'What exactly stays private?',
      a: 'Which account holds which position, your balance inside the pool, who placed each trade, and your trading history. Market prices, pool sizes, and each trade’s market, outcome and amount are public, and so are deposits and withdrawals.',
    },
    {
      q: 'Is this real money?',
      a: 'No. Veiled Markets runs on Solana devnet. You trade with mUSDC, pm-AMM’s devnet test dollar, and need a little devnet SOL for the deposit transaction; neither has any value. Once your private balance is unlocked, “Get test mUSDC” on Portfolio asks the devnet faucet for some.',
    },
    {
      q: 'Which wallet can I use?',
      a: 'Phantom, Solflare, Backpack or MetaMask. You need a Solana devnet wallet.',
    },
    {
      q: 'Who decides how a market resolves?',
      a: 'Standard markets resolve by vote: resolvers post a bond, anyone can dispute the result, and disputes escalate to a committee. Turbo rounds are settled by the oracle from live prices, and every price it used is in a public audit log.',
    },
    {
      q: 'Can I get my private balance back on another device?',
      a: 'Yes. Your note keys come from one wallet signature, so the same wallet finds your notes again on any device. The keys stay in the tab’s memory only. If your wallet declines to sign, nothing is unlocked; a wallet that signs the same message differently each time is refused rather than given random keys.',
    },
    {
      q: 'What does it cost?',
      a: `${fee} ${relayer}`,
    },
  ]
  // Solana: voting, disputes and Turbo are venue features (FEATURES.resolution, FEATURES.turbo). Until they run, a
  // pm-AMM market resolves by its authority; once they run, Turbo settles from Pyth on chain, not from an oracle operator.
  items[0].a = items[0].a.replace('Which account holds', 'Which wallet holds')
  const resolves = items.find((i) => i.q === 'Who decides how a market resolves?')
  const byAuthority =
    'Each pm-AMM market is resolved on chain by its authority: Veiled’s admin for curated markets, the creator for an external market. That is why external markets are vetted before they open for private buys. Winning shares are redeemed privately, through the pool.'
  if (resolves) {
    resolves.a = FEATURES.resolution
      ? `Veiled’s own markets resolve by vote: voters post a USDC bond, anyone can dispute the result, and disputes go to a committee, which on devnet is three keys the operator holds.${FEATURES.turbo ? ' Turbo rounds settle from a Pyth price account on chain, with no operator price.' : ''} ${byAuthority}`
      : byAuthority
  }

  return (
    <section id="faq" aria-labelledby="faq-title" className="relative py-24 sm:py-32">
      <Rule />
      <Container className="grid gap-12 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] lg:gap-16">
        <Reveal from="left">
          <Eyebrow index="06">FAQ</Eyebrow>
          <h2
            id="faq-title"
            className="mt-4 font-display text-[clamp(2.1rem,4.4vw,3.4rem)] leading-[1.04] tracking-[-0.02em] text-[#f3efe6]"
          >
            Questions, answered.
          </h2>
          <p className="mt-5 max-w-sm text-[16px] leading-relaxed text-[#8b919e]">
            The docs cover the contract, the circuit and the relayer in detail.
          </p>
          <Link to="/docs" className="mt-6 inline-flex items-center gap-1.5 text-[15px] font-medium text-brand-300 hover:text-brand-200">
            Read the docs <ArrowRight className="h-4 w-4" aria-hidden />
          </Link>
        </Reveal>

        <Stagger gap={0.07} delay={0.1} className="vl-faq divide-y divide-white/[0.07] border-y border-white/[0.07]">
          {items.map((item) => (
            <StaggerItem key={item.q}>
            <details className="group">
              <summary className="flex items-center justify-between gap-6 py-5 text-left text-[17px] font-medium text-[#f3efe6] transition-colors hover:text-brand-200">
                {item.q}
                <Plus className="vl-faq-icon h-5 w-5 shrink-0 text-brand-300" aria-hidden />
              </summary>
              <p className="max-w-[60ch] pb-6 pr-10 text-[15.5px] leading-relaxed text-[#c4c8d0]">{item.a}</p>
            </details>
            </StaggerItem>
          ))}
        </Stagger>
      </Container>
    </section>
  )
}
