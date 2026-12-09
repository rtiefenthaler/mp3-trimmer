/** Builds tiny synthetic MP3 and WAV files in memory for tests. No real audio needed. */

/** A 4-byte MPEG-1 Layer III header: 44.1 kHz, no CRC, stereo. bitrateIndex 14 = 320 kbps, 9 = 128 kbps. */
export function mp3Header(bitrateIndex = 14, padding = 0, mono = false): Uint8Array {
  return new Uint8Array([0xff, 0xfb, (bitrateIndex << 4) | (0 << 2) | (padding << 1), mono ? 0xc0 : 0x00])
}

export function frameLength(bitrateKbps: number, padding = 0): number {
  return Math.floor((144 * bitrateKbps * 1000) / 44100) + padding
}

const KBPS = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320]

/** One silent-ish frame: a valid header followed by zero bytes. */
export function mp3Frame(bitrateIndex = 14, padding = 0): Uint8Array {
  const f = new Uint8Array(frameLength(KBPS[bitrateIndex], padding))
  f.set(mp3Header(bitrateIndex, padding))
  return f
}

/** A LAME "Info" frame (stereo MPEG-1, so the tag sits at byte 36) with encoder delay and padding. */
export function infoFrame(delay: number, pad: number, tag: 'Info' | 'Xing' = 'Info'): Uint8Array {
  const f = mp3Frame(14)
  const at = 36
  f.set([...tag].map((c) => c.charCodeAt(0)), at)
  f.set([0, 0, 0, 0x0f], at + 4) // flags: frames, bytes, TOC, quality
  const lame = at + 8 + 4 + 4 + 100 + 4
  f.set([...'LAME3.100'].map((c) => c.charCodeAt(0)), lame)
  f[lame + 21] = delay >> 4
  f[lame + 22] = ((delay & 0x0f) << 4) | (pad >> 8)
  f[lame + 23] = pad & 0xff
  return f
}

export function id3v2(bodySize: number): Uint8Array {
  const t = new Uint8Array(10 + bodySize)
  t.set([0x49, 0x44, 0x33, 4, 0, 0])
  t[6] = (bodySize >> 21) & 0x7f
  t[7] = (bodySize >> 14) & 0x7f
  t[8] = (bodySize >> 7) & 0x7f
  t[9] = bodySize & 0x7f
  // Fill with bytes that look like frame syncs, to make sure the tag is skipped.
  for (let i = 10; i < t.length; i += 7) t.set([0xff, 0xfb], i)
  return t
}

export function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let o = 0
  for (const p of parts) {
    out.set(p, o)
    o += p.length
  }
  return out
}

export function blob(bytes: Uint8Array): Blob {
  return new Blob([bytes as BlobPart])
}

/** A PCM WAV with an extra LIST chunk before the data, as many recorders write. */
export function wav(opts: { channels: number; sampleRate: number; bits: number; frames: number; float?: boolean; dataSizeOverride?: number }): Uint8Array {
  const { channels, sampleRate, bits, frames } = opts
  const blockAlign = (channels * bits) / 8
  const dataSize = frames * blockAlign
  const list = new Uint8Array(8 + 5 + 1) // odd-sized chunk + pad byte
  list.set([...'LIST'].map((c) => c.charCodeAt(0)))
  new DataView(list.buffer).setUint32(4, 5, true)
  const header = new Uint8Array(12 + 24)
  const v = new DataView(header.buffer)
  header.set([...'RIFF'].map((c) => c.charCodeAt(0)))
  v.setUint32(4, 4 + 24 + list.length + 8 + dataSize, true)
  header.set([...'WAVEfmt '].map((c) => c.charCodeAt(0)), 8)
  v.setUint32(16, 16, true)
  v.setUint16(20, opts.float ? 3 : 1, true)
  v.setUint16(22, channels, true)
  v.setUint32(24, sampleRate, true)
  v.setUint32(28, sampleRate * blockAlign, true)
  v.setUint16(32, blockAlign, true)
  v.setUint16(34, bits, true)
  const dataHead = new Uint8Array(8)
  dataHead.set([...'data'].map((c) => c.charCodeAt(0)))
  new DataView(dataHead.buffer).setUint32(4, opts.dataSizeOverride ?? dataSize, true)
  return concat(header, list, dataHead, new Uint8Array(dataSize))
}
