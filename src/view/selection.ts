/** The selected region and pointer hit-testing. Pure math, unit tested. */
import { timeToX, type Viewport } from './viewport'

export interface Selection {
  start: number
  end: number
}

export type Edge = 'start' | 'end'

/** Shortest possible selection, in seconds. */
export const MIN_SELECTION_SECONDS = 0.001
/** How close (CSS px) the pointer must be to an edge to grab it. */
export const EDGE_GRAB_PX = 6

/** A selection between two times in either order, kept inside the file. */
export function makeSelection(a: number, b: number, duration: number): Selection {
  let start = clamp(Math.min(a, b), 0, duration)
  let end = clamp(Math.max(a, b), 0, duration)
  if (end - start < MIN_SELECTION_SECONDS) {
    if (start + MIN_SELECTION_SECONDS <= duration) end = start + MIN_SELECTION_SECONDS
    else start = Math.max(0, end - MIN_SELECTION_SECONDS)
  }
  return { start, end }
}

export const selectionLength = (s: Selection) => s.end - s.start

/**
 * Which edge, if any, the pointer at `x` would grab. When both are within
 * reach (a very narrow selection), the nearer one wins.
 */
export function hitEdge(sel: Selection | null, v: Viewport, x: number, grabPx = EDGE_GRAB_PX): Edge | null {
  if (!sel) return null
  const ds = Math.abs(x - timeToX(v, sel.start))
  const de = Math.abs(x - timeToX(v, sel.end))
  if (ds > grabPx && de > grabPx) return null
  if (ds === de) return x < timeToX(v, sel.start) ? 'start' : 'end'
  return ds < de ? 'start' : 'end'
}

/** The time that stays put while an edge is dragged. */
export const otherEdge = (sel: Selection, edge: Edge) => (edge === 'start' ? sel.end : sel.start)

/**
 * Shift-click: move whichever edge is nearer to `t`. With no selection,
 * select from `from` (the playhead) to `t`.
 */
export function extendSelection(sel: Selection | null, t: number, from: number, duration: number): Selection {
  if (!sel) return makeSelection(from, t, duration)
  const nearStart = Math.abs(t - sel.start) <= Math.abs(t - sel.end)
  return makeSelection(nearStart ? sel.end : sel.start, t, duration)
}

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n))
