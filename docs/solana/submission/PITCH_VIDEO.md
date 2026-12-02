<!-- trace: idea="Veiled Markets on Solana: private positions on public Solana prediction markets (pm-AMM)" | event="Solana Foundation: Perps and Prediction Markets" | deadline="2026-12-08 21:00 UTC (re-checked on the live event page 2026-12-02 09:45 UTC)" | source=submission-packager -->
# Pitch video: shot list and narration (target 2:55, hard limit 3:00)

The rules set no video length. We use the limits that all five winners of the platform's previous event worked to:
3:00 for the pitch and 5:00 for the technical video (`docs/solana/research/01-judges-organizer.md` §4). Judges skim, so the
first 15 seconds must show the problem on screen, not a title card.

**Hard rule.** The wow beat (shots 6–7) must be **real devnet**: a real relayer-signed `transact` BUY on program
`DUq696…Ss4i`, with real pm-AMM shares moving into the pool. If the app shows the yellow `DEMO` banner ("private actions
run real proofs in your browser against a demo pool"), the take is unusable for shots 5–8. A judge who sees a simulated
private trade asks "is that live?", and the answer would be no. The program side is proven: on 2 Dec a deposit, BUY, SELL
and WITHDRAW ran on devnet, with the relayer as the only signer of the trades (`docs/solana/DEVNET.md`). That run was
scripted. Nobody has clicked the same path in the browser against the devnet service yet, so rehearse it before recording.

The narration runs at about 150 words a minute. Each shot's word count is shown so the total stays under 3:00.

## Before recording

- [ ] The devnet stack is live: the service is up with the relayer enabled (`bash scripts/devnet/run-service.sh`; it
  listens on `127.0.0.1:18790`), and `web/dist` plus the API are served on one origin by `scripts/deploy/serve-web.mjs`.
  `/v1/config` must show the program deployed, and the yellow DEMO banner must be gone. Recording locally is fine; judges
  need the public URL later (TODO(devnet): public demo URL).
- [ ] One **listed** market with liquidity and more than 6 hours to run. **Mind the buy cap.** Every private BUY,
  curated or not, is capped at 10 % of the market vault's USDC. The curated markets hold only 100 mUSDC, so they allow
  about 10 mUSDC per buy.
  - **Primary:** `aNn5LN8ttmxAymucEnAGMDrMDSHxACivXKJ5B25X71C`, "Sutli demo: SOL above $74 at 12-20 21:00 UTC?". It is
    external and listed after vetting. The vault held 480.2 mUSDC, so the cap is about 48 mUSDC and a 25 mUSDC buy fits.
    It ends 20 Dec, and it is the market in Radar screenshot 09, so Radar already shows several holders there.
  - Pick it for shots 2, 6 and 7 alike, so the Veiled pool row appears on the market you just traded.
  - Market sources: `docs/solana/DEVNET.md`.
- [ ] A fresh recording wallet (Phantom or Solflare) on devnet, with SOL for one deposit fee and ≥ 100 mUSDC. It must
  **not** be the admin, relayer or screening key.
- [ ] A Radar sample wallet with visible positions. The default is the top devnet holder `7Da24C…FWP1Z`
  (`VITE_RADAR_SAMPLE_WALLET`). TODO(devnet): confirm it still holds open positions on the recording day.
- [ ] Other people's deposits and trades already in the pool. Otherwise the explorer timing alone links your deposit and your trade,
  which undercuts the claim on camera. Deposit, then wait several minutes before the BUY.
- [ ] Warm up: open every route once, and run one proof so the 8.7 MB proving key sits in Cache Storage.
- [ ] Desktop at 1440 × 900 with the browser zoom at 110 %. Turn notifications off and hide the bookmarks bar.
- [ ] Keep the explorer tab for the BUY signature ready: `https://explorer.solana.com/tx/` + the signature + `?cluster=devnet`.
- [ ] Backup: record the whole flow once as a raw screen capture before the narrated take.

## Shot list

| # | Time | Screen (route, exact action) | Narration (spoken) | Real or simulated | Verified |
|---|---|---|---|---|---|
| 1 | 0:00–0:14 | `/radar` → **By wallet** → paste the sample wallet → **Look up**. The dossier fills in: open positions, value, the market list. Zoom on the wallet address and the position rows. | "This is someone's wallet on Solana. I didn't hack anything. Every prediction-market bet it holds, with side, size and value, is right here, read straight from the chain. Anyone can do this to you." (34 words) | Real devnet pm-AMM data | UNVERIFIED-IN-BROWSER |
| 2 | 0:14–0:30 | **By market** → pick a market with several holders. Slow scroll down the holder rows, each tagged `ANYONE CAN SEE`. | "Same for any market: every holder, every side, every size. So a known wallet gets copied within minutes, people trade against its size, and a bet on a sensitive question becomes public information about a person." (36 words) | Real devnet pm-AMM data | UNVERIFIED-IN-BROWSER |
| 3 | 0:30–0:40 | `/` hero: "Trade the market. Keep your hand." Cut to the "same trade, two ways" comparison. | "Veiled fixes that without building another exchange. It trades the same public pm-AMM markets for you, through one pool." (19 words) | — | UNVERIFIED-IN-BROWSER |
| 4 | 0:40–0:52 | Header **Connect** → the wallet. `/portfolio` → **Unlock** → the wallet's sign-message popup (no transaction) → the private balance panel appears. | "Connect, and sign one message. No transaction. My private keys are derived in this browser tab, and they never leave it." (21 words) | Real (wallet signature, keys in the browser) | UNVERIFIED-IN-BROWSER |
| 5 | 0:52–1:08 | **Deposit** 100 USDC → the screening step → approve in the wallet → confirmed. Cut to the explorer tab for the deposit: it shows the wallet and 100 USDC. | "Depositing is public on purpose. The chain sees my wallet and a hundred dollars going in. It is screened against risk lists and capped. That is the last time my wallet appears." (32 words) | **Must be real devnet** (path proven by the 2 Dec smoke-test deposit `25D91S…`) | UNVERIFIED-IN-BROWSER |
| 6 | 1:08–1:35 | `/markets/aNn5LN8ttmxAymucEnAGMDrMDSHxACivXKJ5B25X71C` → **Buy YES privately**, 25 USDC (under the ~48 mUSDC cap). Show the quote and the fee lines (pm-AMM 2 %, relayer fee capped, network rent). Click → the progress list: "Pick your notes … Prove in this browser … Check the proof … Relayer sends it". The receipt seam: **What the chain shows** next to **What only you see**. | "Now a private buy. My browser proves I own the funds, in about a second. A relayer submits it, and one Solana transaction verifies the proof, swaps on pm-AMM and records my position as an encrypted note. On the left, what the chain shows. On the right, what only I see." (51 words) | **Must be real devnet** (path proven by the 2 Dec smoke-test BUY `5Bf3SW…`, relayer the only signer) | UNVERIFIED-IN-BROWSER |
| 7 | 1:35–1:58 | **WOW.** Click the explorer link on the receipt. Highlight the single signer (the relayer) and scroll the account list: no user wallet. Then `/radar` on the same market: the hatched **Veiled pool** row → **Find the wallet** → "The signer was the relayer. No wallet on chain is linked to this position." | "Here is that trade on the explorer. One signer: the relayer. My wallet isn't anywhere in it. On Radar the shares belong to the Veiled pool. Find the wallet, and the trail ends at the relayer. Try it yourself." (39 words) | **Must be real devnet.** This is the beat the judges remember. | UNVERIFIED-IN-BROWSER |
| 8 | 1:58–2:10 | `/portfolio`: the position at live value in gold. Open **Withdraw**: the recipient is locked to the connected wallet. | "Only I see my position. And when I withdraw, the money can only go back to the wallet it came from. The proof enforces that." (25 words) | Real (reads the user's notes) | UNVERIFIED-IN-BROWSER |
| 9 | 2:10–2:35 | `/trust`: the trust table (Public, Relayer, Admin multisig, Screening, Market creator, User), then the controls A1–A5 and B1, then the badges `SINGLE-CONTRIBUTOR SETUP` and `UNAUDITED` and the "Devnet only" limit. | "This is private from the public, not from the law. Deposits and exits are public and screened, amounts are capped, and value can never move between people inside the pool. Deposits can be paused, withdrawals never. You can disclose any note to anyone. And we say what isn't done yet: one-person trusted setup, no audit, devnet only." (57 words) | — | UNVERIFIED-IN-BROWSER |
| 10 | 2:35–2:52 | `/` section "Why this works on Solana", or a title card with three lines: *one transaction per private action* · *BUY 954 bytes, 128-byte proof* · *~100k CU to verify a Groth16 proof*. | "Why Solana: the liquidity is already here, on pm-AMM. Verifying a zero-knowledge proof costs about a hundred thousand compute units, so the whole private trade fits in one transaction, and the relayer can afford to pay for it." (38 words) | — | UNVERIFIED-IN-BROWSER |
| 11 | 2:52–2:58 | End card: "Veiled. Public markets. Private positions." Below it the repo URL, "Devnet · unaudited", and the program ID. | "Veiled. Public markets, private positions." (5 words) | — | UNVERIFIED-IN-BROWSER |

Total narration: 357 words at about 150 words a minute is about 2:22 of speech, which fits 2:58 with the pauses on shots 6–7.

"Verified" stays `UNVERIFIED-IN-BROWSER` until someone has clicked the route on the live devnet build during a
rehearsal. Set a row to `browser` only after that.

## Numbers spoken and where they come from

| Spoken | Source |
|---|---|
| "about a second" to prove | `packages/sdk/README.md`: 823 ms for the first proof and 484 ms for the second in headless Chrome. The demo pool screenshot shows 1.1 s. |
| "one Solana transaction" | `solana/README.md`: `transact` performs verify, nullify, the pm-AMM CPI and the insert in one instruction |
| "about a hundred thousand compute units" | `solana/README.md`: "Groth16 verification (12 public inputs) is ~100k of every `transact`" |
| On-screen "954 bytes", "128-byte proof" | `solana/README.md`, transaction size table |

Do **not** say "anonymous", "untraceable" or "any market". External markets need listing first (F-05), and the trust model admits
timing correlation and a small anonymity set at launch.

## If something breaks while recording

| If this breaks | Symptom | Fallback |
|---|---|---|
| Relayer or API down | The trade panel shows an error with a next step | Re-run the take later. Do not switch to `?engine=mock` for shots 5–8. |
| `UnknownRoot` on a busy tree | Progress shows "Refreshing proof…" | Keep rolling: this is the F-03 fix working, and it re-proves on its own |
| Public devnet RPC rate limit (429) | Radar or markets fail to load | On 2 Dec the service ran on the public RPC and hit 429s (`DEVNET.md`). Set `HELIUS_RPC_URL`, re-run `bash scripts/devnet/run-service.sh` and reload. This needs the user's Helius key. |
| The market got delisted or expired | The Buy side is disabled with a reason | Backup: `Dk626NyxAHitMMHDojBeLqyguhkAErf4oXbR5QgeGPAs`, "Will Bitcoin dip to $55,000 by December 31, 2026?" (vault 455.6 mUSDC, so a 25 mUSDC buy fits). Or the curated `Fzkx1tzThrZHjUN6AHm98Nmks3QHCy6qzAjz2z7We6em`, which ends 8 Dec 10:00 UTC; buy at most ~10 mUSDC there. Three of the five external listings end by 4 Dec 08:00 UTC, so check what is still listed on the recording day. |
| The wallet popup lands on a second screen | Dead air | Record on one screen. Cut the wait in editing. |

## Rehearsal log (fill in after three passes)

- [ ] Pass 1: ___ s   [ ] Pass 2: ___ s   [ ] Pass 3: ___ s   (each must be ≤ 180 s)
- [ ] The final cut is ≤ 3:00, checked with the export's duration metadata.
