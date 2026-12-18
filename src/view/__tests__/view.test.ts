import { describe, expect, it } from 'vitest'
import { describeSpan, formatTick, rulerTicks } from '../ruler'
import {
  MIN_VISIBLE_SECONDS,
  centerOn,
  clampViewport,
  fitViewport,
  panBy,
  resizeViewport,
  timeToX,
  visibleDuration,
  zoomAround,
} from '../viewport'

const FOUR_HOURS = 4 * 3600

describe('viewport', () => {
  it('fits the whole file and refuses to zoom out further', () => {
    const v = fitViewport(FOUR_HOURS, 1200)
    expect(visibleDuration(v)).toBe(FOUR_HOURS)
    expect(visibleDuration(zoomAround(v, 0.5, 100, FOUR_HOURS))).toBe(FOUR_HOURS)
  })

  it('keeps the point under the mouse in place while zooming', () => {
    const v = fitViewport(FOUR_HOURS, 1200)
    const anchor = 5000
    const before = timeToX(v, anchor)
    const z = zoomAround(v, 8, anchor, FOUR_HOURS)
    expect(visibleDuration(z)).toBeCloseTo(FOUR_HOURS / 8)
    expect(timeToX(z, anchor)).toBeCloseTo(before)
  })

  it('zooms from 4 hours down to the closest zoom and no further', () => {
    let v = fitViewport(FOUR_HOURS, 1200)
    for (let i = 0; i < 40; i++) v = zoomAround(v, 2, 7200, FOUR_HOURS)
    expect(visibleDuration(v)).toBeCloseTo(MIN_VISIBLE_SECONDS)
    expect(v.start).toBeLessThanOrEqual(7200)
    expect(v.start + visibleDuration(v)).toBeGreaterThanOrEqual(7200)
  })

  it('stays inside the file when panning or centering near the edges', () => {
    const v = zoomAround(fitViewport(FOUR_HOURS, 1000), 100, 0, FOUR_HOURS)
    expect(panBy(v, -1000, FOUR_HOURS).start).toBe(0)
    const end = panBy(v, 1e9, FOUR_HOURS)
    expect(end.start + visibleDuration(end)).toBeCloseTo(FOUR_HOURS)
    expect(centerOn(v, FOUR_HOURS, FOUR_HOURS).start).toBeCloseTo(FOUR_HOURS - visibleDuration(v))
  })

  it('stays fitted on resize, otherwise keeps the zoom', () => {
    expect(visibleDuration(resizeViewport(fitViewport(600, 800), 1600, 600))).toBe(600)
    const z = clampViewport({ start: 100, secondsPerPx: 0.01, widthPx: 800 }, 600)
    const r = resizeViewport(z, 1600, 600)
    expect(r.secondsPerPx).toBe(0.01)
    expect(r.start).toBe(100)
  })
})

describe('rulerTicks', () => {
  it('uses whole-hour labels for a 4-hour file across 1200 px', () => {
    const t = rulerTicks(0, FOUR_HOURS, FOUR_HOURS / 1200)
    expect(t.step).toBe(1800)
    expect(t.major).toEqual([0, 1800, 3600, 5400, 7200, 9000, 10800, 12600, 14400])
  })

  it('uses millisecond steps for 1 second across the screen, without float drift', () => {
    const t = rulerTicks(10, 11, 1 / 1200)
    expect(t.step).toBe(0.1)
    expect(t.major).toContain(10.3)
    expect(t.major.length).toBe(11)
    expect(t.minor.every((m) => Math.round(m * 1000) === m * 1000)).toBe(true)
  })

  it('keeps labels at least the minimum distance apart', () => {
    for (const spp of [0.0001, 0.003, 0.07, 1.3, 12]) {
      const t = rulerTicks(0, 1200 * spp, spp)
      expect(t.step / spp).toBeGreaterThanOrEqual(90)
    }
  })
})

describe('formatTick', () => {
  it('shows decimals only when the step needs them', () => {
    expect(formatTick(750, 30, false)).toBe('12:30')
    expect(formatTick(750.5, 0.5, false)).toBe('12:30.5')
    expect(formatTick(10.25, 0.05, false)).toBe('00:10.25')
    expect(formatTick(3723.004, 0.002, true)).toBe('1:02:03.004')
    expect(formatTick(7200, 1800, true)).toBe('2:00:00')
  })

  it('describes the visible span', () => {
    expect(describeSpan(0.5)).toBe('0.50 s')
    expect(describeSpan(12.34)).toBe('12.3 s')
    expect(describeSpan(150)).toBe('2 min 30 s')
    expect(describeSpan(4 * 3600)).toBe('4 h')
    expect(describeSpan(5400)).toBe('1 h 30 min')
  })
})
