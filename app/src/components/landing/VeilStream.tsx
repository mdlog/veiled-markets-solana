import { useEffect, useMemo, useRef } from 'react'
import { useReducedMotion } from 'framer-motion'
import type { Market } from '@/lib/store'
import { useThemeStore } from '@/lib/theme'
import { cn } from '@/lib/utils'
import { crossesVeil, scrambled, STREAM_INK, tradeSamples, type StreamInk, type TradeSample } from './veil-stream'

const SANS = '"Instrument Sans", "SF Pro Display", system-ui, sans-serif'
const MONO = '"JetBrains Mono", "SF Mono", ui-monospace, monospace'

/** Card geometry, in CSS pixels. */
const CARD_H = 76
const CHIP_H = 22
const PAD = 14
/** How far down the stage the veil runs. */
const VEIL_AT = 0.46
/** Seconds between two trades, and the speed they fall at (px/s on a 640 px stage). */
const SPAWN_EVERY = 2.5
const FALL_SPEED = 36
/** Seconds the stream runs off screen before it is first shown, so the stage starts full on both sides of the veil. */
const PRE_RUN = 20
const MAX_GRAINS = 4000
/** Seconds a wallet takes to decode into the Veiled pool once it reaches the veil. */
const DECODE_S = 1.2
/** Room on the right for the labels on the veil, in the two-lane layout. */
const GUTTER = 175
/** Seconds the veil takes to draw across the stage when the page opens. */
const REVEAL = 1.6

interface Card {
  /** The card's number in the stream, so its scramble differs from its neighbours'. */
  id: number
  sample: TradeSample
  x: number
  y: number
  w: number
  /** When the wallet reached the veil, in stream seconds; null above it. */
  crossedAt: number | null
}

interface Grain {
  x: number
  y: number
  vx: number
  vy: number
  age: number
  life: number
  size: number
  phase: number
}

interface Layout {
  w: number
  h: number
  veilY: number
  lanes: number[]
  cardW: number
  speed: number
  /** The lens's radius. */
  lensR: number
}

function layoutFor(w: number, h: number): Layout {
  const veilY = Math.round(h * VEIL_AT)
  const speed = FALL_SPEED * Math.min(1.4, Math.max(0.8, h / 640))
  if (w >= 600) {
    const room = w - GUTTER
    const cardW = Math.min(380, room * 0.6)
    return { w, h, veilY, speed, cardW, lensR: 96, lanes: [room * 0.12, room - cardW - 8] }
  }
  const cardW = Math.min(420, w - 32)
  return { w, h, veilY, speed, cardW, lensR: 74, lanes: [(w - cardW) / 2] }
}

/** `text` cut to `max` px with an ellipsis. */
function fit(ctx: CanvasRenderingContext2D, text: string, max: number): string {
  if (ctx.measureText(text).width <= max) return text
  let lo = 0
  let hi = text.length
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (ctx.measureText(text.slice(0, mid) + '…').width <= max) lo = mid
    else hi = mid - 1
  }
  return text.slice(0, lo).trimEnd() + '…'
}

/** '#rrggbb' at `a`. */
function hexAlpha(hex: string, a: number): string {
  const n = parseInt(hex.slice(1), 16)
  return `rgba(${n >> 16}, ${(n >> 8) & 255}, ${n & 255}, ${Math.max(0, Math.min(1, a)).toFixed(3)})`
}

type Ctx = CanvasRenderingContext2D & { letterSpacing?: string }

const POOL_LABEL = 'Veiled pool'

/** The wallet chip's box on a card. */
function chipBox(ctx: Ctx, card: Card) {
  ctx.font = `500 11.5px ${MONO}`
  const w = Math.ceil(Math.max(ctx.measureText(card.sample.wallet).width, ctx.measureText(POOL_LABEL).width)) + 28
  return { x: card.x + PAD, y: card.y + CARD_H - PAD - CHIP_H, w, h: CHIP_H }
}

/** Grains where the wallet's letters are: the chip's text drawn off screen and sampled. */
function grainsFor(ctx: Ctx, card: Card, rnd: () => number): Grain[] {
  const box = chipBox(ctx, card)
  const off = document.createElement('canvas')
  off.width = box.w
  off.height = box.h
  const o = off.getContext('2d')
  if (!o) return []
  o.font = `600 11.5px ${MONO}`
  o.textBaseline = 'middle'
  o.fillStyle = '#000'
  o.fillText(card.sample.wallet, 20, box.h / 2 + 0.5)
  o.beginPath()
  o.arc(10, box.h / 2, 3.5, 0, Math.PI * 2)
  o.fill()
  const data = o.getImageData(0, 0, box.w, box.h).data
  const out: Grain[] = []
  for (let y = 0; y < box.h; y++) {
    for (let x = 0; x < box.w; x++) {
      if (data[(y * box.w + x) * 4 + 3] < 110 || rnd() < 0.35) continue
      out.push({
        x: box.x + x,
        y: box.y + y,
        vx: (rnd() - 0.5) * 46,
        vy: -8 + rnd() * 40,
        age: 0,
        life: 1.6 + rnd() * 1.8,
        size: rnd() < 0.3 ? 2.2 : 1.5,
        phase: rnd() * Math.PI * 2,
      })
    }
  }
  return out
}

/**
 * The veil: a haze of gold over whatever is crossing it, a bright line, and dither that flickers along it. `reveal`
 * (0–1) is how far across it is drawn: it sweeps in from the left when the page opens.
 */
function drawVeil(ctx: Ctx, L: Layout, ink: StreamInk, t: number, reveal: number) {
  const y = L.veilY
  ctx.save()
  ctx.beginPath()
  ctx.rect(0, 0, L.w * reveal, L.h)
  ctx.clip()
  const haze = ctx.createLinearGradient(0, y - 46, 0, y + 46)
  haze.addColorStop(0, hexAlpha(ink.gold, 0))
  haze.addColorStop(0.5, hexAlpha(ink.gold, 0.2))
  haze.addColorStop(1, hexAlpha(ink.gold, 0))
  ctx.fillStyle = haze
  ctx.fillRect(0, y - 46, L.w, 92)

  // A highlight that travels along the veil.
  const sx = ((t * 160) % (L.w + 500)) - 250
  ctx.save()
  ctx.translate(sx, y)
  ctx.scale(1, 0.14)
  const shine = ctx.createRadialGradient(0, 0, 0, 0, 0, 220)
  shine.addColorStop(0, hexAlpha(ink.gold, 0.45))
  shine.addColorStop(1, hexAlpha(ink.gold, 0))
  ctx.fillStyle = shine
  ctx.fillRect(-220, -220, 440, 440)
  ctx.restore()

  // Three rows of dither on and around the line.
  const step = 6
  const n = Math.ceil(L.w / step)
  for (let row = -1; row <= 1; row++) {
    for (let i = 0; i < n; i++) {
      const h = Math.sin(i * 12.9898 + row * 78.233) * 43758.5453
      const r = h - Math.floor(h)
      if (Math.abs(row) === 1 && r < 0.45) continue
      const a = (row === 0 ? 0.55 : 0.3) * Math.abs(Math.sin(t * (0.9 + r * 2.4) + i * 0.7 + row))
      ctx.fillStyle = hexAlpha(ink.gold, a)
      const s = r < 0.25 ? 2.5 : 1.5
      ctx.fillRect(i * step + r * 4, y + row * 9 - s / 2, s, s)
    }
  }

  ctx.shadowColor = hexAlpha(ink.gold, 0.9)
  ctx.shadowBlur = 10
  ctx.fillStyle = hexAlpha(ink.gold, 0.95)
  ctx.fillRect(0, y - 0.75, L.w, 1.5)
  ctx.restore()

  // The leading edge of the sweep.
  if (reveal < 1) {
    const x = L.w * reveal
    const tip = ctx.createRadialGradient(x, y, 0, x, y, 70)
    tip.addColorStop(0, hexAlpha(ink.gold, 0.9))
    tip.addColorStop(1, hexAlpha(ink.gold, 0))
    ctx.fillStyle = tip
    ctx.fillRect(x - 70, y - 70, 140, 140)
  }
}

/** The labels on the veil, on a backing of the page colour so a card passing under them never hides them. */
function drawLabels(ctx: Ctx, L: Layout, ink: StreamInk, reveal: number) {
  if (reveal < 1) return
  ctx.font = `500 10px ${MONO}`
  ctx.letterSpacing = '2px'
  ctx.textBaseline = 'middle'
  ctx.textAlign = 'right'
  const x = L.w - 30
  const label = (text: string, y: number, color: string) => {
    const w = ctx.measureText(text).width + 14
    ctx.fillStyle = hexAlpha(ink.page, 0.82)
    ctx.beginPath()
    ctx.roundRect(x - w + 4, y - 10, w + 3, 20, 10)
    ctx.fill()
    ctx.fillStyle = color
    ctx.fillText(text, x, y + 0.5)
  }
  // One lane fills a narrow stage: only the veil is named there, and the caption under the stage says the rest.
  const wide = L.lanes.length > 1
  if (wide) label('IN YOUR BROWSER ↑', L.veilY - 26, ink.muted)
  label('THE VEIL', L.veilY, ink.gold)
  if (wide) label('ON SOLANA ↓', L.veilY + 26, ink.muted)
  ctx.letterSpacing = '0px'
  ctx.textAlign = 'left'
}

/** The lens's rim, and its label on it. `a` (0–1) fades both in. */
function drawLensRim(ctx: Ctx, L: Layout, ink: StreamInk, x: number, y: number, r: number, a: number) {
  ctx.save()
  ctx.globalAlpha = a
  ctx.shadowColor = hexAlpha(ink.gold, 0.8)
  ctx.shadowBlur = 14
  ctx.strokeStyle = hexAlpha(ink.gold, 0.95)
  ctx.lineWidth = 1.5
  ctx.beginPath()
  ctx.arc(x, y, r, 0, Math.PI * 2)
  ctx.stroke()
  ctx.shadowBlur = 0
  ctx.strokeStyle = hexAlpha(ink.gold, 0.25)
  ctx.lineWidth = 1
  ctx.beginPath()
  ctx.arc(x, y, r + 6, 0, Math.PI * 2)
  ctx.stroke()

  const text = 'AS SOLANA SEES IT'
  ctx.font = `600 10px ${MONO}`
  ctx.letterSpacing = '2px'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  const w = ctx.measureText(text).width + 18
  // On the rim at the bottom; at the top when the lens is low on the stage.
  const ly = y + r < L.h - 14 ? y + r : y - r
  // Kept whole on the stage when the lens is near an edge.
  const lx = Math.min(L.w - w / 2 - 6, Math.max(w / 2 + 6, x))
  ctx.fillStyle = ink.gold
  ctx.beginPath()
  ctx.roundRect(lx - w / 2, ly - 10, w, 20, 10)
  ctx.fill()
  ctx.fillStyle = ink.page
  ctx.fillText(text, lx + 1, ly + 0.5)
  ctx.restore()
}

/** A card as the trader's browser knows it, or with `chain` as Solana records it: the Veiled pool as the trader. */
function drawCard(ctx: Ctx, L: Layout, ink: StreamInk, card: Card, t: number, chain = false) {
  const { x, y, w } = card
  // Fade in under the top edge and out near the bottom.
  const alpha = Math.min(1, Math.max(0, (y + CARD_H) / 90), Math.max(0, (L.h - y - CARD_H) / 120))
  if (alpha <= 0) return
  ctx.globalAlpha = alpha
  const below = chain || card.crossedAt !== null

  ctx.beginPath()
  ctx.roundRect(x, y, w, CARD_H, 14)
  ctx.fillStyle = ink.card
  ctx.fill()
  ctx.strokeStyle = below ? hexAlpha(ink.gold, 0.34) : ink.cardLine
  ctx.lineWidth = 1
  ctx.stroke()

  // The question.
  ctx.font = `600 14.5px ${SANS}`
  ctx.textBaseline = 'alphabetic'
  ctx.fillStyle = ink.question
  ctx.fillText(fit(ctx, card.sample.question, w - PAD * 2), x + PAD, y + PAD + 13)

  // Who: the wallet above the veil; below it, the Veiled pool, the only trader the chain sees.
  const chip = chipBox(ctx, card)
  const p = chain ? 1 : card.crossedAt === null ? 0 : Math.min(1, (t - card.crossedAt) / DECODE_S)
  ctx.beginPath()
  ctx.roundRect(chip.x, chip.y, chip.w, chip.h, 11)
  ctx.fillStyle = p > 0 ? hexAlpha(ink.gold, 0.16 * Math.min(1, p * 2)) : ink.chip
  ctx.fill()
  ctx.font = `500 11.5px ${MONO}`
  ctx.textBaseline = 'middle'
  const mid = chip.y + chip.h / 2 + 0.5
  if (p === 0) {
    ctx.fillStyle = ink.wallet
    ctx.beginPath()
    ctx.arc(chip.x + 10, chip.y + chip.h / 2, 3.5, 0, Math.PI * 2)
    ctx.fill()
    ctx.fillText(card.sample.wallet, chip.x + 20, mid)
  } else {
    // The wallet decodes into the pool: its characters scramble, then settle left to right.
    ctx.globalAlpha = alpha * Math.min(1, p * 3)
    ctx.fillStyle = ink.gold
    ctx.beginPath()
    ctx.moveTo(chip.x + 10, chip.y + 5.5)
    ctx.lineTo(chip.x + 14.5, chip.y + 8.25)
    ctx.lineTo(chip.x + 14.5, chip.y + 13.75)
    ctx.lineTo(chip.x + 10, chip.y + 16.5)
    ctx.lineTo(chip.x + 5.5, chip.y + 13.75)
    ctx.lineTo(chip.x + 5.5, chip.y + 8.25)
    ctx.closePath()
    ctx.fill()
    ctx.globalAlpha = alpha
    ctx.fillText(scrambled(card.sample.wallet, POOL_LABEL, p, Math.floor(t * 16), card.id), chip.x + 21, mid)
  }

  // What: the outcome at its price, and the amount. Public on both sides of the veil.
  ctx.font = `600 12px ${MONO}`
  ctx.fillStyle = ink.tones[card.sample.tone]
  ctx.fillText(`${card.sample.outcome.toUpperCase().slice(0, 12)} ${card.sample.cents}¢`, chip.x + chip.w + 12, mid)
  ctx.fillStyle = ink.muted
  ctx.textAlign = 'right'
  ctx.font = `500 12px ${MONO}`
  ctx.fillText(`${card.sample.amount} USDC`, x + w - PAD, mid)
  ctx.textAlign = 'left'
  ctx.globalAlpha = 1
}

/**
 * The hero's art: trades on the live markets fall through the veil. Above it each one is as the trader's browser
 * knows it, wallet and all; crossing the veil, the wallet dissolves into gold grains and the Veiled pool, the only
 * trader the chain sees, takes its place, while the market, outcome, price and amount carry on as public. A lens, on
 * the pointer or drifting on its own, shows the stage as Solana records it: inside it every trader is the Veiled pool,
 * above the veil too. It stands still for reduced motion (the lens still follows the pointer) and pauses off screen.
 */
export function VeilStream({ markets, className }: { markets: Market[]; className?: string }) {
  const reduce = useReducedMotion() ?? false
  const theme = useThemeStore((s) => s.theme)
  const wrap = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const samples = useMemo(() => tradeSamples(markets), [markets])
  const samplesRef = useRef(samples)
  samplesRef.current = samples
  const inkRef = useRef(STREAM_INK[theme])
  inkRef.current = STREAM_INK[theme]
  const redraw = useRef<() => void>(() => {})
  const restart = useRef<() => void>(() => {})

  useEffect(() => {
    const el = canvas.current
    const box = wrap.current
    const ctx = el?.getContext('2d') as Ctx | null
    if (!el || !box || !ctx) return

    let seed = 99
    const rnd = () => {
      seed = (seed * 16807) % 2147483647
      return seed / 2147483647
    }
    let L = layoutFor(1, 1)
    let cards: Card[] = []
    let grains: Grain[] = []
    let t = 0
    let nextSpawn = 0
    let spawned = 0
    /** Seconds the stream has been on screen, for the veil's sweep; a still frame shows it whole. */
    let shown = reduce ? REVEAL : -0.7
    const pointer = { x: -1e4, y: -1e4 }
    const pointing = () => pointer.x > -1e3
    /** The lens: where it is, and how far it has grown in (it opens once the veil has swept across). */
    const lens = { x: 0, y: 0, placed: false, open: reduce ? 1 : 0 }

    /** Where the lens heads: the pointer; without one, a slow drift above the veil, where there are wallets to hide. */
    const lensTarget = () => {
      if (pointing()) return pointer
      if (reduce) {
        // A still frame: over the wallet of the card nearest the veil from above.
        const above = cards
          .filter((c) => c.crossedAt === null && c.y > 10 && chipBox(ctx, c).y + CHIP_H < L.veilY - 12)
          .sort((a, b) => b.y - a.y)[0]
        if (above) {
          const chip = chipBox(ctx, above)
          return { x: chip.x + chip.w / 2 + 24, y: chip.y + chip.h / 2 - 10 }
        }
      }
      // Clear of the stage's faded left edge on a wide stage; inside it on a narrow one.
      const wide = L.lanes.length > 1
      const left = wide ? L.lanes[0] + L.lensR + 24 : L.lensR + 8
      const right = wide ? L.lanes[L.lanes.length - 1] + L.cardW - 60 : L.w - L.lensR - 8
      const top = L.veilY * 0.25 + 20
      const bottom = L.veilY - 40
      return {
        x: (left + right) / 2 + ((right - left) / 2) * Math.sin(t * 0.19),
        y: (top + bottom) / 2 + ((bottom - top) / 2) * Math.sin(t * 0.31 + 1.2),
      }
    }
    const aimLens = (dt: number) => {
      const to = lensTarget()
      if (!lens.placed || reduce) {
        lens.x = to.x
        lens.y = to.y
        lens.placed = true
        return
      }
      const k = 1 - Math.exp(-dt * (pointing() ? 14 : 2.5))
      lens.x += (to.x - lens.x) * k
      lens.y += (to.y - lens.y) * k
      if (!reduce) lens.open = Math.max(0, Math.min(1, (shown - REVEAL - 0.2) / 0.8))
    }

    const spawn = () => {
      const list = samplesRef.current
      if (!list.length) return
      const x = L.lanes[spawned % L.lanes.length] + (rnd() - 0.5) * 24
      cards.push({ id: spawned, sample: list[spawned % list.length], x, y: -CARD_H - 8, w: L.cardW, crossedAt: null })
      spawned++
    }

    const step = (dt: number, quiet = false) => {
      t += dt
      if (t >= nextSpawn) {
        spawn()
        // Far enough apart that two cards never overlap, at any stage height.
        nextSpawn = t + Math.max(SPAWN_EVERY, (CARD_H + 24) / L.speed) * (0.95 + rnd() * 0.2)
      }
      for (const c of cards) {
        const before = chipBox(ctx, c).y
        c.y += L.speed * dt
        if (c.crossedAt === null && crossesVeil(before, chipBox(ctx, c).y, CHIP_H, L.veilY)) {
          c.crossedAt = t
          // A card that crossed while the stream was filling off screen arrives already changed, without grains.
          if (!quiet && grains.length < MAX_GRAINS) grains.push(...grainsFor(ctx, c, rnd))
          if (quiet) c.crossedAt = t - DECODE_S
        }
      }
      cards = cards.filter((c) => c.y < L.h + 10)
      for (const g of grains) {
        g.age += dt
        g.vx += Math.sin(g.age * 2.6 + g.phase) * 26 * dt
        g.vy += 12 * dt
        // The lens pushes grains out of its way: there is nothing in them to read.
        const dx = g.x - lens.x
        const dy = g.y - lens.y
        const d2 = dx * dx + dy * dy
        const R = L.lensR * lens.open
        if (d2 < R * R && d2 > 1) {
          const d = Math.sqrt(d2)
          const push = ((R - d) / R) * 1100 * dt
          g.vx += (dx / d) * push
          g.vy += (dy / d) * push
        }
        g.vx *= 0.982
        g.vy *= 0.99
        g.x += g.vx * dt
        g.y += g.vy * dt
      }
      grains = grains.filter((g) => g.age < g.life)
    }

    const draw = () => {
      const ink = inkRef.current
      ctx.clearRect(0, 0, L.w, L.h)
      const reveal = Math.max(0, Math.min(1, shown / REVEAL))
      const eased = 1 - Math.pow(1 - reveal, 3)
      const scene = (chain: boolean) => {
        for (const c of cards) drawCard(ctx, L, ink, c, t, chain)
        // The veil over the cards, so a card is seen passing through it.
        drawVeil(ctx, L, ink, t, eased)
        ctx.fillStyle = ink.grain
        for (const g of grains) {
          const left = 1 - g.age / g.life
          ctx.globalAlpha = Math.min(1, left * 1.6) * 0.95
          ctx.fillRect(g.x, g.y, g.size, g.size)
        }
        ctx.globalAlpha = 1
      }
      scene(false)

      // Inside the lens, the same stage as Solana records it: every trade's trader is the Veiled pool.
      if (!lens.placed) aimLens(0)
      const open = 1 - Math.pow(1 - lens.open, 3)
      const r = L.lensR * open
      if (r > 2) {
        ctx.save()
        ctx.beginPath()
        ctx.arc(lens.x, lens.y, r, 0, Math.PI * 2)
        ctx.clip()
        ctx.fillStyle = ink.page
        ctx.fillRect(lens.x - r, lens.y - r, r * 2, r * 2)
        // A ledger's dot grid behind the chain's view.
        ctx.fillStyle = hexAlpha(ink.gold, 0.28)
        const g = 10
        for (let gx = Math.floor((lens.x - r) / g) * g; gx <= lens.x + r; gx += g) {
          for (let gy = Math.floor((lens.y - r) / g) * g; gy <= lens.y + r; gy += g) ctx.fillRect(gx, gy, 1.3, 1.3)
        }
        scene(true)
        ctx.restore()
        drawLensRim(ctx, L, ink, lens.x, lens.y, r, open)
      }
      drawLabels(ctx, L, ink, reveal)
    }

    /** Clears the stage and runs the stream forward off screen, so it starts full. */
    const fill = () => {
      cards = []
      grains = []
      t = 0
      nextSpawn = 0
      spawned = 0
      for (let i = 0; i < PRE_RUN * 30; i++) step(1 / 30, true)
    }

    const resize = () => {
      const r = box.getBoundingClientRect()
      const dpr = Math.min(2, window.devicePixelRatio || 1)
      el.width = Math.max(1, Math.round(r.width * dpr))
      el.height = Math.max(1, Math.round(r.height * dpr))
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      const before = L
      L = layoutFor(r.width, r.height)
      if (before.w !== L.w || before.h !== L.h) fill()
      draw()
    }

    let raf = 0
    let last = 0
    let running = false
    const frame = (now: number) => {
      const dt = Math.min(0.05, last ? (now - last) / 1000 : 0)
      last = now
      shown += dt
      step(dt)
      aimLens(dt)
      draw()
      raf = requestAnimationFrame(frame)
    }
    const play = () => {
      if (running || reduce) return
      running = true
      last = 0
      raf = requestAnimationFrame(frame)
    }
    const pause = () => {
      running = false
      cancelAnimationFrame(raf)
    }

    let visible = true
    const io = new IntersectionObserver(([e]) => {
      visible = e.isIntersecting
      if (visible && !document.hidden) play()
      else pause()
    })
    io.observe(box)
    const onVisibility = () => (document.hidden || !visible ? pause() : play())
    document.addEventListener('visibilitychange', onVisibility)
    const ro = new ResizeObserver(resize)
    ro.observe(box)
    const onMove = (e: PointerEvent) => {
      const r = el.getBoundingClientRect()
      pointer.x = e.clientX - r.left
      pointer.y = e.clientY - r.top
      // A still stage follows the pointer frame by frame: motion that answers the visitor.
      if (reduce) {
        aimLens(0)
        draw()
      }
    }
    const onLeave = () => {
      pointer.x = -1e4
      pointer.y = -1e4
      if (reduce) {
        aimLens(0)
        draw()
      }
    }
    el.addEventListener('pointermove', onMove)
    el.addEventListener('pointerleave', onLeave)

    redraw.current = draw
    restart.current = () => {
      fill()
      if (reduce) aimLens(0)
      draw()
    }
    resize()
    // The canvas draws text: once the page's fonts are in, draw again so the frames use them.
    void document.fonts?.ready.then(() => redraw.current())
    play()

    return () => {
      pause()
      io.disconnect()
      ro.disconnect()
      document.removeEventListener('visibilitychange', onVisibility)
      el.removeEventListener('pointermove', onMove)
      el.removeEventListener('pointerleave', onLeave)
      redraw.current = () => {}
      restart.current = () => {}
    }
  }, [reduce])

  // New trades (the live markets arriving): start the stream again from them, so no example lingers on the stage.
  useEffect(() => {
    restart.current()
  }, [samples])

  // A theme change recolours the next frame; a still frame is drawn again.
  useEffect(() => {
    redraw.current()
  }, [theme])

  return (
    <div ref={wrap} className={cn('relative h-full w-full', className)}>
      <p className="sr-only">
        An animation: trades fall through a gold line, the veil. Above it each trade shows the wallet that placed it;
        below it the wallet has decoded into Veiled pool, while the market, outcome, price and amount stay visible. A
        lens labelled as Solana sees it shows every trade with Veiled pool as its trader.
      </p>
      <canvas ref={canvas} aria-hidden="true" className="absolute inset-0 h-full w-full touch-pan-y" />
    </div>
  )
}
