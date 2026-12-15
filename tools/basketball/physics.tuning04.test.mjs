// Phase 04: tuned-coefficient pins and a court-wide seeded fuzz on the production step (1/240 s).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorld, createBallState, step, createPhysicsParams } from '../../web/js/basketball/core/physics.js';
import { createCourtColliders, signedDistance } from '../../web/js/basketball/core/colliders.js';
import { PHYSICS_DEFAULTS, BALL, BACKBOARD, COURT } from '../../web/js/basketball/core/courtSpec.js';
import { POSITIONS, getPosition } from '../../web/js/basketball/core/positions.js';
import { solvePosition, launchVelocity, aimDirection, simulateShot, releaseSpin } from '../../web/js/basketball/core/assist.js';
import { createScorer, scorerBegin, scorerStep } from '../../web/js/basketball/core/scoring.js';
import { rng, range, envelopeShot, finiteState } from './_helpers.mjs';
import { createShotLifecycle, LIFECYCLE_DEFAULTS } from '../../web/js/basketball/core/shotLifecycle.js';

const R = BALL.radius, DT = 1 / 240;

test('Phase 04 floor restitution 0.79: 1.80 m drop rebounds inside FIBA 2026 (underside 1.035–1.085 m = top 1.275–1.325 m)', () => {
    assert.equal(PHYSICS_DEFAULTS.contact.floor.restitution, 0.79);
    const w = createWorld(undefined, createCourtColliders()), s = createBallState({ x: 3, y: 1.80 + R, z: 3 }, { x: 0, y: 0, z: 0 });
    let up = false, top = null;
    for (let i = 0; i < 240 * 3 && top === null; i++) {
        step(s, w, DT, null);
        if (s.v.y > 0) up = true; else if (up) top = s.p.y + R;
    }
    assert.ok(top - 2 * R >= 1.035 && top - 2 * R <= 1.085, 'rebound underside ' + (top - 2 * R));
});

test('physics is one parameter set: rim/board/net unchanged by Phase 04, timestep stays 1/240 s', () => {
    assert.equal(PHYSICS_DEFAULTS.fixedTimestep, 1 / 240);
    assert.deepEqual({ ...PHYSICS_DEFAULTS.contact.rim }, { restitution: 0.60, friction: 0.30 });
    assert.deepEqual({ ...PHYSICS_DEFAULTS.contact.backboard }, { restitution: 0.70, friction: 0.25 });
    assert.equal(PHYSICS_DEFAULTS.net.linearDamping, 3.0);
    for (const k of ['difficulty', 'difficultyId', 'aimCorrection', 'previewFraction'])
        assert.throws(() => createPhysicsParams({ [k]: 1 }));
});

test('unassisted shot tolerance does not shrink: speed window around the solved make at ft and three_top', () => {
    // measured in Phase 04 (measure04.mjs --spin 3): ft 2.65 %, three_top 1.95 % (zero spin: 2.45 / 1.90)
    const win = id => {
        const pos = getPosition(id), sol = solvePosition(pos, undefined, releaseSpin);   // gameplay: release spin on
        assert.ok(sol, id + ' solvable');
        const made = f => simulateShot(pos.release, launchVelocity(pos.release, sol.angleDeg, sol.speed * (1 + f)), { spin: releaseSpin }).made;
        let a = 0, b = 0;
        while (a > -0.06 && made(a - 0.0005)) a -= 0.0005;
        while (b < 0.06 && made(b + 0.0005)) b += 0.0005;
        return (b - a) * 100;
    };
    assert.ok(win('ft') >= 2.3, 'ft window');
    assert.ok(win('three_top') >= 1.8, 'three_top window');
});

/* Reachable input envelope (Classic): release = any registered spot, or a retry origin (any playable floor point
   at a registered release height: inside the court, ≥ 1.2 m from the rim axis, in front of the board); elevation 25–70°
   (every angleRangeDeg); speed 2–30 m/s (covers the pull mapping's low end 0.6·s* and high end 1.3·s* = 28.66 m/s at
   full court); azimuth 0 (Classic is in-plane) or ±10° (Easy correction / future 3D); spin random ±30 rad/s.
   Checked every step: p, v, ω, q finite; end-of-step overlap with every solid (bounded penetration, not a proof that no
   path tunnels: the swept tests in physics.ccd.test.mjs cover that); exactly one scorer result within 8 s. */
function runFuzz(shots, label) {
    const w = createWorld(undefined, createCourtColliders({ walls: true })), solids = w.colliders.filter(c => c.type !== 'dampingVolume');
    const n = { x: 0, y: 0, z: 0 };
    let worstPen = 0, latest = 0;
    shots.forEach(({ rel, v, w: spin }, i) => {
        const s = createBallState(rel, v, spin), sc = scorerBegin(createScorer(), 1), ev = [];
        let res = null, count = 0;
        for (let k = 0; k < 240 * 8 + 1; k++) {
            const from = ev.length;
            step(s, w, DT, ev);
            assert.ok(finiteState(s), label + ' finite #' + i);
            for (const c of solids) worstPen = Math.max(worstPen, R - signedDistance(c, s.p, n));
            const r = scorerStep(sc, s.pPrev, s.p, s.t - DT, s.t, ev, from, ev.length);
            if (r) { if (!res) res = r; count++; }
            if (res) break;
        }
        assert.ok(res, label + ' #' + i + ' resolved within 8 s');
        assert.equal(count, 1);
        latest = Math.max(latest, res.t);
    });
    assert.ok(worstPen < 1e-3, label + ' deepest end-of-step overlap ' + worstPen);
    assert.ok(latest < 8);
}

test('envelope fuzz (2000 seeded shots, walls on): finite p/v/ω/q, bounded overlap, one result < 8 s', () => {
    const rnd = rng(4042026), shots = [];
    for (let i = 0; i < 2000; i++) shots.push(envelopeShot(rnd));
    runFuzz(shots, 'envelope');
});

test('targeted long-shot fuzz: perturbations around the solved logo and full-court makes', () => {
    const rnd = rng(26120410), shots = [];
    for (const id of ['logo', 'full_court']) {
        const pos = getPosition(id), sol = solvePosition(pos);
        for (let i = 0; i < 150; i++) {
            const v = launchVelocity(pos.release, sol.angleDeg + range(rnd, -3, 3), sol.speed * (1 + range(rnd, -0.05, 0.3)));
            const az = range(rnd, -2, 2) * Math.PI / 180, c = Math.cos(az), sn = Math.sin(az);
            shots.push({ rel: { ...pos.release }, v: { x: v.x * c + v.z * sn, y: v.y, z: -v.x * sn + v.z * c }, w: { x: 0, y: 0, z: 0 } });
        }
    }
    runFuzz(shots, 'long');
});

test('every registered position is still makeable unassisted after the tuning', () => {
    for (const p of POSITIONS) assert.ok(solvePosition(p), p.id);
});

/* ---------- result deadline (Phase 04 decision 1): exactly one result per release by 8 s of SIMULATION time ----------
   Physical sleep is NOT required (FIBA-level bounce + hardwood rolling can outlast 8 s); the lifecycle timeout is the
   backstop. Wall-clock time is not guaranteed (hidden-tab pauses, bounded catch-up). */
test('lifecycle deadline: a shot the scorer can never resolve gets exactly one timeout result at 8 s (± one step)', () => {
    assert.equal(LIFECYCLE_DEFAULTS.timeout, 8);
    const lc = createShotLifecycle({ world: createWorld(undefined, []) });      // no floor, no hoop: never scorable
    const results = [], settled = [];
    lc.on('shot:result', p => results.push(p)); lc.on('shot:settled', p => settled.push(p));
    lc.release({ point: { x: 8, y: 2, z: 0 }, velocity: { x: 3, y: 6, z: 0 } });
    for (let i = 0; i < 60 * 10; i++) lc.frame(1 / 60);
    assert.equal(results.length, 1);
    assert.equal(results[0].reason, 'timeout'); assert.equal(results[0].made, false);
    assert.ok(results[0].t >= 8 - 1e-9 && results[0].t <= 8 + DT + 1e-9, 'timeout at ' + results[0].t);
    assert.equal(settled.length, 0, 'a falling ball is not reported settled just because the result came');
});

test('lifecycle deadline: ordinary scorer results arrive before 8 s and only once (11 positions, solved shots)', () => {
    for (const p of POSITIONS) {
        const lc = createShotLifecycle(), results = [];
        lc.on('shot:result', r => results.push(r));
        const sol = solvePosition(p);
        lc.release({ position: p.id, velocity: sol.velocity });
        for (let i = 0; i < 60 * 10; i++) lc.frame(1 / 60);
        assert.equal(results.length, 1, p.id);
        assert.ok(results[0].made && results[0].t < 8, p.id + ' ' + results[0].t);
    }
});
