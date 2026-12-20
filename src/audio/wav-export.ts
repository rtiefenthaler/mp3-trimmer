import type { WavInfo } from './wav'

/**
 * Cuts a WAV without decoding: a new header plus the selected byte range of
 * the original, sample-accurate. The output is a Blob that references the
 * original file, so nothing is copied into memory and the original is never
 * changed. Outputs over 4 GB are written as RF64.
 */

export interface WavCut {
  blob: Blob
  /** First and last (exclusive) sample frame copied. */
  startFrame: number
  endFrame: number
}

export function cutWav(file: Blob, info: WavInfo, startSec: number, endSec: number): WavCut {
  const startFrame = clampInt(Math.round(startSec * info.sampleRate), 0, info.frameCount - 1)
  const endFrame = clampInt(Math.round(endSec * info.sampleRate), startFrame + 1, info.frameCount)
  const dataSize = (endFrame - startFrame) * info.blockAlign
  const dataStart = info.dataOffset + startFrame * info.blockAlign
  const parts: BlobPart[] = [
    wavHeader(info.fmtChunk, dataSize, endFrame - startFrame) as BlobPart,
    file.slice(dataStart, dataStart + dataSize),
  ]
  if (dataSize % 2) parts.push(new Uint8Array(1) as BlobPart) // chunks are padded to an even length
  return { blob: new Blob(parts, { type: 'audio/wav' }), startFrame, endFrame }
}

const MAX_U32 = 0xffffffff

/** RIFF header with the original format chunk and a data chunk header of `dataSize` bytes. */
export function wavHeader(fmtChunk: Uint8Array, dataSize: number, frameCount: number): Uint8Array {
  const fmtSize = fmtChunk.length + (fmtChunk.length % 2)
  const dataPadded = dataSize + (dataSize % 2)
  const riffSize = 4 + (8 + fmtSize) + 8 + dataPadded
  const rf64 = riffSize > MAX_U32
  const ds64Size = rf64 ? 8 + 28 : 0
  const out = new Uint8Array(12 + ds64Size + 8 + fmtSize + 8)
  const v = new DataView(out.buffer)
  let p = 0
  const id = (s: string) => {
    for (let i = 0; i < 4; i++) out[p + i] = s.charCodeAt(i)
    p += 4
  }
  const u32 = (n: number) => {
    v.setUint32(p, n, true)
    p += 4
  }
  const u64 = (n: number) => {
    v.setBigUint64(p, BigInt(n), true)
    p += 8
  }

  id(rf64 ? 'RF64' : 'RIFF')
  u32(rf64 ? MAX_U32 : riffSize + ds64Size)
  id('WAVE')
  if (rf64) {
    id('ds64')
    u32(28)
    u64(riffSize + ds64Size)
    u64(dataSize)
    u64(frameCount)
    u32(0) // no table entries
  }
  id('fmt ')
  u32(fmtChunk.length)
  out.set(fmtChunk, p)
  p += fmtSize
  id('data')
  u32(rf64 ? MAX_U32 : dataSize)
  return out
}

const clampInt = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n))
