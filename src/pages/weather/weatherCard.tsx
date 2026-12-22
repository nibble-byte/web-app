import React, { useEffect, useState, useLayoutEffect, useRef, useMemo, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { Box, Button, Checkbox, FormControlLabel, Menu, MenuItem, Typography } from '@mui/material';
import moment from 'moment';
import { locationWallTime, type WeatherTimeZone } from './weatherTime';
import styles from './weatherCard.module.css';
import { useTimelineDrag } from './useTimelineDrag';
import { weatherCodeIcons } from './weatherCodeMapping';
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
export const SCROLL_SETTLE_MS = 180;
const SNAP_WINDOW_MS = 10 * 60_000;
const MARKER_EDGE_INSET = 2;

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
    defaultOn?: boolean;
    width?: number;
};

const atLeast = (floor: number, step: number) => (max: number) => Math.max(floor, Math.ceil(max / step) * step);

const MEASURES: Measure[] = [
    { key: 'temp', field: 'temperature', label: 'Temperature', unit: '°F', color: '#187a72', decimals: 1, domain: [0, 120], defaultOn: true, width: 3 },
    { key: 'rain', field: 'rainChance', label: 'Rain chance', unit: '%', color: '#1976d2', decimals: 0, domain: [0, 100], defaultOn: true },
    { key: 'precip', field: 'precipitation', label: 'Precipitation', unit: ' in', color: '#8e44ad', decimals: 2, domain: [0, atLeast(0.5, 0.1)], defaultOn: true },
    { key: 'wind', field: 'wind', label: 'Wind', unit: ' km/h', color: '#ef8a17', decimals: 0, domain: [0, atLeast(20, 10)], defaultOn: true },
    { key: 'humidity', field: 'relativehumidity_2m', label: 'Humidity', unit: '%', color: '#00acc1', decimals: 0, domain: [0, 100] },
    { key: 'dewpoint', field: 'dewpoint_2m', label: 'Dew point', unit: '°F', color: '#5c6bc0', decimals: 1, domain: [-20, 120] },
    { key: 'snow', field: 'snowfall', label: 'Snowfall', unit: ' in', color: '#90a4ae', decimals: 2, domain: [0, atLeast(0.5, 0.1)] },
    { key: 'windDir', field: 'winddirection_10m', label: 'Wind direction', unit: '°', color: '#c0792b', decimals: 0, domain: [0, 360] },
    { key: 'gusts', field: 'windgusts_10m', label: 'Wind gusts', unit: ' km/h', color: '#d84315', decimals: 0, domain: [0, atLeast(30, 10)] },
    { key: 'cloud', field: 'cloudcover', label: 'Cloud cover', unit: '%', color: '#78909c', decimals: 0, domain: [0, 100] },
    { key: 'pressure', field: 'surface_pressure', label: 'Pressure', unit: ' hPa', color: '#6d4c41', decimals: 0, domain: ['auto', 'auto'] },
    { key: 'radiation', field: 'shortwave_radiation', label: 'Solar radiation', unit: ' W/m²', color: '#f9a825', decimals: 0, domain: [0, atLeast(100, 100)] },
    { key: 'visibility', field: 'visibility', label: 'Visibility', unit: ' mi', color: '#43a047', decimals: 1, domain: [0, atLeast(5, 5)], scale: 1 / 1609.344 },
    { key: 'aqi', field: 'us_aqi', label: 'Air quality (US AQI)', unit: '', color: '#e91e63', decimals: 0, domain: [0, atLeast(100, 50)] },
];
const DEFAULT_VISIBLE = Object.fromEntries(MEASURES.map((measure) => [measure.key, !!measure.defaultOn])) as Record<MeasureKey, boolean>;
const CHART_HEIGHT = 260;
const COMPACT_CHART_HEIGHT = 150;
// Room for the horizontal scrollbar so the vertical axis never overflows.
const SCROLLBAR_ALLOWANCE = 16;

type HourlyPoint = {
    timestamp: string;
    ts: number;
    time: string;
    [field: string]: number | string | null | undefined;
};

const readingOf = (point: HourlyPoint, field: string): number | null => {
    const value = point[field];
    return typeof value === 'number' ? value : null;
};

// Linear interpolation of every measure at `at` (ms); a measure is null when either neighbouring hour has no reading.
export const interpolateAt = (points: HourlyPoint[], at: number): HourlyPoint | null => {
    if (points.length === 0 || at < points[0].ts || at > points[points.length - 1].ts) return null;
    let after = points.findIndex((point) => point.ts >= at);
    if (after < 0) after = points.length - 1;
    const b = points[after];
    const a = points[Math.max(0, after - (b.ts === at ? 0 : 1))];
    const ratio = b.ts === a.ts ? 0 : (at - a.ts) / (b.ts - a.ts);
    const result: HourlyPoint = { timestamp: '', ts: at, time: moment.utc(at).format('h:mm A') };
    for (const { field } of MEASURES) {
        const x = readingOf(a, field);
        const y = readingOf(b, field);
        result[field] = x === null || y === null ? null : x + (y - x) * ratio;
    }
    return result;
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
    const scrollRef = useRef<HTMLDivElement>(null);
    const stageRef = useRef<HTMLDivElement>(null);
    const [markerOverlay, setMarkerOverlay] = useState<SVGSVGElement | null>(null);
    const settleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const expectedScrollLeft = useRef<number | null>(null);
    const settledTime = useRef<number | null>(null);
    const lastLayoutDate = useRef<string | null>(null);
    const lastLayoutZone = useRef<string | number | null>(null);
    const followingNow = useRef(false);
    // Date last chosen by scrolling the chart; the chart must not re-center on it.
    const scrollSelectedDate = useRef<string | null>(null);
    const theme = useTheme();
    const mobile = useMediaQuery('(max-width:680px)');
    const dayName = moment.utc(time).format('dddd');
    const fullDate = moment.utc(time).format('LL');
    const iconClass = (weathercode !== null && weatherCodeIcons[weathercode]) || 'wi-na';
    const selectedDate = moment.utc(time).format('YYYY-MM-DD');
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
    const nowPoint = interpolateAt(allHourly, nowMs);
    const nowX = inset + (duration > 0 ? (nowMs - firstTs) / duration * plotWidth : 0);
    const [centerTs, setCenterTs] = useState<number | null>(null);
    const [statMenuAnchor, setStatMenuAnchor] = useState<HTMLElement | null>(null);
    const [visibleMeasures, setVisibleMeasures] = useState<Record<MeasureKey, boolean>>(DEFAULT_VISIBLE);
    const [lineMenuAnchor, setLineMenuAnchor] = useState<HTMLElement | null>(null);
    const toggleMeasure = (key: MeasureKey) => setVisibleMeasures((current) => ({ ...current, [key]: !current[key] }));
    const shownMeasures = MEASURES.filter((measure) => visibleMeasures[measure.key]);

    // Each line gets its own hidden y scale so very different units stay readable together.
    const yAxes = MEASURES.map((measure) => (
        <YAxis key={measure.key} yAxisId={measure.key} domain={measure.domain as [number, number]} hide />
    ));
    const chartLines = () =>
        shownMeasures.map((measure) => (
            <Line key={measure.key} yAxisId={measure.key} type="monotone" dataKey={measure.field} stroke={measure.color} strokeWidth={measure.width ?? 2} dot={false} isAnimationActive={false} />
        ));

    useLayoutEffect(() => {
        const el = scrollRef.current;
        if (!el) return;
        const measure = () => setViewportWidth(el.clientWidth);
        measure();
        if (typeof ResizeObserver === 'undefined') return;
        const observer = new ResizeObserver(measure);
        observer.observe(el);
        return () => observer.disconnect();
    }, [hasHourly]);

    const cancelSettle = useCallback(() => {
        if (settleTimer.current !== null) clearTimeout(settleTimer.current);
        settleTimer.current = null;
    }, []);
    useEffect(() => cancelSettle, [cancelSettle, hasHourly]);

    // The real marker scrolls with the plot. Only toggle a fixed left marker when it leaves
    // the viewport; never move a clamped SVG line or update React state on a scroll event.
    const updateNowMarker = useCallback((el: HTMLDivElement) => {
        const stage = stageRef.current;
        if (!stage) return;
        const markerInRange = nowMs >= firstTs && nowMs <= lastTs;
        const viewportX = nowX - el.scrollLeft;
        const next = String(markerInRange &&
            (viewportX < MARKER_EDGE_INSET || viewportX > el.clientWidth - MARKER_EDGE_INSET));
        if (stage.dataset.nowPinned !== next) stage.dataset.nowPinned = next;
    }, [firstTs, lastTs, nowMs, nowX]);

    const positionAt = useCallback((el: HTMLDivElement, ts: number) => {
        const left = duration > 0 ? Math.max(0, Math.min(plotWidth, (ts - firstTs) / duration * plotWidth)) : 0;
        if (Math.abs(el.scrollLeft - left) > 0.5) {
            el.scrollLeft = left;
            expectedScrollLeft.current = el.scrollLeft;
        }
    }, [duration, firstTs, plotWidth]);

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
            const ratio = plotWidth > 0 ? Math.max(0, Math.min(1, el.scrollLeft / plotWidth)) : 0;
            const at = firstTs + ratio * duration;
            const ts = snapToNearbyHour(allHourly, at);
            if (ts !== at) positionAt(el, ts);
            settledTime.current = ts;
            followingNow.current = false;
            setCenterTs(ts);
            selectDateAt(ts);
        }, SCROLL_SETTLE_MS);
    }, [allHourly, cancelSettle, duration, firstTs, plotWidth, positionAt, selectDateAt]);

    const { isMoving: isDraggingOrCoasting, stop: stopDrag, handlers: dragHandlers } =
        useTimelineDrag(scrollRef, hasHourly, cancelSettle, scheduleSettle);

    // Vertical wheel over the hourly chart scrolls it through time: up is forward, down is back.
    // Horizontal wheel/trackpad gestures keep their normal behaviour.
    useEffect(() => {
        const el = scrollRef.current;
        if (!el) return;
        const onWheel = (event: WheelEvent) => {
            stopDrag(true);
            if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
            event.preventDefault();
            el.scrollLeft -= event.deltaY;
        };
        el.addEventListener('wheel', onWheel, { passive: false });
        return () => el.removeEventListener('wheel', onWheel);
    }, [hasHourly, stopDrag]);

    const dayTarget = allHourly.find((point) => point.timestamp.startsWith(`${selectedDate}T12`))?.ts
        ?? allHourly.find((point) => point.timestamp.startsWith(selectedDate))?.ts;
    const isNowAvailable = nowPoint !== null;
    const openingTarget = isTodaySelected && isNowAvailable ? nowMs : dayTarget;
    // Use the current opening target without re-centering on each minute tick.
    const openingTargetRef = useRef(openingTarget);
    useLayoutEffect(() => { openingTargetRef.current = openingTarget; }, [openingTarget]);

    useLayoutEffect(() => {
        const el = scrollRef.current;
        if (!el || !viewportWidth) return;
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

        stopDrag();
        cancelSettle();
        const target = keepCenter ? previous : openingTargetRef.current;
        if (target === undefined) return;
        settledTime.current = target;
        positionAt(el, target);
        if (!keepCenter) {
            followingNow.current = isTodaySelected && isNowAvailable;
            setCenterTs(followingNow.current ? null : target);
        }
    }, [cancelSettle, dayTarget, firstTs, hasHourly, isTodaySelected, lastTs, positionAt, selectedDate, viewportWidth, isNowAvailable, isDraggingOrCoasting, stopDrag, zoneKey]);

    useLayoutEffect(() => {
        if (scrollRef.current) updateNowMarker(scrollRef.current);
    }, [hasHourly, updateNowMarker, viewportWidth, selectedDate]);

    const jumpToNow = () => {
        if (!nowPoint) return;
        stopDrag();
        cancelSettle();
        settledTime.current = nowMs;
        followingNow.current = true;
        setCenterTs(null);
        if (scrollRef.current) {
            positionAt(scrollRef.current, nowMs);
            updateNowMarker(scrollRef.current);
        }
        selectDateAt(nowMs);
    };

    const handleScroll = (event: React.UIEvent<HTMLDivElement>) => {
        const el = event.currentTarget;
        updateNowMarker(el);
        const expected = expectedScrollLeft.current;
        expectedScrollLeft.current = null;
        if (expected !== null && Math.abs(el.scrollLeft - expected) < 1) return;
        if (!isDraggingOrCoasting()) scheduleSettle(el);
    };

    const centerPoint = centerTs !== null ? interpolateAt(allHourly, centerTs) : null;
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
            <Box className={styles.summary}>
                <Box className={styles.conditions}>
                    <i className={`wi ${iconClass}`} aria-hidden="true"></i>
                    <Box>
                        <Typography className={styles.date}>{dayName}, {fullDate}</Typography>
                        <Typography className={styles.summaryLabel}>{isTodaySelected ? 'TODAY’S CONDITIONS' : 'DAILY CONDITIONS'}</Typography>
                    </Box>
                </Box>
                <Box className={styles.temperature}>
                    <Box>
                        <Typography className={styles.metricLabel}>{currentPoint ? (centerPoint ? moment.utc(currentPoint.ts).format('ddd h:mm A') : 'NOW') : 'DAILY HIGH'}</Typography>
                        <Typography className={styles.temperatureValue}>
                            {degrees(headlineTemperature)}
                        </Typography>
                    </Box>
                    <Typography className={styles.temperatureRange}>
                        H {degrees(temperature_2m_max)} <span>/</span> L {degrees(temperature_2m_min)}
                    </Typography>
                </Box>
            </Box>
            <Box sx={{ display: 'flex', justifyContent: 'flex-end' }}>
                <Button size="small" aria-label="Choose summary stats" aria-haspopup="menu" aria-expanded={!!statMenuAnchor}
                    onClick={(event) => setStatMenuAnchor(event.currentTarget)}>Stats ▾</Button>
                <Menu anchorEl={statMenuAnchor} open={!!statMenuAnchor} onClose={() => setStatMenuAnchor(null)}>
                    {MEASURES.map((measure) => (
                        <MenuItem key={measure.key} aria-label={measure.label} onClick={() => toggleMeasure(measure.key)}>
                            <Checkbox checked={visibleMeasures[measure.key]} tabIndex={-1} disableRipple inputProps={{ 'aria-label': measure.label }} />
                            {measure.label}
                        </MenuItem>
                    ))}
                </Menu>
            </Box>
            <Box className={styles.metrics}>
                {shownMeasures.map((measure) => {
                    const value = currentPoint ? readingOf(currentPoint, measure.field)
                        : measure.key === 'wind' ? headlineWind : measure.key === 'rain' ? headlineRainChance
                        : measure.key === 'temp' ? headlineTemperature : null;
                    return (
                        <Box key={measure.key} className={styles.metric}>
                            <Typography className={styles.metricLabel}>{measure.label.toUpperCase()}</Typography>
                            <Typography className={styles.metricValue}>
                                {value === null ? <Unavailable /> : <>{Number(value.toFixed(measure.decimals))}<small>{measure.unit}</small></>}
                            </Typography>
                        </Box>
                    );
                })}
                <Box className={styles.metric}>
                    <Typography className={styles.metricLabel}>SUNRISE</Typography>
                    <Typography className={styles.metricValue}>{clockTime(sunrise)}</Typography>
                </Box>
                <Box className={styles.metric}>
                    <Typography className={styles.metricLabel}>SUNSET</Typography>
                    <Typography className={styles.metricValue}>{clockTime(sunset)}</Typography>
                </Box>
            </Box>
            {hasHourly && (
                <Box className={styles.hourlySection}>
                    <Box className={styles.chartHeader}>
                        <Typography className={styles.chartTitle}>Hourly Weather</Typography>
                        <Button size="small" className={styles.nowButton} onClick={jumpToNow} disabled={!nowPoint} aria-label="Jump to today and now">
                            <span className={styles.nowDot} aria-hidden="true" />
                            Today &amp; Now
                        </Button>
                        <Button size="small" className={styles.axesButton} onClick={(event) => setLineMenuAnchor(event.currentTarget)} aria-haspopup="menu" aria-expanded={!!lineMenuAnchor} aria-label="Choose lines">
                            Lines ▾
                        </Button>
                        <Menu anchorEl={lineMenuAnchor} open={!!lineMenuAnchor} onClose={() => setLineMenuAnchor(null)}>
                            {MEASURES.map((measure) => (
                                <MenuItem key={measure.key} dense onClick={() => toggleMeasure(measure.key)}>
                                    <FormControlLabel
                                        control={<Checkbox size="small" sx={{ color: measure.color, '&.Mui-checked': { color: measure.color } }} checked={visibleMeasures[measure.key]} tabIndex={-1} disableRipple />}
                                        label={<><span className={styles.swatch} style={{ background: measure.color }} aria-hidden="true" />{measure.label}</>}
                                        onClick={(event) => event.preventDefault()}
                                    />
                                </MenuItem>
                            ))}
                        </Menu>
                    </Box>
                    <Box ref={stageRef} className={styles.timelineStage}>
                        <Box
                            ref={scrollRef}
                            role="region"
                            aria-label="Hourly temperature, scroll to change day"
                            tabIndex={0}
                            onScroll={handleScroll}
                            sx={{ flex: 1, minWidth: 0, overflowX: 'auto', overflowY: 'hidden', height: chartHeight + SCROLLBAR_ALLOWANCE }}
                        >
                            <div className={styles.timelineDragSurface} {...dragHandlers}>
                                <LineChart width={viewportWidth > 0 ? chartWidth : Math.max(plotWidth, HOUR_WIDTH)} height={chartHeight} data={allHourly}
                                    margin={{ top: 5, bottom: 5, left: duration > 0 ? inset : 0, right: duration > 0 ? inset : 0 }}>
                                    <CartesianGrid strokeDasharray="3 3" stroke={theme.palette.divider} />
                                    <XAxis dataKey="ts" type="number" scale="time" domain={domain} allowDataOverflow height={30} ticks={allHourly.filter((_, index) => index % 2 === 0).map((point) => point.ts)} tickFormatter={(value) => moment.utc(value).format('h A')} tick={{ fill: theme.palette.text.secondary, fontSize: 11 }} />
                                    {yAxes}
                                    {allHourly.filter((point) => point.timestamp.slice(11, 13) === '00').map((point) => (
                                        <ReferenceLine yAxisId="temp" key={point.timestamp} x={point.ts} stroke={theme.palette.divider} label={{ value: moment.utc(point.timestamp).format('ddd M/D'), position: 'insideTopLeft', fontSize: 11, fill: theme.palette.text.secondary }} />
                                    ))}
                                    {nowPoint && (
                                        <ReferenceLine className={styles.onChartNow} yAxisId="temp" x={nowMs} stroke="#d32f2f" strokeWidth={2} strokeDasharray="4 3" label={{ value: 'Now', position: 'insideTopRight', fontSize: 11, fontWeight: 700, fill: '#d32f2f' }} />
                                    )}
                                    {chartLines()}
                                    {nowPoint && shownMeasures.map((measure) => {
                                        const value = readingOf(nowPoint, measure.field);
                                        return value !== null && (
                                            <ReferenceDot key={`now-${measure.key}`} yAxisId={measure.key} x={nowMs} y={value}
                                                shape={({ cx, cy }: { cx?: number; cy?: number }) => (
                                                    <>
                                                        <circle className={styles.onChartNow} cx={cx} cy={cy}
                                                            r={5} fill={measure.color} stroke="#fff" strokeWidth={2} />
                                                        {markerOverlay && createPortal(
                                                            <circle className={styles.pinnedNowDot} cx={3} cy={cy}
                                                                r={5} fill={measure.color} stroke="#fff" strokeWidth={2} />,
                                                            markerOverlay
                                                        )}
                                                    </>
                                                )}
                                            />
                                        );
                                    })}
                                    {currentPoint && markerOverlay && shownMeasures.map((measure) => {
                                        const value = readingOf(currentPoint, measure.field);
                                        return value !== null && (
                                            <ReferenceDot key={`cursor-${measure.key}`} yAxisId={measure.key} x={currentPoint.ts} y={value}
                                                // Use the chart's real y scale, but anchor x to the fixed cursor.
                                                shape={({ cy }: { cy?: number }) => createPortal(
                                                    <circle cx="50%" cy={cy} r={5} fill={measure.color}
                                                        stroke="#fff" strokeWidth={2} />,
                                                    markerOverlay
                                                )}
                                            />
                                        );
                                    })}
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
                        <svg ref={setMarkerOverlay} aria-hidden="true" className={styles.markerOverlay}
                            height={chartHeight} />
                    </Box>
                </Box>
            )}
        </Box>
    );
};

export default WeatherCard;
