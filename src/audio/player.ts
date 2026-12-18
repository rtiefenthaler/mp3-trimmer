/**
 * Playback through a plain <audio> element on an object URL: the browser
 * streams from the file, so nothing is decoded into memory up front.
 */
export class Player {
  readonly media: HTMLAudioElement
  private readonly url: string

  constructor(file: Blob) {
    this.url = URL.createObjectURL(file)
    this.media = new Audio()
    this.media.preload = 'auto'
    this.media.src = this.url
  }

  get currentTime(): number {
    return this.media.currentTime
  }

  get playing(): boolean {
    return !this.media.paused && !this.media.ended
  }

  seek(seconds: number) {
    this.media.currentTime = Math.max(0, seconds)
  }

  toggle() {
    if (this.playing) this.media.pause()
    else this.media.play().catch((e) => console.error('Playback failed', e))
  }

  /** Subscribes to play/pause/ended/error; returns an unsubscribe function. */
  on(event: 'play' | 'pause' | 'ended' | 'error', fn: () => void): () => void {
    this.media.addEventListener(event, fn)
    return () => this.media.removeEventListener(event, fn)
  }

  dispose() {
    this.media.pause()
    this.media.removeAttribute('src')
    this.media.load()
    URL.revokeObjectURL(this.url)
  }
}
