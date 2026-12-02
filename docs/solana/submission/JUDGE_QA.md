<!-- trace: idea="Veiled Markets on Solana: private positions on public Solana prediction markets (pm-AMM)" | event="Solana Foundation: Perps and Prediction Markets" | deadline="2026-12-08 21:00 UTC (re-checked on the live event page 2026-12-02 09:45 UTC)" | source=submission-packager -->
# Judge Q&A: the 15 hardest questions, with honest answers

Who will ask (from `docs/solana/research/01-judges-organizer.md`; the identities are inferred and UNVERIFIED):
- **The Solana Foundation's privacy lead.** Builds Solana mixers and will check the trust model line by line.
- **Solflare.** Ships the same notes, Merkle tree, nullifier and Groth16 pattern in Private Mode, and rewards honest trust tables.
- **World.** A prediction market inside Phantom whose brand line is "No hidden books".
- **Phoenix.** Will look at it with a business-development lens.
- **Spark.** pm-AMM: traction, and "why the pm-AMM".

Format of each answer:
- **Say** is the 2–3 sentence answer, to be said out loud.
- **If pressed** adds the detail.
- **Evidence** is the file to point at.

## Say these before anyone asks

- **Real vs simulated.** "The markets, prices and holders you see are live devnet pm-AMM data. The private flow runs
  against our deployed devnet program: on 2 Dec a deposit, BUY, SELL and WITHDRAW ran there, and the BUY and SELL were
  signed only by the relayer ([BUY on the explorer](https://explorer.solana.com/tx/5Bf3SWTZkQz9jqWtqAMaUAFAHyB4zPip1vV6SRLG2TAsjT17Q2bJHZ1v8zZz4GGxvbeVVjdPkoh22ZYC5VMVFnB3?cluster=devnet); all four in `docs/solana/DEVNET.md`). The app also has a demo
  pool, clearly labelled DEMO. It only appears when the program or relayer can't be reached: the keys and proofs there are
  real, the chain is simulated. The full flow against the real program and the real pm-AMM binary is scripted
  on localnet in `scripts/e2e`."
- **Setup and audit.** "The trusted setup has a single contributor and the program is not audited. That is why this
  is devnet only, and why the program refuses to initialize on mainnet with this key."
- **What we don't hide.** "Deposits, withdrawals, prices, volume and every pool trade are public. We hide which wallet
  holds which position. We do not hide where money goes: it can only go back where it came from."

---

### Q1. "Isn't this just a mixer?"

**Say.** No. A mixer exists to break the link between the money that goes in and the money that comes out, and Veiled keeps
that link on purpose. Every note carries the hash of the wallet that deposited it, and the program computes that hash from
the signer. The circuit forces every change note and every new note to keep it. A withdrawal pays only that wallet, and
only with a fresh screening attestation. We hide which positions you held in between, not where the money went.

**If pressed.**
- Our own review found the one way around this: an uncapped relayer fee paid to any token account (F-01, critical). Alice could
  pay 99 USDC to an unscreened wallet. It is fixed. Fees can go only to the Veiled Treasury PDA, and they are capped on chain at
  `max_fee` ≤ 1 USDC. The PoC is now a regression test.
- The residual risk: trading against a counterparty can move value economically, as it would on any AMM. That is why
  external markets start unlisted and each private buy is capped at 10 % of the market vault's USDC (F-05).
- A depositor can create a note that another key spends. That note still exits only to the original depositor, so it is a gift
  that can be traded, not a laundering path (`solana/README.md` security notes).

**Evidence.**
- `docs/solana/ARCHITECTURE.md` §3, §7 (B1).
- `docs/solana/reviews/program-review-2026-12-02.md` F-01, F-05.
- `solana/tests/tests/review_poc.rs`.

### Q2. "Isn't this an insider-trading haven? The hackathon's own launch video is about an insider's position."

**Say.** Prices, volume and every pool trade stay public, so informed money still moves the price where everyone can see it.
What disappears is the public wallet-to-bet link, not the legal one. Deposits and withdrawals are public and screened,
amounts are capped, and money exits only to the wallet that deposited, so an investigator who identifies that wallet
can ask its owner for the history. The user can hand over one note receipt or a full viewing key, and anyone can check
either against the chain.

**If pressed.**
- We do remove the channel that exposed the Polymarket Maduro bet, public wallet tracking
  (`research/01` §3). Kalshi catches insiders through KYC and surveillance, not public positions (`research/02` §1.5).
- v1 has no KYC and no viewing key held by a compliance firm. StarkWare's OffMarket gives a master viewing key to a
  compliance firm (`research/02` §2c), and that is an option we would weigh for mainnet.
- For World's "no hidden books": the book stays public. Only the holder is hidden.

**Evidence.** The `/trust` page; PRD §6; the `/verify` page; `packages/sdk/README.md` "Selective disclosure".

### Q3. "Who can freeze my funds?"

**Say.** No one can freeze all withdrawals on short notice.
- The guardian can only pause deposits.
- Settings that could block exits (screening key, attestation lifetime, fee bounds) change only after a public timelock:
  10 minutes on devnet, 72 hours on mainnet. They are also bounded: fee ≤ 1 USDC, attestation lifetime ≥ 300 s.
- During a screening-key rotation, both the old key and the new key are accepted.

**If pressed.** Here is who *can* block an exit, as the Trust page states:
1. **The screening service.** It can refuse one specific wallet's attestation, which blocks that wallet's withdrawal. That
   is the trade-off of screened exits.
2. **The upgrade authority.** It can replace the program. On devnet today the admin and the upgrade authority are the
   same **single key**, `DcrXynXFRoyh1g5LHqPWHFGigXPTh2LuHYAm8ehXX29R` (`docs/solana/DEVNET.md`). Say so plainly, because
   the trust table says "Admin multisig". The program supports handing admin over (`propose_admin` / `accept_admin`), and
   the plan in ARCHITECTURE §10 is a Squads multisig. The guardian, which can only pause deposits, is a separate key.
3. **A market that expires and is never resolved.** It locks its shares, and pooled settlement is all-or-nothing per market.

Nobody can spend your notes. Only `transact` moves pool USDC, and `withdraw_treasury` cannot touch it. Our review proved the
admin *could* freeze withdrawals before the fix (F-04), with `min_fee = u64::MAX`. That is why the bounds and the timelock exist.

**Evidence.**
- Review F-04.
- `solana/README.md` security notes, "Admin surface".
- `solana/tests/tests/admin.rs` (timelock tests).

### Q4. "How big is the anonymity set?"

**Say.** Small today, and the Trust page says so. On devnet the set is the people who have used the pool. On 2 Dec that was
one team wallet with 3 relayed actions, so the set was effectively one (`docs/solana/DEVNET.md`). TODO(devnet): recount
the depositing wallets and private trades on the submission date, leaving out the team's wallets. Timing is the main leak. If you deposit and trade a minute
later while nobody else is active, an observer can guess, so the app tells you to wait and vary amounts.

**If pressed.**
- One pool serves every market, so all users share one set rather than one set per market.
- A withdrawal reveals its origin and amount. The net result of each deposit-to-exit is therefore visible; the positions in
  between are not.
- We do not batch or delay relays in v1. That is a roadmap item, not a claim.
- The landing page says "Private, not anonymous money".

**Evidence.** The `/trust` page, "Known limits"; PRD §6.

### Q5. "Why not just use Solflare Private Mode or Helius Privacy Rings?"

**Say.** They hide a different thing. Private Mode, on the default Ring, hides balances and amounts. Who paid whom stays
public, the owner signs every spend, and Solflare's own note says private balances can't be used in dApps yet. A market
built on the default Ring would still show the trader. In short: Private Mode hides your balance, and Veiled hides your positions.

**If pressed.**
- Anonymous Custom Rings would hide the trader, but they were not active on mainnet when we checked on 2 Dec (0 of 2
  RingConfig accounts active on mainnet, 8 of 8 on devnet).
- They use delegated decryption, meaning the provider can read your history. They would also mean rewriting our circuits in
  gnark/Xark, each with its own setup.
- We see Rings as an exit rail: withdrawals landing in the balance Private Mode shows. That is **not built yet**.

**Evidence.** `docs/solana/research/03-feasibility-compliance.md` §4.4; `research/02` §2b.

### Q6. "Do you have real users?"

**Say.** Not yet. There are no mainnet users and no real money, because v1 runs on devnet only. On devnet so
far it is the team's own smoke test: one wallet, a deposit, a BUY, a SELL and a WITHDRAW. That is a test, not users.
TODO(devnet): tester counts (wallets, private trades, volume) as of submission, if any. What we can show is the problem, live: Radar reads every pm-AMM
holder by wallet, straight from chain.

**If pressed.** The need is proven elsewhere:
- StarkWare launched OffMarket for Polymarket on 14 Oct 2026. It is capped at $1,000 per account and publishes no user numbers.
- Avail's ShieldTX measured a median 63 bps extra cost per copied Hyperliquid trade. That is a vendor study with n = 7.
- Bloomberg found 57 % of flagged prediction-market wallets were created less than 24 hours before the trade: fresh wallets are themselves a tell.

We cite these with those caveats (`research/02` §1).

**Evidence.** `docs/solana/research/02-problem-competition.md`; Radar screenshots 03, 04 and 09.

### Q7. "When is mainnet? Is it audited?"

**Say.** Not during this hackathon, and it is not audited. Two of the mainnet gates are enforced in code. The program
refuses to initialize on mainnet with a single-contributor key, and the relayer service refuses to start on mainnet in v1.
The other two gates are an external audit and a legal review.

**If pressed.**
- The design itself is ready for mainnet. pm-AMM is the same program there, and the alt_bn128 compression syscalls have been
  active on mainnet since epoch 641.
- What we did instead of an audit: a review with a PoC for every finding (1 critical, 1 high, 3 medium, 1 low). All six are
  fixed with regression tests. Nobody outside the team has re-reviewed the fixes.

**Evidence.**
- `solana/NOTES.md` #5 and the feature gates.
- `services/api/README.md`, "Configure".
- The review document.

### Q8. "What about the trusted setup?"

**Say.** Today's key is a development key from a single contributor. Whoever ran that setup could forge proofs,
including a withdrawal of the whole pool, and we state that plainly. The key is labelled `single-contributor` inside the
verifying key itself, and the program accepts it only on localnet and devnet. Every page footer shows the badge.

**If pressed.**
- The ceremony tooling is built and dry-run: at least 3 contributors, then a beacon from a Solana block hash at a slot announced at least 9,000 slots
  (about 1 hour) ahead, so neither the coordinator nor a contributor can pick it. `verify` checks that order from the transcript.
- A standalone contributor kit takes about 5 minutes per person.
- Phase 1 is the PSE Perpetual Powers of Tau, pinned by sha256.
- Ceremony status: run on 2 Dec 2026 as a one-party ceremony: 3 contributions from the project owner on 2 machines (desktop, Google Cloud Shell), then a Solana mainnet blockhash beacon announced in advance (`circuits/ceremony/RESULT.md`). Stronger than a single-contributor key, but not independent contributors; a multi-party rerun is a pre-mainnet step.

**Evidence.** `circuits/ceremony/README.md`; `circuits/ceremony/kit/CONTRIBUTE.md`; `circuits/build/MANIFEST.json`;
review I-06.

### Q9. "What stops a market creator from rugging private buyers?"

**Say.** Our review showed it could happen. The creator of a thin market pulled liquidity and resolved against a private buyer, for
a net gain of 989.99 USDC on a 1,000 USDC buy (F-05). It is fixed. External markets now register unlisted, the admin lists
one only after vetting its resolver, liquidity and time to expiry, and every private buy is capped at 10 % of the market
vault's USDC. Selling and redeeming never depend on listing.

**If pressed.**
- The creator of an external market still decides its resolution, so listing it is a trust decision we make for users.
- What vetting meant on devnet (2 Dec). Of 315 live mUSDC pm-AMM markets, 50 passed: at least 100 mUSDC in the vault, at
  least 24 h to run, unresolved, YES between 0.03 and 0.97, and a readable question. We listed 5 of them, at most one per
  creator, so no single creator's resolution covers every listing.
- Veiled-curated markets are resolved by the admin through `resolve_curated_market`. Each has a written rule (the close of
  the Coinbase SOL-USD 1-minute candle, cross-checked with Pyth). The NEAR version's AI resolver is not ported, and we do not claim it.

**Evidence.**
- Review F-05.
- `docs/solana/DEVNET.md`, "External markets" and "Curated markets".
- `solana/NOTES.md` F-05 (why the vault balance is the liquidity measure).
- `review_poc.rs`.

### Q10. "Is this legal? Where is the team?"

**Say.** We don't claim legal clearance anywhere. The builder is based in Indonesia, and real-money prediction markets are
a legal limit for us there. So v1 runs only on devnet, with pm-AMM's test collateral and no real money, and mainnet
requires a legal review first. The relayer refuses mainnet in code, so the limit does not depend on our discipline alone.

**If pressed.** The compliance controls (screening, caps, origin-bound exits, disclosure) are built for any jurisdiction.
Whether a given operator may run this on mainnet is a legal question we have not answered, and we will not answer it on stage.

**Evidence.** `docs/solana/POSITIONING.md` (risk table, "Batas hukum user"); PRD §4 out of scope; the Trust page, "Devnet only".

### Q11. "Is that demo live, or mocked?"

**Say.** Say the "Real vs simulated" line from the top of this page *before* the question comes. Then point at the
explorer: the BUY was signed only by the relayer, on program `DUq696…Ss4i`
([5Bf3SW…VMVFnB3](https://explorer.solana.com/tx/5Bf3SWTZkQz9jqWtqAMaUAFAHyB4zPip1vV6SRLG2TAsjT17Q2bJHZ1v8zZz4GGxvbeVVjdPkoh22ZYC5VMVFnB3?cluster=devnet), 679,988 CU, 931 bytes). The user's key and USDC
account appear only in the deposit and the withdrawal. The 2 Dec check searched every account key, including those
loaded from lookup tables, and every byte of each message.

**If pressed.**
- The demo pool exists so the app stays usable when the relayer is down.
- It is labelled everywhere: a banner, `Demo` tags on rows, and "simulated" in the progress steps.
- `VITE_PRIVATE_ENGINE=auto` switches to the real engine as soon as `/v1/config` reports the program deployed and the relayer
  enabled, with no rebuild.

**Evidence.** `web/README.md`, "Demo mode, labelled".

### Q12. "Why the pm-AMM, and not an order book, LMSR or a parimutuel pool?" (Spark)

**Say.** Our pool has to trade atomically from a PDA, inside the same instruction that checks the proof.
- pm-AMM always quotes from public on-chain state, so the proof binds `min_output` and the relayer can simulate first.
  An order book would need resting orders, and those would sit in public and need a live key to cancel.
- A parimutuel pool would lock positions until the end, while pm-AMM lets you sell before expiry.

**If pressed.**
- pm-AMM is the same program on devnet and mainnet. Its outcome tokens are SPL tokens the pool's PDA can hold, and one
  `claim_winnings` per market settles every private holder at once.
- We CPI five of its instructions.
- Its swap math is also most of our cost: 450k–750k CU when the market wasn't touched in the same second. That is why
  relayers request 1.2M CU.
- We did not benchmark the alternatives. This is design fit, not a measurement.

**Evidence.** `spikes/pmamm-cpi/README.md` ("One transaction or two?", gotchas); `services/api/NOTES.md` CU limit; the
README section "Why the pm-AMM".

### Q13. "What can the relayer do to me? Isn't it a central point?"

**Say.** It can delay or refuse your trade. It cannot change the action, amount, fee or recipient, because all of them are
bound into the proof. It never receives fees on chain either: they go to Treasury. It sees your IP while relaying. The
service keeps IPs only in memory for rate limits and logs neither IPs nor URLs.

**If pressed.**
- It can sandwich a trade up to your `min_output`. It can hold a proof only until `valid_until`, which is capped at 1 hour.
- If it censors you, any fee payer can submit your valid proof directly, at the cost of linking that fee payer's wallet.
- v1 has one relayer. An on-chain relayer registry is a v2 item.

**Evidence.** PRD §6; `solana/README.md` security notes; `services/api/README.md`, "Configure"; review I-07.

### Q14. "What did you build in this hackathon, and what came from your NEAR project?"

**Say.** Everything in the submission was added after the tag `pre-solana-hackathon`: 360 new files, and not one baseline
file changed. That covers the Anchor program, the spend_v2 circuit, the SDK, the relayer, indexer and Radar service, the web
app, the localnet e2e harness and the spikes. The first commit is dated 2 Dec, after the 1 Dec launch.

**If pressed.**
- spend_v2 is derived from the NEAR circuit, but the origin binding is new, so it needs a new setup.
- We reused the relayer's guard pattern and the brand.
- We dropped the NEAR version's own AMM, turbo rounds, parlays, governance and AI resolver.

**Evidence.** `git diff --name-status pre-solana-hackathon..HEAD`; README, "What's new during the hackathon".

### Q15. "Where are perps, and how does this make money?" (Phoenix)

**Say.**
- **Perps** are v2 and not started. The same private account would trade Phoenix through an adapter. The hard part is that
  a keeper must see liquidation data, so "private" would mean private from the public, not from the keeper.
- **Revenue today:** the relayer fee (≤ 1 USDC, paid to Treasury), plus the creator half of pm-AMM's fee on Veiled-curated
  markets, which also goes to Treasury.

**If pressed.** The unit economics are not proven:
- Each private action locks 2 × 946,560 lamports of nullifier rent that is never recovered, about $0.29 at $150/SOL. A compressed
  nullifier set must replace that before mainnet.
- The relayer is paid back from Treasury by the admin, off-chain.

**Evidence.** `services/api/NOTES.md` (nullifier rent); `services/api/README.md` ops runbook; PRD §4.

---

## One line against each named competitor

Sources: `docs/solana/research/01` and `02`. Where the research marks a claim UNVERIFIED, so do we.

| Who | One line |
|---|---|
| **World** (judge) | World keeps every book public, and so does Veiled. Veiled hides only who holds a position, and it does not compete as a venue. |
| **Solflare Private Mode / Helius Privacy Rings** (judge / sponsor) | They hide balances and amounts. Veiled hides positions. The two fit together: Rings is our planned exit rail. |
| **StarkWare OffMarket** (Polymarket, Starknet) | OffMarket puts each position in a fresh public Polygon wallet with visible P&L. Veiled keeps positions as notes in one pool, on the same chain as the liquidity. |
| **Epoch, Prognos** (Arcium MPC on Solana; live status UNVERIFIED) | They use an MPC network and run their own markets. Veiled verifies Groth16 on chain, with no MPC committee, and trades existing pm-AMM liquidity. |
| **parasite-protocol** (stealth addresses) | Positions held in stealth addresses still sit publicly in those addresses. Veiled holds them in one pool. |
| **Benchdot Markets** (Arcium) | Benchdot covers hiring markets only, and wrong stakes are refunded. Veiled trades any listed pm-AMM market. |
| **Privacy Cash** (Solana shielded pool) | Privacy Cash paused deposits after hack funds reached it. Veiled screens deposits *and* exits, and exits only to the origin wallet. |
| **Audren** (shielded pool routed to Jupiter/DFlow; usage UNVERIFIED) | Audren is a general privacy layer that routes through escrow and session wallets. Veiled is built for prediction-market positions. |
| **xenonite** (private perps, Robinhood Chain) | xenonite has the closest architecture, for perps on another chain. Veiled does prediction markets on Solana; perps are our v2. |
| **The other pm-AMM entries** (36 of 47 repos in the 2 Dec census) | All of them have public positions. Veiled was the only privacy entry in the census. |

## Honest "what's next"

1. Run the multi-party ceremony.
2. Get an external audit and a legal review, then decide on mainnet.
3. Replace nullifier rent with a compressed nullifier set.
4. Add Privacy Rings as the exit rail.
5. v2: perps on Phoenix with the same private account.

We do not promise dates for 2–5.
