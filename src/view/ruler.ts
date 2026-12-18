/** Time ruler tick spacing and labels. Pure math, unit tested. */

/** Candidate spacings between labelled ticks, in seconds. */
const STEPS = [
  0.001, 0.002, 0.005, 0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600,
  7200,
]

export interface RulerTicks {
  /** Seconds between labelled ticks. */
  step: number
  /** Seconds between small unlabelled ticks. */
  minorStep: number
  /** Labelled tick times within the range. */
  major: number[]
  minor: number[]
}

/**
 * Picks the smallest spacing that keeps labels at least `minLabelPx` apart,
 * and lists the ticks between `start` and `end`.
 */
export function rulerTicks(start: number, end: number, secondsPerPx: number, minLabelPx = 90): RulerTicks {
  const step = STEPS.find((s) => s / secondsPerPx >= minLabelPx) ?? STEPS[STEPS.length - 1]
  const minorStep = chooseMinor(step, secondsPerPx)
  const major: number[] = []
  const minor: number[] = []
  // Integer tick indices avoid floating-point drift (0.1 * 3 !== 0.3).
  const first = Math.ceil(start / minorStep - 1e-9)
  const last = Math.floor(end / minorStep + 1e-9)
  const perMajor = Math.round(step / minorStep)
  for (let i = first; i <= last; i++) {
    const t = round(i * minorStep)
    if (i % perMajor === 0) major.push(t)
    else minor.push(t)
  }
  return { step, minorStep, major, minor }
}

/** Divides a step into 2, 4, 5, or 10 small ticks, as long as they stay at least 6 px apart. */
function chooseMinor(step: number, secondsPerPx: number): number {
  for (const parts of [10, 5, 4, 3, 2]) {
    const m = step / parts
    const nice = STEPS.includes(round(m)) || Number.isInteger(round(m))
    if (nice && m / secondsPerPx >= 6) return round(m)
  }
  return step
}

const round = (t: number) => Math.round(t * 1e6) / 1e6 + 0 // "+ 0" turns -0 into 0

/** Label for a tick: as many decimals as the step needs, hours shown for long files. */
export function formatTick(t: number, step: number, showHours: boolean): string {
  const decimals = step >= 1 ? 0 : step >= 0.1 ? 1 : step >= 0.01 ? 2 : 3
  const scale = 10 ** decimals
  const totalUnits = Math.round(t * scale)
  const frac = totalUnits % scale
  const totalS = Math.floor(totalUnits / scale)
  const s = totalS % 60
  const totalM = Math.floor(totalS / 60)
  const pad = (n: number) => String(n).padStart(2, '0')
  const base = showHours ? `${Math.floor(totalM / 60)}:${pad(totalM % 60)}:${pad(s)}` : `${pad(totalM)}:${pad(s)}`
  return decimals ? `${base}.${String(frac).padStart(decimals, '0')}` : base
}

/** Short description of how much is on screen, e.g. "12.5 s" or "1 h 30 min". */
export function describeSpan(seconds: number): string {
  if (seconds < 10) return `${seconds.toFixed(2)} s`
  if (seconds < 60) return `${seconds.toFixed(1)} s`
  if (seconds < 3600) {
    const m = Math.floor(seconds / 60)
    const s = Math.round(seconds % 60)
    return s ? `${m} min ${s} s` : `${m} min`
  }
  const h = Math.floor(seconds / 3600)
  const m = Math.round((seconds % 3600) / 60)
  return m ? `${h} h ${m} min` : `${h} h`
}
