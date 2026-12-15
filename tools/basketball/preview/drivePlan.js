/* FunReminder Basketball V2 · tools/basketball/preview/drivePlan.js (Phase 20B, LAB ONLY).
 *
 * A layup / dunk plan for the preview lab and the 20B tests. It is NOT the game's rule: in the game, 20C
 * (immersive/shotTiming.js planShot, ChatGPT) decides whether a layup or a dunk is allowed and builds this plan.
 * This file shows the plan the rig accepts (immersive/playerRig.js, "Phase 20B drive plan") and one way to fill it,
 * so 20C has a working reference. Numbers here are lab defaults, not tuning.
 */
import { RIM, BALL, BACKBOARD } from '../../../web/js/basketball/core/courtSpec.js';

const G = 9.81;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

/**
 * The plan without a rig (pure). Times are seconds from the press.
 * @param {'layup'|'dunk'} kind
 * @param {{ x:number, z:number, heading:number, speed:number }} c
 * @param {{ jump?: number, hand?: 'R'|'L'|'both', takeoff?: number, target?: {x,y,z} }} [o]
 */
export function drivePlanShape(kind, c, o = {}) {
    const dunk = kind === 'dunk';
    const dx = RIM.centre.x - c.x, dz = RIM.centre.z - c.z, n = Math.hypot(dx, dz) || 1, ux = dx / n, uz = dz / n;
    // dunk: the ball centre 13 cm above the rim's top, 4 cm toward the shooter from the rim's axis (inside the cylinder);
    // layup: the release point in front of the rim, at about rim height (the solver takes it from there)
    const target = o.target || (dunk
        ? { x: RIM.centre.x - ux * 0.04, y: RIM.topHeight + BALL.radius + 0.01, z: RIM.centre.z - uz * 0.04 }
        : { x: RIM.centre.x - ux * 0.6, y: RIM.topHeight - 0.1, z: RIM.centre.z - uz * 0.6 });
    const jump = o.jump != null ? o.jump : dunk ? 0.9 : 0.5;
    const takeoff = o.takeoff != null ? o.takeoff : clamp(0.42 + 0.05 * Math.max(0, n - 2.5), 0.42, 0.62);
    const air = 2 * Math.sqrt(2 * jump / G);
    const contact = takeoff + air * (dunk ? 0.56 : 0.44);
    // 20B-2 (DeMinh), as shotTiming.planDrive: a one-hand dunk slaps the rim and flies on along its arc; a two-hand dunk
    // holds the rim 0.18 s, then drops from rest (a free fall from the hip height it held)
    const hang = o.hang != null ? o.hang : dunk && o.hand === 'both' ? 0.18 : 0;
    const c0 = dunk ? 0.56 : 0.44, held = jump * 4 * c0 * (1 - c0);
    const land = hang > 0 ? contact + hang + Math.sqrt(2 * held / G) : takeoff + air, end = land + 0.75;
    // rim: the courtSpec RIM shape (centre + radii; a moving hoop would pass its moved centre); boardX: the board face
    const drive = Object.freeze({ takeoff, contact, land, end, hang, air, target: Object.freeze(target), jump, hand: o.hand || 'R',
                                  rim: RIM, boardX: BACKBOARD.faceX });
    // the fields the shot clock needs (createShotClock) and the rig reads: release = the contact
    return { anim: kind, style: 'normal', category: 'two', speed: c.speed, gait: 'running', distance: n,
             tIdeal: contact, tMin: contact, tFill: contact / 0.72, release: contact, end, windowMs: 200, half: 0.1, idealFrac: 0.72,
             fade: null, turn: null, drive };
}

/**
 * The lab's plan with the rig's own measure: the jump is raised until the arm can put the ball on the target (a
 * dunk), a few iterations of rig.measureDrive. The real game may instead refuse the dunk (20C's reach check).
 */
export function labDrivePlan(kind, rig, c, o = {}) {
    let plan = drivePlanShape(kind, c, o), m = null;
    // raise the jump until the arm holds the ball on the target with 2-6 cm to spare; a layup stops at 0.9 m and
    // lowers its release point instead
    if (o.jump == null) {
        for (let i = 0; i < 8; i++) {
            m = rig.measureDrive(plan, c);
            const mg = m.contact.reachMargin, d = plan.drive;
            if (mg > 0.02 && (kind === 'dunk' || mg < 0.06 || d.jump <= 0.3)) break;
            if (kind === 'layup' && d.jump >= 0.9 - 1e-9 && mg < 0.02) {
                plan = drivePlanShape(kind, c, { ...o, jump: 0.9, target: { ...d.target, y: d.target.y + mg - 0.03 } });
            } else {
                const j = clamp(d.jump + (0.03 - mg) * 1.1 + (mg < 0.03 ? 0.01 : 0), 0.3, kind === 'layup' ? 0.9 : 1.4);
                plan = drivePlanShape(kind, c, { ...o, jump: j, target: d.target });
            }
        }
    }
    // a one-hand dunk comes from a faster run-up: it jumps higher than it needs (shotTuning DRIVE.oneHandRise)
    if (kind === 'dunk' && o.hand !== 'both' && o.jump == null) plan = drivePlanShape(kind, c, { ...o, jump: plan.drive.jump + 0.12, target: plan.drive.target });
    m = rig.measureDrive(plan, c);
    plan.drive = Object.freeze({ ...plan.drive, takeoffAt: m.takeoffAt });
    plan.measured = m;
    return Object.freeze(plan);
}
