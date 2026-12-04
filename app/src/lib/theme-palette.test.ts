// The dark theme must look as it did before the light theme existed: every dark value the palette writes is the
// colour the app used, and light differs where it should.
import colors from 'tailwindcss/colors'
import { describe, expect, it } from 'vitest'
import { palette, SCALES, themeVariables } from '../../theme-palette.js'
import { themeInk } from './theme-colors'

const rgb = (hex: string) => {
  const n = parseInt(hex.slice(1), 16)
  return `${n >> 16} ${(n >> 8) & 255} ${n & 255}`
}
const vars = themeVariables() as Record<string, Record<string, string>>
const dark = vars['html.dark']
const light = vars[':root']

describe('theme palette', () => {
  it('dark keeps the original surface scale, white and web/ tokens', () => {
    const original: Record<string, string> = {
      50: '#e8e6e3', 100: '#d1cdc7', 200: '#9ca3af', 300: '#5c6370', 400: '#3b4252', 500: '#323a4e',
      600: '#252b3a', 700: '#1c2130', 800: '#161a24', 850: '#11141b', 900: '#0f1118', 950: '#0b0d12',
    }
    for (const [s, hex] of Object.entries(original)) expect(dark[`--surface-${s}`]).toBe(rgb(hex))
    expect(dark['--fg']).toBe('255 255 255')
    expect(dark['--ov']).toBe('255 255 255')
    expect(dark['--ov-gain']).toBe('1')
    expect(dark['--bd-gain']).toBe('1')
    expect(dark['--shade']).toBe('0 0 0')
    expect(dark['--shade-gain']).toBe('1')
    expect(dark['--ink-1']).toBe('13 15 20')
    expect(dark['--ivory']).toBe('243 239 230')
    expect(dark['--line']).toBe('rgba(255, 255, 255, 0.08)')
    expect(dark['color-scheme']).toBe('dark')
  })

  it('dark text colours are the families’ own shades; light ones are darker', () => {
    expect(dark['--text-yes-400']).toBe(rgb(SCALES.yes[400]))
    expect(dark['--text-brand-400']).toBe(rgb(SCALES.brand[400]))
    expect(dark['--text-yellow-300']).toBe(rgb(colors.yellow[300]))
    expect(light['--text-yes-400']).toBe(rgb(SCALES.yes[700]))
    expect(light['--text-brand-300']).toBe(rgb(SCALES.brand[800]))
    expect(light['--text-emerald-400']).toBe(rgb(colors.emerald[700]))
  })

  it('light inverts the neutrals: grey page, white cards, near-black text, firmer lines', () => {
    expect(light['--surface-950']).toBe('244 245 247')
    expect(light['--surface-900']).toBe('255 255 255')
    expect(light['--surface-50']).toBe('17 24 39')
    expect(light['--fg']).toBe('17 24 39')
    expect(Number(light['--bd-gain'])).toBeGreaterThan(1)
    expect(light['color-scheme']).toBe('light')
  })

  it('text on filled accents keeps its colour in both themes', () => {
    expect(palette.textColor['on-accent']).toBe('#ffffff')
    expect((palette.textColor.surface as Record<string, string>)[950]).toBe('#0b0d12')
  })

  it('the landing page (.vl) follows the theme: no selector forces dark on it', () => {
    expect(Object.keys(vars)).toEqual([':root', 'html.dark'])
  })

  it('every variable the dark theme sets, light sets too', () => {
    expect(Object.keys(light).sort()).toEqual(Object.keys(dark).sort())
  })
})

describe('themeInk', () => {
  it('dark is the white ink and panels the charts drew before', () => {
    const d = themeInk('dark')
    expect(d.ink(0.35)).toBe('rgba(255, 255, 255, 0.35)')
    expect(d.panel('15, 15, 25', 0.95)).toBe('rgba(15, 15, 25, 0.95)')
    expect(d.amberText).toBe('#fbbf24')
  })

  it('light is dark ink on white panels', () => {
    const l = themeInk('light')
    expect(l.ink(0.35)).toBe('rgba(17, 24, 39, 0.56)')
    expect(l.ink(0.9)).toBe('rgba(17, 24, 39, 1)')
    expect(l.panel('15, 15, 25', 0.95)).toBe('rgba(255, 255, 255, 0.95)')
  })
})
