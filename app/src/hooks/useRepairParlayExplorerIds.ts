// Fills in the explorer ids of saved parlay records whose ticket was claimed in another browser.
//
// NEAR-origin: the NEAR app's hook (it asked the Aleo wallet for a transaction status). Parlays are a venue feature
// this Solana deployment does not serve (FEATURES.parlays is false), so there is nothing to repair: the hook keeps its
// signature and does nothing. It is replaced when the venue's parlay release lands.
import type { ParlayRecord } from '@/lib/parlay-store';

export function useRepairParlayExplorerIds(_params: {
  parlays: ParlayRecord[];
  patchParlay: (id: string, patch: Partial<ParlayRecord>) => void;
  walletAddress?: string;
}): void {
  // No parlay tickets exist on this deployment.
}
