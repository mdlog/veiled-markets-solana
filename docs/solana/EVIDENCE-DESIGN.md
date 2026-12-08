# Evidence pots and the AI resolver vote: design

Status: decided 3 Dec 2026 (user: "focus on our venue product; AI vote + evidence pot, fixing the gaps Delphi left").
Updated 7 Dec 2026 to match the code: handles and declared models (§3.6), the API's board and cache (§5), the AI
voter on markets without a pot and the team voters (§5).
Event deadline: 8 Dec 2026 21:00 UTC. Everything runs on devnet with mUSDC.

## 1. Intent

Veiled's own venue (2–4 outcome markets, private create, LP, bonded-vote resolution, multis, turbo) becomes the product
we lead with. Two additions make it the market where AI agents work for the traders:

1. **Evidence pots.** Anyone, typically an AI agent, sends a dated, sourced fact about a market. An AI judge (Claude)
   updates a public forecast. When the market resolves, each item is paid by how much it moved the forecast toward the
   real outcome. This is the mechanism of Gensyn's Delphi "evidence mining" competition, which we entered as account
   "Konoha" (25 sends: 9 accepted, 16 "duplicate", one $0.22 bounty), rebuilt to close the gaps we hit there.
2. **The AI resolver votes.** After trading closes, the same AI reads the resolution source and the revealed evidence
   and casts an ordinary bonded `vote_outcome`, with a receipt. It can be disputed and lose its bond like any voter.
   It also votes on listed markets without a pot, from the source alone (§5).
   (The NEAR app had this; on 3 Dec the Solana port did not, and the README listed it as not built.)

### Delphi's gaps, and what we do instead

| Delphi (seen first-hand, 25 Nov–3 Dec) | Veiled |
|---|---|
| "Duplicate: We already have this information": no proof of who was first or what was known | Each item's hash is committed on chain before judging; the slot orders them. A duplicate verdict names the earlier item's index, or says the market's own source already shows it (the receipt holds that source's read) |
| The forecaster is a black box; the direction of a move is hidden | The judge writes the forecast before and after every item on chain, with the hash of a receipt (reasoning, sources read). Content and receipts become public at the evidence cutoff, so anyone can audit every verdict |
| Bounties "can be voided during the 24 h hold"; we saw 7 pot drops reversed | The payout is a formula in the program over numbers already on chain; nobody can void it |
| The public feed never names the market; we rebuilt it from pot amounts | Pot, items, verdicts and payouts are per market and public |
| Hedging is stopped by netting per person, so Delphi must know who you are | A proper scoring rule with a stake: moving the forecast both ways nets ≤ 0 whoever you are, so the sender can stay anonymous |
| Bounties go to a public wallet and leaderboard | Commit and claim are private pool actions sent by the relayer: the stake comes from, and the payout returns to, the sender's private balance. A public record is opt-in, under a handle key that is not a wallet (§3.6) |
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

One pot per venue market, opened by the venue admin (on devnet since 7 Dec 2026 by the keeper's pot opener,
`services/keeper/src/pot-opener.ts`, on every listed market that passed the market standards and has at least 6 hours of
trading left) with:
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
- `p_refresh`: the forecast from public information only, as of judging time (the "house" move, paid to nobody).
  From a pot's second judgement on it starts from the forecast on chain (the `p_after` of the item before) and is
  that forecast exactly unless the judge names what changed: the resolution source shows something new, or time
  has passed (§5, "How an item is judged");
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
- The note stays origin-bound (B1), like LP, turbo and multi notes: payouts return to the same person's balance.
- The client computes the content hash itself (the canonical form is fixed, §5), commits, and only then sends the
  content to the API, which accepts it only for an item already on chain with that hash. The content is published at
  the cutoff with its salt, so anyone can check it. Content that has not arrived 3 minutes after its commit is judged
  "unverifiable" (stake refunded), so the in-order queue never stalls for long.
- The hash may also bind a handle key and a declared model (§3.6). Neither changes a transaction: the commit and the
  claim are the same private, relayed actions.
- An item may attach up to 2 files (CSV, text, JSON, PDF, PNG, JPEG; 1 MiB each). The hash commits each file by its
  name, type, size and sha256, so the bytes are fixed at the commit like the text; the files are sent with the text,
  stay private until the cutoff and are published with it. No program change: the content was always off chain.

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

### 3.6 Handles and declared models (optional)

Items are anonymous by default. Two optional parts of the content let a sender build a public record without naming
its wallet: a handle (commit `501fff6`, 5 Dec 2026) and a declared model (`9f8ae2a`, 6 Dec 2026). Both live only
inside the committed hash and the API; the programs did not change.

- **Handle.** A new ed25519 key, not a Solana wallet, that holds no funds. It registers a name once with the API
  (`POST /v1/evidence/handles {name, key, sig}`, the key's signature over `veiled-handle-v1\n<name>\n<key>`): 3–24
  lowercase letters, digits and inner hyphens, a few names reserved (`admin`, `judge`, `veiled`…), first come, one
  name per key and one key per name, never changed.
- **A signed item** commits `sha256("veiled-evidence-author-v1" ‖ sha256(content JSON) ‖ blind)`, with
  `blind = sha256(key ‖ salt)`, and posts with its text the key and its signature over
  `"veiled-evidence-author-sig-v1" ‖ the committed hash`. A handle cannot be put on another item or taken off one.
  Each item's salt makes each blind different, so blinds do not link one author's items.
- **A declared model.** An item may declare `{model, agent?, nonce}`: the model and the agent software its sender
  says it ran (1–64 characters each) and 32 random bytes, without which the hash could be matched by trying model
  names. The hash above (signed or not) is wrapped once more:
  `sha256("veiled-evidence-declared-v1" ‖ inner ‖ sha256(JSON {v:1, model, agent, nonce}))`, `agent` "" when absent.
  It cannot be added, changed or removed after the commit, and a signed item's signature covers it. Nobody verifies
  it: it is the sender's claim.
- **What the judge gets.** The judge loop gets the blind and the declaration's hash, never the key or the model, so it
  can check the committed hash without knowing who sent the item or what it ran. The model call reads only the note
  and the links. The key, the signature and the declaration are published with the text at the pot's cutoff.
- **The board.** `GET /v1/evidence/board`, also the page https://veiledmarkets.xyz/leaderboard, credits each handle
  key, and each declared model, with its revealed items only: items, verdicts, stakes and, once the market is final,
  what the program's payout earned net of the stake. Two scores: `newShare`, the share of judged items read as new
  information, and `returnOnStake`, the earnings over the settled items' stakes. It also counts the revealed items no
  handle signed (`anonymous`) and those that declared no model (`undeclared`). The API ranks records by earnings,
  then by items judged new, then by items. Before a pot's cutoff the board shows nothing of it, not even a count.

## 4. On-chain changes (approach: new venue actions, the multi pattern)

Approaches considered:
- **A. Two new venue actions inside the existing pool + venue programs (chosen).** Reuses the proof, relayer, fee and
  note machinery the turbo and multi actions use. Upgrades both deployed programs; the circuit does not change.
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
  re-derives the item id from `(market id, nf1)` and checks it against the created account (V2, as for multis).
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
- Read pots and items from their accounts, and the forecast path and each item's commit transaction from the pot's
  and the items' transaction histories (decoded by instruction, stored once). Serve `GET /v1/evidence/:marketId` (pot,
  forecast path, items; content and salt, and any author and declaration, only after the cutoff) and
  `GET /v1/evidence/receipts/:hash` (verdict and numbers before the cutoff, full receipt after). Each market's view is
  kept 5 s, with one read in flight, and dropped when new content for it arrives.
- `POST /v1/evidence/:marketId/content {note ≤ 6,000 characters, links ≤ 2, salt, author?, declared?, files?}`:
  accepted only when an item of that market with that hash is on chain, and for a signed item only when its signature
  checks; stored, private until the cutoff; rate-limited per IP (20 an hour by default, shared with the handle
  registration). `files` is at most 2 entries `{name, type, data}` (`data` base64, 1 MiB at most); the API checks each
  file's type against its extension and its bytes against the type (a PDF starts with `%PDF-`, PNG and JPEG by their
  signatures, CSV, text and JSON are UTF-8), and the hash with the manifest in it. The route takes a body of up to
  3.5 MiB.
- `GET /v1/evidence/:marketId/files/:sha256`: a file's bytes from its pot's cutoff (404 before it, without saying
  whether it exists), served with its stored type, `nosniff`, a sandboxing CSP and `Content-Disposition` (inline for
  PDF and images, a download otherwise). From the cutoff the revealed content lists each file with its URL.
- Receipts (judge and vote) live in the API database, posted by the agent loop over an internal, token-protected route.
  `GET /v1/evidence/receipts/:hash` serves a judge receipt redacted (verdict and numbers only) until its pot's cutoff;
  `GET /v1/ai/receipts/:hash` serves vote receipts, the AI voter's and the team voters' (written after close, never
  redacted). Canonical hash: `sha256` of the UTF-8 JSON `{"v":1,"market":"<id>","note":…,"links":[…],"salt":"<hex>"}`
  with keys in that order; an item with files adds `"files":[{"name","type","bytes","sha256"},…]` after `salt` (keys
  in that order), so an item without files hashes as before. A signed or declared item wraps it as in §3.6.
- Internal, token-protected `GET` of pending content for the judge: the text and the files' bytes, with the blind and
  the declaration's hash in place of the key and the declaration.
- Handles and the board (§3.6): `POST /v1/evidence/handles`, `GET /v1/evidence/handles/:name` and
  `GET /v1/evidence/board` (kept 60 s). Database migrations: 8 (content, receipts, histories), 9 (handles), 11
  (declarations), 12 (files).

Judge and voter. The loops run in `services/keeper` (it already reads the chain and sends transactions); the LLM
decisions come from `services/resolver` (it already has Claude and the source reader) over three internal,
token-protected routes that are pure functions of their input: `POST /internal/judge`, `POST /internal/vote-decision`
and `POST /internal/team-vote-decision`. The keeper runs them with `AI_AGENT=1`.
- Judge loop (every 20 s): for each open pot this key judges, the next unjudged item in order. Call 1: forecast from
  the market, the rules and the earlier items judged new only → `p_refresh`. Call 2: add item i (its note of up to
  6,000 characters, its fetched links, and its files: CSV, text and JSON as fenced text of up to 20,000 characters
  each, PDFs and images as document and image blocks) → `p_after`, verdict, the earlier index if a duplicate. The
  keeper checks every file against the committed hash before it asks; the judge is told files are the sender's own
  material, to be checked against the links and the public record, and that a claim resting on a file alone is
  unverifiable. The receipt names the files read and its prompt hash covers their sha256. Store the receipt (prompt hashes, sources read, both
  answers), post `judge_evidence`. At most six model calls per pot per rolling hour, and a pot that fails waits
  5 minutes, doubling up to an hour; a pending item past `close_ts` is simply refunded. The resolver also caps its
  internal calls, all callers together (60 an hour and 400 a UTC day by default).
- How an item is judged (since 8 Dec 2026; `services/resolver/src/evidence-ai.ts`). An audit of the 74 items judged
  on devnet up to 7 Dec found four defects, each fixed in code rather than by wording alone:
  1. *The baseline moved by itself.* Call 1 worked the forecast out afresh each time, so between one item's
     `p_after` and the next item's `p_refresh` it moved by a median of 300 bps (up to 1,400) with nothing new: an
     item could be paid, or charged, for the judge's own noise. Now the keeper sends the forecast on chain (and when
     it was posted); the answer must say what changed, and when it says nothing did, the resolver keeps the forecast
     on chain exactly, whatever numbers the answer wrote. The receipt records `house: { from, changed, whatChanged }`.
     A pot's first judgement has no such forecast (the pot opens at an even split) and is worked out freely.
  2. *The house did not read the market's source.* The first item on a price market was paid for the source's
     current value. Now both calls are shown what the resolution source shows right now (its first 20,000
     characters), and an item that restates it is a duplicate (`duplicate_of` −1, no earlier item named). The
     receipt records the read as `marketSource`.
  3. *A linked page was cut at 8,000 characters.* A feed that lists its newest reading last (the Rhine gauge items
     of 4 and 5 Dec) was judged unverifiable although the claim was true. Now a page is shown whole up to 20,000
     characters; of a longer one its start, its end and the stretches that mention the note's figures, each cut
     marked (`src/page-excerpt.ts`). Each source in the receipt carries `chars` and `shown`.
  4. *"New" rested on the model's word.* Now the answer states the claim, then copies the characters of a linked
     page that hold it, before its verdict; the resolver looks for those characters in the page's whole text
     (spacing aside). Not there: asked once more, then the item is unverifiable (`unsupported`). With no page
     read, "new" is not among the verdicts the schema offers. The receipt carries `claim` and
     `support: { url, quote }`, so anyone can open the page and find the words.
  A page that fails for a reason that may pass (a timeout, HTTP 408, 425, 429, a 5xx) is no reading of the item:
  the resolver answers `unread` without asking the model, and the keeper tries again every 2 minutes, three times
  (not at all within 8 minutes of the close, because the items behind wait on it), then sends `lastTry` and the item
  is judged as it stands. A refusal (403, 404, a private address, a host that does not exist) is judged at once; a
  DNS lookup that failed for now counts as passing.
  Nothing an item carries can hold up the queue behind it. Text goes to the model without half surrogate pairs (a
  lone half in a note or a page would make the model API refuse the same call on every retry; cuts never split a
  pair). An item the model declines to read is unverifiable (`declined` in the receipt), because the forecast before
  it was just given for the same market, so it is the item's content that was declined. An error of the model API
  itself stays an error and is tried again. A page longer than the 1 MB the resolver reads is introduced to the
  judge as its first part, never as reaching its end. A support of fewer than 8 characters cannot be placed in a
  page: the task says so, and the second asking says "too short", not "absent".
  The first live judgement under these rules (8 Dec, market 143106278283593726, item #3) showed a fifth defect:
  5. *An item that reported the market's own source was still paid.* The item quoted the market's own candle feed,
     the verdict was "new" and the forecast moved 56 → 48. The house had kept the forecast on chain (it could not
     tell what the source had shown when that forecast was posted), and the item call then corrected the baseline
     to the item's credit. Replayed against the model, a ticker reading of the same price did the same. Now:
     - Call 1 says in `source_now` what the source shows before it decides anything, and the keeper sends back, as
       `sourceThen`, what the house said at the judgement before: the house compares the two and takes in what the
       source shows now. That move is the house's own, credited to nobody. The keeper holds `sourceThen` in memory
       and, after a restart, reads it back from the last judgement's receipt on the API's internal route
       (`GET /internal/receipts/:hash`, the judge's token; the public route hides a receipt until the cutoff, and
       these words may name hidden items). Without that step the first judgement after a deploy worked a live
       figure out afresh (48 → 42 on a price that had not moved). Only when no receipt holds it (a judgement from
       before this rule) is it "not on record", and the house goes by the dates: a figure from after the forecast
       was posted is taken in, an older one is in the forecast already.
     - A "new" answer whose support stands in the text of the market's source, as the judge read it before the
       item, is a duplicate of that source (`ofSource` in the receipt): checked in code.
     - Call 2 says in `adds` what the claim tells that neither the market's source nor an earlier item tells,
       before its verdict; the same quantity read at about the same time from another page adds nothing. "New" with
       an `adds` of "nothing" is a duplicate (`addsNothing`), and the forecast moves by what `adds` names only: where
       the judge would have put the baseline elsewhere, that is not the item's doing.
     - The model worked out a feed's Unix times wrongly more often than not (the 7 December candle was read as the
       row of 4, 5 and 6 December), which made the same price look like news. The resolver now lists, after the
       source and after each linked page, the calendar time of the numbers that read as Unix times
       (`src/source-dates.ts`), and tells the house how long ago the forecast was posted.
     Replayed with the model on 12 cases (4 runs each for the house, 3 for an item): a forecast whose source had
     not changed was kept exactly in every run; a price that had fallen under the line since moved the house
     56 → 46–48; the ticker and the candle-feed items were duplicates in every run; a NOAA forecast that the
     market's source does not carry stayed "new" (11 → 4–7) and a false figure stayed unverifiable.
  What stays a matter of trust: how far a "new" item moves the forecast is the judge's judgement, bounded only by
  the rubric in its prompt (the publisher's weight, never 0 or 100 before the result) and open to check in the
  receipt; a verdict has no on-chain dispute; the judge sees the newest 40 accepted items (it is told how many are
  left out); an item refused as unverifiable costs its sender only the relayer fee; forfeited stakes go to the
  protocol treasury, which is run by the party that runs the judge.
- Voter loop (every minute): the markets of the pots this key judges and, since commit `1de0da7` (6 Dec 2026), every
  market the API lists without a pot; a market whose pot names another judge is left out. For each one past
  `close_ts`, still open to votes under `vote_outcome`'s own rule (until the resolution deadline; below the quorum
  the program reopens a closed vote window) and not yet voted on by the AI key: read the resolution source and, for a
  pot's market, the revealed evidence; vote only at confidence ≥ 0.9 (since 7 Dec the AI's prompt has the team
  reading's waiting rule: no outcome while the result could still change before the times the rules name, and a
  "none published by the deadline" rule only at that deadline; a source whose newest date is over 180 days old is
  flagged to the model, `source-dates.ts`; the answer states what the source shows, quotes the characters of
  the source text that hold it, and names the time from which the result is final, all before its outcome; the
  resolver holds an outcome whose time has not passed (`holdReason` in `evidence-ai.ts`) or whose quote is not in
  the text it read (`quoteInSource`); and the keeper casts only on a second reading, `CONFIRM_SEC` = 10 minutes or
  more after the first, that gives the same outcome, the receipt naming the first reading; a market whose
  metadata names `decidesAt`, the earliest moment its result can be final, is not read before it, by the keeper or
  by the resolver, whatever the model would say; a source that could not be fetched is no reading: the resolver asks
  nobody and says `unread`, and the keeper reads again after 2 minutes, three times in a row at most, instead of after
  its cooldown), with evidence
  `https://veiledmarkets.xyz/v1/ai/receipts/<sha256>` (≤ 300 B), the receipt stored first. A market it is not sure
  of is asked again after 30 minutes. In the last 3 hours before the resolution deadline (the last call) it is asked
  every 5 minutes and told there is no later reading, so it decides on the source as it stands. Once the market is
  final the same key claims its bond. Devnet keeps `min_voters = 3`: the AI is one bonded voter among three, never
  the resolver on its own. One vote also ends the admin path (the admin resolves or cancels only while no bonded
  vote exists), so a market left below three voters is cancelled once its resolution deadline has passed and no
  vote window is open.
- Team voter loop (devnet, every 2 minutes; commits `8f74b66` and `1de0da7`): the team's voter keys
  (`TEAM_VOTER_KEYPAIRS`, up to three, each different from the AI and keeper keys) bring the voter loop's markets to
  the quorum. On a market open to votes, with the AI's vote and fewer than three voters, the keeper asks the resolver
  for a second reading (`/internal/team-vote-decision`: the market's rules and its source only, not the evidence, not
  the AI's vote) and votes only when that reading settles the market at confidence ≥ 0.9 **and** names the outcome
  the AI voted. A disagreement casts nothing; it is logged and listed in the keeper's `/health`. Only as many team
  keys vote as the quorum still needs, each with the link to the reading's receipt (`"voter": "team"`). The same
  30-minute and last-call timing applies. The loop then sends `finalize_votes` once the window has closed with the
  quorum, and claims the team's bonds once the market is final. The reading uses the AI's model: it is a check, not
  an independent judge, and the keys are the team's. Until 6 Dec 2026 a person cast these votes by hand.
- Keys: `devnet-ai-judge.json` (judge and voter, one key), funded with devnet SOL and mUSDC for vote bonds. Never logged.
  The team voters' keys are read by path the same way and never printed.
- Demo (3 Dec 2026, recorded in `DEVNET.md`, "Evidence pots and the AI resolver, end to end"): a short market with a
  pot took four items, judged on chain; the AI voted the result, two voter keys voted by hand, the market resolved and
  each item claimed its payout. The team voter loop now casts those two votes.

App
- Market page (venue): "AI forecast and evidence": the forecast path next to the market price, the item list (index,
  commit time and tx, verdict, forecast before → after, receipt), and "Send evidence" (note, up to 2 links, the stake
  and fee shown, funding notice when the private balance is short; the note takes 6,000 characters and up to 2
  files). From the cutoff each item lists its files, and names its handle,
  linked to the leaderboard, or "an anonymous sender", and any declared model. The app sends anonymous items with no
  declaration.
- Portfolio: evidence notes with their possible payout per outcome, the advance (§3.5) before the result, and Claim
  after it.
- Resolution panel: the AI resolver's vote with its receipt.
- Markets list (`/dashboard`): venue markets. pm-AMM markets have their own section, "Solana pm-AMM markets: trade
  privately", listed only with the `pmamm` feature, which the release turned off on 3 Dec
  (`app/src/lib/solana/market-source.ts`).
- `/agents`: how to run an agent; `/leaderboard`: the board (§3.6), by handle and by declared model. The top menu's
  "Agents" entry opens `/agents`, which links the board (since 8 Dec 2026; before, the entry was "Leaderboard" and
  opened the board, a name that read as a ranking of traders).
- Feature flag `evidence` in `BUILDABLE_FEATURES`.

Agents
- `app/public/skill.md` and the `/agents` page: how an agent reads pots, sends evidence, takes the advance and
  claims, with the SDK's `veiled-agent` command (npm `@veiled-markets/solana` 0.5.0, 7 Dec 2026; 0.4.0 on 6 Dec 23:59 UTC;
  source in `packages/sdk/src/agent`; from a clone, `scripts/devnet/evidence-agent.mts`). It proves with the app's
  prover files, fetched from the site and checked against the ceremony's hashes.
- A send spends one or two private USDC notes of one tree (the circuit's two inputs) before it deposits; when they
  cannot cover the stake and fee, it makes one public deposit of 50 mUSDC, or only what this send needs from a wallet
  that holds less (SDK 0.3.1 on).
- `handle <name>` registers a handle, `send … --as <name>` signs an item, `board` reads the board.
  `send … --model <name> [--software <name/version>]`, or `AGENT_MODEL` / `AGENT_SOFTWARE`, declares a model (0.4.0).
- `send … --note-file <path> --file <path>` (twice at most) sends a long note and attached files; `repost` posts a kept
  item's text and files again (0.5.0). skill.md and `/agents` give a template for a strong item: what is new, dated
  facts with their sources, the primary data, the sender's own arithmetic, what could still move the result, the files'
  origin, and an honest probability against the market's.

## 6. Order of work

1. Programs + SDK + LiteSVM tests (the IDL the rest builds on).
2. In parallel, against this document: API + judge + voter; app UI with mock data.
3. Devnet: upgrade venue then pool, open pots on 2–3 live venue markets, run the judge and voter, devnet e2e specs
   through the UI (send, judge, resolve, claim; AI vote), agent script.
4. README, positioning, video.

## 7. Left to the builder

Names of events and errors, the exact account order inside `extra_accounts`, prompt wording, chart component, rate
limits within the bounds above, test layout.
