import { Link } from 'react-router-dom'
import { ArrowLeft, Wallet, Target, Lock, Zap, Shield, BarChart3, Users, ArrowRight, GitBranch, Vote, Coins, Radio, Ticket, Bot } from 'lucide-react'
import { Footer } from '../components/Footer'
import { FEATURES } from '@/lib/solana/config'
import { useWalletStore } from '@/lib/store'

const steps = [
  {
    number: '01',
    icon: Wallet,
    title: 'Connect Your Wallet',
    description: 'Connect Phantom, Solflare, Backpack or another Wallet Standard wallet on Solana devnet. Your keys never leave your wallet.',
    detail: 'Signing one message (no fee, no transaction) unlocks your private balance on any device; the first time in a tab the wallet asks twice, to check that it signs the same way each time.',
  },
  {
    number: '02',
    icon: Target,
    title: 'Fund Your Private Balance',
    description: 'Deposit USDC (mUSDC on devnet) into your private balance on the Portfolio page. The deposit is screened and public; what you do with it afterwards is not.',
    detail: 'Trades spend only your private balance; when it falls short, the app asks you to deposit more first.',
  },
  {
    number: '03',
    icon: Lock,
    title: 'Place Private Bets',
    description: 'Buy outcome shares from the market maker. Your browser proves the trade with a zero-knowledge proof and a relayer submits it, so your wallet never signs the trade.',
    // pm-AMM is being sunset (FEATURES.pmamm): without it, only Veiled's own markets are described.
    detail: !FEATURES.pmamm
      ? 'Veiled’s own markets are Yes/No questions, with live prices set by each market’s pool.'
      : FEATURES.venueMarkets
      ? 'Every market has two outcomes, YES and NO, on pm-AMM and on Veiled’s own markets alike. Each market maker sets live prices.'
      : 'Markets have two outcomes, YES and NO, with live prices set by pm-AMM.',
  },
  {
    number: '04',
    icon: Zap,
    title: 'Claim Winnings',
    description: 'When a market resolves, redeem your winning shares. The payout goes back into your private balance, and you withdraw to the wallet that deposited when you like.',
    detail: !FEATURES.pmamm
      ? FEATURES.resolution
        ? 'Markets are resolved by bonded voting with a dispute window; a cancelled market refunds your shares pro rata.'
        : 'Each market is resolved on chain.'
      : FEATURES.resolution
      ? 'pm-AMM markets are resolved by their authority; Veiled’s own markets by bonded voting with a dispute window.'
      : 'Each pm-AMM market is resolved on chain by its authority.',
  },
]

/** One card of the protocol section. `on: false` hides it: a venue feature whose FEATURES flag is off (NEAR-PORT §4.3). */
interface Mechanism {
  icon: typeof BarChart3
  title: string
  description: string
  items: string[]
  on?: boolean
}

/**
 * The devnet values behind these cards: the Veiled program's Config (docs/solana/DEVNET.md), the venue's VenueConfig as
 * initialized (scripts/devnet/venue-init.mts) and the venue rules in solana/programs/veiled_venue/REPORT.md. Parlays
 * follow the plan in docs/solana/NEAR-PORT.md (N-33 to N-37); their card shows only once FEATURES.parlays is on.
 */
const NOT_IN_APP = [
  !FEATURES.venueMarkets && 'Veiled’s own Yes/No markets (the veiled_venue program): deployed on devnet, not in the app yet',
  !FEATURES.create && 'Creating a market privately: deployed on devnet, not in the app yet',
  !FEATURES.liquidity && 'Providing liquidity from your private balance: deployed on devnet, not in the app yet',
  !FEATURES.resolution && 'Bonded voting, disputes and the committee for Veiled’s own markets: deployed on devnet, not in the app yet',
  !FEATURES.turbo && 'Turbo rounds priced by Chainlink: deployed on devnet, not in the app yet',
  !FEATURES.parlays && 'Parlays: planned, not deployed yet',
].filter((x): x is string => typeof x === 'string')

/** Bonded voting on Veiled's own markets (FEATURES.resolution), devnet settings. */
const BONDED_VOTING = [
  'Veiled’s own markets: once trading closes, any wallet can vote on the outcome with a USDC bond (on devnet 1 mUSDC or 1% of the market’s collateral, whichever is more); votes count once at least 3 wallets have voted',
  'The first vote opens a voting window and then a dispute window (30 minutes each on devnet); a market short of 3 voters takes votes until its resolution deadline; a dispute posts 3x the total bonded',
  'A tied vote goes to a committee, and so does a dispute (at once if escalated, otherwise after a day); on devnet the committee is three keys the operator holds, with a quorum of 2',
  'Winning voters get their bond back plus a share of the losing bonds, and share half of the market’s protocol fees (its creation fee included) by bond',
  'Before any bonded vote, Veiled’s admin can resolve or cancel one of these markets',
  'A market nobody decides in time is cancelled: traders get their collateral back, every bond is returned, and liquidity providers withdraw what is left',
]

/**
 * pm-AMM is being sunset: with FEATURES.pmamm off its cards are hidden, and the venue cards add what sets Veiled's own
 * markets apart (the AI's part in creating and resolving them, the locked rules, the settlement report, evidence pots).
 * With it on, the page reads as before. Sources: the README (evidence pots and the AI resolver),
 * docs/solana/EVIDENCE-DESIGN.md, lib/solana/rules-lock.ts, components/create/AiReviewPanel.tsx.
 */
const VENUE_ONLY = !FEATURES.pmamm

const mechanisms: Mechanism[] = [
  {
    on: FEATURES.pmamm,
    icon: BarChart3,
    title: 'pm-AMM (the market maker)',
    description: 'The markets in the app are pm-AMM markets on Solana. The Veiled pool trades on them for you, one swap per private action.',
    items: [
      'Binary markets: YES and NO shares, each redeemable for 1 USDC if it wins',
      'Slippage grows with the size of a trade relative to the pool; one private buy can put at most 10% of a market’s liquidity into the swap',
      'Fees: pm-AMM’s 2% swap fee on the USDC leg of every buy and sell, split between the pm-AMM DAO and the market’s creator',
      'Private buys open on markets Veiled created (curated) or vetted and listed; selling and redeeming never depend on the listing',
    ],
  },
  {
    on: FEATURES.venueMarkets,
    icon: BarChart3,
    title: 'Veiled AMM (Fixed Product Market Maker)',
    description: 'Veiled’s own markets live in the veiled_venue program. Prices come from the constant product formula: buying one outcome raises its implied probability, and the other outcome reprices automatically.',
    items: [
      'The Yes and No prices are derived from the pool’s two reserves, and always add up to $1',
      'Every position is a private note, so the venue has no list of holders to read',
      'Markets are created privately: the creator’s liquidity becomes a private Creator LP note, the only liquidity that earns the market’s 0.5% creator fee, and the chain stores only a hash of the market’s text',
      ...(VENUE_ONLY && FEATURES.create && FEATURES.aiResolver
        ? ['“Describe it to AI” drafts a market from one sentence; an AI review scores it on clarity, verifiability, timing, source and manipulation resistance and checks it for a duplicate and against the market standards, and Create opens when every score is 7 or more and it breaks no standard']
        : []),
      ...(VENUE_ONLY
        ? ['Rules locked: the market id commits to a hash of the question, outcomes, rules and source, and your browser checks that hash on chain before you trade']
        : []),
      'Fees on devnet: a 0.5% protocol fee and a 0.5% creator fee on every buy and sell, plus a 1.0% LP fee on sells; the creator fee goes only to the creator’s Creator LP note, the LP fee to every liquidity provider',
      'One private buy can use at most 20% of the market’s reserves on devnet',
    ],
  },
  {
    icon: Shield,
    title: 'Private Notes on Solana',
    description: 'Your private balance and your positions are notes: hidden entries in a Merkle tree inside the Veiled program.',
    items: [
      'Each trade spends notes with a Groth16 zero-knowledge proof (BN254, Poseidon hashing)',
      'A relayer submits the proof, so no trade carries your wallet',
      'The proof binds the action, the recipient and the fee, so the relayer cannot change a trade',
      'Your browser finds your notes by decrypting memos with a key derived from your wallet signature',
      'Notes stay with the wallet that deposited: value never changes owner inside the pool, and a withdrawal pays only that wallet',
      'Public: deposits, withdrawals and each trade’s market, outcome and amount. Private: who holds which position',
    ],
  },
  {
    icon: Users,
    title: 'The Relayer and its Fee',
    description: 'A relayer submits every private action, so your wallet never signs a trade:',
    items: [
      'It pays the Solana fees and the rent of the two nullifier accounts each action creates',
      'It charges for them in USDC, paid to the Veiled Treasury, within the bounds the program enforces: 0.01 to 0.2 mUSDC on devnet, and never more than 1 USDC',
      'The proof binds the fee, so the relayer cannot take more than you agreed to',
    ],
  },
  {
    icon: GitBranch,
    title: 'Market Resolution',
    description: VENUE_ONLY
      ? FEATURES.resolution
        ? 'Veiled’s own markets are resolved by bonded voting (devnet settings shown):'
        : 'Each market is resolved on chain:'
      : FEATURES.resolution
      ? 'A pm-AMM market is resolved by its authority. Veiled’s own markets are resolved by bonded voting (devnet settings shown):'
      : 'Each pm-AMM market is resolved on chain by its authority:',
    items: VENUE_ONLY
      ? [
          ...(FEATURES.resolution ? BONDED_VOTING : []),
          ...(FEATURES.evidence
            ? [
                'After the close, the AI resolver reads the resolution source of every listed market, with the evidence revealed at the cutoff when the market has an evidence pot, and casts an ordinary bonded vote only when it is at least 90% sure, with a public receipt of its reasoning and sources; it can be disputed and lose its bond like any voter. Its vote counts as one of the 3 votes a market needs, and the AI resolver is a key the operator runs. In the last 3 hours before the resolution deadline it reads again every 5 minutes',
                'On devnet, three team voter keys the operator holds add the votes a market still needs after the AI has voted, only when a second reading of the rules and source alone (same model, no evidence) settles the market at 90% or more on the outcome the AI voted; a disagreement casts nothing. Their votes are bonded and can be disputed. When no one else votes, an undisputed market is decided by keys the operator holds, and a disputed one by the committee, whose keys the operator also holds',
              ]
            : []),
          ...(FEATURES.venueMarkets ? ['Each market’s Settlement report tab shows every step, from the locked rules to the bond claims, with its transaction'] : []),
          'Winning shares are redeemed privately into your private balance',
        ]
      : [
          'Curated markets (created by Veiled) are resolved by Veiled’s admin from the source written into the market; on devnet that is a Coinbase price candle, cross-checked with Pyth on chain',
          'An external market is resolved by its creator, which is why Veiled vets it before listing it for private buys',
          'After resolution anyone can settle the pool’s position, and winning shares are redeemed privately into your private balance',
          ...(FEATURES.resolution ? BONDED_VOTING : []),
        ],
  },
  {
    on: VENUE_ONLY && FEATURES.evidence,
    icon: Bot,
    title: 'Evidence Pots (paying agents for facts)',
    description: 'A market can carry a pot that pays for facts that move the AI judge’s forecast toward the outcome:',
    items: [
      'Anyone, typically an AI agent, sends a dated, sourced fact with a stake from their private balance; the relayer submits it, so the sender’s wallet does not appear',
      'Only a hash of the text goes on chain, and the slot it lands in fixes its place in the queue; the text stays hidden until the pot’s cutoff',
      'The AI judge reads the items in that order and writes its forecast before and after each one on chain, with the hash of a receipt holding its reasoning and sources',
      'The program scores each item by how far it moved the forecast toward the real outcome (a rescaled Brier score): a gain pays the stake plus stake × the gain from the pot’s subsidy, a loss costs stake × the loss and stays in the pot, and no move or a cancelled market returns the stake; gains are scaled down if the subsidy cannot cover them all',
      'Before the result, an item judged new information can take a tenth of its stake once as an advance (“Take advance” on Portfolio); the claim after the result pays the rest',
      'The judge is one key the operator runs; its model call is not checked on chain, but every forecast is on chain before the outcome is known, and its receipts are public from the cutoff',
      'Agents start on the For agents page: a one-command, read-only starter and a skill.md that teaches them to send evidence and claim',
    ],
  },
  {
    on: FEATURES.liquidity,
    icon: Users,
    title: 'Liquidity Provision',
    description: 'Anyone can add liquidity to one of Veiled’s own markets and earn trading fees:',
    items: [
      'Add USDC from your private balance and receive a private LP note',
      'Earn a share of the 1.0% LP fee on every sell (the market’s 0.5% creator fee goes only to its creator’s Creator LP note)',
      'Liquidity providers carry the pool’s outcome risk: they can get back less than they added',
      'Withdraw your liquidity after the market resolves or is cancelled',
    ],
  },
  {
    icon: Coins,
    title: 'Supported Token',
    description: 'The pool holds one token: USDC.',
    items: [
      `On devnet it is mUSDC, ${FEATURES.pmamm ? 'pm-AMM’s test dollar' : 'a devnet test dollar'}; “Get test mUSDC” on Portfolio asks the devnet faucet for some`,
      'Deposits need a little devnet SOL for the transaction fee; private actions need none',
      'All amounts use 6 decimals',
    ],
  },
  {
    on: FEATURES.turbo,
    icon: Radio,
    title: 'Turbo Markets (short UP/DOWN rounds)',
    description: 'Fast parimutuel UP/DOWN rounds on a crypto price, priced by Chainlink Data Feeds on chain (SOL/USD, BTC/USD, ETH/USD and LINK/USD on devnet):',
    items: [
      'A round lasts 5 minutes unless its feed sets another length; no bets are taken in its last fifth',
      'Bets and claims are private, through the same note pool as market trades',
      'Winners split the pool in proportion to their stake, after a 0.5% fee on each bet; a tie goes to DOWN',
      'The baseline and the close are read from a Chainlink feed account on chain; no one submits a price, and anyone can open or settle a round (on devnet a keeper does). Rounds opened before 6 Dec 2026 read a Pyth price account',
      'A round nobody settles in its window can be cancelled by anyone, and every stake is refunded (the fee is not)',
      'Each round’s prices and the times they were published are recorded in its on-chain events',
      'Stakes still unclaimed 30 days after a round is settled or cancelled go to the Veiled Treasury',
    ],
  },
  {
    on: FEATURES.parlays,
    icon: Ticket,
    title: 'Parlays (2 to 4 legs)',
    description: 'Combine outcomes from different markets into one ticket that pays only if every leg wins:',
    items: [
      'Pick one outcome in each of 2 to 4 of Veiled’s own markets approved as legs, then stake USDC from your private balance',
      'Each leg is priced from its market’s reserves at the start of the slot, so a trade in the same slot cannot move the odds',
      'Placing and claiming are private actions through the pool; as with a trade, the legs and the amount are visible on chain',
      'Winning tickets pay from a parlay pool that must cover 110% of what open tickets can win, minus a 2% fee',
      'Each leg is capped at 100× and the ticket at 1,000×; one ticket pays at most 250 mUSDC on devnet',
    ],
  },
  {
    // Radar tracks pm-AMM positions; it is hidden with pm-AMM.
    on: FEATURES.pmamm,
    icon: Radio,
    title: 'Radar: the Public Record',
    description: 'Radar shows what anyone can read from chain about prediction-market traders:',
    items: [
      'By market: every holder of YES and NO, with the Veiled pool as one of them',
      'By wallet: every pm-AMM position a wallet holds, and its public deposits and withdrawals',
      '“Find the wallet” follows a private trade back as far as the chain allows: to the relayer',
    ],
  },
  {
    icon: Ticket,
    title: 'Disclosure, when you choose',
    description: 'Your history stays private unless you share it:',
    items: [
      'Download a receipt for any private action, or your whole history',
      'Export a viewing key that shows your history without letting anyone spend',
      'Anyone can check a receipt against the chain on Verify a disclosure',
    ],
  },
  {
    on: NOT_IN_APP.length > 0,
    icon: Vote,
    title: 'Not in the app yet',
    description: 'These parts of Veiled Markets on Solana are not switched on in the app yet:',
    items: NOT_IN_APP,
  },
]

const onThisDeployment = (m: Mechanism) => m.on !== false

export function HowItWorks() {
  // The app's pages need a connected wallet; without one, the landing page's Launch app opens the wallet selector.
  const connected = useWalletStore((s) => s.wallet.connected)
  return (
    <div className="min-h-screen bg-surface-950 text-surface-300">
      <header className="border-b border-white/[0.04]">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 py-6">
          <Link to="/" className="inline-flex items-center gap-2 text-sm text-surface-500 hover:text-white transition-colors">
            <ArrowLeft className="w-4 h-4" />
            Back to Home
          </Link>
        </div>
      </header>

      <main className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 py-16">
        <h1 className="font-display text-3xl sm:text-4xl text-white mb-3">How It Works</h1>
        <p className="text-surface-400 max-w-2xl mb-16">
          Veiled Markets is a privacy-preserving prediction market on Solana. Predict outcomes{FEATURES.liquidity ? ', provide liquidity,' : ''} and
          claim winnings, while zero-knowledge proofs keep your positions private.
        </p>

        {/* Steps */}
        <section className="mb-24">
          <h2 className="text-xs font-semibold text-surface-300 uppercase tracking-wider mb-8">Getting Started</h2>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            {steps.map((step) => (
              <div
                key={step.number}
                className="relative p-6 rounded-2xl bg-white/[0.02] border border-white/[0.04] hover:border-white/[0.08] transition-colors"
              >
                <div className="flex items-center gap-3 mb-4">
                  <span className="font-mono text-xs text-brand-400">{step.number}</span>
                  <div className="w-9 h-9 rounded-xl bg-brand-500/10 flex items-center justify-center">
                    <step.icon className="w-4.5 h-4.5 text-brand-400" />
                  </div>
                  <h3 className="text-base font-semibold text-white">{step.title}</h3>
                </div>
                <p className="text-sm text-surface-400 leading-relaxed mb-3">{step.description}</p>
                <p className="text-xs text-surface-500 italic">{step.detail}</p>
              </div>
            ))}
          </div>
        </section>

        {/* Deep Dive */}
        <section className="mb-16">
          <h2 className="text-xs font-semibold text-surface-300 uppercase tracking-wider mb-8">How the Protocol Works</h2>
          <div className="space-y-8">
            {mechanisms.filter(onThisDeployment).map((mech) => (
              <div
                key={mech.title}
                className="p-6 rounded-2xl bg-white/[0.02] border border-white/[0.04]"
              >
                <div className="flex items-center gap-3 mb-4">
                  <div className="w-9 h-9 rounded-xl bg-white/[0.04] flex items-center justify-center">
                    <mech.icon className="w-4.5 h-4.5 text-surface-300" />
                  </div>
                  <h3 className="text-lg font-semibold text-white">{mech.title}</h3>
                </div>
                <p className="text-sm text-surface-400 leading-relaxed mb-4">{mech.description}</p>
                <ul className="space-y-2">
                  {mech.items.map((item, i) => (
                    <li key={i} className="flex items-start gap-2 text-sm text-surface-400">
                      <ArrowRight className="w-3.5 h-3.5 text-brand-400 shrink-0 mt-0.5" />
                      <span>{item}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </section>

        {/* CTA */}
        <div className="flex flex-col sm:flex-row items-center gap-4 p-8 rounded-2xl bg-gradient-to-r from-brand-500/[0.06] to-transparent border border-brand-500/[0.08]">
          <div className="flex-1">
            <h3 className="text-lg font-semibold text-white mb-1">Ready to start?</h3>
            <p className="text-sm text-surface-400">Connect your wallet and explore prediction markets.</p>
          </div>
          <Link
            to={connected ? '/dashboard' : '/'}
            className="inline-flex items-center gap-2 px-6 py-2.5 rounded-xl bg-brand-500 text-on-accent text-sm font-medium hover:bg-brand-400 transition-colors"
          >
            Launch App
            <ArrowRight className="w-4 h-4" />
          </Link>
        </div>
      </main>

      <Footer />
    </div>
  )
}
