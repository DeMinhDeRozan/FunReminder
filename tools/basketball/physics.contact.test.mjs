// Phase 02B · contact response, rolling, sleep, events, multi-ball, moving colliders, seeded fuzz
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as Ph from '../../web/js/basketball/core/physics.js';
import { createCourtColliders, signedDistance } from '../../web/js/basketball/core/colliders.js';
import { RIM, BACKBOARD } from '../../web/js/basketball/core/courtSpec.js';
import { near, rng, range, energy, stateJSON } from './_helpers.mjs';

const DT = 1 / 240, R = 0.12;
const floorOnly = P => Ph.createWorld(P, createCourtColliders().filter(c => c.id === 'floor'));
/* contact-point tangential velocity on the floor: v + ω × r with r = (0, -R, 0) -> (vx + ωz·R, vz - ωx·R) */
const floorSlip = s => ({ x: s.v.x + s.w.z * R, z: s.v.z - s.w.x * R });
const NO_AIR = { airDensity: 0, airSpinDamping: 0 };

/* FIBA Official Basketball Rules 2026, Equipment §2.4: dropped from 1.800 m (ball underside), rebound 1.035–1.085 m
   measured to the underside; with this ball (r = 0.120 m) that is 1.275–1.325 m to the TOP of the ball. */
test('FIBA 2026 drop-bounce: underside dropped from 1.80 m rebounds 1.035–1.085 m (underside)', (t) => {
    const w = Ph.createWorld(), P = w.params;
    const s = Ph.createBallState({ x: 5, y: 1.80 + R, z: 3 }), ev = [];   // centre = 1.92 m
    let top = 0, after = false;
    for (let i = 0; i < 240 * 4; i++) {
        Ph.step(s, w, DT, ev);
        if (ev.length) after = true;
        if (after) { if (s.p.y + R > top) top = s.p.y + R; if (s.v.y < 0) break; }
    }
    assert.equal(ev[0].colliderId, 'floor'); assert.equal(ev[0].kind, 'impact');
    t.diagnostic(`drop 1.80 m (ball bottom), floor e=${P.contact.floor.restitution} μ=${P.contact.floor.friction}, Cd=${P.dragCoefficient}: ` +
        `impact ${ev[0].approachSpeed.toFixed(3)} m/s, rebound top of ball ${top.toFixed(4)} m (underside ${(top - 2 * R).toFixed(4)} m, FIBA 2026 1.035–1.085)`);
    assert.ok(top - 2 * R >= 1.035 && top - 2 * R <= 1.085);
});

test('impact friction: a non-spinning oblique bounce loses horizontal speed and gains forward (rolling-sense) spin', () => {
    const w = floorOnly(Ph.createPhysicsParams({ airDensity: 0 })), ev = [];
    const s = Ph.createBallState({ x: 0, y: 0.3, z: 0 }, { x: 3, y: -3, z: 0 });
    while (!ev.length) Ph.step(s, w, DT, ev);
    assert.ok(s.v.x < 3 && s.v.x > 0); assert.ok(s.w.z < 0, 'travelling +x, friction spins it about -z (forward roll)');
    near(s.w.x, 0, 1e-12); near(s.w.y, 0, 1e-12);
    assert.ok(Math.abs(floorSlip(s).x) < 3, 'contact-point slip reduced');
    assert.ok(ev[0].tangentialSpeed > 2.9 && ev[0].impulse > 0);
});

test('backspin checks up: a shot toward -x with backspin (about -z) loses more horizontal speed on the bounce', () => {
    const w = floorOnly(Ph.createPhysicsParams({ airDensity: 0 }));
    const bounce = wz => { const s = Ph.createBallState({ x: 0, y: 0.3, z: 0 }, { x: -4, y: -4, z: 0 }, { x: 0, y: 0, z: wz }), ev = []; while (!ev.length) Ph.step(s, w, DT, ev); return s; };
    const plain = bounce(0), back = bounce(-25);
    assert.ok(Math.abs(back.v.x) < Math.abs(plain.v.x) - 0.3, `backspin ${back.v.x} vs plain ${plain.v.x}`);
    assert.ok(back.w.z > -25, 'friction eats the backspin');
});

test('passive impacts never add energy (floor, board, rim)', () => {
    const w = Ph.createWorld(Ph.createPhysicsParams({ airDensity: 0 })), P = w.params, r = rng(99);
    for (let k = 0; k < 200; k++) {
        const s = Ph.createBallState({ x: range(r, -0.6, 0.6), y: range(r, 3.2, 4.0), z: range(r, -0.6, 0.6) },
            { x: range(r, -6, 6), y: range(r, -8, 2), z: range(r, -6, 6) }, { x: range(r, -30, 30), y: range(r, -30, 30), z: range(r, -30, 30) });
        for (let i = 0; i < 240; i++) {
            const e0 = energy(P, s), ev = [];
            Ph.step(s, w, DT, ev);
            assert.ok(energy(P, s) <= e0 + 1e-6, `case ${k} step ${i}: +${energy(P, s) - e0} J`);
        }
    }
});

test('sliding -> rolling: contact-point slip goes to ~0, v ≈ v0/(1+k) (shell), spin matches', (t) => {
    const w = floorOnly(Ph.createPhysicsParams(NO_AIR));
    const s = Ph.createBallState({ x: 0, y: R, z: 0 }, { x: 3, y: 0, z: 0 }), P = w.params;
    let tRoll = -1, vRollAt = 0;
    for (let i = 0; i < 240 * 2; i++) { Ph.step(s, w, DT); if (tRoll < 0 && Math.abs(floorSlip(s).x) < 1e-6) { tRoll = s.t; vRollAt = s.v.x; } }
    assert.ok(tRoll > 0, 'reached rolling');
    assert.ok(Math.abs(floorSlip(s).x) < 1e-9);
    near(s.v.x, -s.w.z * R, 1e-9);
    const vNoLoss = 3 / (1 + 2 / 3), crrg = P.rollingResistance * 9.81;
    assert.ok(vRollAt <= vNoLoss && vRollAt >= vNoLoss - crrg * tRoll - 1e-3, `v at rolling onset ${vRollAt}`);
    near(s.v.x, vRollAt - crrg * (s.t - tRoll), 1e-6, 'pure rolling decelerates at c_rr·g');
    t.diagnostic(`sliding 3 m/s -> rolling after ${tRoll.toFixed(3)} s at ${vRollAt.toFixed(4)} m/s (no-loss value ${vNoLoss}); v(2 s) = ${s.v.x.toFixed(4)}`);
});

test('rolling is not stopped artificially: without air, rolling resistance alone gives v(10 s) = v0 - c_rr·g·10', () => {
    const P = Ph.createPhysicsParams(NO_AIR), w = floorOnly(P);
    const s = Ph.createBallState({ x: 0, y: R, z: 0 }, { x: 3, y: 0, z: 0 }, { x: 0, y: 0, z: -3 / R });
    for (let i = 0; i < 2400; i++) Ph.step(s, w, DT);
    near(s.v.x, 3 - P.rollingResistance * 9.81 * 10, 1e-6);
    assert.equal(s.sleeping, false);
});

test('supported sleep: a slow roll stops by friction and sleeps; the ball at its apex stays awake', (t) => {
    const w = Ph.createWorld(Ph.createPhysicsParams({ airDensity: 0 }));
    const s = Ph.createBallState({ x: 5, y: R, z: 0 }, { x: 0.3, y: 0, z: 0 }, { x: 0, y: 0, z: -0.3 / R });
    let tSleep = -1;
    for (let i = 0; i < 240 * 5; i++) { Ph.step(s, w, DT); if (s.sleeping) { tSleep = s.t; break; } }
    assert.ok(tSleep > 0); near(s.p.y, R, 2e-4);
    t.diagnostic(`0.3 m/s roll: stopped and slept at t = ${tSleep.toFixed(3)} s`);
    const before = JSON.stringify(s); Ph.step(s, w, DT); assert.equal(JSON.stringify({ ...s, t: 0 }), JSON.stringify({ ...JSON.parse(before), t: 0 }));
    // apex: speed below the sleep threshold, but nothing supports it
    const a = Ph.createBallState({ x: 5, y: 1.5, z: 0 }, { x: 0, y: 2, z: 0 });
    let slowSteps = 0;
    for (let i = 0; i < 100; i++) { Ph.step(a, w, DT); if (Math.hypot(a.v.x, a.v.y, a.v.z) < 0.02) slowSteps++; assert.equal(a.sleeping, false); }
    assert.ok(slowSteps >= 1, 'test really passed through a slow apex');
});

test('resting contact emits one "contact" record, not a fresh impact every step', () => {
    const w = Ph.createWorld(), ev = [];
    const s = Ph.createBallState({ x: 4, y: R, z: 1 });
    for (let i = 0; i < 480; i++) Ph.step(s, w, DT, ev);
    assert.equal(ev.length, 1); assert.equal(ev[0].kind, 'contact'); assert.equal(ev[0].colliderId, 'floor');
    assert.ok(s.sleeping);
});

test('events: chronological, frozen, §14.2 fields, never mutated by later steps', () => {
    const w = Ph.createWorld(), ev = [];
    const s = Ph.createBallState({ x: 0.5, y: 4.5, z: 0.1 }, { x: -1.5, y: 0, z: 0 }, { x: 0, y: 0, z: -10 });
    for (let i = 0; i < 240 * 3; i++) Ph.step(s, w, DT, ev);
    assert.ok(ev.length >= 3);
    const frozenCopy = JSON.stringify(ev);
    for (let i = 0; i < 240; i++) Ph.step(s, w, DT, ev);
    assert.equal(JSON.stringify(ev.slice(0, JSON.parse(frozenCopy).length)), frozenCopy);
    for (let i = 1; i < ev.length; i++) assert.ok(ev[i].t >= ev[i - 1].t);
    for (const e of ev) {
        assert.ok(Object.isFrozen(e) && Object.isFrozen(e.point) && Object.isFrozen(e.normal));
        assert.deepEqual(Object.keys(e).sort(), ['approachSpeed', 'colliderId', 'impulse', 'kind', 'normal', 'point', 'surface', 't', 'tangentialSpeed']);
        assert.ok(['impact', 'contact'].includes(e.kind)); near(Math.hypot(e.normal.x, e.normal.y, e.normal.z), 1, 1e-9);
    }
});

test('two balls in one world: independent contact history, retained events unchanged', () => {
    const w = Ph.createWorld();
    const a = Ph.createBallState({ x: 3, y: R, z: 0 }), b = Ph.createBallState({ x: 0.05, y: 4, z: 0 }, { x: -0.5, y: 0, z: 0 });
    const ea = [], eb = [];
    for (let i = 0; i < 120; i++) { Ph.step(a, w, DT, ea); Ph.step(b, w, DT, eb); }
    assert.equal(ea.length, 1); assert.equal(a.contacts.floor, true);
    assert.notEqual(b.contacts.floor, true);
    const keep = JSON.stringify(ea);
    for (let i = 0; i < 480; i++) Ph.step(b, w, DT, eb);
    assert.ok(eb.length >= 2 && eb.some(e => e.colliderId !== 'floor'));
    assert.equal(JSON.stringify(ea), keep);
    assert.notEqual(a.contacts, b.contacts);
});

test('moving collider: relative contact velocity (a paddle at 2 m/s launches a resting ball at (1+e)·2)', () => {
    const P = Ph.createPhysicsParams({ gravity: 0, airDensity: 0 });
    const paddle = { id: 'paddle', type: 'box', surface: 'backboard', min: { x: -0.2, y: 0, z: -1 }, max: { x: 0, y: 1, z: 1 },
                     velocity: { x: 2, y: 0, z: 0 }, material: { restitution: 0.7, friction: 0 } };
    const w = Ph.createWorld(P, [paddle]), s = Ph.createBallState({ x: 0.3, y: 0.5, z: 0 }), ev = [];
    for (let i = 0; i < 60; i++) { Ph.step(s, w, DT, ev); paddle.min.x += 2 * DT; paddle.max.x += 2 * DT; }
    assert.equal(ev.length, 1); near(ev[0].approachSpeed, 2, 1e-9);
    near(s.v.x, 2 * 1.7, 1e-9);
});

test('wedged between rim and backboard: near-simultaneous contacts are deterministic, no penetration, no overflow', (t) => {
    const run = () => {
        const w = Ph.createWorld(), s = Ph.createBallState({ x: BACKBOARD.faceX + R + 0.001, y: 3.6, z: 0 }), ev = [];
        let pen = Infinity; const n = { x: 0, y: 0, z: 0 };
        for (let i = 0; i < 240 * 6; i++) {
            Ph.step(s, w, DT, ev);
            for (const c of w.colliders) if (c.type !== 'dampingVolume') pen = Math.min(pen, signedDistance(c, s.p, n) - R);
        }
        return { s, ev, pen };
    };
    const A = run(), B = run();
    assert.equal(JSON.stringify(A.ev), JSON.stringify(B.ev)); assert.equal(stateJSON(A.s), stateJSON(B.s));
    assert.ok(A.ev.some(e => e.colliderId === 'rim') && A.ev.some(e => e.colliderId === 'backboard'));
    assert.ok(A.pen >= -1e-6, `penetration ${A.pen}`); assert.equal(A.s.overflowSteps, 0);
    t.diagnostic(`wedge: ${A.ev.length} events, final y ${A.s.p.y.toFixed(4)} m, sleeping ${A.s.sleeping}, deepest overlap ${(-Math.min(0, A.pen)).toExponential(2)} m`);
});

test('seeded fuzz: random shots at the hoop stay finite, out of every solid, energy-monotone, chronological', (t) => {
    const SEED = 20261210, CASES = 150, SECONDS = 12;
    const w = Ph.createWorld(Ph.createPhysicsParams(), createCourtColliders({ walls: true })), P = w.params, r = rng(SEED);
    const solids = w.colliders.filter(c => c.type !== 'dampingVolume'), n = { x: 0, y: 0, z: 0 };
    let settled = 0, moving = 0, maxGain = 0, deepest = 0, events = 0, rimHits = 0;
    for (let k = 0; k < CASES; k++) {
        const p = { x: range(r, 0.5, 9), y: range(r, 2.0, 2.6), z: range(r, -5, 5) };
        const toRim = Math.atan2(-p.z, -p.x) + range(r, -0.06, 0.06), ang = range(r, 35, 65) * Math.PI / 180, sp = range(r, 5, 12);
        const v = { x: sp * Math.cos(ang) * Math.cos(toRim), y: sp * Math.sin(ang), z: sp * Math.cos(ang) * Math.sin(toRim) };
        const s = Ph.createBallState(p, v, { x: range(r, -30, 30), y: range(r, -30, 30), z: range(r, -30, 30) }), ev = [];
        for (let i = 0; i < 240 * SECONDS; i++) {
            const e0 = energy(P, s);
            Ph.step(s, w, DT, ev);
            const gain = energy(P, s) - e0;
            if (gain > maxGain) maxGain = gain;
            assert.ok(Number.isFinite(s.p.x + s.p.y + s.p.z + s.v.x + s.v.y + s.v.z + s.w.x + s.w.y + s.w.z), `case ${k}: NaN`);
            for (const c of solids) { const d = signedDistance(c, s.p, n) - R; if (d < deepest) deepest = d; }
        }
        for (let i = 1; i < ev.length; i++) assert.ok(ev[i].t >= ev[i - 1].t, `case ${k}: events out of order`);
        assert.equal(s.overflowSteps, 0, `case ${k}: segment overflow`);
        near(Math.hypot(s.q.x, s.q.y, s.q.z, s.q.w), 1, 1e-9);
        if (s.sleeping) settled++; else moving++;
        events += ev.length; rimHits += ev.filter(e => e.colliderId === 'rim').length;
    }
    t.diagnostic(`fuzz seed ${SEED}: ${CASES} shots × ${SECONDS} s (${CASES * SECONDS * 240} steps), ${events} events (${rimHits} rim); ` +
        `physically asleep ${settled}, still rolling ${moving} (no timeout in physics); max per-step energy gain ${maxGain.toExponential(2)} J; ` +
        `deepest end-of-step overlap ${(-Math.min(0, deepest)).toExponential(2)} m`);
    assert.ok(maxGain <= 1e-6, `energy gain ${maxGain}`);
    assert.ok(deepest >= -P.solver.sweepSkin, `overlap ${deepest}`);
});
