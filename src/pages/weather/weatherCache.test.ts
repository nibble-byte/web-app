import { buildOpenMeteoResponse } from '../../test/mocks/weatherFixtures'
import { parseForecast } from './parseForecast'
import { clearSavedForecast, readSavedForecast, saveForecast, WEATHER_CACHE_KEY } from './weatherCache'

const entry = () => ({
  location: { latitude: 47.6, longitude: -122.3, zip: '98101' },
  savedAt: Date.now(),
  partial: false,
  forecast: parseForecast({ ...buildOpenMeteoResponse(2, 0), timezone: 'America/Los_Angeles' }),
})

describe('offline forecast storage', () => {
  it('round-trips the forecast, aligned readings, location and timezone', () => {
    const saved = entry()
    expect(saveForecast(saved)).toBe(true)
    expect(readSavedForecast()).toEqual(saved)
    expect(clearSavedForecast()).toBe(true)
    expect(readSavedForecast()).toBeNull()
  })

  it.each(['broken json', '{}', '{"version":2}', '{"version":1,"location":{}}'])(
    'ignores an invalid or outdated snapshot: %s', value => {
      localStorage.setItem(WEATHER_CACHE_KEY, value)
      expect(readSavedForecast()).toBeNull()
    }
  )

  it('keeps online use functional when localStorage is unavailable', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota') })
    expect(saveForecast(entry())).toBe(false)
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked') })
    expect(readSavedForecast()).toBeNull()
  })
})
