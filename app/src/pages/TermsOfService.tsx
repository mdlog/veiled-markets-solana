import { Link } from 'react-router-dom'
import { ArrowLeft } from 'lucide-react'
import { Footer } from '../components/Footer'
import { GITHUB_URL } from '@/components/landing/data'

export function TermsOfService() {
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
        <h1 className="font-display text-3xl sm:text-4xl text-white mb-2">Terms of Service</h1>
        <p className="text-sm text-surface-500 mb-12">Last updated: December 7, 2026</p>

        <div className="space-y-10 text-sm leading-relaxed">
          <section>
            <h2 className="text-lg font-semibold text-white mb-4">1. Acceptance of Terms</h2>
            <p>
              By accessing or using Veiled Markets ("the Protocol"), you agree to be bound by these Terms of Service.
              If you do not agree to these terms, do not use the Protocol. Veiled Markets is a prediction market
              protocol built on the Solana blockchain. Your use of the Protocol is at your own risk.
            </p>
          </section>

          <section>
            <h2 className="text-lg font-semibold text-white mb-4">2. Eligibility</h2>
            <p className="mb-3">By using the Protocol, you represent and warrant that:</p>
            <ul className="list-disc list-inside space-y-2 text-surface-400">
              <li>You are at least 18 years old or the legal age of majority in your jurisdiction.</li>
              <li>You are not located in, or a citizen or resident of, any jurisdiction where the use of prediction markets is prohibited.</li>
              <li>You are not subject to any sanctions administered by OFAC, the United Nations, or any other applicable government authority.</li>
              <li>You have the legal capacity to enter into these Terms.</li>
            </ul>
          </section>

          <section>
            <h2 className="text-lg font-semibold text-white mb-4">3. Nature of the Protocol</h2>
            <p className="mb-3">
              Veiled Markets is a prediction market protocol with private positions. The Protocol:
            </p>
            <ul className="list-disc list-inside space-y-2 text-surface-400">
              <li>Runs as two programs on Solana devnet: veiled, the private note pool, and veiled_venue, which holds markets, resolution, turbo rounds, parlays and evidence pots. It uses zero-knowledge proofs to keep positions private.</li>
              <li>Holds deposits in the note pool as private notes, which only the holder of the note key can spend. Deposits and withdrawals are screened, and a withdrawal pays only the wallet that deposited. The Risk Disclosure describes the powers of the program owner, including upgrades.</li>
              <li>Uses mUSDC, a devnet test token with no monetary value.</li>
              <li>Uses AI run by the operator to draft and review new markets, to judge evidence, to cast one bonded vote on each listed market after trading closes, and to check that vote with a second reading before the operator&apos;s team voter keys add votes. These AI steps are not verified on chain.</li>
              <li>Submits private transactions through a relayer, which cannot change them.</li>
              <li>Provides a front-end interface to interact with the programs.</li>
              <li>Uses an Automated Market Maker (AMM) based on the Fixed Product Market Maker (FPMM) model.</li>
              <li>Is currently deployed on Solana devnet and may not reflect final production behavior.</li>
            </ul>
          </section>

          <section>
            <h2 className="text-lg font-semibold text-white mb-4">4. User Responsibilities</h2>
            <p className="mb-3">You are solely responsible for:</p>
            <ul className="list-disc list-inside space-y-2 text-surface-400">
              <li>Securing your wallet, its private keys, and the browser that holds your note key.</li>
              <li>Understanding the risks associated with blockchain transactions, including irreversibility.</li>
              <li>Ensuring compliance with all applicable laws and regulations in your jurisdiction.</li>
              <li>Any taxes or reporting obligations arising from your use of the Protocol.</li>
              <li>Conducting your own research before participating in any market.</li>
            </ul>
          </section>

          <section>
            <h2 className="text-lg font-semibold text-white mb-4">5. Prohibited Activities</h2>
            <p className="mb-3">You agree not to:</p>
            <ul className="list-disc list-inside space-y-2 text-surface-400">
              <li>Use the Protocol for any unlawful purpose or to facilitate illegal activities.</li>
              <li>Attempt to manipulate market outcomes or engage in market manipulation.</li>
              <li>Create markets related to illegal activities, harm to individuals, or other prohibited content.</li>
              <li>Attempt to exploit, hack, or disrupt the Protocol or its underlying smart contracts.</li>
              <li>Attack the Protocol or its services with automation, for example by flooding the relayer or the API. AI agents and scripts that use the public API and the SDK as described on the For agents page are welcome.</li>
              <li>Circumvent any access restrictions or security measures.</li>
            </ul>
          </section>

          <section>
            <h2 className="text-lg font-semibold text-white mb-4">6. Fees</h2>
            <p className="mb-3">
              The Protocol charges fees on trading activities. The current fee structure is:
            </p>
            <ul className="list-disc list-inside space-y-2 text-surface-400">
              <li><strong className="text-surface-300">Protocol Fee:</strong> 0.5% of every buy and sell. Half of a market&apos;s protocol fees go to the bonds on the winning outcome, shared by bond; the rest goes to the protocol treasury. Each new market also pays a creation fee (5 mUSDC on devnet) into its own protocol fees.</li>
              <li><strong className="text-surface-300">Creator Fee:</strong> 0.5% of every buy and sell, kept in the market&apos;s pool and paid to the creator&apos;s own liquidity position (the Creator LP note minted when the market is created) when it is withdrawn; other liquidity providers do not share it, and it is not paid to a public creator wallet.</li>
              <li><strong className="text-surface-300">Liquidity Provider Fee:</strong> 1.0% of every sell, retained in the AMM pool.</li>
              <li><strong className="text-surface-300">Total:</strong> 1.0% per buy and 2.0% per sell.</li>
              <li><strong className="text-surface-300">Turbo Fee:</strong> 0.5% of every turbo bet, sent to the protocol treasury.</li>
              <li><strong className="text-surface-300">Parlay Fee:</strong> 2% of the payout of a winning parlay, sent to the protocol treasury; each ticket keeps the fee it was bought with.</li>
              <li><strong className="text-surface-300">Relayer Fee:</strong> each private action repays the relayer the SOL it spends on it (the transaction fee and the rent of the accounts it creates) at Pyth&apos;s SOL/USD price, plus a 20% margin: about 0.13 mUSDC for a trade at a SOL price of $57, more for an action that creates a market, a parlay ticket or an evidence item. It is bound into the proof, shown before you confirm, and capped at 1 USDC by the program.</li>
            </ul>
            <p className="mt-3 text-surface-400">
              The market fee rates change only after a public timelock (10 minutes on devnet).
            </p>
          </section>

          <section>
            <h2 className="text-lg font-semibold text-white mb-4">7. Resolution and Administration</h2>
            <p className="mb-3">
              Market outcomes and protocol parameters are decided as follows:
            </p>
            <ul className="list-disc list-inside space-y-2 text-surface-400">
              <li>Prediction markets are resolved by bonded voting from Solana wallets, with a dispute window.</li>
              <li>A disputed or tied market goes to a committee; on devnet it is three keys the operator holds, any two of which decide. A market the committee does not decide in time is cancelled and refunded.</li>
              <li>On each listed market, an AI resolver run by the operator may cast one of the bonded votes once it is at least 90% sure. Its vote can be disputed like any other.</li>
              <li>On devnet, three team voter keys held by the operator may add the votes a market still needs after the AI has voted, only when a second reading of the market&apos;s rules and source agrees with the AI. Their votes can be disputed like any other. When no one else votes, an undisputed market is decided by keys the operator holds, and a disputed one by the committee, which the operator also holds.</li>
              <li>Turbo rounds open and settle from Chainlink price feeds read on chain (rounds opened before 6 Dec 2026, from Pyth price accounts); nobody submits a price. Anyone can settle a round (on devnet a keeper does). There is no voting or dispute, and a round nobody settles in its window can be cancelled by anyone and refunded.</li>
              <li>Parlays settle from the outcomes of their leg markets.</li>
              <li>The program owner (one key on devnet) can pause deposits, trading and market creation, resolve or cancel a market before any bonded vote, end trading early, change fees and minimum amounts after a timelock, manage the treasury and the parlay payout pool, and upgrade both programs. It cannot pause redeems, refunds, claims or withdrawals.</li>
            </ul>
            <p className="mt-3 text-surface-400">
              Community governance proposals and token voting are not available on Solana. By using the Protocol, you acknowledge that resolution outcomes and administrative decisions may affect your positions and experience.
            </p>
          </section>

          <section>
            <h2 className="text-lg font-semibold text-white mb-4">8. Intellectual Property</h2>
            <p>
              The Veiled Markets name and logo identify the Protocol and may not be used to imply endorsement.
              The source code of the programs, the zero-knowledge circuit, the services and the front-end interface
              is licensed under the MIT License, which governs its use.
            </p>
          </section>

          <section>
            <h2 className="text-lg font-semibold text-white mb-4">9. Disclaimers</h2>
            <p className="mb-3">
              THE PROTOCOL IS PROVIDED "AS IS" AND "AS AVAILABLE" WITHOUT WARRANTIES OF ANY KIND,
              EITHER EXPRESS OR IMPLIED. TO THE FULLEST EXTENT PERMITTED BY LAW:
            </p>
            <ul className="list-disc list-inside space-y-2 text-surface-400">
              <li>We make no warranty that the Protocol will be uninterrupted, error-free, or secure.</li>
              <li>We do not guarantee the accuracy of market prices, probabilities, or outcomes.</li>
              <li>We are not responsible for losses arising from smart contract vulnerabilities, blockchain network issues, or user error.</li>
              <li>Past performance does not guarantee future results.</li>
            </ul>
          </section>

          <section>
            <h2 className="text-lg font-semibold text-white mb-4">10. Limitation of Liability</h2>
            <p>
              TO THE MAXIMUM EXTENT PERMITTED BY APPLICABLE LAW, VEILED MARKETS AND ITS CONTRIBUTORS
              SHALL NOT BE LIABLE FOR ANY INDIRECT, INCIDENTAL, SPECIAL, CONSEQUENTIAL, OR PUNITIVE
              DAMAGES, OR ANY LOSS OF PROFITS, DATA, USE, OR GOODWILL, ARISING FROM YOUR USE OF THE PROTOCOL.
            </p>
          </section>

          <section>
            <h2 className="text-lg font-semibold text-white mb-4">11. Modifications</h2>
            <p>
              We reserve the right to modify these Terms at any time. Changes will be effective upon posting
              to the Protocol's website. Your continued use of the Protocol after any changes constitutes
              acceptance of the modified Terms.
            </p>
          </section>

          <section>
            <h2 className="text-lg font-semibold text-white mb-4">12. Governing Law</h2>
            <p>
              These Terms shall be governed by and construed in accordance with applicable laws, without
              regard to conflict of law principles. Any disputes arising under these Terms shall be resolved
              through binding arbitration.
            </p>
          </section>

          <section>
            <h2 className="text-lg font-semibold text-white mb-4">13. Contact</h2>
            <p>
              For questions about these Terms, open an issue in the Protocol&apos;s{' '}
              <a href={`${GITHUB_URL}/issues`} target="_blank" rel="noreferrer" className="text-brand-400 hover:text-brand-300">source repository</a>.
            </p>
          </section>
        </div>
      </main>

      <Footer />
    </div>
  )
}
