import { describe, expect, it } from 'vitest'
import { turboColumns, turboSlots } from './Turbo'

const m = (symbol: 'SOL' | 'BTC' | 'ETH' | 'LINK' | 'DOGE', id: string) => ({ symbol, market_id: id })
const feed = (symbol: string, enabled = true) => ({ symbol, enabled })
const FOUR = ['SOL', 'BTC', 'ETH', 'LINK'] as const

describe('turboColumns', () => {
  it('takes the enabled feeds, SOL, BTC, ETH and LINK first, whatever order the API sends', () => {
    expect(turboColumns([feed('LINK'), feed('BTC'), feed('ETH'), feed('SOL')])).toEqual([...FOUR])
    expect(turboColumns([feed('DOGE'), feed('ETH'), feed('SOL')])).toEqual(['SOL', 'ETH', 'DOGE'])
  })
  it('leaves out a disabled feed', () => {
    expect(turboColumns([feed('SOL'), feed('BTC', false), feed('ETH'), feed('LINK')])).toEqual(['SOL', 'ETH', 'LINK'])
  })
  it('keeps the four columns until the feeds are read', () => {
    expect(turboColumns(null)).toEqual([...FOUR])
  })
})

describe('turboSlots', () => {
  it('keeps SOL, BTC, ETH, LINK in four columns, whatever order the rounds come in', () => {
    const slots = turboSlots([m('LINK', 'l'), m('BTC', 'b'), m('ETH', 'e'), m('SOL', 's')], [...FOUR])
    expect(slots.map((s) => [s.symbol, s.market?.market_id])).toEqual([['SOL', 's'], ['BTC', 'b'], ['ETH', 'e'], ['LINK', 'l']])
  })
  it('keeps the column of a symbol with no open round, empty', () => {
    expect(turboSlots([m('SOL', 's'), m('ETH', 'e')], [...FOUR]).map((s) => [s.symbol, s.market?.market_id ?? null])).toEqual([
      ['SOL', 's'], ['BTC', null], ['ETH', 'e'], ['LINK', null],
    ])
    expect(turboSlots([], [...FOUR]).map((s) => [s.symbol, s.market])).toEqual(FOUR.map((s) => [s, null]))
  })
  it('defaults to the four columns', () => {
    expect(turboSlots([]).map((s) => s.symbol)).toEqual([...FOUR])
  })
  it('adds any other open round after the columns', () => {
    expect(turboSlots([m('DOGE', 'd'), m('SOL', 's')], ['SOL', 'BTC']).map((s) => s.symbol)).toEqual(['SOL', 'BTC', 'DOGE'])
  })
})
