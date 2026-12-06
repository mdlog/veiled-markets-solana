import { motion } from 'framer-motion'
import { Bot, Gavel, KeyRound, Layers, Radar, Receipt, Scale, ShieldCheck, Sparkles, Timer, type LucideIcon } from 'lucide-react'
import { useTurboPriceSource } from '@/hooks/useTurboPriceSource'
import { FEATURES } from '@/lib/solana/config'
import { Container, Rule, SectionHeading, Stagger, StaggerItem } from './shared'

interface Feature {
  icon: LucideIcon
  title: string
  text: string
  spec: string
}

/**
 * Solana: a venue feature's card shows while its FEATURES flag is on (NEAR-PORT §4.3). Until then the card in its place
 * says what the pm-AMM markets do instead, or, with pm-AMM off (FEATURES.pmamm), its `venueOnly` card or nothing.
 */
const VENUE_CARDS: Record<string, { on: boolean; card: Feature; venueOnly?: Feature }> = {
  'Turbo rounds': {
    on: FEATURES.turbo,
    card: {
      icon: Radar,
      title: 'See the veil yourself',
      text: 'Radar reads the public record anyone can pull. A private trade shows the Veiled pool as holder and the relayer as signer, never your wallet.',
      spec: 'Radar · public record',
    },
    // Radar tracks pm-AMM positions and is hidden with pm-AMM; the disclosure tools work on every note.
    venueOnly: {
      icon: Receipt,
      title: 'Disclosure, when you choose',
      text: 'Download a receipt for any private action, or export a viewing key that shows your history without letting anyone spend. Anyone can check a receipt against the chain.',
      spec: 'Receipts · viewing key',
    },
  },
  'Always-on pricing': {
    on: FEATURES.liquidity,
    card: {
      icon: Scale,
      title: 'Always-on pricing',
      text: 'pm-AMM quotes YES and NO at all times, on a curve built for outcomes that settle at a deadline. Private trades swap against it through the Veiled pool.',
      spec: 'pm-AMM · 2% swap fee',
    },
    venueOnly: {
      icon: Scale,
      title: 'Always-on pricing',
      text: 'A fixed-product market maker quotes every outcome at all times. Private trades swap against it through the Veiled pool.',
      spec: 'FPMM',
    },
  },
  'Yes or No, priced in cents': {
    on: FEATURES.venueMarkets,
    card: {
      icon: Layers,
      title: 'Vetted markets, capped buys',
      text: 'Private buys open on markets Veiled curates or has vetted, up to 10% of a market’s liquidity each. Selling or redeeming what you hold always works.',
      spec: 'Listing · 10% buy cap',
    },
  },
  'Community resolution': {
    on: FEATURES.resolution,
    card: {
      icon: Gavel,
      title: 'Resolution you can check',
      text: 'Each pm-AMM market is resolved on chain by its authority: Veiled’s admin for a curated market, the creator for an external one, which is why external markets are vetted first.',
      spec: 'Market authority · on chain',
    },
  },
}

/**
 * With pm-AMM off, Veiled's own markets are the whole product, and three cards say what sets them apart, each while its
 * flag is on: creation with AI help and locked rules, resolution with the AI's receipts, and evidence pots. Sources: the
 * README (evidence pots and the AI resolver), lib/solana/rules-lock.ts, components/create/AiReviewPanel.tsx,
 * lib/solana/settlement-report.ts.
 */
const VENUE_PITCH: Record<string, { on: boolean; card: Feature }> = {
  'Yes or No, priced in cents': {
    on: !FEATURES.pmamm && FEATURES.venueMarkets && FEATURES.create,
    card: FEATURES.aiResolver
      ? {
          icon: Sparkles,
          title: 'Markets drafted with AI',
          text: 'Describe a question in one sentence and the AI drafts its rules, source and deadlines. An AI review scores it on five counts, manipulation risk among them, and checks for duplicates before it opens.',
          spec: 'Yes/No · rules locked on chain',
        }
      : {
          icon: Layers,
          title: 'Private market creation',
          text: 'Create a Yes/No market from your private balance. Your liquidity comes back as a private LP note, and only a hash of the rules goes on chain.',
          spec: 'Yes/No · rules locked on chain',
        },
  },
  'Community resolution': {
    on: !FEATURES.pmamm && FEATURES.resolution,
    card: {
      icon: Gavel,
      title: 'Resolution with receipts',
      text: `Any wallet can vote with a bond${FEATURES.evidence ? ', and the AI resolver casts its own bonded vote with a public receipt' : ''}. Anyone can dispute, disputes go to a committee, and a cancelled market refunds traders pro rata.`,
      spec: FEATURES.venueMarkets ? 'Bonded votes · settlement report' : 'Vote · dispute · committee',
    },
  },
  'Your notes on any device': {
    on: !FEATURES.pmamm && FEATURES.evidence,
    card: {
      icon: Bot,
      title: 'Evidence pots that pay agents',
      text: 'Anyone, often an AI agent, can send a dated, sourced fact. The AI judge updates a public forecast, and the program pays each item by how far it moved that forecast toward the real outcome.',
      spec: 'Evidence pots · Brier score',
    },
  },
}

const onThisDeployment = (f: Feature): Feature | null => {
  const pitch = VENUE_PITCH[f.title]
  if (pitch?.on) return pitch.card
  const venue = VENUE_CARDS[f.title]
  if (!venue || venue.on) return f
  return FEATURES.pmamm ? venue.card : venue.venueOnly ?? null
}

export function Features() {
  const source = useTurboPriceSource()
  const features: Feature[] = [
    {
      icon: ShieldCheck,
      title: 'Private positions',
      text: 'Positions live as notes that only your browser can read. Nothing on chain ties them to your wallet.',
      spec: 'Note pool · Groth16',
    },
    {
      icon: Timer,
      title: 'Turbo rounds',
      text: 'Call a crypto price up or down over five minutes. Each round opens and settles from a Chainlink price feed read on chain, and its events record both prices.',
      spec: `5-minute rounds · ${source.short}`,
    },
    {
      icon: Scale,
      title: 'Always-on pricing',
      text: 'A fixed-product market maker quotes every outcome at all times. Add liquidity and earn the LP fee on every sell.',
      spec: 'FPMM · LP fees',
    },
    {
      icon: Layers,
      title: 'Yes or No, priced in cents',
      text: 'Every market is one yes-or-no question. Yes and No always add up to $1, so a price is the chance the market gives it. Markets trade in USDC.',
      spec: 'Yes/No · USDC',
    },
    {
      icon: Gavel,
      title: 'Community resolution',
      text: 'Resolvers vote with a bond. Anyone can dispute the result, and disputes escalate to a committee.',
      spec: 'Vote · dispute · committee',
    },
    {
      icon: KeyRound,
      title: 'Your notes on any device',
      text: 'Your note keys come from one wallet signature, so the same wallet finds your private balance again anywhere.',
      spec: 'Solana signMessage',
    },
  ]

  return (
    <section id="product" aria-labelledby="product-title" className="relative py-24 sm:py-32">
      <Rule />
      <Container>
        <SectionHeading
          id="product-title"
          index="04"
          eyebrow="Product"
          title="A complete prediction market, built around privacy."
          lead={
            FEATURES.pmamm
              ? 'Everything you expect from a prediction market, on Solana: one Veiled program in front of pm-AMM’s markets.'
              : 'Everything you expect from a prediction market, on Solana: Veiled’s own markets, traded through one private pool.'
          }
        />

        <Stagger
          as="ul"
          gap={0.08}
          className="mt-14 grid gap-px overflow-hidden rounded-2xl border border-white/[0.07] bg-white/[0.07] sm:grid-cols-2 lg:grid-cols-3"
        >
          {features.map(onThisDeployment).filter((f): f is Feature => f !== null).map((f) => (
            <li key={f.title} className="bg-vl-tile">
              <StaggerItem className="flex h-full flex-col p-7 sm:p-8">
                <motion.span
                  className="inline-flex origin-bottom-left"
                  variants={{
                    hidden: { scale: 0.6, rotate: -12, opacity: 0 },
                    show: { scale: 1, rotate: 0, opacity: 1, transition: { type: 'spring', stiffness: 240, damping: 16, delay: 0.1 } },
                  }}
                >
                  <f.icon className="h-6 w-6 text-brand-300" strokeWidth={1.6} aria-hidden />
                </motion.span>
                <h3 className="mt-6 text-[18px] font-semibold text-vl-ivory">{f.title}</h3>
                <p className="mt-2.5 text-[15px] leading-relaxed text-vl-text">{f.text}</p>
                <p className="mt-auto pt-6 font-mono text-[11px] uppercase tracking-[0.16em] text-vl-muted">{f.spec}</p>
              </StaggerItem>
            </li>
          ))}
        </Stagger>
      </Container>
    </section>
  )
}
