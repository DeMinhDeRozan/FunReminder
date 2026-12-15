// Phase 02B · core/physics.js: parameters, state, free flight, Magnus, rotation
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as Ph from '../../web/js/basketball/core/physics.js';
import { BALL, PHYSICS_DEFAULTS } from '../../web/js/basketball/core/courtSpec.js';
import { getPosition } from '../../web/js/basketball/core/positions.js';
import { near } from './_helpers.mjs';

const DT = 1 / 240;

test('params are frozen, derived from BALL + PHYSICS_DEFAULTS, and overrides never leak', () => {
    const P = Ph.createPhysicsParams();
    assert.ok(Object.isFrozen(P) && Object.isFrozen(P.ball) && Object.isFrozen(P.contact.rim) && Object.isFrozen(P.derived));
    assert.equal(P.gravity, PHYSICS_DEFAULTS.gravity); assert.equal(P.fixedTimestep, 1 / 240);
    assert.deepEqual({ ...P.ball }, { radius: BALL.radius, mass: BALL.mass, inertiaFactor: BALL.inertiaFactor });
    assert.deepEqual({ ...P.contact.floor }, { ...PHYSICS_DEFAULTS.contact.floor });
    near(P.derived.inertia, (2 / 3) * BALL.mass * BALL.radius ** 2, 1e-15);
    near(P.derived.dragK, 0.5 * 1.2 * 0.5 * Math.PI * 0.0144 / 0.6, 1e-15);
    const Q = Ph.createPhysicsParams({ gravity: 0, contact: { rim: { restitution: 0.5 } } });
    assert.equal(Q.gravity, 0); assert.equal(Q.contact.rim.restitution, 0.5); assert.equal(Q.contact.rim.friction, 0.30);
    assert.equal(Ph.createPhysicsParams().contact.rim.restitution, 0.60);          // defaults untouched
});

test('physics rejects unknown keys (difficulty, preview, aim correction can never reach it) and bad values', () => {
    for (const bad of [{ difficulty: 'easy' }, { preview: 1 }, { aimCorrection: 0.5 }, { assist: 1 }, { ball: { colour: 1 } }])
        assert.throws(() => Ph.createPhysicsParams(bad), /Unknown physics parameter/);
    assert.throws(() => Ph.createPhysicsParams({ gravity: -1 }));
    assert.throws(() => Ph.createPhysicsParams({ gravity: NaN }));
    assert.throws(() => Ph.createPhysicsParams({ contact: { floor: { restitution: 1.5 } } }));
    assert.throws(() => Ph.createPhysicsParams({ derived: {} }), /Unknown/);
});

test('createBallState clones its inputs (frozen shooting positions, independent balls)', () => {
    const pos = getPosition('ft');
    const a = Ph.createBallState(pos.release), b = Ph.createBallState(pos.release, { x: -5, y: 5, z: 0 });
    assert.notEqual(a.p, pos.release); assert.notEqual(a.p, b.p); assert.notEqual(a.p, a.pPrev);
    const w = Ph.createWorld();
    for (let i = 0; i < 100; i++) { Ph.step(a, w, DT); Ph.step(b, w, DT); }
    assert.equal(pos.release.y, 2.20); assert.ok(Object.isFrozen(pos.release));
    assert.notDeepEqual(a.p, b.p);
    near(Math.hypot(a.q.x, a.q.y, a.q.z, a.q.w), 1, 1e-12);
    assert.throws(() => Ph.createBallState({ x: NaN, y: 0, z: 0 }));
});

test('createWorld: default court, explicit empty world, validation', () => {
    assert.deepEqual(Ph.createWorld().colliders.map(c => c.id), ['floor', 'backboard', 'rim', 'net']);
    assert.equal(Ph.createWorld(Ph.createPhysicsParams(), []).colliders.length, 0);
    assert.equal(Ph.createWorld({ gravity: 0 }, []).params.gravity, 0);             // overrides object accepted
    const f = { id: 'f', type: 'plane', surface: 'floor', point: { x: 0, y: 0, z: 0 }, normal: { x: 0, y: 1, z: 0 } };
    assert.throws(() => Ph.createWorld(undefined, [f, { ...f }]), /Duplicate/);
    assert.throws(() => Ph.createWorld(undefined, [{ ...f, surface: 'trampoline' }]), /No material/);
});

test('gravity only: matches the analytic parabola over 2 s (< 1 mm)', (t) => {
    const w = Ph.createWorld({ airDensity: 0 }, []);
    const p0 = { x: 0.3, y: 1.0, z: -0.2 }, v0 = { x: 3, y: 8, z: -2 };
    const s = Ph.createBallState(p0, v0, { x: 5, y: -3, z: 20 });                    // spin is irrelevant without air
    let maxErr = 0;
    for (let i = 1; i <= 480; i++) {
        Ph.step(s, w, DT);
        const tt = i * DT;
        const e = Math.hypot(s.p.x - (p0.x + v0.x * tt), s.p.y - (p0.y + v0.y * tt - 0.5 * 9.81 * tt * tt), s.p.z - (p0.z + v0.z * tt));
        maxErr = Math.max(maxErr, e);
    }
    near(s.t, 2, 1e-12);
    t.diagnostic(`gravity-only max position error over 2 s: ${maxErr.toExponential(3)} m`);
    assert.ok(maxErr < 1e-3);
});

/* independent reference: RK4 at dt/40 with continuous drag, Magnus and ω(t) = ω0·exp(-c·t) */
function referenceFlight(P, p0, v0, w0, T, h) {
    const kd = 0.5 * P.airDensity * P.dragCoefficient * Math.PI * P.ball.radius ** 2 / P.ball.mass;
    const kl = 0.5 * P.airDensity * Math.PI * P.ball.radius ** 2 / P.ball.mass;
    const acc = (v, tt) => {
        const f = Math.exp(-P.airSpinDamping * tt), w = [w0.x * f, w0.y * f, w0.z * f];
        const sp = Math.hypot(...v), a = [0, -P.gravity, 0];
        for (let i = 0; i < 3; i++) a[i] -= kd * sp * v[i];
        const c = [w[1] * v[2] - w[2] * v[1], w[2] * v[0] - w[0] * v[2], w[0] * v[1] - w[1] * v[0]], cm = Math.hypot(...c);
        if (cm > 0) { const cl = Math.min(P.magnus.liftPerSpinRatio * P.ball.radius * cm / (sp * sp), P.magnus.maxLiftCoefficient); for (let i = 0; i < 3; i++) a[i] += kl * cl * sp * sp * c[i] / cm; }
        return a;
    };
    let p = [p0.x, p0.y, p0.z], v = [v0.x, v0.y, v0.z], tt = 0;
    const out = [[...p]];
    const n = Math.round(T / h);
    for (let k = 0; k < n; k++) {
        const ad = (x, y, s) => x.map((xi, i) => xi + y[i] * s);
        const a1 = acc(v, tt), v2 = ad(v, a1, h / 2), a2 = acc(v2, tt + h / 2), v3 = ad(v, a2, h / 2), a3 = acc(v3, tt + h / 2), v4 = ad(v, a3, h), a4 = acc(v4, tt + h);
        p = p.map((pi, i) => pi + h / 6 * (v[i] + 2 * v2[i] + 2 * v3[i] + v4[i]));
        v = v.map((vi, i) => vi + h / 6 * (a1[i] + 2 * a2[i] + 2 * a3[i] + a4[i]));
        tt += h; out.push([...p]);
    }
    return out;
}

test('quadratic drag + capped Magnus: full-court flight vs independent RK4 at dt/40 (< 1 cm)', (t) => {
    const w = Ph.createWorld(Ph.createPhysicsParams(), []), P = w.params;
    const fc = getPosition('full_court').release, th = 50 * Math.PI / 180, sp = 18;
    const v0 = { x: -sp * Math.cos(th), y: sp * Math.sin(th), z: 0 }, w0 = { x: 0, y: 0, z: -15 };   // backspin
    const s = Ph.createBallState(fc, v0, w0), T = 2.5;
    const ref = referenceFlight(P, fc, v0, w0, T, DT / 40);
    let maxErr = 0;
    for (let i = 1; i <= Math.round(T / DT); i++) {
        Ph.step(s, w, DT);
        const r = ref[i * 40];
        maxErr = Math.max(maxErr, Math.hypot(s.p.x - r[0], s.p.y - r[1], s.p.z - r[2]));
    }
    const vac = { x: fc.x + v0.x * T, y: fc.y + v0.y * T - 0.5 * 9.81 * T * T };
    t.diagnostic(`full-court drag+Magnus max error vs RK4 dt/40 over ${T} s: ${maxErr.toExponential(3)} m; ` +
        `drag shortens the flight by ${(s.p.x - vac.x).toFixed(3)} m in x vs vacuum`);
    assert.ok(maxErr < 0.01);
    assert.ok(s.p.x > vac.x + 1, 'drag must matter for a full-court shot');
});

test('Magnus: backspin on a shot toward -x lifts (+y), topspin drops, no sideways drift', () => {
    const w = Ph.createWorld(Ph.createPhysicsParams({ airSpinDamping: 0 }), []);
    const run = wz => { const s = Ph.createBallState({ x: 6, y: 2.4, z: 0 }, { x: -6, y: 6, z: 0 }, { x: 0, y: 0, z: wz }); for (let i = 0; i < 240; i++) Ph.step(s, w, DT); return s.p; };
    const none = run(0), back = run(-20), top = run(20);
    assert.ok(back.y > none.y + 0.01, `backspin ${back.y} vs ${none.y}`);
    assert.ok(top.y < none.y - 0.01);
    near(back.z, 0, 1e-15); near(top.z, 0, 1e-15);
    // backspin axis = normalize(v × up) for a shot toward -x is -z, as documented
    const v = { x: -1, y: 0, z: 0 }, up = { x: 0, y: 1, z: 0 };
    assert.deepEqual({ x: v.y * up.z - v.z * up.y + 0, y: v.z * up.x - v.x * up.z + 0, z: v.x * up.y - v.y * up.x }, { x: 0, y: 0, z: -1 });
});

test('orientation: unit quaternion, right-handed rotation sense, no norm drift', () => {
    const w = Ph.createWorld(Ph.createPhysicsParams({ airSpinDamping: 0, gravity: 0 }), []);
    const s = Ph.createBallState({ x: 0, y: 5, z: 0 }, undefined, { x: 0, y: 2 * Math.PI, z: 0 });
    for (let i = 0; i < 60; i++) Ph.step(s, w, DT);                                  // 90° about +y
    const { x, y, z, w: qw } = s.q;
    // rotate (1,0,0): x-axis column of the rotation matrix
    const rx = 1 - 2 * (y * y + z * z), ry = 2 * (x * y + qw * z), rz = 2 * (x * z - qw * y);
    near(rx, 0, 1e-9); near(ry, 0, 1e-9); near(rz, -1, 1e-9);                      // +x -> -z about +y
    const t2 = Ph.createBallState({ x: 0, y: 5, z: 0 }, undefined, { x: 3, y: -7, z: 11 });
    for (let i = 0; i < 2400; i++) Ph.step(t2, w, DT);
    near(Math.hypot(t2.q.x, t2.q.y, t2.q.z, t2.q.w), 1, 1e-12);
});

test('pPrev is the position at the start of the full fixed step, even when it contains an impact', () => {
    const w = Ph.createWorld();
    const s = Ph.createBallState({ x: 5, y: 0.12 + 0.03, z: 2 }, { x: 0, y: -20, z: 0 });
    const before = { ...s.p }, ev = [];
    Ph.step(s, w, DT, ev);
    assert.equal(ev.length, 1); assert.equal(ev[0].colliderId, 'floor');
    assert.deepEqual({ ...s.pPrev }, before);
    assert.ok(s.v.y > 0 && s.p.y >= 0.12);
});
