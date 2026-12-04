// Concrete colours for what CSS variables cannot reach: canvas drawing and chart-library props. In dark they are the
// app's original white ink and dark panels; in light the matching dark ink (firmer, as theme-palette.js's overlays)
// and white panels.
import { useMemo } from 'react'
import { useThemeStore, type Theme } from './theme'

export interface ThemeInk {
  theme: Theme
  /** What rgba(255, 255, 255, alpha) is in dark: lines and labels drawn on the page. */
  ink: (alpha: number) => string
  /** A panel the dark theme draws as rgba(darkRgb, alpha) (darkRgb as 'r, g, b'): white in light. */
  panel: (darkRgb: string, alpha: number) => string
  /** Amber label text (the Turbo target): amber-400 in dark, amber-700 in light. */
  amberText: string
  /** web/'s day (public, market price) and lamp-dim (gold, AI forecast) tokens, as theme-palette.js has them. */
  day: string
  lampDim: string
}

/** Light ink is the light theme's text colour (gray-900) at 1.6× the alpha, as for bg-white/x overlays. */
const LIGHT_GAIN = 1.6

export function themeInk(theme: Theme): ThemeInk {
  const dark = theme === 'dark'
  return {
    theme,
    ink: (a) => (dark ? `rgba(255, 255, 255, ${a})` : `rgba(17, 24, 39, ${Math.min(1, Number((a * LIGHT_GAIN).toFixed(3)))})`),
    panel: (rgb, a) => (dark ? `rgba(${rgb}, ${a})` : `rgba(255, 255, 255, ${a})`),
    amberText: dark ? '#fbbf24' : '#b45309',
    day: dark ? 'rgb(143, 200, 255)' : 'rgb(29, 111, 191)',
    lampDim: dark ? '#c9a84c' : 'rgb(122, 87, 32)',
  }
}

/** themeInk for the current theme; components that draw re-render (and redraw) when the theme changes. */
export function useThemeInk(): ThemeInk {
  const theme = useThemeStore((s) => s.theme)
  return useMemo(() => themeInk(theme), [theme])
}
