// Phase 06 · personal records: counted once, bound at release, assisted apart, versioned + persisted aggregates
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createStatsRecorder, normalizeStats, emptyStats, STATS_VERSION, STREAK_MILESTONES } from '../../web/js/basketball/core/rules/stats.js';
import { createShotLifecycle } from '../../web/js/basketball/core/shotLifecycle.js';
import { getPosition } from '../../web/js/basketball/core/positions.js';
import { releaseSpin, solvePosition } from '../../web/js/basketball/core/assist.js';

const tag = (releaseId, o = {}) => ({ releaseId, mode: 'free', positionId: 'ft', assisted: false, eligible: true, ...o });
const res = (releaseId, made, o = {}) => ({ releaseId, made, reason: made ? 'made' : 'floor', kind: made ? 'swish' : 'miss', perfectSwish: made, ...o });
const shot = (r, id, made, t = {}, p = {}) => { r.tagRelease(tag(id, t)); return r.record(res(id, made, p)); };

test('a completed result counts once; duplicates, untagged (preview/solver) and cancelled/superseded never count', () => {
    const r = createStatsRecorder();
    assert.equal(shot(r, 1, true).status, 'counted');
    assert.equal(r.record(res(1, true)).status, 'duplicate', 'the same result again');
    assert.equal(r.tagRelease(tag(1)), false, 'a counted release cannot be re-tagged');
    assert.equal(r.record(res(99, true)).status, 'untagged', 'a simulation never tagged by a release');
    r.tagRelease(tag(2)); assert.equal(r.record(res(2, false, { reason: 'cancelled' })).status, 'ignored');
    assert.equal(r.record(res(2, true)).status, 'duplicate', 'a cancelled release cannot be counted later');
    r.tagRelease(tag(3)); assert.equal(r.record(res(3, false, { reason: 'superseded' })).status, 'ignored');
    assert.equal(r.pendingTags, 0);
    const v = r.view(['ft']).rows[0].manual;
    assert.deepEqual([v.attempts, v.makes, v.perfect], [1, 1, 1]);
});

test('ineligible releases (ban free play) and bad tags are not recorded', () => {
    const r = createStatsRecorder();
    assert.equal(shot(r, 1, true, { eligible: false }).status, 'ineligible');
    assert.equal(shot(r, 2, true, { positionId: null }).status, 'ineligible');
    assert.equal(shot(r, 3, true, { mode: 'nonsense' }).status, 'ineligible');
    assert.equal(r.tagRelease({ releaseId: 0 }), false); assert.equal(r.tagRelease(null), false);
    assert.equal(r.view().total.attempts, 0);
});

test('assisted / automatic attempts are kept apart from manual records', () => {
    const r = createStatsRecorder();
    shot(r, 1, true); shot(r, 2, false); shot(r, 3, true, { assisted: true }); shot(r, 4, true, { assisted: true });
    const row = r.view(['ft']).rows[0];
    assert.deepEqual([row.manual.attempts, row.manual.makes, row.manual.pct], [2, 1, 50]);
    assert.deepEqual([row.assisted.attempts, row.assisted.makes, row.assisted.bestStreak], [2, 2, 2]);
    assert.deepEqual(r.snapshot().mode.free, [4, 3]);
});

test('the release tag decides: changing mode / spot / assist after release cannot reclassify', () => {
    const r = createStatsRecorder();
    r.tagRelease(tag(7, { mode: 'challenge', positionId: 'logo', assisted: false }));
    const t = r.tagOf(7);
    assert.ok(Object.isFrozen(t));
    assert.throws(() => { t.positionId = 'ft'; });
    assert.equal(r.tagRelease(tag(7, { positionId: 'ft', assisted: true })), false, 'a second tag for the same release is refused');
    const out = r.record(res(7, true));
    assert.equal(out.tag.positionId, 'logo'); assert.equal(out.tag.mode, 'challenge');
    assert.equal(r.view(['logo']).rows[0].manual.makes, 1); assert.equal(r.view(['ft']).rows[0].manual.attempts, 0);
});

test('streaks: current and best per bucket, milestones, a miss resets', () => {
    const r = createStatsRecorder();
    const outs = [];
    for (let i = 1; i <= 6; i++) outs.push(shot(r, i, true));
    assert.deepEqual(outs.map(o => o.streak), [1, 2, 3, 4, 5, 6]);
    assert.deepEqual(outs.map(o => o.milestone), [0, 0, 3, 0, 5, 0]);
    assert.ok(STREAK_MILESTONES.includes(3));
    shot(r, 7, false);
    const b = shot(r, 8, true);
    assert.equal(b.streak, 1); assert.equal(b.bestStreak, 6);
    const m = r.view(['ft']).rows[0].manual;
    assert.deepEqual([m.streak, m.bestStreak, m.attempts, m.makes], [1, 6, 8, 7]);
});

test('Challenge: only a completed round updates the best; restarts and abandoned rounds do not', () => {
    const r = createStatsRecorder();
    assert.equal(r.view().challengeBest, 0);
    assert.equal(r.challengeFinished(7).best, true);
    assert.equal(r.challengeFinished(5).best, false);
    assert.equal(r.challengeFinished(9).best, true);
    const v = r.view(); assert.equal(v.challengeBest, 9); assert.equal(v.challengeRounds, 3);
});

test('persistence: versioned compact object, save on change, reload gives the same records', () => {
    const saved = [];
    const r = createStatsRecorder(null, { save: v => saved.push(v) });
    shot(r, 1, true); shot(r, 2, false, { assisted: true, positionId: 'three_top' }); r.challengeFinished(4);
    assert.equal(saved.length, 3, 'one save per counted change');
    const last = saved.at(-1);
    assert.equal(last.v, STATS_VERSION);
    assert.ok(JSON.stringify(last).length < 400, 'compact');
    const again = createStatsRecorder(JSON.parse(JSON.stringify(last)));
    assert.deepEqual(again.view(['ft', 'three_top']), r.view(['ft', 'three_top']));
    // a reloaded page starts its release ids at 1 again: still counted (dedupe is per page)
    assert.equal(shot(again, 1, true).status, 'counted');
    assert.equal(again.view(['ft']).rows[0].manual.attempts, 2);
    // a failing store never breaks play
    const broken = createStatsRecorder(null, { save: () => { throw new Error('quota'); } });
    assert.equal(shot(broken, 1, true).status, 'counted');
});

test('normalizeStats: missing, foreign, older/newer versions and hand-edited values become valid', () => {
    assert.deepEqual(normalizeStats(undefined), emptyStats());
    assert.deepEqual(normalizeStats('x'), emptyStats());
    assert.deepEqual(normalizeStats({ v: 99, pos: { ft: { m: [5, 5, 5, 5, 5] } } }), emptyStats(), 'unknown version: start clean');
    const n = normalizeStats({ v: STATS_VERSION, pos: { ft: { m: [3, 9, 9, -1, 2.5], a: 'no' }, 'Bad Id!': { m: [1, 1] }, __proto__x: {} },
                              mode: { free: [2, 5], other: [1, 1] }, challenge: { best: -3, rounds: 'x' } });
    assert.deepEqual(n.pos.ft.m, [3, 3, 3, 0, 0]); assert.deepEqual(n.pos.ft.a, [0, 0, 0, 0, 0]);
    assert.ok(!('Bad Id!' in n.pos));
    assert.deepEqual(n.mode, { free: [2, 2] });
    assert.deepEqual(n.challenge, { best: 0, rounds: 0 });
    const empty = createStatsRecorder().view(['ft']);
    assert.equal(empty.total.pct, null); assert.equal(empty.rows[0].manual.pct, null, 'zero attempts: no percentage');
});

test('with the real lifecycle: superseded and cancelled releases drop their tags, completed ones count once', () => {
    const ft = getPosition('ft'), sol = solvePosition(ft, undefined, releaseSpin);
    const lc = createShotLifecycle(), r = createStatsRecorder(), statuses = [];
    lc.on('shot:release', e => r.tagRelease(tag(e.releaseId, { assisted: e.assistUsed })));
    lc.on('shot:result', p => statuses.push(r.record(p).status));
    const go = (assistUsed) => lc.release({ position: 'ft', velocity: sol.velocity, angularVelocity: releaseSpin(sol.velocity), assistUsed });
    go(false); lc.frame(0.2); go(true);                       // #1 superseded
    for (let i = 0; i < 60; i++) lc.frame(0.1);               // #2 made
    go(false); lc.frame(0.1); lc.resolveNow('cancelled');     // #3 cancelled
    go(false); for (let i = 0; i < 60; i++) lc.frame(0.1);    // #4 made
    assert.deepEqual(statuses, ['ignored', 'counted', 'ignored', 'counted']);
    const row = r.view(['ft']).rows[0];
    assert.deepEqual([row.manual.attempts, row.assisted.attempts], [1, 1]);
    assert.equal(r.pendingTags, 0);
});

// ---- Phase 07 opening fix: late store adoption merges in memory first ----
import { mergeStats, statsHaveRecords, createStoredStats } from '../../web/js/basketball/core/rules/stats.js';

test('mergeStats: counts add, untouched buckets keep stored streaks, clean sessions continue the streak', () => {
    const stored = { v: STATS_VERSION, pos: { ft: { m: [10, 7, 2, 4, 6], a: [3, 3, 1, 3, 3] }, logo: { m: [2, 1, 0, 1, 1] } },
                     mode: { free: [15, 11] }, challenge: { best: 8, rounds: 2 } };
    const session = { v: STATS_VERSION, pos: { ft: { m: [3, 3, 1, 3, 3], a: [0, 0, 0, 0, 0] }, three_top: { m: [2, 1, 0, 0, 1] } },
                      mode: { free: [5, 4] }, challenge: { best: 5, rounds: 1 } };
    const frozen = JSON.stringify(stored);
    const m = mergeStats(stored, session);
    assert.equal(JSON.stringify(stored), frozen, 'pure');
    assert.deepEqual(m.pos.ft.m, [13, 10, 3, 7, 7], 'clean session continues the stored streak of 4 by 3');
    assert.deepEqual(m.pos.ft.a, [3, 3, 1, 3, 3], 'bucket untouched this session keeps its stored streaks');
    assert.deepEqual(m.pos.logo.m, [2, 1, 0, 1, 1]);
    assert.deepEqual(m.pos.three_top.m, [2, 1, 0, 0, 1], 'a session that missed has its own streak');
    assert.deepEqual(m.mode.free, [20, 15]);
    assert.deepEqual(m.challenge, { best: 8, rounds: 3 });
    assert.equal(statsHaveRecords(emptyStats()), false); assert.equal(statsHaveRecords(session), true);
});

/* the controller's real adoption path (classic/hoopMode.js uses createStoredStats with the page's store) */
function controller(store) {
    const c = createStoredStats(store);
    return { rec: c.recorder, ensure: () => c.ensure(), get failed() { return c.writeFailed; } };
}
function fakeStore(initial) {
    let data = initial ? JSON.stringify(initial) : null, ready = false, failing = false, writes = 0;
    return { ready: () => ready, load: () => (data ? JSON.parse(data) : null),
             save: v => { if (failing) throw new Error('quota'); writes++; data = JSON.stringify(v); },
             up() { ready = true; }, fail(on) { failing = on; }, get writes() { return writes; }, get data() { return data && JSON.parse(data); } };
}

test('late store: saved history is adopted with the in-memory shots, written once, never overwritten by a stale copy', () => {
    const saved = { v: STATS_VERSION, pos: { ft: { m: [10, 8, 3, 5, 6], a: [4, 4, 2, 4, 4] } }, mode: { free: [14, 12] }, challenge: { best: 9, rounds: 2 } };
    const st = fakeStore(saved), c = controller(st);
    shot(c.rec, 1, true); shot(c.rec, 2, true);                    // memory only: store not up yet
    assert.equal(st.writes, 0);
    c.rec.tagRelease(tag(3));                                       // a shot in flight while the store comes up
    st.up();
    assert.equal(c.rec.record(res(3, true)).status, 'counted');     // its save triggers adoption
    assert.equal(st.writes, 1, 'one authoritative write');
    assert.deepEqual(st.data.pos.ft.m, [13, 11, 6, 8, 8], 'saved 10/8 + session 3/3, streak 5 continued to 8');
    assert.deepEqual(st.data.pos.ft.a, [4, 4, 2, 4, 4], 'assisted bucket untouched: stored streaks kept');
    assert.equal(st.data.challenge.best, 9);
    // later shots write the merged state, not a stale one
    shot(c.rec, 4, false);
    assert.deepEqual(st.data.pos.ft.m, [14, 11, 6, 0, 8]);
    // reload: a fresh controller sees exactly the stored history
    const again = controller(st);
    assert.deepEqual(again.rec.snapshot(), st.data);
});

test('late store with nothing recorded in memory just adopts the history; a failing write keeps the records', () => {
    const saved = { v: STATS_VERSION, pos: { logo: { m: [2, 1, 0, 1, 1], a: [0, 0, 0, 0, 0] } }, mode: {}, challenge: { best: 3, rounds: 1 } };
    const st = fakeStore(saved), c = controller(st);
    st.up(); c.ensure();
    assert.equal(st.writes, 0, 'no write needed');
    assert.deepEqual(c.rec.snapshot().pos.logo.m, [2, 1, 0, 1, 1]);
    st.fail(true);
    shot(c.rec, 1, true, { positionId: 'logo' });
    assert.equal(c.failed, true);
    assert.deepEqual(c.rec.snapshot().pos.logo.m, [3, 2, 1, 2, 2], 'kept in memory');
    st.fail(false);
    shot(c.rec, 2, true, { positionId: 'logo' });
    assert.equal(c.failed, false);
    assert.deepEqual(st.data.pos.logo.m, [4, 3, 2, 3, 3], 'the next write carries everything');
    // failing write during adoption: records stay, retried on the next change
    const st2 = fakeStore(saved), c2 = controller(st2);
    shot(c2.rec, 1, true, { positionId: 'logo' }); st2.up(); st2.fail(true); c2.ensure();
    assert.equal(c2.failed, true); assert.deepEqual(c2.rec.snapshot().pos.logo.m, [3, 2, 1, 2, 2]);
    st2.fail(false); shot(c2.rec, 2, false, { positionId: 'logo' });
    assert.deepEqual(st2.data.pos.logo.m, [4, 2, 1, 0, 2]);
});

test('lifecycle firstReleaseId: a second court never reuses an id, so its shots still count', () => {
    assert.throws(() => createShotLifecycle({ firstReleaseId: 0 }));
    assert.throws(() => createShotLifecycle({ firstReleaseId: 1.5 }));
    const ft = getPosition('ft'), sol = solvePosition(ft, undefined, releaseSpin), r = createStatsRecorder(), out = [];
    for (const base of [undefined, 1e6 + 1]) {
        const lc = createShotLifecycle(base ? { firstReleaseId: base } : {});
        lc.on('shot:release', e => r.tagRelease(tag(e.releaseId)));
        lc.on('shot:result', p => out.push([p.releaseId, r.record(p).status]));
        lc.release({ position: 'ft', velocity: sol.velocity, angularVelocity: releaseSpin(sol.velocity) });
        for (let i = 0; i < 60; i++) lc.frame(0.1);
    }
    assert.deepEqual(out, [[1, 'counted'], [1e6 + 1, 'counted']]);
});
