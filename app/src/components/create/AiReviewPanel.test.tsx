// The AI review panel shows the fifth scale (manipulation and insider risk) and, when the review names an open market
// that already asks the same thing, a link to it and "Not ready".
import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import { initialFormData, reviewFingerprint, type MarketFormData } from '@/lib/create/form'
import type { MarketReview } from '@/lib/create/market-ai-client'
import { AiReviewPanel } from './AiReviewPanel'

const form: MarketFormData = {
  ...initialFormData,
  question: 'Will Nvidia (NVDA) close at or above $150.00 on Friday 4 December 2026?',
  description: 'This market will resolve to "Yes" if …',
  resolutionSource: 'https://api.nasdaq.com/api/quote/NVDA/historical?assetclass=stocks&fromdate=2026-12-04&todate=2026-12-05&limit=10',
  deadlineDate: '2026-12-04',
  deadlineTime: '22:00',
  resolutionDeadlineDate: '2026-12-06',
  resolutionDeadlineTime: '20:00',
  origin: 'ai',
}

const render = (review: MarketReview) =>
  renderToStaticMarkup(
    <MemoryRouter>
      <AiReviewPanel form={form} state={{ fingerprint: reviewFingerprint(form), review }} onState={() => {}} />
    </MemoryRouter>,
  )

const scores = { clarity: 9, verifiability: 9, time_bounds: 9, source_quality: 9, manipulation_resistance: 6 }

describe('AiReviewPanel', () => {
  it('shows the manipulation scale with the others; a low one keeps the market from being ready', () => {
    const html = render({ scores, critiques: ['Insiders at the company know the figure first.'], duplicate_of: null, ready: false })
    expect(html).toContain('Manipulation resistance')
    expect(html).toContain('6/10')
    expect(html).toContain('Not ready: every score must be 7 or more.')
    expect(html).not.toContain('ai-review-duplicate')
  })

  it('names the open market a duplicate repeats and links to it', () => {
    const html = render({ scores: { ...scores, manipulation_resistance: 9 }, critiques: [], duplicate_of: '1468606862298852765', ready: false })
    expect(html).toContain('data-testid="ai-review-duplicate"')
    expect(html).toContain('Market #1468606862298852765 already asks this.')
    expect(html).toContain('href="/market/1468606862298852765"')
    expect(html).toContain('Not ready: an open market already asks this.')
  })
})
