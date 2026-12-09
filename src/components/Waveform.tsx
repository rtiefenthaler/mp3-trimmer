import { useEffect, useRef } from 'react'
import WaveSurfer from 'wavesurfer.js'

interface Props {
  /** Object URL of the file; the media element streams from it. */
  url: string
  duration: number
  /** Peak arrays, filled in place while the waveform builds. */
  peaks: Float32Array[]
  /** Bumped each time more peaks are ready, to trigger a redraw. */
  peaksVersion: number
  onReady: (ws: WaveSurfer) => void
}

/**
 * Wraps wavesurfer.js. Wavesurfer never decodes the file here: it gets our
 * precomputed peaks and plays through a streaming media element. Per-frame
 * updates (playhead) happen inside wavesurfer, outside React.
 */
export function Waveform({ url, duration, peaks, peaksVersion, onReady }: Props) {
  const containerRef = useRef<HTMLDivElement>(null)
  const wsRef = useRef<WaveSurfer | null>(null)
  const onReadyRef = useRef(onReady)
  onReadyRef.current = onReady

  useEffect(() => {
    const ws = WaveSurfer.create({
      container: containerRef.current!,
      url,
      peaks,
      duration,
      height: 160,
      waveColor: '#55617a',
      progressColor: '#8ab4ff',
      cursorColor: '#ff5c5c',
      cursorWidth: 2,
      normalize: true,
      dragToSeek: true,
    })
    wsRef.current = ws
    onReadyRef.current(ws)
    return () => {
      ws.destroy()
      wsRef.current = null
    }
    // peaks is the same array object for the whole file; redraws go through peaksVersion.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, duration])

  useEffect(() => {
    if (peaksVersion > 0) wsRef.current?.setOptions({ peaks, duration })
  }, [peaksVersion, peaks, duration])

  return <div className="waveform" ref={containerRef} />
}
