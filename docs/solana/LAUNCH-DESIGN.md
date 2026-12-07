# Private crowd-seeded launch: design

Status: written as a design late on 5 Dec 2026 (UTC), when nothing was built, then built: live on devnet since the
`veiled_venue` upgrade at 00:19 UTC on 6 Dec ([DEVNET.md](DEVNET.md#crowd-seeded-launches-live-6-dec-2026-utc)). The
text below is the design as written; the update that follows says what was built and what was not, and short notes
mark where the build differs. Inspiration: Trueo's Launchpad (docs.trueo.com/proposal-funding).

> **Status update, 7 Dec 2026.** Built and live on devnet: the program's minimal cut through the alias (§4, §7), with
> `cancel_launch`; the SDK twin, builders and IDL; `GET /v1/venue/launches` and `GET /v1/venue/launches/:id`; the
> relayer's launch checks; the keeper's graduation every 15 s (`KEEPER_GRADUATE`, on by default); the Launching
> section, the launch page and pledge panel (with auto-tune), and Portfolio's withdrawal and exit. Proposing is built
> too: `POST /v1/venue/launches` (the relayer signs and pays `propose_launch`, rate-limited per IP and capped per day;
> services/api/README.md) and, on `/create`, "Launch with the crowd" beside "Fund it yourself" for Yes/No venue
> markets (§1 step 1). Not built: the dedicated action codes and the `veiled` upgrade (§4 target),
> `POST /v1/venue/launches/:id/graduate` (the keeper graduates instead), the launch quote route, the
> `/v1/relayer/fees` launch rows (a pledge is priced as a `turbo_bet`, a withdrawal or exit as a `turbo_claim`), and
> the indexer's launch events and pledge history. The devnet script's `propose` still works, with the team key.

**In one paragraph.** A proposed Yes/No market does not trade until the crowd funds it. Each pledge is private USDC
from the note pool on one side. The per-side totals set the opening odds and become the pool. When the total reaches
the proposal's threshold, anyone may graduate it. That creates an ordinary venue `Market` whose FPMM reserves open at
the pledged odds. Every pledger holds shares of their side plus a pro-rata slice of the pool's LP. A 5 % launch fee is
taken at graduation only. Anyone can withdraw a pledge at any time before graduation, so an unfunded launch costs
nothing but the relayer fee. The chain shows each pledge's side, amount and time, never the wallet behind it. Every
pledger on a side gets the same terms, whatever the order, so there is nothing to front-run. Nobody can see which
wallet seeded which side, so there is nobody to copy.

## 1. User flow and what each party sees

1. **Propose.** On `/create`, the creator writes the market. It passes the AI review and the market standards, and the
   metadata is posted to `POST /v1/venue/metadata` (stored only if it passes when `MARKET_STANDARDS=enforce`). The
   creator then picks "Launch with the crowd" instead of "Fund it yourself" and sets a threshold (≥ 100 USDC) and a
   funding window (1 h to 14 days). The API's relayer signs the public `propose_launch`, so the proposer's wallet
   never appears. The proposer gets no fee and no special rights; they can pledge like anyone else.
2. **Pledge.** On `/launch/:marketId`, a pledger picks an amount and a Yes/No split (a slider, or "auto-tune" to a
   target opening price). A split is two private actions: the Yes part and the No part, each a pledge on one side.
   Each action spends a USDC note and mints a launch note `(kind, market_id, side)` of the pledged amount.
3. **Withdraw (any time before graduation).** The pledger spends the launch note and gets a USDC note back 1:1, with
   no fee except the relayer's. This is also the refund path after the funding deadline or an admin `cancel_launch`.
4. **Graduate.** Once the gross total reaches the threshold and each side holds at least 5 %, anyone may call
   `graduate_launch` before the deadline. The keeper does it within seconds, and the app's relayer route is the
   fallback. The Market is created at the opening odds and trades like any other venue market. (Built: the keeper
   graduates within a crank of 15 s; the relayer route is not built, so the fallback is anyone sending
   `graduate_launch` themselves.)
5. **Exit (after the market is final).** Once the market is resolved (after the winner-claim priority window, 0 s on
   devnet) or cancelled, one private action spends the launch note. It pays, in USDC, the note's shares at the
   result (or the refund ledger, if cancelled) plus its LP slice.

| Party | Sees |
|---|---|
| Proposer | The launch, the same as everyone. No link to their wallet on chain; the API sees their IP when the metadata is posted, as for any market today. |
| Pledger | Their own pledges (from their notes), the totals, the implied opening odds, a preview of their position, and after graduation its value and their exit. |
| Anyone (chain, app, API) | The launch's terms; the per-side gross totals and implied odds; each pledge's and withdrawal's side, amount and time; the graduation numbers (fee, reserves, opening price); each exit's amount. |
| Operator (relayer) | The IP of every relay request (as today), never a wallet. The deposit that funded a note is public by design. |

**Public on chain:** the `Launch` account (terms, `pledged[YES/NO]`, status), every `Leaves`/`LaunchPledged` event
(side, amount, slot), the graduated `Market`. **Private:** which wallet made a pledge, a wallet's total across
pledges, whether two pledges came from the same person, and which notes a wallet holds.

**Privacy limits, stated in the UI:**
- Amounts are public per pledge. A whale's 5,000 USDC Yes pledge is visible as one large pledge, unattributed. Others
  can follow its direction, but they cannot follow the wallet into later markets.
- The anonymity set is small on devnet. A deposit (public: wallet and amount) followed minutes later by a pledge of
  the same size links them. The pledge panel warns about this when the amount equals a recent deposit; pledging from
  an existing balance, in rounder amounts and later, helps.
- A split pledge is two transactions seconds apart, so it reads as one pledger's 37/63 split, still without a wallet.
- Pledges have no slippage (everyone gets the average), so a large late pledge can tilt the opening price; §8.

## 2. On-chain design

All new code lives in one module, `solana/programs/veiled_venue/src/launch/` (`mod.rs`, `constants.rs`, `state.rs`,
`math.rs`, `instructions.rs`, `execute.rs`, `events.rs`), laid out like `evidence/` and `parlay/`. Errors are appended
to `VenueError` (never reordered). No existing account size or instruction argument layout changes.

### 2.1 Accounts

**`Launch`**, PDA `["launch", market_id u64 LE]`, 190 B (`8 + Launch::INIT_SPACE`), with rent ≈ 0.0022 SOL on mainnet
(about half that on devnet), paid by whoever proposes (the relayer through the API). `market_id` is the first field,
at byte offset 8 where `Market.id` sits, so `veiled`'s `venue::market_id_of` reads the note asset unchanged.

| Field | Type | Meaning |
|---|---|---|
| `market_id` | u64 | `derive_market_id(metadata_hash)`: the id the graduated Market gets |
| `bump`, `status` | u8, u8 | `LAUNCH_FUNDING` 1, `LAUNCH_GRADUATED` 2, `LAUNCH_CANCELLED` 3 (expiry is read from the clock, never written) |
| `metadata_hash` | [u8; 32] | bound at propose; the Market inherits it |
| `close_ts`, `resolution_deadline` | i64, i64 | the Market's times, checked at propose with MKT_CREATE's bounds |
| `funding_deadline` | i64 | pledges and graduation stop here |
| `threshold` | u64 | gross micro-USDC needed to graduate |
| `pledged` | [u64; 2] | gross pledged per side (Yes, No) now; frozen at graduation |
| `pledge_count` | u32 | PLEDGE actions so far (informational) |
| `proposer` | Pubkey | the payer of `propose_launch` |
| `created_at`, `graduated_at` | i64, i64 | |
| `launch_fee` | u64 | booked at graduation |
| `reserved` | [u8; 32] | zero, for later fields |

**`Market`** (472 B, unchanged size). Carve `launch_lp_rate: [u32; 2]` from `Market.reserved: [u8; 8]`. It holds the
LP units per pledged micro-USDC of each side, × `LP_RATE_ONE` (1e8), and is `[0, 0]` on every market that did not
come from a launch. An exit then needs only the Market. The cost is the last 8 reserved bytes of `Market`, so its
next field would need a side account.

Constants (`launch/constants.rs`): `LAUNCH_SEED = b"launch"`, `LAUNCH_FEE_BPS = 500`, `LAUNCH_MIN_SIDE_BPS = 500`,
`LAUNCH_MIN_PLEDGE = 1_000_000`, `LAUNCH_MIN_THRESHOLD = 100_000_000`, `LAUNCH_MIN_FUNDING = 3_600`,
`LAUNCH_MAX_FUNDING = 14 * 86_400`, `LP_RATE_ONE = 100_000_000`.

### 2.2 Instructions

| Instruction | Path | Who | Effect |
|---|---|---|---|
| `propose_launch(LaunchParams { metadata_hash, close_ts, resolution_deadline, funding_deadline, threshold })` | public | any payer | Accounts: `payer` (signer), `config`, `launch` (init), `market` (the future PDA, read), `system_program`. Creates `Launch`. Refused when `PAUSE_CREATE`; when the hash is zero; when the Market PDA has data (MKT_CREATE got there first); when `funding_deadline − now ∉ [1 h, 14 d]`; when `close_ts < funding_deadline + CREATE_CLOSE_MIN_DELAY` or `close_ts − now > CREATE_CLOSE_MAX_DELAY`; when the resolution delay falls outside MKT_CREATE's bounds; or when `threshold < max(LAUNCH_MIN_THRESHOLD, creation_fee × BPS / LAUNCH_FEE_BPS)`, so the launch fee always covers the creation fee. |
| LAUNCH_PLEDGE | private (`execute`) | a note holder | USDC in (already in the vault); `side ∈ {1, 2}`, `amount_in ≥ LAUNCH_MIN_PLEDGE`, `min_output == 0`, `extra` empty; `FUNDING`, `now < funding_deadline`, not `PAUSE_CREATE`. `pledged[side] += amount_in`; `minted = amount_in`. |
| LAUNCH_WITHDRAW | private | a launch-note holder | Launch units in, the same micro-USDC out. Allowed while `FUNDING` (before or after the deadline) or `CANCELLED`; refused once `GRADUATED`. `pledged[side] −= amount_in`. Never paused. |
| `graduate_launch()` | public | anyone (permissionless) | Accounts: `payer` (signer), `config`, `launch` (mut), `market` (the PDA, created with `crate::pda::create_pda`, so pre-funded lamports cannot block it), `system_program`. Requires `FUNDING`, `now < funding_deadline`, not `PAUSE_CREATE`, `Σ pledged ≥ threshold`, and each side ≥ `LAUNCH_MIN_SIDE_BPS` of the total. Builds the Market (§2.3) and emits `MarketCreated` (so the indexer and `/v1/venue/markets` list it with no change) and `LaunchGraduated`. |
| LAUNCH_EXIT | private, against the **Market** | a launch-note holder | Settles on use (`instructions::resolution::settle`), then requires `launch_lp_rate != [0, 0]` and a final market. Pays the shares part plus the LP part (§2.4). Never paused. |
| `cancel_launch()` | public | admin | `FUNDING` → `CANCELLED`: the backstop for a launch that breaks a standard; pledgers withdraw in full. |

Events (`launch/events.rs`, `emit!` like the rest of the venue): `LaunchProposed`, `LaunchPledged { launch, side,
amount, pledged }`, `LaunchWithdrawn`, `LaunchGraduated { launch, market, gross, net, launch_fee, reserves }`,
`LaunchCancelled`, `LaunchExited { market, side, units, shares_paid, lp_paid }`.

### 2.3 Graduation: opening price and the FPMM from the pledges

No new curve math. The venue's FPMM (`veiled_fpmm::fpmm_buy`, `try_sell`, `add_liquidity`, `prices_bps`) prices any
reserves. For two outcomes `p_YES = r_NO / (r_YES + r_NO)`, so the opening odds are set exactly by the ratio of the
reserves. `market_ops::create` makes even reserves; a new `market_ops::seed_launch` then overwrites them. In u128,
floors throughout:

```
Y, N  = launch.pledged                    A = Y + N            (gross)
fee_s = veiled_fpmm::fee(S, LAUNCH_FEE_BPS) for S in {Y, N}    launch_fee = fee_Y + fee_N
Y' = Y − fee_Y,  N' = N − fee_N,  A' = Y' + N'
market_ops::create(m, id, bump, 2, A', launch_fee, hash, close_ts, resolution_deadline, now, slot)
    → market_credits = A', protocol_fees = launch_fee, total_lp = founder_lp = A'
market_ops::seed_launch(m, Y', N'):
    reserves = snap_reserves = [N', Y', 0, 0]          → opening p_YES = Y'/A' ≈ Y/A
    outcome_shares     = [Y', N', 0, 0]                the pledgers' shares, held inside their launch notes
    outcome_collateral = [Y'²/A', N'²/A', 0, 0]        their worth at the opening price (the T-1 refund ledger)
    trader_collateral  = refunds_owed = Σ outcome_collateral
    lp_half            = [A'/2, A' − A'/2]             each side owns half the pool
    launch_lp_rate[s]  = lp_half[s] · LP_RATE_ONE / S  (S gross; ≤ 9.5e8 since each side is ≥ 5 %, fits u32)
```

This is Trueo's split mapped onto the venue's FPMM. A Yes pledge of `x` keeps `x` Yes shares, and the matching `x` No
goes into the pool (`r_NO = Y'`). **Solvency:** at graduation `market_credits = reserves[k] + outcome_shares[k]` for
both outcomes (`N' + Y' = A'`). Every buy, sell and LP add keeps or grows `market_credits − (reserves[k] +
outcome_shares[k])` (by the creator and LP fees: the venue's FPMM invariant). So every winning share and every LP unit
stays covered. **Fairness:** each side's LP half is worth `2Y'N'/A' / 2` at the opening price. A pledge's shares plus
its LP slice are worth its net pledge at that price (up to rounding), whatever the side and the order.

**Worked example** (threshold 100). A pledges 40 Yes, B 25 No, and C 40 at 25 % Yes (10 Yes + 30 No), so Y = 50,
N = 55 and the opening price is 47.6 % Yes. Fee 2.50 + 2.75 = 5.25; Y' = 47.5, N' = 52.25, A' = 99.75; reserves
[52.25, 47.5]. A holds 38 Yes shares and 39.9 of the 99.75 LP units. With no trading after the launch, A gets 58.9 if
Yes wins and 19.0 if No wins. At 47.6 % that is worth 38.0 = 0.95 × 40. This becomes an exact LiteSVM and SDK vector.

### 2.4 A pledger's position, and why it stays one note

`spend_v2` mints one note per action, and its change note keeps the input's `(kind, asset, sub)`. So one action cannot
turn a pledge into a shares note and an LP note. Two claim actions would each need a public per-pledge account to stop
a double claim of one component, and they would link each claim to its pledge. v1 therefore keeps the whole position
inside the launch note and pays it out once the market is final:

```
shares(u)    = floor(u · (BPS − LAUNCH_FEE_BPS) / BPS)          (same for both sides)
lp(u, s)     = floor(u · launch_lp_rate[s] / LP_RATE_ONE)
resolved:    market_ops::redeem(m, s, shares(u)) if s == winner, else 0
cancelled:   market_ops::refund(m, s, shares(u))                (skipped when refund_pro_rata(...) is 0)
then         market_ops::lp_withdraw(m, LP_FOUNDER, lp(u,s), 0, now, m.resolved_at, cfg.winner_claim_priority)
             (skipped when lp_withdraw_split(...) pays 0, since lp_withdraw refuses out == 0)
pay_usdc(total), VenueResult { minted: total, usdc_out: total }
```

Partial exits work (the change note keeps the rest). **No over-claim:** Σ floor(0.95·u) ≤ floor(0.95·S) ≤ S − fee_S =
S', and Σ floor(u·rate) ≤ S·rate ≤ lp_half. All rounding is down, against the pledger, so the last exit of a side
never fails. Dust (≤ 1 micro-unit per exit) stays in the market.

**What v1 gives up:** a pledger cannot sell their shares before the result. The LP part is locked until the result
anyway, as every venue LP is today. v2 (later) can unbundle at graduation with a per-pledge `Pledge` PDA (like
`EvidenceItem`) and a two-unit note: one claim mints a kind-6 shares note, the other a founder kind-3 LP note. After
that, every existing exit applies.

### 2.5 Fees and rounding

- **Launch fee:** 5 % of each side, floored with `veiled_fpmm::fee`, the rounding every venue fee uses. It is taken
  only at graduation. It is booked into the new market's `protocol_fees`, as MKT_CREATE books the creation fee, so
  half pays its voters (`resolver_reward_bps`) and half reaches Treasury through `withdraw_fees`. No new fee path.
- **Creation fee:** not charged separately. `propose_launch` requires `threshold × 5 % ≥ creation_fee`, so a launched
  market's fee pot is never smaller than a created one's. An expired launch pays nothing.
- **Creator fee** (0.5 % of trades): `founder_lp = A'` makes every pledger's LP the founder class, so the creator fee
  goes to the pledgers pro rata to their LP, never to a wallet. A later LP_ADD gets regular units and no share of it.
- **Relayer fees:** a pledge, withdrawal or exit creates no account and costs what a trade costs (0.05 USDC on
  devnet). The relayer also pays the `Launch` rent at propose and the `Market` rent at graduation (1,545,000 lamports
  on devnet); Treasury's half of the launch fee covers both. (Built: the relayer pays the `Launch` rent, 818,850
  lamports on devnet, when it proposes through the API; the `Market` rent is paid by whoever sends `graduate_launch`,
  which is the keeper key.)

### 2.6 Failure paths

| Case | What happens |
|---|---|
| Threshold not reached by `funding_deadline` | Graduation is refused; every pledge is withdrawn 1:1 (LAUNCH_WITHDRAW); no fee. |
| Threshold reached but one side < 5 % | Graduation is refused ("needs more No"); pledging goes on until the deadline. |
| Nobody graduates in time (keeper down) | Same as not funded: full refunds. |
| Someone MKT_CREATEs the same metadata hash first | `propose_launch` refuses (`market_exists`). After a propose, the relayer refuses that MKT_CREATE (`launch_exists`). A direct one cannot be stopped on chain (MKT_CREATE never sees the Launch), so graduation fails and pledgers withdraw; the admin may `cancel_launch`. |
| Metadata breaks a standard | The API never proposes it (no stored row → `metadata_unknown`; with enforce, no `standards_checked_at` → `metadata_not_checked`). One proposed directly: hidden by `VENUE_HIDDEN_MARKETS` (the launch's market id), pledges refused by the relayer, `cancel_launch` by the admin. After graduation it is a market like any other: the admin cancels it before any bonded vote and exits refund through the ledger. The launch fee is kept, as the creation fee is today. |
| Dust | Pledges below 1 USDC are refused. Floors leave ≤ 1 micro-unit per exit in the market. |
| Paused | `PAUSE_CREATE` stops propose, pledge and graduate. Withdraw and exit are never paused (D-8). |

## 3. Interactions

- **Market standards:** a launch exists only for metadata that passed. Same rule and same limit as MKT_CREATE: the
  program does not enforce it, and anyone can propose an unlisted launch directly; the API simply never lists it.
- **Evidence pots and parlays:** none before graduation, since both need a `Market` (`open_evidence_pot` reads it;
  `set_parlay_leg` writes it). After graduation the admin opens a pot or approves a leg as for any market.
- **Turbo:** unrelated, except for the minimal cut's alias (§7).
- **AI opening forecast** (`components/solana/OpeningPrice.tsx`): not needed. The crowd sets the price. The panel can
  show the AI forecast as a reference next to the slider.

## 4. Two ways into `execute`

**Target (dedicated codes, needs a `veiled` upgrade).** `ACTION_LAUNCH_PLEDGE = 18`, `ACTION_LAUNCH_WITHDRAW = 19`,
`ACTION_LAUNCH_EXIT = 20`, `KIND_LAUNCH = 8`, in both programs' `constants.rs`. `veiled` changes are confined to its
action table:

- `is_venue_action` becomes 5..=20, and `venue_spends_usdc` gains 18.
- In `instructions/transact.rs`, `precheck` requires side ∈ {1, 2} for 18–20.
- The spent class is `(KIND_BALANCE, 1, 0)` for 18 and `(KIND_LAUNCH, market_id, side)` for 19–20.
- In `venue_action`, `out_kind` is `(KIND_LAUNCH, side)` for 18; 19–20 mint USDC through the default arm.
- No remaining accounts: the venue account is the Launch for 18–19 and the Market for 20; both carry the id at
  offset 8.

**Alias (minimal cut, venue-only upgrade).** `veiled` derives kind/asset/sub from the action code and the venue
account's id alone. TURBO_BET (12) already spends USDC for `(4, id, side ∈ {1, 2})` with `min_output == 0`, and
TURBO_CLAIM (13) spends it for USDC. So `handle_execute`'s turbo arm dispatches on the account's discriminator:

- TurboRound → `execute_turbo`.
- Launch → pledge (12) or withdraw (13).
- Market with a non-zero `launch_lp_rate` → exit (13). Anything else is refused.

A launch note is then `(4, market_id, side)`. Round assets and market ids are disjoint 63-bit hashes, so they never
collide in practice. Launches made under the alias keep working after the dedicated codes ship.

## 5. Off-chain

**API (`services/api`).**
- `src/venue/program.ts`: `decodeLaunch`, plus the regenerated venue IDL.
- `src/venue/state.ts`: `readLaunch`, and `launches()` via `getProgramAccounts` filtered on the discriminator,
  cached 5 s.
- `src/relayer/venue.ts`: `checkVenueShape` and `checkVenueChain` gain launch checks (in the alias, inside the
  `checkTurboRelay` branch). They check that the launch is funding and not hidden, side 1/2, the minimum pledge, and
  the deadline margin; for an exit, a final market and the priority window. New `VENUE_ERRORS` entries.
- `src/relayer/relayer.ts`: `/v1/relayer/fees` rows `launch_pledge`, `launch_withdraw`, `launch_exit`.
- `src/app.ts` routes:
  - `GET /v1/venue/launches?status=funding|graduated|expired|cancelled`, and `GET /v1/venue/launches/:id`. Each view
    has `market_id`, `address`, metadata, status, `pledged_yes`/`pledged_no`, `threshold`, `progress_bps`,
    `open_yes_bps = Y·10⁴/A`, deadlines, `can_graduate` with a reason, `standards`, and after graduation the market
    link. The detail adds the public pledge history.
  - `POST /v1/venue/launches` (propose): relayer-signed, rate-limited like `/v1/markets/:market/register`, with the
    standards rule above. Built: `{metadata_hash, close_ts, resolution_deadline, funding_deadline, threshold}`, every
    refusal checked before sending (the metadata stored, checked, not hidden and Yes/No; no market or launch of it;
    §2.2's bounds with a 120 s land margin on the funding window; creation not paused), then
    `RATE_LAUNCH_PROPOSE_PER_HOUR` per IP and `RELAYER_LAUNCH_PROPOSALS_PER_DAY` for all.
  - `POST /v1/venue/launches/:id/graduate`: relayer-signed when eligible.
  - `GET /v1/venue/quote?action=launch_pledge|launch_exit`.
- `src/indexer/parse.ts` and `src/db/migrations.ts`: the six `Launch*` events into a `venue_launch_events` table, for
  the history.

Built of the API list: the decoder, the reads, the relay checks, the list and detail routes (without the pledge
history) and the propose route. Not built: the fee rows, the graduate route, the quote and the indexer table.

**Keeper (`services/keeper/src/venue.ts`).** Every 15 s: call `graduate_launch` for each eligible launch (the keeper
key pays the Market rent). Built as `services/keeper/src/launches.ts`, which reads every Launch from the chain itself,
so an API outage does not hold a graduation back.

**SDK (`packages/sdk`).**
- `src/constants.ts`: `ACTION.LAUNCH_*`, `KIND.LAUNCH`.
- `src/venue/ids.ts`: `launchPda(marketId)`.
- New `src/venue/launch.ts`, the pure bigint twin of `launch/math.rs`: `graduation(yes, no)`, `pledgeShares(u)`,
  `pledgeLp(u, rate)`, `exitPayout(market, side, units, cfg, now)`, plus the preview functions below.
- `src/wallet.ts` `planTransact` accepts the launch actions (the alias needs nothing new: TURBO_* with the launch
  market id as asset).
- `src/program/instructions.ts`: `LAST_VENUE_ACTION = 20`.
- `src/venue/instructions.ts`: `proposeLaunchIx`, `graduateLaunchIx`, `cancelLaunchIx` in
  `VENUE_PUBLIC_INSTRUCTIONS`.
- `src/program/venue-idl.ts` regenerated (`solana/scripts/sync-sdk-idl.sh`); `src/program/venue-events.ts`
  decoders.

**App (`app/`, behind `FEATURES.launches` in `src/lib/solana/config.ts`).**
- `pages/Dashboard.tsx`: a "Launching" section of cards showing the question, a progress bar (`pledged / threshold`),
  the implied opening odds and the time left.
- New `pages/Launch.tsx` (route `/launch/:marketId` in `App.tsx`, linking to `/market/:id` once graduated) with
  `components/solana/LaunchPledgePanel.tsx`:
  - inputs: amount, a Yes/No split slider, and auto-tune to a target;
  - a preview: "the opening price moves from 47.6 % to 51.0 % Yes", the shares on each side, the LP slice, the 5 %
    fee, and the payout if Yes or No wins with no later trading;
  - a "Pledge privately" button (1–2 proofs) and "Withdraw".
- `pages/CreateMarket.tsx`, step "Timing & liquidity": the launch option (threshold, funding window). Built: radio
  cards "Fund it yourself" / "Launch with the crowd" (`components/create/LaunchChoice.tsx`, rules in
  `lib/create/crowd-launch.ts`); the review shows the funding terms and "Propose launch", which posts the metadata,
  calls the route and opens `/launch/:marketId` with the transaction and an invitation to pledge first.
- `lib/solana/positions.ts`: launch notes as positions, valued with `lp-math.ts`, with "Exit" once final.

Preview math (`lib/solana/launch.ts`, on top of the SDK twin), with `Y, N, A` the current gross totals, `a` the
amount and `s` the Yes share of the split:

```
p1      = (Y + a·s) / (A + a)                                         opening Yes price after this pledge
auto(t) = clamp((t·(A + a) − Y) / a, 0, 1), t clamped to [5 %, 95 %]  split that opens at target t
lpShare = a·s / (2·(Y + a·s)) + a·(1−s) / (2·(N + a·(1−s)))           your share of the pool
ifYes   = 0.95·(a·s + lpShare·(N + a·(1−s)))
ifNo    = 0.95·(a·(1−s) + lpShare·(Y + a·s))                           no later pledges or trades assumed
```

**Devnet script.** New `scripts/devnet/venue-launch.mts`, run with
`node scripts/devnet/run.mjs venue-launch propose|pledge|graduate|status|exit`. It posts the metadata through the
API, proposes, deposits for three demo wallets made for the run, makes four private pledges (one of them a split), and
graduates. It then checks that the relayer-signed transactions name no demo wallet, as `evidence-agent` does, and
prints the opening price against Y/A.

## 6. Tests

**LiteSVM** (`solana/tests/tests/launch.rs`, venue-direct with a test caller as in `evidence.rs`; `launch_transact.rs`
through `veiled` with the prover):

- **propose:** every bound in §2.2; the 190 B layout with the id at offset 8.
- **pledge:** side 0/3, below 1 USDC, after the deadline, on a graduated or cancelled launch, paused, `min_output ≠ 0`
  or non-empty `extra`; the totals and `minted = amount`.
- **withdraw:** during funding, after the deadline, after cancel, refused after graduation, works while paused.
- **graduate:**
  - refusals: below the threshold, a side under 5 %, after the deadline, paused;
  - works when the Market PDA was pre-funded;
  - the exact Market fields of §2.3; `prices_bps` within 1 bp of Y'/A'; `MarketCreated`;
  - the book identity vault = Σ market books + Σ pot balances + Σ funding launches' `pledged`.
- **exit:**
  - before final, refused; resolved Yes (Yes pledgers get shares and LP, No pledgers LP only); cancelled (each pledger
    gets 0.95 × pledge less dust);
  - buys, sells and LP_ADD between graduation and the result, then exits in every order: all succeed and dust ≤ the
    exit count;
  - a non-launched market, or the Launch account after graduation, refused;
  - the §2.3 worked example as a fixture.
- **alias regressions:** a real turbo round still bets and claims; TURBO_BET on a Market is refused; a launch note
  cannot claim against a TurboRound (asset mismatch in `veiled`).
- **through `veiled`:** PLEDGE mints `(4|8, id, side)` of the measured amount; WITHDRAW and EXIT mint USDC; V1–V4
  hold; the side is bound by `extDataHash`.

**SDK** (`packages/sdk/test/venue-launch.test.ts`): graduation and exit vectors exported by the Rust test to
`test/vectors/launch.json` must match the twin exactly; preview and auto-tune properties (a pledge at `auto(t)` opens
at t ± 1 bp); the planner's kinds; builders against the IDL; event decoding.

**API:** `test/relayer-launch.test.ts` (shape, chain checks, hidden launch, standards on propose with enforce on and
off, fee rows) and `test/venue-launch-routes.test.ts` (list, detail, graduate route, cache). In
`test/indexer-venue.test.ts`, the launch events.

**App:** `src/lib/solana/launch.test.ts` (preview, clamp, copy), a render test for the Launching section.

As built, the API tests are `test/relayer-launch.test.ts`, `test/venue-launches.test.ts` (list and detail) and
`test/venue-launch-propose.test.ts` (the propose route); there is no graduate route or indexer table to test. The
keeper has `test/launches.test.ts`. The app has the Launching section's render test
(`components/LaunchingSection.test.tsx`) and also tests the pledge panel, the launch page and the create page's choice
(`components/solana/LaunchPledgePanel.test.tsx`, `pages/Launch.test.tsx`, `components/create/LaunchChoice.test.tsx`).

## 7. Effort, minimal cut, upgrade, risks

Hours for one strong engineer who knows this codebase:

| Part | Full design | Minimal cut |
|---|---|---|
| Venue `launch/` module, dispatch, events, errors | 7 | 5 (no events table, `cancel_launch` kept) |
| `veiled` action table + its tests | 3 | 0 (alias) |
| LiteSVM tests | 6 | 3 (~12 cases + one prover path) |
| SDK twin, planner, builders, IDL, vectors | 4 | 1.5 (twin + IDL; planner unchanged) |
| API routes, relay checks, quote, fees, indexer, tests | 8 | 1.5 (relay branch + `GET /v1/venue/launches`) |
| Keeper graduation crank | 1.5 | 0 (the script graduates) |
| App: Launching section, launch page, pledge panel, create option, positions | 9 | 1 (read-only Launching section) |
| Devnet script, upgrade, smoke, demo run | 3.5 | 2 |
| Docs (README, ECONOMICS, ARCHITECTURE §12, `Docs.tsx`) | 1.5 | 0.5 |
| **Total** | **≈ 43** | **≈ 14** |

**Minimal cut.** Venue-only upgrade through the alias (§4): Launch, `propose_launch`, `graduate_launch`,
`cancel_launch`, pledge, withdraw and exit. Pledges and proposals go through the devnet script; the app shows the
Launching section read-only. It drops the dedicated codes, the pledge panel and auto-tune, the create-page option,
the API propose and graduate routes, the indexer history, and the keeper crank. Honest estimate: **about 14 hours,
not 12**. Adding the pledge panel makes it about 17.

**Devnet upgrade.**
1. Build the SBPFv3 ELF (`solana/scripts/build.sh`) and record its sha256.
2. `node scripts/devnet/run.mjs venue-admin pause create`. This also freezes launches.
3. Extend the venue ProgramData (1,016,616 B) if the ELF outgrows it: 65,536 B, as on 5 Dec.
4. `node scripts/devnet/run.mjs upgrade-program venue <so>`, with the buffer checked against the sha256.
   - The full design also upgrades `veiled` here (extend + `upgrade-program veiled`).
5. Run `venue-smoke.mts`, a turbo bet and claim (alias regression), and a parlay quote.
6. Deploy the API and the web with the new IDL.
7. Run `venue-launch.mts` once end to end.
8. `venue-admin unpause create`. Record the signatures in `DEVNET.md`.

As run on 6 Dec (UTC): create was paused at 00:03, the ProgramData was extended by 81,920 B, not 65,536 B, at 00:04
(`wS7z4j…`), and the upgrade landed at 00:19 ([DEVNET.md](DEVNET.md#crowd-seeded-launches-live-6-dec-2026-utc) has
the upgrade and the first launch). The loader then trimmed the ProgramData to the new ELF and its header, so step 3's
1,016,616 B is out of date: it was 1,095,933 B on 7 Dec, after a second upgrade for Chainlink feeds.

## 8. Risks

1. **Time.** Two days before the deadline the minimal cut needs a full uninterrupted day, plus a live upgrade of the
   venue, which holds every venue market's USDC. A dispatch bug in the alias could break turbo; the regression tests
   and step 5 above guard it.
2. **New market state.** A market born with shares outstanding and uneven reserves is new to every reader: API views,
   volume and holders stats, and the parlay depth. The solvency argument (§2.3) needs its invariant test before
   anything ships.
3. **Late-pledge tilt.** A pledge moves the opening price with no slippage. A large last-minute pledge can tilt it and
   then trade against the new pool, and the LP loss is shared by every pledger. The pledger does hold the tilted side
   at that price. A per-pledge cap is useless with anonymous pledges; v2 could require the price to hold for N minutes
   at the threshold before graduation.
4. **Withdrawal griefing.** Withdrawing just before the threshold can stall a launch. It costs the griefer relayer fees
   and harms nobody's funds.
5. **Locked position.** Pledgers cannot sell before the result (§2.4). Trueo lets them; the v2 unbundling fixes it.
6. **Leakage.** Small anonymity set; public amounts; deposit-to-pledge timing; split pledges seen as one pledger.
7. **Alias confusion.** A kind-4 note that is not a turbo stake. The app and API must map it by its asset, and turbo
   pages must ignore unknown kind-4 assets.
8. **Operator cost.** The relayer pays two rents per launch (Launch, then Market). Spam proposals are limited by the
   API's rate limit and the standards gate, not on chain.
9. **Reserve exhausted.** `Market.reserved` is used up by `launch_lp_rate`.

**Recommendation.** Build the minimal cut only if one engineer can start by 7 Dec 06:00 UTC with nothing else
assigned. Stop and keep it a design if the venue module and its LiteSVM tests are not green by 7 Dec 20:00 UTC,
before any devnet upgrade. Otherwise present this document as the next feature, linked from the README roadmap.
(Overtaken: the minimal cut was built and upgraded on devnet early on 6 Dec, and most of the full design followed
the same day; see the status at the top.)
