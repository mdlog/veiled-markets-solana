// The Turbo panel's rolling digits (the countdown and the current price). Each column keeps the outgoing and the
// incoming glyph on screen while they slide, so as text it read every digit twice ("$56.67" came out as
// "5 5 6 6 . 6 6 7 8"). The glyphs are drawn from CSS instead (`content: attr(data-glyph)`, which is not text) and
// hidden from screen readers, and one visually hidden copy of the value is the only text: innerText and screen
// readers get the number once, and the look is unchanged.
import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { cn } from '@/lib/utils'

/** One glyph, painted by CSS from data-glyph, so it is not part of the page's text (screen readers would still read it). */
function Glyph({ char, className, style }: { char: string; className?: string; style?: CSSProperties }) {
  return <span aria-hidden="true" data-glyph={char} className={cn('before:content-[attr(data-glyph)]', className)} style={style} />
}

// ── Flip digit animation — new digit slides in from bottom ──
function FlipDigit({ value, className }: { value: string; className?: string }) {
  const prevRef = useRef(value)
  const [digits, setDigits] = useState<{ current: string; previous: string; key: number }>({
    current: value,
    previous: value,
    key: 0,
  })

  useEffect(() => {
    if (value !== prevRef.current) {
      setDigits(d => ({ current: value, previous: prevRef.current, key: d.key + 1 }))
      prevRef.current = value
    }
  }, [value])

  return (
    <span
      aria-hidden="true"
      className={cn('relative inline-block overflow-hidden text-center', className)}
      style={{ width: '0.65em', height: '1.2em', lineHeight: '1.2em' }}
    >
      {/* Outgoing digit — slides up and fades out */}
      <Glyph
        key={`out-${digits.key}`}
        char={digits.previous}
        className="absolute inset-x-0"
        style={{
          animation: digits.key > 0 ? 'flipOut 250ms ease-in forwards' : undefined,
        }}
      />
      {/* Incoming digit — slides up from below */}
      <Glyph
        key={`in-${digits.key}`}
        char={digits.current}
        className="absolute inset-x-0"
        style={{
          animation: digits.key > 0 ? 'flipIn 250ms ease-out forwards' : undefined,
        }}
      />
      <style>{`
        @keyframes flipOut {
          0% { transform: translateY(0); opacity: 1; }
          100% { transform: translateY(100%); opacity: 0; }
        }
        @keyframes flipIn {
          0% { transform: translateY(-100%); opacity: 0; }
          100% { transform: translateY(0); opacity: 1; }
        }
      `}</style>
    </span>
  )
}

// ── Price flip — direction-aware: up = slide up, down = slide down ──
function PriceFlipDigit({ value, direction }: { value: string; direction: 'up' | 'down' | 'none' }) {
  const prevRef = useRef(value)
  const [digits, setDigits] = useState<{ current: string; previous: string; key: number; dir: 'up' | 'down' | 'none' }>({
    current: value, previous: value, key: 0, dir: 'none',
  })

  useEffect(() => {
    if (value !== prevRef.current) {
      setDigits(d => ({ current: value, previous: prevRef.current, key: d.key + 1, dir: direction }))
      prevRef.current = value
    }
  }, [value, direction])

  const outAnim = digits.dir === 'up' ? 'priceFlipOutUp' : digits.dir === 'down' ? 'priceFlipOutDown' : undefined
  const inAnim = digits.dir === 'up' ? 'priceFlipInUp' : digits.dir === 'down' ? 'priceFlipInDown' : undefined

  return (
    <span aria-hidden="true" className="relative inline-block overflow-hidden text-center" style={{ width: '0.6em', height: '1.2em', lineHeight: '1.2em' }}>
      <Glyph key={`o-${digits.key}`} char={digits.previous} className="absolute inset-x-0"
        style={{ animation: outAnim ? `${outAnim} 200ms ease-in forwards` : undefined }} />
      <Glyph key={`i-${digits.key}`} char={digits.current} className="absolute inset-x-0"
        style={{ animation: inAnim ? `${inAnim} 200ms ease-out forwards` : undefined }} />
      <style>{`
        @keyframes priceFlipOutUp { 0% { transform: translateY(0); opacity:1; } 100% { transform: translateY(-100%); opacity:0; } }
        @keyframes priceFlipInUp { 0% { transform: translateY(100%); opacity:0; } 100% { transform: translateY(0); opacity:1; } }
        @keyframes priceFlipOutDown { 0% { transform: translateY(0); opacity:1; } 100% { transform: translateY(100%); opacity:0; } }
        @keyframes priceFlipInDown { 0% { transform: translateY(-100%); opacity:0; } 100% { transform: translateY(0); opacity:1; } }
      `}</style>
    </span>
  )
}

/** A formatted price ("$56.67") whose digits roll up or down as it changes. */
export function PriceFlip({ value, prevValue, className }: { value: string; prevValue?: string; className?: string }) {
  // Determine direction by comparing numeric values
  const numCur = parseFloat(value.replace(/[^0-9.]/g, '')) || 0
  const numPrev = parseFloat((prevValue ?? value).replace(/[^0-9.]/g, '')) || 0
  const dir: 'up' | 'down' | 'none' = numCur > numPrev ? 'up' : numCur < numPrev ? 'down' : 'none'

  // Pad both to same length for stable digit positions
  const maxLen = Math.max(value.length, (prevValue ?? value).length)
  const padded = value.padStart(maxLen)

  return (
    <span className={cn('inline-flex items-center', className)}>
      <span className="sr-only">{value}</span>
      {padded.split('').map((digit, i) => (
        digit === ',' || digit === '.' || digit === '$' || digit === ' '
          ? <Glyph key={i} char={digit} className="inline-block" style={{ height: '1.2em', lineHeight: '1.2em' }} />
          : <PriceFlipDigit key={i} value={digit} direction={dir} />
      ))}
    </span>
  )
}

/** A string of digits ("04") that flip as they change; the countdown's minutes and seconds. */
export function FlipNumber({ value, className }: { value: string; className?: string }) {
  return (
    <span className={cn('inline-flex', className)}>
      <span className="sr-only">{value}</span>
      {value.split('').map((digit, i) => (
        <FlipDigit key={i} value={digit} className={className} />
      ))}
    </span>
  )
}
