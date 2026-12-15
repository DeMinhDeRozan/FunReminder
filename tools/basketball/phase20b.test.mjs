// Phase 20B (Opus): layup / dunk motion path, the lab's plan shape, cloth and dribble constants, source rules.
// The rig itself (bones, IK, cloth skinning) needs WebGL-free Three.js plus the GLB: it is tested in headless Chrome by
// tools/test_phase20b.py on the lab page (tools/basketball/preview/player.html).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { drivePath, DRIVE_MOTION, DRIVE_BODY, CLOTH, DRIBBLE } from '../../web/js/basketball/immersive/playerRig.js';
import { drivePlanShape } from './preview/drivePlan.js';
import { RIM, BACKBOARD, BALL } from '../../web/js/basketball/core/courtSpec.js';
import { createShotClock } from '../../web/js/basketball/immersive/shotTiming.js';

const near = (a, b, e = 1e-9) => assert.ok(Math.abs(a - b) <= e, a + ' != ' + b);

test('20B drive path: velocity-continuous steps to the takeoff, a straight flight to the contact spot, stops at the landing', () => {
    for (const kind of ['layup', 'dunk']) {
        for (const c of [{ x: 4.2, z: 1.1, heading: -1.9, speed: 4.2 }, { x: 2.8, z: -2.6, heading: 2.6, speed: 1.6 }, { x: 3, z: 0.2, heading: 0.4, speed: 0 }]) {
            const plan = drivePlanShape(kind, c), d = plan.drive, P = drivePath(plan, c, BACKBOARD.faceX);
            const a0 = P.at(0), at = P.at(d.takeoff), ac = P.at(d.contact);
            near(a0.x, c.x); near(a0.z, c.z);
            near(a0.vx, Math.sin(c.heading) * c.speed, 1e-6); near(a0.vz, Math.cos(c.heading) * c.speed, 1e-6);   // carries the run-up
            near(at.x, P.takeoffAt.x, 1e-9); near(ac.x, P.contactAt.x, 1e-9); near(ac.z, P.contactAt.z, 1e-9);
            // the contact spot is reachAhead short of the target on the drive line
            near(Math.hypot(d.target.x - ac.x, d.target.z - ac.z), DRIVE_MOTION.reachAhead[kind], 1e-9);
            // velocity continuity at the takeoff (no kick between the last step and the flight)
            const e = 1e-5, before = P.at(d.takeoff - e), after = P.at(d.takeoff + e);
            assert.ok(Math.hypot(after.x - before.x, after.z - before.z) / (2 * e) - P.vAir < 1e-3);
            // no frame-to-frame jump anywhere; at rest after the landing; never behind the board
            let prev = P.at(0);
            for (let t = 1 / 240; t <= d.end; t += 1 / 240) {
                const p = P.at(t); assert.ok(Math.hypot(p.x - prev.x, p.z - prev.z) < 6 / 240 + 1e-9, kind + ' jump at ' + t); prev = p;
                assert.ok(p.x >= BACKBOARD.faceX + DRIVE_MOTION.boardClear - 1e-9);
            }
            const l1 = P.at(d.land), l2 = P.at(d.end); near(l1.x, l2.x); near(l1.z, l2.z); assert.ok(Math.abs(l2.vx) < 1e-12);
        }
    }
});

test('20B lab plan: a dunk target above the rim inside its cylinder; times ordered; the shot clock fires at the contact', () => {
    const c = { x: 4, z: 1, heading: -1.8, speed: 4 };
    const dk = drivePlanShape('dunk', c), d = dk.drive;
    assert.ok(d.target.y - BALL.radius > RIM.topHeight, 'the whole ball above the rim at the contact');
    assert.ok(Math.hypot(d.target.x - RIM.centre.x, d.target.z - RIM.centre.z) < RIM.innerRadius - BALL.radius);
    assert.ok(0 < d.takeoff && d.takeoff < d.contact && d.contact < d.land && d.land < d.end);
    assert.equal(dk.release, d.contact); assert.equal(dk.tIdeal, d.contact);
    assert.equal(d.rim, RIM); assert.equal(d.boardX, BACKBOARD.faceX);
    const clk = createShotClock(dk); clk.releaseAuto();
    let fired = null; for (let i = 0; i < 400 && fired === null; i++) { const r = clk.step(1 / 120); if (r.released) fired = r.at; }
    near(fired, d.contact, 1e-9);
    const ly = drivePlanShape('layup', c);
    assert.ok(ly.drive.target.y < RIM.topHeight && ly.drive.contact < ly.drive.takeoff + (ly.drive.land - ly.drive.takeoff) / 2, 'a layup releases on the way up');
});

test('20B constants: motion-only numbers, sane ranges; cloth limits small; the dribble stays inside Phase 19 checks', () => {
    assert.ok(DRIVE_BODY.armUse <= 1 && DRIVE_BODY.gripToBall > 0.1 && DRIVE_BODY.gripToBall < 0.2);
    assert.ok(DRIVE_MOTION.gatherStep > 0.3 && DRIVE_MOTION.gatherStep < 0.6 && DRIVE_MOTION.hang <= 0.3);
    assert.ok(CLOTH.shirtMax <= 0.08 && CLOTH.shortsMax <= 0.05 && CLOTH.levels >= 4 && CLOTH.damping > 0.2);
    assert.ok(DRIBBLE.walkCrouch <= 0.08 && DRIBBLE.pushRoll <= 0.1 && DRIBBLE.armBar <= 1);
    for (const o of [DRIVE_BODY, DRIVE_MOTION, CLOTH, DRIBBLE]) assert.ok(Object.isFrozen(o));
});

test('20B sources: the rig decides no eligibility or result, imports nothing new, sends nothing; the camera stays pure', () => {
    const rig = readFileSync(new URL('../../web/js/basketball/immersive/playerRig.js', import.meta.url), 'utf8');
    assert.deepEqual([...rig.matchAll(/^\s*import\b[^'"]*['"]([^'"]+)['"]/gm)].map(m => m[1]).sort(), ['../../vendor/three/0.187.0/three.module.js', './shotTuning.js']);
    assert.ok(!/planShot\(|scoring\.js|shotLifecycle|lc\.release|reminderSubmit|\bfetch\s*\(|Math\.random|Date\.now|performance\.now/.test(rig));
    assert.match(rig, /measureDrive/); assert.match(rig, /contactReport/); assert.match(rig, /setCloth/);
    const cam = readFileSync(new URL('../../web/js/basketball/immersive/camera3d.js', import.meta.url), 'utf8');
    assert.ok(!/\bdocument\b|\bwindow\b|THREE|requestAnimationFrame|Date\.now|performance\.now|Math\.random|\bimport\s*\(/.test(cam));
});
