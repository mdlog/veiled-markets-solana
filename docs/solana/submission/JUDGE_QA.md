# Judge Q&A: the hardest questions, with honest answers

Who will ask (`docs/solana/research/01-judges-organizer.md`; the identities are inferred and UNVERIFIED):
- **The Solana Foundation's privacy lead.** Will check the trust model line by line.
- **Solflare.** Ships notes, a Merkle tree, nullifiers and Groth16 in Private Mode, and rewards honest trust tables.
- **World.** A prediction market inside Phantom; brand line "No hidden books".
- **Phoenix.** A business-development lens.

We do not enter Spark's pm-AMM bounty (`FORM.md`, Step 4), so this file has no Spark section.

Format: **Say** is the 2–3 sentence spoken answer. **If pressed** adds detail. **Evidence** is where to point.
Feature status comes from one place, the README's [What works today](../../../README.md#what-works-today) table.
Re-read it before answering "is X in the app?".

## Say these before anyone asks

- **What is real.** "Everything on the explorer is real devnet. The app runs on our venue program: real-event
  markets, private creation, trading and liquidity, evidence pots, bonded resolution, turbo and parlays. Each was run
  through the UI on devnet, and the README links a transaction for each. The in-browser demo pool runs only with
  `?source=mock`, and it says so."
- **Setup, keys and audit.** "Devnet only. Unaudited. The proving key comes from a ceremony with one party: three
  contributions by us on two machines and a mainnet beacon. On devnet the admin is one key, the venue committee's
  three keys are ours, and the AI judge is one key we run."
- **What we don't hide.** "Deposits, withdrawals, prices, volume, every trade's size and side, every vote and every
  forecast are public. We hide which wallet holds which position and which wallet sent a piece of evidence. Money can
  only go back to the wallet it came from."
- **pm-AMM.** "Until 3 Dec the app also traded pm-AMM markets. We took them off the list to enter as a venue. The
  integration stays in the program, and shares already held still sell and redeem."

---

### Q1. "Why did you drop the pm-AMM?"

**Say.** Our wedge is resolution you can check, and on pm-AMM that was not ours to build. Each pm-AMM market's
authority resolves it: our admin for curated markets, the creator for external ones. We could vet a resolver, not
make its decision checkable. On our venue the rules are hashed into the market, an AI review checks them before it
opens, the AI votes with a bond and a public receipt, anyone can dispute, and the market page shows how it was decided.

**If pressed.**
- **It worked.** Relayer-signed BUY, SELL and REDEEM ran on devnet. The five CPIs, their LiteSVM tests and the devnet
  record stay, and a build with `VITE_FEATURES=pmamm` lists the markets again.
- **The venue does more in this design:** private creation, parlay legs priced on same-slot snapshots, pari-mutuel
  turbo, and resolution we can make checkable. Its markets are Yes/No, like pm-AMM's.
- **The bounty.** We do not enter Spark's "Best use of the pm-AMM". Its rule that pm-AMM be "a core part of the
  product" no longer holds, by our choice.

**Evidence.** README "Why the pm-AMM, and why the app sunset it"; the pm-AMM rows of "What works today".

### Q2. "What happens to people holding pm-AMM shares?"

**Say.** They can still exit. The market page, by direct link, still sells them, and Portfolio redeems them once the
market resolves, with or without the flag. SELL, REDEEM and WITHDRAW never depended on listing. Only new private buys
stopped.

**If pressed.**
- **Who holds them.** Our own test wallets. Every pm-AMM trade was our testing (2 Dec: 9 BUY, 5 SELL, 1 REDEEM).
- **The old limit stays.** Pooled settlement is all-or-nothing per market. If pm-AMM's claim fails for a market, no
  private winner there can redeem until it succeeds, and an expired market that is never resolved locks its shares.
- **Radar,** the pm-AMM wallet tracker, is hidden in the release build.

**Evidence.** README "What works today" (the sunset rows), "pm-AMM markets (actions 1–4)", "Known limits".

### Q3. "What does the 'Rules locked' card actually check?"

**Say.** Before you trade, your browser hashes the rules the page shows and compares that hash with the
`metadata_hash` on the market's account, read straight from the Solana RPC, not from our API. It also checks the
hash against the market id. If they differ, the card says "Rules do not match the chain". It also states the
resolution schedule: votes, disputes, the committee, the deadline.

**If pressed.**
- **What it proves.** The text you read is the text committed at creation; the private MKT_CREATE proof binds the
  metadata hash. It does not prove the rules are good. That is the AI review's job before the market opens.
- **What it relies on.** The RPC endpoint your browser reads.

**Evidence.** README "Before a trade: the rules locked on chain"; `app/src/lib/solana/rules-lock.ts`;
`app/src/components/solana/LockedRules.tsx`.

### Q4. "How do I see how a market was decided?"

**Say.** Open the market's **Settlement report** tab. It lists every step in order: the rules locked at opening, the
evidence pot, the close, the AI's vote and receipt, the bonded votes, the dispute window, the committee if there was a
dispute or a tie, the settlement and the bond claims. Each step links its transaction.

**If pressed.**
- **Built from public data.** The tab reads our API, but every step links a transaction on the explorer, so you check
  it there, not on our word.
- **Two settled examples, 3 Dec.** Market 3130699985079955038 was disputed and decided by the committee (2 of 3, No,
  matching the Pyth reading). Market 3046565608907295194 settled by three bonded votes for No, one of them the AI's.

**Evidence.** README "Settlement report" row; `app/src/components/solana/SettlementReport.tsx`; DEVNET.md "Venue
resolution, end to end" and "Evidence pots and the AI resolver, end to end".

### Q5. "What does the AI review do? Has it refused anything?"

**Say.** Before the app creates a market, an AI scores it on clarity, verifiability, time bounds, source quality, and
manipulation or insider risk, and checks the open markets for a duplicate. Every score must be 7 or more. On 3 Dec it
refused a chess market and a Swiss Federal Council election market twice: first because the sources were news index
pages it could not read for the result, then because the source was a Wikipedia article anyone can edit.

**If pressed.**
- **Where it runs.** Off chain, in the app's create flow. The program does not check it. What anyone can check on
  chain is the rules hash (Q3).
- **The source check** also dropped two specs, GitHub release-tag markets for Agave and Kubernetes, when the tag API
  answered 404.
- **What is new.** The drafting and review helper is copied from our NEAR backend. The manipulation score and the
  duplicate check were added on 3 Dec.

**Evidence.** README "AI review before a market opens" row, "What's new during the hackathon"; DEVNET.md "Real-event
markets, opened at the AI forecast"; `services/resolver/src/market-ai.ts`.

### Q6. "How does an evidence pot pay? Can it be gamed?"

**Say.** Only an item's hash goes on chain first, so its slot fixes its place in line, and the API refuses the text
for a hash that is not on chain. The AI judge reads items in that order and writes its forecast before and after each,
on chain. The program pays by how far an item moved the forecast toward the real outcome, from a subsidy, so two
opposite items net zero or less: hedging does not pay, whoever sends them.

**If pressed.**
- **The 3 Dec run.** Four items. The one that moved the forecast toward the outcome was paid its 5 mUSDC stake plus
  3.69 from the subsidy. Two that moved it the wrong way got back 4.06 and 3.30 of their 5. The restatement was judged
  "duplicate of #0" and got its stake back, less the relayer fee.
- **Where the market opens.** Each real-event market opened at the same AI forecast its pot starts from.
- **The formula.** A rescaled Brier score, `Q = (1 + 2·p_o − Σ p_k²) / 2`; an item's Δ is Q after it minus Q after
  the judge's refresh.
- **Paid before the result.** An item judged new can take an advance, once: a tenth of its stake, never more than it
  is paid whatever wins. The claim pays the rest, so the total does not change.

**Evidence.** README "Evidence pots and the AI resolver"; DEVNET.md "Evidence pots and the AI resolver, end to end";
`docs/solana/EVIDENCE-DESIGN.md`.

### Q7. "Can your AI judge or AI voter cheat?"

**Say.** The judge is one key we run, trusted for its forecasts only, and its model call is not verified on chain.
What makes it checkable is timing: every forecast is on chain before the outcome is known, with the hash of a receipt
that is public from the cutoff. It cannot take a stake, change a payout or see who sent an item. The voter is an
ordinary bonded voter: it can be disputed and lose its bond, and a market still needs three voters.

**If pressed.**
- **It abstains.** It votes only at confidence 0.9 or more. On 3 Dec it declined at the close, because the reading
  was 10 minutes away, then read the candle and voted No at 0.97.
- **Receipts match.** On 3 Dec the sha256 of a served receipt equalled the hash the judge committed.
- **Costs.** Model calls are capped per hour and per day. An item left unjudged is refunded.

**Evidence.** README "Known limits" (evidence pots and the AI resolver); DEVNET.md "Evidence pots and the AI
resolver, end to end".

### Q8. "What happens if a market is cancelled?"

**Say.** Every position gets a pro-rata refund: MKT_REFUND pays `q × outcome_collateral / outcome_shares`, so a share
gets back its part of what that outcome's buyers paid in. Portfolio states each position's refund, read from the
market's account, before you claim. Every bond is returned.

**If pressed.**
- **Not yet on devnet.** MKT_REFUND is tested in LiteSVM; it has not run on devnet.
- **No pause.** REFUND has no pause check.
- **What is not refunded.** Fee pots. Evidence stakes on a cancelled market come back in full.
- **Who cancels.** The admin, only while no bonded vote exists; a committee that misses its deadline also ends in a
  cancel.

**Evidence.** README "Refunds on a cancelled market" row, "Resolution", "Known limits";
`app/src/lib/solana/venue-refund.ts`.

### Q9. "What can an agent do here?"

**Say.** The For agents page (`/agents`) gives a read-only starter in one command, a `skill.md` and the limits. An
agent reads the open pots, sends dated, sourced facts privately and claims what the program pays. Its wallet is not in
the commit or the claim; the relayer signs both.

**If pressed.**
- **The starter:** `curl -fsSL https://veiledmarkets.xyz/agent-start.mjs | node --input-type=module - pots`.
- **Sends, advances and claims** go through the SDK's `veiled-agent` command, on npm as `@veiled-markets/solana`
  (`npx -y -p @veiled-markets/solana@0.4.0 veiled-agent pots`; source in `packages/sdk/src/agent`), the same SDK and prover
  as the app.

**Evidence.** README facts table ("For AI agents"); `app/public/skill.md`.

### Q10. "Why should I trust your committee?"

**Say.** On devnet you shouldn't, and we say so: all three members are keys we hold, with a quorum of 2. What
limits the committee is where it can act. It decides only a market that was disputed, tied, or not decided in time.
A market where bonded voters agree and nobody disputes resolves by their vote, and the admin cannot override them.

**If pressed.**
- **Votes cost money.** Each vote is public and bonded: max(1 mUSDC, 1 % of the market's collateral) on devnet. Losing
  bonds go pro rata to the winning side. A dispute costs 3× the total bonded.
- **It has run once.** In the 3 Dec resolution run a dispute escalated a market, and 2 of 3 members voted No, matching
  the Pyth reading. The disputer lost its bond.
- **Mainnet** needs distinct signers or a multisig for the committee (NEAR-PORT R-9).

**Evidence.** `solana/programs/veiled_venue/REPORT.md` "Resolution"; DEVNET.md (the committee, the bond floor, the
resolution run).

### Q11. "What stops the relayer from censoring me?"

**Say.** Nothing stops it from refusing; it can delay or refuse. What it cannot do is change your action, amount,
fee or recipient, because the proof binds them. And it is not a gatekeeper. `transact` accepts any signer as the fee
payer, so if our relayer refuses, anyone can submit your valid proof. The cost is that the submitter's wallet appears
as the signer.

**If pressed.**
- **Exits are never paused.** Neither the pool nor the venue can pause WITHDRAW, REDEEM, REFUND, LP withdrawal or
  turbo and parlay claims.
- **A proof expires.** The relayer can hold one only until `valid_until`, capped at 1 hour, and it can sandwich a
  trade only up to your `min_output`.
- **Fees** never go to the relayer: they go to the Treasury and are capped on chain.
- **What it sees.** Your IP. The service uses IPs in memory for rate limits and logs neither IPs nor URLs.
- **v1 has one relayer.** An on-chain relayer registry is not built.

**Evidence.** `solana/programs/veiled/src/instructions/transact.rs` (`relayer: Signer`, no address check);
`services/api/README.md` (logging); the README trust table.

### Q12. "Devnet only? When is mainnet? Is it audited?"

**Say.** Devnet only, with test mUSDC and no real money. It is not audited. Mainnet waits on a multi-party ceremony,
an external audit and a legal review. The relayer refuses to start on mainnet in code.

**If pressed.**
- **The program's gate.** With the ceremony key, the program's setup-level check no longer refuses mainnet
  (`crypto.rs`). The code-level block is the relayer (`services/api/src/config.ts`), plus our decision.
- **What we did instead of an audit.** A review of `veiled` with a PoC per finding (1 critical, 1 high, 3 medium,
  1 low, all six fixed with regression tests); a review of the venue's first stage (7 fixes); over 215 LiteSVM tests
  on both programs.
- **Not reviewed.** The venue's resolution, turbo and parlay stages, the evidence pots added on 3 Dec and their
  advance added on 4 Dec, and the `veiled` changes for the venue actions have no review on record beyond their tests.

**Evidence.** `docs/solana/reviews/program-review-2026-12-02.md`; `solana/programs/veiled_venue/REPORT.md`;
`solana/NOTES.md` (feature gates); README "Security".

### Q13. "Who are the users? Do you have any?"

**Say.** Traders whose wallet is already known, so each position gets copied or traded against; people whose bet
could become news only because their wallet is public; and agents that find facts. We have no outside users yet.
Every deposit and trade on devnet is our own testing, and we count none of it as traction.

**If pressed.**
- **Counts.** On 4 Dec about 16:15 UTC: 32 screened deposits and 122 relayed private actions, from 6 wallets that
  are all the team's (3 test keys, the lead's wallet and 2 wallets for agent tests); 21 of the actions are pm-AMM
  trades and redeems. On 3 Dec we opened 14 real-event markets, each with a pot; 4 stay open through judging.
  TODO(traction): recount at submission, team wallets left out.
- **The need is shown elsewhere** (`research/02` §1):
  - StarkWare's OffMarket puts a ZK pool in front of Polymarket. It has been public since 14 Oct 2026, is capped at
    $1,000 per account and publishes no user numbers.
  - Avail's ShieldTX measured a median 63 bps of extra cost per copied Hyperliquid trade. That is a vendor study.
  - Bloomberg found 57 % of flagged prediction-market wallets were created less than 24 hours before the trade.
- **The problem on chain.** Radar listed every pm-AMM holder by wallet on devnet. It is hidden since the sunset; the
  README keeps its screenshot.

**Evidence.** README "The problem"; `FORM.md` "The last recount"; `docs/solana/POSITIONING.md`;
`docs/solana/research/02-problem-competition.md`.

### Q14. "Isn't this just a mixer?"

**Say.** No. A mixer breaks the link between money in and money out, and Veiled keeps that link on purpose. Every
note carries the hash of the wallet that deposited it. The program computes that hash from the signer, and the
circuit makes every new note keep it. A withdrawal pays only that wallet, and only with a fresh screening
attestation. We hide the positions you held in between, not where the money went.

**If pressed.**
- **The one way around this was closed.** Our review found it: an uncapped relayer fee paid to any account (F-01,
  critical). Fees now go only to the Treasury, capped at 1 USDC, and the PoC is a regression test.
- **Venue notes are origin-bound too.** LP, turbo, parlay, share and evidence notes all keep the same origin.
  Protocol fees leave the venue only for the Treasury.
- **Value can still move by trading.** Winning against a counterparty moves value, as on any market. The AI review's
  manipulation score is there to refuse markets that someone could steer.

**Evidence.** `docs/solana/ARCHITECTURE.md` §3, §7; review F-01; `solana/programs/veiled_venue/REPORT.md` V1–V7.

### Q15. "Isn't this an insider-trading haven?"

**Say.** Prices, volume and every trade stay public, so informed money still moves the price where everyone can see
it. Before a market opens, the AI review scores manipulation or insider risk and refuses anything under 7. What
disappears is the public wallet-to-bet link, not the legal one: deposits and withdrawals are public and screened, and
an owner can hand over a receipt or a viewing key that anyone can check against the chain.

**If pressed.**
- v1 has no KYC and no viewing key held by a compliance firm. OffMarket gives one to a compliance firm
  (`research/02`), and we would weigh that for mainnet.
- For World's "no hidden books": the books stay public. Only the holder is hidden.
- Short markets are manipulable whatever the privacy: one-sided bursts on Binance moved BTC seconds before 5-minute
  resolutions on Polymarket (`research/02`). That applies to our turbo rounds too.

**Evidence.** `/trust`; `/verify`; `docs/solana/PRD.md` §6; README "AI review" row.

### Q16. "Who can freeze my funds?"

**Say.** No one can freeze withdrawals.
- **Pool.** The guardian can only pause deposits.
- **Venue.** A pause can stop only BUY and SELL, creation, LP adds, turbo opens and bets, and parlay buys. REDEEM,
  REFUND, LP withdrawal and claims have no pause check.
- **Timelocked settings.** Settings that could block exits change only after a public timelock: 10 minutes on devnet,
  72 hours on mainnet.

**If pressed.** Who *can* block an exit, as the Trust page states:
1. **The screening service.** It can refuse one wallet's attestation, which blocks that wallet's withdrawal.
2. **The upgrade authority.** On devnet it is the admin, one key (`DcrXyn…`), for both programs. It can replace the
   code.
3. **For pm-AMM shares held from before the sunset,** a market that is never resolved locks its shares.

**Evidence.** Review F-04; `solana/programs/veiled_venue/REPORT.md` (`set_paused`); README "Known limits".

### Q17. "How big is the anonymity set?"

**Say.** Small. Today it is our own test wallets, so the set is effectively one team. Timing is the main leak: if you
deposit and trade a minute later while nobody else is active, an observer can guess. The app tells you to wait and
vary amounts.

**If pressed.**
- **One pool, one set.** The pool serves every market and every venue feature.
- **Exits reveal the net.** A withdrawal reveals its origin and amount, so the net result of each deposit-to-exit is
  visible. The positions in between are not.
- **Sizes are public.** Trades, turbo bets, parlay tickets and evidence stakes show their size on chain, not their
  owner.
- **No batching in v1.** We do not batch or delay relays.

**Evidence.** README "What is public and what is hidden", "Known limits".

### Q18. "What about the trusted setup?"

**Say.** The key comes from a phase-2 ceremony with three contributions, all by one party: the project owner, on a
desktop and a Google Cloud Shell VM. The final step was a Solana mainnet blockhash announced in advance. Whoever
controlled both machines and kept the randomness could forge proofs. A real multi-party ceremony is a pre-mainnet
step.

**If pressed.**
- `ceremony.mjs verify` checks the transcript: hashes, the contribution chain, the announcement order, and `snarkjs
  zkey verify`. Anyone can re-run it.
- The contributor kit is ready (`make-kit.sh`). The venue's note kinds needed no new setup, because `spend_v2` did
  not change.

**Evidence.** `circuits/ceremony/RESULT.md`; `circuits/ceremony/README.md`; the `/trust` page, "Trusted setup".

### Q19. "What stops a market creator from rugging traders?"

**Say.** In the venue the creator is anonymous and has no resolution power: markets settle by bonded votes, one
dispute and the committee. The creator's liquidity is an LP note, and the creator fee goes to the market's LP pot,
not to a wallet. The AI review scores whether the creator or an insider could steer or learn the result first.

**If pressed.** On pm-AMM our review showed it could happen: a thin market's creator pulled liquidity and resolved
against a private buyer (F-05). The fix was unlisted external markets and a buy cap. Since 3 Dec the app lists no
pm-AMM markets.

**Evidence.** Review F-05; README "Venue markets (actions 5–11)"; NEAR-PORT D-4.

### Q20. "Can whoever settles a turbo round pick the price?"

**Say.** Within a narrow window, yes, and we disclose it. No instruction takes a price: the program reads Pyth on
chain. But any Full Pyth update published between the close and the end of the window can settle: 60 s for SOL,
150 s for BTC. Pyth updates are permissionless. Our keeper settles on the first qualifying update it sees.

**If pressed.**
- **Rails.** Settle checks the feed, Full verification, confidence ≤ 0.5 % of the price and a move ≤ 50 %.
- **Refunds.** A round whose winning side has no stake is cancelled, and every stake refunds.
- **Unclaimed stakes** go to the Treasury after 30 days.
- **In the app.** A private bet and its claim ran through the UI on devnet (README "Turbo" row).

**Evidence.** `solana/programs/veiled_venue/REPORT.md` "Turbo", residual risks; `services/keeper/README.md`.

### Q21. "Can parlays drain your house pool?"

**Say.** The pool takes the house side, so a run of winners costs it. The rules bound one ticket at a time: approved
legs only, a per-leg cap on depth, the pool must cover 110 % of open exposure, and odds come from reserves
snapshotted at the start of the slot, so a leg trade in the same slot cannot skew them. The caps are per ticket, not
aggregate, and we list that as a limit.

**If pressed.**
- **The admin funds the pool** (300 mUSDC on devnet). Withdrawals go only to the Treasury and must leave 110 % of
  the exposure.
- **An unclaimed winning ticket keeps its payout reserved forever.** There is no expiry.
- **Claims** are deployed and tested, waiting for the first ticket's legs to resolve.

**Evidence.** `solana/programs/veiled_venue/REPORT.md` "Parlays"; DEVNET.md (the pool and the first ticket).

### Q22. "What did you build in this hackathon, and what came from your NEAR project?"

**Say.** Built new on Solana:
- both Anchor programs, the note pool and the venue, with the evidence pots;
- the `spend_v2` circuit port and its ceremony;
- the SDK, the relayer, indexer and API, and the keeper with the AI judge and voter;
- on 3 Dec: the rules-locked check, the settlement report, the review's manipulation score and duplicate check,
  opening at the AI forecast, refunds in Portfolio, the For agents page and 14 real-event markets.

Reused, and disclosed:
- **The app's UI** is our pre-hackathon NEAR frontend, copied verbatim in one commit and then ported.
- **The venue** re-implements the NEAR contract's rules for markets, resolution, turbo and parlays.
- **The AI drafting and review helper** is copied from the NEAR backend.

**If pressed.**
- The tag `pre-solana-hackathon` is the baseline. The first Solana commit, `98e1e48`, is from 2 Dec, after the 1 Dec
  launch.
- The NEAR app had an AI vote. Nothing of the evidence pots existed there.
- The copy commit `08192e9` holds the 263 copied UI files. `git diff pre-solana-hackathon:frontend solana:app` shows
  the port.

**Evidence.** README "What's new during the hackathon"; `docs/solana/NEAR-PORT.md`; `app/PORT-REPORT.md`.

### Q23. "Why not just use Solflare Private Mode or Helius Privacy Rings?"

**Say.** They hide a different thing. Private Mode on the default Ring hides balances and amounts, but who paid whom
stays public and private balances cannot be used in dApps yet. Private Mode hides your balance; Veiled hides your
positions.

**If pressed.**
- Anonymous Custom Rings would hide the trader, but our research found them on devnet only (`research/03`).
- An exit to Rings is on our roadmap and is not built.

**Evidence.** `docs/solana/research/02-problem-competition.md`; `research/03-feasibility-compliance.md` §4.4.

### Q24. "Is this legal?"

**Say.** We don't claim legal clearance anywhere. Real-money prediction markets are a legal limit for the team, so v1
runs only on devnet with test collateral, and mainnet requires a legal review first. The relayer refuses mainnet in
code.

**If pressed.** The compliance controls (screening, caps, origin-bound exits, disclosure) are built for any
jurisdiction. Whether a given operator may run this on mainnet is a legal question we have not answered.

**Evidence.** `docs/solana/POSITIONING.md` (risk table); the `/trust` page, "Devnet only".

### Q25. "Where are perps, and how does this make money?" (Phoenix)

**Say.**
- **Perps** are v2 and not started.
- **Revenue today**, all to the Treasury:
  - the relayer fee (≤ 1 USDC per action);
  - the venue's protocol fee (0.5 % of each trade on devnet);
  - the parlay win fee (2 %);
  - turbo fee pots.

**If pressed.** The unit economics are not proven:
- **Nullifier rent.** Each private action locks 2 × 946,560 lamports of rent that is never recovered. A compressed
  nullifier set must replace that before mainnet.
- **Rent in creation fees.** With the 1 USDC fee ceiling, the relayer stops creating markets once SOL is above about
  $164.

**Evidence.** `services/api/NOTES.md`; `services/api/VENUE-REPORT.md` §4, §8; README "Venue markets", "Known limits".

---

## One line against each named competitor

Sources: `docs/solana/research/01` and `02`. Where the research marks a claim UNVERIFIED, so do we.

| Who | One line |
|---|---|
| **World** (judge) | World keeps every book public, and so does Veiled. Veiled hides only who holds a position, and shows how each market was decided |
| **Solflare Private Mode / Helius Privacy Rings** | They hide balances and amounts; Veiled hides positions. Rings is our planned exit rail (not built) |
| **StarkWare OffMarket** (Polymarket, Starknet) | Each OffMarket position sits in a fresh public Polygon wallet with visible P&L. Veiled keeps positions as notes in one pool |
| **Privacy Cash** (Solana shielded pool) | Privacy Cash paused deposits after hack funds reached it. Veiled screens deposits *and* exits, and exits only to the origin wallet |

## Honest "what's next"

1. A multi-party ceremony.
2. An external audit and a legal review, then a decision on mainnet.
3. Distinct committee signers and a multisig admin.
4. A compressed nullifier set.
5. An exit to Privacy Rings; perps (v2).

We do not promise dates.
