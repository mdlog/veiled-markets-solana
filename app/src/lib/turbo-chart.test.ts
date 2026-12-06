// The owner asked for the Turbo chart on the dashboard without its grid lines. The price labels on the right axis
// stay; only the faint lines drawn across the plot at each label go. Other Turbo charts keep them.
import { describe, expect, it } from 'vitest';
import { drawPriceAxis, easeToward, monotoneAt, monotoneSegments, monotoneTangents, visibleCurve, type ChartPoint } from './turbo-chart';

type Call = { op: string; args: unknown[] };

// A 2D context that records every method call; property writes (fillStyle, font, ...) are kept as plain fields.
function recordingContext() {
  const calls: Call[] = [];
  const fields: Record<string, unknown> = {};
  const ctx = new Proxy(fields, {
    get: (target, prop: string) =>
      prop in target ? target[prop] : (...args: unknown[]) => void calls.push({ op: prop, args }),
    set: (target, prop: string, value) => {
      target[prop] = value;
      return true;
    },
  });
  return { ctx: ctx as unknown as CanvasRenderingContext2D, calls };
}

// Prices 62,240 – 62,480 on a 240 px tall plot that starts 6 px from the left and is 700 px wide.
const layout = {
  yMin: 62_240,
  yMax: 62_480,
  plotLeft: 6,
  plotWidth: 700,
  toY: (price: number) => 252 - (price - 62_240),
};
const EXPECTED_PRICES = Array.from({ length: 13 }, (_, i) => 62_240 + i * 20);

const labelledPrices = (calls: Call[]) =>
  calls.filter((c) => c.op === 'fillText').map((c) => Number(String(c.args[0]).replace(/\D/g, '')));

describe('drawPriceAxis', () => {
  it('labels round prices but draws no line across the plot when grid lines are off', () => {
    const { ctx, calls } = recordingContext();
    drawPriceAxis(ctx, { ...layout, gridLines: false });

    expect(labelledPrices(calls)).toEqual(EXPECTED_PRICES);
    expect(calls.filter((c) => c.op === 'stroke')).toHaveLength(0);
  });

  it('draws one line across the whole plot at each labelled price when grid lines are on', () => {
    const { ctx, calls } = recordingContext();
    drawPriceAxis(ctx, { ...layout, gridLines: true });

    expect(labelledPrices(calls)).toEqual(EXPECTED_PRICES);
    expect(calls.filter((c) => c.op === 'stroke')).toHaveLength(EXPECTED_PRICES.length);
    const starts = calls.filter((c) => c.op === 'moveTo').map((c) => c.args);
    const ends = calls.filter((c) => c.op === 'lineTo').map((c) => c.args);
    expect(starts).toEqual(EXPECTED_PRICES.map((p) => [6, layout.toY(p) + 0.5]));
    expect(ends).toEqual(EXPECTED_PRICES.map((p) => [706, layout.toY(p) + 0.5]));
  });

  it('gives a low price (LINK) as many decimals as its step needs, so no two labels read the same', () => {
    const { ctx, calls } = recordingContext();
    drawPriceAxis(ctx, { yMin: 14.138, yMax: 14.152, plotLeft: 0, plotWidth: 100, toY: (p) => 1000 - p * 10, gridLines: false });
    const labels = calls.filter((c) => c.op === 'fillText').map((c) => String(c.args[0]));
    expect(labels.length).toBeGreaterThan(2);
    expect(new Set(labels).size).toBe(labels.length);
    expect(labels[0]).toMatch(/^\$14\.\d{3}$/);
  });
});

// The line is a monotone cubic curve through the prices (d3's curveMonotoneX): rounded joins, and never a high or a low
// that no price had. The live chart draws it up to a moving time, so its tip slides along the curve between ticks.
const zigzag: ChartPoint[] = [
  { x: 0, y: 100 }, { x: 1000, y: 103 }, { x: 2000, y: 99 }, { x: 3000, y: 99 }, { x: 4000, y: 99 }, { x: 5000, y: 104 }, { x: 6100, y: 105 },
];

describe('the monotone curve', () => {
  it('passes through every price', () => {
    const segs = monotoneSegments(zigzag);
    expect(segs).toHaveLength(zigzag.length - 1);
    segs.forEach((s, i) => expect(s.end).toEqual(zigzag[i + 1]));
  });

  it('never goes above or below the two prices a segment joins', () => {
    monotoneSegments(zigzag).forEach((s, i) => {
      const lo = Math.min(zigzag[i].y, zigzag[i + 1].y);
      const hi = Math.max(zigzag[i].y, zigzag[i + 1].y);
      for (const c of [s.c1, s.c2]) {
        expect(c.y).toBeGreaterThanOrEqual(lo - 1e-9);
        expect(c.y).toBeLessThanOrEqual(hi + 1e-9);
      }
    });
  });

  it('keeps a run of equal prices flat', () => {
    const [, , s2, s3] = monotoneSegments(zigzag);
    for (const s of [s2, s3]) expect([s.c1.y, s.c2.y, s.end.y]).toEqual([99, 99, 99]);
  });

  it('joins segments without a corner: the same slope on both sides of each price', () => {
    const segs = monotoneSegments(zigzag);
    for (let i = 1; i < segs.length; i++) {
      const p = zigzag[i];
      const inSlope = (p.y - segs[i - 1].c2.y) / (p.x - segs[i - 1].c2.x);
      const outSlope = (segs[i].c1.y - p.y) / (segs[i].c1.x - p.x);
      expect(outSlope).toBeCloseTo(inSlope, 12);
    }
  });

  it('reads the same curve at any time between prices, and the prices themselves at theirs', () => {
    const m = monotoneTangents(zigzag);
    for (const p of zigzag) expect(monotoneAt(zigzag, m, p.x)).toBeCloseTo(p.y, 9);
    const mid = monotoneAt(zigzag, m, 500);
    expect(mid).toBeGreaterThan(100);
    expect(mid).toBeLessThan(103);
    expect(monotoneAt(zigzag, m, -50)).toBe(100);
    expect(monotoneAt(zigzag, m, 9999)).toBe(105);
  });
});

describe('visibleCurve: the curve drawn up to a moving time', () => {
  it('is the whole curve once the time reaches the last price', () => {
    const v = visibleCurve(zigzag, 6100);
    expect(v.segs).toEqual(monotoneSegments(zigzag));
    expect(v.head).toEqual(zigzag[zigzag.length - 1]);
  });

  it('stops part-way along a segment, on the curve, and keeps the earlier segments exactly', () => {
    const full = monotoneSegments(zigzag);
    const v = visibleCurve(zigzag, 1250);
    expect(v.start).toEqual(zigzag[0]);
    expect(v.segs.slice(0, 1)).toEqual(full.slice(0, 1));
    expect(v.segs).toHaveLength(2);
    expect(v.head.x).toBeCloseTo(1250, 9);
    expect(v.head.y).toBeCloseTo(monotoneAt(zigzag, monotoneTangents(zigzag), 1250), 9);
    expect(v.segs[1].end).toEqual(v.head);
  });

  it('is a single point before the first price, and ignores a price that does not move forward in time', () => {
    expect(visibleCurve(zigzag, -1)).toEqual({ start: zigzag[0], segs: [], head: zigzag[0] });
    const v = visibleCurve([{ x: 0, y: 1 }, { x: 0, y: 5 }, { x: 10, y: 2 }], 10);
    expect(v.segs).toHaveLength(1);
    expect(v.head).toEqual({ x: 10, y: 2 });
  });
});

describe('easeToward', () => {
  it('moves part of the way each frame, never past the target, and arrives', () => {
    expect(easeToward(0, 10, 0, 300)).toBe(0);
    const a = easeToward(0, 10, 16, 300);
    expect(a).toBeGreaterThan(0);
    expect(a).toBeLessThan(10);
    expect(easeToward(a, 10, 16, 300)).toBeGreaterThan(a);
    expect(easeToward(0, 10, 60_000, 300)).toBe(10);
    expect(easeToward(0, 10, Infinity, 300)).toBe(10);
    expect(easeToward(20, 10, 16, 300)).toBeGreaterThan(10);
  });
});
