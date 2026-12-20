import { describe, expect, it } from 'vitest'
import { extendSelection, hitEdge, makeSelection, MIN_SELECTION_SECONDS, otherEdge } from '../selection'
import type { Viewport } from '../viewport'

const D = 600
// 1 px = 0.1 s, starting at 100 s
const v: Viewport = { start: 100, secondsPerPx: 0.1, widthPx: 1000 }

describe('makeSelection', () => {
  it('orders the ends and keeps them inside the file', () => {
    expect(makeSelection(200, 150, D)).toEqual({ start: 150, end: 200 })
    expect(makeSelection(-5, 700, D)).toEqual({ start: 0, end: 600 })
  })

  it('never produces an empty selection, even at the very end of the file', () => {
    const a = makeSelection(50, 50, D)
    expect(a.end - a.start).toBeCloseTo(MIN_SELECTION_SECONDS)
    const b = makeSelection(D, D, D)
    expect(b.end).toBe(D)
    expect(b.end - b.start).toBeCloseTo(MIN_SELECTION_SECONDS)
  })
})

describe('hitEdge', () => {
  const sel = { start: 110, end: 130 } // x = 100 and x = 300

  it('grabs an edge within reach and ignores the middle', () => {
    expect(hitEdge(sel, v, 104)).toBe('start')
    expect(hitEdge(sel, v, 297)).toBe('end')
    expect(hitEdge(sel, v, 200)).toBeNull()
    expect(hitEdge(null, v, 100)).toBeNull()
  })

  it('picks the nearer edge of a very narrow selection', () => {
    const narrow = { start: 110, end: 110.4 } // x = 100 and x = 104
    expect(hitEdge(narrow, v, 101)).toBe('start')
    expect(hitEdge(narrow, v, 103.5)).toBe('end')
    expect(hitEdge(narrow, v, 98)).toBe('start')
    expect(hitEdge(narrow, v, 106)).toBe('end')
  })

  it('names the fixed edge while the other is dragged', () => {
    expect(otherEdge(sel, 'start')).toBe(130)
    expect(otherEdge(sel, 'end')).toBe(110)
  })
})

describe('extendSelection (shift-click)', () => {
  it('selects from the playhead when nothing is selected', () => {
    expect(extendSelection(null, 300, 120, D)).toEqual({ start: 120, end: 300 })
  })

  it('moves whichever edge is nearer', () => {
    const sel = { start: 100, end: 200 }
    expect(extendSelection(sel, 260, 0, D)).toEqual({ start: 100, end: 260 })
    expect(extendSelection(sel, 120, 0, D)).toEqual({ start: 120, end: 200 })
    expect(extendSelection(sel, 50, 0, D)).toEqual({ start: 50, end: 200 })
  })
})
