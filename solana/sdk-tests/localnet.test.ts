// The SDK against the real program on a solana-test-validator (scripts/e2e harness: real pm-AMM, SPL Token, Metaplex,
// veiled.so upgradeable with the harness admin as upgrade authority). Runs only when VEILED_E2E_DIR points at a
// harness directory with admin.json and localnet.json (scripts/e2e/start-localnet.sh + setup-market.mjs):
//
//   export E2E_DIR=$VEILED_B/e2e E2E_RPC_PORT=28899 E2E_FAUCET_PORT=29900
//   scripts/e2e/start-localnet.sh --reset && (source scripts/e2e/env.sh && node scripts/e2e/setup-market.mjs)
//   VEILED_E2E_DIR=$E2E_DIR solana/scripts/test-sdk.sh localnet
//
// Covers initialize (upgrade-authority gate), update_config, register_market (relayer-paid), deposit with a screening
// attestation sent as a v0 transaction through the protocol lookup table, and the self-CPI events read back from the
// RPC's getTransaction (inner instructions + loaded addresses).
import { readFileSync } from 'node:fs';
import { ed25519 } from '@noble/curves/ed25519';
import {
  AddressLookupTableProgram, ComputeBudgetProgram, Connection, Keypair, PublicKey, TransactionMessage, VersionedTransaction,
  type TransactionInstruction,
} from '@solana/web3.js';
import { describe, expect, it } from 'vitest';
import {
  ERRORS, associatedTokenAddress, configPda, decodeConfig, decodeMarketRecord, decodeTree, eventAuthorityPda,
  eventsFromTransaction, globalLookupTableAddresses, ix, marketAccounts, screenMessage, screeningInstruction, treePda,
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

  async function getTables(): Promise<import('@solana/web3.js').AddressLookupTableAccount[]> {
    const slot = await conn.getSlot('finalized');
    const [create, table] = AddressLookupTableProgram.createLookupTable({ authority: admin.publicKey, payer: admin.publicKey, recentSlot: slot });
    const addresses = globalLookupTableAddresses({ usdcMint: usdc, daoUsdc, relayerUsdc: associatedTokenAddress(admin.publicKey, usdc) });
    await send([create, AddressLookupTableProgram.extendLookupTable({ lookupTable: table, authority: admin.publicKey, payer: admin.publicKey, addresses })]);
    // Usable from the next slot.
    const start = await conn.getSlot();
    while ((await conn.getSlot()) <= start + 1) await new Promise((r) => setTimeout(r, 200));
    const acc = (await conn.getAddressLookupTable(table)).value;
    if (!acc) throw new Error('lookup table missing');
    return [acc];
  }

  it('initialize (or rotate the screening signer), register, deposit through the ALT, events from RPC', async () => {
    const existing = await conn.getAccountInfo(configPda());
    if (!existing) {
      await send([
        ix.initialize({
          admin: admin.publicKey, usdcMint: usdc, daoUsdc,
          params: {
            cluster: 3, guardian: admin.publicKey, screeningSigner: screener, minFee: 10_000n, maxDeposit: 10_000_000_000n,
            walletCap24h: 25_000_000_000n, tvlCap: 1_000_000_000_000n, attestationMaxTtl: 3600n,
          },
        }),
      ]);
    } else {
      await send([ix.updateConfig({ admin: admin.publicKey, update: { screeningSigner: screener } })]);
    }
    const cfg = decodeConfig((await conn.getAccountInfo(configPda()))!.data);
    expect(cfg.screeningSigner.equals(screener)).toBe(true);
    expect(cfg.usdcMint.equals(usdc)).toBe(true);
    expect(cfg.cluster).toBe(3);

    // Initializing twice fails (config exists).
    await expect(
      send([ix.initialize({
        admin: admin.publicKey, usdcMint: usdc, daoUsdc,
        params: { cluster: 3, guardian: admin.publicKey, screeningSigner: screener, minFee: 1n, maxDeposit: 1n, walletCap24h: 1n, tvlCap: 1n, attestationMaxTtl: 1n },
      })]),
    ).rejects.toThrow();

    // Registration: permissionless, paid by the relayer (here the admin key plays the relayer).
    const m = marketAccounts(market);
    if (!(await conn.getAccountInfo(m.record))) await send([ix.registerMarket({ payer: admin.publicKey, market })]);
    const rec = decodeMarketRecord((await conn.getAccountInfo(m.record))!.data);
    expect(rec.market.equals(market)).toBe(true);
    expect(rec.listed).toBe(true);
    expect(rec.yesMint.equals(m.yesMint)).toBe(true);

    // Deposit 25 USDC with an attestation, as a v0 transaction through the protocol lookup table.
    const tables = await getTables();
    const tree0 = decodeTree((await conn.getAccountInfo(treePda()))!.data);
    const tvl0 = cfg.tvl;
    const expiresAt = BigInt((await conn.getBlockTime(await conn.getSlot()))!) + 600n;
    const msg = screenMessage(admin.publicKey, expiresAt, 3);
    const attestation = screeningInstruction({ signer: screener, signature: ed25519.sign(msg, screenerSk), subject: admin.publicKey, expiresAt, cluster: 3 });
    const inner = new Uint8Array(32);
    inner[31] = 7;
    const memo = Uint8Array.from({ length: 79 }, (_, i) => i);
    const tx = await send([attestation, ix.deposit({ depositor: admin.publicKey, usdcMint: usdc, amount: 25_000_000n, inner, memo })], tables);
    // The event authority came from the lookup table, so event parsing must resolve loaded addresses.
    expect(tx.meta!.loadedAddresses!.readonly.map((k) => k.toBase58())).toContain(eventAuthorityPda().toBase58());
    const evs = eventsFromTransaction(tx);
    expect(evs.map((e) => e.name)).toEqual(['Deposited']);
    const d = evs[0] as DepositedEvent;
    expect(d.amount).toBe(25_000_000n);
    expect(d.depositor.equals(admin.publicKey)).toBe(true);
    expect(d.index).toBe(tree0.nextIndex);
    expect(Buffer.from(d.memo).equals(Buffer.from(memo))).toBe(true);
    // No "Program data:" line carries it: it is only in the inner instruction.
    expect(tx.meta!.logMessages!.some((l) => l.startsWith('Program data: '))).toBe(false);
    const tree1 = decodeTree((await conn.getAccountInfo(treePda()))!.data);
    expect(tree1.nextIndex).toBe(tree0.nextIndex + 2n);
    expect(Buffer.from(tree1.root).equals(Buffer.from(d.root))).toBe(true);
    expect(decodeConfig((await conn.getAccountInfo(configPda()))!.data).tvl).toBe(tvl0 + 25_000_000n);

    // The same deposit without the attestation is refused with the program's error.
    await expect(send([ix.deposit({ depositor: admin.publicKey, usdcMint: usdc, amount: 1_000_000n, inner, memo })], tables)).rejects.toThrow(
      new RegExp(`"Custom":${ERRORS.MissingAttestation}`),
    );
  }, 120_000);
});
