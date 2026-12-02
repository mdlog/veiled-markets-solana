//! Tree rollover (§12 F-02 / F-03): `advance_tree` rules, spending notes of a closed tree, input-tree vs active-tree
//! accounts, and the root check against the input tree's ring only.
use veiled_tests::*;

/// Pretends tree `id` holds `next_index` leaves (roots and frontier unchanged), so a rollover is allowed. Returns the
/// real value, to restore after the rollover: a closed tree never receives another leaf, so its host mirror stays
/// exact.
fn pretend_nearly_full(env: &mut Env, id: u32, next_index: u64) -> u64 {
    let mut t = env.tree_of(id);
    let real = t.next_index;
    t.next_index = next_index;
    env.write_tree(&t);
    real
}

fn restore(env: &mut Env, id: u32, next_index: u64) {
    let mut t = env.tree_of(id);
    t.next_index = next_index;
    env.write_tree(&t);
}

fn advance_once(env: &mut Env, id: u32, steps: usize) -> Res {
    let r = env.relayer.insecure_clone();
    let ixs: Vec<Instruction> = (0..steps).map(|_| env.advance_tree_ix(&r.pubkey(), id)).collect();
    env.send(&ixs, &[&r])
}

#[test]
fn bootstrap_creates_tree_0_in_seven_steps() {
    let mut env = Env::boot();
    let p = env.default_params();
    ok(env.initialize(p));
    assert_eq!(env.advance_steps(0), 7);
    // Only tree 0 can be bootstrapped; tree 1 needs an initialized tree 0.
    assert_veiled_err(advance_once(&mut env, 1, 1), VeiledError::TreeMismatch);
    // Partial progress is kept (anyone may continue it): 3 steps, then the rest.
    ok(advance_once(&mut env, 0, 3));
    let a = env.svm.get_account(&tree_pda(0)).unwrap();
    assert_eq!((a.owner, a.data.len()), (VEILED, 3 * TREE_GROWTH_STEP));
    assert!(a.data.iter().all(|&b| b == 0), "not initialized before full size");
    assert_eq!(a.lamports, env.svm.minimum_balance_for_rent_exemption(3 * TREE_GROWTH_STEP));
    assert_eq!(env.advance_steps(0), 4);
    // More calls than needed in one transaction: the surplus are no-ops (race-safe keepers).
    let sent = ok(advance_once(&mut env, 0, 7));
    assert_eq!(decode_events::<events::TreeAdvanced>(&sent.meta.logs).len(), 1);
    env.trees.push(vec![]);
    let t = env.tree_of(0);
    assert_eq!((t.id, t.next_index, t.root_index), (0, 0, 0));
    assert_eq!(env.onchain_root(), tree_root(&[]));
    let a = env.svm.get_account(&tree_pda(0)).unwrap();
    assert_eq!(a.data.len(), TREE_ACCOUNT_SIZE);
    assert_eq!(a.lamports, env.svm.minimum_balance_for_rent_exemption(TREE_ACCOUNT_SIZE));
    println!("tree rent: {} lamports", a.lamports);
    // Done: a repeat is a no-op, not an error.
    ok(advance_once(&mut env, 0, 1));
    let w = env.new_wallet(10 * USDC);
    env.deposit(w, USDC).unwrap();
    env.check_invariants();
}

#[test]
fn rollover_only_near_full_and_only_to_the_next_id() {
    let mut env = Env::new();
    let w = env.new_wallet(100 * USDC);
    env.deposit(w, 10 * USDC).unwrap();
    assert_veiled_err(advance_once(&mut env, 1, 7), VeiledError::TreeNotFull);
    assert_veiled_err(advance_once(&mut env, 2, 7), VeiledError::TreeMismatch);
    // One pair short of the margin: still not allowed.
    let real = pretend_nearly_full(&mut env, 0, TREE_CAPACITY - ROLLOVER_MARGIN - 2);
    assert_veiled_err(advance_once(&mut env, 1, 7), VeiledError::TreeNotFull);
    // Exactly ROLLOVER_MARGIN free leaves: allowed.
    pretend_nearly_full(&mut env, 0, TREE_CAPACITY - ROLLOVER_MARGIN);
    // The tree account must be the PDA of the id.
    let r = env.relayer.insecure_clone();
    let mut ix = env.advance_tree_ix(&r.pubkey(), 1);
    ix.accounts[3].pubkey = tree_pda(2);
    assert_code(env.send(&[ix], &[&r]), 2006); // ConstraintSeeds
    // A pre-funded address (someone sent lamports to the next tree's PDA) does not block creation.
    env.svm.airdrop(&tree_pda(1), 1_000_000).unwrap();
    let payer0 = env.lamports(&r.pubkey());
    let sent = ok(env.advance_tree(1));
    restore(&mut env, 0, real);
    let rent = env.svm.minimum_balance_for_rent_exemption(TREE_ACCOUNT_SIZE);
    assert_eq!(env.lamports(&tree_pda(1)), rent);
    assert!(payer0 - env.lamports(&r.pubkey()) < rent, "the pre-funded lamports count towards the rent");
    let ev = decode_events::<events::TreeAdvanced>(&sent.meta.logs);
    assert_eq!(ev.len(), 1);
    assert_eq!(ev[0].tree, 1);
    assert_eq!(env.config().active_tree, 1);
    assert_eq!(env.tree_of(1).id, 1);
    // Tree 0 keeps its state (closed); tree 1 is empty.
    assert_eq!(env.root_of(1), tree_root(&[]));
    // Already active: no-op; the id after it is not allowed yet.
    ok(advance_once(&mut env, 1, 2));
    assert_veiled_err(advance_once(&mut env, 2, 7), VeiledError::TreeNotFull);
    assert_veiled_err(advance_once(&mut env, 0, 1), VeiledError::TreeMismatch);
    env.check_invariants();
    println!("advance_tree x7: CU {:?}, tx {} B", sent.cu, sent.size);
}

#[test]
fn notes_of_a_closed_tree_stay_spendable() {
    let mut env = Env::new();
    let alice = env.new_wallet(10_000 * USDC);
    let a1 = env.deposit(alice, 100 * USDC).unwrap();
    let a2 = env.deposit(alice, 50 * USDC).unwrap();
    let m = env.market(7);
    let old_root = env.onchain_root();
    env.roll_over();
    assert_eq!(env.active_tree(), 1);
    // New activity only touches tree 1; tree 0 is frozen with its final root.
    let bob = env.new_wallet(1_000 * USDC);
    for _ in 0..3 {
        env.deposit(bob, USDC).unwrap();
    }
    assert_eq!(env.root_of(0), old_root);
    assert_eq!(env.notes[a1].tree, 0);

    // A BUY from a tree-0 note: input_tree = tree 0, the new leaves go into tree 1.
    let p = env.prepare(&Spend::new(alice, vec![a1], ACTION_BUY, YES, Some(m), 20 * USDC));
    assert_eq!((p.args.tree_id, p.args.root), (0, old_root));
    let acc = env.transact_accounts(&p);
    assert_eq!((acc.input_tree, acc.tree), (tree_pda(0), tree_pda(1)));
    let sent = ok(env.submit(&p));
    let lv = &cpi_events::<events::Leaves>(&sent)[0];
    assert_eq!(lv.tree, 1);
    assert_eq!(env.notes.last().unwrap().tree, 1);

    // The change and the shares (tree 1) are spent with input tree = active tree: the same account in both slots.
    let change = *env.unspent(alice, (KIND_BALANCE, USDC_ASSET, 0)).iter().find(|&&i| env.notes[i].tree == 1).unwrap();
    let p = env.prepare(&Spend::new(alice, vec![change], ACTION_WITHDRAW, 0, None, env.notes[change].amount));
    assert_eq!(p.args.tree_id, 1);
    ok(env.submit(&p));
    // The second tree-0 note exits directly.
    let p = env.prepare(&Spend::new(alice, vec![a2], ACTION_WITHDRAW, 0, None, 50 * USDC));
    ok(env.submit(&p));
    env.check_invariants();
}

#[test]
fn root_is_checked_against_the_input_tree_only() {
    // A's request: a valid root of tree 0 submitted after the rollover passes with input_tree = tree 0, and fails
    // with TreeMismatch / UnknownRoot when tree 1 is named. tree_id is not in the ext hash (circuits/NOTES.md #7), so
    // only the account checks bind it.
    let mut env = Env::new();
    let alice = env.new_wallet(1_000 * USDC);
    let n = env.deposit(alice, 100 * USDC).unwrap();
    let p = env.prepare(&Spend::new(alice, vec![n], ACTION_WITHDRAW, 0, None, 100 * USDC));
    env.roll_over();
    let bob = env.new_wallet(1_000 * USDC);
    env.deposit(bob, USDC).unwrap();
    let key = env.wallets[alice].key();
    let r = env.relayer.insecure_clone();
    let send = |env: &mut Env, q: &Prepared, acc: veiled::accounts::Transact| {
        let att = env.attestation_ix(&key, env.now() + 60);
        let ix = env.transact_ix_with(q.nf1, q.nf2, q.args.clone(), acc);
        env.send(&[att, ix], &[&r])
    };
    // input_tree = tree 1 and tree_id = 1: tree 1 never had this root.
    let mut q = p.clone();
    q.args.tree_id = 1;
    let acc = env.transact_accounts(&q);
    assert_eq!(acc.input_tree, tree_pda(1));
    assert_veiled_err(send(&mut env, &q, acc), VeiledError::UnknownRoot);
    // tree_id = 0 but the tree-1 account passed as input_tree.
    let mut acc = env.transact_accounts(&p);
    acc.input_tree = tree_pda(1);
    assert_veiled_err(send(&mut env, &p, acc), VeiledError::TreeMismatch);
    // tree_id = 1 with the tree-0 account.
    let mut acc = env.transact_accounts(&q);
    acc.input_tree = tree_pda(0);
    assert_veiled_err(send(&mut env, &q, acc), VeiledError::TreeMismatch);
    // The closed tree as the insert target.
    let mut acc = env.transact_accounts(&p);
    acc.tree = tree_pda(0);
    assert_veiled_err(send(&mut env, &p, acc), VeiledError::TreeMismatch);
    // Not a tree at all (Config: another Veiled account), or an unknown address.
    let mut acc = env.transact_accounts(&p);
    acc.input_tree = CONFIG_ADDRESS;
    assert!(send(&mut env, &p, acc).is_err());
    let mut acc = env.transact_accounts(&p);
    acc.input_tree = tree_pda(5);
    assert!(send(&mut env, &p, acc).is_err());
    assert!(!env.exists(&nullifier_pda(&p.nf1)));
    // The honest submission: input_tree = tree 0.
    let sent = ok(env.submit(&p));
    assert_eq!(cpi_events::<events::Leaves>(&sent)[0].tree, 1);
    env.check_invariants();
}

#[test]
fn deposit_needs_the_active_tree() {
    let mut env = Env::new();
    let w = env.new_wallet(100 * USDC);
    env.deposit(w, USDC).unwrap();
    env.roll_over();
    let key = env.wallets[w].key();
    let att = env.attestation_ix(&key, env.now() + 60);
    let mut ix = env.deposit_ix(&key, env.wallet_usdc(w), USDC, random_field(), vec![]);
    assert_eq!(ix.accounts[2].pubkey, tree_pda(1));
    ix.accounts[2].pubkey = tree_pda(0);
    let kp = env.wallets[w].kp.insecure_clone();
    assert_veiled_err(env.send(&[att, ix], &[&kp]), VeiledError::TreeMismatch);
    let (_, sent) = env.deposit_with(w, USDC, random_field()).unwrap();
    assert_eq!(cpi_events::<events::Deposited>(&sent)[0].tree, 1);
    env.check_invariants();
}
