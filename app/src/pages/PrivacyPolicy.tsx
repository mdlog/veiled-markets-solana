import { Link } from 'react-router-dom'
import { ArrowLeft } from 'lucide-react'
import { Footer } from '../components/Footer'
import { GITHUB_URL } from '@/components/landing/data'

export function PrivacyPolicy() {
  return (
    <div className="min-h-screen bg-surface-950 text-surface-300">
      {/* Header */}
      <header className="border-b border-white/[0.04]">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-6">
          <Link to="/" className="inline-flex items-center gap-2 text-sm text-surface-500 hover:text-white transition-colors">
            <ArrowLeft className="w-4 h-4" />
            Back to Home
          </Link>
        </div>
      </header>

      {/* Content */}
      <main className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-16">
        <h1 className="font-display text-3xl sm:text-4xl text-white mb-2">Privacy Policy</h1>
        <p className="text-sm text-surface-500 mb-12">Last updated: December 5, 2026</p>

        <div className="space-y-10 text-sm leading-relaxed">
          <section>
            <h2 className="text-lg font-semibold text-white mb-4">1. Introduction</h2>
            <p>
              Veiled Markets ("the Protocol") is a privacy-preserving prediction market built on Solana. Privacy is at
              the core of its design. This Privacy Policy explains how information is handled when you use the
              Protocol&apos;s front-end interface and the services it talks to.
            </p>
          </section>

          <section>
            <h2 className="text-lg font-semibold text-white mb-4">2. Privacy by Design</h2>
            <p className="mb-3">
              Veiled Markets uses a private note pool and zero-knowledge proofs to separate your account from your positions:
            </p>
            <ul className="list-disc list-inside space-y-2 text-surface-400">
              <li><strong className="text-surface-300">Private Notes:</strong> Your private balance and your positions are notes in the smart contract&apos;s Merkle tree. Only your note key links them to you.</li>
              <li><strong className="text-surface-300">Zero-Knowledge Proofs:</strong> Trades, market creation, liquidity, turbo bets, parlays, evidence sends, redemptions, claims and withdrawals carry a Groth16 proof made in your browser and are submitted by a relayer, so they are not signed by your Solana wallet.</li>
              <li><strong className="text-surface-300">Encrypted Memos:</strong> Each of your notes carries a memo encrypted with AES-256-GCM under a key derived from your note key, so only your browser can find your notes on chain.</li>
              <li><strong className="text-surface-300">What Stays Public:</strong> Deposits and withdrawals (wallet and amount), resolution votes, disputes and bonds (with the voter&apos;s wallet), each new market (not who created it), each trade&apos;s market, outcome and amount (without the wallet), and each evidence item&apos;s hash, stake, verdict and payout (without the sender), with its text from the pot&apos;s cutoff, are public on Solana.</li>
              <li><strong className="text-surface-300">Your Wallet Keys:</strong> We never have access to your wallet&apos;s private keys.</li>
            </ul>
          </section>

          <section>
            <h2 className="text-lg font-semibold text-white mb-4">3. Information We Collect</h2>
            <p className="mb-4">We minimize data collection. Here is what the front end and its services process:</p>

            <h3 className="text-base font-medium text-white mb-2">3.1 Information You Provide</h3>
            <ul className="list-disc list-inside space-y-2 text-surface-400 mb-4">
              <li><strong className="text-surface-300">Solana Wallet Address:</strong> Your account when you connect your wallet. It is needed to sign public calls such as deposits, and to show your wallet balances.</li>
              <li><strong className="text-surface-300">Message Signature:</strong> Unlocking your private balance asks your Solana wallet to sign a fixed message (an Ed25519 signature; no transaction). Your browser derives your note key from the signature. Neither the signature nor the key is sent to us.</li>
              <li><strong className="text-surface-300">Transaction Data:</strong> Public calls go from your wallet to Solana. Private actions (a proof and the action) go from your browser to the relayer, which submits them to Solana; they contain no wallet address, except that a withdrawal names its recipient, the wallet that deposited.</li>
            </ul>

            <h3 className="text-base font-medium text-white mb-2">3.2 Automatically Processed Information</h3>
            <ul className="list-disc list-inside space-y-2 text-surface-400">
              <li><strong className="text-surface-300">Local Storage:</strong> The interface stores in your browser&apos;s localStorage: the name of the wallet you last connected, your theme and display settings, cached market text, a draft of a market you are creating, your parlay slip and ticket addresses, bookmarks, and a record of the trades you made from this browser (market, question, side, amount and shares, stored in readable form under your wallet address). If you send evidence, the item&apos;s text, links and salt are kept here until the API has them. If you check a turbo round opened before 6 Dec 2026 (priced by Pyth) with your own Pyth API key, the key is kept here too. Your note key is never stored: it is held in the page&apos;s memory while your balance is unlocked.</li>
              <li><strong className="text-surface-300">Network Requests:</strong> This site&apos;s server, the services API at /v1 (relayer, indexer, screening) and the AI helper at /ai receive your IP address with each request, as any web server does. The API keeps it in memory to limit request rates, for one minute (one hour for evidence text), and does not write it to its logs.</li>
              <li><strong className="text-surface-300">Screening:</strong> Before a deposit or a withdrawal, the app sends the wallet address to the screening service at /v1/screen. On devnet it checks a deny list; when the operator sets a key, it also asks Range&apos;s risk API.</li>
            </ul>
            <p className="mt-3 text-surface-500 italic">
              Note: The Protocol does not use any analytics or tracking services. No usage data, page views, or feature interactions are collected.
            </p>
          </section>

          <section>
            <h2 className="text-lg font-semibold text-white mb-4">4. Information We Do NOT Collect</h2>
            <ul className="list-disc list-inside space-y-2 text-surface-400">
              <li>Wallet private keys</li>
              <li>Your note key (it never leaves your browser)</li>
              <li>Which positions you hold</li>
              <li>Personal identification information (name, email, phone number)</li>
              <li>Browsing history outside the Protocol</li>
            </ul>
            <p className="mt-3 text-surface-400">We do not use IP addresses to track you.</p>
          </section>

          <section>
            <h2 className="text-lg font-semibold text-white mb-4">5. How We Use Information</h2>
            <p className="mb-3">Any information processed is used solely to:</p>
            <ul className="list-disc list-inside space-y-2 text-surface-400">
              <li>Facilitate your interaction with on-chain smart contracts.</li>
              <li>Display relevant market data and your transaction history.</li>
              <li>Improve the user interface and user experience.</li>
              <li>Maintain the security and integrity of the Protocol.</li>
            </ul>
          </section>

          <section>
            <h2 className="text-lg font-semibold text-white mb-4">6. Data Storage</h2>
            <ul className="list-disc list-inside space-y-2 text-surface-400">
              <li><strong className="text-surface-300">On-Chain Data:</strong> The Veiled program on Solana stores note commitments with their encrypted memos, and every public call. Anyone can read the chain; only your note key decrypts your memos.</li>
              <li><strong className="text-surface-300">Local Data:</strong> The data listed in 3.2 stays in this browser until you clear this site&apos;s data. Anyone with access to this browser profile can read it, including which markets your wallet traded from here. It cannot spend your notes: the note key is never written to storage, and signing the key message again with your wallet restores it on any device.</li>
              <li><strong className="text-surface-300">Services API:</strong> To run the app, the services API on this site stores the public chain data it indexes, the text of each market (question, outcomes, rules, source; posted at creation, with no wallet address), the text of each evidence item once its commit is on chain (public from the pot&apos;s cutoff), the AI judge&apos;s and resolver&apos;s receipts, and a record of each relayed action (its nullifiers, action, market and status, with no wallet address or IP address).</li>
            </ul>
          </section>

          <section>
            <h2 className="text-lg font-semibold text-white mb-4">7. Third-Party Services</h2>
            <p className="mb-3">The Protocol may interact with the following third-party services:</p>
            <ul className="list-disc list-inside space-y-2 text-surface-400">
              <li><strong className="text-surface-300">Solana Network and RPC Providers:</strong> Your browser reads the chain through a public Solana devnet RPC endpoint (api.devnet.solana.com by default), and your wallet sends your public transactions through it.</li>
              <li><strong className="text-surface-300">Wallet Providers:</strong> Your Solana wallet (Phantom, Solflare, Backpack or MetaMask) manages your keys. It operates independently and has its own data practices.</li>
              <li><strong className="text-surface-300">Chainlink Data Feeds:</strong> Turbo rounds read Chainlink feed accounts on chain. A round&apos;s verify page reads its feed account through the Solana RPC above; nothing is sent to Chainlink.</li>
              <li><strong className="text-surface-300">Pyth Network:</strong> Turbo rounds opened before 6 Dec 2026 read Pyth price accounts on chain, and the relayer prices its fee at Pyth&apos;s SOL/USD. Your browser contacts Pyth Hermes when you check one of those earlier rounds on its verify page (with your own Pyth API key if you add one, which is sent only to Pyth Hermes) and when CoinGecko does not answer for a crypto price chart.</li>
              <li><strong className="text-surface-300">CoinGecko:</strong> Public API used for cryptocurrency price data and charts. No account data is sent to CoinGecko.</li>
              <li><strong className="text-surface-300">pm-AMM:</strong> USDC on Solana devnet is pm-AMM&apos;s test token (mUSDC), and its faucet is pm-AMM&apos;s devnet service. We share no data with pm-AMM beyond the wallet address the faucet sends to.</li>
              <li><strong className="text-surface-300">Solana Explorer:</strong> Transaction and account links open the Solana Explorer on devnet.</li>
              <li><strong className="text-surface-300">Google Fonts:</strong> Every page loads its fonts from fonts.googleapis.com and fonts.gstatic.com, which receive your IP address.</li>
              <li><strong className="text-surface-300">Market Images:</strong> Thumbnails load from Unsplash or CoinGecko, or from an image address the market&apos;s creator chose, which then receives your IP address.</li>
              <li><strong className="text-surface-300">Anthropic:</strong> When you use &ldquo;Describe it to AI&rdquo; or the AI review on the create page, your draft goes to the AI helper on this site, which sends it to Anthropic&apos;s Claude model. The AI judge and resolver also send market and evidence text to the model.</li>
              <li><strong className="text-surface-300">Hosting:</strong> The site and the services API run on Railway.</li>
            </ul>
            <p className="mt-3">
              Each third-party service has its own privacy policy. We encourage you to review them.
            </p>
          </section>

          <section>
            <h2 className="text-lg font-semibold text-white mb-4">8. Your Rights</h2>
            <p className="mb-3">You have the right to:</p>
            <ul className="list-disc list-inside space-y-2 text-surface-400">
              <li>Disconnect your wallet at any time.</li>
              <li>Clear all locally stored data through your browser.</li>
              <li>Use the Protocol without providing any personal information beyond a wallet address.</li>
              <li>Request deletion of any off-chain data we may hold associated with your wallet address, by opening an issue in the{' '}
                <a href={`${GITHUB_URL}/issues`} target="_blank" rel="noreferrer" className="text-brand-400 hover:text-brand-300">source repository</a>.</li>
            </ul>
          </section>

          <section>
            <h2 className="text-lg font-semibold text-white mb-4">9. Security</h2>
            <p>
              We use client-side AES-256-GCM encryption for note memos, zero-knowledge
              proofs for private actions, and HTTPS connections. However, no system is completely secure. You are
              responsible for the security of your wallet and of the browser that holds your note key.
            </p>
          </section>

          <section>
            <h2 className="text-lg font-semibold text-white mb-4">10. Changes to This Policy</h2>
            <p>
              We may update this Privacy Policy from time to time. Changes will be posted on the Protocol's
              website with an updated "Last updated" date. Your continued use of the Protocol constitutes
              acceptance of any changes.
            </p>
          </section>

          <section>
            <h2 className="text-lg font-semibold text-white mb-4">11. Contact</h2>
            <p>
              For privacy-related inquiries, open an issue in the Protocol&apos;s{' '}
              <a href={`${GITHUB_URL}/issues`} target="_blank" rel="noreferrer" className="text-brand-400 hover:text-brand-300">source repository</a>.
            </p>
          </section>
        </div>
      </main>

      <Footer />
    </div>
  )
}
