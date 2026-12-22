import { describe, expect, it } from 'vitest'
import { panScroll } from '../../app/utils/panScroll'

describe('panScroll', () => {
  const max = { left: 400, top: 300 }
  const start = { left: 100, top: 100 }
  const from = { x: 50, y: 50 }

  it('moves the scroll against the pointer', () => {
    expect(panScroll(start, from, { x: 20, y: 10 }, max)).toEqual({ left: 130, top: 140 })
    expect(panScroll(start, from, { x: 90, y: 70 }, max)).toEqual({ left: 60, top: 80 })
  })

  it('stays put while the pointer has not moved', () => {
    expect(panScroll(start, from, from, max)).toEqual(start)
  })

  it('clamps to the scrollable range on both axes', () => {
    expect(panScroll(start, from, { x: 500, y: 500 }, max)).toEqual({ left: 0, top: 0 })
    expect(panScroll(start, from, { x: -1000, y: -1000 }, max)).toEqual({ left: 400, top: 300 })
  })

  it('never scrolls a pane with nothing to scroll', () => {
    expect(panScroll({ left: 0, top: 0 }, from, { x: 0, y: 0 }, { left: 0, top: -5 })).toEqual({
      left: 0,
      top: 0,
    })
  })
})
