import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { applyTheme, DEFAULT_THEME, storedTheme, THEME_KEY } from './theme'

/** Just enough of a Document for applyTheme and public/theme-init.js. */
function fakeDocument() {
  const classes = new Set<string>()
  const meta = { content: '#08090c', setAttribute(_: string, v: string) { this.content = v } }
  return {
    classes,
    meta,
    doc: {
      documentElement: {
        classList: {
          toggle: (c: string, on: boolean) => (on ? classes.add(c) : classes.delete(c), on),
          add: (c: string) => void classes.add(c),
          remove: (c: string) => void classes.delete(c),
        },
        style: {} as Record<string, string>,
      },
      querySelector: (sel: string) => (sel === 'meta[name="theme-color"]' ? meta : null),
    },
  }
}

describe('theme', () => {
  it('defaults to light', () => {
    expect(DEFAULT_THEME).toBe('light')
    expect(storedTheme(null)).toBe('light')
    expect(storedTheme('not json')).toBe('light')
    expect(storedTheme(JSON.stringify({ state: { theme: 'sepia' }, version: 0 }))).toBe('light')
  })

  it('keeps a saved choice of either theme', () => {
    expect(storedTheme(JSON.stringify({ state: { theme: 'dark' }, version: 0 }))).toBe('dark')
    expect(storedTheme(JSON.stringify({ state: { theme: 'light' }, version: 0 }))).toBe('light')
  })

  it('applyTheme sets exactly one theme class, the color scheme and the theme-color meta', () => {
    const { doc, classes, meta } = fakeDocument()
    applyTheme('dark', doc as unknown as Document)
    expect([...classes]).toEqual(['dark'])
    expect(doc.documentElement.style.colorScheme).toBe('dark')
    expect(meta.content).toBe('#08090c')
    applyTheme('light', doc as unknown as Document)
    expect([...classes]).toEqual(['light'])
    expect(doc.documentElement.style.colorScheme).toBe('light')
    expect(meta.content).not.toBe('#08090c')
  })

  // public/theme-init.js runs before the bundle (no flash of the wrong theme), so it repeats storedTheme in plain JS.
  it('public/theme-init.js reads the same key and applies the same theme as the app', () => {
    const src = readFileSync(fileURLToPath(new URL('../../public/theme-init.js', import.meta.url)), 'utf8')
    for (const [raw, want] of [
      [null, 'light'],
      ['{oops', 'light'],
      [JSON.stringify({ state: { theme: 'dark' }, version: 0 }), 'dark'],
      [JSON.stringify({ state: { theme: 'light' }, version: 0 }), 'light'],
    ] as const) {
      const { doc, classes } = fakeDocument()
      const localStorage = { getItem: (k: string) => (k === THEME_KEY ? raw : null) }
      new Function('localStorage', 'document', src)(localStorage, doc)
      expect([...classes]).toEqual([want])
    }
  })

  it('ignores the old forced-dark setting under the previous key', () => {
    const { doc, classes } = fakeDocument()
    const src = readFileSync(fileURLToPath(new URL('../../public/theme-init.js', import.meta.url)), 'utf8')
    const old = JSON.stringify({ state: { theme: 'dark', sidebarOpen: true }, version: 0 })
    new Function('localStorage', 'document', src)({ getItem: (k: string) => (k === 'veiled-markets-ui' ? old : null) }, doc)
    expect([...classes]).toEqual(['light'])
  })
})
