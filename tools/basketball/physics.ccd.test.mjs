// Phase 02B · continuous collision: rim tube (9 mm), backboard (30 mm), floor; constructed and seeded cases
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as Ph from '../../web/js/basketball/core/physics.js';
import { createCourtColliders } from '../../web/js/basketball/core/colliders.js';
import { RIM, BACKBOARD } from '../../web/js/basketball/core/courtSpec.js';
import { near, rng, range, unitVec, refTorusDist, refBoxDist } from './_helpers.mjs';

const DT = 1 / 240, R = 0.12;
const STRAIGHT = Ph.createPhysicsParams({ gravity: 0, airDensity: 0 });          // straight lines: known geometry
const SKIN = STRAIGHT.solver.sweepSkin, CSKIN = STRAIGHT.solver.contactSkin;
const only = (...ids) => createCourtColliders().filter(c => ids.includes(c.id));
const rimWorld = () => Ph.createWorld(STRAIGHT, only('rim'));
const boardWorld = () => Ph.createWorld(STRAIGHT, only('backboard'));
const RC = RIM.centre, MAJ = RIM.majorRadius, TUBE = RIM.tubeRadius, HIT = TUBE + R;   // 0.129
const F = BACKBOARD.faceX;

test('rim: constructed grazing hit at 25 m/s where neither step endpoint overlaps', () => {
    const rho = MAJ - HIT + 0.002;                       // 2 mm overlap at closest approach
    const a = { x: rho, y: RC.y + 0.06, z: 0 }, v = { x: 0, y: -25, z: 0 };
    const b = { x: rho, y: a.y - 25 * DT, z: 0 };
    assert.ok(refTorusDist(a, RC, MAJ) > HIT && refTorusDist(b, RC, MAJ) > HIT, 'endpoints are clear');
    const s = Ph.createBallState(a, v), ev = [];
    Ph.step(s, rimWorld(), DT, ev);
    assert.equal(ev.length, 1); assert.equal(ev[0].colliderId, 'rim'); assert.equal(ev[0].kind, 'impact');
    const hHit = Math.sqrt((HIT + SKIN) ** 2 - (MAJ - rho) ** 2);
    near(ev[0].t, (0.06 - hHit) / 25, 1e-9, 'time of impact');
    assert.ok(ev[0].normal.x < 0 && ev[0].normal.y > 0, 'pushed inward and up');
    assert.ok(s.v.y > -25 && refTorusDist(s.p, RC, MAJ) >= HIT - 1e-9);
});

test('rim: neighbouring genuine miss (2 mm clearance) is untouched; clean swish through the opening', () => {
    const rho = MAJ - HIT - 0.002;
    const s = Ph.createBallState({ x: rho, y: RC.y + 0.06, z: 0 }, { x: 0, y: -25, z: 0 }), ev = [];
    Ph.step(s, rimWorld(), DT, ev);
    assert.equal(ev.length, 0); assert.deepEqual(s.v, { x: 0, y: -25, z: 0 });
    near(s.p.y, RC.y + 0.06 - 25 * DT, 1e-12);
    const c = Ph.createBallState({ x: 0, y: RC.y + 1, z: 0 }, { x: 0, y: -25, z: 0 }), e2 = [];
    for (let i = 0; i < 20; i++) Ph.step(c, rimWorld(), DT, e2);
    assert.equal(e2.length, 0); assert.ok(c.p.y < RC.y - 0.5);
});

test('backboard: thin-board edge graze at 25 m/s with clear endpoints; neighbouring miss', () => {
    const y = BACKBOARD.bottomY - (R - 0.002);
    const reach = Math.sqrt(R * R - (R - 0.002) ** 2);   // 21.8 mm either side of the 30 mm board
    const a = { x: F + reach + 0.01, y, z: 0 }, b = { x: a.x - 25 * DT, y, z: 0 };
    assert.ok(refBoxDist(a, BACKBOARD.min, BACKBOARD.max) > R && refBoxDist(b, BACKBOARD.min, BACKBOARD.max) > R);
    assert.ok(b.x < BACKBOARD.backX - reach, 'the step would pass right through the board');
    const s = Ph.createBallState(a, { x: -25, y: 0, z: 0 }), ev = [];
    Ph.step(s, boardWorld(), DT, ev);
    assert.equal(ev.length, 1); assert.equal(ev[0].colliderId, 'backboard');
    const dx = Math.sqrt((R + SKIN) ** 2 - (R - 0.002) ** 2);
    near(ev[0].normal.x, dx / (R + SKIN), 1e-6); near(ev[0].normal.y, -(R - 0.002) / (R + SKIN), 1e-6);   // rounded front-bottom edge
    // a bottom-edge graze deflects the ball DOWN and it carries on under the board (correct physics)
    assert.ok(s.v.y < -5 && s.v.x < -20, 'deflected downward, still travelling');
    assert.ok(refBoxDist(s.p, BACKBOARD.min, BACKBOARD.max) >= R - 1e-9, 'never inside the board');
    const m = Ph.createBallState({ x: a.x, y: BACKBOARD.bottomY - R - 0.002, z: 0 }, { x: -25, y: 0, z: 0 }), e2 = [];
    Ph.step(m, boardWorld(), DT, e2);
    assert.equal(e2.length, 0); assert.ok(m.p.x < BACKBOARD.backX);
});

test('backboard: rounded corner contact normal and a 25 m/s face hit with exact restitution', () => {
    const s = Ph.createBallState({ x: F + 0.3, y: BACKBOARD.bottomY - 0.05, z: BACKBOARD.max.z + 0.05 }, { x: -25, y: 0, z: 0 }), ev = [];
    for (let i = 0; i < 3 && !ev.length; i++) Ph.step(s, boardWorld(), DT, ev);
    assert.equal(ev.length, 1);
    const dx = Math.sqrt((R + SKIN) ** 2 - 2 * 0.05 ** 2), L = R + SKIN;
    near(ev[0].normal.x, dx / L, 1e-6); near(ev[0].normal.y, -0.05 / L, 1e-6); near(ev[0].normal.z, 0.05 / L, 1e-6);
    const f = Ph.createBallState({ x: F + 0.5, y: 3.3, z: 0 }, { x: -25, y: 0, z: 0 }), e2 = [];
    for (let i = 0; i < 10; i++) Ph.step(f, boardWorld(), DT, e2);
    assert.equal(e2.length, 1); near(e2[0].approachSpeed, 25, 1e-9);
    near(f.v.x, 25 * STRAIGHT.contact.backboard.restitution, 1e-9); near(f.v.y, 0, 1e-12);
});

test('floor: 25 m/s impact time and no penetration', () => {
    const w = Ph.createWorld(Ph.createPhysicsParams({ airDensity: 0 }), only('floor'));
    const s = Ph.createBallState({ x: 0, y: 1, z: 0 }, { x: 0, y: -25, z: 0 }), ev = [];
    let minY = Infinity;
    for (let i = 0; i < 20; i++) { Ph.step(s, w, DT, ev); minY = Math.min(minY, s.p.y); }
    const d = 1 - R - SKIN, tHit = (-25 + Math.sqrt(625 + 2 * 9.81 * d)) / 9.81;
    near(ev[0].t, tHit, 1e-9); assert.ok(minY >= R - 1e-9);
});

/* seeded straight-line sweeps vs an independent reference (dense sampling + bisection on the reference distance) */
function sweepCase(refDist, world, start, dir, speed, L) {
    const T = L / speed, N = 20000, pAt = s => ({ x: start.x + dir.x * speed * s, y: start.y + dir.y * speed * s, z: start.z + dir.z * speed * s });
    let dmin = Infinity, tEarly = Infinity, tRef = Infinity, prev = 0;
    const cross = (lo, hi, th) => { for (let j = 0; j < 80; j++) { const mid = (lo + hi) / 2; if (refDist(pAt(mid)) - R <= th) hi = mid; else lo = mid; } return hi; };
    for (let k = 0; k <= N; k++) {
        const s = T * k / N, d = refDist(pAt(s)) - R;
        dmin = Math.min(dmin, d);
        if (tEarly === Infinity && d <= CSKIN) tEarly = cross(prev, s, CSKIN);
        if (tRef === Infinity && d <= SKIN) tRef = cross(prev, s, SKIN);
        prev = s;
    }
    const st = Ph.createBallState(start, { x: dir.x * speed, y: dir.y * speed, z: dir.z * speed }), ev = [];
    let pen = Infinity;
    while (st.t < T) { Ph.step(st, world, DT, ev); pen = Math.min(pen, refDist(st.p) - R); }
    return { dmin, tEarly, tRef, ev, pen };
}

function runSeeded(t, label, seed, cases, targetFn, refDist, world) {
    const r = rng(seed);
    let hits = 0, misses = 0, ambiguous = 0, worstDt = 0, minPen = Infinity, n = 0;
    while (n < cases) {
        const tgt = targetFn(r), dir = unitVec(r), speed = range(r, 1, 25);
        const start = { x: tgt.x - dir.x * 0.6, y: tgt.y - dir.y * 0.6, z: tgt.z - dir.z * 0.6 };
        if (refDist(start) - R < 0.01) continue;
        n++;
        const c = sweepCase(refDist, world(), start, dir, speed, 1.2);
        minPen = Math.min(minPen, c.pen);
        if (Math.abs(c.dmin - SKIN) < 2e-4) { ambiguous++; continue; }
        if (c.dmin < SKIN) {
            hits++;
            assert.ok(c.ev.length >= 1, `${label} seed ${seed} case ${n}: expected a hit (dmin ${c.dmin}) at ${speed.toFixed(2)} m/s`);
            // contact is registered while the gap is inside the skin band [sweepSkin, contactSkin]
            const te = c.ev[0].t;
            assert.ok(te >= c.tEarly - 1e-9 && te <= c.tRef + 1e-9, `${label} case ${n}: impact at ${te}, band [${c.tEarly}, ${c.tRef}]`);
            worstDt = Math.max(worstDt, c.tRef - te);
        } else {
            misses++;
            assert.equal(c.ev.length, 0, `${label} seed ${seed} case ${n}: expected a miss (dmin ${c.dmin})`);
        }
    }
    assert.ok(minPen >= -SKIN - 1e-9, `${label}: penetration ${minPen}`);   // bounded transient overlap (concave re-contact)
    t.diagnostic(`${label}: seed ${seed}, ${cases} paths at 1–25 m/s: ${hits} hits, ${misses} misses, ${ambiguous} within ±0.2 mm skipped; ` +
        `impact never later than the reference, at most ${worstDt.toExponential(2)} s early (skin band); deepest end-of-step overlap ${(-Math.min(0, minPen)).toExponential(2)} m`);
}

test('seeded sweep: rim tube vs reference', (t) => {
    runSeeded(t, 'rim', 20261210, 400, r => {
        const a = range(r, 0, 2 * Math.PI), rho = MAJ + range(r, -0.2, 0.2);
        return { x: RC.x + rho * Math.cos(a), y: RC.y + range(r, -0.18, 0.18), z: RC.z + rho * Math.sin(a) };
    }, p => refTorusDist(p, RC, MAJ) - TUBE, rimWorld);
});

test('seeded sweep: backboard (faces, edges, corners) vs reference', (t) => {
    runSeeded(t, 'backboard', 4242, 400, r => ({
        x: range(r, BACKBOARD.backX - 0.17, F + 0.17), y: range(r, BACKBOARD.bottomY - 0.17, BACKBOARD.topY + 0.17), z: range(r, -1.07, 1.07)
    }), p => refBoxDist(p, BACKBOARD.min, BACKBOARD.max), boardWorld);
});
