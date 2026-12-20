import { describe, expect, it } from 'vitest'
import { crc16 } from '../crc16'
import { suggestExportName, timeToken } from '../filename'
import { parseFrameHeader, parseInfoFrame, scanMp3 } from '../mp3'
import { cutMp3, planMp3Cut } from '../mp3-export'
import { parseWav, parseWavHeader } from '../wav'
import { cutWav, wavHeader } from '../wav-export'
import { blob, concat, id3v2, infoFrame, mp3Frame, wav } from './fixtures'

const bytesOf = async (b: Blob) => new Uint8Array(await b.arrayBuffer())

describe('cutWav', () => {
  it('copies exactly the selected samples under a fresh header', async () => {
    const src = wav({ channels: 2, sampleRate: 1000, bits: 16, frames: 1000 })
    // Number each sample frame so we can see which ones were copied.
    const info0 = parseWavHeader(src, src.length)
    const dv = new DataView(src.buffer)
    for (let f = 0; f < 1000; f++) dv.setInt16(info0.dataOffset + f * 4, f, true)
    const info = await parseWav(blob(src))
    const cut = cutWav(blob(src), info, 0.25, 0.5)
    const out = await bytesOf(cut.blob)
    const outInfo = parseWavHeader(out, out.length)
    expect(outInfo).toMatchObject({ channels: 2, sampleRate: 1000, bitsPerSample: 16, frameCount: 250 })
    const odv = new DataView(out.buffer)
    expect(odv.getInt16(outInfo.dataOffset, true)).toBe(250)
    expect(odv.getInt16(outInfo.dataOffset + 249 * 4, true)).toBe(499)
    expect(out.length).toBe(outInfo.dataOffset + 250 * 4)
  })

  it('pads an odd-length data chunk and keeps the RIFF size consistent', async () => {
    const src = wav({ channels: 1, sampleRate: 1000, bits: 24, frames: 100 })
    const cut = cutWav(blob(src), await parseWav(blob(src)), 0, 0.011) // 11 frames x 3 bytes = 33
    const out = await bytesOf(cut.blob)
    expect(out.length % 2).toBe(0)
    expect(new DataView(out.buffer).getUint32(4, true)).toBe(out.length - 8)
  })

  it('writes RF64 when the output is over 4 GB', () => {
    const fmt = parseWavHeader(wav({ channels: 2, sampleRate: 48000, bits: 24, frames: 1 }), 1e9).fmtChunk
    const h = wavHeader(fmt, 6e9, 1e9)
    const v = new DataView(h.buffer)
    expect(String.fromCharCode(...h.slice(0, 4))).toBe('RF64')
    expect(String.fromCharCode(...h.slice(12, 16))).toBe('ds64')
    expect(Number(v.getBigUint64(28, true))).toBe(6e9)
    const parsed = parseWavHeader(h, h.length + 6e9)
    expect(parsed.dataSize).toBe(6e9)
  })
})

describe('cutMp3', () => {
  // 200 frames of 1152 samples after an Info frame with delay 576 and padding 576.
  const make = () => blob(concat(id3v2(300), infoFrame(576, 576), ...Array.from({ length: 200 }, () => mp3Frame(14))))

  it('writes an Info frame whose delay and padding give exactly the selected length', async () => {
    const file = make()
    const index = await scanMp3(file)
    const start = 1.0
    const end = 3.5
    const cut = await cutMp3(file, index, start, end)
    const out = await bytesOf(cut.blob)
    const h = parseFrameHeader(out, 0)!
    const info = parseInfoFrame(out, h)!
    expect(info.kind).toBe('Info')
    expect(info.encoderDelay).toBe(cut.plan.encoderDelay)
    expect(info.encoderPadding).toBe(cut.plan.encoderPadding)
    const expected = Math.round(end * 44100) - Math.round(start * 44100)
    expect(cut.plan.samples).toBe(expected)
    // Reading the cut back gives the selection's exact length.
    const back = await scanMp3(cut.blob)
    expect(back.frameCount).toBe(cut.plan.endFrame - cut.plan.firstFrame)
    expect(Math.round(back.duration * 44100)).toBe(expected)
  })

  it('has a valid LAME tag checksum and correct frame and byte counts', async () => {
    const file = make()
    const cut = await cutMp3(file, await scanMp3(file), 0.5, 2)
    const out = await bytesOf(cut.blob)
    const lameAt = 36 + 120
    const v = new DataView(out.buffer)
    expect(v.getUint16(lameAt + 34)).toBe(crc16(out, 0, lameAt + 34))
    expect(v.getUint32(36 + 8)).toBe(cut.plan.endFrame - cut.plan.firstFrame)
    expect(v.getUint32(36 + 12)).toBe(out.length)
    expect(String.fromCharCode(...out.slice(lameAt, lameAt + 9))).toBe('LAME3.100')
  })

  it('copies at least one frame before the cut, and none before the start of the file', async () => {
    const file = make()
    const index = await scanMp3(file)
    const mid = await planMp3Cut(file, index, 2, 3)
    expect(mid.preroll).toBeGreaterThanOrEqual(1)
    expect(mid.encoderDelay).toBeLessThanOrEqual(4095)
    const atStart = await planMp3Cut(file, index, 0, 1)
    expect(atStart.firstFrame).toBe(0)
    expect(atStart.encoderDelay).toBe(576) // the original's own delay
  })

  it('reaches the very end of the file', async () => {
    const file = make()
    const index = await scanMp3(file)
    const plan = await planMp3Cut(file, index, index.duration - 1, index.duration)
    expect(plan.endFrame).toBe(index.frameCount)
    expect(plan.samples).toBe(44100)
  })

  it('uses a silent carrier frame when low-bitrate frames borrow from far back', async () => {
    // 48 kbps frames (156 bytes, 120 of main data) that each borrow 500 bytes: four frames back.
    // Each frame's main data is filled with its own number, so we can see which bytes were carried.
    const frames = Array.from({ length: 60 }, (_, k) => {
      const f = mp3Frame(3)
      f[4] = 500 >> 1 // main_data_begin = 500 (9 bits)
      f.fill(k, 36)
      return f
    })
    const file = blob(concat(infoFrame(576, 576), ...frames))
    const index = await scanMp3(file)
    const cut = await cutMp3(file, index, 0.6, 1.0)
    expect(cut.plan.carrier).toBe(true)
    expect(cut.plan.preroll).toBe(1)
    const out = await bytesOf(cut.blob)
    const info = parseFrameHeader(out, 0)!
    const carrier = out.slice(info.frameLength, info.frameLength + parseFrameHeader(out, info.frameLength)!.frameLength)
    expect(Array.from(carrier.slice(4, 36)).every((b) => b === 0)).toBe(true) // silent: side info all zero
    // Its last 511 bytes are the main data just before the first copied frame: frames first-5 .. first-1.
    const first = cut.plan.firstFrame
    const tail = carrier.slice(carrier.length - 511)
    expect(tail[tail.length - 1]).toBe(first - 1)
    expect(tail[tail.length - 120]).toBe(first - 1)
    expect(tail[tail.length - 121]).toBe(first - 2)
    expect(tail[0]).toBe(first - 5)
    // The length still comes out exact.
    const back = await scanMp3(cut.blob)
    expect(Math.round(back.duration * 44100)).toBe(Math.round(1.0 * 44100) - Math.round(0.6 * 44100))
  })

  it('builds its own Info frame when the original has none', async () => {
    const file = blob(concat(...Array.from({ length: 100 }, () => mp3Frame(9))))
    const cut = await cutMp3(file, await scanMp3(file), 0.3, 1.2)
    const back = await scanMp3(cut.blob)
    expect(back.info?.kind).toBe('Info')
    expect(Math.round(back.duration * 44100)).toBe(Math.round(1.2 * 44100) - Math.round(0.3 * 44100))
  })
})

describe('crc16', () => {
  it('matches the standard CRC-16/ARC check value', () => {
    expect(crc16(new TextEncoder().encode('123456789'))).toBe(0xbb3d)
  })
})

describe('export names', () => {
  it('formats times like the PRD example, with hours for long files', () => {
    expect(timeToken(750)).toBe('12m30s')
    expect(timeToken(1085.9)).toBe('18m05s')
    expect(timeToken(3725)).toBe('1h02m05s')
    expect(timeToken(1439.9996)).toBe('24m00s') // shown on screen as 24:00.000
    expect(timeToken(1439.9994)).toBe('23m59s') // shown as 23:59.999
    expect(suggestExportName('Radio Show.mp3', 750, 1085, 'mp3')).toBe('Radio Show_trim_12m30s-18m05s.mp3')
    expect(suggestExportName('set.final.wav', 0, 59.9, 'wav')).toBe('set.final_trim_0m00s-0m59s.wav')
  })
})
