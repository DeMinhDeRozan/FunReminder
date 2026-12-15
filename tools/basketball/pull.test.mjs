// Phase 04 decision 3: gentler, strictly increasing pull -> speed mapping near the perfect fraction (same for every
// difficulty), power feedback derived from the actual launch, measured pixel windows as regression floors.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createWorld } from '../../web/js/basketball/core/physics.js';
import { createCourtColliders } from '../../web/js/basketball/core/colliders.js';
import { POSITIONS, getPosition } from '../../web/js/basketball/core/positions.js';
import { simulateShot, launchVelocity, releaseSpin } from '../../web/js/basketball/core/assist.js';
import * as AIM from '../../web/js/basketball/classic/aim.js';
import { near } from './_helpers.mjs';

const W = createWorld(undefined, createCourtColliders({ walls: true })), solve = AIM.createSolver(W.params, releaseSpin);
const P = AIM.PULL;

test('mapping keeps its endpoints and the perfect point for every position', () => {
    for (const p of POSITIONS) {
        const s = solve(p.release, p).speed, { lo, hi } = AIM.pullSpeedRange(s, p.speedRange);
        near(AIM.speedForPull(0, s, p.speedRange), lo, 1e-12, p.id + ' low end');
        near(AIM.speedForPull(P.perfect, s, p.speedRange), s, 1e-12, p.id + ' perfect');
        near(AIM.speedForPull(1, s, p.speedRange), hi, 1e-12, p.id + ' high end');
        assert.ok(lo <= 0.6 * s + 1e-12 && hi >= 1.3 * s - 1e-12, p.id + ' weak and strong misses stay reachable');
    }
});

test('strictly increasing and continuous: no plateau, no jump (20 001 samples per position)', () => {
    for (const p of POSITIONS) {
        const s = solve(p.release, p).speed, N = 20000;
        let prev = -Infinity, maxJump = 0;
        for (let i = 0; i <= N; i++) {
            const v = AIM.speedForPull(i / N, s, p.speedRange);
            assert.ok(v > prev, p.id + ' increasing at u=' + i / N);
            if (i) maxJump = Math.max(maxJump, v - prev);
            prev = v;
        }
        const { lo, hi } = AIM.pullSpeedRange(s, p.speedRange);
        assert.ok(maxJump < 3 * (hi - lo) / N, p.id + ' continuous (max step ' + maxJump + ')');
    }
});

test('local resolution at the perfect point is 1/nearSlope (3.3x) finer than the old linear mapping, both sides', () => {
    assert.equal(P.nearSlope, 0.3);
    const p = getPosition('ft'), s = solve(p.release, p).speed, { lo, hi } = AIM.pullSpeedRange(s, p.speedRange), h = 1e-6;
    const below = (s - AIM.speedForPull(P.perfect - h, s, p.speedRange)) / h, above = (AIM.speedForPull(P.perfect + h, s, p.speedRange) - s) / h;
    near(below / ((s - lo) / P.perfect), 0.3, 1e-4);
    near(above / ((hi - s) / (1 - P.perfect)), 0.3, 1e-4);
});

test('cancellation threshold and the perfect pull are unchanged; the mapping takes no difficulty input', () => {
    const p = getPosition('ft'), sol = solve(p.release, p), ctx = { release: p.release, pos: p, solution: sol };
    assert.equal(AIM.launchFromPull({ a: 10, b: 12 }, 150, ctx), null);                        // 15.6 px < 16
    assert.ok(AIM.launchFromPull({ a: 10, b: 13 }, 150, ctx));
    const r = AIM.launchFromPull(AIM.perfectLaunchVector(sol, 150), 150, ctx);
    near(r.speed, sol.speed, 1e-9); near(r.angleDeg, sol.angleDeg, 1e-9);
    assert.ok(simulateShot(p.release, r.velocity, { world: W, spin: releaseSpin }).made);
    const src = readFileSync(new URL('../../web/js/basketball/classic/aim.js', import.meta.url), 'utf8');
    const fn = src.slice(src.indexOf('export function speedForPull'), src.indexOf('export function launchPower'));
    assert.ok(!/difficult/i.test(fn));
    const court = readFileSync(new URL('../../web/js/basketball/classic/court2d.js', import.meta.url), 'utf8');
    for (const m of court.matchAll(/launchFromPull\(([^;]*)\)/g)) assert.ok(!/difficult/i.test(m[1]), 'launchFromPull never sees difficulty');
});

test('power feedback is derived from the actual launch speed', () => {
    const p = getPosition('three_top'), sol = solve(p.release, p), ctx = { release: p.release, pos: p, solution: sol };
    for (const len of [20, 60, 93, 120, 150]) {
        const r = AIM.launchFromPull({ a: len * Math.cos(0.9), b: len * Math.sin(0.9) }, 150, ctx), { lo, hi } = AIM.pullSpeedRange(sol.speed, p.speedRange);
        near(r.power.pctOfMake, r.speed / sol.speed * 100, 1e-9);
        near(r.power.fraction, (r.speed - lo) / (hi - lo), 1e-9);
        near(Math.hypot(r.velocity.x, r.velocity.y, r.velocity.z), r.speed, 1e-9);
    }
    const perfect = AIM.launchFromPull(AIM.perfectLaunchVector(sol, 150), 150, ctx);
    near(perfect.power.pctOfMake, 100, 1e-9); near(perfect.power.fraction, perfect.power.perfectFraction, 1e-12);
    // Phase 10: both courts hand the launch's own power (L.power, from launchPower) to the shared live meter
    const rd = f => readFileSync(new URL('../../web/js/basketball/' + f, import.meta.url), 'utf8');
    const court = rd('classic/court2d.js'), c3 = rd('immersive/court3d.js'), meter = rd('classic/powerMeter.js');
    assert.match(court, /meter\.show\(L\.power/); assert.match(court, /L\.power\.pctOfMake/); assert.ok(!/L\.u \* 100/.test(court));
    // Phase 19: Immersive 3D has no pull any more: its meter is the timing meter (immersive/shotMeter.js), fed by the
    // plan's own window (immersive/shotTiming.js meterWindow / meterFill)
    assert.ok(!/launchFromPull3d/.test(c3)); assert.match(c3, /meter\.start\(meterWindow\(plan\)\)/); assert.match(c3, /meter\.set\(meterFill\(/);
    assert.match(meter, /power\.fraction/); assert.match(meter, /power\.perfectFraction/);
});

test('measured pixel make windows (spot, release spin) do not shrink below the Phase 04 measurement', () => {
    // measurePull.mjs, maxPull 150: ft 13.85 px (old 5.4), three_top 11.15 (old 3.95), logo 7.3 (old 2.5), full_court 4.85 (old 1.55)
    const win = (id, maxPull) => {
        const pos = getPosition(id), sol = solve(pos.release, pos), L0 = maxPull * P.perfect;
        const made = len => simulateShot(pos.release, launchVelocity(pos.release, sol.angleDeg, AIM.speedForPull(Math.min(len, maxPull) / maxPull, sol.speed, pos.speedRange)), { world: W, spin: releaseSpin }).made;
        let a = 0, b = 0;
        while (made(L0 + a - 0.05)) a -= 0.05;
        while (L0 + b + 0.05 <= maxPull && made(L0 + b + 0.05)) b += 0.05;
        return b - a;
    };
    assert.ok(win('ft', 150) >= 13, 'ft 150');
    assert.ok(win('three_top', 150) >= 10.5, 'three_top 150');
    assert.ok(win('ft', 56) >= 4.8, 'ft 56');
    assert.ok(win('full_court', 150) >= 4.5, 'full_court 150');
});
