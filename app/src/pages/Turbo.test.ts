import { describe, expect, it } from 'vitest'
import { turboSlots } from './Turbo'

const m = (symbol: 'SOL' | 'BTC' | 'ETH', id: string) => ({ symbol, market_id: id })

describe('turboSlots', () => {
  it('keeps SOL then BTC in two columns, whatever order the rounds come in', () => {
    expect(turboSlots([m('BTC', 'b'), m('SOL', 's')]).map((s) => [s.symbol, s.market?.market_id])).toEqual([['SOL', 's'], ['BTC', 'b']])
  })
  it('keeps the column of a symbol with no open round, empty', () => {
    expect(turboSlots([m('SOL', 's')]).map((s) => [s.symbol, s.market?.market_id ?? null])).toEqual([['SOL', 's'], ['BTC', null]])
    expect(turboSlots([]).map((s) => [s.symbol, s.market])).toEqual([['SOL', null], ['BTC', null]])
  })
  it('adds any other open round after the two', () => {
    expect(turboSlots([m('ETH', 'e'), m('SOL', 's')]).map((s) => s.symbol)).toEqual(['SOL', 'BTC', 'ETH'])
  })
})
