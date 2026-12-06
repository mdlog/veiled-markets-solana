// How Portfolio names a private position: its market, its side and its launch question. Pure, no reads: Portfolio's
// rows (components/solana/PrivateAccount.tsx) and the Dashboard's Your positions widget (lib/solana/position-lines.ts)
// name a position the same way through these.
import type { VenueStatus } from '@veiled/sdk/api/types';
import { KIND, LP_CLASS } from './config';
import type { PositionView } from './engine';

/** A venue market as Portfolio names it: its question, outcome labels, prices, and whether it is final. */
export interface VenueName {
  id: string;
  name: string;
  labels: string[];
  prices: number[];
  status: VenueStatus | null;
  winner: number | null;
  /** Unix seconds it resolved or was cancelled, when it is final. */
  resolvedAt: number | null;
  /** Its metadata's category (1 Politics … 8 Climate, 0 none): the logo falls back to it. */
  category?: number;
}

/** A venue market's question, or its id while it has none. */
export const venueMarketName = (v: Pick<VenueName, 'name'> | undefined, marketId: string): string => v?.name ?? `Venue market #${marketId}`;

/** "Outcome label" for a venue share note, "LP units" for an LP note. */
export const venueSide = (v: Pick<VenueName, 'labels'> | undefined, outcome: number | undefined): string =>
  !outcome ? 'LP units' : (v?.labels[outcome - 1] ?? `Outcome ${outcome}`);

/** A venue LP note of class 1: the creator's founder LP (MKT_CREATE's units), the only units the creator fee pays. */
export const isFounderLp = (p: Pick<PositionView, 'kind' | 'outcome'>): boolean => p.kind === KIND.LP && p.outcome === LP_CLASS.FOUNDER;

/** An LP position's side: the creator's founder LP, or LP units. */
export const lpSide = (p: Pick<PositionView, 'kind' | 'outcome'>): string => (isFounderLp(p) ? 'Creator LP' : 'LP units');

/** A turbo stake's side: UP (1) or DOWN (2). */
export const turboSide = (outcome: number | undefined): 'UP' | 'DOWN' => (outcome === 2 ? 'DOWN' : 'UP');

/** The side of a launch pledge, by the launch's own labels when known. */
export const launchSide = (labels: readonly string[] | undefined, outcome: number | undefined): string =>
  (outcome === 2 ? labels?.[1] ?? 'No' : labels?.[0] ?? 'Yes');

/** What a launch's metadata says about it (VenueLaunch.metadata): its question and outcome labels. */
interface LaunchText {
  metadata: { question?: string; outcomeLabels?: string[] } | null;
}

/** A launch's two outcome labels: its own when it has two, else its opened market's (undefined: Yes and No). */
export const launchLabels = (l: LaunchText | null | undefined, v: Pick<VenueName, 'labels'> | undefined): readonly string[] | undefined =>
  (l?.metadata?.outcomeLabels?.length === 2 ? l.metadata.outcomeLabels : v?.labels);

/** A launch's question: its own, its opened market's, or its id while neither is known. */
export const launchQuestion = (l: LaunchText | null | undefined, v: Pick<VenueName, 'name'> | undefined, marketId: string): string =>
  l?.metadata?.question || v?.name || `Launch #${marketId}`;
