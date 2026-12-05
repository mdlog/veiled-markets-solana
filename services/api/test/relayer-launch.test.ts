// Relayer, crowd-seeded launches (LAUNCH-DESIGN §2.2, §2.4, §4 "Alias"): turbo's codes against a Launch (12 pledges,
// 13 withdraws) and against a Market that came from a launch (13 exits), each relayed with a real proof (SDK planner and
// prover, the relayer's Groth16 check over the statement it builds: a wrong note class fails it); the quote (pledge,
// withdrawal, the exit's §2.4 payout from the SDK twin); every refusal with its stable code before any SOL is spent;
// and a TurboRound, a missing account or an ordinary Market exactly as before. Launch accounts are written field by
// field (190 bytes), Markets with the venue IDL coder and `launch_lp_rate` in their last 8 bytes.
import { AddressLookupTableAccount, Keypair, PublicKey, type TransactionInstruction } from '@solana/web3.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { terminateProver } from '../../../packages/sdk/src/prover.js';
import type { RelayService } from '../src/relayer/relayer.js';
import { SimulationFailed, VENUE_CU_LIMITS } from '../src/relayer/sender.js';
import { launchMath, type RelayRequest } from '../src/sdk.js';
import { hex } from '../src/util/bytes.js';
import { ApiError } from '../src/util/errors.js';
import { VENUE_PAUSE } from '../src/venue/program.js';
import { stopProofWorkers } from '../src/veiled/ext.js';
import { program } from './helpers/program.js';
import { NOW } from './helpers/relay-env.js';
import {
  configFields, encodeLaunch, KIND, LAUNCH_ID, launchedMarketFields, launchFields, makeVenueEnv, marketFields, proveVenue, roundFields, roundKeys, venueProgram,
  type LaunchFields, type MarketFields, type Proven, type VenueEnv,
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

const U = 1_000_000n;
const LAUNCH = venueProgram.launchPda(LAUNCH_ID);
const MARKET = venueProgram.marketPda(LAUNCH_ID);
const HASH = hex(launchFields().metadataHash);

// The design's worked example: 50 Yes, 55 No. FUNDING has a day to go; GRADUATED opened its market.
const FUNDING = launchFields();
const GRADUATED = launchFields({ status: 2, graduatedAt: NOW - 20_000, launchFee: 5_250_000n });
// That market, resolved Yes two hours ago (the winners-first window, an hour, has passed).
const RESOLVED_YES = launchedMarketFields(50n * U, 55n * U, { status: 3, winner: 1, resolvedAt: NOW - 7_200, closeTs: NOW - 10_000, createdAt: NOW - 20_000 });

type Name = 'launch_pledge' | 'launch_withdraw' | 'launch_exit';
interface Case {
  name: Name;
  action: 'turbo_bet' | 'turbo_claim';
  code: number;
  side: number;
  note: { kind: number; asset: bigint; sub: number; amount: bigint };
  outAmount: bigint;
  /** The venue account: the Launch, or the launched Market. */
  venue: PublicKey;
  launch: LaunchFields;
  market: MarketFields | null;
}
const CASES: Case[] = [
  { name: 'launch_pledge', action: 'turbo_bet', code: 12, side: 1, note: { kind: KIND.USDC, asset: 1n, sub: 0, amount: 100n * U }, outAmount: 10n * U, venue: LAUNCH, launch: FUNDING, market: null },
  { name: 'launch_withdraw', action: 'turbo_claim', code: 13, side: 2, note: { kind: KIND.TURBO, asset: LAUNCH_ID, sub: 2, amount: 5n * U }, outAmount: 5n * U, venue: LAUNCH, launch: FUNDING, market: null },
  // A's 40 Yes: 38 shares (1:1 on Yes) + 39.9 founder LP units worth 20.9 = 58.9 USDC.
  { name: 'launch_exit', action: 'turbo_claim', code: 13, side: 1, note: { kind: KIND.TURBO, asset: LAUNCH_ID, sub: 1, amount: 40n * U }, outAmount: 40n * U, venue: MARKET, launch: GRADUATED, market: RESOLVED_YES },
];
const caseOf = (n: Name) => CASES.find((c) => c.name === n)!;

async function envFor(c: Case, opts: Parameters<typeof makeVenueEnv>[0] = {}, at: { launch?: LaunchFields; market?: MarketFields | null } = {}) {
  const env = await makeVenueEnv(opts);
  env.setLaunch(at.launch ?? c.launch);
  const m = at.market === undefined ? c.market : at.market;
  if (m) await env.setMarket(m);
  env.metadata.set(HASH, 2);
  const ensure = vi.fn(async (_key: string, global: PublicKey[], extra: PublicKey[]) => {
    const seen = new Set<string>();
    const addresses = [...global, ...extra].filter((k) => !seen.has(k.toBase58()) && seen.add(k.toBase58()));
    return new AddressLookupTableAccount({
      key: Keypair.generate().publicKey,
      state: { deactivationSlot: BigInt('18446744073709551615'), lastExtendedSlot: 1, lastExtendedSlotStartIndex: 0, addresses },
    });
  });
  (env.svc.opts.alts as unknown as { ensureMarket: unknown }).ensureMarket = ensure;
  return env;
}

const quoteFor = (svc: RelayService, c: Case, over: { side?: number; amount?: bigint; market?: string } = {}) =>
  svc.quote({ action: c.action, market: over.market ?? c.venue.toBase58(), side: over.side ?? c.side, amount: over.amount ?? c.outAmount, slippageBps: 100 });

const proven = new Map<Name, Proven & { quote: Awaited<ReturnType<RelayService['quote']>> }>();

beforeAll(async () => {
  for (const c of CASES) {
    const env = await envFor(c);
    const quote = await quoteFor(env.svc, c);
    const p = await proveVenue({
      action: c.code, side: c.side, noteKind: c.note.kind, noteAsset: c.note.asset, noteSub: c.note.sub, noteAmount: c.note.amount,
      outAmount: c.outAmount, fee: BigInt(quote.relayer_fee), minOutput: 0n, market: c.venue, marketId: LAUNCH_ID,
    });
    proven.set(c.name, { ...p, quote });
  }
}, 120_000);

const bodyOf = (name: Name, args: Record<string, unknown> = {}, top: Record<string, unknown> = {}): RelayRequest => {
  const p = proven.get(name)!;
  return { ...p.body, ...top, args: { ...p.body.args, ...args } } as RelayRequest;
};
async function ready(name: Name, at: { launch?: LaunchFields; market?: MarketFields | null } = {}, opts: Parameters<typeof makeVenueEnv>[0] = {}): Promise<VenueEnv> {
  const env = await envFor(caseOf(name), opts, at);
  env.state.roots.push(proven.get(name)!.rootHex);
  return env;
}
const feeOf = (name: Name) => BigInt(proven.get(name)!.body.args.fee);
const hide = (env: VenueEnv, id: bigint) => Object.assign(env.svc.opts.venue!, { hidden: new Set([id.toString()]) });

describe('relay: launch actions on turbo codes, accepted (real proofs)', () => {
  for (const c of CASES) {
    it(`${c.name} (action ${c.code} against the ${c.market ? 'launched Market' : 'Launch'}): proof verified over the launch note class, ${VENUE_CU_LIMITS[c.code]} CU`, async () => {
      const env = await ready(c.name);
      const p = proven.get(c.name)!;
      expect(await env.relay(p.body)).toMatchObject({ status: 'confirmed', idempotent: false });
      expect(env.run).toHaveBeenCalledTimes(1);
      const [ixs, , cuLimit] = env.run.mock.calls[0] as [TransactionInstruction[], AddressLookupTableAccount[], number];
      expect(cuLimit).toBe(300_000);
      const ix = ixs[ixs.length - 1]!;
      const names = program.instructionAccounts('transact')!.map((a) => a.name);
      const at = (n: string) => ix.keys[names.indexOf(n)]!;
      // `veiled` passes the Launch (or the Market) as the venue account, writable: the venue's alias dispatches on it.
      expect(at('venue_market').pubkey.equals(c.venue)).toBe(true);
      expect(at('venue_market').isWritable).toBe(true);
      expect(p.body.market).toBe(c.venue.toBase58());
      expect(await env.relay(p.body)).toMatchObject({ idempotent: true });
    });
  }

  it('withdrawals and exits are never paused nor hidden: a cancelled launch refunds on a fully paused venue', async () => {
    let env = await ready('launch_withdraw', { launch: { ...FUNDING, status: 3 } });
    await env.setConfig(configFields({ paused: 0xff }));
    hide(env, LAUNCH_ID);
    expect(await env.relay(bodyOf('launch_withdraw'))).toMatchObject({ status: 'confirmed' });
    // A withdrawal after the funding deadline (expired: never graduated) still pays.
    env = await ready('launch_withdraw', { launch: { ...FUNDING, fundingDeadline: NOW - 60 } });
    expect(await env.relay(bodyOf('launch_withdraw'))).toMatchObject({ status: 'confirmed' });
    env = await ready('launch_exit');
    await env.setConfig(configFields({ paused: 0xff }));
    hide(env, LAUNCH_ID);
    expect(await env.relay(bodyOf('launch_exit'))).toMatchObject({ status: 'confirmed' });
  });

  it('a pledge goes through when only turbo (or trading, LP) is paused: pledges pause with creation', async () => {
    const env = await ready('launch_pledge');
    await env.setConfig(configFields({ paused: 0xff & ~VENUE_PAUSE.CREATE }));
    expect(await env.relay(bodyOf('launch_pledge'))).toMatchObject({ status: 'confirmed' });
  });

  it('an exit settles the market on use, as the program does: past its resolution deadline undecided, it refunds', async () => {
    const env = await ready('launch_exit', {
      market: launchedMarketFields(50n * U, 55n * U, { status: 2, closeTs: NOW - 20_000, resolutionDeadline: NOW - 10, createdAt: NOW - 30_000 }),
    });
    expect(await env.relay(bodyOf('launch_exit'))).toMatchObject({ status: 'confirmed' });
  });
});

describe('/v1/quote for launch actions', () => {
  it('a pledge: the fee from the 300k CU floor; the launch note holds the rest, 1:1, no venue fee', () => {
    const q = proven.get('launch_pledge')!.quote;
    const fee = BigInt(q.relayer_fee);
    expect(q).toMatchObject({ action: 'turbo_bet', side: 1, cu_limit: 300_000, min_output: '0', venue_fee: '0', pmamm_fee: '0' });
    expect(q.expected_output).toBe((10n * U - fee).toString());
  });

  it('a withdrawal pays the units back 1:1, less the relayer fee', () => {
    const q = proven.get('launch_withdraw')!.quote;
    expect(q.expected_output).toBe((5n * U - BigInt(q.relayer_fee)).toString());
  });

  it('an exit pays §2.4: 40 Yes on a Yes market = 38 + 20.9 = 58.9 USDC, less the relayer fee (the SDK twin)', () => {
    const q = proven.get('launch_exit')!.quote;
    const m = RESOLVED_YES;
    const x = launchMath.exitPayout(
      {
        status: 3, winner: 1, resolvedAt: m.resolvedAt, outcomeShares: m.outcomeShares, outcomeCollateral: m.outcomeCollateral, marketCredits: m.marketCredits,
        refundsOwed: m.refundsOwed, totalLp: m.totalLp, founderLp: m.totalLp, creatorFees: 0n, creatorPaid: 0n, launchLpRate: m.launchLpRate!,
      },
      1, 40n * U, { now: NOW, winnerClaimPriority: 3_600 },
    );
    expect(x.total).toBe(58_900_000n);
    expect(q.expected_output).toBe((x.total - BigInt(q.relayer_fee)).toString());
  });

  it('refuses what the relay would', async () => {
    let env = await envFor(caseOf('launch_pledge'), {}, { launch: { ...FUNDING, status: 2 } });
    await rejects(quoteFor(env.svc, caseOf('launch_pledge')), 'launch_not_funding');
    await rejects(quoteFor(env.svc, caseOf('launch_withdraw')), 'launch_graduated');
    env = await envFor(caseOf('launch_pledge'));
    env.metadata.clear();
    await rejects(quoteFor(env.svc, caseOf('launch_pledge')), 'metadata_unknown');
    await rejects(quoteFor(env.svc, caseOf('launch_withdraw'), { amount: 56n * U }), 'launch_overclaim');
    env = await envFor(caseOf('launch_exit'), {}, { market: { ...RESOLVED_YES, resolvedAt: NOW - 60 } });
    await rejects(quoteFor(env.svc, caseOf('launch_exit')), 'launch_exit_too_early');
    await rejects(quoteFor(env.svc, caseOf('launch_pledge'), { market: MARKET.toBase58() }), 'not_a_turbo_round');
  });
});

describe('relay: launch refusals (stable codes, before any SOL is spent)', () => {
  it('a pledge: not funding, past the funding deadline (with the margin), creation paused, hidden', async () => {
    let env = await ready('launch_pledge', { launch: { ...FUNDING, status: 2 } });
    await rejects(env.relay(bodyOf('launch_pledge')), 'launch_not_funding');
    env = await ready('launch_pledge', { launch: { ...FUNDING, status: 3 } });
    await rejects(env.relay(bodyOf('launch_pledge')), 'launch_not_funding');
    // The relayer's 30 s margin: a deadline 20 s away is already too late.
    env = await ready('launch_pledge', { launch: { ...FUNDING, fundingDeadline: NOW + 20 } });
    await rejects(env.relay(bodyOf('launch_pledge')), 'launch_funding_closed');
    env = await ready('launch_pledge');
    await env.setConfig(configFields({ paused: VENUE_PAUSE.CREATE }));
    await rejects(env.relay(bodyOf('launch_pledge')), 'venue_paused');
    env = await ready('launch_pledge');
    hide(env, LAUNCH_ID);
    await rejects(env.relay(bodyOf('launch_pledge')), 'launch_hidden');
    expect(env.run).not.toHaveBeenCalled();
  });

  it('a pledge: below 1 USDC after the relayer fee', async () => {
    const env = await ready('launch_pledge');
    const fee = feeOf('launch_pledge');
    const e = await rejects(env.relay(bodyOf('launch_pledge', { out_amount: (fee + launchMath.LAUNCH_MIN_PLEDGE - 1n).toString() })), 'below_min_pledge');
    expect(e.details).toEqual({ min_pledge: '1000000' });
  });

  it('a pledge: a launch whose text is not stored here, not checked (standards enforced), or not Yes/No', async () => {
    let env = await ready('launch_pledge');
    env.metadata.clear();
    await rejects(env.relay(bodyOf('launch_pledge')), 'metadata_unknown');
    env.metadata.set(HASH, 3);
    await rejects(env.relay(bodyOf('launch_pledge')), 'metadata_outcome_mismatch');
    env = await ready('launch_pledge');
    Object.assign(env.svc.opts.venue!, { metadataChecked: async () => false });
    await rejects(env.relay(bodyOf('launch_pledge')), 'metadata_not_checked');
    expect(env.run).not.toHaveBeenCalled();
  });

  it('a withdrawal: graduated, more than the side holds, a payout not above the fee', async () => {
    let env = await ready('launch_withdraw', { launch: GRADUATED });
    await rejects(env.relay(bodyOf('launch_withdraw')), 'launch_graduated');
    env = await ready('launch_withdraw', { launch: { ...FUNDING, pledged: [50n * U, 4n * U] } });
    const e = await rejects(env.relay(bodyOf('launch_withdraw')), 'launch_overclaim');
    expect(e.details).toEqual({ pledged: '4000000' });
    env = await ready('launch_withdraw');
    await rejects(env.relay(bodyOf('launch_withdraw', { out_amount: '1' })), 'proceeds_below_fee');
    expect(env.run).not.toHaveBeenCalled();
  });

  it('an exit: not final, inside the winners-first window, a losing side that pays nothing', async () => {
    let env = await ready('launch_exit', { market: launchedMarketFields(50n * U, 55n * U) });
    await rejects(env.relay(bodyOf('launch_exit')), 'market_not_final');
    env = await ready('launch_exit', { market: { ...RESOLVED_YES, resolvedAt: NOW - 3_599 } });
    const e = await rejects(env.relay(bodyOf('launch_exit')), 'launch_exit_too_early');
    expect(e.details).toEqual({ opens_at: NOW + 1 });
    // 1 unit of Yes on a No market: 0 shares paid, 0 LP units.
    env = await ready('launch_exit', { market: { ...RESOLVED_YES, winner: 2 } });
    await rejects(env.relay(bodyOf('launch_exit', { out_amount: '1' })), 'proceeds_below_fee');
    expect(env.run).not.toHaveBeenCalled();
  });

  it('the alias, as the program reads it: TURBO_BET on a launched Market and anything on an ordinary Market stay turbo refusals', async () => {
    const env = await ready('launch_exit');
    // 12 against a launched Market is turbo's (alias_of: an exit is 13 only).
    await rejects(env.relay(bodyOf('launch_pledge', {}, { market: MARKET.toBase58() })), 'not_a_turbo_round');
    // 13 against a Market without a launch_lp_rate: turbo's, as today.
    await env.setMarket(marketFields({ id: LAUNCH_ID, n: 2, reserves: [100n * U, 100n * U], status: 3, winner: 1, resolvedAt: NOW - 7_200 }));
    await rejects(env.relay(bodyOf('launch_exit')), 'not_a_turbo_round');
    // A launch nobody created, a Launch-looking account of another owner.
    env.chain.accounts.delete(LAUNCH.toBase58());
    await rejects(env.relay(bodyOf('launch_pledge')), 'round_not_found');
    env.setLaunch(FUNDING);
    const data = env.chain.accounts.get(LAUNCH.toBase58())!.data;
    env.chain.accounts.set(LAUNCH.toBase58(), { owner: Keypair.generate().publicKey, data });
    await rejects(env.relay(bodyOf('launch_pledge')), 'not_a_turbo_round');
    // A Launch stored away from its PDA (the venue re-derives it from the id and bump).
    env.chain.accounts.set(LAUNCH.toBase58(), { owner: venueProgram.programId, data: encodeLaunch({ ...FUNDING, marketId: LAUNCH_ID + 1n }) });
    await rejects(env.relay(bodyOf('launch_pledge')), 'not_a_turbo_round');
    expect(env.run).not.toHaveBeenCalled();
  });

  it('a real TurboRound behaves as before: a bet goes to the round checks', async () => {
    const env = await ready('launch_pledge');
    const round = roundFields({ symbol: 'SOL', openTs: NOW - 60, status: 2, winner: 1 });
    const { address } = roundKeys(round);
    await env.setRound(round);
    // The launch proof names the Launch; aimed at the round, the round's own rule refuses first.
    await rejects(env.relay(bodyOf('launch_pledge', {}, { market: address.toBase58() })), 'round_not_active');
  });

  it('a launch program error from the simulation maps to its client code', async () => {
    const env = await ready('launch_pledge');
    env.run.mockRejectedValueOnce(
      new SimulationFailed({ InstructionError: [2, { Custom: 6100 }] }, ['Program log: AnchorError occurred. Error Code: LaunchExpired. Error Number: 6100.'], 150_000),
    );
    await rejects(env.relay(bodyOf('launch_pledge')), 'launch_funding_closed', 422);
  });
});
