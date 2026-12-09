import { describe, expect, it } from 'vitest'
import { decodePcm, parseWav, parseWavHeader } from '../wav'
import { blob, wav } from './fixtures'

describe('parseWav', () => {
  it('reads format and finds data after other chunks', async () => {
    const bytes = wav({ channels: 2, sampleRate: 44100, bits: 16, frames: 44100 })
    const info = await parseWav(blob(bytes))
    expect(info).toMatchObject({ format: 'int', channels: 2, sampleRate: 44100, bitsPerSample: 16, blockAlign: 4, frameCount: 44100 })
    expect(info.duration).toBe(1)
    expect(info.dataOffset).toBe(bytes.length - 44100 * 4)
  })

  it('clamps a data size that runs past the end of the file (e.g. an interrupted recording)', () => {
    const bytes = wav({ channels: 2, sampleRate: 48000, bits: 24, frames: 1000, dataSizeOverride: 0xffffffff })
    const info = parseWavHeader(bytes, bytes.length)
    expect(info.frameCount).toBe(1000)
  })

  it('rejects files that are not WAV', () => {
    expect(() => parseWavHeader(new Uint8Array(64), 64)).toThrow(/not a valid WAV/)
  })
})

describe('decodePcm', () => {
  it('converts 16-bit and 24-bit samples to floats', () => {
    const b16 = new Uint8Array([0x00, 0x80, 0xff, 0x7f]) // -32768, 32767 (one stereo frame)
    const info16 = { format: 'int', channels: 2, bitsPerSample: 16, blockAlign: 4 } as const
    const [l, r] = decodePcm(b16, info16 as never)
    expect(l[0]).toBe(-1)
    expect(r[0]).toBeCloseTo(1, 4)

    const b24 = new Uint8Array([0x00, 0x00, 0x80, 0x00, 0x00, 0x40]) // -1.0, +0.5 (mono)
    const [m] = decodePcm(b24, { format: 'int', channels: 1, bitsPerSample: 24, blockAlign: 3 } as never)
    expect(Array.from(m)).toEqual([-1, 0.5])
  })
})
