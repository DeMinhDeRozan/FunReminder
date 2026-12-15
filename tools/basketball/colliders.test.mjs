// Phase 02B · core/colliders.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as K from '../../web/js/basketball/core/colliders.js';
import { COURT, BACKBOARD, RIM, PHYSICS_DEFAULTS, isInsideCourt } from '../../web/js/basketball/core/courtSpec.js';
import { near, rng, range, refTorusDist, refBoxDist } from './_helpers.mjs';

const byId = (list, id) => list.find(c => c.id === id);

test('court colliders are built from the shared spec and validate', () => {
    const cs = K.createCourtColliders();
    assert.deepEqual(cs.map(c => c.id), ['floor', 'backboard', 'rim', 'net']);
    for (const c of cs) assert.deepEqual(K.validateCollider(c), [], c.id);
    const f = byId(cs, 'floor'), b = byId(cs, 'backboard'), r = byId(cs, 'rim'), n = byId(cs, 'net');
    assert.deepEqual(f.point, { ...COURT.floor.point }); assert.deepEqual(f.normal, { ...COURT.floor.normal });
    assert.deepEqual(b.min, { ...BACKBOARD.min }); assert.deepEqual(b.max, { ...BACKBOARD.max });
    assert.deepEqual(r.centre, { ...RIM.centre }); assert.deepEqual(r.axis, { x: 0, y: 1, z: 0 });
    assert.equal(r.majorRadius, RIM.majorRadius); assert.equal(r.tubeRadius, RIM.tubeRadius);
    for (const c of [f, b, r]) assert.equal(c.material, undefined, c.id + ' follows world.params.contact unless overridden');
    assert.equal(n.type, 'dampingVolume'); assert.equal(n.linearDamping, PHYSICS_DEFAULTS.net.linearDamping);
    assert.ok(n.bottomRadius > 0.12 && n.topRadius === RIM.innerRadius, 'ball fits through the net');
});

test('every call returns fresh mutable objects (spec stays frozen)', () => {
    const a = K.createCourtColliders(), b = K.createCourtColliders();
    byId(a, 'rim').centre.x = 5; byId(a, 'rim').velocity.x = 1;
    assert.equal(byId(b, 'rim').centre.x, 0); assert.equal(byId(b, 'rim').velocity.x, 0);
    assert.equal(RIM.centre.x, 0);
    assert.ok(!Object.isFrozen(byId(b, 'rim').centre));
});

test('optional support and walls are in world coordinates, outside the playing area', () => {
    const cs = K.createCourtColliders({ net: false, support: true, walls: true, wallMargin: 2 });
    assert.ok(!cs.some(c => c.id === 'net'));
    const s = byId(cs, 'support');
    assert.ok(s.max.x <= COURT.baselineX - 2 + 1e-12 && !isInsideCourt({ x: s.max.x, z: 0 }));
    near(byId(cs, 'wall_baseline').point.x, COURT.baselineX - 2, 1e-12);
    near(byId(cs, 'wall_far_baseline').point.x, COURT.farBaselineX + 2, 1e-12);
    near(byId(cs, 'wall_left').point.z, COURT.sidelineZ + 2, 1e-12);       // +z = shooter's left
    assert.ok(byId(cs, 'wall_left').normal.z < 0 && byId(cs, 'wall_right').normal.z > 0);
    for (const c of cs) assert.deepEqual(K.validateCollider(c), []);
});

test('validateCollider rejects malformed shapes', () => {
    assert.ok(K.validateCollider({ id: 'x', type: 'plane', surface: 'floor', point: { x: 0, y: 0, z: 0 }, normal: { x: 0, y: 2, z: 0 } }).length > 0);
    assert.ok(K.validateCollider({ id: 'x', type: 'box', surface: 'b', min: { x: 1, y: 0, z: 0 }, max: { x: 0, y: 1, z: 1 } }).length > 0);
    assert.ok(K.validateCollider({ id: 'x', type: 'torus', surface: 'r', centre: { x: 0, y: 0, z: 0 }, axis: { x: 0, y: 1, z: 0 }, majorRadius: 0.1, tubeRadius: 0.2 }).length > 0);
    assert.ok(K.validateCollider({ id: 'x', type: 'blob', surface: 'r' }).length > 0);
});

test('plane signed distance and normal', () => {
    const f = byId(K.createCourtColliders(), 'floor'), n = { x: 0, y: 0, z: 0 };
    near(K.signedDistance(f, { x: 3, y: 0.5, z: -2 }, n), 0.5, 1e-15); assert.deepEqual(n, { x: 0, y: 1, z: 0 });
    near(K.signedDistance(f, { x: 0, y: -0.1, z: 0 }, n), -0.1, 1e-15);
});

test('box: exact face, edge and corner distances (rounded Minkowski regions), interior sign', () => {
    const b = byId(K.createCourtColliders(), 'backboard'), n = { x: 0, y: 0, z: 0 }, F = b.max.x;
    near(K.signedDistance(b, { x: F + 0.2, y: 3.3, z: 0 }, n), 0.2, 1e-14); assert.deepEqual(n, { x: 1, y: 0, z: 0 });
    // front-bottom edge
    near(K.signedDistance(b, { x: F + 0.03, y: 2.90 - 0.04, z: 0 }, n), 0.05, 1e-14);
    near(n.x, 0.6, 1e-12); near(n.y, -0.8, 1e-12); near(n.z, 0, 1e-15);
    // front-bottom-left corner (+z = left)
    const d = K.signedDistance(b, { x: F + 0.01, y: 2.90 - 0.02, z: 0.90 + 0.02 }, n);
    near(d, 0.03, 1e-14); near(n.x, 1 / 3, 1e-12); near(n.y, -2 / 3, 1e-12); near(n.z, 2 / 3, 1e-12);
    // inside: nearest face (front, 5 mm) wins
    near(K.signedDistance(b, { x: F - 0.005, y: 3.3, z: 0 }, n), -0.005, 1e-14); assert.deepEqual(n, { x: 1, y: 0, z: 0 });
    // random points vs an independent reference
    const r = rng(7);
    for (let i = 0; i < 2000; i++) {
        const p = { x: range(r, F - 0.3, F + 0.3), y: range(r, 2.5, 4.3), z: range(r, -1.2, 1.2) };
        const ref = refBoxDist(p, b.min, b.max), got = K.signedDistance(b, p, n);
        if (ref > 0) { near(got, ref, 1e-12); near(Math.hypot(n.x, n.y, n.z), 1, 1e-12); } else assert.ok(got <= 0);
    }
});

test('torus: distance matches a brute-force search over the centreline circle', () => {
    const t = byId(K.createCourtColliders(), 'rim'), n = { x: 0, y: 0, z: 0 }, r = rng(11);
    for (let i = 0; i < 300; i++) {
        const p = { x: range(r, -0.5, 0.5), y: RIM.centre.y + range(r, -0.3, 0.3), z: range(r, -0.5, 0.5) };
        let best = Infinity;
        for (let k = 0; k < 20000; k++) {
            const a = 2 * Math.PI * k / 20000;
            best = Math.min(best, Math.hypot(p.x - t.majorRadius * Math.cos(a), p.y - t.centre.y, p.z - t.majorRadius * Math.sin(a)));
        }
        const got = K.signedDistance(t, p, n);
        near(got, best - t.tubeRadius, 1e-6);
        near(got, refTorusDist(p, t.centre, t.majorRadius) - t.tubeRadius, 1e-12);
        near(Math.hypot(n.x, n.y, n.z), 1, 1e-12);
    }
    // on the axis: defined, finite, deterministic
    const d = K.signedDistance(t, { x: 0, y: t.centre.y + 0.1, z: 0 }, n);
    near(d, Math.hypot(t.majorRadius, 0.1) - t.tubeRadius, 1e-12);
    assert.ok(Number.isFinite(n.x + n.y + n.z));
});

test('net damping volume: inside below the ring, outside above or beyond the frustum', () => {
    const net = byId(K.createCourtColliders(), 'net'), y = RIM.centre.y;
    assert.ok(K.dampingVolumeContains(net, { x: 0, y: y - 0.1, z: 0 }));
    assert.ok(K.dampingVolumeContains(net, { x: 0.22, y: y - 0.001, z: 0 }));
    assert.ok(!K.dampingVolumeContains(net, { x: 0.20, y: y - 0.39, z: 0 }));      // frustum narrows to 0.15
    assert.ok(!K.dampingVolumeContains(net, { x: 0, y: y + 0.01, z: 0 }));
    assert.ok(!K.dampingVolumeContains(net, { x: 0, y: y - 0.41, z: 0 }));
    assert.equal(K.signedDistance(net, { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }), Infinity);
});
