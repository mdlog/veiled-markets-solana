// packages/sdk/src/program checked against the generated IDL through @anchor-lang/core (an independent encoder and
// account resolver), against web3.js (Ed25519 layout, v0 compilation) and against the sizes the Rust/LiteSVM suite
// measured on the real program (solana/tests/tests/perf.rs).
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { BN, BorshCoder, Program, type Idl } from '@anchor-lang/core';
import { ed25519 } from '@noble/curves/ed25519';
import {
  AddressLookupTableAccount, Connection, Ed25519Program, Keypair, PublicKey, type TransactionInstruction,
} from '@solana/web3.js';
import { describe, expect, it } from 'vitest';
import type { TransactArgs } from '../../packages/sdk/src/wallet.js';
import { VENUE_PROGRAM_ID } from '../../packages/sdk/src/constants.js';
import { decodeEvidenceItem, decodeEvidencePot, evidenceItemAddress, evidenceItemId, evidencePotAddress } from '../../packages/sdk/src/venue/evidence.js';
import { marketPda as venueMarketPda, vaultPda as venueVaultPda, venueConfigPda } from '../../packages/sdk/src/venue/ids.js';
import {
  ERRORS, EVENT_IX_TAG, IDL, INSTRUCTIONS_SYSVAR_ID, PACKET_BYTES, PMAMM_PROGRAM_ID, PROGRAM_ID, SYSTEM_PROGRAM_ID,
  TOKEN_PROGRAM_ID, acceptedScreeningSigners, associatedTokenAddress, authorityPda, configPda, decodeConfig, decodeDepositor, decodeEvent,
  decodeEventInstruction, decodeMarketRecord, decodeTree, depositorPda, errorName, eventAuthorityPda,
  eventsFromTransaction, globalLookupTableAddresses, ix, marketAccounts, marketLookupTableAddresses, marketRecordPda,
  nullifierPda, parseCpiEvents, parseEvents, pmammMarketPda, poolUsdcPda, positionPda, screenMessage,
  screeningInstruction, transactInstructions, transactTransaction, transactionSize, treasuryPda, treePda,
  VENUE_IDL, venueLookupTableAddresses,
} from '../../packages/sdk/src/program/index.js';

const fixtures = JSON.parse(readFileSync(new URL('../../circuits/fixtures/v2.json', import.meta.url), 'utf8'));
const hex = (h: string) => Uint8Array.from(Buffer.from(h, 'hex'));
const arr = (b: Uint8Array) => Array.from(b);
const bn = (x: bigint) => new BN(x.toString());
const key = (i: number) => new PublicKey(Uint8Array.from({ length: 32 }, (_, j) => (i * 31 + j * 7 + 1) & 0xff));
const anchor = new Program(IDL as unknown as Idl, { connection: new Connection('http://127.0.0.1:1') } as never);
// Anchor's coder over the raw IDL: type/account names and fields exactly as the program declares them (snake_case).
const coder = new BorshCoder(IDL as unknown as Idl);
const PROG = new PublicKey(PROGRAM_ID);

/** A fixture's transact args in A's camelCase TransactArgs shape (wallet.withProof output). */
function fixtureArgs(name: string, memoBytes?: number): { nf1: Uint8Array; nf2: Uint8Array; args: TransactArgs } {
  const t = fixtures.transacts[name];
  const a = t.args;
  // memoBytes: replace the memos with memoBytes-long ones, as the relayer sees them (WITHDRAW mints nothing: no new memo).
  const memo = (h: string, isNew = false) =>
    memoBytes === undefined ? hex(h) : Uint8Array.from({ length: isNew && a.action === 4 ? 0 : memoBytes }, (_, i) => i);
  return {
    nf1: hex(t.nf1Hex),
    nf2: hex(t.nf2Hex),
    args: {
      proof: hex(a.proof),
      root: hex(a.root),
      treeId: a.tree_id,
      changeCommitment: hex(a.change_commitment),
      outAmount: BigInt(a.out_amount),
      action: a.action,
      side: a.side,
      minOutput: BigInt(a.min_output),
      fee: BigInt(a.fee),
      mintOwnerBlind: hex(a.mint_owner_blind),
      revealOrigin: a.reveal_origin,
      originOut: hex(a.origin_out),
      validUntil: BigInt(a.valid_until),
      recipient: hex(a.recipientHex),
      newMemo: memo(a.new_memo, true),
      changeMemo: memo(a.change_memo),
    },
  };
}

/** Anchor's (camelCase) encoding of TransactArgs. */
const anchorArgs = (a: TransactArgs) => ({
  proof: arr(a.proof),
  root: arr(a.root),
  treeId: a.treeId,
  changeCommitment: arr(a.changeCommitment),
  outAmount: bn(a.outAmount),
  action: a.action,
  side: a.side,
  minOutput: bn(a.minOutput),
  fee: bn(a.fee),
  mintOwnerBlind: arr(a.mintOwnerBlind),
  revealOrigin: a.revealOrigin,
  originOut: arr(a.originOut),
  validUntil: bn(a.validUntil),
  recipient: new PublicKey(a.recipient),
  newMemo: Buffer.from(a.newMemo),
  changeMemo: Buffer.from(a.changeMemo),
});

function sameIx(ours: TransactionInstruction, theirs: TransactionInstruction) {
  expect(ours.programId.toBase58()).toBe(theirs.programId.toBase58());
  expect(ours.keys.map((k) => [k.pubkey.toBase58(), k.isSigner, k.isWritable])).toEqual(
    theirs.keys.map((k) => [k.pubkey.toBase58(), k.isSigner, k.isWritable]),
  );
  expect(Buffer.from(ours.data).toString('hex')).toBe(Buffer.from(theirs.data).toString('hex'));
}

const usdc = key(1);
const daoUsdc = key(2);
const relayer = key(3);
const market = pmammMarketPda(7n);
const m = marketAccounts(market);
const creatorUsdc = key(5);

describe('addresses', () => {
  it('fixed PDAs equal the addresses the program pins (IDL)', () => {
    const fixed = new Map<string, string>();
    for (const i of IDL.instructions) for (const a of i.accounts as readonly { name: string; address?: string }[]) if (a.address) fixed.set(a.name, a.address);
    expect(PROGRAM_ID).toBe('DUq696n6cmdxBbsggBAz83792mAwGZ3RAdEY7bj9Ss4i');
    expect(fixed.get('config')).toBe(configPda().toBase58());
    expect(fixed.has('tree')).toBe(false); // one PDA per tree id
    const le = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
    for (const id of [0, 1, 258, 0xffff_ffff]) {
      expect(treePda(id).toBase58()).toBe(PublicKey.findProgramAddressSync([Buffer.from('tree'), le(id)], PROG)[0].toBase58());
    }
    expect(() => treePda(-1)).toThrow();
    expect(() => treePda(2 ** 32)).toThrow();
    expect(fixed.get('authority')).toBe(authorityPda().toBase58());
    expect(fixed.get('pool_usdc')).toBe(poolUsdcPda().toBase58());
    expect(fixed.get('treasury_usdc')).toBe(treasuryPda().toBase58());
    expect(treasuryPda().toBase58()).toBe('CpNd5VxBvNnvbmF4wGQiZgN2uyc9m2TNCiLPM6jLgw85');
    expect(fixed.get('pm_amm_program')).toBe(PMAMM_PROGRAM_ID);
    expect(fixed.get('instructions')).toBe(INSTRUCTIONS_SYSVAR_ID);
    expect(eventAuthorityPda().toBase58()).toBe(PublicKey.findProgramAddressSync([Buffer.from('__event_authority')], PROG)[0].toBase58());
  });

  it('ATA, market and nullifier derivations', () => {
    const owner = Keypair.generate().publicKey;
    const [ata] = PublicKey.findProgramAddressSync(
      [owner.toBytes(), new PublicKey(TOKEN_PROGRAM_ID).toBytes(), usdc.toBytes()],
      new PublicKey('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL'),
    );
    expect(associatedTokenAddress(owner, usdc).equals(ata)).toBe(true);
    expect(m.record.equals(marketRecordPda(market))).toBe(true);
    expect(m.poolYes.equals(positionPda(market, 1))).toBe(true);
    expect(() => positionPda(market, 0)).toThrow();
    expect(() => nullifierPda(new Uint8Array(31))).toThrow();
    const id = Buffer.alloc(8);
    id.writeBigUInt64LE(7n);
    expect(market.equals(PublicKey.findProgramAddressSync([Buffer.from('market'), id], new PublicKey(PMAMM_PROGRAM_ID))[0])).toBe(true);
  });

  it('error table comes from the IDL', () => {
    expect(ERRORS.InvalidProof).toBe(6000);
    expect(ERRORS.NullifierSpent).toBeGreaterThan(6000);
    expect(errorName(ERRORS.AmountTooSmall as number)?.name).toBe('AmountTooSmall');
    expect(errorName(1)).toBeNull();
  });
});

describe('instruction builders match Anchor (IDL) encoding and account resolution', () => {
  it('discriminators are sha256("global:<name>")[..8]', () => {
    for (const i of IDL.instructions) {
      const d = createHash('sha256').update(`global:${i.name}`).digest().subarray(0, 8);
      expect(arr(ix.discriminator(i.name as ix.InstructionName))).toEqual(arr(d));
    }
  });

  it('transact: BUY / SELL / REDEEM / WITHDRAW fixtures, input tree = active tree or an older one', async () => {
    for (const [name, activeTree] of [['BUY', 0], ['SELL', 0], ['REDEEM', 0], ['WITHDRAW', 0], ['WITHDRAW_BOB', 0], ['WITHDRAW', 3], ['BUY', 1]] as const) {
      const { nf1, nf2, args } = fixtureArgs(name);
      expect(args.proof.length).toBe(128);
      const withdraw = args.action === 4;
      const ours = ix.transact({
        relayer, usdcMint: usdc, activeTree, nf1, nf2, args,
        ...(withdraw ? {} : { market: { market, daoUsdc, creatorUsdc } }),
      });
      const accounts = {
        relayer, config: configPda(), tree: treePda(activeTree), inputTree: treePda(args.treeId), nullifier1: nullifierPda(nf1),
        nullifier2: nullifierPda(nf2), authority: authorityPda(), poolUsdc: poolUsdcPda(), treasuryUsdc: treasuryPda(),
        tokenProgram: TOKEN_PROGRAM_ID, systemProgram: SYSTEM_PROGRAM_ID,
        record: withdraw ? null : m.record, poolYes: withdraw ? null : m.poolYes, poolNo: withdraw ? null : m.poolNo,
        pmAmmProgram: withdraw ? null : PMAMM_PROGRAM_ID, market: withdraw ? null : market, collateralMint: withdraw ? null : usdc,
        yesMint: withdraw ? null : m.yesMint, noMint: withdraw ? null : m.noMint, marketVault: withdraw ? null : m.vault,
        daoUsdc: withdraw ? null : daoUsdc, creatorUsdc: withdraw ? null : creatorUsdc,
        recipientUsdc: withdraw ? associatedTokenAddress(args.recipient, usdc) : null,
        instructions: withdraw ? INSTRUCTIONS_SYSVAR_ID : null,
        venueMarket: null, venueProgram: null, venueConfig: null, venueVault: null,
        eventAuthority: eventAuthorityPda(), program: PROG,
      };
      const theirs = await anchor.methods.transact!(arr(nf1), arr(nf2), anchorArgs(args)).accountsStrict(accounts as never).instruction();
      sameIx(ours, theirs);
      // Anchor resolves the nullifier PDAs itself from the IDL seeds.
      const resolved = await anchor.methods.transact!(arr(nf1), arr(nf2), anchorArgs(args))
        .accountsPartial({ ...accounts, nullifier1: undefined, nullifier2: undefined } as never)
        .instruction();
      sameIx(ours, resolved);
      expect(ours.keys.length).toBe(30);
      // tree_id (u32 LE) follows root: data = disc 8 | nf1 32 | nf2 32 | proof 128 | root 32 | tree_id 4.
      expect(Buffer.from(ours.data).readUInt32LE(8 + 64 + 128 + 32)).toBe(args.treeId);
    }
  });

  it('transact rejects malformed requests', () => {
    const { nf1, nf2, args } = fixtureArgs('BUY');
    const base = { relayer, usdcMint: usdc, activeTree: 0, nf1, nf2 };
    expect(() => ix.transact({ ...base, args })).toThrow(/needs a market/);
    const w = fixtureArgs('WITHDRAW');
    expect(() => ix.transact({ ...base, args: w.args, market: { market, daoUsdc, creatorUsdc } })).toThrow(/no market/);
    expect(() => ix.transact({ ...base, args: { ...args, newMemo: new Uint8Array(97) }, market: { market, daoUsdc, creatorUsdc } })).toThrow(/memo/);
    expect(() => ix.transact({ ...base, args: { ...args, proof: new Uint8Array(256) }, market: { market, daoUsdc, creatorUsdc } })).toThrow(/proof/);
    expect(() => ix.transact({ ...base, args: { ...args, outAmount: -1n }, market: { market, daoUsdc, creatorUsdc } })).toThrow(/u64/);
    expect(() => ix.transact({ ...base, args: { ...args, treeId: -1 }, market: { market, daoUsdc, creatorUsdc } })).toThrow(/u32/);
  });

  it('deposit', async () => {
    const depositor = Keypair.generate().publicKey;
    const d = fixtures.deposits[0];
    const inner = hex(d.innerHex);
    const memo = hex(d.memoHex);
    const ours = ix.deposit({ depositor, usdcMint: usdc, activeTree: 2, amount: BigInt(d.amount), inner, memo });
    const theirs = await anchor.methods.deposit!(bn(BigInt(d.amount)), arr(inner), Buffer.from(memo))
      .accountsStrict({
        depositor, config: configPda(), tree: treePda(2), depositorState: depositorPda(depositor),
        depositorUsdc: associatedTokenAddress(depositor, usdc), poolUsdc: poolUsdcPda(), instructions: INSTRUCTIONS_SYSVAR_ID,
        tokenProgram: TOKEN_PROGRAM_ID, systemProgram: SYSTEM_PROGRAM_ID, eventAuthority: eventAuthorityPda(), program: PROG,
      })
      .instruction();
    sameIx(ours, theirs);
    // The memo starts at byte 52 of the data (the program's attestation check refers to this layout).
    expect(Buffer.from(ours.data.subarray(52, 52 + memo.length)).equals(Buffer.from(memo))).toBe(true);
    expect(() => ix.deposit({ depositor, usdcMint: usdc, activeTree: 0, amount: 1n, inner, memo: new Uint8Array(97) })).toThrow();
  });

  it('admin, market and curated instructions', async () => {
    const admin = key(10);
    const programData = PublicKey.findProgramAddressSync([PROG.toBytes()], new PublicKey('BPFLoaderUpgradeab1e11111111111111111111111'))[0];
    const params = {
      cluster: 3, guardian: key(11), screeningSigner: key(12), minFee: 10_000n, maxFee: 500_000n, minDeposit: 1_000_000n,
      maxDeposit: 10n ** 10n, walletCap24h: 25n * 10n ** 9n, tvlCap: 10n ** 12n, maxBuyBps: 1_000, attestationMaxTtl: 3600n,
    };
    sameIx(
      ix.initialize({ admin, usdcMint: usdc, daoUsdc, params }),
      await anchor.methods.initialize!({
        cluster: 3, guardian: params.guardian, screeningSigner: params.screeningSigner, minFee: bn(params.minFee),
        maxFee: bn(params.maxFee), minDeposit: bn(params.minDeposit), maxDeposit: bn(params.maxDeposit),
        walletCap24h: bn(params.walletCap24h), tvlCap: bn(params.tvlCap), maxBuyBps: params.maxBuyBps,
        attestationMaxTtl: bn(params.attestationMaxTtl),
      }).accountsStrict({
        admin, config: configPda(), authority: authorityPda(), poolUsdc: poolUsdcPda(), treasuryUsdc: treasuryPda(),
        usdcMint: usdc, daoUsdc, program: PROG, programData, pmAmmProgram: PMAMM_PROGRAM_ID, tokenProgram: TOKEN_PROGRAM_ID,
        systemProgram: SYSTEM_PROGRAM_ID,
      }).instruction(),
    );
    const update = { minDeposit: 2_000_000n, daoUsdc: key(13), maxBuyBps: 500 };
    sameIx(
      ix.updateConfig({ admin, update }),
      await anchor.methods.updateConfig!({
        guardian: null, minDeposit: bn(2_000_000n), maxDeposit: null, walletCap24h: null, tvlCap: null, maxBuyBps: 500,
        daoUsdc: key(13),
      }).accountsStrict({ admin, config: configPda(), newDaoUsdc: key(13) }).instruction(),
    );
    sameIx(
      ix.updateConfig({ admin, update: { guardian: key(14) } }),
      await anchor.methods.updateConfig!({
        guardian: key(14), minDeposit: null, maxDeposit: null, walletCap24h: null, tvlCap: null, maxBuyBps: null, daoUsdc: null,
      }).accountsStrict({ admin, config: configPda(), newDaoUsdc: null } as never).instruction(),
    );
    // Timelocked settings (§12 F-04).
    sameIx(
      ix.proposeConfig({ admin, update: { screeningSigner: key(17), maxFee: 700_000n } }),
      await anchor.methods.proposeConfig!({ screeningSigner: key(17), attestationMaxTtl: null, minFee: null, maxFee: bn(700_000n) })
        .accountsStrict({ admin, config: configPda() }).instruction(),
    );
    sameIx(
      ix.proposeConfig({ admin, update: { attestationMaxTtl: 900n, minFee: 5n } }),
      await anchor.methods.proposeConfig!({ screeningSigner: null, attestationMaxTtl: bn(900n), minFee: bn(5n), maxFee: null })
        .accountsStrict({ admin, config: configPda() }).instruction(),
    );
    sameIx(ix.applyConfig({ admin }), await anchor.methods.applyConfig!().accountsStrict({ admin, config: configPda() }).instruction());
    sameIx(ix.cancelConfig({ admin }), await anchor.methods.cancelConfig!().accountsStrict({ admin, config: configPda() }).instruction());
    // Trees (§12 F-02): advance_tree(id) closes ["tree", id − 1] (["tree", 0] for the bootstrap) and grows ["tree", id].
    for (const id of [0, 1, 7]) {
      sameIx(
        ix.advanceTree({ payer: relayer, id }),
        await anchor.methods.advanceTree!(id).accountsStrict({
          payer: relayer, config: configPda(), tree: treePda(Math.max(id - 1, 0)), nextTree: treePda(id), systemProgram: SYSTEM_PROGRAM_ID,
        }).instruction(),
      );
    }
    expect(ix.advanceTreeSteps()).toBe(7);
    expect(ix.advanceTreeSteps(3 * 10_240)).toBe(4);
    expect(ix.advanceTreeSteps(66_880)).toBe(0);
    const steps = ix.advanceTreeInstructions({ payer: relayer, id: 1 });
    expect(steps.length).toBe(7);
    expect(new Set(steps.map((i) => Buffer.from(i.data).toString('hex'))).size).toBe(1);
    expect(ix.advanceTreeInstructions({ payer: relayer, id: 1, currentDataLength: 61_440 }).length).toBe(1);
    sameIx(ix.proposeAdmin({ admin, newAdmin: key(15) }), await anchor.methods.proposeAdmin!(key(15)).accountsStrict({ admin, config: configPda() }).instruction());
    sameIx(ix.acceptAdmin({ newAdmin: key(15) }), await anchor.methods.acceptAdmin!().accountsStrict({ newAdmin: key(15), config: configPda() }).instruction());
    sameIx(ix.setDepositsPaused({ signer: key(11), paused: true }), await anchor.methods.setDepositsPaused!(true).accountsStrict({ signer: key(11), config: configPda() }).instruction());
    sameIx(
      ix.setMarketListed({ admin, market, listed: false }),
      await anchor.methods.setMarketListed!(false).accountsStrict({ admin, config: configPda(), record: m.record }).instruction(),
    );
    sameIx(
      ix.withdrawTreasury({ admin, to: key(16), amount: 5n }),
      await anchor.methods.withdrawTreasury!(bn(5n)).accountsStrict({
        admin, config: configPda(), authority: authorityPda(), treasuryUsdc: treasuryPda(), to: key(16), tokenProgram: TOKEN_PROGRAM_ID,
      }).instruction(),
    );
    sameIx(
      ix.registerMarket({ payer: relayer, market }),
      await anchor.methods.registerMarket!().accountsStrict({
        payer: relayer, config: configPda(), market, record: m.record, poolYes: m.poolYes, poolNo: m.poolNo, yesMint: m.yesMint,
        noMint: m.noMint, tokenProgram: TOKEN_PROGRAM_ID, systemProgram: SYSTEM_PROGRAM_ID,
      }).instruction(),
    );
    sameIx(
      ix.settle({ market, usdcMint: usdc }),
      await anchor.methods.settle!().accountsStrict({
        config: configPda(), record: m.record, authority: authorityPda(), poolUsdc: poolUsdcPda(), poolYes: m.poolYes, poolNo: m.poolNo,
        pmAmmProgram: PMAMM_PROGRAM_ID, market, collateralMint: usdc, yesMint: m.yesMint, noMint: m.noMint, marketVault: m.vault,
        tokenProgram: TOKEN_PROGRAM_ID, eventAuthority: eventAuthorityPda(), program: PROG,
      }).instruction(),
    );
    const meta = new PublicKey('metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s');
    const metadata = (mint: PublicKey) => PublicKey.findProgramAddressSync([Buffer.from('metadata'), meta.toBytes(), mint.toBytes()], meta)[0];
    const cm = pmammMarketPda(99n);
    const c = marketAccounts(cm);
    sameIx(
      ix.createCuratedMarket({
        admin, usdcMint: usdc, market: cm,
        params: { marketId: 99n, endTs: 1_900_086_400n, name: 'Will it rain?', initialPriceBps: 5000, liquidity: 10n ** 9n, authorityFunding: 10n ** 8n },
      }),
      await anchor.methods.createCuratedMarket!({
        marketId: bn(99n), endTs: bn(1_900_086_400n), name: 'Will it rain?', initialPriceBps: 5000, liquidity: bn(10n ** 9n),
        authorityFunding: bn(10n ** 8n),
      }).accountsStrict({
        admin, config: configPda(), authority: authorityPda(), treasuryUsdc: treasuryPda(), market: cm, record: c.record,
        poolYes: c.poolYes, poolNo: c.poolNo, collateralMint: usdc, yesMint: c.yesMint, noMint: c.noMint, vault: c.vault,
        yesMetadata: metadata(c.yesMint), noMetadata: metadata(c.noMint),
        lpPosition: PublicKey.findProgramAddressSync([Buffer.from('lp'), cm.toBytes(), authorityPda().toBytes()], new PublicKey(PMAMM_PROGRAM_ID))[0],
        pmAmmProgram: PMAMM_PROGRAM_ID, tokenMetadataProgram: meta, tokenProgram: TOKEN_PROGRAM_ID, systemProgram: SYSTEM_PROGRAM_ID,
        rent: new PublicKey('SysvarRent111111111111111111111111111111111'),
      }).instruction(),
    );
    sameIx(
      ix.resolveCuratedMarket({ admin, market: cm, side: 2 }),
      await anchor.methods.resolveCuratedMarket!(2).accountsStrict({
        admin, config: configPda(), record: c.record, authority: authorityPda(), pmAmmProgram: PMAMM_PROGRAM_ID, market: cm,
      }).instruction(),
    );
  });
});

describe('screening attestation', () => {
  it('message layout and Ed25519 instruction (same bytes as web3.js, verifiable)', () => {
    const sk = ed25519.utils.randomPrivateKey();
    const signer = new PublicKey(ed25519.getPublicKey(sk));
    const subject = Keypair.generate().publicKey;
    const msg = screenMessage(subject, 1_900_000_600n, 3);
    expect(msg.length).toBe(89);
    expect(Buffer.from(msg.subarray(0, 16)).toString()).toBe('veiled-screen-v1');
    expect(Buffer.from(msg.subarray(16, 48)).equals(PROG.toBuffer())).toBe(true);
    expect(Buffer.from(msg.subarray(48, 80)).equals(subject.toBuffer())).toBe(true);
    expect(Buffer.from(msg).readBigInt64LE(80)).toBe(1_900_000_600n);
    expect(msg[88]).toBe(3);
    // Another deployment's attestation differs (§12 I-01).
    const other = Keypair.generate().publicKey;
    expect(Buffer.from(screenMessage(subject, 1_900_000_600n, 3, other).subarray(16, 48)).equals(other.toBuffer())).toBe(true);
    const signature = ed25519.sign(msg, sk);
    const ours = screeningInstruction({ signer, signature, subject, expiresAt: 1_900_000_600n, cluster: 3 });
    const theirs = Ed25519Program.createInstructionWithPublicKey({ publicKey: signer.toBytes(), message: msg, signature });
    expect(ours.programId.equals(theirs.programId)).toBe(true);
    expect(Buffer.from(ours.data).equals(Buffer.from(theirs.data))).toBe(true);
    expect(ed25519.verify(ours.data.subarray(48, 112), ours.data.subarray(112), ours.data.subarray(16, 48))).toBe(true);
    expect(() => screeningInstruction({ signer, signature: signature.subarray(1), subject, expiresAt: 1n, cluster: 3 })).toThrow();
  });
});

describe('relayer transaction: v0 + lookup tables', () => {
  const lut = (addresses: PublicKey[], i: number) =>
    new AddressLookupTableAccount({
      key: key(100 + i),
      state: { deactivationSlot: 2n ** 64n - 1n, lastExtendedSlot: 0, lastExtendedSlotStartIndex: 0, addresses },
    });
  const tables = [
    lut(globalLookupTableAddresses({ usdcMint: usdc, daoUsdc, treeIds: [0, 1] }), 0),
    lut(marketLookupTableAddresses({ market, daoUsdc, creatorUsdc }), 1),
  ];
  const blockhash = key(200).toBase58();

  it('every action fits one packet (sizes equal the LiteSVM measurement with 79-byte memos)', () => {
    const sizes: Record<string, number> = {};
    // "<action>/1": the notes are in tree 0 while tree 1 is active (input_tree ≠ tree: one more lookup index).
    for (const [label, name, activeTree] of [
      ['BUY', 'BUY', 0], ['SELL', 'SELL', 0], ['REDEEM', 'REDEEM', 0], ['WITHDRAW', 'WITHDRAW', 0], ['BUY/1', 'BUY', 1],
      ['WITHDRAW/1', 'WITHDRAW', 1],
    ] as const) {
      const { nf1, nf2, args } = fixtureArgs(name, 79);
      const withdraw = args.action === 4;
      const tx = transactTransaction({
        relayer, usdcMint: usdc, activeTree, nf1, nf2, args, recentBlockhash: blockhash, lookupTables: tables,
        ...(withdraw
          ? { attestation: { signer: key(12), signature: new Uint8Array(64), expiresAt: 1n, cluster: 3 } }
          : { market: { market, daoUsdc, creatorUsdc } }),
      });
      const size = transactionSize(tx);
      expect(size).toBe(tx.serialize().length);
      expect(size).toBeLessThanOrEqual(PACKET_BYTES);
      sizes[label] = size;
      // Static keys: relayer, the nullifier PDAs, the invoked programs, and for WITHDRAW the recipient's ATA.
      const statics = tx.message.staticAccountKeys.map((k) => k.toBase58()).sort();
      const expected = [relayer, nullifierPda(nf1), nullifierPda(nf2), 'ComputeBudget111111111111111111111111111111', PROGRAM_ID]
        .concat(withdraw ? [associatedTokenAddress(args.recipient, usdc), 'Ed25519SigVerify111111111111111111111111111'] : [])
        .map((k) => (typeof k === 'string' ? k : k.toBase58()))
        .sort();
      expect(statics).toEqual(expected);
    }
    // 128-byte compressed proof (§12): 127 B of headroom for the largest (WITHDRAW, input tree ≠ active tree).
    expect(sizes).toEqual({ BUY: 958, SELL: 958, REDEEM: 958, WITHDRAW: 1104, 'BUY/1': 959, 'WITHDRAW/1': 1105 });
  });

  it('instruction list: compute budget, attestation only for WITHDRAW', () => {
    const b = fixtureArgs('BUY');
    const ixs = transactInstructions({ relayer, usdcMint: usdc, activeTree: 0, ...b, market: { market, daoUsdc, creatorUsdc }, microLamportsPerCu: 5 });
    expect(ixs.map((i) => i.programId.toBase58())).toEqual(['ComputeBudget111111111111111111111111111111', 'ComputeBudget111111111111111111111111111111', PROGRAM_ID]);
    const w = fixtureArgs('WITHDRAW');
    expect(() => transactInstructions({ relayer, usdcMint: usdc, activeTree: 0, ...w })).toThrow(/attestation/);
    const att = { signer: key(12), signature: new Uint8Array(64), expiresAt: 1n, cluster: 3 };
    expect(() => transactInstructions({ relayer, usdcMint: usdc, activeTree: 0, ...b, market: { market, daoUsdc, creatorUsdc }, attestation: att })).toThrow();
    const wi = transactInstructions({ relayer, usdcMint: usdc, activeTree: 0, ...w, attestation: att });
    expect(wi[1]!.programId.toBase58()).toBe('Ed25519SigVerify111111111111111111111111111');
    // The attestation subject is the WITHDRAW recipient.
    expect(Buffer.from(wi[1]!.data.subarray(112 + 48, 112 + 80)).equals(Buffer.from(w.args.recipient))).toBe(true);
  });
});

describe('accounts and events', () => {
  const leaves = {
    tree: 3, index: bn(42n), nf1: arr(hex('11'.repeat(32))), nf2: arr(hex('22'.repeat(32))), left: arr(hex('33'.repeat(32))),
    right: arr(hex('44'.repeat(32))), action: 1, market, side: 2, minted_amount: bn(123n), root: arr(hex('55'.repeat(32))),
    memo_a: Buffer.from([1, 2, 3]), memo_b: Buffer.from([4]),
  };
  const eventBytes = (name: string, value: object) => {
    const ev = IDL.events.find((e) => e.name === name)!;
    return Buffer.concat([Buffer.from(ev.discriminator), coder.types.encode(name, value)]);
  };

  it('decodes every event as Anchor encodes it', () => {
    const l = decodeEvent(eventBytes('Leaves', leaves));
    expect(l).toMatchObject({ name: 'Leaves', tree: 3, index: 42n, action: 1, side: 2, mintedAmount: 123n });
    if (l?.name !== 'Leaves') throw new Error('Leaves');
    expect(Buffer.from(l.nf1).toString('hex')).toBe('11'.repeat(32));
    expect(Buffer.from(l.nf2).toString('hex')).toBe('22'.repeat(32));
    expect(l.market.equals(market)).toBe(true);
    expect(arr(l.memoA)).toEqual([1, 2, 3]);
    const w = decodeEvent(eventBytes('Withdrawn', { nf1: leaves.nf1, nf2: leaves.nf2, recipient: key(7), amount: bn(9n), fee: bn(1n) }));
    expect(w).toMatchObject({ name: 'Withdrawn', amount: 9n, fee: 1n });
    const d = decodeEvent(eventBytes('Deposited', { tree: 0xfffffffe, index: bn(1n), commitment: leaves.left, amount: bn(5n), depositor: key(8), memo: Buffer.from([9]), root: leaves.root }));
    expect(d).toMatchObject({ name: 'Deposited', tree: 0xfffffffe, index: 1n, amount: 5n });
    if (d?.name !== 'Deposited') throw new Error('Deposited');
    expect(d.depositor.equals(key(8))).toBe(true);
    expect(arr(d.memo)).toEqual([9]);
    expect(decodeEvent(eventBytes('TreeAdvanced', { tree: 4 }))).toEqual({ name: 'TreeAdvanced', tree: 4 });
    const cp = decodeEvent(eventBytes('ConfigProposed', { update: { screening_signer: key(9), attestation_max_ttl: null, min_fee: null, max_fee: bn(7n) }, eta: bn(1234n) }));
    expect(cp).toMatchObject({ name: 'ConfigProposed', eta: 1234n, update: { maxFee: 7n } });
    if (cp?.name !== 'ConfigProposed') throw new Error('ConfigProposed');
    expect(cp.update.screeningSigner?.equals(key(9))).toBe(true);
    expect('minFee' in cp.update).toBe(false);
    expect(decodeEvent(eventBytes('Settled', { market, winning_side: 1, amount: bn(77n) }))).toMatchObject({ name: 'Settled', winningSide: 1, amount: 77n });
    expect(decodeEvent(eventBytes('MarketRegistered', { market, market_id: bn(7n), curated: true }))).toMatchObject({ name: 'MarketRegistered', marketId: 7n, curated: true });
    expect(decodeEvent(eventBytes('ConfigChanged', { field: 'admin' }))).toMatchObject({ name: 'ConfigChanged', field: 'admin' });
    expect(decodeEvent(new Uint8Array(16))).toBeNull();
  });

  it('self-CPI events: only the program invoking itself with its event authority counts', () => {
    const data = Buffer.concat([Buffer.from(EVENT_IX_TAG), eventBytes('Leaves', leaves)]);
    expect(Buffer.from(EVENT_IX_TAG).readBigUInt64LE(0)).toBe(0x1d9acb512ea545e4n);
    expect(decodeEventInstruction(data)?.name).toBe('Leaves');
    expect(decodeEventInstruction(eventBytes('Leaves', leaves))).toBeNull();
    const other = Keypair.generate().publicKey;
    const keys = [relayer, PROG, eventAuthorityPda(), other];
    const b58 = (b: Uint8Array) => {
      const A = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
      let n = BigInt('0x' + Buffer.from(b).toString('hex'));
      let s = '';
      while (n > 0n) { s = A[Number(n % 58n)] + s; n /= 58n; }
      for (const x of b) { if (x !== 0) break; s = '1' + s; }
      return s;
    };
    const inner = [{
      index: 1,
      instructions: [
        { programIdIndex: 1, accounts: [2], data: b58(data), stackHeight: 2 }, // genuine (base58 as RPC returns it)
        { programIdIndex: 1, accounts: [3], data, stackHeight: 2 }, // not the event authority
        { programIdIndex: 3, accounts: [2], data, stackHeight: 2 }, // another program
        { programIdIndex: 1, accounts: [2], data, stackHeight: 1 }, // top level
        { programIdIndex: 1, accounts: [2], data: Buffer.concat([Buffer.from(EVENT_IX_TAG), eventBytes('Settled', { market, winning_side: 1, amount: bn(77n) })]) },
      ],
    }];
    const evs = parseCpiEvents(keys, inner);
    expect(evs.map((e) => e.name)).toEqual(['Leaves', 'Settled']);
    // From a transaction response (v0: loaded addresses appended after the static keys).
    const tx = {
      transaction: { message: { getAccountKeys: (a?: { accountKeysFromLookups?: { writable: PublicKey[]; readonly: PublicKey[] } | null }) => ({
        staticAccountKeys: [relayer, PROG], accountKeysFromLookups: a?.accountKeysFromLookups ?? null,
      }) } },
      meta: {
        innerInstructions: [{ index: 1, instructions: [{ programIdIndex: 1, accounts: [3], data: b58(data), stackHeight: 2 }] }],
        loadedAddresses: { writable: [other], readonly: [eventAuthorityPda()] },
        logMessages: [`Program ${PROGRAM_ID} invoke [1]`, `Program data: ${eventBytes('ConfigChanged', { field: 'x' }).toString('base64')}`, `Program ${PROGRAM_ID} success`],
      },
    };
    expect(eventsFromTransaction(tx).map((e) => e.name)).toEqual(['Leaves', 'ConfigChanged']);
    // Log events printed by another program are ignored.
    expect(parseEvents([`Program ${other.toBase58()} invoke [1]`, `Program data: ${eventBytes('ConfigChanged', { field: 'x' }).toString('base64')}`])).toEqual([]);
  });

  it('decodes Config / MarketRecord / Depositor as Anchor encodes them, and the zero-copy Tree', async () => {
    const none = { screening_signer: null, attestation_max_ttl: null, min_fee: null, max_fee: null };
    const cfg = {
      version: 1, cluster: 3, bump: 254, authority_bump: 253, admin: key(20), pending_admin: PublicKey.default, guardian: key(21),
      screening_signer: key(22), usdc_mint: usdc, pmamm_program: new PublicKey(PMAMM_PROGRAM_ID), dao_usdc: daoUsdc,
      authority: authorityPda(), pool_usdc: poolUsdcPda(), treasury_usdc: treasuryPda(), active_tree: 5, min_fee: bn(10_000n),
      max_fee: bn(500_000n), min_deposit: bn(1_000_000n), max_deposit: bn(1n), wallet_cap_24h: bn(2n), tvl_cap: bn(3n),
      max_buy_bps: 1_000, attestation_max_ttl: bn(3600n), deposits_paused: true, pending_eta: bn(0n), pending: none,
    };
    const c = decodeConfig(await coder.accounts.encode('Config', cfg));
    expect(c).toMatchObject({
      version: 1, cluster: 3, activeTree: 5, minFee: 10_000n, maxFee: 500_000n, minDeposit: 1_000_000n, tvlCap: 3n, maxBuyBps: 1_000,
      attestationMaxTtl: 3600n, depositsPaused: true, pendingEta: 0n, pending: {},
    });
    expect(c.screeningSigner.equals(key(22))).toBe(true);
    expect(c.treasuryUsdc.equals(treasuryPda())).toBe(true);
    expect(acceptedScreeningSigners(c).map((k) => k.toBase58())).toEqual([key(22).toBase58()]);
    // A pending rotation: both signers are accepted until it is applied or cancelled.
    const c2 = decodeConfig(await coder.accounts.encode('Config', {
      ...cfg, pending_eta: bn(1_999_999_999n), pending: { ...none, screening_signer: key(23), min_fee: bn(1n) },
    }));
    expect(c2.pendingEta).toBe(1_999_999_999n);
    expect(c2.pending.minFee).toBe(1n);
    expect(acceptedScreeningSigners(c2).map((k) => k.toBase58())).toEqual([key(22).toBase58(), key(23).toBase58()]);
    const r = decodeMarketRecord(await coder.accounts.encode('MarketRecord', {
      market, market_id: bn(7n), yes_mint: m.yesMint, no_mint: m.noMint, pool_yes: m.poolYes, pool_no: m.poolNo, curated: false,
      listed: true, settled: true, winning_side: 2, bump: 250,
    }));
    expect(r).toMatchObject({ marketId: 7n, listed: true, settled: true, winningSide: 2, bump: 250 });
    expect(decodeDepositor(await coder.accounts.encode('Depositor', { window_start: bn(100n), amount_in_window: bn(5n), bump: 1 }))).toEqual({ windowStart: 100n, amountInWindow: 5n, bump: 1 });
    expect(() => decodeConfig(new Uint8Array(400))).toThrow(/Config/);

    const disc = Uint8Array.from(IDL.accounts.find((a) => a.name === 'Tree')!.discriminator);
    const body = new Uint8Array(24 + 32 * 20 + 32 * 21 + 32 * 2048);
    expect(8 + body.length).toBe(66_880);
    const v = new DataView(body.buffer);
    v.setBigUint64(0, 6n, true);
    v.setBigUint64(8, 2n, true);
    v.setUint32(16, 9, true);
    const rootsAt = 24 + 32 * 41;
    for (const [slot, b] of [[0, 0xa0], [1, 0xa1], [2, 0xa2], [2047, 0xaf]] as const) body.fill(b, rootsAt + 32 * slot, rootsAt + 32 * (slot + 1));
    const t = decodeTree(Buffer.concat([disc, body]));
    expect(t.id).toBe(9);
    expect(t.nextIndex).toBe(6n);
    expect(t.root[0]).toBe(0xa2);
    expect(t.recentRoots.map((x) => x[0])).toEqual([0xa2, 0xa1, 0xa0, 0xaf]);
    // A tree still being created (advance_tree steps pending) has no discriminator yet.
    expect(() => decodeTree(new Uint8Array(30_720))).toThrow(/Tree/);
  });
});

// Evidence pots (docs/solana/EVIDENCE-DESIGN.md §4): EVIDENCE_COMMIT (16) and EVIDENCE_CLAIM (17) through `transact`,
// with the item as `venue_market` and `[EvidencePot (w), Market]` after the named accounts; the pot and item decoders
// against Anchor's coder over the venue IDL.
describe('evidence pots (actions 16-17)', () => {
  const marketId = 6_900_538_206_191_021_275n;
  const contentHash = hex('5a'.repeat(32));
  const evidenceArgs = (action: 16 | 17, memoBytes?: number) => {
    const { nf1, nf2, args } = fixtureArgs('BUY', memoBytes);
    const item = evidenceItemAddress(evidenceItemId(marketId, nf1));
    return { nf1, nf2, item, args: { ...args, action, side: 0, minOutput: 0n, recipient: action === 16 ? contentHash : new Uint8Array(32) } };
  };

  it('transact: Anchor encodes the same instruction, the pot and market as remaining accounts', async () => {
    for (const action of [16, 17] as const) {
      const { nf1, nf2, item, args } = evidenceArgs(action);
      const ours = ix.transact({ relayer, usdcMint: usdc, activeTree: 0, nf1, nf2, args, venue: { market: item, evidenceMarketId: marketId } });
      const accounts = {
        relayer, config: configPda(), tree: treePda(0), inputTree: treePda(args.treeId), nullifier1: nullifierPda(nf1),
        nullifier2: nullifierPda(nf2), authority: authorityPda(), poolUsdc: poolUsdcPda(), treasuryUsdc: treasuryPda(),
        tokenProgram: TOKEN_PROGRAM_ID, systemProgram: SYSTEM_PROGRAM_ID,
        record: null, poolYes: null, poolNo: null, pmAmmProgram: null, market: null, collateralMint: null, yesMint: null,
        noMint: null, marketVault: null, daoUsdc: null, creatorUsdc: null, recipientUsdc: null, instructions: null,
        venueMarket: item, venueProgram: new PublicKey(VENUE_PROGRAM_ID), venueConfig: venueConfigPda(), venueVault: venueVaultPda(),
        eventAuthority: eventAuthorityPda(), program: PROG,
      };
      const theirs = await anchor.methods.transact!(arr(nf1), arr(nf2), anchorArgs(args))
        .accountsStrict(accounts as never)
        .remainingAccounts([
          { pubkey: evidencePotAddress(marketId), isSigner: false, isWritable: true },
          // Read-only for a commit (an open market is only read), writable for a claim (settled on use).
          { pubkey: venueMarketPda(marketId), isSigner: false, isWritable: action === 17 },
        ])
        .instruction();
      sameIx(ours, theirs);
      expect(ours.keys.length).toBe(32);
    }
  });

  it('a commit and a claim fit one packet with the global and venue tables (the LiteSVM measurement)', () => {
    const table = (i: number, addresses: PublicKey[]) =>
      new AddressLookupTableAccount({ key: key(110 + i), state: { deactivationSlot: 2n ** 64n - 1n, lastExtendedSlot: 0, lastExtendedSlotStartIndex: 0, addresses } });
    const tables = [table(0, globalLookupTableAddresses({ usdcMint: usdc, daoUsdc, treeIds: [0] })), table(1, venueLookupTableAddresses())];
    for (const action of [16, 17] as const) {
      const { nf1, nf2, item, args } = evidenceArgs(action, 79);
      const tx = transactTransaction({
        relayer, usdcMint: usdc, activeTree: 0, nf1, nf2, args, recentBlockhash: key(200).toBase58(), lookupTables: tables,
        venue: { market: item, evidenceMarketId: marketId },
      });
      const size = transactionSize(tx);
      expect(size).toBe(tx.serialize().length);
      // solana/tests/tests/evidence.rs `evidence_actions_fit_one_packet_with_alts`: 1,048 B for both.
      expect(size).toBe(1048);
      expect(size).toBeLessThanOrEqual(PACKET_BYTES);
      // The item, pot and market stay static keys (one per item or market), as do the nullifier PDAs.
      const statics = tx.message.staticAccountKeys.map((k) => k.toBase58()).sort();
      const want = [relayer, nullifierPda(nf1), nullifierPda(nf2), new PublicKey('ComputeBudget111111111111111111111111111111'), PROG, item,
        evidencePotAddress(marketId), venueMarketPda(marketId)];
      expect(statics).toEqual(want.map((k) => k.toBase58()).sort());
    }
  });

  it('decodes EvidencePot and EvidenceItem as Anchor encodes them', async () => {
    const venueCoder = new BorshCoder(VENUE_IDL as unknown as Idl);
    const pot = await venueCoder.accounts.encode('EvidencePot', {
      market_id: bn(marketId), bump: 254, n: 3, judge: key(20), funder: key(21), stake: bn(5_000_000n), subsidy: bn(50_000_000n),
      balance: bn(18_446_744_073_709_551_615n), cutoff: new BN(-5), items: 4_000_000_000, judged: 3, forecast: [5000, 3000, 2000, 0],
      pos: [bn(1n), bn(2n ** 63n), bn(0n), bn(4n)], neg: [bn(5n), bn(0n), bn(7n), bn(8n)], claimed: 2, closed: true,
    });
    expect(pot.length).toBe(199);
    const p = decodeEvidencePot(pot);
    expect(p).toMatchObject({
      marketId, bump: 254, n: 3, stake: 5_000_000n, subsidy: 50_000_000n, balance: 18_446_744_073_709_551_615n, cutoff: -5n,
      items: 4_000_000_000, judged: 3, forecast: [5000, 3000, 2000, 0], pos: [1n, 2n ** 63n, 0n, 4n], neg: [5n, 0n, 7n, 8n], claimed: 2,
      closed: true,
    });
    expect([p.judge.toBase58(), p.funder.toBase58()]).toEqual([key(20).toBase58(), key(21).toBase58()]);
    const receipt = Array.from({ length: 32 }, (_, i) => i);
    const item = await venueCoder.accounts.encode('EvidenceItem', {
      item_id: bn(2n ** 63n - 1n), market_id: bn(marketId), index: 7, content_hash: Array.from(contentHash), committed_slot: bn(123n),
      committed_at: new BN(1_900_000_000), stake: bn(5_000_000n), verdict: 1, judged: true,
      delta: [new BN(-100_000_000), new BN(2), new BN(0), new BN('-9223372036854775808')], p_refresh: [5000, 5000, 0, 0],
      p_after: [7000, 3000, 0, 0], receipt_hash: receipt, claimed: false, bump: 251,
    });
    expect(item.length).toBe(168);
    const it2 = decodeEvidenceItem(item);
    expect(it2).toMatchObject({
      itemId: 2n ** 63n - 1n, marketId, index: 7, committedSlot: 123n, committedAt: 1_900_000_000n, stake: 5_000_000n, verdict: 1,
      judged: true, delta: [-100_000_000n, 2n, 0n, -(2n ** 63n)], pRefresh: [5000, 5000, 0, 0], pAfter: [7000, 3000, 0, 0], claimed: false,
      bump: 251,
    });
    expect(Array.from(it2.contentHash)).toEqual(Array.from(contentHash));
    expect(Array.from(it2.receiptHash)).toEqual(receipt);
  });
});
