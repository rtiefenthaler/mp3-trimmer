import type { Mp3Index } from './mp3'
import { decodeMp3Frames } from './mp3-decode'
import { PeakAccumulator, throwIfAborted, yieldToBrowser } from './peaks'

/** Frames decoded per chunk: about 40 s of audio at 44.1 kHz. */
const CHUNK_FRAMES = 1536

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
  // The decoder runs at the file's own sample rate, so nothing is resampled.
  const ctx = new OfflineAudioContext(index.channels, 1, index.sampleRate)
  const stats: Mp3PeaksStats = { chunks: 0, mismatchedChunks: 0, maxMismatchSamples: 0 }
  const chunkCount = Math.ceil(index.frameCount / CHUNK_FRAMES)
  let next = 0
  let done = 0

  async function worker() {
    while (next < chunkCount) {
      throwIfAborted(signal)
      const c = next++
      const range = await decodeMp3Frames(blob, index, ctx, c * CHUNK_FRAMES, (c + 1) * CHUNK_FRAMES)
      throwIfAborted(signal)
      stats.chunks++
      if (range.mismatch !== 0) {
        stats.mismatchedChunks++
        stats.maxMismatchSamples = Math.max(stats.maxMismatchSamples, Math.abs(range.mismatch))
      }
      acc.add(range.channels, range.startSample)
      onProgress?.(++done / chunkCount)
      await yieldToBrowser()
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, chunkCount) }, worker))
  return stats
}
