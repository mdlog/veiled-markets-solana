import { Link } from 'react-router-dom'
import { ArrowRight, Plus } from 'lucide-react'
import { Container, Eyebrow, Reveal, Rule, Stagger, StaggerItem } from './shared'
import { formatPct, useProtocolFacts } from './data'
import { FEATURES } from '@/lib/solana/config'
import { formatUsdc } from '@/lib/solana/format'

export function Faq() {
  const facts = useProtocolFacts()
  // Solana: pm-AMM's swap fee on every buy and sell, and the relayer's fee for submitting a private action. With pm-AMM
  // off (FEATURES.pmamm), the fees of Veiled's own markets (devnet VenueConfig: 0.5% protocol and 0.5% creator fee on
  // every trade, 1.0% LP fee on a sell; scripts/devnet/venue-init.mts). The creator and LP fees stay in the market:
  // LP_WITHDRAW pays the LP fee to every liquidity provider and the creator fee to the creator's own LP (Creator LP).
  const fee =
    FEATURES.pmamm
      ? `A buy or a sell pays pm-AMM’s ${formatPct(facts.feePct)} swap fee, split between the pm-AMM DAO and the market’s creator.`
      : 'A buy pays 1.0%: 0.5% to the protocol and a 0.5% creator fee, paid to the market creator’s own liquidity. A sell pays 2.0%: the same 1.0% plus 1.0% to the liquidity providers.'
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
      a: `No. Veiled Markets runs on Solana devnet. You trade with mUSDC, ${FEATURES.pmamm ? 'pm-AMM’s devnet test dollar' : 'a devnet test dollar'}, and need a little devnet SOL for the deposit transaction; neither has any value. Once your private balance is unlocked, “Get test mUSDC” on Portfolio asks the devnet faucet for some.`,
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
  // pm-AMM market resolves by its authority; once they run, Turbo settles from Chainlink feeds on chain (Pyth before 6 Dec 2026), not from an oracle operator.
  // With pm-AMM off, the answer is the venue's alone: the AI resolver's and the team voters' bonded votes
  // (FEATURES.evidence), refunds on a cancelled market and the settlement report.
  items[0].a = items[0].a.replace('Which account holds', 'Which wallet holds')
  const resolves = items.find((i) => i.q === 'Who decides how a market resolves?')
  const byAuthority = FEATURES.pmamm
    ? 'Each pm-AMM market is resolved on chain by its authority: Veiled’s admin for curated markets, the creator for an external market. That is why external markets are vetted before they open for private buys. Winning shares are redeemed privately, through the pool.'
    : `A cancelled market refunds its traders pro rata and returns every bond.${FEATURES.venueMarkets ? ' Each market’s settlement report shows every step with its transaction.' : ''} Winning shares are redeemed privately, through the pool.`
  const aiVote =
    !FEATURES.pmamm && FEATURES.evidence
      ? ' On every listed market, the AI resolver casts its own bonded vote when it is at least 90% sure, with a public receipt of its reasoning and sources, and can lose its bond like anyone. On devnet, three team voter keys the operator holds add the votes a market still needs when a second reading agrees with the AI, so when no one else votes the operator’s keys decide.'
      : ''
  if (resolves) {
    resolves.a = FEATURES.resolution
      ? `Veiled’s own markets resolve by vote: voters post a USDC bond, anyone can dispute the result, and disputes go to a committee, which on devnet is three keys the operator holds.${aiVote}${FEATURES.turbo ? ' Turbo rounds settle from a Chainlink price feed read on chain, with no operator price.' : ''} ${byAuthority}`
      : FEATURES.pmamm
        ? byAuthority
        : 'Veiled’s own markets are resolved on chain. Winning shares are redeemed privately, through the pool.'
  }

  return (
    <section id="faq" aria-labelledby="faq-title" className="relative py-24 sm:py-32">
      <Rule />
      <Container className="grid gap-12 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] lg:gap-16">
        <Reveal from="left">
          <Eyebrow index="06">FAQ</Eyebrow>
          <h2
            id="faq-title"
            className="mt-4 font-display text-[clamp(2.1rem,4.4vw,3.4rem)] leading-[1.04] tracking-[-0.02em] text-vl-ivory"
          >
            Questions, answered.
          </h2>
          <p className="mt-5 max-w-sm text-[16px] leading-relaxed text-vl-muted">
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
              <summary className="flex items-center justify-between gap-6 py-5 text-left text-[17px] font-medium text-vl-ivory transition-colors hover:text-brand-200">
                {item.q}
                <Plus className="vl-faq-icon h-5 w-5 shrink-0 text-brand-300" aria-hidden />
              </summary>
              <p className="max-w-[60ch] pb-6 pr-10 text-[15.5px] leading-relaxed text-vl-text">{item.a}</p>
            </details>
            </StaggerItem>
          ))}
        </Stagger>
      </Container>
    </section>
  )
}
