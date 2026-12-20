/**
 * Playback through a plain <audio> element on an object URL: the browser
 * streams from the file, so nothing is decoded into memory up front.
 */
export class Player {
  readonly media: HTMLAudioElement
  private readonly url: string
  /** When set, playback pauses once it reaches this time (playing a range). */
  private stopAt: number | null = null
  private raf = 0

  constructor(file: Blob) {
    this.url = URL.createObjectURL(file)
    this.media = new Audio()
    this.media.preload = 'auto'
    this.media.src = this.url
    // Any pause (button, Space, end of file) ends range playback.
    this.media.addEventListener('pause', () => this.clearStop())
  }

  get currentTime(): number {
    return this.media.currentTime
  }

  get playing(): boolean {
    return !this.media.paused && !this.media.ended
  }

  /** Jumping elsewhere cancels range playback. */
  seek(seconds: number) {
    this.clearStop()
    this.media.currentTime = Math.max(0, seconds)
  }

  toggle() {
    if (this.playing) this.media.pause()
    else this.play()
  }

  /**
   * Plays from `start` and pauses at `end`, checked every animation frame
   * (at most ~17 ms late, plus the audio output's own latency). The playhead
   * is left where playback stopped.
   */
  playRange(start: number, end: number) {
    this.seek(start)
    this.stopAt = end
    const check = () => {
      if (this.stopAt === null) return
      if (this.media.currentTime >= this.stopAt) {
        this.media.pause()
        return
      }
      this.raf = requestAnimationFrame(check)
    }
    this.raf = requestAnimationFrame(check)
    this.play()
  }

  /** Subscribes to play/pause/ended/error; returns an unsubscribe function. */
  on(event: 'play' | 'pause' | 'ended' | 'error', fn: () => void): () => void {
    this.media.addEventListener(event, fn)
    return () => this.media.removeEventListener(event, fn)
  }

  dispose() {
    this.clearStop()
    this.media.pause()
    this.media.removeAttribute('src')
    this.media.load()
    URL.revokeObjectURL(this.url)
  }

  private play() {
    this.media.play().catch((e) => console.error('Playback failed', e))
  }

  private clearStop() {
    this.stopAt = null
    cancelAnimationFrame(this.raf)
  }
}
