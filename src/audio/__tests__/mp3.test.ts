import { describe, expect, it } from 'vitest'
import { parseFrameHeader, scanMp3 } from '../mp3'
import { blob, concat, frameLength, id3v2, infoFrame, mp3Frame, mp3Header } from './fixtures'

describe('parseFrameHeader', () => {
  it('reads a 320 kbps MPEG-1 Layer III header', () => {
    const h = parseFrameHeader(mp3Header(14), 0)!
    expect(h).toMatchObject({ version: 1, bitrateKbps: 320, sampleRate: 44100, channels: 2, samplesPerFrame: 1152 })
    expect(h.frameLength).toBe(1044)
  })

  it('adds the padding byte and detects mono', () => {
    const h = parseFrameHeader(mp3Header(9, 1, true), 0)!
    expect(h.frameLength).toBe(frameLength(128, 1))
    expect(h.channels).toBe(1)
  })

  it('rejects non-headers, free-format, and other layers', () => {
    expect(parseFrameHeader(new Uint8Array([0xff, 0xfb, 0x00, 0x00]), 0)).toBeNull() // free format
    expect(parseFrameHeader(new Uint8Array([0xff, 0xfd, 0x90, 0x00]), 0)).toBeNull() // Layer II
    expect(parseFrameHeader(new Uint8Array([0x49, 0x44, 0x33, 0x04]), 0)).toBeNull()
  })
})

describe('scanMp3', () => {
  it('indexes every frame after an ID3 tag and computes duration', async () => {
    const frames = Array.from({ length: 100 }, (_, i) => mp3Frame(14, i % 3 === 0 ? 1 : 0))
    const tag = id3v2(5000)
    const index = await scanMp3(blob(concat(tag, ...frames)))
    expect(index.frameCount).toBe(100)
    expect(index.frameOffsets[0]).toBe(tag.length)
    expect(index.frameOffsets[1]).toBe(tag.length + frames[0].length)
    expect(index.duration).toBeCloseTo((100 * 1152) / 44100, 9)
    expect(index.info).toBeNull()
  })

  it('skips the LAME Info frame and removes encoder delay and padding from the duration', async () => {
    const frames = Array.from({ length: 50 }, () => mp3Frame(14))
    const index = await scanMp3(blob(concat(infoFrame(576, 1000), ...frames)))
    expect(index.info).toMatchObject({ kind: 'Info', encoderDelay: 576, encoderPadding: 1000 })
    expect(index.frameCount).toBe(50)
    expect(index.infoFrameRange).toEqual([0, 1044])
    expect(index.duration).toBeCloseTo((50 * 1152 - 1576) / 44100, 9)
  })

  it('stops at a trailing ID3v1 tag and survives garbage in the middle', async () => {
    const a = Array.from({ length: 20 }, () => mp3Frame(9))
    const b = Array.from({ length: 20 }, () => mp3Frame(9))
    const garbage = new Uint8Array(333).fill(0x55)
    const id3v1 = new Uint8Array(128)
    id3v1.set([0x54, 0x41, 0x47])
    const index = await scanMp3(blob(concat(...a, garbage, ...b, id3v1)))
    expect(index.frameCount).toBe(40)
    expect(index.resyncs).toBeGreaterThanOrEqual(1)
  })

  it('throws a clear error when there is no MP3 audio', async () => {
    await expect(scanMp3(blob(new Uint8Array(5000).fill(7)))).rejects.toThrow(/No MP3 audio frames/)
  })
})

describe('detectKind', () => {
  it('recognises MP3 and WAV by content, and rejects other files clearly', async () => {
    const { detectKind } = await import('../load')
    const { wav } = await import('./fixtures')
    const frames = concat(...Array.from({ length: 5 }, () => mp3Frame(14)))
    expect(await detectKind(blob(frames), 'a.mp3')).toBe('mp3')
    expect(await detectKind(blob(concat(id3v2(100), frames)), 'b.mp3')).toBe('mp3')
    expect(await detectKind(blob(wav({ channels: 1, sampleRate: 8000, bits: 16, frames: 10 })), 'c.wav')).toBe('wav')
    // A lone frame-like byte pattern inside other data is not an MP3.
    const junk = new Uint8Array(2000).fill(0x20)
    junk.set(mp3Header(14), 500)
    await expect(detectKind(blob(junk), 'photo.png')).rejects.toThrow(/doesn't look like an MP3 or WAV/)
    const m4a = new Uint8Array(64)
    m4a.set([...'ftypM4A '].map((c) => c.charCodeAt(0)), 4)
    await expect(detectKind(blob(m4a), 'song.m4a')).rejects.toThrow(/M4A support is coming/)
  })
})
