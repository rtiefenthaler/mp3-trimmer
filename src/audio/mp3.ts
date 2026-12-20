import { ascii, BlobReader } from './blob-reader'

/**
 * MP3 (MPEG-1/2/2.5 Layer III) frame scanning. Builds an index of every audio
 * frame's byte offset without decoding, so we know the exact duration, can
 * decode any time range in chunks, and (slice 4) can cut on frame boundaries.
 */

export interface Mp3FrameHeader {
  /** 1, 2, or 2.5 */
  version: number
  bitrateKbps: number
  sampleRate: number
  channels: 1 | 2
  /** Total frame size in bytes, header included. */
  frameLength: number
  samplesPerFrame: number
  hasCrc: boolean
}

const BITRATES_V1 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320]
const BITRATES_V2 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160]
const SAMPLE_RATES: Record<number, number[]> = {
  1: [44100, 48000, 32000],
  2: [22050, 24000, 16000],
  2.5: [11025, 12000, 8000],
}

/** Parses a Layer III frame header at bytes[i]. Returns null if it isn't one. */
export function parseFrameHeader(bytes: Uint8Array, i: number): Mp3FrameHeader | null {
  if (i + 4 > bytes.length) return null
  const b1 = bytes[i + 1]
  const b2 = bytes[i + 2]
  if (bytes[i] !== 0xff || (b1 & 0xe0) !== 0xe0) return null
  const versionBits = (b1 >> 3) & 3
  if (versionBits === 1) return null // reserved
  if (((b1 >> 1) & 3) !== 1) return null // not Layer III
  const version = versionBits === 3 ? 1 : versionBits === 2 ? 2 : 2.5
  const bitrateIndex = b2 >> 4
  const srIndex = (b2 >> 2) & 3
  if (bitrateIndex === 0 || bitrateIndex === 15 || srIndex === 3) return null // free-format or invalid
  const bitrateKbps = (version === 1 ? BITRATES_V1 : BITRATES_V2)[bitrateIndex]
  const sampleRate = SAMPLE_RATES[version][srIndex]
  const padding = (b2 >> 1) & 1
  const samplesPerFrame = version === 1 ? 1152 : 576
  const frameLength = Math.floor(((samplesPerFrame / 8) * bitrateKbps * 1000) / sampleRate) + padding
  return {
    version,
    bitrateKbps,
    sampleRate,
    channels: bytes[i + 3] >> 6 === 3 ? 1 : 2,
    frameLength,
    samplesPerFrame,
    hasCrc: (b1 & 1) === 0,
  }
}

/** Size of an ID3v2 tag at the start of the data, or 0 if none. */
export function id3v2Size(bytes: Uint8Array): number {
  if (bytes.length < 10 || ascii(bytes, 0, 3) !== 'ID3') return 0
  const size = ((bytes[6] & 0x7f) << 21) | ((bytes[7] & 0x7f) << 14) | ((bytes[8] & 0x7f) << 7) | (bytes[9] & 0x7f)
  const hasFooter = (bytes[5] & 0x10) !== 0
  return 10 + size + (hasFooter ? 10 : 0)
}

export interface InfoFrame {
  /** 'Xing' (VBR), 'Info' (CBR), or 'VBRI' */
  kind: string
  /** Encoder delay and padding in samples, from the LAME tag, if present. */
  encoderDelay: number
  encoderPadding: number
  /** Where the 36-byte LAME tag starts within the frame, or null if there isn't one. */
  lameOffset: number | null
}

/** Bytes of side information after the header (and CRC) in a Layer III frame. */
export function sideInfoLength(h: Pick<Mp3FrameHeader, 'version' | 'channels'>): number {
  return h.version === 1 ? (h.channels === 1 ? 17 : 32) : h.channels === 1 ? 9 : 17
}

/**
 * Detects a Xing/Info/VBRI header frame: a first frame that holds metadata,
 * not audio. `frame` must hold the whole frame.
 */
export function parseInfoFrame(frame: Uint8Array, h: Mp3FrameHeader): InfoFrame | null {
  const xingAt = 4 + sideInfoLength(h)
  const tag = ascii(frame, xingAt, 4)
  if (tag === 'Xing' || tag === 'Info') {
    const flags = (frame[xingAt + 4] << 24) | (frame[xingAt + 5] << 16) | (frame[xingAt + 6] << 8) | frame[xingAt + 7]
    let p = xingAt + 8
    if (flags & 1) p += 4 // frame count
    if (flags & 2) p += 4 // byte count
    if (flags & 4) p += 100 // seek table
    if (flags & 8) p += 4 // quality
    let encoderDelay = 0
    let encoderPadding = 0
    let lameOffset: number | null = null
    // LAME tag: 9-byte encoder string, then delay/padding at byte 21 (12 bits each).
    if (p + 36 <= frame.length && /^(LAME|Lavf|Lavc|GOGO|L3.9)/.test(ascii(frame, p, 4))) {
      lameOffset = p
      encoderDelay = (frame[p + 21] << 4) | (frame[p + 22] >> 4)
      encoderPadding = ((frame[p + 22] & 0x0f) << 8) | frame[p + 23]
    }
    return { kind: tag, encoderDelay, encoderPadding, lameOffset }
  }
  if (ascii(frame, 36, 4) === 'VBRI') return { kind: 'VBRI', encoderDelay: 0, encoderPadding: 0, lameOffset: null }
  return null
}

export interface Mp3Index {
  sampleRate: number
  channels: 1 | 2
  samplesPerFrame: number
  /** Byte offset of each audio frame (the info frame is not included). */
  frameOffsets: Float64Array
  frameCount: number
  /** Byte offset just past the last audio frame. */
  audioEnd: number
  info: InfoFrame | null
  /** Byte range of the info frame, if any, so exports can rebuild it. */
  infoFrameRange: [number, number] | null
  /** Playable duration in seconds, with encoder delay and padding removed. */
  duration: number
  /** Number of times the scanner lost sync and had to search for the next frame. */
  resyncs: number
}

/** How many consecutive valid frames are required to accept the first frame. */
const SYNC_CONFIRM_FRAMES = 3

function sameStream(a: Mp3FrameHeader, b: Mp3FrameHeader): boolean {
  return a.version === b.version && a.sampleRate === b.sampleRate
}

/**
 * Scans the whole file frame by frame. Reads in 8 MB windows, so memory stays
 * small even for a multi-hour file.
 */
export async function scanMp3(blob: Blob, onProgress?: (fraction: number) => void): Promise<Mp3Index> {
  const reader = new BlobReader(blob)
  const head = await reader.read(0, 10)
  let pos = id3v2Size(head)

  const first = await findSync(reader, pos)
  if (!first) throw new Error('No MP3 audio frames found in this file.')
  pos = first.pos
  const firstHeader = first.header

  let info: InfoFrame | null = null
  let infoFrameRange: [number, number] | null = null
  const firstFrame = (await reader.read(pos, pos + firstHeader.frameLength)).slice()
  info = parseInfoFrame(firstFrame, firstHeader)
  if (info) {
    infoFrameRange = [pos, pos + firstHeader.frameLength]
    pos += firstHeader.frameLength
  }

  // Estimate capacity from the file size; grow if needed.
  let offsets = new Float64Array(Math.ceil(blob.size / Math.max(1, firstHeader.frameLength)) + 16)
  let count = 0
  let resyncs = 0
  let lastProgress = 0

  while (pos + 4 <= blob.size) {
    const bytes = await reader.read(pos, pos + 4)
    const h = parseFrameHeader(bytes, 0)
    if (h && sameStream(h, firstHeader) && pos + h.frameLength <= blob.size) {
      if (count === offsets.length) {
        const grown = new Float64Array(offsets.length * 2)
        grown.set(offsets)
        offsets = grown
      }
      offsets[count++] = pos
      pos += h.frameLength
    } else {
      // Trailing tags (ID3v1 "TAG", APE) or corruption: look for the next real frame.
      const next = await findSync(reader, pos + 1, firstHeader)
      if (!next) break
      resyncs++
      pos = next.pos
    }
    if (onProgress && pos - lastProgress > 16 * 1024 * 1024) {
      lastProgress = pos
      onProgress(pos / blob.size)
    }
  }
  onProgress?.(1)

  const frameOffsets = offsets.slice(0, count)
  const audioEnd = count > 0 ? pos : 0
  const totalSamples = count * firstHeader.samplesPerFrame
  const trimmed = totalSamples - (info ? info.encoderDelay + info.encoderPadding : 0)
  return {
    sampleRate: firstHeader.sampleRate,
    channels: firstHeader.channels,
    samplesPerFrame: firstHeader.samplesPerFrame,
    frameOffsets,
    frameCount: count,
    audioEnd,
    info,
    infoFrameRange,
    duration: Math.max(0, trimmed) / firstHeader.sampleRate,
    resyncs,
  }
}

/**
 * Finds the next position where a frame header starts and is followed by
 * SYNC_CONFIRM_FRAMES more valid frames, which rules out false syncs in
 * tags or artwork. Gives up after scanning 1 MB.
 */
async function findSync(
  reader: BlobReader,
  from: number,
  like?: Mp3FrameHeader,
): Promise<{ pos: number; header: Mp3FrameHeader } | null> {
  const limit = Math.min(reader.size, from + 1024 * 1024)
  for (let start = from; start < limit; start += 64 * 1024) {
    const end = Math.min(limit, start + 64 * 1024)
    const bytes = (await reader.read(start, end + 3)).slice()
    for (let i = 0; i < end - start; i++) {
      if (bytes[i] !== 0xff) continue
      const h = parseFrameHeader(bytes, i)
      if (!h || (like && !sameStream(h, like))) continue
      if (await confirmChain(reader, start + i, h)) return { pos: start + i, header: h }
    }
  }
  return null
}

async function confirmChain(reader: BlobReader, pos: number, h: Mp3FrameHeader): Promise<boolean> {
  let p = pos + h.frameLength
  for (let n = 0; n < SYNC_CONFIRM_FRAMES; n++) {
    if (p >= reader.size) return n > 0 // a very short file: accept what's there
    const next = parseFrameHeader((await reader.read(p, p + 4)).slice(), 0)
    if (!next || !sameStream(next, h)) return false
    p += next.frameLength
  }
  return true
}
