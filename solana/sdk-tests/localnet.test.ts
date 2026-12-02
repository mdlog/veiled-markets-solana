// The SDK against the real program on a solana-test-validator (scripts/e2e harness: real pm-AMM, SPL Token, Metaplex,
// veiled.so upgradeable with the harness admin as upgrade authority). Runs only when VEILED_E2E_DIR points at a
// harness directory with admin.json and localnet.json (scripts/e2e/start-localnet.sh + setup-market.mjs):
//
//   export E2E_DIR=$VEILED_B/e2e E2E_RPC_PORT=28899 E2E_FAUCET_PORT=29900
//   scripts/e2e/start-localnet.sh --reset && (source scripts/e2e/env.sh && node scripts/e2e/setup-market.mjs)
//   VEILED_E2E_DIR=$E2E_DIR solana/scripts/test-sdk.sh localnet
//
// Covers initialize (upgrade-authority gate), the tree-0 bootstrap (7 advance_tree steps in one transaction), the
// timelocked screening-signer rotation (propose_config / apply_config; localnet timelock 0), register_market
// (relayer-paid; external markets start unlisted), deposit with a screening attestation sent as a v0 transaction through
// the protocol lookup table, and the self-CPI events read back from the RPC's getTransaction (inner instructions +
// loaded addresses).
import { readFileSync } from 'node:fs';
import { ed25519 } from '@noble/curves/ed25519';
import {
  AddressLookupTableProgram, ComputeBudgetProgram, Connection, Keypair, PublicKey, TransactionMessage, VersionedTransaction,
  type TransactionInstruction,
} from '@solana/web3.js';
import { describe, expect, it } from 'vitest';
import {
  ERRORS, configPda, decodeConfig, decodeMarketRecord, decodeTree, eventAuthorityPda, eventsFromTransaction,
  globalLookupTableAddresses, ix, marketAccounts, poolUsdcPda, screenMessage, screeningInstruction, treePda,
  type DepositedEvent,
} from '../../packages/sdk/src/program/index.js';

const dir = process.env.VEILED_E2E_DIR;
const run = dir ? describe : describe.skip;

run('localnet (real program)', () => {
  const local = dir ? JSON.parse(readFileSync(`${dir}/localnet.json`, 'utf8')) : {};
  const admin = dir ? Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(`${dir}/admin.json`, 'utf8')))) : Keypair.generate();
  const conn = new Connection(local.rpc ?? 'http://127.0.0.1:1', 'confirmed');
  const usdc = new PublicKey(local.usdcMint ?? PublicKey.default);
  const daoUsdc = new PublicKey(local.daoUsdc ?? PublicKey.default);
  const market = new PublicKey(local.market ?? PublicKey.default);
  // Throwaway screening key for this run (set with update_config when the program is already initialized).
  const screenerSk = ed25519.utils.randomPrivateKey();
  const screener = new PublicKey(ed25519.getPublicKey(screenerSk));

  async function send(ixs: TransactionInstruction[], lookupTables: Awaited<ReturnType<typeof getTables>> = []) {
    const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash();
    const msg = new TransactionMessage({
      payerKey: admin.publicKey,
      recentBlockhash: blockhash,
      instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }), ...ixs],
    }).compileToV0Message(lookupTables);
    const tx = new VersionedTransaction(msg);
    tx.sign([admin]);
    const sig = await conn.sendTransaction(tx, { skipPreflight: true });
    const res = await conn.confirmTransaction({ signature: sig, blockhash, lastValidBlockHeight }, 'confirmed');
    const got = await conn.getTransaction(sig, { commitment: 'confirmed', maxSupportedTransactionVersion: 0 });
    if (res.value.err) throw new Error(`${JSON.stringify(res.value.err)}\n${got?.meta?.logMessages?.join('\n')}`);
    return got!;
  }

  async function getTables(treeIds: number[]): Promise<import('@solana/web3.js').AddressLookupTableAccount[]> {
    const slot = await conn.getSlot('finalized');
    const [create, table] = AddressLookupTableProgram.createLookupTable({ authority: admin.publicKey, payer: admin.publicKey, recentSlot: slot });
    const addresses = globalLookupTableAddresses({ usdcMint: usdc, daoUsdc, treeIds });
    await send([create, AddressLookupTableProgram.extendLookupTable({ lookupTable: table, authority: admin.publicKey, payer: admin.publicKey, addresses })]);
    // Usable from the next slot.
    const start = await conn.getSlot();
    while ((await conn.getSlot()) <= start + 1) await new Promise((r) => setTimeout(r, 200));
    const acc = (await conn.getAddressLookupTable(table)).value;
    if (!acc) throw new Error('lookup table missing');
    return [acc];
  }

  const params = (screeningSigner: PublicKey) => ({
    cluster: 3, guardian: admin.publicKey, screeningSigner, minFee: 10_000n, maxFee: 1_000_000n, minDeposit: 1_000_000n,
    maxDeposit: 10_000_000_000n, walletCap24h: 25_000_000_000n, tvlCap: 1_000_000_000_000n, maxBuyBps: 1_000, attestationMaxTtl: 3600n,
  });

  it('initialize + tree bootstrap (or rotate the screening signer), register, deposit through the ALT, events from RPC', async () => {
    const existing = await conn.getAccountInfo(configPda());
    if (!existing) {
      await send([ix.initialize({ admin: admin.publicKey, usdcMint: usdc, daoUsdc, params: params(screener) })]);
    } else {
      // Timelocked (§12 F-04); the localnet timelock is 0, so it applies in the same transaction.
      const tx = await send([
        ix.proposeConfig({ admin: admin.publicKey, update: { screeningSigner: screener } }),
        ix.applyConfig({ admin: admin.publicKey }),
      ]);
      expect(eventsFromTransaction(tx).map((e) => e.name)).toContain('ConfigProposed');
    }
    // Tree 0: created by 7 permissionless advance_tree steps (a no-op when it already exists).
    const t0 = await conn.getAccountInfo(treePda(0));
    if (!t0 || t0.data.length < 66_880) {
      const tx = await send(ix.advanceTreeInstructions({ payer: admin.publicKey, id: 0, currentDataLength: t0?.data.length ?? 0 }));
      expect(eventsFromTransaction(tx).filter((e) => e.name === 'TreeAdvanced')).toEqual([{ name: 'TreeAdvanced', tree: 0 }]);
    }
    const cfg = decodeConfig((await conn.getAccountInfo(configPda()))!.data);
    expect(cfg.screeningSigner.equals(screener)).toBe(true);
    expect(cfg.pendingEta).toBe(0n);
    expect(cfg.usdcMint.equals(usdc)).toBe(true);
    expect(cfg.cluster).toBe(3);
    expect(cfg.treasuryUsdc.toBase58()).toBe('CpNd5VxBvNnvbmF4wGQiZgN2uyc9m2TNCiLPM6jLgw85');
    const active = cfg.activeTree;
    expect(decodeTree((await conn.getAccountInfo(treePda(active)))!.data).id).toBe(active);

    // Initializing twice fails (config exists).
    await expect(send([ix.initialize({ admin: admin.publicKey, usdcMint: usdc, daoUsdc, params: params(screener) })])).rejects.toThrow();
    // A rollover before the active tree is nearly full is refused.
    await expect(send([ix.advanceTree({ payer: admin.publicKey, id: active + 1 })])).rejects.toThrow(
      new RegExp(`"Custom":${ERRORS.TreeNotFull}`),
    );

    // Registration: permissionless, paid by the relayer (here the admin key plays the relayer).
    const m = marketAccounts(market);
    if (!(await conn.getAccountInfo(m.record))) await send([ix.registerMarket({ payer: admin.publicKey, market })]);
    const rec = decodeMarketRecord((await conn.getAccountInfo(m.record))!.data);
    expect(rec.market.equals(market)).toBe(true);
    expect(rec.listed).toBe(rec.curated); // external markets start unlisted (§12 F-05)
    expect(rec.yesMint.equals(m.yesMint)).toBe(true);

    // Deposit 25 USDC with an attestation, as a v0 transaction through the protocol lookup table.
    const tables = await getTables([active]);
    const tree0 = decodeTree((await conn.getAccountInfo(treePda(active)))!.data);
    const pool0 = BigInt((await conn.getTokenAccountBalance(poolUsdcPda())).value.amount);
    const expiresAt = BigInt((await conn.getBlockTime(await conn.getSlot()))!) + 600n;
    const msg = screenMessage(admin.publicKey, expiresAt, 3);
    const attestation = screeningInstruction({ signer: screener, signature: ed25519.sign(msg, screenerSk), subject: admin.publicKey, expiresAt, cluster: 3 });
    const inner = new Uint8Array(32);
    inner[31] = 7;
    const memo = Uint8Array.from({ length: 79 }, (_, i) => i);
    const tx = await send([attestation, ix.deposit({ depositor: admin.publicKey, usdcMint: usdc, activeTree: active, amount: 25_000_000n, inner, memo })], tables);
    // The event authority came from the lookup table, so event parsing must resolve loaded addresses.
    expect(tx.meta!.loadedAddresses!.readonly.map((k) => k.toBase58())).toContain(eventAuthorityPda().toBase58());
    const evs = eventsFromTransaction(tx);
    expect(evs.map((e) => e.name)).toEqual(['Deposited']);
    const d = evs[0] as DepositedEvent;
    expect(d.amount).toBe(25_000_000n);
    expect(d.tree).toBe(active);
    expect(d.depositor.equals(admin.publicKey)).toBe(true);
    expect(d.index).toBe(tree0.nextIndex);
    expect(Buffer.from(d.memo).equals(Buffer.from(memo))).toBe(true);
    // No "Program data:" line carries it: it is only in the inner instruction.
    expect(tx.meta!.logMessages!.some((l) => l.startsWith('Program data: '))).toBe(false);
    const tree1 = decodeTree((await conn.getAccountInfo(treePda(active)))!.data);
    expect(tree1.nextIndex).toBe(tree0.nextIndex + 2n);
    expect(Buffer.from(tree1.root).equals(Buffer.from(d.root))).toBe(true);
    expect(BigInt((await conn.getTokenAccountBalance(poolUsdcPda())).value.amount)).toBe(pool0 + 25_000_000n);

    // The same deposit without the attestation is refused with the program's error.
    await expect(send([ix.deposit({ depositor: admin.publicKey, usdcMint: usdc, activeTree: active, amount: 1_000_000n, inner, memo })], tables)).rejects.toThrow(
      new RegExp(`"Custom":${ERRORS.MissingAttestation}`),
    );
  }, 120_000);
});
