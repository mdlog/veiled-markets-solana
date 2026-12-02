# Veiled Markets on Solana — web design

Status: v1, 2026-12-02. Owner: workstream D (`web/`). Contracts this design serves: `docs/solana/PRD.md` (flows
F1–F11, trust model §6, demo §7) and `docs/solana/ARCHITECTURE.md` (§3 notes, §7 compliance, §8 HTTP API).

## 1. The one idea

**Two inks: the record and the hand.**

Everything on screen is one of two things, and the interface never lets you confuse them:

| | The record (public) | The hand (private) |
|---|---|---|
| What it is | What the chain prints for anyone: markets, prices, pool trades, deposits, withdrawals, every wallet's pm-AMM bets | What only you hold: your private balance, your positions, your history, your receipts |
| Light | **Daylight**: cold, flat, clinical. Nothing is softened. | **Lamplight**: warm gold, low, close. |
| Type | Mono for the facts (addresses, sizes, sides, times) — the ledger's own voice | Serif for your numbers, set larger and calmer |
| Surface | Ruled ledger panels with a hairline daylight edge and an `ANYONE CAN SEE` tag | Panels with a hatched gold *veil edge* and an `ONLY YOU` tag |
| Marker | Open-eye glyph | Veil glyph (a hatched half-disc) |
| When hidden | n/a — the record is never hidden | Anywhere the record would show your hand, it shows **the veil**: a hatched gold bar labelled `Veiled pool` |

**The signature moment (under 10 seconds, Radar).** Radar lists a live pm-AMM market's holders in daylight: full
wallet address, side, size, last move — the dossier anyone can pull. One row is different: a hatched gold bar where
the address should be, reading **Veiled pool**, with the aggregate size and `owners: not on chain`. A "Find the wallet"
button on that row tries — and returns the only answer the chain has: the signer was the relayer. The same trade a
user just made appears in their Portfolio in lamplight, with their own numbers. Two inks, one trade.

**The seam.** Wherever the record and the hand meet on one screen (trade panel, deposit, withdraw, receipts), a
vertical or horizontal hatched gold seam separates them, with the two tags on either side. Example: the trade
confirmation shows "What the chain will show" (daylight: `Veiled pool bought 212.4 YES on <market>; signer 7xK…relayer`)
beside "What only you see" (lamplight: `You hold 212.4 YES, avg 47.1¢`).

## 2. Direction

Dark, engraved, editorial — a private bank's ledger room at night, not a casino and not a cyberpunk terminal.
It builds on the Veiled brand from `frontend/` (ink black, ivory, veil gold, hatched veil, engraved orrery) and
lifts it to production:

- **Fewer, sharper effects.** The NEAR landing used glow, grain, beams and many reveals. Here the only atmospheric
  effects are one warm light pool behind the hero and the veil texture itself. No glows on buttons. Depth comes from
  hairlines and value steps, not shadows.
- **A second ink.** The NEAR brand had one accent (gold). Production needs the opposite of private to be visible too:
  daylight blue marks the public record. Gold is now *reserved* for privacy (and the primary action, which is
  always a private action), so its meaning never dilutes.
- **Type with a job.** Instrument Serif (display + your numbers), Instrument Sans (interface), JetBrains Mono (the
  record). The NEAR brand's DM Serif Display is replaced by Instrument Serif: finer, more editorial, and it pairs with
  the existing Instrument Sans by design.

## 3. Colour tokens

All values are CSS custom properties in `src/styles/tokens.css`, exposed to Tailwind in `tailwind.config.ts`.
Contrast ratios are WCAG 2.1 against the background named; AA body text needs 4.5:1, large text and UI 3:1.

### Surfaces

| Token | Value | Use |
|---|---|---|
| `--ink-0` | `#07080b` | page |
| `--ink-1` | `#0d0f14` | panel |
| `--ink-2` | `#13161d` | raised panel, table header, input |
| `--ink-3` | `#1b1f28` | hover, pressed, selected row |
| `--line` | `rgba(255,255,255,0.08)` | hairline |
| `--line-strong` | `rgba(255,255,255,0.14)` | control border, focus-adjacent |

### Text

| Token | Value | ink-0 | ink-1 | ink-2 | ink-3 | Use |
|---|---|---:|---:|---:|---:|---|
| `--ivory` | `#f3efe6` | 17.5 | 16.7 | 15.8 | 14.4 | headings, primary values |
| `--text` | `#c6cad2` | 12.2 | 11.7 | 11.0 | 10.0 | body |
| `--muted` | `#9097a3` | 6.8 | 6.5 | 6.2 | 5.6 | secondary text, labels |
| `--faint` | `#7f8693` | 5.4 | 5.2 | 4.9 | 4.5 | captions, metadata (never on anything lighter than ink-3) |

### The two inks

| Token | Value | ink-0 | ink-2 | Use |
|---|---|---:|---:|---|
| `--day` | `#8fc8ff` | 11.3 | 10.2 | public tag text, public frame edge, record highlights, exposure scan |
| `--day-dim` | `#6aa8e8` | 8.0 | 7.2 | public secondary, chart lines for the record |
| `--day-wash` | `rgba(143,200,255,0.07)` | — | — | public panel tint |
| `--lamp` | `#e2bd5e` | 11.1 | 10.1 | private values, primary action fill (ink-0 text on it: 11.1) |
| `--lamp-dim` | `#c9a84c` | 8.8 | 7.9 | veil hatching, private secondary |
| `--lamp-wash` | `rgba(226,189,94,0.07)` | — | — | private panel tint |
| `--veil-deep` | `#2a2413` | — | — | veil bar ground |

### Outcomes and states

| Token | Value | ink-0 | ink-2 | Use |
|---|---|---:|---:|---|
| `--yes` | `#2fd98c` | 10.9 | 9.9 | YES side, price up |
| `--no` | `#ff6670` | 7.0 | 6.4 | NO side, price down |
| `--warn` | `#f5b04a` | 10.7 | 9.7 | paused, expiring, devnet notice |
| `--danger` | `#ff6670` | 7.0 | 6.4 | errors (always with an icon and text, never colour alone) |

Rules: colour is never the only carrier of meaning. YES/NO always carry the word; public/private always carry the tag
text or the glyph with an accessible name; errors carry an icon and a sentence.

## 4. Typography

| Family | Source | Role |
|---|---|---|
| Instrument Serif (400, 400 italic) | `@fontsource/instrument-serif`, self-hosted, latin subset | display headlines; the user's own numbers (balance, position value) |
| Instrument Sans Variable (400–700) | `@fontsource-variable/instrument-sans` | interface and body |
| JetBrains Mono Variable (400–600) | `@fontsource-variable/jetbrains-mono` | the record: addresses, signatures, sizes in Radar, tags, overlines |

All fonts are self-hosted with `font-display: swap`; no third-party font requests. Numbers use
`font-variant-numeric: tabular-nums` everywhere amounts line up.

Scale (rem at 16 px root; display sizes are fluid):

| Token | Size / line-height | Family | Use |
|---|---|---|---|
| `display-xl` | clamp(2.75rem, 6.2vw, 5.25rem) / 1.0, -0.02em | serif | Landing headline |
| `display-lg` | clamp(2.25rem, 4.4vw, 3.5rem) / 1.05 | serif | page titles |
| `display-md` | 2rem / 1.1 | serif | private balance, section heads |
| `title` | 1.375rem / 1.3, 600 | sans | panel titles |
| `heading` | 1.0625rem / 1.4, 600 | sans | card titles, table titles |
| `body` | 1rem / 1.6 | sans | body |
| `body-sm` | 0.875rem / 1.5 | sans | dense UI, tables |
| `caption` | 0.8125rem / 1.45 | sans | metadata |
| `tag` | 0.6875rem / 1, 0.12em, uppercase, 600 | mono | visibility tags, overlines |
| `ledger` | 0.8125rem / 1.5, tabular | mono | Radar rows, addresses, signatures |

## 5. Space, layout, shape

- 4 px base. Scale: 4, 8, 12, 16, 24, 32, 48, 64, 96.
- Content max width 1240 px; gutters 20 px (mobile) / 32 px (≥ 640 px). App pages use a 12-column grid; Market detail
  is 8 + 4 (chart + trade panel), stacking below 1024 px with the trade panel first after the price header.
- Radius: 6 px controls, 10 px panels, full for pills and tags. Tags are square-cornered (2 px): they are stamps.
- Elevation: no drop shadows on panels. A panel is `ink-1` + 1 px `--line` + an inner top highlight
  (`inset 0 1px 0 rgba(255,255,255,0.03)`). Dialogs alone get a shadow (`0 24px 80px -24px rgba(0,0,0,0.8)`).
- Touch targets ≥ 44 × 44 px on mobile; ≥ 36 px tall controls on desktop.

## 6. Motion

| Rule | Value |
|---|---|
| Durations | 120 ms (press, hover), 200 ms (state change), 360 ms (panel enter), 900 ms (veil draw, once) |
| Easing | enter `cubic-bezier(0.16, 1, 0.3, 1)`; veil `cubic-bezier(0.65, 0, 0.35, 1)`; exit `ease-in` 160 ms |
| Signature motions | **Veil draw**: when a value becomes private (trade confirmed, unlock locked again) a hatched bar sweeps across it left→right. **Veil lift**: on unlock the bars over private values withdraw right→left, staggered 40 ms. **Exposure scan**: when Radar rows load, a single daylight line passes once down the table. |
| Live data | price changes flash the cell background for 900 ms (yes/no wash); no counters spinning |
| Progress | the proof progress bar is determinate and moves only on real worker messages |
| Reduced motion | `prefers-reduced-motion: reduce` removes every transform and sweep; state changes become instant; the veil is still drawn, without animation |
| Never | parallax, looping decorative animation on app pages, motion that delays input |

## 7. Iconography

lucide-react at 1.75 stroke, 16/20 px. Two custom glyphs: **Eye** (lucide `Eye`) for the record and **Veil** (an SVG
half-disc hatched at −45°) for the hand. Wallet icons come from the wallet itself (wallet-standard `icon`).

## 8. Components (`src/components`)

| Component | Notes |
|---|---|
| `VisibilityTag` | `public` (`ANYONE CAN SEE`, eye, daylight) · `private` (`ONLY YOU`, veil, lamp) · `relayer` (`RELAYER SIGNS`) |
| `RecordPanel` / `HandPanel` | the two frames: daylight edge + tag / veil edge + tag |
| `Seam` | hatched gold divider with both tags; horizontal on mobile |
| `Veil` | the hatched bar that stands in for hidden data; has an accessible label (`Veiled pool`, `Hidden until unlocked`) |
| `Address` | mono, middle-truncated, copy button, explorer link, optional `Veiled pool` / `Relayer` / `You` label |
| `Amount`, `Price`, `Countdown`, `Delta` | units always shown (`USDC`, `YES`, `¢`), tabular |
| `MarketCard`, `MarketRow`, `CuratedBadge`, `MarketStatus` | Markets grid / list |
| `PriceChart`, `DepthChart` | hand-built SVG (no chart library): price history; price impact vs size from pm-AMM math |
| `TradePanel` | side, amount, quote (avg price, shares, fee, min received), slippage, `ProofProgress`, receipt with the seam |
| `ProofProgress` | stages: prepare notes → build witness → prove (determinate %) → relay → confirm; each stage named |
| `UnlockGate` | the one `signMessage`, with what it does and doesn't do |
| `DepositDialog`, `WithdrawDialog` | screening step, caps, origin-wallet lock |
| `PositionsTable`, `HistoryList`, `BalanceCard` | Portfolio |
| `HoldersTable`, `WalletDossier`, `FindTheWallet` | Radar |
| `TrustTable`, `ControlList`, `StatusRow`, `LimitsList` | Trust & Safety |
| `Notice` | the one error/warn/info pattern: icon, what happened, what to do next, optional action |
| `EmptyState`, `Skeleton` | designed per surface (see §10) |
| `WalletButton`, `WalletDialog` | wallet-standard list, install links for Phantom, Solflare, Backpack, MetaMask |
| `AppShell`, `TopBar`, `MobileTabBar`, `Footer`, `ClusterBanner` | chrome |

## 9. Page map

| Route | Page | Primary job | Ink |
|---|---|---|---|
| `/` | Landing | Tell the story in one scroll: the problem (a live Radar teaser of a real market's holders), the turn (the same trade through Veiled), how it works, trust | both, seam in hero |
| `/markets` | Markets | Find a pm-AMM market: search, status, sort, curated filter; price, liquidity, ends | record |
| `/markets/:market` | Market detail | Price chart, depth, market facts, public pool activity; private trade panel | record + hand (seam on the trade panel) |
| `/portfolio` | Portfolio | Unlock, private balance, positions with live value, history, deposit, withdraw-to-origin, receipts | hand (deposit/withdraw show the record side too) |
| `/radar` | Radar | By market (holders) and by wallet (dossier); Veiled pool labelled; "Find the wallet" | record (veil rows) |
| `/trust` | Trust & Safety | Trust model table (PRD §6), compliance controls (A1–A5, B1), ceremony, audit, known limits, system status | neutral |
| `/verify` | Disclosure verifier | Paste or drop a receipt or history file; check against chain; show what it proves and what it doesn't | record |
| `/docs` | Docs | How it works, note scheme, fees, API, FAQ | neutral |

Global chrome: top bar (logo, Markets, Radar, Portfolio, Trust, wallet, cluster badge), a devnet banner, a
deposits-paused banner (F11) when the config says so, mobile bottom tab bar (Markets, Radar, Portfolio, More).

## 10. States (every surface designs all of them)

- **Loading:** skeletons in the shape of the content (rows, cards, chart frame). Never a lone spinner on a page.
- **Empty:** says what this is and the next step (e.g. Portfolio with no notes: "No private balance yet. Deposit USDC
  from this wallet; only this wallet can ever receive it back." → Deposit).
- **Error:** `Notice` with what happened in plain words, what to do next, and a retry or alternative. RPC rate limits,
  relayer down, proof failure, slippage, wallet declined signature, market expired, deposits paused, screening refused.
- **Locked (private):** private values show the veil with "Unlock to see"; nothing private is ever rendered blank or
  as zero before unlock.
- **Demo data:** when the data source is the mock, a persistent banner says so. Never silent.

## 11. Accessibility

- WCAG 2.1 AA: contrast per §3, visible focus (2 px lamp outline, 3 px offset), skip link, landmarks, one `h1` per page.
- Radix primitives for dialogs, tabs, popovers, tooltips (focus trap, Escape, aria).
- Live regions: proof progress (`role="progressbar"` with `aria-valuenow` and stage text), toasts (`aria-live="polite"`),
  errors (`role="alert"`).
- Tables are real tables with captions; truncated addresses carry the full address in an accessible name.
- Charts have a text summary (`<figcaption>`) and are `aria-hidden` for the drawing itself.
- Everything works by keyboard: trade panel, slippage, dialogs, Radar tabs, copy buttons.

## 12. Performance budget

- Landing and Markets: Lighthouse performance and accessibility ≥ 90 (mobile preset).
- Initial JS ≤ 120 KB gzip for the shell + Landing. Routes are code-split. The wallet adapter (`@solana/web3.js`) loads
  after first paint, not in the critical path. No chart library: charts are SVG.
- Self-hosted fonts, latin subsets only; hero headline does not wait for fonts.
- Devnet RPC: one `getProgramAccounts` for all markets (cached 30 s, paused when the tab is hidden); per-market holder
  reads only on demand.

## 13. Voice

Plain, short, specific; units on every number; no hype, no "military-grade". Say what is public before saying what is
private. Never call the product anonymous; say "nobody can link this position to your wallet", and state the limits
(small anonymity set, timing, devnet, unaudited) where they matter, not only on the Trust page.
