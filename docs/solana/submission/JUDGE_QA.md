# Judge Q&A: the hardest questions, with honest answers

Who will ask (`docs/solana/research/01-judges-organizer.md`; the identities are inferred and UNVERIFIED):
- **The Solana Foundation's privacy lead.** Will check the trust model line by line.
- **Solflare.** Ships notes, a Merkle tree, nullifiers and Groth16 in Private Mode, and rewards honest trust tables.
- **World.** A prediction market inside Phantom; brand line "No hidden books".
- **Phoenix.** A business-development lens.
- **Spark.** pm-AMM: traction, and "why the pm-AMM".

Format: **Say** is the 2–3 sentence spoken answer. **If pressed** adds detail. **Evidence** is where to point.
Feature status comes from one place, the README's [What works today](../../../README.md#what-works-today) table.
Re-read it before answering "is X in the app?", because some cells are `TODO(ui)` and change this week.

## Say these before anyone asks

- **Real vs simulated.** "Everything you see on the explorer is real devnet. The app runs the private pm-AMM flow
  against our deployed program and relayer, and the BUY and SELL are signed only by the relayer. Markets, creation,
  LP, resolution, turbo and parlays are live on chain in our second program, `veiled_venue`. We are wiring them into
  the app this week, so today we show them on the explorer. If the API is down, the app falls back to a demo pool
  that says DEMO on every screen."
- **Setup, keys and audit.** "Devnet only. Unaudited. The proving key comes from a ceremony with one party: three
  contributions by us on two machines and a mainnet beacon. On devnet the admin is one key, and the venue
  committee's three keys are ours."
- **What we don't hide.** "Deposits, withdrawals, prices, volume, every trade's size and side, and every vote are
  public. We hide which wallet holds which position. Money can only go back to the wallet it came from."

---

### Q1. "Why should I trust your committee?"

**Say.** On devnet you shouldn't, and we say so: all three members are keys we hold, with a quorum of 2. What
limits the committee is where it can act. It decides only a venue market that was disputed, tied, or not decided in
time. A market where bonded voters agree and nobody disputes resolves by their vote. The admin cannot override them
either.

**If pressed.**
- **Votes cost money.** Each vote is public and bonded: max(1 mUSDC, 1 % of the market's collateral) on devnet. Losing
  bonds go pro rata to the winning side. A dispute costs 3× the total bonded.
- **The committee has a deadline.** If it does not decide within the timeout, the market is cancelled and everyone is
  refunded by collateral, with every bond returned.
- **It is all on chain.** Committee votes are on-chain accounts anyone can read.
- **pm-AMM markets have no committee.** Their creators resolve them. Veiled's own curated pm-AMM markets are resolved
  by the admin from a written Coinbase-candle rule with a Pyth cross-check. Each step is in `DEVNET.md`.
- **Mainnet** needs distinct signers or a multisig for the committee (NEAR-PORT R-9).

**Evidence.**
- `solana/programs/veiled_venue/REPORT.md` "Resolution" (state machine, the admin's hand, K-2 split).
- `docs/solana/DEVNET.md` (the committee address, the bond floor).
- `scripts/devnet/venue-init.mts` (the devnet windows and bonds).

### Q2. "What stops the relayer from censoring me?"

**Say.** Nothing stops it from refusing; it can delay or refuse. What it cannot do is change your action, amount,
fee or recipient, because the proof binds them. And it is not a gatekeeper. `transact` accepts any signer as the fee
payer, so if our relayer refuses, anyone can submit your valid proof. The cost is that the submitter's wallet appears
as the signer.

**If pressed.**
- **Exits are never paused.** Neither the pool nor the venue can pause WITHDRAW, REDEEM, REFUND, LP withdrawal or
  turbo and parlay claims.
- **A proof expires.** The relayer can hold one only until `valid_until`, which is capped at 1 hour. It can sandwich a
  trade only up to your `min_output`.
- **Fees.** Fees never go to the relayer: they go to the Treasury and are capped on chain.
- **What it sees.** It sees your IP. The service uses IPs in memory for rate limits and logs neither IPs nor URLs.
- **v1 has one relayer.** An on-chain relayer registry is not built.

**Evidence.**
- `solana/programs/veiled/src/instructions/transact.rs` (`relayer: Signer`, no address check).
- `services/api/README.md` (logging).
- The README trust table.

### Q3. "Devnet only? When is mainnet? Is it audited?"

**Say.** Devnet only, with pm-AMM's test collateral and no real money. It is not audited. Mainnet waits on three
things: a multi-party ceremony, an external audit and a legal review. The relayer refuses to start on mainnet in code.

**If pressed.**
- **The program's gate.** With the ceremony key, the program's setup-level check no longer refuses mainnet
  (`crypto.rs`). The code-level block is the relayer (`services/api/src/config.ts`), plus our decision.
- **What we did instead of an audit.**
  - A review of `veiled` with a PoC per finding: 1 critical, 1 high, 3 medium, 1 low. All six are fixed, with
    regression tests.
  - A review of the venue's first stage, with 7 fixes.
  - LiteSVM tests on the real pm-AMM binary for both programs: 202 at the last count.
- **Not reviewed.** The venue's resolution, turbo and parlay stages, and the `veiled` changes for actions 5–15, have
  no review on record beyond their tests.
- **The design already works on mainnet.** pm-AMM is the same program there, and the `alt_bn128` compression
  syscalls are active on mainnet.

**Evidence.**
- `docs/solana/reviews/program-review-2026-12-02.md`.
- `solana/programs/veiled_venue/REPORT.md`.
- `solana/NOTES.md` (feature gates).
- README "Security status".

### Q4. "Who are the users? Do you have any?"

**Say.** The user is a prediction-market trader whose wallet is already known, so each position gets copied or
traded against. It is also anyone whose bet could become news only because their wallet is public. We have no
outside users yet. Every deposit and trade on devnet is our own testing, and we count none of it as traction.

**If pressed.**
- **Counts.** On 2 Dec about 22:30 UTC: 10 screened deposits and 29 relayed private actions (15 on pm-AMM). The rest:
  5 venue markets created, 1 venue buy, 1 venue sell, 1 LP add and 1 parlay. TODO(traction): recount at submission,
  team wallets left out.
- **The need is proven elsewhere** (`research/02` §1):
  - StarkWare's OffMarket puts a ZK pool in front of Polymarket. It has been public since 14 Oct 2026, is capped at
    $1,000 per account and publishes no user numbers.
  - Avail's ShieldTX measured a median 63 bps of extra cost per copied Hyperliquid trade. That is a vendor study.
  - Bloomberg found 57 % of flagged prediction-market wallets were created less than 24 hours before the trade.
- **What we can show live** is the problem: Radar lists every pm-AMM holder by wallet, straight from the chain.

**Evidence.** README "Traction"; `docs/solana/POSITIONING.md`; `docs/solana/research/02-problem-competition.md`.

### Q5. "Isn't this just a mixer?"

**Say.** No. A mixer breaks the link between money in and money out, and Veiled keeps that link on purpose. Every
note carries the hash of the wallet that deposited it. The program computes that hash from the signer, and the
circuit makes every new note keep it. A withdrawal pays only that wallet, and only with a fresh screening
attestation. We hide the positions you held in between, not where the money went.

**If pressed.**
- **The one way around this has been closed.** Our review found it: an uncapped relayer fee paid to any account
  (F-01, critical). Fees now go only to the Treasury, capped at 1 USDC, and the PoC is a regression test.
- **Venue notes are origin-bound too.** The venue mints LP, turbo, parlay and share notes, and every one keeps the
  same origin. Protocol fees leave the venue only for the Treasury.
- **Value can still move economically.** Trading against a counterparty can move value, as on any market. That is
  why external pm-AMM markets are vetted and each private buy is capped.

**Evidence.**
- `docs/solana/ARCHITECTURE.md` §3, §7.
- Review F-01, F-05.
- `solana/programs/veiled_venue/REPORT.md` V1–V7.

### Q6. "Isn't this an insider-trading haven?"

**Say.** Prices, volume and every pool trade stay public, so informed money still moves the price where everyone can
see it. What disappears is the public wallet-to-bet link, not the legal one. Deposits and withdrawals are public and
screened, and money exits only to the wallet that deposited. An investigator who identifies that wallet can ask its
owner for the history, and the owner can hand over a receipt or a viewing key that anyone can check against the
chain.

**If pressed.**
- v1 has no KYC and no viewing key held by a compliance firm. OffMarket gives one to a compliance firm
  (`research/02`), and we would weigh that for mainnet.
- For World's "no hidden books": the books stay public. Only the holder is hidden.
- Short markets are manipulable whatever the privacy: one-sided bursts on Binance moved BTC seconds before 5-minute
  resolutions on Polymarket (`research/02`). That applies to our turbo rounds too.

**Evidence.** `/trust`; `/verify`; `docs/solana/PRD.md` §6.

### Q7. "Who can freeze my funds?"

**Say.** No one can freeze withdrawals.
- **Pool.** The guardian can only pause deposits.
- **Venue.** A pause can stop only BUY and SELL, creation, LP adds, turbo opens and bets, and parlay buys. REDEEM,
  REFUND, LP withdrawal and claims have no pause check.
- **Timelocked settings.** Settings that could block exits (the screening key, the attestation lifetime, fee bounds)
  change only after a public timelock: 10 minutes on devnet, 72 hours on mainnet.

**If pressed.** Who *can* block an exit, as the Trust page states:
1. **The screening service.** It can refuse one wallet's attestation, which blocks that wallet's withdrawal.
2. **The upgrade authority.** On devnet it is the admin, one key (`DcrXyn…`), for both programs. It can replace the
   code.
3. **A pm-AMM market that is never resolved.** It locks its shares. Pooled settlement is all-or-nothing per market.

Venue fees can leave the vault only for the Treasury, and parlay pool withdrawals must leave 110 % of the exposure.

**Evidence.** Review F-04; `solana/programs/veiled_venue/REPORT.md` (`set_paused`, D-8); README "Known limits".

### Q8. "How big is the anonymity set?"

**Say.** Small. Today it is our own test wallets, so the set is effectively one team. Timing is the main leak: if you
deposit and trade a minute later while nobody else is active, an observer can guess. The app tells you to wait and
vary amounts.

**If pressed.**
- **One pool, one set.** The pool serves every market and every venue feature, so all users share one set.
- **Exits reveal the net.** A withdrawal reveals its origin and amount, so the net result of each deposit-to-exit is
  visible. The positions in between are not.
- **Sizes are public.** Turbo bets and parlay tickets show their size and side on chain, but not their owner.
- **No batching in v1.** We do not batch or delay relays.

**Evidence.** README "What is public and what is hidden", "Known limits".

### Q9. "What about the trusted setup?"

**Say.** The key comes from a phase-2 ceremony with three contributions, all by one party: the project owner, on a
desktop and a Google Cloud Shell VM. The final step was a Solana mainnet blockhash announced in advance. Whoever
controlled both machines and kept the randomness could forge proofs. That is stronger than the single-contributor
key it replaced, and weaker than a real multi-party ceremony, which is a pre-mainnet step.

**If pressed.**
- `ceremony.mjs verify` checks the transcript: hashes, the contribution chain, the announcement order, and `snarkjs
  zkey verify`. Anyone can re-run it.
- The contributor kit is ready (`make-kit.sh`). The venue's note kinds needed no new setup, because `spend_v2` did
  not change.

**Evidence.** `circuits/ceremony/RESULT.md`; `circuits/ceremony/README.md`; the `/trust` page, "Trusted setup".

### Q10. "Why the pm-AMM? And why do you also have your own AMM?" (Spark)

**Say.** Our pool has to trade atomically from a PDA, inside the instruction that checks the proof. pm-AMM quotes from
public state, so the proof binds `min_output` and the relayer simulates first. Positions can be sold before expiry,
and one `claim_winnings` settles every private holder. The app runs on pm-AMM today. The venue program covers what
pm-AMM markets cannot carry in this design: 3–4 outcomes, private creation with the creator's liquidity as a note,
parlay legs priced on same-slot snapshots, and pari-mutuel turbo.

**If pressed.**
- **Integration.** Veiled CPIs five pm-AMM instructions and pins its program ID and account layout. It caps each
  private buy at 10 % of the vault and uses `@pm-amm/sdk` math for quotes and Radar. 11 pm-AMM markets are listed for
  private trading.
- **No benchmark.** We did not benchmark an LMSR or an order book. This is design fit, not a measurement.
- **Cost.** pm-AMM's swap math is most of a private BUY (450k–750k CU when the market was not touched in the same
  second). A venue trade costs about 225k CU.

**Evidence.**
- README "Why the pm-AMM".
- `spikes/pmamm-cpi/README.md`.
- `services/api/NOTES.md`.
- `docs/solana/NEAR-PORT.md` §2.8.

### Q11. "What stops a market creator from rugging private buyers?"

**Say.** On pm-AMM our review showed it could happen. A thin market's creator pulled liquidity and resolved against
a private buyer (F-05). Now external markets register unlisted, the admin lists them only after vetting, and every
private buy is capped at 10 % of the vault. In the venue the creator is anonymous and has no special resolution
power: markets resolve by bonded vote, dispute and committee.

**If pressed.**
- **The external creator still resolves.** An external pm-AMM market is resolved by its creator, so listing it is a
  trust decision we make. On devnet we listed at most one market per creator.
- **A venue creator holds only an LP note.** The creator fee goes to the market's LP pot, not to a public wallet.

**Evidence.** Review F-05; `docs/solana/DEVNET.md` "External markets"; NEAR-PORT D-4.

### Q12. "Can whoever settles a turbo round pick the price?"

**Say.** Within a narrow window, yes, and we disclose it. No instruction takes a price: the program reads Pyth on
chain. But any Full Pyth update published between the close and the end of the window can settle: 60 s for SOL,
150 s for BTC. Pyth updates are permissionless. Our keeper settles on the first qualifying update it sees.

**If pressed.**
- **Rails.** Settle checks the feed, Full verification, confidence ≤ 0.5 % of the price and a move ≤ 50 %.
- **Fallbacks.** A round no one settles in time can be cancelled by anyone, and every stake refunds.
- **Unclaimed stakes** go to the Treasury after 30 days.
- **No bets yet.** No private turbo bet has run on devnet.

**Evidence.** `solana/programs/veiled_venue/REPORT.md` "Turbo", residual risks; `services/keeper/README.md`.

### Q13. "Can parlays drain your house pool?"

**Say.** The pool takes the house side, so a run of winners costs it. The rules bound one ticket at a time: approved
legs only, a per-leg cap on depth, the pool must cover 110 % of open exposure, and odds come from reserves
snapshotted at the start of the slot, so a leg trade in the same slot cannot skew them. The snapshot is new on
Solana, added for finding K-1 of our NEAR audit. The caps are per ticket, not aggregate, and we list that as a limit.

**If pressed.**
- **The admin funds the pool** from its own account. Withdrawals go only to the Treasury and must leave 110 % of the
  exposure.
- **An unclaimed winning ticket keeps its payout reserved forever.** There is no expiry.
- **Binding.** The ticket address is derived from the legs, the outcomes and a nullifier, so a relayer cannot swap a
  leg.

**Evidence.** `solana/programs/veiled_venue/REPORT.md` "Parlays"; `docs/solana/DEVNET.md` (the pool and the first
ticket).

### Q14. "Why aren't markets, turbo and parlays in the app?"

**Say.** They are on chain and tested, and the app gets them this week. The app is the NEAR UI ported to Solana, and
each feature turns on only after its devnet end-to-end test passes. Until then we show them on the explorer: the
parlay ticket, the keeper's rounds, the venue's create and trade transactions.

**If pressed.**
- The flags are in `app/src/lib/solana/config.ts` (`FEATURES`). Only `pmamm` is on.
- TODO(ui): update this answer as flags turn on.

**Evidence.** README "What works today"; `app/PORT-REPORT.md` §2.

### Q15. "What did you build in this hackathon, and what came from your NEAR project?"

**Say.** Built new on Solana:
- both Anchor programs, the note pool and the venue;
- the `spend_v2` circuit port and its ceremony;
- the SDK, the relayer, indexer and Radar API, and the turbo keeper;
- the devnet scripts and the tests.

Reused, and disclosed:
- **The app's UI** is our pre-hackathon NEAR frontend, copied verbatim in one commit and then ported.
- **The venue** re-implements the NEAR contract's rules for markets, resolution, turbo and parlays.
- **The AI drafting helper** is copied from the NEAR backend.

**If pressed.**
- The tag `pre-solana-hackathon` is the baseline. The first Solana commit, `98e1e48`, is from 2 Dec, after the 1 Dec
  launch.
- `git diff --name-status pre-solana-hackathon..solana` at `33a7052`: 881 added files and 1 modified, the root README.
  The old README is kept unchanged at `docs/near/README-near.md`.
- The copy commit `08192e9` holds the 263 copied UI files. `git diff pre-solana-hackathon:frontend solana:app` shows
  the port.
- The NEAR AI resolver that casts votes was not ported.

**Evidence.** README "What's new during the hackathon"; `docs/solana/NEAR-PORT.md`; `app/PORT-REPORT.md`.

### Q16. "Why not just use Solflare Private Mode or Helius Privacy Rings?"

**Say.** They hide a different thing. Private Mode on the default Ring hides balances and amounts, but who paid whom
stays public and private balances cannot be used in dApps yet. Private Mode hides your balance; Veiled hides your
positions.

**If pressed.**
- Anonymous Custom Rings would hide the trader, but our research found them on devnet only (`research/03`).
- An exit to Rings is on our roadmap and is not built.

**Evidence.** `docs/solana/research/02-problem-competition.md`; `research/03-feasibility-compliance.md` §4.4.

### Q17. "Is this legal?"

**Say.** We don't claim legal clearance anywhere. Real-money prediction markets are a legal limit for the team, so v1
runs only on devnet with test collateral, and mainnet requires a legal review first. The relayer refuses mainnet in
code.

**If pressed.** The compliance controls (screening, caps, origin-bound exits, disclosure) are built for any
jurisdiction. Whether a given operator may run this on mainnet is a legal question we have not answered.

**Evidence.** `docs/solana/POSITIONING.md` (risk table); the `/trust` page, "Devnet only".

### Q18. "Where are perps, and how does this make money?" (Phoenix)

**Say.**
- **Perps** are v2 and not started. The open problem is that a keeper needs liquidation data.
- **Revenue today**, all to the Treasury:
  - the relayer fee (≤ 1 USDC per action);
  - the creator half of pm-AMM's fee on Veiled-curated markets;
  - the venue's protocol fee;
  - the parlay win fee;
  - turbo fee pots.

**If pressed.** The unit economics are not proven:
- **Nullifier rent.** Each private action locks 2 × 946,560 lamports of rent that is never recovered. A compressed
  nullifier set must replace that before mainnet.
- **Rent in creation fees.** With the 1 USDC fee ceiling, the relayer stops creating markets once SOL is above about
  $164.

**Evidence.** `services/api/NOTES.md`; `services/api/VENUE-REPORT.md` §4, §8.

---

## One line against each named competitor

Sources: `docs/solana/research/01` and `02`. Where the research marks a claim UNVERIFIED, so do we.

| Who | One line |
|---|---|
| **World** (judge) | World keeps every book public, and so does Veiled. Veiled hides only who holds a position |
| **Solflare Private Mode / Helius Privacy Rings** | They hide balances and amounts; Veiled hides positions. Rings is our planned exit rail (not built) |
| **StarkWare OffMarket** (Polymarket, Starknet) | Each OffMarket position sits in a fresh public Polygon wallet with visible P&L. Veiled keeps positions as notes in one pool, on the same chain as the liquidity |
| **Privacy Cash** (Solana shielded pool) | Privacy Cash paused deposits after hack funds reached it. Veiled screens deposits *and* exits, and exits only to the origin wallet |
| **The other pm-AMM entries** | In the 2 Dec census of entry repos, none used privacy (`research/02` §3) |

## Honest "what's next"

1. Wire the venue into the app (markets, creation, LP, resolution; then turbo and parlays).
2. A multi-party ceremony.
3. Distinct committee signers and a multisig admin.
4. An external audit and a legal review, then a decision on mainnet.
5. A compressed nullifier set; an exit to Privacy Rings; perps (v2).

We do not promise dates for 2–5.
