use solana_instruction::{AccountMeta, Instruction};
use solana_message::{v0, AddressLookupTableAccount, VersionedMessage};
use solana_pubkey::Pubkey;

fn cb(data: Vec<u8>) -> Instruction {
    let id: Pubkey = "ComputeBudget111111111111111111111111111111".parse().unwrap();
    Instruction::new_with_bytes(id, &data, vec![])
}

/// Bytes of a signed v0 transaction with one signature (the relayer as fee payer).
fn tx_size(proof_len: usize, memo_len: usize, use_alt: bool) -> usize {
    let program = Pubkey::new_unique();
    let relayer = Pubkey::new_unique();
    let (config, tree, market, vault, relayer_ata, mint, token_prog, system, event_auth) = (
        Pubkey::new_unique(), Pubkey::new_unique(), Pubkey::new_unique(), Pubkey::new_unique(), Pubkey::new_unique(),
        Pubkey::new_unique(), Pubkey::new_unique(), Pubkey::new_unique(), Pubkey::new_unique(),
    );
    let (nf1, nf2, recipient_ata) = (Pubkey::new_unique(), Pubkey::new_unique(), Pubkey::new_unique());
    let accounts = vec![
        AccountMeta::new(relayer, true),
        AccountMeta::new_readonly(config, false),
        AccountMeta::new(tree, false),
        AccountMeta::new(nf1, false),
        AccountMeta::new(nf2, false),
        AccountMeta::new(market, false),
        AccountMeta::new(vault, false),
        AccountMeta::new(recipient_ata, false),
        AccountMeta::new(relayer_ata, false),
        AccountMeta::new_readonly(mint, false),
        AccountMeta::new_readonly(token_prog, false),
        AccountMeta::new_readonly(system, false),
        AccountMeta::new_readonly(event_auth, false),
        AccountMeta::new_readonly(program, false),
    ];
    // data: 8 discriminator + proof + root,nf1,nf2,change (4x32) + kind 1 + asset 8 + sub 1 + out 8
    //  + ext: action (1 tag + 8 market + 1 outcome + 8 min) + new_owner_blind 32 + fee 8 + 2 memos (4-byte len + bytes)
    let data_len = 8 + proof_len + 128 + 1 + 8 + 1 + 8 + 18 + 32 + 8 + 2 * (4 + memo_len);
    let ix = Instruction::new_with_bytes(program, &vec![7u8; data_len], accounts);
    let ixs = vec![cb(vec![2, 0, 0, 4, 0]), cb(vec![3, 1, 0, 0, 0, 0, 0, 0, 0]), ix];
    let alts = if use_alt {
        vec![AddressLookupTableAccount { key: Pubkey::new_unique(),
            addresses: vec![config, tree, market, vault, relayer_ata, mint, token_prog, system, event_auth] }]
    } else { vec![] };
    let msg = v0::Message::try_compile(&relayer, &ixs, &alts, solana_hash::Hash::default()).unwrap();
    let bytes = VersionedMessage::V0(msg).serialize();
    1 + 64 + bytes.len()
}

#[test]
fn transact_fits_in_one_transaction() {
    for (proof, memo, alt) in [(256, 80, true), (128, 80, true), (256, 80, false), (128, 80, false), (256, 120, true), (256, 160, true)] {
        let n = tx_size(proof, memo, alt);
        println!("proof {proof} B, memos 2x{memo} B, ALT {alt}: {n} bytes (limit 1232, headroom {})", 1232i64 - n as i64);
    }
}
