// The newest calendar date written in a source's text, and a note when it is long past: a file or page that still holds
// an earlier event's figures or a template may never be updated for the market that names it (7 Dec 2026: the ZIURS
// referendum market named DVK's udelezba_ZIURS.json, which still held the 2022 template, dated 2022-11-08, the day
// after the vote; DVK published the results on another site). The source check (source-check.ts) warns the creator,
// the review is told (market-ai.ts), and so are the votes (evidence-ai.ts): the source may show nothing for the
// market yet, which is no outcome before the times the rules name.

/** A source whose newest date is more than this many days before now gets the note. */
export const STALE_AFTER_DAYS = 180;
const DAY_MS = 86_400_000;

function valid(y: number, m: number, d: number): Date | null {
  if (y < 1990 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCMonth() === m - 1 && t.getUTCDate() === d ? t : null;
}

/**
 * The newest date in `text`, written as an ISO date (2022-11-08, 2022-11-08T13:25:00Z) or day first with dots
 * (8.11.2022, 08. 11. 2022), ignoring dates more than a year after `now` (a schedule's far end). Null when it has none.
 * Slashed dates are left out: 11/08/2022 reads either way.
 */
export function newestDate(text: string, now: Date): Date | null {
  const limit = now.getTime() + 366 * DAY_MS;
  let best: Date | null = null;
  const keep = (t: Date | null) => {
    if (t && t.getTime() <= limit && (!best || t > best)) best = t;
  };
  for (const m of text.matchAll(/(?<![\d-])((?:19|20)\d{2})-(\d{2})-(\d{2})(?!\d)/g)) keep(valid(Number(m[1]), Number(m[2]), Number(m[3])));
  for (const m of text.matchAll(/(?<![\d.])(\d{1,2})\.\s?(\d{1,2})\.\s?((?:19|20)\d{2})(?!\d)/g)) keep(valid(Number(m[3]), Number(m[2]), Number(m[1])));
  return best;
}

/** When the newest date in `text` is more than STALE_AFTER_DAYS before `now`: that date (YYYY-MM-DD) and the days. */
export function staleSource(text: string, now: Date): { newest: string; days: number } | null {
  const newest = newestDate(text, now);
  if (!newest) return null;
  const days = Math.floor((now.getTime() - newest.getTime()) / DAY_MS);
  return days > STALE_AFTER_DAYS ? { newest: newest.toISOString().slice(0, 10), days } : null;
}

/** The note the review and the votes are given after the source text, or '' when the source is not stale. */
export function staleNote(text: string | null, now: Date): string {
  const s = text === null ? null : staleSource(text, now);
  return s
    ? `The newest date written in the source text is ${s.newest}, ${s.days.toLocaleString('en-US')} days before the current time. It may still hold an earlier event's figures or a template, and may never be updated for this market.`
    : '';
}
