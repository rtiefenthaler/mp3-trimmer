import { ascii, readBytes } from './blob-reader'

/** WAV (RIFF/RF64) header parsing. The audio itself is read in chunks elsewhere. */

export type WavSampleFormat = 'int' | 'float'

export interface WavInfo {
  format: WavSampleFormat
  channels: number
  sampleRate: number
  bitsPerSample: number
  /** Bytes per sample frame (all channels). */
  blockAlign: number
  /** Byte offset where the sample data starts. */
  dataOffset: number
  /** Length of the sample data in bytes, a whole number of frames. */
  dataSize: number
  /** Total sample frames (per channel). */
  frameCount: number
  duration: number
  /** The original 'fmt ' chunk body, copied unchanged into exports. */
  fmtChunk: Uint8Array
}

const FORMAT_PCM = 1
const FORMAT_FLOAT = 3
const FORMAT_EXTENSIBLE = 0xfffe

/** Reads chunk headers from the start of the file. Headers before the data chunk are small, so 1 MB is plenty. */
export async function parseWav(blob: Blob): Promise<WavInfo> {
  const head = await readBytes(blob, 0, Math.min(blob.size, 1024 * 1024))
  return parseWavHeader(head, blob.size)
}

export function parseWavHeader(head: Uint8Array, fileSize: number): WavInfo {
  const view = new DataView(head.buffer, head.byteOffset, head.byteLength)
  const riff = ascii(head, 0, 4)
  if ((riff !== 'RIFF' && riff !== 'RF64') || ascii(head, 8, 4) !== 'WAVE') {
    throw new Error('This is not a valid WAV file.')
  }

  let fmt: Fmt | null = null
  let rf64DataSize: number | null = null
  let p = 12
  while (p + 8 <= head.length) {
    const id = ascii(head, p, 4)
    const size = view.getUint32(p + 4, true)
    const body = p + 8
    if (id === 'ds64') {
      rf64DataSize = Number(view.getBigUint64(body + 8, true))
    } else if (id === 'fmt ') {
      let format = view.getUint16(body, true)
      if (format === FORMAT_EXTENSIBLE && size >= 40) format = view.getUint16(body + 24, true)
      fmt = {
        format,
        channels: view.getUint16(body + 2, true),
        sampleRate: view.getUint32(body + 4, true),
        blockAlign: view.getUint16(body + 12, true),
        bits: view.getUint16(body + 14, true),
        raw: head.slice(body, body + size),
      }
    } else if (id === 'data') {
      if (!fmt) throw new Error('This WAV file has no format chunk before its audio.')
      return buildInfo(fmt, body, size, rf64DataSize, fileSize)
    }
    p = body + size + (size & 1) // chunks are padded to even length
  }
  throw new Error('This WAV file has no audio data chunk.')
}

interface Fmt {
  format: number
  channels: number
  sampleRate: number
  blockAlign: number
  bits: number
  raw: Uint8Array
}

function buildInfo(
  fmt: Fmt,
  dataOffset: number,
  declaredSize: number,
  rf64DataSize: number | null,
  fileSize: number,
): WavInfo {
  let format: WavSampleFormat
  if (fmt.format === FORMAT_PCM && [8, 16, 24, 32].includes(fmt.bits)) format = 'int'
  else if (fmt.format === FORMAT_FLOAT && fmt.bits === 32) format = 'float'
  else throw new Error(`This WAV uses an unsupported sample format (code ${fmt.format}, ${fmt.bits}-bit).`)
  if (fmt.channels < 1 || fmt.sampleRate < 1) throw new Error('This WAV file has an invalid header.')

  const blockAlign = fmt.blockAlign || (fmt.channels * fmt.bits) / 8
  // 0xFFFFFFFF means "see ds64" (RF64) or "unknown" (streamed recordings). Never trust a size past the file's end.
  let size = declaredSize === 0xffffffff && rf64DataSize !== null ? rf64DataSize : declaredSize
  const available = fileSize - dataOffset
  if (size === 0 || size === 0xffffffff || size > available) size = available
  size -= size % blockAlign
  const frameCount = size / blockAlign
  return {
    format,
    channels: fmt.channels,
    sampleRate: fmt.sampleRate,
    bitsPerSample: fmt.bits,
    blockAlign,
    dataOffset,
    dataSize: size,
    frameCount,
    duration: frameCount / fmt.sampleRate,
    fmtChunk: fmt.raw,
  }
}

/**
 * Converts raw little-endian sample bytes (a whole number of frames) to
 * per-channel floats in [-1, 1]. Used for waveform peaks.
 */
export function decodePcm(bytes: Uint8Array, info: WavInfo): Float32Array[] {
  const { channels, blockAlign, bitsPerSample, format } = info
  const frames = Math.floor(bytes.length / blockAlign)
  const out = Array.from({ length: channels }, () => new Float32Array(frames))
  const bytesPerSample = bitsPerSample / 8
  // Copy so the typed-array views below start on an aligned offset.
  const buf = bytes.byteOffset % 4 === 0 ? bytes.buffer : bytes.slice().buffer
  const base = bytes.byteOffset % 4 === 0 ? bytes.byteOffset : 0

  if (format === 'float') {
    const s = new Float32Array(buf, base, frames * channels)
    for (let f = 0; f < frames; f++) for (let c = 0; c < channels; c++) out[c][f] = s[f * channels + c]
  } else if (bitsPerSample === 16) {
    const s = new Int16Array(buf, base, frames * channels)
    for (let f = 0; f < frames; f++) for (let c = 0; c < channels; c++) out[c][f] = s[f * channels + c] / 32768
  } else if (bitsPerSample === 32) {
    const s = new Int32Array(buf, base, frames * channels)
    for (let f = 0; f < frames; f++) for (let c = 0; c < channels; c++) out[c][f] = s[f * channels + c] / 2147483648
  } else if (bitsPerSample === 8) {
    for (let f = 0; f < frames; f++)
      for (let c = 0; c < channels; c++) out[c][f] = (bytes[f * blockAlign + c] - 128) / 128
  } else {
    // 24-bit
    for (let f = 0; f < frames; f++) {
      for (let c = 0; c < channels; c++) {
        const i = f * blockAlign + c * bytesPerSample
        const v = bytes[i] | (bytes[i + 1] << 8) | (bytes[i + 2] << 24 >> 8)
        out[c][f] = v / 8388608
      }
    }
  }
  return out
}
