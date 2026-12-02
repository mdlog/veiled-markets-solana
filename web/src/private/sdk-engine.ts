/**
 * The production engine: notes read from the indexer, proofs built in the browser, transactions sent by the
 * services relayer (ARCHITECTURE section 8). Same planner, prover and scan as the mock engine; only the chain
 * differs. Chosen automatically (VITE_PRIVATE_ENGINE=auto) once /v1/config says the program is deployed and the
 * relayer is on.
 *
 * ARCHITECTURE §12 rules this follows:
 *  - A market that is not registered with Veiled is registered by the relayer (POST /v1/markets/:m/register)
 *    before the first private trade, shown as its own step. The user's wallet never signs it.
 *  - The fee comes from /v1/quote, never below min_fee and never above Config.max_fee (≤ 1 USDC, F-01). The fee
 *    recipient bound into the proof is /v1/config's fee_account (Treasury USDC), read fresh for every action.
 *  - BUY only in listed markets, and at most max_buy_bps of the market's liquidity (F-05). SELL/REDEEM always.
 *  - Notes live in several trees (F-02): one proof spends notes of one tree; an order the notes of one tree cannot
 *    cover goes as several private actions in sequence.
 *  - On UnknownRoot the proof is rebuilt against the current tree and sent again (F-03), shown as "Refreshing proof…".
 */
import { ACTION, CLUSTER, KIND, SIDE, USDC_ASSET } from '@veiled/sdk/constants'
import { planTransact, prepareDeposit, type TransactArgs, type TransactPlan, type TransactRequest } from '@veiled/sdk/wallet'
import type { Transaction } from '@solana/web3.js'
import type { QuoteResponse, RelayRequest as WireRelayRequest } from '@veiled/sdk/api/types'
import { HttpPoolGateway } from '@/data/http'
import { dataSource } from '@/data'
import { assertPrivateBuy, MAX_FEE_CEILING } from '@/data/listing'
import { DataError, type ApiConfig, type Market, type Side } from '@/data/types'
import { encodeBase58 } from '@/lib/base58'
import { formatShares, formatUsdc, shortAddress } from '@/lib/format'
import { toHex } from '@/lib/hex'
import { config as appConfig } from '@/config'
import { sendWalletTransaction } from '@/wallet/store'
import {
  type ActionResult,
  type OnStep,
  type PrivateEngine,
  type PrivateSnapshot,
  partsFor,
  planError,
  runParts,
  scanNotes,
  shareOf,
  splitLine,
  type TradeInput,
} from './engine'
import type { VaultKeys } from './keys'
import { proveSpend, type Prover } from './prover'
import {
  checkDeposit,
  checkWalletFunds,
  confirmSignature,
  depositTransaction,
  latestBlockhash,
  simulateDeposit,
  walletFunds,
} from './deposit-tx'
import { buildTree, proveAndRelay } from './sdk-compat'

const SYSTEM_PROGRAM = '11111111111111111111111111111111'

/** TransactArgs → the relayer's JSON (hex byte fields, decimal u64s, base58 recipient, the proof's tree id). */
export function toRelayArgs(a: TransactArgs): WireRelayRequest['args'] {
  return {
    proof: toHex(a.proof),
    root: toHex(a.root),
    // F-02: the tree the root (and both spent notes) belong to.
    tree_id: a.treeId,
    change_commitment: toHex(a.changeCommitment),
    out_amount: a.outAmount.toString(),
    action: a.action,
    side: a.side,
    min_output: a.minOutput.toString(),
    fee: a.fee.toString(),
    mint_owner_blind: toHex(a.mintOwnerBlind),
    reveal_origin: a.revealOrigin,
    origin_out: toHex(a.originOut),
    valid_until: Number(a.validUntil),
    recipient: a.revealOrigin ? encodeBase58(a.recipient) : SYSTEM_PROGRAM,
    new_memo: toHex(a.newMemo),
    change_memo: toHex(a.changeMemo),
  }
}

/** The fee for one action: the quote, never below min_fee; a quote above Config.max_fee is refused (F-01). */
export function feeFor(quoted: bigint, floor: bigint, cfg: Pick<ApiConfig, 'maxFee'>): bigint {
  const fee = quoted > floor ? quoted : floor
  const cap = BigInt(Math.min(cfg.maxFee || MAX_FEE_CEILING, MAX_FEE_CEILING))
  if (fee > cap) {
    throw new DataError('fee-too-high', `The relayer asked ${formatUsdc(fee)}, above the ${formatUsdc(cap)} fee cap.`, 'Nothing was spent. Try again later.')
  }
  return fee
}

/** valid_until to bind: the relayer's suggestion, within the program's window (I-07: at most now + 3600). */
export function validUntilFor(suggested: number, cfg: Pick<ApiConfig, 'maxValidFor'>, now = Math.floor(Date.now() / 1000)): bigint {
  const max = now + (cfg.maxValidFor ?? 3_600) - 60
  const v = suggested > now + 60 ? suggested : now + 600
  return BigInt(Math.min(v, max))
}

interface ActionSpec {
  action: number
  side: number
  market: Market | null
  /** BUY: USDC incl. fee; SELL/REDEEM: shares; WITHDRAW: USDC incl. fee */
  outAmount: bigint
  minOutput: bigint
  fee: bigint
}

interface Sent {
  signature: string
  ms: number
  relayer: string
  fee: bigint
  outAmount: bigint
}

export class SdkEngine implements PrivateEngine {
  readonly kind = 'sdk' as const
  constructor(
    private readonly prove: Prover = proveSpend,
    private readonly gateway: HttpPoolGateway = new HttpPoolGateway(),
    /** Signs and sends through the user's wallet: deposits only. */
    private readonly sendTx: (tx: Transaction) => Promise<string> = sendWalletTransaction,
    private readonly rpcUrl: string = appConfig.rpcUrl,
  ) {}

  /** The relayer registers the market (and pays); the wallet is not involved. */
  private async ensureRegistered(market: Market, on: OnStep) {
    if (market.registered) return
    on({ step: 'register', detail: 'One time per market. The relayer signs and pays; your wallet does nothing.' })
    await this.gateway.registerMarket(market.address)
  }

  async sync(keys: VaultKeys): Promise<PrivateSnapshot> {
    const [leaves, spent, markets] = await Promise.all([
      this.gateway.allLeaves(),
      this.gateway.spentNullifiers(),
      dataSource.markets().catch(() => [] as Market[]),
    ])
    return scanNotesFor(keys, leaves, spent, markets)
  }

  /**
   * The deposit is the one transaction the wallet signs: the screening attestation's Ed25519 instruction, then
   * deposit(amount, inner, memo) into the active tree. Public by design (wallet and amount).
   */
  async deposit(a: { keys: VaultKeys; wallet: string; amount: bigint }, on: OnStep): Promise<ActionResult> {
    const cfg = await this.gateway.config()
    checkDeposit(cfg, a.amount)
    // The wallet's public USDC and SOL, before anything is built or signed.
    checkWalletFunds(await walletFunds(this.rpcUrl, a.wallet, cfg.usdcMint), a.amount, cfg.cluster)
    on({ step: 'screen' })
    const [attestation, root, recentBlockhash] = await Promise.all([
      this.gateway.screen(a.wallet),
      // F-02: new leaves go into Config.active_tree.
      this.gateway.treeRoot().catch(() => null),
      latestBlockhash(this.rpcUrl),
    ])
    // The SDK makes the note (CSPRNG blinding); only inner and the encrypted memo go on chain.
    const plan = prepareDeposit(a.keys, a.amount)
    const tx = await depositTransaction({
      depositor: a.wallet,
      programId: cfg.programId,
      usdcMint: cfg.usdcMint,
      cluster: cfg.clusterCode ?? CLUSTER[cfg.cluster as keyof typeof CLUSTER] ?? CLUSTER.devnet,
      activeTree: root?.activeTree ?? cfg.activeTree ?? 0,
      amount: a.amount,
      inner: plan.innerBytes,
      memo: plan.memo,
      attestation,
      ...(cfg.screeningSigner ? { screeningSigner: cfg.screeningSigner } : {}),
      recentBlockhash,
    })
    // A failure the program would answer is named here, so the wallet never shows a generic "reverted".
    await simulateDeposit(this.rpcUrl, tx, cfg.cluster)
    on({ step: 'sign', detail: 'Your wallet signs this one transaction. Deposits are public: wallet and amount.' })
    const signature = await this.sendTx(tx)
    on({ step: 'confirm' })
    await confirmSignature(this.rpcUrl, signature)
    return {
      signature,
      signer: a.wallet,
      simulated: false,
      footprint: [
        { label: 'Transaction', value: `Deposit ${formatUsdc(a.amount)} into the Veiled pool` },
        { label: 'Signed by', value: a.wallet, mono: true },
        { label: 'Visible to anyone', value: 'Your wallet and the amount. Deposits are public by design.' },
      ],
    }
  }

  private async quote(keys: VaultKeys, p: ActionSpec, amount: bigint): Promise<QuoteResponse> {
    const actionName = (['', 'buy', 'sell', 'redeem', 'withdraw'] as const)[p.action]
    if (!actionName) throw new DataError('unknown', 'Unknown action.')
    return this.gateway.quote({
      action: actionName,
      amount,
      ...(p.market ? { market: p.market.address } : {}),
      ...(p.side === SIDE.YES || p.side === SIDE.NO ? { side: p.side as 1 | 2 } : {}),
      ...(p.action === ACTION.WITHDRAW ? { recipient: keys.wallet } : {}),
    })
  }

  /** Every private action of one order: checks, then one proof per part (usually one), each re-proved if stale. */
  private async send(keys: VaultKeys, snapshot: PrivateSnapshot, p: ActionSpec, on: OnStep): Promise<Sent[]> {
    const cfg = await this.gateway.config()
    const buy = p.action === ACTION.BUY
    if (buy && p.market) assertPrivateBuy(p.market, cfg, p.outAmount - p.fee)
    // Only a live market can be registered; a resolved one with positions in it was registered when they were bought.
    if (p.market && (buy || p.action === ACTION.SELL)) await this.ensureRegistered(p.market, on)

    on({ step: 'select' })
    const spendsShares = p.action === ACTION.SELL || p.action === ACTION.REDEEM
    const marketId = p.market ? BigInt(p.market.marketId) : null
    const parts = partsFor(
      snapshot.notes,
      spendsShares ? KIND.SHARES : KIND.USDC,
      spendsShares ? (marketId ?? 0n) : USDC_ASSET,
      spendsShares ? p.side : 0,
      p.outAmount,
      // A part pays its own fee out of its own amount (SELL parts pay it out of proceeds instead).
      p.action === ACTION.SELL ? 0n : p.fee,
    )

    return runParts(parts, on, async (part, index, onPart) => {
      if (index > 0) onPart({ step: 'select' })
      const quote = await this.quote(keys, p, part.amount)
      // §12: the fee recipient in the proof is the configured fee account (Treasury USDC), and the quote agrees.
      const feeRecipient = cfg.relayerFeeAccount
      if (!feeRecipient) {
        throw new DataError('relayer-down', 'The relayer has no fee account configured.', 'Nothing was spent. Try again later.')
      }
      if (quote.fee_recipient && quote.fee_recipient !== feeRecipient) {
        throw new DataError('relayer-refused', 'The relayer quoted a different fee account than its config.', 'Nothing was spent. Reload and try again.')
      }
      if (buy && quote.listed === false) {
        throw new DataError('market-unlisted', 'This market is not yet open for private buys.', 'Selling or redeeming shares you hold still works.')
      }
      const fee = feeFor(BigInt(quote.relayer_fee), p.fee, quote.max_fee != null ? { maxFee: Number(quote.max_fee) } : cfg)
      if (buy && quote.buy_cap != null && part.amount - fee > BigInt(quote.buy_cap)) {
        throw new DataError('buy-too-large', `A private buy here can put at most ${formatUsdc(BigInt(quote.buy_cap))} into the market.`, 'Enter a smaller amount.')
      }
      const minOutput =
        parts.length === 1
          ? p.minOutput
          : buy
            ? shareOf(p.minOutput, part.amount - fee, p.outAmount - p.fee)
            : shareOf(p.minOutput, part.amount, p.outAmount)
      const validUntil = validUntilFor(quote.valid_until_suggested, cfg)

      const latestTree = async (id: number) =>
        buildTree(id, (await this.gateway.treeAllLeaves(id)).map((l) => BigInt('0x' + l.commitment)))
      let plan: TransactPlan
      try {
        const req: TransactRequest = {
          keys,
          tree: await latestTree(part.tree),
          notes: part.notes,
          action: p.action,
          side: p.side,
          market: p.market?.address ?? null,
          marketId,
          outAmount: part.amount,
          fee,
          minOutput,
          recipient: p.action === ACTION.WITHDRAW ? keys.wallet : null,
          programId: cfg.programId,
          cluster: cfg.clusterCode ?? CLUSTER[cfg.cluster],
          feeRecipient,
          validUntil,
          maxFee: BigInt(Math.min(cfg.maxFee || MAX_FEE_CEILING, MAX_FEE_CEILING)),
        }
        plan = planTransact(req)
      } catch (e) {
        planError(e)
      }
      let registered = false
      const relay = async (args: TransactArgs, current: TransactPlan): Promise<string> => {
        onPart({ step: 'relay' })
        const wire: WireRelayRequest = {
          nf1: toHex(current.nf1),
          nf2: toHex(current.nf2),
          args: toRelayArgs(args),
          ...(p.market ? { market: p.market.address } : {}),
        }
        try {
          return (await this.gateway.relayWire(wire)).signature
        } catch (e) {
          // Registered concurrently or the list was stale: register, then send the same proof again (once).
          if (!(e instanceof DataError) || e.code !== 'market-not-registered' || !p.market || registered) throw e
          registered = true
          await this.ensureRegistered({ ...p.market, registered: false }, onPart)
          onPart({ step: 'relay' })
          return (await this.gateway.relayWire(wire)).signature
        }
      }
      const { result: signature, ms } = await proveAndRelay(plan, {
        prove: (inputs) => this.prove(inputs, { onProgress: (e) => onPart({ step: e.stage, pct: e.pct }) }),
        submit: relay,
        latestTree,
        onRefresh: (reproved) =>
          onPart({
            step: 'refresh',
            detail: reproved
              ? 'The pool moved on while your proof was built. Nothing was spent.'
              : 'Waiting for the relayer to see the newest pool state. Nothing was spent.',
          }),
      })
      onPart({ step: 'confirm' })
      return { signature, ms, relayer: cfg.relayer ?? 'the Veiled relayer', fee, outAmount: part.amount }
    })
  }

  private result(sent: Sent[], footprint: ActionResult['footprint']): ActionResult {
    const last = sent[sent.length - 1] as Sent
    return {
      signature: last.signature,
      ...(sent.length > 1 ? { signatures: sent.map((s) => s.signature) } : {}),
      signer: last.relayer,
      simulated: false,
      proofMs: sent.reduce((s, x) => s + x.ms, 0),
      footprint: [...footprint, ...splitLine(sent.length)],
    }
  }

  async trade(a: TradeInput, on: OnStep): Promise<ActionResult> {
    const buy = a.action === 'buy'
    const sent = await this.send(
      a.keys,
      a.snapshot,
      {
        action: buy ? ACTION.BUY : ACTION.SELL,
        side: a.side === 'yes' ? SIDE.YES : SIDE.NO,
        market: a.market,
        outAmount: a.amount,
        minOutput: a.minOutput,
        fee: a.fee,
      },
      on,
    )
    const fees = sent.reduce((s, x) => s + x.fee, 0n)
    const relayer = (sent[0] as Sent).relayer
    return this.result(sent, [
      {
        label: 'Transaction',
        value: buy
          ? `Veiled pool bought ${a.side.toUpperCase()} with ${formatUsdc(a.amount - fees)}`
          : `Veiled pool sold ${formatShares(a.amount, a.side)}`,
      },
      { label: 'Market', value: a.market.name },
      { label: 'Signed and paid by', value: `${shortAddress(relayer, 6, 6)} (Veiled relayer)`, mono: true },
      { label: 'Your wallet', value: 'Not in this transaction' },
    ])
  }

  async redeem(
    a: { keys: VaultKeys; wallet: string; market: Market; side: Side; fee: bigint; snapshot: PrivateSnapshot },
    on: OnStep,
  ): Promise<ActionResult> {
    const shares = a.snapshot.positions.find((p) => p.marketId === a.market.marketId && p.side === a.side)?.shares ?? 0n
    const sent = await this.send(
      a.keys,
      a.snapshot,
      { action: ACTION.REDEEM, side: a.side === 'yes' ? SIDE.YES : SIDE.NO, market: a.market, outAmount: shares, minOutput: 0n, fee: a.fee },
      on,
    )
    return this.result(sent, [
      { label: 'Transaction', value: `Veiled pool redeemed ${formatShares(shares, a.side)}` },
      { label: 'Your wallet', value: 'Not in this transaction' },
    ])
  }

  async withdraw(
    a: { keys: VaultKeys; wallet: string; amount: bigint; fee: bigint; snapshot: PrivateSnapshot },
    on: OnStep,
  ): Promise<ActionResult> {
    on({ step: 'screen' })
    await this.gateway.screen(a.wallet)
    const sent = await this.send(
      a.keys,
      a.snapshot,
      { action: ACTION.WITHDRAW, side: 0, market: null, outAmount: a.amount, minOutput: 0n, fee: a.fee },
      on,
    )
    const fees = sent.reduce((s, x) => s + x.fee, 0n)
    return this.result(sent, [
      { label: 'Transaction', value: `Veiled pool paid ${formatUsdc(a.amount - fees)} to your wallet` },
      { label: 'Recipient', value: a.wallet, mono: true },
      { label: 'Not visible', value: 'Which trades the money came from' },
    ])
  }
}

/** Scan with the market list resolving share notes' market ids to addresses. */
function scanNotesFor(keys: VaultKeys, leaves: Parameters<typeof scanNotes>[1], spent: Set<string>, markets: Market[]) {
  return scanNotes(keys, leaves, spent, (id) => markets.find((m) => m.marketId === id)?.address ?? null)
}

