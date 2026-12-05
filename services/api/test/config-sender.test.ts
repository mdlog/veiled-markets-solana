// Env configuration (validation, redaction) and the transaction sender (size limit, simulate-first, confirmation).
import bs58 from 'bs58';
import { Keypair, SystemProgram, TransactionInstruction, PublicKey, VersionedTransaction } from '@solana/web3.js';
import { describe, expect, it, vi } from 'vitest';
import { ConfigError, DEFAULT_VEILED_PROGRAM_ID, describeConfig, loadConfig } from '../src/config.js';
import { isTransientRpcError, SendFailed, SimulationFailed, TxSender, TxTooLarge } from '../src/relayer/sender.js';

describe('config', () => {
  const base = { RPC_URL: 'https://rpc.example/?api-key=SECRET123' };

  it('defaults: devnet, mUSDC, the Veiled program id, relayer off', () => {
    const c = loadConfig(base);
    expect(c.cluster).toBe('devnet');
    expect(c.usdcMint).toBe('3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ');
    expect(c.veiledProgramId).toBe(DEFAULT_VEILED_PROGRAM_ID);
    expect(c.relayer.enabled).toBe(false);
    expect(loadConfig({ ...base, VEILED_PROGRAM_ID: 'none' }).veiledProgramId).toBeUndefined();
  });

  it('refuses unsafe or incomplete relayer setups', () => {
    const kp = bs58.encode(Keypair.generate().secretKey);
    expect(() => loadConfig({ ...base, RELAYER_ENABLED: 'true' })).toThrow(ConfigError);
    expect(() => loadConfig({ ...base, RELAYER_ENABLED: 'true', RELAYER_SECRET_KEY: kp })).toThrow(/SCREENING_SECRET_KEY/);
    expect(() => loadConfig({ ...base, CLUSTER: 'mainnet', RELAYER_ENABLED: 'true', RELAYER_SECRET_KEY: kp, SCREENING_SECRET_KEY: kp })).toThrow(/devnet/);
    expect(() => loadConfig({ ...base, RELAYER_SECRET_KEY: 'not-a-key' })).toThrow();
    expect(() => loadConfig({ ...base, CLUSTER: 'localnet' })).toThrow(/USDC_MINT/);
  });

  it('RELAYER_SOL_USD: a fixed price (default 150, 0 = the floors) or `pyth` with a positive fallback', () => {
    expect(loadConfig(base).relayer.solUsd).toBe(150);
    expect(loadConfig({ ...base, RELAYER_SOL_USD: '0' }).relayer.solUsd).toBe(0);
    expect(loadConfig({ ...base, RELAYER_SOL_USD: '72.5' }).relayer.solUsd).toBe(72.5);
    const p = loadConfig({ ...base, RELAYER_SOL_USD: ' Pyth ' }).relayer;
    expect(p.solUsd).toBe('pyth');
    expect(p.solUsdPyth).toEqual({ fallbackUsd: 150, maxAgeSec: 300, cacheSec: 60, account: undefined });
    expect(() => loadConfig({ ...base, RELAYER_SOL_USD: 'chainlink' })).toThrow(/RELAYER_SOL_USD/);
    expect(() => loadConfig({ ...base, RELAYER_SOL_USD: '-1' })).toThrow(/RELAYER_SOL_USD/);
    expect(() => loadConfig({ ...base, RELAYER_SOL_USD: 'pyth', RELAYER_SOL_USD_FALLBACK: '0' })).toThrow(/RELAYER_SOL_USD_FALLBACK/);
    expect(() => loadConfig({ ...base, PYTH_SOL_USD_ACCOUNT: 'not-a-key' })).toThrow(/PYTH_SOL_USD_ACCOUNT/);
  });

  it('describeConfig never contains secrets or RPC API keys', () => {
    const relayer = Keypair.generate();
    const screen = Keypair.generate();
    const c = loadConfig({
      ...base,
      RELAYER_ENABLED: 'true',
      RELAYER_SECRET_KEY: bs58.encode(relayer.secretKey),
      SCREENING_SECRET_KEY: JSON.stringify([...screen.secretKey]),
      RANGE_API_KEY: 'range-secret',
      ADMIN_TOKEN: 'admin-secret',
    });
    const text = JSON.stringify(describeConfig(c));
    for (const secret of ['SECRET123', 'range-secret', 'admin-secret', bs58.encode(relayer.secretKey), bs58.encode(screen.secretKey)]) {
      expect(text).not.toContain(secret);
    }
    expect(text).toContain(relayer.publicKey.toBase58()); // the fee payer address is public
  });
});

describe('TxSender', () => {
  const payer = Keypair.generate();
  const ix = SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: Keypair.generate().publicKey, lamports: 1 });
  const rpc = (over: Record<string, unknown> = {}) => ({
    getLatestBlockhash: async () => ({ blockhash: bs58.encode(Buffer.alloc(32, 1)), lastValidBlockHeight: 100 }),
    simulateTransaction: vi.fn(async () => ({ value: { err: null, logs: [], unitsConsumed: 100_000 } })),
    sendRawTransaction: vi.fn(async () => 'sig'),
    getSignatureStatuses: async () => ({ value: [{ slot: 7, confirmations: 1, err: null, confirmationStatus: 'confirmed' }] }),
    getBlockHeight: async () => 50,
    ...over,
  });

  it('simulates, tunes the CU limit from the simulation, sends and confirms', async () => {
    const r = rpc();
    const s = new TxSender(r as never, payer, { priorityMicroLamports: 1000, confirmTimeoutSec: 5 });
    const out = await s.run([ix], [], 1_000_000);
    expect(out).toMatchObject({ slot: 7, unitsConsumed: 100_000 });
    expect(r.simulateTransaction).toHaveBeenCalledTimes(1);
    expect(r.sendRawTransaction).toHaveBeenCalledTimes(1);
    expect(out.cuLimit).toBe(115_000);
  });

  it('keeps the full CU limit when tuning is off (pm-AMM swaps)', async () => {
    const r = rpc();
    const s = new TxSender(r as never, payer, { priorityMicroLamports: 1000, confirmTimeoutSec: 5 });
    const out = await s.run([ix], [], 1_200_000, { tune: false });
    expect(out.cuLimit).toBe(1_200_000);
    const sent = VersionedTransaction.deserialize((r.sendRawTransaction.mock.calls[0] as unknown as [Uint8Array])[0]);
    const cb = sent.message.compiledInstructions[0];
    expect(Buffer.from(cb.data).readUInt32LE(1)).toBe(1_200_000); // SetComputeUnitLimit
  });

  it('never sends when the simulation fails', async () => {
    const r = rpc({ simulateTransaction: async () => ({ value: { err: { InstructionError: [2, { Custom: 6007 }] }, logs: ['Program log: AnchorError occurred. Error Code: SlippageExceeded. Error Number: 6007. Error Message: Slippage exceeded.'], unitsConsumed: 1 } }) });
    const s = new TxSender(r as never, payer, { priorityMicroLamports: 0, confirmTimeoutSec: 5 });
    const e = await s.run([ix], [], 200_000).catch((x) => x);
    expect(e).toBeInstanceOf(SimulationFailed);
    expect(e.message).toBe('SlippageExceeded (6007): Slippage exceeded.');
    expect(r.sendRawTransaction).not.toHaveBeenCalled();
  });

  it('refuses transactions over 1232 bytes', async () => {
    const big = new TransactionInstruction({ programId: PublicKey.unique(), keys: [], data: Buffer.alloc(1200) });
    const s = new TxSender(rpc() as never, payer, { priorityMicroLamports: 0, confirmTimeoutSec: 5 });
    await expect(s.build([big], [], 200_000)).rejects.toBeInstanceOf(TxTooLarge);
  });

  it('retries RPC reads on transient errors (rate limits) and keeps polling a sent transaction through RPC hiccups', async () => {
    const limited = (n: number, v: unknown) => {
      let left = n;
      return vi.fn(async () => {
        if (left-- > 0) throw new Error('failed to get recent blockhash: Error: 429 Too Many Requests: Connection rate limits exceeded');
        return v;
      });
    };
    const blockhash = { blockhash: bs58.encode(Buffer.alloc(32, 1)), lastValidBlockHeight: 100 };
    let polls = 0;
    const r = rpc({
      getLatestBlockhash: limited(2, blockhash),
      simulateTransaction: limited(1, { value: { err: null, logs: [], unitsConsumed: 100_000 } }),
      getSignatureStatuses: async () => {
        if (polls++ < 2) throw new Error('fetch failed');
        return { value: [{ slot: 9, confirmations: 1, err: null, confirmationStatus: 'confirmed' }] };
      },
    });
    const s = new TxSender(r as never, payer, { priorityMicroLamports: 0, confirmTimeoutSec: 10, retryMs: 1 });
    await expect(s.run([ix], [], 200_000, { tune: false })).resolves.toMatchObject({ slot: 9 });
    expect(r.getLatestBlockhash).toHaveBeenCalledTimes(3);
    expect(r.simulateTransaction).toHaveBeenCalledTimes(2);
    // A persistent rate limit gives up after 4 attempts; a non-transient error is not retried.
    const down = rpc({ getLatestBlockhash: limited(10, blockhash) });
    await expect(new TxSender(down as never, payer, { priorityMicroLamports: 0, confirmTimeoutSec: 5, retryMs: 1 }).run([ix], [], 200_000)).rejects.toThrow(/429/);
    expect(down.getLatestBlockhash).toHaveBeenCalledTimes(4);
    expect(down.sendRawTransaction).not.toHaveBeenCalled();
    const bad = rpc({ getLatestBlockhash: vi.fn(async () => { throw new Error('invalid params'); }) });
    await expect(new TxSender(bad as never, payer, { priorityMicroLamports: 0, confirmTimeoutSec: 5, retryMs: 1 }).run([ix], [], 200_000)).rejects.toThrow(/invalid/);
    expect(bad.getLatestBlockhash).toHaveBeenCalledTimes(1);
    expect(isTransientRpcError(new Error('503 Service Unavailable'))).toBe(true);
    expect(isTransientRpcError(new Error('custom program error: 0x1772'))).toBe(false);
  });

  it('reports an on-chain failure and an expired blockhash', async () => {
    const failed = new TxSender(rpc({ getSignatureStatuses: async () => ({ value: [{ slot: 1, err: { InstructionError: [0, 'x'] }, confirmationStatus: 'confirmed' }] }) }) as never, payer, { priorityMicroLamports: 0, confirmTimeoutSec: 5 });
    await expect(failed.run([ix], [], 200_000)).rejects.toMatchObject({ onChainError: { InstructionError: [0, 'x'] } });
    const expired = new TxSender(rpc({ getSignatureStatuses: async () => ({ value: [null] }), getBlockHeight: async () => 101 }) as never, payer, { priorityMicroLamports: 0, confirmTimeoutSec: 5 });
    const e = await expired.run([ix], [], 200_000).catch((x) => x);
    expect(e).toBeInstanceOf(SendFailed);
    expect(e.message).toMatch(/expired/);
  });
});
