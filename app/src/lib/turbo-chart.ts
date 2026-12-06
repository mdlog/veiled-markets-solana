// Canvas drawing shared by the Turbo price charts.

export interface PriceAxisLayout {
  /** Lowest and highest price the plot shows. */
  yMin: number
  yMax: number
  /** Left edge and width of the plot in CSS pixels; the labels sit just right of it. */
  plotLeft: number
  plotWidth: number
  /** Canvas y of a price. */
  toY: (price: number) => number
  /** Also draw a faint line across the plot at each labelled price. */
  gridLines: boolean
  /** Label and line colour at an alpha (themeInk(theme).ink); white, the dark theme's, when left out. */
  ink?: (alpha: number) => string
}

// About five labels over the range, on steps of 1, 2 or 5 times a power of ten.
function niceStep(range: number): number {
  const raw = range / 5
  const base = Math.pow(10, Math.floor(Math.log10(raw)))
  const m = raw / base
  return (m >= 5 ? 5 : m >= 2 ? 2 : 1) * base
}

/** Right-axis price labels at round prices, with optional grid lines across the plot. */
export function drawPriceAxis(ctx: CanvasRenderingContext2D, layout: PriceAxisLayout): void {
  const { yMin, yMax, plotLeft, plotWidth, toY, gridLines } = layout
  const ink = layout.ink ?? ((a: number) => `rgba(255, 255, 255, ${a})`)
  const range = yMax - yMin
  const step = niceStep(range)
  // Show decimals when the price range is small (e.g. SOL $82-$83), and as many as the step needs so no two labels
  // read the same (LINK moves by fractions of a cent: steps of $0.002 need 3), at most 4.
  const stepDigits = step > 0 ? Math.max(0, Math.ceil(-Math.log10(step) - 1e-9)) : 0
  const fracDigits = Math.min(4, Math.max(range < 10 ? 2 : range < 100 ? 1 : 0, stepDigits))
  ctx.font = '11px ui-monospace, SFMono-Regular, monospace'
  ctx.fillStyle = ink(0.4)
  ctx.textAlign = 'left'
  for (let p = Math.ceil(yMin / step) * step; p <= yMax; p += step) {
    const y = toY(p)
    if (gridLines) {
      // Subtle on the page.
      ctx.strokeStyle = ink(0.06)
      ctx.lineWidth = 1
      ctx.beginPath()
      ctx.moveTo(plotLeft, y + 0.5)
      ctx.lineTo(plotLeft + plotWidth, y + 0.5)
      ctx.stroke()
    }
    ctx.fillText(
      `$${p.toLocaleString(undefined, { minimumFractionDigits: fracDigits, maximumFractionDigits: fracDigits })}`,
      plotLeft + plotWidth + 6,
      y + 4,
    )
  }
}

// ---------------------------------------------------------------- the smooth line

/** A point of the line in data space: x is a time (ms), y a price. */
export interface ChartPoint {
  x: number
  y: number
}

/** One cubic Bézier piece of the line: from the previous point, through two control points, to `end`. */
export interface CurveSegment {
  c1: ChartPoint
  c2: ChartPoint
  end: ChartPoint
}

/** The points whose time moves forward (a repeated or earlier timestamp is skipped). */
function forward(pts: readonly ChartPoint[]): ChartPoint[] {
  const out: ChartPoint[] = []
  for (const p of pts) if (!out.length || p.x > out[out.length - 1]!.x) out.push(p)
  return out
}

/**
 * The slope at each point of the monotone cubic through the points (Fritsch–Carlson, as d3's curveMonotoneX): between
 * two prices the curve only rises or only falls, so it never shows a high or a low that no price had, and a run of
 * equal prices stays flat. The points must move forward in x.
 */
export function monotoneTangents(pts: readonly ChartPoint[]): number[] {
  const n = pts.length
  if (n < 2) return pts.map(() => 0)
  const d: number[] = []
  for (let i = 0; i < n - 1; i++) d.push((pts[i + 1]!.y - pts[i]!.y) / (pts[i + 1]!.x - pts[i]!.x))
  const m = new Array<number>(n)
  m[0] = d[0]!
  m[n - 1] = d[n - 2]!
  for (let i = 1; i < n - 1; i++) m[i] = d[i - 1]! * d[i]! <= 0 ? 0 : (d[i - 1]! + d[i]!) / 2
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) {
      m[i] = 0
      m[i + 1] = 0
      continue
    }
    const a = m[i]! / d[i]!
    const b = m[i + 1]! / d[i]!
    const s = a * a + b * b
    if (s > 9) {
      const t = 3 / Math.sqrt(s)
      m[i] = t * a * d[i]!
      m[i + 1] = t * b * d[i]!
    }
  }
  return m
}

/** The Bézier pieces of the monotone curve (control points a third of the way along each segment's x). */
export function monotoneSegments(points: readonly ChartPoint[], tangents?: number[]): CurveSegment[] {
  const pts = forward(points)
  const m = tangents && pts.length === points.length ? tangents : monotoneTangents(pts)
  const segs: CurveSegment[] = []
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i]!
    const p1 = pts[i + 1]!
    const dx = (p1.x - p0.x) / 3
    segs.push({ c1: { x: p0.x + dx, y: p0.y + m[i]! * dx }, c2: { x: p1.x - dx, y: p1.y - m[i + 1]! * dx }, end: p1 })
  }
  return segs
}

/** The curve's y at x (clamped to the first and last points), on the same curve monotoneSegments draws. */
export function monotoneAt(pts: readonly ChartPoint[], m: number[], x: number): number {
  const n = pts.length
  if (!n) return NaN
  if (x <= pts[0]!.x) return pts[0]!.y
  if (x >= pts[n - 1]!.x) return pts[n - 1]!.y
  let lo = 0
  let hi = n - 1
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (pts[mid]!.x <= x) lo = mid
    else hi = mid
  }
  const p0 = pts[lo]!
  const p1 = pts[hi]!
  const h = p1.x - p0.x
  const t = (x - p0.x) / h
  const t2 = t * t
  const t3 = t2 * t
  return (2 * t3 - 3 * t2 + 1) * p0.y + (t3 - 2 * t2 + t) * h * m[lo]! + (-2 * t3 + 3 * t2) * p1.y + (t3 - t2) * h * m[hi]!
}

const lerp = (a: ChartPoint, b: ChartPoint, t: number): ChartPoint => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t })

/**
 * The curve drawn up to time `upTo`: the whole pieces before it and the first part of the piece it falls in (cut with
 * de Casteljau, so the earlier pieces never change as `upTo` moves). `head` is the curve's point at `upTo`.
 */
export function visibleCurve(points: readonly ChartPoint[], upTo: number): { start: ChartPoint; segs: CurveSegment[]; head: ChartPoint } {
  const pts = forward(points)
  const start = pts[0]!
  if (pts.length < 2 || upTo <= start.x) return { start, segs: [], head: start }
  const all = monotoneSegments(pts)
  const segs: CurveSegment[] = []
  let from = start
  for (const s of all) {
    if (upTo >= s.end.x) {
      segs.push(s)
      from = s.end
      continue
    }
    // Control points evenly spaced in x make the piece's x linear in its parameter: t is the share of the way in x.
    const t = (upTo - from.x) / (s.end.x - from.x)
    const a = lerp(from, s.c1, t)
    const b = lerp(s.c1, s.c2, t)
    const c = lerp(s.c2, s.end, t)
    const ab = lerp(a, b, t)
    const bc = lerp(b, c, t)
    const head = lerp(ab, bc, t)
    segs.push({ c1: a, c2: ab, end: head })
    return { start, segs, head }
  }
  return { start, segs, head: from }
}

/** Exponential easing: after dtMs the value has closed 1 − e^(−dt/τ) of its gap to the target (frame-rate free). */
export function easeToward(current: number, target: number, dtMs: number, tauMs: number): number {
  if (!Number.isFinite(current) || !Number.isFinite(dtMs) || dtMs >= tauMs * 30) return target
  if (dtMs <= 0) return current
  return target + (current - target) * Math.exp(-dtMs / tauMs)
}
