// Open-Meteo's ISO timestamps have no offset: they describe the searched
// location's wall clock. Keep that clock on a UTC-numbered axis (not an
// absolute-instant axis) so hours from all sources stay aligned and are never
// reinterpreted in the browser's zone or distorted by its DST transitions.
export interface WeatherTimeZone {
  name?: string
  offsetSeconds?: number
}

export const readWeatherTimeZone = (payload: unknown): WeatherTimeZone | undefined => {
  if (typeof payload !== 'object' || payload === null) return
  const { timezone, utc_offset_seconds } = payload as Record<string, unknown>
  let name: string | undefined
  if (typeof timezone === 'string' && timezone) {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: timezone })
      name = timezone
    } catch { /* A valid numeric offset can still be used. */ }
  }
  const offsetSeconds = typeof utc_offset_seconds === 'number' &&
    Number.isInteger(utc_offset_seconds) && Math.abs(utc_offset_seconds) <= 86400
    ? utc_offset_seconds : undefined
  return name || offsetSeconds !== undefined ? { name, offsetSeconds } : undefined
}

// Project an actual instant onto the same wall-clock axis. Prefer the named zone
// so the current time follows DST even if a previously fetched offset is stale.
// Without metadata (e.g. an incomplete response), retain the browser-local fallback.
export const locationWallTime = (instant: number, zone?: WeatherTimeZone): number => {
  const date = new Date(instant)
  if (zone?.name) {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: zone.name, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    }).formatToParts(date)
    const get = (type: Intl.DateTimeFormatPartTypes) =>
      Number(parts.find((part) => part.type === type)?.value)
    return Date.UTC(get('year'), get('month') - 1, get('day'),
      get('hour'), get('minute'), get('second'), date.getUTCMilliseconds())
  }
  return instant + (zone?.offsetSeconds !== undefined
    ? zone.offsetSeconds * 1000 : -date.getTimezoneOffset() * 60_000)
}

export const locationToday = (zone?: WeatherTimeZone, instant = Date.now()): string =>
  new Date(locationWallTime(instant, zone)).toISOString().slice(0, 10)
