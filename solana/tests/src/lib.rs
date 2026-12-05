//! Test harness for the `veiled` program.
//!
//! LiteSVM with: the veiled program deployed through the upgradeable loader (upgrade authority = the test admin),
//! the dumped devnet binaries of pm-AMM, SPL Token (p-token) and Metaplex Token Metadata, the Ed25519 precompile,
//! a 6-decimal USDC mint, pm-AMM markets, A's node prover (`circuits/scripts/prove-cli.mjs`), a host mirror of the
//! tree, and a ledger of every note for the accounting invariants (ARCHITECTURE §5.3).
//!
//! Inputs (set by `solana/scripts/test.sh`): `VEILED_SO` (the built program), `VEILED_PROGRAMS_DIR` (third-party
//! `.so` files; default `spikes/pmamm-cpi/programs`).
#![allow(clippy::too_many_arguments)]

use std::io::Write;
use std::path::PathBuf;
use std::process::{Command, Stdio};

pub use anchor_lang::prelude::Pubkey;
pub use anchor_lang::{AccountDeserialize, AnchorDeserialize, AnchorSerialize, Discriminator, InstructionData, ToAccountMetas};
use base64::Engine;
pub use litesvm::LiteSVM;
pub use litesvm::types::{FailedTransactionMetadata, TransactionMetadata};
use num_bigint::BigUint;
use rand::RngCore;
use solana_account::Account;
use solana_address_lookup_table_interface::state::{AddressLookupTable, LookupTableMeta};
pub use solana_clock::Clock;
pub use solana_instruction::{AccountMeta, Instruction};
pub use solana_keypair::Keypair;
use solana_message::{AddressLookupTableAccount, VersionedMessage, v0};
use solana_poseidon::{Endianness, Parameters, hashv};
pub use solana_signer::Signer;
use solana_transaction::Transaction;
use solana_transaction::versioned::VersionedTransaction;
pub use solana_transaction_error::TransactionError;
pub use veiled::constants::*;
pub use veiled::errors::VeiledError;
pub use veiled::events;
pub use veiled::state::{Config, Depositor, MarketRecord, Tree};
pub use veiled::TransactArgs;
pub use veiled::constants::is_venue_action;
pub use veiled_venue as venue;
pub use venue::errors::VenueError;
pub use venue::state::{Market as VenueMarket, VenueConfig};
pub use sha2::{
    digest::Digest as _,
    Sha256,
};

pub const VEILED: Pubkey = veiled::ID;
pub const VENUE: Pubkey = venue::ID;
pub const VENUE_CONFIG: Pubkey = venue::VENUE_ADDRESS;
pub const VENUE_VAULT: Pubkey = venue::VAULT_ADDRESS;
pub const PM_AMM: Pubkey = veiled::pm_amm::ID;
pub const SYSTEM: Pubkey = anchor_lang::system_program::ID;
pub const LOADER_V3: Pubkey = Pubkey::from_str_const("BPFLoaderUpgradeab1e11111111111111111111111");
pub const COMPUTE_BUDGET: Pubkey = Pubkey::from_str_const("ComputeBudget111111111111111111111111111111");
pub const ALT_PROGRAM: Pubkey = Pubkey::from_str_const("AddressLookupTab1e1111111111111111111111111");

pub const USDC: u64 = 1_000_000;
/// Clock at boot. Below the fixtures' `valid_until` (2_000_000_000); fixture tests move the clock into
/// `[valid_until − MAX_VALID_FOR, valid_until)`.
pub const T0: i64 = 1_900_000_000;
pub const MIN_FEE: u64 = 10_000;
/// Default `Config.max_fee` (A's fixtures use fees up to 200,000).
pub const MAX_FEE: u64 = 500_000;
pub const MIN_DEPOSIT: u64 = USDC;
pub const MAX_BUY_BPS: u16 = 1_000;
pub const MAX_DEPOSIT: u64 = 10_000 * USDC;
pub const WALLET_CAP: u64 = 25_000 * USDC;
pub const TVL_CAP: u64 = 1_000_000 * USDC;
pub const ATTEST_TTL: i64 = 3_600;
pub const CU_LIMIT: u32 = 1_400_000;
/// Size of A's encrypted memo (iv 12 + ciphertext 51 + tag 16).
pub const MEMO_BYTES: usize = 79;
pub const PACKET: usize = 1232;

// ------------------------------------------------------------------ paths

pub fn repo_root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..").canonicalize().unwrap()
}

fn programs_dir() -> PathBuf {
    std::env::var_os("VEILED_PROGRAMS_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| repo_root().join("spikes/pmamm-cpi/programs"))
}

fn veiled_so() -> PathBuf {
    std::env::var_os("VEILED_SO").map(PathBuf::from).unwrap_or_else(|| repo_root().join("solana/target/deploy/veiled.so"))
}

fn venue_so() -> PathBuf {
    std::env::var_os("VENUE_SO")
        .map(PathBuf::from)
        .unwrap_or_else(|| repo_root().join("solana/target/deploy/veiled_venue.so"))
}

fn read(p: PathBuf) -> Vec<u8> {
    std::fs::read(&p).unwrap_or_else(|e| panic!("{}: {e} (run solana/scripts/build.sh and solana/scripts/fetch-programs.sh)", p.display()))
}

// ------------------------------------------------------------------ field / Poseidon / note scheme (host mirror)

pub fn fe(x: u64) -> [u8; 32] {
    veiled::crypto::fe(x)
}

pub fn poseidon(xs: &[&[u8; 32]]) -> [u8; 32] {
    let v: Vec<&[u8]> = xs.iter().map(|x| x.as_slice()).collect();
    hashv(Parameters::Bn254X5, Endianness::BigEndian, &v).unwrap().to_bytes()
}

/// A random field element (248 bits, so always < r).
pub fn random_field() -> [u8; 32] {
    let mut b = [0u8; 32];
    rand::thread_rng().fill_bytes(&mut b[1..]);
    b
}

pub fn random_bytes(n: usize) -> Vec<u8> {
    let mut b = vec![0u8; n];
    rand::thread_rng().fill_bytes(&mut b);
    b
}

pub fn dec(b: &[u8; 32]) -> String {
    BigUint::from_bytes_be(b).to_str_radix(10)
}

pub fn from_dec(s: &str) -> [u8; 32] {
    let n = BigUint::parse_bytes(s.as_bytes(), 10).expect("decimal");
    let b = n.to_bytes_be();
    let mut o = [0u8; 32];
    o[32 - b.len()..].copy_from_slice(&b);
    o
}

pub fn h32(s: &str) -> [u8; 32] {
    hex::decode(s).expect("hex").try_into().expect("32 bytes")
}

pub fn origin_of(key: &Pubkey) -> [u8; 32] {
    veiled::crypto::origin(key).unwrap()
}

pub fn commitment(kind: u64, asset: u64, sub: u64, amount: u64, owner_blind: &[u8; 32]) -> [u8; 32] {
    poseidon(&[&fe(kind), &fe(asset), &fe(sub), &fe(amount), owner_blind])
}

/// Root of the append-only depth-20 tree over `leaves` (zeros[0] = 0).
pub fn tree_root(leaves: &[[u8; 32]]) -> [u8; 32] {
    let mut zeros = vec![[0u8; 32]];
    for i in 0..DEPTH {
        let z = zeros[i];
        zeros.push(poseidon(&[&z, &z]));
    }
    if leaves.is_empty() {
        return zeros[DEPTH];
    }
    let mut layer = leaves.to_vec();
    for z in zeros.iter().take(DEPTH) {
        layer = layer.chunks(2).map(|c| poseidon(&[&c[0], c.get(1).unwrap_or(z)])).collect();
    }
    layer[0]
}

/// A note-scheme wallet: a Solana keypair (the origin) plus a spending key.
pub struct Wallet {
    pub kp: Keypair,
    pub sk: [u8; 32],
    pub pk: [u8; 32],
}

impl Wallet {
    pub fn random() -> Self {
        Self::from_parts(Keypair::new(), random_field())
    }

    pub fn from_parts(kp: Keypair, sk: [u8; 32]) -> Self {
        let pk = poseidon(&[&sk]);
        Wallet { kp, sk, pk }
    }

    pub fn key(&self) -> Pubkey {
        self.kp.pubkey()
    }

    pub fn origin(&self) -> [u8; 32] {
        origin_of(&self.key())
    }

    pub fn inner(&self, blinding: &[u8; 32]) -> [u8; 32] {
        poseidon(&[&self.pk, blinding])
    }

    pub fn owner_blind(&self, blinding: &[u8; 32]) -> [u8; 32] {
        poseidon(&[&self.inner(blinding), &self.origin()])
    }
}

/// A note in the ledger (every note ever inserted, spent or not).
#[derive(Clone, Debug)]
pub struct Note {
    pub wallet: usize,
    pub kind: u64,
    pub asset: u64,
    pub sub: u64,
    pub amount: u64,
    pub blinding: [u8; 32],
    /// Tree id and leaf index.
    pub tree: u32,
    pub index: u64,
    pub commitment: [u8; 32],
    pub spent: bool,
}

// ------------------------------------------------------------------ token account packing

pub fn mint_data(authority: &Pubkey, supply: u64, decimals: u8) -> Vec<u8> {
    let mut d = vec![0u8; 82];
    d[0] = 1;
    d[4..36].copy_from_slice(authority.as_ref());
    d[36..44].copy_from_slice(&supply.to_le_bytes());
    d[44] = decimals;
    d[45] = 1;
    d
}

pub fn token_data(mint: &Pubkey, owner: &Pubkey, amount: u64) -> Vec<u8> {
    let mut d = vec![0u8; 165];
    d[..32].copy_from_slice(mint.as_ref());
    d[32..64].copy_from_slice(owner.as_ref());
    d[64..72].copy_from_slice(&amount.to_le_bytes());
    d[108] = 1;
    d
}

pub fn ata(wallet: &Pubkey, mint: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(&[wallet.as_ref(), TOKEN_PROGRAM_ID.as_ref(), mint.as_ref()], &ATA_PROGRAM_ID).0
}

// ------------------------------------------------------------------ PDAs

pub fn pda(seeds: &[&[u8]], program: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(seeds, program).0
}
pub fn record_pda(market: &Pubkey) -> Pubkey {
    pda(&[MARKET_RECORD_SEED, market.as_ref()], &VEILED)
}
pub fn position_pda(market: &Pubkey, side: u8) -> Pubkey {
    pda(&[POSITION_SEED, market.as_ref(), &[side]], &VEILED)
}
pub fn nullifier_pda(nf: &[u8; 32]) -> Pubkey {
    pda(&[NULLIFIER_SEED, nf], &VEILED)
}
pub fn tree_pda(id: u32) -> Pubkey {
    pda(&[TREE_SEED, &id.to_le_bytes()], &VEILED)
}
pub fn depositor_pda(wallet: &Pubkey) -> Pubkey {
    pda(&[DEPOSITOR_SEED, wallet.as_ref()], &VEILED)
}
pub fn pmamm_market(id: u64) -> Pubkey {
    pda(&[b"market", &id.to_le_bytes()], &PM_AMM)
}

/// A pm-AMM market and the pool accounts around it.
#[derive(Clone, Debug)]
pub struct Market {
    pub id: u64,
    pub key: Pubkey,
    pub yes_mint: Pubkey,
    pub no_mint: Pubkey,
    pub vault: Pubkey,
    pub record: Pubkey,
    pub pool_yes: Pubkey,
    pub pool_no: Pubkey,
    /// Index into `Env::creators` (external markets) or `None` (curated: authority = Authority PDA).
    pub creator: Option<usize>,
    pub creator_usdc: Pubkey,
    pub end_ts: i64,
}

impl Market {
    pub fn new(id: u64, creator: Option<usize>, creator_usdc: Pubkey, end_ts: i64) -> Self {
        let key = pmamm_market(id);
        Market {
            id,
            key,
            yes_mint: pda(&[b"yes_mint", key.as_ref()], &PM_AMM),
            no_mint: pda(&[b"no_mint", key.as_ref()], &PM_AMM),
            vault: pda(&[b"vault", key.as_ref()], &PM_AMM),
            record: record_pda(&key),
            pool_yes: position_pda(&key, YES),
            pool_no: position_pda(&key, NO),
            creator,
            creator_usdc,
            end_ts,
        }
    }
    pub fn metadata(mint: &Pubkey) -> Pubkey {
        pda(&[b"metadata", METADATA_PROGRAM_ID.as_ref(), mint.as_ref()], &METADATA_PROGRAM_ID)
    }
    pub fn lp(&self, owner: &Pubkey) -> Pubkey {
        pda(&[b"lp", self.key.as_ref(), owner.as_ref()], &PM_AMM)
    }
    pub fn pool_side(&self, side: u8) -> Pubkey {
        if side == YES { self.pool_yes } else { self.pool_no }
    }
}

// ------------------------------------------------------------------ results

#[derive(Debug)]
pub struct Sent {
    pub meta: TransactionMetadata,
    /// Compute units of each top-level veiled invocation (from the runtime's "consumed" log lines; includes its CPIs,
    /// event self-CPIs among them).
    pub cu: Vec<u64>,
    pub size: usize,
    /// Account keys of the message as the runtime indexes them (v0: static, loaded writable, loaded readonly).
    pub keys: Vec<Pubkey>,
}

#[derive(Debug)]
pub struct Failed {
    pub err: TransactionError,
    pub logs: Vec<String>,
}

impl Failed {
    /// The custom error code of the failing instruction, if any.
    pub fn code(&self) -> Option<u32> {
        match &self.err {
            TransactionError::InstructionError(_, solana_instruction::error::InstructionError::Custom(c)) => Some(*c),
            _ => None,
        }
    }
    pub fn has_log(&self, needle: &str) -> bool {
        self.logs.iter().any(|l| l.contains(needle))
    }
}

pub type Res = Result<Sent, Failed>;

pub fn code_of(e: VeiledError) -> u32 {
    anchor_lang::error::ERROR_CODE_OFFSET + e as u32
}

/// The same for the venue program's errors.
pub fn venue_code_of(e: VenueError) -> u32 {
    anchor_lang::error::ERROR_CODE_OFFSET + e as u32
}

#[track_caller]
pub fn ok(r: Res) -> Sent {
    match r {
        Ok(s) => s,
        Err(f) => panic!("transaction failed: {:?}\n{}", f.err, f.logs.join("\n")),
    }
}

/// Asserts a veiled custom error.
#[track_caller]
pub fn assert_veiled_err(r: Res, e: VeiledError) -> Failed {
    match r {
        Ok(s) => panic!("expected {e:?}, transaction succeeded\n{}", s.meta.logs.join("\n")),
        Err(f) => {
            assert_eq!(f.code(), Some(code_of(e)), "expected {e:?}, got {:?}\n{}", f.err, f.logs.join("\n"));
            f
        }
    }
}

/// Asserts an Anchor framework error (e.g. 2006 ConstraintSeeds) or any custom code.
#[track_caller]
pub fn assert_code(r: Res, code: u32) {
    match r {
        Ok(s) => panic!("expected error {code}, transaction succeeded\n{}", s.meta.logs.join("\n")),
        Err(f) => assert_eq!(f.code(), Some(code), "expected {code}, got {:?}\n{}", f.err, f.logs.join("\n")),
    }
}

#[track_caller]
pub fn assert_failed(r: Res) -> Failed {
    match r {
        Ok(s) => panic!("expected failure, transaction succeeded\n{}", s.meta.logs.join("\n")),
        Err(f) => f,
    }
}

/// The veiled program's event authority PDA (`["__event_authority"]`), signer of every `emit_cpi!` self-CPI.
pub const EVENT_AUTHORITY: Pubkey = veiled::EVENT_AUTHORITY_AND_BUMP.0;

/// Events of type `E` emitted with `emit_cpi!`: inner instructions invoked by the veiled program on itself whose data
/// is EVENT_IX_TAG || discriminator || borsh, and whose only account is the signing event authority.
pub fn cpi_events<E: AnchorDeserialize + Discriminator>(sent: &Sent) -> Vec<E> {
    let tag = anchor_lang::event::EVENT_IX_TAG_LE;
    let mut out = vec![];
    for list in &sent.meta.inner_instructions {
        for ii in list {
            let ix = &ii.instruction;
            if sent.keys.get(ix.program_id_index as usize) != Some(&VEILED) || ii.stack_height < 2 {
                continue;
            }
            let d = &ix.data;
            if d.len() < 16 || &d[..8] != tag || !d[8..].starts_with(E::DISCRIMINATOR) {
                continue;
            }
            assert_eq!(ix.accounts.len(), 1, "event CPI carries only the event authority");
            assert_eq!(sent.keys.get(ix.accounts[0] as usize), Some(&EVENT_AUTHORITY));
            out.push(E::deserialize(&mut &d[8 + E::DISCRIMINATOR.len()..]).expect("event"));
        }
    }
    out
}

/// Compute units consumed inside each event self-CPI (veiled invoked by veiled at depth 2), excluding the caller's
/// invoke overhead.
pub fn event_cpi_cu(sent: &Sent) -> Vec<u64> {
    let mut depth = 0usize;
    let mut out = vec![];
    for l in &sent.meta.logs {
        if l.starts_with("Program ") && l.contains(" invoke [") {
            depth += 1;
        } else if l.starts_with("Program ") && (l.ends_with(" success") || l.contains(" failed")) {
            depth = depth.saturating_sub(1);
        } else if depth == 2 {
            if let Some(n) = l.strip_prefix(&format!("Program {VEILED} consumed ")).and_then(|r| r.split(' ').next()).and_then(|n| n.parse().ok()) {
                out.push(n);
            }
        }
    }
    out
}

/// Events of type `E` printed as log lines (`emit!`: only MarketRegistered and ConfigChanged).
pub fn decode_events<E: AnchorDeserialize + Discriminator>(logs: &[String]) -> Vec<E> {
    logs.iter()
        .filter_map(|l| l.strip_prefix("Program data: "))
        .filter_map(|b| base64::engine::general_purpose::STANDARD.decode(b).ok())
        .filter(|d| d.starts_with(E::DISCRIMINATOR))
        .map(|d| E::deserialize(&mut &d[E::DISCRIMINATOR.len()..]).expect("event"))
        .collect()
}

pub fn compute_limit_ix(units: u32) -> Instruction {
    let mut data = vec![2u8];
    data.extend_from_slice(&units.to_le_bytes());
    Instruction { program_id: COMPUTE_BUDGET, accounts: vec![], data }
}

/// Screening attestation message (ARCHITECTURE §7 A1, §12 I-01): domain || program id || subject || expiry || cluster.
pub fn screen_message(subject: &Pubkey, expires_at: i64, cluster: u8) -> Vec<u8> {
    let mut m = SCREEN_DOMAIN.to_vec();
    m.extend_from_slice(VEILED.as_ref());
    m.extend_from_slice(subject.as_ref());
    m.extend_from_slice(&expires_at.to_le_bytes());
    m.push(cluster);
    m
}

/// Ed25519 program instruction with one signature, every offset inside this instruction.
pub fn ed25519_ix(pubkey: &Pubkey, signature: &[u8; 64], message: &[u8]) -> Instruction {
    let (pk_off, sig_off, msg_off) = (16u16, 48u16, 112u16);
    let mut d = vec![1u8, 0];
    for v in [sig_off, u16::MAX, pk_off, u16::MAX, msg_off, message.len() as u16, u16::MAX] {
        d.extend_from_slice(&v.to_le_bytes());
    }
    d.extend_from_slice(pubkey.as_ref());
    d.extend_from_slice(signature);
    d.extend_from_slice(message);
    Instruction { program_id: ED25519_PROGRAM_ID, accounts: vec![], data: d }
}

// ------------------------------------------------------------------ prover

/// Extension data the prover hashes (ARCHITECTURE §6).
#[derive(Clone, Debug)]
pub struct ExtReq {
    pub cluster: u8,
    pub action: u8,
    pub side: u8,
    pub market: Option<Pubkey>,
    pub min_output: u64,
    pub fee: u64,
    pub fee_recipient: Pubkey,
    pub recipient: Option<Pubkey>,
    pub valid_until: i64,
    pub new_memo: Vec<u8>,
    pub change_memo: Vec<u8>,
}

#[derive(Clone, Debug)]
pub struct Proved {
    /// Compressed (128 B) proof.
    pub proof: [u8; 128],
    /// The same proof uncompressed (snarkjs → 256 B), for encoding tests.
    pub proof256: [u8; 256],
    pub public_inputs: [[u8; 32]; 12],
    pub root: [u8; 32],
    pub nf1: [u8; 32],
    pub nf2: [u8; 32],
    pub change: [u8; 32],
    pub change_amount: u64,
    pub mint_owner_blind: [u8; 32],
    pub origin_out: [u8; 32],
    pub ext_hash: [u8; 32],
}

/// One spent input for the prover: a real note (with index) or a dummy (amount 0, no index).
#[derive(Clone, Debug)]
pub struct Input {
    pub amount: u64,
    pub blinding: [u8; 32],
    pub index: Option<u64>,
}

impl Input {
    pub fn dummy() -> Self {
        Input { amount: 0, blinding: random_field(), index: None }
    }
}

/// Runs `circuits/scripts/prove-cli.mjs` (snarkjs over A's spend_v2 wasm + zkey).
pub fn prove(
    w: &Wallet,
    leaves: &[[u8; 32]],
    class: (u64, u64, u64),
    inputs: &[Input; 2],
    out_amount: u64,
    change_blinding: &[u8; 32],
    mint_blinding: &[u8; 32],
    reveal_origin: bool,
    ext: &ExtReq,
) -> Proved {
    let b58 = |k: &Option<Pubkey>| k.map(|k| serde_json::Value::String(k.to_string())).unwrap_or(serde_json::Value::Null);
    let req = serde_json::json!({
        "sk": dec(&w.sk),
        "wallet": w.key().to_string(),
        "leaves": leaves.iter().map(dec).collect::<Vec<_>>(),
        "kind": class.0, "asset": class.1.to_string(), "sub": class.2,
        "notes": inputs.iter().map(|n| serde_json::json!({
            "amount": n.amount.to_string(), "blinding": dec(&n.blinding), "index": n.index,
        })).collect::<Vec<_>>(),
        "out_amount": out_amount.to_string(),
        "change_blinding": dec(change_blinding),
        "mint_blinding": dec(mint_blinding),
        "reveal_origin": u8::from(reveal_origin),
        "ext": {
            "program_id": VEILED.to_string(), "cluster": ext.cluster, "action": ext.action, "side": ext.side,
            "market": b58(&ext.market), "min_output": ext.min_output.to_string(), "fee": ext.fee.to_string(),
            "fee_recipient": ext.fee_recipient.to_string(), "recipient": b58(&ext.recipient),
            "valid_until": ext.valid_until.to_string(),
            "new_memo": hex::encode(&ext.new_memo), "change_memo": hex::encode(&ext.change_memo),
        },
    });
    let mut child = Command::new("node")
        .arg(repo_root().join("circuits/scripts/prove-cli.mjs"))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("node (>= 22) on PATH");
    child.stdin.take().unwrap().write_all(req.to_string().as_bytes()).unwrap();
    let out = child.wait_with_output().unwrap();
    assert!(out.status.success(), "prover failed: {}", String::from_utf8_lossy(&out.stderr));
    let v: serde_json::Value = serde_json::from_slice(&out.stdout).expect("prover JSON");
    let hx = |k: &str| h32(v[k].as_str().unwrap_or_else(|| panic!("prover result lacks {k}")));
    let proof: [u8; 128] = hex::decode(v["proof"].as_str().unwrap()).unwrap().try_into().unwrap();
    let proof256: [u8; 256] = hex::decode(v["proof256"].as_str().unwrap()).unwrap().try_into().unwrap();
    let pi: Vec<[u8; 32]> = v["public_inputs"].as_array().unwrap().iter().map(|x| h32(x.as_str().unwrap())).collect();
    Proved {
        proof,
        proof256,
        public_inputs: pi.try_into().unwrap(),
        root: hx("root"),
        nf1: hx("nullifier1"),
        nf2: hx("nullifier2"),
        change: hx("change_commitment"),
        change_amount: v["change_amount"].as_str().unwrap().parse().unwrap(),
        mint_owner_blind: hx("mint_owner_blind"),
        origin_out: hx("origin_out"),
        ext_hash: hx("ext_data_hash"),
    }
}

// ------------------------------------------------------------------ environment

pub struct Env {
    pub svm: LiteSVM,
    pub admin: Keypair,
    pub guardian: Keypair,
    pub screener: Keypair,
    pub relayer: Keypair,
    pub usdc_authority: Keypair,
    pub usdc: Pubkey,
    pub dao_usdc: Pubkey,
    pub relayer_usdc: Pubkey,
    pub wallets: Vec<Wallet>,
    pub creators: Vec<Keypair>,
    /// Host mirror of every leaf, per tree id.
    pub trees: Vec<Vec<[u8; 32]>>,
    pub notes: Vec<Note>,
    pub markets: Vec<Market>,
    /// Cluster tag used for attestations (Config.cluster).
    pub cluster: u8,
}

pub struct Spend {
    pub wallet: usize,
    /// Ledger indices of the one or two notes spent.
    pub notes: Vec<usize>,
    pub action: u8,
    pub side: u8,
    /// Index into `Env::markets` (BUY / SELL / REDEEM).
    pub market: Option<usize>,
    pub out_amount: u64,
    pub fee: u64,
    pub min_output: u64,
    /// Default: now + 600.
    pub valid_until: Option<i64>,
    /// WITHDRAW recipient (default: the wallet itself); PARLAY_BUY: the outcomes, byte i = leg i.
    pub recipient: Option<Pubkey>,
    /// MKT_CREATE: the metadata hash of the market being created (its id is derived from it).
    pub create_hash: Option<[u8; 32]>,
}

impl Spend {
    pub fn new(wallet: usize, notes: Vec<usize>, action: u8, side: u8, market: Option<usize>, out_amount: u64) -> Self {
        Spend {
            wallet,
            notes,
            action,
            side,
            market,
            out_amount,
            fee: MIN_FEE,
            min_output: 0,
            valid_until: None,
            recipient: None,
            create_hash: None,
        }
    }
}

/// A proved, not yet submitted `transact`.
#[derive(Clone)]
pub struct Prepared {
    pub nf1: [u8; 32],
    pub nf2: [u8; 32],
    pub args: TransactArgs,
    pub proved: Proved,
    pub wallet: usize,
    pub market: Option<usize>,
    pub spent: Vec<usize>,
    pub class: (u64, u64, u64),
    pub change_blinding: [u8; 32],
    pub mint_blinding: [u8; 32],
    pub fee_recipient: Pubkey,
    // ---- venue actions ----
    pub venue_market: Option<Pubkey>,
    pub venue_program: Option<Pubkey>,
    pub venue_config: Option<Pubkey>,
    pub venue_vault: Option<Pubkey>,
    /// The minted note's class (default: derived from the action as the program does).
    pub out_class: Option<(u64, u64, u64)>,
    /// Negative tests: pass Treasury USDC as the venue's `caller_usdc`.
    pub caller_usdc_is_treasury: bool,
    /// Accounts after `transact`'s own (parlays: `[ParlayGlobals, leg markets …]`).
    pub remaining: Vec<AccountMeta>,
}

impl Env {
    /// LiteSVM with every program loaded and USDC + DAO + relayer accounts; the pool is not initialized.
    pub fn boot() -> Env {
        let mut svm = LiteSVM::new().with_log_bytes_limit(None).with_transaction_history(0);
        let dir = programs_dir();
        svm.add_program(PM_AMM, &read(dir.join("pm_amm.so"))).unwrap();
        svm.add_program(TOKEN_PROGRAM_ID, &read(dir.join("spl_token.so"))).unwrap();
        svm.add_program(METADATA_PROGRAM_ID, &read(dir.join("mpl_token_metadata.so"))).unwrap();
        let admin = Keypair::new();
        let elf = read(veiled_so());
        svm.add_program(VEILED, &elf).unwrap();
        // Upgrade authority = admin (the program data account add_program wrote has none).
        let programdata = pda(&[VEILED.as_ref()], &LOADER_V3);
        let mut pd = vec![3u8, 0, 0, 0];
        pd.extend_from_slice(&0u64.to_le_bytes());
        pd.push(1);
        pd.extend_from_slice(admin.pubkey().as_ref());
        pd.extend_from_slice(&elf);
        let lamports = svm.minimum_balance_for_rent_exemption(pd.len());
        svm.set_account(programdata, Account { lamports, data: pd, owner: LOADER_V3, executable: false, rent_epoch: 0 }).unwrap();
        // The venue program, also upgradeable with `admin` as its upgrade authority (its `initialize` checks it).
        let velf = read(venue_so());
        svm.add_program(VENUE, &velf).unwrap();
        let vprogramdata = pda(&[VENUE.as_ref()], &LOADER_V3);
        let mut vpd = vec![3u8, 0, 0, 0];
        vpd.extend_from_slice(&0u64.to_le_bytes());
        vpd.push(1);
        vpd.extend_from_slice(admin.pubkey().as_ref());
        vpd.extend_from_slice(&velf);
        let lamports = svm.minimum_balance_for_rent_exemption(vpd.len());
        svm.set_account(vprogramdata, Account { lamports, data: vpd, owner: LOADER_V3, executable: false, rent_epoch: 0 }).unwrap();

        let mut env = Env {
            svm,
            admin,
            guardian: Keypair::new(),
            screener: Keypair::new(),
            relayer: Keypair::new(),
            usdc_authority: Keypair::new(),
            usdc: Pubkey::new_unique(),
            dao_usdc: Pubkey::new_unique(),
            relayer_usdc: Pubkey::new_unique(),
            wallets: vec![],
            creators: vec![],
            trees: vec![],
            notes: vec![],
            markets: vec![],
            cluster: CLUSTER_LOCALNET,
        };
        env.set_time(T0);
        for k in [env.admin.pubkey(), env.guardian.pubkey(), env.relayer.pubkey(), env.usdc_authority.pubkey()] {
            env.svm.airdrop(&k, 1_000_000_000_000).unwrap();
        }
        let usdc = env.usdc;
        env.put(usdc, mint_data(&env.usdc_authority.pubkey(), 0, 6), TOKEN_PROGRAM_ID);
        env.token_account_at(env.dao_usdc, &PMAMM_DAO, 0);
        env.token_account_at(env.relayer_usdc, &env.relayer.pubkey(), 0);
        env
    }

    /// `boot` + `initialize` (localnet, default caps) + tree 0.
    pub fn new() -> Env {
        let mut env = Env::boot();
        let p = env.default_params();
        ok(env.initialize(p));
        ok(env.advance_tree(0));
        env
    }

    pub fn default_params(&self) -> veiled::InitializeParams {
        veiled::InitializeParams {
            cluster: CLUSTER_LOCALNET,
            guardian: self.guardian.pubkey(),
            screening_signer: self.screener.pubkey(),
            min_fee: MIN_FEE,
            max_fee: MAX_FEE,
            min_deposit: MIN_DEPOSIT,
            max_deposit: MAX_DEPOSIT,
            wallet_cap_24h: WALLET_CAP,
            tvl_cap: TVL_CAP,
            max_buy_bps: MAX_BUY_BPS,
            attestation_max_ttl: ATTEST_TTL,
        }
    }

    /// Test-only: rewrites `Config.cluster` (the verifying key only allows localnet `initialize`), e.g. to exercise
    /// the devnet / mainnet timelocks. Attestations follow.
    pub fn force_cluster(&mut self, cluster: u8) {
        let mut a = self.svm.get_account(&CONFIG_ADDRESS).expect("config");
        a.data[9] = cluster; // discriminator (8) + version (1)
        self.svm.set_account(CONFIG_ADDRESS, a).unwrap();
        assert_eq!(self.config().cluster, cluster);
        self.cluster = cluster;
    }

    // ---------------------------------------------------------------- raw state

    pub fn put(&mut self, key: Pubkey, data: Vec<u8>, owner: Pubkey) {
        let lamports = self.svm.minimum_balance_for_rent_exemption(data.len());
        self.svm.set_account(key, Account { lamports, data, owner, executable: false, rent_epoch: 0 }).unwrap();
    }

    /// Creates a USDC token account at `key` and mints `amount` into it (mint supply kept consistent).
    pub fn token_account_at(&mut self, key: Pubkey, owner: &Pubkey, amount: u64) {
        let mint = self.usdc;
        self.token_account_of(key, &mint, owner, amount);
    }

    pub fn token_account_of(&mut self, key: Pubkey, mint: &Pubkey, owner: &Pubkey, amount: u64) {
        self.put(key, token_data(mint, owner, amount), TOKEN_PROGRAM_ID);
        self.add_supply(mint, amount);
    }

    fn add_supply(&mut self, mint: &Pubkey, amount: u64) {
        let mut m = self.svm.get_account(mint).expect("mint");
        let s = u64::from_le_bytes(m.data[36..44].try_into().unwrap()) + amount;
        m.data[36..44].copy_from_slice(&s.to_le_bytes());
        self.svm.set_account(*mint, m).unwrap();
    }

    /// Adds `amount` USDC to an existing token account.
    pub fn mint_usdc(&mut self, key: &Pubkey, amount: u64) {
        let mut a = self.svm.get_account(key).expect("token account");
        let v = u64::from_le_bytes(a.data[64..72].try_into().unwrap()) + amount;
        a.data[64..72].copy_from_slice(&v.to_le_bytes());
        self.svm.set_account(*key, a).unwrap();
        let usdc = self.usdc;
        self.add_supply(&usdc, amount);
    }

    pub fn exists(&self, key: &Pubkey) -> bool {
        self.svm.get_account(key).is_some_and(|a| a.lamports > 0)
    }

    pub fn lamports(&self, key: &Pubkey) -> u64 {
        self.svm.get_account(key).map(|a| a.lamports).unwrap_or(0)
    }

    pub fn balance(&self, key: &Pubkey) -> u64 {
        match self.svm.get_account(key) {
            Some(a) if a.owner == TOKEN_PROGRAM_ID && a.data.len() == 165 => u64::from_le_bytes(a.data[64..72].try_into().unwrap()),
            _ => 0,
        }
    }

    pub fn now(&self) -> i64 {
        self.svm.get_sysvar::<Clock>().unix_timestamp
    }

    pub fn set_time(&mut self, unix: i64) {
        let mut c = self.svm.get_sysvar::<Clock>();
        c.unix_timestamp = unix;
        self.svm.set_sysvar(&c);
    }

    pub fn warp_slots(&mut self, n: u64) {
        let c = self.svm.get_sysvar::<Clock>();
        self.svm.warp_to_slot(c.slot + n);
        let mut c2 = self.svm.get_sysvar::<Clock>();
        c2.unix_timestamp = c.unix_timestamp;
        self.svm.set_sysvar(&c2);
    }

    pub fn config(&self) -> Config {
        let a = self.svm.get_account(&CONFIG_ADDRESS).expect("config");
        Config::try_deserialize(&mut a.data.as_slice()).unwrap()
    }

    pub fn record(&self, m: &Market) -> MarketRecord {
        let a = self.svm.get_account(&m.record).expect("record");
        MarketRecord::try_deserialize(&mut a.data.as_slice()).unwrap()
    }

    pub fn active_tree(&self) -> u32 {
        self.config().active_tree
    }

    /// Tree `id` (boxed: 66 KB).
    pub fn tree_of(&self, id: u32) -> Box<Tree> {
        let a = self.svm.get_account(&tree_pda(id)).expect("tree");
        assert_eq!(a.data.len(), TREE_ACCOUNT_SIZE);
        assert_eq!(&a.data[..8], Tree::DISCRIMINATOR);
        Box::new(*bytemuck::from_bytes::<Tree>(&a.data[8..TREE_ACCOUNT_SIZE]))
    }

    /// The active tree.
    pub fn tree(&self) -> Box<Tree> {
        self.tree_of(self.active_tree())
    }

    pub fn root_of(&self, id: u32) -> [u8; 32] {
        let t = self.tree_of(id);
        t.roots[t.root_index as usize]
    }

    /// Newest root of the active tree.
    pub fn onchain_root(&self) -> [u8; 32] {
        self.root_of(self.active_tree())
    }

    /// Overwrites tree `t.id` (fixture and rollover tests start from a given state).
    pub fn write_tree(&mut self, t: &Tree) {
        let key = tree_pda(t.id);
        let mut a = self.svm.get_account(&key).expect("tree");
        a.data[8..TREE_ACCOUNT_SIZE].copy_from_slice(bytemuck::bytes_of(t));
        self.svm.set_account(key, a).unwrap();
    }

    /// Host leaves of the active tree.
    pub fn leaves(&self) -> &Vec<[u8; 32]> {
        &self.trees[self.active_tree() as usize]
    }

    // ---------------------------------------------------------------- trees

    /// One `advance_tree(id)` instruction.
    pub fn advance_tree_ix(&self, payer: &Pubkey, id: u32) -> Instruction {
        Instruction {
            program_id: VEILED,
            accounts: veiled::accounts::AdvanceTree {
                payer: *payer,
                config: CONFIG_ADDRESS,
                tree: tree_pda(id.saturating_sub(1)),
                next_tree: tree_pda(id),
                system_program: SYSTEM,
            }
            .to_account_metas(None),
            data: veiled::instruction::AdvanceTree { id }.data(),
        }
    }

    /// Steps left to finish tree `id` (7 for a fresh one).
    pub fn advance_steps(&self, id: u32) -> usize {
        let len = self.svm.get_account(&tree_pda(id)).filter(|a| a.owner == VEILED).map(|a| a.data.len()).unwrap_or(0);
        (TREE_ACCOUNT_SIZE - len).div_ceil(TREE_GROWTH_STEP)
    }

    /// Creates tree `id` in one transaction (relayer pays) and, on success, starts its host mirror.
    pub fn advance_tree(&mut self, id: u32) -> Res {
        let r = self.relayer.insecure_clone();
        let ixs: Vec<Instruction> = (0..self.advance_steps(id)).map(|_| self.advance_tree_ix(&r.pubkey(), id)).collect();
        let sent = self.send(&ixs, &[&r])?;
        while self.trees.len() <= id as usize {
            self.trees.push(vec![]);
        }
        assert_eq!(self.active_tree(), id);
        Ok(sent)
    }

    /// Test-only rollover to tree `active + 1`: pretends the active tree has exactly ROLLOVER_MARGIN free leaves (roots
    /// and frontier unchanged), advances, then restores the real `next_index`. A closed tree never receives another
    /// leaf, so its host mirror stays exact and its notes stay provable.
    pub fn roll_over(&mut self) -> Sent {
        let id = self.active_tree();
        let mut t = self.tree_of(id);
        let real = t.next_index;
        t.next_index = TREE_CAPACITY - ROLLOVER_MARGIN;
        self.write_tree(&t);
        let sent = self.advance_tree(id + 1);
        let mut t = self.tree_of(id);
        t.next_index = real;
        self.write_tree(&t);
        ok(sent)
    }

    // ---------------------------------------------------------------- sending

    fn finish(&mut self, r: litesvm::types::TransactionResult, size: usize, keys: Vec<Pubkey>) -> Res {
        self.svm.expire_blockhash();
        match r {
            Ok(meta) => {
                // Only top-level veiled invocations: inner "consumed" lines (event self-CPIs) are part of the outer one.
                let mut depth = 0usize;
                let mut cu = vec![];
                for l in &meta.logs {
                    if l.starts_with("Program ") && l.contains(" invoke [") {
                        depth += 1;
                    } else if l.starts_with("Program ") && (l.ends_with(" success") || l.contains(" failed")) {
                        depth = depth.saturating_sub(1);
                    } else if depth == 1 {
                        if let Some(n) = l
                            .strip_prefix(&format!("Program {VEILED} consumed "))
                            .and_then(|r| r.split(' ').next())
                            .and_then(|n| n.parse().ok())
                        {
                            cu.push(n);
                        }
                    }
                }
                Ok(Sent { meta, cu, size, keys })
            }
            Err(f) => Err(Failed { err: f.err, logs: f.meta.logs }),
        }
    }

    /// Legacy transaction: [compute limit, ixs...], payer = first signer.
    pub fn send(&mut self, ixs: &[Instruction], signers: &[&Keypair]) -> Res {
        let mut all = vec![compute_limit_ix(CU_LIMIT)];
        all.extend_from_slice(ixs);
        let tx = Transaction::new_signed_with_payer(&all, Some(&signers[0].pubkey()), signers, self.svm.latest_blockhash());
        let size = 1 + 64 * tx.signatures.len() + tx.message_data().len();
        let keys = tx.message.account_keys.clone();
        let r = self.svm.send_transaction(tx);
        self.finish(r, size, keys)
    }

    /// v0 transaction with address lookup tables; returns the serialized size in `Sent::size`.
    pub fn send_v0(&mut self, ixs: &[Instruction], signers: &[&Keypair], alts: &[AddressLookupTableAccount]) -> Res {
        let tx = self.build_v0(ixs, signers, alts);
        let size = v0_size(&tx);
        // Resolved account keys: static, then loaded writable, then loaded readonly (runtime order).
        let mut keys = tx.message.static_account_keys().to_vec();
        if let VersionedMessage::V0(m) = &tx.message {
            let table = |k: &Pubkey| alts.iter().find(|a| a.key == *k).expect("lookup table");
            for l in &m.address_table_lookups {
                keys.extend(l.writable_indexes.iter().map(|&i| table(&l.account_key).addresses[i as usize]));
            }
            for l in &m.address_table_lookups {
                keys.extend(l.readonly_indexes.iter().map(|&i| table(&l.account_key).addresses[i as usize]));
            }
        }
        let r = self.svm.send_transaction(tx);
        self.finish(r, size, keys)
    }

    pub fn build_v0(&self, ixs: &[Instruction], signers: &[&Keypair], alts: &[AddressLookupTableAccount]) -> VersionedTransaction {
        let mut all = vec![compute_limit_ix(CU_LIMIT)];
        all.extend_from_slice(ixs);
        let msg = v0::Message::try_compile(&signers[0].pubkey(), &all, alts, self.svm.latest_blockhash()).expect("compile v0");
        VersionedTransaction::try_new(VersionedMessage::V0(msg), signers).expect("sign v0")
    }

    /// Creates an address lookup table account holding `addresses` (active, usable from the next slot).
    pub fn create_alt(&mut self, addresses: &[Pubkey]) -> AddressLookupTableAccount {
        let key = Pubkey::new_unique();
        let slot = self.svm.get_sysvar::<Clock>().slot;
        let table = AddressLookupTable {
            meta: LookupTableMeta {
                deactivation_slot: u64::MAX,
                last_extended_slot: slot,
                last_extended_slot_start_index: 0,
                authority: Some(self.admin.pubkey()),
                _padding: 0,
            },
            addresses: std::borrow::Cow::Owned(addresses.to_vec()),
        };
        let data = table.serialize_for_tests().unwrap();
        self.put(key, data, ALT_PROGRAM);
        self.warp_slots(1);
        AddressLookupTableAccount { key, addresses: addresses.to_vec() }
    }

    pub fn attestation_ix(&self, subject: &Pubkey, expires_at: i64) -> Instruction {
        self.attestation_ix_by(&self.screener, subject, expires_at, self.cluster)
    }

    pub fn attestation_ix_by(&self, signer: &Keypair, subject: &Pubkey, expires_at: i64, cluster: u8) -> Instruction {
        let msg = screen_message(subject, expires_at, cluster);
        let sig: [u8; 64] = signer.sign_message(&msg).into();
        ed25519_ix(&signer.pubkey(), &sig, &msg)
    }

    // ---------------------------------------------------------------- admin instructions

    pub fn initialize_ix(&self, admin: &Pubkey, p: veiled::InitializeParams) -> Instruction {
        Instruction {
            program_id: VEILED,
            accounts: veiled::accounts::Initialize {
                admin: *admin,
                config: CONFIG_ADDRESS,
                authority: AUTHORITY_ADDRESS,
                pool_usdc: POOL_USDC_ADDRESS,
                treasury_usdc: TREASURY_ADDRESS,
                usdc_mint: self.usdc,
                dao_usdc: self.dao_usdc,
                program: VEILED,
                program_data: pda(&[VEILED.as_ref()], &LOADER_V3),
                pm_amm_program: PM_AMM,
                token_program: TOKEN_PROGRAM_ID,
                system_program: SYSTEM,
            }
            .to_account_metas(None),
            data: veiled::instruction::Initialize { params: p }.data(),
        }
    }

    pub fn initialize(&mut self, p: veiled::InitializeParams) -> Res {
        let ix = self.initialize_ix(&self.admin.pubkey(), p);
        let admin = self.admin.insecure_clone();
        self.send(&[ix], &[&admin])
    }

    pub fn update_config(&mut self, signer: &Keypair, u: veiled::ConfigUpdate, new_dao: Option<Pubkey>) -> Res {
        let ix = Instruction {
            program_id: VEILED,
            accounts: veiled::accounts::UpdateConfig { admin: signer.pubkey(), config: CONFIG_ADDRESS, new_dao_usdc: new_dao }
                .to_account_metas(None),
            data: veiled::instruction::UpdateConfig { update: u }.data(),
        };
        self.send(&[ix], &[signer])
    }

    fn admin_only_ix(&self, signer: &Keypair, data: Vec<u8>) -> Instruction {
        Instruction {
            program_id: VEILED,
            accounts: veiled::accounts::AdminOnly { admin: signer.pubkey(), config: CONFIG_ADDRESS }.to_account_metas(None),
            data,
        }
    }

    pub fn propose_config(&mut self, signer: &Keypair, update: veiled::TimelockedUpdate) -> Res {
        let ix = self.admin_only_ix(signer, veiled::instruction::ProposeConfig { update }.data());
        self.send(&[ix], &[signer])
    }

    pub fn apply_config(&mut self, signer: &Keypair) -> Res {
        let ix = self.admin_only_ix(signer, veiled::instruction::ApplyConfig {}.data());
        self.send(&[ix], &[signer])
    }

    pub fn cancel_config(&mut self, signer: &Keypair) -> Res {
        let ix = self.admin_only_ix(signer, veiled::instruction::CancelConfig {}.data());
        self.send(&[ix], &[signer])
    }

    /// propose + apply (localnet: no delay).
    pub fn change_config(&mut self, update: veiled::TimelockedUpdate) -> Res {
        let a = self.admin.insecure_clone();
        self.propose_config(&a, update)?;
        self.apply_config(&a)
    }

    pub fn propose_admin(&mut self, signer: &Keypair, new_admin: Pubkey) -> Res {
        let ix = Instruction {
            program_id: VEILED,
            accounts: veiled::accounts::AdminOnly { admin: signer.pubkey(), config: CONFIG_ADDRESS }.to_account_metas(None),
            data: veiled::instruction::ProposeAdmin { new_admin }.data(),
        };
        self.send(&[ix], &[signer])
    }

    pub fn accept_admin(&mut self, signer: &Keypair) -> Res {
        let ix = Instruction {
            program_id: VEILED,
            accounts: veiled::accounts::AcceptAdmin { new_admin: signer.pubkey(), config: CONFIG_ADDRESS }.to_account_metas(None),
            data: veiled::instruction::AcceptAdmin {}.data(),
        };
        self.send(&[ix], &[signer])
    }

    pub fn set_paused(&mut self, signer: &Keypair, paused: bool) -> Res {
        let ix = Instruction {
            program_id: VEILED,
            accounts: veiled::accounts::SetDepositsPaused { signer: signer.pubkey(), config: CONFIG_ADDRESS }.to_account_metas(None),
            data: veiled::instruction::SetDepositsPaused { paused }.data(),
        };
        self.send(&[ix], &[signer])
    }

    pub fn set_listed(&mut self, signer: &Keypair, m: usize, listed: bool) -> Res {
        let record = self.markets[m].record;
        let ix = Instruction {
            program_id: VEILED,
            accounts: veiled::accounts::SetMarketListed { admin: signer.pubkey(), config: CONFIG_ADDRESS, record }.to_account_metas(None),
            data: veiled::instruction::SetMarketListed { listed }.data(),
        };
        self.send(&[ix], &[signer])
    }

    pub fn withdraw_treasury(&mut self, signer: &Keypair, to: Pubkey, amount: u64) -> Res {
        let ix = Instruction {
            program_id: VEILED,
            accounts: veiled::accounts::WithdrawTreasury {
                admin: signer.pubkey(),
                config: CONFIG_ADDRESS,
                authority: AUTHORITY_ADDRESS,
                treasury_usdc: TREASURY_ADDRESS,
                to,
                token_program: TOKEN_PROGRAM_ID,
            }
            .to_account_metas(None),
            data: veiled::instruction::WithdrawTreasury { amount }.data(),
        };
        self.send(&[ix], &[signer])
    }

    // ---------------------------------------------------------------- wallets and deposits

    pub fn add_wallet(&mut self, w: Wallet, usdc: u64) -> usize {
        self.svm.airdrop(&w.key(), 100_000_000_000).unwrap();
        let a = ata(&w.key(), &self.usdc);
        self.token_account_at(a, &w.key(), usdc);
        self.wallets.push(w);
        self.wallets.len() - 1
    }

    pub fn new_wallet(&mut self, usdc: u64) -> usize {
        self.add_wallet(Wallet::random(), usdc)
    }

    pub fn wallet_usdc(&self, w: usize) -> Pubkey {
        ata(&self.wallets[w].key(), &self.usdc)
    }

    pub fn deposit_ix(&self, depositor: &Pubkey, source: Pubkey, amount: u64, inner: [u8; 32], memo: Vec<u8>) -> Instruction {
        Instruction {
            program_id: VEILED,
            accounts: veiled::accounts::Deposit {
                depositor: *depositor,
                config: CONFIG_ADDRESS,
                tree: tree_pda(self.active_tree()),
                depositor_state: depositor_pda(depositor),
                depositor_usdc: source,
                pool_usdc: POOL_USDC_ADDRESS,
                instructions: INSTRUCTIONS_SYSVAR_ID,
                token_program: TOKEN_PROGRAM_ID,
                system_program: SYSTEM,
                event_authority: EVENT_AUTHORITY,
                program: VEILED,
            }
            .to_account_metas(None),
            data: veiled::instruction::Deposit { amount, inner, memo }.data(),
        }
    }

    /// Screened deposit of `amount` by wallet `w`; on success records the note. Returns the ledger index.
    pub fn deposit(&mut self, w: usize, amount: u64) -> Result<usize, Failed> {
        let blinding = random_field();
        self.deposit_with(w, amount, blinding).map(|(i, _)| i)
    }

    pub fn deposit_with(&mut self, w: usize, amount: u64, blinding: [u8; 32]) -> Result<(usize, Sent), Failed> {
        let key = self.wallets[w].key();
        let inner = self.wallets[w].inner(&blinding);
        let att = self.attestation_ix(&key, self.now() + 600);
        let ix = self.deposit_ix(&key, self.wallet_usdc(w), amount, inner, random_bytes(MEMO_BYTES));
        let kp = self.wallets[w].kp.insecure_clone();
        let sent = self.send(&[att, ix], &[&kp])?;
        let ev = cpi_events::<events::Deposited>(&sent);
        assert_eq!(ev.len(), 1);
        let ob = self.wallets[w].owner_blind(&blinding);
        let c = commitment(KIND_BALANCE, USDC_ASSET, 0, amount, &ob);
        assert_eq!(ev[0].commitment, c, "program commitment != host commitment (origin binding)");
        let tree = self.active_tree();
        assert_eq!(ev[0].tree, tree);
        assert_eq!(ev[0].index, self.trees[tree as usize].len() as u64);
        self.trees[tree as usize].push(c);
        self.trees[tree as usize].push([0u8; 32]);
        assert_eq!(ev[0].root, self.onchain_root());
        self.notes.push(Note {
            wallet: w,
            kind: KIND_BALANCE,
            asset: USDC_ASSET,
            sub: 0,
            amount,
            blinding,
            tree,
            index: ev[0].index,
            commitment: c,
            spent: false,
        });
        Ok((self.notes.len() - 1, sent))
    }

    // ---------------------------------------------------------------- pm-AMM markets

    /// pm-AMM `initialize_market` + `deposit_liquidity` by a fresh external creator.
    pub fn create_external_market(&mut self, id: u64, duration: i64, price_bps: u16, liquidity: u64) -> usize {
        let creator = Keypair::new();
        self.svm.airdrop(&creator.pubkey(), 100_000_000_000).unwrap();
        let creator_usdc = Pubkey::new_unique();
        self.token_account_at(creator_usdc, &creator.pubkey(), liquidity);
        self.creators.push(creator);
        let ci = self.creators.len() - 1;
        let m = Market::new(id, Some(ci), creator_usdc, self.now() + duration);
        let ckey = self.creators[ci].pubkey();
        let init = Instruction {
            program_id: PM_AMM,
            accounts: veiled::pm_amm::client::accounts::InitializeMarket {
                authority: ckey,
                market: m.key,
                collateral_mint: self.usdc,
                yes_mint: m.yes_mint,
                no_mint: m.no_mint,
                vault: m.vault,
                yes_metadata: Market::metadata(&m.yes_mint),
                no_metadata: Market::metadata(&m.no_mint),
                token_metadata_program: METADATA_PROGRAM_ID,
                system_program: SYSTEM,
                token_program: TOKEN_PROGRAM_ID,
                rent: RENT_SYSVAR_ID,
            }
            .to_account_metas(None),
            data: veiled::pm_amm::client::args::InitializeMarket {
                market_id: id,
                end_ts: m.end_ts,
                name: format!("Veiled test market {id}"),
                initial_price_bps: price_bps,
            }
            .data(),
        };
        let liq = Instruction {
            program_id: PM_AMM,
            accounts: veiled::pm_amm::client::accounts::DepositLiquidity {
                signer: ckey,
                market: m.key,
                collateral_mint: self.usdc,
                vault: m.vault,
                user_collateral: creator_usdc,
                lp_position: m.lp(&ckey),
                system_program: SYSTEM,
                token_program: TOKEN_PROGRAM_ID,
            }
            .to_account_metas(None),
            data: veiled::pm_amm::client::args::DepositLiquidity { amount: liquidity }.data(),
        };
        let c = self.creators[ci].insecure_clone();
        ok(self.send(&[init, liq], &[&c]));
        self.markets.push(m);
        self.markets.len() - 1
    }

    pub fn register_ix(&self, payer: &Pubkey, m: &Market) -> Instruction {
        Instruction {
            program_id: VEILED,
            accounts: veiled::accounts::RegisterMarket {
                payer: *payer,
                config: CONFIG_ADDRESS,
                market: m.key,
                record: m.record,
                pool_yes: m.pool_yes,
                pool_no: m.pool_no,
                yes_mint: m.yes_mint,
                no_mint: m.no_mint,
                token_program: TOKEN_PROGRAM_ID,
                system_program: SYSTEM,
            }
            .to_account_metas(None),
            data: veiled::instruction::RegisterMarket {}.data(),
        }
    }

    pub fn register(&mut self, m: usize) -> Res {
        let ix = self.register_ix(&self.relayer.pubkey(), &self.markets[m]);
        let r = self.relayer.insecure_clone();
        self.send(&[ix], &[&r])
    }

    /// External market, registered and listed by the admin (external markets register unlisted; F-05).
    pub fn market(&mut self, id: u64) -> usize {
        let m = self.create_external_market(id, 7 * 86_400, 5_000, 10_000 * USDC);
        ok(self.register(m));
        let a = self.admin.insecure_clone();
        ok(self.set_listed(&a, m, true));
        m
    }

    pub fn create_curated_ix(&self, admin: &Pubkey, m: &Market, p: veiled::CuratedMarketParams) -> Instruction {
        Instruction {
            program_id: VEILED,
            accounts: veiled::accounts::CreateCuratedMarket {
                admin: *admin,
                config: CONFIG_ADDRESS,
                authority: AUTHORITY_ADDRESS,
                treasury_usdc: TREASURY_ADDRESS,
                market: m.key,
                record: m.record,
                pool_yes: m.pool_yes,
                pool_no: m.pool_no,
                collateral_mint: self.usdc,
                yes_mint: m.yes_mint,
                no_mint: m.no_mint,
                vault: m.vault,
                yes_metadata: Market::metadata(&m.yes_mint),
                no_metadata: Market::metadata(&m.no_mint),
                lp_position: m.lp(&AUTHORITY_ADDRESS),
                pm_amm_program: PM_AMM,
                token_metadata_program: METADATA_PROGRAM_ID,
                token_program: TOKEN_PROGRAM_ID,
                system_program: SYSTEM,
                rent: RENT_SYSVAR_ID,
            }
            .to_account_metas(None),
            data: veiled::instruction::CreateCuratedMarket { params: p }.data(),
        }
    }

    /// Curated market funded from Treasury (Treasury is topped up first).
    pub fn curated_market(&mut self, id: u64, duration: i64, liquidity: u64) -> Result<usize, Failed> {
        self.mint_usdc(&TREASURY_ADDRESS, liquidity);
        let m = Market::new(id, None, TREASURY_ADDRESS, self.now() + duration);
        let p = veiled::CuratedMarketParams {
            market_id: id,
            end_ts: m.end_ts,
            name: format!("Veiled curated {id}"),
            initial_price_bps: 5_000,
            liquidity,
            authority_funding: 100_000_000,
        };
        let ix = self.create_curated_ix(&self.admin.pubkey(), &m, p);
        let a = self.admin.insecure_clone();
        self.send(&[ix], &[&a])?;
        self.markets.push(m);
        Ok(self.markets.len() - 1)
    }

    pub fn resolve_external(&mut self, m: usize, side: u8) -> Res {
        let mk = &self.markets[m];
        let c = self.creators[mk.creator.expect("external market")].insecure_clone();
        let ix = Instruction {
            program_id: PM_AMM,
            accounts: veiled::pm_amm::client::accounts::ResolveMarket { signer: c.pubkey(), market: mk.key }.to_account_metas(None),
            data: veiled::pm_amm::client::args::ResolveMarket {
                winning_side: if side == YES { veiled::pm_amm::types::Side::Yes } else { veiled::pm_amm::types::Side::No },
            }
            .data(),
        };
        self.send(&[ix], &[&c])
    }

    pub fn resolve_curated(&mut self, signer: &Keypair, m: usize, side: u8) -> Res {
        let mk = &self.markets[m];
        let ix = Instruction {
            program_id: VEILED,
            accounts: veiled::accounts::ResolveCuratedMarket {
                admin: signer.pubkey(),
                config: CONFIG_ADDRESS,
                record: mk.record,
                authority: AUTHORITY_ADDRESS,
                pm_amm_program: PM_AMM,
                market: mk.key,
            }
            .to_account_metas(None),
            data: veiled::instruction::ResolveCuratedMarket { side }.data(),
        };
        self.send(&[ix], &[signer])
    }

    pub fn settle_ix(&self, m: &Market) -> Instruction {
        Instruction {
            program_id: VEILED,
            accounts: veiled::accounts::Settle {
                config: CONFIG_ADDRESS,
                record: m.record,
                authority: AUTHORITY_ADDRESS,
                pool_usdc: POOL_USDC_ADDRESS,
                pool_yes: m.pool_yes,
                pool_no: m.pool_no,
                pm_amm_program: PM_AMM,
                market: m.key,
                collateral_mint: self.usdc,
                yes_mint: m.yes_mint,
                no_mint: m.no_mint,
                market_vault: m.vault,
                token_program: TOKEN_PROGRAM_ID,
                event_authority: EVENT_AUTHORITY,
                program: VEILED,
            }
            .to_account_metas(None),
            data: veiled::instruction::Settle {}.data(),
        }
    }

    pub fn settle(&mut self, m: usize) -> Res {
        let ix = self.settle_ix(&self.markets[m]);
        let r = self.relayer.insecure_clone();
        self.send(&[ix], &[&r])
    }

    // ---------------------------------------------------------------- transact

    /// Spend class of an action (kind, asset, sub).
    pub fn spend_class(&self, action: u8, side: u8, market: Option<usize>) -> (u64, u64, u64) {
        match action {
            ACTION_BUY | ACTION_WITHDRAW => (KIND_BALANCE, USDC_ASSET, 0),
            _ => (KIND_SHARES, self.markets[market.unwrap()].id, side as u64),
        }
    }

    /// Proves a spend against its notes' tree (fee recipient = Treasury USDC).
    pub fn prepare(&self, s: &Spend) -> Prepared {
        self.prepare_to(s, TREASURY_ADDRESS)
    }

    pub fn prepare_to(&self, s: &Spend, fee_recipient: Pubkey) -> Prepared {
        let class = self.spend_class(s.action, s.side, s.market);
        self.prepare_with(s, class, s.market.map(|m| self.markets[m].key), fee_recipient)
    }

    fn prepare_with(&self, s: &Spend, class: (u64, u64, u64), ext_market: Option<Pubkey>, fee_recipient: Pubkey) -> Prepared {
        let w = &self.wallets[s.wallet];
        let withdraw = s.action == ACTION_WITHDRAW;
        let mut inputs = [Input::dummy(), Input::dummy()];
        // Both notes must be in one tree (one root); with no real note the proof is against the active tree.
        let tree_id = s.notes.first().map(|&n| self.notes[n].tree).unwrap_or_else(|| self.active_tree());
        for (i, &n) in s.notes.iter().enumerate() {
            let note = &self.notes[n];
            assert_eq!(note.tree, tree_id, "spent notes must share a tree");
            inputs[i] = Input { amount: note.amount, blinding: note.blinding, index: Some(note.index) };
        }
        // MKT_CREATE carries its metadata hash in `recipient` (bound by ext_data_hash, F2).
        let recipient = if withdraw {
            Some(s.recipient.unwrap_or(w.key()))
        } else if s.action == ACTION_MKT_CREATE {
            s.create_hash.map(Pubkey::new_from_array)
        } else if s.action == ACTION_PARLAY_BUY || s.action == ACTION_EVIDENCE_COMMIT {
            // PARLAY_BUY: the outcomes; EVIDENCE_COMMIT: the content hash.
            s.recipient
        } else {
            None
        };
        let valid_until = s.valid_until.unwrap_or(self.now() + 600);
        let (change_blinding, mint_blinding) = (random_field(), random_field());
        let new_memo = if withdraw { vec![] } else { random_bytes(MEMO_BYTES) };
        let ext = ExtReq {
            cluster: self.cluster,
            action: s.action,
            side: s.side,
            market: ext_market,
            min_output: s.min_output,
            fee: s.fee,
            fee_recipient,
            recipient,
            valid_until,
            new_memo: new_memo.clone(),
            change_memo: random_bytes(MEMO_BYTES),
        };
        let p = prove(w, &self.trees[tree_id as usize], class, &inputs, s.out_amount, &change_blinding, &mint_blinding, withdraw, &ext);
        let args = TransactArgs {
            proof: p.proof,
            root: p.root,
            tree_id,
            change_commitment: p.change,
            out_amount: s.out_amount,
            action: s.action,
            side: s.side,
            min_output: s.min_output,
            fee: s.fee,
            mint_owner_blind: p.mint_owner_blind,
            reveal_origin: u8::from(withdraw),
            origin_out: p.origin_out,
            valid_until,
            recipient: recipient.unwrap_or_default(),
            new_memo,
            change_memo: ext.change_memo.clone(),
        };
        Prepared {
            nf1: p.nf1,
            nf2: p.nf2,
            args,
            proved: p,
            wallet: s.wallet,
            market: s.market,
            spent: s.notes.clone(),
            class,
            change_blinding,
            mint_blinding,
            fee_recipient,
            venue_market: None,
            venue_program: None,
            venue_config: None,
            venue_vault: None,
            out_class: None,
            caller_usdc_is_treasury: false,
            remaining: vec![],
        }
    }

    /// Proves a venue action (5-11) against note `n`: the spent class is derived from the action and the venue
    /// market id, as the program does. `min_output` is 0 and the fee the default. (`market` is no longer read:
    /// the ext binds `venue_market`, the account `transact` passes; it stays in the signature so call sites read
    /// as what they are about.)
    #[allow(clippy::too_many_arguments)]
    pub fn prepare_venue(
        &self,
        n: usize,
        action: u8,
        side: u8,
        out_amount: u64,
        min_output: u64,
        _market: Pubkey,
        venue_market: Option<Pubkey>,
        venue_program: Option<Pubkey>,
        venue_config: Option<Pubkey>,
        venue_vault: Option<Pubkey>,
    ) -> Prepared {
        let mut s = Spend::new(self.notes[n].wallet, vec![n], action, side, None, out_amount);
        s.min_output = min_output;
        let mut p = self.prepare_venue_spend(&s, venue_market, venue_program, venue_config, venue_vault);
        p.out_class = Some(self.venue_out_class(action, side, venue_market.unwrap()));
        p
    }

    /// A venue action proven with a *wrong* spent class (a negative test): the program must refuse it.
    pub fn prepare_venue_with_class(
        &self,
        n: usize,
        action: u8,
        side: u8,
        out_amount: u64,
        id: u64,
        class: (u64, u64, u64),
    ) -> Prepared {
        let market = venue_market_pda(id);
        let s = Spend::new(self.notes[n].wallet, vec![n], action, side, None, out_amount);
        let mut p = self.prepare_with(&s, class, Some(market), TREASURY_ADDRESS);
        p.class = class;
        p.venue_market = Some(market);
        p.venue_program = Some(VENUE);
        p.venue_config = Some(VENUE_CONFIG);
        p.venue_vault = Some(VENUE_VAULT);
        p.out_class = Some(self.venue_out_class(action, side, market));
        p
    }

    /// Like `prepare_venue` but for a fresh market (MKT_CREATE): the market does not exist yet, so `liquidity`
    /// is what the caller sends (the pool's fee leaves it) and the minted class is the new market's LP note.
    #[allow(clippy::too_many_arguments)]
    pub fn prepare_venue_create(
        &self,
        n: usize,
        n_outcomes: u8,
        liquidity: u64,
        metadata_hash: [u8; 32],
        _market: Pubkey,
        venue_market: Option<Pubkey>,
        venue_program: Option<Pubkey>,
        venue_config: Option<Pubkey>,
        venue_vault: Option<Pubkey>,
    ) -> Prepared {
        let close_ts = self.now() + 7 * 86_400;
        self.prepare_venue_create_at(n, n_outcomes, liquidity, metadata_hash, close_ts, close_ts + 86_400, venue_market, venue_program, venue_config, venue_vault)
    }

    /// `prepare_venue_create` with explicit proven close time and resolution deadline (F2 edge tests).
    #[allow(clippy::too_many_arguments)]
    pub fn prepare_venue_create_at(
        &self,
        n: usize,
        n_outcomes: u8,
        liquidity: u64,
        metadata_hash: [u8; 32],
        close_ts: i64,
        resolution_deadline: i64,
        venue_market: Option<Pubkey>,
        venue_program: Option<Pubkey>,
        venue_config: Option<Pubkey>,
        venue_vault: Option<Pubkey>,
    ) -> Prepared {
        let id = venue_id(&metadata_hash);
        // Not `Spend::new`: its ext would leave the market at zero, but a venue action always binds the market
        // account (prepare_venue_spend passes `market` as the ext market).
        let s = Spend {
            wallet: self.notes[n].wallet,
            notes: vec![n],
            action: ACTION_MKT_CREATE,
            side: n_outcomes,
            market: None,
            // The pool's fee is not market liquidity: the market gets the rest of what the caller sends.
            out_amount: liquidity.saturating_sub(MIN_FEE),
            fee: MIN_FEE,
            // F2: `min_output` packs `(close_ts u32) << 32 | (resolution_deadline u32)`, both bound by the proof.
            min_output: venue_create_min_output(close_ts, resolution_deadline),
            valid_until: None,
            recipient: None,
            create_hash: Some(metadata_hash),
        };
        let mut p = self.prepare_venue_spend(&s, venue_market, venue_program, venue_config, venue_vault);
        // The creator's LP is the founder class (sub 1).
        p.out_class = Some((KIND_VENUE_LP, id, LP_FOUNDER as u64));
        p
    }

    /// The spent class of a venue action, as `veiled` derives it (V1/V2): from the action and the venue market's id.
    pub fn venue_spend_class(&self, action: u8, side: u8, venue_market: Pubkey) -> (u64, u64, u64) {
        if matches!(
            action,
            ACTION_MKT_BUY | ACTION_LP_ADD | ACTION_MKT_CREATE | ACTION_TURBO_BET | ACTION_PARLAY_BUY | ACTION_EVIDENCE_COMMIT
        ) {
            return (KIND_BALANCE, USDC_ASSET, 0);
        }
        let id = self.venue_market_id(venue_market);
        match action {
            ACTION_MKT_SELL | ACTION_MKT_REDEEM | ACTION_MKT_REFUND => (KIND_VENUE_SHARES, id, side as u64),
            ACTION_TURBO_CLAIM => (KIND_TURBO, id, side as u64),
            ACTION_PARLAY_CLAIM => (KIND_PARLAY, id, 0),
            ACTION_EVIDENCE_CLAIM => (KIND_EVIDENCE, id, 0),
            // LP_WITHDRAW: the LP class its side names (0 regular, 1 founder).
            _ => (KIND_VENUE_LP, id, side as u64),
        }
    }

    /// The minted class the program books (V2), for the harness's note ledger.
    pub fn venue_out_class(&self, action: u8, side: u8, venue_market: Pubkey) -> (u64, u64, u64) {
        if !matches!(
            action,
            ACTION_MKT_BUY | ACTION_TURBO_BET | ACTION_LP_ADD | ACTION_MKT_CREATE | ACTION_PARLAY_BUY | ACTION_EVIDENCE_COMMIT
        ) {
            return (KIND_BALANCE, USDC_ASSET, 0);
        }
        let id = self.venue_market_id(venue_market);
        match action {
            ACTION_MKT_BUY => (KIND_VENUE_SHARES, id, side as u64),
            ACTION_TURBO_BET => (KIND_TURBO, id, side as u64),
            ACTION_PARLAY_BUY => (KIND_PARLAY, id, 0),
            ACTION_EVIDENCE_COMMIT => (KIND_EVIDENCE, id, 0),
            ACTION_MKT_CREATE => (KIND_VENUE_LP, id, LP_FOUNDER as u64),
            _ => (KIND_VENUE_LP, id, LP_REGULAR as u64),
        }
    }

    /// A venue market's id, read from its account (`Market` starts with `id: u64` after the discriminator).
    pub fn venue_market_id(&self, market: Pubkey) -> u64 {
        let a = self.svm.get_account(&market).expect("venue market");
        u64::from_le_bytes(a.data[8..16].try_into().unwrap())
    }

    fn prepare_venue_spend(
        &self,
        s: &Spend,
        venue_market: Option<Pubkey>,
        venue_program: Option<Pubkey>,
        venue_config: Option<Pubkey>,
        venue_vault: Option<Pubkey>,
    ) -> Prepared {
        // The market of a MKT_CREATE does not exist yet: its id is the one its metadata hash derives (the venue
        // checks that the account is that PDA).
        // A PARLAY_BUY's ticket does not exist yet either (its class is USDC, so no id is read).
        // An EVIDENCE_COMMIT's item does not exist yet either (USDC class too).
        let id = match (s.action, &s.create_hash) {
            (ACTION_MKT_CREATE, Some(h)) => venue_id(h),
            (ACTION_PARLAY_BUY, _) | (ACTION_EVIDENCE_COMMIT, _) => 0,
            _ => self.venue_market_id(venue_market.unwrap()),
        };
        let class = match s.action {
            ACTION_MKT_BUY | ACTION_LP_ADD | ACTION_MKT_CREATE | ACTION_TURBO_BET | ACTION_PARLAY_BUY | ACTION_EVIDENCE_COMMIT => {
                (KIND_BALANCE, USDC_ASSET, 0)
            }
            ACTION_MKT_SELL | ACTION_MKT_REDEEM | ACTION_MKT_REFUND => (KIND_VENUE_SHARES, id, s.side as u64),
            ACTION_TURBO_CLAIM => (KIND_TURBO, id, s.side as u64),
            ACTION_PARLAY_CLAIM => (KIND_PARLAY, id, 0),
            ACTION_EVIDENCE_CLAIM => (KIND_EVIDENCE, id, 0),
            _ => (KIND_VENUE_LP, id, s.side as u64),
        };
        // The ext binds the venue account: the one account `transact` passes to the venue as `market`.
        let ext_market = venue_market.expect("a venue action's market account");
        let mut p = self.prepare_with(s, class, Some(ext_market), TREASURY_ADDRESS);
        p.class = class;
        p.venue_market = venue_market;
        p.venue_program = venue_program;
        p.venue_config = venue_config;
        p.venue_vault = venue_vault;
        p
    }
    pub fn transact_accounts(&self, p: &Prepared) -> veiled::accounts::Transact {
        let m = p.market.map(|m| &self.markets[m]);
        let withdraw = p.args.action == ACTION_WITHDRAW;
        veiled::accounts::Transact {
            relayer: self.relayer.pubkey(),
            config: CONFIG_ADDRESS,
            tree: tree_pda(self.active_tree()),
            input_tree: tree_pda(p.args.tree_id),
            nullifier1: nullifier_pda(&p.nf1),
            nullifier2: nullifier_pda(&p.nf2),
            authority: AUTHORITY_ADDRESS,
            // Negative tests point the venue's payout at an account the pool does not own.
            pool_usdc: if p.caller_usdc_is_treasury { TREASURY_ADDRESS } else { POOL_USDC_ADDRESS },
            treasury_usdc: p.fee_recipient,
            token_program: TOKEN_PROGRAM_ID,
            system_program: SYSTEM,
            record: m.map(|m| m.record),
            pool_yes: m.map(|m| m.pool_yes),
            pool_no: m.map(|m| m.pool_no),
            pm_amm_program: m.map(|_| PM_AMM),
            market: m.map(|m| m.key),
            collateral_mint: m.map(|_| self.usdc),
            yes_mint: m.map(|m| m.yes_mint),
            no_mint: m.map(|m| m.no_mint),
            market_vault: m.map(|m| m.vault),
            dao_usdc: m.map(|_| self.dao_usdc),
            creator_usdc: m.map(|m| m.creator_usdc),
            recipient_usdc: withdraw.then(|| ata(&p.args.recipient, &self.usdc)),
            instructions: withdraw.then_some(INSTRUCTIONS_SYSVAR_ID),
            venue_market: p.venue_market,
            venue_program: p.venue_program,
            venue_config: p.venue_config,
            venue_vault: p.venue_vault,
            event_authority: EVENT_AUTHORITY,
            program: VEILED,
        }
    }

    pub fn transact_ix_with(&self, nf1: [u8; 32], nf2: [u8; 32], args: TransactArgs, accounts: veiled::accounts::Transact) -> Instruction {
        Instruction {
            program_id: VEILED,
            accounts: accounts.to_account_metas(None),
            data: veiled::instruction::Transact { nf1, nf2, args: Box::new(args) }.data(),
        }
    }

    pub fn transact_ix(&self, p: &Prepared) -> Instruction {
        let mut ix = self.transact_ix_with(p.nf1, p.nf2, p.args.clone(), self.transact_accounts(p));
        ix.accounts.extend(p.remaining.iter().cloned());
        ix
    }

    /// Instructions of a submission: the recipient's attestation (WITHDRAW) + transact.
    pub fn transact_ixs(&self, p: &Prepared) -> Vec<Instruction> {
        let mut v = vec![];
        if p.args.action == ACTION_WITHDRAW {
            v.push(self.attestation_ix(&p.args.recipient, self.now() + 600));
        }
        v.push(self.transact_ix(p));
        v
    }

    /// Sends `ixs` (legacy tx, relayer pays) and, on success, books the result of `p` in the ledger.
    pub fn submit_ixs(&mut self, p: &Prepared, ixs: &[Instruction]) -> Res {
        let r = self.relayer.insecure_clone();
        let sent = self.send(ixs, &[&r])?;
        self.book(p, &sent);
        Ok(sent)
    }

    pub fn submit(&mut self, p: &Prepared) -> Res {
        let ixs = self.transact_ixs(p);
        self.submit_ixs(p, &ixs)
    }

    /// Sends `p` and books it only if it succeeded (for a call that may fail: `submit` would book a failure as
    /// if it had happened).
    pub fn try_submit(&mut self, p: &Prepared) -> Res {
        let ixs = self.transact_ixs(p);
        let r = self.relayer.insecure_clone();
        let sent = self.send(&ixs, &[&r])?;
        self.book(p, &sent);
        Ok(sent)
    }

    /// Prove + submit.
    pub fn spend(&mut self, s: &Spend) -> Res {
        let p = self.prepare(s);
        self.submit(&p)
    }

    /// Books a successful transact: marks inputs spent, appends (change, minted), checks leaves and root.
    pub fn book(&mut self, p: &Prepared, sent: &Sent) {
        let ev = cpi_events::<events::Leaves>(&sent);
        assert_eq!(ev.len(), 1, "one Leaves event");
        let ev = &ev[0];
        let tree = self.active_tree();
        assert_eq!(ev.tree, tree, "leaves go into the active tree");
        assert_eq!(ev.index, self.trees[tree as usize].len() as u64);
        assert_eq!(ev.left, p.args.change_commitment);
        assert_eq!((ev.nf1, ev.nf2), (p.nf1, p.nf2), "Leaves carries the spent nullifiers");
        assert!(decode_events::<events::Leaves>(&sent.meta.logs).is_empty(), "Leaves is a CPI event, not a log line");
        for &n in &p.spent {
            assert!(!self.notes[n].spent);
            self.notes[n].spent = true;
        }
        let w = p.wallet;
        self.notes.push(Note {
            wallet: w,
            kind: p.class.0,
            asset: p.class.1,
            sub: p.class.2,
            amount: p.proved.change_amount,
            blinding: p.change_blinding,
            tree,
            index: ev.index,
            commitment: ev.left,
            spent: false,
        });
        let action = p.args.action;
        if action == ACTION_WITHDRAW {
            assert_eq!(ev.right, [0u8; 32]);
        } else {
            let (kind, asset, sub) = if action == ACTION_BUY {
                (KIND_SHARES, self.markets[p.market.unwrap()].id, p.args.side as u64)
            } else if is_venue_action(action) {
                p.out_class.expect("a venue action's minted class")
            } else {
                (KIND_BALANCE, USDC_ASSET, 0)
            };
            let ob = self.wallets[w].owner_blind(&p.mint_blinding);
            assert_eq!(ob, p.args.mint_owner_blind, "mint owner blind binds the spender's origin");
            let c = commitment(kind, asset, sub, ev.minted_amount, &ob);
            assert_eq!(ev.right, c, "minted commitment");
            self.notes.push(Note {
                wallet: w,
                kind,
                asset,
                sub,
                amount: ev.minted_amount,
                blinding: p.mint_blinding,
                tree,
                index: ev.index + 1,
                commitment: c,
                spent: false,
            });
        }
        self.trees[tree as usize].push(ev.left);
        self.trees[tree as usize].push(ev.right);
        assert_eq!(ev.root, self.onchain_root());
        assert!(self.exists(&nullifier_pda(&p.nf1)) && self.exists(&nullifier_pda(&p.nf2)));
    }

    /// Unspent notes of a wallet in a class.
    pub fn unspent(&self, w: usize, class: (u64, u64, u64)) -> Vec<usize> {
        (0..self.notes.len())
            .filter(|&i| {
                let n = &self.notes[i];
                !n.spent && n.wallet == w && (n.kind, n.asset, n.sub) == class && n.amount > 0
            })
            .collect()
    }

    /// Accounting invariants of ARCHITECTURE §5.3 plus tree consistency (every tree vs its host mirror).
    pub fn check_invariants(&self) {
        let usdc_notes: u64 = self.notes.iter().filter(|n| !n.spent && n.kind == KIND_BALANCE).map(|n| n.amount).sum();
        let mut owed_after_settlement = 0u64;
        // Venue notes: every unspent share or LP note is backed by its market's collateral (a redeem, refund or
        // LP exit pays at most what the market holds; the venue's own solvency test checks the exact books).
        for n in self.notes.iter().filter(|n| !n.spent && n.kind == KIND_VENUE_SHARES) {
            let m = self.venue_market(n.asset);
            assert!(
                m.market_credits >= n.amount || m.is_cancelled(),
                "venue market {}: credits {} < share note {}",
                n.asset,
                m.market_credits,
                n.amount
            );
        }
        for m in &self.markets {
            if !self.exists(&m.record) {
                continue;
            }
            let r = self.record(m);
            for side in [YES, NO] {
                let shares: u64 = self
                    .notes
                    .iter()
                    .filter(|n| !n.spent && n.kind == KIND_SHARES && n.asset == m.id && n.sub == side as u64)
                    .map(|n| n.amount)
                    .sum();
                if r.settled {
                    if side == r.winning_side {
                        owed_after_settlement += shares;
                    }
                } else {
                    let held = self.balance(&m.pool_side(side));
                    assert!(held >= shares, "market {} side {side}: pool holds {held} < notes {shares}", m.id);
                }
            }
        }
        let pool = self.balance(&POOL_USDC_ADDRESS);
        assert!(pool >= usdc_notes + owed_after_settlement, "Pool USDC {pool} < notes {usdc_notes} + redeemable {owed_after_settlement}");
        for (id, leaves) in self.trees.iter().enumerate() {
            let t = self.tree_of(id as u32);
            assert_eq!(t.id, id as u32);
            assert_eq!(t.next_index, leaves.len() as u64);
            assert_eq!(t.roots[t.root_index as usize], tree_root(leaves));
        }
        for n in self.notes.iter() {
            assert_eq!(self.trees[n.tree as usize][n.index as usize], n.commitment);
        }
    }
}

// ------------------------------------------------------------------ the venue

/// The default `InitializeParams` of the venue tests (caller authority = `authority`).
pub fn venue_params(authority: Pubkey, guardian: Pubkey) -> venue::InitializeParams {
    venue::InitializeParams {
        cluster: CLUSTER_LOCALNET,
        guardian,
        trading_closer: Pubkey::new_unique(),
        caller_authority: authority,
        protocol_fee_bps: 50,
        creator_fee_bps: 50,
        lp_fee_bps: 100,
        min_trade: 1_000,
        min_liquidity: 10 * USDC,
        max_buy_bps: 2_000,
        vote_window: 900,
        dispute_window: 900,
        disputed_timeout: 86_400,
        vote_bond: USDC,
        min_voters: 3,
        dispute_bond_multiplier: 3,
        committee_quorum: 2,
        resolver_reward_bps: 5_000,
        winner_claim_priority: 0,
    }
}

pub fn venue_market_pda(id: u64) -> Pubkey {
    pda(&[venue::MARKET_SEED, &id.to_le_bytes()], &VENUE)
}

/// The market id a metadata hash derives.
pub fn venue_id(metadata_hash: &[u8; 32]) -> u64 {
    venue::derive_market_id(metadata_hash)
}

/// F2 packing of MKT_CREATE's proven times into `min_output`: `(close_ts u32) << 32 | (deadline u32)`.
pub fn venue_create_min_output(close_ts: i64, resolution_deadline: i64) -> u64 {
    ((close_ts as u32 as u64) << 32) | (resolution_deadline as u32 as u64)
}

impl Env {
    /// Initializes the venue (admin = `admin`, caller authority = `authority`), creating the vault, then sets
    /// `creation_fee` to 0 in the same transaction: what the live devnet account reads until its admin sets the fee,
    /// so the suites written before the fee keep their numbers. The fee's own tests set it (`venue_set_creation_fee`)
    /// or use `venue_initialize_ix` alone for `initialize`'s default.
    pub fn venue_initialize(&mut self, authority: Pubkey) -> Res {
        let admin = self.admin.insecure_clone();
        let init = self.venue_initialize_ix(authority);
        let zero = self.venue_set_creation_fee_ix(&admin.pubkey(), 0);
        self.send(&[init, zero], &[&admin])
    }

    /// `initialize` alone, by the admin (`DEFAULT_CREATION_FEE` and the other defaults it writes).
    pub fn venue_initialize_ix(&self, authority: Pubkey) -> Instruction {
        let p = venue_params(authority, self.guardian.pubkey());
        Instruction {
            program_id: VENUE,
            accounts: venue::accounts::Initialize {
                admin: self.admin.pubkey(),
                config: VENUE_CONFIG,
                vault: VENUE_VAULT,
                usdc_mint: self.usdc,
                program: VENUE,
                program_data: pda(&[VENUE.as_ref()], &LOADER_V3),
                token_program: TOKEN_PROGRAM_ID,
                system_program: SYSTEM,
            }
            .to_account_metas(None),
            data: venue::instruction::Initialize { params: p }.data(),
        }
    }

    /// `set_creation_fee(fee)` signed by `signer` (the admin, or a stranger to test the refusal).
    pub fn venue_set_creation_fee_ix(&self, signer: &Pubkey, fee: u64) -> Instruction {
        Instruction {
            program_id: VENUE,
            accounts: venue::accounts::AdminOnly { admin: *signer, config: VENUE_CONFIG }.to_account_metas(None),
            data: venue::instruction::SetCreationFee { fee }.data(),
        }
    }

    pub fn venue_set_creation_fee(&mut self, signer: &Keypair, fee: u64) -> Res {
        let ix = self.venue_set_creation_fee_ix(&signer.pubkey(), fee);
        let s = signer.insecure_clone();
        self.send(&[ix], &[&s])
    }

    pub fn venue_config(&self) -> VenueConfig {
        let a = self.svm.get_account(&VENUE_CONFIG).expect("venue config");
        VenueConfig::try_deserialize(&mut a.data.as_slice()).unwrap()
    }

    /// Test-only: rewrites `VenueConfig.cluster` (the verifying-key gate is `veiled`'s, so this is the only way to
    /// exercise the devnet / mainnet timelocks).
    pub fn venue_force_cluster(&mut self, cluster: u8) {
        let mut a = self.svm.get_account(&VENUE_CONFIG).expect("venue config");
        a.data[9] = cluster; // discriminator (8) + version (1)
        self.svm.set_account(VENUE_CONFIG, a).unwrap();
        assert_eq!(self.venue_config().cluster, cluster);
    }

    pub fn venue_market(&self, id: u64) -> VenueMarket {
        let key = venue_market_pda(id);
        let a = self.svm.get_account(&key).unwrap_or_else(|| panic!("venue market {id} at {key} was not created"));
        VenueMarket::try_deserialize(&mut a.data.as_slice()).unwrap()
    }

    /// Test-only: rewrites market `id`'s account through `f` (e.g. to model a market created before a field was
    /// carved: the field reads 0 there).
    pub fn venue_market_edit(&mut self, id: u64, f: impl FnOnce(&mut VenueMarket)) {
        let key = venue_market_pda(id);
        let mut a = self.svm.get_account(&key).expect("venue market");
        let mut m = VenueMarket::try_deserialize(&mut a.data.as_slice()).unwrap();
        f(&mut m);
        let mut data = Vec::with_capacity(a.data.len());
        anchor_lang::AccountSerialize::try_serialize(&m, &mut data).unwrap();
        assert_eq!(data.len(), a.data.len(), "a Market serializes to its account size");
        a.data = data;
        self.svm.set_account(key, a).unwrap();
    }

    /// True if the venue market account exists.
    pub fn venue_market_exists(&self, id: u64) -> bool {
        self.exists(&venue_market_pda(id))
    }

    /// `execute` as `veiled` sends it: `caller` (the caller authority) and `payer` both sign.
    pub fn execute_ix(&self, caller: &Pubkey, payer: &Pubkey, caller_usdc: Pubkey, market: Pubkey, call: venue::VenueCall) -> Instruction {
        Instruction {
            program_id: VENUE,
            accounts: venue::accounts::Execute {
                caller: *caller,
                payer: *payer,
                config: VENUE_CONFIG,
                vault: VENUE_VAULT,
                market,
                caller_usdc,
                fee_to: TREASURY_ADDRESS,
                token_program: TOKEN_PROGRAM_ID,
                system_program: SYSTEM,
            }
            .to_account_metas(None),
            data: venue::instruction::Execute { call }.data(),
        }
    }

    /// Sends `execute` signed by `caller` (a USDC account `caller_usdc`) and the relayer (the rent payer).
    pub fn execute(&mut self, caller: &Keypair, caller_usdc: Pubkey, market: Pubkey, call: venue::VenueCall) -> Res {
        let ix = self.execute_ix(&caller.pubkey(), &self.relayer.pubkey(), caller_usdc, market, call);
        let c = caller.insecure_clone();
        let r = self.relayer.insecure_clone();
        self.send(&[ix], &[&c, &r])
    }

    /// A fresh signer with `usdc` USDC in its own token account: returns (keypair, token account).
    pub fn venue_caller(&mut self, usdc: u64) -> (Keypair, Pubkey) {
        let kp = Keypair::new();
        self.svm.airdrop(&kp.pubkey(), 100_000_000_000).unwrap();
        let ta = Pubkey::new_unique();
        let mint = self.usdc;
        self.token_account_of(ta, &mint, &kp.pubkey(), usdc);
        (kp, ta)
    }

    /// MKT_CREATE through `execute`: creates market `id` with `liquidity`, returns the sent result.
    pub fn venue_create(
        &mut self,
        caller: &Keypair,
        caller_usdc: Pubkey,
        n: u8,
        liquidity: u64,
        metadata_hash: [u8; 32],
        close_in: i64,
    ) -> Res {
        let id = venue_id(&metadata_hash);
        let close_ts = self.now() + close_in;
        let resolution_deadline = close_ts + 3_600;
        let mut extra = vec![n];
        extra.extend_from_slice(&close_ts.to_le_bytes());
        extra.extend_from_slice(&resolution_deadline.to_le_bytes());
        extra.extend_from_slice(&metadata_hash);
        let call = venue::VenueCall { action: ACTION_MKT_CREATE, amount_in: liquidity, side: n, min_output: 0, extra };
        self.execute(caller, caller_usdc, venue_market_pda(id), call)
    }

    /// MKT_CREATE through `execute` with explicit close time and resolution deadline (F2 bound tests).
    pub fn venue_create_times(
        &mut self,
        caller: &Keypair,
        caller_usdc: Pubkey,
        n: u8,
        liquidity: u64,
        metadata_hash: [u8; 32],
        close_ts: i64,
        resolution_deadline: i64,
    ) -> Res {
        let id = venue_id(&metadata_hash);
        let mut extra = vec![n];
        extra.extend_from_slice(&close_ts.to_le_bytes());
        extra.extend_from_slice(&resolution_deadline.to_le_bytes());
        extra.extend_from_slice(&metadata_hash);
        let call = venue::VenueCall { action: ACTION_MKT_CREATE, amount_in: liquidity, side: n, min_output: 0, extra };
        self.execute(caller, caller_usdc, venue_market_pda(id), call)
    }

    /// Vault balance.
    pub fn vault(&self) -> u64 {
        self.balance(&VENUE_VAULT)
    }

    /// The venue's solvency invariant: every market's books plus nothing hidden equals the vault.
    /// `Σ market_credits + Σ protocol fees still in the books == vault balance`.
    pub fn check_venue_solvent(&self, markets: &[u64]) {
        let mut sum = 0u128;
        for &id in markets {
            let m = self.venue_market(id);
            assert_eq!(m.refunds_owed, m.outcome_collateral.iter().map(|&v| v as u64).sum::<u64>(), "market {id}: refunds_owed is the ledger's total");
            sum += m.market_credits as u128;
            sum += m.protocol_fees as u128;
        }
        assert_eq!(sum, self.vault() as u128, "Σ market collateral + fee pots != vault");
    }
}

/// Serialized size of a versioned transaction (compact-u16 signature count + signatures + message).
pub fn v0_size(tx: &VersionedTransaction) -> usize {
    let n = tx.signatures.len();
    let compact = if n < 0x80 { 1 } else { 2 };
    compact + 64 * n + tx.message.serialize().len()
}

/// The protocol-wide ALT of ARCHITECTURE §5.3 (static accounts every transact shares). Every tree is in it: the
/// relayer extends the table at each rollover, so closed input trees stay loadable.
pub fn global_alt_addresses(env: &Env) -> Vec<Pubkey> {
    let mut v = vec![
        CONFIG_ADDRESS,
        AUTHORITY_ADDRESS,
        POOL_USDC_ADDRESS,
        TREASURY_ADDRESS,
        PM_AMM,
        env.usdc,
        env.dao_usdc,
        TOKEN_PROGRAM_ID,
        SYSTEM,
        INSTRUCTIONS_SYSVAR_ID,
        VEILED,
        EVENT_AUTHORITY,
    ];
    v.extend((0..=env.active_tree()).map(tree_pda));
    v
}

/// The per-market ALT (accounts of one market).
pub fn market_alt_addresses(m: &Market) -> Vec<Pubkey> {
    vec![m.record, m.pool_yes, m.pool_no, m.key, m.yes_mint, m.no_mint, m.vault, m.creator_usdc]
}

// ------------------------------------------------------------------ fixtures (circuits/fixtures/v2.json)

pub fn fixtures() -> serde_json::Value {
    let p = repo_root().join("circuits/fixtures/v2.json");
    serde_json::from_slice(&std::fs::read(&p).unwrap_or_else(|e| panic!("{}: {e}", p.display()))).unwrap()
}

pub fn fixture_wallet(f: &serde_json::Value, name: &str) -> Wallet {
    let w = &f["wallets"][name];
    let seed: [u8; 32] = h32(w["ed25519SeedHex"].as_str().unwrap());
    let kp = Keypair::new_from_array(seed);
    assert_eq!(kp.pubkey().to_string(), w["pubkey"]["base58"].as_str().unwrap());
    let wallet = Wallet::from_parts(kp, from_dec(w["sk"].as_str().unwrap()));
    assert_eq!(dec(&wallet.pk), w["pk"].as_str().unwrap());
    assert_eq!(hex::encode(wallet.origin()), w["originHex"].as_str().unwrap());
    wallet
}

/// Fixture `TransactArgs` (+ nullifiers).
pub fn fixture_args(t: &serde_json::Value) -> ([u8; 32], [u8; 32], TransactArgs) {
    let a = &t["args"];
    let s = |k: &str| a[k].as_str().unwrap_or_else(|| panic!("fixture args.{k}"));
    let n = |k: &str| match &a[k] {
        serde_json::Value::Number(x) => x.as_u64().unwrap(),
        serde_json::Value::String(x) => x.parse::<u64>().unwrap(),
        other => panic!("fixture args.{k}: {other}"),
    };
    let recipient = if s("recipient").is_empty() { Pubkey::default() } else { s("recipient").parse().unwrap() };
    let args = TransactArgs {
        proof: hex::decode(s("proof")).unwrap().try_into().expect("128-byte compressed proof"),
        root: h32(s("root")),
        tree_id: n("tree_id") as u32,
        change_commitment: h32(s("change_commitment")),
        out_amount: n("out_amount"),
        action: n("action") as u8,
        side: n("side") as u8,
        min_output: n("min_output"),
        fee: n("fee"),
        mint_owner_blind: h32(s("mint_owner_blind")),
        reveal_origin: n("reveal_origin") as u8,
        origin_out: h32(s("origin_out")),
        valid_until: n("valid_until") as i64,
        recipient,
        new_memo: hex::decode(s("new_memo")).unwrap(),
        change_memo: hex::decode(s("change_memo")).unwrap(),
    };
    (h32(t["nf1Hex"].as_str().unwrap()), h32(t["nf2Hex"].as_str().unwrap()), args)
}

/// A host tree `id` holding `leaves` (pairs), with every intermediate root in the ring (boxed: 66 KB).
pub fn host_tree(id: u32, leaves: &[[u8; 32]]) -> Box<Tree> {
    let mut t: Box<Tree> = Box::new(bytemuck::Zeroable::zeroed());
    t.init(id).unwrap();
    for pair in leaves.chunks(2) {
        t.insert_pair(&pair[0], &pair[1]).unwrap();
    }
    t
}

// ------------------------------------------------------------------ the venue: resolution stage

/// The Vote PDA of `voter` on venue market `market` (`["vote", market, voter]`).
pub fn venue_vote_pda(market: &Pubkey, voter: &Pubkey) -> Pubkey {
    pda(&[venue::VOTE_SEED, market.as_ref(), voter.as_ref()], &VENUE)
}

/// The CommitteeVote PDA of `member` on venue market `market` (`["cvote", market, member]`).
pub fn venue_cvote_pda(market: &Pubkey, member: &Pubkey) -> Pubkey {
    pda(&[venue::CVOTE_SEED, market.as_ref(), member.as_ref()], &VENUE)
}

/// The Committee PDA (`["committee"]`).
pub fn venue_committee_pda() -> Pubkey {
    pda(&[venue::COMMITTEE_SEED], &VENUE)
}

impl Env {
    /// The Vote account of `voter` on market `id`, if it exists.
    pub fn venue_vote(&self, id: u64, voter: &Pubkey) -> Option<venue::Vote> {
        let a = self.svm.get_account(&venue_vote_pda(&venue_market_pda(id), voter))?;
        if a.lamports == 0 {
            return None;
        }
        Some(venue::Vote::try_deserialize(&mut a.data.as_slice()).expect("vote account"))
    }

    /// The committee account, if it exists.
    pub fn venue_committee(&self) -> Option<venue::Committee> {
        let a = self.svm.get_account(&venue_committee_pda())?;
        if a.lamports == 0 {
            return None;
        }
        Some(venue::Committee::try_deserialize(&mut a.data.as_slice()).expect("committee account"))
    }

    /// The venue's solvency invariant once bonds are in the vault:
    /// `Σ (market_credits + protocol_fees + bond_pool + resolver_reward) == vault balance`, and every market's
    /// bond pool covers what its unclaimed bonds can still draw.
    pub fn check_venue_books(&self, markets: &[u64]) {
        let mut sum = 0u128;
        for &id in markets {
            let m = self.venue_market(id);
            assert_eq!(m.refunds_owed, m.outcome_collateral.iter().sum::<u64>(), "market {id}: refunds_owed is the ledger's total");
            sum += m.market_credits as u128 + m.protocol_fees as u128 + m.bond_pool as u128 + m.resolver_reward as u128;
        }
        assert_eq!(sum, self.vault() as u128, "Σ market collateral + bonds + fee pots != vault");
    }
}

// ------------------------------------------------------------------ parlays

/// `["parlay"]` of the venue.
pub fn parlay_globals_pda() -> Pubkey {
    pda(&[venue::parlay::PARLAY_SEED], &VENUE)
}

/// The ticket id, computed here independently of both programs: `sha256(id_1 LE ‖ outcome_1 ‖ … ‖ nf1)`.
pub fn parlay_ticket_id(legs: &[(u64, u8)], nf1: &[u8; 32]) -> [u8; 32] {
    let mut h = Sha256::new();
    for (id, outcome) in legs {
        h.update(id.to_le_bytes());
        h.update([*outcome]);
    }
    h.update(nf1);
    h.finalize().into()
}

/// `["ticket", ticket_id]` of the venue.
pub fn parlay_ticket_pda(ticket_id: &[u8; 32]) -> Pubkey {
    pda(&[venue::parlay::TICKET_SEED, ticket_id], &VENUE)
}

/// A kind-5 note's asset: the low 63 bits of the big-endian ticket id.
pub fn parlay_asset(ticket_id: &[u8; 32]) -> u64 {
    u64::from_be_bytes(ticket_id[24..32].try_into().unwrap()) & ((1u64 << 63) - 1)
}

/// PARLAY_BUY's `recipient`: byte i = the outcome of leg i, the rest zero.
pub fn parlay_outcomes(legs: &[(u64, u8)]) -> Pubkey {
    let mut r = [0u8; 32];
    for (i, (_, o)) in legs.iter().enumerate() {
        r[i] = *o;
    }
    Pubkey::new_from_array(r)
}

/// The parlay remaining accounts: the globals, then the legs (writable for a buy, which books its payout to each
/// leg's `parlay_exposure`, and for a claim or settle, which writes them back).
pub fn parlay_remaining(leg_ids: &[u64], legs_writable: bool) -> Vec<AccountMeta> {
    let mut v = vec![AccountMeta::new(parlay_globals_pda(), false)];
    for &id in leg_ids {
        let k = venue_market_pda(id);
        v.push(if legs_writable { AccountMeta::new(k, false) } else { AccountMeta::new_readonly(k, false) });
    }
    v
}

impl Env {
    /// The nullifier a note's spend publishes: `P(sk, commitment)` (computed before the proof, as the SDK does).
    pub fn note_nullifier(&self, n: usize) -> [u8; 32] {
        let note = &self.notes[n];
        poseidon(&[&self.wallets[note.wallet].sk, &note.commitment])
    }

    /// PARLAY_BUY from USDC note `n`: `out_amount` (the stake plus the relayer fee), the legs `(market id, outcome)` in
    /// slip order, `min_payout`. The ticket PDA comes from the legs and the note's nullifier; the minted class is the
    /// ticket's kind-5 note.
    pub fn prepare_parlay_buy(&self, n: usize, legs: &[(u64, u8)], out_amount: u64, min_payout: u64) -> Prepared {
        let nf1 = self.note_nullifier(n);
        let tid = parlay_ticket_id(legs, &nf1);
        let ticket = parlay_ticket_pda(&tid);
        let mut s = Spend::new(self.notes[n].wallet, vec![n], ACTION_PARLAY_BUY, legs.len() as u8, None, out_amount);
        s.min_output = min_payout;
        s.recipient = Some(parlay_outcomes(legs));
        let mut p = self.prepare_venue_spend(&s, Some(ticket), Some(VENUE), Some(VENUE_CONFIG), Some(VENUE_VAULT));
        assert_eq!(p.nf1, nf1, "nf1 is P(sk, commitment) of the first input");
        p.out_class = Some((KIND_PARLAY, parlay_asset(&tid), 0));
        let ids: Vec<u64> = legs.iter().map(|l| l.0).collect();
        p.remaining = parlay_remaining(&ids, true);
        p
    }

    /// PARLAY_CLAIM of kind-5 note `n` (all of it) on `ticket`, passing the legs `leg_ids` (writable).
    pub fn prepare_parlay_claim(&self, n: usize, ticket: Pubkey, leg_ids: &[u64]) -> Prepared {
        let s = Spend::new(self.notes[n].wallet, vec![n], ACTION_PARLAY_CLAIM, 0, None, self.notes[n].amount);
        let mut p = self.prepare_venue_spend(&s, Some(ticket), Some(VENUE), Some(VENUE_CONFIG), Some(VENUE_VAULT));
        p.out_class = Some((KIND_BALANCE, USDC_ASSET, 0));
        p.remaining = parlay_remaining(leg_ids, true);
        p
    }

    pub fn parlay_globals(&self) -> venue::parlay::ParlayGlobals {
        let a = self.svm.get_account(&parlay_globals_pda()).expect("parlay globals");
        venue::parlay::ParlayGlobals::try_deserialize(&mut a.data.as_slice()).unwrap()
    }

    pub fn ticket(&self, key: &Pubkey) -> venue::parlay::Ticket {
        let a = self.svm.get_account(key).unwrap_or_else(|| panic!("ticket {key}"));
        venue::parlay::Ticket::try_deserialize(&mut a.data.as_slice()).unwrap()
    }
}

// ------------------------------------------------------------------ evidence pots (actions 16-17)

/// `["evidence_pot", market_id u64 LE]` of the venue (literal seed: a seed change in the program fails here).
pub fn evidence_pot_pda(market_id: u64) -> Pubkey {
    pda(&[b"evidence_pot", &market_id.to_le_bytes()], &VENUE)
}

/// `["evidence_item", item_id u64 LE]` of the venue.
pub fn evidence_item_pda(item_id: u64) -> Pubkey {
    pda(&[b"evidence_item", &item_id.to_le_bytes()], &VENUE)
}

/// The item id, computed here independently of both programs: the low 63 bits of the big-endian bytes 24..32 of
/// `sha256("veiled-evidence" ‖ market_id LE ‖ nf1)`.
pub fn evidence_item_id(market_id: u64, nf1: &[u8; 32]) -> u64 {
    let mut h = Sha256::new();
    h.update(b"veiled-evidence");
    h.update(market_id.to_le_bytes());
    h.update(nf1);
    let d: [u8; 32] = h.finalize().into();
    u64::from_be_bytes(d[24..32].try_into().unwrap()) & ((1u64 << 63) - 1)
}

/// The evidence remaining accounts: `[pot (writable), market]`; the market is writable for a claim (settled on use).
pub fn evidence_remaining(market_id: u64, market_writable: bool) -> Vec<AccountMeta> {
    let m = venue_market_pda(market_id);
    vec![
        AccountMeta::new(evidence_pot_pda(market_id), false),
        if market_writable { AccountMeta::new(m, false) } else { AccountMeta::new_readonly(m, false) },
    ]
}

impl Env {
    pub fn evidence_pot(&self, market_id: u64) -> venue::evidence::EvidencePot {
        let a = self.svm.get_account(&evidence_pot_pda(market_id)).unwrap_or_else(|| panic!("evidence pot of {market_id}"));
        venue::evidence::EvidencePot::try_deserialize(&mut a.data.as_slice()).unwrap()
    }

    /// An item, also one committed before `prepaid` existed (`EVIDENCE_ITEM_LEGACY_LEN` bytes: `prepaid` reads 0).
    pub fn evidence_item(&self, key: &Pubkey) -> venue::evidence::EvidenceItem {
        let a = self.svm.get_account(key).unwrap_or_else(|| panic!("evidence item {key}"));
        let mut data = a.data.clone();
        if data.len() == venue::evidence::EVIDENCE_ITEM_LEGACY_LEN {
            data.resize(8 + <venue::evidence::EvidenceItem as anchor_lang::Space>::INIT_SPACE, 0);
        }
        venue::evidence::EvidenceItem::try_deserialize(&mut data.as_slice()).unwrap()
    }

    /// EVIDENCE_COMMIT from USDC note `n`: `out_amount` (the stake plus the relayer fee), `content_hash` in
    /// `recipient`. The item PDA comes from the market id and the note's nullifier; the minted class is the item's
    /// kind-7 note.
    pub fn prepare_evidence_commit(&self, n: usize, market_id: u64, content_hash: [u8; 32], out_amount: u64) -> Prepared {
        let nf1 = self.note_nullifier(n);
        let item_id = evidence_item_id(market_id, &nf1);
        let item = evidence_item_pda(item_id);
        let mut s = Spend::new(self.notes[n].wallet, vec![n], ACTION_EVIDENCE_COMMIT, 0, None, out_amount);
        s.recipient = Some(Pubkey::new_from_array(content_hash));
        let mut p = self.prepare_venue_spend(&s, Some(item), Some(VENUE), Some(VENUE_CONFIG), Some(VENUE_VAULT));
        assert_eq!(p.nf1, nf1, "nf1 is P(sk, commitment) of the first input");
        p.out_class = Some((KIND_EVIDENCE, item_id, 0));
        p.remaining = evidence_remaining(market_id, false);
        p
    }

    /// EVIDENCE_CLAIM of kind-7 note `n` (all of it) on `item`, passing `[pot, market (writable)]`.
    pub fn prepare_evidence_claim(&self, n: usize, item: Pubkey, market_id: u64) -> Prepared {
        self.prepare_evidence_advance(n, item, market_id, self.notes[n].amount)
    }

    /// EVIDENCE_CLAIM of `amount` units of kind-7 note `n`: before the market is final, the item's advance (design
    /// §3.5), whose change note keeps the rest of the stake for the final claim; the whole note is the claim.
    pub fn prepare_evidence_advance(&self, n: usize, item: Pubkey, market_id: u64, amount: u64) -> Prepared {
        let s = Spend::new(self.notes[n].wallet, vec![n], ACTION_EVIDENCE_CLAIM, 0, None, amount);
        let mut p = self.prepare_venue_spend(&s, Some(item), Some(VENUE), Some(VENUE_CONFIG), Some(VENUE_VAULT));
        p.out_class = Some((KIND_BALANCE, USDC_ASSET, 0));
        p.remaining = evidence_remaining(market_id, true);
        p
    }
}
