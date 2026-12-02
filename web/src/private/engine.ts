/**
 * The private engine: everything that touches notes. Two implementations share these types and the scan logic:
 * - mock (src/private/mock-engine.ts): real keys, commitments, memos, tree and Groth16 proofs; the relay and the
 *   chain are the in-browser mock chain. Used until the program and relayer are deployed.
 * - sdk (src/private/sdk-engine.ts): the same proofs sent to the services relayer, notes read from the indexer.
 */
import {
  InsufficientBalanceError,
  scanNotes as sdkScanNotes,
  selectNotes as sdkSelectNotes,
  type OwnedNote as SdkOwnedNote,
} from '@veiled/sdk/wallet'
import { KIND } from '@veiled/sdk/constants'
import type { Market, Side, TreeLeaf } from '@/data/types'
import { DataError } from '@/data/types'
import { fromBase64 } from '@/lib/hex'
import type { VaultKeys } from './keys'
import type { ProverStage } from './prover'

export type StepId = 'register' | 'screen' | 'sign' | 'submit' | 'select' | ProverStage | 'relay' | 'confirm'

export interface StepEvent {
  step: StepId
  /** 0..1 for steps that report progress (download, prove) */
  pct?: number
  detail?: string
}
export type OnStep = (e: StepEvent) => void

/** An SDK note plus what the indexer says about the leaf it sits in. */
export interface OwnedNote extends SdkOwnedNote {
  nullifier: bigint
  spent: boolean
  /** leaf action that created it: 0 deposit, 1 BUY, 2 SELL, 3 REDEEM, 4 WITHDRAW */
  action: number
  /** pm-AMM market account, for shares notes */
  market: string | null
  t: number
}

export interface PositionView {
  marketId: string
  market: string | null
  side: Side
  shares: bigint
  notes: OwnedNote[]
}

export type HistoryKind = 'deposit' | 'buy' | 'sell' | 'redeem' | 'withdraw'

export interface HistoryEntry {
  id: string
  t: number
  kind: HistoryKind
  /** USDC moved: deposited, spent on a buy, received from a sell/redeem, withdrawn (micro-USDC) */
  usdc: bigint
  /** shares bought, sold or redeemed */
  shares: bigint
  side?: Side
  marketId?: string
  market?: string | null
  leafIndex: number
}

export interface PrivateSnapshot {
  notes: OwnedNote[]
  balance: bigint
  positions: PositionView[]
  history: HistoryEntry[]
  leafCount: number
  syncedAt: number
}

export interface FootprintLine {
  label: string
  value: string
  /** an address or signature: render in the ledger face */
  mono?: boolean
}

export interface ActionResult {
  signature: string
  signer: string
  /** true when the transaction ran on the mock chain, not a cluster */
  simulated: boolean
  /** what the chain shows anyone about this action */
  footprint: FootprintLine[]
  proofMs?: number
}

export interface TradeInput {
  keys: VaultKeys
  wallet: string
  market: Market
  action: 'buy' | 'sell'
  side: Side
  /** micro-USDC for buys (out_amount, fee included), shares for sells */
  amount: bigint
  minOutput: bigint
  fee: bigint
  snapshot: PrivateSnapshot
}

export interface PrivateEngine {
  readonly kind: 'mock' | 'sdk'
  sync(keys: VaultKeys, wallet: string): Promise<PrivateSnapshot>
  deposit(a: { keys: VaultKeys; wallet: string; amount: bigint }, on: OnStep): Promise<ActionResult>
  trade(a: TradeInput, on: OnStep): Promise<ActionResult>
  redeem(
    a: { keys: VaultKeys; wallet: string; market: Market; side: Side; fee: bigint; snapshot: PrivateSnapshot },
    on: OnStep,
  ): Promise<ActionResult>
  withdraw(
    a: { keys: VaultKeys; wallet: string; amount: bigint; fee: bigint; snapshot: PrivateSnapshot },
    on: OnStep,
  ): Promise<ActionResult>
}

const ACTION_KIND: Record<number, HistoryKind> = { 0: 'deposit', 1: 'buy', 2: 'sell', 3: 'redeem', 4: 'withdraw' }

const hex32 = (x: bigint) => x.toString(16).padStart(64, '0')

/**
 * Find this wallet's notes among the tree's leaves (SDK `wallet.scanNotes`: trial decryption, commitment rebuilt,
 * nullifier checked against the spent set), then derive balance, positions and history for the UI.
 */
export function scanNotes(
  keys: VaultKeys,
  leaves: readonly TreeLeaf[],
  spent: ReadonlySet<string>,
  marketById: (marketId: string) => string | null = () => null,
): PrivateSnapshot {
  const found = sdkScanNotes(
    { memoKey: keys.memoKey, pk: keys.pk, origin: keys.origin, sk: keys.sk },
    leaves.map((l) => ({
      index: l.index,
      commitment: BigInt('0x' + l.commitment),
      memo: l.memo ? fromBase64(l.memo) : new Uint8Array(),
      // The indexer's minted_amount: the SDK fills it into minted notes whose memo says 0.
      mintedAmount: l.mintedAmount > 0 ? BigInt(l.mintedAmount) : null,
    })),
    { spent: (nf) => spent.has(hex32(nf)) },
  )
  const leafAt = new Map(leaves.map((l) => [l.index, l]))
  const notes: OwnedNote[] = found.map((n) => {
    const leaf = leafAt.get(n.index)
    return {
      ...n,
      nullifier: n.nullifier ?? 0n,
      spent: n.status === 'spent',
      action: leaf?.action ?? 0,
      market: n.kind === KIND.SHARES ? (leaf?.market ?? marketById(n.asset.toString())) : null,
      t: leaf?.t ?? 0,
    }
  })

  const live = notes.filter((n) => !n.spent && n.amount > 0n)
  const balance = live.filter((n) => n.kind === KIND.USDC).reduce((s, n) => s + n.amount, 0n)

  const posMap = new Map<string, PositionView>()
  for (const n of live.filter((x) => x.kind === KIND.SHARES)) {
    const key = `${n.asset}:${n.sub}`
    const p = posMap.get(key) ?? {
      marketId: n.asset.toString(),
      market: n.market,
      side: (n.sub === 2 ? 'no' : 'yes') as Side,
      shares: 0n,
      notes: [],
    }
    p.shares += n.amount
    p.notes.push(n)
    posMap.set(key, p)
  }

  // History: one entry per transaction (leaf pair) that touched this wallet's notes.
  const byNullifier = new Map(notes.map((n) => [hex32(n.nullifier), n]))
  const mineByIndex = new Map(notes.map((n) => [n.index, n]))
  const history: HistoryEntry[] = []
  for (let i = 0; i < leaves.length; i += 2) {
    const left = leaves[i]
    if (!left) continue
    const change = mineByIndex.get(left.index)
    const minted = mineByIndex.get(left.index + 1)
    if (!change && !minted) continue
    const kind = ACTION_KIND[left.action] ?? 'deposit'
    const spentInputs = (left.nullifiers ?? []).map((h) => byNullifier.get(h)).filter((n): n is OwnedNote => !!n)
    const inputTotal = spentInputs.reduce((s, n) => s + n.amount, 0n)
    // Without the pair's nullifiers (older indexer) the spent amount is unknown: show 0 rather than guess.
    const consumed =
      kind === 'deposit' || spentInputs.length === 0 ? 0n : inputTotal - (change?.amount ?? 0n)
    const shareNote = kind === 'buy' ? minted : spentInputs[0]
    const entry: HistoryEntry = {
      id: `${left.index}`,
      t: left.t ?? 0,
      kind,
      usdc:
        kind === 'deposit'
          ? (change?.amount ?? 0n)
          : kind === 'buy' || kind === 'withdraw'
            ? consumed
            : (minted?.amount ?? 0n),
      shares: kind === 'buy' ? (minted?.amount ?? 0n) : kind === 'sell' || kind === 'redeem' ? consumed : 0n,
      leafIndex: left.index,
    }
    if (shareNote && shareNote.kind === KIND.SHARES) {
      entry.side = shareNote.sub === 2 ? 'no' : 'yes'
      entry.marketId = shareNote.asset.toString()
      entry.market = shareNote.market
    }
    history.push(entry)
  }
  history.sort((a, b) => b.t - a.t || b.leafIndex - a.leafIndex)

  return {
    notes,
    balance,
    positions: [...posMap.values()],
    history,
    leafCount: leaves.length,
    syncedAt: Math.floor(Date.now() / 1000),
  }
}

/** SDK planner errors (thrown as plain Errors) in words the UI can show. */
export function planError(e: unknown): never {
  const msg = e instanceof Error ? e.message : String(e)
  if (/minimum proceeds/.test(msg)) {
    throw new DataError('unknown', 'This sale would not cover the relayer fee.', 'Nothing was spent. Sell more shares, or allow less slippage.')
  }
  if (/exceed the fee/.test(msg)) throw new DataError('unknown', 'The amount must be larger than the relayer fee.', msg)
  if (/origin mismatch/.test(msg)) {
    throw new DataError('relayer-refused', 'Withdrawals go only to the wallet that deposited.', msg)
  }
  if (e instanceof InsufficientBalanceError) throw new DataError('insufficient-balance', 'Your private balance is too small for this.')
  throw new DataError('unknown', 'Could not prepare this private action.', msg)
}

/** One or two notes of a class covering `amount` (SDK `wallet.selectNotes`), with errors the UI can explain. */
export function selectNotes(
  notes: readonly OwnedNote[],
  kind: number,
  asset: bigint,
  sub: number,
  amount: bigint,
): OwnedNote[] {
  try {
    const picked = sdkSelectNotes(notes, { kind, asset, sub }, amount)
    if (picked) return picked as OwnedNote[]
  } catch (e) {
    if (e instanceof InsufficientBalanceError) {
      throw new DataError(
        'insufficient-balance',
        kind === KIND.USDC ? 'Your private balance is too small for this.' : 'You hold fewer shares than that.',
      )
    }
    throw e
  }
  const count = notes.filter((n) => !n.spent && n.kind === kind && n.asset === asset && n.sub === sub).length
  throw new DataError(
    'note-fragmented',
    `This amount is spread over ${count} notes; one private action can spend two.`,
    'Trade or withdraw a smaller amount first: it combines two notes into one.',
  )
}
