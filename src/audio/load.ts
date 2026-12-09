import { ascii, readBytes } from './blob-reader'
import { id3v2Size, parseFrameHeader, scanMp3, type Mp3Index } from './mp3'
import { buildMp3Peaks, type Mp3PeaksStats } from './mp3-peaks'
import { parseWav, type WavInfo } from './wav'
import { buildWavPeaks } from './wav-peaks'
import { PeakAccumulator } from './peaks'

export type AudioKind = 'mp3' | 'wav'

/** Identifies the file by its first bytes, not its name. Throws a user-facing message if unsupported. */
export async function detectKind(file: Blob, name: string): Promise<AudioKind> {
  const head = await readBytes(file, 0, Math.min(file.size, 64 * 1024))
  if (head.length < 12) throw new Error(`"${name}" is empty or too short to be audio.`)
  const riff = ascii(head, 0, 4)
  if ((riff === 'RIFF' || riff === 'RF64') && ascii(head, 8, 4) === 'WAVE') return 'wav'
  if (ascii(head, 4, 4) === 'ftyp') {
    throw new Error(`"${name}" is an M4A/MP4 file. M4A support is coming in a later version; MP3 and WAV work now.`)
  }
  if (ascii(head, 0, 3) === 'ID3') return 'mp3'
  // No ID3 tag: look for an MP3 frame header near the start.
  const start = id3v2Size(head)
  // Require two frames back to back: a lone 0xFF byte pattern in an image or document isn't enough.
  for (let i = start; i < head.length - 4; i++) {
    if (head[i] !== 0xff) continue
    const h = parseFrameHeader(head, i)
    const next = h && parseFrameHeader(head, i + h.frameLength)
    if (h && next && next.sampleRate === h.sampleRate) return 'mp3'
  }
  if (/^(FORM|fLaC|OggS)/.test(ascii(head, 0, 4))) {
    throw new Error(`"${name}" is not supported. Open an MP3 or WAV file.`)
  }
  throw new Error(`"${name}" doesn't look like an MP3 or WAV file.`)
}

export interface LoadedAudio {
  kind: AudioKind
  name: string
  file: File
  duration: number
  sampleRate: number
  channels: number
  /** Format-specific details: the MP3 frame index or the WAV header. */
  mp3?: Mp3Index
  wav?: WavInfo
}

export interface LoadTimings {
  scanMs: number
  peaksMs: number
  mp3Stats?: Mp3PeaksStats
}

export type LoadPhase = 'reading' | 'waveform'

/** Step 1: identify the file and read its structure. Fast: no decoding. */
export async function openAudio(
  file: File,
  onProgress?: (phase: LoadPhase, fraction: number) => void,
): Promise<LoadedAudio> {
  const kind = await detectKind(file, file.name)
  if (kind === 'wav') {
    const wav = await parseWav(file)
    return { kind, name: file.name, file, duration: wav.duration, sampleRate: wav.sampleRate, channels: wav.channels, wav }
  }
  const mp3 = await scanMp3(file, (f) => onProgress?.('reading', f))
  if (mp3.frameCount === 0) throw new Error(`"${file.name}" has no playable MP3 audio.`)
  return { kind, name: file.name, file, duration: mp3.duration, sampleRate: mp3.sampleRate, channels: mp3.channels, mp3 }
}

/** Empty peak arrays for the file; buildPeaks fills them in place so the waveform can draw as it goes. */
export function createPeaks(audio: LoadedAudio): PeakAccumulator {
  return new PeakAccumulator(audio.channels, audio.duration, audio.sampleRate)
}

/** Step 2: fill in the waveform peaks. The slow part for long MP3s. */
export async function buildPeaks(
  audio: LoadedAudio,
  acc: PeakAccumulator,
  onProgress?: (fraction: number) => void,
  signal?: AbortSignal,
): Promise<{ mp3Stats?: Mp3PeaksStats }> {
  if (audio.wav) {
    await buildWavPeaks(audio.file, audio.wav, acc, onProgress, signal)
    return {}
  }
  return { mp3Stats: await buildMp3Peaks(audio.file, audio.mp3!, acc, onProgress, signal) }
}
