// Phase 20B-2 (Opus): faceaway motion, dunk hang + rim load, posture, dunk camera shake and framing.
// Runs the real rig (shooter.glb through GLTFLoader with a material stub, as phase20c.test.mjs does).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { GLTFLoader } from '../../web/js/vendor/three/0.187.0/examples/jsm/loaders/GLTFLoader.js';
import { MeshStandardMaterial, Vector3 } from '../../web/js/vendor/three/0.187.0/three.module.js';
import { createPlayerRig, FACE_POSE, DRIVE_MOTION, DRIBBLE } from '../../web/js/basketball/immersive/playerRig.js';
import { SHOOTER_URL } from '../../web/js/basketball/immersive/shooter3d.js';
import { planShot, chooseTurn } from '../../web/js/basketball/immersive/shotTiming.js';
import { classifyShot, faceAtPress } from '../../web/js/basketball/immersive/shotZone.js';
import { stepCamera, SHOT_CAMERA } from '../../web/js/basketball/immersive/camera3d.js';
import { labDrivePlan } from './preview/drivePlan.js';
import { RIM } from '../../web/js/basketball/core/courtSpec.js';

async function loadRig() {
    const bytes = readFileSync(new URL(SHOOTER_URL));
    const loader = new GLTFLoader().register(() => ({ name: 'noImages', loadMaterial: async () => new MeshStandardMaterial() }));
    const gltf = await loader.parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length), '');
    return createPlayerRig(gltf, { seed: 19 });
}
const rig = await loadRig();
const toRim = (x, z) => Math.atan2(RIM.centre.x - x, RIM.centre.z - z);

function runDrive(hand, o = {}) {
    const x = 4.6, z = 0.7, h = toRim(x, z), ctx = { x, z, heading: h, speed: 6, toBasket: h };
    const plan = labDrivePlan('dunk', rig, ctx, { hand, ...o }), d = plan.drive;
    rig.beginShot(plan, ctx);
    const frames = [];
    for (let t = 0; t <= plan.end + 1e-9; t += 1 / 120) {
        rig.shotFrame(t, 1 / 120, ctx);
        const L = rig.rimLoad;
        frames.push({ t, load: L && { phase: L.phase, hands: L.hands, fy: L.force.y, p: { ...L.point } },
                      hl: rig.boneWorld('hand_L', new Vector3()), hr: rig.boneWorld('hand_R', new Vector3()),
                      hd: rig.boneWorld('head', new Vector3()), hip: rig.boneWorld('hips', new Vector3()).y, heading: rig.group.rotation.y });
    }
    rig.endShot?.();
    return { plan, d, frames };
}

test('20B-2 constants: frozen, motion-only, in range', () => {
    assert.ok(Object.isFrozen(FACE_POSE) && Object.isFrozen(FACE_POSE.roll));
    assert.deepEqual([...FACE_POSE.roll].map(v => v > 0), [true, true, true]);
    assert.ok(FACE_POSE.roll[0] > FACE_POSE.roll[1] && FACE_POSE.roll[1] > FACE_POSE.roll[2], 'the lean fades with distance');
    assert.ok(DRIVE_MOTION.hang < DRIVE_MOTION.hangTwo && DRIVE_MOTION.hangTwo <= 0.5 && DRIVE_MOTION.dropMin >= 0.25);
    assert.ok(DRIVE_MOTION.gripArc > 0.4 && DRIVE_MOTION.gripArc < 1.1);
    assert.ok(DRIBBLE.standDrop < 0.25 && DRIBBLE.standLean < 0.44 && DRIBBLE.walkLean < 0.1, 'taller than Phase 19');
    assert.ok(SHOT_CAMERA.shake > 0 && SHOT_CAMERA.shake < 0.06 && SHOT_CAMERA.shakeTime < 0.5);
    assert.equal(rig.supportsFaceaway, true);
    assert.equal(rig.rimLoad, null);
});

test('20B-2 two-hand dunk: hands on their own sides of the rim, a brief hold with a rim load, a natural drop', () => {
    const { d, frames } = runDrive('both');
    const before = frames.filter(f => f.t < d.contact - 0.01), after = frames.filter(f => f.t > d.land);
    assert.ok(before.every(f => f.load === null) && after.every(f => f.load === null));
    const loaded = frames.filter(f => f.load);
    assert.ok(loaded.length > 20);
    assert.ok(loaded.every(f => f.load.hands === 2 && f.load.fy < 0));
    assert.deepEqual([...new Set(loaded.map(f => f.load.phase))], ['grab', 'hang', 'release']);
    const grab = loaded[0].load, peak = Math.max(...loaded.map(f => -f.load.fy));
    assert.ok(peak > 80 * 9.81 * 0.85 && peak < 80 * 9.81 * 2.2, 'a grab spike near the body weight: ' + peak);
    assert.ok(Math.abs(grab.p.y - (RIM.centre.y + RIM.tubeRadius)) < 0.02);
    const hangT = loaded.filter(f => f.load.phase !== 'release').at(-1).t - d.contact;
    assert.ok(hangT > 0.12 && hangT < 0.25, 'a brief two-hand hold, no hanging: ' + hangT);
    // after the hold the body drops from rest: the lab plan (as planDrive) times it as a free fall from the height held
    const held = d.jump * 4 * 0.56 * (1 - 0.56);
    assert.ok(Math.abs((d.land - (d.contact + d.hang)) - Math.sqrt(2 * held / 9.81)) < 1e-9, 'free-fall drop time');
    // the arms never cross: the left hand stays on the actor's left of the right hand while on the rim
    for (const f of loaded.filter(f => f.load.phase === 'hang')) {
        const h = f.heading, lx = Math.cos(h), lz = -Math.sin(h);
        assert.ok((f.hl.x - f.hr.x) * lx + (f.hl.z - f.hr.z) * lz > 0.2, 'hands apart, left on the left at t=' + f.t.toFixed(2));
        assert.ok(f.hl.y > RIM.centre.y - 0.08 && f.hr.y > RIM.centre.y - 0.08, 'hands at the rim');
        assert.ok(f.hd.y < Math.min(f.hl.y, f.hr.y) - 0.2, 'the head below the hands');
    }
});

test('20B-2 one-hand dunk: a short touch; a plan with no hang time keeps a physical drop', () => {
    const one = runDrive('R'), loaded = one.frames.filter(f => f.load);
    assert.ok(loaded.length > 0 && loaded.every(f => f.load.hands === 1));
    assert.ok(loaded.at(-1).t - one.d.contact < DRIVE_MOTION.hang + 0.1);
    const tight = runDrive('both', { hang: 0 });                      // the game's plan today: land = takeoff + air
    const lastHold = tight.frames.filter(f => f.load && f.load.phase !== 'release').at(-1);
    assert.ok(!lastHold || tight.d.land - lastHold.t >= DRIVE_MOTION.dropMin - 0.01, 'the drop keeps its time');
});

test('20B-2 faceaway on the real rig: turns the short way, leans to the plan side, lands upright', () => {
    for (const [x, z, off] of [[4, 1.5, 2.6], [7.6, 1.5, -2.4]]) {
        const h0 = toRim(x, z) + off, p = { x, z };
        rig.place?.(p, h0);
        const eye = { x, y: 1.6, z };
        const face = faceAtPress(p, eye, h0, { x: RIM.centre.x, z: RIM.centre.z }, { minX: -2, maxX: 14, minZ: -7.5, maxZ: 7.5 });
        assert.ok(face, 'faceaway at ' + x + ',' + z);
        const zc = classifyShot(p, { speed: 0, style: 'faceaway' });
        const plan = planShot({ anim: 'faceaway', speed: 0, distance: zc.distance, category: zc.category, turn: null, face,
                                clipRelease: 0, clipDuration: 0, difficultyId: 'normal' });
        const ctx = { x, z, heading: h0, speed: 0, toBasket: toRim(x, z), category: zc.category, distance: zc.distance, brake: 0 };
        rig.beginShot(plan, ctx);
        const tl = plan.face.timeline;
        rig.shotFrame(tl.turnEnd + 0.02, 1 / 60, ctx);
        let dh = rig.group.rotation.y - h0; dh = Math.atan2(Math.sin(dh), Math.cos(dh));
        assert.ok(Math.abs(dh - face.turn.sign * face.turn.amount) < 0.08, 'turned by the plan: ' + dh);
        const info = rig.shotInfo.face;
        assert.equal(info.lean, face.lean);
        assert.ok(info.lateral >= 0 && info.lateral <= face.room);
        for (let t = 0; t <= plan.end; t += 1 / 60) rig.shotFrame(t, 1 / 60, ctx);
        const hips = rig.boneWorld('hips', new Vector3());
        assert.ok(hips.y > 0.8 && hips.y < 1.1, 'standing after the landing: ' + hips.y);
        rig.endShot?.();
    }
});

test('20B-2 straight fadeaway (turn 0) keeps the heading', () => {
    const x = 5.5, z = 1, h0 = toRim(x, z), zc = classifyShot({ x, z }, { speed: 0, style: 'fadeaway' });
    const plan = planShot({ anim: 'fadeaway', speed: 0, distance: zc.distance, category: zc.category, turn: { sign: 1, amount: 0 }, face: null,
                            clipRelease: 0, clipDuration: 0, difficultyId: 'normal' });
    const ctx = { x, z, heading: h0, speed: 0, toBasket: h0, category: zc.category, distance: zc.distance, brake: 0 };
    rig.beginShot(plan, ctx);
    for (let t = 0; t <= plan.release; t += 1 / 60) rig.shotFrame(t, 1 / 60, ctx);
    let dh = rig.group.rotation.y - h0; dh = Math.atan2(Math.sin(dh), Math.cos(dh));
    assert.ok(Math.abs(dh) < 0.03, 'no turn: ' + dh);
    rig.endShot?.();
});

test('20B-2 camera: dunk impact shake decays, leaves no drift, and is off under reduced motion; the rim clears the top', () => {
    const run = (contact, rm) => {
        let s = stepCamera(null, { x: 5, z: 0.6, heading: -Math.PI / 2 }, { type: 'frame', fullscreen: true, keys: new Set(), aspect: 1.6 }, 1 / 60);
        const eyes = [];
        for (let i = 0; i < 150; i++) {
            const shot = { anim: 'dunk', t: i / 60, end: 3, target: RIM.centre, contact };
            s = stepCamera(s, { x: 2.2, z: 0.6, heading: -Math.PI / 2, head: { x: 2.2, y: 2.6, z: 0.6 }, shot },
                           { type: 'frame', fullscreen: true, keys: new Set(), aspect: 1.6, reducedMotion: rm }, 1 / 60);
            eyes.push({ ...s.eye, shake: s.shake });
        }
        return eyes;
    };
    const plain = run(undefined, false), shaken = run(1.0, false), calm = run(1.0, true);
    const diff = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
    const during = shaken.slice(61, 74).map((e, i) => diff(e, plain[61 + i]));
    assert.ok(Math.max(...during) > 0.01 && Math.max(...during) <= SHOT_CAMERA.shake + 1e-9);
    assert.ok(shaken.slice(0, 59).every((e, i) => diff(e, plain[i]) < 1e-9), 'nothing before the contact');
    assert.ok(diff(shaken.at(-1), plain.at(-1)) < 1e-6, 'no drift after the shake');
    assert.ok(calm.every(e => e.shake === null));
    // F2: the rim and most of the board sit below the top HUD band (16:10)
    for (const aspect of [1.6, 0.48]) {
        let s = stepCamera(null, { x: 5, z: 0.6, heading: -Math.PI / 2 }, { type: 'frame', fullscreen: true, keys: new Set(), aspect }, 1 / 60);
        const pl = { x: 2.2, z: 0.6, heading: -Math.PI / 2, head: { x: 2.2, y: 2.6, z: 0.6 }, shot: { anim: 'dunk', t: 0.5, end: 3, target: RIM.centre } };
        for (let i = 0; i < 120; i++) s = stepCamera(s, pl, { type: 'frame', fullscreen: true, keys: new Set(), aspect }, 1 / 60);
        const ndcY = p => {
            const f = new Vector3(s.target.x - s.eye.x, s.target.y - s.eye.y, s.target.z - s.eye.z).normalize();
            const r = new Vector3().crossVectors(f, new Vector3(0, 1, 0)).normalize(), u = new Vector3().crossVectors(r, f);
            const d = new Vector3(p.x - s.eye.x, p.y - s.eye.y, p.z - s.eye.z);
            return d.dot(u) / d.dot(f) / Math.tan(s.fovDeg * Math.PI / 360);
        };
        assert.ok(ndcY({ x: 0, y: 3.05, z: 0 }) < 0.5, 'rim below the HUD band at ' + aspect);
        assert.ok(ndcY({ x: -0.38, y: 3.95, z: 0 }) < 0.8, 'board top clear at ' + aspect);
        assert.ok(ndcY({ x: 2.2, y: 0, z: 0.6 }) > -0.95, 'feet in view at ' + aspect);
    }
});

test('20B-2 dunk slam sound: at the release of a scoring dunk only; silent for a short dunk, other shots and muted effects', async () => {
    const { createSoundDirector } = await import('../../web/js/basketball/audio/soundDirector.js');
    const LIVE = JSON.parse(readFileSync(new URL('../../web/assets/audio/audio-manifest.json', import.meta.url), 'utf8'));
    const f = LIVE.files.find(x => x.id === 'dunk_sound');
    assert.ok(f && f.bus === 'sfx' && f.enabled && f.duration > 0.8 && f.duration < 1.6, 'registered, trimmed to the slam');
    const run = (category, trace, canPlay) => createSoundDirector({ manifest: LIVE, rng: () => 0.5, canPlay })
        .release(1, { trace, category, audioT: 2, timeScale: 1 }).filter(c => c.op === 'play' && c.id === 'dunk_sound');
    const made = [{ k: 'N', t: 0.05, s: 3 }, { k: 'S', t: 0.1, s: 3 }], short = [{ k: 'R', t: 0.05, s: 3 }, { k: 'F', t: 0.5, s: 4 }];
    const p = run('dunk', made);
    assert.equal(p.length, 1); assert.equal(p[0].at, 2); assert.equal(p[0].bus, 'sfx'); assert.equal(p[0].offset, f.start);
    assert.equal(run('dunk', short).length, 0);
    assert.equal(run('two', made).length, 0);
    assert.equal(run('layup', made).length, 0);
    assert.equal(run('dunk', made, bus => bus !== 'sfx').length, 0);
});

test('20B-2 natural drop: a one-hand dunk flies on and falls longer (higher jump); a two-hand dunk drops from rest', async () => {
    const { planDrive } = await import('../../web/js/basketball/immersive/shotTiming.js');
    const { DRIVE } = await import('../../web/js/basketball/immersive/shotTuning.js');
    const g = 9.81, plans = {};
    for (const [hand, speed] of [['R', 4.5], ['both', 3.0]]) {
        const x = 3.6, z = 0.2, h = toRim(x, z), ctx = { x, z, heading: h, speed, toBasket: h };
        const p = planDrive({ anim: 'formF', category: 'two', distance: Math.hypot(x, z), speed, difficultyId: 'normal' }, ctx, pl => rig.measureDrive(pl, ctx));
        assert.ok(p && p.anim === 'dunk', hand + ' dunk planned');
        plans[hand] = p.drive;
    }
    const one = plans.R, two = plans.both;
    assert.equal(one.hang, 0); assert.equal(two.hang, DRIVE.hangTwo);
    assert.ok(one.jump > two.jump, 'the one-hand run-up jumps higher');
    assert.ok(Math.abs(one.land - (one.takeoff + one.air)) < 1e-9, 'one hand: its own arc to the floor');
    const held = two.jump * 4 * DRIVE.dunk.contact * (1 - DRIVE.dunk.contact);
    assert.ok(Math.abs(two.land - (two.contact + two.hang + Math.sqrt(2 * held / g))) < 1e-9, 'two hands: hold, then a free fall from rest');
    const fallOne = one.land - (one.takeoff + one.air / 2), fallTwo = two.land - (two.contact + two.hang);
    assert.ok(fallOne > fallTwo, 'the one-hand dunker falls longer: ' + fallOne.toFixed(3) + ' > ' + fallTwo.toFixed(3));
    // the rig: the two-hand body leaves the rim at rest (no jump in speed) and lands at the plan's landing
    const r = runDrive('both'), d = r.d, th = d.contact + d.hang;
    const hip = t => r.frames.reduce((a, f) => (Math.abs(f.t - t) < Math.abs(a.t - t) ? f : a)).hip;
    const v0 = (hip(th + 0.025) - hip(th)) / 0.025, v1 = (hip(th + 0.2) - hip(th + 0.175)) / 0.025;
    assert.ok(Math.abs(v0) < 0.4 && v1 < -1.2, 'starts from rest, then accelerates down: ' + v0.toFixed(2) + ', ' + v1.toFixed(2));
});
