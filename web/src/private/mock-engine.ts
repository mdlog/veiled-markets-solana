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
import { IncrementalTree } from '@veiled/sdk/tree'
import { planTransact, prepareDeposit, withProof, type TransactArgs, type TransactPlan } from '@veiled/sdk/wallet'
import { mockChain, type MockChainState } from '@/data/mock/chain'
import { MOCK_ADDRESSES } from '@/data/mock/fixtures'
import { mockConfig } from '@/data/mock/source'
import { applySwap, direction, quoteSwap } from '@/data/pmamm-math'
import { DataError, type ApiConfig, type Market, type PoolState, type Side } from '@/data/types'
import { encodeBase58 } from '@/lib/base58'
import { formatShares, formatUsdc, shortAddress } from '@/lib/format'
import { toBase64, toHex } from '@/lib/hex'
import {
  type ActionResult,
  type OnStep,
  type PrivateEngine,
  type PrivateSnapshot,
  planError,
  scanNotes,
  selectNotes,
  type TradeInput,
} from './engine'
import type { VaultKeys } from './keys'
import { proveSpend, type Prover } from './prover'

const hex32 = (x: bigint) => x.toString(16).padStart(64, '0')
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms))
const randomSignature = () => encodeBase58(crypto.getRandomValues(new Uint8Array(64)))
const now = () => Math.floor(Date.now() / 1000)

function treeOf(s: Readonly<MockChainState>): IncrementalTree {
  return IncrementalTree.fromLeaves(s.leaves.map((l) => BigInt('0x' + l.commitment)))
}

function insertPair(
  s: MockChainState,
  left: { commitment: bigint; memo: Uint8Array },
  right: { commitment: bigint; memo: Uint8Array; mintedAmount: number },
  meta: { action: number; market: string | null; side: number; nullifiers: string[] },
) {
  const index = s.leaves.length
  const t = now()
  const leaf = (i: number, c: bigint, memo: Uint8Array, minted: number) => ({
    index: i,
    commitment: hex32(c),
    memo: memo.length ? toBase64(memo) : '',
    mintedAmount: minted,
    ...meta,
    slot: s.slot,
    t,
  })
  s.leaves.push(leaf(index, left.commitment, left.memo, 0), leaf(index + 1, right.commitment, right.memo, right.mintedAmount))
  s.roots.push(hex32(treeOf(s).root()))
  if (s.roots.length > 128) s.roots.splice(0, s.roots.length - 128)
}

export class MockEngine implements PrivateEngine {
  readonly kind = 'mock' as const

  constructor(
    private readonly prove: Prover = proveSpend,
    private readonly marketById: (id: string) => string | null = () => null,
  ) {}

  async sync(keys: VaultKeys, _wallet?: string): Promise<PrivateSnapshot> {
    const s = mockChain.get()
    return scanNotes(keys, s.leaves, new Set(s.nullifiers), this.marketById)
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

  async deposit(a: { keys: VaultKeys; wallet: string; amount: bigint }, on: OnStep): Promise<ActionResult> {
    const cfg = this.config()
    if (cfg.depositsPaused) {
      throw new DataError('deposits-paused', 'Deposits are paused by the guardian.', 'Trades and withdrawals still work.')
    }
    const amount = Number(a.amount)
    if (amount <= 0) throw new DataError('unknown', 'Enter an amount above zero.')
    if (amount > cfg.maxDeposit) {
      throw new DataError('cap-exceeded', `One deposit can be at most ${formatUsdc(cfg.maxDeposit)}.`)
    }
    const win = mockChain.get().depositorWindows[a.wallet]
    const used = win && now() - win.start < 86_400 ? win.amount : 0
    if (used + amount > cfg.walletCap24h) {
      throw new DataError(
        'cap-exceeded',
        `This wallet can deposit ${formatUsdc(cfg.walletCap24h - used)} more in the next 24 hours.`,
      )
    }
    if (cfg.tvl + amount > cfg.tvlCap) throw new DataError('cap-exceeded', 'The pool is at its total deposit cap.')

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

  /** Select notes, plan (memos, ext, circuit inputs, args) with the SDK, then prove in the worker. */
  private async planAndProve(
    keys: VaultKeys,
    snapshot: PrivateSnapshot,
    p: {
      action: number
      side: number
      market: Market | null
      outAmount: bigint
      minOutput: bigint
      fee: bigint
      recipient: string | null
    },
    on: OnStep,
  ): Promise<{ plan: TransactPlan; args: TransactArgs; ms: number }> {
    on({ step: 'select' })
    const spendsShares = p.action === ACTION.SELL || p.action === ACTION.REDEEM
    const marketId = p.market ? BigInt(p.market.marketId) : null
    const notes = selectNotes(
      snapshot.notes,
      spendsShares ? KIND.SHARES : KIND.USDC,
      spendsShares ? (marketId ?? 0n) : USDC_ASSET,
      spendsShares ? p.side : 0,
      p.outAmount,
    )
    const cfg = this.config()
    let plan: TransactPlan
    try {
      plan = planTransact({
      keys,
      tree: treeOf(mockChain.get()),
      notes,
      action: p.action,
      side: p.side,
      market: p.market?.address ?? null,
      marketId,
      outAmount: p.outAmount,
      fee: p.fee,
      minOutput: p.minOutput,
      recipient: p.recipient,
      programId: cfg.programId,
      cluster: CLUSTER[cfg.cluster],
      feeRecipient: cfg.relayerFeeAccount,
      validUntil: BigInt(now() + 600),
      })
    } catch (e) {
      planError(e)
    }
    const proof = await this.prove(plan.built.inputs, { onProgress: (e) => on({ step: e.stage, pct: e.pct }) })
    return { plan, args: withProof(plan, proof.proof256), ms: proof.ms }
  }

  /** What the relayer checks before sending (ARCHITECTURE section 8): root known, nullifiers unused, market live. */
  private relay(plan: TransactPlan, args: TransactArgs, market: Market | null, needsLive: boolean): string[] {
    const s = mockChain.get()
    const root = toHex(args.root)
    if (s.roots.length && !s.roots.includes(root)) {
      throw new DataError('stale-root', 'The pool moved on while your proof was built.', 'Try again; nothing was spent.')
    }
    const nfs = [toHex(plan.nf1), toHex(plan.nf2)]
    if (nfs.some((n) => s.nullifiers.includes(n))) {
      throw new DataError('relayer-refused', 'These notes were already spent.', 'Refresh your balance and try again.')
    }
    if (args.validUntil < BigInt(now())) {
      throw new DataError('relayer-refused', 'This order expired before it was sent.', 'Try again.')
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
    const m = a.market
    if (!m.pool) throw new DataError('market-expired', 'This market is not trading.')
    await this.ensureRegistered(m, on)
    const buy = a.action === 'buy'
    const side = a.side === 'yes' ? SIDE.YES : SIDE.NO
    const { plan, args, ms } = await this.planAndProve(
      a.keys,
      a.snapshot,
      {
        action: buy ? ACTION.BUY : ACTION.SELL,
        side,
        market: m,
        outAmount: a.amount,
        minOutput: a.minOutput,
        fee: a.fee,
        recipient: null,
      },
      on,
    )
    on({ step: 'relay' })
    await pause(350)
    const nfs = this.relay(plan, args, m, true)

    // The program swaps through pm-AMM. BUY: out_amount − fee USDC in; SELL: out_amount shares in, fee from proceeds.
    const dir = direction(a.action, a.side)
    const swapIn = buy ? Number(a.amount - a.fee) : Number(a.amount)
    const q = quoteSwap(m.pool, m.endTs, dir, swapIn)
    // min_output bounds the pm-AMM swap output (ARCHITECTURE 5.3): shares for a buy, gross proceeds for a sell.
    const got = buy ? q.out : q.out - Number(a.fee)
    if (q.out < Number(a.minOutput) || got <= 0) {
      throw new DataError(
        'slippage',
        'The price moved past your limit, so the trade did not happen.',
        'Your notes were not spent. Widen the slippage or try a smaller amount.',
      )
    }
    const mint = plan.mint
    if (!mint) throw new Error('BUY and SELL always mint a note')
    const minted = commitment({ kind: mint.kind, asset: mint.asset, sub: mint.sub, amount: BigInt(got), ownerBlind: mint.ownerBlind })
    on({ step: 'confirm' })
    const signature = randomSignature()
    const relayer = this.relayer()
    mockChain.update((s) => {
      s.nullifiers.push(...nfs)
      insertPair(
        s,
        { commitment: plan.change.commitment, memo: args.changeMemo },
        { commitment: minted, memo: args.newMemo, mintedAmount: got },
        { action: buy ? 1 : 2, market: m.address, side, nullifiers: nfs },
      )
      s.pools[m.address] = applySwap(m.pool as PoolState, m.endTs, dir, swapIn)
      const pos = s.poolPositions[m.address] ?? { yes: 0, no: 0 }
      pos[a.side] += buy ? got : -Number(a.amount)
      s.poolPositions[m.address] = pos
      s.trades.unshift({
        market: m.address,
        signature,
        t: now(),
        side: a.side,
        direction: a.action,
        usdc: buy ? swapIn : got,
        shares: buy ? got : Number(a.amount),
        trader: this.config().authority ?? MOCK_ADDRESSES.authority,
        signer: relayer,
        veiled: true,
      })
    })
    await pause(250)
    return {
      signature,
      signer: relayer,
      simulated: true,
      proofMs: ms,
      footprint: [
        {
          label: 'Transaction',
          value: buy
            ? `Veiled pool bought ${formatShares(got, a.side)} for ${formatUsdc(swapIn)}`
            : `Veiled pool sold ${formatShares(Number(a.amount), a.side)} for ${formatUsdc(q.out)}`,
        },
        { label: 'Market', value: m.name },
        { label: 'Signed and paid by', value: `${shortAddress(relayer, 6, 6)} (Veiled relayer)`, mono: true },
        { label: 'Your wallet', value: 'Not in this transaction' },
        { label: 'Outcome tokens held by', value: `Veiled pool (${a.side === 'yes' ? 'YES' : 'NO'} side)` },
      ],
    }
  }

  async redeem(
    a: { keys: VaultKeys; wallet: string; market: Market; side: Side; fee: bigint; snapshot: PrivateSnapshot },
    on: OnStep,
  ): Promise<ActionResult> {
    const m = a.market
    const winner: Side | null = m.winningSide === 1 ? 'yes' : m.winningSide === 2 ? 'no' : null
    if (!m.resolved || !winner) throw new DataError('unknown', 'This market has not been resolved yet.')
    if (winner !== a.side) throw new DataError('unknown', 'Only the winning side can be redeemed; this side settled at 0.')
    const shares = a.snapshot.positions.find((p) => p.marketId === m.marketId && p.side === a.side)?.shares ?? 0n
    if (shares <= a.fee) throw new DataError('insufficient-balance', 'This position is smaller than the relayer fee.')
    const side = a.side === 'yes' ? SIDE.YES : SIDE.NO
    const { plan, args, ms } = await this.planAndProve(
      a.keys,
      a.snapshot,
      { action: ACTION.REDEEM, side, market: m, outAmount: shares, minOutput: 0n, fee: a.fee, recipient: null },
      on,
    )
    on({ step: 'relay' })
    await pause(300)
    const nfs = this.relay(plan, args, m, false)
    const got = shares - a.fee
    const mint = plan.mint
    if (!mint) throw new Error('REDEEM always mints a note')
    const minted = commitment({ kind: mint.kind, asset: mint.asset, sub: mint.sub, amount: got, ownerBlind: mint.ownerBlind })
    on({ step: 'confirm' })
    const signature = randomSignature()
    const relayer = this.relayer()
    mockChain.update((s) => {
      s.nullifiers.push(...nfs)
      insertPair(
        s,
        { commitment: plan.change.commitment, memo: args.changeMemo },
        { commitment: minted, memo: args.newMemo, mintedAmount: Number(got) },
        { action: 3, market: m.address, side, nullifiers: nfs },
      )
    })
    return {
      signature,
      signer: relayer,
      simulated: true,
      proofMs: ms,
      footprint: [
        { label: 'Transaction', value: `Veiled pool redeemed ${formatShares(Number(shares), a.side)} at 1 USDC each` },
        { label: 'Market', value: m.name },
        { label: 'Signed and paid by', value: `${shortAddress(relayer, 6, 6)} (Veiled relayer)`, mono: true },
        { label: 'Your wallet', value: 'Not in this transaction' },
      ],
    }
  }

  async withdraw(
    a: { keys: VaultKeys; wallet: string; amount: bigint; fee: bigint; snapshot: PrivateSnapshot },
    on: OnStep,
  ): Promise<ActionResult> {
    if (a.amount <= a.fee) throw new DataError('unknown', 'Withdraw more than the relayer fee.')
    await this.screen(a.wallet, on)
    // B1: planTransact refuses any recipient whose origin is not the notes' origin.
    const { plan, args, ms } = await this.planAndProve(
      a.keys,
      a.snapshot,
      { action: ACTION.WITHDRAW, side: 0, market: null, outAmount: a.amount, minOutput: 0n, fee: a.fee, recipient: a.wallet },
      on,
    )
    on({ step: 'relay' })
    await pause(300)
    const nfs = this.relay(plan, args, null, false)
    on({ step: 'confirm' })
    const signature = randomSignature()
    const paid = Number(a.amount - a.fee)
    const relayer = this.relayer()
    mockChain.update((s) => {
      s.nullifiers.push(...nfs)
      insertPair(
        s,
        { commitment: plan.change.commitment, memo: args.changeMemo },
        { commitment: 0n, memo: new Uint8Array(), mintedAmount: 0 },
        { action: 4, market: null, side: 0, nullifiers: nfs },
      )
      s.poolEvents.unshift({ kind: 'withdraw', wallet: a.wallet, amount: paid, t: now(), signature })
      s.tvlDelta -= paid
    })
    return {
      signature,
      signer: relayer,
      simulated: true,
      proofMs: ms,
      footprint: [
        { label: 'Transaction', value: `Veiled pool paid ${formatUsdc(paid)} to your wallet` },
        { label: 'Recipient', value: a.wallet, mono: true },
        { label: 'Visible to anyone', value: 'Your wallet and the amount. Withdrawals are public by design.' },
        { label: 'Not visible', value: 'Which trades the money came from' },
      ],
    }
  }
}
