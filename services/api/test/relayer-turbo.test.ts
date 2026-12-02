// Relayer, turbo actions 12 (TURBO_BET) and 13 (TURBO_CLAIM), NEAR-PORT §2.2: each relayed with a real proof (SDK
// planner and prover, the relayer's Groth16 check), the transact instruction compared with the SDK's builder account
// by account (the TurboRound as the venue account), the CU limit, the venue lookup table and the transaction size; the
// quote (fee floor, stake and payout from the turbo math); and every refusal with its stable code before any SOL is
// spent. TurboRound and VenueConfig accounts are encoded with the venue IDL coder.
import { AddressLookupTableAccount, Keypair, PublicKey, type TransactionInstruction } from '@solana/web3.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { transact } from '../../../packages/sdk/src/program/instructions.js';
import { terminateProver } from '../../../packages/sdk/src/prover.js';
import { withProof } from '../../../packages/sdk/src/wallet.js';
import { VENUE_ALT_KEY, type RelayService } from '../src/relayer/relayer.js';
import { cuLimitFor, PACKET_DATA_SIZE, SimulationFailed, TxSender, VENUE_CU_LIMITS } from '../src/relayer/sender.js';
import { turboMath, type RelayRequest } from '../src/sdk.js';
import { ApiError } from '../src/util/errors.js';
import { VENUE_ACTION, VENUE_PAUSE } from '../src/venue/program.js';
import { stopProofWorkers } from '../src/veiled/ext.js';
import { PROGRAM_ID } from './helpers/fixtures.js';
import { program } from './helpers/program.js';
import { NOW, USDC } from './helpers/relay-env.js';
import {
  configFields, KIND, makeVenueEnv, marketFields, proveVenue, roundFields, roundKeys, venueProgram, type Proven, type RoundFields, type VenueEnv,
} from './helpers/venue-env.js';

afterAll(async () => {
  await stopProofWorkers();
  await terminateProver();
});

async function rejects(p: Promise<unknown>, code: string, status?: number) {
  try {
    await p;
  } catch (e) {
    if (!(e instanceof ApiError)) throw e;
    expect(e.code).toBe(code);
    if (status) expect(e.status).toBe(status);
    return e;
  }
  throw new Error(`expected ${code}, the relay succeeded`);
}

// The round a bet goes into: open since a minute, 5-minute round (bets close at open + 240 s).
const ACTIVE = roundFields({ symbol: 'SOL', openTs: NOW - 60, poolUp: 2_000_000n, poolDown: 1_000_000n, betsUp: 2, betsDown: 1 });
// A settled round whose UP side won: 3 USDC staked UP, 1 USDC DOWN; everything goes to UP.
const SETTLED = roundFields({
  symbol: 'SOL', openTs: NOW - 900, status: 2, winner: 1, closePrice: 15_100_000_000n, closeConf: 6_000_000n, closePublishTime: NOW - 600,
  poolUp: 3_000_000n, poolDown: 1_000_000n, betsUp: 3, betsDown: 1, feePot: 20_100n, payoutPool: 4_000_000n, winningStake: 3_000_000n,
});
const BET = roundKeys(ACTIVE);
const CLAIM = roundKeys(SETTLED);
const STAKE = 1_000_000n;

type Name = 'turbo_bet' | 'turbo_claim';
interface Case {
  name: Name;
  action: number;
  side: number;
  note: { kind: number; asset: bigint; sub: number; amount: bigint };
  outAmount: bigint;
  round: RoundFields;
}
const CASES: Case[] = [
  { name: 'turbo_bet', action: 12, side: 1, note: { kind: KIND.USDC, asset: 1n, sub: 0, amount: 100_000_000n }, outAmount: 10_000_000n, round: ACTIVE },
  { name: 'turbo_claim', action: 13, side: 1, note: { kind: KIND.TURBO, asset: CLAIM.assetId, sub: 1, amount: STAKE }, outAmount: STAKE, round: SETTLED },
];
const caseOf = (n: Name) => CASES.find((c) => c.name === n)!;
const keysOf = (n: Name) => roundKeys(caseOf(n).round);

async function envFor(c: Case, opts: Parameters<typeof makeVenueEnv>[0] = {}): Promise<VenueEnv & { ensure: ReturnType<typeof vi.fn> }> {
  const env = await makeVenueEnv(opts);
  await env.setRound(c.round);
  const ensure = vi.fn(async (_key: string, global: PublicKey[], extra: PublicKey[]) => {
    const seen = new Set<string>();
    const addresses = [...global, ...extra].filter((k) => !seen.has(k.toBase58()) && seen.add(k.toBase58()));
    return new AddressLookupTableAccount({
      key: Keypair.generate().publicKey,
      state: { deactivationSlot: BigInt('18446744073709551615'), lastExtendedSlot: 1, lastExtendedSlotStartIndex: 0, addresses },
    });
  });
  (env.svc.opts.alts as unknown as { ensureMarket: unknown }).ensureMarket = ensure;
  return Object.assign(env, { ensure });
}

const quoteFor = (svc: RelayService, c: Case, over: { side?: number; amount?: bigint; market?: string } = {}) =>
  svc.quote({ action: c.name, market: over.market ?? roundKeys(c.round).address.toBase58(), side: over.side ?? c.side, amount: over.amount ?? c.outAmount, slippageBps: 100 });

const proven = new Map<Name, Proven & { quote: Awaited<ReturnType<RelayService['quote']>> }>();

beforeAll(async () => {
  for (const c of CASES) {
    const env = await envFor(c);
    const quote = await quoteFor(env.svc, c);
    const k = roundKeys(c.round);
    const p = await proveVenue({
      action: c.action, side: c.side, noteKind: c.note.kind, noteAsset: c.note.asset, noteSub: c.note.sub, noteAmount: c.note.amount,
      outAmount: c.outAmount, fee: BigInt(quote.relayer_fee), minOutput: 0n, market: k.address, marketId: k.assetId,
    });
    proven.set(c.name, { ...p, quote });
  }
}, 120_000);

const bodyOf = (name: Name, args: Record<string, unknown> = {}, top: Record<string, unknown> = {}): RelayRequest => {
  const p = proven.get(name)!;
  return { ...p.body, ...top, args: { ...p.body.args, ...args } } as RelayRequest;
};
async function ready(name: Name, round: RoundFields = caseOf(name).round, opts: Parameters<typeof makeVenueEnv>[0] = {}) {
  const env = await envFor({ ...caseOf(name), round }, opts);
  env.state.roots.push(proven.get(name)!.rootHex);
  return env;
}

const sizes: Record<string, number> = {};
afterAll(() => {
  console.info(`turbo transaction sizes (bytes): ${JSON.stringify(sizes)}`);
});

describe('relay: turbo actions 12–13 accepted (real proofs)', () => {
  for (const c of CASES) {
    it(`${c.name} (action ${c.action}): proof verified, the TurboRound as venue account, venue ALT, ${VENUE_CU_LIMITS[c.action]} CU, ≤ ${PACKET_DATA_SIZE} B`, async () => {
      const env = await ready(c.name);
      const p = proven.get(c.name)!;
      const round = keysOf(c.name).address;
      expect(await env.relay(p.body)).toMatchObject({ status: 'confirmed', idempotent: false });
      expect(env.run).toHaveBeenCalledTimes(1);
      const [ixs, alts, cuLimit, send] = env.run.mock.calls[0] as [TransactionInstruction[], AddressLookupTableAccount[], number, { tune: boolean }];
      expect(cuLimit).toBe(cuLimitFor(c.action, 1_000_000));
      expect(cuLimit).toBe(300_000);
      expect(send).toEqual({ tune: true });

      // The SDK's builder stops at the Stage 1 actions (≤ 11); `veiled` takes the same account list for 5–13, so the
      // builder runs as action 11 and the data must differ from it in the action byte only.
      const args = withProof(p.plan, Buffer.from(p.body.args.proof, 'hex'));
      const sdk = transact({
        programId: new PublicKey(PROGRAM_ID),
        relayer: env.svc.feePayer,
        usdcMint: USDC,
        activeTree: 0,
        nf1: p.plan.nf1,
        nf2: p.plan.nf2,
        args: { ...args, action: VENUE_ACTION.MKT_CREATE },
        venue: { market: round, programId: venueProgram.programId },
      });
      const ix = ixs[ixs.length - 1]!;
      expect(ix.keys.map((k) => [k.pubkey.toBase58(), k.isSigner, k.isWritable])).toEqual(sdk.keys.map((k) => [k.pubkey.toBase58(), k.isSigner, k.isWritable]));
      const mine = Buffer.from(ix.data);
      const theirs = Buffer.from(sdk.data);
      expect(mine.length).toBe(theirs.length);
      const diff = [...mine].flatMap((b, i) => (b === theirs[i] ? [] : [i]));
      expect(diff).toHaveLength(1);
      expect([mine[diff[0]!], theirs[diff[0]!]]).toEqual([c.action, VENUE_ACTION.MKT_CREATE]);
      const names = program.instructionAccounts('transact')!.map((a) => a.name);
      const at = (n: string) => ix.keys[names.indexOf(n)]!;
      // `veiled` passes the round as the venue account (writable): execute_turbo moves its pools.
      expect(at('venue_market').pubkey.equals(round)).toBe(true);
      expect(at('venue_market').isWritable).toBe(true);
      expect(at('venue_program').pubkey.equals(venueProgram.programId)).toBe(true);
      expect(at('venue_config').pubkey.equals(venueProgram.configPda)).toBe(true);
      expect(at('venue_vault').pubkey.equals(venueProgram.vaultPda)).toBe(true);
      for (const n of ['record', 'market', 'pm_amm_program', 'recipient_usdc', 'instructions']) expect(at(n).pubkey.equals(program.programId)).toBe(true);
      // The public statement binds the round: market = the round PDA, market id = its asset id.
      expect(p.body.market).toBe(round.toBase58());

      const [key] = env.ensure.mock.calls[0] as [string];
      expect(key).toBe(VENUE_ALT_KEY);
      const sender = new TxSender(
        { getLatestBlockhash: async () => ({ blockhash: Keypair.generate().publicKey.toBase58(), lastValidBlockHeight: 1 }) } as never,
        env.svc.opts.payer,
        { priorityMicroLamports: 20_000, confirmTimeoutSec: 1 },
      );
      const built = await sender.build(ixs, alts, cuLimit);
      sizes[c.name] = built.size;
      expect(built.size).toBeLessThanOrEqual(PACKET_DATA_SIZE);
      expect(await env.relay(p.body)).toMatchObject({ idempotent: true });
      expect(env.run).toHaveBeenCalledTimes(1);
    });
  }

  it('claims are never paused: a cancelled round refunds the stake on a fully paused venue', async () => {
    const env = await ready('turbo_claim', { ...SETTLED, status: 3, winner: 0, payoutPool: 0n, winningStake: 0n });
    await env.setConfig(configFields({ paused: 0xff }));
    expect(await env.relay(bodyOf('turbo_claim'))).toMatchObject({ status: 'confirmed' });
  });
});

describe('/v1/quote for turbo actions', () => {
  it('a bet: the fee from the min-fee floor at 300k CU, the venue keeps 0.5 %, the rest is the stake minted', async () => {
    const q = proven.get('turbo_bet')!.quote;
    const fee = BigInt(q.relayer_fee);
    expect(q).toMatchObject({ action: 'turbo_bet', side: 1, cu_limit: 300_000, min_output: '0', pmamm_fee: '0', creates_market_account: false });
    expect(fee).toBeGreaterThanOrEqual(10_000n);
    expect(q.venue_fee).toBe(turboMath.turboFee(10_000_000n - fee).toString());
    expect(q.expected_output).toBe(turboMath.turboStake(10_000_000n - fee).toString());
  });

  it('a claim: payout = stake × payout_pool / winning_stake, less the relayer fee', async () => {
    const q = proven.get('turbo_claim')!.quote;
    const payout = turboMath.turboPayout(STAKE, 4_000_000n, 3_000_000n);
    expect(payout).toBe(1_333_333n);
    expect(q).toMatchObject({ action: 'turbo_claim', venue_fee: '0', min_output: '0', cu_limit: 300_000 });
    expect(q.expected_output).toBe((payout - BigInt(q.relayer_fee)).toString());
  });

  it('refuses what the relay would: closed betting, unsettled or losing claims, no round, a bad side', async () => {
    const late = await envFor(caseOf('turbo_bet'), { marketEndMarginSec: 200 });
    await rejects(quoteFor(late.svc, caseOf('turbo_bet')), 'betting_closed');
    const env = await envFor(caseOf('turbo_bet'));
    await rejects(quoteFor(env.svc, caseOf('turbo_claim'), { market: BET.address.toBase58() }), 'round_not_settled');
    await env.setRound(SETTLED);
    await rejects(quoteFor(env.svc, caseOf('turbo_claim'), { side: 2 }), 'losing_side');
    await rejects(quoteFor(env.svc, caseOf('turbo_bet'), { market: Keypair.generate().publicKey.toBase58() }), 'round_not_found');
    await rejects(quoteFor(env.svc, caseOf('turbo_bet'), { side: 3 }), 'bad_side');
    await rejects(env.svc.quote({ action: 'turbo_bet', side: 1, amount: 1_000_000n, slippageBps: 100 }), 'market_required');
    await rejects(quoteFor(env.svc, caseOf('turbo_bet'), { amount: 10_000n }), 'amount_too_small');
    await env.setConfig(configFields({ paused: VENUE_PAUSE.TURBO }));
    await rejects(quoteFor(env.svc, caseOf('turbo_bet')), 'venue_paused');
  });
});

describe('relay: turbo refusals (stable codes, before any SOL is spent)', () => {
  it('shape: side UP/DOWN only, no recipient, min_output 0, the round required', async () => {
    const env = await ready('turbo_bet');
    await rejects(env.relay(bodyOf('turbo_bet', { side: 0 })), 'bad_side');
    await rejects(env.relay(bodyOf('turbo_claim', { side: 3 })), 'bad_side');
    await rejects(env.relay(bodyOf('turbo_bet', { recipient: Keypair.generate().publicKey.toBase58() })), 'unexpected_recipient');
    await rejects(env.relay(bodyOf('turbo_claim', { min_output: '1' })), 'bad_min_output');
    const noRound = bodyOf('turbo_bet');
    delete (noRound as { market?: string }).market;
    await rejects(env.relay(noRound), 'market_required');
    expect(env.run).not.toHaveBeenCalled();
  });

  it('a bet: the round settled, betting closed, turbo paused, below the minimum bet after the fee', async () => {
    let env = await ready('turbo_bet', { ...ACTIVE, status: 2, winner: 1 });
    await rejects(env.relay(bodyOf('turbo_bet')), 'round_not_active');
    env = await ready('turbo_bet', ACTIVE, { marketEndMarginSec: 200 });
    await rejects(env.relay(bodyOf('turbo_bet')), 'betting_closed');
    env = await ready('turbo_bet');
    const fee = BigInt(proven.get('turbo_bet')!.body.args.fee);
    await rejects(env.relay(bodyOf('turbo_bet', { out_amount: (fee + 999n).toString() })), 'below_min_trade');
    await env.setConfig(configFields({ paused: VENUE_PAUSE.TURBO }));
    await rejects(env.relay(bodyOf('turbo_bet')), 'venue_paused');
    expect(env.run).not.toHaveBeenCalled();
    // The market pauses (trading, create, LP) do not stop turbo.
    await env.setConfig(configFields({ paused: 0xff & ~VENUE_PAUSE.TURBO }));
    expect(await env.relay(bodyOf('turbo_bet'))).toMatchObject({ status: 'confirmed' });
  });

  it('a claim: not settled, the losing side, a stake the side no longer owes, a payout not above the fee', async () => {
    let env = await ready('turbo_claim', { ...SETTLED, status: 1, winner: 0, payoutPool: 0n, winningStake: 0n });
    await rejects(env.relay(bodyOf('turbo_claim')), 'round_not_settled');
    env = await ready('turbo_claim', { ...SETTLED, winner: 2, winningStake: 1_000_000n });
    await rejects(env.relay(bodyOf('turbo_claim')), 'losing_side');
    env = await ready('turbo_claim', { ...SETTLED, claimedUp: 2_500_000n });
    await rejects(env.relay(bodyOf('turbo_claim')), 'turbo_overclaim');
    // One unit of stake pays 1 × 4 / 3 = 1 micro-USDC: not above the fee.
    env = await ready('turbo_claim');
    await rejects(env.relay(bodyOf('turbo_claim', { out_amount: '1' })), 'proceeds_below_fee');
    expect(env.run).not.toHaveBeenCalled();
  });

  it('the round: missing (closed), not a venue account, a Market where a round should be', async () => {
    const env = await ready('turbo_bet');
    env.chain.accounts.delete(BET.address.toBase58());
    await rejects(env.relay(bodyOf('turbo_bet')), 'round_not_found');
    env.chain.accounts.set(BET.address.toBase58(), { owner: Keypair.generate().publicKey, data: Buffer.alloc(400) });
    await rejects(env.relay(bodyOf('turbo_bet')), 'not_a_turbo_round');
    await env.setMarket(marketFields(), BET.address);
    await rejects(env.relay(bodyOf('turbo_bet')), 'not_a_turbo_round');
  });

  it('a turbo program error from the simulation maps to its client code', async () => {
    const env = await ready('turbo_bet');
    env.run.mockRejectedValueOnce(
      new SimulationFailed({ InstructionError: [2, { Custom: 6059 }] }, ['Program log: AnchorError occurred. Error Code: TurboBettingClosed. Error Number: 6059.'], 150_000),
    );
    await rejects(env.relay(bodyOf('turbo_bet')), 'betting_closed', 422);
  });

  it('action codes: 12 and 13 relay with 300k CU (14–15, parlays: relayer-parlay.test.ts)', () => {
    expect(VENUE_ACTION.TURBO_BET).toBe(12);
    expect(VENUE_ACTION.TURBO_CLAIM).toBe(13);
    expect([VENUE_CU_LIMITS[12], VENUE_CU_LIMITS[13]]).toEqual([300_000, 300_000]);
  });
});
