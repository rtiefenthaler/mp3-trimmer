/**
 * Waveform peaks: the largest absolute sample value in each short time bucket.
 * Built in chunks so a multi-hour file is never fully decoded in memory.
 * At 100 buckets per second, a 4-hour stereo file needs about 11 MB.
 */

export const PEAKS_PER_SECOND = 100

export class PeakAccumulator {
  /** One array per displayed channel (1 or 2): channel 0 is drawn on top, 1 on the bottom. */
  readonly channels: Float32Array[]
  readonly sampleRate: number
  /** Largest peak so far, for scaling the drawing to fill the height. */
  max = 0
  private readonly samplesPerBucket: number

  constructor(sourceChannels: number, duration: number, sampleRate: number) {
    const buckets = Math.max(1, Math.ceil(duration * PEAKS_PER_SECOND))
    const shown = Math.min(2, Math.max(1, sourceChannels))
    this.channels = Array.from({ length: shown }, () => new Float32Array(buckets))
    this.sampleRate = sampleRate
    this.samplesPerBucket = sampleRate / PEAKS_PER_SECOND
  }

  /**
   * Adds decoded samples. `startSample` is the timeline position (in samples)
   * of channelData[*][0]; it may be negative, and samples outside the
   * timeline are ignored. Channels beyond the second fold into the second.
   */
  add(channelData: Float32Array[], startSample: number): void {
    const spb = this.samplesPerBucket
    const bucketCount = this.channels[0].length
    for (let c = 0; c < channelData.length; c++) {
      const target = this.channels[Math.min(c, this.channels.length - 1)]
      const data = channelData[c]
      let i = Math.max(0, -startSample)
      while (i < data.length) {
        const bucket = Math.floor((startSample + i) / spb)
        if (bucket >= bucketCount) break
        const bucketEnd = Math.min(data.length, Math.ceil((bucket + 1) * spb) - startSample)
        let max = target[bucket]
        for (; i < bucketEnd; i++) {
          const v = data[i] < 0 ? -data[i] : data[i]
          if (v > max) max = v
        }
        target[bucket] = max
        if (max > this.max) this.max = max
      }
    }
  }
}

/** Lets the browser paint and handle input between chunks of heavy work. */
export const yieldToBrowser = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

export class AbortedError extends Error {
  constructor() {
    super('Aborted')
    this.name = 'AbortError'
  }
}

export function throwIfAborted(signal?: AbortSignal) {
  if (signal?.aborted) throw new AbortedError()
}
