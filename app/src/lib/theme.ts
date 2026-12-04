// The app's two themes, light (the default) and dark, chosen by the visitor and kept in localStorage. The theme is a
// class on <html> (`light` or `dark`); the palette's CSS variables follow it (theme-palette.js, tailwind.config.js),
// so components keep their classes. public/theme-init.js applies the saved theme before first paint, with the same key
// and the same rule as storedTheme.
import { create } from 'zustand'
import { persist } from 'zustand/middleware'

export type Theme = 'light' | 'dark'
export const DEFAULT_THEME: Theme = 'light'
/**
 * The localStorage key (zustand persist JSON). New on 4 Dec 2026: the old key, veiled-markets-ui, held a 'dark' the
 * app forced on everyone, not a choice, so it is not read.
 */
export const THEME_KEY = 'veiled-theme'

/** The browser chrome colour per theme (<meta name="theme-color">): each theme's page background. */
const THEME_COLOR: Record<Theme, string> = { light: '#f5f6f8', dark: '#08090c' }

/** The theme saved under THEME_KEY, or the default when nothing readable is saved. */
export function storedTheme(raw: string | null): Theme {
  try {
    return JSON.parse(raw ?? '')?.state?.theme === 'dark' ? 'dark' : DEFAULT_THEME
  } catch {
    return DEFAULT_THEME
  }
}

/** Puts `theme` on the page: one theme class on <html>, the native color scheme, and the browser chrome colour. */
export function applyTheme(theme: Theme, doc: Document = document): void {
  const root = doc.documentElement
  root.classList.toggle('dark', theme === 'dark')
  root.classList.toggle('light', theme === 'light')
  root.style.colorScheme = theme
  doc.querySelector('meta[name="theme-color"]')?.setAttribute('content', THEME_COLOR[theme])
}

interface ThemeStore {
  theme: Theme
  setTheme: (theme: Theme) => void
  toggleTheme: () => void
}

export const useThemeStore = create<ThemeStore>()(
  persist(
    (set, get) => ({
      theme: DEFAULT_THEME,
      setTheme: (theme) => {
        applyTheme(theme)
        set({ theme })
      },
      toggleTheme: () => get().setTheme(get().theme === 'dark' ? 'light' : 'dark'),
    }),
    { name: THEME_KEY, partialize: (s) => ({ theme: s.theme }) },
  ),
)
