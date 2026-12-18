import { readBytes } from './blob-reader'
import type { LoadedAudio } from './load'
import { decodeMp3Frames, framesForSamples } from './mp3-decode'
import { decodePcm } from './wav'

/**
 * Full-resolution samples for a short stretch of the timeline, used when the
 * view is zoomed in past what the overview peaks can show.
 */
export interface DetailWindow {
  /** Timeline position (in samples) of channels[*][0]. */
  startSample: number
  sampleRate: number
  channels: Float32Array[]
}

/** Never decode more than this at once (about 10 MB of stereo samples at 44.1 kHz). */
export const MAX_DETAIL_SECONDS = 60
/** Wait this long after the view stops moving before decoding. */
const DEBOUNCE_MS = 60

/** Reads raw samples for timeline samples [start, end) of either format. */
export async function readSamples(
  audio: LoadedAudio,
  ctx: BaseAudioContext | null,
  start: number,
  end: number,
): Promise<DetailWindow> {
  start = Math.max(0, Math.floor(start))
  end = Math.ceil(end)
  if (audio.wav) {
    const w = audio.wav
    end = Math.min(end, w.frameCount)
    const bytes = await readBytes(audio.file, w.dataOffset + start * w.blockAlign, w.dataOffset + end * w.blockAlign)
    return { startSample: start, sampleRate: w.sampleRate, channels: decodePcm(bytes, w) }
  }
  const index = audio.mp3!
  const [first, last] = framesForSamples(index, start, end)
  const range = await decodeMp3Frames(audio.file, index, ctx!, first, last)
  return { startSample: range.startSample, sampleRate: index.sampleRate, channels: range.channels }
}

/**
 * Keeps one decoded window around the visible range. `get` answers from the
 * cache if it covers the range; otherwise it returns null, schedules a
 * decode, and calls `onLoaded` when the samples are ready.
 */
export class DetailLoader {
  onLoaded: (() => void) | null = null
  private cache: DetailWindow | null = null
  private wanted: [number, number] | null = null
  private timer: ReturnType<typeof setTimeout> | null = null
  private seq = 0
  private ctx: BaseAudioContext | null
  private readonly audio: LoadedAudio

  constructor(audio: LoadedAudio) {
    this.audio = audio
    this.ctx = audio.mp3 ? new OfflineAudioContext(audio.channels, 1, audio.sampleRate) : null
  }

  /** startSec/endSec: the visible range. */
  get(startSec: number, endSec: number): DetailWindow | null {
    const sr = this.audio.sampleRate
    const start = Math.floor(startSec * sr)
    const end = Math.ceil(endSec * sr)
    const c = this.cache
    if (c && start >= c.startSample && end <= c.startSample + c.channels[0].length) return c
    if (endSec - startSec > MAX_DETAIL_SECONDS / 2) return null
    // Load the visible range plus half a screen either side, so small scrolls stay instant.
    const margin = Math.floor((end - start) / 2)
    this.wanted = [start - margin, end + margin]
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => this.load(), DEBOUNCE_MS)
    return null
  }

  private async load() {
    this.timer = null
    if (!this.wanted) return
    const [start, end] = this.wanted
    const seq = ++this.seq
    try {
      const window = await readSamples(this.audio, this.ctx, start, end)
      if (seq !== this.seq) return // a newer request superseded this one
      this.cache = window
      this.onLoaded?.()
    } catch (e) {
      console.error('Detail decode failed', e)
    }
  }

  dispose() {
    if (this.timer) clearTimeout(this.timer)
    this.seq++
    this.onLoaded = null
    this.cache = null
  }
}
