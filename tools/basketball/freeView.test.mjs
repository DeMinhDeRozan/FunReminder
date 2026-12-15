import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFreeView, FREE_VIEW } from '../../web/js/basketball/immersive/freeView.js';
import { COURT } from '../../web/js/basketball/core/courtSpec.js';

const near = (a, b, e = 1e-9) => Math.abs(a - b) <= e;
const pose = { eye: { x: 6, y: 1.75, z: 0 }, target: { x: 0, y: 3, z: 0 } };

test('Phase 13 Free View: starts on the given pose, looks where it looked', () => {
    const f = createFreeView(pose), t = f.target(Math.hypot(6, 1.25));
    assert.ok(near(t.x, 0, 1e-9) && near(t.y, 3, 1e-9) && near(t.z, 0, 1e-9));
});
test('rotate turns the look without moving the eye; pitch is limited', () => {
    const f = createFreeView(pose), e0 = f.eye;
    f.rotate(100, 0); assert.deepEqual(f.eye, e0); assert.ok(f.yaw !== Math.PI);
    f.rotate(0, -1e6); assert.ok(near(f.pitch, FREE_VIEW.pitchLimit));
    f.rotate(0, 1e6); assert.ok(near(f.pitch, -FREE_VIEW.pitchLimit));
});
test('drag right looks right (yaw grows toward +z when looking along -x... sign kept stable)', () => {
    const f = createFreeView(pose), y0 = f.yaw;
    f.rotate(50, 0); assert.ok(f.yaw > y0);
});
test('pan and dolly move the eye; a quarter turn still moves forward along the new look', () => {
    const f = createFreeView(pose);
    f.dolly(2); assert.ok(f.eye.x < 6);                         // looking toward the rim (-x)
    const g = createFreeView(pose); g.rotate(Math.PI / 2 / FREE_VIEW.rotatePerPx, 0);
    const z0 = g.eye.z; g.dolly(2); assert.ok(Math.abs(g.eye.z - z0) > 1.5, 'moves along the turned look');
    const h = createFreeView(pose), e0 = h.eye; h.pan(100, 0, 500, 60); assert.ok(Math.hypot(h.eye.x - e0.x, h.eye.z - e0.z) > 0.1);
});
test('WASD / Q E walk and climb; nothing held, nothing moves', () => {
    const f = createFreeView(pose), e0 = f.eye;
    assert.equal(f.move(new Set(), 0.1), false); assert.deepEqual(f.eye, e0);
    f.move(new Set(['w']), 0.5); assert.ok(f.eye.x < e0.x - 2.5);
    const y0 = f.eye.y; f.move(new Set(['e']), 0.5); assert.ok(f.eye.y > y0 + 1);
});
test('the eye stays above the floor, inside the arena and out of the shooter head', () => {
    const f = createFreeView(pose);
    f.rotate(0, 1e6); f.dolly(100); assert.ok(f.eye.y >= FREE_VIEW.minY - 1e-9);
    for (let i = 0; i < 50; i++) f.move(new Set(['w', 'd']), 1);
    const b = COURT.bounds, m = FREE_VIEW.margin;
    assert.ok(f.eye.x >= b.minX - m - 1e-9 && f.eye.x <= b.maxX + m + 1e-9 && f.eye.z >= b.minZ - m - 1e-9 && f.eye.z <= b.maxZ + m + 1e-9);
    const g = createFreeView({ eye: { x: 5, y: 1.6, z: 0 }, target: { x: 0, y: 3, z: 0 } });
    g.setAvoid({ x: 5.05, y: 1.6, z: 0 });
    assert.ok(Math.hypot(g.eye.x - 5.05, g.eye.y - 1.6, g.eye.z) >= FREE_VIEW.headClear - 1e-9);
});
