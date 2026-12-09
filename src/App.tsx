import { useCallback, useEffect, useRef, useState } from 'react'
import type WaveSurfer from 'wavesurfer.js'
import { buildPeaks, createPeaks, openAudio, type LoadedAudio } from './audio/load'
import { AbortedError } from './audio/peaks'
import { formatTime } from './audio/time'
import { Waveform } from './components/Waveform'

interface Session {
  audio: LoadedAudio
  url: string
  peaks: Float32Array[]
}

type Status =
  | { kind: 'idle' }
  | { kind: 'reading'; progress: number }
  | { kind: 'waveform'; progress: number }
  | { kind: 'ready'; seconds: number }

/** How often to redraw while the waveform is still building. */
const REDRAW_MS = 500

export default function App() {
  const [session, setSession] = useState<Session | null>(null)
  const [status, setStatus] = useState<Status>({ kind: 'idle' })
  const [error, setError] = useState<string | null>(null)
  const [peaksVersion, setPeaksVersion] = useState(0)
  const [isPlaying, setIsPlaying] = useState(false)
  const [dragging, setDragging] = useState(false)
  const wsRef = useRef<WaveSurfer | null>(null)
  const timeRef = useRef<HTMLSpanElement>(null)
  const abortRef = useRef<AbortController | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)

  const openFile = useCallback(async (file: File) => {
    abortRef.current?.abort()
    const abort = new AbortController()
    abortRef.current = abort
    setError(null)
    setIsPlaying(false)
    setStatus({ kind: 'reading', progress: 0 })
    const started = performance.now()
    try {
      const audio = await openAudio(file, (_phase, f) => setStatus({ kind: 'reading', progress: f }))
      if (abort.signal.aborted) return
      const acc = createPeaks(audio)
      setSession((prev) => {
        if (prev) URL.revokeObjectURL(prev.url)
        return { audio, url: URL.createObjectURL(file), peaks: acc.channels }
      })
      setPeaksVersion(0)
      setStatus({ kind: 'waveform', progress: 0 })

      let lastDraw = performance.now()
      const { mp3Stats } = await buildPeaks(
        audio,
        acc,
        (f) => {
          setStatus({ kind: 'waveform', progress: f })
          if (performance.now() - lastDraw > REDRAW_MS) {
            lastDraw = performance.now()
            setPeaksVersion((v) => v + 1)
          }
        },
        abort.signal,
      )
      setPeaksVersion((v) => v + 1)
      const seconds = (performance.now() - started) / 1000
      setStatus({ kind: 'ready', seconds })
      console.info('[load]', file.name, JSON.stringify({ seconds: +seconds.toFixed(2), duration: audio.duration, mp3Stats }))
    } catch (e) {
      if (e instanceof AbortedError) return
      console.error(e)
      setSession((prev) => {
        if (prev) URL.revokeObjectURL(prev.url)
        return null
      })
      setStatus({ kind: 'idle' })
      setError(e instanceof Error ? e.message : String(e))
    }
  }, [])

  const handleWaveSurfer = useCallback((ws: WaveSurfer) => {
    wsRef.current = ws
    const showTime = (t: number) => {
      if (timeRef.current) timeRef.current.textContent = formatTime(t, ws.getDuration() >= 3600)
    }
    showTime(0)
    ws.on('timeupdate', showTime)
    ws.on('play', () => setIsPlaying(true))
    ws.on('pause', () => setIsPlaying(false))
    ws.on('finish', () => setIsPlaying(false))
    ws.on('error', (e) => setError(`The browser couldn't play this file: ${e.message}`))
  }, [])

  const togglePlay = useCallback(() => {
    wsRef.current?.playPause()
  }, [])

  // Space bar plays and pauses, unless you're typing in a field.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || !session) return
      const target = e.target as HTMLElement
      if (target.closest('input, textarea, [contenteditable]')) return
      e.preventDefault()
      togglePlay()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [session, togglePlay])

  // Drag and drop anywhere on the page.
  useEffect(() => {
    let depth = 0
    const hasFiles = (e: DragEvent) => e.dataTransfer?.types.includes('Files')
    const onEnter = (e: DragEvent) => {
      if (!hasFiles(e)) return
      depth++
      setDragging(true)
    }
    const onLeave = () => {
      depth = Math.max(0, depth - 1)
      if (depth === 0) setDragging(false)
    }
    const onOver = (e: DragEvent) => {
      if (hasFiles(e)) e.preventDefault()
    }
    const onDrop = (e: DragEvent) => {
      e.preventDefault()
      depth = 0
      setDragging(false)
      const file = e.dataTransfer?.files[0]
      if (file) openFile(file)
    }
    window.addEventListener('dragenter', onEnter)
    window.addEventListener('dragleave', onLeave)
    window.addEventListener('dragover', onOver)
    window.addEventListener('drop', onDrop)
    return () => {
      window.removeEventListener('dragenter', onEnter)
      window.removeEventListener('dragleave', onLeave)
      window.removeEventListener('dragover', onOver)
      window.removeEventListener('drop', onDrop)
    }
  }, [openFile])

  const audio = session?.audio
  const showHours = (audio?.duration ?? 0) >= 3600

  return (
    <main className={dragging ? 'dragging' : undefined}>
      <header>
        <h1>MP3 Trimmer</h1>
        <button type="button" onClick={() => fileInputRef.current?.click()}>
          Open file…
        </button>
        <input
          ref={fileInputRef}
          type="file"
          accept=".mp3,.wav,audio/mpeg,audio/wav,audio/x-wav"
          hidden
          onChange={(e) => {
            const file = e.target.files?.[0]
            if (file) openFile(file)
            e.target.value = ''
          }}
        />
      </header>

      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}

      {!session && status.kind === 'idle' && (
        <div className="dropzone" onClick={() => fileInputRef.current?.click()}>
          <p>Drop an MP3 or WAV file here, or click to choose one.</p>
          <p className="muted">The file stays on your computer. Nothing is uploaded.</p>
        </div>
      )}

      {status.kind === 'reading' && (
        <p className="status">Reading file… {Math.round(status.progress * 100)}%</p>
      )}

      {session && (
        <section className="editor">
          <div className="file-info">
            <strong>{session.audio.name}</strong>
            <span className="muted">
              {session.audio.kind.toUpperCase()} · {formatTime(session.audio.duration, showHours)} ·{' '}
              {(session.audio.sampleRate / 1000).toFixed(1)} kHz · {session.audio.channels === 1 ? 'mono' : 'stereo'}
              {session.audio.mp3 && ` · ${bitrateLabel(session.audio)}`}
            </span>
          </div>

          <Waveform
            key={session.url}
            url={session.url}
            duration={session.audio.duration}
            peaks={session.peaks}
            peaksVersion={peaksVersion}
            onReady={handleWaveSurfer}
          />

          <div className="transport">
            <button type="button" className="play" onClick={togglePlay} aria-label={isPlaying ? 'Pause' : 'Play'}>
              {isPlaying ? 'Pause' : 'Play'}
            </button>
            <span className="time">
              <span ref={timeRef} data-testid="current-time">
                {formatTime(0, showHours)}
              </span>
              <span className="muted"> / {formatTime(session.audio.duration, showHours)}</span>
            </span>
            <span className="status muted" data-testid="load-status">
              {status.kind === 'waveform' && `Building waveform… ${Math.round(status.progress * 100)}%`}
              {status.kind === 'ready' && `Loaded in ${status.seconds.toFixed(1)} s`}
            </span>
          </div>
        </section>
      )}
    </main>
  )
}

/** Average bitrate from the frame index; shows "CBR" when every frame has the same size class. */
function bitrateLabel(audio: LoadedAudio): string {
  const m = audio.mp3!
  const bytes = m.audioEnd - (m.frameCount > 0 ? m.frameOffsets[0] : 0)
  const kbps = Math.round((bytes * 8) / (m.frameCount * m.samplesPerFrame / m.sampleRate) / 1000)
  return `${kbps} kbps${m.info?.kind === 'Xing' ? ' VBR' : ''}`
}
