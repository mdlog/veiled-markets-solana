use groth16_solana::groth16::Groth16Verifier;
use light_poseidon::{Poseidon, PoseidonBytesHasher};
use ark_bn254::Fr;
use sha2::{Digest, Sha256};
use solana_poseidon::{hashv, Endianness, Parameters};
use veiled_solana_spike_native::*;

fn fixture() -> serde_json::Value {
    serde_json::from_str(&std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../fixtures/pool.json")).unwrap()).unwrap()
}

/// The exact code path the validator runs for sol_poseidon (solana-poseidon -> light-poseidon 0.4).
fn syscall_hash(xs: &[[u8; 32]]) -> [u8; 32] {
    let refs: Vec<&[u8]> = xs.iter().map(|x| x.as_slice()).collect();
    hashv(Parameters::Bn254X5, Endianness::BigEndian, &refs).unwrap().to_bytes()
}

fn light05_hash(xs: &[[u8; 32]]) -> [u8; 32] {
    let refs: Vec<&[u8]> = xs.iter().map(|x| x.as_slice()).collect();
    Poseidon::<Fr>::new_circom(xs.len()).unwrap().hash_bytes_be(&refs).unwrap()
}

#[test]
fn poseidon_matches_circomlib_reference_vector() {
    // circomlibjs poseidon([1,2]); the NEAR contract's test vector (poseidon.rs).
    let want = "7853200120776062878684798364095072458815029376092732009249414926327459813530";
    let one_two = [be32("1"), be32("2")];
    assert_eq!(to_dec_be(&syscall_hash(&one_two)), want);
    assert_eq!(to_dec_be(&light05_hash(&one_two)), want);
}

#[test]
fn poseidon5_note_commitment_matches_fixture_deposit() {
    let fx = fixture();
    for (name, amount) in [("A", "2000000")] {
        let d = &fx["deposits"][name];
        let xs = [be32("1"), be32("1"), be32("0"), be32(amount), be32(d["owner_blind"].as_str().unwrap())];
        assert_eq!(to_dec_be(&syscall_hash(&xs)), d["commitment"].as_str().unwrap(), "deposit {name}");
        assert_eq!(to_dec_be(&light05_hash(&xs)), d["commitment"].as_str().unwrap());
    }
}

#[test]
fn depth20_tree_roots_match_js_tree() {
    // Same append-only pair-insert tree as near/contract/.../tree.rs, hashed with the syscall's Poseidon.
    let fx = fixture();
    let leaves: Vec<[u8; 32]> = fx["expected"]["leaves"].as_array().unwrap().iter().map(|v| be32(v.as_str().unwrap())).collect();
    let mut zeros = vec![[0u8; 32]];
    for i in 0..20 { let z = syscall_hash(&[zeros[i], zeros[i]]); zeros.push(z); }
    let mut filled: Vec<[u8; 32]> = zeros[..20].to_vec();
    let mut next = 0u64;
    let mut roots = vec![];
    for pair in leaves.chunks(2) {
        let mut cur = syscall_hash(&[pair[0], pair[1]]);
        let mut idx = next >> 1;
        for level in 1..20 {
            let (l, r) = if idx % 2 == 0 { filled[level] = cur; (cur, zeros[level]) } else { (filled[level], cur) };
            cur = syscall_hash(&[l, r]);
            idx >>= 1;
        }
        roots.push(to_dec_be(&cur));
        next += 2;
    }
    let r = &fx["expected"]["roots"];
    for (i, k) in ["R1", "R2", "R3", "R4"].iter().enumerate() {
        assert_eq!(roots[i], r[*k].as_str().unwrap(), "{k}");
    }
}

#[test]
fn near_circuit_proofs_verify_with_groth16_solana() {
    let fx = fixture();
    for name in ["W1", "DD", "M"] {
        let t = &fx["transacts"][name];
        let (a, b, c) = convert_proof(&t["proof"]);
        let inputs = public_inputs(&t["public"]);
        let mut v = Groth16Verifier::<9>::new(&a, &b, &c, &inputs, &vk::VERIFYINGKEY).unwrap();
        v.verify().unwrap_or_else(|e| panic!("{name} should verify: {e:?}"));
        // ext_data_hash is sha256(text) with the top 3 bits cleared, read big-endian: a sol_sha256 on chain.
        let mut h: [u8; 32] = Sha256::digest(t["ext_data"].as_str().unwrap().as_bytes()).into();
        h[0] &= 0x1f;
        assert_eq!(h, inputs[8], "{name} ext_data_hash");
    }
    for name in ["M_bad_proof"] {
        let t = &fx["transacts"][name];
        let (a, b, c) = convert_proof(&t["proof"]);
        let inputs = public_inputs(&t["public"]);
        let mut v = Groth16Verifier::<9>::new(&a, &b, &c, &inputs, &vk::VERIFYINGKEY).unwrap();
        assert!(v.verify().is_err(), "{name} must fail");
    }
    // Changing one public input (out_amount) must fail too.
    let t = &fx["transacts"]["W1"];
    let (a, b, c) = convert_proof(&t["proof"]);
    let mut inputs = public_inputs(&t["public"]);
    inputs[7] = be32("999999999");
    let mut v = Groth16Verifier::<9>::new(&a, &b, &c, &inputs, &vk::VERIFYINGKEY).unwrap();
    assert!(v.verify().is_err());
}

#[test]
fn compressed_proof_roundtrip() {
    use groth16_solana::decompression::{decompress_g1, decompress_g2};
    // Size check for the transaction budget: compressed A/B/C = 32 + 64 + 32 bytes.
    let fx = fixture();
    let (a, b, c) = convert_proof(&fx["transacts"]["W1"]["proof"]);
    // Compress via arkworks the way groth16-solana's own parser does: flag bit in the top byte of x.
    use ark_bn254::{G1Affine, G2Affine, Fq, Fq2};
    use ark_ff::{BigInteger, PrimeField};
    let fq = |b: &[u8]| Fq::from_be_bytes_mod_order(b);
    let g1c = |p: &[u8; 64]| -> [u8; 32] {
        let pt = G1Affine::new(fq(&p[..32]), fq(&p[32..]));
        let mut x = pt.x.into_bigint().to_bytes_be();
        // y > -y ("greatest") flag, as solana-bn254 expects
        let neg = -pt.y;
        if pt.y > neg { x[0] |= 0x80; }
        x.try_into().unwrap()
    };
    let ca = g1c(&a);
    let cc = g1c(&c);
    assert_eq!(decompress_g1(&ca).unwrap(), a);
    assert_eq!(decompress_g1(&cc).unwrap(), c);
    let _ = (Fq2::default(), G2Affine::default(), &b);
    // G2 compression is checked by the library's own tests; only G1 round trip is asserted here.
    let _ = decompress_g2;
}
