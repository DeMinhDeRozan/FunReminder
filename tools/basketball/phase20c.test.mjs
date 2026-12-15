// Phase 20C. Exercise the game flow with the shipped skeleton and clips, without a renderer.
// Only materials are stubbed so Node does not need a browser image decoder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createShotFlow } from '../../web/js/basketball/immersive/shotFlow3d.js';
import { DRIVE } from '../../web/js/basketball/immersive/shotTuning.js';
import { advanceRim } from '../../web/js/basketball/immersive/court3d.js';
import { faceAtPress, faceLevel, ZONES } from '../../web/js/basketball/immersive/shotZone.js';
import { playArea } from '../../web/js/basketball/immersive/playerMotion.js';
import { planDrive, planShot, faceTimeline, windowMs, evaluateRelease, launchError } from '../../web/js/basketball/immersive/shotTiming.js';
import { shotVelocity } from '../../web/js/basketball/immersive/shotError.js';
import { createShotLifecycle } from '../../web/js/basketball/core/shotLifecycle.js';
import { createMovingHoop, hoopTrack } from '../../web/js/basketball/core/movingHoop.js';
import { releaseSpin, simulateShot, solveMovingShot } from '../../web/js/basketball/core/assist.js';
import { createSolver } from '../../web/js/basketball/classic/aim.js';
import { POSITIONS } from '../../web/js/basketball/core/positions.js';
import { DIFFICULTY_IDS } from '../../web/js/basketball/core/difficulty.js';
import { BALL, RIM } from '../../web/js/basketball/core/courtSpec.js';
import { readFileSync } from 'node:fs';
import { GLTFLoader } from '../../web/js/vendor/three/0.187.0/examples/jsm/loaders/GLTFLoader.js';
import { MeshStandardMaterial, Vector3 } from '../../web/js/vendor/three/0.187.0/three.module.js';
import { createPlayerRig } from '../../web/js/basketball/immersive/playerRig.js';
import { SHOOTER_URL } from '../../web/js/basketball/immersive/shooter3d.js';

async function loadRig() {
    const bytes = readFileSync(new URL(SHOOTER_URL));
    const loader = new GLTFLoader().register(() => ({ name: 'noImages', loadMaterial: async () => new MeshStandardMaterial() }));
    const gltf = await loader.parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length), '');
    return createPlayerRig(gltf, { seed: 19 });
}

const rig = await loadRig();
const noop = () => {};
function court() {
    const lc = createShotLifecycle(), events = [], results = [], log = [];
    lc.on('shot:release', e => events.push(e));
    lc.on('shot:result', e => results.push(e));
    const solve = createSolver(lc.world.params, releaseSpin);
    const deps = {
        lc, world: lc.world, solveFrom: (p, spot) => { assert.notEqual(flow.attempt?.plan.anim, 'dunk'); return solve(p, spot); }, rigBall: new Vector3(), player: rig,
        hooks: { reduced: () => false, canAim: () => true, ballInNet: () => false, status: noop },
        screen: { toast: noop }, meter: { start: noop, set: noop, result: noop, hide: noop },
        trace: s => log.push(s), paintHint: noop, startLoop: noop, draw: noop, placeMarks: noop, placePlayer: noop,
        moveInput: () => ({}), isHeld: () => true, rollPrank: () => false, abortPrank: noop,
        stepBanner: noop, clearBanner: noop, clearCelebration: noop
    };
    const flow = createShotFlow(deps);
    flow.reset();
    function approach(x, z, speed = 'sprint') {
        const h = Math.atan2(-x, -z), dt = 1 / 60;
        const dir = { x: Math.sin(h), z: Math.cos(h), m: 1 };
        flow.loco.place({ x, z }, h);
        const c = flow.loco;
        for (let i = 0; i < (speed === 'jog' ? 21 : 39); i++) {
            if (speed) c.step(dt, dir, { sprint: speed !== 'walk' });
            rig.locomotion(dt, { x: c.x, z: c.z, heading: h, speed: c.speed, hasBall: true });
        }
    }
    function fire(offset = 0, dt = 1 / 60) {
        assert.ok(flow.pressShot(0, { from: 'debug' }));
        const a = flow.attempt;
        const up = a.plan.tIdeal + offset;
        while (a.clock.t + dt < up) flow.stepShot(dt);
        flow.stepShot(up - a.clock.t);
        flow.releaseShot(up * 1000);
        for (let i = 0; i < 300 && !a.fired; i++) flow.stepShot(dt);
        assert.ok(a.fired);
        assert.deepEqual(lc.state.p, a.point);
        return a;
    }
    function finish() {
        for (let i = 0; i < 600 && (flow.attempt || !lc.result); i++) flow.stepShot(1 / 60);
        assert.equal(flow.attempt, null);
        assert.equal(events.length, results.length);
        return lc.result;
    }
    return { flow, lc, deps, log, approach, fire, finish, events, results };
}

test('20C rejects a poor approach before IK and checks reach before takeoff', () => {
    const options = { anim: 'formF', category: 'two', distance: 3, speed: 4 };
    const ctx = { x: 3, z: 0, heading: -Math.PI / 2, speed: 4 };
    const noProbe = () => assert.fail('unnecessary pose probe');
    for (const change of [{ speed: 0 }, { speed: 0.9 }, { x: 1 }, { x: 4.2 }, { x: -3 }, { heading: 0 }, { heading: 1 }]) {
        assert.equal(planDrive(options, { ...ctx, ...change }, noProbe), null);
    }
    assert.equal(planDrive({ ...options, anim: 'fadeaway' }, ctx, noProbe), null);
    assert.equal(planDrive({ ...options, category: 'three' }, ctx, noProbe), null);
    for (const bad of [{ reached: false }, { reachMargin: DRIVE.margin - 0.001 }, { movingDown: false },
                       { insideCylinder: false }, { aboveRim: 0 }]) {
        const probes = [];
        const plan = planDrive(options, ctx, (p, c) => {
            probes.push(p.anim);
            assert.equal(rig.inShot, false);
            const m = rig.measureDrive(p, c);
            return p.anim === 'dunk' ? { ...m, contact: { ...m.contact, ...bad } } : m;
        });
        assert.deepEqual(probes, ['dunk', 'layup']);
        assert.equal(plan.anim, 'layup');
    }
    const blocked = (p, c) => ({ ...rig.measureDrive(p, c), landAt: { x: p.drive.boardX, z: 0 } });
    assert.equal(planDrive(options, ctx, blocked), null);
});

test('20C real one- and two-hand dunks release once from the animated centre at different frame rates', () => {
    for (const [x, z, hand, fps] of [[3.7, 0, 'both', 30], [3.7, -3, 'R', 60], [3.7, 3, 'L', 144]]) {
        const c = court();
        c.approach(x, z, hand === 'both' ? 'jog' : 'sprint');
        const a = c.fire(0, 1 / fps), d = a.plan.drive;
        assert.equal(a.plan.anim, 'dunk');
        assert.equal(d.hand, hand);
        assert.equal(d.jump, DRIVE.dunk.jump + (hand === 'both' ? 0 : DRIVE.oneHandRise));
        assert.ok(Object.isFrozen(d) && Object.isFrozen(d.takeoffAt));
        assert.equal(a.plan.release, d.contact);
        assert.equal(a.plan.tIdeal, d.contact);
        assert.deepEqual(a.takeoff, d.takeoffAt);
        assert.deepEqual(a.point, a.contact.ball);
        assert.ok(a.point.y > RIM.topHeight && Math.hypot(a.point.x, a.point.z) < RIM.innerRadius - BALL.radius);
        assert.ok(a.contact.velocity.y < 0);
        assert.deepEqual(c.events[0].v0, a.contact.velocity);
        assert.deepEqual(c.events[0].w0, { x: 0, y: 0, z: 0 });
        assert.equal(c.lc.result, null);
        const r = c.finish();
        assert.equal(c.events.length, 1);
        assert.equal(r.finish, 'dunk');
        assert.equal(r.points, 2);
        assert.equal(c.flow.loco.speed, 0);
    }
});

test('20C a late moving-hoop dunk keeps its original target and physically misses', () => {
    const c = court();
    c.flow.setMovingHoop(true);
    for (let i = 0; i < 90; i++) c.flow.stepShot(1 / 60);
    c.approach(5, 0);
    const a = c.fire(0.39), rim = a.plan.drive.rim.centre;
    assert.equal(a.plan.anim, 'dunk');
    assert.notEqual(rim.x, RIM.centre.x);
    assert.deepEqual(a.point, a.contact.ball);
    const now = c.flow.flightTrack.offsetAt(0);
    assert.ok(Math.hypot(a.point.x - now.x, a.point.z - now.z) > RIM.innerRadius - BALL.radius);
    assert.deepEqual(c.events[0].v0, a.contact.velocity);
    const r = c.finish();
    assert.ok(r.rimContacts > 0 && !r.made);
    assert.equal(r.points, 0);
});

test('20C layup, bank and miss are decided by contacts, with one result per release', () => {
    for (const [offset, kind, points] of [[0, 'swish', 2], [0.163, 'bank', 2], [-0.2, 'miss', 0]]) {
        const c = court();
        c.approach(3.4, 0, 'walk');
        const a = c.fire(offset);
        assert.equal(a.plan.anim, 'layup');
        assert.deepEqual(a.point, a.contact.ball);
        assert.deepEqual(c.events[0].w0, releaseSpin(c.events[0].v0));
        const r = c.finish();
        assert.equal(r.finish, 'layup');
        assert.equal(r.kind, kind);
        assert.equal(r.points, points);
        assert.equal(r.boardContacts > 0, kind === 'bank');
        assert.equal(r.perfectSwish, kind === 'swish');
        assert.equal(c.results.length, 1);
    }
});

test('20C a cancelled gather emits nothing, and the next standing shot stays Form F', () => {
    const c = court();
    c.approach(5, 0);
    assert.ok(c.flow.pressShot(0, { from: 'debug' }));
    assert.equal(c.flow.attempt.plan.anim, 'dunk');
    assert.equal(c.flow.pressShot(0), false);
    c.flow.stepShot(0.1);
    assert.ok(c.flow.cancelShot('escape'));
    assert.equal(rig.inShot, false);
    assert.equal(c.flow.state, 'aim');
    assert.equal(c.events.length, 0);
    assert.equal(c.results.length, 0);
    c.approach(2, 0, null);
    assert.equal(c.fire().plan.anim, 'formF');
    assert.equal(c.finish().finish, undefined);
});

test('20C moving layup solves from the hand and respects the takeoff zone', () => {
    const c = court();
    c.flow.setMovingHoop(true);
    c.approach(3.4, 0, 'walk');
    const a = c.fire();
    assert.equal(a.plan.anim, 'layup');
    assert.notEqual(a.plan.drive.rim.centre.x, RIM.centre.x);
    assert.deepEqual(a.point, a.contact.ball);
    assert.equal(c.finish().points, 2);
    assert.equal(c.lc.result.distance, Math.hypot(a.takeoff.x, a.takeoff.z));
});

test('20C layup solver covers a full moving-hoop cycle at six approach angles', () => {
    const moving = createMovingHoop({ axis: { x: 1, z: 0 } });
    const { params } = createShotLifecycle().world;
    for (let i = 0; i < 40; i++) {
        const track = hoopTrack(moving, moving.period * i / 40);
        // The meter's easing puts the actual release about 45 ms after the target pose time.
        for (let deg = 0; deg < 90; deg += 15) {
            const rad = deg * Math.PI / 180;
            const p = { x: track.offsetAt(-0.045).x + DRIVE.layup.offset * Math.cos(rad),
                        y: DRIVE.layupHeight, z: DRIVE.layup.offset * Math.sin(rad) };
            const sol = solveMovingShot(p, DRIVE.layupLaunch, track, params, releaseSpin, DRIVE.movingLayup);
            assert.ok(sol?.result.made, 'phase ' + i + '/40 at ' + deg + ' deg');
        }
    }
});


test('20C the head sets the 90 degree threshold and the feet set the inclusive logo limit', () => {
    const area = playArea(), spot = { x: 5, z: 0 };
    const face = (heading, z = 0, x = spot.x) => faceAtPress({ x, z: 0 }, { x, z }, heading, RIM.centre, area);
    assert.equal(face(0), null);
    assert.equal(face(Math.PI), null);
    assert.equal(face(0, -0.01), null);
    assert.ok(face(0, 0.01));
    assert.ok(face(0.001));
    assert.ok(face(Math.PI - 0.001));
    assert.equal(face(-0.001), null);
    assert.ok(face(Math.PI / 2, 0, ZONES.logoFrom));
    assert.equal(face(Math.PI / 2, 0, ZONES.logoFrom + 0.001), null);
    assert.equal(faceAtPress(spot, spot, 0, { x: 0, z: 0.1 }, area), null);
    assert.ok(faceAtPress(spot, spot, 0, { x: 0, z: -0.1 }, area));
});

test('20C shortest turn, opposite lean, sideline and 180 degree tie choose real landing room', () => {
    const area = playArea();
    function pick(x, z, delta) {
        const spot = { x, z };
        return faceAtPress(spot, spot, Math.atan2(-x, -z) - delta, RIM.centre, area);
    }
    for (const sign of [1, -1]) {
        const f = pick(4, 0, sign * 2);
        assert.equal(f.turn.sign, sign);
        assert.ok(Math.abs(f.turn.amount - 2) < 1e-10);
        assert.equal(f.lean, sign > 0 ? 'R' : 'L');
        assert.equal(f.leanBy, 'turn');
        const z = sign * area.maxZ;
        const near = pick(4, z, -sign * 2);
        assert.equal(near.leanBy, 'sideline');
        assert.equal(near.lean, f.lean);
        assert.ok(near.room > 1);
        const tie = pick(4, z, Math.PI);
        assert.equal(tie.turn.sign, sign);
        assert.equal(tie.lean, near.lean);
    }
    const corner = pick(area.minX, area.maxZ, 2);
    assert.ok(corner.room >= 0 && corner.room < 1e-9);
});

test('20C within five degrees of a half turn, prefer room without changing the final heading', () => {
    const area = playArea(), deg = Math.PI / 180;
    for (const side of [-1, 1]) {
        // Leave enough space on both sides that the sideline override cannot mask a wrong turn.
        const spot = { x: 5, z: side * 2 };
        const facing = Math.atan2(-spot.x, -spot.z);
        for (const angle of [174.99, 175, 178, 180]) {
            const heading = facing + side * angle * deg;
            const face = faceAtPress(spot, spot, heading, RIM.centre, area);
            const sign = angle < 175 ? -side : side;
            assert.equal(face.turn.sign, sign, 'side ' + side + ', angle ' + angle);
            assert.equal(face.lean, sign > 0 ? 'R' : 'L');
            assert.equal(face.leanBy, 'turn');
            const final = heading + face.turn.sign * face.turn.amount;
            assert.ok(Math.abs(Math.sin((final - facing) / 2)) < 1e-12);
        }
    }
    const centre = { x: 5, z: 0 };
    const equal = faceAtPress(centre, centre, -Math.PI / 2 + 178 * deg, RIM.centre, area);
    assert.equal(equal.turn.sign, -1); // equal space keeps the shorter turn
});

test('20C faceaway range and level use the moving rim at press, measured from the feet', () => {
    const area = playArea(), hoop = createMovingHoop({ axis: { x: 3, z: 4 } });
    const near = hoop.offsetAt(hoop.period / 4), far = hoop.offsetAt(3 * hoop.period / 4);
    const pick = (d, rim) => {
        const feet = { x: 0.6 * d, z: 0.8 * d };
        const eye = { x: feet.x + 0.14, z: feet.z - 0.08 };
        return faceAtPress(feet, eye, Math.atan2(3, 4), rim, area);
    };
    const outside = ZONES.logoFrom + 0.25, inside = ZONES.logoFrom - 0.25;
    assert.equal(pick(outside, RIM.centre), null);
    assert.ok(pick(outside, near));
    assert.ok(pick(inside, RIM.centre));
    assert.equal(pick(inside, far), null);
    const face = pick(7.5, near);
    assert.ok(Math.abs(face.distance - 7) < 1e-12);
    assert.ok(Math.abs(face.level - faceLevel(7)) < 1e-12);
    assert.notEqual(face.level, faceLevel(7.5));
});

test('20C the moving faceaway limit does not turn a held fadeaway into a straight shot', () => {
    const { flow } = court();
    flow.setMovingHoop(true);
    const x = ZONES.logoFrom - 0.1;
    flow.loco.place({ x, z: 0 }, 1.2);
    // The FT axis runs along x. Stop with the hoop on the far side of its cycle.
    const steps = Math.round(flow.moving.period * 60 * (flow.moving.axis.x > 0 ? 0.75 : 0.25));
    for (let i = 0; i < steps; i++) flow.stepShot(1 / 60);
    assert.ok(x - flow.moving.offsetAt(flow.hoopTime).x > ZONES.logoFrom);
    assert.ok(flow.pressShot(0, { from: 'debug' }));
    assert.equal(flow.attempt.plan.anim, 'formF');
    flow.cancelShot('escape');
    assert.ok(flow.pressShot(0, { from: 'debug', fade: true }));
    assert.equal(flow.attempt.plan.anim, 'fadeaway');
    assert.ok(flow.attempt.plan.turn.amount > 0);
    flow.cancelShot('escape');
});

test('20C continuous faceLevel, immediate turn, face timing and difficulty windows', () => {
    assert.equal(faceLevel(0), 0);
    assert.equal(faceLevel(6.75), 0);
    assert.equal(faceLevel(8.3), 1);
    assert.equal(faceLevel(ZONES.logoFrom), 2);
    for (let d = 0; d < 11; d += 0.001) {
        const diff = faceLevel(d + 0.001) - faceLevel(d);
        assert.ok(diff >= 0 && diff < 0.002);
    }
    for (const [speed, factor] of [[0, 0.55], [1.6, 0.45], [5, 0.35]]) {
        const tl = faceTimeline(2, Math.PI, speed);
        assert.equal(tl.brake, 0);
        assert.equal(tl.turnStart, 0);
        assert.equal(tl.takeoff, 0.18);
        assert.ok(Math.abs(tl.release - 0.48) < 1e-10 && tl.land > tl.release && tl.end > tl.land);
        const opts = { style: 'faceaway', distance: 5, speed };
        assert.equal(windowMs(opts), windowMs({ distance: 5 }) * factor);
        assert.ok(windowMs({ ...opts, difficultyId: 'hard' }) < windowMs(opts));
    }
});

test('20C lateral launch error follows the lean, keeping carrier momentum', () => {
    for (const lean of ['L', 'R']) {
        const error = launchError(-2, { style: 'faceaway', lean });
        const v = shotVelocity({ make: { x: -5, y: 6, z: 0 }, point: { x: 5, y: 2.2, z: 0 },
            error, carrier: { x: 1, z: 0 }, params: createShotLifecycle().world.params, spin: releaseSpin });
        assert.equal(Math.sign(v.velocity.z), lean === 'L' ? 1 : -1);
        assert.ok(v.momentum.x > 0);
        assert.equal(Math.abs(launchError(0, { style: 'faceaway', lean }).lateral), 0);
    }
});

test('20C real rig locks face, straight and turnaround combos at press, keeps the clips beyond the line', () => {
    for (const [x, heading, combo, anim, style] of [[5, 1.2, false, 'faceaway', 'face'], [5, -1.57, true, 'fadeaway', 'fade'],
        [5, 1.2, true, 'fadeaway', 'fade'], [5, -1.57, false, 'formF', 'jump'], [12, 1.2, false, 'clip', 'jump']]) {
        const c = court();
        c.flow.loco.place({ x, z: 0 }, heading);
        for (let i = 0; i < 36; i++) c.flow.stepShot(1 / 60);
        c.deps.fadeHeld = () => combo;
        const a = c.fire();
        assert.equal(a.plan.anim, anim);
        if (anim === 'faceaway') {
            assert.equal(a.plan.release, a.plan.face.timeline.release);
            assert.equal(c.log.some(s => s.includes('faceaway stand-in')), !rig.supportsFaceaway);   // 20B-2: the native faceaway replaces the stand-in
            assert.ok(a.point.y > 1.6);
        }
        if (combo) assert.equal(a.plan.turn.amount === 0, heading < 0);
        assert.equal(c.events[0].style, style);
        assert.equal(c.finish().style, style);
    }
});

test('20C drive cues fire once at plant and result, aborted takeoff has no scoring release', () => {
    for (const [speed, style] of [['walk', 'layup'], ['sprint', 'dunk']]) {
        const c = court(), order = [];
        for (const name of ['takeoff', 'release', 'result']) c.lc.on('shot:' + name, e => order.push([name, e.style]));
        c.approach(speed === 'walk' ? 3.4 : 5, 0, speed);
        c.fire();
        assert.equal(c.finish().finish, style);
        assert.deepEqual(order, [['takeoff', style], ['release', style], ['result', style]]);
    }
    const c = court(), cues = [];
    c.lc.on('shot:takeoff', e => cues.push(e.attemptId));
    c.lc.on('shot:takeoff-cancel', e => cues.push(-e.attemptId));
    c.approach(5, 0);
    c.flow.pressShot(0, { from: 'debug' });
    for (let i = 0; i < 6; i++) c.flow.stepShot(0.1);
    c.flow.cancelShot('escape');
    assert.deepEqual(cues, [1, -1]);
    assert.equal(c.events.length + c.results.length, 0);
});

test('20C loads reach the visual spring at 480 Hz including fractional frames, and tolerate the old spring', () => {
    const load = { hands: 2, phase: 'hang', point: RIM.centre, force: { x: 0, y: -750, z: 0 } };
    let steps = 0, hangs = 0, carry = 0;
    const spring = { step(h) { assert.equal(h, 1 / 480); steps++; },
        hang(l, h) { assert.equal(l, load); assert.equal(h, 1 / 480); hangs++; } };
    for (let i = 0; i < 144; i++) carry = advanceRim(spring, load, 1 / 144, carry);
    assert.deepEqual([steps, hangs], [480, 480]);
    advanceRim(spring, null, 1 / 60);
    assert.deepEqual([steps, hangs], [488, 480]);
    advanceRim({ step: noop }, load, 1 / 60);
});

// Paired trials, not a prediction of human accuracy. Freeze each real release pose,
// then vary only the meter offset and difficulty. No aim correction or weather forces.
test('20C make rates by zone and difficulty from animated release points', () => {
    const zones = new Map();
    const spots = POSITIONS.map(p => ({ id: p.id, x: p.spot.x, z: p.spot.z, speed: null }));
    spots.push({ id: 'layup', x: 3.4, z: 0, speed: 'walk' });
    for (const { id, x, z, speed } of spots) {
        const c = court();
        c.approach(x, z, speed);
        const a = c.fire(), make = c.events[0].v0, point = a.point;
        assert.equal(a.plan.anim === 'layup' ? 'layup' : a.zone.zoneId, id);
        assert.ok(c.finish().made);
        const zone = speed ? 'layup' : a.zone.category;
        if (!zones.has(zone)) zones.set(zone, DIFFICULTY_IDS.map(() => 0));
        const rates = DIFFICULTY_IDS.map((difficultyId, i) => {
            const plan = planShot({ ...a.plan, difficultyId, clipRelease: a.plan.release, clipDuration: a.plan.end });
            const opts = { world: c.lc.world, params: c.lc.world.params, spin: releaseSpin };
            let made = 0;
            for (let ms = -200; ms <= 200; ms += 2) {
                const ev = evaluateRelease(plan, plan.tIdeal + ms / 1000);
                const error = launchError(ev.n);
                const { velocity } = shotVelocity({ ...opts, make, point, error, carrier: a.error.carrier });
                const result = simulateShot(point, velocity, opts);
                if (ms === 0) assert.ok(result.made);
                if (result.made) made++;
            }
            zones.get(zone)[i] += made;
            return made;
        });
        console.log(id, DIFFICULTY_IDS.join('/'), rates.join('/'), 'makes per 201');
        assert.ok(rates.every(n => n > 0 && n < 201), id);
    }
    // Board rebounds can invert two nearby rates at a single spot. Compare all
    // registered angles within each scoring zone, retaining the spot counts above.
    for (const [zone, counts] of zones) {
        assert.ok(counts.every((n, i) => !i || n < counts[i - 1]), zone + ' ' + counts);
    }
});
