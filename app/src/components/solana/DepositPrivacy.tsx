// The privacy side of the Deposit dialog (lib/solana/deposit-privacy.ts). A deposit is public and hides only among
// other deposits, so the dialog offers the standard amounts first, shows how many deposits the amount typed matches
// and how busy the pool was in the last day, and, once the deposit landed, tells the user to wait before acting.
import type { PoolActivityResponse } from '@veiled/sdk/api/types';
import { amountLine, dayLine, isStandardDeposit, type OwnDeposit } from '@/lib/solana/deposit-privacy';
import { formatUsdc, fromMicro } from '@/lib/solana/format';
import { cn } from '@/lib/utils';
import { Notice } from './primitives';

/**
 * The standard amounts as buttons that fill the amount field; the one typed is marked. The group's accessible name
 * does not hold the word "amount": the dialog's field is found by its label "Amount", by people and by the e2e specs.
 */
export function StandardAmounts({ amounts, selected, onPick }: { amounts: readonly bigint[]; selected: bigint | null; onPick: (amount: bigint) => void }) {
  if (amounts.length === 0) return null;
  return (
    <div role="group" aria-label="Standard deposits" data-testid="deposit-standard-amounts" className="flex flex-wrap items-center gap-2">
      <span className="text-xs text-surface-200">Standard amounts</span>
      {amounts.map((a) => {
        const on = selected === a;
        return (
          <button
            key={String(a)}
            type="button"
            aria-pressed={on}
            onClick={() => onPick(a)}
            className={cn(
              'rounded-lg border px-3 py-1 text-sm tabular-nums transition-colors',
              on ? 'border-brand-400/60 bg-brand-400/10 text-white' : 'border-white/10 bg-white/[0.03] text-surface-200 hover:bg-white/[0.06]',
            )}
          >
            {fromMicro(a)}
          </button>
        );
      })}
    </div>
  );
}

/**
 * What the deposit hides among: the deposits of the same amount (30 days) and all deposits (24 hours), with which of
 * them are this wallet's own (`own`: its deposits from its notes, null while the balance is locked).
 */
export function DepositCrowd({ amount, activity, own }: { amount: bigint | null; activity: PoolActivityResponse | null; own: readonly OwnDeposit[] | null }) {
  const lines = [amountLine(amount, activity, own), dayLine(activity, own)].filter((l): l is NonNullable<typeof l> => l !== null);
  const odd = amount !== null && amount > 0n && !isStandardDeposit(amount);
  return (
    <div data-testid="deposit-crowd" className="rounded-xl border border-white/10 bg-surface-950/50 px-3 py-2.5 text-sm">
      <p className="text-surface-200">
        Deposits are public. Yours hides among the others: use an amount others use, and wait before your first private action.
      </p>
      {lines.length > 0 && (
        <dl className="mt-2 space-y-1 text-xs">
          {lines.map((l) => (
            // On a narrow screen the value takes its own line, right-aligned, instead of both halves wrapping.
            <div key={l.label} className="flex flex-wrap items-baseline justify-between gap-x-3">
              <dt className="text-surface-200">{l.label}</dt>
              <dd className="ml-auto text-right font-medium tabular-nums text-white">{l.value}</dd>
            </div>
          ))}
        </dl>
      )}
      {odd && (
        <p data-testid="deposit-odd-amount" className="mt-2 text-xs text-warn">
          {formatUsdc(amount)} is not a standard amount. A deposit that matches no other is easy to follow through the pool.
        </p>
      )}
    </div>
  );
}

/** After a deposit landed: the next private action should not follow it at once. */
export function WaitAdvice() {
  return (
    <Notice tone="info" title="Wait before your first private action">
      A trade seconds after a deposit is easy to match to it by time. The longer you wait, and the more wallets deposit in between, the harder that gets.
    </Notice>
  );
}
