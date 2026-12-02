import { PublicKey } from '@solana/web3.js';
import BN from 'bn.js';
import { describe, expect, it } from 'vitest';
import { MissingAccountError } from '../src/veiled/program.js';
import { FIX_MARKET, fx } from './helpers/fixtures.js';
import { cpiEventData } from './helpers/chain-tx.js';
import { accountData, coder, eventData, legacyProgram, program, txLogs } from './helpers/program.js';

const b32 = (h: string) => [...Buffer.from(h, 'hex')];
const leaves = (t: any) => ({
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
  it("loads B's IDL (solana/idl/veiled.json) with the fixed program id", () => {
    expect(program.idlSource).toBe('file');
    expect(program.idl.instructions.map((i) => i.name)).toContain('transact');
    expect(program.programId.toBase58()).toBe(fx.placeholders.programId.base58);
  });

  it('decodes our events from logs and ignores Program data logged by a CPI callee', () => {
    const t = fx.transacts.BUY;
    const ours = eventData('Leaves', leaves(t));
    const forged = eventData('Leaves', { ...leaves(t), index: new BN(999) });
    const { events, truncated } = program.eventsFromLogs(txLogs([ours], { forgedByCpi: [forged] }));
    expect(truncated).toBe(false);
    expect(events).toHaveLength(1);
    const e = events[0] as any;
    expect(e.name).toBe('Leaves');
    expect(e.index).toBe(t.insert.index);
    expect(e.left).toBe(t.insert.leftHex);
    expect(e.right).toBe(t.insert.rightHex);
    expect(e.mintedAmount).toBe(BigInt(t.minted.assumedAmount));
    expect(e.memoB).toBe(t.args.new_memo);
    expect(e.market).toBe(FIX_MARKET);
  });

  it('round-trips the transact instruction and recovers the nullifiers', () => {
    const t = fx.transacts.SELL;
    const a = t.args;
    const ix = program.buildInstruction(
      'transact',
      {
        relayer: PublicKey.unique(), config: program.configPda, tree: program.treePda,
        nullifier1: program.nullifierPda(Buffer.from(t.nf1Hex, 'hex')), nullifier2: program.nullifierPda(Buffer.from(t.nf2Hex, 'hex')),
        authority: program.authorityPda, pool_usdc: program.poolUsdcPda, fee_recipient: PublicKey.unique(),
        record: PublicKey.unique(), pool_yes: PublicKey.unique(), pool_no: PublicKey.unique(),
        pm_amm_program: PublicKey.unique(), market: new PublicKey(FIX_MARKET), collateral_mint: PublicKey.unique(),
        yes_mint: PublicKey.unique(), no_mint: PublicKey.unique(), market_vault: PublicKey.unique(), dao_usdc: PublicKey.unique(),
        creator_usdc: PublicKey.unique(), instructions_sysvar: PublicKey.unique(), token_program: PublicKey.unique(), system_program: PublicKey.unique(),
      },
      {
        nf1: b32(t.nf1Hex), nf2: b32(t.nf2Hex),
        args: {
          proof: b32(a.proof), root: b32(a.root), change_commitment: b32(a.change_commitment), out_amount: new BN(a.out_amount),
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
    // #[event_cpi]: the event authority PDA and the program itself close the list, filled without being passed.
    expect(program.emitsCpiEvents).toBe(true);
    expect(legacyProgram.emitsCpiEvents).toBe(false);
    const [authority] = PublicKey.findProgramAddressSync([Buffer.from('__event_authority')], program.programId);
    expect(program.eventAuthorityPda.equals(authority)).toBe(true);
    expect(ix.keys.at(-2)).toMatchObject({ pubkey: authority, isSigner: false, isWritable: false });
    expect(ix.keys.at(-1)!.pubkey.equals(program.programId)).toBe(true);
  });

  it('decodes an emit_cpi! payload (EVENT_IX_TAG ‖ discriminator ‖ borsh) with the spent pair', () => {
    const t = fx.transacts.BUY;
    const e = program.eventFromCpiData(cpiEventData('Leaves', leaves(t))) as any;
    expect(e).toMatchObject({ name: 'Leaves', index: t.insert.index, nf1: t.nf1Hex, nf2: t.nf2Hex, left: t.insert.leftHex });
    expect(program.eventFromCpiData(Buffer.from(eventData('Leaves', leaves(t)), 'base64'))).toBeNull(); // no tag
  });

  it('refuses to build an instruction with a required account missing', () => {
    expect(() => program.buildInstruction('register_market', {}, {})).toThrow(MissingAccountError);
  });

  it('decodes Config, MarketRecord and the Tree ring (newest root first)', async () => {
    const pk = () => PublicKey.unique();
    const cfg = await accountData('Config', {
      version: 2, cluster: 1, bump: 255, authority_bump: 254,
      admin: pk(), pending_admin: PublicKey.default, guardian: pk(), screening_signer: pk(), usdc_mint: pk(), pmamm_program: pk(),
      dao_usdc: pk(), tree: pk(), authority: pk(), pool_usdc: pk(), treasury_usdc: pk(), min_fee: new BN(50_000),
      max_deposit: new BN(1_000_000_000), wallet_cap_24h: new BN(5_000_000_000), tvl_cap: new BN(100_000_000_000), tvl: new BN(42),
      attestation_max_ttl: new BN(900), deposits_paused: true,
      // provisional-IDL-only names are ignored by B's coder
    });
    const c = program.decodeConfig(cfg);
    expect(c.minFee).toBe(50_000n);
    expect(c.depositsPaused).toBe(true);
    expect(c.cluster).toBe(1);

    const rec = await accountData('MarketRecord', {
      market: new PublicKey(FIX_MARKET), market_id: new BN(7), yes_mint: pk(), no_mint: pk(), pool_yes: pk(), pool_no: pk(),
      curated: true, listed: false, settled: true, winning_side: 2, bump: 250,
    });
    const r = program.decodeMarketRecord(rec);
    expect(r).toMatchObject({ market: FIX_MARKET, marketId: 7n, curated: true, listed: false, settled: true, winningSide: 2 });

    // B's zero-copy Tree (state.rs): next_index u64 | root_index u64 | filled[20][32] | zeros[21][32] | roots[128][32].
    const rootsAt = 8 + 8 + 8 + 640 + 672;
    const tree = Buffer.alloc(rootsAt + 4096);
    Buffer.from(program.accountDiscriminator('Tree')).copy(tree, 0);
    tree.writeBigUInt64LE(4n, 8);
    tree.writeBigUInt64LE(1n, 16);
    tree.fill(1, rootsAt, rootsAt + 32);
    tree.fill(2, rootsAt + 32, rootsAt + 64);
    const ti = program.decodeTree(tree);
    expect(ti.nextIndex).toBe(4);
    expect(ti.roots).toEqual(['02'.repeat(32), '01'.repeat(32)]);
    expect(coder.accounts.size('Tree')).toBeGreaterThan(4000);
  });
});
