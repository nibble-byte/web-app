import { useCallback, useLayoutEffect, useRef } from 'react';
import type { PointerEvent } from 'react';

const DRAG_THRESHOLD = 6;
const RELEASE_WINDOW_MS = 90;
const SLOWDOWN_MS = 250;
const MAX_SPEED = 3;
const MIN_SPEED = 0.025;

interface Drag {
    id: number;
    surface: HTMLDivElement;
    startX: number;
    startY: number;
    x: number;
    time: number;
    speed: number;
    left: number;
    active: boolean;
}

const limit = (left: number, max: number) => Math.max(0, Math.min(max, left));
const maxScroll = (el: HTMLDivElement) => Math.max(0, el.scrollWidth - el.clientWidth);

export function useTimelineDrag(
    enabled: boolean,
    onStart: () => void,
    onSettle: (el: HTMLDivElement) => void,
    onScrollPosition: (el: HTMLDivElement) => void,
) {
    const drag = useRef<Drag | null>(null);
    const frame = useRef<number | null>(null);
    const activeScroller = useRef<HTMLDivElement | null>(null);
    const sync = useRef(onScrollPosition);
    useLayoutEffect(() => { sync.current = onScrollPosition; }, [onScrollPosition]);
    const settle = useRef(onSettle);
    useLayoutEffect(() => { settle.current = onSettle; }, [onSettle]);

    const isMoving = useCallback(() => !!drag.current?.active || frame.current !== null, []);

    const stop = useCallback((shouldSettle = false) => {
        const el = activeScroller.current;
        const moving = isMoving();
        const gesture = drag.current;
        drag.current = null;
        activeScroller.current = null;
        if (gesture) {
            delete gesture.surface.dataset.dragging;
            if (gesture.surface.hasPointerCapture?.(gesture.id)) {
                gesture.surface.releasePointerCapture(gesture.id);
            }
        }
        if (frame.current !== null) {
            cancelAnimationFrame(frame.current);
            frame.current = null;
        }
        if (shouldSettle && moving && el) settle.current(el);
    }, [isMoving]);

    useLayoutEffect(() => () => stop(), [enabled, stop]);

    function onPointerDown(event: PointerEvent<HTMLDivElement>) {
        const el = event.currentTarget.parentElement as HTMLDivElement | null;
        if (!el || maxScroll(el) <= 0 || !event.isPrimary || event.button !== 0 || drag.current) return;
        stop(true);
        activeScroller.current = el;
        drag.current = {
            id: event.pointerId, surface: event.currentTarget, left: el.scrollLeft,
            startX: event.clientX, startY: event.clientY, x: event.clientX,
            time: event.timeStamp, speed: 0, active: false,
        };
        event.currentTarget.setPointerCapture?.(event.pointerId);
    }

    function onPointerMove(event: PointerEvent<HTMLDivElement>) {
        const gesture = drag.current;
        const el = activeScroller.current;
        if (!el || !gesture || gesture.id !== event.pointerId) return;
        if (!gesture.active) {
            const x = Math.abs(event.clientX - gesture.startX);
            const y = Math.abs(event.clientY - gesture.startY);
            if (event.pointerType !== 'mouse' && y >= DRAG_THRESHOLD && y > x) {
                stop();
                return;
            }
            if (x < DRAG_THRESHOLD || (event.pointerType !== 'mouse' && x <= y)) return;
            gesture.active = true;
            gesture.surface.dataset.dragging = 'true';
            onStart();
        }

        const delta = gesture.x - event.clientX;
        const elapsed = event.timeStamp - gesture.time;
        if (elapsed > 0) {
            const speed = Math.max(-MAX_SPEED, Math.min(MAX_SPEED, delta / elapsed));
            gesture.speed = elapsed < RELEASE_WINDOW_MS && gesture.speed * speed > 0
                ? 0.35 * gesture.speed + 0.65 * speed : speed;
        }
        gesture.x = event.clientX;
        gesture.time = event.timeStamp;
        gesture.left = limit(gesture.left + delta, maxScroll(el));
        el.scrollLeft = gesture.left;
        sync.current(el);
    }

    function onPointerUp(event: PointerEvent<HTMLDivElement>) {
        const gesture = drag.current;
        const el = activeScroller.current;
        if (!el || !gesture || gesture.id !== event.pointerId) return;
        const releaseSpeed = gesture.speed * Math.exp(-Math.max(0, event.timeStamp - gesture.time) / RELEASE_WINDOW_MS);
        const coast = gesture.active && event.timeStamp - gesture.time < RELEASE_WINDOW_MS
            && Math.abs(releaseSpeed) >= MIN_SPEED
            && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
        stop(!coast);
        if (!coast) return;

        // Keep a fractional position across frames; scrollLeft may round to a CSS pixel.
        activeScroller.current = el;
        let left = el.scrollLeft;
        let speed = releaseSpeed;
        let previousTime = performance.now();
        const tick = (time: number) => {
            const elapsed = Math.max(0, Math.min(64, time - previousTime));
            previousTime = time;
            const decay = Math.exp(-elapsed / SLOWDOWN_MS);
            const max = maxScroll(el);
            left = limit(left + speed * SLOWDOWN_MS * (1 - decay), max);
            el.scrollLeft = left;
            sync.current(el);
            speed *= decay;
            if (Math.abs(speed) < MIN_SPEED || left <= 0 || left >= max) {
                frame.current = null;
                activeScroller.current = null;
                settle.current(el);
            } else {
                frame.current = requestAnimationFrame(tick);
            }
        };
        frame.current = requestAnimationFrame(tick);
    }

    function onPointerCancel(event: PointerEvent<HTMLDivElement>) {
        if (drag.current?.id === event.pointerId) stop(true);
    }

    return {
        isMoving,
        stop,
        handlers: { onPointerDown, onPointerMove, onPointerUp, onPointerCancel, onLostPointerCapture: onPointerCancel },
    };
}
