// POST /v1/relay validation, driven by the real spend_v2 proofs in circuits/fixtures/v2.json. Every rejection the
// relayer makes before spending SOL has a case here; the chain (RPC, sender, lookup tables) is faked.
import { Ed25519Program, PublicKey } from '@solana/web3.js';
import { afterAll, describe, expect, it } from 'vitest';
import { RelayService } from '../src/relayer/relayer.js';
import { SendFailed, SimulationFailed, TxTooLarge } from '../src/relayer/sender.js';
import { ProviderUnavailable, type ScreeningProvider } from '../src/screening/screening.js';
import { ApiError } from '../src/util/errors.js';
import { stopProofWorkers } from '../src/veiled/ext.js';
import { FIX_MARKET, fx } from './helpers/fixtures.js';
import { body, makeEnv } from './helpers/relay-env.js';

const T = fx.transacts;
const N = fx.negative;

afterAll(() => stopProofWorkers());

async function rejects(p: Promise<unknown>, code: string, status?: number) {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(ApiError);
    expect((e as ApiError).code).toBe(code);
    if (status) expect((e as ApiError).status).toBe(status);
    return e as ApiError;
  }
  throw new Error(`expected ${code}, the relay succeeded`);
}

describe('relay: accepted (real proofs)', () => {
  it('BUY: verifies the proof, builds transact and sends it once; a replay is idempotent', async () => {
    const env = await makeEnv();
    const res = await env.relay(body(T.BUY));
    expect(res).toMatchObject({ status: 'confirmed', idempotent: false, slot: 1234 });
    expect(env.run).toHaveBeenCalledTimes(1);
    const [ixs, alts] = env.run.mock.calls[0];
    expect(alts).toHaveLength(1);
    expect(ixs).toHaveLength(1);
    const ix = ixs[0];
    expect(ix.programId.toBase58()).toBe(fx.placeholders.programId.base58);
    // relayer_usdc is the fee account bound in the proof; the market is the fixture market.
    expect(ix.keys.some((k: { pubkey: PublicKey }) => k.pubkey.toBase58() === fx.placeholders.feeRecipientTokenAccount.base58)).toBe(true);
    expect(ix.keys.some((k: { pubkey: PublicKey }) => k.pubkey.toBase58() === FIX_MARKET)).toBe(true);

    const again = await env.relay(body(T.BUY));
    expect(again).toMatchObject({ status: 'confirmed', idempotent: true, signature: res.signature });
    expect(env.run).toHaveBeenCalledTimes(1);
    const id = RelayService.relayId(Buffer.from(T.BUY.nf1Hex, 'hex'), Buffer.from(T.BUY.nf2Hex, 'hex'));
    expect((await env.repo.getRelay(id))?.status).toBe('confirmed');
  });

  it('SELL and REDEEM (statement uses the record market id and side)', async () => {
    const env = await makeEnv();
    await expect(env.relay(body(T.SELL))).resolves.toMatchObject({ status: 'confirmed' });
    env.market = { ...env.market!, resolved: true, winningSide: T.REDEEM.side };
    await expect(env.relay(body(T.REDEEM))).resolves.toMatchObject({ status: 'confirmed' });
  });

  it('WITHDRAW: prepends the screening attestation for the recipient (Ed25519 program)', async () => {
    const env = await makeEnv();
    await env.relay(body(T.WITHDRAW));
    const [ixs] = env.run.mock.calls[0];
    expect(ixs).toHaveLength(2);
    expect(ixs[0].programId.equals(Ed25519Program.programId)).toBe(true);
    // The attested message (57 B) carries the recipient's address.
    expect(Buffer.from(ixs[0].data).includes(new PublicKey(T.WITHDRAW.args.recipient).toBuffer())).toBe(true);
  });

  it("WITHDRAW to a wallet without a USDC account: creates it inline (counted against the hourly budget)", async () => {
    const env = await makeEnv();
    const { getAssociatedTokenAddressSync } = await import('@solana/spl-token');
    const ata = getAssociatedTokenAddressSync(new PublicKey(env.state.config!.usdcMint), new PublicKey(T.WITHDRAW.args.recipient), true);
    env.rpc.missing.add(ata.toBase58());
    await env.relay(body(T.WITHDRAW));
    const [ixs] = env.run.mock.calls[0];
    expect(ixs).toHaveLength(3); // create ATA, ed25519, transact
    expect(await env.repo.ataCreationsSince(0)).toBe(1);
  });

  it('falls back to a separate setup transaction when the inline one is too large', async () => {
    const env = await makeEnv();
    const { getAssociatedTokenAddressSync } = await import('@solana/spl-token');
    env.rpc.missing.add(getAssociatedTokenAddressSync(new PublicKey(env.state.config!.usdcMint), new PublicKey(T.WITHDRAW.args.recipient), true).toBase58());
    env.run.mockRejectedValueOnce(new TxTooLarge('transaction is 1301 bytes'));
    await expect(env.relay(body(T.WITHDRAW))).resolves.toMatchObject({ status: 'confirmed' });
    expect(env.run).toHaveBeenCalledTimes(3);
    expect(env.run.mock.calls[1][0]).toHaveLength(1); // the ATA alone
    expect(env.run.mock.calls[2][0]).toHaveLength(2); // ed25519 + transact
  });

  it('curated market: creator_usdc is the Treasury USDC account', async () => {
    const env = await makeEnv();
    env.state.record = { ...env.state.record!, curated: true };
    await env.relay(body(T.BUY));
    const ix = env.run.mock.calls[0][0][0];
    const treasury = env.state.config!.treasuryUsdc!;
    expect(ix.keys.some((k: { pubkey: PublicKey }) => k.pubkey.toBase58() === treasury)).toBe(true);
  });
});

describe('relay: rejected before anything is sent', () => {
  const cases: [string, (env: Awaited<ReturnType<typeof makeEnv>>) => Promise<unknown>, string, number?][] = [
    ['relayer paused', async (env) => { env.svc.paused = true; return env.relay(body(T.BUY)); }, 'relayer_paused', 503],
    ['nf1 == nf2', (env) => env.relay(body(T.BUY, { nf2: T.BUY.nf1Hex })), 'duplicate_nullifier', 400],
    ['same note twice (fixture)', (env) => env.relay(body(N.same_note_twice)), 'duplicate_nullifier'],
    ['BUY with side 0', (env) => env.relay(body(T.BUY, {}, { side: 0 })), 'bad_side'],
    ['WITHDRAW with a side', (env) => env.relay(body(T.WITHDRAW, {}, { side: 1 })), 'bad_side'],
    ['BUY revealing the origin (fixture reveal_on_buy)', (env) => env.relay(body(N.reveal_on_buy)), 'bad_reveal'],
    ['WITHDRAW without reveal', (env) => env.relay(body(T.WITHDRAW, {}, { reveal_origin: 0 })), 'bad_reveal'],
    ['BUY with a recipient', (env) => env.relay(body(T.BUY, {}, { recipient: T.WITHDRAW.args.recipient })), 'unexpected_recipient'],
    ['BUY without market', (env) => env.relay(body(T.BUY, { market: undefined })), 'market_required'],
    ['WITHDRAW with a market', (env) => env.relay(body(T.WITHDRAW, { market: FIX_MARKET })), 'unexpected_market'],
    ['WITHDRAW without recipient', (env) => env.relay(body(T.WITHDRAW, {}, { recipient: '11111111111111111111111111111111' })), 'recipient_required'],
    ['valid_until too close', (env) => env.relay(body(T.BUY, {}, { valid_until: Math.floor(Date.now() / 1000) + 5 })), 'expired'],
    ['out_amount <= fee', (env) => env.relay(body(T.BUY, {}, { out_amount: T.BUY.args.fee })), 'bad_amount'],
    ['fee payer below the refuse threshold', async (env) => { env.rpc.balanceLamports = 1e7; return env.relay(body(T.BUY)); }, 'relayer_underfunded', 503],
    ['program not initialized', async (env) => { env.state.config = null; return env.relay(body(T.BUY)); }, 'program_not_initialized', 503],
    ['not a pm-AMM market', async (env) => { env.market = null; return env.relay(body(T.BUY)); }, 'not_a_market'],
    ['market not registered', async (env) => { env.state.record = null; return env.relay(body(T.BUY)); }, 'market_not_registered'],
    ['market collateral is not the pool USDC', async (env) => { env.market = { ...env.market!, collateralMint: FIX_MARKET }; return env.relay(body(T.BUY)); }, 'wrong_collateral'],
    ['BUY on a delisted market', async (env) => { env.state.record = { ...env.state.record!, listed: false }; return env.relay(body(T.BUY)); }, 'market_delisted'],
    ['SELL on a delisted market is allowed until the end: resolved market rejected', async (env) => { env.market = { ...env.market!, resolved: true, winningSide: 1 }; return env.relay(body(T.SELL)); }, 'market_closed'],
    ['BUY in the last 30 s', async (env) => { env.market = { ...env.market!, endTs: Math.floor(Date.now() / 1000) + 10 }; return env.relay(body(T.BUY)); }, 'market_closed'],
    ['BUY after the pool settled', async (env) => { env.state.record = { ...env.state.record!, settled: true, winningSide: 1 }; return env.relay(body(T.BUY)); }, 'market_closed'],
    ['REDEEM before resolution', (env) => env.relay(body(T.REDEEM)), 'market_not_resolved'],
    ['REDEEM of the losing side', async (env) => { env.market = { ...env.market!, resolved: true, winningSide: 3 - T.REDEEM.side }; return env.relay(body(T.REDEEM)); }, 'losing_side'],
    ['REDEEM losing side after settle (record wins)', async (env) => { env.state.record = { ...env.state.record!, settled: true, winningSide: 3 - T.REDEEM.side }; env.market = { ...env.market!, resolved: true, winningSide: T.REDEEM.side }; return env.relay(body(T.REDEEM)); }, 'losing_side'],
    ['fee below the on-chain min_fee', async (env) => { env.state.config = { ...env.state.config!, minFee: 1_000_000n }; return env.relay(body(T.BUY)); }, 'fee_too_low'],
    ['root not in the ring', async (env) => { env.state.roots = env.state.roots.filter((r) => r !== T.BUY.args.root); return env.relay(body(T.BUY)); }, 'unknown_root'],
    ['nullifier already spent on chain', async (env) => { env.state.spent = true; return env.relay(body(T.BUY)); }, 'nullifier_spent', 409],
    ['fee tampered after proving (fixture)', (env) => env.relay(body(N.fee_tampered)), 'invalid_proof'],
    ['bad proof bytes (fixture)', (env) => env.relay(body(N.bad_proof)), 'invalid_proof'],
    ['proof of another statement (fixture)', (env) => env.relay(body(N.bad_proof_other_statement)), 'invalid_proof'],
    ['mint redirected to another key (fixture)', (env) => env.relay(body(N.transfer_mint_to_other_pk)), 'invalid_proof'],
    ['memo changed after proving', (env) => env.relay(body(T.BUY, {}, { new_memo: T.BUY.args.change_memo })), 'invalid_proof'],
    ['min_output raised after proving', (env) => env.relay(body(T.BUY, {}, { min_output: '2' })), 'invalid_proof'],
    ['proof bound to another fee account', async (env) => { (env.svc.opts as { feeAccount?: PublicKey }).feeAccount = new PublicKey(FIX_MARKET); return env.relay(body(T.BUY)); }, 'invalid_proof'],
    ['WITHDRAW to a wallet that is not the origin (fixture: proof valid)', (env) => env.relay(body(N.withdraw_wrong_origin)), 'origin_mismatch'],
    ['WITHDRAW with swapped origin (fixture)', (env) => env.relay(body(N.withdraw_origin_swapped)), 'invalid_proof'],
  ];
  for (const [name, run, code, status] of cases) {
    it(name, async () => {
      const env = await makeEnv();
      await rejects(run(env), code, status);
      expect(env.run).not.toHaveBeenCalled();
    });
  }

  it('fee too low for the cost at the configured SOL price', async () => {
    const env = await makeEnv({ fees: { solUsd: 150, marginBps: 2000, priorityMicroLamports: 20_000, cuLimit: 1_000_000, minFee: 10_000n } });
    const e = await rejects(env.relay(body(T.BUY)), 'fee_too_low');
    expect(BigInt((e.details as { required: string }).required)).toBeGreaterThan(300_000n);
  });

  it('nullifier recorded as spent by the indexer', async () => {
    const env = await makeEnv();
    await env.repo.applyTx({
      signature: 'x', slot: 1, blockTime: null, finalized: true, leaves: [], roots: [],
      nullifiers: [T.BUY.nf2Hex], events: [], registered: [],
    } as never);
    await rejects(env.relay(body(T.BUY)), 'nullifier_spent');
  });

  it('busy: max in-flight relays reached', async () => {
    const env = await makeEnv({ maxInflight: 0 });
    await rejects(env.relay(body(T.BUY)), 'relayer_busy', 503);
  });

  it('per-nullifier rate limit', async () => {
    const env = await makeEnv({ nullifierPer10Min: 2 });
    await rejects(env.relay(body(T.BUY, {}, { side: 0 })), 'bad_side');
    await rejects(env.relay(body(T.BUY, {}, { side: 0 })), 'bad_side');
    await rejects(env.relay(body(T.BUY)), 'nullifier_rate_limited', 429);
  });

  it('screening refuses the recipient (deny list)', async () => {
    const { DenylistProvider } = await import('../src/screening/screening.js');
    const env = await makeEnv({}, new DenylistProvider(new Set([T.WITHDRAW.args.recipient])));
    await rejects(env.relay(body(T.WITHDRAW)), 'screening_refused', 403);
    expect(env.run).not.toHaveBeenCalled();
  });

  it('screening provider down: fails closed', async () => {
    const down: ScreeningProvider = { name: 'range', check: async () => { throw new ProviderUnavailable('timeout'); } } as ScreeningProvider;
    const env = await makeEnv({}, down);
    await rejects(env.relay(body(T.WITHDRAW)), 'screening_unavailable', 503);
  });

  it('token account creation budget exhausted', async () => {
    const env = await makeEnv({ ataCreatesPerHour: 0 });
    const { getAssociatedTokenAddressSync } = await import('@solana/spl-token');
    env.rpc.missing.add(getAssociatedTokenAddressSync(new PublicKey(env.state.config!.usdcMint), new PublicKey(T.WITHDRAW.args.recipient), true).toBase58());
    await rejects(env.relay(body(T.WITHDRAW)), 'ata_budget_exhausted', 503);
  });

  it('a concurrent attempt on the same note pair is refused', async () => {
    const env = await makeEnv();
    const id = RelayService.relayId(Buffer.from(T.BUY.nf1Hex, 'hex'), Buffer.from(T.BUY.nf2Hex, 'hex'));
    await env.repo.claimRelay({ id, nf1: T.BUY.nf1Hex, nf2: T.BUY.nf2Hex, action: 1, market: FIX_MARKET });
    await rejects(env.relay(body(T.BUY)), 'relay_in_progress', 409);
  });

  it('malformed bodies are input errors', async () => {
    const env = await makeEnv();
    await expect(env.relay({})).rejects.toThrow(/args/);
    await expect(env.relay(body(T.BUY, { nf1: 'zz' }))).rejects.toThrow(/nf1/);
    await expect(env.relay(body(T.BUY, {}, { proof: '00' }))).rejects.toThrow(/proof/);
    await expect(env.relay(body(T.BUY, {}, { new_memo: 'ab'.repeat(97) }))).rejects.toThrow(/new_memo/);
    await expect(env.relay(body(T.BUY, {}, { action: 5 }))).rejects.toThrow(/action/);
  });
});

describe('relay: chain failures', () => {
  it('simulation failure → 422 with the program error; notes stay unspent and the pair can be retried', async () => {
    const env = await makeEnv();
    env.run.mockRejectedValueOnce(
      new SimulationFailed({ InstructionError: [2, { Custom: 6005 }] }, ['Program log: AnchorError occurred. Error Code: SlippageExceeded. Error Number: 6005. Error Message: slippage.'], 400_000),
    );
    const e = await rejects(env.relay(body(T.BUY)), 'simulation_failed', 422);
    expect((e.details as { program_error: number }).program_error).toBe(6005);
    await expect(env.relay(body(T.BUY))).resolves.toMatchObject({ status: 'confirmed', idempotent: false });
  });

  it('confirmation timeout → reported as sent (outcome unknown), replay returns the same signature', async () => {
    const env = await makeEnv();
    env.run.mockRejectedValueOnce(new SendFailed('not confirmed before the timeout', '4'.repeat(88)));
    await expect(env.relay(body(T.BUY))).resolves.toMatchObject({ status: 'sent', signature: '4'.repeat(88) });
    await expect(env.relay(body(T.BUY))).resolves.toMatchObject({ status: 'sent', idempotent: true });
    expect(env.run).toHaveBeenCalledTimes(1);
  });

  it('on-chain failure → 502, retry allowed', async () => {
    const env = await makeEnv();
    env.run.mockRejectedValueOnce(new SendFailed('transaction failed on chain', '3'.repeat(88), { InstructionError: [1, { Custom: 1 }] }));
    await rejects(env.relay(body(T.BUY)), 'send_failed', 502);
    await expect(env.relay(body(T.BUY))).resolves.toMatchObject({ status: 'confirmed' });
  });
});

describe('quote', () => {
  it('BUY quote: fee floor, pm-AMM 2% fee, min_output with slippage, fee account', async () => {
    const env = await makeEnv();
    const q = await env.svc.quote({ action: 'buy', market: FIX_MARKET, side: 1, amount: 10_000_000n, slippageBps: 100 });
    expect(q.relayer_fee).toBe('10000');
    expect(BigInt(q.pmamm_fee)).toBe(((10_000_000n - 10_000n) * 200n) / 10_000n);
    expect(BigInt(q.min_output)).toBe((BigInt(q.expected_output) * 9900n) / 10_000n);
    expect(q.fee_recipient).toBe(fx.placeholders.feeRecipientTokenAccount.base58);
    expect(q.price_after!).toBeGreaterThan(q.price_before!);
  });

  it('SELL, REDEEM and WITHDRAW quotes', async () => {
    const env = await makeEnv();
    const s = await env.svc.quote({ action: 'sell', market: FIX_MARKET, side: 2, amount: 5_000_000n, slippageBps: 50 });
    expect(BigInt(s.expected_output)).toBeGreaterThan(0n);
    await rejects(env.svc.quote({ action: 'redeem', market: FIX_MARKET, side: 1, amount: 5_000_000n, slippageBps: 0 }), 'market_not_resolved');
    env.market = { ...env.market!, resolved: true, winningSide: 1 };
    const r = await env.svc.quote({ action: 'redeem', market: FIX_MARKET, side: 1, amount: 5_000_000n, slippageBps: 0 });
    expect(r.expected_output).toBe(String(5_000_000 - 10_000));
    const w = await env.svc.quote({ action: 'withdraw', amount: 1_000_000n, slippageBps: 0, recipient: T.WITHDRAW.args.recipient });
    expect(w.expected_output).toBe(String(1_000_000 - 10_000));
    await rejects(env.svc.quote({ action: 'withdraw', amount: 5_000n, slippageBps: 0 }), 'amount_too_small');
  });
});
