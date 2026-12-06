import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { ErrorBoundary, errorDetails, isStaleChunkError } from './ErrorBoundary'

describe('ErrorBoundary helpers', () => {
  it('knows a missing lazy file of an older build', () => {
    expect(isStaleChunkError(new TypeError('Failed to fetch dynamically imported module: https://veiledmarkets.xyz/assets/positions-DIi6vA0l.js'))).toBe(true)
    expect(isStaleChunkError(new TypeError('Importing a module script failed.'))).toBe(true)
    expect(isStaleChunkError(new Error('Cannot read properties of undefined (reading "question")'))).toBe(false)
    expect(isStaleChunkError(null)).toBe(false)
  })

  it('writes details with the message, page, build and the top of the stacks', () => {
    const e = new TypeError('x is undefined')
    e.stack = 'TypeError: x is undefined\n    at a (index.js:1:1)\n    at b (index.js:2:2)'
    const d = errorDetails(e, '\n    at CreateMarket\n    at App', '/create', 'index-abc.js')
    expect(d).toContain('TypeError: x is undefined')
    expect(d).toContain('page: /create')
    expect(d).toContain('build: index-abc.js')
    expect(d).toContain('at a (index.js:1:1)')
    expect(d).toContain('at CreateMarket')
  })

  it('renders its children when nothing failed', () => {
    expect(renderToStaticMarkup(<ErrorBoundary resetKey="/a"><p>fine</p></ErrorBoundary>)).toBe('<p>fine</p>')
  })
})
