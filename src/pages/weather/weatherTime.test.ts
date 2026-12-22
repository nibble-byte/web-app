import { locationToday, locationWallTime, readWeatherTimeZone } from './weatherTime'

describe('forecast location clock', () => {
  const ny = { name: 'America/New_York', offsetSeconds: -18000 }
  const sf = { name: 'America/Los_Angeles' }

  it('projects the same instant to each city without consulting the browser zone', () => {
    const instant = Date.parse('2026-12-22T03:30:00Z')
    expect(locationWallTime(instant, ny)).toBe(Date.parse('2026-12-21T22:30:00Z'))
    expect(locationWallTime(instant, sf)).toBe(Date.parse('2026-12-21T19:30:00Z'))
  })

  it('uses the forecast date across midnight and month boundaries', () => {
    const instant = Date.parse('2027-01-01T05:30:00Z')
    expect(locationToday(ny, instant)).toBe('2027-01-01')
    expect(locationToday(sf, instant)).toBe('2026-12-31')
  })

  it('uses the named zone over a stale offset after daylight saving changes', () => {
    const instant = Date.parse('2026-07-01T12:00:00Z')
    expect(locationWallTime(instant, ny)).toBe(Date.parse('2026-07-01T08:00:00Z'))
  })

  it('uses an offset when the zone name is missing or invalid, including zero and fractions of an hour', () => {
    const instant = Date.parse('2026-12-22T03:30:00Z')
    const zone = readWeatherTimeZone({ timezone: 'not/a/zone', utc_offset_seconds: 19800 })
    expect(locationWallTime(instant, zone)).toBe(Date.parse('2026-12-22T09:00:00Z'))
    expect(locationWallTime(instant, readWeatherTimeZone({ utc_offset_seconds: 0 }))).toBe(instant)
    expect(readWeatherTimeZone({ utc_offset_seconds: '0' })).toBeUndefined()
  })
})
