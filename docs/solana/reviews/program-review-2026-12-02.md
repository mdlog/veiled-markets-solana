# Independent review: `veiled` Solana program and `spend_v2` circuit (2 Dec 2026)

- Code: branch `solana`, commit `20535bf`. Program `solana/programs/veiled/src/**`, circuit `circuits/spend_v2.circom`.
- Read against: `docs/solana/ARCHITECTURE.md` §3–§7 and §12, `docs/solana/PRD.md` §6 (trust model), `solana/NOTES.md`,
  `solana/README.md`, `circuits/NOTES.md`, `spikes/pmamm-cpi/README.md`, the pm-AMM IDL, and the pm-AMM devnet binary
  (`spikes/pmamm-cpi/programs/pm_amm.so`, sha256 `f8c52a12…3460`).
- PoCs: `solana/tests/tests/review_poc.rs`, run with `solana/scripts/test.sh --test review_poc` (LiteSVM, the real
  pm-AMM, p-token and Metaplex binaries, A's prover). **7 passed, 0 failed.** Each test passes when the weakness is present.
- No program, circuit, SDK or service code was changed.

## Summary

| ID | Severity | Title | PoC |
|---|---|---|---|
| F-01 | **Critical** | Uncapped relayer fee to any token account bypasses B1 and A3 | `poc_f01_fee_channel_moves_value_to_any_wallet`, `poc_f01b_withdraw_fee_skips_screening`: pass |
| F-02 | **High** | A full tree blocks every exit, and dust deposits fill it for about 4 SOL | `poc_f02_full_tree_freezes_every_withdrawal`: pass |
| F-03 | **Medium** | The 128-root history can be flushed within one block for under 0.001 SOL | `poc_f03_root_history_flush_blocks_pending_spends`: pass |
| F-04 | **Medium** | The admin can freeze all withdrawals (and all trades), contrary to A4 and PRD §6 | `poc_f04_admin_can_freeze_withdrawals`: pass |
| F-05 | **Medium** | Permissionless, auto-listed external markets let a depositor pay the market creator (B1 bypass through the AMM) | `poc_f05_creator_controlled_market_moves_value`: pass |
| F-06 | Low | `Config.tvl` drifts upward, so the TVL cap blocks deposits into an empty pool | `poc_f06_tvl_drifts_up_and_blocks_deposits`: pass |
| I-01 … I-07 | Info | See the end | reasoning |

Counts: 1 critical, 1 high, 3 medium, 1 low, 7 info.

I found no way to steal another user's notes, double-spend, or make the pool insolvent. The spend/accounting core is
solid (see "Checked and found sound"). The serious problems are the compliance guarantee (F-01, F-05) and availability
(F-02, F-03, F-04).

---

## F-01 (Critical): uncapped relayer fee to any token account bypasses B1 and A3

**Location**
- `solana/programs/veiled/src/instructions/transact.rs:187`: `fee >= min_fee` is the only bound on the fee.
  `:194`: `out_amount > fee`, so the fee can be `out_amount − 1`.
- `transact.rs:200-201`: the fee recipient may be any token account except Pool USDC.
- `transact.rs:363`, `:386`, `:402`, `:411`: the fee is paid from Pool USDC for every action.
- `transact.rs:52`: any key may sign as `relayer`.
- `transact.rs:235-237`: the screening attestation (A3) and origin check cover `recipient` only, never the fee
  recipient.

**Failure scenario.** Alice (screened) deposits 100 USDC. She proves a BUY with `out_amount = 100 USDC`,
`fee = 99 USDC` and `fee_recipient = Mallory's USDC account`. extDataHash binds that recipient, so the proof is valid
for exactly that payout. She submits it herself, with a throwaway fee payer as `relayer`. The official relayer would
refuse a foreign fee account, but it is not needed. The program swaps 1 USDC and pays 99 USDC to Mallory.

- BUY, SELL and REDEEM reveal no origin, so nothing on chain links Alice to Mallory.
- Mallory was never screened and never deposited.
- SELL and REDEEM do the same with in-pool profits (fee up to `proceeds − 1` or `out_amount − 1`).
- WITHDRAW does it too (`poc_f01b`): the origin gets 1 micro-USDC and the unscreened fee account gets the rest. Here
  the origin is revealed, but A3 still never screens the payee.

The scenario breaks promises made in four places:
- ARCHITECTURE §3: "no transfers between people".
- ARCHITECTURE §7 B1: "value never changes owner; exits only to the origin wallet".
- A3: screened exits.
- PRD §6: the user "cannot send value to another person inside the pool".

It also voids the README's "gift … not a laundering path" argument (circuits/NOTES.md #4). Whoever spends a gifted note
can pay the value to themselves.

This is the "mixer" property that B1 was built to remove (research/03 §5). No user loses funds, but the system's central
compliance guarantee does not hold, so this finding is rated critical.

**PoC.**
- `poc_f01_fee_channel_moves_value_to_any_wallet`: pass. Mallory receives 99,000,000 micro-USDC. Alice's key is not
  in the transaction, and `reveal_origin = 0`.
- `poc_f01b_withdraw_fee_skips_screening`: pass.

**Fix.**
- Bound the fee on chain. Add `Config.max_fee`, an absolute value under a hard constant (for example ≤ 1 USDC),
  optionally also ≤ some bps of `out_amount`. Require `min_fee ≤ max_fee`.
- Restrict fee recipients to registered relayer fee accounts: admin-managed `["relayer", fee_account]` PDAs, or a short
  list in Config.
- A cap alone still lets `cap × n` move through many actions. Size it so that nullifier rent plus fee makes that
  uneconomic, and pair it with the relayer registry.
- SDK and services: never build a proof whose fee exceeds the quote.

## F-02 (High): a full tree blocks every exit, and dust deposits fill it for about 4 SOL

**Location**
- `solana/programs/veiled/src/state.rs:85-87`: `insert_pair` fails with `TreeFull` once `next_index + 2 > 2^20`.
- `instructions/transact.rs:305`: every action, WITHDRAW included, inserts a pair before it can succeed.
- `instructions/deposit.rs:50`: the only lower bound on a deposit is `amount > 0`.
- `constants.rs:6`: `DEPTH = 20`.

**Failure scenario.** The tree holds 2^19 = 524,288 inserts and has no rollover (NOTES #14). Once it is full, every
`deposit`, BUY, SELL, REDEEM and WITHDRAW reverts. Pool USDC can then never leave without a program upgrade, and on an
immutable mainnet deployment never at all.

An attacker gets there cheaply:
- **Dust deposits.** 1 micro-USDC each. The same attestation message is re-signed into each Ed25519 instruction and is
  reusable for its whole TTL, and the per-wallet and TVL caps measure amount, not count.
- **Measured.** Two deposits per legacy transaction (1,004 B) cost 15,000 lamports, i.e. 7,500 lamports and 44,443 CU
  per insert.
- **Total cost.** 524,288 × 7,500 lamports ≈ **3.9 SOL**, plus 0.52 USDC.
- **Duration.** About 23.3 G CU. At the 12M CU per-block write budget of the Tree account (≈ 270 deposits per block),
  that is at least ~2,000 blocks (~13 min). Realistically it takes hours.
- **Organic.** Normal use reaches the same limit after 524k actions.

**PoC.** `poc_f02_full_tree_freezes_every_withdrawal`: pass.
- It measures the real cost of dust inserts.
- It emulates the remaining 524,284 inserts by writing `next_index = 2^20 − 2`, keeping the root ring.
- One more dust deposit fills the tree.
- Alice's valid WITHDRAW proof then verifies, and the action reverts with `TreeFull`. Deposits revert too. Her 100 USDC
  stays in the pool.

**Fix.**
- Tree rollover before mainnet. For example, a `["tree", id]` PDA per epoch, with the program accepting roots of closed
  trees (a ring per tree, or a root registry keyed by tree id). Notes in a closed tree must stay spendable.
- A minimum deposit (for example ≥ 1 USDC) and a per-wallet deposit count per window.
- An alarm in the services at 70–80 % capacity.

## F-03 (Medium): the 128-root history can be flushed within one block for under 0.001 SOL

**Location**
- `solana/programs/veiled/src/constants.rs:8`: `ROOTS = 128`.
- `state.rs:76-83`: `knows_root`.
- `instructions/deposit.rs:50`: no minimum deposit.

**Failure scenario.** A proof is bound to one root and stays valid only while that root is among the last 128.

- **Cost of one flush.** 128 dust deposits (64 legacy transactions, 0.00096 SOL; 5.7M CU, which fits one block's
  per-account budget) push out every root older than the current block.
- **Effect.** Every pending proof then fails with `UnknownRoot`. This includes WITHDRAW, and also slow provers (PRD:
  up to 6 s to prove, then relay).
- **Sustained attack.** Repeating the flush every ~10 slots costs about 1 SOL/hour and blocks all private actions. It
  also fills the tree (F-02) within hours.
- **Organic load.** Peak use (12–37 trades per block plus deposits) can cause the same failures for slow clients.

**PoC.** `poc_f03_root_history_flush_blocks_pending_spends`: pass.
- After Alice's deposit and proof, 127 dust deposits leave her root as the oldest kept.
- The 128th removes it, and her WITHDRAW fails with `UnknownRoot`.
- 127 single deposits cost 1,270,000 lamports.

**Fix.**
- A much larger history, for example 2,048–8,192 roots at 32 B each in the zero-copy Tree (or a second account).
- A minimum deposit amount.
- Optionally, a per-wallet deposit rate limit per slot.

Client-side re-proving does not help while an attack is running.

## F-04 (Medium): the admin can freeze all withdrawals (and all trades), contrary to A4 and PRD §6

**Location**
- `solana/programs/veiled/src/instructions/admin.rs:40-45`: `min_fee` is only required to be `> 0`.
- `admin.rs:178-181`, with `transact.rs:187` and `:194`.
- `admin.rs:166-169`: `screening_signer` changes take effect immediately.
- `admin.rs:194-197`: `attestation_max_ttl ≥ 1 s`.

**Failure scenario.** Three admin settings each block exits:
- `update_config(min_fee = u64::MAX)` makes `out_amount > fee ≥ min_fee` impossible, so every `transact` fails,
  withdrawals included.
- Rotating `screening_signer` to a key nobody operates makes every WITHDRAW fail.
- `attestation_max_ttl = 1` does the same in practice.

The commitments this breaks:
- PRD §6 says the admin multisig "cannot freeze withdrawals".
- ARCHITECTURE §7 A4 says withdrawals are "never pausable".
- The README says only deposits can be paused.

Related and documented: the screening service (an env-held hot key) can refuse any wallet's exit by withholding
attestations.

**PoC.** `poc_f04_admin_can_freeze_withdrawals`: pass.
- With `min_fee = u64::MAX`, a WITHDRAW carrying the largest possible fee fails with `FeeTooLow`.
- After the signer is rotated, WITHDRAW fails with `BadAttestation`.
- Restoring the config lets the same note exit, so it is a freeze, not a loss.

**Fix.**
- Put a hard constant ceiling on `min_fee` (it also bounds F-01's `max_fee`).
- Put a floor on `attestation_max_ttl` (for example ≥ 300 s).
- Time-lock `screening_signer` rotation and keep the old key valid during the delay, or accept two signers.
- If A3 must never block an exit forever, decide on an escape hatch. For example: WITHDRAW to the origin without an
  attestation after a long, public delay.
- Otherwise state in PRD §6 that the admin and the screening service can block exits.

## F-05 (Medium): permissionless, auto-listed external markets let a depositor pay the market creator

**Location**
- `solana/programs/veiled/src/instructions/market.rs:89`: `record.listed = true` on registration.
- `market.rs:98-118`: anyone may register any canonical pm-AMM market of the collateral mint.
- `instructions/transact.rs:261-263`: BUY needs only `listed`.

**Failure scenario.**
1. Mallory creates a thin pm-AMM market. She is its authority, which makes her the resolver and the only LP.
2. She registers it through the relayer endpoint or directly. It is listed at once.
3. Alice privately buys the side Mallory will resolve against.
4. Before expiry, Mallory withdraws her LP position, which is now mostly the other side. pm-AMM refuses LP withdrawals
   after resolution.
5. At expiry Mallory resolves against Alice and claims.

Alice's stake ends with Mallory, unscreened and with no origin revealed. This is the same B1/A3 break as F-01, through
the AMM, and it remains after F-01 is fixed. A milder form exists in any market: the creator receives 1 % of every
private trade as creator fee.

**PoC.** `poc_f05_creator_controlled_market_moves_value`: pass. Mallory puts in 100 USDC of liquidity. Alice makes a
1,000 USDC private BUY of YES; Mallory withdraws her LP position and resolves NO. Mallory ends with 1,089.99 USDC, a net
gain of **989.99 USDC** (10 USDC of it as creator fee).

**Fix.**
- Register external markets with `listed = false`. The admin (or a vetted allowlist of creators/resolvers) lists them
  after checking liquidity, resolver and time to expiry.
- Optionally cap a BUY relative to the market's liquidity.
- Document that trading on any AMM can transfer value to counterparties: B1 holds per note, not economically. Treat it
  as a residual risk in PRD §6.

## F-06 (Low): `Config.tvl` drifts upward, so the TVL cap blocks deposits into an empty pool

**Location**
- `solana/programs/veiled/src/instructions/deposit.rs:75-78`: `tvl += amount`.
- `instructions/transact.rs:364`: `tvl −= out_amount` on WITHDRAW only.

**Failure scenario.**
- Trading losses, pm-AMM fees and relayer fees leave the pool without ever leaving `tvl`, so the A2 cap fills with value
  that no longer exists and eventually refuses deposits. The admin has to keep raising `tvl_cap`.
- Withdrawn profits push the other way: `tvl` saturates at 0 while the real pool value exceeds the cap.

So A2's TVL cap does not measure TVL.

**PoC.** `poc_f06_tvl_drifts_up_and_blocks_deposits`: pass.
- With `tvl_cap = 200 USDC`, Alice deposits 200 USDC and buys YES; the market resolves NO.
- Pool USDC is now 0 while `tvl` is still 200 USDC, and a 1 USDC deposit fails with `TvlCapExceeded`.
- The same test observed that `settle` succeeds when the pool holds only losing shares.

**Fix.** Cap on what the pool actually holds. Either read the Pool USDC balance at deposit time, or account every
outflow and inflow: BUY `amount_in`, fees, SELL proceeds, settlement.

---

## Informational

- **I-01: the attestation names no program or deployment.** The message is `domain || subject || expires_at || cluster`
  (`attestation.rs:62`, `constants.rs:39`), so an attestation from one deployment works on any other deployment on the
  same cluster that uses the same screening key (staging/production). Within its TTL it is reusable without limit.
  Fix: add the program ID or the Config address to the message.
- **I-02: the nullifier excludes the leaf index.** `nullifier = P(sk, commitment)`, so two identical commitments
  (blinding reused with the same amount) give one nullifier, and only one of the two notes can ever be spent. Only the
  owner can cause it, because origin and pk are bound. The SDK must never reuse blindings.
- **I-03: external-market dependencies.**
  - The creator decides resolution and can stall it forever.
  - A voided bet-vault market stays unresolved (the pm-AMM binary logs "Bet vault voided (no resolution)").
  - Veiled has no `redeem_pair` or other path out of an expired, unresolved market, so notes there stay locked.
  - A creator can close its `creator_usdc` account to block SELLs until the relayer recreates it.
  - Allowlisting (F-05) also covers this; consider refusing group-leg and vault-launched markets unless vetted.
- **I-04: settlement is all-or-nothing for the pool.** `claim_winnings` claims the pool's whole position, so any pm-AMM
  vault shortfall (`InsufficientVault`) blocks every winner of that market at once. The strict equality in
  `settle_pool` (`market.rs:122-140`) is correct; this is a pooled-custody property worth documenting.
- **I-05: unrecoverable balances.** There is no instruction to recover:
  - lamports that accumulate in the Authority PDA (rent of closed pool YES/NO accounts, leftover `authority_funding`);
  - curated LP liquidity and LP yield (NOTES #10).
- **I-06: trust assumptions, restated.**
  - The single-contributor zkey: whoever holds its toxic waste can prove arbitrary public inputs. That means a WITHDRAW
    of the whole pool, or F-01 payouts, with no notes. The setup level is only checked in `initialize`.
  - The upgrade authority can replace the program.
  - The admin resolves curated markets.
- **I-07: minor ordering issues.**
  - `create_curated_market` can be front-run, because `initialize_market` is permissionless for any `market_id`. The
    admin retries with another id.
  - A relayer can sandwich BUY/SELL up to `min_output`, and hold a proof until `valid_until`, which has no upper bound.
    The only way to cancel a pending proof is to spend the note first.

## Checked and found sound

- **Double spend.**
  - Nullifier PDAs use the canonical bump and are created only after verification; pre-funded addresses are handled
    (allocate/assign); a reverted action leaves no nullifier.
  - The circuit binds each nullifier to `sk` and the commitment. `nf1 ≠ nf2`. The same note twice, and replays, are
    rejected (existing tests).
- **Public inputs and ext hash.**
  - All 12 public inputs are rebuilt on chain. kind/asset/sub come from the action and the record; values are checked
    to be canonical field elements (program and groth16-solana).
  - extDataHash covers program ID, cluster, version, action, side, market, `min_output`, fee, fee account, recipient,
    `valid_until` and both length-prefixed memos, with no ambiguity. Every field is cross-checked against the
    fixtures. A relayer cannot alter an action.
- **Circuit.** I found no under-constrained signal the program relies on.
  - `pathIndices` are boolean.
  - `ForceEqualIfEnabled` with a non-boolean amount as `enabled` is correct.
  - The 128-bit ranges on the inputs, `outAmount` and the change rule out wrap-around.
  - The change and minted owners are bound to the same pk and origin.
  - `revealOrigin` is boolean, with `originOut = revealOrigin·origin`.
  - The two-dummy case is closed by the amount rule: `out_amount > 0` implies a real input for every action.
  - extDataHash is bound by `extSquare`, and snarkjs also binds every public input.
- **Origin binding at the note layer.** The origin is computed on chain from the depositor signer. WITHDRAW requires
  `origin_out = P(recipient)` and the recipient's canonical USDC ATA. F-01 and F-05 bypass B1 economically, not
  cryptographically.
- **Account substitution.**
  - The `MarketRecord` (owner + discriminator, one per market because records are only created at
    `["mkt", market]`) pins pool YES/NO, mints and market. Collateral is pinned to Config.
  - The pm-AMM program ID is fixed (`Program<PmAmm>` plus `pm_amm::ID` in the CPI), and so are the token program, the
    instructions sysvar and the event authority (`event_cpi`).
  - pm-AMM validates vault, DAO and creator accounts. Curated markets must pass Treasury.
- **Accounting.**
  - BUY: spent equals `amount_in` exactly, the other side is unchanged, and `got > 0` and `≥ min_output`.
  - SELL: burned equals `out_amount` exactly, and proceeds exceed the fee.
  - REDEEM pays 1:1 after settlement. Settlement requires the USDC received to equal the winning balance.
  - Fees always come out of the value of the spent note. Curated creator fees land in Treasury, not Pool USDC.
    Donations only create surplus.
- **Settle/redeem ordering.** BUY/SELL are blocked once the market is settled, resolved or expired. REDEEM settles
  inline. `settle` is permissionless and runs once. Settlement with only losing shares succeeds (observed).
- **Attestation parsing.**
  - The attestation must be the adjacent Ed25519 instruction with exactly one signature.
  - All three instruction indices must be `u16::MAX`, so what was verified is what is read.
  - The checks cover signer key, domain, subject, cluster, expiry and TTL, all with overflow-safe arithmetic.
- **Admin surface.**
  - `initialize` is gated by the upgrade authority, so it cannot be front-run, and it runs once and checks the setup
    level.
  - Admin transfer is two-step. The guardian is limited to pausing deposits.
  - `withdraw_treasury` cannot touch Pool USDC, and no instruction other than `transact` moves Pool USDC.
- **CPI privileges.** The Authority PDA signs only fixed pm-AMM instructions (swap, claim_winnings, initialize_market,
  deposit_liquidity, resolve_market) and SPL transfers from fixed source accounts. There is no arbitrary CPI.
- **Arithmetic.** Overflow checks are on in release builds. Every subtraction is guarded by a precheck.
- **Tree.** Insertion matches the host mirror (existing tests). The all-zero root is rejected. Ring indexing is correct.
  The empty-tree root in the ring is harmless, because only dummy inputs could use it and the amount rule rejects
  those.
