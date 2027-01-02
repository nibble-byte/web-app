import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import Weather from './weather'
import { readSavedForecast, WEATHER_CACHE_KEY } from './weatherCache'
import { renderWithProviders } from '../../test/renderWithProviders'
import { jsonResponse, mockFetch } from '../../test/mocks/network'
import {
  buildOpenMeteoResponse,
  zippopotamResponse,
} from '../../test/mocks/weatherFixtures'

const openMeteoRoutes = () => [
  {
    match: 'archive-api.open-meteo.com',
    handler: () => jsonResponse(buildOpenMeteoResponse(2, 0)),
  },
  {
    match: 'api.open-meteo.com/v1/forecast',
    handler: () => jsonResponse(buildOpenMeteoResponse(2, 2)),
  },
]

const renderWeather = () => renderWithProviders(<Weather />)

const stubGeolocation = (
  impl: (success: PositionCallback, error: PositionErrorCallback) => void
) => {
  vi.stubGlobal('navigator', {
    ...navigator,
    geolocation: { getCurrentPosition: impl },
  })
}

describe('Weather', () => {
  it('saves a location and restores its calendar and hourly readings after an offline reopen', async () => {
    const user = userEvent.setup()
    const fetchMock = mockFetch([
      { match: 'zippopotam.us', handler: () => jsonResponse(zippopotamResponse()) },
      ...openMeteoRoutes(),
    ])
    const { unmount } = renderWeather()
    await user.type(screen.getByLabelText('Zip Code'), '98101')
    await user.click(screen.getByRole('button', { name: 'Search' }))
    await screen.findByText('Daily forecast')
    await waitFor(() => expect(screen.queryByText('Loading more weather data…')).not.toBeInTheDocument())
    const cached = readSavedForecast()
    expect(cached?.location.zip).toBe('98101')
    expect(cached?.forecast.dailyForecasts).toHaveLength(4)
    unmount()

    const calls = fetchMock.mock.calls.filter(([url]) => String(url).includes('open-meteo')).length
    const connection = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    renderWeather()
    expect(screen.getByText('Offline forecast · ZIP 98101')).toBeVisible()
    expect(screen.getByText(/Last downloaded:/)).toHaveTextContent('May be outdated')
    expect(screen.getByRole('button', { name: 'Search' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Refresh forecast' })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: /March 12/ }))
    expect(screen.getByText('Hourly Weather')).toBeInTheDocument()
    expect(fetchMock.mock.calls.filter(([url]) => String(url).includes('open-meteo'))).toHaveLength(calls)
    connection.mockReturnValue(true)
    fireEvent(window, new Event('online'))
    expect(screen.getByText('Saved forecast · ZIP 98101')).toBeVisible()
    expect(screen.getByRole('button', { name: 'Refresh forecast' })).toBeEnabled()
    expect(screen.getByText('Hourly Weather')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Clear saved forecast' }))
    expect(localStorage.getItem(WEATHER_CACHE_KEY)).toBeNull()
    expect(screen.queryByText('Hourly Weather')).not.toBeInTheDocument()
  })

  it('retains a saved forecast and timestamp when refreshing fails, then recovers', async () => {
    const user = userEvent.setup()
    let healthy = true
    mockFetch([
      { match: 'zippopotam.us', handler: () => jsonResponse(zippopotamResponse()) },
      { match: 'open-meteo.com', handler: () => healthy
        ? jsonResponse(buildOpenMeteoResponse(2, 0))
        : new Response('', { status: 503 }) },
    ])
    const { unmount } = renderWeather()
    await user.type(screen.getByLabelText('Zip Code'), '98101')
    await user.click(screen.getByRole('button', { name: 'Search' }))
    await screen.findByText('Daily forecast')
    await waitFor(() => expect(screen.queryByText('Loading more weather data…')).not.toBeInTheDocument())
    const original = localStorage.getItem(WEATHER_CACHE_KEY)
    unmount()
    healthy = false
    renderWeather()
    expect(screen.getByText('Saved forecast · ZIP 98101')).toBeVisible()
    await user.click(screen.getByRole('button', { name: 'Refresh forecast' }))
    expect(await screen.findByRole('alert')).toBeVisible()
    expect(screen.getByText('Saved forecast · ZIP 98101')).toBeVisible()
    expect(localStorage.getItem(WEATHER_CACHE_KEY)).toBe(original)
    healthy = true
    await user.click(screen.getByRole('button', { name: 'Refresh forecast' }))
    expect(await screen.findByText('Forecast · ZIP 98101')).toBeVisible()
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument())
  })

  it('shows an offline instruction when there is no saved forecast', () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    renderWeather()
    expect(screen.getByText(/Connect to the internet and download a forecast first/)).toBeVisible()
    expect(screen.getByRole('button', { name: 'Use my location' })).toBeDisabled()
  })

  it('shows the empty state before any search', () => {
    renderWeather()
    expect(screen.getByText('Your forecast is waiting.')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('disables searching until a zip code is entered', async () => {
    const user = userEvent.setup()
    renderWeather()
    const search = screen.getByRole('button', { name: 'Search' })
    expect(search).toBeDisabled()
    await user.type(screen.getByLabelText('Zip Code'), '98101')
    expect(search).toBeEnabled()
  })

  it('uses the searched location date and hour through the fetch, calendar and card', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-03-11T04:30:00Z')) // 00:30 in New York, previous day in California
    try {
      mockFetch([
        { match: 'zippopotam.us/us/10001', handler: () => jsonResponse(zippopotamResponse('40.75', '-73.99')) },
        { match: 'archive-api.open-meteo.com', handler: () => jsonResponse({ ...buildOpenMeteoResponse(1, 0), timezone: 'America/New_York' }) },
        { match: 'api.open-meteo.com/v1/forecast', handler: () => jsonResponse({ ...buildOpenMeteoResponse(2, 1), timezone: 'America/New_York' }) },
      ])
      renderWeather()
      fireEvent.change(screen.getByLabelText('Zip Code'), { target: { value: '10001' } })
      fireEvent.click(screen.getByRole('button', { name: 'Search' }))
      const today = await screen.findByRole('button', { name: /Wednesday, March 11, high/ })
      expect(today).toHaveTextContent('Today')
      fireEvent.click(today)
      expect(await screen.findByText('TODAY’S CONDITIONS')).toBeInTheDocument()
      expect(screen.getByText('NOW')).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Jump to Now' })).not.toBeInTheDocument()
      expect(screen.getByText('TEMPERATURE').parentElement).toHaveTextContent('50.5°F')
      fireEvent.click(screen.getByRole('button', { name: /Tuesday, March 10, high/ }))
      fireEvent.click(screen.getByRole('button', { name: 'Jump to Now' }))
      expect(screen.getByText('TODAY’S CONDITIONS')).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Jump to Now' })).not.toBeInTheDocument()
      expect(screen.getByText('TEMPERATURE').parentElement).toHaveTextContent('50.5°F')
    } finally {
      vi.useRealTimers()
    }
  })

  it('loads and displays a forecast for a zip code', async () => {
    const user = userEvent.setup()
    const fetchMock = mockFetch([
      {
        match: 'zippopotam.us/us/98101',
        handler: () => jsonResponse(zippopotamResponse()),
      },
      ...openMeteoRoutes(),
    ])
    renderWeather()

    await user.type(screen.getByLabelText('Zip Code'), '98101')
    await user.click(screen.getByRole('button', { name: 'Search' }))

    expect(await screen.findByText('Daily forecast')).toBeInTheDocument()
    expect(
      screen.queryByText('Your forecast is waiting.')
    ).not.toBeInTheDocument()
    expect(
      screen.queryByText('Finding your forecast...')
    ).not.toBeInTheDocument()
    const weatherUrls = fetchMock.mock.calls
      .map(([url]) => String(url))
      .filter((url) => url.includes('open-meteo'))
    expect(
      weatherUrls.every(
        (url) =>
          url.includes('latitude=47.6') && url.includes('longitude=-122.3')
      )
    ).toBe(true)
  })

  it('shows forecast days before history and air quality, and keeps the selected date', async () => {
    const user = userEvent.setup()
    let releaseHistory!: (response: Response) => void
    const history = new Promise<Response>((resolve) => { releaseHistory = resolve })
    let releaseAirQuality!: (response: Response) => void
    const airQuality = new Promise<Response>((resolve) => { releaseAirQuality = resolve })
    mockFetch([
      { match: 'zippopotam.us', handler: () => jsonResponse(zippopotamResponse()) },
      { match: 'archive-api.open-meteo.com', handler: () => history },
      { match: 'air-quality-api.open-meteo.com', handler: () => airQuality },
      {
        match: 'api.open-meteo.com/v1/forecast',
        handler: () => jsonResponse(buildOpenMeteoResponse(2, 2)),
      },
    ])
    renderWeather()

    await user.type(screen.getByLabelText('Zip Code'), '98101')
    await user.click(screen.getByRole('button', { name: 'Search' }))

    expect(await screen.findByText('Daily forecast')).toBeInTheDocument()
    expect(screen.getByText('Loading more weather data…')).toBeInTheDocument()
    expect(readSavedForecast()?.forecast.dailyForecasts).toHaveLength(2)
    expect(screen.queryByText('Finding your forecast...')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /March 10, no forecast/ })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: /March 12/ }))

    await act(async () => { releaseHistory(jsonResponse(buildOpenMeteoResponse(2, 0))) })
    expect(screen.getByRole('button', { name: /March 10/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /March 12/ })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByText('Loading more weather data…')).toBeInTheDocument()

    await act(async () => {
      releaseAirQuality(jsonResponse({
        hourly: { time: ['2026-03-12T01:00'], us_aqi: [42] },
      }))
    })
    expect(screen.queryByText('Loading more weather data…')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /March 12/ })).toHaveAttribute('aria-pressed', 'true')
  })

  it('keeps the first available days visible when another source fails later', async () => {
    const user = userEvent.setup()
    let releaseForecast!: (response: Response) => void
    const forecast = new Promise<Response>((resolve) => { releaseForecast = resolve })
    mockFetch([
      { match: 'zippopotam.us', handler: () => jsonResponse(zippopotamResponse()) },
      {
        match: 'archive-api.open-meteo.com',
        handler: () => jsonResponse(buildOpenMeteoResponse(2, 0)),
      },
      { match: 'api.open-meteo.com/v1/forecast', handler: () => forecast },
    ])
    renderWeather()

    await user.type(screen.getByLabelText('Zip Code'), '98101')
    await user.click(screen.getByRole('button', { name: 'Search' }))
    expect(await screen.findByRole('button', { name: /March 10, high/ })).toBeEnabled()
    expect(screen.getByText('Loading more weather data…')).toBeInTheDocument()

    await act(async () => { releaseForecast(new Response('', { status: 503 })) })
    expect(screen.getByRole('button', { name: /March 10, high/ })).toBeEnabled()
    expect(screen.getByRole('status')).toHaveTextContent('Showing the available forecast')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('shows an error for an invalid zip code', async () => {
    const user = userEvent.setup()
    mockFetch([
      {
        match: 'zippopotam.us',
        handler: () => new Response('{}', { status: 404 }),
      },
    ])
    renderWeather()

    await user.type(screen.getByLabelText('Zip Code'), '00000')
    await user.click(screen.getByRole('button', { name: 'Search' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Invalid zip code or failed to fetch location.'
    )
    expect(screen.queryByText('Daily forecast')).not.toBeInTheDocument()
  })

  it('shows an error when the weather API fails', async () => {
    const user = userEvent.setup()
    mockFetch([
      {
        match: 'zippopotam.us',
        handler: () => jsonResponse(zippopotamResponse()),
      },
      {
        match: 'open-meteo.com',
        handler: () =>
          new Response('', { status: 500, statusText: 'Server Error' }),
      },
    ])
    renderWeather()

    await user.type(screen.getByLabelText('Zip Code'), '98101')
    await user.click(screen.getByRole('button', { name: 'Search' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Error fetching historical weather data'
    )
  })

  it('shows an error for a malformed geocoding response', async () => {
    const user = userEvent.setup()
    mockFetch([
      { match: 'zippopotam.us', handler: () => jsonResponse({ places: [] }) },
    ])
    renderWeather()

    await user.type(screen.getByLabelText('Zip Code'), '98101')
    await user.click(screen.getByRole('button', { name: 'Search' }))

    expect(await screen.findByRole('alert')).toBeInTheDocument()
  })

  describe('forecast data validation', () => {
    const INCOMPLETE =
      'The weather service returned incomplete forecast data. Please try again.'
    const PARTIAL =
      'Some weather information is unavailable. Showing the available forecast.'

    const searchWith = async (payload: () => unknown) => {
      const user = userEvent.setup()
      mockFetch([
        {
          match: 'zippopotam.us',
          handler: () => jsonResponse(zippopotamResponse()),
        },
        { match: 'open-meteo.com', handler: () => jsonResponse(payload()) },
      ])
      renderWeather()
      await user.type(screen.getByLabelText('Zip Code'), '98101')
      await user.click(screen.getByRole('button', { name: 'Search' }))
      return user
    }

    const expectIncompleteMessage = async () => {
      expect(await screen.findByRole('alert')).toHaveTextContent(INCOMPLETE)
      expect(screen.queryByText('Daily forecast')).not.toBeInTheDocument()
      expect(
        screen.queryByText('Finding your forecast...')
      ).not.toBeInTheDocument()
    }

    const withDaily = (change: (daily: Record<string, unknown>) => void) => {
      const data = buildOpenMeteoResponse(2, 0)
      change(data.daily as unknown as Record<string, unknown>)
      return data
    }

    it('shows the forecast for valid daily data', async () => {
      await searchWith(() => buildOpenMeteoResponse(2, 0))
      expect(await screen.findByText('Daily forecast')).toBeInTheDocument()
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    })

    it.each([
      ['an empty body', {}],
      ['daily set to null', { daily: null, hourly: null }],
      ['daily that is not an object', { daily: 'oops', hourly: {} }],
      ['empty daily arrays', { daily: { time: [] }, hourly: {} }],
    ])('shows an incomplete-data message for %s', async (_, payload) => {
      await searchWith(() => payload)
      await expectIncompleteMessage()
    })

    it('lets users open the hourly outlook when no daily summaries are available', async () => {
      const user = await searchWith(() => ({ hourly: buildOpenMeteoResponse(2, 0).hourly }))
      expect(await screen.findByText('Daily forecast')).toBeInTheDocument()
      expect(screen.getByRole('status')).toHaveTextContent(PARTIAL)
      await user.click(screen.getByRole('button', { name: /March 10/ }))
      expect(screen.getByText('Hourly Weather')).toBeInTheDocument()
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    })

    it.each([
      'temperature_2m_max',
      'temperature_2m_min',
      'weathercode',
      'windspeed_10m_max',
      'sunrise',
      'sunset',
      'precipitation_probability_max',
    ])('still shows the forecast when daily.%s is missing', async (key) => {
      await searchWith(() => withDaily((daily) => delete daily[key]))
      expect(await screen.findByText('Daily forecast')).toBeInTheDocument()
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    })

    it('shows days with a short array or null value using placeholders', async () => {
      const user = await searchWith(() =>
        withDaily((daily) => {
          daily.weathercode = [1]
          daily.temperature_2m_max = [null, 61]
          daily.precipitation_probability_max = [null, null]
        })
      )
      await screen.findByText('Daily forecast')

      const first = screen.getByRole('button', {
        name: /March 10, high temperature unavailable, chance of rain unavailable/,
      })
      await user.click(first)

      expect(screen.getByText('DAILY CONDITIONS')).toBeInTheDocument()
      expect(screen.getByRole('button', { name: /March 10/ })).toHaveAttribute(
        'aria-pressed',
        'true'
      )
      expect(screen.getAllByLabelText('Unavailable').length).toBeGreaterThan(0)
      expect(document.body).not.toHaveTextContent(/NaN|undefined|Invalid date/)
      expect(
        screen.queryByText('0%', { ignore: 'svg *, script, style' })
      ).not.toBeInTheDocument()
    })

    it('shows the forecast without a notice when everything is available', async () => {
      await searchWith(() => buildOpenMeteoResponse(2, 0))
      await screen.findByText('Daily forecast')
      expect(screen.queryByRole('status')).not.toBeInTheDocument()
    })

    it('still shows the daily forecast and hides the chart when hourly data is missing', async () => {
      const user = await searchWith(() => ({
        daily: buildOpenMeteoResponse(2, 0).daily,
        hourly: null,
      }))
      expect(await screen.findByText('Daily forecast')).toBeInTheDocument()
      expect(screen.getByRole('status')).toHaveTextContent(PARTIAL)

      await user.click(screen.getByRole('button', { name: /March 10/ }))
      expect(screen.getByText('DAILY CONDITIONS')).toBeInTheDocument()
      expect(screen.queryByText('Hourly Weather')).not.toBeInTheDocument()
    })

    it('shows the hourly chart when valid hourly data exists for the selected day', async () => {
      const user = await searchWith(() => buildOpenMeteoResponse(2, 0))
      await screen.findByText('Daily forecast')
      await user.click(screen.getByRole('button', { name: /March 10/ }))
      expect(screen.getByText('Hourly Weather')).toBeInTheDocument()
    })

    it('shows the daily forecast with a notice when only hourly data is invalid', async () => {
      await searchWith(() => ({
        daily: buildOpenMeteoResponse(2, 0).daily,
        hourly: { time: ['bad'], temperature_2m: [NaN] },
      }))
      expect(await screen.findByText('Daily forecast')).toBeInTheDocument()
    })

    it('shows a notice when some forecast days are unusable', async () => {
      await searchWith(() =>
        withDaily((daily) => {
          daily.time = ['2026-03-10', 'garbage']
        })
      )
      expect(await screen.findByText('Daily forecast')).toBeInTheDocument()
      expect(screen.getByRole('status')).toHaveTextContent(PARTIAL)
    })

    describe('partial API failures', () => {
      const searchWithRoutes = async (
        archive: () => Response,
        forecast: () => Response
      ) => {
        const user = userEvent.setup()
        mockFetch([
          {
            match: 'zippopotam.us',
            handler: () => jsonResponse(zippopotamResponse()),
          },
          { match: 'archive-api.open-meteo.com', handler: archive },
          { match: 'api.open-meteo.com/v1/forecast', handler: forecast },
        ])
        renderWeather()
        await user.type(screen.getByLabelText('Zip Code'), '98101')
        await user.click(screen.getByRole('button', { name: 'Search' }))
        return user
      }
      const serverError = () =>
        new Response('', { status: 500, statusText: 'Server Error' })

      it('shows the forecast when the historical request fails', async () => {
        await searchWithRoutes(serverError, () =>
          jsonResponse(buildOpenMeteoResponse(2, 2))
        )
        expect(await screen.findByText('Daily forecast')).toBeInTheDocument()
        expect(screen.getByRole('status')).toHaveTextContent(PARTIAL)
        expect(screen.queryByRole('alert')).not.toBeInTheDocument()
        expect(screen.getByRole('button', { name: /March 12/ })).toBeEnabled()
        expect(
          screen.getByRole('button', { name: /March 10, no forecast/ })
        ).toBeDisabled()
      })

      it('shows the history when the forecast request fails', async () => {
        await searchWithRoutes(
          () => jsonResponse(buildOpenMeteoResponse(2, 0)),
          serverError
        )
        expect(await screen.findByText('Daily forecast')).toBeInTheDocument()
        expect(screen.getByRole('status')).toHaveTextContent(PARTIAL)
      })

      it('shows the forecast when the other response is invalid JSON', async () => {
        await searchWithRoutes(
          () => new Response('<html>', { status: 200 }),
          () => jsonResponse(buildOpenMeteoResponse(2, 2))
        )
        expect(await screen.findByText('Daily forecast')).toBeInTheDocument()
        expect(screen.getByRole('status')).toHaveTextContent(PARTIAL)
      })

      it('shows an error, not a notice, when both requests fail', async () => {
        await searchWithRoutes(serverError, serverError)
        expect(await screen.findByRole('alert')).toHaveTextContent(
          'Error fetching historical weather data: 500 Server Error'
        )
        expect(screen.queryByRole('status')).not.toBeInTheDocument()
        expect(screen.queryByText('Daily forecast')).not.toBeInTheDocument()
      })
    })

    it('does not present the previous forecast while a new location loads or after it fails', async () => {
      const user = userEvent.setup()
      let failing = false
      mockFetch([
        {
          match: 'zippopotam.us',
          handler: () => jsonResponse(zippopotamResponse()),
        },
        {
          match: 'open-meteo.com',
          handler: () =>
            failing
              ? new Response('', { status: 500, statusText: 'Server Error' })
              : jsonResponse(buildOpenMeteoResponse(2, 0)),
        },
      ])
      renderWeather()
      await user.type(screen.getByLabelText('Zip Code'), '98101')
      await user.click(screen.getByRole('button', { name: 'Search' }))
      expect(await screen.findByText('Daily forecast')).toBeInTheDocument()

      failing = true
      await user.click(screen.getByRole('button', { name: 'Search' }))

      expect(await screen.findByRole('alert')).toBeInTheDocument()
      expect(screen.queryByText('Daily forecast')).not.toBeInTheDocument()
    })

    it('ignores a slower earlier response that finishes after a newer request', async () => {
      const user = userEvent.setup()
      stubGeolocation((success) =>
        success({
          coords: { latitude: 10, longitude: 20 },
        } as GeolocationPosition)
      )
      let release: () => void = () => {}
      const gate = new Promise<void>((resolve) => {
        release = resolve
      })
      mockFetch([
        {
          match: 'zippopotam.us',
          handler: () => jsonResponse(zippopotamResponse('1', '2')),
        },
        {
          match: 'open-meteo.com',
          handler: async (url) => {
            if (url.includes('latitude=10')) {
              await gate
              return jsonResponse(buildOpenMeteoResponse(2, 0))
            }
            return jsonResponse(buildOpenMeteoResponse(2, 4))
          },
        },
      ])
      renderWeather()

      // The slow location request starts first, then a zip search supersedes it.
      await user.click(screen.getByRole('button', { name: 'Use my location' }))
      await user.type(screen.getByLabelText('Zip Code'), '98101')
      fireEvent.submit(screen.getByLabelText('Zip Code').closest('form')!)
      expect(await screen.findByText('Daily forecast')).toBeInTheDocument()

      release()
      await act(async () => {
        await gate
      })

      expect(screen.getByRole('button', { name: /March 14/ })).toBeEnabled()
      expect(screen.getByRole('button', { name: /March 10/ })).toBeDisabled()
    })

    it('does not mistake a network failure for incomplete data', async () => {
      const user = userEvent.setup()
      mockFetch([
        {
          match: 'zippopotam.us',
          handler: () => jsonResponse(zippopotamResponse()),
        },
        {
          match: 'open-meteo.com',
          handler: () => {
            throw new TypeError('Failed to fetch')
          },
        },
      ])
      renderWeather()
      await user.type(screen.getByLabelText('Zip Code'), '98101')
      await user.click(screen.getByRole('button', { name: 'Search' }))

      expect(await screen.findByRole('alert')).toHaveTextContent(
        'Failed to fetch'
      )
      expect(screen.queryByText(INCOMPLETE)).not.toBeInTheDocument()
    })

    it('recovers when a search succeeds after a failed one', async () => {
      let healthy = false
      const user = await searchWith(() =>
        healthy ? buildOpenMeteoResponse(2, 0) : {}
      )
      await expectIncompleteMessage()

      healthy = true
      await user.click(screen.getByRole('button', { name: 'Search' }))

      expect(await screen.findByText('Daily forecast')).toBeInTheDocument()
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    })

    it('recovers after a network failure using the location button', async () => {
      stubGeolocation((success) =>
        success({
          coords: { latitude: 10, longitude: 20 },
        } as GeolocationPosition)
      )
      let healthy = false
      mockFetch([
        {
          match: 'open-meteo.com',
          handler: () =>
            healthy
              ? jsonResponse(buildOpenMeteoResponse(2, 0))
              : new Response('', { status: 500, statusText: 'Server Error' }),
        },
      ])
      const user = userEvent.setup()
      renderWeather()

      await user.click(screen.getByRole('button', { name: 'Use my location' }))
      expect(await screen.findByRole('alert')).toBeInTheDocument()

      healthy = true
      await user.click(screen.getByRole('button', { name: 'Use my location' }))
      expect(await screen.findByText('Daily forecast')).toBeInTheDocument()
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    })
  })

  it('closes the weather card to leave only the calendar, and reopens it when a day is picked', async () => {
    const user = userEvent.setup()
    mockFetch([
      {
        match: 'zippopotam.us',
        handler: () => jsonResponse(zippopotamResponse()),
      },
      ...openMeteoRoutes(),
    ])
    renderWeather()
    await user.type(screen.getByLabelText('Zip Code'), '98101')
    await user.click(screen.getByRole('button', { name: 'Search' }))
    await screen.findByText('Daily forecast')

    await user.click(screen.getByRole('button', { name: /March 10/ }))
    expect(screen.getByText('DAILY CONDITIONS')).toBeInTheDocument()

    await user.click(
      screen.getByRole('button', { name: 'Close weather details' })
    )
    expect(screen.queryByText('DAILY CONDITIONS')).not.toBeInTheDocument()
    expect(screen.getByText('Daily forecast')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /March 10/ })).toHaveAttribute(
      'aria-pressed',
      'false'
    )

    await user.click(screen.getByRole('button', { name: /March 11/ }))
    expect(screen.getByText('DAILY CONDITIONS')).toBeInTheDocument()
  })

  it('replaces the month calendar with a day strip inside the weather card', async () => {
    const user = userEvent.setup()
    mockFetch([
      {
        match: 'zippopotam.us',
        handler: () => jsonResponse(zippopotamResponse()),
      },
      ...openMeteoRoutes(),
    ])
    renderWeather()
    await user.type(screen.getByLabelText('Zip Code'), '98101')
    await user.click(screen.getByRole('button', { name: 'Search' }))
    await screen.findByText('Daily forecast')
    expect(screen.queryByRole('group', { name: 'Select a day' })).toBeNull()

    await user.click(screen.getByRole('button', { name: /March 10/ }))

    // The month grid and its heading are gone; the strip lists every forecast day.
    expect(screen.queryByText('Daily forecast')).not.toBeInTheDocument()
    expect(screen.queryByText('Sun')).not.toBeInTheDocument()
    const strip = screen.getByRole('group', { name: 'Select a day' })
    const dateHeading = screen.getByRole('heading', { name: /^Tuesday, March 10, 2026/ })
    expect(within(dateHeading).getByText('Tuesday, March 10, 2026')).toHaveAttribute('datetime', '2026-03-10')
    expect(within(strip).getAllByRole('button')).toHaveLength(4)
    expect(
      within(strip).getByRole('button', { name: /March 10/ })
    ).toHaveAttribute('aria-pressed', 'true')

    // Picking another day in the strip updates the card.
    await user.click(within(strip).getByRole('button', { name: /March 12/ }))
    expect(screen.getByRole('heading', { name: /^Thursday, March 12, 2026/ })).toBe(dateHeading)
    expect(within(dateHeading).getByText('Thursday, March 12, 2026')).toHaveAttribute('datetime', '2026-03-12')
    expect(screen.queryByRole('heading', { name: /^Tuesday, March 10, 2026/ })).not.toBeInTheDocument()
    expect(
      within(strip).getByRole('button', { name: /March 12/ })
    ).toHaveAttribute('aria-pressed', 'true')
    await user.click(screen.getByRole('button', { name: 'Close weather details' }))
    expect(dateHeading).not.toBeInTheDocument()
  })

  describe('moving the calendar to the previous month', () => {
    it('requests every day of the previous month', async () => {
      const user = userEvent.setup()
      const fetchMock = mockFetch([
        {
          match: 'zippopotam.us',
          handler: () => jsonResponse(zippopotamResponse()),
        },
        {
          match: 'archive-api.open-meteo.com',
          handler: (url) =>
            url.includes('start_date=2026-02-01')
              ? jsonResponse(buildOpenMeteoResponse(0, 0))
              : jsonResponse(buildOpenMeteoResponse(2, 0)),
        },
        {
          match: 'api.open-meteo.com/v1/forecast',
          handler: () => jsonResponse(buildOpenMeteoResponse(2, 2)),
        },
      ])
      renderWeather()
      await user.type(screen.getByLabelText('Zip Code'), '98101')
      await user.click(screen.getByRole('button', { name: 'Search' }))
      await screen.findByText('Daily forecast')

      await user.click(screen.getByRole('button', { name: 'Previous month' }))

      expect(screen.getByText('February 2026')).toBeInTheDocument()
      const monthRequest = fetchMock.mock.calls
        .map(([url]) => new URL(String(url)))
        .find((url) => url.searchParams.get('start_date') === '2026-02-01')
      expect(monthRequest).toBeDefined()
      expect(monthRequest!.searchParams.get('end_date')).toBe('2026-02-28')
    })
  })

  describe('loading earlier days in the day strip', () => {
    const openStrip = async (earlier: () => Response) => {
      const user = userEvent.setup()
      let archiveCalls = 0
      const fetchMock = mockFetch([
        {
          match: 'zippopotam.us',
          handler: () => jsonResponse(zippopotamResponse()),
        },
        {
          match: 'archive-api.open-meteo.com',
          handler: () => {
            archiveCalls += 1
            return archiveCalls === 1
              ? jsonResponse(buildOpenMeteoResponse(2, 0))
              : earlier()
          },
        },
        {
          match: 'api.open-meteo.com/v1/forecast',
          handler: () => jsonResponse(buildOpenMeteoResponse(2, 2)),
        },
      ])
      renderWeather()
      await user.type(screen.getByLabelText('Zip Code'), '98101')
      await user.click(screen.getByRole('button', { name: 'Search' }))
      await screen.findByText('Daily forecast')
      await user.click(screen.getByRole('button', { name: /March 11/ }))
      const strip = screen.getByRole('group', { name: 'Select a day' })
      return { strip, fetchMock }
    }

    const scrollToStart = (strip: HTMLElement) => {
      Object.defineProperty(strip, 'scrollLeft', {
        value: 0,
        configurable: true,
        writable: true,
      })
      fireEvent.scroll(strip)
    }

    it('adds earlier days when the strip is scrolled to its start and keeps the selection', async () => {
      const { strip, fetchMock } = await openStrip(() =>
        jsonResponse(buildOpenMeteoResponse(2, -2))
      )
      expect(within(strip).getAllByRole('button')).toHaveLength(4)

      scrollToStart(strip)

      expect(
        await within(strip).findByRole('button', { name: /March 8/ })
      ).toBeInTheDocument()
      expect(within(strip).getAllByRole('button')).toHaveLength(6)
      expect(
        within(strip).getByRole('button', { name: /March 11/ })
      ).toHaveAttribute('aria-pressed', 'true')
      expect(screen.getByText(/Wednesday, March 11, 2026/)).toBeInTheDocument()

      const archiveUrls = fetchMock.mock.calls
        .map(([url]) => new URL(String(url)))
        .filter((url) => url.host === 'archive-api.open-meteo.com')
      const earlierRequest = archiveUrls[1]
      expect(earlierRequest.searchParams.get('latitude')).toBe('47.6')
      // The earlier page ends the day before the first loaded day and spans 10 days.
      const start = earlierRequest.searchParams.get('start_date')!
      const end = earlierRequest.searchParams.get('end_date')!
      expect((Date.parse(end) - Date.parse(start)) / 86400000).toBe(9)
    })

    it('stops asking after earlier days cannot be loaded', async () => {
      const { strip, fetchMock } = await openStrip(
        () => new Response('', { status: 500, statusText: 'Server Error' })
      )

      scrollToStart(strip)
      await waitFor(() =>
        expect(
          fetchMock.mock.calls.filter(([url]) =>
            String(url).includes('archive-api')
          )
        ).toHaveLength(2)
      )
      scrollToStart(strip)
      scrollToStart(strip)

      expect(within(strip).getAllByRole('button')).toHaveLength(4)
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
      expect(
        fetchMock.mock.calls.filter(([url]) =>
          String(url).includes('archive-api')
        )
      ).toHaveLength(2)
    })
  })

  it('uses the browser location when requested', async () => {
    const user = userEvent.setup()
    stubGeolocation((success) =>
      success({
        coords: { latitude: 10, longitude: 20 },
      } as GeolocationPosition)
    )
    const fetchMock = mockFetch(openMeteoRoutes())
    renderWeather()

    await user.click(screen.getByRole('button', { name: 'Use my location' }))

    expect(await screen.findByText('Daily forecast')).toBeInTheDocument()
    expect(
      String(
        fetchMock.mock.calls.find(([u]) =>
          String(u).includes('open-meteo')
        )?.[0]
      )
    ).toContain('latitude=10')
  })

  it('requests fresh browser coordinates after a ZIP search and on every location click', async () => {
    const user = userEvent.setup()
    let latitude = 10
    let longitude = 20
    const getCurrentPosition = vi.fn((success: PositionCallback) =>
      success({ coords: { latitude, longitude } } as GeolocationPosition)
    )
    stubGeolocation(getCurrentPosition)
    const fetchMock = mockFetch([
      { match: 'zippopotam.us', handler: () => jsonResponse(zippopotamResponse()) },
      ...openMeteoRoutes(),
    ])
    renderWeather()

    await user.type(screen.getByLabelText('Zip Code'), '98101')
    await user.click(screen.getByRole('button', { name: 'Search' }))
    expect(await screen.findByText('Daily forecast')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByText('Loading more weather data…')).not.toBeInTheDocument())
    expect(getCurrentPosition).not.toHaveBeenCalled()

    const weatherRequests = () => fetchMock.mock.calls
      .map(([url]) => String(url))
      .filter(url => url.includes('open-meteo.com'))

    expect(weatherRequests()).toHaveLength(3)
    expect(weatherRequests().every(url => url.includes('latitude=47.6') && url.includes('longitude=-122.3'))).toBe(true)

    await user.click(screen.getByRole('button', { name: 'Use my location' }))
    expect(await screen.findByText('Daily forecast')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByText('Loading more weather data…')).not.toBeInTheDocument())
    expect(getCurrentPosition).toHaveBeenCalledTimes(1)
    expect(weatherRequests()).toHaveLength(6)
    expect(weatherRequests().slice(3).every(url => url.includes('latitude=10') && url.includes('longitude=20'))).toBe(true)

    latitude = 30
    longitude = 40
    await user.click(screen.getByRole('button', { name: 'Use my location' }))
    expect(await screen.findByText('Daily forecast')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByText('Loading more weather data…')).not.toBeInTheDocument())
    expect(getCurrentPosition).toHaveBeenCalledTimes(2)
    expect(weatherRequests()).toHaveLength(9)
    expect(weatherRequests().slice(6).every(url => url.includes('latitude=30') && url.includes('longitude=40'))).toBe(true)
  })

  it('reports a denied location request', async () => {
    const user = userEvent.setup()
    stubGeolocation((_, error) =>
      error({ message: 'User denied Geolocation' } as GeolocationPositionError)
    )
    renderWeather()

    await user.click(screen.getByRole('button', { name: 'Use my location' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'User denied Geolocation'
    )
  })

  it('reports missing geolocation support', async () => {
    const user = userEvent.setup()
    vi.stubGlobal('navigator', { ...navigator, geolocation: undefined })
    renderWeather()

    await user.click(screen.getByRole('button', { name: 'Use my location' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Geolocation is not supported by this browser.'
    )
  })
})
