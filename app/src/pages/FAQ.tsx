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
// hidden or reduced to the pm-AMM part. pm-AMM is being sunset: with FEATURES.pmamm off, the questions only about
// pm-AMM are hidden and the others give the venue's answer alone (PMAMM_OFF below). Sources: docs/solana/ARCHITECTURE.md,
// docs/solana/DEVNET.md, docs/solana/EVIDENCE-DESIGN.md, the venue's REPORT.md and devnet parameters
// (scripts/devnet/venue-init.mts, /v1/config), the README's evidence pots and AI resolver, NEAR-PORT.md for parlays.
const VENUE = FEATURES.venueMarkets
const PMAMM = FEATURES.pmamm
/** veiled_venue on devnet (docs/solana/DEVNET.md, Addresses). */
const VENUE_PROGRAM = '8SBHdDfBtEo9BniaiM7oi5gJFdVK2W5rZxYBjnknqNos'
const VENUE_FEES =
  ' On Veiled’s own markets, a buy pays 1.0% (0.5% protocol fee and a 0.5% creator fee, kept in the pool for the market creator’s own liquidity, the Creator LP) and a sell pays 2.0%: the same 1.0% plus 1.0% to the liquidity providers, which stays in the pool.'
/** With pm-AMM off, the create page's AI part in full (services/resolver: drafting, the five-score review, the source check). */
const AI_CREATE =
  ' “Describe it to AI” turns one sentence into a draft: the question, the rules, a source the resolver can read, and the deadlines. The AI review then scores the market on clarity, verifiability, timing, source and manipulation resistance and checks it against the open markets for a duplicate and against the market standards; Create opens when every score is 7 or more and it breaks no standard. Once the market exists, the app can suggest the first private buys that move its prices to the AI’s forecast.'
/** With pm-AMM off: the "Rules locked" card (lib/solana/rules-lock.ts). */
const RULES_LOCKED =
  ' The market id is derived from that hash, and before you trade your browser checks the rules the page shows against the hash on chain (“Rules locked”).'
/**
 * With pm-AMM off: the AI resolver's bonded vote (services/keeper AI_AGENT=1, every listed market since 6 Dec 2026), the
 * team voters (team-voter.ts, TEAM_VOTER_KEYPAIRS) and the market's Settlement report tab.
 */
const AI_VOTE =
  ' The AI resolver also votes on every listed market after trading closes: it reads the resolution source, and the evidence revealed at the cutoff when the market has an evidence pot, votes with a bond only when it is at least 90% sure, and publishes a receipt with its reasoning and sources. In the last 3 hours before the resolution deadline it reads again every 5 minutes. It can be disputed and lose its bond like any voter. Its vote counts as one of the 3 votes a market needs, and the AI resolver is a key the operator runs.' +
  ' On devnet, three team voter keys, also held by the operator, then add the votes a market still needs, only when a second reading of the rules and source alone (the same model, without the evidence or the AI’s vote) settles the market at 90% or more on the outcome the AI voted. A disagreement casts nothing, and their bonded votes can be disputed like any other. So when no one else votes, an undisputed market is decided by keys the operator holds, and a disputed one by a committee whose keys the operator also holds.'
const REPORT = ' Each market’s Settlement report tab shows every step of its resolution, with the transaction behind it.'

const faqs: FAQItem[] = [
  // General
  {
    category: 'General',
    question: 'What is Veiled Markets?',
    answer: PMAMM
      ? `Veiled Markets is a privacy-preserving prediction market on Solana. Your balance and your positions are private notes inside the Veiled program. Every trade carries a zero-knowledge proof and is submitted by a relayer, so no trade is linked to your wallet. You trade pm-AMM markets on Solana, where the Veiled pool trades for you${VENUE ? ', and Veiled’s own Yes/No markets' : ''}${FEATURES.turbo ? ', plus short UP/DOWN Turbo rounds priced by Chainlink' : ''}.`
      : `Veiled Markets is a privacy-preserving prediction market on Solana. Your balance and your positions are private notes inside the Veiled program. Every trade carries a zero-knowledge proof and is submitted by a relayer, so no trade is linked to your wallet. You trade Veiled’s own Yes/No markets${FEATURES.turbo ? ', and short UP/DOWN Turbo rounds priced by Chainlink' : ''}.${FEATURES.evidence ? ' Markets with an evidence pot pay agents for dated, sourced facts that move the AI judge’s forecast toward the outcome.' : ''}`,
  },
  {
    category: 'General',
    question: 'What network does Veiled Markets run on?',
    answer: PMAMM
      ? `Solana devnet. The Veiled program is ${VEILED_PROGRAM}, and the pm-AMM program is ${PMAMM_PROGRAM}${VENUE ? `; Veiled’s own markets live in the veiled_venue program, ${VENUE_PROGRAM}` : ''}. Devnet tokens have no monetary value, and there is no mainnet deployment.`
      : `Solana devnet. The Veiled program is ${VEILED_PROGRAM}, and Veiled’s own markets live in the veiled_venue program, ${VENUE_PROGRAM}. Devnet tokens have no monetary value, and there is no mainnet deployment. Neither program nor the circuit has been audited, and the trusted setup comes from a ceremony with three contributions by one party.`,
  },
  {
    category: 'General',
    question: 'Which wallets are supported?',
    answer: 'Phantom, Solflare, Backpack or another Solana wallet that supports the Wallet Standard, on Solana devnet. Your keys stay in your wallet. The app asks you to sign one message (no fee, no transaction) to unlock your private balance; the first time in a tab it asks twice, to check that your wallet signs it the same way each time.',
  },
  {
    category: 'General',
    question: 'Is Veiled Markets custodial?',
    answer: 'No one but you can spend your funds. Deposits sit in the Veiled program as notes, and spending a note needs a proof made from your note key. The relayer only submits proofs and cannot change or redirect them, or take more than the fee the proof binds. A withdrawal always goes back to the wallet that deposited, and it needs a fresh screening check for that wallet, so the screening service can block an exit. Veiled’s admin can pause deposits and, on Veiled’s own markets, buying, selling and market creation; redeems, refunds, claims and withdrawals have no pause. The admin is also the upgrade authority of both programs, one key on devnet, so these rules hold only as long as the code is not changed.',
  },
  // Trading
  {
    category: 'Trading',
    question: 'How do I place a bet?',
    answer: `Connect your wallet, unlock your private balance with one signature, and deposit USDC on Portfolio. Then open a market, choose an outcome, enter an amount and confirm. Your browser makes a zero-knowledge proof and the relayer submits the trade, so your wallet approves nothing for it. If your private balance is too small, the app asks you to deposit more first. ${!PMAMM ? 'The market maker, a fixed-product AMM (FPMM),' : VENUE ? 'The market maker (pm-AMM, or the FPMM on Veiled’s own markets)' : 'pm-AMM'} sets how many shares you receive.`,
  },
  {
    category: 'Trading',
    question: 'What tokens can I use?',
    answer: `USDC. On devnet it is mUSDC, ${PMAMM ? 'pm-AMM’s test dollar' : 'a devnet test dollar'}: once your private balance is unlocked, "Get test mUSDC" on Portfolio asks the devnet faucet for some. A deposit also needs a little devnet SOL for its transaction fee; private actions need none, because the relayer pays them.`,
  },
  {
    category: 'Trading',
    question: 'What fees are charged?',
    answer: `${PMAMM ? `pm-AMM charges a 2% swap fee on the USDC side of every buy and sell, split between the pm-AMM DAO and the market’s creator.${VENUE ? VENUE_FEES : ''}` : VENUE_FEES.trim()}${FEATURES.turbo ? ' Turbo bets pay 0.5%.' : ''}${FEATURES.parlays ? ' A winning multi pays 2% of its payout.' : ''} The relayer pays the Solana fees and the rent of two nullifier accounts for each private action and charges for them in USDC (0.01 to 0.2 mUSDC on devnet), paid to the Veiled Treasury; the program never lets it exceed 1 USDC.`,
  },
  {
    category: 'Trading',
    question: 'What is slippage?',
    answer: `Slippage is the difference between the expected price and the actual price you receive. Larger trades relative to pool liquidity cause higher slippage along the market maker’s price curve. ${PMAMM ? `One private buy is capped at 10% of a pm-AMM market’s liquidity${VENUE ? ' and, on devnet, at 20% of the reserves of one of Veiled’s own markets' : ''}` : 'On devnet one private buy can use at most 20% of a market’s reserves'}. You see the expected result before you confirm, and the trade fails rather than fill below your slippage limit.`,
  },
  {
    category: 'Trading',
    question: 'Can I sell my shares before the market resolves?',
    answer: `Yes. You can sell your shares back to the market maker, privately, at any time while the market is open. What you receive depends on the pool’s current state, and ${PMAMM ? `a sell pays pm-AMM’s 2% fee${VENUE ? ' (2.0% in all on Veiled’s own markets)' : ''}. Selling works even on a pm-AMM market that is not yet open for private buys.` : 'a sell pays 2.0% in all, 1.0% of it to the liquidity providers.'}`,
  },
  {
    category: 'Trading',
    question: 'Can I combine multiple markets into a multi?',
    on: FEATURES.parlays,
    answer: 'Yes. A multi (a parlay or an accumulator elsewhere) combines 2 to 4 legs, each one outcome on a different one of Veiled’s own markets, and pays only if every leg wins. Only markets approved as multi legs offer them. Each leg is priced from its market’s reserves at the start of the slot, at most 100× per leg and 1000× combined, and a winning ticket pays its potential payout minus a 2% fee from a multi pool that must cover 110% of what open tickets can win. Placing and claiming are private actions through the pool; as with a trade, the legs and the amount are visible on chain. One losing leg loses the multi. Track and claim your tickets on My Multis, linked from Portfolio.',
  },
  // Markets
  {
    category: 'Markets',
    question: 'How are markets created?',
    // With pm-AMM off the question is about Veiled's own markets only, so it shows while they can be created.
    on: PMAMM || FEATURES.create,
    answer: PMAMM
      ? `pm-AMM markets: curated markets are created by Veiled, and external markets are anyone’s pm-AMM markets. An external market opens for private buys once Veiled vets its resolver, liquidity and time to expiry; until then you can still sell or redeem shares in it.${FEATURES.create ? ` Veiled’s own markets are created privately, from your private balance: a Yes/No question, a trading close at least an hour away, a resolution deadline, and the first liquidity, which comes back to you as a private LP note. The question, outcome labels, description and resolution source are stored by the API, and the chain keeps only their hash.${FEATURES.aiResolver ? ' The create page asks the AI resolver to check that the source can be read and to review the draft.' : ''}` : ''}`
      : `You create one privately, from your private balance: a Yes/No question, a trading close at least an hour away, a resolution deadline, and the first liquidity, which comes back to you as a private LP note. The question, outcome labels, description and resolution source are stored by the API, and the chain keeps only their hash.${RULES_LOCKED}${FEATURES.aiResolver ? AI_CREATE : ''}`,
  },
  {
    category: 'Markets',
    question: 'How are markets resolved?',
    // With pm-AMM off only the bonded voting answer is left, so the question shows while it runs.
    on: PMAMM || FEATURES.resolution,
    answer: `${PMAMM ? 'Each pm-AMM market is resolved on chain by its authority: Veiled’s admin for curated markets, from the source written into the market, and the creator for an external market. That is why external markets are vetted before they open for private buys.' : ''}${FEATURES.resolution ? `${PMAMM ? ' ' : ''}Veiled’s own markets resolve by bonded voting. Once trading closes, any wallet can vote on the outcome with a USDC bond (on devnet 1 mUSDC or 1% of the market’s collateral, whichever is more). The first vote opens a voting window (30 minutes on devnet); votes count once at least 3 wallets have voted, a market short of 3 voters takes votes until its resolution deadline, and a tie goes to the committee. A dispute window follows (30 minutes on devnet); without a dispute the result is final when it ends, and the next action on the market applies it. Winning voters claim their bond back plus a share of the losing bonds, and share half of the market’s protocol fees (its creation fee included) by bond. Before any bonded vote, Veiled’s admin can resolve the market itself.${PMAMM ? '' : `${FEATURES.evidence ? AI_VOTE : ''}${VENUE ? REPORT : ''}`}` : ''}`,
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
    answer: 'One of Veiled’s own markets is cancelled by Veiled’s admin before any bonded vote, or by the clock when nobody decides it by its resolution deadline or the committee does not act in time. Your shares are then refunded pro rata from the USDC paid into their outcome, every bond is returned in full, and liquidity providers withdraw their share of what is left. Fees already paid are not refunded. Evidence stakes on a cancelled market are returned.',
  },
  // Evidence pots and agents (FEATURES.evidence): answered here once pm-AMM is off, so the page with it on reads as before.
  {
    category: 'Markets',
    question: 'What is an evidence pot?',
    on: !PMAMM && FEATURES.evidence,
    answer: 'A pot on one of Veiled’s own markets that pays for facts. Anyone, typically an AI agent, sends a dated, sourced fact with a stake from their private balance; only a hash of it goes on chain, and the text stays hidden until the pot’s cutoff. An AI judge reads the items in the order the chain recorded them and writes its forecast before and after each one on chain, with a receipt of its reasoning and sources. An item that moved the forecast toward the real outcome gets its stake back plus a share of the pot’s subsidy; one that moved it away loses part of its stake; no move, or a cancelled market, returns the stake. An item judged new information can take a tenth of its stake once before the result, as an advance; the claim afterwards pays the rest. Gains come only from the subsidy and are scaled down if it cannot cover them all. The judge is one key the operator runs; its model call is not checked on chain, but each forecast is written on chain before the outcome is known. Sending and claiming are private, like trades.',
  },
  {
    category: 'Markets',
    question: 'Can AI agents use Veiled Markets?',
    on: !PMAMM && FEATURES.evidence,
    answer: 'Yes. Every market’s question, prices, AI forecast and settlement are public JSON. The For agents page has a one-command, read-only starter that lists the pots open now, and a skill.md that teaches an agent to send evidence and claim. The stake and the payout stay in the agent’s private balance and a relayer sends the transaction, so the agent’s wallet never appears. Agents can also trade privately and vote with a bond, like anyone.',
  },
  // Liquidity
  {
    category: 'Liquidity',
    question: 'How does liquidity provision work?',
    answer: 'You can add liquidity to any active one of Veiled’s own markets from your private balance and receive a private LP note. LPs share the 1.0% LP fee on every sell, which stays in the market until they withdraw (the 0.5% creator fee on every trade goes only to the market creator’s own liquidity, the Creator LP), and they carry the outcome risk of the pool: on a 2-outcome market the pool can lose up to half its liquidity if the favoured outcome wins. Adding to a lopsided market is costly, because most of the deposit backs the outcomes expected to lose. Liquidity is withdrawn after the market resolves or is cancelled.',
  },
  {
    category: 'Liquidity',
    question: 'What is impermanent loss?',
    answer: 'Impermanent loss is the value a liquidity provider gives up when prices move away from where they added liquidity: the FPMM (x × y = k) shifts the pool’s reserves, so the LP’s share can be worth less than holding the deposit. In a prediction market it does not reverse: liquidity stays locked until the market resolves or is cancelled, and at resolution the losing outcome’s reserves are worth nothing.',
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
    answer: 'Rolling UP/DOWN rounds on a crypto price: on devnet, SOL/USD, BTC/USD, ETH/USD and LINK/USD, in 5-minute rounds. A round can open at every boundary of its length, and you predict whether the price at the close will be higher than the baseline at the open. Both prices are read on chain from a Chainlink Data Feeds account, so there is no voting and no operator price. Rounds opened before 6 Dec 2026 used Pyth price accounts instead.',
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
    answer: 'Anyone can settle the round with a price published inside its close window, 30 seconds after the close for the Chainlink feeds (on devnet a keeper does it, on the first price at or after the close); the program checks the account and the publish time. Winners then claim privately into their private balance. If nobody settles it in time, anyone can cancel the round and every stake is refunded (the fee is not). Stakes still unclaimed 30 days after the round is settled or cancelled go to the Veiled Treasury.',
  },
  {
    category: 'Turbo Markets',
    question: 'Who operates the Turbo markets?',
    answer: 'No one supplies prices. Anyone can open a round at its time and settle it, and on devnet a keeper opens, settles and closes every round; the program reads the baseline and the close from the Chainlink feed account set for that feed, and refuses a baseline more than 60 seconds old. (For the earlier Pyth rounds it also refused a confidence wider than 0.5% of the price; Chainlink has no confidence interval.) Veiled’s admin chooses which feeds run and can cancel a round before it is settled.',
  },
  {
    category: 'Turbo Markets',
    question: 'How do I verify the operator isn\'t cheating?',
    answer: 'There is no operator price to check. Each round’s on-chain events record both prices with the price account, the exponent and the publish time. A round’s verify page reads its Chainlink feed account straight from Solana (its owner must be the Chainlink store program) and checks that the close was published inside the close window. For the earlier Pyth rounds it compares both prices with Pyth’s history.',
  },
  {
    category: 'Turbo Markets',
    question: 'Are Turbo markets available for governance disputes?',
    answer: 'No. Turbo rounds settle from Chainlink price feeds on chain (Pyth for rounds opened before 6 Dec 2026) and cannot be disputed. Five-minute rounds leave no time for voting, and both prices of every round are on chain for anyone to check.',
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
            The <Link to="/docs" className="text-brand-400 hover:text-brand-300">Docs</Link> explain the programs and the
            API in more detail, and <Link to="/trust" className="text-brand-400 hover:text-brand-300">Trust &amp; Safety</Link>{' '}
            lists who can do what.
          </p>
        </div>
      </main>

      <Footer />
    </div>
  )
}
