//! Helpers for the pm-AMM CPI spike: a tiny stateful account store around Mollusk, SPL token packing, PDAs,
//! Anchor discriminators, the host mirror of the program's extDataHash / Poseidon tree, and the node prover.
use mollusk_svm::Mollusk;
use num_bigint::BigUint;
use sha2::{Digest, Sha256};
use solana_account::Account;
use solana_instruction::{AccountMeta, Instruction};
use solana_poseidon::{Endianness, Parameters, hashv};
use solana_pubkey::Pubkey;
use solana_svm_log_collector::LogCollector;
use std::{cell::RefCell, collections::HashMap, io::Write, process::Command, rc::Rc};

pub const TOKEN: Pubkey = Pubkey::from_str_const("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
pub const SYSTEM: Pubkey = Pubkey::from_str_const("11111111111111111111111111111111");
pub const PM_AMM: Pubkey = Pubkey::from_str_const("GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y");
pub const METAPLEX: Pubkey = Pubkey::from_str_const("metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s");
pub const PROTOCOL_DAO: Pubkey = Pubkey::from_str_const("4qXyczAr5DuBVaHUwmZT5Xt6hgQ6RwqBYcFGtrv8QEph");
pub const RENT_SYSVAR: Pubkey = Pubkey::from_str_const("SysvarRent111111111111111111111111111111111");
pub const COMPUTE_BUDGET: Pubkey = Pubkey::from_str_const("ComputeBudget111111111111111111111111111111");
pub const LOADER_V3: Pubkey = Pubkey::from_str_const("BPFLoaderUpgradeab1e11111111111111111111111");
/// Must equal `declare_id!` in program/src/lib.rs.
pub const VEILED: Pubkey = Pubkey::from_str_const("Bieir5AXzdCHd2fbJpXdTrx2ZrrpJr3fqzJW2NDLZH6i");
pub const EXT_DOMAIN: &[u8] = b"veiled-pmamm-v1";

pub fn spike_dir() -> std::path::PathBuf {
    std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("..")
}

pub fn disc(ns: &str, name: &str) -> Vec<u8> {
    Sha256::digest(format!("{ns}:{name}").as_bytes())[..8].to_vec()
}

pub fn pda(seeds: &[&[u8]], program: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(seeds, program).0
}

pub struct Outcome {
    pub ok: bool,
    pub cu: u64,
    pub err: String,
    pub logs: Vec<String>,
}

impl Outcome {
    /// CU consumed by the first invocation of `program` (from "Program X consumed N of M" lines, which the
    /// runtime prints inclusive of that invocation's own CPIs).
    pub fn cu_of(&self, program: &Pubkey) -> Vec<u64> {
        let p = format!("Program {program} consumed ");
        self.logs
            .iter()
            .filter_map(|l| l.strip_prefix(&p).and_then(|r| r.split(' ').next()).and_then(|n| n.parse().ok()))
            .collect()
    }
}

pub struct Env {
    pub m: Mollusk,
    pub accts: HashMap<Pubkey, Account>,
    pub logs: Rc<RefCell<LogCollector>>,
}

impl Env {
    pub fn new() -> Self {
        let mut m = Mollusk::default();
        let dir = spike_dir();
        let load = |p: &str| std::fs::read(dir.join(p)).unwrap_or_else(|e| panic!("{p}: {e} (run ./fetch-programs.sh and build the program)"));
        m.add_program_with_loader_and_elf(&VEILED, &LOADER_V3, &load("deploy/veiled_pmamm_spike.so"));
        m.add_program_with_loader_and_elf(&PM_AMM, &LOADER_V3, &load("programs/pm_amm.so"));
        m.add_program_with_loader_and_elf(&TOKEN, &LOADER_V3, &load("programs/spl_token.so"));
        m.add_program_with_loader_and_elf(&METAPLEX, &LOADER_V3, &load("programs/mpl_token_metadata.so"));
        m.compute_budget.compute_unit_limit = 1_400_000;
        let logs = LogCollector::new_ref();
        m.logger = Some(logs.clone());
        let mut accts = HashMap::new();
        for id in [VEILED, PM_AMM, TOKEN, METAPLEX] {
            accts.insert(id, mollusk_svm::program::create_program_account_loader_v3(&id));
        }
        let (sys, sys_acct) = mollusk_svm::program::keyed_account_for_system_program();
        accts.insert(sys, sys_acct);
        let (rent, rent_acct) = m.sysvars.keyed_account_for_rent_sysvar();
        accts.insert(rent, rent_acct);
        Env { m, accts, logs }
    }

    pub fn set_time(&mut self, unix: i64) {
        self.m.sysvars.clock.unix_timestamp = unix;
    }

    /// Runs `ix` as a one-instruction transaction; persists account changes only on success.
    pub fn exec(&mut self, ix: &Instruction) -> Outcome {
        let mut keys: Vec<Pubkey> = Vec::new();
        for m in &ix.accounts {
            if !keys.contains(&m.pubkey) {
                keys.push(m.pubkey);
            }
        }
        let accounts: Vec<(Pubkey, Account)> =
            keys.iter().map(|k| (*k, self.accts.get(k).cloned().unwrap_or_default())).collect();
        *self.logs.borrow_mut() = LogCollector::default();
        let r = self.m.process_transaction_instructions(std::slice::from_ref(ix), &accounts);
        let logs = self.logs.borrow().get_recorded_content().to_vec();
        let ok = r.raw_result.is_ok();
        if ok {
            for (k, a) in r.resulting_accounts {
                self.accts.insert(k, a);
            }
        }
        Outcome { ok, cu: r.compute_units_consumed, err: format!("{:?}", r.raw_result), logs }
    }

    pub fn fund(&mut self, key: &Pubkey, lamports: u64) {
        self.accts.insert(*key, Account::new(lamports, 0, &SYSTEM));
    }

    pub fn add_mint(&mut self, key: &Pubkey, authority: &Pubkey, decimals: u8) {
        let mut d = vec![0u8; 82];
        d[0] = 1;
        d[4..36].copy_from_slice(authority.as_ref());
        d[44] = decimals;
        d[45] = 1;
        let lamports = self.m.sysvars.rent.minimum_balance(82);
        self.accts.insert(*key, Account { lamports, data: d, owner: TOKEN, executable: false, rent_epoch: 0 });
    }

    /// Creates an initialized token account; also bumps the mint supply so pm-AMM's solvency math is consistent.
    pub fn add_token_account(&mut self, key: &Pubkey, mint: &Pubkey, owner: &Pubkey, amount: u64) {
        let mut d = vec![0u8; 165];
        d[..32].copy_from_slice(mint.as_ref());
        d[32..64].copy_from_slice(owner.as_ref());
        d[64..72].copy_from_slice(&amount.to_le_bytes());
        d[108] = 1;
        let lamports = self.m.sysvars.rent.minimum_balance(165);
        self.accts.insert(*key, Account { lamports, data: d, owner: TOKEN, executable: false, rent_epoch: 0 });
        if let Some(m) = self.accts.get_mut(mint) {
            let s = u64::from_le_bytes(m.data[36..44].try_into().unwrap()) + amount;
            m.data[36..44].copy_from_slice(&s.to_le_bytes());
        }
    }

    pub fn token_amount(&self, key: &Pubkey) -> u64 {
        match self.accts.get(key) {
            Some(a) if a.owner == TOKEN && a.data.len() >= 72 => u64::from_le_bytes(a.data[64..72].try_into().unwrap()),
            _ => 0,
        }
    }

    pub fn exists(&self, key: &Pubkey) -> bool {
        self.accts.get(key).is_some_and(|a| a.lamports > 0)
    }
}

impl Default for Env {
    fn default() -> Self {
        Self::new()
    }
}

pub fn ix(program: Pubkey, data: Vec<u8>, metas: Vec<AccountMeta>) -> Instruction {
    Instruction { program_id: program, accounts: metas, data }
}

// ---------- notes, Poseidon, tree (host mirror) ----------

pub fn fe(x: u64) -> [u8; 32] {
    let mut o = [0u8; 32];
    o[24..].copy_from_slice(&x.to_be_bytes());
    o
}

pub fn be32_big(x: &BigUint) -> [u8; 32] {
    let b = x.to_bytes_be();
    let mut o = [0u8; 32];
    o[32 - b.len()..].copy_from_slice(&b);
    o
}

pub fn dec(b: &[u8; 32]) -> String {
    BigUint::from_bytes_be(b).to_str_radix(10)
}

pub fn h(xs: &[&[u8; 32]]) -> [u8; 32] {
    let v: Vec<&[u8]> = xs.iter().map(|x| x.as_slice()).collect();
    hashv(Parameters::Bn254X5, Endianness::BigEndian, &v).unwrap().to_bytes()
}

pub fn owner_blind(sk: u64, blinding: u64) -> [u8; 32] {
    h(&[&h(&[&fe(sk)]), &fe(blinding)])
}

pub fn commitment(kind: u64, asset: u64, sub: u64, amount: u64, ob: &[u8; 32]) -> [u8; 32] {
    h(&[&fe(kind), &fe(asset), &fe(sub), &fe(amount), ob])
}

/// Root of the append-only depth-20 tree over `leaves` (same algorithm as near/circuits/lib/notes.mjs).
pub fn tree_root(leaves: &[[u8; 32]]) -> [u8; 32] {
    let mut zeros = vec![[0u8; 32]];
    for i in 0..20 {
        let z = zeros[i];
        zeros.push(h(&[&z, &z]));
    }
    if leaves.is_empty() {
        return zeros[20];
    }
    let mut layer = leaves.to_vec();
    for z in zeros.iter().take(20) {
        layer = layer.chunks(2).map(|c| h(&[&c[0], c.get(1).unwrap_or(z)])).collect();
    }
    layer[0]
}

/// What `TransactArgs` carries besides the proof (mirror of program/src/lib.rs).
#[derive(Clone)]
pub struct Action {
    pub out_amount: u64,
    pub action: u8,
    pub side: u8,
    pub min_output: u64,
    pub fee: u64,
    pub new_owner_blind: [u8; 32],
    pub new_memo: Vec<u8>,
    pub change_memo: Vec<u8>,
}

/// Host mirror of `ext_data_hash` in the program.
pub fn ext_data_hash(market: &Pubkey, relayer_usdc: &Pubkey, a: &Action) -> [u8; 32] {
    let mut s = Sha256::new();
    s.update(EXT_DOMAIN);
    s.update(VEILED.as_ref());
    s.update([a.action, a.side]);
    s.update(market.as_ref());
    s.update(a.min_output.to_le_bytes());
    s.update(a.fee.to_le_bytes());
    s.update(relayer_usdc.as_ref());
    s.update(a.new_owner_blind);
    s.update((a.new_memo.len() as u16).to_le_bytes());
    s.update(&a.new_memo);
    s.update((a.change_memo.len() as u16).to_le_bytes());
    s.update(&a.change_memo);
    let mut o: [u8; 32] = s.finalize().into();
    o[0] &= 0x1f;
    o
}

pub struct Note {
    pub amount: u64,
    pub blinding: u64,
    pub index: Option<usize>,
}

pub struct Proved {
    pub proof: [u8; 256],
    pub root: [u8; 32],
    pub nf1: [u8; 32],
    pub nf2: [u8; 32],
    pub change: [u8; 32],
    pub public: serde_json::Value,
}

/// Runs prover/prove.mjs (snarkjs, the unchanged spend.circom wasm + zkey) and converts the proof to
/// groth16-solana bytes.
#[allow(clippy::too_many_arguments)]
pub fn prove(sk: u64, leaves: &[[u8; 32]], kind: u64, asset: u64, sub: u64, notes: &[Note; 2], out_amount: u64, change_blinding: u64, ext_hash: &[u8; 32]) -> Proved {
    let notes_json: Vec<serde_json::Value> = notes
        .iter()
        .map(|n| serde_json::json!({"amount": n.amount.to_string(), "blinding": n.blinding.to_string(), "index": n.index}))
        .collect();
    let req = serde_json::json!({
        "sk": sk.to_string(),
        "leaves": leaves.iter().map(dec).collect::<Vec<_>>(),
        "kind": kind, "asset": asset.to_string(), "sub": sub,
        "notes": notes_json,
        "out_amount": out_amount.to_string(),
        "change_blinding": change_blinding.to_string(),
        "ext_data_hash": dec(ext_hash),
    });
    let mut child = Command::new("node")
        .arg(spike_dir().join("prover/prove.mjs"))
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .spawn()
        .expect("node");
    child.stdin.take().unwrap().write_all(req.to_string().as_bytes()).unwrap();
    let out = child.wait_with_output().unwrap();
    assert!(out.status.success(), "prover failed");
    let v: serde_json::Value = serde_json::from_slice(&out.stdout).unwrap();
    let (a, b, c) = veiled_solana_spike_native::convert_proof(&v["proof"]);
    let mut proof = [0u8; 256];
    proof[..64].copy_from_slice(&a);
    proof[64..192].copy_from_slice(&b);
    proof[192..].copy_from_slice(&c);
    let p = |k: &str| veiled_solana_spike_native::be32(v["public"][k].as_str().unwrap());
    Proved { proof, root: p("root"), nf1: p("nullifier1"), nf2: p("nullifier2"), change: p("change_commitment"), public: v["public"].clone() }
}

pub fn transact_data(p: &Proved, a: &Action) -> Vec<u8> {
    let mut d = disc("global", "transact");
    d.extend_from_slice(&p.nf1);
    d.extend_from_slice(&p.nf2);
    d.extend_from_slice(&p.proof);
    d.extend_from_slice(&p.root);
    d.extend_from_slice(&p.change);
    d.extend_from_slice(&a.out_amount.to_le_bytes());
    d.push(a.action);
    d.push(a.side);
    d.extend_from_slice(&a.min_output.to_le_bytes());
    d.extend_from_slice(&a.fee.to_le_bytes());
    d.extend_from_slice(&a.new_owner_blind);
    d.extend_from_slice(&(a.new_memo.len() as u32).to_le_bytes());
    d.extend_from_slice(&a.new_memo);
    d.extend_from_slice(&(a.change_memo.len() as u32).to_le_bytes());
    d.extend_from_slice(&a.change_memo);
    d
}
