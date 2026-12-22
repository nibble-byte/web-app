import { readWeatherTimeZone, type WeatherTimeZone } from './weatherTime'

export interface DailyForecast {
  index: number
  time: string
  temperature_2m_max: number | null
  temperature_2m_min: number | null
  weathercode: number | null
  precipitation_probability_max: number | null
  windspeed_10m_max: number | null
  sunrise: string | null
  sunset: string | null
}

// Parallel arrays holding only valid points, so `time[i]` always matches `temperature_2m[i]`.
export const EXTRA_HOURLY_FIELDS = [
  'relativehumidity_2m',
  'dewpoint_2m',
  'snowfall',
  'winddirection_10m',
  'windgusts_10m',
  'cloudcover',
  'surface_pressure',
  'shortwave_radiation',
  'visibility',
  'us_aqi',
] as const
export type ExtraHourlyField = (typeof EXTRA_HOURLY_FIELDS)[number]

const mapExtra = <T>(read: (field: ExtraHourlyField) => T) =>
  Object.fromEntries(
    EXTRA_HOURLY_FIELDS.map((field) => [field, read(field)])
  ) as Record<ExtraHourlyField, T>

// `precipitation` is in inches and `precipitation_probability` a percentage; both are null when the hour has no reading.
export interface HourlyForecast {
  time: string[]
  temperature_2m: number[]
  precipitation: (number | null)[]
  precipitation_probability: (number | null)[]
  windspeed_10m: (number | null)[]
  // Remaining hourly readings, keyed by their Open-Meteo variable name.
  extra: Record<ExtraHourlyField, (number | null)[]>
}

export interface ParsedForecast {
  dailyForecasts: DailyForecast[]
  hourly: HourlyForecast
  timeZone?: WeatherTimeZone
  // Daily records dropped for having an invalid date or no usable measurement.
  omittedRecords: number
}

export const INCOMPLETE_FORECAST_MESSAGE =
  'The weather service returned incomplete forecast data. Please try again.'

export class IncompleteForecastError extends Error {
  constructor() {
    super(INCOMPLETE_FORECAST_MESSAGE)
    this.name = 'IncompleteForecastError'
  }
}

const TIMESTAMP = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2}))?)?$/

// Type guard: true for plain objects (not null, not arrays), so properties can be read safely from unknown data.
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

// Checks that a value is a local ISO date or timestamp with real calendar and clock values.
// Accepts local ISO dates or timestamps ("2026-03-10", "2026-03-10T06:30") and rejects impossible values.
export const isValidTimestamp = (value: unknown): value is string => {
  if (typeof value !== 'string') return false
  const match = TIMESTAMP.exec(value)
  if (!match) return false
  const [year, month, day, hour = '0', minute = '0', second = '0'] =
    match.slice(1)
  const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)))
  return (
    date.getUTCFullYear() === Number(year) &&
    date.getUTCMonth() === Number(month) - 1 &&
    date.getUTCDate() === Number(day) &&
    Number(hour) < 24 &&
    Number(minute) < 60 &&
    Number(second) < 60
  )
}

// Returns the value if it is a finite number, otherwise null (rejects strings, NaN and Infinity).
const finiteOrNull = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null

// Returns the value if it is a valid timestamp string, otherwise null.
const timestampOrNull = (value: unknown): string | null =>
  isValidTimestamp(value) ? value : null

// Reads a column (array) from an API section, or an empty array when it is missing or not an array.
const columnOf = (source: Record<string, unknown>, key: string): unknown[] => {
  const values = source[key]
  return Array.isArray(values) ? values : []
}

// Comparator that orders records chronologically by their ISO `time` string.
const byTime = <T extends { time: string }>(a: T, b: T) =>
  a.time < b.time ? -1 : a.time > b.time ? 1 : 0

// Removes records whose time repeats the previous one in a sorted list, keeping the first.
const withoutDuplicateTimes = <T extends { time: string }>(sorted: T[]): T[] =>
  sorted.filter((item, i) => i === 0 || item.time !== sorted[i - 1].time)

// Builds daily records from the API's column-oriented data, validating each day and measurement
// independently; returns the usable days (sorted, de-duplicated, indexed) and how many were dropped.
const parseDaily = (
  daily: unknown
): { forecasts: DailyForecast[]; omitted: number } => {
  if (!isRecord(daily) || !Array.isArray(daily.time)) {
    return { forecasts: [], omitted: 0 }
  }
  const maxTemps = columnOf(daily, 'temperature_2m_max')
  const minTemps = columnOf(daily, 'temperature_2m_min')
  const codes = columnOf(daily, 'weathercode')
  const rain = columnOf(daily, 'precipitation_probability_max')
  const winds = columnOf(daily, 'windspeed_10m_max')
  const sunrises = columnOf(daily, 'sunrise')
  const sunsets = columnOf(daily, 'sunset')

  const records: Omit<DailyForecast, 'index'>[] = []
  daily.time.forEach((time, i) => {
    if (!isValidTimestamp(time)) return
    const measurements = {
      temperature_2m_max: finiteOrNull(maxTemps[i]),
      temperature_2m_min: finiteOrNull(minTemps[i]),
      weathercode: finiteOrNull(codes[i]),
      precipitation_probability_max: finiteOrNull(rain[i]),
      windspeed_10m_max: finiteOrNull(winds[i]),
      sunrise: timestampOrNull(sunrises[i]),
      sunset: timestampOrNull(sunsets[i]),
    }
    if (Object.values(measurements).some((value) => value !== null)) {
      records.push({ time, ...measurements })
    }
  })

  const forecasts = withoutDuplicateTimes(records.sort(byTime)).map(
    (record, index) => ({ index, ...record })
  )
  return { forecasts, omitted: daily.time.length - forecasts.length }
}

// Builds the hourly series, keeping only points with a valid timestamp and finite temperature,
// sorted and de-duplicated so each time stays aligned with its temperature.
const parseHourly = (hourly: unknown): HourlyForecast => {
  const empty = {
    time: [],
    temperature_2m: [],
    precipitation: [],
    precipitation_probability: [],
    windspeed_10m: [],
    extra: mapExtra(() => []),
  }
  if (!isRecord(hourly) || !Array.isArray(hourly.time)) return empty
  const temperatures = columnOf(hourly, 'temperature_2m')
  const precipitation = columnOf(hourly, 'precipitation')
  const probability = columnOf(hourly, 'precipitation_probability')
  const winds = columnOf(hourly, 'windspeed_10m')
  const extraColumns = mapExtra((field) => columnOf(hourly, field))

  const points: {
    time: string
    temperature: number
    precipitation: number | null
    probability: number | null
    wind: number | null
    extra: Record<ExtraHourlyField, number | null>
  }[] = []
  hourly.time.forEach((time, i) => {
    const temperature = finiteOrNull(temperatures[i])
    if (isValidTimestamp(time) && temperature !== null) {
      points.push({
        time,
        temperature,
        precipitation: finiteOrNull(precipitation[i]),
        probability: finiteOrNull(probability[i]),
        wind: finiteOrNull(winds[i]),
        extra: mapExtra((field) => finiteOrNull(extraColumns[field][i])),
      })
    }
  })
  const sorted = withoutDuplicateTimes(points.sort(byTime))
  return {
    time: sorted.map((point) => point.time),
    temperature_2m: sorted.map((point) => point.temperature),
    precipitation: sorted.map((point) => point.precipitation),
    precipitation_probability: sorted.map((point) => point.probability),
    windspeed_10m: sorted.map((point) => point.wind),
    extra: mapExtra((field) => sorted.map((point) => point.extra[field])),
  }
}

// Validates the merged payload; hourly data alone can still make a day selectable.
export const parseForecast = (data: unknown): ParsedForecast => {
  const source = isRecord(data) ? data : {}
  const { forecasts, omitted } = parseDaily(source.daily)
  const hourly = parseHourly(source.hourly)
  const normalizedZone = isRecord(source.timeZone) ? source.timeZone : {}
  const timeZone = readWeatherTimeZone({
    timezone: normalizedZone.name, utc_offset_seconds: normalizedZone.offsetSeconds,
  }) ?? readWeatherTimeZone(source)
  if (forecasts.length === 0) {
    const dates = [...new Set(hourly.time.map((time) => time.slice(0, 10)))]
    if (dates.length === 0) throw new IncompleteForecastError()
    // Let users open the chart without passing hourly samples off as daily summaries.
    return {
      dailyForecasts: dates.map((time, index) => ({
        index,
        time,
        temperature_2m_max: null,
        temperature_2m_min: null,
        weathercode: null,
        precipitation_probability_max: null,
        windspeed_10m_max: null,
        sunrise: null,
        sunset: null,
      })),
      hourly,
      timeZone,
      omittedRecords: omitted,
    }
  }
  return {
    dailyForecasts: forecasts,
    hourly,
    timeZone,
    omittedRecords: omitted,
  }
}

// Combines two parsed forecasts by date/time; on duplicates the existing forecast wins. Days are re-sorted and re-indexed.
export const mergeForecasts = (
  existing: ParsedForecast,
  additional: ParsedForecast
): ParsedForecast => {
  const known = new Set(existing.dailyForecasts.map((day) => day.time))
  const days = [
    ...existing.dailyForecasts,
    ...additional.dailyForecasts.filter((day) => !known.has(day.time)),
  ]
    .sort(byTime)
    .map((day, index) => ({ ...day, index }))

  const points = new Map<
    string,
    {
      temperature: number
      precipitation: number | null
      probability: number | null
      wind: number | null
      extra: Record<ExtraHourlyField, number | null>
    }
  >()
  for (const hourly of [additional.hourly, existing.hourly]) {
    hourly.time.forEach((time, i) =>
      points.set(time, {
        temperature: hourly.temperature_2m[i],
        precipitation: hourly.precipitation[i],
        probability: hourly.precipitation_probability[i],
        wind: hourly.windspeed_10m[i],
        extra: mapExtra((field) => hourly.extra[field][i] ?? null),
      })
    )
  }
  const times = [...points.keys()].sort()

  return {
    dailyForecasts: days,
    timeZone: existing.timeZone ?? additional.timeZone,
    hourly: {
      time: times,
      temperature_2m: times.map((t) => points.get(t)!.temperature),
      precipitation: times.map((t) => points.get(t)!.precipitation),
      precipitation_probability: times.map((t) => points.get(t)!.probability),
      windspeed_10m: times.map((t) => points.get(t)!.wind),
      extra: mapExtra((field) =>
        times.map((t) => points.get(t)!.extra[field])
      ),
    },
    omittedRecords: existing.omittedRecords + additional.omittedRecords,
  }
}
