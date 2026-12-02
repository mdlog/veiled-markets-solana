// Writes circuits/fixtures/v2.json: a known tree with deposits from two wallets and spend_v2 proofs for BUY, SELL,
// REDEEM and WITHDRAW (on-chain 256-byte format and raw snarkjs form), plus negative cases. Consumed by the
// program tests (workstream B), the SDK tests (packages/sdk) and circuits/vkgen (Rust cross-check).
//
// Everything except the Groth16 proofs themselves is deterministic: wallets, blindings and memo IVs come from public
// labels, so a re-run changes only the proof bytes. The wallets are THROWAWAY test keys (seed = sha256 of a label).
//
// Options (env):
//   PROGRAM_ID=<base58>   program id hashed into extDataHash (default: the veiled program, ARCHITECTURE §2)
//   CLUSTER=1|2|3         cluster byte (default 3 = localnet)
//   OUT=<path>            output file (default fixtures/v2.json)
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ACTION, CLUSTER, DEPTH, EXT_DOMAIN, EXT_VERSION, FIELD, KEY_MESSAGE, KIND, MerkleTree, PUBLIC_ORDER, base58,
  bigIntToBe, commitmentOf, decryptMemo, deriveKeys, encodeExt, encryptMemo, extDataHash, fieldOf, hex, initPoseidon,
  innerOf, loadVkey, nullifierOf, originOf, ownerBlindOf, pkOf, proofFrom256, proofTo256, prove, publicInputsHex,
  sha256, spendInput, terminateCurve, testWallet, unbase58, verify, beToBigInt, BASE_FIELD, proof256To128, proof128To256,
} from '../lib/v2.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const OUT = process.env.OUT ?? path.join(here, '../fixtures/v2.json');
const manifest = JSON.parse(readFileSync(path.join(here, '../build/MANIFEST.json'), 'utf8'));
const vkey = loadVkey();

await initPoseidon();
const s = (x) => x.toString();
const h32 = (x) => hex(bigIntToBe(x));
const label32 = (label) => sha256(`veiled-v2-fixture:${label}`);
const blinding = (label) => fieldOf(sha256(`veiled-v2-fixture-blinding:${label}`));
const ivFor = (label) => sha256(`veiled-v2-fixture-iv:${label}`).slice(0, 12);
const pubkeyJson = (bytes, label) => ({ base58: base58(bytes), hex: hex(bytes), ...(label ? { derivation: label } : {}) });

// ------------------------------------------------------------------ placeholders (documented for the program team)
const VEILED_PROGRAM_ID = 'DUq696n6cmdxBbsggBAz83792mAwGZ3RAdEY7bj9Ss4i';
const programId = unbase58(process.env.PROGRAM_ID ?? VEILED_PROGRAM_ID);
if (programId.length !== 32) throw new Error('PROGRAM_ID must be a 32-byte base58 pubkey');
const cluster = Number(process.env.CLUSTER ?? CLUSTER.localnet);
const market = label32('market');
const marketId = 7n;
// The fee recipient is always Treasury USDC, the token account at PDA ["treasury"] of the program (§12, F-01).
const TREASURY_USDC = { [VEILED_PROGRAM_ID]: 'CpNd5VxBvNnvbmF4wGQiZgN2uyc9m2TNCiLPM6jLgw85' };
const treasuryB58 = process.env.FEE_RECIPIENT ?? TREASURY_USDC[base58(programId)];
if (!treasuryB58) throw new Error('with PROGRAM_ID, also pass FEE_RECIPIENT = the Treasury USDC PDA ["treasury"] of that program');
const feeRecipient = unbase58(treasuryB58);
if (feeRecipient.length !== 32) throw new Error('FEE_RECIPIENT must be a 32-byte base58 pubkey');
const MAX_FEE_CEILING = 1_000_000n; // §12 F-01: fee <= Config.max_fee <= 1 USDC
const MAX_VALID_FOR = 3_600n; // §12 I-07: valid_until <= now + 3600
const TREE_ID = 0; // §12 F-02: every fixture note is in tree 0
const validUntil = 2_000_000_000n; // 2033-05-18T03:33:20Z
const placeholders = {
  note:
    'programId is the veiled program (ARCHITECTURE §2); feeRecipientTokenAccount is its Treasury USDC (PDA ["treasury"], ' +
    '§12 F-01). market is a placeholder: sha256("veiled-v2-fixture:market") (not necessarily on the curve). Every note ' +
    'is in tree 0. valid_until is fixed: submit with the cluster clock in [validUntil - 3600, validUntil) (§12 I-07). ' +
    'Re-run with PROGRAM_ID + FEE_RECIPIENT / CLUSTER to rebind.',
  programId: pubkeyJson(programId, process.env.PROGRAM_ID ? 'PROGRAM_ID env' : 'veiled program id (ARCHITECTURE §2)'),
  cluster,
  market: pubkeyJson(market, 'sha256("veiled-v2-fixture:market")'),
  marketId: s(marketId),
  feeRecipientTokenAccount: pubkeyJson(feeRecipient, process.env.FEE_RECIPIENT ? 'FEE_RECIPIENT env' : 'Treasury USDC: PDA ["treasury"] of programId'),
  treeId: TREE_ID,
  validUntil: s(validUntil),
  submitClockWindow: { from: s(validUntil - MAX_VALID_FOR), until: s(validUntil) },
};

// ------------------------------------------------------------------ wallets
function wallet(label) {
  const w = testWallet(label);
  const signature = w.signMessage(KEY_MESSAGE);
  const keys = deriveKeys(signature);
  const origin = originOf(w.pubkey);
  return { ...w, signature, ...keys, origin };
}
const alice = wallet('alice');
const bob = wallet('bob');
const walletJson = (w) => ({
  throwaway: true,
  seedDerivation: `sha256("veiled-v2-fixture-wallet:${w.label}")`,
  ed25519SeedHex: hex(w.seed),
  pubkey: pubkeyJson(w.pubkey),
  originHi128: s(beToBigInt(w.pubkey.slice(0, 16))),
  originLo128: s(beToBigInt(w.pubkey.slice(16))),
  origin: s(w.origin),
  originHex: h32(w.origin),
  keyMessage: KEY_MESSAGE,
  signatureHex: hex(w.signature),
  sk: s(w.sk),
  pk: s(w.pk),
  memoKeyHex: hex(w.memoKey),
});

// ------------------------------------------------------------------ state
const tree = new MerkleTree();
const roots = [{ nextIndex: 0, root: s(tree.root()), rootHex: h32(tree.root()) }];
const recordRoot = () => roots.push({ nextIndex: tree.leaves.length, root: s(tree.root()), rootHex: h32(tree.root()) });
const deposits = [];
const notes = {}; // name -> {wallet, kind, asset, sub, amount, blinding, index, commitment}

function deposit(name, w, amount) {
  const b = blinding(name);
  const inner = innerOf(w.pk, b);
  const ownerBlind = ownerBlindOf(inner, w.origin);
  const commitment = commitmentOf({ kind: KIND.USDC, asset: 1n, sub: 0n, amount, ownerBlind });
  const memo = encryptMemo(w.memoKey, { kind: KIND.USDC, asset: 1n, sub: 0, amount, blinding: b }, ivFor(name));
  const index = tree.insertPair(commitment, 0n);
  recordRoot();
  notes[name] = { wallet: w, kind: KIND.USDC, asset: 1n, sub: 0n, amount, blinding: b, index, commitment };
  deposits.push({
    name,
    wallet: w.label,
    depositor: pubkeyJson(w.pubkey),
    amount: s(amount),
    blinding: s(b),
    inner: s(inner),
    innerHex: h32(inner),
    ownerBlind: s(ownerBlind),
    commitment: s(commitment),
    commitmentHex: h32(commitment),
    memoHex: hex(memo),
    tree: TREE_ID,
    index,
    rootAfter: s(tree.root()),
  });
}

const SIDE_NAME = { 1: 'YES', 2: 'NO' };
const transacts = {};
const proofTimesMs = [];

/**
 * One private action. spend: names of notes (or null for a dummy). mintedAmount: what the program would mint
 * (pm-AMM decides it for BUY/SELL; an assumed value here so the tree can continue).
 */
async function transact(name, {
  w, action, side = 0, spend, outAmount, fee, minOutput = 0n, recipient = null, mintedAmount = 0n,
  mintKind = null, insert = true, revealOrigin, description,
}) {
  const inNotes = spend.map((n) => (n ? notes[n] : null));
  const first = inNotes.find(Boolean);
  const { kind, asset, sub } = first;
  const changeB = blinding(`${name}:change`);
  const mintB = blinding(`${name}:mint`);
  const sum = inNotes.reduce((a, n) => a + (n ? n.amount : 0n), 0n);
  const changeAmount = sum - outAmount;
  const reveal = revealOrigin ?? (action === ACTION.WITHDRAW ? 1 : 0);
  const changeMemo = encryptMemo(w.memoKey, { kind, asset, sub: Number(sub), amount: changeAmount, blinding: changeB }, ivFor(`${name}:change`));
  // The minted note's amount is unknown when proving: memo amount 0, real amount from the Leaves event (§3).
  const mint = mintKind ?? (action === ACTION.BUY ? { kind: KIND.SHARES, asset: marketId, sub: BigInt(side) } : action === ACTION.WITHDRAW ? null : { kind: KIND.USDC, asset: 1n, sub: 0n });
  const newMemo = mint ? encryptMemo(w.memoKey, { kind: mint.kind, asset: mint.asset, sub: Number(mint.sub), amount: 0n, blinding: mintB }, ivFor(`${name}:mint`)) : new Uint8Array(0);
  const ext = {
    programId, cluster, action, side,
    market: action === ACTION.WITHDRAW ? new Uint8Array(32) : market,
    minOutput, fee, feeRecipient,
    recipient: action === ACTION.WITHDRAW ? recipient : new Uint8Array(32),
    validUntil, newMemo, changeMemo,
  };
  const extHash = extDataHash(ext);
  const dummyIdx = inNotes.findIndex((n) => !n);
  const circuitNotes = inNotes.map((n, i) => (n ? { amount: n.amount, blinding: n.blinding, index: n.index } : { amount: 0n, blinding: blinding(`${name}:dummy${i}`) }));
  const { input, changeCommitment, mintOwnerBlind, nullifiers } = spendInput({
    sk: w.sk, origin: w.origin, tree, kind, asset, sub, notes: circuitNotes, outAmount, changeBlinding: changeB,
    mintBlinding: mintB, revealOrigin: reveal, extHash,
  });
  const t0 = performance.now();
  const { proof, publicSignals } = await prove(input);
  proofTimesMs.push(performance.now() - t0);
  const expected = PUBLIC_ORDER.map((k) => s(input[k]));
  if (JSON.stringify(publicSignals) !== JSON.stringify(expected)) throw new Error(`${name}: public signal order`);
  if (!(await verify(publicSignals, proof, vkey))) throw new Error(`${name}: proof does not verify`);
  const proof256 = proofTo256(proof);
  if (!(await verify(publicSignals, proofFrom256(proof256), vkey))) throw new Error(`${name}: 256-byte round trip`);
  // The on-chain proof is the 128-byte compressed form (§12); proof256Hex keeps the uncompressed bytes for reference.
  const proof128 = await proof256To128(proof256);
  if (hex(await proof128To256(proof128)) !== hex(proof256)) throw new Error(`${name}: 128-byte round trip`);

  const rootUsed = input.root;
  let left = changeCommitment;
  let right = 0n;
  let mintedCommitment = null;
  if (mint && mintedAmount > 0n) {
    mintedCommitment = commitmentOf({ ...mint, amount: mintedAmount, ownerBlind: mintOwnerBlind });
    right = mintedCommitment;
  }
  let index = null;
  if (insert) {
    index = tree.insertPair(left, right);
    recordRoot();
    notes[`${name}:change`] = { wallet: w, kind, asset, sub, amount: changeAmount, blinding: changeB, index, commitment: left };
    if (mintedCommitment) notes[`${name}:mint`] = { wallet: w, ...mint, amount: mintedAmount, blinding: mintB, index: index + 1, commitment: mintedCommitment };
  }
  const entry = {
    description,
    wallet: w.label,
    action,
    actionName: Object.keys(ACTION).find((k) => ACTION[k] === action),
    side,
    sideName: SIDE_NAME[side] ?? null,
    spends: {
      kind: Number(kind), asset: s(asset), sub: Number(sub),
      notes: inNotes.map((n, i) => (n
        ? { note: spend[i], index: n.index, amount: s(n.amount), blinding: s(n.blinding), commitment: s(n.commitment), nullifier: s(nullifierOf(w.sk, n.commitment)) }
        : { note: null, dummy: true, index: null, amount: '0', blinding: s(circuitNotes[i].blinding), nullifier: s(nullifiers[i]) })),
      dummyInput: dummyIdx >= 0 ? dummyIdx : null,
    },
    nf1: s(nullifiers[0]),
    nf2: s(nullifiers[1]),
    nf1Hex: h32(nullifiers[0]),
    nf2Hex: h32(nullifiers[1]),
    args: {
      proof: hex(proof128),
      proof256Hex: hex(proof256),
      root: h32(rootUsed),
      tree_id: TREE_ID,
      change_commitment: h32(changeCommitment),
      out_amount: s(outAmount),
      action,
      side,
      min_output: s(minOutput),
      fee: s(fee),
      mint_owner_blind: h32(mintOwnerBlind),
      reveal_origin: reveal,
      origin_out: h32(input.originOut),
      valid_until: s(validUntil),
      recipient: base58(ext.recipient),
      recipientHex: hex(ext.recipient),
      new_memo: hex(newMemo),
      change_memo: hex(changeMemo),
    },
    ext: {
      market: hex(ext.market),
      feeRecipient: hex(feeRecipient),
      preimageHex: hex(encodeExt(ext)),
      hash: s(extHash),
      hashHex: h32(extHash),
    },
    publicSignals,
    publicInputsHex: publicInputsHex(publicSignals),
    snarkjsProof: proof,
    changeAmount: s(changeAmount),
    changeBlinding: s(changeB),
    mintBlinding: s(mintB),
    minted: mint ? { kind: mint.kind, asset: s(mint.asset), sub: Number(mint.sub), assumedAmount: s(mintedAmount), commitment: mintedCommitment === null ? null : s(mintedCommitment) } : null,
    insert: insert ? { tree: TREE_ID, index, left: s(left), right: s(right), leftHex: h32(left), rightHex: h32(right), rootAfter: s(tree.root()) } : null,
  };
  transacts[name] = entry;
  return entry;
}

// ------------------------------------------------------------------ the scenario
deposit('D1_alice', alice, 100_000_000n); // index 0
deposit('D2_bob', bob, 50_000_000n); //      index 2
deposit('D3_alice', alice, 25_000_000n); //  index 4

const buy = await transact('BUY', {
  w: alice, action: ACTION.BUY, side: 1, spend: ['D1_alice', null], outAmount: 40_000_000n, fee: 100_000n,
  minOutput: 1n, mintedAmount: 70_000_000n, // index 6 (change 60 USDC, 70 YES shares assumed)
  description: 'Alice buys YES with 40 USDC (fee 0.1) from a 100 USDC note + dummy; mints a shares note.',
});
const sell = await transact('SELL', {
  w: alice, action: ACTION.SELL, side: 1, spend: ['BUY:mint', null], outAmount: 30_000_000n, fee: 50_000n,
  minOutput: 1n, mintedAmount: 14_000_000n, // index 8 (change 40 YES shares, 14 USDC assumed)
  description: 'Alice sells 30 of her 70 YES shares; mints a USDC note (amount assumed; pm-AMM decides).',
});
const redeem = await transact('REDEEM', {
  w: alice, action: ACTION.REDEEM, side: 1, spend: ['SELL:change', null], outAmount: 40_000_000n, fee: 50_000n,
  mintedAmount: 39_950_000n, // index 10 (change 0, 40 - 0.05 USDC)
  description: 'After YES wins, Alice redeems her remaining 40 YES shares 1:1 (fee 0.05); change amount 0.',
});
const withdraw = await transact('WITHDRAW', {
  w: alice, action: ACTION.WITHDRAW, spend: ['BUY:change', 'D3_alice'], outAmount: 70_000_000n, fee: 100_000n,
  recipient: alice.pubkey, // index 12 (change 15 USDC)
  description: 'Alice withdraws 70 USDC to her own wallet from two real notes (60 + 25); origin revealed.',
});
const withdrawBob = await transact('WITHDRAW_BOB', {
  w: bob, action: ACTION.WITHDRAW, spend: ['D2_bob', null], outAmount: 50_000_000n, fee: 100_000n,
  recipient: bob.pubkey, // index 14 (change 0)
  description: "Bob withdraws his whole 50 USDC deposit to his own wallet (second wallet, second origin).",
});

// ------------------------------------------------------------------ negative cases
// Valid proofs whose action the program must refuse, and tampered arguments whose proof must fail to verify.
// Each is proven against the final tree (none of them inserts), or derived from a positive entry above.
const powmod = (b, e, m) => {
  let r = 1n;
  for (b %= m; e > 0n; e >>= 1n, b = (b * b) % m) if (e & 1n) r = (r * b) % m;
  return r;
};
/** True when some G1 point has this x (x^3 + 3 is a square mod q). */
const isG1X = (x) => x < BASE_FIELD && powmod((x * x * x + 3n) % BASE_FIELD, (BASE_FIELD - 1n) / 2n, BASE_FIELD) !== BASE_FIELD - 1n;
/** Replaces the x of compressed C (bytes 96..128 of the 128-byte proof), keeping its flag bits. */
const withCx = (proofHex, x) => {
  const b = Buffer.from(proofHex, 'hex');
  const flags = b[96] & 0xc0;
  Buffer.from(bigIntToBe(x)).copy(b, 96);
  b[96] |= flags;
  return b.toString('hex');
};
const cxOf = (proofHex) => {
  const b = Buffer.from(proofHex, 'hex').subarray(96, 128);
  b[0] &= 0x3f;
  return beToBigInt(b);
};
const negative = {};
{
  const e = await transact('NEG_WITHDRAW_TO_OTHER_WALLET', {
    w: alice, action: ACTION.WITHDRAW, spend: ['WITHDRAW:change', null], outAmount: 5_000_000n, fee: 100_000n,
    recipient: bob.pubkey, insert: false,
    description: "Alice's notes, recipient = Bob. The proof is VALID (origin_out = origin(Alice), recipient bound in ext); the program must reject because origin_out != origin(recipient).",
  });
  delete transacts.NEG_WITHDRAW_TO_OTHER_WALLET;
  negative.withdraw_wrong_origin = { ...e, expect: 'reject: origin_out != origin(recipient) (B1)', proofVerifies: true };
}
{
  // Same as WITHDRAW but the relayer swaps in Bob as recipient and origin_out = origin(Bob): ext and originOut change.
  const e = structuredClone(withdraw);
  e.args.recipient = bob.address;
  e.args.recipientHex = hex(bob.pubkey);
  e.args.origin_out = h32(bob.origin);
  const ext = {
    programId, cluster, action: ACTION.WITHDRAW, side: 0, market: new Uint8Array(32), minOutput: 0n, fee: 100_000n,
    feeRecipient, recipient: bob.pubkey, validUntil, newMemo: new Uint8Array(0),
    changeMemo: Buffer.from(withdraw.args.change_memo, 'hex'),
  };
  const extHash = extDataHash(ext);
  e.ext = { ...e.ext, preimageHex: hex(encodeExt(ext)), hash: s(extHash), hashHex: h32(extHash) };
  e.publicSignals = [...withdraw.publicSignals];
  e.publicSignals[8] = s(extHash);
  e.publicSignals[11] = s(bob.origin);
  e.publicInputsHex = publicInputsHex(e.publicSignals);
  e.description = "Alice's WITHDRAW proof replayed with recipient = Bob and origin_out = origin(Bob). origin matches the recipient, but the proof must fail (ext hash and originOut differ).";
  if (await verify(e.publicSignals, withdraw.snarkjsProof, vkey)) throw new Error('origin swap must not verify');
  negative.withdraw_origin_swapped = { ...e, expect: 'reject: proof does not verify', proofVerifies: false };
}
{
  // Transfer attempt: BUY's minted note given to Bob's owner field. The circuit only proves Alice's mintOwnerBlind.
  const bobOwner = ownerBlindOf(innerOf(bob.pk, blinding('NEG_TRANSFER:bob')), bob.origin);
  const e = structuredClone(buy);
  e.args.mint_owner_blind = h32(bobOwner);
  e.publicSignals = [...buy.publicSignals];
  e.publicSignals[9] = s(bobOwner);
  e.publicInputsHex = publicInputsHex(e.publicSignals);
  e.insert = null;
  e.description = "Alice's BUY proof with mint_owner_blind replaced by an owner field for Bob's pk and origin (transfer to another person). Must fail to verify.";
  if (await verify(e.publicSignals, buy.snarkjsProof, vkey)) throw new Error('transfer must not verify');
  negative.transfer_mint_to_other_pk = { ...e, expect: 'reject: proof does not verify', proofVerifies: false };
}
{
  // Transfer attempt via the change note: change commitment for Bob.
  const bobChange = commitmentOf({ kind: 1n, asset: 1n, sub: 0n, amount: 15_000_000n, ownerBlind: ownerBlindOf(innerOf(bob.pk, 1n), bob.origin) });
  const e = structuredClone(withdraw);
  e.args.change_commitment = h32(bobChange);
  e.publicSignals = [...withdraw.publicSignals];
  e.publicSignals[3] = s(bobChange);
  e.publicInputsHex = publicInputsHex(e.publicSignals);
  e.insert = null;
  e.description = "Alice's WITHDRAW proof with the change commitment replaced by a note for Bob. Must fail to verify.";
  if (await verify(e.publicSignals, withdraw.snarkjsProof, vkey)) throw new Error('change transfer must not verify');
  negative.transfer_change_to_other_pk = { ...e, expect: 'reject: proof does not verify', proofVerifies: false };
}
{
  // Flip the lowest bit of compressed C's x that still gives a curve point, so this case reaches the pairing check.
  const e = structuredClone(buy);
  const x = cxOf(buy.args.proof);
  const bit = [0, 1, 2, 3, 4, 5, 6, 7].find((k) => isG1X(x ^ (1n << BigInt(k))));
  if (bit === undefined) throw new Error('bad_proof: no single-bit flip of C.x is on the curve');
  e.args.proof = withCx(buy.args.proof, x ^ (1n << BigInt(bit)));
  e.args.proof256Hex = hex(await proof128To256(Buffer.from(e.args.proof, 'hex')));
  // Only the on-chain bytes are corrupted; there is no snarkjs form of the corrupted proof.
  e.snarkjsProof = null;
  e.insert = null;
  e.description = `BUY with bit ${bit} of compressed C's x flipped in args.proof (byte 127). C still decompresses to a curve point (proof256Hex), so the pairing check must fail. snarkjsProof is null.`;
  negative.bad_proof = { ...e, expect: 'reject: proof does not verify', proofVerifies: false };
}
{
  // Compressed C with an x that has no curve point: decompression itself must fail.
  const e = structuredClone(buy);
  let x = cxOf(buy.args.proof) + 1n;
  while (isG1X(x)) x += 1n;
  e.args.proof = withCx(buy.args.proof, x);
  e.args.proof256Hex = null;
  e.snarkjsProof = null;
  e.insert = null;
  e.description = "BUY whose compressed C carries an x with no point on the curve (x^3 + 3 is not a square mod q). groth16-solana's decompress_g1 must fail (DecompressingG1Failed); proof256Hex and snarkjsProof are null.";
  negative.proof_not_on_curve = { ...e, expect: 'reject: proof point C does not decompress', proofVerifies: false };
}
{
  const e = structuredClone(buy);
  e.args.proof = sell.args.proof; // a valid proof, of a different statement
  e.args.proof256Hex = sell.args.proof256Hex;
  e.snarkjsProof = sell.snarkjsProof;
  e.insert = null;
  e.description = "BUY arguments with SELL's (valid) proof. Must fail to verify.";
  if (await verify(e.publicSignals, sell.snarkjsProof, vkey)) throw new Error('swapped proof must not verify');
  negative.bad_proof_other_statement = { ...e, expect: 'reject: proof does not verify', proofVerifies: false };
}
{
  // Relayer raises its fee without a new proof: extDataHash differs.
  const e = structuredClone(buy);
  e.args.fee = '200000';
  const ext = {
    programId, cluster, action: ACTION.BUY, side: 1, market, minOutput: 1n, fee: 200_000n, feeRecipient,
    recipient: new Uint8Array(32), validUntil, newMemo: Buffer.from(buy.args.new_memo, 'hex'),
    changeMemo: Buffer.from(buy.args.change_memo, 'hex'),
  };
  const extHash = extDataHash(ext);
  e.ext = { ...e.ext, preimageHex: hex(encodeExt(ext)), hash: s(extHash), hashHex: h32(extHash) };
  e.publicSignals = [...buy.publicSignals];
  e.publicSignals[8] = s(extHash);
  e.publicInputsHex = publicInputsHex(e.publicSignals);
  e.insert = null;
  e.description = 'BUY with the relayer fee raised from 0.1 to 0.2 USDC after proving. Must fail to verify.';
  if (await verify(e.publicSignals, buy.snarkjsProof, vkey)) throw new Error('fee tamper must not verify');
  negative.fee_tampered = { ...e, expect: 'reject: proof does not verify', proofVerifies: false };
}
{
  const e = await transact('NEG_REVEAL_ON_BUY', {
    w: alice, action: ACTION.BUY, side: 2, spend: ['WITHDRAW:change', null], outAmount: 1_000_000n, fee: 100_000n,
    minOutput: 1n, revealOrigin: 1, insert: false,
    description: 'A VALID BUY proof with reveal_origin = 1 (origin_out = origin(Alice)). The program must reject: BUY/SELL/REDEEM require reveal_origin = 0.',
  });
  delete transacts.NEG_REVEAL_ON_BUY;
  negative.reveal_on_buy = { ...e, expect: 'reject: reveal_origin must be 0 for BUY', proofVerifies: true };
}
{
  const e = await transact('NEG_SAME_NOTE_TWICE', {
    w: alice, action: ACTION.WITHDRAW, spend: ['WITHDRAW:change', 'WITHDRAW:change'], outAmount: 20_000_000n,
    fee: 100_000n, recipient: alice.pubkey, insert: false,
    description: 'A VALID WITHDRAW proof spending the same 15 USDC note twice (nf1 == nf2). The program must reject (nf1 != nf2).',
  });
  delete transacts.NEG_SAME_NOTE_TWICE;
  if (e.nf1 !== e.nf2) throw new Error('same note must give equal nullifiers');
  negative.same_note_twice = { ...e, expect: 'reject: nf1 == nf2', proofVerifies: true };
}
{
  const e = structuredClone(withdraw);
  e.args.root = h32(roots[1].root); // a root the program knows, but not the one proven against
  e.publicSignals = [...withdraw.publicSignals];
  e.publicSignals[0] = roots[1].root;
  e.publicInputsHex = publicInputsHex(e.publicSignals);
  e.insert = null;
  e.description = 'WITHDRAW with args.root replaced by an older known root. Must fail to verify.';
  if (await verify(e.publicSignals, withdraw.snarkjsProof, vkey)) throw new Error('root swap must not verify');
  negative.root_swapped = { ...e, expect: 'reject: proof does not verify', proofVerifies: false };
}

// ------------------------------------------------------------------ self-checks: every memo decrypts to its note
for (const d of deposits) {
  const w = d.wallet === 'alice' ? alice : bob;
  const m = decryptMemo(w.memoKey, Buffer.from(d.memoHex, 'hex'));
  if (!m || m.amount !== BigInt(d.amount) || m.blinding !== BigInt(d.blinding)) throw new Error(`memo ${d.name}`);
  if (decryptMemo((w === alice ? bob : alice).memoKey, Buffer.from(d.memoHex, 'hex')) !== null) throw new Error('memo opens with the wrong key');
}

const fixture = {
  format: 'veiled-v2-fixtures/1',
  generatedBy: 'circuits/scripts/gen-fixtures.mjs',
  generatedAt: new Date().toISOString(),
  warning: 'THROWAWAY TEST DATA. Wallet seeds are sha256 of public labels and guard nothing. Never fund these keys.',
  artifacts: {
    setup: manifest.setup,
    zkeySha256: manifest.sha256['spend_v2_final.zkey'],
    wasmSha256: manifest.sha256['spend_v2.wasm'],
    vkSha256: manifest.sha256['verification_key.json'],
    vkRsSha256: manifest.sha256['vk.rs'],
    constraints: manifest.constraints,
  },
  encoding: {
    field: s(FIELD),
    depth: DEPTH,
    keyMessage: KEY_MESSAGE,
    extDomain: EXT_DOMAIN,
    extVersion: EXT_VERSION,
    publicSignalOrder: PUBLIC_ORDER,
    numbers: 'Field elements: decimal strings; *Hex: 32-byte big-endian hex; pubkeys: base58 + hex.',
    proof: 'args.proof = 256 bytes hex: A negated (64) || B (x.c1, x.c0, y.c1, y.c0; 128) || C (64), big-endian.',
    ext: 'ext.preimageHex is the exact sha256 input (ARCHITECTURE §6); hash = sha256 with the top 3 bits of byte 0 cleared.',
    mintedNotes: 'Minted amounts are decided by pm-AMM on chain; minted.assumedAmount is the value used to continue this tree.',
  },
  placeholders,
  wallets: { alice: walletJson(alice), bob: walletJson(bob) },
  deposits,
  transacts,
  negative,
  tree: { id: TREE_ID, leaves: tree.leaves.map(s), roots },
  timings: { proveMs: proofTimesMs.map((t) => Math.round(t)) },
};
for (const [name, e] of [...Object.entries(transacts), ...Object.entries(negative)]) {
  if (BigInt(e.args.fee) > MAX_FEE_CEILING) throw new Error(`${name}: fee above MAX_FEE_CEILING`);
  if (e.args.proof.length !== 256) throw new Error(`${name}: args.proof must be the 128-byte compressed proof`);
  if (e.args.tree_id !== TREE_ID) throw new Error(`${name}: tree_id`);
  if (e.ext.feeRecipient !== hex(feeRecipient)) throw new Error(`${name}: fee recipient is not Treasury USDC`);
}
mkdirSync(path.dirname(OUT), { recursive: true });
writeFileSync(OUT, JSON.stringify(fixture, null, 2) + '\n');
console.log(`wrote ${OUT}: ${deposits.length} deposits, ${Object.keys(transacts).length} transacts, ${Object.keys(negative).length} negative`);
console.log(`prove ms: ${proofTimesMs.map((t) => Math.round(t)).join(', ')}`);
await terminateCurve();
process.exit(0);
