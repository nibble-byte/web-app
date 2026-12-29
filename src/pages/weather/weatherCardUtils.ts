import moment from 'moment'

export const SCROLL_SETTLE_MS = 180

export type HourlyPoint = {
  timestamp: string
  ts: number
  time: string
  [field: string]: number | string | null | undefined
}

export const readingOf = (point: HourlyPoint, field: string): number | null => {
  const value = point[field]
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

type SurroundingHours = {
  a: HourlyPoint
  b: HourlyPoint
  ratio: number
}

export const surroundingHours = (
  points: HourlyPoint[],
  at: number
): SurroundingHours | null => {
  if (points.length === 0 || at < points[0].ts || at > points[points.length - 1].ts) return null
  let lo = 0
  let hi = points.length - 1
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2)
    if (points[mid].ts < at) lo = mid + 1
    else hi = mid
  }
  const b = points[lo]
  const a = points[Math.max(0, lo - (b.ts === at ? 0 : 1))]
  return { a, b, ratio: b.ts === a.ts ? 0 : (at - a.ts) / (b.ts - a.ts) }
}

export const interpolateReading = (
  hours: SurroundingHours,
  field: string
): number | null => {
  const x = readingOf(hours.a, field)
  const y = readingOf(hours.b, field)
  return x === null || y === null ? null : x + (y - x) * hours.ratio
}

export const interpolateAt = (
  points: HourlyPoint[],
  at: number,
  fields: string[]
): HourlyPoint | null => {
  const hours = surroundingHours(points, at)
  if (!hours) return null
  const result: HourlyPoint = {
    timestamp: '',
    ts: at,
    time: moment.utc(at).format('h:mm A'),
  }
  for (const field of fields) {
    result[field] = interpolateReading(hours, field)
  }
  return result
}

// Only the small reading displays subscribe to the live cursor. The WeatherCard
// and the Recharts trees still receive settled state, not every scroll event.
export const createLiveCursor = () => {
  let timestamp: number | null = null
  const listeners = new Set<() => void>()
  return {
    getSnapshot: () => timestamp,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    set: (next: number | null) => {
      if (timestamp === next) return
      timestamp = next
      listeners.forEach(listener => listener())
    },
  }
}

export type LiveCursor = ReturnType<typeof createLiveCursor>
