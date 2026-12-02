/** Hand-built SVG charts (no chart library, DESIGN.md section 12). The drawing is aria-hidden; a caption says it. */
import { useMemo } from 'react'
import type { PoolState, PricePoint } from '@/data/types'
import { depthCurve } from '@/data/pmamm-math'
import { formatCents, formatDate, formatUsdc } from '@/lib/format'
import { cn } from '@/lib/cn'

const W = 600
const H = 220

function pathOf(points: [number, number][]): string {
  return points.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(2)},${y.toFixed(2)}`).join('')
}

export function PriceChart({ history, className }: { history: PricePoint[]; className?: string }) {
  const model = useMemo(() => {
    if (history.length < 2) return null
    const t0 = history[0]?.t ?? 0
    const t1 = history[history.length - 1]?.t ?? 1
    const span = Math.max(t1 - t0, 1)
    const pts: [number, number][] = history.map((p) => [((p.t - t0) / span) * W, (1 - p.price) * H])
    const first = history[0]?.price ?? 0
    const last = history[history.length - 1]?.price ?? 0
    const lo = Math.min(...history.map((p) => p.price))
    const hi = Math.max(...history.map((p) => p.price))
    return { pts, first, last, lo, hi, t0, t1 }
  }, [history])

  if (!model) return null
  const line = pathOf(model.pts)
  const area = `${line}L${W},${H}L0,${H}Z`
  const up = model.last >= model.first
  return (
    <figure className={cn('relative', className)}>
      <div className="relative h-[220px] w-full">
        <svg aria-hidden viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="absolute inset-0 h-full w-full overflow-visible">
          <defs>
            <linearGradient id="pc-fill" x1="0" x2="0" y1="0" y2="1">
              <stop offset="0%" stopColor="rgb(var(--day))" stopOpacity="0.18" />
              <stop offset="100%" stopColor="rgb(var(--day))" stopOpacity="0" />
            </linearGradient>
          </defs>
          {[0.25, 0.5, 0.75].map((g) => (
            <line key={g} x1="0" x2={W} y1={g * H} y2={g * H} stroke="rgba(255,255,255,0.06)" strokeDasharray="2 4" vectorEffect="non-scaling-stroke" />
          ))}
          <path d={area} fill="url(#pc-fill)" />
          <path d={line} fill="none" stroke="rgb(var(--day))" strokeWidth="1.75" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
        </svg>
        <div aria-hidden className="pointer-events-none absolute inset-y-0 right-0 flex flex-col justify-between py-0 font-mono text-[10px] text-faint">
          <span>100¢</span>
          <span>50¢</span>
          <span>0¢</span>
        </div>
      </div>
      <figcaption className="mt-2 flex flex-wrap justify-between gap-2 text-caption text-muted">
        <span>
          YES {up ? 'rose' : 'fell'} from {formatCents(model.first)} to {formatCents(model.last)} (range {formatCents(model.lo)} to {formatCents(model.hi)}).
        </span>
        <span className="font-mono">
          {formatDate(model.t0)} to {formatDate(model.t1)}
        </span>
      </figcaption>
    </figure>
  )
}

/** Price after buying each size, from the pm-AMM invariant: how far a trade moves this market. */
export function DepthChart({ pool, endTs, className }: { pool: PoolState; endTs: number; className?: string }) {
  const model = useMemo(() => {
    const sizes = [0, 50, 100, 250, 500, 1000, 2500, 5000, 10000].map((u) => u * 1_000_000)
    try {
      const pts = depthCurve(pool, endTs, sizes.map((s) => Math.max(s, 1)))
      return { pts, max: sizes[sizes.length - 1] ?? 1 }
    } catch {
      return null
    }
  }, [pool, endTs])
  if (!model) return null
  const x = (size: number) => (size / model.max) * (W / 2)
  const yes: [number, number][] = model.pts.map((p) => [W / 2 + x(p.size), (1 - p.yesAfter) * H])
  const no: [number, number][] = model.pts.map((p) => [W / 2 - x(p.size), (1 - p.noAfter) * H])
  const at = (size: number) => model.pts.find((p) => p.size >= size)
  const k1 = at(1000 * 1_000_000)
  const start = model.pts[0]?.yesAfter ?? 0.5
  return (
    <figure className={cn(className)}>
      <div className="relative h-[180px] w-full">
        <svg aria-hidden viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="absolute inset-0 h-full w-full">
          <line x1={W / 2} x2={W / 2} y1="0" y2={H} stroke="rgba(255,255,255,0.1)" vectorEffect="non-scaling-stroke" />
          <line x1="0" x2={W} y1={(1 - start) * H} y2={(1 - start) * H} stroke="rgba(255,255,255,0.08)" strokeDasharray="2 4" vectorEffect="non-scaling-stroke" />
          <path d={pathOf(yes)} fill="none" stroke="rgb(var(--yes))" strokeWidth="1.75" vectorEffect="non-scaling-stroke" />
          <path d={pathOf(no)} fill="none" stroke="rgb(var(--no))" strokeWidth="1.75" vectorEffect="non-scaling-stroke" />
        </svg>
        <div aria-hidden className="absolute inset-x-0 bottom-0 flex justify-between font-mono text-[10px] text-faint">
          <span>buy NO 10k</span>
          <span>0</span>
          <span>buy YES 10k</span>
        </div>
      </div>
      <figcaption className="mt-2 text-caption text-muted">
        YES is {formatCents(start)} now.
        {k1 && <> Buying {formatUsdc(1000 * 1_000_000)} of YES would move it to {formatCents(k1.yesAfter)}; the same in NO would move YES to {formatCents(k1.noAfter)}.</>}
      </figcaption>
    </figure>
  )
}

export function Sparkline({ points, className }: { points: number[]; className?: string }) {
  if (points.length < 2) return null
  const lo = Math.min(...points)
  const hi = Math.max(...points)
  const span = Math.max(hi - lo, 0.02)
  const pts: [number, number][] = points.map((p, i) => [(i / (points.length - 1)) * 100, 28 - ((p - lo) / span) * 26 - 1])
  const up = (points[points.length - 1] ?? 0) >= (points[0] ?? 0)
  return (
    <svg aria-hidden viewBox="0 0 100 30" preserveAspectRatio="none" className={cn('h-8 w-full', className)}>
      <path d={pathOf(pts)} fill="none" stroke={up ? 'rgb(var(--yes))' : 'rgb(var(--no))'} strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
    </svg>
  )
}
