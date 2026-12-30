import React, { useEffect, useState, useLayoutEffect, useRef, useMemo, useCallback, useId, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { Box, Button, Typography } from '@mui/material';
import moment from 'moment';
import { locationWallTime, type WeatherTimeZone } from './weatherTime';
import styles from './weatherCard.module.css';
import { useTimelineDrag } from './useTimelineDrag';
import { weatherCodeIcons } from './weatherCodeMapping';
import { AQI_BANDS, aqiColor, aqiGradientStops } from './aqiColors';
import {
    HourlyPoint,
    createLiveCursor,
    type LiveCursor,
    interpolateAt,
    interpolateReading,
    readingOf,
    SCROLL_SETTLE_MS,
    surroundingHours,
} from './weatherCardUtils';
import {
    LineChart,
    Line,
    CartesianGrid,
    XAxis,
    YAxis,
    ReferenceLine,
    ReferenceDot
} from 'recharts';
import { useTheme } from '@mui/material/styles';
import useMediaQuery from '@mui/material/useMediaQuery';
import { DailyForecast, HourlyForecast } from './parseForecast';

interface WeatherCardProps {
    forecastData: DailyForecast;
    hourlyData: HourlyForecast;
    timeZone?: WeatherTimeZone;
    onClose: () => void;
    // Day picker rendered at the top of the card.
    dayPicker?: React.ReactNode;
    // Called with a YYYY-MM-DD date when scrolling the hourly chart moves into another day.
    onSelectDate?: (date: string) => void;
}

const HOUR_WIDTH = 44;
const HOUR_MS = 3_600_000;
const MINUTE_MS = 60_000;
const SNAP_WINDOW_MS = 10 * 60_000;
const MARKER_EDGE_INSET = 2;
const CHART_MARGIN_Y = 5;
const TIME_AXIS_HEIGHT = 30;

const snapToNearbyHour = (points: { ts: number }[], at: number) => {
    const after = points.findIndex(({ ts }) => ts >= at);
    if (after < 0) return at;
    const next = points[after].ts;
    const before = points[after - 1]?.ts ?? next;
    const closest = at - before <= next - at ? before : next;
    return Math.abs(closest - at) <= SNAP_WINDOW_MS ? closest : at;
};
type MeasureKey =
    | 'temp' | 'rain' | 'precip' | 'wind'
    | 'humidity' | 'dewpoint' | 'snow' | 'windDir' | 'gusts' | 'cloud' | 'pressure' | 'radiation' | 'visibility' | 'aqi';

type ValueDomain = [number, number];

type Measure = {
    key: MeasureKey;
    field: string;
    label: string;
    unit: string;
    color: string;
    decimals: number;
    // Value range of this line's own hidden y scale.
    domain: [number | string, number | string | ((max: number) => number)];
    // Converts the API value to the displayed unit.
    scale?: number;
    width?: number;
};

const atLeast = (floor: number, step: number) => (max: number) => Math.max(floor, Math.ceil(max / step) * step);

const aqiUpperBound = atLeast(100, 50);

const MEASURES: Measure[] = [
    { key: 'temp', field: 'temperature', label: 'Temperature', unit: '°F', color: '#187a72', decimals: 1, domain: [0, 120], width: 3 },
    { key: 'rain', field: 'rainChance', label: 'Rain chance', unit: '%', color: '#1976d2', decimals: 0, domain: [0, 100] },
    { key: 'precip', field: 'precipitation', label: 'Precipitation', unit: ' in', color: '#8e44ad', decimals: 2, domain: [0, atLeast(0.5, 0.1)] },
    { key: 'wind', field: 'wind', label: 'Wind', unit: ' km/h', color: '#ef8a17', decimals: 0, domain: [0, atLeast(20, 10)] },
    { key: 'humidity', field: 'relativehumidity_2m', label: 'Humidity', unit: '%', color: '#00acc1', decimals: 0, domain: [0, 100] },
    { key: 'dewpoint', field: 'dewpoint_2m', label: 'Dew point', unit: '°F', color: '#5c6bc0', decimals: 1, domain: [-20, 120] },
    { key: 'snow', field: 'snowfall', label: 'Snowfall', unit: ' in', color: '#90a4ae', decimals: 2, domain: [0, atLeast(0.5, 0.1)] },
    { key: 'windDir', field: 'winddirection_10m', label: 'Wind direction', unit: '°', color: '#c0792b', decimals: 0, domain: [0, 360] },
    { key: 'gusts', field: 'windgusts_10m', label: 'Wind gusts', unit: ' km/h', color: '#d84315', decimals: 0, domain: [0, atLeast(30, 10)] },
    { key: 'cloud', field: 'cloudcover', label: 'Cloud cover', unit: '%', color: '#78909c', decimals: 0, domain: [0, 100] },
    { key: 'pressure', field: 'surface_pressure', label: 'Pressure', unit: ' hPa', color: '#6d4c41', decimals: 0, domain: ['auto', 'auto'] },
    { key: 'radiation', field: 'shortwave_radiation', label: 'Solar radiation', unit: ' W/m²', color: '#f9a825', decimals: 0, domain: [0, atLeast(100, 100)] },
    { key: 'visibility', field: 'visibility', label: 'Visibility', unit: ' mi', color: '#43a047', decimals: 1, domain: [0, atLeast(5, 5)], scale: 1 / 1609.344 },
    { key: 'aqi', field: 'us_aqi', label: 'Air quality (US AQI)', unit: '', color: '#787878', decimals: 0, domain: [0, aqiUpperBound], width: 3 },
];
const MEASURE_FIELDS = MEASURES.map(({ field }) => field);
const MEASURE_BY_KEY = new Map(MEASURES.map(measure => [measure.key, measure]));
// Group related readings, but give each metric its own independent value scale.
const GROUPS: { title: string; keys: MeasureKey[]; daylight?: boolean }[] = [
    { title: 'Temperature & moisture', keys: ['temp', 'dewpoint', 'humidity'] },
    { title: 'Precipitation', keys: ['rain', 'precip', 'snow'] },
    { title: 'Wind', keys: ['wind', 'gusts', 'windDir'] },
    { title: 'Sky & daylight', keys: ['cloud', 'radiation', 'visibility'], daylight: true },
    { title: 'Atmosphere & air quality', keys: ['pressure', 'aqi'] },
];
const CHART_HEIGHT = 155;
const COMPACT_CHART_HEIGHT = 125;
// Room for the horizontal scrollbar so the vertical axis never overflows.
const SCROLLBAR_ALLOWANCE = 16;

// Resolve each chart's numeric domain once per loaded data set. The line and live
// overlay must share the exact same scale (including dynamic and negative readings).
const valueDomain = (measure: Measure, points: HourlyPoint[]): ValueDomain => {
    let low = Infinity;
    let high = -Infinity;
    for (const point of points) {
        const value = readingOf(point, measure.field);
        if (value !== null) {
            low = Math.min(low, value);
            high = Math.max(high, value);
        }
    }
    const [lower, upper] = measure.domain;
    if (measure.key === 'aqi') return [0, aqiUpperBound(Number.isFinite(high) ? high : 0)];
    const min = typeof lower === 'number' ? Math.min(lower, low) : Number.isFinite(low) ? low : 0;
    const max = typeof upper === 'function' ? upper(Number.isFinite(high) ? high : 0)
        : typeof upper === 'number' ? Math.max(upper, high) : Number.isFinite(high) ? high : 1;

    // Pressure uses a data-dependent range. Keep a little room above and below
    // the series (and a nonzero range even if every reading is identical).
    if (lower === 'auto' && upper === 'auto') {
        const padding = max === min ? 1 : (max - min) * 0.05;
        return [min - padding, max + padding];
    }
    return max === min ? [min - 1, max + 1] : [min, max];
};

const Unavailable: React.FC = () => <span role="img" aria-label="Unavailable">—</span>;

const degrees = (value: number | null) =>
    value === null ? <Unavailable /> : <>{Math.round(value)}°</>;

const clockTime = (value: string | null) =>
    value === null ? <Unavailable /> : <>{moment.utc(value).format('h:mm')} <small>{moment.utc(value).format('A')}</small></>;

const WeatherCard: React.FC<WeatherCardProps> = ({
    forecastData: {
        time,
        temperature_2m_max,
        temperature_2m_min,
        weathercode,
        precipitation_probability_max,
        windspeed_10m_max,
        sunrise,
        sunset,
    },
    hourlyData,
    timeZone,
    onClose,
    dayPicker,
    onSelectDate,
}) => {
    const timelinesRef = useRef<HTMLDivElement>(null);
    const groupId = useId();
    const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(() => new Set());
    // Retain the current timeline position even if its source chart is unmounted.
    const sharedScrollLeft = useRef<number | null>(null);
    const wasWithoutRegions = useRef(false);
    const getRegions = useCallback(() => Array.from(
        timelinesRef.current?.querySelectorAll<HTMLDivElement>('[data-weather-timeline]') ?? []
    ), []);
    const settleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const expectedScrollLeft = useRef(new WeakMap<HTMLDivElement, number>());
    const settledTime = useRef<number | null>(null);
    const [liveCursor] = useState(createLiveCursor);
    const lastLayoutDate = useRef<string | null>(null);
    const lastLayoutZone = useRef<string | number | null>(null);
    const followingNow = useRef(false);
    // Date last chosen by scrolling the chart; the chart must not re-center on it.
    const scrollSelectedDate = useRef<string | null>(null);
    const theme = useTheme();
    const colorMode = theme.palette.mode;
    const mobile = useMediaQuery('(max-width:680px)');
    const iconClass = (weathercode !== null && weatherCodeIcons[weathercode]) || 'wi-na';
    const selectedDate = moment.utc(time).format('YYYY-MM-DD');
    const previousSelectedDate = useRef(selectedDate);
    const [nowInstant, setNowInstant] = useState(() => Date.now());
    useEffect(() => {
        const timer = setInterval(() => setNowInstant(Date.now()), 60000);
        return () => clearInterval(timer);
    }, []);
    // Both hourly points and the current location wall time use the same axis.
    const nowMs = +locationWallTime(nowInstant, timeZone);
    const zoneKey = timeZone?.name ?? timeZone?.offsetSeconds ?? null;
    const today = moment.utc(nowMs).format('YYYY-MM-DD');
    const isTodaySelected = selectedDate === today;

    // Every loaded hourly point, so the chart can scroll across days.
    const allHourly: HourlyPoint[] = useMemo(() => hourlyData.time.map((hourTime, index) => ({
        timestamp: hourTime,
        ts: moment.utc(hourTime).valueOf(),
        time: moment.utc(hourTime).format('h:mm A'),
        temperature: hourlyData.temperature_2m[index],
        precipitation: hourlyData.precipitation[index] ?? null,
        rainChance: hourlyData.precipitation_probability[index] ?? null,
        wind: hourlyData.windspeed_10m[index] ?? null,
        ...Object.fromEntries(
            MEASURES.filter((measure) => measure.field in (hourlyData.extra ?? {})).map((measure) => {
                const reading = hourlyData.extra[measure.field as keyof HourlyForecast['extra']][index];
                return [measure.field, typeof reading === 'number' ? reading * (measure.scale ?? 1) : null];
            })
        ),
    })), [hourlyData]);
    const hasHourly = allHourly.some((point) => point.timestamp.slice(0, 10) === selectedDate);
    const hasVisibleCharts = hasHourly && collapsedGroups.size < GROUPS.length;
    const [viewportWidth, setViewportWidth] = useState(0);
    const chartHeight = mobile ? COMPACT_CHART_HEIGHT : CHART_HEIGHT;
    const firstTs = allHourly[0]?.ts ?? 0;
    const lastTs = allHourly[allHourly.length - 1]?.ts ?? 0;
    const duration = lastTs - firstTs;
    // Add half a viewport on both sides so the first and last hours can reach the cursor.
    const inset = viewportWidth / 2;
    const plotWidth = duration > 0 ? Math.max(1, Math.round(duration / HOUR_MS * HOUR_WIDTH)) : 0;
    const chartWidth = Math.max(1, plotWidth + viewportWidth);
    const domain = duration > 0 ? [firstTs, lastTs] : [firstTs - HOUR_MS / 2, lastTs + HOUR_MS / 2];
    // Each chart's independent scale is shared by its line and centered cursor.
    const valueDomains = useMemo(() => new Map(
        MEASURES.map(measure => [measure.key, valueDomain(measure, allHourly)])
    ), [allHourly]);
    const nowPoint = interpolateAt(allHourly, nowMs, MEASURE_FIELDS);
    const nowX = inset + (duration > 0 ? (nowMs - firstTs) / duration * plotWidth : 0);
    const [centerTs, setCenterTs] = useState<number | null>(null);
    useLayoutEffect(() => {
        const el = getRegions()[0];
        if (!el) return;
        const measure = () => setViewportWidth(el.clientWidth);
        measure();
        if (typeof ResizeObserver === 'undefined') return;
        const observer = new ResizeObserver(measure);
        observer.observe(el);
        return () => observer.disconnect();
    }, [hasVisibleCharts, collapsedGroups, getRegions]);

    const cancelSettle = useCallback(() => {
        if (settleTimer.current !== null) clearTimeout(settleTimer.current);
        settleTimer.current = null;
    }, []);
    useEffect(() => cancelSettle, [cancelSettle, hasHourly]);
    useLayoutEffect(() => {
        // Selecting a different day directly must discard an in-flight reading,
        // even if all charts are collapsed or the new date has no hourly data.
        if (previousSelectedDate.current !== selectedDate && scrollSelectedDate.current !== selectedDate) {
            cancelSettle();
            liveCursor.set(null);
        }
        previousSelectedDate.current = selectedDate;
    }, [selectedDate, cancelSettle, liveCursor]);

    // The real marker scrolls with the plot. Only toggle a fixed left marker when it leaves
    // the viewport; never move a clamped SVG line or update React state on a scroll event.
    const updateMarkers = useCallback((el: HTMLDivElement) => {
        const stage = el.parentElement;
        if (!stage) return;
        const markerInRange = nowMs >= firstTs && nowMs <= lastTs;
        const viewportX = nowX - el.scrollLeft;
        const next = String(markerInRange &&
            (viewportX < MARKER_EDGE_INSET || viewportX > el.clientWidth - MARKER_EDGE_INSET));
        if (stage.dataset.nowPinned !== next) stage.dataset.nowPinned = next;

        // Keep the cursor x fixed; move just its overlay circle to the reading at
        // the actual scroll position. No React chart state changes on scroll.
        const measure = MEASURE_BY_KEY.get(el.dataset.weatherTimeline as MeasureKey);
        const dot = stage.querySelector<SVGCircleElement>('[data-weather-cursor]');
        if (!measure || !dot) return;
        const ratio = plotWidth > 0 ? Math.max(0, Math.min(1, el.scrollLeft / plotWidth)) : 0;
        const hours = surroundingHours(allHourly, firstTs + ratio * duration);
        const value = hours ? interpolateReading(hours, measure.field) : null;
        const [min, max] = valueDomains.get(measure.key)!;
        if (value === null || value < min || value > max) {
            dot.setAttribute('visibility', 'hidden');
            return;
        }
        const plotHeight = chartHeight - TIME_AXIS_HEIGHT - 2 * CHART_MARGIN_Y;
        dot.setAttribute('cy', String(CHART_MARGIN_Y + (max - value) / (max - min) * plotHeight));
        if (measure.key === 'aqi') dot.setAttribute('fill', aqiColor(value, colorMode));
        dot.setAttribute('visibility', 'visible');
    }, [firstTs, lastTs, nowMs, nowX, plotWidth, allHourly, duration, chartHeight, valueDomains, colorMode]);

    // Keep positionAt stable across minute ticks, so updating Now never cancels
    // an in-progress native scroll or its pending settle.
    const updateMarkersRef = useRef(updateMarkers);
    useLayoutEffect(() => { updateMarkersRef.current = updateMarkers; }, [updateMarkers]);

    // Every chart has the same pixels-per-hour and viewport width. Mirror the real
    // scroll position directly, not React state, and ignore the resulting follower events.
    const syncPosition = useCallback((left: number, source?: HTMLDivElement) => {
        sharedScrollLeft.current = left;
        for (const el of getRegions()) {
            if (el !== source && Math.abs(el.scrollLeft - left) > 0.5) {
                el.scrollLeft = left;
                expectedScrollLeft.current.set(el, el.scrollLeft);
            }
            updateMarkersRef.current(el);
        }
    }, [getRegions]);

    const publishLiveReading = useCallback((left: number) => {
        const ratio = plotWidth > 0 ? Math.max(0, Math.min(1, left / plotWidth)) : 0;
        liveCursor.set(firstTs + ratio * duration);
    }, [liveCursor, firstTs, duration, plotWidth]);

    const syncFromDrag = useCallback((el: HTMLDivElement) => {
        expectedScrollLeft.current.set(el, el.scrollLeft);
        syncPosition(el.scrollLeft, el);
        publishLiveReading(el.scrollLeft);
    }, [syncPosition, publishLiveReading]);

    const positionAt = useCallback((ts: number) => {
        const left = duration > 0 ? Math.max(0, Math.min(plotWidth, (ts - firstTs) / duration * plotWidth)) : 0;
        syncPosition(left);
    }, [duration, firstTs, plotWidth, syncPosition]);

    const selectDateAt = useCallback((ts: number) => {
        const date = moment.utc(ts).format('YYYY-MM-DD');
        if (onSelectDate && date !== selectedDate) {
            scrollSelectedDate.current = date;
            onSelectDate(date);
        }
    }, [onSelectDate, selectedDate]);

    const scheduleSettle = useCallback((el: HTMLDivElement) => {
        cancelSettle();
        settleTimer.current = setTimeout(() => {
            settleTimer.current = null;
            const left = sharedScrollLeft.current ?? el.scrollLeft;
            const ratio = plotWidth > 0 ? Math.max(0, Math.min(1, left / plotWidth)) : 0;
            const at = firstTs + ratio * duration;
            const ts = snapToNearbyHour(allHourly, at);
            if (ts !== at) positionAt(ts);
            else syncPosition(left);
            settledTime.current = ts;
            followingNow.current = false;
            // Keep the snapped reading in the live store until the next deliberate
            // reposition. Clearing it before React commits centerTs could flash
            // the previous settled numbers for a frame.
            liveCursor.set(ts);
            setCenterTs(ts);
            selectDateAt(ts);
        }, SCROLL_SETTLE_MS);
    }, [allHourly, cancelSettle, duration, firstTs, plotWidth, positionAt, selectDateAt, syncPosition, liveCursor]);

    const { isMoving: isDraggingOrCoasting, stop: stopDrag, handlers: dragHandlers } =
        useTimelineDrag(hasHourly, cancelSettle, scheduleSettle, syncFromDrag);

    // Keep horizontal/trackpad scrolling native; use Shift+wheel to move the timeline.
    // Ordinary vertical wheel scrolling must be able to reach the stacked charts.
    useEffect(() => {
        const regions = getRegions();
        const onWheel = (event: WheelEvent) => {
            const el = event.currentTarget as HTMLDivElement;
            stopDrag(true);
            if (!event.shiftKey || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
            event.preventDefault();
            el.scrollLeft -= event.deltaY;
            syncFromDrag(el);
            scheduleSettle(el);
        };
        regions.forEach((el) => el.addEventListener('wheel', onWheel, { passive: false }));
        return () => regions.forEach((el) => el.removeEventListener('wheel', onWheel));
    }, [hasVisibleCharts, collapsedGroups, getRegions, stopDrag, syncFromDrag, scheduleSettle]);

    const dayTarget = allHourly.find((point) => point.timestamp.startsWith(`${selectedDate}T12`))?.ts
        ?? allHourly.find((point) => point.timestamp.startsWith(selectedDate))?.ts;
    const isNowAvailable = nowPoint !== null;
    const openingTarget = isTodaySelected && isNowAvailable ? nowMs : dayTarget;
    // Use the current opening target without re-centering on each minute tick.
    const openingTargetRef = useRef(openingTarget);
    useLayoutEffect(() => { openingTargetRef.current = openingTarget; }, [openingTarget]);

    useLayoutEffect(() => {
        const el = getRegions()[0];
        if (!el) {
            wasWithoutRegions.current = true;
            return;
        }
        if (!viewportWidth) return;
        const reopened = wasWithoutRegions.current;
        wasWithoutRegions.current = false;
        const changedDay = lastLayoutDate.current !== selectedDate;
        lastLayoutDate.current = selectedDate;
        const changedZone = lastLayoutZone.current !== zoneKey;
        lastLayoutZone.current = zoneKey;
        const selectedByScroll = scrollSelectedDate.current === selectedDate;
        scrollSelectedDate.current = null;
        const previous = settledTime.current;
        const keepCenter = previous !== null && previous >= firstTs && previous <= lastTs &&
            (!changedDay || selectedByScroll) && !(changedZone && followingNow.current);
        if (changedDay && selectedByScroll && keepCenter) return;
        if (!changedDay && isDraggingOrCoasting()) return;
        // Reopening the last hidden group must not interrupt a pending scroll settle.
        if (reopened && !changedDay && !changedZone && settleTimer.current !== null) return;

        stopDrag();
        cancelSettle();
        const target = keepCenter ? previous : openingTargetRef.current;
        if (target === undefined) return;
        settledTime.current = target;
        positionAt(target);
        liveCursor.set(null);
        if (!keepCenter) {
            followingNow.current = isTodaySelected && isNowAvailable;
            setCenterTs(followingNow.current ? null : target);
        }
    }, [cancelSettle, dayTarget, firstTs, hasVisibleCharts, isTodaySelected, lastTs, positionAt, selectedDate, viewportWidth, isNowAvailable, isDraggingOrCoasting, stopDrag, zoneKey, getRegions, liveCursor]);

    useLayoutEffect(() => {
        // Mounting a collapsed group must place its graphs under the shared cursor
        // before paint, including when the other graphs are still scrolling.
        if (sharedScrollLeft.current !== null) syncPosition(sharedScrollLeft.current);
    }, [collapsedGroups, syncPosition]);

    useLayoutEffect(() => {
        getRegions().forEach(updateMarkers);
    }, [hasHourly, collapsedGroups, updateMarkers, viewportWidth, selectedDate, getRegions]);

    const toggleGroup = (title: string) => {
        stopDrag(true);
        setCollapsedGroups(previous => {
            const next = new Set(previous);
            if (next.has(title)) next.delete(title);
            else next.add(title);
            return next;
        });
    };

    const jumpToNow = () => {
        if (!nowPoint) return;
        stopDrag();
        cancelSettle();
        settledTime.current = nowMs;
        followingNow.current = true;
        setCenterTs(null);
        positionAt(nowMs);
        liveCursor.set(null);
        selectDateAt(nowMs);
    };

    const handleScroll = (event: React.UIEvent<HTMLDivElement>) => {
        const el = event.currentTarget;
        const expected = expectedScrollLeft.current.get(el);
        expectedScrollLeft.current.delete(el);
        if (expected !== undefined && Math.abs(el.scrollLeft - expected) < 1) return;
        syncPosition(el.scrollLeft, el);
        publishLiveReading(el.scrollLeft);
        if (!isDraggingOrCoasting()) scheduleSettle(el);
    };

    const centerPoint = centerTs !== null
        ? interpolateAt(allHourly, centerTs, MEASURE_FIELDS)
        : null;
    const currentPoint = centerPoint ?? (isTodaySelected ? nowPoint : null);
    const headlineTemperature = currentPoint ? readingOf(currentPoint, 'temperature') : temperature_2m_max;
    const headlineWind = currentPoint ? readingOf(currentPoint, 'wind') : windspeed_10m_max;
    const headlineRainChance = currentPoint ? readingOf(currentPoint, 'rainChance') : precipitation_probability_max;

    return (
        <Box className={`${styles.weatherCard} ${theme.palette.mode === 'dark' ? styles.dark : ''} ${mobile ? styles.mobile : ''}`}>
            <Box className={styles.closeRow}>
                <Button size="small" onClick={onClose} aria-label="Close weather details">
                    Close
                </Button>
            </Box>
            {dayPicker && <Box className={styles.dayPicker}>{dayPicker}</Box>}
            <Box className={styles.stickyDate}>
                <LiveDateTime cursor={liveCursor} selectedDate={selectedDate} mobile={mobile}
                    hasHourly={hasHourly} settledTs={currentPoint && moment.utc(currentPoint.ts).format('YYYY-MM-DD') === selectedDate
                        ? currentPoint.ts : openingTarget ?? null} />
                {hasHourly && (
                    <JumpToNowButton cursor={liveCursor} nowMs={nowMs} settledTs={currentPoint?.ts ?? null}
                        nowAvailable={isNowAvailable} onJump={jumpToNow} />
                )}
            </Box>
            <Box className={styles.summary}>
                <Box className={styles.conditions}>
                    <i className={`wi ${iconClass}`} aria-hidden="true"></i>
                    <Typography className={styles.summaryLabel}>{isTodaySelected ? 'TODAY’S CONDITIONS' : 'DAILY CONDITIONS'}</Typography>
                </Box>
                <Box className={styles.temperature}>
                    <LiveHeadline cursor={liveCursor} data={allHourly}
                        value={headlineTemperature}
                        label={currentPoint ? (centerPoint ? moment.utc(currentPoint.ts).format('ddd h:mm A') : 'NOW') : 'DAILY HIGH'} />
                    <Typography className={styles.temperatureRange}>
                        H {degrees(temperature_2m_max)} <span>/</span> L {degrees(temperature_2m_min)}
                    </Typography>
                </Box>
            </Box>
            {hasHourly && (
                <Box className={styles.hourlySection}>
                    <Typography className={styles.chartTitle}>Hourly Weather</Typography>
                    <Typography className={styles.timelineHint}>
                        Drag or scroll sideways on any graph to move them all. Shift + wheel also moves through time.
                    </Typography>
                </Box>
            )}
            <div ref={timelinesRef}>
                {GROUPS.map((group, index) => {
                    const measures = group.keys.map(key => MEASURE_BY_KEY.get(key)!);
                    const collapsed = collapsedGroups.has(group.title);
                    const panelId = `${groupId}-weather-group-${index}`;
                    const previewId = `${panelId}-preview`;
                    return (
                        <section key={group.title} className={styles.metricGroup} aria-label={group.title}>
                            <Typography component="h2" className={styles.groupTitle}>
                                <button type="button" className={styles.groupToggle} aria-expanded={!collapsed}
                                    aria-controls={panelId} aria-describedby={collapsed ? previewId : undefined}
                                    onClick={() => toggleGroup(group.title)}>
                                    <svg className={styles.groupToggleArrow} aria-hidden="true" focusable="false"
                                        width={28} height={28} viewBox="0 0 24 24">
                                        <path fill="currentColor" d={collapsed ? 'M8 5 L19 12 L8 19 Z' : 'M5 8 L19 8 L12 19 Z'} />
                                    </svg>
                                    <span>{group.title}</span>
                                </button>
                            </Typography>
                            {collapsed && (
                                <p id={previewId} className={styles.collapsedMeasureNames}>
                                    {[...measures.map(measure => measure.label), ...(group.daylight ? ['Sunrise', 'Sunset'] : [])].join(' · ')}
                                </p>
                            )}
                            <div id={panelId} hidden={collapsed}>
                                {!collapsed && <>
                                    <Box className={styles.metrics}>
                                        {measures.map(measure => {
                                            const value = currentPoint ? readingOf(currentPoint, measure.field)
                                                : measure.key === 'wind' ? headlineWind : measure.key === 'rain' ? headlineRainChance
                                                : measure.key === 'temp' ? headlineTemperature : null;
                                            return <LiveMetric key={measure.key} cursor={liveCursor} data={allHourly}
                                                measure={measure} value={value} mode={colorMode} />;
                                        })}
                                        {group.daylight && <>
                                            <Box className={styles.metric}>
                                                <Typography className={styles.metricLabel}>SUNRISE</Typography>
                                                <Typography className={styles.metricValue}>{clockTime(sunrise)}</Typography>
                                            </Box>
                                            <Box className={styles.metric}>
                                                <Typography className={styles.metricLabel}>SUNSET</Typography>
                                                <Typography className={styles.metricValue}>{clockTime(sunset)}</Typography>
                                            </Box>
                                        </>}
                                    </Box>
                                    {hasHourly && measures.map(measure => (
                                        <WeatherMetricChart key={measure.key} measure={measure} data={allHourly}
                                            chartHeight={chartHeight} chartWidth={viewportWidth > 0 ? chartWidth : Math.max(plotWidth, HOUR_WIDTH)}
                                            inset={duration > 0 ? inset : 0} domain={domain}
                                            nowMs={nowMs} nowPoint={nowPoint} currentPoint={currentPoint} liveCursor={liveCursor}
                                            yDomain={valueDomains.get(measure.key)!}
                                            onScroll={handleScroll} onPress={stopDrag} dragHandlers={dragHandlers} />
                                    ))}
                                </>}
                            </div>
                        </section>
                    );
                })}
            </div>
        </Box>
    );
};

// Subscribe only to whether the cursor is on Now, not every scroll position.
const JumpToNowButton: React.FC<{
    cursor: LiveCursor;
    nowMs: number;
    settledTs: number | null;
    nowAvailable: boolean;
    onJump: () => void;
}> = ({ cursor, nowMs, settledTs, nowAvailable, onJump }) => {
    const atNow = useSyncExternalStore(cursor.subscribe, () => {
        const ts = cursor.getSnapshot() ?? settledTs;
        // A rounded browser scroll position can differ by half a CSS pixel.
        return nowAvailable && ts !== null && Math.abs(ts - nowMs) <= HOUR_MS / HOUR_WIDTH / 2 + 1;
    });
    return (
        <Button size="small" className={styles.nowButton} onClick={onJump}
            disabled={atNow || !nowAvailable} aria-hidden={atNow || undefined}
            style={{ visibility: atNow ? 'hidden' : 'visible' }}>
            <span className={styles.nowDot} aria-hidden="true" />
            Jump to Now
        </Button>
    );
};

// Subscribe to the displayed minute rather than each pixel of scrolling.
// Keep both date and time on the same location wall-clock axis as the graphs.
const LiveDateTime: React.FC<{
    cursor: LiveCursor; selectedDate: string; hasHourly: boolean;
    settledTs: number | null; mobile: boolean;
}> = ({ cursor, selectedDate, hasHourly, settledTs, mobile }) => {
    const minute = useSyncExternalStore(cursor.subscribe, () => {
        const ts = cursor.getSnapshot() ?? settledTs;
        return !hasHourly || ts === null ? null : Math.floor(ts / MINUTE_MS);
    });
    const date = minute === null ? moment.utc(selectedDate) : moment.utc(minute * MINUTE_MS);
    return (
        <Typography component="h2" className={styles.date}>
            <time dateTime={date.format('YYYY-MM-DD')}>{date.format(mobile ? 'ddd, MMM D' : 'dddd, LL')}</time>
            {minute !== null && (
                <>{' '}<time className={styles.selectedTime} dateTime={date.format('HH:mm')}>{date.format('h:mm A')}</time></>
            )}
        </Typography>
    );
};

interface LiveReadingProps {
    cursor: LiveCursor;
    data: HourlyPoint[];
    value: number | null;
}

const useLiveReading = ({ cursor, data, value }: LiveReadingProps, field: string) => {
    const ts = useSyncExternalStore(cursor.subscribe, cursor.getSnapshot);
    const hours = ts === null ? null : surroundingHours(data, ts);
    // An actual unavailable hourly reading must not fall back to a previous value.
    return { ts, value: ts === null ? value : hours ? interpolateReading(hours, field) : null };
};

const LiveHeadline: React.FC<LiveReadingProps & { label: string }> = (props) => {
    const { ts, value } = useLiveReading(props, 'temperature');
    return (
        <Box>
            <Typography className={styles.metricLabel}>{ts === null ? props.label : moment.utc(ts).format('ddd h:mm A')}</Typography>
            <Typography className={styles.temperatureValue}>{degrees(value)}</Typography>
        </Box>
    );
};

const LiveMetric: React.FC<LiveReadingProps & { measure: Measure; mode: 'light' | 'dark' }> = (props) => {
    const { measure, mode } = props;
    const { value } = useLiveReading(props, measure.field);
    const color = measure.key === 'aqi' && value !== null ? aqiColor(value, mode) : measure.color;
    return (
        <Box className={styles.metric}>
            <Typography className={styles.metricLabel}>
                <span className={styles.swatch} style={{ background: color }} aria-hidden="true" />
                {measure.label.toUpperCase()}
            </Typography>
            <Typography className={styles.metricValue}>
                {value === null ? <Unavailable /> : <>{Number(value.toFixed(measure.decimals))}<small>{measure.unit}</small></>}
            </Typography>
        </Box>
    );
};

const LiveAqiSwatch: React.FC<LiveReadingProps & { mode: 'light' | 'dark'; fallback: string }> = (props) => {
    const { value } = useLiveReading(props, 'us_aqi');
    return <span className={styles.swatch} style={{ background: value === null ? props.fallback : aqiColor(value, props.mode) }} aria-hidden="true" />;
};

interface MetricChartProps {
    measure: Measure;
    data: HourlyPoint[];
    chartHeight: number;
    chartWidth: number;
    inset: number;
    domain: number[];
    nowMs: number;
    nowPoint: HourlyPoint | null;
    currentPoint: HourlyPoint | null;
    liveCursor: LiveCursor;
    yDomain: ValueDomain;
    onScroll: (event: React.UIEvent<HTMLDivElement>) => void;
    onPress: (shouldSettle?: boolean) => void;
    dragHandlers: ReturnType<typeof useTimelineDrag>['handlers'];
}

const WeatherMetricChart: React.FC<MetricChartProps> = ({
    measure, data, chartHeight, chartWidth, inset, domain, nowMs, nowPoint, currentPoint, liveCursor,
    yDomain, onScroll, onPress, dragHandlers,
}) => {
    const theme = useTheme();
    const [markerOverlay, setMarkerOverlay] = useState<SVGSVGElement | null>(null);
    const nowValue = nowPoint ? readingOf(nowPoint, measure.field) : null;
    const currentValue = currentPoint ? readingOf(currentPoint, measure.field) : null;
    const liveAqi = measure.key === 'aqi';
    const gradientId = `aqi-severity-${useId()}`;
    const mode = theme.palette.mode;
    const nowColor = liveAqi && nowValue !== null ? aqiColor(nowValue, mode) : measure.color;
    const hasReadings = data.some(point => readingOf(point, measure.field) !== null);

    return (
        <div className={styles.metricChart}>
            <Typography component="h3" className={styles.metricChartTitle}>
                {liveAqi
                    ? <LiveAqiSwatch cursor={liveCursor} data={data} value={currentValue} mode={mode} fallback={measure.color} />
                    : <span className={styles.swatch} style={{ background: measure.color }} aria-hidden="true" />}
                {measure.label}{measure.unit && <small> ({measure.unit.trim()})</small>}
                {!hasReadings && <small className={styles.noReadings}> · No hourly readings</small>}
            </Typography>
            {liveAqi && (
                <ul aria-label="US AQI color scale" className={styles.aqiLegend}>
                    {AQI_BANDS.map(band => (
                        <li key={band.range}>
                            <span className={styles.swatch} style={{ background: band[mode] }} aria-hidden="true" />
                            {band.range} {band.label}
                        </li>
                    ))}
                </ul>
            )}
            <Box className={styles.timelineStage}>
                <Box data-weather-timeline={measure.key}
                    role="region" aria-label={`Hourly ${measure.label.toLowerCase()}, scroll to change day`}
                    tabIndex={0} onScroll={onScroll}
                    onPointerDown={(event) => {
                        // Scrollbar interaction also interrupts a fling in another chart.
                        if (event.target === event.currentTarget) onPress(true);
                    }}
                    onKeyDown={() => onPress(true)}
                    sx={{ flex: 1, minWidth: 0, overflowX: 'auto', overflowY: 'hidden', height: chartHeight + SCROLLBAR_ALLOWANCE }}>
                    <div className={styles.timelineDragSurface} {...dragHandlers}>
                        <LineChart width={chartWidth} height={chartHeight} data={data}
                            margin={{ top: CHART_MARGIN_Y, bottom: CHART_MARGIN_Y, left: inset, right: inset }}>
                            {liveAqi && (
                                <defs>
                                    <linearGradient id={gradientId} gradientUnits="userSpaceOnUse"
                                        x1={0} x2={0} y1={chartHeight - CHART_MARGIN_Y - TIME_AXIS_HEIGHT} y2={CHART_MARGIN_Y}>
                                        {aqiGradientStops(yDomain[1], mode).map(({ offset, color }, index) => (
                                            <stop key={index} offset={offset} stopColor={color} />
                                        ))}
                                    </linearGradient>
                                </defs>
                            )}
                            <CartesianGrid strokeDasharray="3 3" stroke={theme.palette.divider} />
                            <XAxis dataKey="ts" type="number" scale="time" domain={domain} allowDataOverflow height={TIME_AXIS_HEIGHT}
                                ticks={data.filter((_, index) => index % 2 === 0).map(point => point.ts)}
                                tickFormatter={value => moment.utc(value).format('h A')}
                                tick={{ fill: theme.palette.text.secondary, fontSize: 11 }} />
                            <YAxis yAxisId={measure.key} domain={yDomain} allowDataOverflow hide />
                            {data.filter(point => point.timestamp.slice(11, 13) === '00').map(point => (
                                <ReferenceLine yAxisId={measure.key} key={point.timestamp} x={point.ts} stroke={theme.palette.divider}
                                    label={{ value: moment.utc(point.timestamp).format('ddd M/D'), position: 'insideTopLeft', fontSize: 11, fill: theme.palette.text.secondary }} />
                            ))}
                            {nowPoint && (
                                <ReferenceLine className={styles.onChartNow} yAxisId={measure.key} x={nowMs}
                                    stroke="#d32f2f" strokeWidth={2} strokeDasharray="4 3"
                                    label={{ value: 'Now', position: 'insideTopRight', fontSize: 11, fontWeight: 700, fill: '#d32f2f' }} />
                            )}
                            <Line yAxisId={measure.key} type="linear" dataKey={measure.field} stroke={liveAqi ? `url(#${gradientId})` : measure.color}
                                strokeWidth={measure.width ?? 2} dot={false} isAnimationActive={false} />
                            {nowValue !== null && (
                                <ReferenceDot yAxisId={measure.key} x={nowMs} y={nowValue}
                                    shape={({ cx, cy }: { cx?: number; cy?: number }) => (
                                        <>
                                            <circle className={styles.onChartNow} cx={cx} cy={cy}
                                                r={5} fill={nowColor} stroke="#fff" strokeWidth={2} />
                                            {markerOverlay && createPortal(
                                                <circle className={styles.pinnedNowDot} cx={3} cy={cy}
                                                    r={5} fill={nowColor} stroke="#fff" strokeWidth={2} />,
                                                markerOverlay
                                            )}
                                        </>
                                    )}
                                />
                            )}
                        </LineChart>
                    </div>
                </Box>
                <Box aria-hidden="true" className={styles.timelineCursor}
                    sx={{ borderColor: theme.palette.primary.main, height: chartHeight - 40 }} />
                {nowPoint && (
                    <Box aria-hidden="true" className={styles.pinnedNow} sx={{ height: chartHeight - 40 }}>
                        <span>Now</span>
                    </Box>
                )}
                <svg ref={setMarkerOverlay} aria-hidden="true" className={styles.markerOverlay} height={chartHeight}>
                    <circle data-weather-cursor={measure.key} data-aqi-cursor={liveAqi ? "" : undefined}
                        cx="50%" cy={0} visibility="hidden" r={5} fill={measure.color} stroke="#fff" strokeWidth={2} />
                </svg>
            </Box>
        </div>
    );
};

export default WeatherCard;
