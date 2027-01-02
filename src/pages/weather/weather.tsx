// Weather.tsx
import React, { useMemo, useRef, useState } from 'react';
import { Box, Typography, Button, useTheme, TextField } from '@mui/material';
import WeatherCard from './weatherCard';
import getOpenMeteoWeather, { getOpenMeteoHistory } from './getOpenMeteoWeather';
import moment from 'moment';
import { locationToday } from './weatherTime';
import Calendar from './calendar';
import styles from './weather.module.css';
import { IncompleteForecastError, ParsedForecast, mergeForecasts, parseForecast } from './parseForecast';

interface Coordinates {
  latitude: number;
  longitude: number;
}

export interface ZippopotamResponse {
  'post code': string;
  country: string;
  'country abbreviation': string;
  places: Array<{
    'place name': string;
    longitude: string;
    state: string;
    'state abbreviation': string;
    latitude: string;
  }>;
}

const handleLocation = (): Promise<Coordinates> => {
  return new Promise((resolve, reject) => {
    if (navigator.geolocation) {
      navigator.geolocation.getCurrentPosition(
        (position) => {
          resolve({
            latitude: position.coords.latitude,
            longitude: position.coords.longitude,
          });
        },
        (error) => {
          reject(error);
        },
        { timeout: 12_000 }
      );
    } else {
      reject(new Error('Geolocation is not supported by this browser.'));
    }
  });
};

// Days of history added each time the day strip is scrolled to its start.
const HISTORY_PAGE_DAYS = 10;
// Earliest day the strip will load, to keep requests reasonable.
const MAX_HISTORY_DAYS = 365;

// Fetch coordinates from a US zip code using OpenWeatherMap Geocoding API
const getCoordinatesFromZip = async (zip: string): Promise<Coordinates> => {
  // You can use your own API key or a different geocoding service if you prefer
  const response = await fetch(
    `https://api.zippopotam.us/us/${zip}`,
    { signal: AbortSignal.timeout(12_000) }
  );
  if (!response.ok) {
    throw new Error('Invalid zip code or failed to fetch location.');
  }
  const data: ZippopotamResponse = await response.json();
  const place = data.places?.[0];
  const latitude = Number(place?.latitude);
  const longitude = Number(place?.longitude);
  if (!place || !Number.isFinite(latitude) || !Number.isFinite(longitude)) {
    throw new Error('Invalid zip code or failed to fetch location.');
  }
  return { latitude, longitude };
};

const Weather: React.FC = () => {
  const theme = useTheme();
  const [initialForecast, setInitialForecast] = useState<ParsedForecast | null>(null);
  const [earlierForecast, setEarlierForecast] = useState<ParsedForecast | null>(null);
  const weatherData = useMemo(() =>
    initialForecast && earlierForecast ? mergeForecasts(initialForecast, earlierForecast) : initialForecast,
  [initialForecast, earlierForecast]);
  const [loading, setLoading] = useState(false);
  const [userLocation, setUserLocation] = useState<Coordinates | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [zipCode, setZipCode] = useState<string>('');
  const [partialNotice, setPartialNotice] = useState(false);
  const loadingEarlier = useRef(false);
  const [canLoadEarlier, setCanLoadEarlier] = useState(true);

  // Only the most recent request may update the page, so slower earlier requests cannot overwrite it.
  const latestRequest = useRef(0);

  const startRequest = () => {
    latestRequest.current += 1;
    setLoading(true);
    setError(null);
    setPartialNotice(false);
    setInitialForecast(null);
    setEarlierForecast(null);
    setCanLoadEarlier(true);
    loadingEarlier.current = false;
    setSelectedDate(null);
    return latestRequest.current;
  };

  const loadForecast = async (location: Coordinates, requestId: number) => {
    let available: ParsedForecast | undefined;
    const apply = (weather: Awaited<ReturnType<typeof getOpenMeteoWeather>>) => {
      if (requestId !== latestRequest.current) return;
      try {
        const forecast = parseForecast(weather);
        available = available ? mergeForecasts(forecast, available) : forecast;
        setInitialForecast(available);
        setPartialNotice(weather.issues.length > 0 || forecast.omittedRecords > 0);
      } catch (err) {
        if (!(err instanceof IncompleteForecastError)) throw err;
        if (available) setPartialNotice(true);
      }
    };
    await getOpenMeteoWeather(location, apply);
    if (requestId === latestRequest.current && !available) throw new IncompleteForecastError();
  };

  const runRequest = async (resolveLocation: () => Promise<Coordinates>) => {
    const requestId = startRequest();
    try {
      const location = await resolveLocation();
      if (requestId !== latestRequest.current) return;
      setUserLocation(location);
      await loadForecast(location, requestId);
    } catch (err: any) {
      if (requestId === latestRequest.current) setError(err.message);
    } finally {
      if (requestId === latestRequest.current) setLoading(false);
    }
  };

  // Loads another page of earlier days for the day strip and keeps the selected day selected.
  const loadEarlierDays = async () => {
    const first = weatherData?.dailyForecasts[0]?.time;
    if (!weatherData || !first || !userLocation || loadingEarlier.current || !canLoadEarlier) return;
    const limit = moment.utc(locationToday(weatherData.timeZone)).subtract(MAX_HISTORY_DAYS, 'days').format('YYYY-MM-DD');
    if (first <= limit) {
      setCanLoadEarlier(false);
      return;
    }
    const requestId = latestRequest.current;
    loadingEarlier.current = true;
    try {
      const history = await getOpenMeteoHistory({
        ...userLocation,
        startDate: moment.utc(first).subtract(HISTORY_PAGE_DAYS, 'days').format('YYYY-MM-DD'),
        endDate: moment.utc(first).subtract(1, 'days').format('YYYY-MM-DD'),
      });
      if (requestId !== latestRequest.current) return;
      const parsed = parseForecast(history);
      const added = mergeForecasts(weatherData, parsed).dailyForecasts.length - weatherData.dailyForecasts.length;
      setEarlierForecast((previous) => previous ? mergeForecasts(previous, parsed) : parsed);
      if (added === 0) setCanLoadEarlier(false);
    } catch {
      // No earlier data (or the request failed): stop asking rather than retrying on every scroll event.
      if (requestId === latestRequest.current) setCanLoadEarlier(false);
    } finally {
      if (requestId === latestRequest.current) loadingEarlier.current = false;
    }
  };

  // Loads every day of an earlier month (YYYY-MM) that is not loaded yet, up to the first loaded day.
  const loadMonth = async (month: string) => {
    const first = weatherData?.dailyForecasts[0]?.time.slice(0, 10);
    const monthStart = `${month}-01`;
    if (!first || !userLocation || loadingEarlier.current || first <= monthStart) return;
    const monthEnd = moment.utc(monthStart).endOf('month').format('YYYY-MM-DD');
    const dayBeforeFirst = moment.utc(first).subtract(1, 'days').format('YYYY-MM-DD');
    const requestId = latestRequest.current;
    loadingEarlier.current = true;
    try {
      const history = await getOpenMeteoHistory({
        ...userLocation,
        startDate: monthStart,
        endDate: monthEnd < dayBeforeFirst ? monthEnd : dayBeforeFirst,
      });
      if (requestId !== latestRequest.current) return;
      const parsed = parseForecast(history);
      setEarlierForecast((previous) => previous ? mergeForecasts(previous, parsed) : parsed);
    } catch {
      // The month stays empty; its days remain available to retry.
    } finally {
      if (requestId === latestRequest.current) loadingEarlier.current = false;
    }
  };

  // The stored coordinates belong to the displayed forecast, which may be for a ZIP code.
  // Request a new browser position every time the user selects Use my location.
  const fetchWeatherData = () => runRequest(handleLocation);

  // Handle zip code submit
  const handleZipSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    return runRequest(() => getCoordinatesFromZip(zipCode));
  };

  const dailyForecasts = weatherData?.dailyForecasts ?? [];
  const selectedForecast = dailyForecasts.find((day) => day.time === selectedDate);
  const selectedForecastIndex = selectedForecast?.index ?? null;
  const setSelectedForecastIndex = (index: number | null) =>
    setSelectedDate(index === null ? null : dailyForecasts[index]?.time ?? null);
  const waitingForForecast = loading && dailyForecasts.length === 0;

  return (
    <Box className={`${styles.weatherPage} ${theme.palette.mode === 'dark' ? styles.dark : ''}`}>
      <Box className={styles.weatherHeading}>
        <Box>
          <Typography className={styles.eyebrow}>LOCAL CONDITIONS</Typography>
          <Typography component="h2" className={styles.heading}>Weather, in focus.</Typography>
          <Typography className={styles.subheading}>A clear look at the days ahead.</Typography>
        </Box>
        <Box className={styles.locationFormWrap}>
          <form onSubmit={handleZipSubmit} className={styles.locationForm}>
        <TextField
          label="Zip Code"
          variant="outlined"
          size="small"
          value={zipCode}
          onChange={(e) => setZipCode(e.target.value)}
          className={styles.zipField}
          inputProps={{ inputMode: 'numeric', pattern: '[0-9]*', maxLength: 5 }}
        />
        <Button
          type="submit"
          variant="contained"
          className={styles.searchButton}
          disabled={waitingForForecast || zipCode.length === 0}
        >
          Search
        </Button>
        <Button
          variant="contained"
          onClick={fetchWeatherData}
          className={styles.locationButton}
          disabled={waitingForForecast}
        >
          Use my location
        </Button>
          </form>
        </Box>
      </Box>
      {loading && (
        <Typography className={styles.status} aria-live="polite">
          {waitingForForecast ? 'Finding your forecast...' : 'Loading more weather data…'}
        </Typography>
      )}
      {error && <Typography className={`${styles.status} ${styles.error}`} role="alert">{error}</Typography>}
      {!loading && partialNotice && dailyForecasts.length > 0 && (
        <Typography className={styles.status} role="status">
          Some weather information is unavailable. Showing the available forecast.
        </Typography>
      )}

      {dailyForecasts.length === 0 && !loading && !error && (
        <Box className={styles.emptyState}>
          <Box className={styles.weatherMark} aria-hidden="true" />
          <Typography className={styles.emptyTitle}>Your forecast is waiting.</Typography>
          <Typography className={styles.emptyCopy}>
            Search by ZIP code or use your current location to see the week ahead.
          </Typography>
        </Box>
      )}

      {dailyForecasts.length > 0 && (
        <Box className={styles.forecastContent}>
          {/* With a day selected, the card replaces the month calendar and hosts a scrollable day strip. */}
          {selectedForecast && weatherData ? (
            <Box className={styles.detailSection}>
              <WeatherCard
                forecastData={selectedForecast}
                hourlyData={weatherData.hourly}
                timeZone={weatherData.timeZone}
                onClose={() => setSelectedForecastIndex(null)}
                onSelectDate={(date) => {
                  const index = dailyForecasts.findIndex((day) => day.time.slice(0, 10) === date);
                  if (index >= 0) setSelectedForecastIndex(index);
                }}
                dayPicker={
                  <Calendar
                    layout="strip"
                    onReachStart={canLoadEarlier ? loadEarlierDays : undefined}
                    dailyForecasts={dailyForecasts}
                    timeZone={weatherData?.timeZone}
                    selectedForecastIndex={selectedForecastIndex}
                    setSelectedForecastIndex={setSelectedForecastIndex}
                  />
                }
              />
            </Box>
          ) : (
            <Box className={styles.calendarSection}>
              <Box className={styles.sectionHeading}>
                <Box>
                  <Typography className={styles.eyebrow}>THE WEEK AHEAD</Typography>
                  <Typography component="h3" className={styles.sectionTitle}>Daily forecast</Typography>
                </Box>
                <Typography className={styles.sectionHint}>Select a day for the hourly outlook</Typography>
              </Box>
              <Calendar
                onLoadMonth={loadMonth}
                dailyForecasts={dailyForecasts}
                timeZone={weatherData?.timeZone}
                selectedForecastIndex={selectedForecastIndex}
                setSelectedForecastIndex={setSelectedForecastIndex}
              />
            </Box>
          )}
        </Box>
      )}
    </Box>
  );
};

export default Weather;
