use anchor_lang::prelude::*;
use groth16_solana::groth16::Groth16Verifier;
use solana_poseidon::{hashv, Endianness, Parameters};
mod vk;

declare_id!("2H9cRvBzbNKyAWx7kQ9zjYptjYWCL8zsjR4Z4wkra6D6");

#[program]
pub mod veiled_anchor_spike {
    use super::*;
    pub fn verify(_ctx: Context<Verify>, proof: [u8; 256], inputs: [[u8; 32]; 9]) -> Result<()> {
        let a: &[u8; 64] = proof[..64].try_into().unwrap();
        let b: &[u8; 128] = proof[64..192].try_into().unwrap();
        let c: &[u8; 64] = proof[192..].try_into().unwrap();
        let mut v = Groth16Verifier::<9>::new(a, b, c, &inputs, &vk::VERIFYINGKEY).map_err(|_| error!(SpikeError::Proof))?;
        v.verify().map_err(|_| error!(SpikeError::Proof))?;
        let h = hashv(Parameters::Bn254X5, Endianness::BigEndian, &[&inputs[0], &inputs[1]]).map_err(|_| error!(SpikeError::Hash))?;
        msg!("ok {}", h.to_bytes()[0]);
        Ok(())
    }
}

#[derive(Accounts)]
pub struct Verify<'info> {
    pub payer: Signer<'info>,
}

#[error_code]
pub enum SpikeError { Proof, Hash }
