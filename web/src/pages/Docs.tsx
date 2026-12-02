import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { Page, PageHeader } from '@/components/AppShell'
import { CONSTANTS } from '@/config'

const SECTIONS: { id: string; title: string; body: ReactNode }[] = [
  {
    id: 'how',
    title: 'How it works',
    body: (
      <>
        <p>
          Veiled is a pool that trades on pm-AMM for its users. Your share of it is a set of <em>notes</em>: small
          commitments in a public Merkle tree, each with an encrypted memo only your keys can open. When a tree fills
          up the pool opens the next one; notes in closed trees stay spendable, and one private action spends notes of
          one tree.
        </p>
        <ol>
          <li><strong>Deposit.</strong> Your wallet sends USDC to the pool. The chain records the wallet and amount; the pool records a note bound to your wallet.</li>
          <li><strong>Unlock.</strong> Your wallet signs one fixed message. Your browser hashes the signature into a spending key and a memo key. Nothing is sent.</li>
          <li><strong>Trade.</strong> Your browser picks notes, builds a zero-knowledge proof that you own them, and hands it to the relayer. The program checks the proof, marks the notes spent, swaps on pm-AMM and adds your new notes. The relayer signs and pays; your wallet does not appear.</li>
          <li><strong>Withdraw.</strong> Same proof, but it reveals the wallet the notes came from, and the program pays only that wallet.</li>
        </ol>
        <p>
          <strong>Which markets.</strong> Private buys work in markets open for private trading: those Veiled curates,
          and external pm-AMM markets Veiled has vetted for resolver, liquidity and expiry, because an external market's
          creator resolves it. One private buy can put at most 10% of a market&apos;s liquidity into the swap. Selling
          and redeeming shares you hold always work.
        </p>
      </>
    ),
  },
  {
    id: 'notes',
    title: 'The note scheme',
    body: (
      <>
        <p>All hashes are Poseidon over the BN254 field, the same as the circuit and Solana&apos;s Poseidon syscall.</p>
        <pre>{`sk          = field(sha256(signature over the unlock message))
pk          = P(sk)
origin      = P(hi128(wallet), lo128(wallet))
ownerBlind  = P(P(pk, blinding), origin)
commitment  = P(kind, asset, sub, amount, ownerBlind)
nullifier   = P(sk, commitment)
memo        = AES-256-GCM(HKDF(sha256(signature), "memo-v2"), note)  (79 bytes)`}</pre>
        <p>
          The <code>origin</code> inside every note is why money can only go back to the wallet it came from: a
          withdrawal proof has to reveal it, and the program pays only that wallet.
        </p>
      </>
    ),
  },
  {
    id: 'fees',
    title: 'Fees',
    body: (
      <ul>
        <li><strong>pm-AMM fee:</strong> {CONSTANTS.swapFeeBps / 100}% of the USDC side of every swap, paid to the market creator and the pm-AMM DAO, as for any trader.</li>
        <li><strong>Relayer fee:</strong> a USDC amount per private action, bound into your proof and paid to the Veiled Treasury, which pays the Solana fees and rent for you. The program caps it (at most 1 USDC), and the cap can only change after a public delay. You never need SOL.</li>
        <li><strong>Deposits:</strong> a normal Solana transaction fee from your wallet.</li>
      </ul>
    ),
  },
  {
    id: 'api',
    title: 'Services API',
    body: (
      <>
        <p>The relayer and indexer expose a small HTTP API. Every endpoint is public and returns only what the chain already shows.</p>
        <pre>{`GET  /v1/config            program, cluster, fees, caps, paused flag
GET  /v1/markets           pm-AMM binary markets with price and liquidity
GET  /v1/markets/:market   detail and price history
GET  /v1/quote             expected output and fees for a trade
GET  /v1/tree?tree=&from=  one tree's leaves and encrypted memos
GET  /v1/tree/root?tree=   a tree's root, size and recent roots
GET  /v1/screen?address=   screening attestation
POST /v1/relay             submit a proven private action
GET  /v1/radar/market/:m   holders by wallet
GET  /v1/radar/wallet/:w   a wallet's positions
GET  /v1/health            indexer lag, relayer balance`}</pre>
      </>
    ),
  },
  {
    id: 'faq',
    title: 'Questions',
    body: (
      <dl>
        <dt>Is this anonymous?</dt>
        <dd>No. Deposits and withdrawals are public and screened. What is private is the link between your wallet and your positions.</dd>
        <dt>Can Veiled see my positions?</dt>
        <dd>No. Your keys exist only in your browser tab. The relayer sees a proof and the public effects of the trade.</dd>
        <dt>What if Veiled disappears?</dt>
        <dd>The program and the tree are on chain. Anyone can read the tree, rebuild your notes with your signature and submit withdrawals to the program.</dd>
        <dt>What if I lose access to my wallet?</dt>
        <dd>Then the balance is lost: the keys come from your wallet&apos;s signature and money can only return to that wallet.</dd>
        <dt>Why did my wallet ask me to sign twice?</dt>
        <dd>The first time you unlock, Veiled checks that your wallet signs the same message the same way every time. If it did not, your balance could not be recovered later.</dd>
      </dl>
    ),
  },
]

export default function Docs() {
  return (
    <Page>
      <PageHeader overline="Documentation" title="How Veiled works">
        The short version for traders, and enough detail to check our work. The limits are on the{' '}
        <Link to="/trust" className="text-day hover:underline">Trust page</Link>.
      </PageHeader>
      <div className="grid gap-10 lg:grid-cols-[14rem_minmax(0,1fr)]">
        <nav aria-label="On this page" className="lg:sticky lg:top-24 lg:self-start">
          <ul className="flex flex-wrap gap-2 lg:flex-col lg:gap-1">
            {SECTIONS.map((s) => (
              <li key={s.id}>
                <a href={`#${s.id}`} className="block rounded-ctl px-2 py-1.5 text-body-sm text-muted hover:bg-white/5 hover:text-ivory">{s.title}</a>
              </li>
            ))}
          </ul>
        </nav>
        <div className="max-w-3xl space-y-14">
          {SECTIONS.map((s) => (
            <section key={s.id} id={s.id} aria-labelledby={`${s.id}-h`} className="docs scroll-mt-24">
              <h2 id={`${s.id}-h`} className="mb-4 font-serif text-display-md text-ivory">{s.title}</h2>
              <div className="space-y-4 text-body text-text">{s.body}</div>
            </section>
          ))}
        </div>
      </div>
    </Page>
  )
}
