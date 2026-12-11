import assert from 'node:assert/strict';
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

console.log('directory-catalog-headers.test.mjs OK');
