// Phase 13 · aim bar readout (classic/aim.js aimReadout / aimErrorDeg): the bar, the preview and the release agree
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as AIM from '../../web/js/basketball/classic/aim.js';
import { getPosition } from '../../web/js/basketball/core/positions.js';
import { releaseSpin, AIM_CORRECTION } from '../../web/js/basketball/core/assist.js';
import { createCourtColliders } from '../../web/js/basketball/core/colliders.js';
import { createWorld } from '../../web/js/basketball/core/physics.js';
const courtWorld = () => createWorld(undefined, createCourtColliders({ walls: true }));

const yawed = (v, deg) => { const a = deg * Math.PI / 180, c = Math.cos(a), s = Math.sin(a); return { x: v.x * c - v.z * s, y: v.y, z: v.x * s + v.z * c }; };

test('aimErrorDeg: 0 on the line, sign = the shooter\'s right, size = the yaw', () => {
    const p = getPosition('ft'), sol = AIM.createSolver(courtWorld().params, releaseSpin)(p.release, p);
    assert.ok(Math.abs(AIM.aimErrorDeg(sol.velocity, sol.velocity)) < 1e-9);
    // the shooter at ft (+x) faces -x: their right is -z... checked by geometry, not by a constant
    const f = { x: sol.velocity.x, z: sol.velocity.z }, l = Math.hypot(f.x, f.z), right = { x: -f.z / l, y: 0, z: f.x / l };
    const toRight = { x: sol.velocity.x + right.x, y: sol.velocity.y, z: sol.velocity.z + right.z };
    assert.ok(AIM.aimErrorDeg(toRight, sol.velocity) > 0);
    for (const d of [-7, -2, 3, 9]) assert.ok(Math.abs(Math.abs(AIM.aimErrorDeg(yawed(sol.velocity, d), sol.velocity)) - Math.abs(d)) < 1e-6, String(d));
    assert.equal(AIM.aimErrorDeg({ x: 0, y: 5, z: 0 }, sol.velocity), 0);   // straight up: no horizontal error
});

test('aimReadout: correction only when on, Easy/Normal/Hard, fixed hoop; zone = the capture cone; Realistic 0', () => {
    const p = getPosition('ft'), params = courtWorld().params, sol = AIM.createSolver(params, releaseSpin)(p.release, p);
    const near = yawed(sol.velocity, 2.5);                                   // a near miss inside the 4 degree cone
    const base = { axis: 'yaw', solution: sol, release: p.release, params, spin: releaseSpin };
    for (const id of ['easy', 'normal', 'hard']) {
        const a = AIM.aimReadout(near, { ...base, difficultyId: id, enabled: true });
        assert.equal(a.zoneDeg, AIM_CORRECTION.captureAzimuthDeg); assert.ok(a.correction, id);
        assert.equal(a.inZone, a.correction.applied);
        // the release makes the SAME call: identical velocity
        const r = AIM.correctAtRelease(near, { difficultyId: id, enabled: true, release: p.release, params, spin: releaseSpin });
        assert.deepEqual(a.correction.velocity, r.velocity);
    }
    for (const [id, enabled, moving] of [['realistic', true, false], ['normal', false, false], ['hard', true, true]]) {
        const a = AIM.aimReadout(near, { ...base, difficultyId: id, enabled, moving });
        assert.equal(a.correction, null); assert.equal(a.inZone, false); assert.equal(a.zoneDeg, null);
        assert.ok(Math.abs(a.errDeg - 2.5) < 1e-6 || Math.abs(a.errDeg + 2.5) < 1e-6);   // the bar still shows the error
    }
    const far = AIM.aimReadout(yawed(sol.velocity, 8), { ...base, difficultyId: 'normal', enabled: true });
    assert.equal(far.inZone, false); assert.equal(far.correction.applied, false);   // outside the cone: velocity untouched
    assert.deepEqual(far.correction.velocity, yawed(sol.velocity, 8));
    const made = AIM.aimReadout(sol.velocity, { ...base, difficultyId: 'easy', enabled: true });
    assert.equal(made.inZone, made.correction.applied, made.correction.reason);
});

test('aimReadout arc axis (Classic): error is the launch angle against the solved arc', () => {
    const p = getPosition('ft'), params = courtWorld().params, sol = AIM.createSolver(params, releaseSpin)(p.release, p);
    const a = AIM.aimReadout(sol.velocity, { axis: 'arc', angleDeg: sol.angleDeg + 4, solution: sol, difficultyId: 'normal', enabled: false, release: p.release });
    assert.ok(Math.abs(a.errDeg - 4) < 1e-9); assert.equal(a.rangeDeg, AIM.AIM_BAR.arcRangeDeg); assert.equal(a.zoneDeg, null);
});

test('a launch the correction leaves alone is not counted as assisted (inZone false, same velocity)', () => {
    const p = getPosition('ft'), params = courtWorld().params, sol = AIM.createSolver(params, releaseSpin)(p.release, p);
    const base = { axis: 'yaw', solution: sol, release: p.release, params, spin: releaseSpin, difficultyId: 'normal', enabled: true };
    for (const v of [yawed(sol.velocity, 8), { x: sol.velocity.x * 1.3, y: sol.velocity.y * 1.3, z: 0 }]) {
        const a = AIM.aimReadout(v, base);
        assert.equal(a.inZone, false); assert.deepEqual(a.correction.velocity, v);
    }
});
