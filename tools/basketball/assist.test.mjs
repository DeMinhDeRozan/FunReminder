// Phase 02C · shooting solver (all 11 positions, replayed) and Easy aim-correction gates
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as A from '../../web/js/basketball/core/assist.js';
import { POSITIONS, getPosition } from '../../web/js/basketball/core/positions.js';
import * as D from '../../web/js/basketball/core/difficulty.js';

const rot = (v, az) => { const c = Math.cos(az * Math.PI / 180), s = Math.sin(az * Math.PI / 180); return { x: v.x * c - v.z * s, y: v.y, z: v.x * s + v.z * c }; };

test('solver: every registered position has an unassisted make inside its ranges, replayed as a fresh shot', (t) => {
    assert.equal(POSITIONS.length, 11);
    const rows = [];
    for (const p of POSITIONS) {
        const s = A.solvePosition(p);
        assert.ok(s, p.id + ' has a make');
        assert.ok(s.angleDeg >= p.angleRangeDeg.min && s.angleDeg <= p.angleRangeDeg.max);
        assert.ok(s.speed >= p.speedRange.min && s.speed <= p.speedRange.max);
        const again = A.simulateShot(p.release, { ...s.velocity });                       // fresh replay
        assert.equal(again.made, true, p.id); assert.equal(again.t, s.result.t);
        const twice = A.solvePosition(p);
        assert.equal(twice.speed, s.speed);                                                  // reproducible
        const a = A.aimDirection(p.release), hv = Math.hypot(s.velocity.x, s.velocity.z);
        assert.ok(Math.abs(s.velocity.x / hv - a.x) < 1e-12 && Math.abs(s.velocity.z / hv - a.z) < 1e-12, 'aimed at the rim');
        rows.push(`${p.id} ${s.angleDeg}° ${s.speed.toFixed(4)} m/s -> ${again.kind} t=${again.t.toFixed(4)}`);
    }
    t.diagnostic(rows.join('\n'));
});

test('trajectory error is continuous and increasing in speed (bisection bracket)', () => {
    for (const id of ['ft', 'three_corner_left', 'full_court']) {
        const p = getPosition(id); let prev = -Infinity;
        for (let s = p.speedRange.min; s <= p.speedRange.max; s += 0.05) {
            const e = A.trajectoryError(p.release, A.launchVelocity(p.release, 52, s));
            assert.ok(Number.isFinite(e) && e > prev, id + ' at ' + s); assert.ok(e - prev < 1.5 || prev === -Infinity);
            prev = e;
        }
    }
});

test('aim correction: off unless Easy/Normal/Hard AND explicitly enabled; Realistic never; input preserved otherwise', () => {
    const p = getPosition('ft'), s = A.solvePosition(p), v = rot(A.launchVelocity(p.release, s.angleDeg, s.speed * 0.99), 1);
    for (const id of ['easy', 'normal', 'hard']) assert.equal(A.applyAimCorrection(v, { difficultyId: id, enabled: true, release: p.release }).applied, true, id);
    for (const [difficultyId, enabled] of [['easy', undefined], ['easy', false], ['easy', 'yes'], ['normal', false], ['hard', undefined], ['realistic', true], ['constructor', true]]) {
        const r = A.applyAimCorrection(v, { difficultyId, enabled, release: p.release });
        assert.equal(r.applied, false); assert.deepEqual(r.velocity, v); assert.notEqual(r.velocity, v);
    }
    assert.equal(D.getDifficulty('easy').aimCorrection.enabledByDefault, false);
});

test('aim correction: representative near misses become makes; already-made shots are untouched', (t) => {
    const p = getPosition('ft'), s = A.solvePosition(p), ctx = { difficultyId: 'easy', enabled: true, release: p.release };
    for (const [f, az] of [[0.99, 0], [1, 2], [1, 3]]) {
        const v = rot(A.launchVelocity(p.release, s.angleDeg, s.speed * f), az);
        const raw = A.simulateShot(p.release, v), c = A.applyAimCorrection(v, ctx), fixed = A.simulateShot(p.release, c.velocity);
        t.diagnostic(`ft speed ×${f}, aim ${az}°: raw ${raw.kind} -> corrected ${fixed.kind}`);
        assert.equal(raw.made, false); assert.equal(c.applied, true); assert.equal(fixed.made, true);
    }
    const v = A.launchVelocity(p.release, s.angleDeg, s.speed * 1.079);
    const c = A.applyAimCorrection(v, ctx);
    assert.equal(A.simulateShot(p.release, v).made, true); assert.equal(c.reason, 'already-made'); assert.deepEqual(c.velocity, v);
});

test('aim correction capture cone boundary: azimuth 4° and speed 8 %', () => {
    const p = getPosition('ft'), s = A.solvePosition(p), ctx = { difficultyId: 'easy', enabled: true, release: p.release };
    const base = A.launchVelocity(p.release, s.angleDeg, s.speed);
    const at = (f, az) => A.applyAimCorrection(rot(A.launchVelocity(p.release, s.angleDeg, s.speed * f), az), ctx);
    assert.equal(at(1, 3.9).applied, true); assert.equal(at(1, -3.9).applied, true);
    for (const r of [at(1, 4.1), at(1, -4.1), at(1.085, 0), at(0.915, 0)]) { assert.equal(r.applied, false); assert.equal(r.reason, 'out-of-cone'); }
    assert.equal(at(0.925, 0).applied, true);
    const out = at(1, 6); assert.deepEqual(out.velocity, rot(base, 6));
    assert.deepEqual(A.AIM_CORRECTION, { captureAzimuthDeg: 4, speedTolerance: 0.08 });
});
