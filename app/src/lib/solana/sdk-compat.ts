// The seam between the app and the SDK's multi-tree API (ARCHITECTURE §12 F-02/F-03): trees built with their id,
// and re-proving on UnknownRoot via the SDK's proveAndSubmit.
//
// NEAR-origin: web/src/private/sdk-compat.ts.
import { PlanExpiredError, UnknownRootError, type TransactArgs, type TransactPlan } from '@veiled/sdk/wallet';
// The SDK's proveAndSubmit, which also takes the plans of the evidence actions 16–17. SHIM: from the SDK again at merge.
import { proveAndSubmit } from './evidence-sdk-shim';
import { IncrementalTree } from '@veiled/sdk/tree';
import { proof256To128, type SpendCircuitInputs } from '@veiled/sdk/spend';
import { DataError } from './errors';

/** Tree `id` rebuilt from its leaves' commitments, in order. */
export function buildTree(id: number, commitments: readonly bigint[]): IncrementalTree {
  return IncrementalTree.fromLeaves(commitments, { id });
}

/** The program refused the proof's root (UnknownRoot): nothing was spent; rebuild against the current root. */
export function isUnknownRoot(e: unknown): boolean {
  if (e instanceof DataError) {
    if (e.code === 'stale-root') return true;
    return /UnknownRoot|unknown_root/.test(`${e.message} ${e.detail ?? ''}`);
  }
  return /UnknownRoot|unknown_root/.test(e instanceof Error ? e.message : String(e));
}

export const MAX_ATTEMPTS = 3;

export interface ProveAndRelayOptions<R> {
  prove: (inputs: SpendCircuitInputs) => Promise<{ proof256: Uint8Array; ms: number }>;
  submit: (args: TransactArgs, plan: TransactPlan) => Promise<R>;
  latestTree: (id: number) => Promise<IncrementalTree>;
  onRefresh?: (reproved: boolean) => void;
  retryDelayMs?: number;
  maxAttempts?: number;
}

/** Prove → submit with the SDK's proveAndSubmit (§12 F-03), rebasing on UnknownRoot at most three submissions. */
export async function proveAndRelay<R>(plan: TransactPlan, o: ProveAndRelayOptions<R>): Promise<{ result: R; ms: number; proofs: number }> {
  let ms = 0;
  try {
    const r = await proveAndSubmit(plan, {
      prove: async (inputs) => {
        const p = await o.prove(inputs);
        ms += p.ms;
        return { proof128: proof256To128(p.proof256) };
      },
      submit: o.submit,
      latestTree: o.latestTree,
      maxAttempts: o.maxAttempts ?? MAX_ATTEMPTS,
      isUnknownRoot,
      ...(o.retryDelayMs !== undefined ? { retryDelayMs: o.retryDelayMs } : {}),
      onRetry: (e) => o.onRefresh?.(e.reproved),
    });
    return { result: r.result, ms, proofs: r.proofs };
  } catch (e) {
    if (e instanceof UnknownRootError) {
      throw new DataError('stale-root', 'The pool kept moving while your proof was built.', 'Nothing was spent. Try again in a moment.');
    }
    if (e instanceof PlanExpiredError) {
      throw new DataError('relayer-refused', 'This order expired before it was accepted.', 'Nothing was spent. Try again.');
    }
    throw e;
  }
}
