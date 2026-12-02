/**
 * The production engine: notes read from the indexer, proofs built in the browser, transactions sent by the
 * services relayer (ARCHITECTURE section 8). Same planner, prover and scan as the mock engine; only the chain
 * differs. Chosen automatically (VITE_PRIVATE_ENGINE=auto) once /v1/config says the program is deployed and the
 * relayer is on.
 *
 * ARCHITECTURE §12 decisions this follows:
 *  1. A market that is not registered with Veiled is registered by the relayer (POST /v1/markets/:m/register)
 *     before the first private trade, shown as its own progress step. The user's wallet never signs it.
 *  2. The fee comes from /v1/quote (it covers the two nullifier accounts' rent and the transaction fees).
 *  3. The fee recipient bound into the proof is /v1/config's relayer.fee_account, read fresh for every action.
 */
import { ACTION, CLUSTER, KIND, SIDE, USDC_ASSET } from '@veiled/sdk/constants'
import { IncrementalTree } from '@veiled/sdk/tree'
import { planTransact, withProof, type TransactArgs } from '@veiled/sdk/wallet'
import type { RelayRequest as WireRelayRequest } from '@veiled/sdk/api/types'
import { HttpPoolGateway } from '@/data/http'
import { dataSource } from '@/data'
import { DataError, type Market, type Side } from '@/data/types'
import { encodeBase58 } from '@/lib/base58'
import { formatShares, formatUsdc, shortAddress } from '@/lib/format'
import { toHex } from '@/lib/hex'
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

const SYSTEM_PROGRAM = '11111111111111111111111111111111'

/** TransactArgs → the relayer's JSON (hex byte fields, decimal u64s, base58 recipient). */
export function toRelayArgs(a: TransactArgs): WireRelayRequest['args'] {
  return {
    proof: toHex(a.proof),
    root: toHex(a.root),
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

export class SdkEngine implements PrivateEngine {
  readonly kind = 'sdk' as const
  constructor(
    private readonly prove: Prover = proveSpend,
    private readonly gateway: HttpPoolGateway = new HttpPoolGateway(),
  ) {}

  /** §12 decision 1: the relayer registers the market (and pays); the wallet is not involved. */
  private async ensureRegistered(market: Market, on: OnStep) {
    if (market.registered) return
    on({ step: 'register', detail: 'One time per market. The relayer signs and pays; your wallet does nothing.' })
    await this.gateway.registerMarket(market.address)
  }

  async sync(keys: VaultKeys): Promise<PrivateSnapshot> {
    const [leaves, spent, markets] = await Promise.all([
      this.gateway.allLeaves(0),
      this.gateway.spentNullifiers(),
      dataSource.markets().catch(() => [] as Market[]),
    ])
    return scanNotes(keys, leaves, spent, (id) => markets.find((m) => m.marketId === id)?.address ?? null)
  }

  async deposit(): Promise<ActionResult> {
    // Deposits are signed by the user's wallet against the Veiled program (workstream B's instruction builder).
    throw new DataError(
      'unknown',
      'Deposits are not open on this cluster yet.',
      'The Veiled program is not deployed here. Use the demo mode to try the full flow.',
    )
  }

  private async send(
    keys: VaultKeys,
    snapshot: PrivateSnapshot,
    p: { action: number; side: number; market: Market | null; outAmount: bigint; minOutput: bigint; fee: bigint },
    on: OnStep,
  ) {
    // Only a live market can be registered; a resolved one with positions in it was registered when they were bought.
    if (p.market && (p.action === ACTION.BUY || p.action === ACTION.SELL)) await this.ensureRegistered(p.market, on)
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
    const actionName = (['', 'buy', 'sell', 'redeem', 'withdraw'] as const)[p.action]
    if (!actionName) throw new DataError('unknown', 'Unknown action.')
    const [leaves, cfg, quote] = await Promise.all([
      this.gateway.allLeaves(0),
      this.gateway.config(),
      this.gateway.quote({
        action: actionName,
        amount: p.outAmount,
        ...(p.market ? { market: p.market.address } : {}),
        ...(p.side === SIDE.YES || p.side === SIDE.NO ? { side: p.side as 1 | 2 } : {}),
        ...(p.action === ACTION.WITHDRAW ? { recipient: keys.wallet } : {}),
      }),
    ])
    // §12 decision 3: the fee recipient in the proof is the relayer's configured fee account, and the quote agrees.
    const feeRecipient = cfg.relayerFeeAccount
    if (!feeRecipient) {
      throw new DataError('relayer-down', 'The relayer has no fee account configured.', 'Nothing was spent. Try again later.')
    }
    if (quote.fee_recipient && quote.fee_recipient !== feeRecipient) {
      throw new DataError('relayer-refused', 'The relayer quoted a different fee account than its config.', 'Nothing was spent. Reload and try again.')
    }
    const quotedFee = BigInt(quote.relayer_fee)
    const fee = quotedFee > p.fee ? quotedFee : p.fee
    const now = Math.floor(Date.now() / 1000)
    const validUntil = quote.valid_until_suggested > now + 60 ? quote.valid_until_suggested : now + 600
    let plan: ReturnType<typeof planTransact>
    try {
      plan = planTransact({
        keys,
        tree: IncrementalTree.fromLeaves(leaves.map((l) => BigInt('0x' + l.commitment))),
        notes,
        action: p.action,
        side: p.side,
        market: p.market?.address ?? null,
        marketId,
        outAmount: p.outAmount,
        fee,
        minOutput: p.minOutput,
        recipient: p.action === ACTION.WITHDRAW ? keys.wallet : null,
        programId: cfg.programId,
        cluster: cfg.clusterCode ?? CLUSTER[cfg.cluster],
        feeRecipient,
        validUntil: BigInt(validUntil),
      })
    } catch (e) {
      planError(e)
    }
    const proof = await this.prove(plan.built.inputs, { onProgress: (e) => on({ step: e.stage, pct: e.pct }) })
    on({ step: 'relay' })
    const req: WireRelayRequest = {
      nf1: toHex(plan.nf1),
      nf2: toHex(plan.nf2),
      args: toRelayArgs(withProof(plan, proof.proof256)),
      ...(p.market ? { market: p.market.address } : {}),
    }
    let signature: string
    try {
      signature = (await this.gateway.relayWire(req)).signature
    } catch (e) {
      // Registered concurrently or the list was stale: register, then send the same proof again (it does not change).
      if (!(e instanceof DataError) || e.code !== 'market-not-registered' || !p.market) throw e
      await this.ensureRegistered({ ...p.market, registered: false }, on)
      on({ step: 'relay' })
      signature = (await this.gateway.relayWire(req)).signature
    }
    on({ step: 'confirm' })
    return { signature, ms: proof.ms, relayer: cfg.relayer ?? 'the Veiled relayer', fee }
  }

  async trade(a: TradeInput, on: OnStep): Promise<ActionResult> {
    const buy = a.action === 'buy'
    const r = await this.send(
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
    return {
      signature: r.signature,
      signer: r.relayer,
      simulated: false,
      proofMs: r.ms,
      footprint: [
        {
          label: 'Transaction',
          value: buy
            ? `Veiled pool bought ${a.side.toUpperCase()} with ${formatUsdc(a.amount - r.fee)}`
            : `Veiled pool sold ${formatShares(a.amount, a.side)}`,
        },
        { label: 'Market', value: a.market.name },
        { label: 'Signed and paid by', value: `${shortAddress(r.relayer, 6, 6)} (Veiled relayer)`, mono: true },
        { label: 'Your wallet', value: 'Not in this transaction' },
      ],
    }
  }

  async redeem(
    a: { keys: VaultKeys; wallet: string; market: Market; side: Side; fee: bigint; snapshot: PrivateSnapshot },
    on: OnStep,
  ): Promise<ActionResult> {
    const shares = a.snapshot.positions.find((p) => p.marketId === a.market.marketId && p.side === a.side)?.shares ?? 0n
    const r = await this.send(
      a.keys,
      a.snapshot,
      { action: ACTION.REDEEM, side: a.side === 'yes' ? SIDE.YES : SIDE.NO, market: a.market, outAmount: shares, minOutput: 0n, fee: a.fee },
      on,
    )
    return {
      signature: r.signature,
      signer: r.relayer,
      simulated: false,
      proofMs: r.ms,
      footprint: [
        { label: 'Transaction', value: `Veiled pool redeemed ${formatShares(shares, a.side)}` },
        { label: 'Your wallet', value: 'Not in this transaction' },
      ],
    }
  }

  async withdraw(
    a: { keys: VaultKeys; wallet: string; amount: bigint; fee: bigint; snapshot: PrivateSnapshot },
    on: OnStep,
  ): Promise<ActionResult> {
    on({ step: 'screen' })
    await this.gateway.screen(a.wallet)
    const r = await this.send(
      a.keys,
      a.snapshot,
      { action: ACTION.WITHDRAW, side: 0, market: null, outAmount: a.amount, minOutput: 0n, fee: a.fee },
      on,
    )
    return {
      signature: r.signature,
      signer: r.relayer,
      simulated: false,
      proofMs: r.ms,
      footprint: [
        { label: 'Transaction', value: `Veiled pool paid ${formatUsdc(a.amount - r.fee)} to your wallet` },
        { label: 'Recipient', value: a.wallet, mono: true },
        { label: 'Not visible', value: 'Which trades the money came from' },
      ],
    }
  }
}
