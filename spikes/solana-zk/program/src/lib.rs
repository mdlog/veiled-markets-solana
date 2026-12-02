//! Spike program: verify the NEAR circuit's Groth16 proof and run the note-pool hashing on Solana syscalls.
//! op 0: groth16 verify only. data = 0 || a(64, negated) || b(128) || c(64) || 9 x 32-byte BE public inputs
//! op 1: depth-20 pair insert (20 Poseidon(2)) + one Poseidon(5) note commitment. data = 1 || leaf_a(32) || leaf_b(32)
//! op 2: op 0 + op 1 + sha256(ext_data) check. data = 2 || proof || inputs || leaf_a || leaf_b || ext_data...
//! op 3: groth16 verify from a compressed proof (a 32 negated, b 64, c 32).
#![allow(unexpected_cfgs)]
mod vk;
use groth16_solana::groth16::Groth16Verifier;
use pinocchio::{entrypoint, error::ProgramError, AccountView, Address, ProgramResult};
use solana_poseidon::{hashv, Endianness, Parameters};

entrypoint!(process_instruction);

fn h(xs: &[&[u8]]) -> Result<[u8; 32], ProgramError> {
    hashv(Parameters::Bn254X5, Endianness::BigEndian, xs)
        .map(|x| x.to_bytes())
        .map_err(|_| ProgramError::Custom(2))
}

fn verify(proof: &[u8], inputs: &[u8]) -> ProgramResult {
    let a: &[u8; 64] = proof[..64].try_into().unwrap();
    let b: &[u8; 128] = proof[64..192].try_into().unwrap();
    let c: &[u8; 64] = proof[192..256].try_into().unwrap();
    let mut ins = [[0u8; 32]; 9];
    for (i, x) in ins.iter_mut().enumerate() {
        x.copy_from_slice(&inputs[i * 32..i * 32 + 32]);
    }
    let mut v = Groth16Verifier::<9>::new(a, b, c, &ins, &vk::VERIFYINGKEY).map_err(|_| ProgramError::Custom(1))?;
    v.verify().map_err(|_| ProgramError::Custom(1))
}

fn insert_pair(a: &[u8], b: &[u8]) -> Result<[u8; 32], ProgramError> {
    // Worst case: every level hashes (cur, zero) after recomputing zeros would cost more, so zeros are
    // assumed stored in the tree account; here a fixed sibling stands in for filled/zeros.
    let mut cur = h(&[a, b])?;
    let sib = [7u8; 32];
    for _ in 1..20 {
        cur = h(&[&cur, &sib])?;
    }
    // Note commitment Poseidon(kind, asset, sub, amount, ownerBlind) for the minted note.
    let one = { let mut x = [0u8; 32]; x[31] = 1; x };
    let _c = h(&[&one, &one, &[0u8; 32], &one, &cur])?;
    Ok(cur)
}

pub fn process_instruction(_program_id: &Address, _accounts: &[AccountView], data: &[u8]) -> ProgramResult {
    match data.first() {
        Some(0) => verify(&data[1..257], &data[257..257 + 288]),
        Some(1) => insert_pair(&data[1..33], &data[33..65]).map(|_| ()),
        Some(2) => {
            verify(&data[1..257], &data[257..545])?;
            insert_pair(&data[545..577], &data[577..609])?;
            let ext = &data[609..];
            let mut out = [0u8; 32];
            #[cfg(target_os = "solana")]
            unsafe {
                let slices: [&[u8]; 1] = [ext];
                pinocchio::syscalls::sol_sha256(slices.as_ptr() as *const u8, 1, out.as_mut_ptr());
            }
            #[cfg(not(target_os = "solana"))]
            let _ = ext;
            out[0] &= 0x1f;
            if out != data[257 + 8 * 32..257 + 9 * 32] { return Err(ProgramError::Custom(3)); }
            Ok(())
        }
        Some(3) => {
            use groth16_solana::decompression::{decompress_g1, decompress_g2};
            let a = decompress_g1(data[1..33].try_into().unwrap()).map_err(|_| ProgramError::Custom(4))?;
            let b = decompress_g2(data[33..97].try_into().unwrap()).map_err(|_| ProgramError::Custom(4))?;
            let c = decompress_g1(data[97..129].try_into().unwrap()).map_err(|_| ProgramError::Custom(4))?;
            let mut p = [0u8; 256];
            p[..64].copy_from_slice(&a); p[64..192].copy_from_slice(&b); p[192..].copy_from_slice(&c);
            verify(&p, &data[129..129 + 288])
        }
        _ => Err(ProgramError::InvalidInstructionData),
    }
}
