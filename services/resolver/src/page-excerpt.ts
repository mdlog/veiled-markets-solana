// What the evidence judge is shown of a page an item links to. Up to 7 Dec 2026 it was the page's first 8,000
// characters, and two true items were refused for it: the Rhine market's gauge feed lists its readings oldest first, so
// the reading each item reported (the newest) sat past the cut, and the judge could only say "the page is truncated;
// the claim cannot be checked" (unverifiable).
//
// Now a page of up to PAGE_CHARS characters is shown whole. Of a longer one the judge gets its start, its end and the
// stretches that mention the item's own figures (the dates, times and numbers its note states), with every cut marked,
// and is told how much of the page that is. The pieces are stretches of the page as it stands, so a quote taken from
// one of them is found in the page's full text.

/** Characters of a linked page the judge is shown; a shorter page is shown whole. */
export const PAGE_CHARS = 20_000;
/** Of a longer page: the least shown of its start and of its end. */
const EDGE_CHARS = 6_000;
/** Around a figure the note states: this much before it and after it. */
const BEFORE = 300;
const AFTER = 500;
const MAX_FIGURES = 32;
/** A figure this long can place a stretch on its own ("2026-12-04", "1.0801", "45,145"); a shorter one only counts. */
const ANCHOR_CHARS = 4;
const MAX_HITS = 4_000;

export interface PageExcerpt {
  /** The page's text as shown: all of it, or its pieces in page order with each cut marked. */
  text: string;
  /** Characters of the page shown (the cut marks are not counted). */
  shown: number;
  /** Characters of the page's whole text. */
  total: number;
}

const count = (n: number) => n.toLocaleString('en-US');
export const cutMark = (chars: number) => `[… ${count(chars)} characters not shown …]`;

/** The dates, times and numbers a note states (two characters or more), the longest first: what a reader would look for. */
export function noteFigures(note: string): string[] {
  const found = note.match(/\d[\d.,:/-]*\d/g) ?? [];
  return [...new Set(found)].sort((a, b) => b.length - a.length || (a < b ? -1 : 1)).slice(0, MAX_FIGURES);
}

/**
 * `full` as the judge is shown it for an item whose note is `note`. Whole when it has at most `max` characters; else its
 * start and end and, in between, the stretches that mention the most of the note's figures, until `max` is used. What
 * no stretch needs goes to the start and the end.
 */
export function pageExcerpt(full: string, note: string, max = PAGE_CHARS): PageExcerpt {
  const total = full.length;
  if (total <= max) return { text: full, shown: total, total };
  const edge = Math.min(EDGE_CHARS, Math.floor(max / 3));
  const lo = edge;
  const hi = total - edge;

  // Every place between the two edges where the page has one of the note's figures.
  const figures = noteFigures(note);
  const hits: Array<{ at: number; figure: number }> = [];
  for (const [k, f] of figures.entries()) {
    for (let at = full.indexOf(f, lo); at !== -1 && at < hi && hits.length < MAX_HITS; at = full.indexOf(f, at + 1)) hits.push({ at, figure: k });
  }
  hits.sort((a, b) => a.at - b.at);

  // A stretch around each anchoring figure, scored by how many different figures of the note it holds.
  const stretches = hits
    .filter((h) => figures[h.figure]!.length >= ANCHOR_CHARS)
    .map((h) => {
      const from = Math.max(lo, h.at - BEFORE);
      const to = Math.min(hi, h.at + AFTER);
      const held = new Set<number>();
      for (const o of hits) if (o.at >= from && o.at + figures[o.figure]!.length <= to) held.add(o.figure);
      return { from, to, score: held.size, at: h.at };
    })
    .sort((a, b) => b.score - a.score || a.at - b.at);

  let left = max - 2 * edge;
  const kept: Array<{ from: number; to: number }> = [];
  for (const s of stretches) {
    if (left <= 0) break;
    // What this stretch adds beyond the ones already kept.
    let { from, to } = s;
    for (const k of kept) {
      if (from >= k.from && to <= k.to) from = to;
      else if (from < k.to && to > k.to && from >= k.from) from = k.to;
      else if (to > k.from && from < k.from && to <= k.to) to = k.from;
    }
    if (to - from <= 0) continue;
    if (to - from > left) to = from + left;
    kept.push({ from, to });
    left -= to - from;
  }

  // The rest of the allowance widens the start and the end.
  const head = edge + Math.floor(left / 2);
  const tail = edge + (left - Math.floor(left / 2));
  const pieces = [{ from: 0, to: head }, ...kept, { from: total - tail, to: total }].sort((a, b) => a.from - b.from);
  const merged: Array<{ from: number; to: number }> = [];
  for (const p of pieces) {
    const last = merged[merged.length - 1];
    if (last && p.from <= last.to) last.to = Math.max(last.to, p.to);
    else merged.push({ ...p });
  }
  const out: string[] = [];
  let shown = 0;
  let at = 0;
  for (const p of merged) {
    // Never cut inside a surrogate pair: half an emoji is not text.
    const from = p.from > 0 && isLow(full.charCodeAt(p.from)) && isHigh(full.charCodeAt(p.from - 1)) ? p.from + 1 : p.from;
    const to = p.to < total && isHigh(full.charCodeAt(p.to - 1)) && isLow(full.charCodeAt(p.to)) ? p.to - 1 : p.to;
    if (to <= from) continue;
    if (from > at) out.push(cutMark(from - at));
    out.push(full.slice(from, to));
    shown += to - from;
    at = to;
  }
  return { text: out.join('\n'), shown, total };
}

const isHigh = (code: number) => code >= 0xd800 && code <= 0xdbff;
const isLow = (code: number) => code >= 0xdc00 && code <= 0xdfff;

/** The line that introduces a page in the judge's prompt: its address and how much of its text follows. */
export function pageHeading(url: string, e: PageExcerpt, truncated = false): string {
  // A page longer than the 1 MB the resolver reads: what was read ends before the page does, and the judge is told so
  // (a feed that lists its newest reading last would otherwise seem to end at an older one).
  if (truncated) {
    const more = 'the page is longer than the 1 MB the resolver reads, so what follows that is not shown and the end shown here is not the page\'s end';
    if (e.shown >= e.total) return `${url} (the first ${count(e.total)} characters of its text; ${more}):`;
    return `${url} (${count(e.shown)} of the first ${count(e.total)} characters of its text: their start, their end and the parts that mention the item's figures; each cut is marked "[… n characters not shown …]"; ${more}):`;
  }
  if (e.shown >= e.total) return `${url} (all ${count(e.total)} characters of its text):`;
  return `${url} (${count(e.shown)} of the ${count(e.total)} characters of its text: its start, its end and the parts that mention the item's figures; each cut is marked "[… n characters not shown …]"):`;
}
