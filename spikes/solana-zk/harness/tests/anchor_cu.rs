use mollusk_svm::{result::ProgramResult, Mollusk};
use solana_instruction::{AccountMeta, Instruction};
use solana_pubkey::Pubkey;
use sha2::{Digest, Sha256};
use veiled_solana_spike_native::{convert_proof, public_inputs};

#[test]
fn anchor_program_verifies_near_proof() {
    unsafe { std::env::set_var("SBF_OUT_DIR", concat!(env!("CARGO_MANIFEST_DIR"), "/../deploy")) };
    let kp = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../deploy/veiled_spike_program-keypair.json")).unwrap();
    let bytes: Vec<u8> = serde_json::from_str(&kp).unwrap();
    let pid = Pubkey::try_from(&bytes[32..64]).unwrap();
    let m = Mollusk::new(&pid, "veiled_anchor_spike");
    let fx: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../fixtures/pool.json")).unwrap()).unwrap();
    let payer = Pubkey::new_unique();
    for name in ["W1", "M_bad_proof"] {
        let t = &fx["transacts"][name];
        let (a, b, c) = convert_proof(&t["proof"]);
        let ins = public_inputs(&t["public"]);
        let mut d = Sha256::digest(b"global:verify")[..8].to_vec();
        d.extend_from_slice(&a); d.extend_from_slice(&b); d.extend_from_slice(&c);
        for x in ins.iter() { d.extend_from_slice(x); }
        let ix = Instruction::new_with_bytes(pid, &d, vec![AccountMeta::new_readonly(payer, true)]);
        let acct = solana_account::Account::new(1_000_000_000, 0, &solana_pubkey::Pubkey::default());
        let r = m.process_instruction(&ix, &[(payer, acct)]);
        println!("anchor verify {name}: ok={} CU={}", matches!(r.program_result, ProgramResult::Success), r.compute_units_consumed);
        assert_eq!(matches!(r.program_result, ProgramResult::Success), name == "W1");
    }
}
