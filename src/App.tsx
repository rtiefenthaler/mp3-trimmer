import { useCallback, useEffect, useRef, useState } from 'react'
import { DetailLoader } from './audio/detail'
import { defaultExportName, exportSelection } from './audio/export'
import { buildPeaks, createPeaks, openAudio, type LoadedAudio } from './audio/load'
import { AbortedError, type PeakAccumulator } from './audio/peaks'
import { Player } from './audio/player'
import { formatTime } from './audio/time'
import { Waveform } from './components/Waveform'
import { downloadBlob } from './download'
import { describeSpan } from './view/ruler'
import { selectionLength, type Selection } from './view/selection'
import { isFitted, visibleDuration, type Viewport } from './view/viewport'
import type { WaveformView } from './view/waveform-view'

interface Session {
  audio: LoadedAudio
  player: Player
  peaks: PeakAccumulator
  detail: DetailLoader
}

type Status =
  | { kind: 'idle' }
  | { kind: 'reading'; progress: number }
  | { kind: 'waveform'; progress: number }
  | { kind: 'ready'; seconds: number }

/** How often to redraw while the waveform is still building. */
const REDRAW_MS = 500
/** "Play last 3 s" plays this much of the end of the selection. */
const END_PREVIEW_SECONDS = 3

export default function App() {
  const [session, setSession] = useState<Session | null>(null)
  const [status, setStatus] = useState<Status>({ kind: 'idle' })
  const [error, setError] = useState<string | null>(null)
  const [peaksVersion, setPeaksVersion] = useState(0)
  const [isPlaying, setIsPlaying] = useState(false)
  const [dragging, setDragging] = useState(false)
  const viewRef = useRef<WaveformView | null>(null)
  const timeRef = useRef<HTMLSpanElement>(null)
  const spanRef = useRef<HTMLSpanElement>(null)
  const fitRef = useRef<HTMLButtonElement>(null)
  const selStartRef = useRef<HTMLElement>(null)
  const selEndRef = useRef<HTMLElement>(null)
  const selLengthRef = useRef<HTMLElement>(null)
  const [hasSelection, setHasSelection] = useState(false)
  const exportNameRef = useRef<HTMLElement>(null)
  const [exporting, setExporting] = useState(false)
  const [exportNote, setExportNote] = useState<string | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)

  const openFile = useCallback(async (file: File) => {
    abortRef.current?.abort()
    const abort = new AbortController()
    abortRef.current = abort
    setError(null)
    setExportNote(null)
    setIsPlaying(false)
    setStatus({ kind: 'reading', progress: 0 })
    const started = performance.now()
    try {
      const audio = await openAudio(file, (_phase, f) => setStatus({ kind: 'reading', progress: f }))
      if (abort.signal.aborted) return
      const acc = createPeaks(audio)
      setSession({ audio, player: new Player(file), peaks: acc, detail: new DetailLoader(audio) })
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
      setSession(null)
      setStatus({ kind: 'idle' })
      setError(e instanceof Error ? e.message : String(e))
    }
  }, [])

  // Release the old file's player and decoder when a new file replaces it.
  useEffect(() => {
    if (!session) return
    const { player } = session
    const offs = [
      player.on('play', () => setIsPlaying(true)),
      player.on('pause', () => setIsPlaying(false)),
      player.on('ended', () => setIsPlaying(false)),
      player.on('error', () => setError("The browser couldn't play this file.")),
    ]
    // The time readout updates every frame straight into the DOM, not through React state.
    const showHours = session.audio.duration >= 3600
    let raf = 0
    let last = -1
    const tick = () => {
      const t = player.currentTime
      if (t !== last && timeRef.current) {
        last = t
        timeRef.current.textContent = formatTime(t, showHours)
      }
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => {
      cancelAnimationFrame(raf)
      offs.forEach((off) => off())
      player.dispose()
      session.detail.dispose()
    }
  }, [session])

  const togglePlay = useCallback(() => {
    session?.player.toggle()
  }, [session])

  const handleView = useCallback((view: WaveformView | null) => {
    viewRef.current = view
  }, [])

  // Updated straight into the DOM: this fires on every wheel event while zooming.
  const handleViewChange = useCallback(
    (v: Viewport) => {
      if (!session) return
      if (spanRef.current) spanRef.current.textContent = `Showing ${describeSpan(visibleDuration(v))}`
      if (fitRef.current) fitRef.current.disabled = isFitted(v, session.audio.duration)
    },
    [session],
  )

  // Selection times change on every pointer move while dragging, so they go straight into the DOM.
  // Only "is there a selection" goes through React state, to enable the buttons.
  const handleSelectionChange = useCallback(
    (sel: Selection | null) => {
      const showHours = (session?.audio.duration ?? 0) >= 3600
      const fmt = (t: number) => formatTime(t, showHours)
      if (selStartRef.current) selStartRef.current.textContent = sel ? fmt(sel.start) : '–'
      if (selEndRef.current) selEndRef.current.textContent = sel ? fmt(sel.end) : '–'
      if (selLengthRef.current) selLengthRef.current.textContent = sel ? fmt(selectionLength(sel)) : '–'
      if (exportNameRef.current) {
        exportNameRef.current.textContent =
          sel && session ? `${defaultExportName(session.audio, sel.start, sel.end)} · ${estimateSize(session.audio, sel)}` : ''
      }
      setHasSelection(sel !== null)
    },
    [session],
  )

  const exportCurrent = useCallback(async () => {
    const sel = viewRef.current?.selection
    if (!sel || !session) return
    setExporting(true)
    setExportNote(null)
    try {
      const name = defaultExportName(session.audio, sel.start, sel.end)
      const result = await exportSelection(session.audio, sel.start, sel.end)
      downloadBlob(result.blob, name)
      setExportNote(`Saved ${name} (${formatBytes(result.blob.size)}, ${formatTime(result.duration, result.duration >= 3600)}) to your downloads.`)
      console.info('[export]', name, JSON.stringify({ bytes: result.blob.size, duration: result.duration, mp3Plan: result.mp3Plan }))
    } catch (e) {
      console.error(e)
      setError(`Export failed: ${e instanceof Error ? e.message : String(e)}`)
    } finally {
      setExporting(false)
    }
  }, [session])

  const playSelection = useCallback(() => {
    const sel = viewRef.current?.selection
    if (sel && session) session.player.playRange(sel.start, sel.end)
  }, [session])

  /** Plays the last few seconds, to check the out point without sitting through a long selection. */
  const playSelectionEnd = useCallback(() => {
    const sel = viewRef.current?.selection
    if (sel && session) session.player.playRange(Math.max(sel.start, sel.end - END_PREVIEW_SECONDS), sel.end)
  }, [session])

  // Space plays and pauses; Esc clears the selection. Not while typing in a field.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!session) return
      const target = e.target as HTMLElement
      if (target.closest('input, textarea, [contenteditable]')) return
      if (e.code === 'Space') {
        e.preventDefault()
        togglePlay()
      } else if (e.key === 'Escape') {
        viewRef.current?.clearSelection()
      }
    }
    // Browsers "click" a focused button when Space is released; Space is ours, so cancel that.
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space' && (e.target as HTMLElement).closest('button')) e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('keyup', onKeyUp)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('keyup', onKeyUp)
    }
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
          // Only MP3 and WAV files can be chosen. Dropped files aren't filtered, so they're still
          // checked by content, with a clear message for unsupported ones.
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
            duration={session.audio.duration}
            peaks={session.peaks}
            detail={session.detail}
            player={session.player}
            peaksVersion={peaksVersion}
            onView={handleView}
            onViewChange={handleViewChange}
            onSelectionChange={handleSelectionChange}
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
            <span className="zoom">
              <button type="button" onClick={() => viewRef.current?.zoomOut()} aria-label="Zoom out" title="Zoom out">
                −
              </button>
              <button type="button" onClick={() => viewRef.current?.zoomIn()} aria-label="Zoom in" title="Zoom in">
                +
              </button>
              <button type="button" ref={fitRef} onClick={() => viewRef.current?.fit()} title="Show the whole file">
                Whole file
              </button>
              <span ref={spanRef} className="muted" data-testid="zoom-span" />
            </span>
            <span className="status muted" data-testid="load-status">
              {status.kind === 'waveform' && `Building waveform… ${Math.round(status.progress * 100)}%`}
              {status.kind === 'ready' && `Loaded in ${status.seconds.toFixed(1)} s`}
            </span>
          </div>

          <div className="selection-bar" data-testid="selection-bar">
            <span className="label">Selection</span>
            <span className="times">
              <span>
                Start<b ref={selStartRef} data-testid="sel-start">–</b>
              </span>
              <span>
                End<b ref={selEndRef} data-testid="sel-end">–</b>
              </span>
              <span>
                Length<b ref={selLengthRef} data-testid="sel-length">–</b>
              </span>
            </span>
            {!hasSelection && (
              <span className="hint muted">Drag across the waveform to select. Shift-click moves the nearer edge.</span>
            )}
            <span className="actions">
              <button type="button" disabled={!hasSelection} onClick={playSelection}>
                Play selection
              </button>
              <button type="button" disabled={!hasSelection} onClick={playSelectionEnd}>
                Play last {END_PREVIEW_SECONDS} s
              </button>
              <button
                type="button"
                disabled={!hasSelection}
                onClick={() => viewRef.current?.clearSelection()}
                title="Clear the selection (Esc)"
              >
                Clear
              </button>
            </span>
          </div>

          <div className="export-bar">
            <button type="button" className="primary" disabled={!hasSelection || exporting} onClick={exportCurrent}>
              {exporting ? 'Exporting…' : 'Export selection'}
            </button>
            <span className="muted" ref={exportNameRef} data-testid="export-name" />
            {exportNote && (
              <span className="export-note" data-testid="export-note">
                {exportNote}
              </span>
            )}
          </div>
        </section>
      )}
    </main>
  )
}

/** Output size: exact for WAV, proportional for MP3 (the bitrate can vary). */
function estimateSize(audio: LoadedAudio, sel: Selection): string {
  const length = selectionLength(sel)
  if (audio.wav) return formatBytes(length * audio.wav.sampleRate * audio.wav.blockAlign)
  return `about ${formatBytes((length / audio.duration) * audio.file.size)}`
}

function formatBytes(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)} GB`
  if (n >= 1e6) return `${(n / 1e6).toFixed(n >= 1e8 ? 0 : 1)} MB`
  return `${Math.max(1, Math.round(n / 1e3))} KB`
}

/** Average bitrate from the frame index; shows "CBR" when every frame has the same size class. */
function bitrateLabel(audio: LoadedAudio): string {
  const m = audio.mp3!
  const bytes = m.audioEnd - (m.frameCount > 0 ? m.frameOffsets[0] : 0)
  const kbps = Math.round((bytes * 8) / (m.frameCount * m.samplesPerFrame / m.sampleRate) / 1000)
  return `${kbps} kbps${m.info?.kind === 'Xing' ? ' VBR' : ''}`
}
