import { readBytes } from './blob-reader'
import { PeakAccumulator, throwIfAborted, yieldToBrowser } from './peaks'
import { decodePcm, type WavInfo } from './wav'

const CHUNK_BYTES = 8 * 1024 * 1024

/** WAV needs no decoder: read the raw samples in 8 MB chunks and take peaks directly. */
export async function buildWavPeaks(
  blob: Blob,
  info: WavInfo,
  acc: PeakAccumulator,
  onProgress?: (fraction: number) => void,
  signal?: AbortSignal,
): Promise<void> {
  const chunk = CHUNK_BYTES - (CHUNK_BYTES % info.blockAlign)
  for (let offset = 0; offset < info.dataSize; offset += chunk) {
    throwIfAborted(signal)
    const end = Math.min(info.dataSize, offset + chunk)
    const bytes = await readBytes(blob, info.dataOffset + offset, info.dataOffset + end)
    acc.add(decodePcm(bytes, info), offset / info.blockAlign)
    onProgress?.(end / info.dataSize)
    await yieldToBrowser()
  }
}
