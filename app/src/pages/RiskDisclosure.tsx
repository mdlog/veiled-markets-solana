import { Link } from 'react-router-dom'
import { ArrowLeft, AlertTriangle } from 'lucide-react'
import { Footer } from '../components/Footer'
import { VEILED_PROGRAM } from '@/lib/solana/config'
import { VENUE_PROGRAM_ID } from '@veiled/sdk/constants'

export function RiskDisclosure() {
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
        <h1 className="font-display text-3xl sm:text-4xl text-white mb-2">Risk Disclosure</h1>
        <p className="text-sm text-surface-500 mb-8">Last updated: November 12, 2026</p>

        {/* Warning Banner */}
        <div className="flex items-start gap-3 p-4 rounded-xl bg-yellow-500/[0.06] border border-yellow-500/[0.12] mb-12">
          <AlertTriangle className="w-5 h-5 text-yellow-400 shrink-0 mt-0.5" />
          <p className="text-sm text-yellow-200/80">
            <strong className="text-yellow-300">Important:</strong> Prediction markets involve significant risk.
            You may lose some or all of your funds. Please read this disclosure carefully before using the Protocol.
          </p>
        </div>

        <div className="space-y-10 text-sm leading-relaxed">
          <section>
            <h2 className="text-lg font-semibold text-white mb-4">1. General Risk Warning</h2>
            <p>
              Participating in prediction markets involves substantial financial risk. The value of your
              positions can fluctuate significantly, and you may lose your entire investment. Only participate
              with funds you can afford to lose. Veiled Markets does not provide financial advice, and nothing
              on the Protocol should be construed as such.
            </p>
          </section>

          <section>
            <h2 className="text-lg font-semibold text-white mb-4">2. Smart Contract Risk</h2>
            <p className="mb-3">
              The Protocol runs on two programs on Solana devnet, veiled (<span className="font-mono break-all">{VEILED_PROGRAM}</span>) and veiled_venue (<span className="font-mono break-all">{VENUE_PROGRAM_ID}</span>). Together they hold the private
              note pool, the prediction markets, market resolution, turbo rounds and parlays. This carries inherent risks:
            </p>
            <ul className="list-disc list-inside space-y-2 text-surface-400">
              <li><strong className="text-surface-300">Code Vulnerabilities:</strong> Despite testing and review, the contract may contain undiscovered bugs that could result in loss of funds.</li>
              <li><strong className="text-surface-300">Shared Programs:</strong> Every private balance is held by one program (the note pool), and every venue market, turbo round and parlay pool by one vault of the venue program, so a flaw in one part could affect funds held for the others. Neither program has been audited.</li>
              <li><strong className="text-surface-300">Zero-Knowledge Circuit:</strong> Private actions are verified with a Groth16 proof. A flaw in the circuit or in its trusted setup, which on testnet comes from a single phase-2 contribution, could allow invalid spends.</li>
              <li><strong className="text-surface-300">Upgrades and Redeployment:</strong> The team holds the upgrade authority of both programs, veiled and veiled_venue (one key on devnet), and can deploy new code or a new program version. A new version may not carry over devnet balances or markets.</li>
              <li><strong className="text-surface-300">Owner Controls:</strong> The owner account can pause trading, change fees and minimum amounts, withdraw protocol fees and forfeited bonds from the treasury, withdraw parlay pool funds that open parlays do not need, and change the parlay limits.</li>
            </ul>
          </section>

          <section>
            <h2 className="text-lg font-semibold text-white mb-4">2a. Turbo Market &amp; Oracle Risk</h2>
            <p className="mb-3">
              Turbo rounds are 5-minute UP/DOWN markets on BTC, ETH and SOL. They carry risks beyond the prediction markets:
            </p>
            <ul className="list-disc list-inside space-y-2 text-surface-400">
              <li><strong className="text-surface-300">Keeper and Settlement:</strong> No one types in a price. A keeper opens a round every 5 minutes with the baseline read on chain from the round&apos;s Pyth price account, and anyone can settle it from the same account (a full update, confidence within 0.5% of the price, the close within 50% of the baseline). Pyth updates can be posted by anyone, so whoever settles first may choose among the real prices published inside the close window: 60 seconds after the close for SOL, 150 seconds for BTC. The keeper settles on the first update to keep that choice small. On devnet only SOL and BTC rounds run.</li>
              <li><strong className="text-surface-300">Oracle Dependency:</strong> A Pyth outage, a stale price account or a mispricing affects every round in that window. A round whose closing price cannot be read inside its close window cannot be settled; it can only be cancelled, and every stake is refunded.</li>
              <li><strong className="text-surface-300">No Dispute Window:</strong> Turbo rounds have no voting and no dispute period. Once the operator resolves a round, the outcome is final. Your recourse for suspected misbehavior is the public audit trail at /verify/turbo/:marketId and the bug bounty program.</li>
              <li><strong className="text-surface-300">Pool-Based Payouts:</strong> Winners split the stakes of both sides in proportion to their own stake, so your payout depends on how much others bet. If nobody bet on the winning side, the round is cancelled and every bet is refunded.</li>
              <li><strong className="text-surface-300">Late Resolution:</strong> The operator must resolve a round within 20 minutes of its deadline. If it does not, the operator can cancel the round, and after about 5.5 more hours anyone can. Every bet is then refundable, but your stake is locked until that happens.</li>
              <li><strong className="text-surface-300">Price Snapshot Divergence:</strong> The chart shows live prices streamed by the operator service. There can be a small gap between the closing price committed on chain and the last price you saw. The value stored in the contract is authoritative, not the dot on your chart.</li>
              <li><strong className="text-surface-300">Keeper Runway:</strong> The keeper pays the SOL fees and the rent of every new round (the rent comes back when the round is closed). If its account runs out of SOL, new rounds stop; an open round can still be settled or cancelled by anyone.</li>
            </ul>
          </section>

          <section>
            <h2 className="text-lg font-semibold text-white mb-4">2b. Parlay Risk</h2>
            <ul className="list-disc list-inside space-y-2 text-surface-400">
              <li><strong className="text-surface-300">All Legs Must Win:</strong> A parlay combines 2 to 4 legs. If any leg resolves to a different outcome, the whole stake is lost.</li>
              <li><strong className="text-surface-300">Inherited Resolution:</strong> Each leg follows its market&apos;s resolution, including votes, disputes, committee decisions and cancellations. A parlay with a cancelled leg is refunded only after every leg market is final, which can take until the last leg resolves.</li>
              <li><strong className="text-surface-300">Odds at Placement:</strong> Odds are fixed from the live market prices when the parlay is placed. Prices can move before your transaction lands; the minimum payout you confirm protects you, and the parlay fails rather than accept less.</li>
              <li><strong className="text-surface-300">Payout Pool:</strong> Winning parlays are paid from a pool funded by the operator. A new parlay is accepted only while the pool covers 110% of what open parlays are owed, and new parlays are refused when it does not. A contract flaw could still affect the pool.</li>
              <li><strong className="text-surface-300">Fee:</strong> 2% of the payout of a winning parlay goes to the protocol treasury.</li>
            </ul>
          </section>

          <section>
            <h2 className="text-lg font-semibold text-white mb-4">3. Blockchain &amp; Network Risk</h2>
            <ul className="list-disc list-inside space-y-2 text-surface-400">
              <li><strong className="text-surface-300">Testnet Risk:</strong> The Protocol is deployed on Solana devnet. Devnet tokens have no monetary value, and the network or the contract may be reset at any time.</li>
              <li><strong className="text-surface-300">Relayer Dependency:</strong> Private actions (trades, bets, parlays, redemptions, claims and withdrawals) are submitted by a relayer. If the relayer is offline, you cannot perform them until it returns. The relayer cannot change or redirect a transaction, because the proof binds it.</li>
              <li><strong className="text-surface-300">Network Congestion and RPC Outages:</strong> Busy or unavailable Solana RPC endpoints may delay or fail transactions.</li>
              <li><strong className="text-surface-300">Transaction Fees:</strong> Public calls from your wallet (deposits, market creation, votes, disputes) cost SOL in fees. Failed transactions may still cost fees. The relayer pays the fees and rent of private actions and charges for them in USDC, within the program&apos;s cap.</li>
              <li><strong className="text-surface-300">Network Upgrades:</strong> Solana protocol upgrades could affect the Protocol&apos;s behavior.</li>
              <li><strong className="text-surface-300">Finality:</strong> Blockchain transactions are irreversible. Once a transaction is confirmed, it cannot be undone.</li>
            </ul>
          </section>

          <section>
            <h2 className="text-lg font-semibold text-white mb-4">4. Market Risk</h2>
            <ul className="list-disc list-inside space-y-2 text-surface-400">
              <li><strong className="text-surface-300">Price Volatility:</strong> Share prices are set by the FPMM (Fixed Product Market Maker) and can change rapidly with trading activity.</li>
              <li><strong className="text-surface-300">Liquidity Risk:</strong> In markets with low liquidity, large trades suffer high slippage, so you may receive significantly less than expected.</li>
              <li><strong className="text-surface-300">Resolution Risk:</strong> Markets are resolved by bonded voting, not by an automated oracle. After trading closes anyone can vote on the outcome by posting a bond of 1 USDC, or 1% of the market&apos;s collateral if that is more. On devnet a vote is counted once at least 3 accounts have voted and the 30-minute vote window has passed, and the counted outcome can then be disputed for 30 minutes. A dispute bonds 3 times the vote&apos;s total bonds and sends the market to the resolution committee (within 24 hours at the latest). On devnet the committee is 3 keys held by the operator, any 2 of which decide; if it has not decided 24 hours after the market reached it, the market is cancelled and refunded. These values are read from the venue&apos;s config and change only through its timelock. The process is human-driven and may produce errors.</li>
              <li><strong className="text-surface-300">Voter Bond Risk:</strong> If you vote or dispute and your outcome does not win, your bond is lost: the losing bonds are shared among the winning side&apos;s voters and disputer in proportion to their bonds, and go to the treasury only when nobody bonded the winning outcome. The first voter on the winning outcome also receives the resolver reward (on devnet, half of the market&apos;s protocol fees).</li>
              <li><strong className="text-surface-300">Impermanent Loss:</strong> Liquidity providers face impermanent loss when prices move away from where they provided liquidity. LP value can fall as an outcome becomes more certain; on a 2-outcome market the pool can lose up to half of its liquidity.</li>
              <li><strong className="text-surface-300">Late Liquidity:</strong> Liquidity added to a lopsided market is spread in proportion to the pool&apos;s reserves, so most of it backs the outcomes traders expect to lose. If the favoured outcome wins, a late LP can get back far less than they deposited, and earlier LPs gain the difference.</li>
              <li><strong className="text-surface-300">LP Withdrawal Timing:</strong> Liquidity can only be withdrawn after the market resolves (after a short priority window for winners) or is cancelled.</li>
            </ul>
          </section>

          <section>
            <h2 className="text-lg font-semibold text-white mb-4">5. Fee Risk</h2>
            <p className="mb-3">The Protocol charges the following fees:</p>
            <ul className="list-disc list-inside space-y-2 text-surface-400">
              <li><strong className="text-surface-300">Buying shares:</strong> 1.0% in total: 0.5% protocol fee to the treasury and 0.5% to the market creator.</li>
              <li><strong className="text-surface-300">Selling shares:</strong> 2.0% in total: 0.5% protocol fee, 0.5% to the market creator, and 1.0% to liquidity providers (it stays in the market and is paid out when LPs withdraw).</li>
              <li><strong className="text-surface-300">Turbo bets:</strong> 0.5% of each bet, to the treasury.</li>
              <li><strong className="text-surface-300">Parlays:</strong> 2% of the payout of a winning parlay, to the treasury.</li>
            </ul>
            <p className="mt-3 text-surface-400">
              Market fee rates, minimum amounts and the resolution settings change only through a timelocked proposal (propose_config, then apply_config at least 10 minutes later on devnet, 72 hours on mainnet). The owner sets the parlay fee directly, but each ticket keeps the fee it was bought with; the turbo fee is fixed in the program.
            </p>
          </section>

          <section>
            <h2 className="text-lg font-semibold text-white mb-4">6. Stablecoin Risk</h2>
            <ul className="list-disc list-inside space-y-2 text-surface-400">
              <li><strong className="text-surface-300">USDC on Testnet:</strong> The Protocol supports USDC. USDC here is pm-AMM&apos;s devnet test token (mUSDC), obtained from pm-AMM&apos;s devnet faucet; it has no monetary value, and its mint is operated by pm-AMM, not by Veiled Markets.</li>
              <li><strong className="text-surface-300">De-peg and Issuer Risk:</strong> Stablecoins can lose their peg or be frozen by their issuer.</li>
              <li><strong className="text-surface-300">Withdrawals Go to Your Wallet:</strong> Solana has no account registration. A deposit is screened before your wallet signs it, and a withdrawal pays only the wallet the notes were deposited from (its USDC token account); the program refuses any other recipient.</li>
              <li><strong className="text-surface-300">Deposit First:</strong> A trade, bet or parlay spends only your private balance. If it is short, the app offers a separate deposit first, a public step your wallet signs; nothing is deposited inside the trade, which is sent only after you return to it. A deposit stays in your private balance until you use or withdraw it.</li>
            </ul>
          </section>

          <section>
            <h2 className="text-lg font-semibold text-white mb-4">7. Privacy &amp; Security Risk</h2>
            <ul className="list-disc list-inside space-y-2 text-surface-400">
              <li><strong className="text-surface-300">Note Key:</strong> Your private balance and positions can only be spent with your note key, which is derived from a message your wallet signs. If you lose access to your Solana wallet, you lose access to your notes. If your wallet cannot sign messages, or signs the same message differently each time, your private balance cannot be unlocked with it.</li>
              <li><strong className="text-surface-300">Key in Memory Only:</strong> The note key is held in the page&apos;s memory while your balance is unlocked and is never written to storage; locking, disconnecting or switching wallets wipes it, and a reload asks your wallet to sign again. Malware or a malicious extension that can read the page while it is unlocked could still take it.</li>
              <li><strong className="text-surface-300">Wallet Security:</strong> The security of your funds depends on the security of your wallet software and the device you use.</li>
              <li><strong className="text-surface-300">Privacy Limitations:</strong> The note pool hides which account holds which position, not the timing or size of transactions. A deposit followed shortly by a trade of the same amount can be linked. Deposits, withdrawals, votes and market creation are public. The relayer and RPC providers can see the IP address your requests come from.</li>
              <li><strong className="text-surface-300">Phishing:</strong> Always verify you are using the official Veiled Markets website. Phishing sites may try to obtain your wallet signature, which would reveal your note key.</li>
            </ul>
          </section>

          <section>
            <h2 className="text-lg font-semibold text-white mb-4">8. Regulatory Risk</h2>
            <p>
              The regulatory landscape for prediction markets and cryptocurrency is evolving and varies by
              jurisdiction. Changes in law or regulation could restrict or prohibit the use of the Protocol
              in your jurisdiction. You are responsible for understanding and complying with all applicable
              laws and regulations.
            </p>
          </section>

          <section>
            <h2 className="text-lg font-semibold text-white mb-4">9. No Guarantees</h2>
            <p className="mb-3">Veiled Markets does not guarantee:</p>
            <ul className="list-disc list-inside space-y-2 text-surface-400">
              <li>The accuracy of market probabilities or prices.</li>
              <li>The availability or uptime of the Protocol.</li>
              <li>The preservation of funds in all circumstances.</li>
              <li>Any specific return on investment.</li>
              <li>That the Protocol will be free from errors or vulnerabilities.</li>
            </ul>
          </section>

          <section>
            <h2 className="text-lg font-semibold text-white mb-4">10. Acknowledgment</h2>
            <p>
              By using Veiled Markets, you acknowledge that you have read and understood this Risk Disclosure,
              and that you accept all risks associated with using the Protocol. You agree that you are solely
              responsible for your own investment decisions and any losses that may result.
            </p>
          </section>
        </div>
      </main>

      <Footer />
    </div>
  )
}
