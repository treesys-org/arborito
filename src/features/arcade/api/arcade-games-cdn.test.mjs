import assert from 'node:assert/strict';
import { isOfficialArboritoGamesCatalogUrl } from './arcade-games-cdn.js';

const official =
    'https://cdn.jsdelivr.net/gh/treesys-org/arborito-games@main/cartridges/quiz/index.html';
const pinned =
    'https://cdn.jsdelivr.net/gh/treesys-org/arborito-games@0123abcd/cartridges/quiz/index.html';
const otherRepo =
    'https://cdn.jsdelivr.net/gh/someone/arcade@main/cartridges/quiz/index.html';
const randomSite = 'https://example.com/play';

assert.equal(isOfficialArboritoGamesCatalogUrl(official), true);
assert.equal(isOfficialArboritoGamesCatalogUrl(pinned), true);
assert.equal(isOfficialArboritoGamesCatalogUrl(otherRepo), false);
assert.equal(isOfficialArboritoGamesCatalogUrl(randomSite), false);

console.log('arcade-games-cdn.test.mjs OK');
