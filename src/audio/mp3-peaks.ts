import { readBytes } from './blob-reader'
import type { Mp3Index } from './mp3'
import { PeakAccumulator, throwIfAborted, yieldToBrowser } from './peaks'

/** Frames decoded per chunk: about 40 s of audio at 44.1 kHz. */
const CHUNK_FRAMES = 1536
/**
 * Extra frames decoded before each chunk and then discarded. An MP3 frame can
 * borrow bits from the frames before it (the "bit reservoir"), so a chunk's
 * first frame only decodes properly if its predecessors are there too.
 */
const PREROLL_FRAMES = 2
/** The standard MP3 decoder delay, in samples. */
const DECODER_DELAY = 529

export interface Mp3PeaksStats {
  chunks: number
  /** Chunks whose decoded length differed from the expected frame count. */
  mismatchedChunks: number
  /** Largest such difference, in samples. */
  maxMismatchSamples: number
}

/**
 * Decodes the MP3 in ~40 s chunks with the browser's own decoder (several at
 * once, which the browser runs in parallel) and keeps only the peaks.
 */
export async function buildMp3Peaks(
  blob: Blob,
  index: Mp3Index,
  acc: PeakAccumulator,
  onProgress?: (fraction: number) => void,
  signal?: AbortSignal,
  concurrency = Math.min(4, navigator.hardwareConcurrency || 2),
): Promise<Mp3PeaksStats> {
  const { frameCount, frameOffsets, samplesPerFrame, sampleRate, channels } = index
  // The decoder runs at the file's own sample rate, so nothing is resampled.
  const ctx = new OfflineAudioContext(channels, 1, sampleRate)
  // Timeline sample 0 is the first sample after the encoder and decoder delay.
  const startSkip = index.info ? index.info.encoderDelay + DECODER_DELAY : 0
  const stats: Mp3PeaksStats = { chunks: 0, mismatchedChunks: 0, maxMismatchSamples: 0 }

  const chunkCount = Math.ceil(frameCount / CHUNK_FRAMES)
  let next = 0
  let done = 0

  async function decodeChunk(c: number) {
    const first = c * CHUNK_FRAMES
    const last = Math.min(frameCount, first + CHUNK_FRAMES) // exclusive
    const preroll = Math.min(PREROLL_FRAMES, first)
    const byteStart = frameOffsets[first - preroll]
    const byteEnd = last < frameCount ? frameOffsets[last] : index.audioEnd
    const bytes = await readBytes(blob, byteStart, byteEnd)
    throwIfAborted(signal)
    const audio = await ctx.decodeAudioData(bytes.buffer as ArrayBuffer)
    throwIfAborted(signal)

    const expected = (last - first + preroll) * samplesPerFrame
    const diff = audio.length - expected
    stats.chunks++
    if (diff !== 0) {
      stats.mismatchedChunks++
      stats.maxMismatchSamples = Math.max(stats.maxMismatchSamples, Math.abs(diff))
    }
    // If the decoder dropped or added samples, assume they're at the start
    // (the usual case: a frame it couldn't decode), so the end stays aligned.
    const dropAtStart = preroll * samplesPerFrame + diff
    const data: Float32Array[] = []
    for (let ch = 0; ch < audio.numberOfChannels; ch++) {
      const all = audio.getChannelData(ch)
      data.push(all.subarray(Math.max(0, dropAtStart)))
    }
    acc.add(data, first * samplesPerFrame + Math.max(0, -dropAtStart) - startSkip)
    done++
    onProgress?.(done / chunkCount)
  }

  async function worker() {
    while (next < chunkCount) {
      throwIfAborted(signal)
      await decodeChunk(next++)
      await yieldToBrowser()
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, chunkCount) }, worker))
  return stats
}
