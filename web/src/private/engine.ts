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
import { MAX_PARTS } from './selection'
import { selectInputs } from './sdk-compat'
import type { Part } from './selection'

export type StepId = 'register' | 'screen' | 'sign' | 'submit' | 'select' | ProverStage | 'relay' | 'confirm' | 'refresh'

export interface StepEvent {
  step: StepId
  /** 0..1 for steps that report progress (download, prove) */
  pct?: number
  detail?: string
  /** When one order goes as several private actions (notes in several trees): which one this is, 0-based. */
  part?: { index: number; count: number }
}
export type OnStep = (e: StepEvent) => void

/** An SDK note plus what the indexer says about the leaf it sits in. */
export interface OwnedNote extends SdkOwnedNote {
  /** The tree its leaf is in (trees roll over; F-02). `index` is the position inside that tree. */
  tree: number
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
  tree: number
  /** The transaction that wrote the leaves, when the source says. */
  signature?: string
}

export interface PrivateSnapshot {
  notes: OwnedNote[]
  balance: bigint
  positions: PositionView[]
  history: HistoryEntry[]
  leafCount: number
  /** Trees that hold this wallet's unspent notes, oldest first. */
  trees: number[]
  /** Trees scanned (every tree the pool has opened). */
  treeCount: number
  syncedAt: number
}

export interface FootprintLine {
  label: string
  value: string
  /** an address or signature: render in the ledger face */
  mono?: boolean
}

export interface ActionResult {
  /** The last transaction; `signatures` lists all of them when the order went as several private actions. */
  signature: string
  signatures?: string[]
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
  const scanKeys = { memoKey: keys.memoKey, pk: keys.pk, origin: keys.origin, sk: keys.sk }
  const trees = new Map<number, TreeLeaf[]>()
  for (const l of leaves) {
    const t = l.tree ?? 0
    const list = trees.get(t) ?? []
    list.push(l)
    trees.set(t, list)
  }

  const notes: OwnedNote[] = []
  for (const [tree, list] of [...trees.entries()].sort((a, b) => a[0] - b[0])) {
    const found = sdkScanNotes(
      scanKeys,
      list.map((l) => ({
        tree,
        index: l.index,
        commitment: BigInt('0x' + l.commitment),
        memo: l.memo ? fromBase64(l.memo) : new Uint8Array(),
        // The indexer's minted_amount: the SDK fills it into minted notes whose memo says 0.
        mintedAmount: l.mintedAmount > 0 ? BigInt(l.mintedAmount) : null,
      })),
      { spent: (nf) => spent.has(hex32(nf)) },
    )
    const leafAt = new Map(list.map((l) => [l.index, l]))
    for (const n of found) {
      const leaf = leafAt.get(n.index)
      notes.push({
        ...n,
        tree,
        nullifier: n.nullifier ?? 0n,
        spent: n.status === 'spent',
        action: leaf?.action ?? 0,
        market: n.kind === KIND.SHARES ? (leaf?.market ?? marketById(n.asset.toString())) : null,
        t: leaf?.t ?? 0,
      })
    }
  }

  // Genuine zero-amount change notes are bookkeeping, not holdings.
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

  // History: one entry per transaction (leaf pair) that touched this wallet's notes, in every tree.
  const byNullifier = new Map(notes.map((n) => [hex32(n.nullifier), n]))
  const mine = new Map(notes.map((n) => [`${n.tree}:${n.index}`, n]))
  const history: HistoryEntry[] = []
  for (const [tree, list] of trees) {
    for (let i = 0; i < list.length; i += 2) {
      const left = list[i]
      if (!left) continue
      const change = mine.get(`${tree}:${left.index}`)
      const minted = mine.get(`${tree}:${left.index + 1}`)
      if (!change && !minted) continue
      const kind = ACTION_KIND[left.action] ?? 'deposit'
      const spentInputs = (left.nullifiers ?? []).map((h) => byNullifier.get(h)).filter((n): n is OwnedNote => !!n)
      const inputTotal = spentInputs.reduce((s, n) => s + n.amount, 0n)
      // Without the pair's nullifiers (older indexer) the spent amount is unknown: show 0 rather than guess.
      const consumed = kind === 'deposit' || spentInputs.length === 0 ? 0n : inputTotal - (change?.amount ?? 0n)
      const shareNote = kind === 'buy' ? minted : spentInputs[0]
      const entry: HistoryEntry = {
        id: `${tree}:${left.index}`,
        t: left.t ?? 0,
        ...(left.signature ? { signature: left.signature } : {}),
        kind,
        usdc:
          kind === 'deposit'
            ? (change?.amount ?? 0n)
            : kind === 'buy' || kind === 'withdraw'
              ? consumed
              : (minted?.amount ?? 0n),
        shares: kind === 'buy' ? (minted?.amount ?? 0n) : kind === 'sell' || kind === 'redeem' ? consumed : 0n,
        leafIndex: left.index,
        tree,
      }
      if (shareNote && shareNote.kind === KIND.SHARES) {
        entry.side = shareNote.sub === 2 ? 'no' : 'yes'
        entry.marketId = shareNote.asset.toString()
        entry.market = shareNote.market
      }
      history.push(entry)
    }
  }
  history.sort((a, b) => b.t - a.t || b.tree - a.tree || b.leafIndex - a.leafIndex)

  return {
    notes,
    balance,
    positions: [...posMap.values()],
    history,
    leafCount: leaves.length,
    trees: [...new Set(live.map((n) => n.tree))].sort((a, b) => a - b),
    treeCount: trees.size,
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
  if (/max_fee|maxFee|above the cap|fee cap/i.test(msg)) {
    throw new DataError('fee-too-high', 'The relayer fee is above the program\'s fee cap.', 'Nothing was spent. Reload and try again.')
  }
  if (/one tree|same tree|different trees/i.test(msg)) {
    throw new DataError('note-fragmented', 'These notes sit in different trees; one private action spends notes of one tree.', msg)
  }
  if (e instanceof InsufficientBalanceError) throw new DataError('insufficient-balance', 'Your private balance is too small for this.')
  throw new DataError('unknown', 'Could not prepare this private action.', msg)
}

/**
 * The parts an order goes as (ARCHITECTURE §12, F-02): one private action when one tree's notes cover it, several in
 * sequence when they don't (one proof and one relayer fee each). Throws the errors the UI explains.
 * @param minPart every part must exceed this (the relayer fee).
 */
export function partsFor(
  notes: readonly OwnedNote[],
  kind: number,
  asset: bigint,
  sub: number,
  amount: bigint,
  minPart = 0n,
): Part<OwnedNote>[] {
  const sel = selectInputs(notes, { kind, asset, sub }, amount, { minPart })
  if (sel.kind === 'ready') return [{ tree: sel.tree, notes: sel.notes, amount }]
  if (sel.kind === 'split') {
    if (sel.parts.length > MAX_PARTS) {
      throw new DataError(
        'note-fragmented',
        `This amount is spread over many small notes and would need ${sel.parts.length} private actions.`,
        'Place a smaller order first; each private action combines up to two notes into one.',
      )
    }
    return sel.parts
  }
  const shares = kind !== KIND.USDC
  if (sel.available >= amount) {
    throw new DataError(
      'note-fragmented',
      'Part of this amount sits in notes too small to pay their own relayer fee.',
      'Place a smaller order, or combine notes with a smaller trade first.',
    )
  }
  throw new DataError(
    'insufficient-balance',
    shares ? 'You hold fewer shares than that.' : 'Your private balance is too small for this.',
  )
}

/** Split a bound (min output) across parts in proportion to their amounts; rounds down, so each part stays safe. */
export function shareOf(total: bigint, part: bigint, whole: bigint): bigint {
  return whole === 0n ? 0n : (total * part) / whole
}

/** One or two notes of a class covering `amount`, from one tree (SDK `wallet.selectNotes` inside that tree). */
export function selectNotes(
  notes: readonly OwnedNote[],
  kind: number,
  asset: bigint,
  sub: number,
  amount: bigint,
  tree?: number,
): OwnedNote[] {
  const pool = tree === undefined ? notes : notes.filter((n) => n.tree === tree)
  if (tree === undefined && new Set(pool.map((n) => n.tree)).size > 1) {
    // Both inputs of one proof must be in one tree: pick within the tree the selection chose.
    const sel = selectInputs(pool, { kind, asset, sub }, amount)
    if (sel.kind === 'ready') return sel.notes
  }
  try {
    const picked = sdkSelectNotes(pool, { kind, asset, sub }, amount)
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
  const count = pool.filter((n) => !n.spent && n.kind === kind && n.asset === asset && n.sub === sub).length
  throw new DataError(
    'note-fragmented',
    `This amount is spread over ${count} notes; one private action can spend two.`,
    'Trade or withdraw a smaller amount first: it combines two notes into one.',
  )
}

/**
 * Run one private action per part, in sequence (ARCHITECTURE §12, F-02 split). Every step event carries which action
 * it belongs to, so the progress panel can say "Private action 1 of 2".
 */
export async function runParts<P, T>(
  parts: readonly P[],
  on: OnStep,
  each: (part: P, index: number, on: OnStep) => Promise<T>,
): Promise<T[]> {
  const out: T[] = []
  for (let index = 0; index < parts.length; index++) {
    const part = parts[index] as P
    const count = parts.length
    const onPart: OnStep = count > 1 ? (e) => on({ ...e, part: { index, count } }) : on
    out.push(await each(part, index, onPart))
  }
  return out
}

/** The footprint line added when an order went as several private actions. */
export function splitLine(n: number): FootprintLine[] {
  return n > 1
    ? [{ label: 'Private actions', value: `${n}, one after another: your notes sit in more than one tree or more than two notes` }]
    : []
}

