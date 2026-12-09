/**
 * Optional checks against real audio files on disk, compared with ffprobe.
 * Skipped unless TRIMMER_AUDIO_DIR points at a folder of .mp3/.wav files:
 *   TRIMMER_AUDIO_DIR=~/Music/test npm test
 */
import { execFileSync } from 'node:child_process'
import { openAsBlob } from 'node:fs'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { scanMp3 } from '../mp3'
import { parseWav } from '../wav'

const dir = process.env.TRIMMER_AUDIO_DIR
const files = dir ? readdirSync(dir).filter((f) => /\.(mp3|wav)$/i.test(f)) : []

function ffprobeDuration(path: string): number {
  const out = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', path])
  return parseFloat(out.toString())
}

describe.skipIf(!dir)('real files', () => {
  for (const name of files) {
    it(`${name}: duration matches ffprobe within 50 ms`, { timeout: 120_000 }, async () => {
      const path = join(dir!, name)
      const file = await openAsBlob(path)
      const started = performance.now()
      const duration = name.toLowerCase().endsWith('.wav')
        ? (await parseWav(file)).duration
        : (await scanMp3(file)).duration
      const expected = ffprobeDuration(path)
      console.log(`${name}: ours ${duration.toFixed(4)} s, ffprobe ${expected.toFixed(4)} s, read in ${((performance.now() - started) / 1000).toFixed(2)} s`)
      expect(Math.abs(duration - expected)).toBeLessThan(0.05)
    })
  }
})
