/**
 * Explore catalog from bundle headers (kind 30150), then the directory card
 * (kind 30100) for the emoji and description those headers do not carry.
 */

import { directoryRowKey, normalizeCatalogRow } from '../directory-trigram-index.js';
import { KIND_BUNDLE_HEADER, KIND_TREE_DIRECTORY, directoryDTag } from '../nostr-spec.js';
import { bundleHeaderIdentity, bundleHeaderIsDead } from './bundle-header-state.js';
import { QUERY_MS } from './_shared.js';

export { bundleHeaderIdentity, bundleHeaderIsDead, publishedBundleStateFromHeaderEvents } from './bundle-header-state.js';

/**
 * Courses already on the relays, read from bundle headers rather than the
 * kind-30100 tip. Newest header per universe wins; a later revoke/empty
 * header hides the older live one. Unsigned or non-Arborito `d` tags are
 * ignored.
 *
 * One relay page is only the newest headers. People publishing new courses
 * fill that window, so we page backward with `until` until the requested
 * page is full or a few older pages have been read.
 * @param {object} client
 * @param {{ limit?: number, onPartial?: (rows: object[]) => void }} [opts]
 * @returns {Promise<object[]>}
 */
export async function listCatalogRowsFromBundleHeaders(client, opts = {}) {
    const limit = Math.max(1, Math.min(800, Number(opts.limit) || 200));
    /** @type {Map<string, { ca: number, row: object | null }>} */
    const best = new Map();
    const seenIds = new Set();

    const ingest = (evs) => {
        for (const ev of evs || []) {
            const id = String(ev?.id || '');
            if (id && seenIds.has(id)) continue;
            if (id) seenIds.add(id);
            const idn = bundleHeaderIdentity(ev);
            if (!idn) continue;
            let meta;
            try {
                meta = JSON.parse(ev.content || 'null');
            } catch {
                continue;
            }
            if (!meta || typeof meta !== 'object') continue;
            const { ownerPub, universeId } = idn;
            const ca = Number(ev.created_at) || 0;
            const key = directoryRowKey(ownerPub, universeId);
            const prev = best.get(key);
            if (prev && ca <= prev.ca) continue;
            if (bundleHeaderIsDead(meta)) {
                best.set(key, { ca, row: null });
                continue;
            }
            const row = normalizeCatalogRow({
                ownerPub,
                universeId,
                title: meta.title,
                shareCode: meta.shareCode,
                updatedAt: meta.updatedAt,
                description: meta.description,
                authorName: meta.authorName,
            });
            best.set(key, { ca, row });
        }
    };

    const paintNewest = () => {
        const page = [...best.values()]
            .filter((item) => item.row)
            .sort((a, b) => b.ca - a.ca)
            .slice(0, limit)
            .map((item) => item.row);
        if (!page.length) return;
        try {
            opts.onPartial?.(page);
        } catch {
            /* UI partial paint must not abort the listing. */
        }
    };

    const pageLimit = Math.min(80, Math.max(limit, 40));

    /**
     * One newest-window per relay. Returns the oldest created_at in the
     * window so the next pass can read the courses that window crowded out.
     * @param {number | undefined} untilValue
     * @param {number} hardMs
     */
    const loadHeaderWave = async (untilValue, hardMs) => {
        const relays = typeof client._relays === 'function' ? client._relays() : [];
        /** @type {Record<string, unknown>} */
        const filter = { kinds: [KIND_BUNDLE_HEADER], limit: pageLimit };
        if (Number.isFinite(untilValue)) filter.until = untilValue;
        const jobs = (relays.length ? relays : [null]).map((relay) => {
            const run =
                relay && typeof client._queryRelayDirect === 'function'
                    ? client._queryRelayDirect(relay, filter, hardMs)
                    : client._query(filter, hardMs);
            return Promise.resolve(run)
                .then((evs) => (Array.isArray(evs) ? evs : []))
                .catch(() => []);
        });

        let oldest = null;
        let added = 0;
        let closed = false;
        await new Promise((resolve) => {
            const finish = () => {
                if (closed) return;
                closed = true;
                clearTimeout(timer);
                resolve();
            };
            const timer = setTimeout(finish, hardMs);
            if (!jobs.length) {
                finish();
                return;
            }
            let open = jobs.length;
            for (const job of jobs) {
                job.then((evs) => {
                    if (closed || !evs.length) return;
                    for (const ev of evs) {
                        const ca = Number(ev?.created_at) || 0;
                        if (ca && (oldest == null || ca < oldest)) oldest = ca;
                    }
                    const before = seenIds.size;
                    ingest(evs);
                    added += seenIds.size - before;
                    paintNewest();
                }).finally(() => {
                    open -= 1;
                    if (open <= 0) finish();
                });
            }
        });
        return { oldest, added };
    };

    /** Headers that Explore already rejected (directory delist) stay rejected. */
    const confirmed = [];
    /** @type {Set<string>} */
    const confirmedKeys = new Set();
    /** @type {Set<string>} */
    const droppedKeys = new Set();

    const adoptSurvivors = async () => {
        /** @type {object[]} */
        const pending = [];
        const ranked = [...best.values()]
            .filter((item) => item.row)
            .sort((a, b) => b.ca - a.ca);
        for (const item of ranked) {
            const k = directoryRowKey(item.row.ownerPub, item.row.universeId);
            if (!k || confirmedKeys.has(k) || droppedKeys.has(k)) continue;
            pending.push(item.row);
            if (pending.length >= limit - confirmed.length) break;
        }
        if (!pending.length) return;
        const hydrated = await hydrateCatalogRowsFromDirectory(client, pending, { timeoutMs: 2200 });
        const kept = new Set(
            (Array.isArray(hydrated) ? hydrated : []).map((r) =>
                directoryRowKey(r?.ownerPub, r?.universeId)
            )
        );
        for (const row of pending) {
            const k = directoryRowKey(row.ownerPub, row.universeId);
            if (!k) continue;
            if (!kept.has(k)) {
                droppedKeys.add(k);
                continue;
            }
            if (confirmedKeys.has(k)) continue;
            confirmedKeys.add(k);
            const full = hydrated.find((r) => directoryRowKey(r?.ownerPub, r?.universeId) === k);
            confirmed.push(full || row);
        }
    };

    const drainWave = async () => {
        for (;;) {
            if (confirmed.length >= limit) return;
            const before = confirmedKeys.size + droppedKeys.size;
            await adoptSurvivors();
            if (confirmedKeys.size + droppedKeys.size === before) return;
        }
    };

    let wave = await loadHeaderWave(undefined, 2200);
    await drainWave();
    /* Newest headers are often courses people just published and then took
     * out of Explore. Drain each page, then read the next older one. */
    for (let page = 1; page < 5 && confirmed.length < limit && wave.added && wave.oldest; page += 1) {
        wave = await loadHeaderWave(wave.oldest - 1, 1800);
        if (!wave.added) break;
        await drainWave();
    }

    const out = confirmed.slice(0, limit);
    if (out.length) {
        try {
            opts.onPartial?.(out);
        } catch {
            /* UI partial paint must not abort the listing. */
        }
    }
    return out;
}

/**
 * Copy icon, description and the rest of the directory card onto header rows.
 * A missing or delisted directory event leaves the header row as-is.
 * @param {object} client
 * @param {object[]} rows
 */
export async function hydrateCatalogRowsFromDirectory(client, rows, opts = {}) {
    const list = Array.isArray(rows) ? rows : [];
    if (!list.length) return list;
    const timeoutMs = Math.max(400, Math.min(QUERY_MS, Number(opts.timeoutMs) || 2200));
    const dTags = list.map((r) => directoryDTag(r.ownerPub, r.universeId)).filter(Boolean);
    /* The three quickest relays often have the headers and not the directory
     * body. The assigned emoji lives on the peers that stored the publish. */
    const relays =
        typeof client._relays === 'function'
            ? client._relays()
            : typeof client._relaysFastFirst === 'function'
              ? client._relaysFastFirst()
              : [];
    /** @type {object[]} */
    const evs = [];
    const batch = 24;
    const jobs = [];
    for (let i = 0; i < dTags.length; i += batch) {
        const slice = dTags.slice(i, i + batch);
        const filter = { kinds: [KIND_TREE_DIRECTORY], '#d': slice, limit: Math.min(slice.length * 2, 80) };
        if (relays.length && typeof client._queryRelayDirect === 'function') {
            for (const relay of relays) {
                jobs.push(client._queryRelayDirect(relay, filter, timeoutMs).catch(() => []));
            }
        } else {
            jobs.push(client._query(filter, timeoutMs).catch(() => []));
        }
    }
    const wanted = new Set(dTags);
    await new Promise((resolve) => {
        const finish = () => {
            clearTimeout(timer);
            resolve();
        };
        const timer = setTimeout(finish, timeoutMs);
        if (!jobs.length) {
            finish();
            return;
        }
        let open = jobs.length;
        const seenD = new Set();
        for (const job of jobs) {
            job.then((page) => {
                if (!Array.isArray(page) || !page.length) return;
                evs.push(...page);
                for (const ev of page) {
                    const d = String((ev.tags || []).find((t) => t && t[0] === 'd')?.[1] || '');
                    if (wanted.has(d)) seenD.add(d);
                }
                if (seenD.size >= wanted.size) finish();
            }).finally(() => {
                open -= 1;
                if (open <= 0) finish();
            });
        }
    });
    /** @type {Map<string, object>} */
    const richer = new Map();
    /** @type {Set<string>} */
    const dropped = new Set();
    for (const item of client._latestTreeDirectoryRowsFromEvents(evs)) {
        const key = directoryRowKey(item.body?.ownerPub, item.body?.universeId);
        if (item.body?.delisted === true) {
            if (key) dropped.add(key);
            continue;
        }
        const row = await client._directoryRowFromVerifiedEvent(item.ev, item.body);
        if (!row) continue;
        const rk = directoryRowKey(row.ownerPub, row.universeId);
        if (rk) richer.set(rk, row);
    }
    return list
        .filter((prev) => !dropped.has(directoryRowKey(prev.ownerPub, prev.universeId)))
        .map((prev) => {
            const full = richer.get(directoryRowKey(prev.ownerPub, prev.universeId));
            if (!full) return prev;
            return {
                ...prev,
                ...full,
                title: full.title || prev.title,
                shareCode: full.shareCode || prev.shareCode,
                updatedAt: full.updatedAt || prev.updatedAt,
            };
        });
}
