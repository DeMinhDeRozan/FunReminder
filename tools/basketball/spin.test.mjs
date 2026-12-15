// Phase 04 decision 2: one deterministic release-spin policy (3 rev/s backspin about normalize(v × up)) used identically
// by the solver, made-shot replay, Easy correction, preview and the lifecycle release, as court2d.js wires it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createWorld, createBallState, step } from '../../web/js/basketball/core/physics.js';
import { createCourtColliders } from '../../web/js/basketball/core/colliders.js';
import { POSITIONS, getPosition } from '../../web/js/basketball/core/positions.js';
import { createShotLifecycle } from '../../web/js/basketball/core/shotLifecycle.js';
import { RELEASE_SPIN, releaseSpin, solvePosition, simulateShot, launchVelocity, trajectoryError } from '../../web/js/basketball/core/assist.js';
import * as AIM from '../../web/js/basketball/classic/aim.js';
import { near } from './_helpers.mjs';

const W6PI = 6 * Math.PI;
const courtWorld = () => createWorld(undefined, createCourtColliders({ walls: true }));

test('policy: 3 rev/s = 6π rad/s backspin about normalize(v × up); zero horizontal velocity is safe', () => {
    assert.equal(RELEASE_SPIN.revPerSec, 3);
    const w = releaseSpin({ x: -5, y: 6, z: 0 });                 // toward -x (the rim): backspin about -z
    near(w.x, 0, 1e-12); near(w.y, 0, 1e-12); near(w.z, -W6PI, 1e-12);
    const d = { x: -3, y: 4, z: 2 }, s = releaseSpin(d), h = Math.hypot(d.x, d.z);
    near(Math.hypot(s.x, s.y, s.z), W6PI, 1e-12, 'magnitude');
    near(s.x * d.x + s.z * d.z, 0, 1e-12, 'perpendicular to the horizontal launch');
    near(s.x, -d.z / h * W6PI, 1e-12); near(s.z, d.x / h * W6PI, 1e-12);
    assert.deepEqual({ ...releaseSpin({ x: 0, y: 7, z: 0 }) }, { x: 0, y: 0, z: 0 });
    assert.deepEqual({ ...releaseSpin({ x: 1e-9, y: -2, z: 0 }) }, { x: 0, y: 0, z: 0 });
    assert.ok(Object.isFrozen(w));
    // the low-level default is still no spin
    assert.deepEqual({ ...createBallState({ x: 5, y: 2, z: 0 }, { x: -5, y: 5, z: 0 }).w }, { x: 0, y: 0, z: 0 });
});

test('backspin lifts in flight (Magnus), so the solver must solve WITH it: spun error at the zero-spin speed is long', () => {
    const p = getPosition('three_top'), s0 = solvePosition(p), v = launchVelocity(p.release, s0.angleDeg, s0.speed);
    near(trajectoryError(p.release, v), 0, 1e-6, 'zero-spin solution hits the rim plane centre');
    assert.ok(trajectoryError(p.release, v, undefined, releaseSpin) > 0.01, 'with backspin the same launch carries further');
});

test('all 11 positions: spun solution is made with spun replay, and differs from the zero-spin speed', (t) => {
    const lines = [];
    for (const p of POSITIONS) {
        const s = solvePosition(p, undefined, releaseSpin), s0 = solvePosition(p);
        assert.ok(s, p.id + ' solvable with spin');
        assert.ok(simulateShot(p.release, s.velocity, { spin: releaseSpin }).made, p.id + ' replay with spin');
        assert.ok(s.speed >= p.speedRange.min && s.speed <= p.speedRange.max);
        lines.push(`${p.id} ${s.angleDeg}° ${s0.speed.toFixed(3)} -> ${s.speed.toFixed(3)} m/s`);
        assert.ok(Math.abs(s.speed - s0.speed) > 1e-4 || s.angleDeg !== s0.angleDeg, p.id + ' spin changed the solution');
    }
    t.diagnostic(lines.join(' | '));
});

test('retry origins (off-rack floor spots at release height) solve and make with the same policy', () => {
    const solve = AIM.createSolver(courtWorld().params, releaseSpin), ft = getPosition('ft'), three = getPosition('three_top');
    for (const [pos, rel] of [[ft, { x: 3.1, y: ft.releaseHeight, z: 1.4 }], [ft, { x: 2.0, y: ft.releaseHeight, z: -2.0 }],
                              [three, { x: 5.5, y: three.releaseHeight, z: 3.0 }], [three, { x: 1.0, y: three.releaseHeight, z: -6.0 }]]) {
        const s = solve(rel, pos);
        assert.ok(s.made, JSON.stringify(rel));
        assert.ok(simulateShot(rel, s.velocity, { spin: releaseSpin, world: courtWorld() }).made);
    }
});

test('solver and preview caches are bound to their spin policy (zero-spin and spun caches never mix)', () => {
    const P = courtWorld().params, p = getPosition('ft');
    const spun = AIM.createSolver(P, releaseSpin)(p.release, p), flat = AIM.createSolver(P)(p.release, p);
    assert.notEqual(spun.speed, flat.speed);
    const w = courtWorld(), a = AIM.createPreview(w, releaseSpin).path(p.release, spun.velocity, 1), b = AIM.createPreview(w).path(p.release, spun.velocity, 1);
    assert.ok(Math.abs(a.points.at(-1).y - b.points.at(-1).y) > 1e-4 || a.points.length !== b.points.length);
});

test('preview == lifecycle replay point for point, with the release spin (registered spot and a retry origin)', () => {
    for (const [pos, rel] of [[getPosition('ft'), null], [getPosition('three_wing_left'), { x: 4.0, y: 2.2, z: 4.4 }]]) {
        const w = courtWorld(), release = rel || pos.release;
        const sol = AIM.createSolver(w.params, releaseSpin)(release, pos);
        const path = AIM.createPreview(w, releaseSpin).path(release, sol.velocity, 1);
        const lc = createShotLifecycle({ world: courtWorld() }), seen = [];
        lc.release(rel ? { point: release, velocity: sol.velocity, angularVelocity: releaseSpin(sol.velocity) }
                       : { position: pos.id, velocity: sol.velocity, angularVelocity: releaseSpin(sol.velocity) });
        for (let i = 1; i <= path.points.length * 2; i++) { lc.frame(1 / 240); if (i % 2 === 0) seen.push({ ...lc.state.p }); }
        for (let i = 1; i < path.points.length; i++) {
            const a = path.points[i], b = seen[i - 1];
            assert.ok(Math.abs(a.x - b.x) + Math.abs(a.y - b.y) + Math.abs(a.z - b.z) < 1e-9, pos.id + ' sample ' + i);
        }
    }
});

test('Aim correction solves with the same spin; the released spin comes from the CORRECTED velocity', () => {
    const p = getPosition('ft'), sol = AIM.createSolver(courtWorld().params, releaseSpin)(p.release, p);
    const near = { x: sol.velocity.x * 1.03, y: sol.velocity.y * 1.03, z: sol.velocity.z * 1.03 };
    assert.ok(!simulateShot(p.release, near, { spin: releaseSpin }).made, 'the input is a miss');
    const c = AIM.correctAtRelease(near, { difficultyId: 'easy', enabled: true, release: p.release, spin: releaseSpin });
    assert.ok(c.applied);
    assert.ok(simulateShot(p.release, c.velocity, { angularVelocity: releaseSpin(c.velocity) }).made, 'corrected + its own spin makes');
    for (const d of ['normal', 'hard']) assert.equal(AIM.correctAtRelease(near, { difficultyId: d, enabled: true, release: p.release, spin: releaseSpin }).applied, true, d);
    assert.equal(AIM.correctAtRelease(near, { difficultyId: 'realistic', enabled: true, release: p.release, spin: releaseSpin }).applied, false);
});

test('court2d wires the single policy everywhere it launches or predicts', () => {
    const src = readFileSync(new URL('../../web/js/basketball/classic/court2d.js', import.meta.url), 'utf8');
    assert.match(src, /createSolver\(world\.params, releaseSpin\)/);
    assert.match(src, /createPreview\(world, releaseSpin\)/);
    assert.match(src, /const angularVelocity = releaseSpin\(velocity\);/);
    assert.equal((src.match(/lc\.release\(\{[^}]*angularVelocity/g) || []).length, 2, 'both lifecycle releases pass spin');
    assert.match(src, /aimReadout\(L\.velocity, \{[^}]*spin: releaseSpin/);        // Phase 13: correction goes through the aim readout
    assert.ok(!/lc\.release\(\{(?![^}]*angularVelocity)[^}]*\}/.test(src), 'no release without spin');
});

test('the policy is identical for every difficulty (spin never reads difficulty)', () => {
    const src = readFileSync(new URL('../../web/js/basketball/core/assist.js', import.meta.url), 'utf8');
    const fn = src.slice(src.indexOf('export function releaseSpin'), src.indexOf('const spinOf'));
    assert.ok(!/difficult/i.test(fn));
});
