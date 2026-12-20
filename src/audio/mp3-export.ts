import { readBytes } from './blob-reader'
import { crc16 } from './crc16'
import { parseFrameHeader, parseInfoFrame, sideInfoLength, type Mp3FrameHeader, type Mp3Index } from './mp3'
import { DECODER_DELAY, mp3StartSkip } from './mp3-decode'

/**
 * Cuts an MP3 without re-encoding, so there's no quality loss.
 *
 * Audio is copied in whole frames (1152 samples, ~26 ms). To make the cut
 * land on the exact sample anyway, the output starts with a new Info/Xing
 * frame carrying a LAME tag whose "encoder delay" and "padding" tell the
 * player how many samples to skip at the start and drop at the end. Gapless
 * players (Apple Music, browsers, ffmpeg-based software) play exactly the
 * selection; others play whole frames, starting up to a few frames early.
 *
 * An MP3 frame can borrow up to 511 bytes from the frames before it (the bit
 * reservoir), and the decoder's filters need the previous frame to warm up.
 * So we also copy one or two frames before the cut ("preroll") and include
 * them in the encoder delay, which keeps the start clean. At low bitrates a
 * frame can borrow from four or more frames back, more than the delay field
 * can skip; then we instead insert one silent "carrier" frame holding the
 * 511 reservoir bytes before the preroll, so one preroll frame is enough.
 *
 * The output Blob references the original file, so nothing is copied into
 * memory and the original is never changed. ID3 tags are not copied (see
 * CLAUDE.md: a copied iTunes gapless tag would override ours).
 */

/** The LAME tag's delay and padding fields are 12 bits. */
const MAX_DELAY = 4095
/** Most frames copied before the cut without a carrier frame. */
const MAX_PREROLL = 2
/** How far back to look for borrowed bytes before giving up and using a carrier frame. */
const MAX_SEARCH = 8
const LAME_TAG_LENGTH = 36
/** Xing/Info section with all four fields: tag, flags, frames, bytes, 100-byte TOC, quality. */
const XING_LENGTH = 4 + 4 + 4 + 4 + 100 + 4

export interface Mp3CutPlan {
  /** First frame copied (preroll included) and the frame after the last one copied. */
  firstFrame: number
  endFrame: number
  preroll: number
  /** Whether a silent carrier frame holding the bit reservoir comes before the copied frames. */
  carrier: boolean
  encoderDelay: number
  encoderPadding: number
  /** Samples a gapless player will play. */
  samples: number
}

export interface Mp3Cut {
  blob: Blob
  plan: Mp3CutPlan
}

export async function cutMp3(file: Blob, index: Mp3Index, startSec: number, endSec: number): Promise<Mp3Cut> {
  const plan = await planMp3Cut(file, index, startSec, endSec)
  const audioStart = index.frameOffsets[plan.firstFrame]
  const audioEnd = plan.endFrame < index.frameCount ? index.frameOffsets[plan.endFrame] : index.audioEnd
  const carrier = plan.carrier ? await buildCarrierFrame(file, index, plan.firstFrame) : new Uint8Array(0)
  const infoFrame = await buildInfoFrame(file, index, plan, carrier.length, audioEnd - audioStart)
  const parts: BlobPart[] = [infoFrame as BlobPart, carrier as BlobPart, file.slice(audioStart, audioEnd)]
  return { blob: new Blob(parts, { type: 'audio/mpeg' }), plan }
}

export async function planMp3Cut(file: Blob, index: Mp3Index, startSec: number, endSec: number): Promise<Mp3CutPlan> {
  const { sampleRate: sr, samplesPerFrame: spf, frameCount } = index
  const skip = mp3StartSkip(index)
  const totalSamples = Math.round(index.duration * sr)
  const start = clampInt(Math.round(startSec * sr), 0, totalSamples - 1)
  const end = clampInt(Math.round(endSec * sr), start + 1, totalSamples)

  // In decoded-stream positions, frame k holds samples [k*spf, (k+1)*spf), and timeline sample t is at t + skip.
  const startFrame = clampInt(Math.floor((start + skip) / spf), 0, frameCount - 1)
  const endFrame = clampInt(Math.ceil((end + skip) / spf), startFrame + 1, frameCount)
  const needed = await prerollFrames(file, index, startFrame)
  const carrier = needed > MAX_PREROLL
  const preroll = carrier ? 1 : needed
  const firstFrame = startFrame - preroll
  const carrierSamples = carrier ? spf : 0

  // A gapless decoder skips delay + 529 samples, and drops padding - 529 at the end.
  const lead = carrierSamples + start + skip - firstFrame * spf
  const encoderDelay = clampInt(lead - DECODER_DELAY, 0, MAX_DELAY)
  const decoded = carrierSamples + (endFrame - firstFrame) * spf
  const encoderPadding = clampInt(decoded - encoderDelay - (end - start), 0, MAX_DELAY)
  return {
    firstFrame,
    endFrame,
    preroll,
    carrier,
    encoderDelay,
    encoderPadding,
    samples: decoded - encoderDelay - encoderPadding,
  }
}

/**
 * Frames to copy before `frame` so it decodes cleanly: enough for its own
 * borrowed bits, plus the frame before it (for the decoder's filters) with
 * enough frames for that frame's borrowed bits. Infinity if they reach back
 * further than MAX_SEARCH frames.
 */
async function prerollFrames(file: Blob, index: Mp3Index, frame: number): Promise<number> {
  if (frame === 0) return 0
  const own = await framesBorrowedFrom(file, index, frame)
  const previous = frame >= 2 ? await framesBorrowedFrom(file, index, frame - 1) : 0
  return Math.max(own, 1 + previous)
}

/** How many earlier frames hold bits that `frame` borrows (its main_data_begin). */
async function framesBorrowedFrom(file: Blob, index: Mp3Index, frame: number): Promise<number> {
  const h = await headerAt(file, index, frame)
  if (!h) return Infinity
  const head = await readBytes(file, index.frameOffsets[frame], index.frameOffsets[frame] + 8)
  const p = h.hasCrc ? 6 : 4
  const mainDataBegin = h.version === 1 ? (head[p] << 1) | (head[p + 1] >> 7) : head[p]
  let available = 0
  let n = 0
  while (available < mainDataBegin && n < frame && n < MAX_SEARCH) {
    n++
    const prev = await headerAt(file, index, frame - n)
    if (!prev) return Infinity
    available += mainDataLength(prev)
  }
  // Running out of frames at the start of the file is fine: nothing earlier exists to borrow from.
  return available >= mainDataBegin || n === frame ? n : Infinity
}

/** Bytes of main data (the reservoir-able part) in a frame: everything after header, CRC, and side info. */
const mainDataLength = (h: Mp3FrameHeader) => h.frameLength - 4 - (h.hasCrc ? 2 : 0) - sideInfoLength(h)

/**
 * A frame that decodes to silence (side info all zero: nothing of its own to
 * play) but whose main data area ends with the reservoir bytes that come
 * before `firstFrame` in the original, so the copied frames can borrow them.
 */
async function buildCarrierFrame(file: Blob, index: Mp3Index, firstFrame: number): Promise<Uint8Array> {
  const firstAudio = await readBytes(file, index.frameOffsets[0], index.frameOffsets[0] + 4)
  const h0 = parseFrameHeader(firstAudio, 0)!
  const reach = h0.version === 1 ? 511 : 255 // largest main_data_begin
  const base = firstAudio.slice()
  base[3] &= 0xcf // mode extension 0
  const header = headerWithRoom(base, h0, 4 + sideInfoLength(h0) + reach)
  const h = parseFrameHeader(header, 0)!
  const frame = new Uint8Array(h.frameLength)
  frame.set(header)

  // Collect the main data of the frames before firstFrame, newest last, until we have `reach` bytes.
  const chunks: Uint8Array[] = []
  let have = 0
  for (let k = firstFrame - 1; k >= 0 && have < reach; k--) {
    const fh = await headerAt(file, index, k)
    if (!fh) break
    const dataStart = index.frameOffsets[k] + 4 + (fh.hasCrc ? 2 : 0) + sideInfoLength(fh)
    const dataEnd = index.frameOffsets[k] + fh.frameLength
    chunks.unshift(await readBytes(file, Math.max(dataStart, dataEnd - (reach - have)), dataEnd))
    have += chunks[0].length
  }
  let p = frame.length
  for (let i = chunks.length - 1; i >= 0; i--) {
    p -= chunks[i].length
    frame.set(chunks[i], p)
  }
  return frame
}

async function headerAt(file: Blob, index: Mp3Index, frame: number): Promise<Mp3FrameHeader | null> {
  const off = index.frameOffsets[frame]
  return parseFrameHeader(await readBytes(file, off, off + 4), 0)
}

/**
 * The output's first frame: an Info (CBR) or Xing (VBR) header with frame
 * count, byte count and seek table for the cut, followed by a LAME tag with
 * the cut's delay and padding. Based on the original's info frame when it
 * has one, so encoder details carry over.
 */
async function buildInfoFrame(
  file: Blob,
  index: Mp3Index,
  plan: Mp3CutPlan,
  carrierBytes: number,
  copiedBytes: number,
): Promise<Uint8Array> {
  let template: Uint8Array | null = null
  let lameTemplate: Uint8Array | null = null
  if (index.infoFrameRange) {
    template = await readBytes(file, index.infoFrameRange[0], index.infoFrameRange[1])
    const h = parseFrameHeader(template, 0)
    const info = h && parseInfoFrame(template, h)
    if (info?.lameOffset != null) lameTemplate = template.slice(info.lameOffset, info.lameOffset + LAME_TAG_LENGTH)
  }
  const firstAudio = await readBytes(file, index.frameOffsets[0], index.frameOffsets[0] + 4)
  const base = parseFrameHeader(template ?? firstAudio, 0) ? (template ?? firstAudio) : firstAudio
  const header = parseFrameHeader(base, 0)!

  const xingAt = 4 + sideInfoLength(header)
  const lameAt = xingAt + XING_LENGTH
  const needed = lameAt + LAME_TAG_LENGTH
  const headerBytes = headerWithRoom(base.slice(0, 4), header, needed)
  const frameLength = parseFrameHeader(headerBytes, 0)!.frameLength
  const frame = new Uint8Array(frameLength)
  frame.set(headerBytes)

  const frames = plan.endFrame - plan.firstFrame + (plan.carrier ? 1 : 0)
  const totalBytes = frameLength + carrierBytes + copiedBytes
  const vbr = isVbr(index, plan)
  const v = new DataView(frame.buffer)
  writeAscii(frame, xingAt, vbr ? 'Xing' : 'Info')
  v.setUint32(xingAt + 4, 0x0f) // frames, bytes, TOC, and quality present
  v.setUint32(xingAt + 8, frames)
  v.setUint32(xingAt + 12, totalBytes)
  frame.set(seekTable(index, plan, frameLength + carrierBytes, totalBytes), xingAt + 16)
  v.setUint32(xingAt + 116, 0)

  const lame = lameTemplate ?? defaultLameTag(vbr, header.bitrateKbps)
  frame.set(lame, lameAt)
  frame[lameAt + 21] = plan.encoderDelay >> 4
  frame[lameAt + 22] = ((plan.encoderDelay & 0x0f) << 4) | (plan.encoderPadding >> 8)
  frame[lameAt + 23] = plan.encoderPadding & 0xff
  v.setUint32(lameAt + 28, totalBytes) // music length, info frame included
  v.setUint16(lameAt + 32, 0) // music CRC: not computed (would mean reading the whole cut); players don't check it
  v.setUint16(lameAt + 34, crc16(frame, 0, lameAt + 34)) // tag CRC: everything before it
  return frame
}

/** The header with its CRC flag cleared, and a larger bitrate if needed so the frame fits the tags. */
function headerWithRoom(bytes: Uint8Array, h: Mp3FrameHeader, needed: number): Uint8Array {
  const out = bytes.slice()
  out[1] |= 1 // no CRC
  out[2] &= ~0x02 // no padding
  for (let idx = out[2] >> 4; idx <= 14; idx++) {
    out[2] = (out[2] & 0x0f) | (idx << 4)
    const fh = parseFrameHeader(out, 0)
    if (fh && fh.frameLength >= needed && fh.sampleRate === h.sampleRate) return out
  }
  throw new Error('Could not build the MP3 header frame for this file.')
}

/** VBR if frame sizes vary by more than the one padding byte CBR allows. */
function isVbr(index: Mp3Index, plan: Mp3CutPlan): boolean {
  const offs = index.frameOffsets
  let min = Infinity
  let max = 0
  const last = Math.min(plan.endFrame, index.frameCount - 1)
  for (let k = plan.firstFrame; k < last; k++) {
    const len = offs[k + 1] - offs[k]
    if (len < min) min = len
    if (len > max) max = len
  }
  return max - min > 1
}

/** Xing seek table: for each 1% of the duration, the byte position as a fraction of the file (0–255). */
function seekTable(index: Mp3Index, plan: Mp3CutPlan, prefixBytes: number, totalBytes: number): Uint8Array {
  const toc = new Uint8Array(100)
  const frames = plan.endFrame - plan.firstFrame
  const base = index.frameOffsets[plan.firstFrame]
  for (let i = 0; i < 100; i++) {
    const k = plan.firstFrame + Math.min(frames - 1, Math.floor((i / 100) * frames))
    const pos = prefixBytes + index.frameOffsets[k] - base
    toc[i] = Math.min(255, Math.floor((pos / totalBytes) * 256))
  }
  return toc
}

/** A minimal LAME tag for files whose original had none. */
function defaultLameTag(vbr: boolean, kbps: number): Uint8Array {
  const tag = new Uint8Array(LAME_TAG_LENGTH)
  writeAscii(tag, 0, 'LAME3.100')
  tag[9] = vbr ? 0x04 : 0x01 // tag revision 0; VBR method (1 = CBR, 4 = VBR)
  tag[20] = Math.min(255, kbps)
  return tag
}

function writeAscii(out: Uint8Array, at: number, s: string) {
  for (let i = 0; i < s.length; i++) out[at + i] = s.charCodeAt(i)
}

const clampInt = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n))
