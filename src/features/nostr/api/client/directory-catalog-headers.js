import {
    DIRECTORY_CLIENT_CRAWL_MAX_EVENTS,
    DIRECTORY_CLIENT_CRAWL_PAGE_SIZE,
} from '../../../p2p-webtorrent/api/directory-index-config.js';
import { catalogRowMatchesQuery, directoryRowKey } from '../directory-trigram-index.js';
import { isNostrTreeMaintainerBlocked } from '../maintainer-nostr-tree-blocklist.js';
import {
    KIND_BUNDLE_HEADER, KIND_TREE_CODE, KIND_TREE_DIRECTORY, KIND_UNIVERSE_REVOKE,
    bundleHeaderDTag, directoryDTag, revokeDTag,
} from '../nostr-spec.js';
import { bundleHeaderIdentity, publishedBundleStateFromHeaderEvents } from './bundle-header-state.js';

const discovery = new WeakMap();
const pendingReads = new WeakMap();
const keyOf = (r) => directoryRowKey(r.ownerPub, r.universeId);

async function query(client, relay, filter, ms) {
    try {
        const events = relay && client._queryRelayDirect
            ? await client._queryRelayDirect(relay, filter, ms)
            : await client._query(filter, ms);
        return Array.isArray(events) ? events : [];
    } catch {
        return [];
    }
}

function relayList(client) {
    const relays = client._relays?.() || [];
    return relays.length && client._queryRelayDirect ? relays : [null];
}

/* Code claims are a compact way to find older, untagged publications. A
 * claim is only an address, never permission to display a course. */
async function codeAddresses(client, relays) {
    const pages = await Promise.all(relays.map((relay) =>
        query(client, relay, { kinds: [KIND_TREE_CODE], limit: DIRECTORY_CLIENT_CRAWL_PAGE_SIZE })
    ));
    const refs = [];
    for (const ev of pages.flat()) {
        if (ev.kind !== KIND_TREE_CODE) continue;
        try {
            const body = JSON.parse(ev.content);
            if (body?.kind !== 'tree_code' || body.revoked || body.ownerPub !== ev.pubkey) continue;
            if (body.ownerPub && body.universeId) {
                refs.push({ ownerPub: body.ownerPub, universeId: body.universeId });
            }
        } catch {
            /* Other applications also use this kind. */
        }
    }
    return refs;
}

/* Each relay has its own history and server-side page cap. A sparse peer's
 * oldest event must never advance a denser peer's cursor. Unrelated events
 * advance the cursor too, even when the page has zero Arborito headers. */
async function headerAddresses(client, relay) {
    const refs = [];
    const pageSize = DIRECTORY_CLIENT_CRAWL_PAGE_SIZE;
    let until = Math.floor(Date.now() / 1000) + 60;
    for (let n = 0; n < DIRECTORY_CLIENT_CRAWL_MAX_EVENTS; n += pageSize) {
        const filter = { kinds: [KIND_BUNDLE_HEADER], limit: pageSize, until };
        const events = await query(client, relay, filter);
        if (!events.length) break;
        let oldest = Infinity;
        for (const ev of events) {
            if (ev.created_at > 0) oldest = Math.min(oldest, ev.created_at);
            const ref = bundleHeaderIdentity(ev);
            if (ref) refs.push(ref);
        }
        if (!Number.isFinite(oldest) || oldest <= 1 || oldest > until) break;
        until = oldest - 1;
    }
    return refs;
}

/* Share address scans across typing, prewarm and pagination. Never cache
 * visibility here: each new listing reconciles with the live directory. */
function discoverAddresses(client) {
    const relays = relayList(client);
    const key = JSON.stringify(relays);
    const cached = discovery.get(client);
    if (cached?.key === key && cached.expires > Date.now()) return cached;
    let headers;
    const scan = {
        key,
        expires: Infinity,
        codes: codeAddresses(client, relays),
        /* This kind is shared with other apps. Keep thousands of unrelated
         * signature checks off the first viewport's critical path. */
        headers() {
            if (!headers) {
                headers = Promise.all(relays.map((relay) => headerAddresses(client, relay)))
                    .then((pages) => pages.flat())
                    .catch((error) => {
                        headers = null;
                        throw error;
                    });
            }
            return headers;
        },
    };
    discovery.set(client, scan);
    void scan.codes.then((codes) => {
        const unique = new Set(codes.map(keyOf));
        scan.expires = Date.now() + (unique.size > 1 ? 60_000 : 5_000);
    }, () => { scan.expires = 0; });
    return scan;
}

/* Overlapping searches can share pending reads, never a stale decision. */
function queryBatch(client, filter, timeoutMs) {
    const relays = relayList(client);
    const key = JSON.stringify([relays, filter['#d'], timeoutMs]);
    if (!pendingReads.has(client)) pendingReads.set(client, new Map());
    const reads = pendingReads.get(client);
    if (!reads.has(key)) {
        const request = Promise.all(relays.map((relay) => query(client, relay, filter, timeoutMs)))
            .finally(() => reads.delete(key));
        reads.set(key, request);
    }
    return reads.get(key);
}

/** Reconcile a batch of addresses against signed events from all configured
 * peers. The pool checks signatures; require matching authors and d tags.
 * A fast listing cannot overrule a newer delist on a slower relay. */
async function readBatch(client, batch, opts) {
    const tags = batch.flatMap(({ ownerPub, universeId }) => [
        directoryDTag(ownerPub, universeId),
        bundleHeaderDTag(ownerPub, universeId),
        revokeDTag(ownerPub, universeId),
    ]);
    const filter = {
        kinds: [KIND_TREE_DIRECTORY, KIND_BUNDLE_HEADER, KIND_UNIVERSE_REVOKE],
        '#d': tags,
        limit: tags.length,
    };
    const pages = await queryBatch(client, filter, opts.timeoutMs);
    const events = pages.flat();
    const headers = publishedBundleStateFromHeaderEvents(events.filter((e) => e.kind === KIND_BUNDLE_HEADER));
    const revoked = new Set();
    for (const ev of events) {
        if (ev.kind !== KIND_UNIVERSE_REVOKE) continue;
        try {
            const body = JSON.parse(ev.content);
            if (body?.kind !== 'revoke_universe' || body.ownerPub !== ev.pubkey || !body.revokedAt) continue;
            const d = revokeDTag(body.ownerPub, body.universeId);
            if (ev.tags.some((t) => t[0] === 'd' && t[1] === d)) revoked.add(keyOf(body));
        } catch {
            /* Ignore unrelated payloads. */
        }
    }
    const listings = new Map();
    for (const { ev, body } of client._latestTreeDirectoryRowsFromEvents(events)) {
        const key = keyOf(body);
        if (body.delisted) revoked.add(key);
        else listings.set(key, { ev, body });
    }
    const out = [];
    for (const ref of batch) {
        const key = keyOf(ref);
        if (revoked.has(key) || (headers.known.has(key) && !headers.live.has(key))) {
            opts.delistedKeys?.add(key);
            continue;
        }
        const listing = listings.get(key);
        if (!listing || !headers.live.has(key)) continue;
        if (!catalogRowMatchesQuery(opts.query, listing.body)) continue;
        const row = await client._directoryRowFromVerifiedEvent(listing.ev, listing.body);
        if (row) out.push(row);
    }
    return out;
}

export async function hydrateCatalogRowsFromDirectory(client, rows, opts = {}) {
    const pending = rows.filter((r) => !opts.excludeKeys?.has(keyOf(r)) && !opts.delistedKeys?.has(keyOf(r)) &&
        !isNostrTreeMaintainerBlocked(r.ownerPub, r.universeId));
    const out = [];
    const batchSize = 24;
    /* Two independent batches. Each still reconciles all relays before
     * painting; a slow second batch cannot delay the first one. */
    const load = async (offset) => {
        if (offset >= pending.length) return;
        const next = await readBatch(client, pending.slice(offset, offset + batchSize), opts);
        if (opts.isCurrent && !opts.isCurrent()) return;
        if (!next.length || out.length >= opts.limit) return;
        out.push(...next);
        opts.onPartial?.(out.slice(0, opts.limit));
    };
    for (let i = 0; i < pending.length; i += batchSize * 2) {
        if (opts.isCurrent && !opts.isCurrent()) break;
        await Promise.all([load(i), load(i + batchSize)]);
        if (out.length >= opts.limit) break;
    }
    return out.slice(0, opts.limit);
}

export async function listCatalogRowsFromBundleHeaders(client, opts = {}) {
    const limit = Math.max(1, Number(opts.limit) || 200);
    const scan = discoverAddresses(client);
    const seen = new Set();
    const out = [];
    for (const source of ['codes', 'headers']) {
        if (source === 'headers') opts.onNeedMore?.();
        const refs = await (source === 'codes' ? scan.codes : scan.headers());
        if (opts.isCurrent && !opts.isCurrent()) break;
        const pending = [];
        for (const ref of refs) {
            if (seen.size >= DIRECTORY_CLIENT_CRAWL_MAX_EVENTS) break;
            const key = keyOf(ref);
            if (seen.has(key) || opts.excludeKeys?.has(key)) continue;
            seen.add(key);
            pending.push(ref);
        }
        const rows = await hydrateCatalogRowsFromDirectory(client, pending, {
            ...opts,
            limit: limit - out.length,
            onPartial: (page) => opts.onPartial?.([...out, ...page]),
        });
        out.push(...rows);
        if (out.length >= limit || (opts.isCurrent && !opts.isCurrent())) break;
    }
    return out;
}
