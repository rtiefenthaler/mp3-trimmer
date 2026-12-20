import { suggestExportName } from './filename'
import type { LoadedAudio } from './load'
import { cutMp3, type Mp3CutPlan } from './mp3-export'
import { cutWav } from './wav-export'

export interface ExportResult {
  blob: Blob
  /** Exact length a gapless player will play, in seconds. */
  duration: number
  /** MP3 only: frames, preroll, delay, and padding, for logging. */
  mp3Plan?: Mp3CutPlan
}

/** Cuts [startSec, endSec) out of the loaded file, in the same format, without re-encoding. */
export async function exportSelection(audio: LoadedAudio, startSec: number, endSec: number): Promise<ExportResult> {
  if (audio.wav) {
    const cut = cutWav(audio.file, audio.wav, startSec, endSec)
    return { blob: cut.blob, duration: (cut.endFrame - cut.startFrame) / audio.wav.sampleRate }
  }
  const cut = await cutMp3(audio.file, audio.mp3!, startSec, endSec)
  return { blob: cut.blob, duration: cut.plan.samples / audio.sampleRate, mp3Plan: cut.plan }
}

export function defaultExportName(audio: LoadedAudio, startSec: number, endSec: number): string {
  return suggestExportName(audio.name, startSec, endSec, audio.kind)
}
