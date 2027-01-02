// Weather.tsx
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Box, Typography, Button, useTheme, TextField } from '@mui/material';
import WeatherCard from './weatherCard';
import getOpenMeteoWeather, { getOpenMeteoHistory } from './getOpenMeteoWeather';
import moment from 'moment';
import { locationToday } from './weatherTime';
import Calendar from './calendar';
import styles from './weather.module.css';
import { IncompleteForecastError, ParsedForecast, mergeForecasts, parseForecast } from './parseForecast';
import { clearSavedForecast, forecastLocationLabel, readSavedForecast, saveForecast, type ForecastLocation, type SavedForecast } from './weatherCache';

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
  const [saved, setSaved] = useState(readSavedForecast);
  const savedRef = useRef(saved);
  const [showingSaved, setShowingSaved] = useState(saved !== null);
  const [displayed, setDisplayed] = useState<SavedForecast | null>(saved);
  const [storageUnavailable, setStorageUnavailable] = useState(false);
  const [online, setOnline] = useState(() => navigator.onLine !== false);
  const [shellReady, setShellReady] = useState(() => !!navigator.serviceWorker?.controller);
  useEffect(() => {
    const updateOnline = () => {
      const connected = navigator.onLine !== false;
      setOnline(connected);
      if (!connected) setShowingSaved(true);
    };
    const updateShell = () => setShellReady(!!navigator.serviceWorker?.controller);
    window.addEventListener('online', updateOnline);
    window.addEventListener('offline', updateOnline);
    navigator.serviceWorker?.addEventListener('controllerchange', updateShell);
    return () => {
      window.removeEventListener('online', updateOnline);
      window.removeEventListener('offline', updateOnline);
      navigator.serviceWorker?.removeEventListener('controllerchange', updateShell);
    };
  }, []);
  const [initialForecast, setInitialForecast] = useState<ParsedForecast | null>(saved?.forecast ?? null);
  const [earlierForecast, setEarlierForecast] = useState<ParsedForecast | null>(null);
  const weatherData = useMemo(() =>
    initialForecast && earlierForecast ? mergeForecasts(initialForecast, earlierForecast) : initialForecast,
  [initialForecast, earlierForecast]);
  const [loading, setLoading] = useState(false);
  const [userLocation, setUserLocation] = useState<Coordinates | null>(saved?.location ?? null);
  const [error, setError] = useState<string | null>(null);
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [zipCode, setZipCode] = useState<string>(saved?.location.zip ?? '');
  const [partialNotice, setPartialNotice] = useState(saved?.partial ?? false);
  const loadingEarlier = useRef(false);
  const [canLoadEarlier, setCanLoadEarlier] = useState(true);

  // Only the most recent request may update the page, so slower earlier requests cannot overwrite it.
  const latestRequest = useRef(0);

  const startRequest = (keepSaved: boolean) => {
    latestRequest.current += 1;
    setLoading(true);
    setError(null);
    if (keepSaved) setShowingSaved(true);
    else {
      setPartialNotice(false);
      setInitialForecast(null);
      setEarlierForecast(null);
      setSelectedDate(null);
      setDisplayed(null);
      setShowingSaved(false);
    }
    setCanLoadEarlier(true);
    loadingEarlier.current = false;
    return latestRequest.current;
  };

  const loadForecast = async (location: ForecastLocation, requestId: number) => {
    let available: ParsedForecast | undefined;
    let receivedAt = Date.now();
    let previousData = '';
    const apply = (weather: Awaited<ReturnType<typeof getOpenMeteoWeather>>) => {
      if (requestId !== latestRequest.current) return;
      try {
        const forecast = parseForecast(weather);
        available = available ? mergeForecasts(forecast, available) : forecast;
        setInitialForecast(available);
        setShowingSaved(false);
        const partial = weather.issues.length > 0 || forecast.omittedRecords > 0;
        setPartialNotice(partial);
        const data = JSON.stringify(available);
        if (data !== previousData) receivedAt = Date.now();
        previousData = data;
        const entry = { location, forecast: available, savedAt: receivedAt, partial };
        setDisplayed(entry);

        // While a refresh is still receiving sources, an archive-only response
        // must not replace a saved forecast that still contains upcoming days.
        const previous = savedRef.current;
        const today = locationToday(available.timeZone);
        const samePoint = previous?.location.latitude === location.latitude &&
          previous?.location.longitude === location.longitude;
        const hasUpcoming = (value: ParsedForecast) => value.dailyForecasts.some(day => day.time >= today);
        if (samePoint && previous && hasUpcoming(previous.forecast) && !hasUpcoming(available)) return;
        if (saveForecast(entry)) {
          savedRef.current = entry;
          setSaved(entry);
          setStorageUnavailable(false);
        } else {
          setStorageUnavailable(true);
        }
      } catch (err) {
        if (!(err instanceof IncompleteForecastError)) throw err;
        if (available) setPartialNotice(true);
      }
    };
    await getOpenMeteoWeather(location, apply);
    if (requestId === latestRequest.current && !available) throw new IncompleteForecastError();
  };

  const runRequest = async (resolveLocation: () => Promise<Coordinates>, zip: string | null, keepSaved = false) => {
    if (!online) return;
    const requestId = startRequest(keepSaved);
    try {
      const location = await resolveLocation();
      if (requestId !== latestRequest.current) return;
      setUserLocation(location);
      await loadForecast({ ...location, zip }, requestId);
    } catch (err: any) {
      if (requestId === latestRequest.current) setError(err.message);
    } finally {
      if (requestId === latestRequest.current) setLoading(false);
    }
  };

  // Loads another page of earlier days for the day strip and keeps the selected day selected.
  const loadEarlierDays = async () => {
    const first = weatherData?.dailyForecasts[0]?.time;
    if (!online || showingSaved || !weatherData || !first || !userLocation || loadingEarlier.current || !canLoadEarlier) return;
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
    if (!online || showingSaved || !first || !userLocation || loadingEarlier.current || first <= monthStart) return;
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
  const fetchWeatherData = () => runRequest(handleLocation, null);

  // Handle zip code submit
  const handleZipSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    return runRequest(() => getCoordinatesFromZip(zipCode), zipCode);
  };

  const restoreSaved = () => {
    if (!saved) return;
    latestRequest.current += 1;
    setLoading(false);
    setError(null);
    setInitialForecast(saved.forecast);
    setEarlierForecast(null);
    setPartialNotice(saved.partial);
    setDisplayed(saved);
    setShowingSaved(true);
    setUserLocation(saved.location);
    setZipCode(saved.location.zip ?? '');
    setSelectedDate(null);
  };

  const forgetSaved = () => {
    if (!clearSavedForecast()) {
      setStorageUnavailable(true);
      return;
    }
    savedRef.current = null;
    setSaved(null);
    setStorageUnavailable(false);
    if (showingSaved) {
      setInitialForecast(null);
      setEarlierForecast(null);
      setDisplayed(null);
      setSelectedDate(null);
      setShowingSaved(false);
      setUserLocation(null);
      setPartialNotice(false);
    }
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
          disabled={!online || waitingForForecast || zipCode.length === 0}
        >
          Search
        </Button>
        <Button
          variant="contained"
          onClick={fetchWeatherData}
          className={styles.locationButton}
          disabled={!online || waitingForForecast}
        >
          Use my location
        </Button>
          </form>
        </Box>
      </Box>
      {displayed && (
        <Box className={styles.offlinePanel}>
          <Box>
            <Typography className={styles.offlineTitle}>
              {!online ? 'Offline forecast' : showingSaved ? 'Saved forecast' : 'Forecast'} · {forecastLocationLabel(displayed.location)}
            </Typography>
            <Typography className={styles.offlineMeta}>
              {showingSaved || !online ? 'Last downloaded' : 'Downloaded'}: <time dateTime={new Date(displayed.savedAt).toISOString()}>{new Date(displayed.savedAt).toLocaleString()}</time>
              {(showingSaved || !online) && ' · May be outdated'}
            </Typography>
            {saved && saved === displayed && !storageUnavailable && (
              <Typography className={styles.offlineMeta}>
                {shellReady ? 'Offline ready on this device' : 'Forecast saved on this device'}
              </Typography>
            )}
          </Box>
          <Box className={styles.offlineActions}>
            <Button size="small" disabled={!online || loading}
              onClick={() => runRequest(async () => displayed.location, displayed.location.zip, true)}>Refresh forecast</Button>
            {saved && <Button size="small" disabled={loading} onClick={forgetSaved}>Clear saved forecast</Button>}
          </Box>
        </Box>
      )}
      {!online && !displayed && (
        <Typography className={styles.status}>You are offline. {saved ? 'Open your saved forecast below.' : 'Connect to the internet and download a forecast first.'}</Typography>
      )}
      {!displayed && saved && !loading && (
        <Box className={styles.offlinePanel}>
          <Typography>Saved forecast · {forecastLocationLabel(saved.location)}</Typography>
          <Button size="small" onClick={restoreSaved}>View saved forecast</Button>
          <Button size="small" onClick={forgetSaved}>Clear saved forecast</Button>
        </Box>
      )}
      {storageUnavailable && <Typography className={styles.status}>Could not update offline storage. Weather is still available in this session.</Typography>}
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
                    onReachStart={online && !showingSaved && canLoadEarlier ? loadEarlierDays : undefined}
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
                onLoadMonth={online && !showingSaved ? loadMonth : undefined}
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
