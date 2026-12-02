use mollusk_svm::{result::ProgramResult, Mollusk};
use solana_instruction::Instruction;
use solana_pubkey::Pubkey;
use solana_bn254::compression::prelude::{alt_bn128_g1_compress_be, alt_bn128_g2_compress_be};
use veiled_solana_spike_native::{be32, convert_proof, public_inputs};

fn fixture() -> serde_json::Value {
    serde_json::from_str(&std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../fixtures/pool.json")).unwrap()).unwrap()
}

fn run(m: &Mollusk, pid: &Pubkey, data: Vec<u8>) -> (u64, bool) {
    let ix = Instruction::new_with_bytes(*pid, &data, vec![]);
    let r = m.process_instruction(&ix, &[]);
    (r.compute_units_consumed, matches!(r.program_result, ProgramResult::Success))
}

#[test]
fn compute_units_on_sbf() {
    unsafe { std::env::set_var("SBF_OUT_DIR", concat!(env!("CARGO_MANIFEST_DIR"), "/../deploy")) };
    let pid = Pubkey::new_unique();
    let m = Mollusk::new(&pid, "veiled_spike_program");
    let fx = fixture();
    for name in ["W1", "DD", "M", "M_bad_proof"] {
        let t = &fx["transacts"][name];
        let (a, b, c) = convert_proof(&t["proof"]);
        let ins = public_inputs(&t["public"]);
        let mut d = vec![0u8];
        d.extend_from_slice(&a); d.extend_from_slice(&b); d.extend_from_slice(&c);
        for x in ins.iter() { d.extend_from_slice(x); }
        let (cu, ok) = run(&m, &pid, d.clone());
        println!("op0 groth16 verify {name}: ok={ok} CU={cu}");
        assert_eq!(ok, name != "M_bad_proof");

        // op 3: same proof compressed (128 bytes instead of 256)
        let mut d3 = vec![3u8];
        d3.extend_from_slice(&alt_bn128_g1_compress_be(&a).unwrap());
        d3.extend_from_slice(&alt_bn128_g2_compress_be(&b).unwrap());
        d3.extend_from_slice(&alt_bn128_g1_compress_be(&c).unwrap());
        for x in ins.iter() { d3.extend_from_slice(x); }
        let (cu3, ok3) = run(&m, &pid, d3);
        println!("op3 compressed verify {name}: ok={ok3} CU={cu3}");
        assert_eq!(ok3, name != "M_bad_proof");

        if name == "W1" {
            let mut d2 = vec![2u8];
            d2.extend_from_slice(&d[1..]);
            d2.extend_from_slice(&be32("123")); d2.extend_from_slice(&be32("456"));
            d2.extend_from_slice(t["ext_data"].as_str().unwrap().as_bytes());
            let (cu2, ok2) = run(&m, &pid, d2);
            println!("op2 verify+insert(20xPoseidon2+1xPoseidon5)+sha256(ext_data {} B) W1: ok={ok2} CU={cu2}", t["ext_data"].as_str().unwrap().len());
            assert!(ok2);
        }
    }
    let mut d1 = vec![1u8];
    d1.extend_from_slice(&be32("123")); d1.extend_from_slice(&be32("456"));
    let (cu1, ok1) = run(&m, &pid, d1);
    println!("op1 depth-20 pair insert + Poseidon5: ok={ok1} CU={cu1}");
    assert!(ok1);
}
