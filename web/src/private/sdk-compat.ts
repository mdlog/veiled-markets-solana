/**
 * The seam between the web app and the SDK's multi-tree API (workstream A, ARCHITECTURE §12 F-02/F-03):
 * `selectInputs` (ready | split | insufficient), trees built with their id, and re-proving on `UnknownRoot`.
 * `selectInputs` uses the SDK's own function (normalised, plus the web's fee fitting); re-proving is the SDK's
 * `proveAndSubmit`.
 */
import * as sdkWallet from '@veiled/sdk/wallet'
import {
  PlanExpiredError,
  proveAndSubmit,
  UnknownRootError,
  type TransactArgs,
  type TransactPlan,
} from '@veiled/sdk/wallet'
import { IncrementalTree } from '@veiled/sdk/tree'
import { proof256To128, type SpendCircuitInputs } from '@veiled/sdk/spend'
import { DataError } from '@/data/types'
import {
  fitFees,
  selectInputs as localSelectInputs,
  type NoteClassLike,
  type NoteLike,
  type Part,
  type Selection,
  type SplitReason,
} from './selection'

type SdkSelect = (notes: readonly unknown[], cls: NoteClassLike, amount: bigint) => Record<string, unknown> | null
type SdkIsUnknownRoot = (e: unknown) => boolean
const next = sdkWallet as unknown as Partial<{ selectInputs: SdkSelect; isUnknownRootError: SdkIsUnknownRoot }>

/**
 * The SDK's selection (ready | split | insufficient), normalised, with each part made to carry more than its own fee;
 * the local mirror (src/private/selection.ts) when the SDK predates it.
 */
export function selectInputs<N extends NoteLike>(
  notes: readonly N[],
  cls: NoteClassLike,
  amount: bigint,
  opts: { minPart?: bigint } = {},
): Selection<N> {
  const sdk = next.selectInputs
  if (typeof sdk !== 'function' || amount <= 0n) return localSelectInputs(notes, cls, amount, opts)
  const r = sdk(notes, cls, amount)
  const kind = String(r?.status ?? r?.kind ?? r?.type ?? '')
  if (kind === 'ready') return { kind: 'ready', tree: Number(r?.tree), notes: r?.notes as N[] }
  if (kind === 'split') {
    const parts = (r?.parts as Part<N>[]) ?? []
    const reason: SplitReason = r?.reason === 'more-than-two-notes' ? 'more-than-two-notes' : 'several-trees'
    const available = parts.reduce((s, p) => s + p.notes.reduce((t, n) => t + n.amount, 0n), 0n)
    return fitFees({ kind: 'split', reason, parts }, available, opts.minPart ?? 0n)
  }
  return {
    kind: 'insufficient',
    available: BigInt((r?.available as bigint | undefined) ?? 0n),
    shortfall: BigInt((r?.shortfall as bigint | undefined) ?? amount),
  }
}

/** Tree `id` rebuilt from its leaves' commitments, in order. */
export function buildTree(id: number, commitments: readonly bigint[]): IncrementalTree {
  return IncrementalTree.fromLeaves(commitments, { id })
}

/** The program refused the proof's root (UnknownRoot): nothing was spent; rebuild against the current root. */
export function isUnknownRoot(e: unknown): boolean {
  if (e instanceof DataError) {
    if (e.code === 'stale-root') return true
    return /UnknownRoot|unknown_root/.test(`${e.message} ${e.detail ?? ''}`)
  }
  if (typeof next.isUnknownRootError === 'function' && next.isUnknownRootError(e)) return true
  return /UnknownRoot|unknown_root/.test(e instanceof Error ? e.message : String(e))
}

/** Submissions per private action: the first plus up to two after `UnknownRoot` (A's proveAndSubmit default). */
export const MAX_ATTEMPTS = 3

export interface ProveAndRelayOptions<R> {
  /** Proves circuit inputs in the browser (the worker prover). */
  prove: (inputs: SpendCircuitInputs) => Promise<{ proof256: Uint8Array; ms: number }>
  /** Sends the proven action; throws on refusal. */
  submit: (args: TransactArgs, plan: TransactPlan) => Promise<R>
  /** The newest state of tree `id` (from the indexer, or the demo pool). */
  latestTree: (id: number) => Promise<IncrementalTree>
  /** Before each retry: `reproved` is false when the same proof is resent because the root has not moved yet. */
  onRefresh?: (reproved: boolean) => void
  retryDelayMs?: number
  maxAttempts?: number
}

/**
 * Prove → submit with the SDK's `proveAndSubmit` (§12 F-03): on `UnknownRoot` it rebases the same spend (same
 * notes, nullifiers and change) onto the tree's newest root and proves again, at most three submissions. Its two
 * give-up errors become plain messages; nothing was spent in either case.
 */
export async function proveAndRelay<R>(plan: TransactPlan, o: ProveAndRelayOptions<R>): Promise<{ result: R; ms: number; proofs: number }> {
  let ms = 0
  try {
    const r = await proveAndSubmit(plan, {
      prove: async (inputs) => {
        const p = await o.prove(inputs)
        ms += p.ms
        return { proof128: proof256To128(p.proof256) }
      },
      submit: o.submit,
      latestTree: o.latestTree,
      maxAttempts: o.maxAttempts ?? MAX_ATTEMPTS,
      isUnknownRoot,
      ...(o.retryDelayMs !== undefined ? { retryDelayMs: o.retryDelayMs } : {}),
      onRetry: (e) => o.onRefresh?.(e.reproved),
    })
    return { result: r.result, ms, proofs: r.proofs }
  } catch (e) {
    if (e instanceof UnknownRootError) {
      throw new DataError('stale-root', 'The pool kept moving while your proof was built.', 'Nothing was spent. Try again in a moment.')
    }
    if (e instanceof PlanExpiredError) {
      throw new DataError('relayer-refused', 'This order expired before it was accepted.', 'Nothing was spent. Try again.')
    }
    throw e
  }
}
