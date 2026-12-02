use groth16_solana::vk::{circom::generate_vk_file, setup::{ProvingKeySource, SetupKind}};
use std::path::Path;
fn main() {
    let fx = concat!(env!("CARGO_MANIFEST_DIR"), "/../fixtures");
    let out = std::env::var("OUT_DIR").unwrap();
    generate_vk_file(
        format!("{fx}/verification_key.json"),
        &out,
        "vk.rs",
        // The NEAR testnet key had one phase-2 contribution (delta != gamma), so the generator accepts
        // Production; a mainnet key still needs a multi-party ceremony.
        SetupKind::Production,
        ProvingKeySource::File(Path::new(&format!("{fx}/spend_final.zkey"))),
    )
    .expect("vk codegen");
    println!("cargo:rerun-if-changed={fx}/verification_key.json");
}
