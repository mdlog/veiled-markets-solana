// POST /v1/relay validation, driven by the real spend_v2 proofs in circuits/fixtures/v2.json. Every rejection the
// relayer makes before spending SOL has a case here; the chain (RPC, sender, lookup tables) is faked.
import { Ed25519Program, PublicKey, type TransactionInstruction } from '@solana/web3.js';
import { afterAll, describe, expect, it } from 'vitest';
import { RelayService } from '../src/relayer/relayer.js';
import { SendFailed, SimulationFailed, TxTooLarge } from '../src/relayer/sender.js';
import { ProviderUnavailable, type ScreeningProvider } from '../src/screening/screening.js';
import { ApiError } from '../src/util/errors.js';
import { stopProofWorkers } from '../src/veiled/ext.js';
import { NULLIFIER_RENT, TOKEN_ACCOUNT_RENT } from '../src/relayer/fees.js';
import { deriveMarketPda } from '../src/sdk.js';
import { FIX_MARKET, fx } from './helpers/fixtures.js';
import { coder, program } from './helpers/program.js';
import { coderV3, programV3 } from './helpers/idl-v3.js';
import { body, fixtureMarket, makeEnv, NOW } from './helpers/relay-env.js';
import { ix as sdkIx } from '../../../packages/sdk/src/program/index.js';
import { PythSolUsd } from '../src/relayer/sol-price.js';
import { priceUpdate, pythChain } from './helpers/pyth.js';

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
    // The fee account bound in the proof is Treasury USDC (§12 F-01); the market is the fixture market.
    expect(fx.placeholders.feeRecipientTokenAccount.base58).toBe(program.treasuryUsdcPda.toBase58());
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
    // Swaps keep the full CU limit (pm-AMM accrual varies by second); a REDEEM may be tuned from its simulation.
    expect(env.run.mock.calls.map((c) => c[3])).toEqual([{ tune: false }, { tune: true }]);
    // Every market account is passed for REDEEM too: B's program fails with MissingMarketAccounts otherwise.
    const names = (program.idl.instructions.find((i) => i.name === 'transact')!.accounts as { name: string }[]).map((a) => a.name);
    for (const call of env.run.mock.calls) {
      const keys = (call[0] as TransactionInstruction[]).at(-1)!.keys;
      for (const n of ['record', 'market', 'pool_yes', 'pool_no', 'market_vault', 'dao_usdc', 'creator_usdc']) {
        expect(keys[names.indexOf(n)].pubkey.equals(program.programId), n).toBe(false); // not Anchor's None
      }
    }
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
    ['valid_until too close', (env) => env.relay(body(T.BUY, {}, { valid_until: NOW + 5 })), 'expired'],
    ['valid_until beyond now + 3600 (§12 I-07)', (env) => env.relay(body(T.BUY, {}, { valid_until: NOW + 3601 })), 'valid_until_too_far'],
    ['fee above the program max_fee (§12 F-01)', async (env) => { env.state.config = { ...env.state.config!, maxFee: 50_000n }; return env.relay(body(T.BUY)); }, 'fee_too_high'],
    ['BUY above max_buy_bps of the vault (§12 F-05)', async (env) => { env.state.config = { ...env.state.config!, maxBuyBps: 100 }; return env.relay(body(T.BUY)); }, 'buy_too_large'],
    ['tree_id of a tree that does not exist yet', (env) => env.relay(body(T.BUY, {}, { tree_id: 5 })), 'unknown_root'],
    ['BUY out_amount <= fee', (env) => env.relay(body(T.BUY, {}, { out_amount: T.BUY.args.fee })), 'bad_amount'],
    ['REDEEM out_amount <= fee', (env) => env.relay(body(T.REDEEM, {}, { out_amount: T.REDEEM.args.fee })), 'bad_amount'],
    ['WITHDRAW out_amount <= fee', (env) => env.relay(body(T.WITHDRAW, {}, { out_amount: T.WITHDRAW.args.fee })), 'bad_amount'],
    ['SELL of 0 shares', (env) => env.relay(body(T.SELL, {}, { out_amount: '0' })), 'bad_amount'],
    // 60,000 shares > the 50,000 fee (the old rule passed it), but at ~0.5 USDC/share they return ~29,000 < fee.
    ['SELL whose proceeds after slippage do not exceed the fee', (env) => env.relay(body(T.SELL, {}, { out_amount: '60000' })), 'proceeds_below_fee'],
    ['fee payer below the refuse threshold', async (env) => { env.rpc.balanceLamports = 1e7; return env.relay(body(T.BUY)); }, 'relayer_underfunded', 503],
    ['program not initialized', async (env) => { env.state.config = null; return env.relay(body(T.BUY)); }, 'program_not_initialized', 503],
    ['not a pm-AMM market', async (env) => { env.market = null; return env.relay(body(T.BUY)); }, 'not_a_market'],
    ['market not registered', async (env) => { env.state.record = null; return env.relay(body(T.BUY)); }, 'market_not_registered'],
    ['market collateral is not the pool USDC', async (env) => { env.market = { ...env.market!, collateralMint: FIX_MARKET }; return env.relay(body(T.BUY)); }, 'wrong_collateral'],
    ['BUY on an unlisted market (§12 F-05)', async (env) => { env.state.record = { ...env.state.record!, listed: false }; return env.relay(body(T.BUY)); }, 'market_not_listed'],
    ['SELL on a delisted market is allowed until the end: resolved market rejected', async (env) => { env.market = { ...env.market!, resolved: true, winningSide: 1 }; return env.relay(body(T.SELL)); }, 'market_closed'],
    ['BUY in the last 30 s', async (env) => { env.market = { ...env.market!, endTs: NOW + 10 }; return env.relay(body(T.BUY)); }, 'market_closed'],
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
    ['proof bound to another fee account than Treasury', async (env) => { env.state.config = { ...env.state.config!, treasuryUsdc: FIX_MARKET }; return env.relay(body(T.BUY)); }, 'invalid_proof'],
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

  it('BUY cap: within max_buy_bps × vault is accepted; the cap reads the market vault', async () => {
    const env = await makeEnv();
    // amount_in = 40 USDC − 0.1 fee = 39.9 USDC; vault 1,000 USDC: 3.99 % (399 bps) is exactly enough, 3.98 % is not.
    expect(T.BUY.args.fee).toBe('100000');
    env.state.config = { ...env.state.config!, maxBuyBps: 398 };
    const e = await rejects(env.relay(body(T.BUY)), 'buy_too_large');
    expect(e.details).toMatchObject({ max_amount_in: '39800000' });
    env.state.config = { ...env.state.config!, maxBuyBps: 399 };
    await expect(env.relay(body(T.BUY))).resolves.toMatchObject({ status: 'confirmed' });
  });

  it('the cap and listing apply to BUY only: SELL on an unlisted, capped market goes through', async () => {
    const env = await makeEnv();
    env.state.config = { ...env.state.config!, maxBuyBps: 1 };
    env.state.record = { ...env.state.record!, listed: false };
    await expect(env.relay(body(T.SELL))).resolves.toMatchObject({ status: 'confirmed' });
  });

  it('a fee at max_fee is accepted when the cost is above it (the relayer absorbs it, Treasury reimburses)', async () => {
    const env = await makeEnv({ fees: { solUsd: 150, marginBps: 2000, priorityMicroLamports: 20_000, cuLimit: 1_000_000, minFee: 10_000n } });
    env.state.config = { ...env.state.config!, maxFee: 100_000n };
    await expect(env.relay(body(T.BUY))).resolves.toMatchObject({ status: 'confirmed' });
  });

  it('unknown_root explains plainly that the client must sync and prove again', async () => {
    const env = await makeEnv();
    env.state.roots = env.state.roots.filter((r) => r !== T.BUY.args.root);
    const e = await rejects(env.relay(body(T.BUY)), 'unknown_root', 400);
    expect(e.message).toMatch(/sync the tree again and prove again/);
    expect(e.message).toMatch(/not spent/);
    expect(e.details).toMatchObject({ tree_id: 0, retry: 'reprove' });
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
    // 5–17 are the venue actions (relayer-venue, relayer-turbo, relayer-parlay and relayer-evidence tests); 18+ are not.
    await expect(env.relay(body(T.BUY, {}, { action: 18 }))).rejects.toThrow(/action/);
    await expect(env.relay(body(T.BUY, {}, { action: 0 }))).rejects.toThrow(/action/);
    await expect(env.relay(body(T.BUY, {}, { side: 5 }))).rejects.toThrow(/side/);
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

  it('program errors a client acts on keep their API code (UnknownRoot → unknown_root, BuyTooLarge → buy_too_large)', async () => {
    const env = await makeEnv();
    env.run.mockRejectedValueOnce(
      new SimulationFailed({ InstructionError: [2, { Custom: 6002 }] }, ['Program log: AnchorError occurred. Error Code: UnknownRoot. Error Number: 6002. Error Message: root.'], 90_000),
    );
    const e = await rejects(env.relay(body(T.BUY)), 'unknown_root');
    expect(e.message).toMatch(/prove again/);
    env.run.mockRejectedValueOnce(
      new SimulationFailed({ InstructionError: [2, { Custom: 6101 }] }, ['Program log: AnchorError occurred. Error Code: BuyTooLarge. Error Number: 6101. Error Message: cap.'], 90_000),
    );
    await rejects(env.relay(body(T.BUY)), 'buy_too_large', 422);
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

  it('RPC rate limited before sending → 503 rpc_unavailable, retry allowed', async () => {
    const env = await makeEnv();
    env.run.mockRejectedValueOnce(new Error('failed to get recent blockhash: Error: 429 Too Many Requests: Connection rate limits exceeded'));
    await rejects(env.relay(body(T.BUY)), 'rpc_unavailable', 503);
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
    expect(q).toMatchObject({ max_fee: '1000000', listed: true, buy_cap: null });
    expect(q.valid_until_suggested - NOW).toBeLessThanOrEqual(3600);
  });

  it('quote: fee capped at max_fee, listing and the BUY cap (max_buy_bps × vault)', async () => {
    const env = await makeEnv({ fees: { solUsd: 150, marginBps: 2000, priorityMicroLamports: 20_000, cuLimit: 1_000_000, minFee: 10_000n } });
    env.state.config = { ...env.state.config!, maxFee: 100_000n, maxBuyBps: 250 };
    env.state.record = { ...env.state.record!, listed: false };
    const q = await env.svc.quote({ action: 'buy', market: FIX_MARKET, side: 1, amount: 10_000_000n, slippageBps: 100 });
    expect(q).toMatchObject({ relayer_fee: '100000', max_fee: '100000', listed: false, buy_cap: '25000000' });
    const w = await env.svc.quote({ action: 'withdraw', amount: 5_000_000n, slippageBps: 0 });
    expect(w).toMatchObject({ listed: null, buy_cap: null });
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

  it('SELL quote: refused when the proceeds after slippage would not exceed the fee', async () => {
    const env = await makeEnv();
    const e = await rejects(env.svc.quote({ action: 'sell', market: FIX_MARKET, side: 1, amount: 15_000n, slippageBps: 100 }), 'proceeds_below_fee');
    expect(e.details).toMatchObject({ fee: '10000' });
  });

  it('fee split for the UI: network rent (2 nullifier PDAs, + a token account when created), tx fees, margin', async () => {
    const env = await makeEnv();
    const b = await env.svc.quote({ action: 'buy', market: FIX_MARKET, side: 1, amount: 10_000_000n, slippageBps: 100 });
    expect(b).toMatchObject({
      network_rent_lamports: String(2 * NULLIFIER_RENT),
      network_fee_lamports: String(5_000 + 20_000), // 1 signature + 1M CU × 20,000 µlamports
      network_cost_usdc: '0', // devnet: SOL priced at 0, the fee is the floor
      relayer_margin_usdc: '10000',
      sol_usd: 0,
      creates_token_account: false,
    });
    env.rpc.missing.add(new PublicKey(T.WITHDRAW.args.recipient).toBase58());
    const priced = await makeEnv({ fees: { solUsd: 150, marginBps: 2000, priorityMicroLamports: 20_000, cuLimit: 1_000_000, minFee: 10_000n } });
    const recipientAta = (await import('@solana/spl-token')).getAssociatedTokenAddressSync(new PublicKey(priced.state.config!.usdcMint), new PublicKey(T.WITHDRAW.args.recipient), true);
    priced.rpc.missing.add(recipientAta.toBase58());
    const w = await priced.svc.quote({ action: 'withdraw', amount: 5_000_000n, slippageBps: 0, recipient: T.WITHDRAW.args.recipient });
    const rent = 2 * NULLIFIER_RENT + TOKEN_ACCOUNT_RENT;
    const txFees = 2 * 5_000 + 20_000; // + the Ed25519 attestation signature
    expect(w).toMatchObject({ network_rent_lamports: String(rent), network_fee_lamports: String(txFees), creates_token_account: true, sol_usd: 150 });
    expect(BigInt(w.network_cost_usdc)).toBe(BigInt(Math.ceil(((rent + txFees) / 1e9) * 150 * 1e6)));
    expect(BigInt(w.network_cost_usdc) + BigInt(w.relayer_margin_usdc)).toBe(BigInt(w.relayer_fee));
    expect(BigInt(w.relayer_margin_usdc)).toBeGreaterThan(0n);
  });
});

describe('rent at what the cluster charges', () => {
  it('prices the nullifier PDAs and a created token account at getMinimumBalanceForRentExemption, the original rate only as a fallback', async () => {
    // Devnet on 5 Dec 2026 charges 350,200 lamports for 8 bytes (2,575 per byte with the 128-byte overhead); the original
    // rate is 946,560.
    const devnet = (bytes: number) => (bytes + 128) * 2_575;
    const policy = { solUsd: 150, marginBps: 2000, priorityMicroLamports: 20_000, cuLimit: 1_000_000, minFee: 10_000n };
    const env = await makeEnv({ fees: policy });
    env.rpc.rent = devnet;
    const b = await env.svc.quote({ action: 'buy', market: FIX_MARKET, side: 1, amount: 10_000_000n, slippageBps: 100 });
    expect(b.network_rent_lamports).toBe(String(2 * devnet(8)));
    expect((await env.svc.feeTable()).actions.buy!.rent_lamports).toBe(String(2 * devnet(8)));
    const recipientAta = (await import('@solana/spl-token')).getAssociatedTokenAddressSync(new PublicKey(env.state.config!.usdcMint), new PublicKey(T.WITHDRAW.args.recipient), true);
    env.rpc.missing.add(recipientAta.toBase58());
    const w = await env.svc.quote({ action: 'withdraw', amount: 5_000_000n, slippageBps: 0, recipient: T.WITHDRAW.args.recipient });
    expect(w.network_rent_lamports).toBe(String(2 * devnet(8) + devnet(165)));
    // A cluster that cannot be read: the original rate, which overcharges rather than undercharges.
    const off = await makeEnv({ fees: policy });
    expect((await off.svc.quote({ action: 'buy', market: FIX_MARKET, side: 1, amount: 10_000_000n, slippageBps: 100 })).network_rent_lamports).toBe(String(2 * NULLIFIER_RENT));
  });
});

describe('fees at Pyth SOL/USD (RELAYER_SOL_USD=pyth)', () => {
  // The fixture BUY binds fee 0.1 USDC. Its cost: 5,000 + 20,000 (1M CU) + 2 × 946,560 = 1,918,120 lamports, so with
  // the 20 % margin 0.1 USDC covers SOL up to $43.45: at $40 the quote is 92,070, at $50 it is 115,088.
  const policy = { solUsd: 0, marginBps: 2000, priorityMicroLamports: 20_000, cuLimit: 1_000_000, minFee: 10_000n };
  function pyth(usd: number) {
    const clock = { ms: NOW * 1000 };
    const c = pythChain(priceUpdate({ price: BigInt(usd * 1e8), publishTime: NOW - 5 }));
    const solUsd = new PythSolUsd({ rpc: c.rpc as never, fallbackUsd: 150, now: () => clock.ms });
    const move = (to: number) => {
      clock.ms += 61_000;
      c.env.data = priceUpdate({ price: BigInt(to * 1e8), publishTime: Math.floor(clock.ms / 1000) - 5 });
    };
    return { solUsd, move };
  }

  it('quotes price the lamports at the live price and report it as sol_usd', async () => {
    const env = await makeEnv({ fees: policy, solUsd: pyth(40).solUsd });
    const q = await env.svc.quote({ action: 'buy', market: FIX_MARKET, side: 1, amount: 10_000_000n, slippageBps: 100 });
    expect(q).toMatchObject({ sol_usd: 40, relayer_fee: '92070', network_cost_usdc: '76725' });
  });

  it('a proof bound to a quote taken just before a price refresh still relays; a fee below every recent quote does not', async () => {
    const p = pyth(40);
    const env = await makeEnv({ fees: policy, solUsd: p.solUsd });
    expect((await env.svc.quote({ action: 'buy', market: FIX_MARKET, side: 1, amount: 10_000_000n, slippageBps: 100 })).relayer_fee).toBe('92070');
    p.move(50);
    await expect(env.relay(body(T.BUY))).resolves.toMatchObject({ status: 'confirmed' });

    const dear = await makeEnv({ fees: policy, solUsd: pyth(50).solUsd });
    const e = await rejects(dear.relay(body(T.BUY)), 'fee_too_low');
    expect(e.details).toMatchObject({ required: '115088' });
  });

  it('GET /v1/relayer/fees: each action priced as its quote, with the price and its source', async () => {
    const env = await makeEnv({ fees: policy, solUsd: pyth(40).solUsd });
    const t = await env.svc.feeTable();
    expect(t).toMatchObject({ sol_usd: 40, sol_usd_source: 'pyth', sol_usd_publish_time: NOW - 5, margin_bps: 2000, min_fee: '10000', max_fee: '1000000' });
    expect(Object.keys(t.actions)).toEqual(['buy', 'sell', 'redeem', 'withdraw']);
    expect(t.actions.buy).toEqual({ fee: '92070', network_cost_usdc: '76725', rent_lamports: String(2 * NULLIFIER_RENT), tx_fee_lamports: '25000', refused: null });
    const w = await env.svc.quote({ action: 'withdraw', amount: 1_000_000n, slippageBps: 0 });
    expect(t.actions.withdraw!.fee).toBe(w.relayer_fee);
    // Capped at max_fee, as every quote is.
    env.state.config = { ...env.state.config!, maxFee: 50_000n };
    expect((await env.svc.feeTable()).actions.sell).toMatchObject({ fee: '50000', refused: null });
    // A fixed price says so.
    expect(await (await makeEnv()).svc.feeTable()).toMatchObject({ sol_usd: 0, sol_usd_source: 'fixed', sol_usd_publish_time: null });
  });
});

describe('relayer-paid market registration (POST /v1/markets/:market/register)', () => {
  const ID = 424_242n;
  const MARKET = deriveMarketPda(ID);
  const registered = () => ({
    market: MARKET, marketId: ID, yesMint: null, noMint: null, poolYes: PublicKey.unique().toBase58(), poolNo: PublicKey.unique().toBase58(),
    curated: false, listed: true, settled: false, winningSide: 0,
  });
  async function regEnv(opts: Parameters<typeof makeEnv>[0] = {}) {
    const env = await makeEnv(opts);
    env.market = fixtureMarket({ address: MARKET, marketId: ID });
    env.state.record = null;
    // The record exists once the registration lands.
    env.run.mockImplementation(async () => {
      env.state.record = registered();
      return { signature: '4'.repeat(88), slot: 77, unitsConsumed: 60_000, size: 400 };
    });
    return env;
  }

  it('sends register_market paid and signed by the relayer only, then extends the lookup table', async () => {
    const env = await regEnv();
    const r = await env.svc.registerMarket(MARKET);
    expect(r).toMatchObject({ market: MARKET, record: program.marketRecordPda(new PublicKey(MARKET)).toBase58(), status: 'confirmed', idempotent: false, slot: 77 });
    expect(r.lookup_table).toEqual(expect.any(String));
    expect(env.run).toHaveBeenCalledTimes(1);
    const [ixs, alts] = env.run.mock.calls[0];
    expect(alts).toEqual([]);
    expect(ixs).toHaveLength(1);
    const ix = ixs[0];
    expect(ix.programId.equals(program.programId)).toBe(true);
    expect(Buffer.from(ix.data)).toEqual(Buffer.from(coder.instruction.encode('register_market', {})));
    const signers = ix.keys.filter((k: { isSigner: boolean }) => k.isSigner);
    expect(signers).toHaveLength(1);
    expect(signers[0].pubkey.equals(env.svc.feePayer)).toBe(true);
    const keys = ix.keys.map((k: { pubkey: PublicKey }) => k.pubkey.toBase58());
    expect(keys).toContain(program.poolPositionPda(new PublicKey(MARKET), 1).toBase58());
    expect(keys).toContain(program.poolPositionPda(new PublicKey(MARKET), 2).toBase58());
  });

  it('idempotent: an already registered market, and a concurrent request for the same one, send nothing more', async () => {
    const env = await regEnv();
    const [a, b] = await Promise.all([env.svc.registerMarket(MARKET), env.svc.registerMarket(MARKET)]);
    expect(env.run).toHaveBeenCalledTimes(1);
    expect([a.idempotent, b.idempotent].sort()).toEqual([false, true]);
    const again = await env.svc.registerMarket(MARKET);
    expect(again).toMatchObject({ signature: null, idempotent: true, status: 'confirmed' });
    expect(env.run).toHaveBeenCalledTimes(1);
  });

  it('a registration that lost a race in simulation reports the existing record', async () => {
    const env = await regEnv();
    env.run.mockImplementation(async () => {
      env.state.record = registered();
      throw new SimulationFailed({ InstructionError: [0, { Custom: 0 }] }, ['already in use'], 5_000);
    });
    expect(await env.svc.registerMarket(MARKET)).toMatchObject({ idempotent: true, signature: null });
  });

  const refusals: [string, (env: Awaited<ReturnType<typeof makeEnv>>) => void, string, number][] = [
    ['not a pm-AMM market', (env) => { env.market = null; }, 'not_a_market', 400],
    ['not the canonical account of its market id', (env) => { env.market = { ...env.market!, marketId: ID + 1n }; }, 'not_a_market', 400],
    ['collateral is not the pool USDC', (env) => { env.market = { ...env.market!, collateralMint: FIX_MARKET }; }, 'wrong_collateral', 400],
    ['resolved', (env) => { env.market = { ...env.market!, resolved: true, winningSide: 1 }; }, 'market_closed', 400],
    ['expired (or within the end margin)', (env) => { env.market = { ...env.market!, endTs: NOW + 5 }; }, 'market_closed', 400],
    ['relayer paused', (env) => { env.svc.paused = true; }, 'relayer_paused', 503],
    ['relayer underfunded', (env) => { env.rpc.balanceLamports = 1e7; }, 'relayer_underfunded', 503],
    ['program not initialized', (env) => { env.state.config = null; }, 'program_not_initialized', 503],
  ];
  for (const [name, arrange, code, status] of refusals) {
    it(`refused: ${name}`, async () => {
      const env = await regEnv();
      arrange(env);
      await rejects(env.svc.registerMarket(MARKET), code, status);
      expect(env.run).not.toHaveBeenCalled();
    });
  }

  it('turned off (RELAYER_REGISTRATIONS_PER_HOUR=0): an already registered market still answers', async () => {
    const env = await regEnv({ registrationsPerHour: 0 });
    await rejects(env.svc.registerMarket(MARKET), 'registration_disabled', 503);
    env.state.record = registered();
    expect(await env.svc.registerMarket(MARKET)).toMatchObject({ idempotent: true });
    expect(env.run).not.toHaveBeenCalled();
  });

  it('hourly budget of relayer-paid registrations (all clients)', async () => {
    const env = await regEnv({ registrationsPerHour: 1 });
    await env.svc.registerMarket(MARKET);
    const other = deriveMarketPda(ID + 7n);
    env.market = fixtureMarket({ address: other, marketId: ID + 7n });
    env.state.record = null;
    env.run.mockClear();
    const e = await rejects(env.svc.registerMarket(other), 'registration_budget_exhausted', 429);
    expect(e.headers?.['retry-after']).toBeDefined();
    expect(env.run).not.toHaveBeenCalled();
  });
});

describe('review-fix program (B\'s v3 IDL): trees, Treasury, compressed proof', () => {
  const v3Env = async (opts: Parameters<typeof makeEnv>[0] = {}) => {
    const env = await makeEnv(opts);
    env.state.config = { ...env.state.config!, activeTree: 0, maxFee: 1_000_000n, maxBuyBps: 10_000, minDeposit: 1_000_000n };
    return env;
  };
  const decode = (data: Buffer) => coderV3.instruction.decode(data) as { name: string; data: Record<string, any> };
  const keyOf = (ix: TransactionInstruction, name: string) => {
    const i = programV3.instructionAccounts(decode(ix.data as Buffer).name)!.findIndex((a) => a.name === name);
    return ix.keys[i];
  };

  it('BUY: 128-byte proof, tree_id in args, tree (active, mut) then input_tree (read-only), fees to treasury_usdc', async () => {
    const env = await v3Env();
    await expect(env.relay(body(T.BUY))).resolves.toMatchObject({ status: 'confirmed' });
    const ix: TransactionInstruction = env.run.mock.calls[0][0][0];
    const d = decode(ix.data as Buffer);
    expect(d.name).toBe('transact');
    expect(d.data.args.proof).toHaveLength(128);
    expect(d.data.args.tree_id).toBe(0);
    expect(keyOf(ix, 'tree')).toMatchObject({ pubkey: programV3.treeAddress(0), isWritable: true });
    expect(keyOf(ix, 'input_tree')).toMatchObject({ pubkey: programV3.treeAddress(0), isWritable: false });
    expect(keyOf(ix, 'treasury_usdc').pubkey.equals(programV3.treasuryUsdcPda)).toBe(true);
  });

  it("transact accounts match B's builder: unused optional accounts are None, same signer/writable flags", async () => {
    const sentinel = (k: PublicKey) => k.equals(programV3.programId);
    for (const t of [T.BUY, T.WITHDRAW]) {
      const env = await v3Env();
      await expect(env.relay(body(t))).resolves.toMatchObject({ status: 'confirmed' });
      const ours = (env.run.mock.calls[0][0] as TransactionInstruction[]).find((i) => i.programId.equals(programV3.programId))!;
      const withdraw = t.action === 4;
      const usdcMint = new PublicKey(env.state.config!.usdcMint);
      const recipient = new PublicKey(t.args.recipient);
      const theirs = sdkIx.accountMetas('transact', sdkIx.transactAccounts({
        relayer: env.svc.feePayer, usdcMint, activeTree: 0, nf1: Buffer.from(t.nf1Hex, 'hex'), nf2: Buffer.from(t.nf2Hex, 'hex'),
        args: { action: t.action, treeId: 0, recipient: recipient.toBytes() } as never,
        ...(withdraw ? {} : { market: { market: new PublicKey(FIX_MARKET), daoUsdc: PublicKey.unique(), creatorUsdc: PublicKey.unique() } }),
      }));
      expect(ours.keys).toHaveLength(theirs.length);
      ours.keys.forEach((k, i) => {
        const b = theirs[i]!;
        const what = `${withdraw ? 'WITHDRAW' : 'BUY'} account ${i}`;
        expect(sentinel(k.pubkey), what).toBe(sentinel(b.pubkey));
        expect([k.isSigner, k.isWritable], what).toEqual([b.isSigner, b.isWritable]);
        // Market-derived keys come from the fake market here; everything else must be the same address.
        if (withdraw) expect(k.pubkey.toBase58(), what).toBe(b.pubkey.toBase58());
      });
    }
  });

  it('a note in a closed tree stays spendable: its root is checked in tree_id, inserts go to the active tree', async () => {
    const env = await v3Env();
    env.state.config = { ...env.state.config!, activeTree: 1 };
    env.state.trees = { 0: { nextIndex: 2 ** 20, capacity: 2 ** 20, roots: env.state.roots }, 1: { nextIndex: 4, capacity: 2 ** 20, roots: ['ab'.repeat(32)] } };
    await expect(env.relay(body(T.BUY))).resolves.toMatchObject({ status: 'confirmed' });
    const ix: TransactionInstruction = env.run.mock.calls[0][0][0];
    expect(keyOf(ix, 'tree').pubkey.equals(programV3.treeAddress(1))).toBe(true);
    expect(keyOf(ix, 'input_tree').pubkey.equals(programV3.treeAddress(0))).toBe(true);
    // The same root claimed for the active tree is unknown there.
    const e = await rejects(env.relay(body(T.SELL, {}, { tree_id: 1 })), 'unknown_root');
    expect(e.details).toMatchObject({ tree_id: 1 });
  });

  it('rollover: within ROLLOVER_MARGIN of full, 7 × advance_tree(active + 1) in one transaction paid by the relayer', async () => {
    const env = await v3Env();
    env.state.trees = { 0: { nextIndex: 2 ** 20 - 131_072 - 2, capacity: 2 ** 20, roots: env.state.roots } };
    expect(await env.svc.maybeAdvanceTree()).toBeNull();
    expect(env.run).not.toHaveBeenCalled();
    env.state.trees[0]!.nextIndex = 2 ** 20 - 131_072;
    env.rpc.missing.add(programV3.treeAddress(1).toBase58());
    expect(await env.svc.maybeAdvanceTree()).toBe('5'.repeat(88));
    const [ixs, alts] = env.run.mock.calls[0];
    expect(alts).toEqual([]);
    expect(ixs).toHaveLength(Math.ceil(programV3.constant('TREE_ACCOUNT_BYTES')! / programV3.constant('TREE_GROWTH_BYTES')!));
    expect(ixs).toHaveLength(7);
    const ix: TransactionInstruction = ixs[0];
    expect(decode(ix.data as Buffer)).toMatchObject({ name: 'advance_tree', data: { id: 1 } });
    expect(keyOf(ix, 'payer')).toMatchObject({ pubkey: env.svc.feePayer, isSigner: true, isWritable: true });
    expect(keyOf(ix, 'config')).toMatchObject({ pubkey: programV3.configPda, isWritable: true });
    expect(keyOf(ix, 'tree')).toMatchObject({ pubkey: programV3.treeAddress(0), isWritable: false });
    expect(keyOf(ix, 'next_tree')).toMatchObject({ pubkey: programV3.treeAddress(1), isWritable: true });
    expect(ix.keys.filter((k) => k.isSigner)).toHaveLength(1);
  });

  it('a half-grown next tree gets only the remaining steps; bootstrap builds tree 0 when initialize left none', async () => {
    const env = await v3Env();
    env.state.trees = { 0: { nextIndex: 2 ** 20 - 2, capacity: 2 ** 20, roots: env.state.roots } };
    env.rpc.accounts.set(programV3.treeAddress(1).toBase58(), Buffer.alloc(3 * 10_240));
    await env.svc.maybeAdvanceTree();
    expect(env.run.mock.calls[0][0]).toHaveLength(4);

    const fresh = await v3Env();
    fresh.state.trees = { 0: null };
    fresh.rpc.missing.add(programV3.treeAddress(0).toBase58());
    await fresh.svc.maybeAdvanceTree();
    const ix: TransactionInstruction = fresh.run.mock.calls[0][0][0];
    expect(fresh.run.mock.calls[0][0]).toHaveLength(7);
    expect(decode(ix.data as Buffer).data).toEqual({ id: 0 });
    expect(keyOf(ix, 'tree').pubkey.equals(programV3.treeAddress(0))).toBe(true);
    expect(keyOf(ix, 'next_tree').pubkey.equals(programV3.treeAddress(0))).toBe(true);
  });

  it('no rollover without the SOL for its rent (alert instead), and a failed attempt is retried later, not thrown', async () => {
    const env = await v3Env();
    env.state.trees = { 0: { nextIndex: 2 ** 20 - 2, capacity: 2 ** 20, roots: env.state.roots } };
    env.rpc.balanceLamports = 0.3e9;
    expect(await env.svc.maybeAdvanceTree()).toBeNull();
    expect(env.run).not.toHaveBeenCalled();
    env.rpc.balanceLamports = 5e9;
    env.run.mockRejectedValueOnce(new SimulationFailed({ InstructionError: [2, { Custom: 6050 }] }, ['Error Code: TreeNotFull.'], 5_000));
    expect(await env.svc.maybeAdvanceTree()).toBeNull();
  });

  it('a full active tree is rolled over before the relay goes out', async () => {
    const env = await v3Env();
    env.state.trees = { 0: { nextIndex: 2 ** 20, capacity: 2 ** 20, roots: env.state.roots } };
    env.run.mockImplementationOnce(async () => {
      env.state.config = { ...env.state.config!, activeTree: 1 };
      env.state.trees[1] = { nextIndex: 0, capacity: 2 ** 20, roots: [] };
      return { signature: '6'.repeat(88), slot: 1, unitsConsumed: 300_000, size: 400 };
    });
    await expect(env.relay(body(T.BUY))).resolves.toMatchObject({ status: 'confirmed' });
    expect(decode(env.run.mock.calls[0][0][0].data).name).toBe('advance_tree');
    const tx: TransactionInstruction = env.run.mock.calls[1][0][0];
    expect(keyOf(tx, 'tree').pubkey.equals(programV3.treeAddress(1))).toBe(true);
    expect(keyOf(tx, 'input_tree').pubkey.equals(programV3.treeAddress(0))).toBe(true);
  });

  it('program errors from the v3 IDL map to client codes', async () => {
    const env = await v3Env();
    const fail = (name: string, code: number) =>
      new SimulationFailed({ InstructionError: [2, { Custom: code }] }, [`Program log: AnchorError occurred. Error Code: ${name}. Error Number: ${code}. Error Message: x.`], 50_000);
    for (const [name, api] of [['FeeTooHigh', 'fee_too_high'], ['TreeMismatch', 'tree_mismatch'], ['ValidityTooLong', 'valid_until_too_far'], ['BuyTooLarge', 'buy_too_large'], ['BadProofEncoding', 'invalid_proof'], ['UnknownRoot', 'unknown_root']] as const) {
      const code = (programV3.idl.errors as { code: number; name: string }[]).find((e) => e.name === name)!.code;
      env.run.mockRejectedValueOnce(fail(name, code));
      await rejects(env.relay(body(T.BUY)), api);
    }
  });
});
