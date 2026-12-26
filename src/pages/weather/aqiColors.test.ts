import { AQI_BANDS, aqiColor, aqiGradientStops } from './aqiColors'

describe('US AQI severity colors', () => {
  it.each(['light', 'dark'] as const)('uses all six EPA categories in %s mode', mode => {
    const values = [[0, 50], [51, 100], [101, 150], [151, 200], [201, 300], [301, 500, 600]]
    values.forEach((range, index) => range.forEach(value => {
      expect(aqiColor(value, mode)).toBe(AQI_BANDS[index][mode])
    }))
    expect(new Set(AQI_BANDS.map(band => band[mode])).size).toBe(6)
  })

  it('places sharp transitions at the same rounded readings as the cursor', () => {
    const stops = aqiGradientStops(350, 'light')
    expect(stops[0]).toEqual({ offset: 0, color: AQI_BANDS[0].light })
    AQI_BANDS.slice(0, -1).forEach((band, index) => {
      const boundary = band.max + 0.5
      expect(stops.slice(1 + index * 2, 3 + index * 2)).toEqual([
        { offset: boundary / 350, color: aqiColor(boundary - 0.001, 'light') },
        { offset: boundary / 350, color: aqiColor(boundary, 'light') },
      ])
    })
    expect(stops.at(-1)).toEqual({ offset: 1, color: AQI_BANDS[5].light })
  })

  it('does not stretch severe colors into a chart of low AQI readings', () => {
    expect(aqiGradientStops(100, 'dark')).toEqual([
      { offset: 0, color: AQI_BANDS[0].dark },
      { offset: 0.505, color: AQI_BANDS[0].dark },
      { offset: 0.505, color: AQI_BANDS[1].dark },
      { offset: 1, color: AQI_BANDS[1].dark },
    ])
  })
})
