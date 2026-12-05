# Evidence pots and the AI resolver vote: design

Status: decided 3 Dec 2026 (user: "focus on our venue product; AI vote + evidence pot, fixing the gaps Delphi left").
Event deadline: 8 Dec 2026 21:00 UTC. Everything runs on devnet with mUSDC.

## 1. Intent

Veiled's own venue (2–4 outcome markets, private create, LP, bonded-vote resolution, parlays, turbo) becomes the product
we lead with. Two additions make it the market where AI agents work for the traders:

1. **Evidence pots.** Anyone, typically an AI agent, sends a dated, sourced fact about a market. An AI judge (Claude)
   updates a public forecast. When the market resolves, each item is paid by how much it moved the forecast toward the
   real outcome. This is the mechanism of Gensyn's Delphi "evidence mining" competition, which we entered as account
   "Konoha" (25 sends: 9 accepted, 16 "duplicate", one $0.22 bounty), rebuilt to close the gaps we hit there.
2. **The AI resolver votes.** After trading closes, the same AI reads the resolution source and the revealed evidence
   and casts an ordinary bonded `vote_outcome`, with a receipt. It can be disputed and lose its bond like any voter.
   (The NEAR app had this; the Solana port did not: README "Not built".)

### Delphi's gaps, and what we do instead

| Delphi (seen first-hand, 25 Nov–3 Dec) | Veiled |
|---|---|
| "Duplicate: We already have this information": no proof of who was first or what was known | Each item's hash is committed on chain before judging; the slot orders them. A duplicate verdict names the earlier item's index |
| The forecaster is a black box; the direction of a move is hidden | The judge writes the forecast before and after every item on chain, with the hash of a receipt (reasoning, sources read). Content and receipts become public at the evidence cutoff, so anyone can audit every verdict |
| Bounties "can be voided during the 24 h hold"; we saw 7 pot drops reversed | The payout is a formula in the program over numbers already on chain; nobody can void it |
| The public feed never names the market; we rebuilt it from pot amounts | Pot, items, verdicts and payouts are per market and public |
| Hedging is stopped by netting per person, so Delphi must know who you are | A proper scoring rule with a stake: moving the forecast both ways nets ≤ 0 whoever you are, so the sender can stay anonymous |
| Bounties go to a public wallet and leaderboard | Commit and claim are private pool actions sent by the relayer: the stake comes from, and the payout returns to, the sender's private balance |
| The organiser sees every submission before anything orders it | The hash is committed on chain first; the content reaches us only afterwards, so we cannot copy a fact ahead of its sender |
| Submitting both sides is banned by rule only | Submitting both sides is unprofitable by construction (§3.3) |

## 2. Goals, non-goals, anti-goals

Goals
- A sender's wallet never appears in an evidence transaction; only the content hash is public until the cutoff.
- Every number that decides a payout is on chain or reproducible from on-chain data plus revealed content.
- The judge is trusted for its forecasts only, and every forecast is on chain with a receipt that becomes public at the
  cutoff. Nobody, the judge, the funder and us included, can take a sender's stake: a forfeited stake stays in the
  pot until the sweep sends it to the Treasury (never to the funder or the judge), and the funder can take back only
  the part of its subsidy that no item earned. A slow judge costs nothing: an unjudged item is refunded.
- Works end to end on devnet through the app UI, and for agents through a documented API (skill.md).

Non-goals (v1)
- Evidence on pm-AMM markets (venue only).
- A direction-free "judgment bounty" paid at once (Delphi's first pot). It pays for moving the forecaster, whichever
  way, so it rewards noise; we pay accuracy only, at resolution.
- Several judges, TEE attestation, on-chain verification of the judge's LLM call.
- Changing the ZK circuit.

Anti-goals (a failure even if it works)
- Anything that links a sender to their wallet.
- An operator (us included) able to void, redirect or delay a computed payout.
- A claim in the README or video we cannot show on devnet.

## 3. Mechanism

### 3.1 Pot

One pot per venue market, opened by the venue admin with:
- `judge`: the key allowed to post forecasts (our AI judge service);
- `stake` S (micro-USDC): what one item puts at risk (devnet default 5 USDC);
- `subsidy` B: what the funder puts in (devnet default 50 USDC), the most the pot can pay out beyond the stakes;
- `cutoff`: last moment to commit (≤ market `close_ts`);
- the initial forecast `p0` (n values in bps, summing to 10,000).

### 3.2 Score

Quadratic (Brier) score, rescaled to [0, 1], for forecast p over n outcomes and winner o:

    Q(p, o) = (1 + 2·p_o − Σ_k p_k²) / 2        (binary: 1 − (1 − p_yes)² if Yes wins)

In fixed point with p in bps, `Q·1e8 = (1e8 + 2e4·p_o − Σ p_k²) / 2`, an exact integer (Σ p_k² is even because
Σ p_k = 10,000). It is a proper scoring rule: the expected score is highest when p is your true belief.

### 3.3 Items and payout

The judge processes items strictly in commit order. For item i it posts two forecasts:
- `p_refresh`: the forecast from public information only, as of judging time (the "house" move, paid to nobody);
- `p_after`: the forecast once item i is read.

The item's credit for each possible winner o is `Δ_i(o) = Q(p_after, o) − Q(p_refresh, o)`, in [−1, 1]. Verdicts other
than "new" (duplicate, unverifiable, irrelevant) require `p_after == p_refresh`, so Δ = 0.

The pot keeps, per outcome o, `P_o = Σ max(Δ_i(o), 0)` and `N_o = Σ max(−Δ_i(o), 0)`.

When the market resolves with winner w:

    r      = min(1, B / (S·P_w))                    (r = 1 when P_w = 0)
    pay_i  = S · (1 + Δ_i(w))        if Δ_i(w) ≤ 0
    pay_i  = S · (1 + r·Δ_i(w))      if Δ_i(w) > 0

- An item that moved the forecast toward the truth gets its stake back plus up to one stake; one that moved it away
  loses part or all of its stake; a refused or unjudged item gets its stake back.
- Total gains ≤ B, always (r caps them at the subsidy); total paid ≤ the stakes in + B.
- Hedging: an item pushing p up and another pushing it back give Δ's that cancel, and the gain side is scaled by r ≤ 1,
  so the pair nets ≤ 0. No identity is needed.
- A cancelled market refunds every stake (Δ = 0) and the subsidy to the funder.
- Unjudged at `close_ts`: refunded.

Where the money goes (so that no one can profit from a sender's loss):
- Gains are paid from the subsidy only (that is why `r` has no forfeit term). Hedging still nets ≤ 0: the loss side
  is whole, the gain side scaled by r ≤ 1.
- A forfeited part of a stake stays in the pot until the sweep; only `sweep_evidence_pot` moves it, to the Treasury.
- Once the market is final the funder may close the pot and take back `B − G`, with `G = ceil(r·S·P_w)` the gains the
  items can still claim.
- Sweep (economics stage): once the pot is closed, anyone may call `sweep_evidence_pot` when every item has claimed
  (`claimed == items`) or 30 days (`EVIDENCE_SWEEP_DELAY`) after the market became final (`resolved_at`; a cancelled
  market: one second past the latest time the clock could have cancelled it). It sends the whole balance (forfeits,
  rounding dust, unclaimed payouts) to Treasury USDC and sets `claimed = items`; an item that had not claimed is then
  refused (`EvidencePotSwept`). Item claims are open until the sweep.

### 3.4 Privacy

- Commit: private action EVIDENCE_COMMIT. Spends a USDC note of `S + fee`, mints a kind-7 EVIDENCE note
  (asset = the item id, sub 0, amount S). The relayer signs.
- Claim: private action EVIDENCE_CLAIM. Spends the evidence note, mints a USDC note of `pay_i − fee`. The advance
  (§3.5) is the same action on part of the note: it mints a USDC note of `advance_i − fee` and leaves the rest of the
  stake in a kind-7 change note.
- The note stays origin-bound (B1), like LP, turbo and parlay notes: payouts return to the same person's balance.
- The client computes the content hash itself (the canonical form is fixed, §5), commits, and only then sends the
  content to the API, which accepts it only for an item already on chain with that hash. The content is published at
  the cutoff with its salt, so anyone can check it. Content that has not arrived 3 minutes after its commit is judged
  "unverifiable" (stake refunded), so the in-order queue never stalls for long.

### 3.5 The advance

A sender whose evidence the judge rules "new information" need not wait for the market to resolve to see some of it:
before the market is final, the item can take an advance of part of its payout, once.

    advance_i = min(S · 10% , min over o of pay_i(o) with Δ_i(o) clamped to ≤ 0)

- The second term is what the item is paid whatever wins, as the pot stands: the stake less its worst loss. Gains are
  left out because `r` (§3.3) can still shrink as later items are judged; losses cannot change once judged. So the
  advance is never more than the final payout, whatever wins (the claim pays `pay_i − advance_i ≥ 0`).
- Only a judged item with verdict "new", not claimed, no advance taken, amount > 0, and only before the market is
  resolved or cancelled. A cancelled market pays the rest of the stake (`S − advance_i`).
- It is an EVIDENCE_CLAIM of exactly `advance_i` from the item's note. The pool's change note keeps `S − advance_i`
  units of the same kind-7 class, so the pool program does not change. The item records `prepaid`; the claim spends
  the rest of the note (`S − prepaid`) and pays `pay_i − prepaid`. The total paid per item, and so the close math
  (`B − G`), is unchanged.
- Hedging is unchanged: the advance is paid out of the item's own final payout, never on top of it.
- Items committed before `prepaid` existed (168 bytes, devnet) are judged and claimed as before; taking an advance
  grows the account to 176 bytes, the relayer paying the rent top-up (it is in the quoted fee).

## 4. On-chain changes (approach: new venue actions, the parlay pattern)

Approaches considered:
- **A. Two new venue actions inside the existing pool + venue programs (chosen).** Reuses the proof, relayer, fee and
  note machinery the turbo and parlay actions use. Upgrades both deployed programs; the circuit does not change.
- B. A separate evidence program with public stakes and payouts. No pool upgrade, but the sender's wallet is on every
  transaction (B1 means a payout into a private note must be deposited by the sender's own wallet). Fails the main
  goal.
- C. Off-chain pot with memo commits. Fastest, but payouts are operator-paid and voidable: the gap we set out to close.

### 4.1 Pool (`solana/programs/veiled`)

- `KIND_EVIDENCE = 7`; `ACTION_EVIDENCE_COMMIT = 16` (spends USDC), `ACTION_EVIDENCE_CLAIM = 17`.
- `is_venue_action` covers 5–17; `venue_spends_usdc` adds 16.
- Spent class for 17: `(KIND_EVIDENCE, asset of the venue account, 0)`. Out class for 16: `(KIND_EVIDENCE, 0)`.
- 16 binds the content hash through `recipient` (in `ext_data_hash`); `extra = nf1 ‖ recipient`. The venue account
  slot is the new item PDA (as for PARLAY_BUY); the pot and market go in `extra_accounts`. After the CPI the pool
  re-derives the item id from `(market id, nf1)` and checks it against the created account (V2, as for parlays).
- The SDK and the app's action tables learn the new actions and kind (classify, history, positions).

### 4.2 Venue (`solana/programs/veiled_venue`), module `evidence/`

Accounts
- `EvidencePot` PDA `["evidence_pot", market_id u64 LE]`: market_id, bump, n, judge, funder, stake, subsidy, balance
  (USDC in the vault for this pot), cutoff, items u32, judged u32, forecast [u16; 4], pos [u64; 4], neg [u64; 4],
  claimed u32, closed bool.
- `EvidenceItem` PDA `["evidence_item", item_id u64 LE]` with `item_id` at byte offset 8 (where `Market.id` sits, so
  the pool's `market_id_of` reads it): item_id = low 63 bits of `sha256("veiled-evidence" ‖ market_id ‖ nf1)`,
  market_id, index u32, content_hash, committed_slot, committed_at, stake, verdict u8, judged bool, delta [i64; 4]
  (scaled 1e8), p_refresh [u16; 4], p_after [u16; 4], receipt_hash, claimed bool, bump, prepaid u64 (the advance
  paid, §3.5; 176 bytes in all, 168 before it existed).

Instructions
- `open_evidence_pot(stake, subsidy, cutoff, judge, p0)`: admin signs, subsidy from the admin's USDC to the vault.
- `refresh_forecast(p, receipt_hash)`: judge; only when no item is pending (items == judged); before `close_ts`.
- `judge_evidence(index, p_refresh, p_after, verdict, receipt_hash)`: judge; `index == judged`; before `close_ts`;
  computes Δ, updates pos/neg/forecast.
- `close_evidence_pot()`: admin; once the market is final; pays the funder `B − G` (§3.3) and marks the pot closed.
  Claims keep working after it, until the sweep.
- `sweep_evidence_pot()`: anyone; a closed pot of a final market, once every item claimed or 30 days after the market
  became final; the pot's balance to Treasury USDC (§3.3, economics stage).
- `execute` actions 16 (create item, `now < cutoff`, pot open) and 17 (pay per §3.3 once the market is resolved or
  cancelled, spending the rest of the note: `S − prepaid`; marks claimed; pays from the vault to the pool, returns
  `usdc_out`). Before the market is final, 17 of exactly the advance (§3.5) pays it and records `prepaid`; any other
  amount is refused (`NotFinal`, `EvidenceWrongAdvance`, `EvidenceAdvanceTaken`, `EvidenceNoAdvance`).
  Event `EvidenceAdvanced { pot, item, item_id, market_id, amount, balance }`.
- Events for each, carrying the numbers above.
- The vault invariant gains Σ pot.balance.

Fixed-point and overflow: u128 intermediates; forecast vectors validated (length n, sum 10,000, slots ≥ n zero).

## 5. Off-chain

API (`services/api`)
- Index pots and items (account reads plus events), serve `GET /v1/evidence/:marketId` (pot, forecast path, items;
  content and salt only after the cutoff) and `GET /v1/evidence/receipts/:hash` (verdict and numbers before the cutoff,
  full receipt after).
- `POST /v1/evidence/:marketId/content {note, links ≤ 2, salt}`: accepted only when an item of that market with that
  hash is on chain; stored, private until the cutoff; rate-limited per IP.
- Receipts (judge and vote) live in the API database, posted by the agent loop over an internal, token-protected route.
  `GET /v1/evidence/receipts/:hash` serves a judge receipt redacted (verdict and numbers only) until its pot's cutoff;
  `GET /v1/ai/receipts/:hash` serves vote receipts (written after close, never redacted). Canonical hash: `sha256` of the UTF-8 JSON `{"v":1,"market":"<id>","note":…,"links":[…],"salt":"<hex>"}`
  with keys in that order.
- Internal, token-protected `GET` of pending content for the judge.

Judge and voter. The loops run in `services/keeper` (it already reads the chain and sends transactions); the LLM
decisions come from `services/resolver` (it already has Claude and the source reader) over two internal, token-protected
routes that are pure functions of their input: `POST /internal/judge` and `POST /internal/vote-decision`.
- Judge loop: for each open pot, the next unjudged item in order. Call 1: forecast from the market, the rules and the
  earlier items only → `p_refresh`. Call 2: add item i (its note and fetched links) → `p_after`, verdict, the earlier
  index if a duplicate. Store the receipt (prompt hashes, sources read, both answers), post `judge_evidence`. At most
  a few items per pot per hour; a pending item past `close_ts` is simply refunded.
- Voter loop: for each venue market **with an evidence pot**, past `close_ts` and within its resolution deadline,
  that the AI key has not voted on: read the resolution source and the revealed evidence; vote only at confidence
  ≥ 0.9, with evidence `https://veiledmarkets.xyz/v1/ai/receipts/<sha256>` (≤ 300 B). Devnet keeps
  `min_voters = 3`: the AI is one bonded voter among three, never the resolver on its own (one vote also stops the
  admin path, so it votes only where the pot gives it something to read).
- Keys: `devnet-ai-judge.json` (judge and voter, one key), funded with devnet SOL and mUSDC for vote bonds. Never logged.
- Demo: the four live venue markets close 14–31 Dec, after the deadline. For the full cycle on devnet a short market
  is created (close ≥ 1 h after create, resolution deadline ≥ 90 min after close), with a pot; the AI votes, and two
  existing voter keys vote too, as `scripts/devnet/venue-resolution.mts` did.

App
- Market page (venue): "AI forecast and evidence": the forecast path next to the market price, the item list (index,
  commit time and tx, verdict, forecast before → after, receipt), and "Send evidence" (note, up to 2 links, the stake
  and fee shown, funding notice when the private balance is short).
- Portfolio: evidence notes with their possible payout per outcome, and Claim after resolution.
- Resolution panel: the AI resolver's vote with its receipt.
- Markets page: venue markets first; pm-AMM markets in their own section, "Solana pm-AMM markets: trade privately".
- Feature flag `evidence` in `BUILDABLE_FEATURES`.

Agents
- `app/public/skill.md`: how an agent reads pots, sends evidence and claims, through a Node script that uses the SDK
  prover (`scripts/evidence-agent.mts`).

## 6. Order of work

1. Programs + SDK + LiteSVM tests (the IDL the rest builds on).
2. In parallel, against this document: API + judge + voter; app UI with mock data.
3. Devnet: upgrade venue then pool, open pots on 2–3 live venue markets, run the judge and voter, devnet e2e specs
   through the UI (send, judge, resolve, claim; AI vote), agent script.
4. README, positioning, video.

## 7. Left to the builder

Names of events and errors, the exact account order inside `extra_accounts`, prompt wording, chart component, rate
limits within the bounds above, test layout.
