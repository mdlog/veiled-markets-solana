# @veiled/sdk

This is the TypeScript SDK for Veiled Markets on Solana (ARCHITECTURE.md §9). It covers:
- the note scheme;
- encrypted memos;
- the extData hash;
- the depth-20 commitment tree;
- spend_v2 witness building and Groth16 proving, in a Web Worker or in Node;
- note scanning and selection;
- planning a private BUY / SELL / REDEEM / WITHDRAW;
- selective disclosure.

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
| `@veiled/sdk/pmamm`, `/api` | pm-AMM quotes; indexer/relayer wire types | C |

The root (`@veiled/sdk`) re-exports every module as a namespace (`import { notes, wallet } from '@veiled/sdk'`). It
also re-exports the most used names flat. Bundles that never prove should import from the sub-paths:
`notes`, `memo`, `ext`, `tree`, `spend` and `wallet` do not pull in snarkjs.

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
// d.commitment is the leaf the program will insert
```

## Find your notes

```ts
import { scanNotes, balances } from '@veiled/sdk/wallet';

// leaves: TreeLeaf[] = { index, commitment, memo, mintedAmount? } from the indexer (GET /v1/tree)
// spent: the program's spent nullifiers (bigints or 32-byte hex) or a predicate
const notes = scanNotes(keys, leaves, { spent: spentNullifiers });
balances(notes);                                       // Map 'kind:asset:sub' -> unspent amount
```

How `scanNotes` decides what is yours:
- It accepts a note only when its memo opens with `memoKey` and the opened values rebuild the leaf's commitment
  with your `pk` and `origin`. A memo copied onto another leaf is ignored.
- Minted notes have memo amount 0 (§3). Their amount comes from `mintedAmount`, which the indexer reads from the
  program's Leaves event.
- With viewing keys only (no `sk`), notes come back with `status: 'unknown'`.

## A private action: plan, prove, submit

```ts
import { ACTION, CLUSTER, KIND, SIDE } from '@veiled/sdk/constants';
import { planTransact, selectNotes, withProof } from '@veiled/sdk/wallet';
import { createWorkerProver } from '@veiled/sdk/spend';

const inputs = selectNotes(notes, { kind: KIND.USDC, asset: 1n, sub: 0 }, 10_000_000n);
// null: two notes are not enough, merge first. Throws InsufficientBalanceError if the class cannot cover the amount.
const plan = planTransact({
  keys, tree, notes: inputs!,
  action: ACTION.BUY, side: SIDE.YES, market: marketPubkey, marketId: 7n,
  outAmount: 10_000_000n, fee: relayerFee, minOutput: quote.minShares, recipient: null,
  programId, cluster: CLUSTER.devnet, feeRecipient: relayerUsdcAccount, validUntil: BigInt(nowSeconds + 120),
});

const prover = createWorkerProver(new Worker(new URL('@veiled/sdk/prover-worker', import.meta.url), { type: 'module' }));
const { proof256 } = await prover.proveSpend(plan.built.inputs, {
  wasmUrl: new URL('/zk/spend_v2.wasm', location.origin).href,   // absolute: the worker resolves URLs itself
  zkeyUrl: new URL('/zk/spend_v2_final.zkey', location.origin).href,
  onProgress: ({ stage, fraction }) => setProgress(stage, fraction),   // 'witness' -> 'prove' -> 'done'
});
const args = withProof(plan, proof256);   // transact args; nf1/nf2 are plan.nf1/plan.nf2 (the nullifier PDAs' seeds)
// submit through the relayer (C, /api types) or directly with the program client (B)
```

What `planTransact` does:
- It encrypts the change memo, and the minted note's memo for BUY / SELL / REDEEM. The minted memo has amount 0;
  the program decides that amount.
- It builds extData with §6 bytes and fills in every public input.
- It refuses anything the program would reject:
  - a WITHDRAW whose recipient is not the notes' origin wallet;
  - `outAmount ≤ fee`;
  - notes of a different class than the action spends;
  - more than two notes, or notes that are not the leaf they point at.
- A WITHDRAW reveals the origin (`revealOrigin = 1`) and pays only that wallet (B1).

## Selective disclosure

```ts
import { noteReceipt, verifyNoteReceipt, exportViewingKey, importViewingKey, scanNotes } from '@veiled/sdk/wallet';

const receipt = noteReceipt(keys, wallet.publicKey, note);   // JSON; reveals one note: amount, class, origin wallet
verifyNoteReceipt(receipt, leafCommitmentFromChain);         // anyone, no keys needed
const vk = exportViewingKey(keys);                           // full history, cannot spend
scanNotes(importViewingKey(vk), leaves);                     // auditor: every note, status 'unknown'
```

## Node

`proveSpend` accepts file paths, file URLs or bytes for the artifacts:

```ts
import { proveSpend, verifySpendProof, terminateProver } from '@veiled/sdk/prover';
const p = await proveSpend(plan.built.inputs, { wasmUrl: 'circuits/build/spend_v2.wasm', zkeyUrl: 'circuits/build/spend_v2_final.zkey' });
await verifySpendProof(vkJson, p.publicSignals, p.proof256);
await terminateProver();   // stops snarkjs worker threads so the process can exit
```

## Measured (Ryzen 9 5950X, 2 Dec 2026)

| | |
|---|---|
| `proveSpend` in Node (vitest, multi-threaded) | 468–540 ms |
| `createWorkerProver` in headless Chrome (Vite build, module worker) | 823 ms first proof, 484 ms second |
| Main thread during browser proving | stays responsive (a 50 ms timer kept firing) |

## Develop

```sh
npm ci            # node_modules is a symlink into the build cache
npm run typecheck # strict; the SDK core also builds with noUncheckedIndexedAccess (tsconfig.core.json)
npm test          # vitest: 34 tests in test/fixtures.test.ts and test/wallet.test.ts
npm run build     # dist/ (ESM + .d.ts)
```

The tests need `circuits/build/*` and `circuits/fixtures/v2.json`. They cover:
- keys, origin, deposits and memos against the fixture bytes (including wrong key, tamper and length errors);
- the ext preimage and hash of all 7 positive and 10 negative fixture cases, plus validation errors;
- every tree root and path;
- Poseidon (poseidon-lite) against circomlibjs on random inputs;
- the exact public signals of every fixture transact, rebuilt from its private data;
- the 256-byte proof encoding, and every fixture proof verifying (or not) as labelled;
- a fresh proof in Node;
- `scanNotes` over the whole fixture chain for Alice, Bob and a viewing key;
- note selection;
- a planned WITHDRAW proven and verified end to end;
- a BUY plan;
- planner refusals;
- receipts;
- the worker protocol through a structured-clone stand-in.
