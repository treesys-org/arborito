/**
 * PoW-protected tree metrics: usage pings, votes, content reports, urgent
 * user messages. Each kind shares the same shape, sign a JSON payload with
 * a PoW nonce, publish, then verify on read.
 */

import { verifyEvent } from '../../../../../vendor/nostr-tools/lib/esm/index.js';
import {
    KIND_APP_SIGNED_PAYLOAD,
    arbRootTag
} from '../nostr-spec.js';
import { hasArbRoot, QUERY_MS_LONG, truncateUtf8 } from './_shared.js';

const METRIC_FEED_TTL_MS = 60_000;

export const metricsMixin = {
    _invalidateMetricFeedCache() {
        this._metricFeedCache = null;
    },

    /**
     * One broad `#m` query per metric kind is shared across Discover ranking.
     * Without this, each listing re-fetched the same vote/usage/fork feed.
     * @param {'vote'|'usage'|'fork'} metricKey
     * @param {number} [limit]
     */
    async _loadMetricFeed(metricKey, limit = 8000) {
        const key = String(metricKey || '').trim();
        if (key !== 'vote' && key !== 'usage' && key !== 'fork') return [];
        const now = Date.now();
        if (!this._metricFeedCache || now - (this._metricFeedCache.at || 0) > METRIC_FEED_TTL_MS) {
            this._metricFeedCache = { at: now, vote: null, usage: null, fork: null };
        }
        const cache = this._metricFeedCache;
        /* Ranking fans out across cards and usage windows. Share the pending
         * request too, so the first page needs only one read per metric. */
        if (cache[key]) return cache[key];
        const tag =
            key === 'vote' ? this.metricKindName('vote') : key === 'usage' ? this.metricKindName('usage') : this.metricKindName('fork');
        const pending = this._query(
            {
                kinds: [KIND_APP_SIGNED_PAYLOAD],
                '#m': [tag],
                limit: Math.min(8000, Math.max(200, Number(limit) || 8000)),
            },
            QUERY_MS_LONG
        ).then((events) => Array.isArray(events) ? events : []);
        cache[key] = pending;
        try {
            const events = await pending;
            cache[key] = events;
            return events;
        } catch (error) {
            cache[key] = null;
            throw error;
        }
    },

    async putTreeUsagePing({ pair, ownerPub, universeId, dayKey = null }) {
        const dk = dayKey || new Date().toISOString().slice(0, 10);
        const bucket = `usage:${dk}`;
        const pow = await this._solvePow('tree_usage_v1', ownerPub, universeId, bucket, pair.pub, this._powBits('tree_usage_v1'));
        const payload = {
            kind: 'tree_usage_v1',
            ownerPub: String(ownerPub),
            universeId: String(universeId),
            dayKey: String(dk),
            powBits: pow.powBits,
            powNonce: pow.powNonce,
            at: new Date().toISOString()
        };
        const ev = await this._finalize(pair, {
            kind: KIND_APP_SIGNED_PAYLOAD,
            tags: [
                arbRootTag(ownerPub, universeId),
                ['m', this.metricKindName('usage')],
                ['d', `usage:${ownerPub}:${universeId}:${dk}:${pair.pub}`]
            ],
            content: JSON.stringify(payload)
        });
        await this._publish(ev);
        this._invalidateMetricFeedCache();
    },

    async verifyTreeUsagePing(record) {
        const ev = record && record.sig && typeof record.sig === 'object' && record.sig.id ? record.sig : record;
        if (!ev || !verifyEvent(ev)) return false;
        let v;
        try {
            v = JSON.parse(String(ev.content || 'null'));
        } catch {
            return false;
        }
        if (!v || String(v.kind) !== 'tree_usage_v1') return false;
        const by = String(ev.pubkey || '');
        return (
            String(v.ownerPub) === String(record.ownerPub || v.ownerPub) &&
            String(v.universeId) === String(record.universeId || v.universeId) &&
            String(v.dayKey || '') &&
            (await this._verifyPow('tree_usage_v1', v.ownerPub, v.universeId, `usage:${v.dayKey}`, by, v.powBits, v.powNonce))
        );
    },

    async countTreeUsageUniqueLastNDaysOnce({ ownerPub, universeId, days = 7, maxUsersPerDay = 800 } = {}) {
        const evs = await this._loadMetricFeed(
            'usage',
            Math.min(4000, maxUsersPerDay * Math.max(1, days) * 4)
        );
        const dayKeys = new Set();
        const now = Date.now();
        for (let d = 0; d < Math.max(1, Number(days) || 7); d++) {
            const t = new Date(now - d * 86400000);
            dayKeys.add(t.toISOString().slice(0, 10));
        }
        const perDay = new Map();
        for (const ev of evs) {
            if (!hasArbRoot(ev, ownerPub, universeId)) continue;
            let v;
            try {
                v = JSON.parse(ev.content || 'null');
            } catch {
                continue;
            }
            if (!(await this.verifyTreeUsagePing({ ...v, sig: ev }))) continue;
            const dk = String(v.dayKey || '');
            if (!dayKeys.has(dk)) continue;
            if (!perDay.has(dk)) perDay.set(dk, new Set());
            perDay.get(dk).add(String(ev.pubkey || ''));
        }
        let sum = 0;
        for (const s of perDay.values()) sum += s.size;
        return sum;
    },

    async putTreeVote({ pair, ownerPub, universeId, vote = true }) {
        const value = vote ? 1 : -1;
        const bucket = `vote:${value > 0 ? 'up' : 'down'}`;
        const pow = await this._solvePow('tree_vote_v1', ownerPub, universeId, bucket, pair.pub, this._powBits('tree_vote_v1'));
        if (!pow?.powNonce) {
            throw new Error('tree_vote_v1 PoW failed');
        }
        const payload = {
            kind: 'tree_vote_v1',
            ownerPub: String(ownerPub),
            universeId: String(universeId),
            value,
            powBucket: bucket,
            powBits: pow.powBits,
            powNonce: pow.powNonce,
            at: new Date().toISOString()
        };
        const ev = await this._finalize(pair, {
            kind: KIND_APP_SIGNED_PAYLOAD,
            tags: [
                arbRootTag(ownerPub, universeId),
                ['m', this.metricKindName('vote')],
                ['d', `vote:${ownerPub}:${universeId}:${pair.pub}`]
            ],
            content: JSON.stringify(payload)
        });
        await this._publish(ev);
        this._invalidateMetricFeedCache();
    },

    async verifyTreeVote(record) {
        const ev = record && record.sig && typeof record.sig === 'object' && record.sig.id ? record.sig : record;
        if (!ev || !verifyEvent(ev)) return false;
        let v;
        try {
            v = JSON.parse(String(ev.content || 'null'));
        } catch {
            return false;
        }
        if (!v || String(v.kind) !== 'tree_vote_v1') return false;
        const by = String(ev.pubkey || '');
        return (
            String(v.ownerPub) === String(record.ownerPub || v.ownerPub) &&
            String(v.universeId) === String(record.universeId || v.universeId) &&
            (await this._verifyPow('tree_vote_v1', v.ownerPub, v.universeId, v.powBucket, by, v.powBits, v.powNonce))
        );
    },

    async countTreeVotesOnce({ ownerPub, universeId, max = 2500 } = {}) {
        /* The `#U` (uppercase, custom) tag is not indexed by stricter relays
         * (e.g. nos.lol / primal.net) and they answer with `bad req: unindexed
         * tag filter` while keeping the REQ open until eoseTimeout, which
         * snowballs into "too many concurrent REQs". The broad query (no
         * `#U`) returns the same data at slightly higher cost, so we just
         * use that. We still filter by `#m` (single-letter, NIP-12-style)
         * and validate `arbRoot` client-side.
         * Discover ranks many rows: share one feed query via `_loadMetricFeed`. */
        const broad = await this._loadMetricFeed('vote', Math.min(8000, max * 2));
        /* Dedupe per PUBKEY (keep newest), not per event id: the vote record
         * is replaceable, so different relays can return different versions of
         * the same voter's event, id-level dedupe double-counted those, and a
         * bot replaying old versions could inflate the tally. One pubkey, one
         * vote. */
        const byVoter = new Map();
        for (const ev of broad) {
            if (!hasArbRoot(ev, ownerPub, universeId)) continue;
            const pk = String((ev && ev.pubkey) || '');
            if (!pk) continue;
            const prev = byVoter.get(pk);
            if (!prev || (Number(ev.created_at) || 0) > (Number(prev.created_at) || 0)) byVoter.set(pk, ev);
        }
        let n = 0;
        for (const ev of byVoter.values()) {
            let o;
            try {
                o = JSON.parse(ev.content || 'null');
            } catch {
                continue;
            }
            if (await this.verifyTreeVote({ ...o, sig: ev })) n += Number(o.value) > 0 ? 1 : -1;
        }
        return n;
    },

    /**
     * Arcade game likes — same PoW + replaceable shape as tree votes, keyed by
     * synthetic arb root (`game` / gameId) and metric tag `a:gvote`.
     */
    async putGameVote({ pair, gameId, vote = true }) {
        const gid = String(gameId || '').trim();
        if (!gid || !pair?.pub) return;
        const ownerPub = 'game';
        const universeId = gid;
        const value = vote ? 1 : -1;
        const bucket = `vote:${value > 0 ? 'up' : 'down'}`;
        const pow = await this._solvePow(
            'game_vote_v1',
            ownerPub,
            universeId,
            bucket,
            pair.pub,
            this._powBits('game_vote_v1')
        );
        if (!pow?.powNonce) {
            throw new Error('game_vote_v1 PoW failed');
        }
        const payload = {
            kind: 'game_vote_v1',
            gameId: gid,
            ownerPub,
            universeId,
            value,
            powBucket: bucket,
            powBits: pow.powBits,
            powNonce: pow.powNonce,
            at: new Date().toISOString(),
        };
        const ev = await this._finalize(pair, {
            kind: KIND_APP_SIGNED_PAYLOAD,
            tags: [
                arbRootTag(ownerPub, universeId),
                ['m', this.metricKindName('gvote')],
                ['d', `gvote:${gid}:${pair.pub}`],
            ],
            content: JSON.stringify(payload),
        });
        await this._publish(ev);
    },

    async verifyGameVote(record) {
        const ev = record && record.sig && typeof record.sig === 'object' && record.sig.id ? record.sig : record;
        if (!ev || !verifyEvent(ev)) return false;
        let v;
        try {
            v = JSON.parse(String(ev.content || 'null'));
        } catch {
            return false;
        }
        if (!v || String(v.kind) !== 'game_vote_v1') return false;
        const by = String(ev.pubkey || '');
        const gid = String(v.gameId || record.gameId || '');
        const ownerPub = String(v.ownerPub || 'game');
        const universeId = String(v.universeId || gid);
        if (!gid || universeId !== gid) return false;
        return (
            String(v.gameId) === String(record.gameId || v.gameId) &&
            (await this._verifyPow(
                'game_vote_v1',
                ownerPub,
                universeId,
                v.powBucket,
                by,
                v.powBits,
                v.powNonce
            ))
        );
    },

    async countGameVotesOnce({ gameId, max = 2500 } = {}) {
        const gid = String(gameId || '').trim();
        if (!gid) return 0;
        const ownerPub = 'game';
        const broad = await this._query(
            {
                kinds: [KIND_APP_SIGNED_PAYLOAD],
                '#m': [this.metricKindName('gvote')],
                limit: Math.min(8000, max * 2),
            },
            QUERY_MS_LONG
        );
        const byVoter = new Map();
        for (const ev of broad) {
            if (!hasArbRoot(ev, ownerPub, gid)) continue;
            const pk = String((ev && ev.pubkey) || '');
            if (!pk) continue;
            const prev = byVoter.get(pk);
            if (!prev || (Number(ev.created_at) || 0) > (Number(prev.created_at) || 0)) byVoter.set(pk, ev);
        }
        let n = 0;
        for (const ev of byVoter.values()) {
            let o;
            try {
                o = JSON.parse(ev.content || 'null');
            } catch {
                continue;
            }
            if (await this.verifyGameVote({ ...o, gameId: gid, sig: ev })) {
                n += Number(o.value) > 0 ? 1 : -1;
            }
        }
        return n;
    },

    async putTreeFork({ pair, parentOwnerPub, parentUniverseId, forkOwnerPub, forkUniverseId }) {
        const parentPub = String(parentOwnerPub || '').trim();
        const parentId = String(parentUniverseId || '').trim();
        const childPub = String(forkOwnerPub || '').trim();
        const childId = String(forkUniverseId || '').trim();
        if (!parentPub || !parentId || !childPub || !childId) return;
        if (!pair?.priv || String(pair.pub) !== childPub) return;
        const bucket = `fork:${childPub}/${childId}`;
        const pow = await this._solvePow(
            'tree_fork_v1',
            parentPub,
            parentId,
            bucket,
            pair.pub,
            this._powBits('tree_fork_v1')
        );
        const payload = {
            kind: 'tree_fork_v1',
            parentOwnerPub: parentPub,
            parentUniverseId: parentId,
            forkOwnerPub: childPub,
            forkUniverseId: childId,
            powBucket: bucket,
            powBits: pow.powBits,
            powNonce: pow.powNonce,
            at: new Date().toISOString(),
        };
        const ev = await this._finalize(pair, {
            kind: KIND_APP_SIGNED_PAYLOAD,
            tags: [
                arbRootTag(parentPub, parentId),
                ['m', this.metricKindName('fork')],
                ['d', `fork:${parentPub}:${parentId}:${childPub}:${childId}`],
            ],
            content: JSON.stringify(payload),
        });
        await this._publish(ev);
        this._invalidateMetricFeedCache();
    },

    async verifyTreeFork(record) {
        const ev = record && record.sig && typeof record.sig === 'object' && record.sig.id ? record.sig : record;
        if (!ev || !verifyEvent(ev)) return false;
        let v;
        try {
            v = JSON.parse(String(ev.content || 'null'));
        } catch {
            return false;
        }
        if (!v || String(v.kind) !== 'tree_fork_v1') return false;
        const by = String(ev.pubkey || '');
        const parentPub = String(v.parentOwnerPub || record.parentOwnerPub || '');
        const parentId = String(v.parentUniverseId || record.parentUniverseId || '');
        const childPub = String(v.forkOwnerPub || record.forkOwnerPub || '');
        /* Signer must be the fork child owner — otherwise anyone can mint fork rows. */
        if (!childPub || by !== childPub) return false;
        return (
            parentPub &&
            parentId &&
            String(v.forkOwnerPub || '') === String(record.forkOwnerPub || v.forkOwnerPub) &&
            String(v.forkUniverseId || '') === String(record.forkUniverseId || v.forkUniverseId) &&
            (await this._verifyPow(
                'tree_fork_v1',
                parentPub,
                parentId,
                v.powBucket,
                by,
                v.powBits,
                v.powNonce
            ))
        );
    },

    async countTreeForksOnce({ ownerPub, universeId, max = 2500 } = {}) {
        const broad = await this._loadMetricFeed('fork', Math.min(8000, max * 2));
        /* Dedupe per fork CHILD (ownerPub/universeId of the fork): the record
         * is replaceable per child, so relay divergence or replays must not
         * count the same fork twice. */
        const byChild = new Set();
        let n = 0;
        for (const ev of broad) {
            if (!hasArbRoot(ev, ownerPub, universeId)) continue;
            let o;
            try {
                o = JSON.parse(ev.content || 'null');
            } catch {
                continue;
            }
            const childKey = `${String(o?.forkOwnerPub || '')}/${String(o?.forkUniverseId || '')}`;
            if (childKey === '/' || byChild.has(childKey)) continue;
            if (
                await this.verifyTreeFork({
                    ...o,
                    parentOwnerPub: ownerPub,
                    parentUniverseId: universeId,
                    sig: ev,
                })
            ) {
                byChild.add(childKey);
                n += 1;
            }
        }
        return n;
    },

    async putTreeReport({ pair, ownerPub, universeId, reason, note = '' }) {
        const bucket = `report:${String(reason || '')}`;
        const pow = await this._solvePow('tree_report_v1', ownerPub, universeId, bucket, pair.pub, this._powBits('tree_report_v1'));
        const payload = {
            kind: 'tree_report_v1',
            ownerPub: String(ownerPub),
            universeId: String(universeId),
            reason: String(reason || ''),
            note: truncateUtf8(String(note || ''), 4000),
            powBucket: bucket,
            powBits: pow.powBits,
            powNonce: pow.powNonce,
            at: new Date().toISOString()
        };
        const ev = await this._finalize(pair, {
            kind: KIND_APP_SIGNED_PAYLOAD,
            tags: [arbRootTag(ownerPub, universeId), ['m', this.metricKindName('report')]],
            content: JSON.stringify(payload)
        });
        await this._publish(ev);
    },

    async verifyTreeReport(record) {
        const ev = record && record.sig && typeof record.sig === 'object' && record.sig.id ? record.sig : record;
        if (!ev || !verifyEvent(ev)) return false;
        let v;
        try {
            v = JSON.parse(String(ev.content || 'null'));
        } catch {
            return false;
        }
        if (!v || String(v.kind) !== 'tree_report_v1') return false;
        const by = String(ev.pubkey || '');
        return (
            String(v.ownerPub) === String(record.ownerPub || v.ownerPub) &&
            String(v.universeId) === String(record.universeId || v.universeId) &&
            (await this._verifyPow('tree_report_v1', v.ownerPub, v.universeId, v.powBucket, by, v.powBits, v.powNonce))
        );
    },

    async listTreeReportsOnce({ ownerPub, universeId, max = 600 } = {}) {
        const evs = await this._query(
            {
                kinds: [KIND_APP_SIGNED_PAYLOAD],
                '#m': [this.metricKindName('report')],
                limit: Math.min(2000, max * 3)
            },
            QUERY_MS_LONG
        );
        const out = [];
        for (const ev of evs) {
            if (!hasArbRoot(ev, ownerPub, universeId)) continue;
            let o;
            try {
                o = JSON.parse(ev.content || 'null');
            } catch {
                continue;
            }
            /* Attach `by` from the VERIFIED event pubkey: downstream unique-
             * reporter aggregation (`computeReportSignalsFromRows`) dedupes by
             * this field, and without it every report was silently discarded
             * (the directory hide-on-reports signal never fired). */
            if (await this.verifyTreeReport({ ...o, sig: ev })) out.push({ ...o, by: String(ev.pubkey || '') });
            if (out.length >= max) break;
        }
        return out;
    },

    async countTreeReportsOnce({ ownerPub, universeId, daysWindow = 14, max = 1200 } = {}) {
        const rows = await this.listTreeReportsOnce({ ownerPub, universeId, max });
        const cutoff = Date.now() - Math.max(1, Number(daysWindow) || 14) * 86400000;
        let n = 0;
        for (const r of rows) {
            const t = Date.parse(String(r.at || ''));
            if (!Number.isFinite(t) || t < cutoff) continue;
            n++;
            if (n >= max) break;
        }
        return n;
    },

    async putTreeUrgentUserMessage({ pair, ownerPub, universeId, message, contactLine = '' }) {
        const bucket = 'urgent';
        const pow = await this._solvePow('tree_urgent_user_message_v1', ownerPub, universeId, bucket, pair.pub, this._powBits('tree_urgent_user_message_v1'));
        const payload = {
            kind: 'tree_urgent_user_message_v1',
            ownerPub: String(ownerPub),
            universeId: String(universeId),
            message: truncateUtf8(String(message || ''), 6000),
            contactLine: truncateUtf8(String(contactLine || ''), 400),
            powBucket: bucket,
            powBits: pow.powBits,
            powNonce: pow.powNonce,
            at: new Date().toISOString()
        };
        const ev = await this._finalize(pair, {
            kind: KIND_APP_SIGNED_PAYLOAD,
            tags: [arbRootTag(ownerPub, universeId), ['m', this.metricKindName('urgent')]],
            content: JSON.stringify(payload)
        });
        await this._publish(ev);
        return { ...payload, by: pair.pub, sig: ev };
    },

    async verifyTreeUrgentUserMessage(record) {
        const ev = record && record.sig && typeof record.sig === 'object' && record.sig.id ? record.sig : record;
        if (!ev || !verifyEvent(ev)) return false;
        let v;
        try {
            v = JSON.parse(String(ev.content || 'null'));
        } catch {
            return false;
        }
        if (!v || String(v.kind) !== 'tree_urgent_user_message_v1') return false;
        const by = String(ev.pubkey || '');
        return (
            String(v.ownerPub) === String(record.ownerPub || v.ownerPub) &&
            String(v.universeId) === String(record.universeId || v.universeId) &&
            (await this._verifyPow(
                'tree_urgent_user_message_v1',
                v.ownerPub,
                v.universeId,
                v.powBucket,
                by,
                v.powBits,
                v.powNonce
            ))
        );
    },

    async listTreeUrgentUserMessagesOnce({ ownerPub, universeId, max = 200 } = {}) {
        const evs = await this._query(
            {
                kinds: [KIND_APP_SIGNED_PAYLOAD],
                '#m': [this.metricKindName('urgent')],
                limit: Math.min(800, max * 4)
            },
            QUERY_MS_LONG
        );
        const out = [];
        for (const ev of evs) {
            if (!hasArbRoot(ev, ownerPub, universeId)) continue;
            let o;
            try {
                o = JSON.parse(ev.content || 'null');
            } catch {
                continue;
            }
            if (await this.verifyTreeUrgentUserMessage({ ...o, sig: ev })) out.push({ ...o, by: String(ev.pubkey || '') });
            if (out.length >= max) break;
        }
        return out;
    }
};
