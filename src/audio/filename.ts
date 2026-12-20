/** The suggested export name, e.g. "show_trim_12m30s-18m05s.mp3" (slice 5 makes it editable). */
export function suggestExportName(originalName: string, startSec: number, endSec: number, extension: string): string {
  const base = originalName.replace(/\.[^.]+$/, '') || 'audio'
  return `${base}_trim_${timeToken(startSec)}-${timeToken(endSec)}.${extension}`
}

/**
 * Whole seconds as "12m30s", or "1h02m05s" from an hour up. Rounded to the
 * millisecond first, like the times on screen, so 1439.9996 s (shown as
 * 24:00.000) becomes "24m00s", not "23m59s".
 */
export function timeToken(seconds: number): string {
  const total = Math.max(0, Math.floor(Math.round(seconds * 1000) / 1000))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  const pad = (n: number) => String(n).padStart(2, '0')
  return h > 0 ? `${h}h${pad(m)}m${pad(s)}s` : `${m}m${pad(s)}s`
}
