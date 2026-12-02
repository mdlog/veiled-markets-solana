# Veiled Markets on Solana — Product Requirements (v1)

Status: locked 2026-12-02. Event: Solana Foundation "Perps and Prediction Markets" (submissions close
2026-12-08 21:00 UTC). Positioning rationale: `POSITIONING.md` (Indonesian). Interfaces: `ARCHITECTURE.md`.
Evidence: `research/01–03`, spikes in `spikes/solana-zk` and `spikes/pmamm-cpi`.

## 1. One line

**Trade any Solana prediction market without showing your hand.** Markets, prices, pools, volume and resolution stay
public. Which wallet holds which position does not. Money only ever returns to the wallet it came from.

## 2. Problem and user

On Solana today every prediction-market position is readable by anyone: open an explorer, look up a wallet, see its
bets, size and timing. That makes a known wallet a target: its edge is copied within minutes, its size is traded
against, and a bet on a sensitive question becomes public information about a person.

**Primary user:** an active prediction-market trader whose wallet is already known (a top account on a leaderboard,
a fund, a public figure), who wants to keep trading on Solana's public liquidity without broadcasting every position.

**Secondary user:** a market creator who wants traders to be able to take positions privately in their markets
(Veiled lists curated markets and earns the creator half of the pm-AMM fee).

**Not the user:** anyone hiding funds from law enforcement. Deposits and exits are screened, amounts are capped, money
cannot move between people inside the pool, and users can disclose their own history (section 6).

## 3. Why Solana

- The liquidity is already here: the pm-AMM program runs the same code on devnet and mainnet, and dozens of builders
  create markets on it. Veiled settles every private trade against that same public liquidity.
- Zero-knowledge verification is cheap: Solana's alt_bn128 and Poseidon syscalls verify our Groth16 proof in about
  113k compute units, so the relayer can pay for every private trade and users never need SOL in a linked wallet.
- One transaction per private action (verify, nullify, swap, insert): measured at 0.64M CU typical, 0.91M worst case,
  979 bytes as a v0 transaction with one lookup table.
- Solana's own privacy stack (Helius Privacy Rings, Solflare Private Mode) hides balances; Veiled extends that to
  positions.

## 4. Scope of v1

### In scope
1. **Private balance:** deposit USDC (devnet: pm-AMM mUSDC) from a wallet; withdraw only back to that wallet.
2. **Private trading on any listed pm-AMM binary market** (Veiled-curated, or external markets vetted for resolver,
   liquidity and expiry): buy YES/NO, sell, redeem after resolution. One proof, one
   transaction, submitted by the relayer; the user's wallet never signs a trade.
3. **Market discovery:** every live pm-AMM binary market on the cluster, with price, liquidity, end time, and a
   "Curated by Veiled" badge for markets Veiled created.
4. **Curated markets:** Veiled creates markets on pm-AMM with a written resolution source; resolution is proposed by
   the AI resolver (signed receipt) and executed by the admin multisig.
5. **Portfolio:** private balance, open positions with live value, history, all decrypted locally from notes.
6. **Radar (the problem, made visible):** a public explorer of who holds what in pm-AMM markets, by wallet, read from
   chain. It shows what anyone can see about a normal wallet, and that Veiled positions appear only as the pool.
7. **Trust & Safety page:** trust model table, compliance controls, ceremony transcript, audit status, known limits.
8. **Selective disclosure:** per-note receipts and a full-history export (viewing key) the user can hand to anyone.
9. **Compliance controls (A1–A5 + B1, see ARCHITECTURE §7).**
10. **Operations:** admin multisig, deposit pause (exits never frozen), relayer and indexer health, runbook.

### Out of scope for v1 (roadmap, say so in the submission)
- Perps (same private account, Phoenix adapter: v2).
- Other venues and tokens; multi-outcome groups (pm-AMM groups); LP from private balance.
- Mainnet with real funds (gated on a multi-party ceremony, external audit and legal review).
- Turbo rounds and parlays from the NEAR version (crowded in this event).

## 5. Core flows and acceptance criteria

| # | Flow | Done when |
|---|---|---|
| F1 | Connect wallet (Phantom, Solflare, Backpack, MetaMask via wallet-standard) | Works on devnet with each listed wallet that exposes `signMessage` |
| F2 | Unlock private balance (one `signMessage`, no transaction) | Same wallet on another browser recovers the same notes; declining shows a clear error, never a silent fallback |
| F3 | Deposit | Screening attestation fetched; caps enforced on chain; note appears in Portfolio within 10 s of confirmation |
| F4 | Private buy | Proof built in a Web Worker with progress; relayer submits; explorer shows the relayer as signer and no user account; position appears in Portfolio |
| F5 | Private sell | Same as F4 in reverse; slippage protection; failure leaves the notes unspent |
| F6 | Redeem after resolution | Winning shares become private USDC; losing shares show as settled at 0 |
| F7 | Withdraw | Only to the origin wallet; screened; USDC arrives; balance note updated |
| F8 | Radar | For any pm-AMM market: holders by wallet with side and size; for any wallet: its positions; Veiled pool labelled |
| F9 | Disclosure | User exports a receipt for one note or a full history file; a verifier page checks it against chain |
| F10 | Curated market lifecycle | Admin creates market with source; AI resolver posts signed proposal; multisig resolves; settle + redeem work |
| F11 | Deposit pause | Guardian pauses deposits; trades/withdrawals still work; UI shows the state |

Non-functional: proof generation under 6 s on a mid-range laptop; every user-visible error has a plain-language
message and a next step; no secret leaves the browser; all amounts shown with units; mobile layout usable.

## 6. Trust model (what we promise and what we don't)

| Party | Sees | Can | Cannot |
|---|---|---|---|
| Public / explorers | Deposits and withdrawals (wallet, amount); every pool trade (market, side, amount, time) | Correlate by timing if a user trades right after depositing | Link a trade or a position to a wallet |
| Relayer | Same as public, plus request metadata (IP) | Delay or refuse to relay | Change the action, amount, fee or recipient (bound by the proof); steal funds |
| Admin multisig | Same as public | Pause deposits, list/delist markets for new buys, change caps; change fees or the screening key only after a public timelock (72 h on mainnet); upgrade the program; resolve curated markets | Freeze withdrawals instantly; take more than the capped fee; send fees anywhere but Treasury; spend user notes |
| Screening service | Depositing/withdrawing wallet | Refuse an attestation for a specific wallet (this can block that wallet's exit: the compliance trade-off) | See positions |
| Market creator (external markets) | Same as public | Resolve its market; trade against the pool like any counterparty | Touch notes; it can win your stake only the way any counterparty can, which is why external markets are vetted before listing |
| User | Own notes | Disclose any note or full history | Send value to another person inside the pool |

Known limits stated in the UI: small anonymity set at launch; pooled settlement is all-or-nothing per market; a
market that expires and is never resolved locks its shares until it resolves; timing correlation; single-contributor setup until
the ceremony completes; unaudited program; devnet only.

## 7. Demo (≤ 3 min pitch video, ≤ 5 min technical video)

1. Radar: pick a live pm-AMM market, show the top holder wallets and their bets ("this is what anyone sees").
2. Connect a wallet, unlock, deposit 100 USDC (screened, public).
3. Buy YES privately: progress of the proof, then the explorer link: signer is the relayer; Radar shows only "Veiled
   pool" for that trade. Challenge: "find the wallet".
4. Portfolio shows the position, live value; sell half; withdraw to the same wallet.
5. Trust & Safety page: one screen with what is private, what is public, who can do what.
6. Technical video: circuit, one-transaction CPI, CU numbers, compliance B1, tests.

## 8. Success metrics for the submission

- End-to-end flows F1–F11 pass on devnet, scripted and recorded.
- Program, circuit, SDK and services have automated tests in CI; numbers in the README match measured runs.
- README states plainly what is new during the hackathon (diff from tag `pre-solana-hackathon`).
