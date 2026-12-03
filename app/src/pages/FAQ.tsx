import { Link } from 'react-router-dom'
import { ArrowLeft, ChevronDown } from 'lucide-react'
import { useState } from 'react'
import { Footer } from '../components/Footer'
import { FEATURES, PMAMM_PROGRAM, VEILED_PROGRAM } from '@/lib/solana/config'

interface FAQItem {
  question: string
  answer: string
  category: string
  /** false hides the question: a venue feature whose FEATURES flag is off (NEAR-PORT §4.3). */
  on?: boolean
}

// Every answer is true for the Solana devnet deployment. Venue answers (Veiled's own markets in veiled_venue: LP,
// bonded resolution, the committee, Turbo) are written for the day their FEATURES flag is on, and until then they are
// hidden or reduced to the pm-AMM part. Sources: docs/solana/ARCHITECTURE.md, docs/solana/DEVNET.md, the venue's
// REPORT.md and devnet parameters (scripts/devnet/venue-init.mts), NEAR-PORT.md for parlays (planned, not deployed).
const VENUE = FEATURES.venueMarkets
/** veiled_venue on devnet (docs/solana/DEVNET.md, Addresses). */
const VENUE_PROGRAM = '8SBHdDfBtEo9BniaiM7oi5gJFdVK2W5rZxYBjnknqNos'
const VENUE_FEES =
  ' On Veiled’s own markets, a buy pays 1.0% (0.5% protocol fee and 0.5% to the market’s liquidity pool) and a sell pays 2.0%: the same 1.0% plus 1.0% to the liquidity providers, which stays in the pool.'

const faqs: FAQItem[] = [
  // General
  {
    category: 'General',
    question: 'What is Veiled Markets?',
    answer: `Veiled Markets is a privacy-preserving prediction market on Solana. Your balance and your positions are private notes inside the Veiled program. Every trade carries a zero-knowledge proof and is submitted by a relayer, so no trade is linked to your wallet. You trade pm-AMM markets on Solana, where the Veiled pool trades for you${VENUE ? ', and Veiled’s own markets with 2 to 4 outcomes' : ''}${FEATURES.turbo ? ', plus short UP/DOWN Turbo rounds priced by Pyth' : ''}.`,
  },
  {
    category: 'General',
    question: 'What network does Veiled Markets run on?',
    answer: `Solana devnet. The Veiled program is ${VEILED_PROGRAM}, and the pm-AMM program is ${PMAMM_PROGRAM}${VENUE ? `; Veiled’s own markets live in the veiled_venue program, ${VENUE_PROGRAM}` : ''}. Devnet tokens have no monetary value, and there is no mainnet deployment.`,
  },
  {
    category: 'General',
    question: 'Which wallets are supported?',
    answer: 'Phantom, Solflare, Backpack or another Solana wallet that supports the Wallet Standard, on Solana devnet. Your keys stay in your wallet. The app asks you to sign one message (no fee, no transaction) to unlock your private balance.',
  },
  {
    category: 'General',
    question: 'Is Veiled Markets custodial?',
    answer: 'No one but you can spend your funds. Deposits sit in the Veiled program as notes, and spending a note needs a proof made from your note key. The relayer only submits proofs and cannot change or redirect them, or take more than the fee the proof binds. A withdrawal always goes back to the wallet that deposited. Veiled’s admin can pause deposits, but redeems and withdrawals have no pause.',
  },
  // Trading
  {
    category: 'Trading',
    question: 'How do I place a bet?',
    answer: `Connect your wallet, unlock your private balance with one signature, and deposit USDC on Portfolio. Then open a market, choose an outcome, enter an amount and confirm. Your browser makes a zero-knowledge proof and the relayer submits the trade, so your wallet approves nothing for it. If your private balance is too small, the app asks you to deposit more first. ${VENUE ? 'The market maker (pm-AMM, or the FPMM on Veiled’s own markets)' : 'pm-AMM'} sets how many shares you receive.`,
  },
  {
    category: 'Trading',
    question: 'What tokens can I use?',
    answer: 'USDC. On devnet it is mUSDC, pm-AMM’s test dollar: once your private balance is unlocked, "Get test mUSDC" on Portfolio asks the devnet faucet for some. A deposit also needs a little devnet SOL for its transaction fee; private actions need none, because the relayer pays them.',
  },
  {
    category: 'Trading',
    question: 'What fees are charged?',
    answer: `pm-AMM charges a 2% swap fee on the USDC side of every buy and sell, split between the pm-AMM DAO and the market’s creator.${VENUE ? VENUE_FEES : ''}${FEATURES.turbo ? ' Turbo bets pay 0.5%.' : ''}${FEATURES.parlays ? ' A winning parlay pays 2% of its payout.' : ''} The relayer pays the Solana fees and the rent of two nullifier accounts for each private action and charges for them in USDC (0.01 to 0.2 mUSDC on devnet), paid to the Veiled Treasury; the program never lets it exceed 1 USDC.`,
  },
  {
    category: 'Trading',
    question: 'What is slippage?',
    answer: `Slippage is the difference between the expected price and the actual price you receive. Larger trades relative to pool liquidity cause higher slippage along the market maker’s price curve. One private buy is capped at 10% of a pm-AMM market’s liquidity${VENUE ? ' and, on devnet, at 20% of the reserves of one of Veiled’s own markets' : ''}. You see the expected result before you confirm, and the trade fails rather than fill below your slippage limit.`,
  },
  {
    category: 'Trading',
    question: 'Can I sell my shares before the market resolves?',
    answer: `Yes. You can sell your shares back to the market maker, privately, at any time while the market is open. What you receive depends on the pool’s current state, and a sell pays pm-AMM’s 2% fee${VENUE ? ' (2.0% in all on Veiled’s own markets)' : ''}. Selling works even on a pm-AMM market that is not yet open for private buys.`,
  },
  {
    category: 'Trading',
    question: 'Can I combine multiple markets into a parlay?',
    on: FEATURES.parlays,
    answer: 'Yes. A parlay combines 2 to 4 legs, each one outcome on a different one of Veiled’s own markets, and pays only if every leg wins. Only markets approved as parlay legs offer them. Each leg is priced from its market’s reserves at the start of the slot, at most 100× per leg and 1000× combined, and a winning ticket pays its potential payout minus a 2% fee from a parlay pool that must cover 110% of what open tickets can win. Placing and claiming are private actions through the pool; as with a trade, the legs and the amount are visible on chain. One losing leg loses the parlay. Track and claim your tickets on My Parlays.',
  },
  // Markets
  {
    category: 'Markets',
    question: 'How are markets created?',
    answer: `pm-AMM markets: curated markets are created by Veiled, and external markets are anyone’s pm-AMM markets. An external market opens for private buys once Veiled vets its resolver, liquidity and time to expiry; until then you can still sell or redeem shares in it.${FEATURES.create ? ` Veiled’s own markets are created privately, from your private balance: 2 to 4 outcomes, a trading close at least an hour away, a resolution deadline, and the first liquidity, which comes back to you as a private LP note. The question, outcome labels, description and resolution source are stored by the API, and the chain keeps only their hash.${FEATURES.aiResolver ? ' The create page asks the AI resolver to check that the source can be read and to review the draft.' : ''}` : ''}`,
  },
  {
    category: 'Markets',
    question: 'How are markets resolved?',
    answer: `Each pm-AMM market is resolved on chain by its authority: Veiled’s admin for curated markets, from the source written into the market, and the creator for an external market. That is why external markets are vetted before they open for private buys.${FEATURES.resolution ? ' Veiled’s own markets resolve by bonded voting. Once trading closes, any wallet can vote on the outcome with a USDC bond (on devnet 1 mUSDC or 1% of the market’s collateral, whichever is more). The first vote opens a voting window (30 minutes on devnet); votes count once at least 3 wallets have voted, and a tie goes to the committee. A dispute window follows (30 minutes on devnet); without a dispute the result is final when it ends, and the next action on the market applies it. Winning voters claim their bond back plus a share of the losing bonds, and the first of them also half of the market’s protocol fees. Before any bonded vote, Veiled’s admin can resolve the market itself.' : ''}`,
  },
  {
    category: 'Markets',
    question: 'Can trading end before the deadline?',
    on: FEATURES.resolution,
    answer: 'Yes, on Veiled’s own markets, when the answer is already known. A market asking whether something happens before a date is decided the day it happens, and nobody should be able to bet on that result. Veiled’s admin, as the trading closer on devnet, can end trading early and record the evidence on chain, unless that market was withdrawn from early close. The market then shows as closed, voting opens at once, and it resolves like any other. Nothing reopens trading.',
  },
  {
    category: 'Markets',
    question: 'What happens if a market is disputed?',
    on: FEATURES.resolution,
    answer: 'After the votes are counted on one of Veiled’s own markets, a dispute window opens (30 minutes on devnet). Anyone can dispute by posting 3x the total bonded and proposing another outcome. A dispute puts the market on hold; anyone can escalate it to the committee at once, and it goes there by itself after a day on devnet. The committee decides when a quorum of its members (more than half) vote for the same outcome. On devnet the committee is three keys the operator holds, with a quorum of 2. If the committee sides with the disputer, the dispute bond wins like a winning vote. If the committee does not decide within another day, the market is cancelled and everyone is refunded.',
  },
  {
    category: 'Markets',
    question: 'How do I claim my winnings?',
    answer: 'After the market resolves, open Portfolio: the position is under Claimable, with a Claim button in its row (the market page can redeem it too). The claim is relayed privately, and the payout goes into your private balance. Withdraw it to the wallet that deposited with Withdraw on Portfolio.',
  },
  {
    category: 'Markets',
    question: 'What happens if a market is cancelled?',
    on: FEATURES.resolution,
    answer: 'One of Veiled’s own markets is cancelled by Veiled’s admin before any bonded vote, or by the clock when nobody decides it by its resolution deadline or the committee does not act in time. Your shares are then refunded pro rata from the USDC paid into their outcome, every bond is returned in full, and liquidity providers withdraw their share of what is left. Fees already paid are not refunded.',
  },
  // Liquidity
  {
    category: 'Liquidity',
    question: 'How does liquidity provision work?',
    answer: 'You can add liquidity to any active one of Veiled’s own markets from your private balance and receive a private LP note. LPs earn the 1.0% LP fee on every sell and the 0.5% fee every trade pays to the market’s pool, which stay in the market until they withdraw, and they carry the outcome risk of the pool: on a 2-outcome market the pool can lose up to half its liquidity if the favoured outcome wins. Adding to a lopsided market is costly, because most of the deposit backs the outcomes expected to lose. Liquidity is withdrawn after the market resolves or is cancelled.',
  },
  {
    category: 'Liquidity',
    question: 'What is impermanent loss?',
    answer: 'Impermanent loss occurs when the market price diverges significantly from when you provided liquidity. As the FPMM formula (x * y = k) adjusts reserves, LP value can decrease compared to simply holding the tokens. This is a standard risk in all AMM-based protocols.',
  },
  {
    category: 'Liquidity',
    question: 'When can I withdraw liquidity?',
    answer: 'After the market resolves or is cancelled. You withdraw privately, through the relayer, and receive your share of what the pool holds into your private balance.',
  },
  {
    category: 'Liquidity',
    question: 'Can I transfer LP shares?',
    answer: 'No. An LP note, like every note, stays with the wallet that deposited: value never changes owner inside the pool. You withdraw it into your private balance, and from there only to that wallet.',
  },
  // Privacy & Security
  {
    category: 'Privacy & Security',
    question: 'How is my privacy protected?',
    answer: 'Your balance and positions are notes: commitments in a Merkle tree inside the Veiled program. Spending a note needs a zero-knowledge proof (Groth16) that your browser makes, and a relayer submits it. Public: deposits, withdrawals, and each trade’s market, outcome and amount, because the market maker is public. Private: which wallet holds which position.',
  },
  {
    category: 'Privacy & Security',
    question: 'Can anyone see my bets?',
    answer: 'People can see that someone bought an outcome in a market, and how much, because the pool is public. They cannot see that it was you: the trade is submitted by the relayer and spends notes that only you can identify. Your browser decrypts your own notes locally.',
  },
  {
    category: 'Privacy & Security',
    question: 'What happens if I lose my private keys?',
    answer: 'Your note key comes from a message your wallet signs, so your wallet recovers your notes on any device. If you lose access to your Solana wallet, you lose your notes as well. The key stays in the tab’s memory only; a wallet that cannot sign messages, or signs the same message differently each time, cannot unlock a private balance. Always back up your wallet.',
  },
  // Governance
  {
    category: 'Governance',
    question: 'How does governance work?',
    answer: 'There are no governance proposals or token voting on Solana. A disputed or tied market goes to a committee of 1 to 15 members, and a quorum of more than half of them decides. On devnet the committee is three keys the operator holds, with a quorum of 2, and Veiled’s admin is a single key that can replace the committee, pause new trades and upgrade both programs.',
  },
  {
    category: 'Governance',
    question: 'What are the quorum requirements?',
    answer: 'The committee’s quorum must be more than half of its members, and at most all of them; one outcome needs that many votes and no tie. On devnet the committee has 3 members and a quorum of 2. Proposal quorums do not exist here, because there are no governance proposals on Solana.',
  },
  // Turbo Markets
  {
    category: 'Turbo Markets',
    question: 'What are Turbo Markets?',
    answer: 'Rolling UP/DOWN rounds on a crypto price: on devnet, SOL/USD in 5-minute rounds and BTC/USD. A round can open at every boundary of its length, and you predict whether the price at the close will be higher than the baseline at the open. Both prices are read on chain from a Pyth price account, so there is no voting and no operator price.',
  },
  {
    category: 'Turbo Markets',
    question: 'How do I bet on a Turbo market?',
    answer: 'Open Turbo, pick UP or DOWN, enter an amount in USDC and confirm. Your bet is private: it spends your private balance through the same note pool as market trades. Bets close when a fifth of the round is left.',
  },
  {
    category: 'Turbo Markets',
    question: 'How is the payout calculated for Turbo?',
    answer: 'Turbo rounds are parimutuel: payout = your stake × the payout pool / the total winning stake. Winners split the whole pool (both UP and DOWN) in proportion to their stakes, after the 0.5% fee taken from each bet. A tie goes to DOWN. If nobody bet on the winning side, the round is cancelled and every stake is refunded. There is no FPMM curve; it is straight pool sharing.',
  },
  {
    category: 'Turbo Markets',
    question: 'What happens when the round ends?',
    answer: 'Anyone can settle the round with a Pyth update published inside its close window (on devnet a keeper does it); the program checks the account and the publish time. Winners then claim privately into their private balance. If nobody settles it in time, anyone can cancel the round and every stake is refunded (the fee is not). Stakes still unclaimed 30 days after the round is settled or cancelled go to the Veiled Treasury.',
  },
  {
    category: 'Turbo Markets',
    question: 'Who operates the Turbo markets?',
    answer: 'No one supplies prices. Anyone can open a round at its time and settle it, and on devnet a keeper opens, settles and closes every round; the program reads the baseline and the close from the Pyth price account set for that feed, and refuses a baseline more than 60 seconds old or with a confidence wider than 0.5% of the price. Veiled’s admin chooses which feeds run and can cancel a round before it is settled.',
  },
  {
    category: 'Turbo Markets',
    question: 'How do I verify the operator isn\'t cheating?',
    answer: 'There is no operator price to check. Each round’s on-chain events record both prices with the Pyth account, the confidence, the exponent and the publish time, so anyone can compare them with Pyth’s history.',
  },
  {
    category: 'Turbo Markets',
    question: 'Are Turbo markets available for governance disputes?',
    answer: 'No. Turbo rounds settle from Pyth on chain and cannot be disputed. Five-minute rounds leave no time for voting, and both prices of every round are on chain for anyone to check.',
  },
]

const categories = ['General', 'Trading', 'Markets', 'Liquidity', 'Privacy & Security', 'Governance', 'Turbo Markets']

/** The venue's categories (LP, the committee, Turbo) show only while their FEATURES flag is on (NEAR-PORT §4.3). */
const VENUE_CATEGORIES: Record<string, boolean> = {
  Liquidity: FEATURES.liquidity,
  Governance: FEATURES.committee,
  'Turbo Markets': FEATURES.turbo,
}
const shownCategory = (cat: string) => VENUE_CATEGORIES[cat] ?? true
const onThisDeployment = (items: FAQItem[]): FAQItem[] => items.filter((f) => shownCategory(f.category) && f.on !== false)

function FAQAccordion({ item }: { item: FAQItem }) {
  const [open, setOpen] = useState(false)

  return (
    <div className="border-b border-white/[0.04] last:border-b-0">
      <button
        onClick={() => setOpen(!open)}
        className="w-full flex items-start justify-between gap-4 py-5 text-left group"
      >
        <span className="text-sm font-medium text-white group-hover:text-brand-400 transition-colors">
          {item.question}
        </span>
        <ChevronDown
          className={`w-4 h-4 text-surface-500 shrink-0 mt-0.5 transition-transform duration-200 ${open ? 'rotate-180' : ''}`}
        />
      </button>
      {open && (
        <div className="pb-5 -mt-1">
          <p className="text-sm text-surface-400 leading-relaxed">{item.answer}</p>
        </div>
      )}
    </div>
  )
}

export function FAQ() {
  const [activeCategory, setActiveCategory] = useState('General')

  const filtered = onThisDeployment(faqs).filter((f) => f.category === activeCategory)

  return (
    <div className="min-h-screen bg-surface-950 text-surface-300">
      <header className="border-b border-white/[0.04]">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-6">
          <Link to="/" className="inline-flex items-center gap-2 text-sm text-surface-500 hover:text-white transition-colors">
            <ArrowLeft className="w-4 h-4" />
            Back to Home
          </Link>
        </div>
      </header>

      <main className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-16">
        <h1 className="font-display text-3xl sm:text-4xl text-white mb-3">Frequently Asked Questions</h1>
        <p className="text-surface-400 mb-10">Everything you need to know about using Veiled Markets.</p>

        {/* Category tabs */}
        <div className="flex flex-wrap gap-2 mb-10">
          {categories.filter(shownCategory).map((cat) => (
            <button
              key={cat}
              onClick={() => setActiveCategory(cat)}
              className={`px-4 py-2 rounded-xl text-xs font-medium transition-all ${
                activeCategory === cat
                  ? 'bg-brand-500/15 text-brand-400 border border-brand-500/20'
                  : 'bg-white/[0.03] text-surface-500 border border-white/[0.04] hover:text-white hover:border-white/[0.08]'
              }`}
            >
              {cat}
            </button>
          ))}
        </div>

        {/* FAQ list */}
        <div className="rounded-2xl bg-white/[0.02] border border-white/[0.04] px-6">
          {filtered.map((item, i) => (
            <FAQAccordion key={i} item={item} />
          ))}
        </div>

        {/* Still have questions */}
        <div className="mt-12 p-6 rounded-2xl bg-white/[0.02] border border-white/[0.04] text-center">
          <p className="text-sm text-surface-400 mb-1">Still have questions?</p>
          <p className="text-sm text-surface-500">
            Join our community on Discord or reach out through our official channels.
          </p>
        </div>
      </main>

      <Footer />
    </div>
  )
}
