import { Link } from 'react-router-dom'
import { ArrowLeft, Wallet, Target, Lock, Zap, Shield, BarChart3, Users, ArrowRight, GitBranch, Vote, Coins, Radio, Ticket } from 'lucide-react'
import { Footer } from '../components/Footer'
import { FEATURES } from '@/lib/solana/config'

const steps = [
  {
    number: '01',
    icon: Wallet,
    title: 'Connect Your Wallet',
    description: 'Connect Phantom, Solflare, Backpack or MetaMask with a Solana devnet wallet. Your keys never leave your wallet.',
    detail: 'One signed message (no fee) unlocks your private balance on any device.',
  },
  {
    number: '02',
    icon: Target,
    title: 'Fund Your Private Balance',
    description: 'Deposit USDC (mUSDC on devnet) into your private balance on the Portfolio page. The deposit is public; what you do with it afterwards is not.',
    detail: 'Trades spend only your private balance; when it falls short, the market page links you here to deposit.',
  },
  {
    number: '03',
    icon: Lock,
    title: 'Place Private Bets',
    description: 'Buy outcome shares from the market maker. Your browser proves the trade with a zero-knowledge proof and a relayer submits it, so the trade is not signed by your account.',
    detail: FEATURES.venueMarkets ? 'Markets have 2, 3 or 4 named outcomes with live prices set by the AMM.' : 'Markets have two outcomes, YES and NO, with live prices set by pm-AMM.',
  },
  {
    number: '04',
    icon: Zap,
    title: 'Claim Winnings',
    description: 'When a market resolves, redeem your winning shares. The payout goes back into your private balance, and you withdraw to the wallet that deposited when you like.',
    detail: FEATURES.resolution ? 'Markets are resolved by bonded voting with a dispute window.' : 'Each pm-AMM market is resolved on chain by its authority.',
  },
]

const mechanisms = [
  {
    icon: BarChart3,
    title: 'FPMM (Fixed Product Market Maker)',
    description: 'Prices come from the constant product formula. Buying one outcome raises its implied probability, and the other outcomes reprice automatically.',
    items: [
      'Complete-set minting keeps every market fully collateralized',
      'Outcome prices are derived from the reserves of 2, 3 or 4 outcomes',
      'Slippage grows with the size of a trade relative to the pool',
      'Fees: 0.5% to the protocol and 0.5% to the market creator on every trade, plus 1.0% to liquidity providers on sells',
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
      'Public: deposits, withdrawals and each trade’s market, outcome and amount. Private: who holds which position',
    ],
  },
  {
    icon: GitBranch,
    title: 'Market Resolution',
    description: 'After the deadline, markets are resolved by bonded voting (testnet settings shown):',
    items: [
      'Anyone closes the market, then votes on the outcome by posting a 0.1 NEAR bond',
      'The voting window lasts 5 minutes, then the votes are finalized',
      'A 5-minute dispute window follows; a dispute must post 3x the total bonds',
      'Without a dispute the outcome is confirmed; disputed markets can escalate to a 5-member committee (3 votes decide)',
      'Voters on the winning outcome get their bond back; bonds on the losing outcome are forfeited',
    ],
  },
  {
    icon: Users,
    title: 'Liquidity Provision',
    description: 'Anyone can add liquidity to a market and earn trading fees:',
    items: [
      'Add tokens from your private balance and receive a private LP position',
      'Earn the 1.0% LP fee on every sell',
      'Withdraw your liquidity after the market resolves',
    ],
  },
  {
    icon: Coins,
    title: 'Supported Tokens',
    description: 'One NEAR contract runs markets in two tokens:',
    items: [
      'NEAR, the native token',
      'USDC, Circle’s official testnet USDC on NEAR; get it at faucet.circle.com (choose NEAR Testnet)',
      'All amounts use 6 decimals, so both tokens work with the same market math',
    ],
  },
  {
    icon: Radio,
    title: 'Turbo Markets (rolling 5-minute rounds)',
    description: 'Fast parimutuel UP/DOWN rounds on BTC, ETH and SOL, run by the oracle operator:',
    items: [
      'A new round opens every 5 minutes; each round’s closing price becomes the next round’s baseline',
      'Bets and claims are private, through the same note pool as market trades',
      'Winners split the pool in proportion to their stake, after a 0.5% protocol fee',
      'If a round is not resolved in time, it is cancelled and every bet can be refunded',
      'On testnet the operator reads prices from CoinGecko; the contract checks the operator and the price bounds',
      'Each round’s audit record is public at /verify/turbo/:marketId',
    ],
  },
  {
    icon: Ticket,
    title: 'Parlays (2 to 4 legs)',
    description: 'Combine outcomes from different markets into one ticket that pays only if every leg wins:',
    items: [
      'Pick one outcome in each of 2 to 4 markets with Parlay Mode, then stake NEAR or USDC (at least 0.1) from your private balance',
      'The contract prices each leg from the live market (odds = 1 / price, at most 100× per leg, 1000× combined)',
      'Placing and claiming are private; the parlay’s legs and stake are public, like a trade',
      'Settlement reads the leg markets: one losing leg loses the parlay; a cancelled leg refunds the stake once every leg is final',
      'Winning tickets pay from a pool funded by the operator, minus a 2% fee; track and claim them on My Parlays',
    ],
  },
  {
    icon: Vote,
    title: 'Not on NEAR yet',
    description: 'These features of the Aleo version are not part of the NEAR deployment yet:',
    items: [
      'Community governance proposals',
      'Resolver staking and registry, and reward epochs',
      'The multisig treasury',
    ],
  },
]

/**
 * Solana: the venue's mechanisms (its own market maker and tokens, bonded resolution, LP, Turbo and parlays) show
 * while their FEATURES flag is on (NEAR-PORT §4.3). Until then the card in each place says how the pm-AMM markets
 * work instead.
 */
const VENUE_MECHANISMS: Record<string, { on: boolean; mech: (typeof mechanisms)[number] }> = {
  'FPMM (Fixed Product Market Maker)': {
    on: FEATURES.venueMarkets,
    mech: {
      icon: BarChart3,
      title: 'pm-AMM (the market maker)',
      description: 'Every market here is a pm-AMM market on Solana: YES and NO priced on a curve built for outcomes that settle at a deadline.',
      items: [
        'Binary markets: YES and NO shares, each redeemable for 1 USDC if it wins',
        'Liquidity adapts to the time left, so prices stay usable close to the deadline',
        'Slippage grows with the size of a trade relative to the pool; private buys are capped at 10% of a market’s liquidity',
        'Fees: pm-AMM’s 2% swap fee on the USDC leg of every buy and sell, split between the pm-AMM DAO and the market’s creator',
      ],
    },
  },
  'Market Resolution': {
    on: FEATURES.resolution,
    mech: {
      icon: GitBranch,
      title: 'Market Resolution',
      description: 'Each pm-AMM market is resolved on chain by its authority:',
      items: [
        'Curated markets (created by Veiled) are resolved by Veiled’s admin multisig',
        'An external market is resolved by its creator, which is why Veiled vets it before listing it for private buys',
        'Winning shares are redeemed privately, through the pool, into your private balance',
        'Bonded voting, disputes and the committee are part of the venue release, not live yet',
      ],
    },
  },
  'Liquidity Provision': {
    on: FEATURES.liquidity,
    mech: {
      icon: Users,
      title: 'The Relayer and its Fee',
      description: 'A relayer submits every private action, so your wallet never signs a trade:',
      items: [
        'It pays the Solana fees and the rent of the two nullifier accounts each action creates',
        'It charges for them in USDC, within the fee bounds the program enforces (never more than 1 USDC)',
        'The proof binds the fee, so the relayer cannot take more than you agreed to',
      ],
    },
  },
  'Supported Tokens': {
    on: FEATURES.venueMarkets,
    mech: {
      icon: Coins,
      title: 'Supported Token',
      description: 'The pool holds one token: USDC.',
      items: [
        'On devnet it is mUSDC, pm-AMM’s test dollar; “Get test mUSDC” on Portfolio asks the devnet faucet for some',
        'Deposits need a little devnet SOL for the transaction fee; private actions need none',
        'All amounts use 6 decimals',
      ],
    },
  },
  'Turbo Markets (rolling 5-minute rounds)': {
    on: FEATURES.turbo,
    mech: {
      icon: Radio,
      title: 'Radar: the Public Record',
      description: 'Radar shows what anyone can read from chain about prediction-market traders:',
      items: [
        'By market: every holder of YES and NO, with the Veiled pool as one of them',
        'By wallet: every pm-AMM position a wallet holds, and its public deposits and withdrawals',
        '“Find the wallet” follows a private trade back as far as the chain allows: to the relayer',
      ],
    },
  },
  'Parlays (2 to 4 legs)': {
    on: FEATURES.parlays,
    mech: {
      icon: Ticket,
      title: 'Disclosure, when you choose',
      description: 'Your history stays private unless you share it:',
      items: [
        'Download a receipt for any private action, or your whole history',
        'Export a viewing key that shows your history without letting anyone spend',
        'Anyone can check a receipt against the chain on Verify a disclosure',
      ],
    },
  },
  'Not on NEAR yet': {
    on: false,
    mech: {
      icon: Vote,
      title: 'Not on Solana yet',
      description: 'These features of the NEAR deployment are part of the venue release and stay off until it is live:',
      items: [
        'Creating markets, multi-outcome markets and liquidity provision',
        'Bonded resolution, disputes and the committee',
        'Turbo rounds and parlays',
      ],
    },
  },
}

const onThisDeployment = (m: (typeof mechanisms)[number]) => {
  const venue = VENUE_MECHANISMS[m.title]
  return venue && !venue.on ? venue.mech : m
}

export function HowItWorks() {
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
          Veiled Markets is a privacy-preserving prediction market on Solana. Predict outcomes, provide
          liquidity, and claim winnings, while zero-knowledge proofs keep your positions private.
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
            {mechanisms.map(onThisDeployment).map((mech) => (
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
            to="/dashboard"
            className="inline-flex items-center gap-2 px-6 py-2.5 rounded-xl bg-brand-500 text-white text-sm font-medium hover:bg-brand-400 transition-colors"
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
