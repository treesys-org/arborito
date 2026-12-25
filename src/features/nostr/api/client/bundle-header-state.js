/**
 * Which bundle-header events still describe a published course.
 * Kept free of the Nostr client so Explore can share one rule for the
 * fast header paint and the later “known dead” filter.
 */

const HEADER_PREFIX = 'arborito:bundle:hdr:';

/**
 * Owner and universe from a bundle-header event. Other kind-30150 payloads
 * (no `arborito:bundle:hdr:` d-tag) are ignored so they cannot tombstone a course.
 * @param {object} ev
 * @returns {{ ownerPub: string, universeId: string } | null}
 */
export function bundleHeaderIdentity(ev) {
    const tags = Array.isArray(ev?.tags) ? ev.tags : [];
    const d = String(tags.find((t) => t && t[0] === 'd')?.[1] || '');
    if (!d.startsWith(HEADER_PREFIX)) return null;
    const arb = tags.find((t) => t && t[0] === 'arb' && t[1] === 'root' && t.length >= 4);
    let ownerPub = arb ? String(arb[2] || '').trim() : '';
    let universeId = arb ? String(arb[3] || '').trim() : '';
    if (!ownerPub || !universeId) {
        const rest = d.slice(HEADER_PREFIX.length);
        const sep = rest.indexOf(':');
        if (sep > 0) {
            ownerPub = rest.slice(0, sep);
            universeId = rest.slice(sep + 1);
        }
    }
    if (!ownerPub || !universeId || (ev.pubkey && ev.pubkey !== ownerPub)) return null;
    if (d !== `${HEADER_PREFIX}${ownerPub}:${universeId}`) return null;
    return { ownerPub, universeId };
}

/**
 * Revoked or empty headers are dead. A missing `chunkCount` is not:
 * older publishes omit it, and incomplete intel must not drop the course.
 * @param {object} meta
 */
export function bundleHeaderIsDead(meta) {
    if (!meta || typeof meta !== 'object') return true;
    if (meta.revoked === true || meta.delisted === true) return true;
    const chunks = Number(meta.chunkCount);
    return Number.isFinite(chunks) && chunks <= 0;
}

/**
 * Newest `created_at` wins across lagging relays. An older tombstone with a
 * later `updatedAt` string must not hide a republish that already replaced it.
 * @param {object[]} evs
 * @returns {{ live: Set<string>, known: Set<string> }}
 */
export function publishedBundleStateFromHeaderEvents(evs) {
    /** @type {Map<string, { ca: number, id: string, live: boolean }>} */
    const best = new Map();
    for (const ev of evs || []) {
        const idn = bundleHeaderIdentity(ev);
        if (!idn) continue;
        let meta;
        try {
            meta = JSON.parse(ev?.content || 'null');
        } catch {
            continue;
        }
        if (!meta || typeof meta !== 'object') continue;
        const key = `${idn.ownerPub}/${idn.universeId}`;
        const ca = Number(ev.created_at) || 0;
        const id = String(ev.id || '');
        const prev = best.get(key);
        if (prev && (ca < prev.ca || (ca === prev.ca && id <= prev.id))) continue;
        best.set(key, { ca, id, live: !bundleHeaderIsDead(meta) });
    }
    /** @type {Set<string>} */
    const live = new Set();
    /** @type {Set<string>} */
    const known = new Set();
    for (const [key, state] of best) {
        known.add(key);
        if (state.live) live.add(key);
    }
    return { live, known };
}
