/**
 * Mock engine: the real private side from @veiled/sdk (keys, commitments, encrypted memos, the depth-20 tree,
 * extDataHash, `planTransact`, and a Groth16 proof of spend_v2 built and verified in a Web Worker) against an
 * in-browser stand-in for the program, relayer and indexer (src/data/mock/chain.ts).
 *
 * Simulated, and labelled so in every result: screening, the deposit transaction, the relay, and the pm-AMM swap
 * (computed with the real pm-AMM math). The relay receives the same `TransactArgs` the real relayer will.
 */
import { ACTION, CLUSTER, KIND, SIDE, USDC_ASSET } from '@veiled/sdk/constants'
import { commitment } from '@veiled/sdk/notes'
import { randomField } from '@veiled/sdk/bytes'
import type { IncrementalTree } from '@veiled/sdk/tree'
import type { RelayRequest } from '@veiled/sdk/api/types'
import { evidenceItemAddress, evidencePotAddress } from '@veiled/sdk/venue/evidence'
import { planTransact, prepareDeposit, type TransactArgs, type TransactPlan, type TransactRequest } from '@veiled/sdk/wallet'
import { mockChain, ROOT_RING, treeLeaves, type MockChainState } from './mock/chain'
import { assertPrivateBuy, MAX_FEE_CEILING } from './listing'
import { MOCK_ADDRESSES } from './mock/fixtures'
import { mockConfig, mockMarkets } from './mock/source'
import { applySwap, direction, quoteSwap } from './pmamm-math'
import { DataError } from './errors'
import type { ApiConfig } from './api'
import type { Market, PoolState, Side } from './types'
import { encodeBase58 } from './base58'
import { formatShares, formatUsdc, shortAddress } from './format'
import { toHex } from './hex'
import {
  type ActionResult,
  type OnStep,
  type OwnedNote,
  type PrivateSnapshot,
  partsFor,
  planError,
  runParts,
  scanNotes,
  shareOf,
  splitLine,
  type TradeInput,
  type VenueInput,
  type TurboInput,
  type ParlayInput,
  type ParlayResult,
  type EvidenceInput,
  type EvidenceResult,
  evidenceFootprint,
  evidenceRelayRequest,
  turboFootprint,
  parlayFootprint,
  VENUE_REFUSAL_TEXT,
  VENUE_ACTION,
  VENUE_BOUNDED,
  venueFootprint,
  venueSpend,
  venueWhat,
} from './engine'
import { mockVenueExecute, mockVenueQuote } from './mock/venue'
import { mockTurboBet, mockTurboClaim } from './mock/turbo'
import { mockParlayBuy, mockParlayClaim, mockParlayQuote } from './mock/parlay'
import { mockEvidenceAdvance, mockEvidenceClaim, mockEvidenceCommit, mockEvidenceQuote, mockEvidenceSetTx } from './mock/evidence'
import { checkRelayBody } from './mock/relay-body'
import type { NoteKeys } from './private'

export interface PrivateEngine {
  readonly kind: string;
  sync(keys: NoteKeys, wallet?: string): Promise<PrivateSnapshot>;
  deposit(a: { keys: NoteKeys; wallet: string; amount: bigint }, on: OnStep): Promise<ActionResult>;
  trade(a: TradeInput, on: OnStep): Promise<ActionResult>;
  redeem(a: { keys: NoteKeys; wallet: string; market: TradeInput['market']; side: 'yes' | 'no'; fee: bigint; snapshot: PrivateSnapshot }, on: OnStep): Promise<ActionResult>;
  withdraw(a: { keys: NoteKeys; wallet: string; amount: bigint; fee: bigint; snapshot: PrivateSnapshot }, on: OnStep): Promise<ActionResult>;
  /** A private venue action (actions 5–11, NEAR-PORT §4.1): same steps and result as a trade. */
  venue(a: VenueInput, on: OnStep): Promise<ActionResult>;
  /** A private turbo bet or claim (actions 12–13). */
  turbo(a: TurboInput, on: OnStep): Promise<ActionResult>;
  /** A private parlay buy or claim (actions 14–15). */
  parlay(a: ParlayInput, on: OnStep): Promise<ParlayResult>;
  /** A private evidence commit or claim (actions 16–17). */
  evidence(a: EvidenceInput, on: OnStep): Promise<EvidenceResult>;
}
import { proveSpend, type Prover } from './prover'
import { buildTree, proveAndRelay } from './sdk-compat'
import { checkDeposit } from './deposit-tx'

const hex32 = (x: bigint) => x.toString(16).padStart(64, '0')
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms))
const randomSignature = () => encodeBase58(crypto.getRandomValues(new Uint8Array(64)))
const now = () => Math.floor(Date.now() / 1000)

function treeOf(s: Readonly<MockChainState>, id: number): IncrementalTree {
  return buildTree(id, treeLeaves(s, id).map((l) => BigInt('0x' + l.commitment)))
}

/** Demo stand-in for the permissionless `advance_tree` (F-02): new leaves go to the next tree; old notes stay spendable. */
export function advanceDemoTree() {
  mockChain.update((s) => {
    s.activeTree += 1
  })
}

function insertPair(
  s: MockChainState,
  left: { commitment: bigint; memo: Uint8Array },
  right: { commitment: bigint; memo: Uint8Array; mintedAmount: number },
  meta: { action: number; market: string | null; side: number; nullifiers: string[] },
) {
  const tree = s.activeTree
  const index = treeLeaves(s, tree).length
  const t = now()
  const leaf = (i: number, c: bigint, memo: Uint8Array, minted: number) => ({
    tree,
    index: i,
    commitment: hex32(c),
    // Hex, as the services API serves /v1/tree.
    memo: memo.length ? toHex(memo) : '',
    mintedAmount: minted,
    ...meta,
    slot: s.slot,
    t,
  })
  s.leaves.push(leaf(index, left.commitment, left.memo, 0), leaf(index + 1, right.commitment, right.memo, right.mintedAmount))
  const ring = [...(s.roots[tree] ?? []), hex32(treeOf(s, tree).root())]
  s.roots = { ...s.roots, [tree]: ring.length > ROOT_RING ? ring.slice(ring.length - ROOT_RING) : ring }
}

interface PlanSpec {
  action: number
  side: number
  market: Market | null
  outAmount: bigint
  minOutput: bigint
  fee: bigint
  recipient: string | null
}

interface Done {
  plan: TransactPlan
  args: TransactArgs
  nfs: string[]
  ms: number
  tree: number
}

export class MockEngine implements PrivateEngine {
  readonly kind = 'mock' as const

  constructor(
    private readonly prove: Prover = proveSpend,
    private readonly marketById: (id: string) => string | null = () => null,
  ) {}

  async sync(keys: NoteKeys, _wallet?: string): Promise<PrivateSnapshot> {
    const s = mockChain.get()
    return scanNotes(keys, s.leaves as never, new Set(s.nullifiers), this.marketById)
  }

  private config(): ApiConfig {
    return mockConfig()
  }

  /** Screening (A1/A3): the mock deny list stands in for the Range risk API. */
  private async screen(address: string, on: OnStep) {
    on({ step: 'screen' })
    await pause(450)
    if (address === MOCK_ADDRESSES.flagged) {
      throw new DataError('screening-refused', 'Screening refused this wallet.', 'Address is on the deny list.')
    }
  }

  async deposit(a: { keys: NoteKeys; wallet: string; amount: bigint }, on: OnStep): Promise<ActionResult> {
    const cfg = this.config()
    checkDeposit(cfg, a.amount)
    const amount = Number(a.amount)
    const win = mockChain.get().depositorWindows[a.wallet]
    const used = win && now() - win.start < 86_400 ? win.amount : 0
    if (used + amount > cfg.walletCap24h) {
      throw new DataError(
        'cap-exceeded',
        `This wallet can deposit ${formatUsdc(cfg.walletCap24h - used)} more in the next 24 hours.`,
      )
    }

    await this.screen(a.wallet, on)
    on({ step: 'sign', detail: 'Simulated: demo mode sends no transaction.' })
    await pause(500)
    on({ step: 'confirm' })
    // The SDK builds deposit(amount, inner, memo); the program adds the depositor's origin (ARCHITECTURE 5.2).
    const plan = prepareDeposit(a.keys, a.amount)
    const signature = randomSignature()
    await pause(300)
    mockChain.update((s) => {
      insertPair(
        s,
        { commitment: plan.commitment, memo: plan.memo },
        { commitment: 0n, memo: new Uint8Array(), mintedAmount: 0 },
        { action: 0, market: null, side: 0, nullifiers: [] },
      )
      s.poolEvents.unshift({ kind: 'deposit', wallet: a.wallet, amount, t: now(), signature })
      const w = s.depositorWindows[a.wallet]
      s.depositorWindows[a.wallet] =
        w && now() - w.start < 86_400 ? { start: w.start, amount: w.amount + amount } : { start: now(), amount }
      s.tvlDelta += amount
    })
    return {
      signature,
      signer: a.wallet,
      simulated: true,
      footprint: [
        { label: 'Transaction', value: `Deposit ${formatUsdc(amount)} into the Veiled pool` },
        { label: 'Signed by', value: a.wallet, mono: true },
        { label: 'Visible to anyone', value: 'Your wallet and the amount. Deposits are public by design.' },
      ],
    }
  }

  /** Plan one part (memos, ext, circuit inputs, args) with the SDK against its tree, then prove in the worker. */
  private planFor(keys: NoteKeys, notes: OwnedNote[], tree: number, p: PlanSpec): TransactPlan {
    const cfg = this.config()
    let plan: TransactPlan
    try {
      const req: TransactRequest = {
        keys,
        tree: treeOf(mockChain.get(), tree),
        notes,
        action: p.action,
        side: p.side,
        market: p.market?.address ?? null,
        marketId: p.market ? BigInt(p.market.marketId) : null,
        outAmount: p.outAmount,
        fee: p.fee,
        minOutput: p.minOutput,
        recipient: p.recipient,
        programId: cfg.programId,
        cluster: CLUSTER[cfg.cluster],
        feeRecipient: cfg.relayerFeeAccount,
        validUntil: BigInt(now() + 600),
        maxFee: BigInt(cfg.maxFee),
      }
      plan = planTransact(req)
    } catch (e) {
      planError(e)
    }
    return plan
  }

  /**
   * Every private action of one order: select (one part per tree when needed), then for each part plan, prove and
   * relay, re-proving on UnknownRoot. `apply` books each part's effects on the demo chain.
   */
  private async run(
    keys: NoteKeys,
    snapshot: PrivateSnapshot,
    p: PlanSpec,
    on: OnStep,
    apply: (d: Done, part: { amount: bigint; minOutput: bigint }) => void,
  ): Promise<{ ms: number; count: number; signatures: string[] }> {
    on({ step: 'select' })
    const spendsShares = p.action === ACTION.SELL || p.action === ACTION.REDEEM
    const marketId = p.market ? BigInt(p.market.marketId) : null
    const parts = partsFor(
      snapshot.notes,
      spendsShares ? KIND.SHARES : KIND.USDC,
      spendsShares ? (marketId ?? 0n) : USDC_ASSET,
      spendsShares ? p.side : 0,
      p.outAmount,
      p.action === ACTION.SELL ? 0n : p.fee,
    )
    const buy = p.action === ACTION.BUY
    let ms = 0
    const signatures: string[] = []
    await runParts(parts, on, async (part, index, onPart) => {
      if (index > 0) onPart({ step: 'select' })
      const minOutput =
        parts.length === 1
          ? p.minOutput
          : buy
            ? shareOf(p.minOutput, part.amount - p.fee, p.outAmount - p.fee)
            : shareOf(p.minOutput, part.amount, p.outAmount)
      const spec = { ...p, outAmount: part.amount, minOutput }
      const plan = this.planFor(keys, part.notes, part.tree, spec)
      const sent = await proveAndRelay(plan, {
        prove: (inputs) => this.prove(inputs, { onProgress: (e) => onPart({ step: e.stage, pct: e.pct }) }),
        submit: async (args, current): Promise<Omit<Done, 'ms'>> => {
          onPart({ step: 'relay' })
          await pause(350)
          const nfs = this.relay(current, args, part.tree, p.market, p.action === ACTION.BUY || p.action === ACTION.SELL)
          return { plan: current, args, nfs, tree: part.tree }
        },
        latestTree: async (id) => treeOf(mockChain.get(), id),
        retryDelayMs: 600,
        onRefresh: (reproved) =>
          onPart({
            step: 'refresh',
            detail: reproved ? 'The pool moved on while your proof was built. Nothing was spent.' : 'Waiting for the pool to catch up. Nothing was spent.',
          }),
      })
      ms += sent.ms
      apply({ ...sent.result, ms: sent.ms }, { amount: part.amount, minOutput })
      signatures.push(randomSignature())
      onPart({ step: 'confirm' })
      await pause(150)
    })
    return { ms, count: parts.length, signatures }
  }

  /** What the relayer and program check before a spend (ARCHITECTURE 8, §12): root known in its tree, nullifiers unused, market live. */
  private relay(plan: TransactPlan, args: TransactArgs, tree: number, market: Market | null, needsLive: boolean): string[] {
    const s = mockChain.get()
    if (s.staleNext && tree === s.activeTree) {
      // Demo control: someone else's private action lands in this tree while the proof is built, and the program
      // answers UnknownRoot for it (on chain: a root older than the last 2,048). The SDK rebases and re-proves.
      mockChain.update((st) => {
        st.staleNext = false
        insertPair(
          st,
          { commitment: randomField(), memo: new Uint8Array() },
          { commitment: randomField(), memo: new Uint8Array(), mintedAmount: 0 },
          { action: ACTION.WITHDRAW, market: null, side: 0, nullifiers: [] },
        )
      })
      throw new DataError('stale-root', 'The pool moved on while your proof was built.', 'UnknownRoot')
    }
    const root = toHex(args.root)
    const ring = s.roots[tree] ?? []
    if (ring.length && !ring.includes(root)) {
      throw new DataError('stale-root', 'The pool moved on while your proof was built.', 'UnknownRoot')
    }
    const nfs = [toHex(plan.nf1), toHex(plan.nf2)]
    if (nfs.some((n) => s.nullifiers.includes(n))) {
      throw new DataError('relayer-refused', 'These notes were already spent.', 'Refresh your balance and try again.')
    }
    if (args.validUntil < BigInt(now())) {
      throw new DataError('relayer-refused', 'This order expired before it was sent.', 'Try again.')
    }
    if (args.fee > BigInt(Math.min(this.config().maxFee, MAX_FEE_CEILING))) {
      throw new DataError('fee-too-high', 'The relayer fee is above the program\'s fee cap.')
    }
    if (needsLive && market && (market.resolved || market.endTs <= now())) {
      throw new DataError('market-expired', 'This market stopped trading while your proof was built.')
    }
    return nfs
  }

  private relayer() {
    return this.config().relayer ?? MOCK_ADDRESSES.relayer
  }

  /** §12 decision 1, simulated: the relayer registers the market before its first private trade; no wallet signs. */
  private async ensureRegistered(m: Market, on: OnStep) {
    if (m.registered || mockChain.get().registered?.[m.address]) return
    on({ step: 'register', detail: 'Simulated: the relayer registers this market once and pays for it. Your wallet does nothing.' })
    await pause(600)
    mockChain.update((s) => {
      s.registered = { ...(s.registered ?? {}), [m.address]: true }
    })
  }

  async trade(a: TradeInput, on: OnStep): Promise<ActionResult> {
    const m = mockMarkets().find((x) => x.address === a.market.address)
    if (!m?.pool) throw new DataError('market-expired', 'This market is not trading.')
    const buy = a.action === 'buy'
    // F-05: BUY only in a listed market, and at most max_buy_bps of its liquidity into the swap.
    if (buy) assertPrivateBuy(m, this.config(), a.amount - a.fee)
    await this.ensureRegistered(m, on)
    const side = a.side === 'yes' ? SIDE.YES : SIDE.NO
    const dir = direction(a.action, a.side)
    const relayer = this.relayer()
    let swapInTotal = 0
    let gotTotal = 0
    let proceedsTotal = 0
    const r = await this.run(
      a.keys,
      a.snapshot,
      { action: buy ? ACTION.BUY : ACTION.SELL, side, market: m, outAmount: a.amount, minOutput: a.minOutput, fee: a.fee, recipient: null },
      on,
      (d, part) => {
        // The program swaps through pm-AMM. BUY: out_amount − fee USDC in; SELL: out_amount shares in, fee from proceeds.
        const pool = mockChain.get().pools[m.address] ?? (m.pool as PoolState)
        const swapIn = buy ? Number(part.amount - a.fee) : Number(part.amount)
        const q = quoteSwap(pool, m.endTs, dir, swapIn)
        // min_output bounds the pm-AMM swap output (ARCHITECTURE 5.3): shares for a buy, gross proceeds for a sell.
        const got = buy ? q.out : q.out - Number(a.fee)
        if (q.out < Number(part.minOutput) || got <= 0) {
          throw new DataError(
            'slippage',
            'The price moved past your limit, so the trade did not happen.',
            'Your notes were not spent. Widen the slippage or try a smaller amount.',
          )
        }
        const mint = d.plan.mint
        if (!mint) throw new Error('BUY and SELL always mint a note')
        const minted = commitment({ kind: mint.kind, asset: mint.asset, sub: mint.sub, amount: BigInt(got), ownerBlind: mint.ownerBlind })
        const signature = randomSignature()
        mockChain.update((s) => {
          s.nullifiers.push(...d.nfs)
          insertPair(
            s,
            { commitment: d.plan.change.commitment, memo: d.args.changeMemo },
            { commitment: minted, memo: d.args.newMemo, mintedAmount: got },
            { action: buy ? 1 : 2, market: m.address, side, nullifiers: d.nfs },
          )
          s.pools[m.address] = applySwap(pool, m.endTs, dir, swapIn)
          const pos = s.poolPositions[m.address] ?? { yes: 0, no: 0 }
          pos[a.side] += buy ? got : -Number(part.amount)
          s.poolPositions[m.address] = pos
          s.trades.unshift({
            market: m.address,
            signature,
            t: now(),
            side: a.side,
            direction: a.action,
            usdc: buy ? swapIn : got,
            shares: buy ? got : Number(part.amount),
            trader: this.config().authority ?? MOCK_ADDRESSES.authority,
            signer: relayer,
            veiled: true,
          })
        })
        swapInTotal += swapIn
        gotTotal += got
        proceedsTotal += q.out
      },
    )
    await pause(250)
    return this.result(r, relayer, [
      {
        label: 'Transaction',
        value: buy
          ? `Veiled pool bought ${formatShares(gotTotal, a.side)} for ${formatUsdc(swapInTotal)}`
          : `Veiled pool sold ${formatShares(Number(a.amount), a.side)} for ${formatUsdc(proceedsTotal)}`,
      },
      { label: 'Market', value: m.name },
      { label: 'Signed and paid by', value: `${shortAddress(relayer, 6, 6)} (Veiled relayer)`, mono: true },
      { label: 'Your wallet', value: 'Not in this transaction' },
      { label: 'Outcome tokens held by', value: `Veiled pool (${a.side === 'yes' ? 'YES' : 'NO'} side)` },
    ])
  }

  private result(r: { ms: number; count: number; signatures: string[] }, relayer: string, footprint: ActionResult['footprint']): ActionResult {
    return {
      signature: r.signatures[r.signatures.length - 1] ?? randomSignature(),
      ...(r.count > 1 ? { signatures: r.signatures } : {}),
      signer: relayer,
      simulated: true,
      proofMs: r.ms,
      footprint: [...footprint, ...splitLine(r.count)],
    }
  }

  async redeem(
    a: { keys: NoteKeys; wallet: string; market: TradeInput['market']; side: 'yes' | 'no'; fee: bigint; snapshot: PrivateSnapshot },
    on: OnStep,
  ): Promise<ActionResult> {
    const found = mockMarkets().find((x) => x.address === a.market.address)
    if (!found) throw new DataError('unknown', 'This market has not been resolved yet.')
    const m: Market = found
    const winner: Side | null = m.winningSide === 1 ? 'yes' : m.winningSide === 2 ? 'no' : null
    if (!m.resolved || !winner) throw new DataError('unknown', 'This market has not been resolved yet.')
    if (winner !== a.side) throw new DataError('unknown', 'Only the winning side can be redeemed; this side settled at 0.')
    const shares = a.snapshot.positions.find((p) => !p.kind && p.marketId === m.marketId && p.side === a.side)?.shares ?? 0n
    if (shares <= a.fee) throw new DataError('insufficient-balance', 'This position is smaller than the relayer fee.')
    const side = a.side === 'yes' ? SIDE.YES : SIDE.NO
    const relayer = this.relayer()
    const r = await this.run(
      a.keys,
      a.snapshot,
      { action: ACTION.REDEEM, side, market: m, outAmount: shares, minOutput: 0n, fee: a.fee, recipient: null },
      on,
      (d, part) => {
        const got = part.amount - a.fee
        const mint = d.plan.mint
        if (!mint) throw new Error('REDEEM always mints a note')
        const minted = commitment({ kind: mint.kind, asset: mint.asset, sub: mint.sub, amount: got, ownerBlind: mint.ownerBlind })
        mockChain.update((s) => {
          s.nullifiers.push(...d.nfs)
          insertPair(
            s,
            { commitment: d.plan.change.commitment, memo: d.args.changeMemo },
            { commitment: minted, memo: d.args.newMemo, mintedAmount: Number(got) },
            { action: 3, market: m.address, side, nullifiers: d.nfs },
          )
        })
      },
    )
    return this.result(r, relayer, [
      { label: 'Transaction', value: `Veiled pool redeemed ${formatShares(Number(shares), a.side)} at 1 USDC each` },
      { label: 'Market', value: m.name },
      { label: 'Signed and paid by', value: `${shortAddress(relayer, 6, 6)} (Veiled relayer)`, mono: true },
      { label: 'Your wallet', value: 'Not in this transaction' },
    ])
  }

  async withdraw(
    a: { keys: NoteKeys; wallet: string; amount: bigint; fee: bigint; snapshot: PrivateSnapshot },
    on: OnStep,
  ): Promise<ActionResult> {
    if (a.amount <= a.fee) throw new DataError('unknown', 'Withdraw more than the relayer fee.')
    await this.screen(a.wallet, on)
    const relayer = this.relayer()
    let paidTotal = 0
    // B1: planTransact refuses any recipient whose origin is not the notes' origin.
    const r = await this.run(
      a.keys,
      a.snapshot,
      { action: ACTION.WITHDRAW, side: 0, market: null, outAmount: a.amount, minOutput: 0n, fee: a.fee, recipient: a.wallet },
      on,
      (d, part) => {
        const paid = Number(part.amount - a.fee)
        const signature = randomSignature()
        mockChain.update((s) => {
          s.nullifiers.push(...d.nfs)
          insertPair(
            s,
            { commitment: d.plan.change.commitment, memo: d.args.changeMemo },
            { commitment: 0n, memo: new Uint8Array(), mintedAmount: 0 },
            { action: 4, market: null, side: 0, nullifiers: d.nfs },
          )
          s.poolEvents.unshift({ kind: 'withdraw', wallet: a.wallet, amount: paid, t: now(), signature })
          s.tvlDelta -= paid
        })
        paidTotal += paid
      },
    )
    return this.result(r, relayer, [
      { label: 'Transaction', value: `Veiled pool paid ${formatUsdc(paidTotal)} to your wallet` },
      { label: 'Recipient', value: a.wallet, mono: true },
      { label: 'Visible to anyone', value: 'Your wallet and the amount. Withdrawals are public by design.' },
      { label: 'Not visible', value: 'Which trades the money came from' },
    ])
  }

  /**
   * A private venue action on the demo venue: the real selection, plan and Groth16 proof, then the demo relayer's
   * checks and the venue's own rules (mock/venue.ts). The venue gets `out_amount − fee` USDC on a buy, an LP add and a
   * create; on the others the fee comes out of the USDC it pays.
   */
  async venue(a: VenueInput, on: OnStep): Promise<ActionResult> {
    const cfg = this.config()
    const fee = BigInt(cfg.minFee)
    const { action } = VENUE_ACTION[a.action]
    const spendsUsdc = a.action === 'buy' || a.action === 'lp_add' || a.action === 'create'
    on({ step: 'select' })
    const cls = venueSpend(a)
    const parts = partsFor(a.snapshot.notes, cls.kind, cls.asset, cls.sub, a.amount, spendsUsdc ? fee : 0n)
    if (a.action === 'create' && parts.length > 1) {
      throw new DataError('note-fragmented', 'Creating a market spends one private action, and your balance is split over more notes than one action can combine.', 'Deposit the liquidity in one go, or make a smaller trade first to combine notes.')
    }
    const relayer = this.relayer()
    const quoteAction = { buy: 'buy', sell: 'sell', redeem: 'redeem', refund: 'refund', lp_add: 'lp_add', lp_withdraw: 'lp_withdraw', create: 'lp_add' } as const
    let ms = 0
    const signatures: string[] = []
    let fees = 0n
    await runParts(parts, on, async (part, index, onPart) => {
      if (index > 0) onPart({ step: 'select' })
      const venueAmount = spendsUsdc ? part.amount - fee : part.amount
      if (venueAmount <= 0n) throw new DataError('unknown', 'The amount must be larger than the relayer fee.')
      const minOutput =
        VENUE_BOUNDED.includes(a.action)
          ? BigInt(mockVenueQuote({ market: a.market.address, action: quoteAction[a.action], amount: venueAmount, outcome: a.outcome, side: a.outcome, slippageBps: a.slippageBps ?? 100 }).min_output)
          : 0n
      const exec = (signature: string, dryRun: boolean) =>
        mockVenueExecute({
          action: a.action,
          market: a.market.address,
          outcome: a.outcome,
          amount: venueAmount,
          minOutput,
          signature,
          dryRun,
          ...(a.create ? { create: { metadata: a.create.metadata, closeTs: a.create.closeTs, resolutionDeadline: a.create.resolutionDeadline } } : {}),
        })
      // The relayer simulates before it signs: a refusal costs nothing and no proof.
      exec('', true)
      let plan: TransactPlan
      try {
        plan = planTransact({
          keys: a.keys,
          tree: treeOf(mockChain.get(), part.tree),
          notes: part.notes,
          action,
          side: a.outcome,
          market: a.market.address,
          marketId: BigInt(a.market.marketId),
          outAmount: part.amount,
          fee,
          minOutput,
          recipient: null,
          programId: cfg.programId,
          cluster: CLUSTER[cfg.cluster],
          feeRecipient: cfg.relayerFeeAccount,
          validUntil: BigInt(now() + 600),
          maxFee: BigInt(cfg.maxFee),
          now: BigInt(now()),
          ...(a.create
            ? { create: { metadataHash: Uint8Array.from(a.create.metadataHash.match(/../g) ?? [], (b) => parseInt(b, 16)), closeTs: BigInt(a.create.closeTs), resolutionDeadline: BigInt(a.create.resolutionDeadline) } }
            : {}),
        })
      } catch (e) {
        planError(e)
      }
      const sent = await proveAndRelay(plan, {
        prove: (inputs) => this.prove(inputs, { onProgress: (e) => onPart({ step: e.stage, pct: e.pct }) }),
        submit: async (args, current): Promise<Omit<Done, 'ms'>> => {
          onPart({ step: 'relay' })
          await pause(350)
          const nfs = this.relay(current, args, part.tree, null, false)
          return { plan: current, args, nfs, tree: part.tree }
        },
        latestTree: async (id) => treeOf(mockChain.get(), id),
        retryDelayMs: 600,
        onRefresh: (reproved) =>
          onPart({ step: 'refresh', detail: reproved ? 'The pool moved on while your proof was built. Nothing was spent.' : 'Waiting for the pool to catch up. Nothing was spent.' }),
      })
      ms += sent.ms
      const signature = randomSignature()
      const done = exec(signature, false)
      const got = spendsUsdc ? done.minted : done.usdcOut - fee
      if (got <= 0n) throw new DataError('unknown', 'This would pay less than the relayer fee, so nothing was sent.')
      const mint = sent.result.plan.mint
      if (!mint) throw new Error('every venue action mints a note')
      const minted = commitment({ kind: mint.kind, asset: mint.asset, sub: mint.sub, amount: got, ownerBlind: mint.ownerBlind })
      mockChain.update((s) => {
        s.nullifiers.push(...sent.result.nfs)
        insertPair(
          s,
          { commitment: sent.result.plan.change.commitment, memo: sent.result.args.changeMemo },
          { commitment: minted, memo: sent.result.args.newMemo, mintedAmount: Number(got) },
          { action, market: a.market.address, side: a.outcome, nullifiers: sent.result.nfs },
        )
      })
      fees += fee
      signatures.push(signature)
      onPart({ step: 'confirm' })
      await pause(150)
    })
    return this.result({ ms, count: parts.length, signatures }, relayer, venueFootprint(a, relayer, venueWhat(a, fees)))
  }

  /** Plan, prove and relay one demo action, then book its effect and insert the leaf pair it makes. */
  private async demoAction(
    keys: NoteKeys,
    part: { tree: number; notes: OwnedNote[] },
    req: Omit<TransactRequest, 'keys' | 'tree' | 'notes' | 'programId' | 'cluster' | 'feeRecipient' | 'validUntil' | 'maxFee' | 'now'>,
    onPart: OnStep,
    book: (plan: TransactPlan) => bigint,
    leafMarket: (plan: TransactPlan) => string,
    /** The POST /v1/relay body the live engine sends for this action, checked as the relayer checks it. */
    wire?: (args: TransactArgs, plan: TransactPlan) => RelayRequest,
  ): Promise<{ ms: number; signature: string; plan: TransactPlan; minted: bigint }> {
    const cfg = this.config()
    let plan: TransactPlan
    try {
      plan = planTransact({
        ...req,
        keys,
        tree: treeOf(mockChain.get(), part.tree),
        notes: part.notes,
        programId: cfg.programId,
        cluster: CLUSTER[cfg.cluster],
        feeRecipient: cfg.relayerFeeAccount,
        validUntil: BigInt(now() + 600),
        maxFee: BigInt(cfg.maxFee),
        now: BigInt(now()),
      })
    } catch (e) {
      planError(e)
    }
    const sent = await proveAndRelay(plan, {
      prove: (inputs) => this.prove(inputs, { onProgress: (e) => onPart({ step: e.stage, pct: e.pct }) }),
      submit: async (args, current): Promise<Omit<Done, 'ms'>> => {
        onPart({ step: 'relay' })
        await pause(350)
        if (wire) checkRelayBody(wire(args, current))
        const nfs = this.relay(current, args, part.tree, null, false)
        return { plan: current, args, nfs, tree: part.tree }
      },
      latestTree: async (id) => treeOf(mockChain.get(), id),
      retryDelayMs: 600,
      onRefresh: (reproved) =>
        onPart({ step: 'refresh', detail: reproved ? 'The pool moved on while your proof was built. Nothing was spent.' : 'Waiting for the pool to catch up. Nothing was spent.' }),
    })
    const current = sent.result.plan
    const got = book(current)
    if (got <= 0n) throw new DataError('unknown', 'This would pay less than the relayer fee, so nothing was sent.')
    const mint = current.mint
    if (!mint) throw new Error('every venue action mints a note')
    const minted = commitment({ kind: mint.kind, asset: mint.asset, sub: mint.sub, amount: got, ownerBlind: mint.ownerBlind })
    mockChain.update((s) => {
      s.nullifiers.push(...sent.result.nfs)
      insertPair(
        s,
        { commitment: current.change.commitment, memo: sent.result.args.changeMemo },
        { commitment: minted, memo: sent.result.args.newMemo, mintedAmount: Number(got) },
        { action: Number(req.action), market: leafMarket(current), side: Number(sent.result.args.side), nullifiers: sent.result.nfs },
      )
    })
    onPart({ step: 'confirm' })
    await pause(150)
    return { ms: sent.ms, signature: randomSignature(), plan: current, minted: got }
  }

  /**
   * A turbo bet or claim on the demo rounds (mock/turbo.ts): the real selection, plan (with the round check) and
   * Groth16 proof, then the program's turbo rules. A bet stakes `out_amount − fee`, less the 0.5 % venue fee; a claim
   * pays the pari-mutuel share (or the stake back), less the relayer fee.
   */
  async turbo(a: TurboInput, on: OnStep): Promise<ActionResult> {
    const fee = BigInt(this.config().minFee)
    const bet = a.action === 'bet'
    on({ step: 'select' })
    const assetId = BigInt(a.round.assetId)
    const parts = bet ? partsFor(a.snapshot.notes, KIND.USDC, USDC_ASSET, 0, a.amount, fee) : partsFor(a.snapshot.notes, KIND.TURBO, assetId, a.side, a.amount)
    let ms = 0
    let fees = 0n
    const signatures: string[] = []
    await runParts(parts, on, async (part, index, onPart) => {
      if (index > 0) onPart({ step: 'select' })
      // The relayer simulates first: a refusal costs nothing and no proof.
      if (bet) mockTurboBet({ round: a.round.address, side: a.side, amount: part.amount - fee, dryRun: true })
      else mockTurboClaim({ round: a.round.address, side: a.side, stake: part.amount, dryRun: true })
      const r = await this.demoAction(
        a.keys,
        part,
        { action: bet ? ACTION.TURBO_BET : ACTION.TURBO_CLAIM, side: a.side, market: a.round.address, marketId: assetId, outAmount: part.amount, fee, minOutput: 0n, recipient: null, round: { symbol: a.round.symbol, openTs: BigInt(a.round.openTs) } },
        onPart,
        () => (bet ? mockTurboBet({ round: a.round.address, side: a.side, amount: part.amount - fee }) : mockTurboClaim({ round: a.round.address, side: a.side, stake: part.amount }) - fee),
        () => a.round.address,
      )
      ms += r.ms
      fees += fee
      signatures.push(r.signature)
    })
    const relayer = this.relayer()
    return this.result({ ms, count: parts.length, signatures }, relayer, turboFootprint(a, relayer, fees))
  }

  /** A parlay buy or claim on the demo pool (mock/parlay.ts), in parlay-smoke's order: quote, plan, prove, relay. */
  async parlay(a: ParlayInput, on: OnStep): Promise<ParlayResult> {
    const fee = BigInt(this.config().minFee)
    const relayer = this.relayer()
    on({ step: 'select' })
    if (a.action === 'buy') {
      const legs = (a.legs ?? []).map((l) => ({ marketId: BigInt(l.marketId), outcome: l.outcome }))
      const stake = a.stake ?? 0n
      const q = mockParlayQuote({ legs, stake, slippageBps: a.slippageBps ?? 200 })
      if (!q.ok || !q.out_amount || !q.min_payout || !q.payout) {
        throw new DataError('relayer-refused', VENUE_REFUSAL_TEXT[q.refusal ?? ''] ?? 'The venue would refuse this parlay now.', `${q.refusal}. Nothing was spent.`)
      }
      const parts = partsFor(a.snapshot.notes, KIND.USDC, USDC_ASSET, 0, BigInt(q.out_amount), fee)
      if (parts.length > 1) {
        throw new DataError('note-fragmented', 'A parlay is one private action, and your balance is split over more notes than one action can combine.', 'Make a smaller trade first to combine notes, or lower the stake.')
      }
      const r = await this.demoAction(
        a.keys,
        parts[0] as { tree: number; notes: OwnedNote[] },
        { action: ACTION.PARLAY_BUY, side: legs.length, market: null, marketId: null, outAmount: BigInt(q.out_amount), fee, minOutput: BigInt(q.min_payout), recipient: null, parlay: { legs } },
        on,
        (plan) => {
          const t = plan.parlay
          if (!t) throw new Error('PARLAY_BUY plans a ticket')
          return mockParlayBuy({ ticket: t.ticket.toBase58(), ticketId: toHex(t.ticketId), assetId: t.assetId.toString(), legs, stake, minPayout: BigInt(q.min_payout ?? '0') })
        },
        (plan) => plan.parlay?.ticket.toBase58() ?? '',
      )
      const t = r.plan.parlay!
      return {
        ...this.result({ ms: r.ms, count: 1, signatures: [r.signature] }, relayer, parlayFootprint('buy', relayer, stake, legs.length)),
        ticket: t.ticket.toBase58(),
        assetId: t.assetId.toString(),
        payout: r.minted,
      }
    }
    const t = a.ticket
    if (!t) throw new DataError('unknown', 'No ticket to claim.')
    const assetId = BigInt(t.assetId)
    const total = a.snapshot.notes.filter((n) => n.kind === KIND.PARLAY && n.asset === assetId && n.status !== 'spent').reduce((s, n) => s + n.amount, 0n)
    if (total === 0n) throw new DataError('insufficient-balance', 'The private ticket for this parlay is not in this wallet, or it was already claimed.')
    const parts = partsFor(a.snapshot.notes, KIND.PARLAY, assetId, 0, total)
    mockParlayClaim({ ticket: t.address, amount: total, dryRun: true })
    const r = await this.demoAction(
      a.keys,
      parts[0] as { tree: number; notes: OwnedNote[] },
      { action: ACTION.PARLAY_CLAIM, side: 0, market: t.address, marketId: assetId, outAmount: total, fee, minOutput: 0n, recipient: null },
      on,
      () => mockParlayClaim({ ticket: t.address, amount: total }) - fee,
      () => t.address,
    )
    return { ...this.result({ ms: r.ms, count: 1, signatures: [r.signature] }, relayer, parlayFootprint('claim', relayer, total, 0)), ticket: t.address, assetId: t.assetId }
  }

  /**
   * An evidence commit or claim on the demo pots (mock/evidence.ts), in the SDK engine's order: the relayer's dry run,
   * the plan (the item derived from the market id and nf1, the content hash in `recipient`), the proof, then the
   * program's rules: a commit books the item at the end of the pot's queue, a claim pays design §3.3 less the fee.
   */
  async evidence(a: EvidenceInput, on: OnStep): Promise<EvidenceResult> {
    const relayer = this.relayer()
    const marketId = BigInt(a.marketId)
    const wire = (args: TransactArgs, plan: TransactPlan) => {
      if (!plan.evidence) throw new Error('an evidence action plans an item')
      return evidenceRelayRequest(plan, args, plan.evidence)
    }
    on({ step: 'select' })
    if (a.action === 'commit') {
      const stake = a.stake ?? 0n
      if (stake <= 0n || !a.contentHash) throw new DataError('unknown', 'No stake or content to commit.')
      const hash = toHex(a.contentHash)
      // The relayer's quote on the pot: prove stake + fee, stake exactly the stake.
      const q = mockEvidenceQuote({ action: 'evidence_commit', amount: stake, market: evidencePotAddress(marketId).toBase58() })
      const fee = BigInt(q.relayer_fee)
      const outAmount = BigInt(q.amount)
      if (BigInt(q.expected_output) !== stake || outAmount !== stake + fee) {
        throw new DataError('relayer-refused', 'The stake for this market changed.', 'Nothing was spent. Reload the market and try again.')
      }
      const parts = partsFor(a.snapshot.notes, KIND.USDC, USDC_ASSET, 0, outAmount, fee)
      if (parts.length > 1) {
        throw new DataError('note-fragmented', 'Sending evidence is one private action, and your balance is split over more notes than one action can combine.', 'Make a small trade first to combine notes.')
      }
      const r = await this.demoAction(
        a.keys,
        parts[0] as { tree: number; notes: OwnedNote[] },
        { action: ACTION.EVIDENCE_COMMIT, side: 0, market: null, marketId: null, outAmount, fee, minOutput: 0n, recipient: null, evidence: { marketId, contentHash: a.contentHash, stake } },
        on,
        (plan) => {
          const ev = plan.evidence
          if (!ev) throw new Error('EVIDENCE_COMMIT plans an item')
          return mockEvidenceCommit({ marketId: a.marketId, itemId: ev.itemId.toString(), contentHash: hash, stake })
        },
        (plan) => plan.evidence?.item.toBase58() ?? '',
        wire,
      )
      const ev = r.plan.evidence!
      mockEvidenceSetTx(ev.itemId.toString(), r.signature)
      return {
        ...this.result({ ms: r.ms, count: 1, signatures: [r.signature] }, relayer, evidenceFootprint('commit', relayer, stake)),
        itemId: ev.itemId.toString(),
        item: ev.item.toBase58(),
        fee,
        received: stake,
      }
    }
    if (!a.itemId) throw new DataError('unknown', 'No evidence item to claim.')
    const itemId = BigInt(a.itemId)
    const total = a.snapshot.notes.filter((n) => n.kind === KIND.EVIDENCE && n.asset === itemId && n.status !== 'spent').reduce((s, n) => s + n.amount, 0n)
    if (total === 0n) throw new DataError('insufficient-balance', 'The private stake for this evidence is not in this wallet, or it was already claimed.')
    const parts = partsFor(a.snapshot.notes, KIND.EVIDENCE, itemId, 0, total)
    const item = evidenceItemAddress(itemId).toBase58()
    // An advance (design §3.5) spends exactly the advance before the result; the change note keeps the rest of the stake.
    const advance = a.action === 'advance'
    const spend = advance ? (a.amount ?? 0n) : total
    if (advance && (spend <= 0n || spend >= total)) throw new DataError('relayer-refused', 'This evidence has no advance to take.', 'Nothing was spent.')
    // The relayer's quote on the item: the payout (or advance) less the fee (it refuses a lost item, or one paying no more than the fee).
    const q = mockEvidenceQuote({ action: 'evidence_claim', amount: spend, market: item })
    const fee = BigInt(q.relayer_fee)
    const received = BigInt(q.expected_output)
    const r = await this.demoAction(
      a.keys,
      parts[0] as { tree: number; notes: OwnedNote[] },
      {
        action: ACTION.EVIDENCE_CLAIM, side: 0, market: item, marketId: itemId, outAmount: spend, fee, minOutput: 0n, recipient: null,
        evidence: advance ? { marketId, advance: spend } : { marketId },
      },
      on,
      () => (advance ? mockEvidenceAdvance({ itemId: a.itemId! }) : mockEvidenceClaim({ itemId: a.itemId! })) - fee,
      (plan) => plan.evidence?.item.toBase58() ?? '',
      wire,
    )
    const ev = r.plan.evidence!
    return {
      ...this.result({ ms: r.ms, count: 1, signatures: [r.signature] }, relayer, evidenceFootprint(advance ? 'advance' : 'claim', relayer, spend)),
      itemId: ev.itemId.toString(),
      item: ev.item.toBase58(),
      fee,
      received,
    }
  }
}
