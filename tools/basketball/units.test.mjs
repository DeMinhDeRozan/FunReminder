// Phase 02A · core/units.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as U from '../../web/js/basketball/core/units.js';

const near = (a, b, tol = 1e-12) => assert.ok(Math.abs(a - b) <= tol, `${a} != ${b}`);
const vnear = (v, x, y, z, tol = 1e-12) => { near(v.x, x, tol); near(v.y, y, tol); near(v.z, z, tol); };

test('add / sub / scale / addScaled write into out and return it', () => {
    const a = U.vec3(1, 2, 3), b = U.vec3(-4, 5, 0.5), out = U.vec3();
    assert.equal(U.add(out, a, b), out); vnear(out, -3, 7, 3.5);
    vnear(U.sub(U.vec3(), a, b), 5, -3, 2.5);
    vnear(U.scale(U.vec3(), a, -2), -2, -4, -6);
    vnear(U.addScaled(U.vec3(), a, b, 0.5), -1, 4.5, 3.25);
});

test('operations are safe when out aliases an input', () => {
    const a = U.vec3(1, 2, 3);
    U.add(a, a, a); vnear(a, 2, 4, 6);
    const b = U.vec3(0, 1, 0), c = U.vec3(0, 0, 1);
    U.cross(b, b, c); vnear(b, 1, 0, 0);          // y × z = x, written into b
});

test('vec3 / clone / set / copy', () => {
    const a = U.vec3(1, 2, 3), c = U.clone(a);
    assert.notEqual(c, a); assert.deepEqual(c, a);
    vnear(U.set(U.vec3(), 7, 8, 9), 7, 8, 9);
    vnear(U.copy(U.vec3(), a), 1, 2, 3);
    assert.deepEqual(U.vec3(), { x: 0, y: 0, z: 0 });
});

test('dot product', () => {
    near(U.dot(U.vec3(1, 2, 3), U.vec3(4, -5, 6)), 12);
    near(U.dot(U.vec3(1, 0, 0), U.vec3(0, 1, 0)), 0);
});

test('cross product is right-handed and anti-commutative', () => {
    const x = U.vec3(1, 0, 0), y = U.vec3(0, 1, 0), z = U.vec3(0, 0, 1);
    vnear(U.cross(U.vec3(), x, y), 0, 0, 1);
    vnear(U.cross(U.vec3(), y, z), 1, 0, 0);
    vnear(U.cross(U.vec3(), z, x), 0, 1, 0);
    const a = U.vec3(2, -3, 4), b = U.vec3(-1, 5, 0.5);
    const ab = U.cross(U.vec3(), a, b), ba = U.cross(U.vec3(), b, a);
    vnear(ab, -ba.x, -ba.y, -ba.z);
    near(U.dot(ab, a), 0, 1e-12); near(U.dot(ab, b), 0, 1e-12);       // perpendicular to both
    vnear(ab, -3 * 0.5 - 4 * 5, 4 * -1 - 2 * 0.5, 2 * 5 - -3 * -1);
});

test('length, lengthSq, distance, horizontalDistance', () => {
    near(U.length(U.vec3(3, 4, 12)), 13);
    near(U.lengthSq(U.vec3(3, 4, 12)), 169);
    near(U.distance(U.vec3(1, 1, 1), U.vec3(4, 5, 1)), 5);
    near(U.horizontalDistance(U.vec3(3, 99, 4), U.vec3(0, -5, 0)), 5);
});

test('normalize: unit length, and zero / tiny / non-finite vectors give zero, never NaN', () => {
    const n = U.normalize(U.vec3(), U.vec3(0, 3, 4));
    vnear(n, 0, 0.6, 0.8); near(U.length(n), 1);
    for (const v of [U.vec3(0, 0, 0), U.vec3(1e-12, 0, 0), U.vec3(NaN, 1, 1), U.vec3(Infinity, 0, 0)]) {
        const out = U.normalize(U.vec3(9, 9, 9), v);
        assert.deepEqual(out, { x: 0, y: 0, z: 0 });
    }
    const a = U.vec3(0, 0, 5); U.normalize(a, a); vnear(a, 0, 0, 1);   // aliasing
});

test('isFiniteVec', () => {
    assert.equal(U.isFiniteVec(U.vec3(1, 2, 3)), true);
    assert.equal(U.isFiniteVec(U.vec3(1, NaN, 3)), false);
    assert.equal(U.isFiniteVec(null), false);
});

test('clamp, clamp01, lerp, inverseLerp', () => {
    assert.equal(U.clamp(5, 0, 3), 3); assert.equal(U.clamp(-1, 0, 3), 0); assert.equal(U.clamp(2, 0, 3), 2);
    assert.equal(U.clamp01(1.5), 1); assert.equal(U.clamp01(-0.1), 0); assert.equal(U.clamp01(0.25), 0.25);
    near(U.lerp(2, 6, 0.25), 3); near(U.lerp(2, 6, 1.5), 8);          // unclamped
    near(U.inverseLerp(2, 6, 3), 0.25); assert.equal(U.inverseLerp(4, 4, 9), 0);
});

test('piecewiseLinear: anchors, interpolation, clamping, empty input', () => {
    const pts = [{ x: 1, y: 10 }, { x: 3, y: 6 }, { x: 7, y: 2 }];
    near(U.piecewiseLinear(1, pts), 10); near(U.piecewiseLinear(3, pts), 6); near(U.piecewiseLinear(7, pts), 2);
    near(U.piecewiseLinear(2, pts), 8); near(U.piecewiseLinear(5, pts), 4);
    near(U.piecewiseLinear(-5, pts), 10); near(U.piecewiseLinear(99, pts), 2);
    assert.ok(Number.isNaN(U.piecewiseLinear(1, [])));
});

test('degToRad / radToDeg / deepFreeze', () => {
    near(U.degToRad(180), Math.PI); near(U.radToDeg(Math.PI / 2), 90);
    const o = U.deepFreeze({ a: { b: [1, { c: 2 }] } });
    assert.ok(Object.isFrozen(o) && Object.isFrozen(o.a) && Object.isFrozen(o.a.b) && Object.isFrozen(o.a.b[1]));
});
