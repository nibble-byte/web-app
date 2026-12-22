import { act, fireEvent, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import WeatherCard, { interpolateAt, SCROLL_SETTLE_MS } from './weatherCard'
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
    // Precipitation is charted by default but this card has no hourly or daily total.
    expect(screen.getByLabelText('Unavailable')).toBe(metric('PRECIPITATION').querySelector('[aria-label=Unavailable]'))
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
    fireEvent.click(screen.getByRole('button', { name: 'Jump to today and now' }))
    expect(onSelectDate).toHaveBeenCalledWith('2026-12-22')
    unmount()
    renderWithProviders(<WeatherCard forecastData={forecast({ time: '2026-12-22' })}
      hourlyData={hourly} timeZone={{ name: 'America/New_York' }}
      onClose={onClose} onSelectDate={onSelectDate} />)
    expect(screen.getByText('TODAY’S CONDITIONS')).toBeInTheDocument()
    expect(screen.getByText('NOW')).toBeInTheDocument()
    expect(metric('TEMPERATURE')).toHaveTextContent('55°F')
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
      expect(interpolateAt(points, at)?.temperature).toBeCloseTo(55)
      expect(interpolateAt(points, at)?.rainChance).toBeNull()
    })

    it('returns the exact reading on the hour and null outside the data', () => {
      const on = new Date(2026, 2, 10, 3).getTime()
      expect(interpolateAt(points, on)?.temperature).toBe(70)
      expect(interpolateAt(points, on - 3 * 3600000)).toBeNull()
    })
  })

  describe('jump to today and now', () => {
    const jump = () =>
      screen.getByRole('button', { name: 'Jump to today and now' })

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

  describe('lines menu', () => {
    const lineCount = () => document.querySelectorAll('.recharts-line').length

    it('lets users turn each line on and off', async () => {
      const user = userEvent.setup()
      renderCard(forecast(), hourlyFor('2026-03-10'))
      expect(lineCount()).toBe(4)

      await user.click(screen.getByRole('button', { name: 'Choose lines' }))
      const rain = screen.getByRole('menuitem', { name: 'Rain chance' })
      await user.click(rain)
      expect(
        screen.getByRole('checkbox', { name: 'Rain chance' })
      ).not.toBeChecked()
      expect(
        screen.getByRole('checkbox', { name: 'Temperature' })
      ).toBeChecked()
      expect(lineCount()).toBe(3)

      await user.click(rain)
      expect(
        screen.getByRole('checkbox', { name: 'Rain chance' })
      ).toBeChecked()
      expect(lineCount()).toBe(4)
    })

    it('offers every other hourly measure, off by default', async () => {
      const user = userEvent.setup()
      renderCard(forecast(), hourlyFor('2026-03-10'))
      await user.click(screen.getByRole('button', { name: 'Choose lines' }))
      expect(screen.getAllByRole('checkbox')).toHaveLength(14)
      const humidity = screen.getByRole('checkbox', { name: 'Humidity' })
      expect(humidity).not.toBeChecked()
      await user.click(screen.getByRole('menuitem', { name: 'Humidity' }))
      expect(humidity).toBeChecked()
      expect(lineCount()).toBe(5)
    })

    it('shares checked metrics and visibility between Lines and Stats in both directions', async () => {
      const user = userEvent.setup()
      renderCard(forecast(), hourlyFor('2026-03-10'))
      const openLines = () => user.click(screen.getByRole('button', { name: 'Choose lines' }))
      const openStats = () => user.click(screen.getByRole('button', { name: 'Choose summary stats' }))
      const closeMenu = () => user.keyboard('{Escape}')

      expect(metric('PRECIPITATION')).toBeInTheDocument()
      expect(screen.queryByText('HUMIDITY')).not.toBeInTheDocument()

      await openLines()
      await user.click(screen.getByRole('menuitem', { name: 'Humidity' }))
      expect(metric('HUMIDITY')).toBeInTheDocument()
      expect(lineCount()).toBe(5)

      await closeMenu()
      await openStats()
      expect(screen.getByRole('checkbox', { name: 'Humidity' })).toBeChecked()
      await user.click(screen.getByRole('menuitem', { name: 'Humidity' }))
      expect(screen.queryByText('HUMIDITY')).not.toBeInTheDocument()
      expect(lineCount()).toBe(4)
      await user.click(screen.getByRole('menuitem', { name: 'Dew point' }))
      expect(metric('DEW POINT')).toBeInTheDocument()
      expect(lineCount()).toBe(5)

      await closeMenu()
      await openLines()
      expect(screen.getByRole('checkbox', { name: 'Humidity' })).not.toBeChecked()
      expect(screen.getByRole('checkbox', { name: 'Dew point' })).toBeChecked()
      await user.click(screen.getByRole('menuitem', { name: 'Dew point' }))
      expect(screen.queryByText('DEW POINT')).not.toBeInTheDocument()
      expect(lineCount()).toBe(4)

      await closeMenu()
      expect(metric('SUNRISE')).toBeInTheDocument()
      expect(metric('SUNSET')).toBeInTheDocument()
    })

    it('has no visible y axes', () => {
      renderCard(forecast(), hourlyFor('2026-03-10'))
      expect(document.querySelectorAll('.recharts-yAxis').length).toBe(0)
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
        Object.defineProperty(region, 'clientWidth', { value: 400 })
        return region
      }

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

      it('scrolls forward in time on wheel up and back on wheel down', () => {
        const region = renderScrollable(vi.fn())
        region.scrollLeft = 500
        fireEvent.wheel(region, { deltaY: -100 })
        expect(region.scrollLeft).toBe(600)
        fireEvent.wheel(region, { deltaY: 300 })
        expect(region.scrollLeft).toBe(300)
      })

      it('leaves horizontal wheel gestures alone', () => {
        const region = renderScrollable(vi.fn())
        region.scrollLeft = 500
        fireEvent.wheel(region, { deltaX: 80, deltaY: 5 })
        expect(region.scrollLeft).toBe(500)
      })

      const startDragTest = (onSelectDate = vi.fn(), pointerType = 'mouse') => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame', 'performance'] })
        const region = renderScrollable(onSelectDate)
        Object.defineProperty(region, 'scrollWidth', { value: 400 + 47 * 44 })
        region.scrollLeft = 700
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
        const { region, point } = startDragTest(onSelectDate, 'touch')
        point('pointerdown', 220, 0)
        point('pointermove', 180, 20)
        point('pointermove', 160, 40)
        expect(region.scrollLeft).toBe(760)
        point('pointerup', 160, 45)
        act(() => vi.advanceTimersByTime(96))
        const early = region.scrollLeft
        expect(early).toBeGreaterThan(760)
        act(() => vi.advanceTimersByTime(96))
        expect(region.scrollLeft - early).toBeGreaterThan(0)
        expect(region.scrollLeft - early).toBeLessThan(early - 760)
        expect(onSelectDate).not.toHaveBeenCalled()
        act(() => vi.advanceTimersByTime(1600))
        expect(onSelectDate).toHaveBeenCalledExactlyOnceWith('2026-03-09')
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
        expect(screen.getByText('NOW')).toBeInTheDocument()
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

      it('keeps both sets of dots anchored and only updates the cursor readings after settling', () => {
        vi.useFakeTimers()
        vi.setSystemTime(new Date(2026, 2, 10, 1, 0))
        const region = renderScrollable(vi.fn(), {
          ...twoDays,
          temperature_2m: Array.from({ length: 48 }, (_, index) => 40 + index),
          windspeed_10m: Array(48).fill(null),
        })
        const stage = region.parentElement!
        const dot = (x: string) => stage.querySelector(`circle[cx="${x}"][fill="#187a72"]`)!
        const cursorAtRest = dot('50%')
        const nowAtRest = dot('3')
        const y = cursorAtRest.getAttribute('cy')
        expect(nowAtRest).toHaveAttribute('cy', y!)
        expect(stage.querySelectorAll('circle[cx="50%"]')).toHaveLength(3)
        expect(stage.querySelectorAll('circle[cx="3"]')).toHaveLength(3)

        region.scrollLeft = 36 * 44
        fireEvent.scroll(region)
        expect(stage).toHaveAttribute('data-now-pinned', 'true')
        act(() => vi.advanceTimersByTime(SCROLL_SETTLE_MS - 1))
        expect(dot('50%')).toBe(cursorAtRest)
        expect(dot('50%')).toHaveAttribute('cy', y!)
        expect(dot('3')).toBe(nowAtRest)

        act(() => vi.advanceTimersByTime(1))
        expect(dot('50%')).not.toHaveAttribute('cy', y!)
        expect(dot('3')).toHaveAttribute('cy', y!)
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
