# Economics

Who pays, who earns, and where the operator's money comes from, as the programs and services run on devnet today.
Devnet runs the mainnet rules with toy USDC (mUSDC). Each section names where its rule lives, so a number here can be
checked against the code. The parameters that differ between devnet and mainnet are listed at the end.

## Who pays and who earns

| Participant | Pays | Earns | Enforced by |
|---|---|---|---|
| Trader | 0.5 % protocol + 0.5 % creator fee on every buy and sell, 1 % LP fee on a sell, a relayer fee per action | Winning shares redeem at 1 USDC | `veiled_venue` (`market_ops.rs`) |
| Market creator | A 5 USDC creation fee and the opening liquidity (at least 10 USDC) | The whole creator fee, through the founder LP class; the LP fee on sells; the liquidity back at the end, less the cost of the price move | `market_ops.rs` `create`, `lp_withdraw_split` |
| Later LP | The liquidity it adds | Its share of the pool and of the sell fees; never the creator fee | `lp_withdraw_split` |
| Launch pledger | Its pledge, a relayer fee per pledge, withdrawal and exit, and at graduation a 5 % launch fee on each side | Shares of its side and a slice of the founder LP (so a share of the creator and LP fees), paid out once the market is final; a pledge withdrawn before graduation comes back whole | `launch/` (`math.rs`, `execute.rs`), `market_ops.rs` `seed_launch` |
| Launch proposer | Nothing: the relayer signs and pays `propose_launch` | Nothing | `POST /v1/venue/launches` |
| Voter | A bond: max(1 USDC, 1 % of the market's collateral) | Bond back, a pro-rata share of the losing bonds, and a pro-rata share of the resolver reward (50 % of the market's fee pot) | `advance.rs` `voter_reward`, `winning_share` |
| Disputer | 3 × the total bonded | The same as a voter if the committee agrees with it | `instructions/votes.rs` |
| Evidence sender | A stake per item | Stake back plus `stake·Δ` when its item moved the forecast toward the result; loses `stake·|Δ|` when it moved it away | `evidence/math.rs` |
| Turbo bettor | 0.5 % of each bet | A pari-mutuel share of the losing side | `turbo/` |
| Parlay bettor | The stake and a relayer fee | The payout at the margined odds, less a 2 % win fee | `parlay/math.rs` |
| Operator (Treasury) | AI calls, RPC, hosting, the evidence subsidy, the parlay pool's capital, the relayer's SOL, the rent of each proposed launch and of the market it graduates into, the bonds of its AI and team voter keys | See the next section | `TREASURY_USDC`, the only place protocol money can go |

## Where the operator's money comes from

Every protocol fee can leave the venue's vault only for `veiled`'s Treasury USDC, a constant in both programs.

1. **The protocol fee**, 0.5 % of every venue buy and sell, goes to each market's fee pot. At resolution half of the
   pot is set aside for the voters (`resolver_reward_bps` 5,000). The other half goes to Treasury through
   `withdraw_fees`, which refuses a market that is not final, so the voters' half cannot be taken first. Net to
   Treasury: 0.25 % of volume.
2. **The creation fee**, 5 USDC per market, opens that fee pot. Half pays the market's voters and half goes to
   Treasury, so every market pays for its own resolution even with no trades. A cancelled market keeps the fee. A
   market that graduates from a launch pays no creation fee: its 5 % launch fee opens the pot instead, split the same
   way, and `propose_launch` requires the threshold's 5 % to cover the creation fee.
3. **The relayer fee** on every private action: the action's network cost × 1.2, paid to Treasury. The relayer is
   reimbursed its SOL from it; the 20 % margin is the operator's.
4. **Turbo**: 0.5 % of each bet, and any stake still unclaimed 30 days after the round, swept by `close_round`.
5. **Parlays**: a 2 % fee on each winning payout, and the house pool's edge from the 3 % margin per leg (below). The
   pool is the operator's capital and carries the risk of a run of winning tickets.
6. **Evidence pots**: forfeited stake, rounding dust, and items still unclaimed 30 days after the market is final, swept
   by the permissionless `sweep_evidence_pot`.

The operator's costs are the AI's model calls, RPC and hosting, the evidence subsidies it chooses to fund, and the
parlay pool's losses when bettors win. Since 6 Dec 2026 it also pays the rent of every launch proposed through the
API (the relayer, 818,850 lamports on devnet) and of the market each launch graduates into (the keeper key,
1,545,000 lamports on devnet); the proposer pays nothing, so the API limits proposals (by default 3 per client IP
per hour and 20 a day for everyone).

## One market, worked through

A Yes/No market opened with 100 USDC of liquidity, traded 2,000 USDC of buys and 600 USDC of sells, then resolved by
three agreeing voters.

| Flow | Amount (USDC) | Goes to |
|---|---|---|
| Creation fee | 5.00 | Fee pot |
| Protocol fee, 0.5 % of 2,600 | 13.00 | Fee pot |
| Fee pot at resolution | 18.00 | 9.00 to the voters (3.00 each), 9.00 to Treasury |
| Creator fee, 0.5 % of 2,600 | 13.00 | The creator's founder LP only |
| LP fee, 1 % of 600 sells | 6.00 | Every LP unit (here, only the creator's) |
| Relayer fees, per trade | 0.12 at SOL $70, 0.25 at SOL $150 (mainnet rent; about half on devnet) | Treasury: network cost back to the relayer, 1/6 of it margin |

The creator's result depends on how far the price moved before the outcome was known. An FPMM LP ends holding more of
the losing outcome as traders buy the winner, so the move itself costs the LP:

| Price move before resolution | LP expected value of 100 | Creator net, with the fees above |
|---|---|---|
| 50 % → 50 % | 100.0 | +14.0 |
| 50 % → 70 % | 91.7 | +5.7 |
| 50 % → 90 % | 60.0 | −26.0 |

Break-even volume (sells taken as 30 % of volume): about 1,700 USDC for a move to 70 %, about 5,600 USDC for a move
to 90 %. The cost of a move scales with the liquidity, so a creator who expects little volume should open with less:
at the 10 USDC minimum the same move to 90 % costs 4 USDC. Opening a market at the AI judge's forecast, which the
devnet scripts do, starts the price near where it will move and makes the move smaller.

## Voters

A market needs three voters (`min_voters` 3). Each correct voter gets its bond back, a pro-rata share of the losing
bonds (`winning_share`), and a pro-rata share of the resolver reward (`voter_reward`):

`reward = floor(R_left × bond / (W − W_claimed))`; the last claim takes what is left.

The shares add up to the reward exactly, whatever the claim order. With no trades the reward is half the creation fee,
2.5 USDC for the market's voters; it grows by 0.25 % of the market's volume. A wrong voter loses its bond to the
correct ones. The AI resolver votes as one ordinary bonded voter, only at confidence ≥ 0.9, and can lose its bond.

On devnet the team's three voter keys fill a market's quorum after the AI's vote, cast by the keeper since 6 Dec
2026 (`services/keeper/src/team-voter.ts`). They bond and claim like any voter, so on a market nobody else votes on,
the voters' half of the fee pot goes to keys the operator holds. On market 8937046106035693382 the AI and two team
keys voted No and each claimed back its 1 mUSDC bond plus a third of the 0.008063 mUSDC resolver reward (1.002687 or
1.002688; the market predates the creation fee).

## Evidence pots

The admin funds a pot's subsidy, the price of the information it buys. Items are scored by how much they move the
judge's forecast toward the eventual result (a rescaled Brier score). Gains are paid only from the subsidy, scaled down
if it cannot cover them all, so two opposite items sent by one person net at most zero. The funder takes back the
subsidy nobody earned when the pot closes. What items lose, and what nobody claims within 30 days of the market
becoming final, is swept to Treasury.

## Parlays

Each leg is sold at its fair odds less the house margin: `odds' = floor(odds × (10,000 − 300) / 10,000)`. The house
edge on a ticket is `1 − 0.97^n` of fair value, before the 2 % win fee:

| Legs | House edge |
|---|---|
| 2 | 5.9 % |
| 3 | 8.7 % |
| 4 | 11.5 % |

A leg whose margined odds are not above 1.0× is refused, so a ticket never pays less than its stake. The pool's risk is
capped three ways: the pool must hold ≥ 110 % of its open exposure; one ticket's payout is capped by its thinnest leg's
depth; and the payouts of all open tickets on one leg market are capped at 100 % of that market's depth
(`leg_exposure_cap_bps` 10,000), released as tickets settle.

## Relayer fees

Every private action is relayed, and its fee covers what the relayer pays in SOL:

- 5,000 lamports per signature, and a priority fee of 20,000 micro-lamports per compute unit;
- two nullifier accounts (8 B each), never recovered;
- the rent of any account the action creates: a Market (472 B), a parlay Ticket (218 B), an evidence item (176 B) or a
  token account (165 B).

Rent is what the cluster charges (`getMinimumBalanceForRentExemption`, `services/api/src/relayer/fees.ts`). On devnet
a nullifier is 350,200 lamports, a Market 1,545,000, a Ticket 890,950, an item 782,800 and a token account 754,475; on
mainnet 690,880, 3,048,000, 1,757,680, 1,544,320 and 1,488,440.

`fee = network cost in SOL × SOL/USD × 1.2`, at least the 0.01 USDC floor. The SOL/USD price is Pyth's, read live
(`RELAYER_SOL_USD=pyth`: Pyth's Hermes API when `PYTH_API_KEY` is set, else the on-chain account), cached 60 s, with
the last good price and then 150 as fallbacks; never 0. Devnet's column is `/v1/relayer/fees` on 5 Dec 2026 at 10:10
UTC. A launch pledge is relayed as a turbo bet and a withdrawal or exit as a turbo claim (the same action codes), so
they pay the `turbo_bet` and `turbo_claim` fees; `/v1/relayer/fees` has no launch rows of its own.

| Action | Devnet, SOL $57.21 | Mainnet, SOL $70 | Mainnet, SOL $150 |
|---|---|---|---|
| Venue trade, turbo bet | 0.05 | 0.12 | 0.25 |
| Withdrawal | 0.05 | 0.12 | 0.25 |
| EVIDENCE_COMMIT | 0.10 | 0.25 | 0.53 |
| PARLAY_BUY | 0.11 | 0.26 | 0.57 |
| MKT_CREATE | 0.15 | 0.37 | 0.80 |

The nullifier rent is most of it, so a private trade costs a near-fixed amount: on mainnet about 12 % of a 1 USDC buy
at SOL $70, under 1 % from about 12 USDC (on devnet at $57.21, 5 % and about 5 USDC). The app shows the fee and
refuses an amount that cannot cover it. With the pool's 1 USDC `max_fee`, the relayer refuses MKT_CREATE above SOL
≈ $225 on mainnet (≈ $443 on devnet), PARLAY_BUY above ≈ $317 (≈ $624) and EVIDENCE_COMMIT above ≈ $340 (≈ $669),
because their network cost alone is over the cap.

## The AI's cost

The AI steps run on Claude Sonnet 5.5 ($2 per million input tokens, $10 per million output). A market's calls are
its draft review, the opening forecast, a forecast per evidence item and the resolution vote. Each reads at most
20,000 characters of source. These per-call sizes are estimates from the prompt sizes and the source cap, not
measurements:

| Call | Estimated cost |
|---|---|
| Draft review | ≈ $0.05 |
| Forecast or evidence verdict | ≈ $0.03 |
| Resolution vote | ≈ $0.05 |
| A market with 5 evidence items | ≈ $0.40–0.50 |

Treasury's half of the creation fee, 2.5 USDC, covers this several times over. On devnet a market the team voters
complete adds a call like the resolution vote, without the evidence: the team's own reading of the rules and the
source, asked again after 30 minutes while it is unsure (every 5 minutes in the last 3 hours). The resolver caps
model calls per hour and per day, so the cost per day is bounded whatever the traffic.

## Parameters

| Parameter | Devnet | Mainnet plan | Set by |
|---|---|---|---|
| Protocol / creator / LP fee | 50 / 50 / 100 bps | same | timelocked config |
| Creation fee | 5 USDC | 5 USDC | `set_creation_fee` (immediate, ≤ 100 USDC) |
| Launch fee | 5 % of each side, at graduation | same | program constant (`LAUNCH_FEE_BPS`) |
| Launch threshold / pledge / smaller side | ≥ 100 / ≥ 1 USDC / ≥ 5 % of the pledges | same | program constants (`launch/constants.rs`) |
| Minimum liquidity / trade | 10 / 0.1 USDC | same | timelocked config |
| Vote bond | max(1 USDC, 1 % of collateral) | same | timelocked config |
| Resolver reward | 50 % of the fee pot | same | timelocked config |
| Parlay margin / aggregate cap | 300 bps / 10,000 bps | same | `set_parlay_risk` |
| Parlay win fee | 2 % | same | `set_parlay_config` |
| Turbo fee | 0.5 % | same | turbo config |
| Relayer floor / cap | 0.01 / 1 USDC | same | `veiled` config, timelocked |
| Relayer SOL price | Pyth, live | Pyth, live | API `RELAYER_SOL_USD` |
| Config timelock | 600 s | 72 h | program constant |

## What is still open

- **The LP carries the price move.** A market with little volume and a large move loses its creator money; the table
  above is the honest arithmetic. There are no liquidity rewards beyond the creator and LP fees.
- **MKT_CREATE above SOL ≈ $225 on mainnet** (≈ $443 on devnet) is refused by the 1 USDC fee cap, because its network
  cost, mostly the Market account's rent, exceeds it. The fix is to take that rent from the creation fee on chain; it
  is not built.
- **The nullifier rent** makes small private trades expensive. It is the price of the privacy design: two accounts
  per action that can never be closed.
- **The committee and the admin are operator keys on devnet**, so a disputed market is decided by the operator. So
  are the AI's key and the team's three voter keys: a market nobody else votes on is decided by the operator's keys,
  and its voters' reward is paid to them.
- **Markets created before the economics upgrade** (5 December 2026) keep the old LP rule: their creator fee is shared
  by every LP unit.
