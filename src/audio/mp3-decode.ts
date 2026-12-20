import { readBytes } from './blob-reader'
import type { Mp3Index } from './mp3'

/**
 * Extra frames decoded before a range and then discarded. An MP3 frame can
 * borrow bits from the frames before it (the "bit reservoir"), so a range's
 * first frame only decodes properly if its predecessors are there too.
 */
const PREROLL_FRAMES = 2
/** The standard MP3 decoder delay, in samples. */
export const DECODER_DELAY = 529

/** Samples to skip at the start of the frame stream so timeline sample 0 is the first real sample. */
export function mp3StartSkip(index: Mp3Index): number {
  return index.info ? index.info.encoderDelay + DECODER_DELAY : 0
}

export interface DecodedRange {
  /** Per-channel samples. */
  channels: Float32Array[]
  /** Timeline position (in samples) of channels[*][0]. May be negative near the start. */
  startSample: number
  /** Decoded length minus expected length, in samples (0 when the decoder behaved). */
  mismatch: number
}

/**
 * Decodes frames [first, last) with the browser's decoder, at the file's own
 * sample rate. Never more than a few tens of seconds at a time.
 */
export async function decodeMp3Frames(
  blob: Blob,
  index: Mp3Index,
  ctx: BaseAudioContext,
  first: number,
  last: number,
): Promise<DecodedRange> {
  const { frameCount, frameOffsets, samplesPerFrame } = index
  first = Math.max(0, first)
  last = Math.min(frameCount, last)
  const preroll = Math.min(PREROLL_FRAMES, first)
  const byteStart = frameOffsets[first - preroll]
  const byteEnd = last < frameCount ? frameOffsets[last] : index.audioEnd
  const bytes = await readBytes(blob, byteStart, byteEnd)
  const audio = await ctx.decodeAudioData(bytes.buffer as ArrayBuffer)

  const expected = (last - first + preroll) * samplesPerFrame
  const mismatch = audio.length - expected
  // If the decoder dropped or added samples, assume they're at the start
  // (the usual case: a frame it couldn't decode), so the end stays aligned.
  const dropAtStart = preroll * samplesPerFrame + mismatch
  const channels: Float32Array[] = []
  for (let ch = 0; ch < audio.numberOfChannels; ch++) {
    channels.push(audio.getChannelData(ch).subarray(Math.max(0, dropAtStart)))
  }
  return {
    channels,
    startSample: first * samplesPerFrame + Math.max(0, -dropAtStart) - mp3StartSkip(index),
    mismatch,
  }
}

/** The frame range covering timeline samples [startSample, endSample). */
export function framesForSamples(index: Mp3Index, startSample: number, endSample: number): [number, number] {
  const skip = mp3StartSkip(index)
  const spf = index.samplesPerFrame
  return [Math.max(0, Math.floor((startSample + skip) / spf)), Math.min(index.frameCount, Math.ceil((endSample + skip) / spf))]
}
