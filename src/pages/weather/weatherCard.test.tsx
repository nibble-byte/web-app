import { useState } from 'react'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import WeatherCard from './weatherCard'
import { interpolateAt, SCROLL_SETTLE_MS } from './weatherCardUtils'
import { AQI_BANDS } from './aqiColors'
import {
  DailyForecast,
  EXTRA_HOURLY_FIELDS,
  HourlyForecast,
} from './parseForecast'
import { renderWithProviders } from '../../test/renderWithProviders'

const forecast = (overrides: Partial<DailyForecast> = {}): DailyForecast => ({
  index: 0,
  time: '2026-03-10',
  temperature_2m_max: 61.4,
  temperature_2m_min: 40.2,
  weathercode: 1,
  precipitation_probability_max: 20,
  windspeed_10m_max: 12.6,
  sunrise: '2026-03-10T06:30',
  sunset: '2026-03-10T18:45',
  ...overrides,
})

const extraFor = (length: number): HourlyForecast['extra'] =>
  Object.fromEntries(
    EXTRA_HOURLY_FIELDS.map((field) => [field, Array(length).fill(null)])
  ) as HourlyForecast['extra']

const noHourly: HourlyForecast = {
  extra: extraFor(0),
  time: [],
  temperature_2m: [],
  precipitation: [],
  precipitation_probability: [],
  windspeed_10m: [],
}

const hourlyFor = (date: string): HourlyForecast => ({
  extra: extraFor(3),
  time: ['00', '01', '02'].map((hour) => `${date}T${hour}:00`),
  temperature_2m: [50, 51, 52],
  precipitation: [0, 0.02, null],
  precipitation_probability: [0, 35, null],
  windspeed_10m: [4, 9, null],
})

const onClose = vi.fn()

const renderCard = (daily: DailyForecast, hourly: HourlyForecast = noHourly) =>
  renderWithProviders(
    <WeatherCard forecastData={daily} hourlyData={hourly} onClose={onClose} />
  )

const metric = (label: string) => screen.getByText(label).parentElement!

describe('WeatherCard', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('renders every available measurement', () => {
    renderCard(forecast())

    expect(screen.getByText(/Tuesday, March 10, 2026/)).toBeInTheDocument()
    expect(screen.getByText('61°')).toBeInTheDocument()
    expect(screen.getByText(/H 61°/)).toBeInTheDocument()
    expect(screen.getByText(/L 40°/)).toBeInTheDocument()
    expect(metric('WIND')).toHaveTextContent('13 km/h')
    expect(metric('RAIN CHANCE')).toHaveTextContent('20%')
    expect(metric('SUNRISE')).toHaveTextContent('6:30 AM')
    expect(metric('SUNSET')).toHaveTextContent('6:45 PM')
    // Missing measurements remain visible as placeholders.
    expect(within(metric('PRECIPITATION')).getByLabelText('Unavailable')).toBeInTheDocument()
    expect(within(metric('HUMIDITY')).getByLabelText('Unavailable')).toBeInTheDocument()
    expect(within(metric('AIR QUALITY (US AQI)')).getByLabelText('Unavailable')).toBeInTheDocument()
  })

  it('shows placeholders instead of zeros or invalid values for missing measurements', () => {
    const { container } = renderCard(
      forecast({
        temperature_2m_max: null,
        temperature_2m_min: null,
        weathercode: null,
        precipitation_probability_max: null,
        windspeed_10m_max: null,
        sunrise: null,
        sunset: null,
      })
    )

    expect(
      screen.getAllByLabelText('Unavailable').length
    ).toBeGreaterThanOrEqual(7)
    expect(metric('RAIN CHANCE')).not.toHaveTextContent('0%')
    expect(metric('WIND')).not.toHaveTextContent('km/h')
    expect(container).not.toHaveTextContent(/NaN|undefined|null|Invalid date/)
    expect(container.querySelector('i.wi-na')).toBeInTheDocument()
  })

  it('shows high and low temperatures independently', () => {
    renderCard(forecast({ temperature_2m_min: null }))
    expect(screen.getByText(/H 61°/)).toBeInTheDocument()
    expect(screen.getByText(/^H 61°/)).toHaveTextContent(/L\s*—/)
  })

  it('keeps a real 0% rain chance', () => {
    renderCard(forecast({ precipitation_probability_max: 0 }))
    expect(metric('RAIN CHANCE')).toHaveTextContent('0%')
  })

  it('labels the daily high and does not call it the current temperature on other days', () => {
    renderCard(forecast())
    expect(screen.getByText('DAILY HIGH')).toBeInTheDocument()
    expect(screen.queryByText('NOW')).not.toBeInTheDocument()
  })

  it('uses New York local readings and jumps to its date after midnight', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-22T05:30:00Z'))
    const onSelectDate = vi.fn()
    const hourly = {
      ...hourlyFor('2026-12-22'),
      time: ['2026-12-21T23:00', '2026-12-22T00:00', '2026-12-22T01:00'],
      temperature_2m: [40, 50, 60],
    }
    const { unmount } = renderWithProviders(
      <WeatherCard forecastData={forecast({ time: '2026-12-21' })}
        hourlyData={hourly} timeZone={{ name: 'America/New_York' }}
        onClose={onClose} onSelectDate={onSelectDate} />
    )
    fireEvent.click(screen.getByRole('button', { name: 'Jump to Now' }))
    expect(onSelectDate).toHaveBeenCalledWith('2026-12-22')
    unmount()
    renderWithProviders(<WeatherCard forecastData={forecast({ time: '2026-12-22' })}
      hourlyData={hourly} timeZone={{ name: 'America/New_York' }}
      onClose={onClose} onSelectDate={onSelectDate} />)
    expect(screen.getByText('TODAY’S CONDITIONS')).toBeInTheDocument()
    expect(screen.getByText('NOW')).toBeInTheDocument()
    expect(metric('TEMPERATURE')).toHaveTextContent('55°F')
    expect(screen.getByRole('heading', { name: 'Tuesday, December 22, 2026 12:30 AM' })).toBeVisible()
  })

  describe('today', () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(new Date(2026, 2, 10, 1, 20))
    })

    it('uses the graph’s interpolated now readings for the summary', () => {
      renderCard(forecast(), hourlyFor('2026-03-10'))
      expect(screen.getByText('NOW')).toBeInTheDocument()
      expect(screen.getByText('51°')).toBeInTheDocument()
      expect(metric('WIND')).toHaveTextContent('—')
      expect(metric('RAIN CHANCE')).toHaveTextContent('—')
      expect(screen.getByText(/H 61°/)).toBeInTheDocument()
    })

    it('interpolates current wind and rain chance instead of showing daily maxima', () => {
      vi.setSystemTime(new Date(2026, 2, 10, 0, 30))
      renderCard(forecast(), hourlyFor('2026-03-10'))
      expect(metric('WIND')).toHaveTextContent('7 km/h')
      expect(metric('RAIN CHANCE')).toHaveTextContent('18%')
      expect(metric('SUNRISE')).toHaveTextContent('6:30 AM')
    })

    it('falls back to a labelled daily high when no hourly reading covers now', () => {
      renderCard(forecast(), noHourly)
      expect(screen.getByText('DAILY HIGH')).toBeInTheDocument()
      expect(screen.queryByText('NOW')).not.toBeInTheDocument()
      expect(screen.getByText('61°')).toBeInTheDocument()
    })

    it('never shows a missing high as the current temperature', () => {
      renderCard(forecast({ temperature_2m_max: null }), noHourly)
      expect(screen.getByText('DAILY HIGH')).toBeInTheDocument()
      expect(screen.getAllByLabelText('Unavailable').length).toBeGreaterThan(0)
    })
  })

  it('asks to be closed when the Close button is clicked', async () => {
    const user = userEvent.setup()
    renderCard(forecast(), hourlyFor('2026-03-10'))
    await user.click(
      screen.getByRole('button', { name: 'Close weather details' })
    )
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  describe('interpolateAt', () => {
    const point = (hour: number, temperature: number, rain: number | null) => ({
      timestamp: `2026-03-10T0${hour}:00`,
      ts: new Date(2026, 2, 10, hour).getTime(),
      time: '',
      temperature,
      precipitation: null,
      rainChance: rain,
      wind: null,
    })
    const points = [point(1, 50, 10), point(2, 60, null), point(3, 70, 30)]

    it('blends between the surrounding hours by the minute', () => {
      const at = new Date(2026, 2, 10, 1, 30).getTime()
      expect(interpolateAt(points, at, ['temperature', 'rainChance'])?.temperature).toBeCloseTo(55)
      expect(interpolateAt(points, at, ['temperature', 'rainChance'])?.rainChance).toBeNull()
    })

    it('returns the exact reading on the hour and null outside the data', () => {
      const on = new Date(2026, 2, 10, 3).getTime()
      expect(interpolateAt(points, on, ['temperature', 'rainChance'])?.temperature).toBe(70)
      expect(interpolateAt(points, on - 3 * 3600000, ['temperature', 'rainChance'])).toBeNull()
    })
  })

  describe('jump to today and now', () => {
    const jump = () =>
      screen.getByRole('button', { name: 'Jump to Now' })

    it('selects today when it is loaded', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true })
      vi.setSystemTime(new Date(2026, 2, 11, 1, 30))
      const onSelectDate = vi.fn()
      renderWithProviders(
        <WeatherCard
          forecastData={forecast()}
          hourlyData={{
            extra: extraFor(4),
            time: [
              '2026-03-10T23:00',
              '2026-03-11T00:00',
              '2026-03-11T01:00',
              '2026-03-11T02:00',
            ],
            temperature_2m: [50, 51, 52, 53],
            precipitation: [0, 0, 0, 0],
            precipitation_probability: [0, 0, 0, 0],
            windspeed_10m: [0, 0, 0, 0],
          }}
          onClose={onClose}
          onSelectDate={onSelectDate}
        />
      )
      fireEvent.click(jump())
      expect(onSelectDate).toHaveBeenCalledWith('2026-03-11')
    })

    it('is disabled when the loaded data does not include now', () => {
      renderCard(forecast(), hourlyFor('2026-03-10'))
      expect(jump()).toBeDisabled()
    })
  })

  describe('grouped metrics', () => {
    it('always shows every metric in its category and dedicates one chart to each hourly metric', () => {
      const hourly = hourlyFor('2026-03-10')
      hourly.extra.relativehumidity_2m = [65, 70, 75]
      hourly.extra.us_aqi = [25, 30, 35]
      renderCard(forecast(), hourly)
      const groups = [
        ['Temperature & moisture', ['TEMPERATURE', 'DEW POINT', 'HUMIDITY']],
        ['Precipitation', ['RAIN CHANCE', 'PRECIPITATION', 'SNOWFALL']],
        ['Wind', ['WIND', 'WIND GUSTS', 'WIND DIRECTION']],
        ['Sky & daylight', ['CLOUD COVER', 'SOLAR RADIATION', 'VISIBILITY', 'SUNRISE', 'SUNSET']],
        ['Atmosphere & air quality', ['PRESSURE', 'AIR QUALITY (US AQI)']],
      ] as const
      for (const [name, labels] of groups) {
        const group = screen.getByRole('region', { name })
        for (const label of labels) {
          expect(within(group).getByText(label)).toBeInTheDocument()
        }
      }
      const timelines = screen.getAllByRole('region', { name: /^Hourly .*scroll to change day$/ })
      expect(timelines).toHaveLength(14)
      for (const timeline of timelines) {
        expect(timeline.querySelectorAll('.recharts-line')).toHaveLength(1)
      }
      expect(screen.queryByRole('button', { name: 'Choose lines' })).not.toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Choose summary stats' })).not.toBeInTheDocument()
      expect(document.querySelectorAll('.recharts-yAxis')).toHaveLength(0)
    })

    it('lists every measurement by name only when its category is collapsed', () => {
      renderCard(forecast())
      const groups = [
        ['Temperature & moisture', 'Temperature · Dew point · Humidity'],
        ['Precipitation', 'Rain chance · Precipitation · Snowfall'],
        ['Wind', 'Wind · Wind gusts · Wind direction'],
        ['Sky & daylight', 'Cloud cover · Solar radiation · Visibility · Sunrise · Sunset'],
        ['Atmosphere & air quality', 'Pressure · Air quality (US AQI)'],
      ]
      for (const [name, names] of groups) {
        const toggle = screen.getByRole('button', { name })
        const region = screen.getByRole('region', { name })
        expect(toggle).toHaveAttribute('aria-expanded', 'true')
        const arrow = toggle.firstElementChild!
        expect(arrow.tagName.toLowerCase()).toBe('svg')
        expect(arrow).toHaveAttribute('width', '28')
        expect(arrow).toHaveAttribute('height', '28')
        expect(arrow).toHaveAttribute('aria-hidden', 'true')
        expect(arrow.querySelector('path')).toHaveAttribute('d', 'M5 8 L19 8 L12 19 Z')
        expect(arrow.nextElementSibling).toHaveTextContent(name)
        expect(within(region).queryByText(names)).not.toBeInTheDocument()
        fireEvent.click(toggle)
        expect(toggle).toHaveAttribute('aria-expanded', 'false')
        expect(arrow.querySelector('path')).toHaveAttribute('d', 'M8 5 L19 12 L8 19 Z')
        expect(toggle).toHaveAccessibleDescription(names)
        expect(within(region).getByText(names)).toBeVisible()
      }
      const sky = screen.getByRole('button', { name: 'Sky & daylight' })
      fireEvent.click(sky)
      expect(sky).not.toHaveAttribute('aria-describedby')
      expect(screen.queryByText(groups[3][1])).not.toBeInTheDocument()
      expect(screen.getByText('SUNRISE')).toBeVisible()
      expect(screen.getByText(groups[4][1])).toBeVisible()
    })

    it('paints rising and falling AQI with a gradient in chart coordinates and labels all bands', () => {
      const hourly = hourlyFor('2026-03-10')
      hourly.extra.us_aqi = [0, 350, 0]
      renderCard(forecast(), hourly)
      const aqi = screen.getByRole('region', { name: /hourly air quality/i })
      const gradient = aqi.querySelector('linearGradient')!
      const line = aqi.querySelector('.recharts-line-curve')!
      expect(line).toHaveAttribute('stroke', `url(#${gradient.id})`)
      expect(gradient).toHaveAttribute('gradientUnits', 'userSpaceOnUse')
      const vertices = [...line.getAttribute('d')!.matchAll(/[ML]([\d.]+),([\d.]+)/g)]
      expect(Number(gradient.getAttribute('y1'))).toBeCloseTo(Number(vertices[0][2]))
      expect(Number(gradient.getAttribute('y2'))).toBeCloseTo(Number(vertices[1][2]))
      expect(Number(vertices[2][2])).toBeCloseTo(Number(vertices[0][2]))
      const colors = new Set([...gradient.querySelectorAll('stop')].map(stop => stop.getAttribute('stop-color')))
      expect(colors).toEqual(new Set(AQI_BANDS.map(band => band.light)))
      expect(within(screen.getByRole('list', { name: 'US AQI color scale' })).getAllByRole('listitem')).toHaveLength(6)
      expect(screen.getByRole('region', { name: /hourly temperature/i }).querySelector('linearGradient')).toBeNull()
    })

    it('keeps a missing hourly metric visible and fills it when progressive data arrives', () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(new Date(2026, 2, 10, 0, 30))
      const hourly = hourlyFor('2026-03-10')
      const { rerender } = render(<WeatherCard forecastData={forecast()} hourlyData={hourly} onClose={onClose} />)
      const aqi = screen.getByRole('region', { name: /hourly air quality/i })
      expect(aqi.parentElement?.parentElement).toHaveTextContent('No hourly readings')
      const cursor = aqi.parentElement?.querySelector('[data-aqi-cursor]')
      expect(cursor).toHaveAttribute('visibility', 'hidden')
      expect(metric('AIR QUALITY (US AQI)')).toHaveTextContent('—')
      rerender(<WeatherCard forecastData={forecast()} hourlyData={{
        ...hourly,
        extra: { ...hourly.extra, us_aqi: [20, 40, 60] },
      }} onClose={onClose} />)
      expect(metric('AIR QUALITY (US AQI)')).toHaveTextContent('30')
      expect(screen.getByRole('region', { name: /hourly air quality/i })).toBe(aqi)
      expect(aqi.parentElement?.parentElement).not.toHaveTextContent('No hourly readings')
      expect(aqi.parentElement?.querySelector('[data-aqi-cursor]')).toBe(cursor)
      expect(cursor).toHaveAttribute('visibility', 'visible')
    })
  })

  describe('hourly chart', () => {
    it('is shown when valid hourly points exist for the selected day', () => {
      renderCard(forecast(), hourlyFor('2026-03-10'))
      expect(screen.getByText('Hourly Weather')).toBeInTheDocument()
    })

    it('is hidden when there is no hourly data', () => {
      renderCard(forecast(), noHourly)
      expect(screen.queryByText('Hourly Weather')).not.toBeInTheDocument()
      expect(screen.getByRole('heading', { name: 'Tuesday, March 10, 2026' }).querySelectorAll('time')).toHaveLength(1)
      expect(screen.queryByRole('button', { name: 'Jump to Now' })).not.toBeInTheDocument()
    })

    it('is hidden when hourly data only covers other days', () => {
      renderCard(forecast(), hourlyFor('2026-03-11'))
      expect(screen.queryByText('Hourly Weather')).not.toBeInTheDocument()
    })

    describe('scrolling across days', () => {
      const twoDays: HourlyForecast = {
        extra: extraFor(48),
        time: ['2026-03-09', '2026-03-10'].flatMap((date) =>
          Array.from(
            { length: 24 },
            (_, h) => `${date}T${String(h).padStart(2, '0')}:00`
          )
        ),
        temperature_2m: Array.from({ length: 48 }, () => 50),
        precipitation: Array.from({ length: 48 }, () => 0),
        precipitation_probability: Array.from({ length: 48 }, () => 0),
        windspeed_10m: Array.from({ length: 48 }, () => 0),
      }

      const renderScrollable = (onSelectDate: (date: string) => void, hourlyData = twoDays) => {
        renderWithProviders(
          <WeatherCard
            forecastData={forecast()}
            hourlyData={hourlyData}
            onClose={onClose}
            onSelectDate={onSelectDate}
          />
        )
        const region = screen.getByRole('region', {
          name: /hourly temperature/i,
        })
        screen.getAllByRole('region', { name: /^Hourly .*scroll to change day$/ }).forEach(chart =>
          Object.defineProperty(chart, 'clientWidth', { value: 400 }))
        return region
      }

      const allTimelines = () => screen.queryAllByRole('region', { name: /^Hourly .*scroll to change day$/ })

      it('collapses each category independently and restores its graphs at the current shared position', () => {
        vi.useFakeTimers()
        vi.setSystemTime(new Date(2026, 2, 10, 1, 0))
        const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(400)
        try {
          const onSelectDate = vi.fn()
          const region = renderScrollable(onSelectDate, { ...twoDays, windspeed_10m: Array.from({ length: 48 }, (_, i) => i * 2) })
          const windToggle = screen.getByRole('button', { name: 'Wind' })
          const panel = document.getElementById(windToggle.getAttribute('aria-controls')!)!
          expect(windToggle).toHaveAttribute('aria-expanded', 'true')
          fireEvent.click(windToggle)
          expect(windToggle).toHaveAttribute('aria-expanded', 'false')
          expect(panel).toHaveAttribute('hidden')
          expect(screen.queryByRole('region', { name: /^Hourly wind, /i })).not.toBeInTheDocument()
          expect(within(screen.getByRole('region', { name: 'Wind' })).queryByText('WIND')).not.toBeInTheDocument()
          expect(allTimelines()).toHaveLength(11)

          // Reopen while the other graphs have moved, but before the debounce fires.
          region.scrollLeft = 10 * 44 + 22
          fireEvent.scroll(region)
          fireEvent.click(windToggle)
          expect(windToggle).toHaveAttribute('aria-expanded', 'true')
          expect(panel).not.toHaveAttribute('hidden')
          expect(allTimelines()).toHaveLength(14)
          expect(allTimelines().every(chart => chart.scrollLeft === 10 * 44 + 22)).toBe(true)
          const wind = screen.getByRole('region', { name: /^Hourly wind, /i })
          expect(wind.parentElement!.querySelector('[data-weather-cursor]')).toHaveAttribute('visibility', 'visible')
          expect(metric('WIND')).toHaveTextContent('21 km/h')
          expect(onSelectDate).not.toHaveBeenCalled()
          act(() => vi.advanceTimersByTime(SCROLL_SETTLE_MS))
          expect(onSelectDate).toHaveBeenCalledExactlyOnceWith('2026-03-09')

          // Newly mounted graphs retain native scrolling and Shift+wheel support.
          fireEvent.wheel(wind, { deltaY: -44, shiftKey: true })
          expect(allTimelines().every(chart => chart.scrollLeft === 11 * 44 + 22)).toBe(true)
        } finally {
          width.mockRestore()
        }
      })

      it('retains the shared position across collapsing all categories and can jump to Now while hidden', () => {
        vi.useFakeTimers()
        vi.setSystemTime(new Date(2026, 2, 10, 1, 0))
        const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(400)
        try {
          const onSelectDate = vi.fn()
          const region = renderScrollable(onSelectDate)
          const toggles = ['Temperature & moisture', 'Precipitation', 'Wind', 'Sky & daylight', 'Atmosphere & air quality']
            .map(name => screen.getByRole('button', { name }))
          region.scrollLeft = 10 * 44 + 22
          fireEvent.scroll(region)
          toggles.forEach(toggle => fireEvent.click(toggle))
          expect(allTimelines()).toHaveLength(0)
          act(() => vi.advanceTimersByTime(SCROLL_SETTLE_MS))
          expect(onSelectDate).toHaveBeenCalledExactlyOnceWith('2026-03-09')
          fireEvent.click(toggles[2])
          expect(allTimelines()).toHaveLength(3)
          expect(allTimelines().every(chart => chart.scrollLeft === 10 * 44 + 22)).toBe(true)
          fireEvent.click(toggles[2])
          fireEvent.click(screen.getByRole('button', { name: 'Jump to Now' }))
          fireEvent.click(toggles[4])
          expect(allTimelines()).toHaveLength(2)
          expect(allTimelines().every(chart => chart.scrollLeft === 25 * 44)).toBe(true)
        } finally {
          width.mockRestore()
        }
      })

      it('synchronizes native horizontal scrolling from any graph, without feedback from followers', () => {
        vi.useFakeTimers()
        const onSelectDate = vi.fn()
        renderScrollable(onSelectDate)
        const regions = allTimelines()
        const wind = screen.getByRole('region', { name: /^Hourly wind, /i })
        wind.scrollLeft = 10 * 44 + 4
        fireEvent.scroll(wind)
        expect(regions.every(region => region.scrollLeft === 10 * 44 + 4)).toBe(true)
        act(() => vi.advanceTimersByTime(SCROLL_SETTLE_MS - 1))
        regions.filter(region => region !== wind).forEach(region => fireEvent.scroll(region))
        expect(onSelectDate).not.toHaveBeenCalled()
        act(() => vi.advanceTimersByTime(1))
        expect(regions.every(region => region.scrollLeft === 10 * 44)).toBe(true)
        expect(onSelectDate).toHaveBeenCalledExactlyOnceWith('2026-03-09')
        regions.forEach(region => fireEvent.scroll(region))
        act(() => vi.advanceTimersByTime(SCROLL_SETTLE_MS))
        expect(onSelectDate).toHaveBeenCalledTimes(1)
      })

      it('jumps every graph back to the same local now position', () => {
        vi.useFakeTimers()
        vi.setSystemTime(new Date(2026, 2, 10, 1, 0))
        const onSelectDate = vi.fn()
        const region = renderScrollable(onSelectDate)
        const heading = screen.getByRole('heading', { name: 'Tuesday, March 10, 2026 1:00 AM' })
        const jumpButton = () => screen.queryByRole('button', { name: 'Jump to Now' })
        expect(jumpButton()).not.toBeInTheDocument()
        region.scrollLeft = 0
        fireEvent.scroll(region)
        expect(heading).toHaveTextContent('Monday, March 9, 2026 12:00 AM')
        const button = screen.getByRole('button', { name: 'Jump to Now' })
        expect(button).toHaveTextContent('Jump to Now')
        expect(button).toBeVisible()
        // The action shares the sticky wrapper with the live date, not the chart header.
        expect(heading.parentElement).toBe(button.parentElement)
        expect(button).toBeEnabled()
        // Scrolling back manually hides the action before the debounce, too.
        region.scrollLeft = 25 * 44
        fireEvent.scroll(region)
        expect(jumpButton()).not.toBeInTheDocument()
        region.scrollLeft = 0
        fireEvent.scroll(region)
        expect(jumpButton()).toBe(button)
        fireEvent.click(button)
        expect(jumpButton()).not.toBeInTheDocument()
        expect(button).not.toBeVisible()
        expect(allTimelines().every(chart => chart.scrollLeft === 25 * 44)).toBe(true)
        expect(heading).toHaveTextContent('Tuesday, March 10, 2026 1:00 AM')
        expect(screen.getByText('NOW')).toBeInTheDocument()
        act(() => vi.advanceTimersByTime(SCROLL_SETTLE_MS))
        expect(onSelectDate).not.toHaveBeenCalled()
      })

      it('updates the same floating date immediately across midnight in both directions, then settles the selected day', () => {
        vi.useFakeTimers()
        vi.setSystemTime(new Date(2026, 2, 10, 1, 0))
        const onSelectDate = vi.fn()
        const region = renderScrollable(onSelectDate)
        const heading = screen.getByRole('heading', { name: /^Tuesday, March 10, 2026/ })
        const [date, time] = heading.querySelectorAll('time')
        const midnight = 24 * 44
        const scrollTo = (left: number, chart = region) => {
          chart.scrollLeft = left
          fireEvent.scroll(chart)
        }

        scrollTo(midnight - 1)
        expect(date).toHaveAttribute('datetime', '2026-03-09')
        expect(time).toHaveAttribute('datetime', '23:58')
        expect(time).toHaveTextContent('11:58 PM')
        expect(heading).toHaveTextContent('Monday, March 9, 2026')
        expect(onSelectDate).not.toHaveBeenCalled()

        scrollTo(midnight, screen.getByRole('region', { name: /^Hourly wind, /i }))
        expect(date).toHaveAttribute('datetime', '2026-03-10')
        expect(time).toHaveAttribute('datetime', '00:00')
        expect(time).toHaveTextContent('12:00 AM')
        expect(heading).toHaveTextContent('Tuesday, March 10, 2026')
        expect(onSelectDate).not.toHaveBeenCalled()

        scrollTo(midnight - 20)
        expect(screen.getByRole('heading', { name: /^Monday, March 9, 2026/ })).toBe(heading)
        act(() => vi.advanceTimersByTime(SCROLL_SETTLE_MS - 1))
        expect(onSelectDate).not.toHaveBeenCalled()
        act(() => vi.advanceTimersByTime(1))
        expect(onSelectDate).toHaveBeenCalledExactlyOnceWith('2026-03-09')
        expect(date).toHaveAttribute('datetime', '2026-03-09')

        // The final snap can itself cross midnight; the date must follow it.
        scrollTo(midnight - 4)
        expect(date).toHaveAttribute('datetime', '2026-03-09')
        act(() => vi.advanceTimersByTime(SCROLL_SETTLE_MS))
        expect(region.scrollLeft).toBe(midnight)
        expect(date).toHaveAttribute('datetime', '2026-03-10')
        expect(time).toHaveTextContent('12:00 AM')
      })

      it('uses a short date on phones and updates the clock during horizontal scrolling', () => {
        vi.useFakeTimers()
        vi.setSystemTime(new Date(2026, 2, 10, 1, 0))
        vi.stubGlobal('matchMedia', (query: string) => ({
          matches: query === '(max-width:680px)',
          addListener: vi.fn(),
          removeListener: vi.fn(),
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
        }))
        try {
          const onSelectDate = vi.fn()
          const region = renderScrollable(onSelectDate)
          const heading = screen.getByRole('heading', { name: 'Tue, Mar 10 1:00 AM' })
          const [date, time] = heading.querySelectorAll('time')
          expect(date).toHaveAttribute('datetime', '2026-03-10')
          region.scrollLeft = 25 * 44 + 22
          fireEvent.scroll(region)
          expect(time).toHaveTextContent('1:30 AM')
          expect(screen.getByRole('heading', { name: 'Tue, Mar 10 1:30 AM' })).toBe(heading)
          expect(screen.getByRole('button', { name: 'Jump to Now' })).toBeVisible()
          expect(onSelectDate).not.toHaveBeenCalled()
        } finally {
          vi.unstubAllGlobals()
        }
      })

      it('shows the directly picked day when all graphs are collapsed', () => {
        vi.useFakeTimers()
        vi.setSystemTime(new Date(2026, 2, 10, 1, 0))
        const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(400)
        const Picker = () => {
          const [date, setDate] = useState('2026-03-10')
          return <WeatherCard forecastData={forecast({ time: date })} hourlyData={twoDays}
            onClose={onClose} onSelectDate={setDate}
            dayPicker={<button onClick={() => setDate('2026-03-10')}>Pick March 10</button>} />
        }
        try {
          renderWithProviders(<Picker />)
          const region = screen.getByRole('region', { name: /hourly temperature/i })
          region.scrollLeft = 10 * 44
          fireEvent.scroll(region)
          act(() => vi.advanceTimersByTime(SCROLL_SETTLE_MS))
          expect(screen.getByRole('heading', { name: /^Monday, March 9, 2026/ })).toBeInTheDocument()
          const toggles = ['Temperature & moisture', 'Precipitation', 'Wind', 'Sky & daylight', 'Atmosphere & air quality']
            .map(name => screen.getByRole('button', { name }))
          toggles.forEach(toggle => fireEvent.click(toggle))
          expect(allTimelines()).toHaveLength(0)
          fireEvent.click(screen.getByRole('button', { name: 'Pick March 10' }))
          expect(screen.getByRole('heading', { name: /^Tuesday, March 10, 2026/ })).toBeInTheDocument()
          fireEvent.click(toggles[2])
          expect(allTimelines().every(chart => chart.scrollLeft === 25 * 44)).toBe(true)
          expect(screen.getByRole('heading', { name: /^Tuesday, March 10, 2026/ })).toBeInTheDocument()
        } finally {
          width.mockRestore()
        }
      })

      it('selects the previous day only after scrolling settles', () => {
        vi.useFakeTimers()
        const onSelectDate = vi.fn()
        const region = renderScrollable(onSelectDate)
        region.scrollLeft = 0
        fireEvent.scroll(region)
        expect(onSelectDate).not.toHaveBeenCalled()
        act(() => vi.advanceTimersByTime(SCROLL_SETTLE_MS))
        expect(onSelectDate).toHaveBeenCalledExactlyOnceWith('2026-03-09')
      })

      it('scrolls forward and back on shift-wheel and leaves ordinary vertical wheel alone', () => {
        const region = renderScrollable(vi.fn())
        region.scrollLeft = 500
        fireEvent.wheel(region, { deltaY: -100, shiftKey: true })
        expect(region.scrollLeft).toBe(600)
        fireEvent.wheel(region, { deltaY: 300, shiftKey: true })
        expect(region.scrollLeft).toBe(300)
        fireEvent.wheel(region, { deltaY: 100 })
        expect(region.scrollLeft).toBe(300)
      })

      it('leaves horizontal wheel gestures alone', () => {
        const region = renderScrollable(vi.fn())
        region.scrollLeft = 500
        fireEvent.wheel(region, { deltaX: 80, deltaY: 5 })
        expect(region.scrollLeft).toBe(500)
      })

      const startDragTest = (onSelectDate = vi.fn(), pointerType = 'mouse', key = 'temp', hourly = twoDays) => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame', 'performance'] })
        renderScrollable(onSelectDate, hourly)
        allTimelines().forEach(chart => {
          Object.defineProperty(chart, 'scrollWidth', { value: 400 + 47 * 44 })
          chart.scrollLeft = 700
        })
        const region = allTimelines().find(chart => chart.dataset.weatherTimeline === key)!
        const surface = region.firstElementChild!
        const point = (type: string, x: number, time: number, y = 100) => {
          const event = new MouseEvent(type, { bubbles: true, clientX: x, clientY: y, button: 0 })
          Object.defineProperties(event, {
            isPrimary: { value: true },
            pointerId: { value: 1 },
            pointerType: { value: pointerType },
            timeStamp: { value: time },
          })
          fireEvent(surface, event)
        }
        return { region, surface, point }
      }

      it('drags the chart both ways and waits until release before settling', () => {
        const onSelectDate = vi.fn()
        const { region, surface, point } = startDragTest(onSelectDate)
        const cursor = region.nextElementSibling

        point('pointerdown', 200, 0)
        point('pointermove', 197, 16)
        expect(region.scrollLeft).toBe(700)
        point('pointermove', 140, 32)
        expect(region.scrollLeft).toBe(760)
        expect(allTimelines().every(chart => chart.scrollLeft === 760)).toBe(true)
        expect(surface).toHaveAttribute('data-dragging', 'true')
        point('pointermove', 220, 48)
        expect(region.scrollLeft).toBe(680)
        fireEvent.scroll(region)
        act(() => vi.advanceTimersByTime(300))
        expect(onSelectDate).not.toHaveBeenCalled()
        expect(region.nextElementSibling).toBe(cursor)

        point('pointerup', 220, 348)
        expect(surface).not.toHaveAttribute('data-dragging')
        act(() => vi.advanceTimersByTime(SCROLL_SETTLE_MS - 1))
        expect(region.scrollLeft).toBe(680)
        expect(onSelectDate).not.toHaveBeenCalled()
        act(() => vi.advanceTimersByTime(1))
        expect(onSelectDate).toHaveBeenCalledExactlyOnceWith('2026-03-09')
      })

      it('coasts and slows after a touch swipe, then settles at the final time', () => {
        const onSelectDate = vi.fn()
        const { region, point } = startDragTest(onSelectDate, 'touch', 'wind', {
          ...twoDays,
          temperature_2m: Array.from({ length: 48 }, (_, index) => 40 + index),
          extra: { ...twoDays.extra, us_aqi: Array.from({ length: 48 }, (_, index) => index * 2) },
        })
        const dot = screen.getByRole('region', { name: /hourly air quality/i })
          .parentElement!.querySelector('[data-aqi-cursor]')!
        const tempDot = document.querySelector('[data-weather-cursor="temp"]')!
        const initialY = Number(dot.getAttribute('cy'))
        const initialTempY = Number(tempDot.getAttribute('cy'))
        point('pointerdown', 220, 0)
        point('pointermove', 180, 20)
        point('pointermove', 160, 40)
        expect(region.scrollLeft).toBe(760)
        const dragY = Number(dot.getAttribute('cy'))
        expect(dragY).toBeLessThan(initialY)
        expect(Number(tempDot.getAttribute('cy'))).toBeLessThan(initialTempY)
        expect(metric('TEMPERATURE')).toHaveTextContent(`${Number((40 + 760 / 44).toFixed(1))}°F`)
        const dragTempY = Number(tempDot.getAttribute('cy'))
        point('pointerup', 160, 45)
        act(() => vi.advanceTimersByTime(96))
        const early = region.scrollLeft
        const earlyY = Number(dot.getAttribute('cy'))
        expect(metric('TEMPERATURE')).toHaveTextContent(`${Number((40 + early / 44).toFixed(1))}°F`)
        expect(metric('AIR QUALITY (US AQI)')).toHaveTextContent(String(Math.round(early / 44 * 2)))
        expect(dot).toHaveAttribute('visibility', 'visible')
        expect(earlyY).toBeLessThan(dragY)
        expect(Number(tempDot.getAttribute('cy'))).toBeLessThan(dragTempY)
        expect(allTimelines().every(chart => chart.scrollLeft === early)).toBe(true)
        expect(allTimelines().every(chart => chart.parentElement?.dataset.nowPinned === region.parentElement?.dataset.nowPinned)).toBe(true)
        expect(early).toBeGreaterThan(760)
        act(() => vi.advanceTimersByTime(96))
        expect(region.scrollLeft - early).toBeGreaterThan(0)
        expect(Number(dot.getAttribute('cy'))).toBeLessThan(earlyY)
        expect(region.scrollLeft - early).toBeLessThan(early - 760)
        expect(onSelectDate).not.toHaveBeenCalled()
        act(() => vi.advanceTimersByTime(1600))
        expect(onSelectDate).toHaveBeenCalledExactlyOnceWith('2026-03-09')
      })

      it('changes the floating date during swipe momentum before the debounce', () => {
        const onSelectDate = vi.fn()
        const { region, point } = startDragTest(onSelectDate, 'touch', 'wind')
        region.scrollLeft = 24 * 44 - 90
        fireEvent.scroll(region)
        const heading = screen.getByRole('heading', { name: /^Monday, March 9, 2026/ })
        point('pointerdown', 220, 0)
        point('pointermove', 180, 20)
        point('pointermove', 160, 40)
        expect(heading).toHaveTextContent('Monday, March 9, 2026')
        expect(region.scrollLeft).toBeLessThan(24 * 44)
        point('pointerup', 160, 45)
        act(() => vi.advanceTimersByTime(96))
        expect(region.scrollLeft).toBeGreaterThan(24 * 44)
        expect(heading).toHaveTextContent('Tuesday, March 10, 2026')
        expect(onSelectDate).not.toHaveBeenCalled()
      })

      it('does not turn a vertical touch into a swipe', () => {
        const { region, surface, point } = startDragTest(vi.fn(), 'touch')
        point('pointerdown', 220, 0)
        point('pointermove', 218, 20, 140)
        point('pointermove', 140, 40, 160)
        point('pointerup', 140, 45, 160)
        act(() => vi.advanceTimersByTime(400))
        expect(region.scrollLeft).toBe(700)
        expect(surface).not.toHaveAttribute('data-dragging')
      })

      it('lets a new press stop the fling and clamps movement at the edge', () => {
        const { region, point } = startDragTest()
        point('pointerdown', 220, 0)
        point('pointermove', 160, 20)
        point('pointerup', 160, 25)
        act(() => vi.advanceTimersByTime(64))
        point('pointerdown', 220, 89)
        const stopped = region.scrollLeft
        act(() => vi.advanceTimersByTime(96))
        expect(region.scrollLeft).toBe(stopped)

        point('pointermove', 2200, 200)
        expect(region.scrollLeft).toBe(0)
        point('pointerup', 2200, 205)
        act(() => vi.advanceTimersByTime(400))
        expect(region.scrollLeft).toBe(0)
      })

      it('allows direct dragging without inertia when reduced motion is requested', () => {
        vi.stubGlobal('matchMedia', (query: string) => ({
          matches: query === '(prefers-reduced-motion: reduce)',
          addListener: vi.fn(),
          removeListener: vi.fn(),
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
        }))
        try {
          const { region, point } = startDragTest()
          point('pointerdown', 220, 0)
          point('pointermove', 160, 20)
          point('pointerup', 160, 25)
          act(() => vi.advanceTimersByTime(120))
          expect(region.scrollLeft).toBe(760)
        } finally {
          vi.unstubAllGlobals()
        }
      })

      it('restarts the debounce, then snaps a nearby hour under the unchanged cursor', () => {
        vi.useFakeTimers()
        vi.setSystemTime(new Date(2026, 2, 10, 1, 20))
        const onSelectDate = vi.fn()
        const region = renderScrollable(onSelectDate)
        const stage = region.parentElement!
        const cursor = region.nextElementSibling
        expect(screen.getByText('NOW')).toBeInTheDocument()

        region.scrollLeft = 0
        fireEvent.scroll(region)
        expect(stage).toHaveAttribute('data-now-pinned', 'true')
        act(() => vi.advanceTimersByTime(SCROLL_SETTLE_MS - 1))

        region.scrollLeft = 36 * 44 + 4
        fireEvent.scroll(region)
        expect(stage).toHaveAttribute('data-now-pinned', 'true')
        act(() => vi.advanceTimersByTime(SCROLL_SETTLE_MS - 1))
        expect(screen.getByText('Tue 12:05 PM')).toBeInTheDocument()
        expect(region.scrollLeft).toBe(36 * 44 + 4)
        expect(onSelectDate).not.toHaveBeenCalled()

        act(() => vi.advanceTimersByTime(1))
        expect(region.scrollLeft).toBe(36 * 44)
        expect(screen.getByText('Tue 12:00 PM')).toBeInTheDocument()
        expect(region.nextElementSibling).toBe(cursor)
        fireEvent.scroll(region) // The snap itself must not schedule another selection.
        act(() => vi.advanceTimersByTime(SCROLL_SETTLE_MS))
        expect(onSelectDate).not.toHaveBeenCalled()
      })

      it('keeps Now anchored while the cursor and readings update before settling', () => {
        vi.useFakeTimers()
        vi.setSystemTime(new Date(2026, 2, 10, 1, 0))
        const region = renderScrollable(vi.fn(), {
          ...twoDays,
          temperature_2m: Array.from({ length: 48 }, (_, index) => 40 + index),
          windspeed_10m: Array(48).fill(null),
        })
        const stage = region.parentElement!
        const dot = (x: string) => stage.querySelector(`circle[cx="${x}"][fill="#187a72"]`)!
        region.scrollLeft = 0
        fireEvent.scroll(region)
        fireEvent.click(screen.getByRole('button', { name: 'Jump to Now' }))
        const cursorAtRest = dot('50%')
        const nowAtRest = dot('3')
        const y = cursorAtRest.getAttribute('cy')
        const nowY = nowAtRest.getAttribute('cy')
        expect(Number(nowY)).toBeCloseTo(Number(y), 6)
        expect(stage.querySelectorAll('circle[cx="50%"]')).toHaveLength(1)
        expect(stage.querySelectorAll('circle[cx="3"]')).toHaveLength(1)

        region.scrollLeft = 36 * 44
        fireEvent.scroll(region)
        expect(stage).toHaveAttribute('data-now-pinned', 'true')
        act(() => vi.advanceTimersByTime(SCROLL_SETTLE_MS - 1))
        expect(dot('50%')).toBe(cursorAtRest)
        expect(dot('50%')).not.toHaveAttribute('cy', y!)
        const movedY = cursorAtRest.getAttribute('cy')
        expect(screen.getByText('Tue 12:00 PM')).toBeInTheDocument()
        expect(metric('TEMPERATURE')).toHaveTextContent('76°F')
        expect(screen.getByText('76°')).toBeInTheDocument()
        expect(dot('3')).toBe(nowAtRest)
        expect(dot('3')).toHaveAttribute('cy', nowY!)

        act(() => vi.advanceTimersByTime(1))
        expect(dot('50%')).toHaveAttribute('cy', movedY!)
        expect(screen.getByText('Tue 12:00 PM')).toBeInTheDocument()
        expect(dot('3')).toHaveAttribute('cy', nowY!)
      })

      it('tracks the actual line on all fourteen graphs immediately, including dynamic and signed scales', () => {
        vi.useFakeTimers()
        vi.setSystemTime(new Date(2026, 2, 10, 1, 0))
        const series = (start: number, step: number) => Array.from({ length: 48 }, (_, i) => start + i * step)
        const onSelectDate = vi.fn()
        const region = renderScrollable(onSelectDate, {
          ...twoDays,
          temperature_2m: series(-30, 4),
          precipitation: series(0, 0.05),
          precipitation_probability: series(0, 2),
          windspeed_10m: series(0, 3),
          extra: {
            relativehumidity_2m: series(1, 2),
            dewpoint_2m: series(-40, 3),
            snowfall: series(0, 0.08),
            winddirection_10m: series(0, 7),
            windgusts_10m: series(0, 4),
            cloudcover: series(0, 2),
            surface_pressure: series(1009, 0.13),
            shortwave_radiation: series(0, 20),
            visibility: series(0, 1000),
            us_aqi: series(0, 7),
          },
        })
        const graphs = allTimelines().map(chart => {
          const line = chart.querySelector('.recharts-line-curve')!
          const dot = chart.parentElement!.querySelector('[data-weather-cursor]')!
          const now = chart.parentElement!.querySelector('circle[cx="3"]')!
          const vertices = [...line.getAttribute('d')!.matchAll(/[ML]([\d.]+),([\d.]+)/g)]
          expect(vertices).toHaveLength(48)
          expect(dot).toHaveAttribute('cx', '50%')
          return { chart, dot, now, nowY: now.getAttribute('cy'), vertices }
        })
        const assertPosition = (hour: number, fraction: number) => {
          for (const { chart, dot, now, nowY, vertices } of graphs) {
            expect(chart.parentElement!.querySelector('[data-weather-cursor]')).toBe(dot)
            expect(dot).toHaveAttribute('visibility', 'visible')
            expect(dot).toHaveAttribute('cx', '50%')
            const a = Number(vertices[hour][2])
            const b = Number(vertices[hour + 1][2])
            expect(Number(dot.getAttribute('cy'))).toBeCloseTo(a + (b - a) * fraction, 2)
            expect(now).toHaveAttribute('cy', nowY!)
          }
        }

        region.scrollLeft = 10 * 44 + 22
        fireEvent.scroll(region)
        assertPosition(10, 0.5)
        expect(screen.getByText('Mon 10:30 AM')).toBeInTheDocument()
        const readings: [string, string][] = [
          ['TEMPERATURE', '12°F'], ['DEW POINT', '-8.5°F'], ['HUMIDITY', '22%'],
          ['RAIN CHANCE', '21%'], ['PRECIPITATION', '0.53 in'], ['SNOWFALL', '0.84 in'],
          ['WIND', '32 km/h'], ['WIND GUSTS', '42 km/h'], ['WIND DIRECTION', '74°'],
          ['CLOUD COVER', '21%'], ['SOLAR RADIATION', '210 W/m²'], ['VISIBILITY', '6.5 mi'],
          ['PRESSURE', '1010 hPa'], ['AIR QUALITY (US AQI)', '74'],
        ]
        for (const [label, value] of readings) expect(metric(label)).toHaveTextContent(value)
        expect(screen.getByText('12°')).toBeInTheDocument()
        expect(onSelectDate).not.toHaveBeenCalled()
        // Scroll another graph in the other direction, before the debounce completes.
        const pressure = graphs.find(({ chart }) => chart.dataset.weatherTimeline === 'pressure')!.chart
        pressure.scrollLeft = 4 * 44 + 11
        fireEvent.scroll(pressure)
        assertPosition(4, 0.25)
        act(() => vi.advanceTimersByTime(SCROLL_SETTLE_MS - 1))
        expect(screen.getByText('Mon 4:15 AM')).toBeInTheDocument()
        expect(metric('TEMPERATURE')).toHaveTextContent('-13°F')
        expect(metric('AIR QUALITY (US AQI)')).toHaveTextContent('30')
        expect(onSelectDate).not.toHaveBeenCalled()
        act(() => vi.advanceTimersByTime(1))
        expect(metric('TEMPERATURE')).toHaveTextContent('-13°F')
        assertPosition(4, 0.25)
        expect(onSelectDate).toHaveBeenCalledExactlyOnceWith('2026-03-09')
      })

      it('hides each cursor only over its own missing readings, and shows valid zeroes', () => {
        vi.useFakeTimers()
        const wind = [...twoDays.windspeed_10m]
        wind[10] = null
        const region = renderScrollable(vi.fn(), { ...twoDays, windspeed_10m: wind })
        const cursor = (key: string) => document.querySelector(`[data-weather-cursor="${key}"]`)!
        region.scrollLeft = 9 * 44 + 22
        fireEvent.scroll(region)
        expect(cursor('wind')).toHaveAttribute('visibility', 'hidden')
        expect(within(metric('WIND')).getByLabelText('Unavailable')).toBeInTheDocument()
        expect(metric('PRECIPITATION')).toHaveTextContent('0 in')
        expect(cursor('precip')).toHaveAttribute('visibility', 'visible')
        expect(cursor('temp')).toHaveAttribute('visibility', 'visible')
        region.scrollLeft = 11 * 44
        fireEvent.scroll(region)
        expect(cursor('wind')).toHaveAttribute('visibility', 'visible')
        expect(metric('WIND')).toHaveTextContent('0 km/h')
        expect(cursor('aqi')).toHaveAttribute('visibility', 'hidden')
      })

      it('moves the AQI cursor on the rendered line immediately while other graphs scroll', () => {
        vi.useFakeTimers()
        vi.setSystemTime(new Date(2026, 2, 10, 1, 0))
        const aqiValues = Array.from({ length: 48 }, (_, index) => index === 37 ? null : index * 5)
        const region = renderScrollable(vi.fn(), {
          ...twoDays,
          extra: { ...twoDays.extra, us_aqi: aqiValues },
        })
        const aqi = screen.getByRole('region', { name: /hourly air quality/i })
        const stage = aqi.parentElement!
        const dot = stage.querySelector('[data-aqi-cursor]')!
        const nowDot = stage.querySelector('circle[cx="3"]')!
        const nowY = nowDot.getAttribute('cy')
        const nowColor = nowDot.getAttribute('fill')
        expect(nowColor).toBe(AQI_BANDS[2].light)
        const curve = aqi.querySelector('.recharts-line-curve')!
        // Compare the overlay's y coordinates with the actual SVG line, rather than
        // duplicating the chart's scaling formula in these assertions.
        const vertices = [...curve.getAttribute('d')!.matchAll(/[ML]([\d.]+),([\d.]+)/g)]
        const yAt = (index: number) => Number(vertices[index][2])
        const scrollTo = (left: number) => {
          region.scrollLeft = left
          fireEvent.scroll(region)
          expect(aqi.scrollLeft).toBe(left)
          expect(stage.querySelector('[data-aqi-cursor]')).toBe(dot)
          expect(dot).toHaveAttribute('cx', '50%')
        }

        scrollTo(0)
        expect(dot).toHaveAttribute('visibility', 'visible')
        expect(Number(dot.getAttribute('cy'))).toBeCloseTo(yAt(0), 2)
        expect(dot).toHaveAttribute('fill', AQI_BANDS[0].light)
        scrollTo(35 * 44 + 22)
        expect(Number(dot.getAttribute('cy'))).toBeCloseTo((yAt(35) + yAt(36)) / 2, 2)
        expect(dot).toHaveAttribute('fill', AQI_BANDS[3].light)
        expect(metric('AIR QUALITY (US AQI)')).toHaveTextContent('178')
        expect(metric('AIR QUALITY (US AQI)').querySelector('span')).toHaveStyle({ background: AQI_BANDS[3].light })
        expect(nowDot).toHaveAttribute('cy', nowY!)
        expect(nowDot).toHaveAttribute('fill', nowColor!)

        // A missing hourly value is a gap in the curve; do not display a phantom dot.
        scrollTo(36 * 44 + 22)
        expect(dot).toHaveAttribute('visibility', 'hidden')
        scrollTo(36 * 44 + 4)
        expect(dot).toHaveAttribute('visibility', 'hidden')
        act(() => vi.advanceTimersByTime(SCROLL_SETTLE_MS))
        expect(aqi.scrollLeft).toBe(36 * 44)
        expect(dot).toHaveAttribute('visibility', 'visible')
        expect(Number(dot.getAttribute('cy'))).toBeCloseTo(yAt(36), 2)
        expect(metric('AIR QUALITY (US AQI)')).toHaveTextContent('180')
      })

      it('keeps the marker on the left when now is off either edge and preserves non-nearby times', () => {
        vi.useFakeTimers()
        vi.setSystemTime(new Date(2026, 2, 10, 1, 20))
        const region = renderScrollable(vi.fn())
        const stage = region.parentElement!
        const scrollTo = (x: number) => {
          region.scrollLeft = x
          fireEvent.scroll(region)
        }

        scrollTo(0)
        expect(stage).toHaveAttribute('data-now-pinned', 'true')
        scrollTo(24 * 44)
        expect(stage).toHaveAttribute('data-now-pinned', 'false')
        scrollTo(36 * 44 + 22)
        expect(stage).toHaveAttribute('data-now-pinned', 'true')
        act(() => vi.advanceTimersByTime(SCROLL_SETTLE_MS))
        expect(region.scrollLeft).toBe(36 * 44 + 22)
        expect(screen.getByText('Tue 12:30 PM')).toBeInTheDocument()
      })
    })
  })
})
