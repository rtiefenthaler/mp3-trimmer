import { describe, expect, it } from 'vitest'
import { PEAKS_PER_SECOND, PeakAccumulator } from '../peaks'
import { formatTime } from '../time'

describe('PeakAccumulator', () => {
  it('keeps the largest absolute value per bucket, across chunk boundaries', () => {
    const sr = 1000 // 10 samples per bucket at 100 peaks/s
    const acc = new PeakAccumulator(1, 1, sr)
    const a = new Float32Array(15)
    a[3] = -0.5
    a[14] = 0.2
    const b = new Float32Array(15)
    b[0] = 0.9 // sample 15, still bucket 1
    b[10] = -0.3 // sample 25, bucket 2
    acc.add([a], 0)
    acc.add([b], 15)
    const [p] = acc.channels
    expect(p.length).toBe(PEAKS_PER_SECOND)
    expect(p[0]).toBe(0.5)
    expect(p[1]).toBeCloseTo(0.9)
    expect(p[2]).toBeCloseTo(0.3)
  })

  it('ignores samples before the start or past the end of the timeline', () => {
    const acc = new PeakAccumulator(2, 0.05, 1000) // 5 buckets
    const d = new Float32Array(100).fill(1)
    acc.add([d, d], -20)
    expect(Array.from(acc.channels[1])).toEqual([1, 1, 1, 1, 1])
  })
})

describe('formatTime', () => {
  it('formats minutes, seconds, and milliseconds', () => {
    expect(formatTime(750.25)).toBe('12:30.250')
    expect(formatTime(0)).toBe('00:00.000')
    expect(formatTime(4 * 3600 + 5.5)).toBe('4:00:05.500')
    expect(formatTime(65, true)).toBe('0:01:05.000')
  })
})
