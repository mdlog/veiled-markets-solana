import { readFileSync } from 'node:fs';
import { PublicKey } from '@solana/web3.js';
import BN from 'bn.js';
import { describe, expect, it } from 'vitest';
import { MissingAccountError, VeiledProgram } from '../src/veiled/program.js';
import { FIX_MARKET, PROGRAM_ID, fx } from './helpers/fixtures.js';
import { accountData, coder, program } from './helpers/program.js';

const b32 = (h: string) => [...Buffer.from(h, 'hex')];
const leaves = (t: any) => ({
  tree: 0,
  index: new BN(t.insert.index),
  nf1: b32(t.nf1Hex),
  nf2: b32(t.nf2Hex),
  left: b32(t.insert.leftHex),
  right: b32(t.insert.rightHex),
  action: t.action,
  market: new PublicKey(FIX_MARKET),
  side: t.side,
  minted_amount: new BN(t.minted?.assumedAmount ?? 0),
  root: b32(BigInt(t.insert.rootAfter).toString(16).padStart(64, '0')),
  memo_a: Buffer.from(t.args.change_memo, 'hex'),
  memo_b: Buffer.from(t.args.new_memo, 'hex'),
});

describe('VeiledProgram (IDL-driven)', () => {
  it('pins the transact account order: 30 accounts, the four venue accounts (NEAR-PORT §2.2) at 24–27', () => {
    const accts = program.instructionAccounts('transact')!;
    const rows = accts.map((a) => [a.name, !!a.writable, !!a.signer, !!a.optional].join(':'));
    expect(rows).toEqual([
      'relayer:true:true:false', 'config:false:false:false', 'tree:true:false:false', 'input_tree:false:false:false',
      'nullifier1:true:false:false', 'nullifier2:true:false:false', 'authority:true:false:false', 'pool_usdc:true:false:false',
      'treasury_usdc:true:false:false', 'token_program:false:false:false', 'system_program:false:false:false',
      'record:true:false:true', 'pool_yes:true:false:true', 'pool_no:true:false:true', 'pm_amm_program:false:false:true',
      'market:true:false:true', 'collateral_mint:false:false:true', 'yes_mint:true:false:true', 'no_mint:true:false:true',
      'market_vault:true:false:true', 'dao_usdc:true:false:true', 'creator_usdc:true:false:true', 'recipient_usdc:true:false:true',
      'instructions:false:false:true',
      'venue_market:true:false:true', 'venue_program:false:false:true', 'venue_config:true:false:true', 'venue_vault:true:false:true',
      'event_authority:false:false:false', 'program:false:false:false',
    ]);
  });

  it("loads B's IDL from the SDK (compiled in, no run-time path) with the fixed program id", () => {
    const shipped = VeiledProgram.load(PROGRAM_ID);
    expect(shipped.idlSource).toBe('sdk');
    const committed = new URL('../../../solana/idl/veiled.json', import.meta.url);
    // The SDK copy must be the program's generated IDL (what the service runs with in production).
    expect(shipped.idl).toEqual(JSON.parse(readFileSync(committed, 'utf8')));
    // VEILED_IDL_PATH overrides it (a newer anchor build); a wrong path is an error, not a silent fallback.
    expect(VeiledProgram.load(PROGRAM_ID, committed.pathname).idlSource).toBe('file');
    expect(() => VeiledProgram.load(PROGRAM_ID, '/nonexistent/veiled.json')).toThrow(/VEILED_IDL_PATH/);
    expect(program.idl.instructions.map((i) => i.name)).toContain('transact');
    expect(program.programId.toBase58()).toBe(fx.placeholders.programId.base58);
  });

  it('round-trips the transact instruction and recovers the nullifiers', () => {
    const t = fx.transacts.SELL;
    const a = t.args;
    const ix = program.buildInstruction(
      'transact',
      {
        relayer: PublicKey.unique(), config: program.configPda, tree: program.treeAddress(1), input_tree: program.treeAddress(0),
        nullifier1: program.nullifierPda(Buffer.from(t.nf1Hex, 'hex')), nullifier2: program.nullifierPda(Buffer.from(t.nf2Hex, 'hex')),
        authority: program.authorityPda, pool_usdc: program.poolUsdcPda, treasury_usdc: program.treasuryUsdcPda,
        record: PublicKey.unique(), pool_yes: PublicKey.unique(), pool_no: PublicKey.unique(),
        pm_amm_program: PublicKey.unique(), market: new PublicKey(FIX_MARKET), collateral_mint: PublicKey.unique(),
        yes_mint: PublicKey.unique(), no_mint: PublicKey.unique(), market_vault: PublicKey.unique(), dao_usdc: PublicKey.unique(),
        creator_usdc: PublicKey.unique(), instructions_sysvar: PublicKey.unique(), token_program: PublicKey.unique(), system_program: PublicKey.unique(),
      },
      {
        nf1: b32(t.nf1Hex), nf2: b32(t.nf2Hex),
        args: {
          proof: b32(a.proof), root: b32(a.root), tree_id: a.tree_id, change_commitment: b32(a.change_commitment), out_amount: new BN(a.out_amount),
          action: a.action, side: a.side, min_output: new BN(a.min_output), fee: new BN(a.fee), mint_owner_blind: b32(a.mint_owner_blind),
          reveal_origin: a.reveal_origin, origin_out: b32(a.origin_out), valid_until: new BN(a.valid_until),
          recipient: new PublicKey(a.recipient), new_memo: Buffer.from(a.new_memo, 'hex'), change_memo: Buffer.from(a.change_memo, 'hex'),
        },
      },
    );
    expect(ix.keys[0].isSigner).toBe(true);
    // recipient_usdc is optional and was not supplied: Anchor's None sentinel = the program id, read-only.
    const sentinel = ix.keys.find((k) => k.pubkey.equals(program.programId))!;
    expect(sentinel.isWritable).toBe(false);
    expect(program.decodeTransactNullifiers(ix.data)).toEqual([t.nf1Hex, t.nf2Hex]);
    // §12 F-02: the active tree (mut) is followed by the proof's tree (read-only).
    const names = program.instructionAccounts('transact')!.map((x) => x.name);
    expect(names.slice(2, 4)).toEqual(['tree', 'input_tree']);
    expect(ix.keys[2]).toMatchObject({ pubkey: program.treeAddress(1), isWritable: true });
    expect(ix.keys[3]).toMatchObject({ pubkey: program.treeAddress(0), isWritable: false });
    expect(ix.keys[names.indexOf('treasury_usdc')].pubkey.equals(program.treasuryUsdcPda)).toBe(true);
    // #[event_cpi]: the event authority PDA and the program itself close the list, filled without being passed.
    const [authority] = PublicKey.findProgramAddressSync([Buffer.from('__event_authority')], program.programId);
    expect(program.eventAuthorityPda.equals(authority)).toBe(true);
    expect(ix.keys.at(-2)).toMatchObject({ pubkey: authority, isSigner: false, isWritable: false });
    expect(ix.keys.at(-1)!.pubkey.equals(program.programId)).toBe(true);
  });

  it('refuses to build an instruction with a required account missing', () => {
    expect(() => program.buildInstruction('register_market', {}, {})).toThrow(MissingAccountError);
  });

  it('decodes Config, MarketRecord and the Tree ring (newest root first)', async () => {
    const pk = () => PublicKey.unique();
    const cfg = await accountData('Config', {
      version: 2, cluster: 1, bump: 255, authority_bump: 254,
      admin: pk(), pending_admin: PublicKey.default, guardian: pk(), screening_signer: pk(), usdc_mint: pk(), pmamm_program: pk(),
      dao_usdc: pk(), authority: pk(), pool_usdc: pk(), treasury_usdc: pk(), active_tree: 3, min_fee: new BN(50_000), max_fee: new BN(400_000),
      min_deposit: new BN(1_000_000), max_deposit: new BN(1_000_000_000), wallet_cap_24h: new BN(5_000_000_000), tvl_cap: new BN(100_000_000_000),
      max_buy_bps: 500, attestation_max_ttl: new BN(900), deposits_paused: true,
      pending_eta: new BN(0), pending: { screening_signer: null, attestation_max_ttl: null, min_fee: null, max_fee: null },
    });
    const c = program.decodeConfig(cfg);
    expect(c).toMatchObject({ minFee: 50_000n, maxFee: 400_000n, minDeposit: 1_000_000n, maxBuyBps: 500, activeTree: 3, depositsPaused: true, cluster: 1, tvl: null });
    expect(c).not.toHaveProperty('tree');
    expect(program.activeTreeAddress(c).equals(program.treeAddress(3))).toBe(true);

    const rec = await accountData('MarketRecord', {
      market: new PublicKey(FIX_MARKET), market_id: new BN(7), yes_mint: pk(), no_mint: pk(), pool_yes: pk(), pool_no: pk(),
      curated: true, listed: false, settled: true, winning_side: 2, bump: 250,
    });
    const r = program.decodeMarketRecord(rec);
    expect(r).toMatchObject({ market: FIX_MARKET, marketId: 7n, curated: true, listed: false, settled: true, winningSide: 2 });

    // B's zero-copy Tree (state.rs): next_index u64 | root_index u64 | id u32 | pad 4 | filled[20][32] | zeros[21][32]
    // | roots[2048][32] = 66,880 bytes.
    const rootsAt = 8 + 8 + 8 + 4 + 4 + 640 + 672;
    const tree = Buffer.alloc(program.accountSpace('Tree'));
    expect(tree.length).toBe(rootsAt + 2048 * 32);
    Buffer.from(program.accountDiscriminator('Tree')).copy(tree, 0);
    tree.writeBigUInt64LE(4n, 8);
    tree.writeBigUInt64LE(1n, 16);
    tree.writeUInt32LE(2, 24);
    tree.fill(1, rootsAt, rootsAt + 32);
    tree.fill(2, rootsAt + 32, rootsAt + 64);
    const ti = program.decodeTree(tree);
    expect(ti).toMatchObject({ id: 2, nextIndex: 4, capacity: 2 ** 20 });
    expect(ti.roots).toEqual(['02'.repeat(32), '01'.repeat(32)]);
    // A tree still being grown by advance_tree (shorter than the full size) is not a tree yet.
    expect(() => program.decodeTree(tree.subarray(0, 30_720))).toThrow();
  });

  it('decodes the timelocked change in Config.pending (§12 F-04): null while pending_eta is 0, None as null', async () => {
    const pk = () => PublicKey.unique();
    const signer = pk();
    const base = {
      version: 2, cluster: 1, bump: 255, authority_bump: 254,
      admin: pk(), pending_admin: PublicKey.default, guardian: pk(), screening_signer: pk(), usdc_mint: pk(), pmamm_program: pk(),
      dao_usdc: pk(), authority: pk(), pool_usdc: pk(), treasury_usdc: pk(), active_tree: 0, min_fee: new BN(10_000), max_fee: new BN(200_000),
      min_deposit: new BN(1_000_000), max_deposit: new BN(1_000_000_000), wallet_cap_24h: new BN(5_000_000_000), tvl_cap: new BN(100_000_000_000),
      max_buy_bps: 1_000, attestation_max_ttl: new BN(900), deposits_paused: false,
    };
    const change = { screening_signer: signer, attestation_max_ttl: null, min_fee: null, max_fee: new BN(500_000) };
    const pending = program.decodeConfig(await accountData('Config', { ...base, pending_eta: new BN(1_796_300_000), pending: change }));
    expect(pending.pending).toEqual({ eta: 1_796_300_000, screeningSigner: signer.toBase58(), attestationMaxTtl: null, minFee: null, maxFee: 500_000n });
    // pending_eta 0 is the program's "nothing pending" (state.rs), whatever `pending` holds.
    expect(program.decodeConfig(await accountData('Config', { ...base, pending_eta: new BN(0), pending: change })).pending).toBeNull();
  });

  it('tree rollover interface (§12 F-02): one PDA per id, sizes and limits from the IDL', () => {
    expect(program.multiTree).toBe(true);
    const le = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
    for (const id of [0, 1, 70_000]) {
      expect(program.treeAddress(id).equals(PublicKey.findProgramAddressSync([Buffer.from('tree'), le(id)], program.programId)[0])).toBe(true);
    }
    expect(program.accountSpace('Tree')).toBe(program.constant('TREE_ACCOUNT_BYTES'));
    expect(program.constant('TREE_ACCOUNT_BYTES')).toBe(66_880);
    expect(program.constant('TREE_GROWTH_BYTES')).toBe(10_240);
    expect(program.constant('ROLLOVER_MARGIN')).toBe(131_072);
    expect(program.constant('MAX_VALID_FOR')).toBe(3_600);
    expect(program.constant('MAX_FEE_CEILING')).toBe(1_000_000);
    expect(program.proofBytes).toBe(128);
    const adv = program.instructionAccounts('advance_tree')!;
    expect(adv.map((a) => [a.name, !!a.signer, !!a.writable])).toEqual([
      ['payer', true, true], ['config', false, true], ['tree', false, false], ['next_tree', false, true], ['system_program', false, false],
    ]);
    expect(program.instructionAccounts('set_market_listed')!.map((a) => a.name)).toEqual(['admin', 'config', 'record']);
  });
});
