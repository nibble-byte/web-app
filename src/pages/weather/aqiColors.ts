// US EPA AQI categories: https://www.airnow.gov/aqi/aqi-basics/
// Use the standard hues with light/dark variants for contrast against the chart.
export const AQI_BANDS = [
    { max: 50, range: '0–50', label: 'Good', light: '#008000', dark: '#00e400' },
    { max: 100, range: '51–100', label: 'Moderate', light: '#a78200', dark: '#ffff00' },
    { max: 150, range: '101–150', label: 'Unhealthy for sensitive groups', light: '#c65d00', dark: '#ff7e00' },
    { max: 200, range: '151–200', label: 'Unhealthy', light: '#d00000', dark: '#ff4545' },
    { max: 300, range: '201–300', label: 'Very unhealthy', light: '#8f3f97', dark: '#bd80cf' },
    { max: Infinity, range: '301+', label: 'Hazardous', light: '#7e0023', dark: '#d87b9a' },
] as const;

type ColorMode = 'light' | 'dark';

// AQI is displayed as a whole number. Match the color to that rounded reading.
export const aqiColor = (value: number, mode: ColorMode) =>
    AQI_BANDS.find(band => Math.round(value) <= band.max)![mode];

// Stops are anchored to the full numeric axis, not the line's bounding box.
// Duplicate offsets make the category boundaries crisp rather than blended.
export const aqiGradientStops = (max: number, mode: ColorMode) => {
    const stops = [{ offset: 0, color: aqiColor(0, mode) }];
    AQI_BANDS.slice(0, -1).forEach((band, index) => {
        const offset = (band.max + 0.5) / max;
        if (offset >= 1) return;
        stops.push({ offset, color: band[mode] }, { offset, color: AQI_BANDS[index + 1][mode] });
    });
    stops.push({ offset: 1, color: aqiColor(max, mode) });
    return stops;
};
