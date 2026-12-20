import { useEffect, useRef } from 'react'
import type { DetailLoader } from '../audio/detail'
import type { PeakAccumulator } from '../audio/peaks'
import type { Player } from '../audio/player'
import type { Selection } from '../view/selection'
import type { Viewport } from '../view/viewport'
import { WaveformView } from '../view/waveform-view'

interface Props {
  duration: number
  peaks: PeakAccumulator
  detail: DetailLoader
  player: Player
  /** Bumped each time more peaks are ready, to trigger a redraw. */
  peaksVersion: number
  onView: (view: WaveformView | null) => void
  onViewChange: (v: Viewport) => void
  onSelectionChange: (sel: Selection | null) => void
}

/**
 * Mounts the canvas WaveformView. React only creates and destroys it; all
 * drawing, zooming, and playhead movement happen inside the view.
 */
export function Waveform({ duration, peaks, detail, player, peaksVersion, onView, onViewChange, onSelectionChange }: Props) {
  const containerRef = useRef<HTMLDivElement>(null)
  const viewRef = useRef<WaveformView | null>(null)
  const callbacks = useRef({ onView, onViewChange, onSelectionChange })
  callbacks.current = { onView, onViewChange, onSelectionChange }

  useEffect(() => {
    const view = new WaveformView(containerRef.current!, {
      duration,
      peaks,
      detail,
      getTime: () => player.currentTime,
      isPlaying: () => player.playing,
      onSeek: (t) => player.seek(t),
      onViewChange: (v) => callbacks.current.onViewChange(v),
      onSelectionChange: (sel) => callbacks.current.onSelectionChange(sel),
    })
    viewRef.current = view
    callbacks.current.onView(view)
    callbacks.current.onViewChange(view.viewport)
    callbacks.current.onSelectionChange(null)
    return () => {
      view.destroy()
      viewRef.current = null
      callbacks.current.onView(null)
    }
  }, [duration, peaks, detail, player])

  useEffect(() => {
    if (peaksVersion > 0) viewRef.current?.peaksUpdated()
  }, [peaksVersion])

  return <div className="waveform" ref={containerRef} />
}
