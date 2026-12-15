// Phase 02B follow-up · three reproduced defects: skin-band separation, world material overrides, contact telemetry
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as Ph from '../../web/js/basketball/core/physics.js';
import { createCourtColliders } from '../../web/js/basketball/core/colliders.js';
import { RIM, BALL } from '../../web/js/basketball/core/courtSpec.js';

const DT = 1 / 240, R = BALL.radius;
const v3 = (x, y, z) => ({ x, y, z });
const FREE = { gravity: 0, airDensity: 0 };
const RIM_X = RIM.majorRadius + RIM.tubeRadius + R;          // ball centre touching the ring's outer side (z = 0)
const rimOnly = (P, vel) => {
    const cs = createCourtColliders().filter(c => c.id === 'rim');
    if (vel) cs[0].velocity = vel;
    return Ph.createWorld(P, cs);
};

/* ---------- 1. separating contact inside the skin band ---------- */
test('slow separating motion inside the skin band is untouched and emits no event', (t) => {
    const w = Ph.createWorld(FREE), ev = [];
    const s = Ph.createBallState(v3(RIM_X + 0.0001, RIM.centre.y, 0), v3(0.03, 0, 0));
    const x0 = s.p.x;
    Ph.step(s, w, DT, ev);
    t.diagnostic(`vx ${s.v.x}, dx ${s.p.x - x0}, events ${ev.length}`);
    assert.equal(s.v.x, 0.03);
    assert.ok(Math.abs(s.p.x - x0 - 0.03 / 240) < 1e-12);
    assert.equal(ev.length, 0);
});

test('neighbouring slow INWARD contact is still absorbed and reported once', () => {
    const w = Ph.createWorld(FREE), ev = [];
    const s = Ph.createBallState(v3(RIM_X + 0.0001, RIM.centre.y, 0), v3(-0.03, 0, 0));
    for (let i = 0; i < 5; i++) Ph.step(s, w, DT, ev);
    assert.ok(Math.abs(s.v.x) < 1e-9, 'inward normal speed removed');
    assert.ok(s.p.x >= RIM_X - 1e-9, 'no penetration');
    assert.equal(ev.length, 1); assert.equal(ev[0].kind, 'contact'); assert.equal(ev[0].colliderId, 'rim');
    assert.ok(Math.abs(ev[0].approachSpeed - 0.03) < 1e-12);
});

test('separation is judged against the collider velocity (moving rim)', () => {
    const u = v3(0.05, 0, 0);
    // ball slower than the rim moves away from it -> relative inward -> carried along at the rim speed
    let w = rimOnly(FREE, { ...u }), s = Ph.createBallState(v3(RIM_X + 0.0001, RIM.centre.y, 0), v3(0.03, 0, 0)), ev = [];
    Ph.step(s, w, DT, ev);
    assert.ok(Math.abs(s.v.x - 0.05) < 1e-9, 'inward relative contact removes the relative normal speed');
    assert.equal(ev.length, 1);
    // ball faster than the rim: relative separating -> untouched, no event
    w = rimOnly(FREE, { ...u }); s = Ph.createBallState(v3(RIM_X + 0.0001, RIM.centre.y, 0), v3(0.07, 0, 0)); ev = [];
    Ph.step(s, w, DT, ev);
    assert.equal(s.v.x, 0.07); assert.equal(ev.length, 0);
});

test('sustained loaded support and sleep are preserved', () => {
    const w = Ph.createWorld(), s = Ph.createBallState(v3(3, R, 0)), ev = [];
    for (let i = 0; i < 240 * 2 && !s.sleeping; i++) Ph.step(s, w, DT, ev);
    assert.ok(s.sleeping, 'ball at rest on the floor goes to sleep');
    assert.ok(Math.abs(s.p.y - R) < 1e-4);
    assert.equal(ev.length, 1); assert.equal(ev[0].kind, 'contact');     // resting contact reported once
});

/* ---------- 2. world contact materials ---------- */
test('standard court honours world.params.contact (floor restitution 0)', (t) => {
    const w = Ph.createWorld({ ...FREE, contact: { floor: { restitution: 0 } } });
    const s = Ph.createBallState(v3(3, 0.121, 0), v3(0, -2, 0));
    for (let i = 0; i < 5; i++) Ph.step(s, w, DT, []);
    t.diagnostic(`vy after 5 steps ${s.v.y}`);
    assert.ok(s.v.y <= 1e-9 && s.v.y > -1e-9);
});

test('rim and backboard materials come from the world too', () => {
    const w = Ph.createWorld({ ...FREE, contact: { backboard: { restitution: 0 }, rim: { restitution: 1 } } });
    assert.equal(w.params.contact.backboard.restitution, 0);
    let s = Ph.createBallState(v3(-0.376 + R + 0.0003, 3.3, 0), v3(-5, 0, 0));
    for (let i = 0; i < 4; i++) Ph.step(s, w, DT, []);
    assert.ok(s.v.x >= -1e-9 && s.v.x < 1e-9, 'dead backboard');
    const w2 = Ph.createWorld({ ...FREE, contact: { backboard: { restitution: 1, friction: 0 } } });
    s = Ph.createBallState(v3(-0.376 + R + 0.0003, 3.3, 0), v3(-5, 0, 0));
    for (let i = 0; i < 4; i++) Ph.step(s, w2, DT, []);
    assert.ok(Math.abs(s.v.x - 5) < 1e-9, 'perfectly elastic backboard');
});

test('ordinary defaults are unchanged and explicit per-collider material stays authoritative', () => {
    const w = Ph.createWorld(FREE), s = Ph.createBallState(v3(3, 0.121, 0), v3(0, -2, 0));
    for (let i = 0; i < 5; i++) Ph.step(s, w, DT, []);
    assert.ok(Math.abs(s.v.y - 2 * w.params.contact.floor.restitution) < 1e-9, 'default floor e');
    const cs = createCourtColliders();
    cs.find(c => c.id === 'floor').material = { restitution: 0.5, friction: 0 };
    const w2 = Ph.createWorld({ ...FREE, contact: { floor: { restitution: 0 } } }, cs);   // world says 0, collider says 0.5
    const s2 = Ph.createBallState(v3(3, 0.121, 0), v3(0, -2, 0));
    for (let i = 0; i < 5; i++) Ph.step(s2, w2, DT, []);
    assert.ok(Math.abs(s2.v.y - 1) < 1e-9, 'collider material wins');
});

test('fresh mutable geometry and frozen config are preserved', () => {
    const a = createCourtColliders(), b = createCourtColliders();
    assert.notEqual(a[0], b[0]);
    a[2].centre.x = 4; assert.equal(b[2].centre.x, 0);
    const w = Ph.createWorld({ contact: { floor: { restitution: 0.1 } } });
    assert.ok(Object.isFrozen(w.params) && Object.isFrozen(w.params.contact.floor));
    assert.throws(() => { 'use strict'; w.params.contact.floor.restitution = 1; });
});

/* ---------- 3. contact event telemetry ---------- */
test('first support-contact event reports the pre-response slip speed', (t) => {
    const w = Ph.createWorld(FREE), ev = [];
    const s = Ph.createBallState(v3(3, R, 0), v3(3, 0, 0));
    Ph.step(s, w, DT, ev);
    t.diagnostic(`tangentialSpeed ${ev[0].tangentialSpeed}`);
    assert.equal(ev[0].kind, 'contact');
    assert.ok(Math.abs(ev[0].tangentialSpeed - 3) < 1e-12);
    assert.ok(Object.isFrozen(ev[0]) && Object.isFrozen(ev[0].point) && Object.isFrozen(ev[0].normal));
});

test('pure rolling contact reports zero slip with nonzero centre speed', () => {
    const w = Ph.createWorld(FREE), ev = [];
    const s = Ph.createBallState(v3(3, R, 0), v3(3, 0, 0), v3(0, 0, -3 / R));   // v + ω×r = 0 at the contact point
    Ph.step(s, w, DT, ev);
    assert.equal(ev[0].kind, 'contact');
    assert.ok(ev[0].tangentialSpeed < 1e-9);
});

test('slip includes collider velocity; resting contact is not re-reported', () => {
    const cs = createCourtColliders().filter(c => c.id === 'floor'); cs[0].velocity = v3(1, 0, 0);
    const w = Ph.createWorld(FREE, cs), ev = [];
    const s = Ph.createBallState(v3(3, R, 0), v3(3, 0, 0));
    Ph.step(s, w, DT, ev);
    assert.ok(Math.abs(ev[0].tangentialSpeed - 2) < 1e-12, 'relative to the moving floor');
    const w2 = Ph.createWorld(), s2 = Ph.createBallState(v3(3, R, 0)), ev2 = [];
    for (let i = 0; i < 120; i++) Ph.step(s2, w2, DT, ev2);
    assert.equal(ev2.length, 1);
});
