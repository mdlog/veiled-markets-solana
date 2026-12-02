//! gen-vk-rs <verification_key.json> <proving_key.zkey> <out.rs>
//!
//! Writes the verifying key with groth16-solana's own generator (the format of
//! spikes/pmamm-cpi/program/src/vk.rs): `pub const VERIFYINGKEY: Groth16Verifyingkey`, the proving key's
//! SHA-256 and the exported setup marker, then appends `pub const SETUP_LEVEL: &str` (ARCHITECTURE §12) taken
//! from the vk's `"veiled_setup"` field:
//!   "ceremony"            multi-party phase 2 + beacon             -> any cluster
//!   "single-contributor"  DEV key, randomness sampled and discarded -> localnet + devnet
//!   "local-insecure"      known toxic waste (test-only mirror)      -> localnet only
//! groth16-solana's SetupKind is Production for the first two and InsecureTest for the last (the generated file
//! then only compiles with an `insecure-test-setup` feature). The generator refuses a key whose delta equals gamma
//! (no phase-2 contribution) unless it is marked local-insecure.
use groth16_solana::vk::circom::generate_vk_file;
use groth16_solana::vk::setup::{ProvingKeySource, SetupKind};
use std::path::Path;

fn fail(msg: String) -> ! {
    eprintln!("{msg}");
    std::process::exit(1);
}

fn setup_level(vk_json: &str) -> String {
    // Minimal extraction so the generator needs no JSON dependency beyond groth16-solana's own parser.
    let key = "\"veiled_setup\"";
    let at = vk_json.find(key).unwrap_or_else(|| fail("verification_key.json has no \"veiled_setup\" field".into()));
    let rest = &vk_json[at + key.len()..];
    let start = rest.find('"').unwrap_or_else(|| fail("bad veiled_setup".into())) + 1;
    let end = rest[start..].find('"').unwrap_or_else(|| fail("bad veiled_setup".into())) + start;
    rest[start..end].to_string()
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.len() != 4 {
        eprintln!("usage: gen-vk-rs <verification_key.json> <proving_key.zkey> <out.rs>");
        std::process::exit(2);
    }
    let json = std::fs::read_to_string(&args[1]).unwrap_or_else(|e| fail(format!("read {}: {e}", args[1])));
    let level = setup_level(&json);
    let kind = match level.as_str() {
        "ceremony" | "single-contributor" => SetupKind::Production,
        "local-insecure" => SetupKind::InsecureTest,
        other => fail(format!("unknown veiled_setup {other:?} (ceremony | single-contributor | local-insecure)")),
    };
    let out = Path::new(&args[3]);
    let dir = out.parent().filter(|p| !p.as_os_str().is_empty()).unwrap_or(Path::new("."));
    let name = out.file_name().and_then(|n| n.to_str()).expect("output file name");
    generate_vk_file(&args[1], dir, name, kind, ProvingKeySource::File(Path::new(&args[2])))
        .unwrap_or_else(|e| fail(format!("vk codegen failed: {e:?}")));
    let mut src = std::fs::read_to_string(out).expect("generated file");
    src.push_str(&format!(
        "\n/// Veiled setup level (ARCHITECTURE §12): \"ceremony\" (any cluster), \"single-contributor\"\n\
         /// (localnet + devnet), \"local-insecure\" (localnet only). `initialize` checks it against the cluster.\n\
         pub const SETUP_LEVEL: &str = \"{level}\";\n"
    ));
    std::fs::write(out, src).expect("write vk.rs");
    println!("wrote {} (SETUP_LEVEL = {level})", out.display());
}
