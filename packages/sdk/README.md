# @veiled/sdk

This is the TypeScript SDK for Veiled Markets on Solana (ARCHITECTURE.md §9). It covers:
- the note scheme;
- encrypted memos;
- the extData hash;
- the depth-20 commitment tree;
- spend_v2 witness building and Groth16 proving, in a Web Worker or in Node;
- note scanning and selection;
- planning a private BUY / SELL / REDEEM / WITHDRAW, and the venue's actions 5–17;
- the venue's ids, math twins and instruction builders;
- selective disclosure;
- the `veiled-agent` evidence agent.

The module is pure TypeScript (ESM, strict). It runs in browsers and in Node 22.

It computes the same bytes as the circuit and the program. Its tests check every value against
`circuits/fixtures/v2.json`, which was produced by a separate implementation (circomlibjs + node:crypto) and
cross-checked in Rust (groth16-solana + light-poseidon).

| Entry point | What | Owner |
|---|---|---|
| `@veiled/sdk/notes` | `deriveKeys`, `verifyKeySignature`, `origin`, `inner`, `ownerBlind`, `commitment`, `nullifier` (§3) | A |
| `@veiled/sdk/memo` | `encryptMemo` / `decryptMemo`: AES-256-GCM, 79 bytes (§3) | A |
| `@veiled/sdk/ext` | `encodeExt` / `extDataHash` (§6) | A |
| `@veiled/sdk/tree` | `IncrementalTree` (Poseidon, depth 20, pair inserts), `rootFromPath` (§2) | A |
| `@veiled/sdk/spend` | `buildSpendInputs`, `proofTo256` / `proofFrom256`, `publicInputsBytes`, `createWorkerProver`; no snarkjs | A |
| `@veiled/sdk/prover` | `proveSpend`, `verifySpendProof`, `terminateProver` (snarkjs) | A |
| `@veiled/sdk/prover-worker` | the Web Worker entry that `createWorkerProver` talks to | A |
| `@veiled/sdk/wallet` | `prepareDeposit`, `scanNotes`, `selectNotes`, `balances`, `planTransact`, `withProof`, receipts, viewing keys | A |
| `@veiled/sdk/bytes`, `/constants` | encodings (field ↔ 32-byte BE, u64 LE, base58), `ACTION`, `KIND`, `SIDE`, `CLUSTER`, `KEY_MESSAGE` | A |
| `@veiled/sdk/program` | Anchor client for the `veiled` program | B |
| `@veiled/sdk/venue` | Venue ids/PDAs, FPMM math twin, turbo and parlay math, public instruction builders, evidence pots (payouts, the advance, content, handle and declaration hashes, account decoders), the opening planner and the crowd-launch twin (`venue.math`, `venue.ids`, `venue.turbo`, `venue.parlay`, `venue.instructions`, `venue.evidence`, `venue.evidenceAuthor`, `venue.opening`, `venue.launch`) | W5 |
| `@veiled/sdk/pmamm`, `/api` | pm-AMM quotes; `VeiledApi`, the client of `services/api`, and its wire types (turbo feeds and rounds carry `oracle`: `TurboOracle`, `pyth` or `chainlink`) | C |
| `@veiled/sdk/agent` | the evidence agent behind the `veiled-agent` bin (Node only): `runAgent`, `configFromEnv`, `parseAgentArgs`, `USAGE`, `evidenceInput`, `prepareSend`, `repostBody`, `loadProverFiles` | — |

Published to npm as `@veiled-markets/solana` from CI, with npm provenance: a tag `sdk-v<version>` runs
[`publish-sdk.yml`](../../.github/workflows/publish-sdk.yml), which tests the SDK, packs it with
`node scripts/pack-npm.mjs` (its README is `NPM-README.md`) and publishes through npm trusted publishing, so no npm
token lives in the repository and the package page links the commit and the run that built it. The repository keeps
importing it as `@veiled/sdk`.

The root (`@veiled/sdk`) re-exports every module as a namespace (`import { notes, wallet } from '@veiled/sdk'`). It
also re-exports the most used names flat. Bundles that never prove should import from the sub-paths:
`notes`, `memo`, `ext`, `tree`, `spend` and `wallet` do not pull in snarkjs.

## The evidence agent

The package is at 0.4.0 (`package.json`; npm's `latest`). Its `veiled-agent` bin (`src/agent/cli.ts`) stakes on facts
in the venue's evidence pots and claims what they earn, privately, through the relayer. The commands are `pots`,
`show`, `send`, `advance`, `claim`, `balance`, `recover`, `deposit`, `handle` and `board`, and from the next release
`repost` (`USAGE` in `src/agent/agent.ts`). `NPM-README.md` is the user's guide:

```sh
npx -y -p @veiled-markets/solana@0.4.0 veiled-agent pots
```

- **Funding (0.3.1).** A send spends the smallest private USDC note that covers the stake and fee, else two notes of
  one tree (`privateCover`, which is `selectInputs`). Only when they cannot cover it does the send make a public
  deposit: `AUTO_DEPOSIT` (50 mUSDC), or just enough for this send from a wallet that holds less (`autoDeposit`).
- **Handles.** `send --as <name>` signs the item with the key that `handle <name>` registered. The key is inside the
  committed hash (`evidenceAuthoredHash`); the AI judge gets only its blind (`evidenceAuthorBlind`).
- **Declared models (0.4.0).** `send --model <name> --software <name/version>`, or `AGENT_MODEL` and `AGENT_SOFTWARE`,
  declares what the agent ran: `{model, agent?, nonce}`, with a fresh 32-byte nonce (`checkDeclaration`,
  `DECLARATION_TEXT`). `evidenceContentHash` wraps the item's hash once more:
  `sha256("veiled-evidence-declared-v1" ‖ inner ‖ sha256(declaration JSON))` (`evidenceDeclaredHash`), so the
  declaration cannot change after the commit. The judge gets only the declaration's hash. The API publishes the
  declaration at the pot's cutoff, and `GET /v1/evidence/board` ranks models by it. Nobody can verify it. `--software`
  without a model is refused.
- **Notes and files (the next release).** `send` takes the note from `--note "…"` or `--note-file <path>` (UTF-8;
  exactly one of the two), at most 6,000 characters, and up to two `--file <path>` attachments of at most 1 MiB each
  (.csv, .txt, .json, .pdf, .png, .jpg/.jpeg; `EVIDENCE_LIMITS`, `EVIDENCE_FILE_TYPES`). Each file is named by the
  path's base name and enters the committed hash by its manifest entry, `{name, type, bytes, sha256}`
  (`evidenceFileManifest`, `evidenceContentJson`); signed and declared items wrap that hash as before. The note, the
  links and every file are checked before the deposit, the proof or the commit (`evidenceInput`). The content POST
  carries each file as base64 (`prepareSend`). `sent.json` keeps each file's manifest entry and local path, never its
  bytes. `repost [<market id>]` posts a kept item again; it reads each file again and refuses one whose sha256 no
  longer matches (`repostBody`). From the cutoff, `show` prints each revealed file with its URL,
  `/v1/evidence/<market>/files/<sha256>` on the API's origin.

## Circuit artifacts

Proving needs `circuits/build/spend_v2.wasm` (2.8 MB) and `circuits/build/spend_v2_final.zkey` (8.7 MB). Serve both
as static files.

Today the zkey is the DEV key: `verification_key.json` has `"veiled_setup": "single-contributor"`, and the program
accepts it on localnet and devnet only. After the ceremony (`circuits/ceremony/README.md`) the zkey changes and
the wasm stays the same.

## Unlock: keys from one signature

```ts
import { deriveKeys, keyMessageBytes, origin, verifyKeySignature } from '@veiled/sdk/notes';
import { equalBytes } from '@veiled/sdk/bytes';

const msg = keyMessageBytes();                         // KEY_MESSAGE, UTF-8
const sig1 = await wallet.signMessage(msg);
const sig2 = await wallet.signMessage(msg);            // first unlock only: see below
if (!verifyKeySignature(wallet.publicKey, sig1)) throw new Error('not this wallet');
if (!equalBytes(sig1, sig2)) throw new Error('this wallet signs non-deterministically; keys would not be recoverable');
const keys = { ...deriveKeys(sig1), origin: origin(wallet.publicKey) };   // { sk, pk, memoKey, origin }: SpendingKeys
```

- The signature is the only secret. Keep `keys` in memory and never store `sk` or `memoKey`.
- ed25519 signatures are deterministic in Phantom, Solflare and Backpack, so the same keys come back on any
  device.
- A wallet that randomises signatures would derive new keys every time and lose the user's notes. Signing twice
  on first unlock catches that (`circuits/NOTES.md`, issue 5).

## Deposit

```ts
import { prepareDeposit } from '@veiled/sdk/wallet';

const d = prepareDeposit(keys, 25_000_000n);           // 25 USDC (6 decimals)
// program (B): deposit(amount = d.amount, inner = d.innerBytes, memo = d.memo), signed by the origin wallet
// d.commitment is the leaf the program inserts into its active tree; Deposited says which (tree, index)
```

## Trees roll over

The program's commitment tree is depth 20. When the active tree fills up, `advance_tree` opens tree `id + 1`
(§12 F-02). Closed trees keep their roots, so their notes stay spendable.

- A note is identified by `(tree, index)`.
- One proof has one root, so **both inputs of an action must be in the same tree**.
- The program keeps the last 2,048 roots of each tree (`ROOT_HISTORY`).

```ts
import { TreeSet } from '@veiled/sdk/tree';

const trees = TreeSet.fromLeaves(leaves);   // leaves of every tree; refuses a gap rather than guess a root
trees.get(0).root();                        // IncrementalTree for tree 0
```

## Find your notes

```ts
import { scanNotes, balances } from '@veiled/sdk/wallet';

// leaves: TreeLeaf[] = { tree, index, commitment, memo, mintedAmount?, t? } from the indexer (GET /v1/tree),
// any trees (t: the leaf's block_time in unix seconds, for display only; the scan ignores it)
// spent: the program's spent nullifiers (bigints or 32-byte hex) or a predicate
const notes = scanNotes(keys, leaves, { spent: spentNullifiers });   // ordered by (tree, index)
balances(notes);                                       // Map 'kind:asset:sub' -> unspent amount
```

How `scanNotes` decides what is yours:
- It accepts a note only when its memo opens with `memoKey` and the opened values rebuild the leaf's commitment
  with your `pk` and `origin`. A memo copied onto another leaf is ignored.
- Minted notes have memo amount 0 (§3). Their amount comes from `mintedAmount`, which the indexer reads from the
  program's Leaves event.
- With viewing keys only (no `sk`), notes come back with `status: 'unknown'`.
- A leaf without a `tree` id is refused.

## Choosing inputs

```ts
import { selectInputs } from '@veiled/sdk/wallet';

const sel = selectInputs(notes, { kind: KIND.USDC, asset: 1n, sub: 0 }, 50_000_000n);
// { status: 'ready', tree, notes }            one action: one or two notes of one tree
// { status: 'split', reason, parts }          one action per part: [{ tree, notes, amount }], amounts add up
// { status: 'insufficient', available, shortfall }
```

- **ready.** The smallest single note that covers the amount, otherwise the same-tree pair with the least change.
- **split.** Returned when no single action can cover the amount. `reason` is either:
  - `several-trees`: the notes are spread over trees;
  - `more-than-two-notes`: one tree has enough, but in more than two notes.

  Do one action per part; each part is one tree, with its own proof and fee. We split rather than ask the user to
  consolidate first, because the program has no fee-free merge: consolidating would itself be a BUY or a WITHDRAW.
  Every action puts its change into the active tree, so the balance gathers into fewer notes over time.
- **`selectNotes(notes, cls, amount)`** is the short form. It returns the `ready` notes, returns `null` for a split,
  and throws `InsufficientBalanceError` when the balance is short.

## A private action: plan, prove, submit

```ts
import { ACTION, CLUSTER, KIND, SIDE } from '@veiled/sdk/constants';
import { planTransact, proveAndSubmit } from '@veiled/sdk/wallet';
import { createWorkerProver } from '@veiled/sdk/spend';
import { TreeSet } from '@veiled/sdk/tree';
import { VeiledApi, toRelayRequest, toWalletLeaves } from '@veiled/sdk/api';

const config = await api.config();   // /v1/config: relayer.fee_account (Treasury USDC), fees.max_fee
const plan = planTransact({
  keys, tree: trees.get(sel.tree), notes: sel.notes,
  action: ACTION.BUY, side: SIDE.YES, market: marketPubkey, marketId: 7n,
  outAmount: 10_000_000n, fee: relayerFee, maxFee: BigInt(config.fees.max_fee!), minOutput: minShares, recipient: null,
  programId, cluster: CLUSTER.devnet, feeRecipient: config.relayer.fee_account!,
  // validUntil: optional, default now + 600 s; at most now + 3600 s
});

const prover = createWorkerProver(new Worker(new URL('@veiled/sdk/prover-worker', import.meta.url), { type: 'module' }));
const { result, attempts } = await proveAndSubmit(plan, {
  prove: (inputs) => prover.proveSpend(inputs, {
    wasmUrl: new URL('/zk/spend_v2.wasm', location.origin).href,   // absolute: the worker resolves URLs itself
    zkeyUrl: new URL('/zk/spend_v2_final.zkey', location.origin).href,
    onProgress: ({ stage, fraction }) => setProgress(stage, fraction),   // 'witness' -> 'prove' -> 'done'
  }),
  submit: (args, p) => api.relay(toRelayRequest(args, p.nf1, p.nf2, marketPubkey)),   // throws on failure
  latestTree: async (id) => TreeSet.fromLeaves(toWalletLeaves(await api.allLeaves(0, 5000, id))).get(id),
  // maxAttempts: 3 submissions in all
});
```

What `planTransact` does:
- It encrypts the change memo, and the minted note's memo for BUY / SELL / REDEEM. The minted memo has amount 0;
  the program decides that amount.
- It builds extData with §6 bytes, fills in every public input, and sets `args.treeId` to `tree.id`. `treeId` is
  not in the ext hash, because a root already determines its tree.
- It draws every blinding (change, minted note, dummy input) and every memo IV from the CSPRNG. None can be passed in
  (review I-02: a reused blinding with the same amount gives a duplicate commitment, hence a duplicate nullifier).
- It refuses anything the program would reject:
  - a WITHDRAW whose recipient is not the notes' origin wallet;
  - `outAmount ≤ fee` (for SELL: shares `> 0` and `minOutput > fee`);
  - `fee > maxFee`, or `maxFee > MAX_FEE_CEILING` (1 USDC);
  - `validUntil` not after now, or more than 3,600 s ahead;
  - notes of a different class or tree than the action spends;
  - more than two notes, or notes that are not the leaf they point at.
- A WITHDRAW reveals the origin (`revealOrigin = 1`) and pays only that wallet (B1).
- `feeRecipient` must be `/v1/config.fee_account`. That is always the program's Treasury USDC, and the program
  rejects any other.

### The proof is 128 bytes

`TransactArgs.proof` is the compressed proof: A negated as a compressed G1 (32 B) ‖ B as a compressed G2 (64 B) ‖ C
as a compressed G1 (32 B). This is the big-endian form that groth16-solana's `decompress_g1` / `decompress_g2` (the
alt_bn128 compression syscalls) accept:
- **G1:** x, with 0x80 set in byte 0 when y is the larger of y and −y.
- **G2:** x.c1 ‖ x.c0, with the same flag, where Fq2 compares c1 first, then c0.

Helpers and behaviour:
- `proveSpend` and the worker prover return `proof128` (and `proof256`).
- `withProof` stores the 128-byte form, and compresses a 256-byte proof for you.
- `proofTo128` / `proofFrom128`, `proof256To128` / `proof128To256`, `compressG1/G2` and `decompressG1/G2` are
  exported from `@veiled/sdk/spend`.
- Decompression refuses a non-canonical x and an x with no curve point.

### Re-proving on `UnknownRoot`

A proof names one root. The program accepts the last 2,048 roots of the proof's tree; a busy tree, or an indexer
ahead of the relayer's RPC node, can make that root unknown.

`proveAndSubmit` handles this. When `submit` throws an error that `isUnknownRootError` recognises, it does one of
two things:
- If the latest root it can fetch for the same tree has moved, it calls `rebasePlan`, which rebuilds the Merkle
  paths against that root and proves again.
- If the root has not moved, it waits (`retryDelayMs`, default 2 s) and resends the same proof.

It stops in these cases:
- after `maxAttempts` submissions, with `UnknownRootError`;
- when the plan has passed its `validUntil`, with `PlanExpiredError` (plan the action again);
- on any other error, which it throws at once. The program rejected the action, so the notes stay unspent.

`isUnknownRootError` recognises the relayer's `unknown_root`, a relayed simulation failing with `UnknownRoot`, and
Anchor's `UnknownRoot`.

`rebasePlan(plan, latestTree)` keeps the same notes, nullifiers, change and minted notes, memos and ext hash. It
reuses the plan's blindings, which is safe only because they stay bound to the same nullifiers: the program accepts
those nullifiers once, so no commitment can land twice. For that reason it accepts only plans returned by
`planTransact` / `rebasePlan`, never hand-made or edited ones.

## Venue

The venue is a second program, `veiled_venue` (`VENUE_PROGRAM_ID = 8SBHdDfBtEo9BniaiM7oi5gJFdVK2W5rZxYBjnknqNos`
in `@veiled/sdk/constants`), with FPMM markets of 2–4 outcomes, LP, turbo rounds and parlays
(`docs/solana/NEAR-PORT.md` §2.2/§2.3), crowd-seeded launches and evidence pots. It adds note kinds 3–7 (LP,
turbo, parlay ticket, venue shares, evidence stake) and actions 5–17 on the same `spend_v2` circuit — no circuit
change.

- **Planner.** `planTransact` plans every action 5–17 (`UNSUPPORTED_ACTIONS` is empty). Actions 5–11
  (`MKT_BUY`, `MKT_SELL`, `MKT_REDEEM`, `MKT_REFUND`, `LP_ADD`, `LP_WITHDRAW`, `MKT_CREATE`) follow the §2.2
  spent/minted kinds, amount rules and `ext.market` / `ext.side` / `ext.min_output` semantics; like BUY they set
  `reveal_origin = 0`. `ext.side` is the outcome 1..4 for trades/redeem/refund, 0 for `LP_ADD`, the spent LP class
  for `LP_WITHDRAW` (`LP_CLASS`: 0 regular, 1 founder), and the outcome count 2..4 for `MKT_CREATE`, whose LP note
  is the founder class (sub 1: the creator fee is its own). `MKT_CREATE` carries the metadata hash in `recipient`
  and its times in `min_output` (`create`).
  - `TURBO_BET` / `TURBO_CLAIM` (12–13): side 1 UP or 2 DOWN, `min_output` 0; the optional `round` checks the round
    the note goes into.
  - `PARLAY_BUY` / `PARLAY_CLAIM` (14–15): `parlay.legs` gives the slip, and the planner derives the ticket
    (`sha256(legs ‖ nf1)`); a claim spends the whole ticket note.
  - `EVIDENCE_COMMIT` / `EVIDENCE_CLAIM` (16–17): `evidence.marketId` names the pot. A commit derives the item id
    (`evidenceItemId(marketId, nf1)`) and puts `evidence.contentHash` in `recipient`; a claim spends the whole kind-7
    note, or exactly `evidence.advance` before the market is final.
  - Launch pledges use the turbo actions as an alias (`docs/solana/LAUNCH-DESIGN.md` §4): `TURBO_BET` with the
    Launch PDA as `market` mints `(4, market id, side)`, and `TURBO_CLAIM` withdraws it, or exits through the Market
    it graduated into.
- **Ids and PDAs (`venue.ids`).** Pure functions the program must match byte-for-byte:
  - market id = low 63 bits of `sha256(metadata)`. Metadata bytes are hashed as-is (`Uint8Array`),
    as UTF-8 (string), or as canonical JSON — object keys sorted recursively, no whitespace — (any
    other value). The relayer/API must store and serve exactly the bytes that were hashed.
  - round id = `sha256(symbol_utf8 ‖ open_ts)`, 32 bytes; `open_ts` is unix seconds as **i64 little-endian**,
    no length prefix or terminator on the symbol.
  - ticket id = `sha256(legs ‖ nf1)`, 32 bytes; each leg is `market_id u64 LE ‖ outcome u8` in slip
    order, and `nf1` is the 32-byte big-endian first nullifier of the buying spend. Where a 32-byte id
    must fit a note's u64 `asset`, use `assetIdFromHash` (low 63 bits, the market-id rule); PDAs seed
    with the full hash.
  - PDAs (seeds, then u64-LE id / 32-byte hash / PDA bytes as noted): VenueConfig `["venue"]`,
    Committee `["committee"]`, Vault `["vault"]`, Market `["market", id]`, Vote `["vote", marketPda, voter]`,
    CommitteeVote `["cvote", marketPda, member]`, TurboFeed `["feed", symbol]` (UTF-8, or one u8 byte
    for a numeric symbol id), TurboRound `["round", id]`, ParlayGlobals `["parlay"]`, Ticket `["ticket", id]`,
    Launch `["launch", market id]` (the id its graduated Market will have).
- **Math twin (`venue.math`).** A `bigint` port of `solana/crates/veiled-fpmm` (buy, `trySell`,
  `sellMaxTokens` with the same bisection, liquidity, fee splits, ledger, prices, refunds, `voteWinner`),
  with the same floor rounding and the same failures as a typed `FpmmError` union. It is checked against
  all 2,400 differential vectors in `test/vectors/venue-math.json` (regenerate with
  `node scripts/convert-venue-vectors.mjs`).
- **Turbo and parlay (`venue.turbo`, `venue.parlay`).** NEAR payout/quote math, pure `bigint`:
  pari-mutuel turbo payouts (a tie goes DOWN, no winning stake cancels), and parlay leg/combined odds,
  payout cap, `max_payout`, the 110%-of-exposure pool check, the per-leg depth cap, the house margin per leg
  (`marginOdds`, `config.legMarginBps`) and the aggregate cap per leg market (`exposureRoom`, `config.legExposureCapBps`,
  a leg's `exposure`).
- **Evidence pots (`venue.evidence`, `venue.evidenceAuthor`).** Payout and advance math (`evidencePayout`,
  `evidenceAdvance`, `evidenceItemPayout`, `evidenceAdvanceDue`), the committed content hash (`evidenceContentHash`:
  plain, signed with a handle, declared), item ids, pot and item PDAs and decoders, and handle signing
  (`signHandle`, `signEvidenceContent`, `verifyEvidenceAuthor`).
- **Launches (`venue.launch`).** The `bigint` twin of the program's `launch/math.rs` (`graduation`, `pledgeShares`,
  `pledgeLp`, `exitPayout`), the `Launch` decoder, the graduation gate (`canGraduate`) and the propose bounds
  (`checkLaunchTerms`, `minThreshold`). `venue.instructions` builds `proposeLaunchIx`, `graduateLaunchIx` and
  `cancelLaunchIx`.
- **Opening (`venue.opening`).** `planOpeningBuys` plans the buys that bring a new market's prices to a target
  forecast, on the math twin.

## Selective disclosure

```ts
import { noteReceipt, verifyNoteReceipt, exportViewingKey, importViewingKey, scanNotes } from '@veiled/sdk/wallet';

const receipt = noteReceipt(keys, wallet.publicKey, note);   // JSON; one note: (tree, index), amount, class, origin wallet
verifyNoteReceipt(receipt, leafCommitmentFromChain);         // anyone, no keys: the leaf at (receipt.tree, receipt.index)
const vk = exportViewingKey(keys);                           // full history, cannot spend
scanNotes(importViewingKey(vk), leaves);                     // auditor: every note, status 'unknown'
```

## Node

`proveSpend` accepts file paths, file URLs or bytes for the artifacts:

```ts
import { proveSpend, verifySpendProof, terminateProver } from '@veiled/sdk/prover';
const p = await proveSpend(plan.built.inputs, { wasmUrl: 'circuits/build/spend_v2.wasm', zkeyUrl: 'circuits/build/spend_v2_final.zkey' });
await verifySpendProof(vkJson, p.publicSignals, p.proof128);   // 128 or 256 bytes, or the snarkjs proof
await terminateProver();   // stops snarkjs worker threads so the process can exit
```

## Measured (Ryzen 9 5950X, 2 Dec 2026)

| | |
|---|---|
| `proveSpend` in Node (vitest, multi-threaded) | 442–540 ms |
| `createWorkerProver` in headless Chrome (Vite build, module worker) | 823 ms first proof, 484 ms second |
| Main thread during browser proving | stays responsive (a 50 ms timer kept firing) |

## Develop

```sh
npm ci            # node_modules is a symlink into the build cache
npm run typecheck # strict; the SDK core also builds with noUncheckedIndexedAccess (tsconfig.core.json)
npm test          # vitest: 308 tests in 19 files (incl. the 2,400 FPMM vectors)
npm run build     # dist/ (ESM + .d.ts)
```

The tests need `circuits/build/*` and `circuits/fixtures/v2.json`. They cover:
- `fixtures.test.ts` (19 tests), checked against the fixture bytes:
  - keys, origin, deposits and memos, including wrong key, tamper and length errors;
  - the ext preimage and hash of all 5 positive and 11 negative cases, plus validation errors;
  - every tree root and path;
  - Poseidon (poseidon-lite) against circomlibjs on random inputs;
  - the exact public signals of every transact, rebuilt from its private data;
  - the 128- and 256-byte proof forms, with G1/G2 compression covering both flag values;
  - the not-on-curve point;
  - every fixture proof verifying (or not) as labelled;
  - a fresh proof in Node.
- `wallet.test.ts` (25 tests):
  - `scanNotes` over the fixture chain and over two trees;
  - `TreeSet`;
  - selection (ready, split across trees, split within one tree, insufficient);
  - planning, with the fee cap, the valid_until window, the tree id and refusals;
  - a two-note WITHDRAW, and a tree-1 action, proven and verified end to end;
  - receipts;
  - the worker protocol through a structured-clone stand-in.
- `reprove.test.ts` (8 tests):
  - `rebasePlan`;
  - `isUnknownRootError`;
  - `proveAndSubmit`: a real re-proof against a newer root verifies; resending when the root has not moved;
    `maxAttempts`; other errors; expiry.
- `blinding.test.ts` (8 tests), for I-02:
  - every blinding and IV is the CSPRNG's output (the fixture deposits are reproduced from a stubbed
    `getRandomValues`);
  - no secure random source means no notes are created;
  - 300 deposits and 20 identical plans never repeat a blinding;
  - old blinding options have no effect;
  - `rebasePlan` refuses forged plans.
- The venue, the agent and the API client: `venue-events.test.ts` (54), `venue-instructions.test.ts` (37),
  `venue-launch.test.ts` (29), `venue-evidence.test.ts` (29), `venue-turbo-parlay.test.ts` (17),
  `venue-planner.test.ts` (14), `venue-opening.test.ts` (12), `evidence-author.test.ts` (11, handles and declared
  models), `program-parlay.test.ts` (10), `venue-ids.test.ts` (8), `agent.test.ts` (7), `venue-math.test.ts` (6, the
  2,400 FPMM vectors), `venue-turbo-vectors.test.ts` (5), `api-convert.test.ts` (5),
  `venue-parlay-vectors.test.ts` (4).
