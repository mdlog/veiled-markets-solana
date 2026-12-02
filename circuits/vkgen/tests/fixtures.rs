//! Rust cross-check of circuits/fixtures/v2.json with the program's own primitives:
//! groth16-solana 0.3.1 + build/vk.rs (the exact verifier the program links), light-poseidon (circom params, the
//! sol_poseidon code path) and sha2. The fixtures are produced by circomlibjs + node:crypto (circuits/lib/v2.mjs);
//! agreement here means the program can rebuild every public input byte for byte.
#![allow(clippy::all)]

mod vk {
    include!("../../build/vk.rs");
}

use ark_bn254::Fr;
use groth16_solana::decompression::{decompress_g1, decompress_g2};
use groth16_solana::groth16::Groth16Verifier;
use light_poseidon::{Poseidon, PoseidonBytesHasher};
use num_bigint::BigUint;
use serde_json::Value;
use sha2::{Digest, Sha256};

fn fixture() -> Value {
    let p = concat!(env!("CARGO_MANIFEST_DIR"), "/../fixtures/v2.json");
    serde_json::from_str(&std::fs::read_to_string(p).expect("run scripts/gen-fixtures.mjs first")).unwrap()
}

fn be32_dec(dec: &str) -> [u8; 32] {
    let v: BigUint = dec.parse().expect("decimal");
    let b = v.to_bytes_be();
    let mut out = [0u8; 32];
    out[32 - b.len()..].copy_from_slice(&b);
    out
}

fn h32(s: &str) -> [u8; 32] {
    hex::decode(s).unwrap().try_into().unwrap()
}

fn u64_be(x: u64) -> [u8; 32] {
    let mut o = [0u8; 32];
    o[24..].copy_from_slice(&x.to_be_bytes());
    o
}

fn poseidon(xs: &[[u8; 32]]) -> [u8; 32] {
    let refs: Vec<&[u8]> = xs.iter().map(|x| x.as_slice()).collect();
    Poseidon::<Fr>::new_circom(xs.len()).unwrap().hash_bytes_be(&refs).unwrap()
}

/// origin = P(hi128, lo128) of the 32-byte pubkey (ARCHITECTURE §3).
fn origin(pubkey: &[u8; 32]) -> [u8; 32] {
    let mut hi = [0u8; 32];
    hi[16..].copy_from_slice(&pubkey[..16]);
    let mut lo = [0u8; 32];
    lo[16..].copy_from_slice(&pubkey[16..]);
    poseidon(&[hi, lo])
}

/// The program's path for the 128-byte proof (§12): decompress A, B, C with groth16-solana (the alt_bn128
/// compression syscalls), then verify the 256-byte form. None when a point does not decompress.
fn decompress(proof: &[u8]) -> Option<[u8; 256]> {
    assert_eq!(proof.len(), 128, "args.proof is the 128-byte compressed proof");
    let a = decompress_g1(proof[..32].try_into().unwrap()).ok()?;
    let b = decompress_g2(proof[32..96].try_into().unwrap()).ok()?;
    let c = decompress_g1(proof[96..128].try_into().unwrap()).ok()?;
    let mut out = [0u8; 256];
    out[..64].copy_from_slice(&a);
    out[64..192].copy_from_slice(&b);
    out[192..].copy_from_slice(&c);
    Some(out)
}

fn verify_compressed(proof: &[u8], inputs: &[[u8; 32]; 12]) -> bool {
    decompress(proof).map_or(false, |p| verify(&p, inputs))
}

fn verify(proof: &[u8], inputs: &[[u8; 32]; 12]) -> bool {
    let a: [u8; 64] = proof[..64].try_into().unwrap();
    let b: [u8; 128] = proof[64..192].try_into().unwrap();
    let c: [u8; 64] = proof[192..256].try_into().unwrap();
    match Groth16Verifier::<12>::new(&a, &b, &c, inputs, &vk::VERIFYINGKEY) {
        Ok(mut v) => v.verify().is_ok(),
        Err(_) => false,
    }
}

fn inputs_of(t: &Value) -> [[u8; 32]; 12] {
    let v: Vec<[u8; 32]> = t["publicInputsHex"].as_array().unwrap().iter().map(|x| h32(x.as_str().unwrap())).collect();
    v.try_into().unwrap()
}

/// The public inputs as the program rebuilds them from TransactArgs + the market record (never from the caller's
/// kind/asset/sub): root, nf1, nf2, change, kind, asset, sub, out_amount, ext, mint_owner_blind, reveal, origin_out.
fn rebuild_inputs(fx: &Value, t: &Value) -> [[u8; 32]; 12] {
    let a = &t["args"];
    let action = a["action"].as_u64().unwrap();
    let side = a["side"].as_u64().unwrap();
    let market_id: u64 = fx["placeholders"]["marketId"].as_str().unwrap().parse().unwrap();
    let (kind, asset, sub) = match action {
        1 | 4 => (1, 1, 0),
        2 | 3 => (2, market_id, side),
        _ => panic!("action"),
    };
    let ext = ext_hash(fx, t);
    [
        h32(a["root"].as_str().unwrap()),
        h32(t["nf1Hex"].as_str().unwrap()),
        h32(t["nf2Hex"].as_str().unwrap()),
        h32(a["change_commitment"].as_str().unwrap()),
        u64_be(kind),
        u64_be(asset),
        u64_be(sub),
        u64_be(a["out_amount"].as_str().unwrap().parse().unwrap()),
        ext,
        h32(a["mint_owner_blind"].as_str().unwrap()),
        u64_be(a["reveal_origin"].as_u64().unwrap()),
        h32(a["origin_out"].as_str().unwrap()),
    ]
}

/// extDataHash v2 (ARCHITECTURE §6) from the transact args, as the program computes it.
fn ext_hash(fx: &Value, t: &Value) -> [u8; 32] {
    let a = &t["args"];
    let p = &fx["placeholders"];
    let action = a["action"].as_u64().unwrap() as u8;
    let market = if action == 4 { [0u8; 32] } else { h32(p["market"]["hex"].as_str().unwrap()) };
    let new_memo = hex::decode(a["new_memo"].as_str().unwrap()).unwrap();
    let change_memo = hex::decode(a["change_memo"].as_str().unwrap()).unwrap();
    let mut pre = Vec::new();
    pre.extend_from_slice(b"veiled-v2");
    pre.extend_from_slice(&h32(p["programId"]["hex"].as_str().unwrap()));
    pre.push(p["cluster"].as_u64().unwrap() as u8);
    pre.push(2);
    pre.push(action);
    pre.push(a["side"].as_u64().unwrap() as u8);
    pre.extend_from_slice(&market);
    pre.extend_from_slice(&a["min_output"].as_str().unwrap().parse::<u64>().unwrap().to_le_bytes());
    pre.extend_from_slice(&a["fee"].as_str().unwrap().parse::<u64>().unwrap().to_le_bytes());
    pre.extend_from_slice(&h32(p["feeRecipientTokenAccount"]["hex"].as_str().unwrap()));
    pre.extend_from_slice(&h32(a["recipientHex"].as_str().unwrap()));
    pre.extend_from_slice(&a["valid_until"].as_str().unwrap().parse::<i64>().unwrap().to_le_bytes());
    pre.extend_from_slice(&(new_memo.len() as u16).to_le_bytes());
    pre.extend_from_slice(&new_memo);
    pre.extend_from_slice(&(change_memo.len() as u16).to_le_bytes());
    pre.extend_from_slice(&change_memo);
    assert_eq!(hex::encode(&pre), t["ext"]["preimageHex"].as_str().unwrap(), "ext preimage");
    let mut h: [u8; 32] = Sha256::digest(&pre).into();
    h[0] &= 0x1f;
    h
}

#[test]
fn vk_has_twelve_public_inputs_and_setup_level() {
    assert_eq!(vk::VERIFYINGKEY.nr_pubinputs, 12);
    assert_eq!(vk::VERIFYINGKEY.vk_ic.len(), 13);
    assert!(["ceremony", "single-contributor", "local-insecure"].contains(&vk::SETUP_LEVEL));
}

#[test]
fn positive_proofs_verify_and_inputs_rebuild_from_args() {
    let fx = fixture();
    let transacts = fx["transacts"].as_object().unwrap();
    assert!(transacts.len() >= 4);
    for (name, t) in transacts {
        let rebuilt = rebuild_inputs(&fx, t);
        assert_eq!(rebuilt, inputs_of(t), "{name}: program-side public inputs");
        let proof = hex::decode(t["args"]["proof"].as_str().unwrap()).unwrap();
        assert_eq!(proof.len(), 128);
        let full = decompress(&proof).unwrap_or_else(|| panic!("{name}: proof does not decompress"));
        assert_eq!(hex::encode(full), t["args"]["proof256Hex"].as_str().unwrap(), "{name}: decompressed != proof256Hex");
        assert!(verify_compressed(&proof, &rebuilt), "{name} must verify with groth16-solana");
    }
}

#[test]
fn negative_cases_behave_as_labelled() {
    let fx = fixture();
    for (name, t) in fx["negative"].as_object().unwrap() {
        let rebuilt = rebuild_inputs(&fx, t);
        let proof = hex::decode(t["args"]["proof"].as_str().unwrap()).unwrap();
        let expect = t["proofVerifies"].as_bool().unwrap();
        // proof256Hex is null exactly when a point does not decompress (proof_not_on_curve).
        assert_eq!(decompress(&proof).is_some(), !t["args"]["proof256Hex"].is_null(), "{name}: decompression");
        assert_eq!(verify_compressed(&proof, &rebuilt), expect, "{name}: {}", t["expect"]);
    }
}

#[test]
fn withdraw_origin_check_matches_b1() {
    let fx = fixture();
    let ok = &fx["transacts"]["WITHDRAW"]["args"];
    assert_eq!(h32(ok["origin_out"].as_str().unwrap()), origin(&h32(ok["recipientHex"].as_str().unwrap())));
    let bad = &fx["negative"]["withdraw_wrong_origin"]["args"];
    assert_ne!(h32(bad["origin_out"].as_str().unwrap()), origin(&h32(bad["recipientHex"].as_str().unwrap())));
}

#[test]
fn deposit_commitments_match_program_formula() {
    // commitment = P(1, 1, 0, amount, P(inner, origin(depositor))) computed by `deposit`.
    let fx = fixture();
    for d in fx["deposits"].as_array().unwrap() {
        let depositor = h32(d["depositor"]["hex"].as_str().unwrap());
        let owner = poseidon(&[h32(d["innerHex"].as_str().unwrap()), origin(&depositor)]);
        let amount: u64 = d["amount"].as_str().unwrap().parse().unwrap();
        let c = poseidon(&[u64_be(1), u64_be(1), u64_be(0), u64_be(amount), owner]);
        assert_eq!(hex::encode(c), d["commitmentHex"].as_str().unwrap(), "{}", d["name"]);
    }
    for w in ["alice", "bob"] {
        let wj = &fx["wallets"][w];
        assert_eq!(hex::encode(origin(&h32(wj["pubkey"]["hex"].as_str().unwrap()))), wj["originHex"].as_str().unwrap());
    }
}

#[test]
fn tree_roots_match_the_program_insert() {
    // Same append-only pair insert as the spike program (filled[], zeros[], one root per pair).
    let fx = fixture();
    let leaves: Vec<[u8; 32]> = fx["tree"]["leaves"].as_array().unwrap().iter().map(|v| be32_dec(v.as_str().unwrap())).collect();
    let mut zeros = vec![[0u8; 32]];
    for i in 0..20 {
        let z = poseidon(&[zeros[i], zeros[i]]);
        zeros.push(z);
    }
    let roots = fx["tree"]["roots"].as_array().unwrap();
    assert_eq!(hex::encode(zeros[20]), roots[0]["rootHex"].as_str().unwrap(), "empty root");
    let mut filled: Vec<[u8; 32]> = zeros[..20].to_vec();
    for (k, pair) in leaves.chunks(2).enumerate() {
        let mut cur = poseidon(&[pair[0], pair[1]]);
        let mut idx = k as u64;
        for level in 1..20 {
            let (l, r) = if idx % 2 == 0 {
                filled[level] = cur;
                (cur, zeros[level])
            } else {
                (filled[level], cur)
            };
            cur = poseidon(&[l, r]);
            idx >>= 1;
        }
        assert_eq!(hex::encode(cur), roots[k + 1]["rootHex"].as_str().unwrap(), "root after pair {k}");
    }
}

#[test]
fn nullifiers_are_poseidon_of_sk_and_commitment() {
    let fx = fixture();
    let sk = be32_dec(fx["wallets"]["alice"]["sk"].as_str().unwrap());
    let t = &fx["transacts"]["WITHDRAW"];
    for (i, n) in t["spends"]["notes"].as_array().unwrap().iter().enumerate() {
        let c = be32_dec(n["commitment"].as_str().unwrap());
        let nf = poseidon(&[sk, c]);
        let want = if i == 0 { t["nf1Hex"].as_str().unwrap() } else { t["nf2Hex"].as_str().unwrap() };
        assert_eq!(hex::encode(nf), want);
    }
}

#[test]
fn compression_matches_groth16_solana_both_ways() {
    // The fixtures' compressed bytes (ffjavascript, circuits/lib/v2.mjs) are exactly what solana-bn254 produces
    // from the uncompressed proof, so the SDK, the generator and the program agree on every flag bit.
    use solana_bn254::compression::prelude::{alt_bn128_g1_compress_be, alt_bn128_g2_compress_be};
    let fx = fixture();
    for (name, t) in fx["transacts"].as_object().unwrap() {
        let full = hex::decode(t["args"]["proof256Hex"].as_str().unwrap()).unwrap();
        let mut c = Vec::with_capacity(128);
        c.extend_from_slice(&alt_bn128_g1_compress_be(&full[..64]).unwrap());
        c.extend_from_slice(&alt_bn128_g2_compress_be(&full[64..192]).unwrap());
        c.extend_from_slice(&alt_bn128_g1_compress_be(&full[192..]).unwrap());
        assert_eq!(hex::encode(c), t["args"]["proof"].as_str().unwrap(), "{name}");
    }
}
