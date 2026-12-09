/**
 * Formats seconds as mm:ss.mmm, or h:mm:ss.mmm when `showHours` is set
 * (used for files an hour or longer, so every time on screen has the same shape).
 */
export function formatTime(seconds: number, showHours = seconds >= 3600): string {
  const totalMs = Math.max(0, Math.round(seconds * 1000))
  const ms = totalMs % 1000
  const totalS = Math.floor(totalMs / 1000)
  const s = totalS % 60
  const totalM = Math.floor(totalS / 60)
  const pad = (n: number, w = 2) => String(n).padStart(w, '0')
  if (showHours) return `${Math.floor(totalM / 60)}:${pad(totalM % 60)}:${pad(s)}.${pad(ms, 3)}`
  return `${pad(totalM)}:${pad(s)}.${pad(ms, 3)}`
}
