// "Deposit X USDC privately first": a ticket asks for the Deposit dialog, prefilled, over the page it is on. The
// dialog is one per app (FundsDialogs' DepositPromptHost, mounted in App); closing it leaves the user on the trade.
import { useSyncExternalStore } from 'react';

export interface DepositPrompt {
  open: boolean;
  /** The amount to prefill, micro-USDC. */
  amount: bigint | null;
  /** What the deposit is for, shown in the dialog ("for this trade"). */
  reason: string | null;
}

let state: DepositPrompt = { open: false, amount: null, reason: null };
const listeners = new Set<() => void>();
const set = (next: DepositPrompt) => {
  state = next;
  listeners.forEach((l) => l());
};

export function openDeposit(p: { amount?: bigint | null; reason?: string | null } = {}): void {
  set({ open: true, amount: p.amount ?? null, reason: p.reason ?? null });
}

export function closeDeposit(): void {
  set({ open: false, amount: null, reason: null });
}

export function useDepositPrompt(): DepositPrompt {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => state,
  );
}
