/**
 * Reads byte ranges from a Blob (a File is a Blob) without loading the whole file.
 * Keeps one buffered window so many small sequential reads stay cheap.
 */
export class BlobReader {
  readonly size: number
  private buf = new Uint8Array(0)
  private bufStart = 0
  private readonly blob: Blob
  private readonly windowSize: number

  constructor(blob: Blob, windowSize = 8 * 1024 * 1024) {
    this.blob = blob
    this.size = blob.size
    this.windowSize = windowSize
  }

  /** Bytes [start, end), clamped to the file. Copy them if you keep them past the next call. */
  async read(start: number, end: number): Promise<Uint8Array> {
    end = Math.min(end, this.size)
    if (start >= end) return new Uint8Array(0)
    const bufEnd = this.bufStart + this.buf.length
    if (start < this.bufStart || end > bufEnd) {
      const fetchEnd = Math.min(this.size, Math.max(end, start + this.windowSize))
      this.buf = new Uint8Array(await this.blob.slice(start, fetchEnd).arrayBuffer())
      this.bufStart = start
    }
    return this.buf.subarray(start - this.bufStart, end - this.bufStart)
  }
}

export async function readBytes(blob: Blob, start: number, end: number): Promise<Uint8Array> {
  return new Uint8Array(await blob.slice(start, end).arrayBuffer())
}

export function ascii(bytes: Uint8Array, start: number, length: number): string {
  let s = ''
  for (let i = start; i < start + length && i < bytes.length; i++) s += String.fromCharCode(bytes[i])
  return s
}
