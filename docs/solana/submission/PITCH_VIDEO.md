# Pitch video: shots and narration (target 2:55, hard limit 3:00)

- **Why 3:00.** The rules set no video length. We use the limits that the winners of the platform's previous event
  worked to: 3:00 for the pitch, 5:00 for the technical video (`docs/solana/research/01-judges-organizer.md` §4).
- **The first 15 seconds.** Judges skim, so they must show the problem on screen, not a title card.
- **Where it is recorded.** Every shot comes from the live site, https://veiled.mdloglabs.org, or from the Solana
  Explorer on devnet.
- **Feature status.** It comes from the README's [What works today](../../../README.md#what-works-today) table.
  Today the app shows the private pm-AMM flow, so the venue appears on the explorer in shot 9. **TODO(ui):** once
  `FEATURES.venueMarkets`, `turbo` or `parlays` is on at the live site, replace shot 9 with the app screens in the
  alternative below.
- **Pace.** About 150 words a minute. Each shot shows its word count.

## Hard rules

- **Shots 5–8 must be real devnet.** That means a relayer-signed `transact` on `DUq696…Ss4i`, with real pm-AMM shares
  moving into the pool.
  - If the app shows the yellow DEMO banner, the take is unusable for these shots. A receipt that reads "simulated
    (demo pool)" is unusable too.
  - The program side is proven: the 2 Dec smoke test ran a deposit, BUY, SELL and WITHDRAW on devnet, with the relayer
    as the only signer of the trades (`docs/solana/DEVNET.md`).
  - That run was scripted. The app's live devnet click-through is not recorded in the repo yet (`app/PORT-REPORT.md`
    §2). **Rehearse it in the browser before recording.** TODO(ui)
- **Words we never say:** "anonymous", "untraceable", "audited", "mainnet", "users" (we have none outside the team),
  or "any market". Private BUYs are allowed only on listed markets.

## Before recording

- [ ] **The live site is on the real engine.** Open https://veiled.mdloglabs.org/v1/config. It must show
  `"deployed": true` and the relayer enabled, and the app must show no DEMO banner.
- [ ] **A recording wallet** (Phantom or Solflare) on devnet.
  - It must not be the admin, relayer, keeper or screening key.
  - It needs a little devnet SOL for the deposit fee.
  - It needs ≥ 50 mUSDC: after unlocking, **Get test mUSDC** on Portfolio asks pm-AMM's devnet faucet (`/faq`).
- [ ] **The market for shots 2 and 6–7.** Use the same market in both, so the Veiled pool row appears on the market
  you just traded.
  - **Primary:** `aNn5LN8ttmxAymucEnAGMDrMDSHxACivXKJ5B25X71C`, "Sutli demo: SOL above $74 at 12-20 21:00 UTC?". It is
    external and listed after vetting, and ends 20 Dec. On 2 Dec 22:41 UTC its buy cap was 75.06 mUSDC, so a 25 mUSDC
    buy fits.
  - **Backups:** `Dk626NyxAHitMMHDojBeLqyguhkAErf4oXbR5QgeGPAs`, "Will Bitcoin dip to $55,000 by December 31, 2026?"
    (cap 45.56 mUSDC). `4CRMG7k2KGLTT6mLBi8iNzqqixwFvmLgkCVucJigJm27`, "SOL above $72.39 on Dec 31 4PM ET" (cap
    25 mUSDC; buy ≤ 20).
  - **Check on the day.** Read the listed markets and caps from `/v1/markets?listed=true` on the recording day.
- [ ] **A Radar sample wallet with open pm-AMM positions.** Pick a holder from **By market** on the primary market. Do
  not use a team wallet you would mind showing.
- [ ] **Space the deposit and the trade.** If the pool sees no other activity, explorer timing alone links your
  deposit to your trade, which undercuts the claim on camera. Deposit, then wait several minutes before the BUY.
- [ ] **Warm up.** Open every route once and run one proof, so the proving key is cached.
- [ ] **Capture setup.** 1440 × 900, browser zoom 110 %, notifications off, bookmarks bar hidden.
- [ ] **Tabs for shot 9.** The live API page https://veiled.mdloglabs.org/v1/venue/markets (it lists the 4-outcome
  market `F1FZPkdJbYH7rWZsmRKvkeZZfV73rg4HbSuTRmeEVQyT`), then explorer tabs, each with `?cluster=devnet`:
  - the private MKT_CREATE `4wsCs3GykS2jptLEmKAVvnSKeAnwN6zXzY21mmQJ37VcJ1KS1wDnpvexYWcb6aevN91tg9EsR5KLwGRq7Bc2k4Zr`
    (it created the 2-outcome market `9fjasR…`);
  - the parlay buy `4TsygrGiqw4Zg85RRMjAu8mAE4qkaMA4yfyC137KdCohMCQXMCSFU8PqEGJGVqvPqe4EhNy5b1V6xWe64PJT6fav`;
  - the keeper `DVss8NtavX2i5JPUYmjZqpHdvrHyGLE728vFBM6jQo3r`, whose transaction list shows the rounds it opens and
    settles.
- [ ] **Backup take.** Record the whole flow once as a raw screen capture before the narrated take.

## Shots

| # | Time | Screen (route, exact action) | Narration (spoken) | Source |
|---|---|---|---|---|
| 1 | 0:00–0:14 | `/radar` → **By wallet** → paste the sample wallet → **Look up**. The dossier fills in: open positions, value at current prices, the market list. Zoom on the wallet and the position rows. | "This is someone's wallet on Solana. I didn't hack anything. Every prediction-market bet it holds, with side, size and value, is right here, read straight from the chain. Anyone can do this to you." (34) | Real devnet pm-AMM data |
| 2 | 0:14–0:28 | **By market** → the primary market. Scroll the holder rows, each tagged **Anyone can see**. | "Same for any market: every holder, every side, every size. A known wallet gets copied, people trade against its size, and a bet on a sensitive question becomes public information about a person." (33) | Real devnet data |
| 3 | 0:28–0:36 | `/` hero: "Predict freely. Bet privately." | "Veiled keeps the market public and your position private, through one zero-knowledge pool." (13) | — |
| 4 | 0:36–0:47 | **Launch app** → connect the wallet. `/portfolio` → **Unlock private balance** → the wallet's sign-message popup (no transaction). | "Connect, and sign one message. No transaction, no fee. My private keys are derived in this tab and never leave it." (21) | Real wallet signature |
| 5 | 0:47–1:02 | **Deposit** 50 → the screening step → approve in the wallet → **Deposit confirmed**. Cut to the explorer for that deposit: the wallet and the amount are visible. | "Depositing is public on purpose. The chain sees my wallet and fifty dollars going in, screened against risk lists and capped. That is the last time my wallet appears." (29) | **Real devnet**. The path was proven by the 2 Dec deposit `25D91S…` |
| 6 | 1:02–1:27 | `/market/aNn5LN8ttmxAymucEnAGMDrMDSHxACivXKJ5B25X71C` → **Trade privately** → Buy YES, 25. Show the quote and fee lines. Click **Buy YES privately** → the progress list: "Selecting notes … Prove in this browser … Check the proof … The relayer submits it … Confirming". Then the receipt: **What the chain shows** next to **What only you see**. | "Now a private buy on a pm-AMM market. My browser proves I own the funds, in about a second. A relayer submits it, and one Solana instruction verifies the proof, swaps on pm-AMM and records my position as an encrypted note. Left: what the chain shows. Right: what only I see." (51) | **Real devnet**. The path was proven by the 2 Dec BUY `5Bf3SW…` |
| 7 | 1:27–1:48 | **The key beat.** Open the explorer link on the receipt. Highlight the single signer, the relayer `WryP7s…`, and scroll the account list: no user wallet. Then `/radar` → **By market** on the same market: the **Veiled pool** row → **Find the wallet** → "No wallet on chain is linked to this position." | "Here is that trade on the explorer. One signer: the relayer. My wallet isn't in it. On Radar the shares belong to the Veiled pool. Find the wallet, and the trail ends at the relayer. Try it yourself." (38) | **Real devnet**. This is the shot judges remember |
| 8 | 1:48–1:58 | `/portfolio`: the position at live value. Open **Withdraw**: **Recipient (fixed)** shows the connected wallet. | "Only I see my position. When I withdraw, the money can only go back to the wallet it came from. The proof enforces that." (24) | Reads the user's own notes |
| 9 | 1:58–2:22 | Three quick cuts. (a) https://veiled.mdloglabs.org/v1/venue/markets in the browser: zoom on the 4-outcome market `F1FZPk…` and its `outcomeLabels` (SOL, BTC, ETH, None). Then the MKT_CREATE `4wsCs3…` on the explorer: the relayer is the only signer. (b) The keeper `DVss8N…`: its list of turbo round transactions every 5 minutes. (c) The parlay buy `4Tsygr…`: the relayer is the only signer. Caption: "On chain on devnet; coming to the app". TODO(ui) | "The same pool runs a whole venue that we built this week. Private market creation with up to four outcomes. Five-minute turbo rounds on SOL and BTC, settled from Pyth on chain. Parlays against a house pool. Each one is relayer-signed, with no wallet in sight. They are live on devnet and arriving in the app now." (57) | Real devnet: DEVNET.md; README "What works today" |
| 10 | 2:22–2:44 | `/trust`: the trust table, the controls A1–A5 and B1, "Ceremony complete (one party, not yet public)", **Not audited.**, and the "Devnet only" limit. | "This is private from the public, not from the law. Deposits and exits are public and screened, and value never moves between people inside the pool. And we say what isn't done: a one-party setup, no audit, devnet only, and our own keys on the dispute committee." (47) | `app/src/pages/Trust.tsx`; README "Known limits" |
| 11 | 2:44–2:55 | End card: "Veiled. Public markets. Private positions." Below: the demo URL, the GitHub URL, "Devnet · unaudited · one-party ceremony", the program ID `DUq696…Ss4i`. | "Built on pm-AMM, on Solana. Veiled: public markets, private positions." (10) | — |

**Total narration:** 357 words, about 2:23 of speech, which fits 2:55 with the pauses in shots 6–7 and 9.

**Alternative shot 9, once the flags are on.** TODO(ui)
- **What to record.** In the app: `/create` with a 3-outcome market, a private UP bet on `/turbo` (SOL), then the
  parlay slip.
- **Keep the narration.** Change only the last sentence to "All of it in the same app."
- **Only what is live.** Use only routes whose `FEATURES` flag is on at the live site on the recording day.

## Numbers spoken and where they come from

| Spoken | Source |
|---|---|
| "about a second" to prove | `packages/sdk/README.md`: 823 ms for the first proof and 484 ms after that, in headless Chrome |
| "one Solana instruction" | `solana/programs/veiled/src/instructions/transact.rs`; README "How it works" |
| "up to four outcomes" | `solana/programs/veiled_venue/REPORT.md` (2–4 outcomes); the market `F1FZPk…` has 4 |
| "Five-minute turbo rounds on SOL and BTC, settled from Pyth on chain" | `docs/solana/DEVNET.md` turbo feeds (300 s rounds); `services/keeper/README.md`; `/v1/venue/rounds` |
| "our own keys on the dispute committee" | `docs/solana/DEVNET.md` (committee: 3 operator-held keys, quorum 2); NEAR-PORT R-9 |

## If something breaks while recording

| If this breaks | Symptom | Fallback |
|---|---|---|
| Relayer or API down | The trade panel shows an error with a next step | Re-take later. Never switch to `?source=mock` or `?engine=mock` for shots 5–8 |
| A proof goes stale on a busy tree | Progress shows "Refreshing proof…" | Keep rolling: the app rebuilds the proof, and nothing is spent in between |
| Public devnet RPC rate limit (429) | Radar or markets fail to load | The services use the public RPC unless `HELIUS_RPC_URL` is set (`DEVNET.md`). Wait and reload, or ask the user to set the key and restart. TODO(user) |
| The market expired or was delisted | The buy side is disabled with a reason | Use a backup market from the checklist |
| The wallet popup opens on a second screen | Dead air | Record on one screen and cut the wait in editing |

## Rehearsal log

- [ ] Pass 1: ___ s   [ ] Pass 2: ___ s   [ ] Pass 3: ___ s   (each ≤ 180 s)
- [ ] The final cut is ≤ 3:00, checked from the export's duration metadata.
- [ ] Uploaded; the URL is in `FORM.md`. TODO(video)
