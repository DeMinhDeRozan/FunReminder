// Phase 05 · game modes: Challenge round accounting, Moving Hoop geometry, Perfect Swish classification
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createChallengeRound, CHALLENGE } from '../../web/js/basketball/core/rules/challenge.js';
import { createMovingHoop, hoopTrack, bindHoopWorld, restoreHoopWorld, MOVING_HOOP } from '../../web/js/basketball/core/movingHoop.js';
import { createShotLifecycle } from '../../web/js/basketball/core/shotLifecycle.js';
import { createWorld } from '../../web/js/basketball/core/physics.js';
import { createCourtColliders } from '../../web/js/basketball/core/colliders.js';
import { createScorer, scorerBegin, scorerStep, SCORING_GEOMETRY } from '../../web/js/basketball/core/scoring.js';
import { POSITIONS, getPosition, CATEGORIES } from '../../web/js/basketball/core/positions.js';
import { RIM, PHYSICS_DEFAULTS } from '../../web/js/basketball/core/courtSpec.js';
import { releaseSpin, solvePosition, solveMovingShot, rimPlaneTime, simulateShot, launchVelocity } from '../../web/js/basketball/core/assist.js';
import { createPreview } from '../../web/js/basketball/classic/aim.js';

const DT = PHYSICS_DEFAULTS.fixedTimestep;
const res = (releaseId, made, extra = {}) => ({ releaseId, made, kind: made ? 'swish' : 'miss', reason: made ? 'made' : 'floor',
    points: made ? 2 : 0, perfectSwish: made, ...extra });
const axisOf = pos => ({ x: pos.release.x - RIM.centre.x, z: pos.release.z - RIM.centre.z });
const courtWorld = () => bindHoopWorld(createWorld(undefined, createCourtColliders({ walls: true })));
const byId = (w, id) => w.colliders.find(c => c.id === id);

/** run one release through the real lifecycle on `world`; returns every shot:result payload it emitted */
function runShot(world, o) {
    const lc = createShotLifecycle({ world });
    const results = [];
    lc.on('shot:result', p => results.push(p));
    lc.release(o);
    for (let i = 0; i < 120 && !results.length; i++) lc.frame(0.1);
    for (let i = 0; i < 20; i++) lc.frame(0.1);               // keep simulating: no second result may appear
    return results;
}

/* ---------------- Challenge ---------------- */
test('challenge: ten completed releases, position points, final result, restart', () => {
    const r = createChallengeRound();
    assert.equal(r.shots, CHALLENGE.shots); assert.equal(r.shots, 10);
    const pts = [2, 0, 3, 1, 0, 2, 2, 3, 0, 2];
    pts.forEach((p, i) => assert.equal(r.record(res(i + 1, p > 0, { points: p, perfectSwish: p === 3 })), 'counted'));
    assert.equal(r.attempts, 10); assert.equal(r.done, true); assert.equal(r.remaining, 0);
    assert.equal(r.score, 15); assert.equal(r.makes, 7); assert.equal(r.perfect, 2); assert.equal(r.best, 15);
    assert.equal(r.record(res(11, true)), 'done');            // nothing after the final result
    assert.equal(r.score, 15);
    const s = r.summary(); assert.ok(Object.isFrozen(s)); assert.deepEqual({ ...s }, { shots: 10, attempts: 10, makes: 7, score: 15, perfect: 2, done: true, best: 15 });
    r.restart();
    assert.equal(r.attempts, 0); assert.equal(r.score, 0); assert.equal(r.done, false); assert.equal(r.best, 15); assert.equal(r.round, 1);
    assert.equal(r.record(res(1, true)), 'counted', 'a new round counts its own release ids');
});

test('challenge: cancelled and superseded releases, duplicates and junk are never counted', () => {
    const r = createChallengeRound();
    assert.equal(r.record(res(1, false, { reason: 'cancelled' })), 'ignored');
    assert.equal(r.record(res(2, false, { reason: 'superseded' })), 'ignored');
    assert.equal(r.record(null), 'ignored'); assert.equal(r.record({}), 'ignored');
    assert.equal(r.record(res(3, true)), 'counted');
    assert.equal(r.record(res(3, true)), 'duplicate');
    assert.equal(r.record(res(4, false, { reason: 'timeout' })), 'counted', 'a timeout is a completed release (a miss)');
    assert.equal(r.attempts, 2); assert.equal(r.score, 2);
    assert.equal(r.record(res(5, false, { points: 3 })), 'counted');
    assert.equal(r.score, 2, 'a miss never scores, whatever the payload says');
    assert.throws(() => createChallengeRound({ shots: 0 }));
});

test('challenge with the real lifecycle: a superseded release is ignored, each completed one counted once', () => {
    const ft = getPosition('ft'), sol = solvePosition(ft, undefined, releaseSpin);
    const lc = createShotLifecycle({ world: courtWorld() }), r = createChallengeRound();
    const outcomes = [];
    lc.on('shot:result', p => outcomes.push(r.record(p)));
    lc.release({ position: 'ft', velocity: sol.velocity, angularVelocity: releaseSpin(sol.velocity) });
    lc.frame(0.2);
    lc.release({ position: 'ft', velocity: sol.velocity, angularVelocity: releaseSpin(sol.velocity) });   // supersedes #1
    for (let i = 0; i < 60; i++) lc.frame(0.1);
    lc.release({ position: 'ft', velocity: { x: 3, y: 3, z: 0 } });                                       // a miss
    for (let i = 0; i < 100; i++) lc.frame(0.1);
    lc.resolveNow('cancelled');                                                                           // nothing live: no-op
    assert.deepEqual(outcomes, ['ignored', 'counted', 'counted']);
    assert.equal(r.attempts, 2); assert.equal(r.makes, 1); assert.equal(r.score, CATEGORIES[ft.category].points);
});

/* ---------------- Moving Hoop geometry ---------------- */
test('moving hoop: deterministic horizontal oscillation from simulation time only', () => {
    const h = createMovingHoop({ axis: { x: 3, z: 4 } });
    assert.ok(Object.isFrozen(h)); assert.equal(h.amplitude, MOVING_HOOP.amplitude); assert.equal(h.period, MOVING_HOOP.period);
    assert.deepEqual(h.axis, { x: 0.6, z: 0.8 });
    for (const t of [0, 0.3, 1.25, 2.5, 3.75, 17.1]) {
        const o = h.offsetAt(t), s = MOVING_HOOP.amplitude * Math.sin(2 * Math.PI * t / MOVING_HOOP.period);
        assert.ok(Math.abs(o.x - 0.6 * s) < 1e-12 && Math.abs(o.z - 0.8 * s) < 1e-12);
        assert.deepEqual(h.offsetAt(t), createMovingHoop({ axis: { x: 3, z: 4 } }).offsetAt(t), 'same time, same pose');
    }
    assert.ok(Math.abs(h.along(MOVING_HOOP.period / 4) - MOVING_HOOP.amplitude) < 1e-12);
    assert.throws(() => createMovingHoop({ axis: { x: 0, z: 0 } }));
    assert.throws(() => hoopTrack(h, NaN));
});

test('moving hoop: rim, board and net move together; pose + velocity·dt lands exactly on the next pose', () => {
    const w = courtWorld(), base = courtWorld();
    const h = createMovingHoop({ axis: axisOf(getPosition('ft')) });
    for (const t of [0, 0.4, 1.3, 2.6, 4.1]) {
        h.pose(w, t);
        const o = h.offsetAt(t), rim = byId(w, 'rim'), bd = byId(w, 'backboard'), net = byId(w, 'net');
        assert.ok(Math.abs(rim.centre.x - (byId(base, 'rim').centre.x + o.x)) < 1e-12 && Math.abs(rim.centre.z - (byId(base, 'rim').centre.z + o.z)) < 1e-12);
        assert.ok(Math.abs(bd.min.x - (byId(base, 'backboard').min.x + o.x)) < 1e-12 && Math.abs(bd.max.z - (byId(base, 'backboard').max.z + o.z)) < 1e-12);
        assert.ok(Math.abs(net.centre.x - (byId(base, 'net').centre.x + o.x)) < 1e-12 && Math.abs(net.centre.z - (byId(base, 'net').centre.z + o.z)) < 1e-12);
        assert.equal(rim.centre.y, RIM.centre.y); assert.equal(bd.min.y, byId(base, 'backboard').min.y);
        for (const c of [rim, bd, net]) assert.deepEqual(c.velocity, rim.velocity, 'one kinematic velocity for the assembly');
        assert.equal(rim.velocity.y, 0);
        const next = h.offsetAt(t + DT);
        assert.ok(Math.abs(rim.centre.x + rim.velocity.x * DT - (byId(base, 'rim').centre.x + next.x)) < 1e-12);
        assert.ok(Math.abs(rim.centre.z + rim.velocity.z * DT - (byId(base, 'rim').centre.z + next.z)) < 1e-12);
        assert.equal(byId(w, 'floor').velocity.x, 0, 'the floor never moves');
    }
    restoreHoopWorld(w);
    assert.deepEqual(byId(w, 'rim').centre, byId(base, 'rim').centre); assert.deepEqual(byId(w, 'rim').velocity, { x: 0, y: 0, z: 0 });
    assert.deepEqual(byId(w, 'backboard').min, byId(base, 'backboard').min);
});

test('moving hoop: the scorer measures the opening where the hoop is', () => {
    const h = createMovingHoop({ axis: { x: 1, z: 0 } }), tr = hoopTrack(h, MOVING_HOOP.period / 4);   // displaced +0.5 m in x
    const drop = (x, track) => {
        const sc = scorerBegin(createScorer(), 1, track);
        const pts = [], Y = SCORING_GEOMETRY.planeY;
        for (let i = 0; i <= 40; i++) pts.push({ x, y: Y + 0.3 - i * 0.02, z: RIM.centre.z });
        for (let i = 1; i < pts.length; i++) { const r = scorerStep(sc, pts[i - 1], pts[i], (i - 1) * DT, i * DT, [], 0, 0); if (r) return r; }
        return null;
    };
    const atNew = RIM.centre.x + 0.5;
    assert.equal(drop(atNew, tr)?.made, true, 'straight down through the displaced opening: made');
    assert.equal(drop(RIM.centre.x, tr), null, 'straight down where the hoop USED to be: no entry, no make');
    assert.equal(drop(RIM.centre.x, null)?.made, true, 'fixed hoop unchanged');
    assert.throws(() => scorerBegin(createScorer(), 1, { offsetAt: 3 }));
});

test('moving hoop: make at the displaced hoop, miss at its former location (real lifecycle, moving colliders)', () => {
    for (const id of ['ft', 'elbow_left', 'three_top']) {
        const pos = getPosition(id), h = createMovingHoop({ axis: axisOf(pos) });
        // release phase chosen so that the FIXED-hoop make arrives when the hoop is at full displacement
        const fixed = solvePosition(pos, undefined, releaseSpin);
        const T = rimPlaneTime(pos.release, fixed.velocity, undefined, releaseSpin);
        const t0 = ((3 * MOVING_HOOP.period / 4 - T) % MOVING_HOOP.period + MOVING_HOOP.period) % MOVING_HOOP.period;   // hoop 0.5 m AWAY from the shooter
        assert.ok(Math.abs(Math.abs(h.along(t0 + T)) - MOVING_HOOP.amplitude) < 1e-9);
        const m = solveMovingShot(pos.release, pos, hoopTrack(h, t0), undefined, releaseSpin);
        assert.ok(m, id + ': a moving make exists');
        assert.ok(Math.hypot(m.offset.x, m.offset.z) > 0.3, id + ': the hoop is well away from home at arrival');
        const w = courtWorld();
        const made = runShot(w, { position: id, velocity: m.velocity, angularVelocity: releaseSpin(m.velocity), hoop: hoopTrack(h, t0) });
        assert.equal(made.length, 1, 'exactly one result'); assert.equal(made[0].made, true, id + ': made at the displaced hoop');
        // the fixed-hoop make (aimed where the hoop was) against the same moving hoop: a miss
        const miss = runShot(courtWorld(), { position: id, velocity: fixed.velocity, angularVelocity: releaseSpin(fixed.velocity), hoop: hoopTrack(h, t0) });
        assert.equal(miss.length, 1); assert.equal(miss[0].made, false, id + ': miss at the former location');
    }
});

test('moving hoop: replay, lifecycle and preview agree step for step (future poses)', () => {
    const pos = getPosition('mid_range'), h = createMovingHoop({ axis: axisOf(pos) }), t0 = 1.9;
    const m = solveMovingShot(pos.release, pos, hoopTrack(h, t0), undefined, releaseSpin);
    assert.ok(m);
    const replay = simulateShot(pos.release, m.velocity, { spin: releaseSpin, track: hoopTrack(h, t0) });
    const life = runShot(courtWorld(), { position: pos.id, velocity: m.velocity, angularVelocity: releaseSpin(m.velocity), hoop: hoopTrack(h, t0) })[0];
    assert.equal(replay.made, true); assert.equal(life.made, true);
    assert.equal(replay.kind, life.kind); assert.ok(Math.abs(replay.t - life.t) < 1e-9, 'same make time');
    // preview with the track reproduces the lifecycle positions and puts the world back at the release pose
    const w = courtWorld(); h.pose(w, t0);
    const before = { ...byId(w, 'rim').centre };
    const path = createPreview(w, releaseSpin).path(pos.release, m.velocity, 1, hoopTrack(h, t0));
    assert.deepEqual(byId(w, 'rim').centre, before, 'preview restores the pose');
    const lc = createShotLifecycle({ world: courtWorld() }), seen = [];
    lc.release({ position: pos.id, velocity: m.velocity, angularVelocity: releaseSpin(m.velocity), hoop: hoopTrack(h, t0) });
    for (let i = 0; i < 400; i++) { lc.frame(DT); seen.push({ ...lc.state.p, t: lc.state.t }); }
    let compared = 0;
    for (const p of path.points.slice(1)) {
        const q = seen.find(s => Math.abs(s.t - p.t) < 1e-9);
        if (!q) continue;
        compared++;
        assert.ok(Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z) < 1e-12, 'preview point at t=' + p.t.toFixed(4));
    }
    assert.ok(compared > 50, 'compared ' + compared + ' points');
});

test('moving hoop: the solver finds a replayed make for every position at many phases', () => {
    let ok = 0, n = 0;
    for (const pos of POSITIONS) {
        const h = createMovingHoop({ axis: axisOf(pos) });
        for (const t0 of [0, 1.1, 2.3, 3.6]) {
            n++;
            const m = solveMovingShot(pos.release, pos, hoopTrack(h, t0), undefined, releaseSpin);
            if (m && m.result.made) ok++;
        }
    }
    assert.equal(ok, n, ok + '/' + n);
});

/* ---------------- Perfect Swish ---------------- */
test('perfect swish: flag only on a make with zero rim and zero board contacts; one result per release', () => {
    const found = {};
    for (const pos of POSITIONS) {
        const sol = solvePosition(pos, undefined, releaseSpin);
        for (let f = 0.97; f <= 1.03 && Object.keys(found).length < 4; f += 0.0025) {
            const v = launchVelocity(pos.release, sol.angleDeg, sol.speed * f);
            const r = simulateShot(pos.release, v, { spin: releaseSpin });
            const k = r.made ? r.kind : 'miss';
            if (!found[k]) found[k] = { pos, v };
        }
    }
    assert.deepEqual(Object.keys(found).sort(), ['bank', 'miss', 'rim-in', 'swish']);
    for (const [kind, { pos, v }] of Object.entries(found)) {
        const out = runShot(courtWorld(), { position: pos.id, velocity: v, angularVelocity: releaseSpin(v) });
        assert.equal(out.length, 1, kind + ': one result');
        const p = out[0];
        assert.equal(p.kind, kind);
        assert.equal(p.perfectSwish, p.made && p.rimContacts === 0 && p.boardContacts === 0);
        assert.equal(p.perfectSwish, kind === 'swish', kind);
        if (kind === 'bank') assert.ok(p.boardContacts > 0);
        if (kind === 'rim-in') assert.ok(p.rimContacts > 0 && p.boardContacts === 0);
        assert.equal(p.points, p.made ? CATEGORIES[pos.category].points : 0, 'points unchanged by the flag');
    }
});
