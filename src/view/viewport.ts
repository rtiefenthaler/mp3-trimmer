/**
 * Which stretch of the file is on screen. Pure math, no DOM, so it's unit tested.
 * Widths are in CSS pixels.
 */
export interface Viewport {
  /** Time at the left edge, in seconds. */
  start: number
  secondsPerPx: number
  widthPx: number
}

/** The closest zoom: this many seconds across the whole width. */
export const MIN_VISIBLE_SECONDS = 0.5

export const visibleDuration = (v: Viewport) => v.secondsPerPx * v.widthPx
export const viewEnd = (v: Viewport) => v.start + visibleDuration(v)
export const timeToX = (v: Viewport, t: number) => (t - v.start) / v.secondsPerPx
export const xToTime = (v: Viewport, x: number) => v.start + x * v.secondsPerPx

/** The whole file across the width. */
export function fitViewport(duration: number, widthPx: number): Viewport {
  const w = Math.max(1, widthPx)
  return { start: 0, secondsPerPx: Math.max(duration, MIN_VISIBLE_SECONDS) / w, widthPx: w }
}

/** Keeps the zoom between "0.5 s across" and "whole file", and the view inside the file. */
export function clampViewport(v: Viewport, duration: number): Viewport {
  const w = Math.max(1, v.widthPx)
  const minSpp = MIN_VISIBLE_SECONDS / w
  const maxSpp = Math.max(duration, MIN_VISIBLE_SECONDS) / w
  const secondsPerPx = Math.min(maxSpp, Math.max(minSpp, v.secondsPerPx))
  const maxStart = Math.max(0, duration - secondsPerPx * w)
  return { start: Math.min(maxStart, Math.max(0, v.start)), secondsPerPx, widthPx: w }
}

export function isFitted(v: Viewport, duration: number): boolean {
  return visibleDuration(v) >= duration - 1e-9
}

/**
 * Zooms by `factor` (> 1 zooms in) keeping `anchor` (a time) at the same
 * screen position, so the point under the mouse stays under the mouse.
 */
export function zoomAround(v: Viewport, factor: number, anchor: number, duration: number): Viewport {
  const x = timeToX(v, anchor)
  const secondsPerPx = v.secondsPerPx / factor
  return clampViewport({ ...v, secondsPerPx, start: anchor - x * secondsPerPx }, duration)
}

export function panBy(v: Viewport, seconds: number, duration: number): Viewport {
  return clampViewport({ ...v, start: v.start + seconds }, duration)
}

/** Centers the view on `t` without changing the zoom. */
export function centerOn(v: Viewport, t: number, duration: number): Viewport {
  return clampViewport({ ...v, start: t - visibleDuration(v) / 2 }, duration)
}

/** New width (e.g. window resize): keep the zoom and left edge, unless the whole file was showing. */
export function resizeViewport(v: Viewport, widthPx: number, duration: number): Viewport {
  if (isFitted(v, duration)) return fitViewport(duration, widthPx)
  return clampViewport({ ...v, widthPx }, duration)
}
