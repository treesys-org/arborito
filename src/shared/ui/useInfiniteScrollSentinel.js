import { useEffect, useRef } from 'react';

/**
 * Bottom sentinel for infinite list growth inside scrollable hubs/modals.
 * Prefer passing `getScrollRoot` (e.g. `#tab-content-scroll`) so IO roots match the sheet.
 *
 * Pass `armKey` (e.g. visible count / filter key) so we re-check after the list grows
 * while the sentinel stays on-screen — IntersectionObserver alone only fires on edge
 * crossings. Keep cool-down long enough that load-more / catalog widen cannot thrash.
 *
 * @param {{
 *   enabled?: boolean,
 *   busy?: boolean,
 *   onLoadMore?: () => void,
 *   getScrollRoot?: () => Element | null,
 *   rootMargin?: string,
 *   armKey?: string | number,
 *   coolDownMs?: number,
 * }} opts
 */
function rootMarginTopPx(rootMargin, root) {
    const raw = String(rootMargin || '0').trim().split(/\s+/)[0] || '0';
    if (raw.endsWith('px')) return Number.parseFloat(raw) || 0;
    if (raw.endsWith('%')) {
        const pct = Number.parseFloat(raw);
        const h =
            (root && typeof root.getBoundingClientRect === 'function'
                ? root.getBoundingClientRect().height
                : 0) ||
            (typeof window !== 'undefined' ? window.innerHeight : 0) ||
            600;
        return (h * (Number.isFinite(pct) ? pct : 70)) / 100;
    }
    const n = Number.parseFloat(raw);
    return Number.isFinite(n) ? n : 160;
}

function isNearScrollRoot(el, root, marginPx) {
    if (!el) return false;
    const er = el.getBoundingClientRect();
    const rr = root
        ? root.getBoundingClientRect()
        : { top: 0, left: 0, bottom: window.innerHeight, right: window.innerWidth };
    return (
        er.top < rr.bottom + marginPx &&
        er.bottom > rr.top - marginPx &&
        er.left < rr.right + marginPx &&
        er.right > rr.left - marginPx
    );
}

export function useInfiniteScrollSentinel({
    enabled = true,
    busy = false,
    onLoadMore,
    getScrollRoot,
    rootMargin = '160px',
    armKey = 0,
    coolDownMs = 400,
} = {}) {
    const sentinelRef = useRef(null);
    const loadRef = useRef(onLoadMore);
    const nextAllowed = useRef(0);
    loadRef.current = onLoadMore;

    useEffect(() => {
        if (!enabled || busy) return undefined;
        const el = sentinelRef.current;
        if (!el) return undefined;

        let done = false;
        let timer = 0;
        let io = null;
        let root = null;
        const check = () => {
            if (done || timer || !el.isConnected) return;
            if (!isNearScrollRoot(el, root, rootMarginTopPx(rootMargin, root))) return;
            const wait = nextAllowed.current - performance.now();
            if (wait > 0) {
                /* A fast page can finish inside the cooldown. Recheck geometry
                 * then, even if no new intersection or scroll event occurs. */
                timer = window.setTimeout(() => {
                    timer = 0;
                    check();
                }, Math.ceil(wait));
                return;
            }
            done = true;
            nextAllowed.current = performance.now() + Math.max(120, Number(coolDownMs) || 400);
            loadRef.current?.();
        };

        const raf = requestAnimationFrame(() => {
            root = getScrollRoot?.() || null;
            if (typeof IntersectionObserver === 'function') {
                const margin = rootMarginTopPx(rootMargin, root);
                io = new IntersectionObserver(check, { root, rootMargin: `${margin}px`, threshold: 0 });
                io.observe(el);
            } else {
                (root || window).addEventListener('scroll', check, { passive: true });
            }
            check();
        });
        return () => {
            done = true;
            cancelAnimationFrame(raf);
            if (timer) window.clearTimeout(timer);
            io?.disconnect();
            (root || window).removeEventListener('scroll', check);
        };
    }, [enabled, busy, armKey, rootMargin, getScrollRoot, coolDownMs]);

    return sentinelRef;
}
