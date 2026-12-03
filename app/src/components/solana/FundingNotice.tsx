// The ticket's answer to a short private balance: "Deposit X USDC privately first" when the wallet holds the
// difference (it opens the Deposit dialog prefilled; the trade waits), or both balances in words when it does not.
// Nothing here deposits: the deposit is its own public, wallet-signed step.
import { ArrowDownToLine } from 'lucide-react';
import { openDeposit } from '@/lib/solana/deposit-prompt';
import { formatUsdc } from '@/lib/solana/format';
import { fundingText, type Funding } from '@/lib/solana/funding';
import { cn } from '@/lib/utils';

export function FundingNotice({ funding, what = 'this trade', unit = 'mUSDC', className }: { funding: Funding | null; what?: string; unit?: string; className?: string }) {
  if (!funding || funding.status === 'ok') return null;
  const first = funding.status === 'deposit-first' && funding.deposit !== null;
  return (
    <div
      role="status"
      data-testid="funding-notice"
      data-status={funding.status}
      className={cn('rounded-lg border px-3 py-2 text-xs', first ? 'border-amber-500/25 bg-amber-500/10 text-amber-200' : 'border-rose-500/25 bg-rose-500/10 text-rose-300', className)}
    >
      <p>{fundingText(funding, unit, what)}</p>
      {first && (
        <button
          type="button"
          onClick={() => openDeposit({ amount: funding.deposit, reason: `Your private balance is ${formatUsdc(funding.shortfall)} short for ${what}.` })}
          className="mt-2 inline-flex items-center gap-1.5 rounded-lg bg-amber-400/90 px-3 py-1.5 text-xs font-semibold text-surface-950 transition-colors hover:bg-amber-300"
        >
          <ArrowDownToLine aria-hidden className="h-3.5 w-3.5" />
          Deposit {formatUsdc(funding.deposit ?? 0n)} privately first
        </button>
      )}
    </div>
  );
}
