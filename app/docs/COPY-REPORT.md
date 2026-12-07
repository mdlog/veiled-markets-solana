# Copy report: the app's words and the Docs page, for Solana devnet (W8, Docs part)

> Record of the copy pass of 3 Dec 2026, kept as written.

Branch `port/copy`, from `solana` at 51ae394. Only the files the brief lists were edited; layout and class names are
kept (parity check: 0 violations; Docs keeps 100 of its 101 baseline `className` values, FAQ 20/20, How It Works 37/37).
Nothing renders the word NEAR in Docs, FAQ, How It Works or `index.html`; the remaining hits are code comments.

## What changed, per file

| File | Change |
|---|---|
| `app/index.html` | Title, description, `og:*` and `twitter:*` text now say "Private prediction markets on Solana" and "Live on Solana devnet"; "account" became "wallet". The Caddy / NEAR Connect comment now describes what serves the page: `scripts/deploy/serve-web.mjs` behind a Cloudflare Tunnel, which sends the file as built (no templating, no CSP header) and proxies `/v1/*`. The `csp-nonce` meta and `og:image` URL are unchanged (no runtime change); the comment says the app does not read the meta. |
| `app/src/pages/Docs.tsx` | Rewritten as the Solana devnet reference, same building blocks (sidebar groups, `SectionHeader`, `CodeBlock`, `Table`, `MethodList`, `Steps`, `Callout`, the Private/Public boxes, the closing call to action). The port's "this is still the NEAR reference" notice is gone; the header badge says "Solana devnet". 19 sections: Overview, Use the app, Architecture; Privacy model, Prediction markets, Resolution, Turbo rounds, Parlays, Token; Program instructions, Circuit, Services API (/v1), Devnet addresses; four recipes (read markets, read the note pool, quote a private trade, run it locally); Devnet deployment, Limits. NEAR-only sections (NEP-141 USDC, NEAR AI resolver, oracle operator API, near-cli calls, tick time) were dropped or replaced by their Solana counterpart. Venue features say "Deployed on devnet, not in the app yet" from `FEATURES`, so the text follows the flags. |
| `app/src/pages/FAQ.tsx` | Same categories and questions. Answers rewritten for Solana (wallets, SOL fees paid by the relayer, devnet, programs, Wallet Standard wallets). The `SOLANA_ANSWERS` override layer is folded into the answers; venue answers (LP, bonded resolution, disputes, committee, Turbo, parlays) are written for the day their flag is on and stay hidden or reduced to the pm-AMM part until then. "Admin multisig" became "admin" (devnet admin is one key). |
| `app/src/pages/HowItWorks.tsx` | Steps and protocol cards rewritten for Solana; each venue card carries its `FEATURES` flag, and a "Not in the app yet" card lists the flags that are off (parlays: "planned, not deployed yet"). |
| `app/src/components/PrivateStepText.tsx` | "Confirmed on NEAR." → "Confirmed on Solana."; the default line no longer says a deposit may need approval mid-trade (trades spend only the private balance; there is no auto top-up). |
| `app/src/components/landing/data.ts` | `GITHUB_URL` → `https://github.com/mdlog/veiled-markets-solana`. |
| `app/src/components/landing/Verify.tsx` | "Contract" → "Program"; relayer card says it pays Solana fees and rent; the source card names `mdlog/veiled-markets-solana` ("Circuit, programs, services and app, under the MIT license"); the Turbo-oracle card becomes the venue program card (or the pm-AMM card while venue markets are off); the ceremony line now says the three contributions came from one party. |
| `app/src/components/landing/Faq.tsx` | "Which account" → "Which wallet"; the resolution answer is Solana-true for both flag states (no oracle operator or audit log; committee = three operator-held keys; admin, not multisig). |
| `app/src/components/landing/Features.tsx` | Turbo card: rounds open and settle from a Pyth price account on chain (was: an oracle that logs prices). |
| `app/src/components/landing/Steps.tsx` | "one contract holds the pool, the markets and the AMM" → "the Veiled program holds the pool and trades the markets by CPI". |
| `app/src/components/landing/LandingFooter.tsx` | The "Oracle audit log" link (shown when Turbo is on; no such log on Solana) became a "Venue program" explorer link, shown when venue markets are on. |

## Sources behind each Docs section

| Section | Sources |
|---|---|
| Overview, Use the app | `docs/solana/ARCHITECTURE.md` §5, §7; `app/src/lib/solana/config.ts` (`FEATURES`, `USDC_FAUCET_URL`); `PrivateBalancePanel.tsx` and `FundsDialogs.tsx` labels; `packages/sdk/src/notes.ts`, `constants.ts` (`KEY_MESSAGE`); live `GET /v1/config` (deposit 1–1,000, 24 h cap 5,000) |
| Architecture | ARCHITECTURE §5, §8; `scripts/deploy/serve-web.mjs`; `docs/solana/DEVNET.md` smoke figures; commit 9de001f (venue smoke: 960 B, 223–247k CU) |
| Privacy model | ARCHITECTURE §3–§4, §7; `circuits/spend_v2.circom` header; NEAR-PORT kinds table; `solana/programs/veiled/src/constants.rs` (kinds, `MAX_MEMO`); Trust page tables |
| Prediction markets | ARCHITECTURE §5.2–5.3; `veiled_venue/REPORT.md` (actions, create bounds, pauses, fees); `veiled_venue/src/market_ops.rs` (`max_buy_bps` of reserves, LP withdraw only after resolve/cancel, `min_liquidity` on create and LP add); `scripts/devnet/venue-init.mts` (devnet values); live `GET /v1/venue/markets` (price formula checked against live reserves) |
| Resolution | REPORT.md state machine, resolution instructions, K-2 split, R-4; venue-init.mts; NEAR-PORT R-9; DEVNET.md on `solana` (committee 3 keys, quorum 2; bond floor 100 bps) |
| Turbo rounds | REPORT.md Turbo (instructions, open/settle rules, devnet windows); `veiled_venue/src/turbo/constants.rs`; DEVNET.md on `solana` (SOL and BTC feeds set, 300 s SOL rounds, keeper); `services/api/src/relayer/request.ts` (actions 1–11 only) |
| Parlays | NEAR-PORT N-33 to N-38, K-1; `veiled/src/constants.rs` (no action 14/15) |
| Token | ARCHITECTURE.md (the nullifier rent note), DEVNET.md (mUSDC mint) |
| Program instructions | `solana/programs/veiled/src/lib.rs`, `instructions/transact.rs` (`TransactArgs`, `PROOF_BYTES` 128), ARCHITECTURE §5–§6; `solana/programs/veiled_venue/src/lib.rs`, REPORT.md |
| Circuit | `circuits/build/MANIFEST.json`, `circuits/ceremony/RESULT.md`, `config.ts` `SETUP_LEVEL` (rendered live) |
| Services API | `services/api/src/app.ts` routes and params, `config.ts` rate-limit defaults, `VENUE-REPORT.md`, `packages/sdk/src/api/types.ts` (`RelayResponse`); example responses are real output of `GET /v1/quote`, `/v1/venue/quote`, `/v1/health` on 3 Dec 2026 |
| Devnet addresses | DEVNET.md (worktree and `solana` branch), cross-checked with live `GET /v1/config` |
| Recipes | Each script was run against `http://127.0.0.1:18790` on 3 Dec 2026; the outputs shown are those runs. Run-locally commands from `services/api/README.md`, `app/package.json`, `app/vite.config.ts` |
| Deployment, Limits | DEVNET.md config, Trust page limits, RESULT.md, `FEATURES` |

## Not verified, so left out

- How long a BTC/USD Turbo round is on devnet (only its 150 s close window is documented).
- The relayer's live rate limits (only the defaults in `config.ts` are given, marked as defaults).
- Whether the deposit dialog shows the buy cap or slippage in the UI; the copy only says you see the expected result.
- The AI resolver's role on Solana beyond drafting, review and source checks (no Solana vote path found): not described.

## Facts that differ from the brief, and changes needed outside my files

1. **Parlays are not deployed.** The brief lists them as deployed but off in the UI. The Veiled program defines no
   action 14/15 (`constants.rs`), kind 5 is reserved, and NEAR-PORT lists parlays as planned. The copy says
   "planned, not deployed".
2. **Turbo bets are not relayable.** `services/api/src/relayer/request.ts` accepts actions 1–11 only (also on
   `solana`). Docs says so while `FEATURES.turbo` is off.
3. **`app/src/pages/Trust.tsx`** (not mine): the "Admin multisig" row and "the admin multisig on chain" (lines 27,
   222, 375) while the devnet admin is a single key (`DcrXyn…`); line 83 says "multi-party phase-2 ceremony … (one
   honest contributor is enough)" and line 80 "Multi-party ceremony complete", but `circuits/ceremony/RESULT.md` says
   all three contributions came from one party and it is "not a multi-party ceremony with independent contributors".
   `app/src/components/solana/primitives.tsx:213` says "single-contributor setup", which is also out of date.
4. **`circuits/build/MANIFEST.json`** `setupNote` says "Multi-party phase-2 ceremony" (same issue).
5. **`app/public/og.png`** still reads "Private prediction markets on NEAR / Live on NEAR testnet /
   veiledmarkets.xyz", and `og:image` points at `https://veiledmarkets.xyz/og.png`. A new image is needed (asset,
   not in my files); I left the URL as is.
6. **`app/src/components/landing/Faq.tsx:69`**: "The docs cover the contract, the circuit and the relayer in detail."
   is a baseline line, and the file has no deletion budget left under the 90 % rule, so "contract" stays.
7. **`app/src/components/landing/data.ts`** still polls `TURBO_ORACLE_URL` for Turbo rounds and prices (NEAR oracle
   plumbing, runtime code). It only runs when Turbo is on; the Turbo worker should point it at the Solana source.
8. **`app/.env.example`** (not mine) still describes NEAR settings.
9. The worktree's `docs/solana/DEVNET.md` predates the 3 Dec committee, bond-floor, Turbo-feed and keeper rows; they
   were read from the `solana` branch.

## Gates

All pass (3 Dec 2026, after the last edit): `npx tsc --noEmit -p .` clean; `npx vitest run` 142/142; `npm run build`
exit 0; `npx playwright test smoke` 34 passed (system Chrome, `channel: 'chrome'`, Playwright's temporary profiles);
parity 0 violations; the NEAR grep finds comments only. Logs: `/media/mdlog/mdlog/build-cache/veiled-solana/wt/logs/copy-*.log`.
