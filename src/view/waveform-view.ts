import type { DetailLoader, DetailWindow } from '../audio/detail'
import { PEAKS_PER_SECOND, type PeakAccumulator } from '../audio/peaks'
import { formatTick, rulerTicks } from './ruler'
import { extendSelection, hitEdge, makeSelection, otherEdge, type Selection } from './selection'
import {
  centerOn,
  clampViewport,
  fitViewport,
  panBy,
  resizeViewport,
  timeToX,
  viewEnd,
  visibleDuration,
  xToTime,
  zoomAround,
  type Viewport,
} from './viewport'

/**
 * The waveform, time ruler, and overview strip, drawn on canvases. Plain
 * TypeScript, no React: it redraws itself on zoom, scroll, and every
 * animation frame for the playhead (rule 2 in CLAUDE.md).
 *
 * Zoomed out, it draws the overview peaks (100 per second). Zoomed in past
 * that, it asks the DetailLoader for full-resolution samples of the visible
 * stretch and draws those once they arrive.
 *
 * Selection: drag on the waveform to select, drag either edge to adjust,
 * shift-click to move the nearer edge. Dragging near the left or right
 * edge of the view scrolls it. A click without dragging seeks.
 */

export interface WaveformViewOptions {
  duration: number
  peaks: PeakAccumulator
  detail: DetailLoader
  getTime: () => number
  isPlaying: () => boolean
  onSeek: (t: number) => void
  onViewChange?: (v: Viewport) => void
  onSelectionChange?: (sel: Selection | null) => void
}

/** Pointer drags farther than this (CSS px) make a selection instead of seeking. */
const DRAG_THRESHOLD_PX = 4
/** Dragging within this distance of the view's left or right edge scrolls it. */
const AUTOSCROLL_ZONE_PX = 32
/** Fastest auto-scroll, as a fraction of the visible duration per frame. */
const AUTOSCROLL_MAX = 0.03

type Drag =
  /** Button down, not yet moved far enough to count as a drag. */
  | { kind: 'pending'; x0: number; t0: number; shift: boolean }
  /** Making or resizing a selection; `fixed` is the edge that stays put. */
  | { kind: 'select'; fixed: number }

const RULER_H = 28
const WAVE_H = 180
const OVERVIEW_H = 40
const COLORS = {
  wave: '#7d93c4',
  waveDetail: '#8ab4ff',
  centerLine: '#3a3d4a',
  ruler: '#8a8f9c',
  rulerMinor: '#4a4e5c',
  overview: '#55617a',
}
/** Zoom buttons change the zoom by this factor. */
const BUTTON_ZOOM = 2

export class WaveformView {
  private v: Viewport
  private readonly opts: WaveformViewOptions
  private readonly root: HTMLDivElement
  private readonly ruler: HTMLCanvasElement
  private readonly wave: HTMLCanvasElement
  private readonly main: HTMLDivElement
  private readonly playhead: HTMLDivElement
  private readonly overview: HTMLCanvasElement
  private readonly overviewBox: HTMLDivElement
  private readonly overviewPlayhead: HTMLDivElement
  private readonly selEl: HTMLDivElement
  private readonly overviewSel: HTMLDivElement
  private sel: Selection | null = null
  private drag: Drag | null = null
  private readonly resizeObserver: ResizeObserver
  private dirty = true
  private overviewDirty = true
  private raf = 0
  private lastPlayheadX = Number.NaN
  private pointerX = 0
  private gestureScale = 1
  private gestureActive = false
  private readonly cleanups: (() => void)[] = []

  constructor(container: HTMLElement, opts: WaveformViewOptions) {
    this.opts = opts
    this.root = el('div', 'wf')
    this.ruler = el('canvas', 'wf-ruler')
    this.main = el('div', 'wf-main')
    this.wave = el('canvas', 'wf-wave')
    this.playhead = el('div', 'wf-playhead')
    this.selEl = el('div', 'wf-sel')
    this.selEl.append(el('div', 'wf-sel-handle wf-sel-start'), el('div', 'wf-sel-handle wf-sel-end'))
    this.main.append(this.wave, this.selEl, this.playhead)
    const overviewWrap = el('div', 'wf-overview')
    this.overview = el('canvas')
    this.overviewBox = el('div', 'wf-overview-box')
    this.overviewPlayhead = el('div', 'wf-overview-playhead')
    this.overviewSel = el('div', 'wf-overview-sel')
    overviewWrap.append(this.overview, this.overviewSel, this.overviewBox, this.overviewPlayhead)
    this.root.append(this.ruler, this.main, overviewWrap)
    container.append(this.root)

    this.v = fitViewport(opts.duration, container.clientWidth || 800)
    this.opts.detail.onLoaded = () => this.invalidate()

    this.resizeObserver = new ResizeObserver(() => this.resize())
    this.resizeObserver.observe(this.root)
    this.resize()
    this.bindEvents(overviewWrap)
    const loop = () => {
      this.frame()
      this.raf = requestAnimationFrame(loop)
    }
    this.raf = requestAnimationFrame(loop)
  }

  get viewport(): Viewport {
    return this.v
  }

  zoomIn() {
    this.setViewport(zoomAround(this.v, BUTTON_ZOOM, this.zoomAnchor(), this.opts.duration))
  }

  zoomOut() {
    this.setViewport(zoomAround(this.v, 1 / BUTTON_ZOOM, this.zoomAnchor(), this.opts.duration))
  }

  fit() {
    this.setViewport(fitViewport(this.opts.duration, this.v.widthPx))
  }

  get selection(): Selection | null {
    return this.sel
  }

  setSelection(sel: Selection | null) {
    this.sel = sel
    this.invalidate()
    this.opts.onSelectionChange?.(sel)
  }

  clearSelection() {
    if (this.sel) this.setSelection(null)
  }

  /** Call when more peaks are ready. */
  peaksUpdated() {
    this.overviewDirty = true
    this.invalidate()
  }

  destroy() {
    cancelAnimationFrame(this.raf)
    this.resizeObserver.disconnect()
    for (const c of this.cleanups) c()
    this.opts.detail.onLoaded = null
    this.root.remove()
  }

  // --- view state ---

  private setViewport(v: Viewport) {
    if (v.start === this.v.start && v.secondsPerPx === this.v.secondsPerPx && v.widthPx === this.v.widthPx) return
    this.v = v
    this.invalidate()
    this.opts.onViewChange?.(v)
  }

  /** Buttons zoom around the playhead when it's on screen, otherwise around the middle. */
  private zoomAnchor(): number {
    const t = this.opts.getTime()
    return t >= this.v.start && t <= viewEnd(this.v) ? t : this.v.start + visibleDuration(this.v) / 2
  }

  private invalidate() {
    this.dirty = true
  }

  private resize() {
    const width = this.root.clientWidth
    if (width <= 0) return
    const dpr = window.devicePixelRatio || 1
    sizeCanvas(this.ruler, width, RULER_H, dpr)
    sizeCanvas(this.wave, width, WAVE_H, dpr)
    sizeCanvas(this.overview, width, OVERVIEW_H, dpr)
    this.overviewDirty = true
    this.dirty = true
    const v = resizeViewport(this.v, width, this.opts.duration)
    this.v = v
    this.opts.onViewChange?.(v)
  }

  // --- drawing ---

  private frame() {
    this.autoScroll()
    this.followPlayhead()
    if (this.dirty) {
      this.dirty = false
      this.drawRuler()
      this.drawWave()
      this.drawOverviewBox()
      this.drawSelection()
    }
    if (this.overviewDirty) {
      this.overviewDirty = false
      this.drawOverview()
    }
    this.drawPlayheads()
  }

  /** While dragging a selection near either side of the view, scroll that way. */
  private autoScroll() {
    if (this.drag?.kind !== 'select') return
    const x = this.pointerX
    const W = this.v.widthPx
    const depth = x < AUTOSCROLL_ZONE_PX ? x - AUTOSCROLL_ZONE_PX : x > W - AUTOSCROLL_ZONE_PX ? x - (W - AUTOSCROLL_ZONE_PX) : 0
    if (depth === 0) return
    const speed = Math.max(-1, Math.min(1, depth / AUTOSCROLL_ZONE_PX)) * AUTOSCROLL_MAX
    this.setViewport(panBy(this.v, speed * visibleDuration(this.v), this.opts.duration))
    this.updateDrag()
  }

  /** While playing, turn the page when the playhead runs off the right edge. */
  private followPlayhead() {
    if (!this.opts.isPlaying()) return
    const t = this.opts.getTime()
    const x = timeToX(this.v, t)
    const wasVisible = this.lastPlayheadX >= 0 && this.lastPlayheadX <= this.v.widthPx
    if (wasVisible && x > this.v.widthPx) {
      this.setViewport(clampViewport({ ...this.v, start: t - visibleDuration(this.v) * 0.02 }, this.opts.duration))
    }
  }

  private drawPlayheads() {
    const t = this.opts.getTime()
    const x = timeToX(this.v, t)
    if (x !== this.lastPlayheadX) {
      this.lastPlayheadX = x
      const visible = x >= -2 && x <= this.v.widthPx + 2
      this.playhead.style.display = visible ? '' : 'none'
      if (visible) this.playhead.style.transform = `translateX(${x}px)`
      const ox = (t / this.opts.duration) * this.v.widthPx
      this.overviewPlayhead.style.transform = `translateX(${ox}px)`
    }
  }

  private drawRuler() {
    const c = this.ruler
    const ctx = c.getContext('2d')!
    const dpr = c.width / this.v.widthPx
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, this.v.widthPx, RULER_H)
    const ticks = rulerTicks(this.v.start, viewEnd(this.v), this.v.secondsPerPx)
    const showHours = this.opts.duration >= 3600
    ctx.fillStyle = COLORS.rulerMinor
    for (const t of ticks.minor) ctx.fillRect(Math.round(timeToX(this.v, t)), RULER_H - 5, 1, 5)
    ctx.fillStyle = COLORS.ruler
    ctx.font = '11px system-ui, -apple-system, sans-serif'
    ctx.textBaseline = 'top'
    for (const t of ticks.major) {
      const x = Math.round(timeToX(this.v, t))
      ctx.fillRect(x, RULER_H - 11, 1, 11)
      ctx.fillText(formatTick(t, ticks.step, showHours), x + 4, 4)
    }
  }

  private drawWave() {
    const c = this.wave
    const ctx = c.getContext('2d')!
    const W = c.width
    const H = c.height
    const dpr = W / this.v.widthPx
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.clearRect(0, 0, W, H)
    const mid = Math.round(H / 2)
    ctx.fillStyle = COLORS.centerLine
    ctx.fillRect(0, mid, W, Math.max(1, Math.round(dpr / 2)))

    const secondsPerDevPx = this.v.secondsPerPx / dpr
    // Each device pixel narrower than one overview bucket: use full-resolution samples.
    const detail =
      secondsPerDevPx < 1 / PEAKS_PER_SECOND ? this.opts.detail.get(this.v.start, viewEnd(this.v)) : null
    ctx.fillStyle = detail ? COLORS.waveDetail : COLORS.wave
    drawColumns(ctx, W, mid, H / 2 - 4 * dpr, this.v.start, secondsPerDevPx, this.opts.peaks, detail)
  }

  private drawOverview() {
    const c = this.overview
    const ctx = c.getContext('2d')!
    const W = c.width
    const H = c.height
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.clearRect(0, 0, W, H)
    ctx.fillStyle = COLORS.overview
    drawColumns(ctx, W, H / 2, H / 2 - 2, 0, this.opts.duration / W, this.opts.peaks, null)
  }

  private drawSelection() {
    const sel = this.sel
    this.selEl.style.display = sel ? '' : 'none'
    this.overviewSel.style.display = sel ? '' : 'none'
    if (!sel) return
    // Clamp just past the view so off-screen edges (and their handles) stay hidden.
    const W = this.v.widthPx
    const x0 = Math.max(-20, Math.min(W + 20, timeToX(this.v, sel.start)))
    const x1 = Math.max(-20, Math.min(W + 20, timeToX(this.v, sel.end)))
    this.selEl.style.transform = `translateX(${x0}px)`
    this.selEl.style.width = `${Math.max(1, x1 - x0)}px`
    const ox0 = (sel.start / this.opts.duration) * W
    const ox1 = (sel.end / this.opts.duration) * W
    this.overviewSel.style.transform = `translateX(${ox0}px)`
    this.overviewSel.style.width = `${Math.max(2, ox1 - ox0)}px`
  }

  private drawOverviewBox() {
    const W = this.v.widthPx
    const left = (this.v.start / this.opts.duration) * W
    const width = Math.max(3, (visibleDuration(this.v) / this.opts.duration) * W)
    this.overviewBox.style.transform = `translateX(${Math.min(left, W - width)}px)`
    this.overviewBox.style.width = `${width}px`
  }

  // --- input ---

  private bindEvents(overviewWrap: HTMLDivElement) {
    const on = <K extends keyof HTMLElementEventMap>(
      target: HTMLElement,
      type: K,
      fn: (e: HTMLElementEventMap[K]) => void,
      options?: AddEventListenerOptions,
    ) => {
      target.addEventListener(type, fn as EventListener, options)
      this.cleanups.push(() => target.removeEventListener(type, fn as EventListener, options))
    }

    on(this.main, 'pointermove', (e) => {
      this.pointerX = localX(e, this.main)
      if (this.drag) this.updateDrag()
      else this.main.style.cursor = hitEdge(this.sel, this.v, this.pointerX) ? 'ew-resize' : ''
    })
    on(this.main, 'wheel', (e) => this.onWheel(e), { passive: false })

    // Safari reports trackpad pinches as gesture events rather than ctrl+wheel.
    const gesture = (type: string, fn: (e: Event & { scale: number }) => void) =>
      on(this.main, type as keyof HTMLElementEventMap, fn as never)
    gesture('gesturestart', (e) => {
      e.preventDefault()
      this.gestureActive = true
      this.gestureScale = 1
    })
    gesture('gesturechange', (e) => {
      e.preventDefault()
      const factor = e.scale / this.gestureScale
      this.gestureScale = e.scale
      this.setViewport(zoomAround(this.v, factor, this.pointerAnchor(this.pointerX), this.opts.duration))
    })
    gesture('gestureend', (e) => {
      e.preventDefault()
      this.gestureActive = false
    })

    // Waveform: grab an edge to resize, drag to select, click to seek, shift-click to extend.
    on(this.main, 'pointerdown', (e) => {
      if (e.button !== 0) return
      const x = localX(e, this.main)
      this.pointerX = x
      this.main.setPointerCapture(e.pointerId)
      const edge = e.shiftKey ? null : hitEdge(this.sel, this.v, x)
      if (edge && this.sel) this.drag = { kind: 'select', fixed: otherEdge(this.sel, edge) }
      else this.drag = { kind: 'pending', x0: x, t0: xToTime(this.v, x), shift: e.shiftKey }
    })
    on(this.main, 'pointerup', (e) => {
      const drag = this.drag
      this.drag = null
      if (drag?.kind !== 'pending') return
      const t = xToTime(this.v, localX(e, this.main))
      if (drag.shift) this.setSelection(extendSelection(this.sel, t, this.opts.getTime(), this.opts.duration))
      else this.opts.onSeek(t)
    })
    on(this.main, 'pointercancel', () => {
      this.drag = null
    })

    // Overview strip: drag the box to scroll, or click anywhere to jump there.
    let dragOffset: number | null = null
    const timeAt = (e: PointerEvent) => (localX(e, overviewWrap) / this.v.widthPx) * this.opts.duration
    on(overviewWrap, 'pointerdown', (e) => {
      if (e.button !== 0) return
      const t = timeAt(e)
      if (t >= this.v.start && t <= viewEnd(this.v)) {
        dragOffset = t - this.v.start
      } else {
        this.setViewport(centerOn(this.v, t, this.opts.duration))
        dragOffset = visibleDuration(this.v) / 2
      }
      overviewWrap.setPointerCapture(e.pointerId)
    })
    on(overviewWrap, 'pointermove', (e) => {
      if (dragOffset === null) return
      this.setViewport(clampViewport({ ...this.v, start: timeAt(e) - dragOffset }, this.opts.duration))
    })
    const endDrag = () => {
      dragOffset = null
    }
    on(overviewWrap, 'pointerup', endDrag)
    on(overviewWrap, 'pointercancel', endDrag)
  }

  /**
   * The time to zoom around for a pointer at `x`. Over a selection edge it's
   * the edge itself: zoomed out on a long file one pixel is many seconds, so
   * the pointer can't sit exactly on it, and zooming around the pointer
   * would push the edge off screen.
   */
  private pointerAnchor(x: number): number {
    const edge = hitEdge(this.sel, this.v, x)
    if (edge && this.sel) return edge === 'start' ? this.sel.start : this.sel.end
    return xToTime(this.v, x)
  }

  /** Pointer moved (or the view scrolled under it) during a drag. */
  private updateDrag(): void {
    const drag = this.drag
    if (!drag) return
    const x = Math.max(0, Math.min(this.v.widthPx, this.pointerX))
    if (drag.kind === 'pending') {
      if (Math.abs(this.pointerX - drag.x0) < DRAG_THRESHOLD_PX) return
      this.drag = { kind: 'select', fixed: drag.t0 }
      return this.updateDrag()
    }
    this.setSelection(makeSelection(drag.fixed, xToTime(this.v, x), this.opts.duration))
  }

  /**
   * Scroll wheel and trackpad:
   * - vertical wheel or two-finger swipe up/down: zoom around the pointer
   * - pinch (ctrl+wheel in Chrome/Firefox): zoom around the pointer
   * - horizontal swipe, or shift+wheel: scroll along the file
   */
  private onWheel(e: WheelEvent) {
    e.preventDefault()
    if (this.gestureActive) return
    const scale = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? this.v.widthPx : 1
    const dx = e.deltaX * scale
    const dy = e.deltaY * scale
    const anchor = this.pointerAnchor(localX(e, this.main))
    const zoom = (k: number) =>
      this.setViewport(zoomAround(this.v, clamp(Math.exp(-dy * k), 0.5, 2), anchor, this.opts.duration))
    if (e.ctrlKey) zoom(0.01)
    else if (e.shiftKey) this.setViewport(panBy(this.v, (dy || dx) * this.v.secondsPerPx, this.opts.duration))
    else if (Math.abs(dx) > Math.abs(dy)) this.setViewport(panBy(this.v, dx * this.v.secondsPerPx, this.opts.duration))
    else zoom(0.003)
  }
}

/**
 * Draws one bar per device pixel column: channel 0 above the center line,
 * channel 1 (or channel 0 again, for mono) below. Bar height is the largest
 * absolute sample in that column, scaled so the loudest peak in the file
 * fills the height.
 */
function drawColumns(
  ctx: CanvasRenderingContext2D,
  W: number,
  mid: number,
  halfHeight: number,
  start: number,
  secondsPerPx: number,
  peaks: PeakAccumulator,
  detail: DetailWindow | null,
) {
  const scale = halfHeight / Math.max(peaks.max, 0.01)
  const pc = peaks.channels
  const bucketCount = pc[0].length
  for (let x = 0; x < W; x++) {
    const t0 = start + x * secondsPerPx
    const t1 = t0 + secondsPerPx
    let top: number
    let bottom: number
    if (detail) {
      const ch = detail.channels
      const s0 = Math.floor(t0 * detail.sampleRate) - detail.startSample
      const s1 = Math.max(s0 + 1, Math.floor(t1 * detail.sampleRate) - detail.startSample)
      top = absMax(ch[0], s0, s1)
      bottom = ch.length > 1 ? absMax(ch[1], s0, s1) : top
    } else {
      const b0 = Math.floor(t0 * PEAKS_PER_SECOND)
      if (b0 >= bucketCount) break
      const b1 = Math.min(bucketCount, Math.max(b0 + 1, Math.ceil(t1 * PEAKS_PER_SECOND)))
      top = absMax(pc[0], b0, b1)
      bottom = pc.length > 1 ? absMax(pc[1], b0, b1) : top
    }
    const ht = Math.min(halfHeight, top * scale)
    const hb = Math.min(halfHeight, bottom * scale)
    if (ht > 0.25) ctx.fillRect(x, mid - ht, 1, ht)
    if (hb > 0.25) ctx.fillRect(x, mid, 1, hb)
  }
}

function absMax(data: Float32Array, from: number, to: number): number {
  let max = 0
  const end = Math.min(to, data.length)
  for (let i = Math.max(0, from); i < end; i++) {
    const v = data[i] < 0 ? -data[i] : data[i]
    if (v > max) max = v
  }
  return max
}

/** Pointer position relative to an element's left edge, whichever child the event landed on. */
function localX(e: MouseEvent, target: HTMLElement): number {
  return e.clientX - target.getBoundingClientRect().left
}

function sizeCanvas(c: HTMLCanvasElement, width: number, height: number, dpr: number) {
  c.width = Math.round(width * dpr)
  c.height = Math.round(height * dpr)
  c.style.width = `${width}px`
  c.style.height = `${height}px`
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag)
  if (className) e.className = className
  return e
}

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n))
