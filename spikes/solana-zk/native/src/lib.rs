//! Spike: reuse the NEAR circuit's proofs and Poseidon on Solana primitives (host build of the same code paths).
pub mod vk {
    include!(concat!(env!("OUT_DIR"), "/vk.rs"));
}
use num_bigint::BigUint;

pub fn be32(dec: &str) -> [u8; 32] {
    let v: BigUint = dec.parse().expect("decimal");
    let b = v.to_bytes_be();
    assert!(b.len() <= 32);
    let mut out = [0u8; 32];
    out[32 - b.len()..].copy_from_slice(&b);
    out
}

pub fn to_dec_be(b: &[u8; 32]) -> String {
    BigUint::from_bytes_be(b).to_str_radix(10)
}

/// snarkjs proof {a:[x,y], b:[[x0,x1],[y0,y1]], c:[x,y]} -> groth16-solana bytes (A negated, G2 as c1||c0).
pub fn convert_proof(p: &serde_json::Value) -> ([u8; 64], [u8; 128], [u8; 64]) {
    let s = |v: &serde_json::Value| be32(v.as_str().unwrap());
    let mut a = [0u8; 64];
    a[..32].copy_from_slice(&s(&p["a"][0]));
    a[32..].copy_from_slice(&s(&p["a"][1]));
    let a = groth16_solana::groth16::negate_g1_be(&a);
    let mut b = [0u8; 128];
    b[..32].copy_from_slice(&s(&p["b"][0][1]));
    b[32..64].copy_from_slice(&s(&p["b"][0][0]));
    b[64..96].copy_from_slice(&s(&p["b"][1][1]));
    b[96..].copy_from_slice(&s(&p["b"][1][0]));
    let mut c = [0u8; 64];
    c[..32].copy_from_slice(&s(&p["c"][0]));
    c[32..].copy_from_slice(&s(&p["c"][1]));
    (a, b, c)
}

pub fn public_inputs(p: &serde_json::Value) -> [[u8; 32]; 9] {
    let names = ["root", "nullifier1", "nullifier2", "change_commitment", "kind", "asset", "sub", "out_amount", "ext_data_hash"];
    names.map(|n| be32(p[n].as_str().unwrap()))
}
