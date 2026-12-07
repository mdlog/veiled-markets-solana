# Evidence pots and the AI resolver vote: implementation plan

Status: the plan of 3–4 Dec 2026, kept as a record. The current design is [`EVIDENCE-DESIGN.md`](EVIDENCE-DESIGN.md).

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Evidence pots (private commit and claim, AI-judged forecast, proper-scoring payouts) and the AI resolver's
bonded vote on Veiled's venue markets, working on devnet through the app.

**Architecture:** Two new private venue actions (16 EVIDENCE_COMMIT, 17 EVIDENCE_CLAIM) in the pool and venue
programs, following the parlay pattern; judge instructions on the venue; an API index and content store; a judge and
voter loop in `services/resolver`; an evidence panel in the app.

**Tech Stack:** Anchor 1.2.2 (SBPF v3), LiteSVM tests with the real prover, TypeScript SDK (`@veiled/sdk`), Fastify
API, Anthropic SDK (claude-sonnet-5-5; claude-opus-5-5 until 4 Dec 2026), React + Vite app, Playwright.

**Spec:** `docs/solana/EVIDENCE-DESIGN.md` (read it first; this plan does not repeat its reasoning).

## Global Constraints

- The ZK circuit does not change. Existing actions 1–15, note kinds 1–6 and the ext-data encoding keep working
  byte for byte.
- `KIND_EVIDENCE = 7`, `ACTION_EVIDENCE_COMMIT = 16`, `ACTION_EVIDENCE_CLAIM = 17`.
- Verdicts: `1` new, `2` duplicate, `3` unverifiable, `4` irrelevant. Verdict ≠ 1 ⇒ `p_after == p_refresh`.
- Forecasts are `[u16; 4]` in bps: the first `n` sum to 10,000, the rest are 0.
- Scores and deltas are `i64` scaled by `SCORE_ONE = 100_000_000`.
- `EvidenceItem.item_id` sits at byte offset 8 of the account (where `Market.id` sits).
- Devnet defaults: stake 5 USDC (5_000_000), subsidy 50 USDC (50_000_000).
- Workers never touch `/media/mdlog/mdlog/build-cache/veiled-solana/keys`, `~/.config`, `~/.ssh`, `~/.claude`; never run
  git commit/push/remote, the solana CLI, devnet transactions, deploys or service restarts. They report; the reviewer
  commits.
- Shared `node_modules`: run `node scripts/sdk-types.mjs` in `app/` before `tsc` (another worktree may have
  regenerated `.veiled-sdk-types`).
- `npx --no-install` only. Commit messages carry no trailers.

## Review Focus

1. A claim whose payout is ≤ the relayer fee (a lost item): the pool refuses it (`AmountTooSmall`); the app must show
   "Lost: nothing to claim" instead of offering a claim that fails after the proof.
2. A market that is cancelled, or resolved before the judge reached an item: every unjudged item refunds its stake.
3. Commits racing the cutoff or `close_ts`: a commit after `cutoff` and a judgement after `close_ts` are refused, and
   the app stops offering "Send evidence" at the cutoff, not at `close_ts`.
4. The judge service restarting mid-queue: it resumes at `pot.judged` and never posts an index twice.
5. Content that does not match its committed hash (or never arrives): the judge rejects it as unverifiable; the item
   is still judged in order so the queue does not stall.

---

### Task 1: Scoring and ids (Rust + TypeScript, same vectors)

**Files:**
- Create: `solana/programs/veiled_venue/src/evidence/mod.rs`, `solana/programs/veiled_venue/src/evidence/math.rs`
- Create: `packages/sdk/src/venue/evidence.ts` (export from `packages/sdk/src/venue/index.ts`)
- Test: `math.rs` `#[cfg(test)]`, `packages/sdk/test/venue-evidence.test.ts`

**Interfaces (Produces):**
- Rust: `validate_forecast(p: &[u16; 4], n: u8) -> Result<()>`, `score(p: &[u16; 4], n: u8, o: u8) -> i64`
  (o 1-based), `deltas(before: &[u16; 4], after: &[u16; 4], n: u8) -> [i64; 4]` (slot o−1),
  `payout(stake: u64, delta: i64, subsidy: u64, pos: u64, neg: u64) -> u64` (`neg` kept in the signature for the
  record but not used: gains come from the subsidy only), `gains_owed(stake: u64, subsidy: u64, pos: u64) -> u64`
  (`ceil(r·stake·pos / SCORE_ONE)`), `item_id(market_id: u64, nf1: &[u8; 32]) -> u64`.
- TS: `evidenceScore(p: number[], o: number): bigint`, `evidenceDeltas(before: number[], after: number[]): bigint[]`,
  `evidencePayout(stake: bigint, delta: bigint, subsidy: bigint, pos: bigint, neg: bigint): bigint`,
  `evidenceItemId(marketId: bigint, nf1: Uint8Array): bigint`,
  `evidenceContentHash(c: { market: string; note: string; links: string[]; salt: string }): Uint8Array`.

- [ ] **Step 1: Write the failing tests (both languages, same values)**
  - `score([7000,3000],2,1) == 91_000_000`; `score([7000,3000],2,2) == 51_000_000`
  - `score([5000,3000,2000],3,1) == 81_000_000`; `score([5000,3000,2000],3,3) == 51_000_000`
  - `deltas([5000,5000] → [7000,3000]) == [16_000_000, -24_000_000]`; adding the reverse move gives `[0, 0]`
  - `payout(5_000_000, 16_000_000, 50_000_000, 16_000_000, 0) == 5_800_000`
  - `payout(5_000_000, -24_000_000, 50_000_000, 16_000_000, 0) == 3_800_000`
  - `payout(5_000_000, 50_000_000, 1_000_000, 50_000_000, 0) == 6_000_000` (r = 0.4)
  - forfeits never fund gains: `payout(5_000_000, 50_000_000, 1_000_000, 50_000_000, 900_000_000) == 6_000_000`
  - `gains_owed(stake 5_000_000, subsidy 1_000_000, pos 50_000_000) == 1_000_000`; with subsidy 50_000_000 it is `2_500_000`
  - `payout(5_000_000, -100_000_000, …) == 0`; `payout(s, 0, …) == s`
  - `item_id(6900538206191021275, [0,1,…,31]) == 4698460035404779765`
  - `validate_forecast` refuses a sum ≠ 10,000 and a non-zero slot ≥ n
  - TS only: `evidenceContentHash` over `{"v":1,"market":…,"note":…,"links":[…],"salt":…}` (keys in that order, UTF-8)
    is stable for a fixed input (pin the hex in the test).
- [ ] **Step 2: Run, see them fail**: `cd solana/programs/veiled_venue && cargo test evidence` (with
  `source ../../scripts/env.sh`), `cd packages/sdk && npx --no-install vitest run test/venue-evidence.test.ts`.
- [ ] **Step 3: Implement.** `score` per design §3.2 in integers; `payout` per §3.3 with u128 and rounding down:
  gains `stake·delta·min(stake·pos, subsidy·SCORE_ONE) / (stake·pos·SCORE_ONE)`, losses
  `stake·|delta| / SCORE_ONE`. `item_id` = low 63 bits of the big-endian `sha256("veiled-evidence" ‖ market_id LE ‖ nf1)[24..32]`.
- [ ] **Step 4: Run, see them pass.**
- [ ] **Step 5: Report for commit.**

### Task 2: Venue accounts and judge instructions

**Files:**
- Create: `solana/programs/veiled_venue/src/evidence/state.rs`, `solana/programs/veiled_venue/src/evidence/instructions.rs`
- Modify: `solana/programs/veiled_venue/src/lib.rs` (4 entry points), `constants.rs` (seeds, verdicts, `EVIDENCE_CLOSE_AFTER = 30 * 86_400`), `errors.rs`, `events.rs`
- Test: `solana/tests/tests/evidence.rs` (LiteSVM)

**Interfaces (Produces):** accounts `EvidencePot` and `EvidenceItem` with the fields of design §4.2; seeds
`b"evidence_pot"` + market_id LE, `b"evidence_item"` + item_id LE; instructions
`open_evidence_pot(stake: u64, subsidy: u64, cutoff: i64, judge: Pubkey, p0: [u16; 4])`,
`refresh_forecast(p: [u16; 4], receipt_hash: [u8; 32])`,
`judge_evidence(index: u32, p_refresh: [u16; 4], p_after: [u16; 4], verdict: u8, receipt_hash: [u8; 32])`,
`close_evidence_pot()`; events `EvidencePotOpened`, `ForecastRefreshed`, `EvidenceCommitted`, `EvidenceJudged`,
`EvidenceClaimed`, `EvidencePotClosed`.

- [ ] **Step 1: Failing LiteSVM tests**: open (admin only; subsidy moves to the vault; `cutoff > close_ts` refused;
  bad p0 refused); refresh by a non-judge refused; refresh while an item is pending refused; judge out of order
  refused; duplicate verdict with `p_after != p_refresh` refused; judge after `close_ts` refused; close before the
  market is final refused; close pays the funder exactly `subsidy − gains_owed` and claims still work after it; no
  instruction moves a forfeited part.
- [ ] **Step 2: Run** `bash solana/scripts/test.sh --test evidence`, see them fail.
- [ ] **Step 3: Implement** with the existing `Market`/`VenueConfig` checks; `pot.balance` is part of the vault
  invariant comment and of any vault-sum assertion the tests already make.
- [ ] **Step 4: Run, pass; then the whole suite** `bash solana/scripts/test.sh` (no regressions).
- [ ] **Step 5: Report for commit.**

### Task 3: Actions 16 and 17 through the pool

**Files:**
- Create: `solana/programs/veiled_venue/src/evidence/execute.rs`
- Modify: `solana/programs/veiled_venue/src/instructions/execute.rs` (dispatch), `solana/programs/veiled/src/constants.rs`,
  `solana/programs/veiled/src/instructions/transact.rs`, `solana/programs/veiled/src/venue.rs`
- Test: `solana/tests/tests/evidence.rs` (private flow with the prover)

**Interfaces:**
- Consumes: Task 1 math, Task 2 accounts.
- Produces: action 16 — spends a USDC note of `stake + fee`, `recipient` = content hash, venue account = item PDA,
  `extra_accounts = [pot, market]`, mints `(KIND_EVIDENCE, item_id, 0, stake)`; action 17 — spends that note, venue
  account = item, `extra_accounts = [pot, market]`, mints USDC `pay − fee`.

- [ ] **Step 1: Failing tests**: two commits by two notes, judged +/−, market resolved via the existing resolution
  helpers, both claimed: USDC notes equal `payout − fee` from Task 1; a hedge pair (same owner, opposite moves) nets
  ≤ its stakes; commit after cutoff refused; commit with `amount != stake` refused; claim before final refused;
  cancelled market refunds the stake; unjudged item refunds; claim of a fully lost item fails with `AmountTooSmall`;
  the pool checks the created item id against `(market id, nf1)`.
- [ ] **Step 2: Run, fail.**
- [ ] **Step 3: Implement** following PARLAY_BUY / PARLAY_CLAIM (extra accounts forwarded, V2 id check, settle-on-use
  of the market as `mkt_redeem` does).
- [ ] **Step 4: Run** `bash solana/scripts/test.sh` (whole suite), `bash solana/scripts/build.sh` (IDL regenerated),
  report CU of actions 16 and 17 (must stay under the existing transact budget).
- [ ] **Step 5: Report for commit.**

### Task 4: SDK instructions, decoders and private-action plumbing

**Files:**
- Modify: `packages/sdk/src/constants.ts` (`KIND.EVIDENCE`, `ACTION.EVIDENCE_COMMIT`, `ACTION.EVIDENCE_CLAIM`),
  `packages/sdk/src/venue/evidence.ts`, `packages/sdk/src/venue/instructions.ts`, the parlay-equivalent action
  planning under `packages/sdk/src/program/`; run `solana/scripts/sync-sdk-idl.sh`
- Test: `packages/sdk/test/venue-evidence.test.ts`, `solana/sdk-tests/program.test.ts` (evidence case)

**Interfaces (Produces):** `evidencePotAddress(marketId: bigint): PublicKey`,
`evidenceItemAddress(itemId: bigint): PublicKey`, `decodeEvidencePot(data: Uint8Array): EvidencePot`,
`decodeEvidenceItem(data: Uint8Array): EvidenceItem` (types with camelCase fields of design §4.2),
`openEvidencePotIx`, `refreshForecastIx`, `judgeEvidenceIx`, `closeEvidencePotIx` (args as Task 2), and the
transact accounts/ext data for actions 16 and 17 wherever PARLAY_BUY's are built.

- [ ] **Step 1: Failing tests**: decoders read accounts written by the LiteSVM test fixtures; builders produce the
  IDL's discriminators and account order.
- [ ] **Step 2–4: Implement, run** `cd packages/sdk && npx --no-install vitest run && npx --no-install tsc --noEmit`.
- [ ] **Step 5: Report for commit.**

### Task 5: API index and content store

**Files:**
- Create: `services/api/src/venue/evidence.ts`, a migration in `services/api/src/db/migrations.ts`
- Modify: `services/api/src/app.ts` (routes), `services/api/src/config.ts` (`EVIDENCE_INTERNAL_TOKEN_FILE`)
- Test: `services/api/test/evidence.test.ts`

**Interfaces (Produces):**
- `GET /v1/evidence/:marketId` → `{ pot: {...} | null, forecast: [{t, p, source: 'open'|'refresh'|'item', index?}], items: [{index, itemId, contentHash, committedAt, tx, verdict, judged, pRefresh, pAfter, receiptHash, claimed, content?: {note, links, salt}}] }` (content only once `now ≥ cutoff`);
- `POST /v1/evidence/:marketId/content {note ≤ 2000 chars, links ≤ 2 https URLs, salt 32-byte hex}` → `{hash, index}`,
  accepted only when an item of that market with that hash is on chain (404 otherwise; rate limit 20/hour/IP);
- `GET /internal/evidence/:marketId/content/:hash` with header `x-evidence-token` → the stored content (404 if none);
- `POST /internal/receipts` (same token) stores a receipt `{hash, kind, marketId, revealAt, body}`;
  `GET /v1/evidence/receipts/:hash` (redacted until `revealAt`), `GET /v1/ai/receipts/:hash` (vote receipts).
- [ ] **Step 1: Failing tests** (Fastify inject): content for a hash with no item on chain is 404; content whose hash
  matches is stored; hidden before the cutoff and shown after; internal routes refuse a missing/wrong token; over-limit
  429; malformed links 400; a judge receipt is redacted before `revealAt` and whole after.
- [ ] **Step 2–4: Implement and run** `node_modules/.bin/vitest run` and `tsc` (API recipe in the brief).
- [ ] **Step 5: Report for commit.**

### Task 6: Judge and voter loops (keeper) with LLM decisions (resolver)

**Files:**
- Create: `services/resolver/src/evidence-ai.ts` (prompts + `POST /internal/judge`, `POST /internal/vote-decision`, token header `x-internal-token`), `services/keeper/src/evidence-judge.ts`, `services/keeper/src/ai-voter.ts`
- Create: `scripts/devnet/evidence-pots.mts` (opens pots with the admin key path from `env.sh`; prints only pubkeys and txs)
- Modify: `services/resolver/src/server.ts` (internal routes), `services/keeper/src/main.ts` + `config.ts` (loops behind `AI_AGENT=1`; env names only: `AI_JUDGE_KEYPAIR`, `AI_INTERNAL_TOKEN_FILE`, `VEILED_API_URL`, `AI_RESOLVER_URL`), `scripts/devnet/run-keeper.sh` and `run-resolver.sh` (pass those env names; never read key contents)
- Test: `services/resolver/test/evidence-ai.test.ts`, `services/keeper/test/evidence-judge.test.ts`, `services/keeper/test/ai-voter.test.ts`

**Interfaces:**
- Consumes: Task 4 builders/decoders; Task 5 routes.
- Produces: `judgeNext(deps: JudgeDeps): Promise<'judged' | 'idle' | 'skipped'>`,
  `voteDue(deps: VoterDeps): Promise<number>` (votes cast), `Receipt` JSON
  `{v:1, kind:'evidence'|'vote', market, index?, model, promptSha256, sources:[{url, sha256, fetchedAt}], answer, revealAt}`,
  hashed with sha256 over its UTF-8 JSON, posted to the API (`POST /internal/receipts`) before the transaction that
  carries its hash.
- [ ] **Step 1: Failing tests** with a fake LLM and fake chain: items judged strictly from `pot.judged`; content
  missing 3 minutes after its commit → verdict 3 with `p_after == p_refresh`; duplicate → verdict 2 citing the earlier index;
  at most 6 items per pot per hour; restart resumes without double-posting; voter skips markets already voted by its
  key, votes only on markets with a pot and only at confidence ≥ 0.9, evidence string ≤ 300 bytes; the receipt is
  stored before the transaction is sent.
- [ ] **Step 2–4: Implement, run** `cd services/resolver && npm test`, `cd services/keeper && npm test` (or the
  package's vitest script).
- [ ] **Step 5: Report for commit.**

### Task 7: App

**Files:**
- Create: `app/src/lib/solana/evidence.ts`, `app/src/components/EvidencePanel.tsx`, `app/src/lib/solana/mock/evidence.ts`, `app/tests/e2e/evidence-flow.spec.ts`, `app/tests/e2e/evidence-devnet.spec.ts`
- Modify: `app/src/lib/solana/config.ts` (`'evidence'` in `BUILDABLE_FEATURES`), `app/src/lib/solana/engine.ts` (actions `evidence_commit`, `evidence_claim`, kind 7 in snapshot/history), `app/src/pages/MarketDetail.tsx`, `app/src/pages/MyBets.tsx` or the Portfolio component that lists turbo/parlay rows, `app/src/components/ResolvePanel.tsx` (AI vote card), the Markets/Dashboard page (venue first, pm-AMM section "Solana pm-AMM markets: trade privately"), `app/.env.production` (add `evidence`; `VITE_AI_VOTER=2W4b5Vx3xyaBPsTTsiUBn12aUWxke2zqvcc2krvFi7VQ`, the AI key the vote card recognises)
- Test: `app/src/lib/solana/evidence.test.ts`, the e2e specs

**Interfaces:**
- Consumes: Task 4 SDK, Task 5 routes (content posted AFTER the commit confirms; receipts at
  `/v1/evidence/receipts/<hash>` and `/v1/ai/receipts/<hash>`).
- Produces: `useEvidence(marketId: string)`, `sendEvidence({ marketId, note, links }): Promise<{ index: number; tx: string }>`,
  `claimEvidence(note: OwnedNote): Promise<{ tx: string; amount: bigint }>`.
- [ ] **Step 1: Failing tests**: unit (hash before POST equals the SDK's; send refused after cutoff; lost item shows no
  claim); mock e2e (send → pending → judged with forecast move shown → resolved → claim → balance up; AI vote card
  with receipt link; venue markets listed before pm-AMM ones).
- [ ] **Step 2–4: Implement, run** `npx --no-install vitest run`, `tsc`, parity check, `npx --no-install playwright test evidence-flow smoke --workers=2`.
- [ ] **Step 5: Report for commit.**

### Task 8: Devnet, agents, docs (reviewer)

- [ ] Build; back up the live `.so` files; upgrade the venue, then the pool (`scripts/devnet/upgrade-program.mts`).
- [ ] Open pots on 2–3 live venue markets (`scripts/devnet/evidence-pots.mts`, written by the services worker).
- [ ] Restart API, resolver and keeper (`AI_AGENT=1`); watch the judge post its first judgement.
- [ ] Short demo market for the full cycle (close ≥ 1 h, resolution deadline ≥ 90 min later) with a pot; AI vote plus
  two existing voter keys.
- [ ] Devnet e2e through the UI: send, judge, resolve, claim; AI vote with receipt.
- [ ] `app/public/skill.md` + `scripts/evidence-agent.mts`; one agent run on devnet.
- [ ] README (venue first, evidence and AI vote rows with devnet txs), release, push.
