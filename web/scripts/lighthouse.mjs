// Lighthouse (mobile preset, simulated throttling) on Landing and Markets against the production build.
// Usage: npm run build && npm run lighthouse [-- --base http://localhost:4173 --source mock|api]
// Needs a running `vite preview` (Playwright's config starts one; or `npx vite preview --port 4173`).
// Writes JSON reports to docs/lighthouse/ and fails if performance or accessibility is below 90.
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as chromeLauncher from 'chrome-launcher'
import lighthouse from 'lighthouse'

const web = join(dirname(fileURLToPath(import.meta.url)), '..')
const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`)
  return i > 0 ? process.argv[i + 1] : fallback
}
const base = arg('base', 'http://localhost:4173')
const source = arg('source', 'mock')
const pages = [
  ['landing', '/'],
  ['markets', '/markets'],
]
const MIN = 90

const out = join(web, 'docs', 'lighthouse')
mkdirSync(out, { recursive: true })
const chrome = await chromeLauncher.launch({
  chromePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
  chromeFlags: ['--headless=new', '--no-sandbox', '--disable-gpu'],
})
let failed = false
const rows = []
try {
  for (const [name, path] of pages) {
    const url = `${base}${path}?source=${source}`
    const r = await lighthouse(url, {
      port: chrome.port,
      output: 'json',
      logLevel: 'error',
      onlyCategories: ['performance', 'accessibility', 'best-practices', 'seo'],
    })
    if (!r) throw new Error(`no result for ${url}`)
    const c = r.lhr.categories
    const score = (k) => Math.round((c[k]?.score ?? 0) * 100)
    const row = {
      page: name,
      performance: score('performance'),
      accessibility: score('accessibility'),
      'best-practices': score('best-practices'),
      seo: score('seo'),
      LCP: r.lhr.audits['largest-contentful-paint']?.displayValue,
      TBT: r.lhr.audits['total-blocking-time']?.displayValue,
      CLS: r.lhr.audits['cumulative-layout-shift']?.displayValue,
    }
    rows.push(row)
    writeFileSync(join(out, `${name}-${source}.json`), r.report)
    if (row.performance < MIN || row.accessibility < MIN) failed = true
  }
} finally {
  await chrome.kill()
}
console.table(rows)
writeFileSync(join(out, `summary-${source}.json`), JSON.stringify({ base, source, at: new Date().toISOString(), rows }, null, 2))
if (failed) {
  console.error(`Lighthouse: performance and accessibility must both be >= ${MIN}`)
  process.exit(1)
}
