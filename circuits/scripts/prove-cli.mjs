#!/usr/bin/env node
// Test/dev helper for harnesses that prove against a live tree (program tests, e2e): one JSON request on stdin,
// one JSON result on stdout. Uses build/spend_v2.wasm + build/spend_v2_final.zkey (override: VEILED_ZK_DIR).
//
// Request (numbers as decimal strings; pubkeys base58; bytes hex):
//   {
//     "sk": "..",                         spending key (field element)
//     "wallet": "<base58>" | "origin": "..",   origin wallet of the notes (origin is derived from wallet)
//     "leaves": ["..", ...],              every tree leaf in order (decimal); root = root of these leaves
//     "kind": 1, "asset": "1", "sub": 0,
//     "notes": [{"amount":"..","blinding":"..","index":0}, {"amount":"0","blinding":".."}],   second = dummy
//     "out_amount": "..", "change_blinding": "..", "mint_blinding": "..", "reveal_origin": 0|1,
//     "ext_data_hash": ".."               OR
//     "ext": {"program_id":"<b58>","cluster":3,"action":1,"side":1,"market":"<b58>"|null,"min_output":"..",
//             "fee":"..","fee_recipient":"<b58>","recipient":"<b58>"|null,"valid_until":"..",
//             "new_memo":"<hex>","change_memo":"<hex>"}
//   }
// Result:
//   {"proof":"<128-byte compressed hex>","proof256":"<256-byte hex>","public_inputs":["<32-byte hex>" x12],"public_signals":[".." x12],
//    "root","nullifier1","nullifier2","change_commitment","change_amount","mint_owner_blind","origin_out",
//    "ext_data_hash" (all hex except change_amount, decimal)}
import path from 'node:path';
import {
  BUILD, MerkleTree, bigIntToBe, commitmentOf, extDataHash, hex, initPoseidon, innerOf, originOf, ownerBlindOf,
  pkOf, proof256To128, proofTo256, prove, publicInputsHex, spendInput, terminateCurve, unbase58, unhex,
} from '../lib/v2.mjs';

const ZK = process.env.VEILED_ZK_DIR ?? BUILD;
const chunks = [];
for await (const c of process.stdin) chunks.push(c);
const req = JSON.parse(Buffer.concat(chunks).toString('utf8'));
await initPoseidon();

const big = (x, name) => {
  if (x === undefined || x === null) throw new Error(`missing ${name}`);
  return BigInt(x);
};
const key = (b58) => (b58 ? unbase58(b58) : new Uint8Array(32));
const sk = big(req.sk, 'sk');
const origin = req.wallet ? originOf(unbase58(req.wallet)) : big(req.origin, 'origin or wallet');
const tree = new MerkleTree();
tree.leaves = (req.leaves ?? []).map(BigInt);
const kind = big(req.kind, 'kind');
const asset = big(req.asset, 'asset');
const sub = big(req.sub, 'sub');
if (!Array.isArray(req.notes) || req.notes.length !== 2) throw new Error('notes: exactly two (use a dummy with amount 0)');
const notes = req.notes.map((n, i) => {
  const note = { amount: big(n.amount, `notes[${i}].amount`), blinding: big(n.blinding, `notes[${i}].blinding`) };
  if (n.index === undefined || n.index === null) {
    if (note.amount !== 0n) throw new Error(`notes[${i}]: a note without index must be a dummy (amount 0)`);
    return note;
  }
  const index = Number(n.index);
  const c = commitmentOf({ kind, asset, sub, amount: note.amount, ownerBlind: ownerBlindOf(innerOf(pkOf(sk), note.blinding), origin) });
  if (tree.leaves[index] !== c) throw new Error(`notes[${i}]: leaf ${index} is not this note (wrong sk, origin, blinding, amount or kind/asset/sub)`);
  return { ...note, index };
});

let extHash;
if (req.ext_data_hash !== undefined) {
  extHash = BigInt(req.ext_data_hash);
} else if (req.ext) {
  const e = req.ext;
  extHash = extDataHash({
    programId: key(e.program_id), cluster: Number(e.cluster), action: Number(e.action), side: Number(e.side ?? 0),
    market: key(e.market), minOutput: big(e.min_output ?? 0, 'min_output'), fee: big(e.fee, 'fee'),
    feeRecipient: key(e.fee_recipient), recipient: key(e.recipient), validUntil: big(e.valid_until, 'valid_until'),
    newMemo: unhex(e.new_memo ?? ''), changeMemo: unhex(e.change_memo ?? ''),
  });
} else {
  throw new Error('give ext_data_hash or ext');
}

const outAmount = big(req.out_amount, 'out_amount');
const sum = notes[0].amount + notes[1].amount;
if (outAmount > sum) throw new Error(`out_amount ${outAmount} exceeds the notes (${sum})`);
const { input, changeAmount, changeCommitment, mintOwnerBlind } = spendInput({
  sk, origin, tree, kind, asset, sub, notes, outAmount,
  changeBlinding: big(req.change_blinding, 'change_blinding'), mintBlinding: big(req.mint_blinding, 'mint_blinding'),
  revealOrigin: Number(req.reveal_origin ?? 0), extHash,
});
const { proof, publicSignals } = await prove(input, path.join(ZK, 'spend_v2.wasm'), path.join(ZK, 'spend_v2_final.zkey'));
const h = (x) => hex(bigIntToBe(x));
process.stdout.write(JSON.stringify({
  proof: hex(await proof256To128(proofTo256(proof))),
  proof256: hex(proofTo256(proof)),
  public_inputs: publicInputsHex(publicSignals),
  public_signals: publicSignals,
  root: h(input.root),
  nullifier1: h(input.nullifier1),
  nullifier2: h(input.nullifier2),
  change_commitment: h(changeCommitment),
  change_amount: changeAmount.toString(),
  mint_owner_blind: h(mintOwnerBlind),
  origin_out: h(input.originOut),
  ext_data_hash: h(extHash),
}));
await terminateCurve();
process.exit(0);
