/**
 * Optional end-to-end export checks on real files, decoded with ffmpeg (a
 * gapless decoder, like Apple Music). Skipped unless TRIMMER_AUDIO_DIR is set:
 *   TRIMMER_AUDIO_DIR=~/Music/test npm test
 * For each .mp3/.wav there, cuts a few selections and checks that the cut
 * decodes to exactly the selected number of samples, and (for selections in
 * the first ten minutes) that its samples are identical to the same stretch
 * of the original.
 */
import { execFileSync, execSync } from 'node:child_process'
import { createWriteStream, mkdtempSync, openAsBlob, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { ReadableStream as WebReadableStream } from 'node:stream/web'
import { describe, expect, it } from 'vitest'
import { exportSelection } from '../export'
import type { LoadedAudio } from '../load'
import { scanMp3 } from '../mp3'
import { parseWav } from '../wav'

const dir = process.env.TRIMMER_AUDIO_DIR
const files = dir ? readdirSync(dir).filter((f) => /\.(mp3|wav)$/i.test(f)) : []
const out = dir ? mkdtempSync(join(tmpdir(), 'trimmer-export-')) : ''

/** Decoded sample count (per channel), via ffmpeg. */
function decodedSamples(path: string): number {
  const bytes = execSync(`ffmpeg -v error -i '${path}' -ac 1 -f s16le - | wc -c`, { maxBuffer: 1 << 20 })
  return parseInt(bytes.toString()) / 2
}

/** Decoded 16-bit samples of the first channel, optionally trimmed to [start, end) samples. */
function decode(path: string, range?: [number, number]): Int16Array {
  const af = range ? ['-af', `atrim=start_sample=${range[0]}:end_sample=${range[1]}`] : []
  const buf = execFileSync('ffmpeg', ['-v', 'error', '-i', path, ...af, '-ac', '1', '-f', 's16le', '-'], {
    maxBuffer: 512 << 20,
  })
  return new Int16Array(buf.buffer, buf.byteOffset, buf.length / 2)
}

async function load(path: string, name: string): Promise<LoadedAudio> {
  const file = (await openAsBlob(path)) as File
  if (name.toLowerCase().endsWith('.wav')) {
    const wav = await parseWav(file)
    return { kind: 'wav', name, file, duration: wav.duration, sampleRate: wav.sampleRate, channels: wav.channels, wav }
  }
  const mp3 = await scanMp3(file)
  return { kind: 'mp3', name, file, duration: mp3.duration, sampleRate: mp3.sampleRate, channels: mp3.channels, mp3 }
}

describe.skipIf(!dir)('real exports', () => {
  for (const name of files) {
    it(`${name}: cuts decode to the exact length and the original's samples`, { timeout: 600_000 }, async () => {
      const audio = await load(join(dir!, name), name)
      const sr = audio.sampleRate
      const d = audio.duration
      const selections: [number, number][] = [
        [1.234, Math.min(d, 61.5)],
        [Math.min(d - 5, 600.37), Math.min(d, 605.0)],
        [Math.max(0, d - 4.321), d],
        ...(d >= 7200 ? ([[3600, 7200]] as [number, number][]) : []),
      ]
      for (const [s, e] of selections) {
        const result = await exportSelection(audio, s, e)
        const path = join(out, `${name}.${s}-${e}.${audio.kind}`)
        // Stream to disk: a 1-hour WAV cut is 635 MB.
        await pipeline(Readable.fromWeb(result.blob.stream() as WebReadableStream), createWriteStream(path))
        const expected = Math.round(e * sr) - Math.round(s * sr)
        const got = decodedSamples(path)
        let note = ''
        if (e <= 700 || s >= d - 10) {
          const cut = decode(path)
          const ref = decode(join(dir!, name), [Math.round(s * sr), Math.round(e * sr)])
          let maxDiff = 0
          for (let i = 0; i < Math.min(cut.length, ref.length); i++) maxDiff = Math.max(maxDiff, Math.abs(cut[i] - ref[i]))
          note = `, max sample difference vs original ${maxDiff}`
          expect(maxDiff).toBeLessThanOrEqual(1)
        }
        console.log(`${name} [${s}, ${e}]: ${got} samples decoded, expected ${expected}${note}${result.mp3Plan ? `, preroll ${result.mp3Plan.preroll}${result.mp3Plan.carrier ? ' + carrier frame' : ''}` : ''}`)
        expect(got).toBe(expected)
      }
    })
  }
})
