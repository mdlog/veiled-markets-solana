// The liquidity step's choice: "Fund it yourself" or "Launch with the crowd", each with its one line, and the crowd
// launch's terms (the target with its minimum, the funding window presets and custom value, and the inline error).
import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { DEFAULT_CROWD } from '@/lib/create/crowd-launch'
import { CrowdTermsFields, LaunchModeChoice } from './LaunchChoice'

const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')

describe('LaunchModeChoice', () => {
  it('two radio cards, the chosen one checked, each with its plain line', () => {
    const html = renderToStaticMarkup(<LaunchModeChoice mode="crowd" onMode={() => {}} />)
    expect(html.match(/type="radio"/g)).toHaveLength(2)
    expect(html).toMatch(/checked="" value="crowd"/)
    expect(html).not.toMatch(/checked="" value="fund"/)
    const t = text(html)
    expect(t).toContain('Fund it yourself')
    expect(t).toContain('The market opens now at even odds, with your liquidity in its pool.')
    expect(t).toContain('Launch with the crowd')
    expect(t).toContain('opens only once pledges reach the target, at the odds they imply, and pledgers can withdraw until then')
    expect(t).toContain('No liquidity or creation fee from you: the relayer pays the account rent.')
    expect(t).not.toMatch(/!/)
  })
})

describe('CrowdTermsFields', () => {
  const NOW = 1_796_517_151
  it('the target with the minimum for the creation fee, the presets with the chosen one, when funding ends', () => {
    const html = renderToStaticMarkup(
      <CrowdTermsFields terms={DEFAULT_CROWD} onTerms={() => {}} creationFee={10_000_000n} termsError={null} closeError={null} now={NOW} />,
    )
    const t = text(html)
    expect(html).toMatch(/id="cm-target"[^>]*value="100"/)
    expect(t).toContain('At least 200 USDC')
    for (const p of ['6 hours', '24 hours', '3 days', '7 days', 'Custom']) expect(t).toContain(p)
    expect(html).toMatch(/aria-checked="true"[^>]*>24 hours</)
    expect(t).toContain('Funding ends around')
    expect(html).not.toContain('Custom funding window')
    expect(html).not.toContain('data-testid="crowd-error"')
  })

  it('a custom window shows its value and unit; an error is shown inline', () => {
    const html = renderToStaticMarkup(
      <CrowdTermsFields
        terms={{ ...DEFAULT_CROWD, window: 'custom', customValue: '36', customUnit: 'hours' }}
        onTerms={() => {}}
        creationFee={0n}
        termsError={null}
        closeError="With a crowd launch, trading must stay open at least 1 hour after the funding window ends."
        now={NOW}
      />,
    )
    expect(html).toMatch(/aria-label="Custom funding window"[^>]*value="36"/)
    expect(html).toMatch(/<option value="hours" selected="">hours<\/option>/)
    expect(html).toMatch(/data-testid="crowd-error"[^>]*>With a crowd launch/)
    expect(text(html)).toContain('At least 100 USDC')
  })
})
