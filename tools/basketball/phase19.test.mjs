// FunReminder Basketball V2 Phase 19: free movement, zones, timing meter, fadeaway timeline, launch error (pure modules).
// Run: node --test tools/basketball/phase19.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { inputVector, createLocomotion, headingToRim, playArea, shotState } from '../../web/js/basketball/immersive/playerMotion.js';
import { classifyShot, zoneFor, ZONES } from '../../web/js/basketball/immersive/shotZone.js';
import { windowMs, planShot, fadeTimeline, chooseTurn, evaluateRelease, feedbackFor, errorWeight, launchError, createShotClock,
         meterFill, meterWindow, gaitOf } from '../../web/js/basketball/immersive/shotTiming.js';
import { MOVE, FORM_F, FADE, METER, WINDOW_MS, FADE_WINDOW, MIN_WINDOW_MS } from '../../web/js/basketball/immersive/shotTuning.js';
import { shotVelocity } from '../../web/js/basketball/immersive/shotError.js';
import { dynamicPosition, getPosition, POSITIONS } from '../../web/js/basketball/core/positions.js';
import { COURT, LINES } from '../../web/js/basketball/core/courtSpec.js';
import { solvePosition, releaseSpin, trajectoryError, simulateShot } from '../../web/js/basketball/core/assist.js';
import { createWorld } from '../../web/js/basketball/core/physics.js';

const near = (a, b, e, m) => assert.ok(Math.abs(a - b) <= e, (m || '') + ` ${a} vs ${b} (±${e})`);
const run = (loco, secs, dir, o, fps = 60) => { const dt = 1 / fps; for (let i = 0; i < Math.round(secs * fps); i++) loco.step(dt, dir, o); return loco; };

test('Phase 19 movement: camera-relative input, normalised diagonals, walk / sprint speeds, inertia', () => {
    // camera looking toward -x (heading -90 deg): W walks to -x, D to -z (the camera's right)
    const w = inputVector(0, 1, -Math.PI / 2), d = inputVector(1, 0, -Math.PI / 2), wd = inputVector(1, 1, -Math.PI / 2);
    near(w.x, -1, 1e-12); near(w.z, 0, 1e-12); near(d.x, 0, 1e-12); near(d.z, -1, 1e-12);
    near(Math.hypot(wd.x, wd.z), 1, 1e-12, 'diagonal normalised'); near(wd.m, 1, 1e-12);
    const L = createLocomotion({ x: 8, z: 0 });
    near(L.heading, headingToRim({ x: 8, z: 0 }), 1e-12, 'starts facing the rim');
    run(L, 2, w); near(L.speed, MOVE.walkSpeed, 0.02, 'walk'); assert.equal(L.state, 'WALK_DRIBBLE');
    const L2 = createLocomotion({ x: 20, z: 0 }); run(L2, 2, w, { sprint: true }); near(L2.speed, MOVE.sprintSpeed, 0.05, 'sprint'); assert.equal(L2.state, 'RUN_DRIBBLE');
    const L3 = createLocomotion({ x: 20, z: 0 }); run(L3, 2, wd); near(L3.speed, MOVE.walkSpeed, 0.02, 'no diagonal advantage');
    // inertia: a moment after the keys are up it still moves, a second later it stands
    run(L2, 0.1, null); assert.ok(L2.speed > 1 && L2.speed < MOVE.sprintSpeed); run(L2, 2, null); assert.equal(L2.speed, 0); assert.equal(L2.state, 'IDLE_DRIBBLE');
});

test('Phase 19 movement: frame-rate independent, bounded by the court, locked drift keeps its own direction', () => {
    const a = run(createLocomotion({ x: 14, z: 0, heading: -Math.PI / 2 }), 1.5, inputVector(0, 1, -Math.PI / 2), { sprint: true }, 30);
    const b = run(createLocomotion({ x: 14, z: 0, heading: -Math.PI / 2 }), 1.5, inputVector(0, 1, -Math.PI / 2), { sprint: true }, 144);
    near(a.x, b.x, 0.03, '30 vs 144 fps distance'); near(a.speed, b.speed, 0.03);
    const c = run(createLocomotion({ x: 25, z: 6, heading: 0 }), 3, { x: 1, z: 1, m: 1 }, { sprint: true });
    const A = playArea();
    assert.ok(c.x <= A.maxX + 1e-9 && c.z <= A.maxZ + 1e-9, 'inside the lines');
    assert.ok(c.speed < 0.5, 'against the corner the speed is what the feet do');
    // a shot in progress: the momentum is a vector; turning to face the basket does not bend the drift
    const d = run(createLocomotion({ x: 10, z: 0, heading: Math.PI / 2 }), 1.5, inputVector(0, 1, Math.PI / 2), { sprint: true });
    const v0 = d.velocity, x0 = d.x, z0 = d.z;
    for (let i = 0; i < 20; i++) d.step(1 / 60, null, { locked: true, bleed: 2, face: -Math.PI / 2 });
    const mx = d.x - x0, mz = d.z - z0;
    assert.ok(mx > 0.5 && Math.abs(mz) < 1e-6, 'still drifting along +x');
    near(Math.atan2(mx, mz), Math.atan2(v0.x, v0.z), 1e-6);
    assert.ok(Math.abs(Math.atan2(Math.sin(d.heading + Math.PI / 2), Math.cos(d.heading + Math.PI / 2))) < 1.2, 'turned toward the basket');
    d.sync(3, 1, 0.5); assert.equal(d.x, 3); assert.equal(d.z, 1); near(d.heading, 0.5, 1e-12);
});

test('Phase 19 zones: the category comes from the takeoff spot and the court lines', () => {
    const c = (x, z, o) => classifyShot({ x, z }, o);
    assert.equal(c(LINES.freeThrowX, 0).category, 'free_throw');
    assert.equal(c(LINES.freeThrowX, 0).zoneId, 'ft');
    assert.equal(c(LINES.freeThrowX, 0, { speed: 2 }).category, 'two', 'a moving shot from the line is a two');
    assert.equal(c(LINES.freeThrowX, 0, { style: 'fadeaway' }).category, 'two', 'a fadeaway is never a free throw');
    assert.equal(c(1.5, 1).category, 'two');
    assert.equal(c(0.5, 6.5).category, 'two', 'inside the corner three line');
    assert.equal(c(0.5, 6.75).category, 'three', 'beyond the corner line');
    assert.equal(c(6.6, 0).category, 'two'); assert.equal(c(6.9, 0).category, 'three');
    assert.equal(c(8.5, 0).deep, true); assert.equal(c(8.5, 0).category, 'three');
    assert.equal(c(COURT.halfCourtX, 0).category, 'logo'); assert.equal(c(COURT.halfCourtX, 0).zoneId, 'logo');
    assert.equal(c(20, 0).category, 'full_court');
    assert.equal(c(5.0, 5.2).zoneId, 'three_wing_left'); assert.equal(c(5.0, -5.2).zoneId, 'three_wing_right');
    // every registered spot is classified as its own category (free throw included)
    for (const p of POSITIONS) assert.equal(c(p.spot.x, p.spot.z).category, p.category, p.id);
    assert.ok(ZONES.logoFrom > 9 && ZONES.fullCourtFrom > ZONES.logoFrom);
    assert.equal(zoneFor({ x: 1, z: -6.9 }, 'three'), 'three_corner_right');
});

test('Phase 19 dynamic position: same shape as a registered one, the solver makes from it', () => {
    const r = { x: 4.6, y: 2.31, z: 2.2 };
    const p = dynamicPosition({ x: 4.9, z: 2.3 }, 'two', r, 'elbow_left');
    assert.equal(p.id, 'elbow_left'); assert.equal(p.points, 2); assert.equal(p.dynamic, true); assert.equal(p.releaseHeight, 2.31);
    assert.deepEqual(Object.keys(getPosition('elbow_left')).filter(k => !(k in p)), [], 'all registered fields present');
    const s = solvePosition(p, createWorld().params, releaseSpin);
    assert.ok(s && s.speed > 0, 'a make exists from the real release point');
    assert.throws(() => dynamicPosition({ x: 1, z: 1 }, 'dunk', r, null));
});

test('Phase 19 timing windows: by distance (continuous), movement, fadeaway, difficulty, a floor', () => {
    const N = d => windowMs({ distance: d });
    near(N(1.2), 187, 4, 'close'); assert.ok(N(LINES.freeThrowX) >= 150 && N(LINES.freeThrowX) <= 180, 'free throw 150-180');
    assert.ok(N(5.5) >= 120 && N(5.5) <= 150, 'two'); assert.ok(N(7) >= 90 && N(7) <= 120, 'three');
    assert.ok(N(9) >= 65 && N(9) <= 90, 'deep three'); assert.ok(N(COURT.halfCourtX) >= 40 && N(COURT.halfCourtX) <= 60, 'logo');
    assert.ok(N(15) >= 25 && N(15) <= 45, 'beyond half'); assert.ok(N(26) >= 15 && N(26) <= 30, 'full court');
    for (let d = 0.5; d < 27; d += 0.25) assert.ok(N(d + 0.25) <= N(d) + 1e-9, 'never wider farther out');
    for (let d = 0.5; d < 27; d += 0.01) assert.ok(Math.abs(N(d + 0.01) - N(d)) < 1, 'no step at a line ' + d.toFixed(2));
    const st = windowMs({ distance: 5, style: 'fadeaway', speed: 0 }), wk = windowMs({ distance: 5, style: 'fadeaway', speed: 1.6 }), rn = windowMs({ distance: 5, style: 'fadeaway', speed: 5 });
    near(st / N(5), FADE_WINDOW.standing, 1e-9); near(wk / N(5), FADE_WINDOW.walking, 0.01); near(rn / N(5), FADE_WINDOW.running, 0.01);
    assert.ok(windowMs({ distance: 5, speed: 5 }) < N(5), 'a running shot is harder');
    assert.ok(windowMs({ distance: 5, difficultyId: 'easy' }) > N(5) && windowMs({ distance: 5, difficultyId: 'hard' }) < N(5) && windowMs({ distance: 5, difficultyId: 'realistic' }) < windowMs({ distance: 5, difficultyId: 'hard' }));
    assert.ok(windowMs({ distance: 5, assist: true }) > N(5));
    assert.ok(windowMs({ distance: 26, style: 'fadeaway', speed: 5, difficultyId: 'realistic' }) >= MIN_WINDOW_MS, 'minimum');
});

test('Phase 19 Form F plan and the fadeaway timeline (no pause; brake only when running; jump before the turn ends)', () => {
    const f = planShot({ anim: 'formF', distance: 4.2, category: 'free_throw' });
    assert.equal(f.tIdeal, FORM_F.release); assert.equal(f.tIdeal, 0.88); near(f.tFill, 0.88 / METER.idealFrac, 1e-12);
    const w = meterWindow(f); near(w.ideal, METER.idealFrac, 1e-12); assert.ok(w.from < w.ideal && w.ideal < w.to);
    for (const [v, gait] of [[0, 'standing'], [1.6, 'walking'], [5, 'running']]) {
        assert.equal(gaitOf(v), gait);
        const t = fadeTimeline(v, Math.PI);
        if (gait === 'running') assert.ok(t.brake >= 0.1 && t.brake <= 0.25, 'brief brake ' + t.brake);
        else assert.equal(t.brake, 0, gait + ': no brake');
        assert.ok(t.turnStart <= t.brake + FADE.turnStart + 1e-9, 'the turn starts right after the brake / at once');
        assert.ok(t.takeoff < t.turnEnd, gait + ': the jump starts before the rotation is complete');
        assert.ok(t.release >= t.turnEnd, 'released facing the basket');
        assert.ok(t.land > t.release && t.end > t.land);
    }
    // the turn: left of the basket turns one way, right the other (right-handed shooter), always a real turnaround
    const L = chooseTurn(Math.PI / 2, -Math.PI / 2, 2.5), R = chooseTurn(Math.PI / 2, -Math.PI / 2, -2.5);
    assert.equal(L.sign, -R.sign);
    assert.ok(L.amount >= FADE.minTurnDeg * Math.PI / 180 - 1e-9 && L.amount <= FADE.maxTurnDeg * Math.PI / 180 + 1e-9);
    const p = planShot({ anim: 'fadeaway', speed: 5, distance: 6, category: 'two', turn: L });
    assert.equal(p.style, 'fadeaway'); assert.equal(p.tIdeal, p.fade.release);
    assert.equal(shotState(p, 0.05), 'BRAKING'); assert.equal(shotState(p, p.fade.turnStart + 0.05), 'TURNAROUND');
});

test('Phase 19 feedback, overcharge, continuous error', () => {
    const p = planShot({ anim: 'formF', distance: 4.2, category: 'free_throw' });
    const at = ms => evaluateRelease(p, p.tIdeal + ms / 1000);
    assert.equal(at(0).id, 'excellent'); assert.equal(at(0).n, 0);
    assert.equal(at(p.windowMs / 2 - 1).id, 'excellent'); assert.equal(at(-p.windowMs / 2 + 1).id, 'excellent');
    assert.equal(at(p.windowMs * 0.7).id, 'slightly_late'); assert.equal(at(-p.windowMs * 0.7).id, 'slightly_early');
    assert.equal(at(p.windowMs * 1.2).id, 'late'); assert.equal(at(-p.windowMs * 1.2).id, 'early');
    assert.equal(at(-p.windowMs * 2).id, 'very_early');
    const o = evaluateRelease(p, p.tFill + 0.3); assert.equal(o.overcharged, true); assert.equal(o.id, 'very_late'); near(o.t, p.tFill, 1e-12);
    assert.equal(feedbackFor(0).label, 'Excellent');
    assert.equal(errorWeight(0), 0);
    for (let n = -6; n < 6; n += 0.01) assert.ok(Math.abs(errorWeight(n + 0.01) - errorWeight(n)) < 0.03, 'continuous at ' + n.toFixed(2));
    const e0 = launchError(0), eE = launchError(-2), eL = launchError(2);
    assert.equal(e0.along, 0); assert.equal(e0.angleDeg, 0); assert.equal(e0.momentum, 0);
    assert.ok(eE.along < 0 && eE.angleDeg < 0 && eL.along > 0 && eL.angleDeg > 0, 'early short and flat, late long and high');
    assert.ok(launchError(2, { style: 'fadeaway', turnSign: 1 }).lateral !== 0 && launchError(2).lateral === 0, 'a mistimed fadeaway drifts sideways');
    near(meterFill(p, p.tIdeal), METER.idealFrac, 1e-12);
});

test('Phase 19 shot clock: synced to the release pose, fires once, frame-rate independent, never freezes', () => {
    const p = planShot({ anim: 'formF', distance: 4.2, category: 'free_throw' });
    const fire = (fps, up) => {
        const c = createShotClock(p), dt = 1 / fps; let fired = 0, at = null, t = 0, last = 0, still = 0;
        for (let i = 0; i < fps * 3; i++) {
            if (up !== null && t + dt >= up && c.upAt === null) { c.release(up); }
            const r = c.step(dt); t += dt;
            if (r.released) { fired++; at = r.at; }
            if (!c.fired && c.a <= last + 1e-12) still++;
            last = c.a;
        }
        return { fired, at, still, a: c.a };
    };
    for (const fps of [30, 60, 144]) {
        const r = fire(fps, p.tIdeal);
        assert.equal(r.fired, 1, 'once'); assert.ok(r.at >= p.tIdeal - 1e-9 && r.at < p.tIdeal + 0.15, fps + ' fps: ' + r.at);
        assert.equal(r.still, 0, 'the motion never freezes while held');
    }
    near(fire(30, p.tIdeal).at, fire(144, p.tIdeal).at, 0.012, '30 vs 144 fps');
    assert.ok(fire(60, p.tIdeal - 0.25).at >= p.tMin - 1e-9, 'early: not before the minimum release pose');
    assert.ok(fire(60, p.tIdeal + 0.2).at > p.tIdeal + 0.2, 'late: after Space came up');
    const held = createShotClock(p); for (let i = 0; i < 600; i++) held.step(1 / 60); assert.equal(held.fired, false, 'held: the ball never leaves on its own');
    assert.ok(held.a < p.release && held.a > p.release - 0.08);
    const auto = createShotClock(p); auto.releaseAuto(); let at = null; for (let i = 0; i < 120 && at === null; i++) { const r = auto.step(1 / 60); if (r.released) at = r.at; }
    near(at, p.tIdeal, 1e-9, 'auto = exactly the release pose at 1x');
});

test('Phase 19 launch error: n = 0 is the make; early / late miss short / long through the physics', () => {
    const W = createWorld(), point = { x: 4.0, y: 2.35, z: 0.3 };
    const pos = dynamicPosition({ x: 4.3, z: 0.3 }, 'two', point, 'ft');
    const make = solvePosition(pos, W.params, releaseSpin).velocity;
    const same = shotVelocity({ make, point, error: launchError(0), params: W.params, spin: releaseSpin });
    assert.deepEqual(same.velocity, { x: make.x, y: make.y, z: make.z });
    assert.ok(simulateShot(point, same.velocity, { spin: releaseSpin }).made);
    const e0 = trajectoryError(point, make, W.params, releaseSpin);
    const short = shotVelocity({ make, point, error: launchError(-4), params: W.params, spin: releaseSpin }).velocity;
    const long = shotVelocity({ make, point, error: launchError(4), params: W.params, spin: releaseSpin }).velocity;
    assert.ok(trajectoryError(point, short, W.params, releaseSpin) < e0 - 0.15, 'very early lands short');
    assert.ok(trajectoryError(point, long, W.params, releaseSpin) > e0 + 0.15, 'very late lands long');
    assert.ok(!simulateShot(point, short, { spin: releaseSpin }).made && !simulateShot(point, long, { spin: releaseSpin }).made);
    const mom = shotVelocity({ make, point, error: { along: 0, angleDeg: 0, lateral: 0, momentum: 0.5 }, carrier: { x: 2, z: 0 }, params: W.params, spin: releaseSpin });
    near(mom.velocity.x - make.x, 1, 1e-12, 'half of the run left uncompensated');
});

test('Phase 19 sources: Space shoots, the left mouse button does not, one loop, no per-frame shot allocation in the rig', () => {
    const c3 = readFileSync(new URL('../../web/js/basketball/immersive/court3d.js', import.meta.url), 'utf8');
    assert.match(c3, /code === 'Space'/); assert.ok(!/dragRelease|launchFromPull3d|setPointerCapture\(e\.pointerId\);\s*\n\s*drag = /.test(c3));
    assert.match(c3, /left click: no shot/);
    assert.equal((c3.match(/requestAnimationFrame\(/g) || []).length, 2, 'one loop owner (startLoop + frame)');
    const rig = readFileSync(new URL('../../web/js/basketball/immersive/playerRig.js', import.meta.url), 'utf8');
    assert.match(rig, /pv\[pvi\] \|\| \(pv\[pvi\] = new T\.Vector3\(\)\)/, 'pooled scratch vectors');
    assert.match(rig, /mixer\.uncacheClip\(cl\)/, 'fresh clip bindings (Three r187 PropertyMixer)');
});
