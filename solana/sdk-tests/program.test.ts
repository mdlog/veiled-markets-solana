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
import {
  ERRORS, EVENT_IX_TAG, IDL, INSTRUCTIONS_SYSVAR_ID, PACKET_BYTES, PMAMM_PROGRAM_ID, PROGRAM_ID, SYSTEM_PROGRAM_ID,
  TOKEN_PROGRAM_ID, associatedTokenAddress, authorityPda, configPda, decodeConfig, decodeDepositor, decodeEvent,
  decodeEventInstruction, decodeMarketRecord, decodeTree, depositorPda, errorName, eventAuthorityPda,
  eventsFromTransaction, globalLookupTableAddresses, ix, marketAccounts, marketLookupTableAddresses, marketRecordPda,
  nullifierPda, parseCpiEvents, parseEvents, pmammMarketPda, poolUsdcPda, positionPda, screenMessage,
  screeningInstruction, transactInstructions, transactTransaction, transactionSize, treasuryPda, treePda,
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
const relayerUsdc = key(4);
const market = pmammMarketPda(7n);
const m = marketAccounts(market);
const creatorUsdc = key(5);

describe('addresses', () => {
  it('fixed PDAs equal the addresses the program pins (IDL)', () => {
    const fixed = new Map<string, string>();
    for (const i of IDL.instructions) for (const a of i.accounts as readonly { name: string; address?: string }[]) if (a.address) fixed.set(a.name, a.address);
    expect(PROGRAM_ID).toBe('DUq696n6cmdxBbsggBAz83792mAwGZ3RAdEY7bj9Ss4i');
    expect(fixed.get('config')).toBe(configPda().toBase58());
    expect(fixed.get('tree')).toBe(treePda().toBase58());
    expect(fixed.get('authority')).toBe(authorityPda().toBase58());
    expect(fixed.get('pool_usdc')).toBe(poolUsdcPda().toBase58());
    expect(fixed.get('treasury_usdc')).toBe(treasuryPda().toBase58());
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

  it('transact: BUY / SELL / REDEEM / WITHDRAW fixtures', async () => {
    for (const name of ['BUY', 'SELL', 'REDEEM', 'WITHDRAW', 'WITHDRAW_BOB']) {
      const { nf1, nf2, args } = fixtureArgs(name);
      const withdraw = args.action === 4;
      const ours = ix.transact({
        relayer, relayerUsdc, usdcMint: usdc, nf1, nf2, args,
        ...(withdraw ? {} : { market: { market, daoUsdc, creatorUsdc } }),
      });
      const accounts = {
        relayer, config: configPda(), tree: treePda(), nullifier1: nullifierPda(nf1), nullifier2: nullifierPda(nf2),
        authority: authorityPda(), poolUsdc: poolUsdcPda(), relayerUsdc, tokenProgram: TOKEN_PROGRAM_ID, systemProgram: SYSTEM_PROGRAM_ID,
        record: withdraw ? null : m.record, poolYes: withdraw ? null : m.poolYes, poolNo: withdraw ? null : m.poolNo,
        pmAmmProgram: withdraw ? null : PMAMM_PROGRAM_ID, market: withdraw ? null : market, collateralMint: withdraw ? null : usdc,
        yesMint: withdraw ? null : m.yesMint, noMint: withdraw ? null : m.noMint, marketVault: withdraw ? null : m.vault,
        daoUsdc: withdraw ? null : daoUsdc, creatorUsdc: withdraw ? null : creatorUsdc,
        recipientUsdc: withdraw ? associatedTokenAddress(args.recipient, usdc) : null,
        instructions: withdraw ? INSTRUCTIONS_SYSVAR_ID : null,
        eventAuthority: eventAuthorityPda(), program: PROG,
      };
      const theirs = await anchor.methods.transact!(arr(nf1), arr(nf2), anchorArgs(args)).accountsStrict(accounts as never).instruction();
      sameIx(ours, theirs);
      // Anchor resolves the nullifier PDAs itself from the IDL seeds.
      const resolved = await anchor.methods.transact!(arr(nf1), arr(nf2), anchorArgs(args))
        .accountsPartial({ ...accounts, nullifier1: undefined, nullifier2: undefined } as never)
        .instruction();
      sameIx(ours, resolved);
      expect(ours.keys.length).toBe(25);
    }
  });

  it('transact rejects malformed requests', () => {
    const { nf1, nf2, args } = fixtureArgs('BUY');
    const base = { relayer, relayerUsdc, usdcMint: usdc, nf1, nf2 };
    expect(() => ix.transact({ ...base, args })).toThrow(/needs a market/);
    const w = fixtureArgs('WITHDRAW');
    expect(() => ix.transact({ ...base, args: w.args, market: { market, daoUsdc, creatorUsdc } })).toThrow(/no market/);
    expect(() => ix.transact({ ...base, args: { ...args, newMemo: new Uint8Array(97) }, market: { market, daoUsdc, creatorUsdc } })).toThrow(/memo/);
    expect(() => ix.transact({ ...base, args: { ...args, proof: new Uint8Array(255) }, market: { market, daoUsdc, creatorUsdc } })).toThrow(/proof/);
    expect(() => ix.transact({ ...base, args: { ...args, outAmount: -1n }, market: { market, daoUsdc, creatorUsdc } })).toThrow(/u64/);
  });

  it('deposit', async () => {
    const depositor = Keypair.generate().publicKey;
    const d = fixtures.deposits[0];
    const inner = hex(d.innerHex);
    const memo = hex(d.memoHex);
    const ours = ix.deposit({ depositor, usdcMint: usdc, amount: BigInt(d.amount), inner, memo });
    const theirs = await anchor.methods.deposit!(bn(BigInt(d.amount)), arr(inner), Buffer.from(memo))
      .accountsStrict({
        depositor, config: configPda(), tree: treePda(), depositorState: depositorPda(depositor),
        depositorUsdc: associatedTokenAddress(depositor, usdc), poolUsdc: poolUsdcPda(), instructions: INSTRUCTIONS_SYSVAR_ID,
        tokenProgram: TOKEN_PROGRAM_ID, systemProgram: SYSTEM_PROGRAM_ID, eventAuthority: eventAuthorityPda(), program: PROG,
      })
      .instruction();
    sameIx(ours, theirs);
    // The memo starts at byte 52 of the data (the program's attestation check refers to this layout).
    expect(Buffer.from(ours.data.subarray(52, 52 + memo.length)).equals(Buffer.from(memo))).toBe(true);
    expect(() => ix.deposit({ depositor, usdcMint: usdc, amount: 1n, inner, memo: new Uint8Array(97) })).toThrow();
  });

  it('admin, market and curated instructions', async () => {
    const admin = key(10);
    const programData = PublicKey.findProgramAddressSync([PROG.toBytes()], new PublicKey('BPFLoaderUpgradeab1e11111111111111111111111'))[0];
    const params = {
      cluster: 3, guardian: key(11), screeningSigner: key(12), minFee: 10_000n, maxDeposit: 10n ** 10n,
      walletCap24h: 25n * 10n ** 9n, tvlCap: 10n ** 12n, attestationMaxTtl: 3600n,
    };
    sameIx(
      ix.initialize({ admin, usdcMint: usdc, daoUsdc, params }),
      await anchor.methods.initialize!({
        cluster: 3, guardian: params.guardian, screeningSigner: params.screeningSigner, minFee: bn(params.minFee),
        maxDeposit: bn(params.maxDeposit), walletCap24h: bn(params.walletCap24h), tvlCap: bn(params.tvlCap),
        attestationMaxTtl: bn(params.attestationMaxTtl),
      }).accountsStrict({
        admin, config: configPda(), tree: treePda(), authority: authorityPda(), poolUsdc: poolUsdcPda(), treasuryUsdc: treasuryPda(),
        usdcMint: usdc, daoUsdc, program: PROG, programData, pmAmmProgram: PMAMM_PROGRAM_ID, tokenProgram: TOKEN_PROGRAM_ID,
        systemProgram: SYSTEM_PROGRAM_ID,
      }).instruction(),
    );
    const update = { minFee: 20_000n, daoUsdc: key(13), attestationMaxTtl: 600n };
    sameIx(
      ix.updateConfig({ admin, update }),
      await anchor.methods.updateConfig!({
        guardian: null, screeningSigner: null, minFee: bn(20_000n), maxDeposit: null, walletCap24h: null, tvlCap: null,
        attestationMaxTtl: bn(600n), daoUsdc: key(13),
      }).accountsStrict({ admin, config: configPda(), newDaoUsdc: key(13) }).instruction(),
    );
    sameIx(
      ix.updateConfig({ admin, update: { guardian: key(14) } }),
      await anchor.methods.updateConfig!({
        guardian: key(14), screeningSigner: null, minFee: null, maxDeposit: null, walletCap24h: null, tvlCap: null,
        attestationMaxTtl: null, daoUsdc: null,
      }).accountsStrict({ admin, config: configPda(), newDaoUsdc: null } as never).instruction(),
    );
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
    expect(msg.length).toBe(57);
    expect(Buffer.from(msg.subarray(0, 16)).toString()).toBe('veiled-screen-v1');
    expect(Buffer.from(msg.subarray(16, 48)).equals(subject.toBuffer())).toBe(true);
    expect(Buffer.from(msg).readBigInt64LE(48)).toBe(1_900_000_600n);
    expect(msg[56]).toBe(3);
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
    lut(globalLookupTableAddresses({ usdcMint: usdc, daoUsdc, relayerUsdc }), 0),
    lut(marketLookupTableAddresses({ market, daoUsdc, creatorUsdc }), 1),
  ];
  const blockhash = key(200).toBase58();

  it('every action fits one packet (sizes equal the LiteSVM measurement with 79-byte memos)', () => {
    const sizes: Record<string, number> = {};
    for (const name of ['BUY', 'SELL', 'REDEEM', 'WITHDRAW']) {
      const { nf1, nf2, args } = fixtureArgs(name, 79);
      const withdraw = args.action === 4;
      const tx = transactTransaction({
        relayer, relayerUsdc, usdcMint: usdc, nf1, nf2, args, recentBlockhash: blockhash, lookupTables: tables,
        ...(withdraw
          ? { attestation: { signer: key(12), signature: new Uint8Array(64), expiresAt: 1n, cluster: 3 } }
          : { market: { market, daoUsdc, creatorUsdc } }),
      });
      const size = transactionSize(tx);
      expect(size).toBe(tx.serialize().length);
      expect(size).toBeLessThanOrEqual(PACKET_BYTES);
      sizes[name] = size;
      // Static keys: relayer, the nullifier PDAs, the invoked programs, and for WITHDRAW the recipient's ATA.
      const statics = tx.message.staticAccountKeys.map((k) => k.toBase58()).sort();
      const expected = [relayer, nullifierPda(nf1), nullifierPda(nf2), 'ComputeBudget111111111111111111111111111111', PROGRAM_ID]
        .concat(withdraw ? [associatedTokenAddress(args.recipient, usdc), 'Ed25519SigVerify111111111111111111111111111'] : [])
        .map((k) => (typeof k === 'string' ? k : k.toBase58()))
        .sort();
      expect(statics).toEqual(expected);
    }
    expect(sizes).toEqual({ BUY: 1077, SELL: 1077, REDEEM: 1077, WITHDRAW: 1191 });
  });

  it('instruction list: compute budget, attestation only for WITHDRAW', () => {
    const b = fixtureArgs('BUY');
    const ixs = transactInstructions({ relayer, relayerUsdc, usdcMint: usdc, ...b, market: { market, daoUsdc, creatorUsdc }, microLamportsPerCu: 5 });
    expect(ixs.map((i) => i.programId.toBase58())).toEqual(['ComputeBudget111111111111111111111111111111', 'ComputeBudget111111111111111111111111111111', PROGRAM_ID]);
    const w = fixtureArgs('WITHDRAW');
    expect(() => transactInstructions({ relayer, relayerUsdc, usdcMint: usdc, ...w })).toThrow(/attestation/);
    const att = { signer: key(12), signature: new Uint8Array(64), expiresAt: 1n, cluster: 3 };
    expect(() => transactInstructions({ relayer, relayerUsdc, usdcMint: usdc, ...b, market: { market, daoUsdc, creatorUsdc }, attestation: att })).toThrow();
    const wi = transactInstructions({ relayer, relayerUsdc, usdcMint: usdc, ...w, attestation: att });
    expect(wi[1]!.programId.toBase58()).toBe('Ed25519SigVerify111111111111111111111111111');
    // The attestation subject is the WITHDRAW recipient.
    expect(Buffer.from(wi[1]!.data.subarray(112 + 16, 112 + 48)).equals(Buffer.from(w.args.recipient))).toBe(true);
  });
});

describe('accounts and events', () => {
  const leaves = {
    index: bn(42n), nf1: arr(hex('11'.repeat(32))), nf2: arr(hex('22'.repeat(32))), left: arr(hex('33'.repeat(32))),
    right: arr(hex('44'.repeat(32))), action: 1, market, side: 2, minted_amount: bn(123n), root: arr(hex('55'.repeat(32))),
    memo_a: Buffer.from([1, 2, 3]), memo_b: Buffer.from([4]),
  };
  const eventBytes = (name: string, value: object) => {
    const ev = IDL.events.find((e) => e.name === name)!;
    return Buffer.concat([Buffer.from(ev.discriminator), coder.types.encode(name, value)]);
  };

  it('decodes every event as Anchor encodes it', () => {
    const l = decodeEvent(eventBytes('Leaves', leaves));
    expect(l).toMatchObject({ name: 'Leaves', index: 42n, action: 1, side: 2, mintedAmount: 123n });
    if (l?.name !== 'Leaves') throw new Error('Leaves');
    expect(Buffer.from(l.nf1).toString('hex')).toBe('11'.repeat(32));
    expect(Buffer.from(l.nf2).toString('hex')).toBe('22'.repeat(32));
    expect(l.market.equals(market)).toBe(true);
    expect(arr(l.memoA)).toEqual([1, 2, 3]);
    const w = decodeEvent(eventBytes('Withdrawn', { nf1: leaves.nf1, nf2: leaves.nf2, recipient: key(7), amount: bn(9n), fee: bn(1n) }));
    expect(w).toMatchObject({ name: 'Withdrawn', amount: 9n, fee: 1n });
    const d = decodeEvent(eventBytes('Deposited', { index: bn(1n), commitment: leaves.left, amount: bn(5n), depositor: key(8), memo: Buffer.from([9]), root: leaves.root }));
    expect(d).toMatchObject({ name: 'Deposited', index: 1n, amount: 5n });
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
    const cfg = {
      version: 1, cluster: 3, bump: 254, authority_bump: 253, admin: key(20), pending_admin: PublicKey.default, guardian: key(21),
      screening_signer: key(22), usdc_mint: usdc, pmamm_program: new PublicKey(PMAMM_PROGRAM_ID), dao_usdc: daoUsdc, tree: treePda(),
      authority: authorityPda(), pool_usdc: poolUsdcPda(), treasury_usdc: treasuryPda(), min_fee: bn(10_000n), max_deposit: bn(1n),
      wallet_cap_24h: bn(2n), tvl_cap: bn(3n), tvl: bn(4n), attestation_max_ttl: bn(3600n), deposits_paused: true,
    };
    const c = decodeConfig(await coder.accounts.encode('Config', cfg));
    expect(c).toMatchObject({ version: 1, cluster: 3, minFee: 10_000n, tvl: 4n, attestationMaxTtl: 3600n, depositsPaused: true });
    expect(c.screeningSigner.equals(key(22))).toBe(true);
    const r = decodeMarketRecord(await coder.accounts.encode('MarketRecord', {
      market, market_id: bn(7n), yes_mint: m.yesMint, no_mint: m.noMint, pool_yes: m.poolYes, pool_no: m.poolNo, curated: false,
      listed: true, settled: true, winning_side: 2, bump: 250,
    }));
    expect(r).toMatchObject({ marketId: 7n, listed: true, settled: true, winningSide: 2, bump: 250 });
    expect(decodeDepositor(await coder.accounts.encode('Depositor', { window_start: bn(100n), amount_in_window: bn(5n), bump: 1 }))).toEqual({ windowStart: 100n, amountInWindow: 5n, bump: 1 });
    expect(() => decodeConfig(new Uint8Array(400))).toThrow(/Config/);

    const disc = Uint8Array.from(IDL.accounts.find((a) => a.name === 'Tree')!.discriminator);
    const body = new Uint8Array(16 + 32 * 20 + 32 * 21 + 32 * 128);
    const v = new DataView(body.buffer);
    v.setBigUint64(0, 6n, true);
    v.setBigUint64(8, 2n, true);
    const rootsAt = 16 + 32 * 41;
    for (const [slot, b] of [[0, 0xa0], [1, 0xa1], [2, 0xa2]] as const) body.fill(b, rootsAt + 32 * slot, rootsAt + 32 * (slot + 1));
    const t = decodeTree(Buffer.concat([disc, body]));
    expect(t.nextIndex).toBe(6n);
    expect(t.root[0]).toBe(0xa2);
    expect(t.recentRoots.map((x) => x[0])).toEqual([0xa2, 0xa1, 0xa0]);
  });
});
