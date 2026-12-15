// Phase 20C. Exercise the game flow with the shipped skeleton and clips, without a renderer.
// Only materials are stubbed so Node does not need a browser image decoder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createShotFlow } from '../../web/js/basketball/immersive/shotFlow3d.js';
import { DRIVE } from '../../web/js/basketball/immersive/shotTuning.js';
import { planDrive, planShot, evaluateRelease, launchError } from '../../web/js/basketball/immersive/shotTiming.js';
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
    const lc = createShotLifecycle(), events = [], results = [];
    lc.on('shot:release', e => events.push(e));
    lc.on('shot:result', e => results.push(e));
    const solve = createSolver(lc.world.params, releaseSpin);
    const deps = {
        lc, world: lc.world, solveFrom: (p, spot) => { assert.notEqual(flow.attempt?.plan.anim, 'dunk'); return solve(p, spot); }, rigBall: new Vector3(), player: rig,
        hooks: { reduced: () => false, canAim: () => true, ballInNet: () => false, status: noop },
        screen: { toast: noop }, meter: { start: noop, set: noop, result: noop, hide: noop },
        trace: noop, paintHint: noop, startLoop: noop, draw: noop, placeMarks: noop, placePlayer: noop,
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
    return { flow, lc, approach, fire, finish, events, results };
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
