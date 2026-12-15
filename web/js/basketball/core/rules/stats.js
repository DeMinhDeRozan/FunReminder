/* FunReminder Basketball V2 · core/rules/stats.js (Phase 06). Pure ES module: no DOM, no storage, no clock.
 *
 * Personal shooting records, aggregated per position and split into MANUAL (a drag the player aimed and powered,
 * no Easy correction applied) and ASSISTED (Shoot for me / Space / reduced-motion "Have a go", or a drag that Easy
 * aim correction changed). Each bucket: attempts, makes, perfect swishes, current streak, best streak.
 * Also per mode attempts/makes and the best COMPLETED Challenge score.
 *
 * Eligibility is decided at RELEASE time: the host binds { releaseId, mode, positionId, assisted, eligible } to the
 * release (tagRelease) and later feeds the single shot:result. Only that tag classifies the result, so changing the
 * mode, spot or assist setting afterwards cannot reclassify it. Not counted: results without a tag (preview /
 * solver simulations never reach here), cancelled / superseded results, ineligible tags (ban free play), a second
 * result for the same release, and anything that is not a shot (a direct "Just save it" never creates a release).
 *
 * Storage shape (versioned, compact): { v, pos: { id: { m: [a, k, p, s, b], a: [a, k, p, s, b] } }, mode: { id: [a, k] },
 * challenge: { best, rounds } } with arrays [attempts, makes, perfect, streak, bestStreak]. normalizeStats() accepts
 * anything (missing, older, hand-edited, wrong shape) and returns a valid object.
 */
export const STATS_VERSION = 1;
export const STATS_MODES = Object.freeze(['reminder', 'free', 'challenge', 'moving']);
export const STREAK_MILESTONES = Object.freeze([3, 5, 10, 15, 20]);
const IGNORED = new Set(['cancelled', 'superseded']);
const ID_RE = /^[a-z][a-z0-9_]{0,31}$/;
const MAX_COUNT = 1e9;

const blank = () => [0, 0, 0, 0, 0];
const count = v => (Number.isInteger(v) && v >= 0 && v <= MAX_COUNT ? v : 0);
function bucket(raw) {
    const b = blank();
    if (Array.isArray(raw)) for (let i = 0; i < 5; i++) b[i] = count(raw[i]);
    b[1] = Math.min(b[1], b[0]); b[2] = Math.min(b[2], b[1]);          // makes <= attempts, perfect <= makes
    b[3] = Math.min(b[3], b[1]); b[4] = Math.max(Math.min(b[4], b[1]), b[3]);
    return b;
}

export function emptyStats() { return { v: STATS_VERSION, pos: {}, mode: {}, challenge: { best: 0, rounds: 0 } }; }

/** a valid stats object from anything stored (unknown future versions are not trusted: start clean) */
export function normalizeStats(raw) {
    const s = emptyStats();
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || raw.v !== STATS_VERSION) return s;
    if (raw.pos && typeof raw.pos === 'object') {
        for (const id of Object.keys(raw.pos)) {
            if (!ID_RE.test(id)) continue;
            const p = raw.pos[id];
            if (!p || typeof p !== 'object') continue;
            s.pos[id] = { m: bucket(p.m), a: bucket(p.a) };
        }
    }
    if (raw.mode && typeof raw.mode === 'object') {
        for (const id of STATS_MODES) {
            const m = raw.mode[id];
            if (Array.isArray(m)) { const a = count(m[0]); s.mode[id] = [a, Math.min(count(m[1]), a)]; }
        }
    }
    if (raw.challenge && typeof raw.challenge === 'object') {
        s.challenge.best = count(raw.challenge.best); s.challenge.rounds = count(raw.challenge.rounds);
    }
    return s;
}

const hasRecords = x => Object.keys(x.pos).length > 0 || Object.keys(x.mode).length > 0 || x.challenge.rounds > 0;
/** true when a (normalized) stats object holds anything at all */
export function statsHaveRecords(raw) { return hasRecords(normalizeStats(raw)); }

/**
 * Fold a memory-only session (recorded before the saved history could be read) into that saved history.
 * Counts add up. A bucket the session never shot from keeps its stored streaks untouched. A session bucket that
 * never missed CONTINUES the stored streak; one that missed has its own current streak. Best streak = the longest
 * of stored best, session best and the continued streak. Challenge: best of both, rounds add up. Pure: no input is changed.
 */
export function mergeStats(storedRaw, sessionRaw) {
    const out = normalizeStats(storedRaw), add = normalizeStats(sessionRaw);
    for (const id of Object.keys(add.pos)) {
        const t = out.pos[id] || (out.pos[id] = { m: blank(), a: blank() });
        for (const k of ['m', 'a']) {
            const b = add.pos[id][k], o = t[k];
            if (!b[0]) continue;                                            // untouched this session: keep stored streaks
            const clean = b[1] === b[0];                                    // every session shot went in
            const cur = clean ? o[3] + b[3] : b[3];
            o[0] += b[0]; o[1] += b[1]; o[2] += b[2];
            o[3] = cur; o[4] = Math.max(o[4], b[4], cur);
            t[k] = bucket(o);
        }
    }
    for (const id of Object.keys(add.mode)) {
        const t = out.mode[id] || (out.mode[id] = [0, 0]);
        t[0] += add.mode[id][0]; t[1] += add.mode[id][1];
    }
    out.challenge.best = Math.max(out.challenge.best, add.challenge.best);
    out.challenge.rounds += add.challenge.rounds;
    return normalizeStats(out);
}

/**
 * @param {Object} [stored] a previously saved object (normalized here)
 * @param {{ save?: (obj) => void }} [io] called after every change with the compact object
 */
export function createStatsRecorder(stored, io = {}) {
    let s = normalizeStats(stored);
    const tags = new Map(), counted = new Set();
    const save = () => { try { if (io.save) io.save(JSON.parse(JSON.stringify(s))); } catch (e) {} };
    function bucketOf(positionId, assisted) {
        if (!s.pos[positionId]) s.pos[positionId] = { m: blank(), a: blank() };
        return s.pos[positionId][assisted ? 'a' : 'm'];
    }
    const api = {
        /** bind the classification to the release (call from the release event, before any result can arrive) */
        tagRelease(t) {
            if (!t || !Number.isInteger(t.releaseId) || t.releaseId <= 0) return false;
            if (tags.has(t.releaseId) || counted.has(t.releaseId)) return false;      // a release is tagged once
            tags.set(t.releaseId, Object.freeze({
                releaseId: t.releaseId,
                mode: STATS_MODES.includes(t.mode) ? t.mode : null,
                positionId: typeof t.positionId === 'string' && ID_RE.test(t.positionId) ? t.positionId : null,
                assisted: t.assisted === true,
                eligible: t.eligible === true
            }));
            return true;
        },
        tagOf(releaseId) { return tags.get(releaseId) || null; },
        /**
         * Feed one shot:result payload. @returns {{ status, tag?, streak?, milestone?, bestStreak? }}
         * status: 'counted' | 'untagged' | 'ignored' (cancelled/superseded) | 'ineligible' | 'duplicate'
         */
        record(p) {
            if (!p || typeof p !== 'object' || !Number.isInteger(p.releaseId)) return { status: 'untagged' };
            if (counted.has(p.releaseId)) return { status: 'duplicate' };
            const tag = tags.get(p.releaseId);
            if (!tag) return { status: 'untagged' };
            tags.delete(p.releaseId);                                           // one result per release, whatever it is
            counted.add(p.releaseId);
            if (IGNORED.has(p.reason)) return { status: 'ignored', tag };
            if (!tag.eligible || !tag.positionId || !tag.mode) return { status: 'ineligible', tag };
            const b = bucketOf(tag.positionId, tag.assisted), made = p.made === true;
            b[0]++;
            if (made) {
                b[1]++; b[3]++;
                if (p.perfectSwish === true) b[2]++;
                if (b[3] > b[4]) b[4] = b[3];
            } else b[3] = 0;
            const m = s.mode[tag.mode] || (s.mode[tag.mode] = [0, 0]);
            m[0]++; if (made) m[1]++;
            save();
            const newBest = made && b[3] === b[4] && b[4] > 1;
            return { status: 'counted', tag, made, streak: b[3], bestStreak: b[4], newBest,
                     milestone: made && STREAK_MILESTONES.includes(b[3]) ? b[3] : 0 };
        },
        /** a Challenge round that reached its final result (restarts and abandoned rounds never call this) */
        challengeFinished(score) {
            const sc = count(score);
            s.challenge.rounds++;
            const best = sc > s.challenge.best;
            if (best) s.challenge.best = sc;
            save();
            return { best, score: sc, previousBest: best ? null : s.challenge.best };
        },
        /** per position, manual and assisted, with derived percentages; positions in the order given */
        view(positionIds) {
            const one = b => ({ attempts: b[0], makes: b[1], perfect: b[2], streak: b[3], bestStreak: b[4],
                                pct: b[0] ? Math.round(1000 * b[1] / b[0]) / 10 : null });
            const rows = (positionIds || Object.keys(s.pos)).map(id => {
                const p = s.pos[id] || { m: blank(), a: blank() };
                return { positionId: id, manual: one(p.m), assisted: one(p.a) };
            });
            const tot = [0, 0];
            for (const id of Object.keys(s.pos)) for (const k of ['m', 'a']) { tot[0] += s.pos[id][k][0]; tot[1] += s.pos[id][k][1]; }
            return { rows, total: { attempts: tot[0], makes: tot[1], pct: tot[0] ? Math.round(1000 * tot[1] / tot[0]) / 10 : null },
                     challengeBest: s.challenge.best, challengeRounds: s.challenge.rounds };
        },
        /** replace with a freshly loaded object (e.g. storage became available later); pending tags are kept */
        load(stored) { s = normalizeStats(stored); return api; },
        snapshot() { return normalizeStats(JSON.parse(JSON.stringify(s))); },
        get pendingTags() { return tags.size; }
    };
    return api;
}

/**
 * The recorder bound to an outside store that may come up LATE (the page's data manager loads asynchronously) and
 * whose writes may fail. store: { ready() -> bool, load() -> raw, save(obj) (may throw) }.
 * Before the store is ready, records live in memory. On first use once it is ready (ensure(), or the next counted
 * change) the memory session is merged into the saved history IN MEMORY and that one snapshot is written; a stale
 * pre-merge copy is never written. A failing write keeps everything in memory; the next change writes it all.
 */
export function createStoredStats(store) {
    const ready = () => { try { return !!(store && store.ready()); } catch (e) { return false; } };
    const load = () => { try { return store.load(); } catch (e) { return null; } };
    let loaded = ready(), failed = false;
    const persist = v => { try { store.save(v); failed = false; } catch (e) { failed = true; } };
    const recorder = createStatsRecorder(loaded ? load() : null, {
        save: v => { if (!loaded) { ensure(); return; } persist(v); }
    });
    function ensure() {
        if (loaded || !ready()) return loaded;
        loaded = true;
        const mine = recorder.snapshot(), stored = load();
        if (!statsHaveRecords(mine)) { recorder.load(stored); return true; }
        recorder.load(mergeStats(stored, mine));                            // pending release tags survive load()
        persist(recorder.snapshot());
        return true;
    }
    return { recorder, ensure, get persistent() { return loaded; }, get writeFailed() { return failed; } };
}
