import { parseForecast, type ParsedForecast } from './parseForecast'

export const WEATHER_CACHE_KEY = 'nibble-byte.weather.v1'

export interface ForecastLocation {
  latitude: number
  longitude: number
  zip: string | null
}

export interface SavedForecast {
  location: ForecastLocation
  savedAt: number
  partial: boolean
  forecast: ParsedForecast
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

const dailyFields = [
  'time', 'temperature_2m_max', 'temperature_2m_min', 'weathercode',
  'precipitation_probability_max', 'windspeed_10m_max', 'sunrise', 'sunset',
] as const

// Reuse the API parser for untrusted or outdated persisted data. It validates
// timestamps and columns and rebuilds aligned arrays and location timezone.
export const readSavedForecast = (): SavedForecast | null => {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(WEATHER_CACHE_KEY) ?? 'null')
    if (!isRecord(stored) || stored.version !== 1 || !isRecord(stored.location) ||
        !isRecord(stored.forecast) || typeof stored.savedAt !== 'number' ||
        !Number.isFinite(stored.savedAt) || stored.savedAt <= 0 ||
        stored.savedAt > Date.now() + 60_000 || typeof stored.partial !== 'boolean') return null
    const { latitude, longitude, zip } = stored.location
    if (typeof latitude !== 'number' || !Number.isFinite(latitude) || Math.abs(latitude) > 90 ||
        typeof longitude !== 'number' || !Number.isFinite(longitude) || Math.abs(longitude) > 180 ||
        (zip !== null && (typeof zip !== 'string' || !/^\d{5}$/.test(zip)))) return null
    const { dailyForecasts, hourly, timeZone } = stored.forecast
    if (!Array.isArray(dailyForecasts) || !dailyForecasts.every(isRecord) || !isRecord(hourly)) return null
    const parsed = parseForecast({
      daily: Object.fromEntries(dailyFields.map(field => [field, dailyForecasts.map(day => day[field])])),
      hourly: { ...hourly, ...(isRecord(hourly.extra) ? hourly.extra : {}) },
      timeZone,
    })
    return {
      location: { latitude, longitude, zip },
      savedAt: stored.savedAt,
      partial: stored.partial || parsed.omittedRecords > 0,
      forecast: parsed,
    }
  } catch {
    return null
  }
}

export const saveForecast = (entry: SavedForecast): boolean => {
  try {
    localStorage.setItem(WEATHER_CACHE_KEY, JSON.stringify({ version: 1, ...entry }))
    return true
  } catch {
    // Private browsing, quota or policy may prevent persistence. Live data still works.
    return false
  }
}

export const clearSavedForecast = (): boolean => {
  try {
    localStorage.removeItem(WEATHER_CACHE_KEY)
    return true
  } catch {
    return false
  }
}

export const forecastLocationLabel = (location: ForecastLocation) =>
  location.zip ? `ZIP ${location.zip}` : `${location.latitude.toFixed(2)}°, ${location.longitude.toFixed(2)}°`
