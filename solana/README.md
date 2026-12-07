# Veiled Markets: Solana programs

This workspace holds the on-chain half of Veiled Markets on Solana: two Anchor programs.

- `programs/veiled` is a ZK note pool. Its proofs, submitted by a relayer, act from one pool account: actions 1–4
  trade pm-AMM markets, and actions 5–17 call `veiled_venue` by CPI. The specification is
  [`docs/solana/ARCHITECTURE.md`](../docs/solana/ARCHITECTURE.md) §2, §3, §5–§7, §10–§12. Deviations from it are
  listed at the top of [`NOTES.md`](NOTES.md).
- `programs/veiled_venue` is the venue: FPMM markets in USDC, resolution by bonded vote, dispute and committee, turbo
  rounds, crowd-seeded launches, parlays and evidence pots. It accepts private actions only from `veiled`'s Authority
  PDA. Its design is [`docs/solana/NEAR-PORT.md`](../docs/solana/NEAR-PORT.md) §2, and each stage is recorded in
  [`programs/veiled_venue/REPORT.md`](programs/veiled_venue/REPORT.md).

| Path | What |
|---|---|
| `programs/veiled/` | Anchor 1.2.2 program (`DUq696n6cmdxBbsggBAz83792mAwGZ3RAdEY7bj9Ss4i`). Includes `circuits/build/vk.rs` directly: the ceremony key since 2 Dec (`SETUP_LEVEL = "ceremony"`). |
| `programs/veiled_venue/` | Anchor 1.2.2 program (`8SBHdDfBtEo9BniaiM7oi5gJFdVK2W5rZxYBjnknqNos`): markets, resolution, `turbo/`, `launch/`, `parlay/`, `evidence/`. |
| `crates/veiled-fpmm/` | `no_std` port of the NEAR FPMM math, with 2,400 differential vectors that the SDK twin also matches. |
| `crates/veiled-pyth/` | `no_std` parser of Pyth `PriceUpdateV2` accounts, with devnet captures. |
| `crates/veiled-chainlink/` | `no_std` parser of Chainlink Data Feeds `Transmissions` accounts, with devnet captures. |
| `idl/` | Generated IDLs (`veiled.json`, `veiled_venue.json`, their `.ts` types), and the error-code maps `veiled_errors.ts` and `veiled_venue_errors.ts`. |
| `tests/` | LiteSVM suite running both programs with the real pm-AMM, SPL Token (p-token) and Metaplex binaries. Proofs come from `circuits/scripts/prove-cli.mjs`. |
| `sdk-tests/` | Tests of the TypeScript client in `packages/sdk/src/program` (`@veiled/sdk/program`). |
| `scripts/` | build, test, IDL sync, program dump |

## Build

```bash
./scripts/build.sh            # cargo-build-sbf → $VEILED_B/deploy/veiled.so and veiled_venue.so (+ sha256),
                              # then anchor idl build → idl/veiled.json and idl/veiled_venue.json
./scripts/build.sh --no-idl   # programs only
./scripts/sync-sdk-idl.sh     # idl/*.json → packages/sdk/src/program/idl.ts and venue-idl.ts
                              # (after an interface change)
```

`scripts/env.sh` puts every build artifact under `$VEILED_B` (default `$VEILED_CACHE/b`, that is
`~/.cache/veiled-solana/b`). This
covers `CARGO_HOME`, `CARGO_TARGET_DIR`, the npm cache and anchor-cli 1.2.2 (`cargo install --locked`). The scripts
need the Solana CLI with `cargo-build-sbf` on `PATH`.

`build.sh` builds SBPFv3 by default (`SBF_ARCH`), with platform-tools v1.58 (v1.52 has no SBPFv3 sysroot). Devnet
refuses to deploy SBPFv0–v2 programs since 2 Dec 2026 (feature `B8JJXCy5…`, slot 528,768,000); programs deployed
before keep running. The `solana` CLI 3.1.14 cannot parse an SBPFv3 ELF, so upgrades go through
`scripts/devnet/upgrade-program.mts` (below).

## Test

```bash
./scripts/fetch-programs.sh   # optional: dump pm-AMM / SPL Token / Metaplex from devnet into $VEILED_B/programs
                              # (otherwise spikes/pmamm-cpi/programs is used)
./scripts/test.sh             # whole LiteSVM suite, both programs (builds them if missing; Rust 1.98.1 is
                              # installed into $VEILED_B/rustup on first run)
./scripts/test.sh --test transact            # one file
VEILED_SEED=42 VEILED_STEPS=100 ./scripts/test.sh --test invariants
./scripts/test-sdk.sh         # SDK client: typecheck + unit tests (no network)
cargo test -p veiled-venue -p veiled-fpmm -p veiled-pyth --lib   # crate unit tests, as CI runs them
cargo test -p veiled-fpmm     # a crate's own tests in tests/ (likewise veiled-pyth, veiled-chainlink); CI skips them
```

SDK against a real validator. This uses the `scripts/e2e` harness on separate ports, so it does not touch another
running instance:

```bash
export E2E_DIR=$VEILED_B/e2e E2E_RPC_PORT=28899 E2E_FAUCET_PORT=29900
../scripts/e2e/start-localnet.sh --reset && (source ../scripts/e2e/env.sh && node ../scripts/e2e/setup-market.mjs)
VEILED_E2E_DIR=$E2E_DIR ./scripts/test-sdk.sh
```

If another harness validator is already running, `start-localnet.sh` fails on the gossip port (8000). Start
`solana-test-validator` with the same arguments plus `--gossip-port 28000 --dynamic-port-range 28001-28040`.

| Suite | Tests | Covers |
|---|---|---|
| `admin.rs` | 15 | initialize (upgrade-authority gate, once, setup-level × cluster, parameter bounds incl. fee ceiling and TTL floor), immediate update_config, timelocked propose/apply/cancel_config (localnet 0, devnet 600 s with old + new signer both working meanwhile, mainnet 72 h), two-step admin, pause, listing, Treasury withdrawal |
| `deposit.rs` | 10 | commitment/origin binding, amount/memo/field limits, source account, 24 h wallet cap, TVL cap, pause, every attestation rejection (missing, subject, cluster, rogue signer, expired, TTL too long, forged, not adjacent, offsets into other instructions, length/domain, signer rotation) |
| `market.rs` | 8 | register (canonical pm-AMM PDA, mints, collateral, ended, resolved, layout size, pre-funded pool accounts), curated lifecycle, settle preconditions and account pinning |
| `transact.rs` | 28 | BUY/SELL/REDEEM/WITHDRAW happy paths and every §5.3/§7 rejection: unknown/old root, spent nullifier, replay, duplicate note, non-canonical nullifier PDA, pre-funded nullifier PDAs, expiry, fee floor, amount rule per action, fee recipient bound by extDataHash, 12 tampered arguments, field elements, bad action/side/reveal/recipient/memo, market account substitution, unlisted (BUY only), timing, slippage revert (no nullifiers recorded), sell proceeds ≤ fee, WITHDRAW only to origin/screened/canonical ATA, withdraw while paused, losing side, forged event instruction. Event contents checked. |
| `fixtures.rs` | 5 | Workstream A's `circuits/fixtures/v2.json` 128 B proofs verified on chain (fees to Treasury, clock in `submitClockWindow`), the minted REDEEM leaf, the 11 negative fixtures, and 21 malformed / non-canonical / off-curve / aliased / non-subgroup compressed points (each a program error, never a panic) |
| `trees.rs` | 5 | tree-0 bootstrap in 7 steps (partial progress, surplus no-ops), rollover only near full and only to `active + 1`, pre-funded next tree, notes of a closed tree spendable, root checked against `input_tree` only (A's case), deposits only into the active tree |
| `review_poc.rs` | 11 | one regression test per review finding: F-01 (fee only to Treasury; WITHDRAW fee still screened), F-02 (exits after the tree fills), F-03 (2,048 roots; pending exit survives a deposit burst), F-04 (admin cannot freeze withdrawals), F-05 (thin market cannot absorb a large BUY; curated listed and capped), F-06 (TVL cap follows the pool balance), I-01 (attestation for another program), I-07 (long-lived proof) |
| `invariants.rs` | 1 | randomized run (3 wallets, external + curated market, deposits/BUY/SELL/WITHDRAW, a rollover halfway, resolution, settlement, redeem/withdraw everything) with §5.3 invariants checked after every step |
| `perf.rs` | 4 | CU of every instruction incl. advance_tree and the config timelock, worst-case BUY sweep (< 1.2M asserted), v0 + ALT size of every action incl. input tree ≠ active tree (≤ 1232 B asserted), and the venue actions MKT_CREATE, MKT_BUY, MKT_SELL, LP_ADD |
| `venue_market.rs` | 27 | the venue alone: initialize, MKT_CREATE, MKT_BUY, MKT_SELL, LP_ADD, LP_WITHDRAW, close and resolve, MKT_REDEEM, cancel and MKT_REFUND; bounds, fee splits against `veiled-fpmm`, 2–4 outcomes, refusals; the vault equals the market books after every step |
| `venue_transact.rs` | 25 | actions 5–11 through `veiled`: create, the creation fee, buy and sell, LP add and withdraw with the founder class, redeem, refund; the review fixes F1–F4 (the live devnet Config read byte for byte); the CPI invariants V1–V7; pause, relayer fee and protocol fees only to Treasury |
| `venue_resolution.rs` | 31 | bonded votes and the reopened window, disputes, the committee and its timeout, settle on use, bond claims with slashing and the resolver reward, the early close, the bond floor, the account layouts |
| `turbo_round.rs` | 18 | turbo rounds on the venue alone on captured Pyth accounts: feeds, open, bets, settle, cancel, claims, close; the SDK's turbo vectors replayed |
| `turbo_chainlink.rs` | 7 | turbo rounds on captured Chainlink accounts: the 20 s window floor, the baseline, every open refusal, settle rules and windows, and a Pyth round settling on Pyth after its feed moved to Chainlink |
| `turbo_transact.rs` | 10 | actions 12–13 through `veiled`: bet, settle, claim, refunds, the relayer fee, sides and `min_output`, V1, V2 and V4, pause (bets only), CU and size |
| `launch.rs` | 15 | crowd-seeded launches on the venue alone: `propose_launch` bounds, pledges, withdrawals, `cancel_launch`, graduation and the opening book, exits in every order; the SDK's launch vectors |
| `launch_transact.rs` | 3 | pledge, withdraw, graduate and exit through `veiled` (actions 12–13 on a Launch); a launch note against a round and the reverse |
| `parlay_venue.rs` | 21 | parlays on the venue alone: every buy refusal, pool capacity, K-1, claims, `settle_ticket`, `close_ticket`, the house margin and the aggregate cap; the SDK's parlay vectors |
| `parlay_transact.rs` | 6 | actions 14–15 through `veiled`: the leg binding, lost and cancelled tickets, the margin and the aggregate cap, the pre-funded ticket address, 4-leg CU and size |
| `evidence.rs` | 20 | evidence pots: layouts, open, refresh, judging in commit order, claims and the score, the subsidy cap and hedging, cancel, sweeps, the advance; actions 16–17 through `veiled`, the item binding, CU and size |
| `sdk-tests/program.test.ts` | 17 | every builder byte-for-byte against `@anchor-lang/core` (IDL), PDAs against the program-pinned addresses, Ed25519 layout against web3.js, v0 sizes equal to the LiteSVM measurement, account/event decoders, evidence accounts and sizes |
| `sdk-tests/localnet.test.ts` | 1 | initialize, tree-0 bootstrap, timelocked signer rotation, register, deposit (v0 + ALT) and events read back from RPC, on solana-test-validator |

LiteSVM total: 270 tests, all passing in CI run 47704498985 (6 Dec 2026, commit `1de0da7`; nothing under `solana/` has
changed since). The crates' unit tests (`--lib`, CI) are 37, all in `veiled-venue`. The crates' own `tests/` hold 30
(`veiled-fpmm`), 13 (`veiled-pyth`) and 16 (`veiled-chainlink`) tests.

## Deploy (devnet)

Both programs are live on devnet. [`docs/solana/DEVNET.md`](../docs/solana/DEVNET.md) records their addresses, their
Config values and every upgrade with its signature. Since 2 Dec both are upgraded in place as SBPFv3 builds with
`node scripts/devnet/run.mjs upgrade-program veiled|venue <path/to/.so>` (`scripts/devnet/upgrade-program.mts`:
buffer, write, upgrade, then a byte compare). The ProgramData must already hold the new length, so extend it first
when the ELF grew. `veiled_venue` was initialized once with `node scripts/devnet/run.mjs venue-init`, which sets its
`caller_authority` to `veiled`'s Authority PDA.

The first deployment of `veiled` (2 Dec) took these steps. The program keypair for `DUq696…` is held outside the
repo, and so is the admin (upgrade authority) keypair. Never commit or print either.

```bash
source scripts/env.sh
./scripts/build.sh
solana program deploy "$VEILED_B/deploy/veiled.so" \
  --url devnet \
  --program-id "$VEILED_PROGRAM_KEYPAIR" \        # keypair of DUq696n6cmdxBbsggBAz83792mAwGZ3RAdEY7bj9Ss4i
  --upgrade-authority "$VEILED_ADMIN_KEYPAIR" \
  --keypair "$VEILED_ADMIN_KEYPAIR"
solana program show DUq696n6cmdxBbsggBAz83792mAwGZ3RAdEY7bj9Ss4i --url devnet
```

Then send one transaction signed by the upgrade authority, using `@veiled/sdk/program`:

```ts
ix.initialize({ admin, usdcMint, daoUsdc, params: {
  cluster: 1,                     // devnet: allowed for the "single-contributor" key; mainnet needs SETUP_LEVEL "ceremony"
  guardian, screeningSigner,      // screening signer = the services' /v1/screen Ed25519 key
  minFee: 10_000n, maxFee: 1_000_000n, minDeposit: 1_000_000n, maxDeposit, walletCap24h, tvlCap,
  maxBuyBps: 1_000, attestationMaxTtl: 3600n,
}})
```

`daoUsdc` must be the pm-AMM DAO's (`4qXy…`) token account for `usdcMint`.

Then create tree 0 (anyone may; the payer pays ~0.466 SOL rent) in one transaction:

```ts
ix.advanceTreeInstructions({ payer, id: 0 })   // 7 advance_tree(0) steps; deposits fail until it is done
```

After that:
1. The relayer creates the protocol lookup table from `globalLookupTableAddresses({ usdcMint, daoUsdc, treeIds: [0] })`.
   At each rollover (keeper: when tree `n` has ≤ `ROLLOVER_MARGIN` free leaves, send
   `ix.advanceTreeInstructions({ payer, id: n + 1 })`) it extends the table with the new tree.
2. It registers each market with `ix.registerMarket({ payer: relayer, market })`, never paid by a user wallet (§12).
3. It creates one lookup table per market from `marketLookupTableAddresses(...)`.
4. Curated markets are created with `ix.createCuratedMarket`, which funds them from the Treasury.
5. For the venue actions it adds `venueLookupTableAddresses()` (the venue program, VenueConfig and the vault) to its
   table (`POST /v1/admin/alts/venue`). A venue Market PDA stays a static key.

## Measured compute units and transaction sizes

LiteSVM 0.18.3 with the devnet pm-AMM / p-token / Metaplex binaries; CU = the veiled top-level invocation including its
CPIs (pm-AMM or the venue, SPL Token, System, the event self-CPIs). Groth16 verification (12 public inputs) is ~100k
of every `transact`; decompressing the 128 B proof with canonical checks adds ~16.3k (A + B measured 15,224). The
numbers are from CI run 47704498985 (6 Dec 2026, commit `1de0da7`), from `perf.rs` unless another file is named.
pm-AMM's numbers move from run to run with the second the swap lands in.

| Instruction | CU (measured) |
|---|---|
| `initialize` | 23,661 |
| `advance_tree` (7 steps in one 442–474 B tx: 6 × grow, then grow + initialize) | 14,643 – 19,120 per grow step, 32,733 – 36,944 for the last |
| `propose_config` / `apply_config` | 4,780 / 4,254 |
| `deposit` (+ attestation check, `Deposited` self-CPI) | 44,698 (`deposit.rs`) – 50,698 |
| `register_market` | 26,682 (`market.rs`) – 31,182 |
| `create_curated_market` (pm-AMM initialize + deposit_liquidity CPIs, `market.rs`) | 597,390 |
| `settle` (empty position, `market.rs` / with claim, `transact.rs`) | 11,972 / 36,254 |
| `transact` BUY, typical | 401,024 – 402,121 |
| `transact` BUY, worst case found (40-swap sweep: price 3–97 %, size up to the whole vault, 60 s/5 s/1 s before expiry) | 851,446, median 450,855 (budget 1,200,000) |
| `transact` SELL | 306,321 (`transact.rs`) – 314,324 |
| `transact` REDEEM (first one settles inline) | 227,159 |
| `transact` REDEEM (settled) | 199,317 |
| `transact` WITHDRAW (+ Ed25519 attestation) | 198,878 – 206,387 (`transact.rs`); input tree ≠ active tree 200,597 |
| `transact` MKT_CREATE / MKT_BUY / MKT_SELL / LP_ADD | 226,844 / 218,460 / 236,062 / 215,470 |
| `transact` TURBO_BET / TURBO_CLAIM (`turbo_transact.rs`) | 215,451 / 214,242 |
| `transact` launch pledge / withdrawal / exit (`launch_transact.rs`) | 209,420 / 207,728 / 215,170 – 218,111 |
| `transact` PARLAY_BUY / PARLAY_CLAIM, 4 legs (`parlay_transact.rs`) | 259,790 / 252,533 |
| `transact` EVIDENCE_COMMIT / EVIDENCE_CLAIM (`evidence.rs`) | 220,513 / 217,093 – 226,399 |
| venue `open_round` / `settle_round` / `close_round` (`turbo_round.rs`, `turbo_chainlink.rs`) | Pyth 16,484 / 6,669 / 10,950; Chainlink 16,496 / 6,681 |

Each event self-CPI costs 421 CU inside the callee plus about 1k CU of invoke overhead. BUY and SELL emit one
(`Leaves`). WITHDRAW emits two (`Withdrawn`, `Leaves`), and so does a REDEEM that settles (`Settled`, `Leaves`). The
pm-AMM swap math dominates the BUY variance. It is most expensive in the last minute before expiry. Relayers should
request 1.2M CU (`TRANSACT_COMPUTE_UNITS`) for a pm-AMM BUY or SELL; the services relayer sizes every other
transaction from its simulation, plus 15 %.

`transact` takes 30 accounts: the 26 it had on 2 Dec, then four optional venue accounts (`venue_market`,
`venue_program`, `venue_config`, `venue_vault`). An unused optional account is passed as the program id, one byte
each. Sent as v0 with
two lookup tables, every action fits one packet with 79-byte memos and the 128-byte compressed proof (the SDK and
LiteSVM measure the same bytes; `sdk-tests/program.test.ts` asserts the first four rows):

| Action | v0 + two ALTs | Headroom to 1,232 B |
|---|---|---|
| BUY / SELL / REDEEM | 958 B | 274 B |
| BUY, input tree ≠ active tree | 959 B | 273 B |
| WITHDRAW (+ Ed25519 attestation instruction) | 1,104 B | 128 B |
| WITHDRAW, input tree ≠ active tree | 1,105 B | 127 B |
| MKT_CREATE / MKT_BUY / MKT_SELL / LP_ADD, TURBO_BET / TURBO_CLAIM | 951 B | 281 B |
| PARLAY_BUY / PARLAY_CLAIM, 4 legs (the parlay globals and the legs in the second table) | 992 B | 240 B |
| EVIDENCE_COMMIT / EVIDENCE_CLAIM | 1,048 B | 184 B |

The same BUY as a legacy transaction is 1,477 B and does not fit (asserted); a turbo or launch action sent legacy is
1,253 B. On 2 Dec, before the four venue accounts, BUY / SELL / REDEEM measured 954 B and WITHDRAW 1,100 B.

- Static keys (actions 1–4): the relayer, the two nullifier PDAs, Compute Budget and veiled. WITHDRAW adds the
  Ed25519 program and the recipient's ATA.
- Protocol ALT (12 + trees): Config, Authority, pool USDC, Treasury, pm-AMM, USDC mint, DAO USDC, SPL Token, System,
  Instructions sysvar, veiled, event authority, and `["tree", id]` for every tree 0..=active.
- Market ALT (8): record, pool YES/NO, market, YES/NO mints, vault, creator USDC.
- Venue entries (3): the venue program, VenueConfig and the vault (`venueLookupTableAddresses`).

## Security notes

What the program enforces (ARCHITECTURE §7):

- **Spend once.** Each input's nullifier becomes a program-owned PDA `["nf", nf]` with the canonical bump. A second
  spend fails with `NullifierSpent`, and the same note twice in one proof fails with `DuplicateNullifier`. The PDAs
  are created only after the proof verifies, and a failed action reverts entirely, so no nullifier is recorded for
  it. Someone who learns a nullifier and pre-funds its address cannot block the spend: creation tops up, allocates
  and assigns, as Anchor `init` does. This is tested.
- **Everything the relayer can touch is bound by the proof.** extDataHash covers cluster, action, side, market,
  `min_output`, fee, fee recipient token account, recipient, `valid_until` and both memos. Changing any argument, or
  submitting with another fee account, fails verification.
- **Fees go only to the Treasury (§12 F-01).** The fee account is pinned to Treasury USDC, and `min_fee ≤ fee ≤
  max_fee ≤ 1 USDC`. A proof cannot route value to another wallet through the fee.
- **Proof encoding.** The 128 B proof's three points must be canonical compressed encodings of non-identity points
  (re-compressed and compared); anything else is `BadProofEncoding`. The pairing syscall checks G2 subgroup
  membership. `valid_until ≤ now + 3,600` (I-07), so a proof cannot be held back for later use.
- **Amount rule (§12).** BUY, REDEEM and WITHDRAW need `out_amount > fee`. SELL needs `out_amount > 0` (shares) and USDC
  proceeds > fee. Either way a real input is spent: two dummy inputs leave pk and origin unconstrained.
- **B1: exits only to origin.** WITHDRAW pays only the canonical USDC ATA of `recipient`, and only when
  `origin_out == P(recipient)`, `reveal_origin = 1`, and the instruction directly before it is a valid screening
  attestation for `recipient`. The caller's `mint_owner_blind` enters the public inputs as given and is otherwise
  ignored, because the circuit always outputs a non-zero value.
- **Known behaviour (circuits/NOTES.md #4).** A deposit may name any `pk` in `inner`, so a depositor can create a
  note that another key spends. The commitment still binds `origin = P(depositor)`, and the program computes that
  from the signer. Such a note can only ever exit to the original depositor's wallet, so B1 holds. This makes it a
  gift that can be traded, not a laundering path.
- **Screening (A1/A3).** The attestation must be the immediately preceding Ed25519 instruction. Its public key,
  signature and message must all sit inside that instruction. It must be signed by `Config.screening_signer`
  (or the proposed signer while a rotation is pending) over
  `"veiled-screen-v1" || program_id || subject || expires_at || cluster` (89 B), be unexpired, and claim at most
  `attestation_max_ttl`. Signatures whose message or key point into other instructions are rejected.
- **Pool solvency (§5.3).** BUY checks that the pool spent exactly `out_amount − fee` and received > 0 shares
  ≥ `min_output`, with the other side unchanged. SELL checks that exactly `out_amount` shares were burned. Settlement
  checks that the USDC received equals the winning balance. The randomized invariant test checks after every step
  that pool USDC ≥ unspent USDC notes + unredeemed winning shares, and pool shares ≥ unspent share notes.
- **Accounts.** Every market account is pinned to the `MarketRecord`. Registration accepts only the canonical pm-AMM
  PDA of the current 443-byte layout, with our collateral, unresolved and unexpired. Curated markets must route
  creator fees to the Treasury.
- **Venue actions (V1–V7).** For actions 5–17 the spent and minted note classes come from the action and the venue
  account, which must be owned by the venue program. The CPI target is the constant `VENUE_PROGRAM_ID`, return data
  is read only from it, and both USDC deltas (Pool USDC and the venue vault) are measured, not trusted. In the venue,
  `execute` requires the signature of `veiled`'s Authority PDA. Each invariant has a negative LiteSVM test
  ([`REPORT.md`](programs/veiled_venue/REPORT.md) "V1–V7").
- **Markets (§12 F-05).** External markets register unlisted; the admin lists them. A BUY may spend at most
  `max_buy_bps` (default 10 %) of the market vault's USDC, so a thin creator market cannot absorb a large private
  BUY.
- **Trees (§12 F-02, F-03).** New leaves go into `Config.active_tree`. Anyone may roll over to the next tree once the
  active one has ≤ `ROLLOVER_MARGIN` (2^17) free leaves. Closed trees stay readable, so their notes stay spendable.
  Each tree keeps 2,048 roots, and `min_deposit` (1 USDC) makes flushing them expensive. Nullifiers are global
  across trees, and the input root is checked against `input_tree` only.
- **Events.** `Deposited`, `Leaves`, `Withdrawn` and `Settled` are self-CPIs signed by the event authority PDA, so log
  truncation cannot hide a leaf and no other program can forge them. Indexers must accept only veiled → veiled inner
  instructions whose single account is the event authority (`eventsFromTransaction` does this).
- **Admin surface.**
  - `initialize` only by the program's upgrade authority, once, on a cluster the verifying key's setup level allows.
    The `single-contributor` dev key is limited to devnet and localnet.
  - Admin control is transferred in two steps (propose, accept).
  - Settings that could block or tax exits (screening signer, attestation TTL, fee bounds) change only after a
    timelock (devnet 10 min, mainnet 72 h) and are bounded (TTL ≥ 300 s, fee ≤ 1 USDC), so the admin cannot freeze
    withdrawals by surprise (§12 F-04). Deposit caps, pause and listing change immediately.
  - The guardian can only pause deposits. Withdrawals and every other action keep working.
  - Nobody can move pool funds. The admin can move only Treasury funds: relayer fees, curated-market creator fees,
    and what the venue sends there (protocol fees of final markets, closed rounds' fee pots and unclaimed stakes,
    withdrawals from the parlay pool and its fees, swept evidence pots).

Trust assumptions and limits:
- The screening signer is trusted for compliance only. It cannot move funds, and a compromised key only lets
  unscreened wallets deposit or withdraw within the caps.
- The upgrade authority can replace the program. For mainnet it should be a multisig or frozen.
- Nullifier rent is not recovered (§12): two 8-byte accounts per action, 700,400 lamports in all on devnet
  (`GET /v1/relayer/fees`, 7 Dec 2026).
- The venue has its own admin surface (on devnet the same admin key), a committee whose keys the operator holds on
  devnet, and its own residual risks per stage ([`REPORT.md`](programs/veiled_venue/REPORT.md)).
- Rollover needs a keeper (any relayer) to pay ~0.466 SOL per tree in time. At the worst-case insert rate the margin
  lasts at least ~240 slots.
- A compromised screening signer can screen wallets in until it is rotated, and rotation waits for the timelock.
- Proof privacy depends on the relayer not logging client IPs, which is out of scope here.
