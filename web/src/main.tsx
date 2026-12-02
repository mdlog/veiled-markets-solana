import '@fontsource/instrument-serif/latin-400.css'
import '@fontsource/instrument-serif/latin-400-italic.css'
import '@fontsource-variable/instrument-sans/wght.css'
import '@fontsource-variable/jetbrains-mono/wght.css'
import './styles/globals.css'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'

const root = document.getElementById('root')
if (!root) throw new Error('#root missing')

/**
 * The first paint waits (briefly) for the preloaded brand fonts, so text never reflows when they swap in (CLS).
 * Capped: on a slow link the page renders in fallback fonts after 600 ms rather than waiting.
 */
const FIRST_PAINT_FONTS = ['400 1em "Instrument Serif"', 'italic 400 1em "Instrument Serif"', '400 1em "Instrument Sans Variable"', '400 1em "JetBrains Mono Variable"']
const fontsReady = Promise.race([
  Promise.all(FIRST_PAINT_FONTS.map((f) => document.fonts?.load(f))).catch(() => undefined),
  new Promise((r) => setTimeout(r, 600)),
])

void fontsReady.then(() =>
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>,
  ),
)
