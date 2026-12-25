import assert from 'node:assert/strict';
import { listCatalogRowsFromBundleHeaders } from './directory-catalog-headers.js';
import blocked from '../maintainer-nostr-tree-blocklist.json' with { type: 'json' };
import { bundleHeaderDTag, directoryDTag, revokeDTag } from '../nostr-spec.js';
import { scoreDirectoryMatch } from '../../../sources/api/modals/logic/sources-search-utils.js';
import {
    bundleHeaderIsDead,
    publishedBundleStateFromHeaderEvents,
} from './bundle-header-state.js';

const owner = 'a'.repeat(64);
const universe = 'brn-predefined';

function headerEv({ id, created_at, content, d }) {
    return {
        id,
        created_at,
        tags: [
            ['d', d || `arborito:bundle:hdr:${owner}:${universe}`],
            ['arb', 'root', owner, universe],
        ],
        content: JSON.stringify(content),
    };
}

assert.equal(bundleHeaderIsDead({ revoked: true }), true);
assert.equal(bundleHeaderIsDead({ chunkCount: 0 }), true);
assert.equal(bundleHeaderIsDead({ title: 'Curso viejo' }), false, 'missing chunkCount stays listed');
assert.equal(bundleHeaderIsDead({ chunkCount: 2, title: 'Curso' }), false);

const state = publishedBundleStateFromHeaderEvents([
    headerEv({
        id: 'old-revoke',
        created_at: 100,
        content: { revoked: true, updatedAt: '2026-12-31T00:00:00.000Z' },
    }),
    headerEv({
        id: 'new-live',
        created_at: 200,
        content: { title: 'Curso', chunkCount: 2, updatedAt: '2020-01-01T00:00:00.000Z' },
    }),
]);
const key = `${owner}/${universe}`;
assert.equal(state.live.has(key), true, 'newer created_at beats an older tombstone with a later updatedAt');
assert.equal(state.known.has(key), true);

const crowded = publishedBundleStateFromHeaderEvents([
    headerEv({
        id: 'stray',
        created_at: 999,
        d: `arborito:bundle:chunk:${owner}:${universe}`,
        content: { title: 'not a header' },
    }),
    headerEv({
        id: 'live',
        created_at: 10,
        content: { title: 'Predefinido' },
    }),
]);
assert.equal(crowded.live.has(key), true, 'non-header d tag must not tombstone the course');

const ref = (universeId) => ({ ownerPub: owner, universeId });
const header = ({ ownerPub, universeId }, meta = {}) => ({
    kind: 30150, pubkey: ownerPub, created_at: 10,
    tags: [['d', bundleHeaderDTag(ownerPub, universeId)]],
    content: JSON.stringify({ chunkCount: 1, ...meta }),
});
const card = (address, extra = {}) => ({
    kind: 30100, pubkey: address.ownerPub, created_at: 10,
    tags: [['d', directoryDTag(address.ownerPub, address.universeId)]],
    content: JSON.stringify({ ...address, title: 'Curso', ...extra }),
});
const old = ref('old');
const other = ref('other');
const removed = ref('withdrawn');
const revoked = ref('revoked');
const candidates = [removed, blocked[0], ref('missing'), ref('bad'), revoked, other, old];
const pages = [];
let withdrawOld = false;
const client = {
    _relays: () => ['sparse', 'dense'],
    async _queryRelayDirect(relay, filter) {
        if (!filter['#d']) {
            if (filter.kinds.includes(30170)) {
                return [{ kind: 30170, pubkey: owner, content: JSON.stringify({ kind: 'tree_code', ...removed }) }];
            }
            if (relay === 'sparse') return filter.until > 2 ? [{ created_at: 2 }] : [];
            pages.push(filter.until);
            if (filter.until > 100) return [{ created_at: 100 }];
            if (filter.until > 95) return [{ created_at: filter.until }];
            if (filter.until === 95) return candidates.map((r) => header(r));
            return [];
        }
        assert.ok(!filter.authors);
        assert.ok(!filter['#d'].includes(directoryDTag(blocked[0].ownerPub, blocked[0].universeId)));
        if (relay === 'dense') {
            await new Promise((resolve) => setTimeout(resolve, 2));
            return [
                { ...card(removed, { delisted: true }), created_at: 20 },
                ...(withdrawOld ? [{ ...card(old, { delisted: true }), created_at: 20 }] : []),
                {
                    kind: 30160, pubkey: owner, tags: [['d', revokeDTag(owner, revoked.universeId)]],
                    content: JSON.stringify({ kind: 'revoke_universe', ...revoked, revokedAt: '2026-10-10' }),
                },
            ];
        }
        return [
            ...candidates.map((r) => header(r)),
            card(removed), card(revoked), card(ref('bad')), card(other),
            card(old, { title: 'Francés. A1', shareCode: '7KGX-G23C' }),
        ];
    },
    _latestTreeDirectoryRowsFromEvents(events) {
        const newest = new Map();
        for (const ev of events.filter((e) => e.kind === 30100)) {
            const body = JSON.parse(ev.content);
            newest.set(body.universeId, { ev, body });
        }
        return newest.values();
    },
    async _directoryRowFromVerifiedEvent(ev, body) {
        return body.universeId === 'bad' ? null : body;
    },
};
const paints = [];
const list = (query, limit = 48) => listCatalogRowsFromBundleHeaders(client, {
    query, limit, onPartial: (rows) => paints.push(...rows.map((r) => r.universeId)),
});
assert.deepEqual((await list('')).map((r) => r.universeId), ['other', 'old']);
assert.ok(pages.includes(95), 'unrelated pages and sparse peers cannot skip the older catalog');
assert.deepEqual(paints, ['other', 'old'], 'no withdrawn, blocked, unsigned or unlisted partial cards');
for (const q of ['frances a1', '#7kgxg23c', '7KGX-G23C']) {
    const rows = await list(q, 1);
    assert.equal(rows[0]?.universeId, 'old', 'match before limiting the results');
    assert.ok(scoreDirectoryMatch(q, rows[0]) > 0, 'the UI keeps the same match');
}
withdrawOld = true;
assert.deepEqual(await list('frances'), [], 'address cache cannot resurrect a withdrawn result');
assert.deepEqual(await listCatalogRowsFromBundleHeaders(client, { isCurrent: () => false }), []);
assert.equal(scoreDirectoryMatch('中文', { title: 'Unrelated' }), 0);
assert.ok(scoreDirectoryMatch('C#', { title: 'C# básico' }) > 0);
assert.equal(scoreDirectoryMatch('C#', { title: 'C básico' }), 0);

/* A long catalog with one slow batch. The first viewport must not wait for
 * the other batch, and scrolling must only verify addresses not yet shown. */
const courses = Array.from({ length: 137 }, (_, i) => ref(`course-${i}`));
const shown = new Set();
let historyReads = 0;
let repeated = 0;
let releaseSlowBatch;
const slowBatch = new Promise((resolve) => { releaseSlowBatch = resolve; });
const paged = {
    ...client,
    _relays: () => ['test'],
    async _queryRelayDirect(relay, filter) {
        if (filter.kinds.includes(30170)) {
            return courses.map((r) => ({
                kind: 30170, pubkey: owner, content: JSON.stringify({ kind: 'tree_code', ...r }),
            }));
        }
        if (!filter['#d']) {
            historyReads++;
            return [];
        }
        const batch = courses.filter((r) => filter['#d'].includes(directoryDTag(owner, r.universeId)));
        if (batch[0]?.universeId === 'course-24') await slowBatch;
        repeated += batch.filter((r) => shown.has(`${owner}/${r.universeId}`)).length;
        return batch.flatMap((r) => [header(r), card(r)]);
    },
};
const options = { excludeKeys: shown, limit: 24 };
const first = listCatalogRowsFromBundleHeaders(paged, {
    ...options, onPartial: (rows) => {
        assert.equal(rows.length, 24);
        releaseSlowBatch();
    },
});
for (const [i, expected] of [24, 24, 48, 41].entries()) {
    const rows = await (i === 0 ? first : listCatalogRowsFromBundleHeaders(paged, {
        ...options, limit: i === 1 ? 24 : 48,
    }));
    assert.equal(rows.length, expected);
    if (i < 3) assert.equal(historyReads, 0, 'a full page needs no unfiltered history scan');
    for (const row of rows) shown.add(`${owner}/${row.universeId}`);
}
assert.equal(repeated, 0, 'no earlier page requested again');
assert.equal(shown.size, courses.length, 'the final partial page completes the catalog');
console.log('directory-catalog-headers.test.mjs OK');
