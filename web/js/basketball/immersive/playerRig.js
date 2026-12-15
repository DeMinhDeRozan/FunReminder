/* FunReminder Basketball V2 · immersive/playerRig.js (Phase 19). The playable basketball player of Immersive 3D.
 *
 * The SAME rigged character as the shooter (assets/models/basketball/shooter.glb, "Man Player" by RiverofCreative,
 * CC BY 4.0, 191 joints), driven procedurally on its real skeleton, after the reference page Dan_bong_ro_3D_v2.html
 * (its drive / pose / ik / hand / blend / formShot / clip root motion, ported onto the game's court coordinates):
 *   - locomotion: idle, walking and running dribble with alternating footsteps from a gait phase (stance + swing,
 *     two-bone leg IK, heel-to-toe pitch), hip drop / sway, forward lean when running, shoulder counter-rotation,
 *     natural arm swing, a dribble cycle whose height and rate follow the speed (faster when sprinting), the ball on
 *     its own height curve that touches the floor and comes back to the hand, crossovers (hand changes) on sharp
 *     turns and now and then; the free arm never cuts through the thigh;
 *   - Form F ("Form chuẩn (F)"): gather to the lower torso, knees bend, the ball rises to the right forehead with
 *     the shooting hand under it and the guide hand on the side, legs and arm extend, release at 0.88 s, wrist snap,
 *     relaxed follow-through, landing compression, arms down. Used for every normal shot except Logo and Full Court;
 *   - Logo / Full Court: the approved clips (mixer), root motion carried by the player (no reset after landing);
 *   - the turnaround fadeaway: ONE continuous motion (gather while turning on a planted pivot foot, the jump starts
 *     before the turn is complete, back away from the basket in the air, release facing the basket, land, recover);
 *     a running fadeaway brakes first (the braking step is the locomotion pose with the brake lean);
 *   - pose blending (snapshot + slerp) between every state, so nothing snaps.
 * Time is given by the court (the shot's animation clock, immersive/shotTiming.js), never kept here.
 *
 * Actor space: the model faces +z, +x is its LEFT, y up; the actor sits on the floor at the player's position with
 * rotation.y = heading (facing (sin h, cos h)).
 *
 * Phase 20B (Opus). Layup and dunk, better dribble, cloth. The rig animates a plan; it never decides whether a layup or
 * a dunk is allowed, nor its result (20C: shotTiming planShot + the physics).
 *   Drive plan (plan.anim 'layup' | 'dunk', plan.release = drive.contact, plan.end):
 *     plan.drive = { takeoff, contact, land, end?   s from the press; the takeoff foot leaves the floor / the ball
 *                                                  leaves the hand (layup) or is pushed through (dunk) / both feet land
 *                    target: {x,y,z}             the ball centre wanted at the contact (world, m)
 *                    jump                        m of hip rise at the apex (the motion's reach depends on it)
 *                    hand: 'R' | 'L' | 'both'    'both' = a two-hand dunk; one hand: that side's knee drives up
 *                    rim: { centre, majorRadius, innerRadius, tubeRadius }   (core/courtSpec RIM, or a moved one)
 *                    boardX?                     the backboard face x: the body never goes past boardX + 0.32
 *                    speed? }                    m/s in the air (default: splits the distance evenly, drivePath)
 *   The rig moves the actor itself (steps, flight, landing): read group.position / rotation.y back after each frame.
 *   The ball never leaves the arm's reach: a target out of reach puts the ball where the stretched arm has it, and the
 *   physics makes that a miss. shotInfo.drive.contact (filled at the contact frame) and measureDrive(plan, ctx)
 *   (before the press is accepted, changes nothing) report { time, ball, velocity, reached, shortBy, reachMargin,
 *   aboveRim, fromRimAxis, insideCylinder, movingDown }. For a dunk the court releases ballWorld() with that velocity.
 *   body = the rig's measures (hipY, shoulderY, armLength, ballReach, standingReach...) for 20C's reach check.
 *   setCloth(on): the shirt's hem and the shorts' legs on twin bones with a damped spring (High); off = identical
 *   skinning, no CPU. Built once, on the first setCloth(true).
 */
import * as THREE from '../../vendor/three/0.187.0/three.module.js';
import { FORM_F, FADE, FACE } from './shotTuning.js';

const T = THREE;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const lerp = (a, b, k) => a + (b - a) * k;
const sm = u => { u = clamp(u, 0, 1); return u * u * (3 - 2 * u); };
const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
const R_ = 0.12;                                   // ball radius (core/courtSpec.js BALL.radius)
const UP = new T.Vector3(0, 1, 0);

/** bones by the reference page's short names (CC_Base_L_Hand_055 -> LHand) */
const BONE_RE = /^CC_Base_(?:([LR])_)?([A-Za-z]+?\d?(?:\d)?)_0*\d+$/;

/* Hermite segment (the reference's dribble height curve) */
const H = (p0, m0, p1, m1, u, d) => { const a = u * u, b = a * u; return (2 * b - 3 * a + 1) * p0 + (b - 2 * a + u) * m0 * d + (3 * a - 2 * b) * p1 + (b - a) * m1 * d; };
// p: 0 = top, .18 the ball leaves the hand, .38 floor, .6 the hand meets it again, .6 -> 1 carried up
const ballH = p => {
    if (p >= 0.18 && p < 0.38) { const u = (p - 0.18) / 0.2; return 0.68 * (1 - 0.6 * u - 0.4 * u * u); }
    if (p >= 0.38 && p < 0.6) { const u = (p - 0.38) / 0.22; return 0.62 * u * (1.35 - 0.35 * u); }
    if (p >= 0.6 && p < 0.95) return H(0.62, 1.83, 1, 0, (p - 0.6) / 0.35, 0.35);
    return H(1, 0, 0.68, -2.04, (p < 0.5 ? p + 0.05 : p - 0.95) / 0.23, 0.23);
};
const handH = p => (p <= 0.18 || p >= 0.6 ? ballH(p) : p < 0.34 ? H(0.68, -2.04, 0.48, 0, (p - 0.18) / 0.16, 0.16) : H(0.48, 0, 0.62, 1.83, (p - 0.34) / 0.26, 0.26));
const key = (p, K) => { let i = 1; while (i < K.length - 1 && p > K[i][0]) i++; const [a, x] = K[i - 1], [b, y] = K[i]; return lerp(x, y, sm((p - a) / (b - a))); };
/** Phase 20B cloth: the shirt's hem and the shorts' legs on bones of their own (secondary motion, High only) */
export const CLOTH = Object.freeze({
    shirtBand: 0.12, shirtMax: 0.06,   // m of hem that moves (fully at the edge, fading up the band), how far at most
    shortsBand: 0.09, shortsMax: 0.035,
    levels: 8,                  // the hem's fall-off in steps (a twin bone per influence bone and step)
    freq: 3.6, damping: 0.32,   // Hz and damping ratio of the springs (relative to the body: no lag at a steady speed)
    drag: 0.6,                  // 1/s: a little air drag on top (flutter when running)
    gravity: 1.2,               // m/s^2 of sag
    inward: 0.006               // m: the cloth never moves further into the body than this
});

/** Phase 20B-2 faceaway posture by level [zone 1, zone 2, zone 3] (motion only; times and lean side come from plan.face) */
export const FACE_POSE = Object.freeze({
    jump: Object.freeze([0.30, 0.40, 0.46]),     // m of hip rise at the apex
    crouch: Object.freeze([0.13, 0.24, 0.20]),   // m of knee bend through the turn (deeper in zone 2)
    roll: Object.freeze([0.42, 0.21, 0.06]),     // rad of SIDEWAYS lean (pelvis + trunk; zone 2 about half of zone 1)
    reach: Object.freeze([0, 0.06, 0.16]),       // rad of forward reach toward the rim in the air
    kick: Object.freeze([0.30, 0.12, 0.03]),     // m the far leg kicks out to the other side
    forward: Object.freeze([0.12, 0.30, 0.55]),  // m of drift toward the rim between takeoff and landing
    latShare: 0.8,                               // share of the gameplay's predicted lateral drift (FACE.drift) used
    roomMargin: 0.08                             // m kept from plan.face.room (the court line on the lean side)
});

/** Phase 20B dribble biomechanics (motion only) */
export const DRIBBLE = Object.freeze({
    /* 20B-2, from DeMinh's reference (layup.mp4 0–8 s): a taller, easier stance and walk; the off arm hangs relaxed,
       elbow bent, hand by the hip a little forward and out (not a raised bar) */
    standDrop: 0.17,    // m: hip drop of the standing dribble (Phase 19: 0.25)
    standLean: 0.30,    // rad: forward lean of the standing dribble (Phase 19: 0.44)
    walkCrouch: 0.03,   // m: extra hip drop of a dribbling walk (soft knees), none when running
    walkLean: 0.05,     // rad: extra forward lean with it
    pushRoll: 0.05,     // rad: the trunk dips toward the ball side while the hand pushes the ball down
    armBar: 0.85,       // weight of the relaxed off-arm pose standing (less walking, none running)
    offHand: Object.freeze([0.2, -0.4, 0.2])    // the off hand from its shoulder (actor frame, x toward that side)
});
const PITCH = [[0, 0.05], [0.18, -0.7], [0.32, -1.15], [0.5, -0.35], [0.6, 0], [0.85, 0.3], [1, 0.05]];
const CURL = [[0, 0.13], [0.3, 0.02], [0.6, 0.1], [1, 0.13]];

/* ---------- Phase 20B: layup and dunk (motion only: the plan's times, target and jump come from 20C) ---------- */
/** how far the ball can be from the shoulder: the arm (shoulder to wrist) used up to armUse, plus wrist to ball centre */
export const DRIVE_BODY = Object.freeze({ armUse: 0.99, gripToBall: 0.15 });
/** motion shape (not gameplay): fractions of the plan's own times, distances in metres */
export const DRIVE_MOTION = Object.freeze({
    gatherStep: 0.45,           // the gather (first) step lands at this fraction of the takeoff time
    plantLead: 0.14,            // s: the takeoff foot lands this long before it leaves the floor
    reachAhead: { layup: 0.42, dunk: 0.30 },   // horizontal root-to-ball distance at the contact
    afterContact: { layup: 0.65, dunk: 0.3 },  // share of the air speed kept after the contact (the dunk hangs)
    cock: { layup: 0.14, dunk: 0.2 },          // s before the contact: the ball leaves the set / cocked point
    hang: 0.10,                 // s: a one-hand dunk slaps the rim this briefly while the body flies on (no hold) ...
    hangTwo: 0.18,              // s: ... two hands hold it (the body stops), then drop from rest; the plan's drive.hang
                                //    wins (shotTiming moves the landing back by the hold plus the free fall) ...
    dropMin: 0.32,              // s: ... and an older plan without hold time keeps at least this long for the drop
    bodyMass: 80,               // kg: the rim load while hanging (rig.rimLoad, OWNERSHIP §5.8)
    gripArc: 0.75,              // rad: a two-hand dunk holds the rim this far either side of its front point
    boardClear: 0.32,           // m: the body's root stays this far in front of the backboard face
    airSpeed: [0.3, 6.0]        // m/s: limits of the default air speed (set from the distance, see drivePath)
});

/**
 * The drive's ground and air path of the actor (pure; also used by the tests and the lab).
 * Root = the point on the floor under the hips. The body steps from where it is to the takeoff spot (velocity
 * continuous), flies in a straight line at the air speed to the contact spot (reachAhead short of the target, on the
 * line from the press to the target), then keeps a share of that speed and stops at the landing.
 * @param {{ anim: 'layup'|'dunk', drive: { takeoff:number, contact:number, land:number, target:{x:number,z:number},
 *           speed?: number } }} plan
 * @param {{ x:number, z:number, heading:number, speed:number }} c at the press
 * @param {number} [boardX] the backboard face (x); the root never goes past boardX + boardClear
 */
export function drivePath(plan, c, boardX = -Infinity) {
    const d = plan.drive, kind = plan.anim === 'dunk' ? 'dunk' : 'layup';
    let dx = d.target.x - c.x, dz = d.target.z - c.z, n = Math.hypot(dx, dz);
    if (n < 1e-6) { dx = Math.sin(c.heading); dz = Math.cos(c.heading); n = 1; }
    const ra = DRIVE_MOTION.reachAhead[kind], keep = DRIVE_MOTION.afterContact[kind];
    // the air speed: the plan's, else the one that splits the distance evenly between the steps (whose speed goes from
    // the run-up's to it) and the flight, so neither the steps nor the flight rush
    const along = Math.max(0, (c.speed || 0) * (Math.sin(c.heading) * dx / n + Math.cos(c.heading) * dz / n));
    const even = (n - ra - d.takeoff * along / 2) / (d.takeoff / 2 + (d.contact - d.takeoff));
    const dir = { x: dx / n, z: dz / n }, vAir = d.speed > 0 ? d.speed : clamp(even, DRIVE_MOTION.airSpeed[0], DRIVE_MOTION.airSpeed[1]);
    const contactAt = { x: d.target.x - dir.x * ra, z: d.target.z - dir.z * ra };
    const air = d.contact - d.takeoff;
    const takeoffAt = { x: contactAt.x - dir.x * vAir * air, z: contactAt.z - dir.z * vAir * air };
    const v0 = { x: Math.sin(c.heading) * (c.speed || 0), z: Math.cos(c.heading) * (c.speed || 0) };
    const tau = 0.3, post = t => vAir * keep * tau * (1 - Math.exp(-Math.max(0, t - d.contact) / tau));
    const minX = boardX + DRIVE_MOTION.boardClear;
    function at(t, out = {}) {
        let x, z, vx, vz;
        if (t <= d.takeoff) {                                   // Hermite from the press to the takeoff spot
            const D = Math.max(1e-3, d.takeoff), u = clamp(t / D, 0, 1), u2 = u * u, u3 = u2 * u;
            const h00 = 2 * u3 - 3 * u2 + 1, h10 = u3 - 2 * u2 + u, h01 = -2 * u3 + 3 * u2, h11 = u3 - u2;
            const e00 = 6 * u2 - 6 * u, e10 = 3 * u2 - 4 * u + 1, e01 = -6 * u2 + 6 * u, e11 = 3 * u2 - 2 * u;
            x = h00 * c.x + h10 * D * v0.x + h01 * takeoffAt.x + h11 * D * dir.x * vAir;
            z = h00 * c.z + h10 * D * v0.z + h01 * takeoffAt.z + h11 * D * dir.z * vAir;
            vx = (e00 * c.x + e10 * D * v0.x + e01 * takeoffAt.x + e11 * D * dir.x * vAir) / D;
            vz = (e00 * c.z + e10 * D * v0.z + e01 * takeoffAt.z + e11 * D * dir.z * vAir) / D;
        } else if (t <= d.contact) {
            const s = vAir * (t - d.takeoff); x = takeoffAt.x + dir.x * s; z = takeoffAt.z + dir.z * s; vx = dir.x * vAir; vz = dir.z * vAir;
        } else {
            const te = Math.min(t, d.land), s = post(te), v = te < d.land ? vAir * keep * Math.exp(-(te - d.contact) / tau) : 0;
            x = contactAt.x + dir.x * s; z = contactAt.z + dir.z * s; vx = dir.x * v; vz = dir.z * v;
        }
        if (x < minX) { x = minX; vx = Math.max(0, vx); }
        out.x = x; out.z = z; out.vx = vx; out.vz = vz;
        return out;
    }
    const step = Math.hypot(takeoffAt.x - c.x, takeoffAt.z - c.z);
    return { dir, vAir, heading: Math.atan2(dir.x, dir.z), takeoffAt, contactAt, landAt: at(d.land), groundDistance: step, at,
             gatherStep: d.takeoff * DRIVE_MOTION.gatherStep };
}

/**
 * @param {object} gltf parsed shooter.glb (immersive/shooter3d.js loadShooter)
 * @param {{ shadows?: boolean, seed?: number }} [o]
 */
export function createPlayerRig(gltf, o = {}) {
    /* ---------- scratch vectors / quaternions (reused every frame: no per-frame garbage in the hot path) ---------- */
    const pv = [], pq = []; let pvi = 0, pqi = 0;
    const V = (x = 0, y = 0, z = 0) => { const v = pv[pvi] || (pv[pvi] = new T.Vector3()); pvi++; return v.set(x, y, z); };
    const C = v => V().copy(v);
    const Q = () => { const q = pq[pqi] || (pq[pqi] = new T.Quaternion()); pqi++; return q.identity(); };
    const M4 = new T.Matrix4();
    const frame0 = () => { pvi = 0; pqi = 0; };

    const actor = new T.Group(); actor.name = 'player';
    const holder = new T.Group(); actor.add(holder);
    const model = gltf.scene; holder.add(model);
    const B = {}, meshes = [];
    model.traverse(x => {
        if (x.isSkinnedMesh || x.isMesh) { x.frustumCulled = false; meshes.push(x); }
        const r = x.name && x.name.match(BONE_RE);
        if (r) B[(r[1] || '') + r[2]] = x;
    });
    B.Spine02 = B.Spine02 || B.Spine01; B.Neck = B.NeckTwist01 || B.Neck;
    for (const n of ['Hip', 'Waist', 'Spine02', 'Neck', 'Head', 'LThigh', 'LCalf', 'LFoot', 'LToeBase', 'RThigh', 'RCalf', 'RFoot', 'RToeBase',
                     'LUpperarm', 'LForearm', 'LHand', 'RUpperarm', 'RForearm', 'RHand', 'LMid1', 'LIndex1', 'LPinky1', 'RMid1', 'RIndex1', 'RPinky1'])
        if (!B[n]) throw new Error('player-rig: bone ' + n);
    const mixer = new T.AnimationMixer(model);
    const clips = {};
    for (const c of gltf.animations || []) clips[c.name] = c;
    const meta = (gltf.parser && gltf.parser.json && gltf.parser.json.scenes && gltf.parser.json.scenes[0].extras && gltf.parser.json.scenes[0].extras.shooter) || null;

    const wp = (b, out) => b.getWorldPosition(out || V());
    function turn(b, d) { const p = b.parent.getWorldQuaternion(Q()); b.quaternion.premultiply(p).premultiply(d).premultiply(p.invert()); b.updateWorldMatrix(false, true); }
    const aim = (b, c, t) => { const oo = wp(b); turn(b, Q().setFromUnitVectors(wp(c).sub(oo).normalize(), C(t).sub(oo).normalize())); };
    function ik(u, l, e, t, pole) {
        const oo = wp(u), a = oo.distanceTo(wp(l)), b = wp(l).distanceTo(wp(e)), dir = C(t).sub(oo), d = clamp(dir.length(), Math.abs(a - b) + 0.01, a + b - 0.003);
        dir.normalize();
        const p = C(pole).addScaledVector(dir, -pole.dot(dir)).normalize(), c = clamp((a * a + d * d - b * b) / (2 * a * d), -1, 1);
        aim(u, l, C(oo).addScaledVector(dir, a * c).addScaledVector(p, a * Math.sqrt(1 - c * c)));
        aim(l, e, C(oo).addScaledVector(dir, d));
    }
    const local = v => v.applyQuaternion(actor.quaternion);           // actor direction -> world (in place)
    const world = v => actor.localToWorld(v);                          // actor point -> world (in place)
    function basis(f, n) { f = C(f).normalize(); n = C(n).addScaledVector(f, -n.dot(f)).normalize(); return Q().setFromRotationMatrix(M4.makeBasis(f, n, C(f).cross(n))); }
    function hand(k, f, n, curl) {
        const h = B[k + 'Hand'], e = B[k + 'Forearm'];
        f = C(f).normalize(); n = C(n).addScaledVector(f, -n.dot(f)).normalize();
        const cur = () => { const f0 = wp(B[k + 'Mid1']).sub(wp(h)).normalize(), a = wp(B[k + 'Index1']).sub(wp(B[k + 'Pinky1']));
                            return { f0, n0: (k === 'L' ? C(f0).cross(a) : C(a).cross(f0)).normalize(), a }; };
        // turn the forearm part of the way so the wrist is not wrung
        const ax = wp(h).sub(wp(e)).normalize(), flat = v => C(v).addScaledVector(ax, -v.dot(ax)), c = flat(cur().n0), d = flat(n);
        turn(e, Q().setFromAxisAngle(ax, 0.65 * Math.atan2(ax.dot(C(c).cross(d)), c.dot(d))));
        const { f0, n0 } = cur(); turn(h, basis(f, n).multiply(basis(f0, n0).invert()));
        const bend = C(f).cross(n).normalize(), fan = C(f).cross(cur().a.normalize()).normalize();
        for (const [g, sp] of [['Index', 0.1], ['Mid', 0], ['Ring', -0.07], ['Pinky', -0.15]]) {
            if (!B[k + g + 1]) continue;
            turn(B[k + g + 1], Q().setFromAxisAngle(fan, sp));
            for (let i = 1; i < 4; i++) if (B[k + g + i]) turn(B[k + g + i], Q().setFromAxisAngle(bend, curl * (0.6 + i * 0.25)));
        }
    }

    /* ---------- placement on the floor (the reference: toes forward, head 1.55 m above the ankle) ---------- */
    actor.updateMatrixWorld(true);
    const fw0 = wp(B.LToeBase, new T.Vector3()).sub(wp(B.LFoot, new T.Vector3()));
    holder.rotation.y = -Math.atan2(fw0.x, fw0.z); actor.updateMatrixWorld(true);
    const nativeHeight = wp(B.Head, new T.Vector3()).y - wp(B.LFoot, new T.Vector3()).y;
    holder.scale.setScalar(1.55 / nativeHeight); actor.updateMatrixWorld(true);
    { const h = wp(B.Hip, new T.Vector3()), f = wp(B.LFoot, new T.Vector3()); holder.position.set(-h.x, 0.09 - f.y, -h.z); actor.updateMatrixWorld(true); }
    const footQ = { L: B.LFoot.getWorldQuaternion(new T.Quaternion()), R: B.RFoot.getWorldQuaternion(new T.Quaternion()) };
    /* Phase 20B: the body's measures in the rest pose (actor space, metres), for the layup / dunk reach and for 20C */
    const body = (() => {
        const l = v => actor.worldToLocal(v), sh = { L: l(wp(B.LUpperarm, new T.Vector3())), R: l(wp(B.RUpperarm, new T.Vector3())) };
        const arm = wp(B.RUpperarm, new T.Vector3()).distanceTo(wp(B.RForearm, new T.Vector3())) + wp(B.RForearm, new T.Vector3()).distanceTo(wp(B.RHand, new T.Vector3()));
        const leg = wp(B.LThigh, new T.Vector3()).distanceTo(wp(B.LCalf, new T.Vector3())) + wp(B.LCalf, new T.Vector3()).distanceTo(wp(B.LFoot, new T.Vector3()));
        const ballReach = arm * DRIVE_BODY.armUse + DRIVE_BODY.gripToBall;
        return Object.freeze({ hipY: l(wp(B.Hip, new T.Vector3())).y, headY: l(wp(B.Head, new T.Vector3())).y, shoulderY: (sh.L.y + sh.R.y) / 2,
                               shoulderHalf: Math.abs(sh.L.x - sh.R.x) / 2, armLength: arm, legLength: leg, ballReach,
                               standingReach: (sh.L.y + sh.R.y) / 2 + ballReach });
    })();
    const rest = [];
    model.traverse(x => rest.push([x, x.position.clone(), x.quaternion.clone(), x.scale.clone()]));
    const reset = () => { for (const [x, p, q, s] of rest) { x.position.copy(p); x.quaternion.copy(q); x.scale.copy(s); } actor.updateMatrixWorld(true); };
    const snap = () => rest.map(([x]) => [x.quaternion.clone(), x.position.clone()]);
    function setShadows(on) { for (const m of meshes) { m.castShadow = !!on; m.receiveShadow = false; } }
    setShadows(o.shadows);

    /* ---------- state ---------- */
    let rnd = (o.seed >>> 0) || 0x9e3779b9;
    const random = () => { rnd = (rnd * 1664525 + 1013904223) >>> 0; return rnd / 4294967296; };
    let phase = 0, bp = 0, side = -1, from = -1, want = false, time = 0, dual = false, next = 4;
    let cross = false, nx = false, sway = 0, burst = 0, turnAcc = 0, lastHeading = null;
    const hs = { L: new T.Vector3(0.35, 1, 0.2), R: new T.Vector3(-0.35, 1, 0.2) };
    const hf = { L: new T.Vector3(0, -1, 0), R: new T.Vector3(0, -1, 0) }, hn = { L: new T.Vector3(-1, 0, 0), R: new T.Vector3(1, 0, 0) };
    let vy = 0, lastY = 1, fade = null, raw = null, shot = null, label = 'IDLE_DRIBBLE';
    const ballLocal = new T.Vector3(0, 1, 0.3), ballOut = new T.Vector3(), relOut = new T.Vector3();
    let hasBallNow = true, ballSpin = 0;

    /** pose blending: after a state change the new pose starts from a snapshot of the old one (smooth, no snap) */
    function startFade(d) { fade = { t: 0, d, q: snap() }; }
    function blend(dt) {
        if (!fade) return;
        fade.t += dt; const u = clamp(fade.t / fade.d, 0, 1), a = 1 - (1 - u) * (1 - u); raw = snap();
        rest.forEach(([x], i) => { x.quaternion.slerp(fade.q[i][0], 1 - a); x.position.lerp(fade.q[i][1], 1 - a); });
        actor.updateMatrixWorld(true); if (u >= 1) fade = null;
    }
    function restoreRaw() { if (raw) { rest.forEach(([x], i) => { x.quaternion.copy(raw[i][0]); x.position.copy(raw[i][1]); }); raw = null; } }

    /* ---------- locomotion (the reference's pose(), the court's speed and heading) ---------- */
    /**
     * @param {number} dt
     * @param {{ speed: number, brake?: number, hasBall?: boolean }} st
     */
    function pose(dt, st) {
        reset();
        const v = Math.max(0, st.speed), bk = clamp(st.brake || 0, 0, 1), hasBall = st.hasBall !== false;
        const k = clamp((v - 1.6) / 2.6, 0, 1), m = clamp(v / 0.9, 0, 1), cyc = lerp(1.2, 3.1, k), D = lerp(0.6, 0.29, k), L = cyc * D, lift = lerp(0.09, 0.42, k);
        phase = (phase + dt * v / cyc) % 1;
        // natural hand changes: now and then, and after a sharp change of direction
        const hd = actor.rotation.y;
        if (lastHeading !== null) turnAcc = turnAcc * Math.exp(-dt / 0.6) + Math.abs(wrap(hd - lastHeading));
        lastHeading = hd;
        if (turnAcc > 1.1 && hasBall) { want = true; turnAcc = 0; }
        if (time > next) { if (random() < 0.55) want = true; else burst = 3 + (random() * 4 | 0); next = time + 5 + random() * 6; }
        const old = bp;
        bp = (bp + dt * lerp(cross ? 1.45 : 1.3, lerp(clamp(v / cyc, 1.15, 1.9), cross ? 1.4 : 1.05, k), m)) % 1;
        if (bp < old) { from = side; cross = nx; if (cross) side = -side; nx = dual || want || burst > 0; if (burst > 0) burst--; want = false; }
        // the ball's path
        const high = c => lerp(c ? 0.72 : 0.96, lerp(0.95, 1.18, k) * (c ? 0.88 : 1), m), late = sm((bp - 0.6) / 0.35), top = lerp(high(cross), high(nx), late);
        const Y = hh => R_ + hh * (top - R_), wide = c => (c ? 0.52 : 0.44), xr = cross ? 0.4 : 0.43, zb = lerp(0.32, lerp(0.34, 0.56, k), m);
        let bx;
        if (bp < 0.18) { const u = bp / 0.18; bx = from * lerp(wide(cross), xr, u * u); }
        else if (bp < 0.6) bx = cross ? lerp(from * xr, side * xr, (bp - 0.18) / 0.42) : side * xr;
        else { const u = 1 - clamp((bp - 0.6) / 0.35, 0, 1); bx = side * lerp(xr, wide(nx), 1 - u * u); }
        const bl = V(bx, Y(ballH(bp)), zb + 0.1 * (1 - ballH(bp)) + (cross ? 0.1 * Math.sin(Math.PI * clamp((bp - 0.18) / 0.42, 0, 1)) : 0) + k * 0.38 * Math.sin(Math.PI * clamp((bp - 0.12) / 0.48, 0, 1)));
        sway += ((hasBall ? bx : 0) - sway) * (1 - Math.exp(-dt * 5));
        // legs and body
        const c = Math.cos(4 * Math.PI * (phase - D / 2)), dip = hasBall ? 0.03 * Math.max(0, Math.sin(6.283 * (bp + 0.05))) : 0;
        const th = wp(B.LThigh), kn = wp(B.LCalf), straight = th.y - 0.09 - 0.995 * (th.distanceTo(kn) + kn.distanceTo(wp(B.LFoot)));
        const h = wp(B.Hip); h.add(local(V((1 - m) * sway * 0.14, 0, 0)));
        // Phase 20B: a dribbling walk keeps the knees soft (an athletic stance) instead of walking tall
        const soft = hasBall ? DRIBBLE.walkCrouch * (1 - k) * m : 0;
        h.y -= lerp((hasBall ? DRIBBLE.standDrop : 0.12) + dip, straight + lerp(0.005 + 0.035 * (1 - c), 0.1 + 0.035 * c, k), m) + bk * 0.14 + soft;
        B.Hip.position.copy(B.Hip.parent.worldToLocal(h)); B.Hip.updateWorldMatrix(false, true);
        const X = local(V(1, 0, 0)), lean = lerp(hasBall ? DRIBBLE.standLean : 0.12, lerp(0.08, 0.32, k), m) - bk * 0.55 + soft * DRIBBLE.walkLean / DRIBBLE.walkCrouch, hipLean = 0.32 * k * m * (1 - bk);
        // Phase 20B: the trunk dips toward the dribbling side as the hand pushes the ball down
        const push = hasBall ? Math.sin(Math.PI * clamp(bp / 0.22, 0, 1)) * (bp < 0.22 ? 1 : 0) : 0;
        const tw = m * 0.14 * Math.sin(phase * 6.283) + sway * 0.3 * (1 - m * 0.6), roll = -sway * 0.2 * (1 - m * 0.7) - side * DRIBBLE.pushRoll * push * (cross ? 0.3 : 1);
        turn(B.Hip, Q().setFromAxisAngle(X, hipLean)); turn(B.Waist, Q().setFromAxisAngle(X, lean));
        turn(B.Waist, Q().setFromAxisAngle(local(V(0, 0, 1)), roll)); turn(B.Spine02, Q().setFromAxisAngle(UP, tw));
        turn(B.Neck, Q().setFromAxisAngle(X, -(lean + hipLean) * 0.8)); turn(B.Neck, Q().setFromAxisAngle(UP, -tw * 0.8));
        for (const [s, n, off] of [[1, 'L', 0], [-1, 'R', 0.5]]) {
            const p = (phase + off) % 1; let fz, fy = 0, pitch = 0;
            if (p < D) { const q = p / D; fz = L * (0.5 - q); fy = k * 0.16 * sm((q - 0.55) / 0.45); pitch = Math.max(0, q - 0.7) * 1.6 - 0.25 * (1 - k) * Math.max(0, 1 - q / 0.15); }
            else { const u = (p - D) / (1 - D); fz = L * (sm(u) - 0.5); fy = k * 0.16 * (1 - u) + lift * Math.sin(Math.PI * Math.pow(u, lerp(1, 0.65, k))); pitch = lerp(0.48, 0, sm(u / 0.6)) + k * 0.7 * Math.sin(Math.PI * u) - 0.25 * (1 - k) * sm((u - 0.7) / 0.3); }
            fz -= 0.14 * k;
            ik(B[n + 'Thigh'], B[n + 'Calf'], B[n + 'Foot'], world(V(s * (lerp(0.45, 0.11, m) * (hasBall ? 1 : 0.55) + bk * 0.12), 0.09 + fy * m + Math.max(0, pitch) * m * 0.07, lerp(s * 0.09 + bk * (s > 0 ? 0.22 : -0.1), fz, m))), local(V(s * lerp(0.5, 0.1, m), 0, 1)));
            const f = B[n + 'Foot'], q = Q().setFromAxisAngle(X, pitch * m).multiply(actor.quaternion).multiply(Q().setFromAxisAngle(UP, s * 0.25 * (1 - m))).multiply(footQ[n]);
            f.quaternion.copy(f.parent.getWorldQuaternion(Q()).invert().multiply(q)); f.updateWorldMatrix(false, true);
        }
        vy = (bl.y - lastY) / Math.max(dt, 0.001); lastY = bl.y;
        ballLocal.copy(bl);
        for (const [s, n] of [[1, 'L'], [-1, 'R']]) {
            // the free hand: relaxed, or low and ready for the ball on a hand change
            const u = B[n + 'Upperarm'], e = B[n + 'Forearm'], len = wp(u).distanceTo(wp(e)) + wp(e).distanceTo(wp(B[n + 'Hand'])), sh = actor.worldToLocal(wp(u)), sw = -s * Math.cos(phase * 6.283) * m;
            let oo, of, on, curl = 0.24;
            if (hasBall && (dual || (cross && nx)) && m < 0.5) { oo = V(s * 0.27, 0.68, 0.4); of = V(-s * 0.2, -0.8, 0.6); on = V(-s, 0, 0.3); curl = 0.16; }
            else { oo = C(sh).add(V(s * 0.1, -len * lerp(0.97, 0.68, k * m) + Math.max(0, sw) * 0.1 + k * m * sw * 0.14, 0.05 + k * m * 0.08 + sw * lerp(0.2, 0.4, k) + 0.008 * Math.sin(time * 1.7))); of = V(-s * 0.05, -1 + k * m * 0.65, 0.15 + k * m * 0.85); on = V(-s, 0, 0); }
            // Phase 20B: the off arm (not the dribbling one, not about to take the ball) as an arm bar, by speed
            const bar = hasBall && !(cross && nx) && !dual && s !== side ? DRIBBLE.armBar * (1 - k) * (1 - 0.3 * m) : 0;
            if (bar > 0) { const oh = DRIBBLE.offHand; oo.lerp(C(sh).add(V(s * oh[0], oh[1], oh[2])), bar); of.lerp(V(s * 0.12, -0.75, 0.65), bar); on.lerp(V(-s, 0, 0.15), bar); curl = lerp(curl, 0.3, bar); }
            const r = 1 - Math.exp(-dt * 10); hs[n].lerp(oo, r); hf[n].lerp(of, r); hn[n].lerp(on, r);
            // the dribbling hand
            const w = !hasBall ? 0 : !cross ? (s === side ? 1 : 0) : s === from ? 1 - sm((bp - 0.32) / 0.25) : sm((bp - 0.3) / 0.3);
            const t = C(hs[n]), f = C(hf[n]), nm = C(hn[n]); const pole = V(s * lerp(1.1, 0.9, w), -0.2 + w * 0.3, -1 + w * 0.3);
            if (w > 0) {
                const wait = cross && s === side && bp < 0.6, q = wait ? 0.6 : bp, pt = key(q, PITCH), lat = lerp(cross ? 0.9 : 0.15, nx ? 0.9 : 0.15, late);
                const cc = wait ? V(side * xr, Y(0.62), zb + 0.04) : V(bl.x, Y(handH(bp)), bl.z);
                if (!wait && bp > 0.18 && bp < 0.6) { cc.x = cross ? from * 0.4 * (1 - 0.4 * sm((bp - 0.18) / 0.2)) : side * xr; cc.z = zb + 0.035 + k * 0.12 * (1 - sm((bp - 0.18) / 0.42)); }
                const df = V(-s * 0.12, Math.sin(pt), Math.cos(pt)), dn = V(-s * lat, -Math.cos(pt), Math.sin(pt)), nc = V(-s * lat, -1, 0).normalize();
                t.lerp(cc.addScaledVector(nc, -(R_ + 0.025)).addScaledVector(df, -0.07), w); f.lerp(df, w); nm.lerp(dn, w); curl = lerp(curl, key(q, CURL), w);
            }
            if (w < 1) {                                            // the free hand stays clear of the thigh
                const a = actor.worldToLocal(wp(B[n + 'Thigh'])), ab = actor.worldToLocal(wp(B[n + 'Calf'])).sub(a);
                for (const dd of [0, 0.14]) {
                    const tip = C(t).addScaledVector(C(f).normalize(), dd), p = C(a).addScaledVector(ab, clamp(C(tip).sub(a).dot(ab) / ab.lengthSq(), 0, 1)), need = (0.22 - tip.distanceTo(p)) * (1 - w);
                    if (need > 0) { t.x += s * need; t.z += need * 0.5; }
                }
            }
            ik(u, e, B[n + 'Hand'], world(C(t)), local(pole)); hand(n, local(f), local(nm), curl);
        }
        label = v < 0.3 ? 'IDLE_DRIBBLE' : v < 2.6 ? 'WALK_DRIBBLE' : 'RUN_DRIBBLE';
        if (bk > 0.05) label = 'BRAKING';
        if (!hasBall) label = v < 0.3 ? 'IDLE' : 'MOVING';
        hasBallNow = hasBall;
        ballSpin += dt * (4 + v * 3);
    }

    /* ---------- the shot's legs / arms, shared by Form F and the fadeaway ---------- */
    function shotLegs(X, jump, feet, footYaw, footPitch) {
        for (const [s, n] of [[1, 'L'], [-1, 'R']]) {
            const tgt = feet[n];
            ik(B[n + 'Thigh'], B[n + 'Calf'], B[n + 'Foot'], tgt, local(V(s * 0.12, 0, 1)));
            const f = B[n + 'Foot'], q = Q().setFromAxisAngle(X, footPitch).multiply(actor.quaternion).multiply(Q().setFromAxisAngle(UP, footYaw[n])).multiply(footQ[n]);
            f.quaternion.copy(f.parent.getWorldQuaternion(Q()).invert().multiply(q)); f.updateWorldMatrix(false, true);
        }
    }
    /** both arms around the ball b (actor local): gather -> set point (up) -> extension (ext) -> follow-through (out) -> down (end) */
    function shotArms(b, up, ext, out, end) {
        for (const [s, n] of [[1, 'L'], [-1, 'R']]) {
            const R = s < 0, u = B[n + 'Upperarm'], e = B[n + 'Forearm'], len = wp(u).distanceTo(wp(e)) + wp(e).distanceTo(wp(B[n + 'Hand'])), sh = actor.worldToLocal(wp(u));
            // [wrist relative to the ball, finger direction, palm direction]
            const g = [V(s * 0.15, -0.03, -0.06), V(-s * 0.1, 0.1, 1), V(-s, 0.2, 0.1)];
            const pt = R ? [V(0, -0.155, -0.02), V(0, 0.45, -0.9), V(0, 0.9, 0.45)] : [V(0.16, -0.07, -0.03), V(-0.2, 1, 0.1), V(-1, 0, 0)];
            const rl = R ? [V(0, -0.08, -0.15), V(0, 1, 0.1), V(0, -0.1, 1)] : pt;
            const mix = i => C(g[i]).lerp(pt[i], up).lerp(rl[i], ext), f = mix(1), nm = mix(2);
            const pos = C(b).add(mix(0));
            // follow-through: the shooting arm straight, the wrist snapped; the guide hand stays high
            pos.lerp(C(sh).addScaledVector(R ? V(0.02, 0.86, 0.5) : V(0.06, 0.82, 0.54), len * (R ? 0.98 : 0.9)), out);
            f.lerp(R ? V(0, -0.55, 0.83) : V(-0.15, 0.9, 0.4), out); nm.lerp(R ? V(0, -0.83, -0.55) : V(-0.9, -0.2, 0.35), out);
            pos.lerp(C(sh).add(V(s * 0.18, -len * 0.92, 0.14)), end); f.lerp(V(-s * 0.1, -0.85, 0.5), end); nm.lerp(V(-s, 0, 0), end);
            hs[n].copy(pos); hf[n].copy(f); hn[n].copy(nm);
            ik(u, e, B[n + 'Hand'], world(C(pos)), local(R ? V(-0.1, -1, 0.6) : V(0.8, -0.6, 0.2))); hand(n, local(f), local(nm), R ? lerp(0.1, 0.22, out) : 0.08);
        }
    }

    /* ---------- Form F (the reference's formShot, on the shot's animation clock) ---------- */
    function formShot(a) {
        const t = a, seg = (x, y) => sm(clamp((t - x) / (y - x), 0, 1)); reset();
        const J = shot.J, jd = shot.jd, t0 = FORM_F.takeoff, tl = t0 + jd;
        const jump = t > t0 && t < tl ? J * Math.sin(Math.PI * (t - t0) / jd) : 0, air = jump > 0 ? Math.sin(Math.PI * (t - t0) / jd) : 0;
        const kk = shot.k, crouch = shot.crouch;
        const drop = t < 0.45 ? lerp(0.2, 0.25, seg(0, 0.45)) * crouch : t < 0.82 ? lerp(0.25 * crouch, 0.01, seg(0.45, 0.82)) : t < tl - 0.04 ? 0.01
            : t < tl + 0.16 ? lerp(0.01, (0.13 + 0.1 * kk) * crouch, seg(tl - 0.04, tl + 0.16)) : lerp((0.13 + 0.1 * kk) * crouch, 0.07 * crouch, seg(tl + 0.16, tl + 0.66));
        const h = wp(B.Hip); h.y += jump - drop; B.Hip.position.copy(B.Hip.parent.worldToLocal(h)); B.Hip.updateWorldMatrix(false, true);
        const X = local(V(1, 0, 0)); turn(B.Waist, Q().setFromAxisAngle(X, drop * 0.9 + kk * 0.2 * air)); turn(B.Neck, Q().setFromAxisAngle(X, -drop * 0.7 - 0.1 * seg(0.4, 0.8)));
        const feet = { L: world(V(0.18, 0.09 + jump * 1.05, -0.08)), R: world(V(-0.18, 0.09 + jump * 1.05, 0.09)) };
        shotLegs(X, jump, feet, { L: 0.12, R: 0.12 }, jump * 3);
        // the ball: gathered at the waist, up to the set point by the right forehead, pushed up and out
        const G = V(-0.08, 1.04, 0.34), P = V(-0.17, 1.8, 0.24), E = V(-0.17, 2, 0.36);
        const b = t < 0.35 ? C(shot.p0).lerp(G, seg(0, 0.35)) : t < 0.68 ? C(G).lerp(P, seg(0.35, 0.68)) : C(P).lerp(E, Math.pow(clamp((t - 0.68) / 0.2, 0, 1), 2));
        b.y += jump; if (t < 0.35) { const q = t / 0.35; b.y += shot.vy * 0.35 * q * (1 - q) * (1 - q); }
        shotArms(b, seg(0.35, 0.68), seg(0.68, 0.88), seg(0.88, 1.04), seg(1.9, 2.4));
        ballLocal.copy(b);
        label = t < 0.35 ? 'GATHER' : t < t0 ? 'SHOOTING' : t < 0.86 ? 'TAKEOFF' : t < 0.92 ? 'RELEASE' : t < 1.04 ? 'FOLLOW_THROUGH' : t < tl + 0.3 ? 'LANDING' : 'RECOVERY';
    }

    /* ---------- the corrected turnaround fadeaway (one continuous motion) ---------- */
    function fadeShot(a) {
        const f = shot.plan.fade, t = a, seg = (x, y) => sm(clamp((t - x) / (y - x), 0, 1)); reset();
        const sign = shot.turn.sign, amount = shot.turn.amount;
        // the turn: eased, never stopping in between; the jump starts at FADE.takeoffAt of it
        const u = clamp((t - f.turnStart) / f.turnTime, 0, 1), ease = (1 - Math.cos(Math.PI * u)) / 2;
        const heading = shot.h0 + sign * amount * ease;
        const air = t > f.takeoff && t < f.land ? (t - f.takeoff) / (f.land - f.takeoff) : t >= f.land ? 1 : 0;
        const jump = t > f.takeoff && t < f.land ? FADE.jump * Math.sin(Math.PI * air) : 0;
        // the body: on the ground it turns on the planted pivot foot; in the air it travels back from the basket
        actor.rotation.y = heading;
        if (t < f.takeoff) {
            // keep the pivot foot where it was planted: the hips orbit it
            const pl = shot.pivotLocal, cs = Math.cos(heading), sn = Math.sin(heading);
            const wx = pl.x * cs + pl.z * sn, wz = -pl.x * sn + pl.z * cs;
            if (t >= f.turnStart) { actor.position.x = shot.pivotWorld.x - wx; actor.position.z = shot.pivotWorld.z - wz; }
            shot.rootTake.set(actor.position.x, 0, actor.position.z);
        } else {
            const back = FADE.backDistance * sm(Math.min(1, air * 1.1));
            actor.position.x = shot.rootTake.x - shot.awayDir.x * back; actor.position.z = shot.rootTake.z - shot.awayDir.z * back;
        }
        actor.updateMatrixWorld(true);
        // the hips: a deep gather while turning, up in the jump, a compression on landing
        const tl = f.land, crouch = t < f.takeoff ? lerp(0.08, 0.24, seg(f.gatherStart, f.takeoff - 0.05)) : t < tl - 0.03 ? lerp(0.24, 0.02, seg(f.takeoff, f.takeoff + 0.12))
            : t < tl + FADE.land ? lerp(0.02, 0.2, seg(tl - 0.03, tl + FADE.land)) : lerp(0.2, 0.06, seg(tl + FADE.land, tl + FADE.land + FADE.recover));
        const h = wp(B.Hip); h.y += jump - crouch - shot.brakeDrop * (1 - seg(f.gatherStart, f.turnStart + 0.12));
        B.Hip.position.copy(B.Hip.parent.worldToLocal(h)); B.Hip.updateWorldMatrix(false, true);
        const X = local(V(1, 0, 0)), lean = FADE.leanBackDeg * Math.PI / 180;
        // lean: forward in the gather, BACK during the turn and the air (away from the basket), upright on recovery
        const pitch = 0.28 * (1 - seg(f.gatherStart, f.turnStart + 0.15)) + crouch * 0.6 - lean * seg(f.turnStart + 0.1, f.takeoff + 0.1) * (1 - seg(tl, tl + 0.35));
        turn(B.Waist, Q().setFromAxisAngle(X, pitch));
        // shoulders lead the hips through the turn; the head finds the basket early
        const sep = sign * 0.42 * Math.sin(Math.PI * u) * (1 - air);
        turn(B.Spine02, Q().setFromAxisAngle(UP, sep));
        const look = clamp(wrap(shot.toBasket - heading), -1.1, 1.1) * seg(f.turnStart, f.turnStart + f.turnTime * 0.6);
        turn(B.Neck, Q().setFromAxisAngle(UP, look * 0.7 - sep * 0.5)); turn(B.Neck, Q().setFromAxisAngle(X, -pitch * 0.6));
        // feet: the pivot foot stays planted (turning on the ball of the foot), the other one steps round it; in the
        // air both tuck under the hips; they land apart
        const pivot = shot.pivotSide, freeSide = pivot === 'L' ? 'R' : 'L', ps = pivot === 'L' ? 1 : -1;
        const feet = {}, yaw = { L: 0.12, R: 0.12 };
        if (t < f.takeoff) {
            const stepU = seg(f.turnStart, f.takeoff), lift = 0.13 * Math.sin(Math.PI * stepU);
            feet[pivot] = shot.pivotWorld ? V(shot.pivotWorld.x, 0.09, shot.pivotWorld.z) : world(V(shot.pivotLocal.x, 0.09, shot.pivotLocal.z));
            const fx = -ps * lerp(0.2, 0.34, stepU), fz = lerp(0.12, -0.08, stepU);
            feet[freeSide] = world(V(fx, 0.09 + lift, fz));
            yaw[pivot] = -sign * amount * ease * 0.15;
        } else {
            const tuck = air < 1 ? 0.12 * Math.sin(Math.PI * air) : 0, spread = lerp(0.16, 0.2, seg(tl - 0.05, tl + 0.1));
            feet.L = world(V(spread, 0.09 + jump * 1.0 + tuck, -0.06)); feet.R = world(V(-spread, 0.09 + jump * 1.0 + tuck, 0.06));
        }
        shotLegs(X, jump, feet, yaw, t > f.takeoff && t < tl ? -0.35 * Math.sin(Math.PI * air) : 0);
        // the ball: protected at the chest through the turn, up to the set point as the jump starts, released facing the rim
        const G = V(-0.05, 1.18, 0.27), P = V(-0.17, 1.82, 0.22), E = V(-0.17, 2.0, 0.34);
        const r = f.release, raise = Math.max(f.turnStart + 0.12, f.takeoff - 0.1);
        const b = t < f.gatherEnd ? C(shot.p0).lerp(G, seg(f.gatherStart, f.gatherEnd)) : t < raise ? C(G) : t < r - 0.1 ? C(G).lerp(P, seg(raise, r - 0.1))
            : C(P).lerp(E, Math.pow(clamp((t - (r - 0.1)) / 0.1, 0, 1), 2));
        b.y += jump - crouch * 0.6 * (1 - seg(raise, r - 0.1));
        if (t < f.gatherEnd) { const q = (t - f.gatherStart) / Math.max(0.05, f.gatherEnd - f.gatherStart); if (q > 0) b.y += shot.vy * 0.25 * q * (1 - q) * (1 - q); }
        shotArms(b, seg(raise, r - 0.1), seg(r - 0.18, r), seg(r, r + 0.16), seg(tl + 0.3, tl + 0.8));
        ballLocal.copy(b);
        label = t < f.brake ? 'BRAKING' : t < f.turnStart ? 'GATHER' : t < f.takeoff ? 'TURNAROUND' : t < r - 0.02 ? 'TAKEOFF' : t < r + 0.04 ? 'RELEASE'
            : t < tl - 0.02 ? 'FOLLOW_THROUGH' : t < tl + 0.2 ? 'LANDING' : 'RECOVERY';
    }

    /* ---------- Phase 20B-2: the faceaway (shot pressed with the back / side to the rim, plan.face, OWNERSHIP §5.10).
       One continuous motion from the press: turn the shortest way on a planted pivot foot, jump at the plan's takeoff
       (about half the turn), lean SIDEWAYS (never back) to plan.face.lean and drift that way and a little toward the
       rim (within plan.face.room), release facing the rim at the plan's release, land, recover. The posture blends
       continuously with plan.face.level: 0 = a clear lean, far leg kicked out, one-hand flick, lands to the side;
       1 = half the lean, deeper knees, a strong jump forward, arm fully extended; 2 (the logo line) = shoulders only,
       body nearly upright, a long jump forward, the ball pushed up from the chest, lands in front. ---------- */
    function faceShot(a) {
        const sd = shot, f = sd.timeline, t = a, seg = (x, y) => sm(clamp((t - x) / (y - x), 0, 1)); reset();
        const z1 = clamp(1 - sd.level, 0, 1), z3 = clamp(sd.level - 1, 0, 1), z2 = 1 - z1 - z3;
        const mix = (p, q, r) => p * z1 + q * z2 + r * z3;
        const P_ = FACE_POSE;
        // the turn: eased, never stopping; it finishes in the air
        const u = clamp((t - f.turnStart) / f.turnTime, 0, 1), ease = (1 - Math.cos(Math.PI * u)) / 2;
        const heading = sd.h0 + sd.sign * sd.amount * ease;
        const tk = f.takeoff, tl = f.land, r = f.release;
        const air = t > tk && t < tl ? (t - tk) / (tl - tk) : t >= tl ? 1 : 0;
        const jump = t > tk && t < tl ? mix(P_.jump[0], P_.jump[1], P_.jump[2]) * 4 * air * (1 - air) : 0;
        actor.rotation.y = heading;
        if (t < tk) {                                               // the hips orbit the planted pivot foot
            const pl = sd.pivotLocal, cs = Math.cos(heading), sn = Math.sin(heading);
            if (sd.pivotWorld) { actor.position.x = sd.pivotWorld.x - (pl.x * cs + pl.z * sn); actor.position.z = sd.pivotWorld.z - (-pl.x * sn + pl.z * cs); }
            sd.rootTake.set(actor.position.x, 0, actor.position.z);
        } else {                                                    // sideways (the lean) and a little toward the rim
            const k = sm(Math.min(1, air * 1.15));
            actor.position.x = sd.rootTake.x + (sd.latDir.x * sd.lat + sd.fwdDir.x * sd.fwd) * k;
            actor.position.z = sd.rootTake.z + (sd.latDir.z * sd.lat + sd.fwdDir.z * sd.fwd) * k;
        }
        actor.updateMatrixWorld(true);
        // the hips: knees bend through the turn (deeper further out), push off, the jump, a landing compression
        const load = mix(P_.crouch[0], P_.crouch[1], P_.crouch[2]);
        const crouch = t < tk ? lerp(0.06, load, seg(0, Math.max(0.05, tk - 0.03))) * (1 - seg(tk - 0.05, tk + 0.03))
            : t < tl - 0.03 ? 0 : t < tl + 0.16 ? 0.18 * seg(tl - 0.03, tl + 0.16) : lerp(0.18, 0, seg(tl + 0.16, f.end));
        const h = wp(B.Hip); h.y += jump - crouch; B.Hip.position.copy(B.Hip.parent.worldToLocal(h)); B.Hip.updateWorldMatrix(false, true);
        const X = local(V(1, 0, 0)), Z = local(V(0, 0, 1));
        // the trunk: forward over the ball while turning, then the SIDEWAYS lean in the air (head and shoulders off to
        // the lean side), a little forward reach toward the rim further out; upright again after the landing
        const side = sm(seg(tk - 0.06, tk + 0.12)) * (1 - seg(tl - 0.05, tl + 0.3));
        const roll = sd.leanSign * mix(P_.roll[0], P_.roll[1], P_.roll[2]) * side;
        const pitch = 0.22 * (1 - seg(0, tk)) + crouch * 0.5 + mix(0, P_.reach[1], P_.reach[2]) * side;
        // the whole body tilts (pelvis and trunk), the legs follow by IK to the feet targets
        turn(B.Hip, Q().setFromAxisAngle(Z, roll * 0.5));
        turn(B.Waist, Q().setFromAxisAngle(X, pitch)); turn(B.Waist, Q().setFromAxisAngle(Z, roll * 0.65));
        const sep = sd.sign * 0.4 * Math.sin(Math.PI * u) * (1 - air);    // shoulders lead the hips through the turn
        turn(B.Spine02, Q().setFromAxisAngle(UP, sep));
        const look = clamp(wrap(sd.toBasket - heading), -1.1, 1.1) * seg(0, f.turnTime * 0.6);
        turn(B.Neck, Q().setFromAxisAngle(UP, look * 0.7 - sep * 0.5)); turn(B.Neck, Q().setFromAxisAngle(X, -pitch * 0.6));
        turn(B.Neck, Q().setFromAxisAngle(Z, -roll * 0.45));        // the eyes stay closer to level than the shoulders
        // the feet: the pivot stays planted while the other foot steps round it; in the air the lean-side leg hangs
        // under the hips and the far leg kicks out the other way (zone 1), both under and apart further out
        const pivot = sd.pivotSide, freeSide = pivot === 'L' ? 'R' : 'L', ps = pivot === 'L' ? 1 : -1;
        const feet = {}, yaw = { L: 0.12, R: 0.12 };
        if (t < tk) {
            const stepU = seg(0, tk), lift = 0.11 * Math.sin(Math.PI * stepU);
            feet[pivot] = sd.pivotWorld ? V(sd.pivotWorld.x, 0.09, sd.pivotWorld.z) : world(V(sd.pivotLocal.x, 0.09, sd.pivotLocal.z));
            feet[freeSide] = world(V(-ps * lerp(0.2, mix(0.3, 0.36, 0.32), stepU), 0.09 + lift, lerp(0.12, -0.04, stepU)));
            yaw[pivot] = -sd.sign * sd.amount * ease * 0.15;
        } else {
            const ls = sd.leanSign, legLean = ls > 0 ? 'R' : 'L', farLeg = legLean === 'R' ? 'L' : 'R';
            const kick = mix(P_.kick[0], P_.kick[1], P_.kick[2]) * Math.sin(Math.PI * clamp(air * 1.1, 0, 1)) * (1 - seg(tl - 0.12, tl));
            const tuck = air < 1 ? mix(0.08, 0.14, 0.1) * Math.sin(Math.PI * air) : 0, spread = mix(0.15, 0.17, 0.2);
            const sx = n => (n === 'L' ? 1 : -1);                      // +x is the actor's left
            feet[legLean] = world(V(sx(legLean) * spread, 0.09 + jump + tuck, 0.02));
            feet[farLeg] = world(V(sx(farLeg) * (spread + kick), 0.09 + jump + tuck * 0.6 + kick * 0.35, -0.05 - kick * 0.25));
            if (t >= tl) { feet.L = world(V(spread, 0.09, mix(-0.02, 0.02, 0.08))); feet.R = world(V(-spread, 0.09, mix(0.04, 0.04, -0.04))); }
        }
        shotLegs(X, jump, feet, yaw, t > tk && t < tl ? 0.4 * Math.sin(Math.PI * air) : 0);
        // the ball: to the chest as the turn starts, up to the set point as the body leaves the floor, released facing
        // the rim; further out the set point drops to the chest and the release pushes forward
        const G = V(-0.05, 1.16, 0.27);
        const Pset = V(mix(-0.17, -0.17, -0.1), mix(1.82, 1.8, 1.36), mix(0.22, 0.24, 0.32));
        const E = V(mix(-0.17, -0.17, -0.1), mix(2.0, 2.06, 1.72), mix(0.34, 0.42, 0.58));
        const raise = Math.max(tk - 0.08, 0.06);
        const b = t < f.gatherEnd ? C(sd.p0).lerp(G, seg(0, Math.max(0.05, f.gatherEnd))) : t < raise ? C(G) : t < r - 0.1 ? C(G).lerp(Pset, seg(raise, r - 0.1))
            : C(Pset).lerp(E, Math.pow(clamp((t - (r - 0.1)) / 0.1, 0, 1), 2));
        b.y += jump - crouch * 0.6 * (1 - seg(raise, r - 0.1));
        if (t < f.gatherEnd) { const q = t / Math.max(0.05, f.gatherEnd); b.y += sd.vy * 0.25 * q * (1 - q) * (1 - q); }
        // the ball goes where the leaning trunk takes the shoulders: rotate it about the hips by the same roll
        const hl = actor.worldToLocal(wp(B.Hip)), dx = b.x - hl.x, dy = b.y - hl.y, cr = Math.cos(roll * 1.15), sr = Math.sin(roll * 1.15);
        b.x = hl.x + dx * cr - dy * sr; b.y = hl.y + dx * sr + dy * cr;
        shotArms(b, seg(raise, r - 0.1), seg(r - 0.18, r), seg(r, r + 0.16), seg(tl + 0.25, tl + 0.7));
        ballLocal.copy(b);
        label = t < f.gatherEnd ? 'GATHER' : t < tk ? 'TURNAROUND' : t < r - 0.02 ? 'TAKEOFF' : t < r + 0.04 ? 'RELEASE'
            : t < tl - 0.02 ? 'FOLLOW_THROUGH' : t < tl + 0.2 ? 'LANDING' : 'RECOVERY';
    }

    /* ---------- Logo / Full Court: the approved clips, root motion carried by the player ---------- */
    function clipShot(a) {
        const c = shot.clip, ac = shot.action;
        ac.time = Math.min(a, c.duration); mixer.update(0); actor.updateMatrixWorld(true);
        clipFix();
        const mid = wp(B.LHand).add(wp(B.RHand)).multiplyScalar(0.5);
        const bw = mid.add(local(V(0, 0.08, 0.08)));
        bw.lerp(world(C(shot.p0)), Math.pow(1 - clamp(a / 0.35, 0, 1), 2));
        ballLocal.copy(actor.worldToLocal(C(bw)));
        const r = shot.releaseTime;
        label = a < r * 0.45 ? 'GATHER' : a < r - 0.05 ? 'SHOOTING' : a < r + 0.06 ? 'RELEASE' : a < c.duration - 0.45 ? 'FOLLOW_THROUGH' : 'RECOVERY';
    }
    // the mocap clip's root is higher than the rest pose and travels: lower it to the floor, carry the travel on the actor
    function clipFix() {
        if (shot.out && B.Hip.position.distanceToSquared(shot.out) < 1e-14) return;      // the mixer did not rewrite the hips
        const hl = actor.worldToLocal(wp(B.Hip)), dx = hl.x - shot.h0.x, dz = hl.z - shot.h0.z;
        hl.x = shot.h0.x; hl.z = shot.h0.z; hl.y -= shot.y0;
        B.Hip.position.copy(B.Hip.parent.worldToLocal(world(hl))); B.Hip.updateWorldMatrix(false, true); shot.out = B.Hip.position.clone();
        const pd = shot.pd, w = local(V(dx - pd[0], 0, dz - pd[1])); pd[0] = dx; pd[1] = dz;
        shot.drift.x += w.x; shot.drift.z += w.z;
        actor.position.x += w.x; actor.position.z += w.z; actor.updateMatrixWorld(true);
    }

    /* ---------- Phase 20B: layup and dunk (one motion from the press: gather step, takeoff step, the jump with the
       knee drive, the ball to the plan's target at the contact, a hang on the rim for a dunk, landing, recovery) ---- */
    const headingAt = t => shot.h0 + wrap(shot.path.heading - shot.h0) * sm(t / Math.max(0.05, shot.drive.takeoff * 0.85));
    const floorAt = (t, ox, oz, out) => {                       // a point on the floor, offset in the actor frame at time t
        const r = shot.path.at(t, shot.tmp), h = headingAt(t), cs = Math.cos(h), sn = Math.sin(h);
        return out.set(r.x + ox * cs + oz * sn, 0.09, r.z - ox * sn + oz * cs);
    };
    function setupDrive(plan, c) {
        const d = plan.drive;
        if (!d || !(d.takeoff > 0) || !(d.contact > d.takeoff) || !(d.land > d.contact) || !d.target || !d.rim || !d.rim.centre) throw new Error('player-rig: drive plan');
        const hand = d.hand === 'L' ? 'L' : d.hand === 'both' ? 'both' : 'R';
        const s = { drive: d, h0: c.heading, hand, two: hand === 'both', k: hand === 'L' ? 'L' : 'R', tmp: {},
                    target: new T.Vector3(d.target.x, d.target.y, d.target.z),
                    rim: new T.Vector3().copy(d.rim.centre), rimR: { major: d.rim.majorRadius, inner: d.rim.innerRadius, tube: d.rim.tubeRadius },
                    contact: null, shortBy: 0 };
        s.hs = s.k === 'L' ? 1 : -1;                                       // the ball hand's side (+x is the actor's left)
        s.knee = s.k;                                                      // the ball hand's knee drives up ...
        s.take = s.knee === 'R' ? 'L' : 'R';                               // ... off the other foot (right hand: left foot)
        s.path = drivePath(plan, c, Number.isFinite(d.boardX) ? d.boardX : -Infinity);
        s.end = Number.isFinite(d.end) ? d.end : plan.end;
        s.plantAt = Math.max(s.path.gatherStep + 0.08, d.takeoff - DRIVE_MOTION.plantLead);
        s.cock = DRIVE_MOTION.cock[plan.anim === 'dunk' ? 'dunk' : 'layup'];
        // the body's hold on the rim: the plan's drive.hang (two hands: hold, then drop from rest; one hand: 0, the body
        // flies on); an older plan without it: a two-hand hold that still leaves dropMin for the drop
        const dunkPlan = plan.anim === 'dunk', legacy = DRIVE_MOTION.hangTwo;
        s.hold = !dunkPlan ? 0 : Number.isFinite(d.hang) ? Math.max(0, d.hang)
               : hand === 'both' ? clamp(Math.min(legacy, d.land - d.contact - DRIVE_MOTION.dropMin), 0, legacy) : 0;
        s.air = Number.isFinite(d.air) ? d.air : d.land - d.takeoff - (Number.isFinite(d.hang) ? d.hang : 0);
        s.hangEnd = d.contact + (dunkPlan ? Math.max(s.hold, DRIVE_MOTION.hang) : 0);   // the hand(s) let go of the rim
        s.load = { point: { x: 0, y: 0, z: 0 }, force: { x: 0, y: 0, z: 0 }, hands: hand === 'both' ? 2 : 1, phase: 'grab' }; s.loadOn = false;
        s.footStart = { L: wp(B.LFoot, new T.Vector3()), R: wp(B.RFoot, new T.Vector3()) };
        s.footStart.L.y = s.footStart.R.y = 0.09;
        const prev = shot; shot = s;                                        // floorAt reads shot
        const ks = s.knee === 'L' ? 1 : -1;
        s.plant = { [s.knee]: floorAt(s.path.gatherStep, ks * 0.13, 0.12, new T.Vector3()), [s.take]: floorAt(s.plantAt, -ks * 0.12, 0.16, new T.Vector3()) };
        s.land = { L: floorAt(d.land, 0.16, 0.02, new T.Vector3()), R: floorAt(d.land, -0.16, -0.04, new T.Vector3()) };
        shot = prev;
        return s;
    }
    /** a grip: the wrist and the hand's frame for a ball at b (world), from finger / palm directions in the actor frame */
    function grip(b, f, n, out) { const ff = local(C(f).normalize()), nn = local(C(n).normalize()); return out.copy(b).addScaledVector(nn, -(R_ + 0.025)).addScaledVector(ff, -0.075); }
    function driveShot(t) {
        const sd = shot, d = sd.drive, dunk = sd.anim === 'dunk', seg = (x, y) => sm(clamp((t - x) / (y - x), 0, 1));
        reset();
        const r = sd.path.at(t, sd.tmp);
        actor.position.set(r.x, 0, r.z); actor.rotation.y = headingAt(t); actor.updateMatrixWorld(true);
        const g1 = sd.path.gatherStep, tP = sd.plantAt, tk = d.takeoff, tc = d.contact, tl = d.land, te = sd.end, ck = tc - sd.cock;
        // the hips: lower on the penultimate step, push off, a ballistic rise and fall, a landing compression
        // the arc up to the contact is the plan's own jump (its reach at the contact never changes). Without a hold (one
        // hand) the body flies on along that arc to the landing. With a hold (two hands) it stays where the hands hold
        // the rim, then drops from rest: a free fall (zero speed at the start) timed to the plan's landing.
        let jump = 0;
        if (t > tk && t < tl) {
            const ballistic = x => { const u = clamp((x - tk) / sd.air, 0, 1); return d.jump * 4 * u * (1 - u); };
            if (sd.hold <= 0) { const u = clamp((t - tk) / (tl - tk), 0, 1); jump = d.jump * 4 * u * (1 - u); }
            else {
                const need = sd.rim.y + sd.rimR.tube + 0.08 - body.armLength * 0.97 - (body.shoulderY - body.hipY) - body.hipY;
                const jc = ballistic(tc), H = jc + clamp(need - jc, 0, 0.3), th = tc + sd.hold;
                if (t < tc) jump = ballistic(t);
                else if (t < th) jump = jc + (H - jc) * seg(tc, tc + 0.05);
                else { const q = clamp((t - th) / (tl - th), 0, 1); jump = H * (1 - q * q); }
            }
        }
        let crouch = t < tk ? (0.07 * seg(0, g1) + 0.1 * seg(g1, tP)) * (1 - seg(tk - 0.1, tk)) : 0;
        if (t >= tl) crouch = 0.22 * seg(tl, tl + 0.12) - 0.17 * seg(tl + 0.12, tl + 0.6) - 0.05 * seg(tl + 0.6, te);
        const h = wp(B.Hip); h.y += jump - crouch; B.Hip.position.copy(B.Hip.parent.worldToLocal(h)); B.Hip.updateWorldMatrix(false, true);
        const X = local(V(1, 0, 0)), hipY = body.hipY + jump - crouch;
        // the trunk: forward over the steps, tall in the air (a dunk arches back to cock, then crunches), forward on landing
        let lean = 0.16 + 0.14 * seg(0, g1);
        if (dunk) { lean = lerp(lean, sd.two ? -0.2 : -0.12, seg(tk - 0.05, ck)); lean = lerp(lean, 0.34, seg(ck, tc)); }
        else lean = lerp(lean, 0.04, seg(tk - 0.05, tc));
        lean = lerp(lean, 0.14, seg(tc, tl)) + crouch * 0.9 * (t >= tl ? 1 : 0); lean = lerp(lean, 0.06, seg(tl + 0.3, te));
        if (dunk && t > tl) lean -= 0.12 * seg(tl + 0.08, tl + 0.32) * (1 - seg(te - 0.42, te - 0.06));     // chest up
        turn(B.Waist, Q().setFromAxisAngle(X, lean));
        const tw = sd.two ? 0 : sd.hs * ((dunk ? 0.3 : 0.16) * seg(tk - 0.12, ck) - (dunk ? 0.42 : 0.24) * seg(ck, tc)) * (1 - seg(tc + 0.05, tl));
        turn(B.Spine02, Q().setFromAxisAngle(UP, tw));
        // the head finds the target early and stays on it until the contact
        const tg = actor.worldToLocal(C(sd.target)), look = 1 - seg(tc + 0.1, tl);
        const yaw = clamp(Math.atan2(tg.x, tg.z), -0.8, 0.8) * look, pit = clamp(Math.atan2(tg.y - body.headY - jump, Math.hypot(tg.x, tg.z)), -0.3, 0.9) * look;
        // QA F4: at the full overhead stretch (the dunk reach and hang) the chin stays in a little and the head looks up less,
        // so the throat does not show past the shirt collar
        const over = dunk ? seg(ck, tc) * (1 - seg(sd.hangEnd, sd.hangEnd + 0.15)) : 0;
        turn(B.Neck, Q().setFromAxisAngle(UP, (yaw - tw) * 0.7)); turn(B.Neck, Q().setFromAxisAngle(X, -lean * 0.7 - pit * 0.45 * (1 - 0.6 * over) + 0.2 * over));
        // the legs: the knee foot steps first (gather), the takeoff foot plants and pushes, the knee drives up, the
        // takeoff leg trails, both come under the hips and land apart
        const feet = {}, pitch = { L: 0, R: 0 }, ks = sd.knee === 'L' ? 1 : -1, airU = seg(tl - 0.2, tl);
        const lift = (a, b, from, to, out) => { const q = seg(a, b); out.copy(from).lerp(to, q); out.y += 0.12 * Math.sin(Math.PI * clamp((t - a) / (b - a), 0, 1)); return out; };
        const inAir = (x, y, z) => world(V(x, Math.max(0.09, y), z));
        // knee foot
        let kf;
        if (t < g1) kf = lift(0, g1, sd.footStart[sd.knee], sd.plant[sd.knee], V());
        else if (t < tP) kf = C(sd.plant[sd.knee]);
        else if (t < tl - 0.2) kf = C(sd.plant[sd.knee]).lerp(inAir(ks * 0.11, hipY - 0.48, 0.34), seg(tP, tP + 0.22));
        else kf = inAir(ks * 0.16, hipY - body.legLength * 0.94, 0.02).lerp(sd.land[sd.knee], seg(tl - 0.05, tl));
        if (t >= tl - 0.2 && t < tl) kf.lerp(inAir(ks * 0.11, hipY - 0.48, 0.34), 1 - airU);
        // takeoff foot
        let tf;
        if (t < g1 - 0.02) tf = C(sd.footStart[sd.take]);
        else if (t < tP) tf = lift(g1 - 0.02, tP, sd.footStart[sd.take], sd.plant[sd.take], V());
        else if (t < tk) tf = C(sd.plant[sd.take]);
        else if (t < tl - 0.2) tf = C(sd.plant[sd.take]).lerp(inAir(-ks * 0.12, hipY - body.legLength * 0.9, -0.2), seg(tk, tk + 0.14));
        else tf = inAir(-ks * 0.16, hipY - body.legLength * 0.94, -0.02).lerp(sd.land[sd.take], seg(tl - 0.05, tl));
        if (t >= tl - 0.2 && t < tl) tf.lerp(inAir(-ks * 0.12, hipY - body.legLength * 0.9, -0.2), 1 - airU);
        if (t >= tl) { kf = C(sd.land[sd.knee]); tf = C(sd.land[sd.take]); }
        feet[sd.knee] = kf; feet[sd.take] = tf;
        pitch[sd.take] = t > tk && t < tl ? 0.75 * seg(tk, tk + 0.12) * (1 - airU) : t > tP && t < tk ? 0.35 * seg(tk - 0.08, tk) : 0;
        pitch[sd.knee] = t > tP && t < tl ? 0.45 * seg(tP, tP + 0.2) * (1 - airU) : 0;
        for (const [s, n] of [[1, 'L'], [-1, 'R']]) {
            ik(B[n + 'Thigh'], B[n + 'Calf'], B[n + 'Foot'], feet[n], local(V(s * 0.12, 0, 1)));
            const f = B[n + 'Foot'], q = Q().setFromAxisAngle(X, pitch[n]).multiply(actor.quaternion).multiply(Q().setFromAxisAngle(UP, s * 0.1)).multiply(footQ[n]);
            f.quaternion.copy(f.parent.getWorldQuaternion(Q()).invert().multiply(q)); f.updateWorldMatrix(false, true);
        }
        // the ball: the dribble -> the ball-hand hip (rip) -> the chest over the steps -> up to the set (layup) or
        // cocked (dunk) point -> to the target, arriving at the contact (a dunk straight down into the rim)
        const shW = wp(B[sd.k + 'Upperarm']), shL = actor.worldToLocal(C(shW));
        const mid = sd.two ? actor.worldToLocal(wp(B.LUpperarm).add(wp(B.RUpperarm)).multiplyScalar(0.5)) : shL;
        const K = dunk ? C(mid).add(V(sd.two ? 0 : -sd.hs * 0.02, sd.two ? 0.5 : 0.58, sd.two ? -0.14 : -0.1)) : C(shL).add(V(sd.hs * 0.02, 0.42, 0.3));
        const G = V(sd.hs * 0.2, 1.0 - crouch * 0.5, 0.24), Hc = V(sd.hs * 0.06, 1.12 - crouch * 0.6, 0.3);
        let b;
        if (t < g1 * 0.9) { b = C(sd.p0).lerp(G, seg(0, g1 * 0.9)); const q = clamp(t / (g1 * 0.9), 0, 1); b.y += sd.vy * 0.3 * q * (1 - q) * (1 - q); }
        else if (t < tk - 0.08) b = C(G).lerp(Hc, seg(g1 * 0.9, tk - 0.08));
        else if (t < ck) { b = C(Hc).lerp(K, seg(tk - 0.08, ck)); b.y += jump * (1 - seg(tk - 0.08, ck)); }
        if (b) b = world(b);
        else {                                                   // to the target: a quadratic Bezier, accelerating in
            const p0 = world(C(K)), p2 = C(sd.target), dv = V(sd.path.dir.x, 0, sd.path.dir.z);
            const p1 = dunk ? C(p2).add(V(0, 0.32, 0)).addScaledVector(dv, -0.08) : C(p2).addScaledVector(dv, -0.2).add(V(0, -0.1, 0));
            const s = Math.pow(clamp((t - ck) / (tc - ck), 0, 1), 1.5), s1 = 1 - s;
            b = V(s1 * s1 * p0.x + 2 * s1 * s * p1.x + s * s * p2.x, s1 * s1 * p0.y + 2 * s1 * s * p1.y + s * s * p2.y, s1 * s1 * p0.z + 2 * s1 * s * p1.z + s * s * p2.z);
            if (t > tc) b.copy(p2).addScaledVector(C(p2).sub(p1).normalize(), (t - tc) * 3);
        }
        // the arm's reach: the ball never leaves what the arm(s) can hold (a short dunk is a physical miss, not a snap)
        const reach = sd.two ? Math.sqrt(Math.max(0.01, body.ballReach * body.ballReach - body.shoulderHalf * body.shoulderHalf)) : body.ballReach;
        const from = sd.two ? world(C(mid)) : shW, dd = C(b).sub(from), dl = dd.length();
        if (dl > reach) b.copy(from).addScaledVector(dd, reach / dl);
        sd.shortBy = Math.max(0, dl - reach); sd.margin = reach - dl;
        ballLocal.copy(actor.worldToLocal(C(b)));
        // the arms
        const air = seg(tk, tk + 0.15) * (1 - seg(tl - 0.1, tl + 0.3));
        const rimFront = C(sd.rim).addScaledVector(V(sd.path.dir.x, 0, sd.path.dir.z), -sd.rimR.major); rimFront.y = sd.rim.y + sd.rimR.tube;
        for (const [s, n] of [[1, 'L'], [-1, 'R']]) {
            const isBall = sd.two || n === sd.k, u0 = B[n + 'Upperarm'], e = B[n + 'Forearm'], sh = actor.worldToLocal(wp(u0));
            const len = wp(u0).distanceTo(wp(e)) + wp(e).distanceTo(wp(B[n + 'Hand']));
            let w = V(), f, nm, curl = 0.12, pole;
            // two hands on the ball over the steps (the gather), then the shooting grip
            const hold = [V(s * 0.15, -0.03, -0.06), V(-s * 0.1, 0.1, 1), V(-s, 0.2, 0.1)];
            const guideOff = dunk ? tk + 0.12 : ck;                 // a layup keeps both hands on the ball until it is high
            if (t < tk - 0.08 || (!isBall && t < guideOff && !sd.two)) {
                const gw = C(b).add(local(C(hold[0]))); w.copy(gw); f = hold[1]; nm = hold[2]; pole = V(s * 0.8, -0.6, 0.2);
                if (!isBall && t >= tk - 0.08) {                // the guide hand on the side of the rising ball, then away
                    const q = seg(tk - 0.08, tk + 0.12);
                    w.lerp(C(b).add(local(V(s * 0.16, -0.07, -0.03))), Math.min(1, q * 2));
                    w.lerp(world(C(sh).add(V(s * 0.3, -0.08, 0.3))), seg(guideOff - 0.1, guideOff));
                }
            } else if (isBall && t <= tc + 0.02) {
                let gf, gn;
                if (sd.two) { gf = C(V(0, 0.8, 0.6)).lerp(V(0, 0.25, 1), seg(ck, tc)); gn = V(-s, 0, 0.15); }
                else if (dunk) { const q = seg(ck, tc); gf = C(V(0, 1, 0.05)).lerp(V(0, 0.71, 0.71), q); gn = C(V(0, -0.05, 1)).lerp(V(0, -0.71, 0.71), q); }
                else { const q = seg(ck, tc); gf = C(V(0, 0.45, -0.9)).lerp(V(0, 0.6, 0.8), q); gn = C(V(0, 0.9, 0.45)).lerp(V(0, 0.8, -0.6), q); }
                const into = seg(tk - 0.08, tk + 0.06);
                grip(b, gf, gn, w); w.lerp(C(b).add(local(C(hold[0]))), 1 - into);
                f = C(hold[1]).lerp(gf, into); nm = C(hold[2]).lerp(gn, into); curl = dunk ? 0.2 : 0.1;
                pole = dunk ? V(-sd.hs * 0.3 * (sd.two ? 0 : 1) + s * (sd.two ? 0.5 : 0), 0.35, 0.9) : V(s * 0.45, -0.3, 0.8);
            } else if (isBall && dunk) {                          // hang on the rim, let go, the arm comes down
                // two hands: each on its own side of the rim's front arc (the actor's left in world is (dir.z, -dir.x);
                // 20B-2 fix: the sides were swapped, so the arms crossed over the head)
                const th = sd.two ? s * DRIVE_MOTION.gripArc : 0, dx = sd.path.dir.x, dz = sd.path.dir.z, rr = sd.rimR.major;
                const grab = V(sd.rim.x + rr * (-dx * Math.cos(th) + dz * Math.sin(th)), rimFront.y + 0.05, sd.rim.z + rr * (-dz * Math.cos(th) - dx * Math.sin(th)))
                    .addScaledVector(V(dx, 0, dz), -0.06);
                w.copy(grab); f = V(0, -0.35, 1); nm = V(0, -1, -0.3); curl = 0.55; pole = V(s * 0.4, 0.2, 0.9);
                const down = world(C(sh).add(V(s * 0.16, -len * 0.9, 0.12)));
                const q = seg(sd.hangEnd, Math.max(sd.hangEnd + 0.3, tl + 0.2));
                w.lerp(down, q); f = C(f).lerp(V(-s * 0.1, -0.85, 0.5), q); nm = C(nm).lerp(V(-s, 0, 0), q); curl = lerp(curl, 0.24, q);
            } else if (isBall) {                                  // layup follow-through, then down
                const top = world(C(sh).add(V(sd.hs * 0.02, len * 0.97, 0.22)));
                w.copy(top); f = V(0, 0.6, 0.8); nm = V(0, 0.6, -0.8); curl = 0.14; pole = V(s * 0.45, -0.3, 0.8);
                const q = seg(tl - 0.1, tl + 0.4);
                w.lerp(world(C(sh).add(V(s * 0.16, -len * 0.9, 0.12))), q); f = C(f).lerp(V(-s * 0.1, -0.85, 0.5), q); nm = C(nm).lerp(V(-s, 0, 0), q);
            } else {                                              // the free arm: out and up for balance in the air, down after
                const up = dunk ? 0.16 : 0.12;
                w = world(C(sh).add(V(s * (0.28 + 0.16 * air), -0.3 + up * air, 0.2 - 0.08 * air)));
                w.lerp(world(C(sh).add(V(s * 0.16, -len * 0.9, 0.12))), seg(tl, tl + 0.5));
                f = V(-s * 0.15, 0.25, 1); nm = V(-s, 0, 0.1); curl = 0.25; pole = V(s * 0.8, -0.6, 0.2);
            }
            if (dunk && t > tl) {                                    // after the dunk: a short flex, never past the end
                const c = seg(tl + 0.08, tl + 0.32) * (1 - seg(te - 0.42, te - 0.06));
                w.lerp(world(C(sh).add(V(s * 0.42, -0.3, 0.16))), c); f = C(f).lerp(V(s * 0.25, 0.55, 0.8), c);
                nm = C(nm).lerp(V(-s * 0.2, 0.3, -0.9), c); curl = lerp(curl, 0.75, c); pole = C(pole).lerp(V(s, -0.6, -0.2), c);
            }
            hs[n].copy(actor.worldToLocal(C(w))); hf[n].copy(f); hn[n].copy(nm);
            ik(u0, e, B[n + 'Hand'], w, local(pole)); hand(n, local(C(f)), local(C(nm)), curl);
        }
        // the rim load while the hand(s) hold the rim (OWNERSHIP §5.8): a grab spike, the body weight, a short let-go
        sd.loadOn = false;
        if (dunk && t >= tc && t < sd.hangEnd + 0.08) {
            const hold = 1 - seg(sd.hangEnd, sd.hangEnd + 0.08), g = 9.81;
            const mag = DRIVE_MOTION.bodyMass * (g * 0.85 + 9 * (1 - seg(tc, tc + 0.06))) * hold * (sd.hold > 0 ? 1 : 0.5);   // one hand: a slap, the body flies on
            const L = sd.load; L.point.x = rimFront.x; L.point.y = rimFront.y; L.point.z = rimFront.z;
            L.force.x = sd.path.dir.x * 0.15 * mag; L.force.y = -mag; L.force.z = sd.path.dir.z * 0.15 * mag;
            L.phase = t < tc + 0.06 ? 'grab' : t < sd.hangEnd ? 'hang' : 'release';
            sd.loadOn = hold > 1e-3;
        }
        label = t < g1 ? 'GATHER' : t < tP ? 'GATHER_STEP' : t < tk ? 'TAKEOFF' : t < tc - 0.02 ? 'RISE' : t < tc + 0.06 ? (dunk ? 'DUNK' : 'LAYUP')
            : dunk && t < sd.hangEnd ? 'HANG' : t < tl ? 'DESCENT' : t < tl + 0.3 ? 'LANDING' : 'RECOVERY';
    }
    /** the ball at the contact and its velocity there (two poses), recorded once per shot */
    function contactReport(sd) {
        const tc = sd.drive.contact, hh = 1 / 240;
        driveShot(tc - hh); const b0 = ballWorld(new T.Vector3()), m0 = sd.margin;
        driveShot(tc); const b1 = ballWorld(new T.Vector3()), short = sd.shortBy, margin = Math.min(sd.margin, m0);
        const v = b1.clone().sub(b0).divideScalar(hh), rim = sd.rim, rr = Math.hypot(b1.x - rim.x, b1.z - rim.z);
        return Object.freeze({ time: tc, ball: { x: b1.x, y: b1.y, z: b1.z }, velocity: { x: v.x, y: v.y, z: v.z },
                               reached: short < 1e-3, shortBy: short, reachMargin: margin,
                               aboveRim: b1.y - (rim.y + sd.rimR.tube), fromRimAxis: rr, insideCylinder: rr < sd.rimR.inner - R_,
                               movingDown: v.y < 0 });
    }

    /* ---------- Phase 20B: cloth on bones (shirt hem, shorts legs). Built on the first setCloth(true); off = the
       extra bones sit exactly where their parents would put the vertices (identical skinning), no CPU ---------- */
    let cloth = null, clothOn = false;
    const matName = m => (Array.isArray(m.material) ? m.material[0] : m.material || {}).name || '';
    function buildCloth() {
        const shirt = meshes.find(m => m.isSkinnedMesh && matName(m) === 'T_shirt'), shorts = meshes.find(m => m.isSkinnedMesh && matName(m) === 'Classic_Shorts');
        const sk0 = (shirt || shorts) && (shirt || shorts).skeleton;
        if (!sk0) return null;
        const saved = snap(); reset();
        const v = new T.Vector3(), sectors = [], jobs = [];
        function band(mesh) {
            const n = mesh.geometry.attributes.position.count, P = new Float32Array(n * 3);
            for (let i = 0; i < n; i++) { mesh.getVertexPosition(i, v); mesh.localToWorld(v); actor.worldToLocal(v); P[i * 3] = v.x; P[i * 3 + 1] = v.y; P[i * 3 + 2] = v.z; }
            return P;
        }
        // a sector: one simulated point, anchored to a body bone (its rest point rides on that bone)
        function sector(anchorBone, localPoint, max) {
            const anchorLocal = anchorBone.worldToLocal(actor.localToWorld(localPoint.clone()));
            const c = { anchorBone, anchorLocal, max, p: new T.Vector3(), v: new T.Vector3(), a0: new T.Vector3(), off: new T.Vector3(), init: false, bones: new Map() };
            sectors.push(c); return c;
        }
        const L = CLOTH.levels;
        if (shirt) {
            const P = band(shirt), n = P.length / 3; let minY = Infinity, cx = 0, cz = 0, k = 0;
            for (let i = 0; i < n; i++) minY = Math.min(minY, P[i * 3 + 1]);
            for (let i = 0; i < n; i++) if (P[i * 3 + 1] < minY + 0.03) { cx += P[i * 3]; cz += P[i * 3 + 2]; k++; }
            const c = sector(B.Waist, new T.Vector3(cx / k, minY + 0.02, cz / k), CLOTH.shirtMax);
            for (let i = 0; i < n; i++) {
                const y = P[i * 3 + 1] - minY; if (y >= CLOTH.shirtBand) continue;
                jobs.push({ mesh: shirt, i, level: Math.round(L * Math.pow(1 - y / CLOTH.shirtBand, 1.5)), sec: c });
            }
        }
        if (shorts) {
            const P = band(shorts), n = P.length / 3;
            for (const [sx, name] of [[1, 'LThigh'], [-1, 'RThigh']]) {
                let minY = Infinity, cx = 0, cz = 0, k = 0;
                for (let i = 0; i < n; i++) if (P[i * 3] * sx > 0.02) minY = Math.min(minY, P[i * 3 + 1]);
                for (let i = 0; i < n; i++) if (P[i * 3] * sx > 0.02 && P[i * 3 + 1] < minY + 0.03) { cx += P[i * 3]; cz += P[i * 3 + 2]; k++; }
                if (!k) continue;
                const c = sector(B[name], new T.Vector3(cx / k, minY + 0.01, cz / k), CLOTH.shortsMax);
                for (let i = 0; i < n; i++) {
                    if (!(P[i * 3] * sx > 0.02)) continue;
                    const y = P[i * 3 + 1] - minY; if (y >= CLOTH.shortsBand) continue;
                    jobs.push({ mesh: shorts, i, level: Math.round(L * Math.pow(1 - y / CLOTH.shortsBand, 1.5)), sec: c });
                }
            }
        }
        actor.updateMatrixWorld(true);
        // Every influence of a moving vertex is swapped for a "twin" of the same bone (a child of it, at the sector's
        // rest point, bound so that it skins exactly like that bone); each twin carries a level (share of the sector's
        // offset). Weights and slot counts do not change: with the cloth at rest the garment is bit-for-bit the same.
        const bones = sk0.bones.slice(), inv = sk0.boneInverses.map(m => m.clone()), M = new T.Matrix4();
        function twin(sec, bi, level) {
            const key = bi * 64 + level; let cb = sec.bones.get(key);
            if (cb) return cb;
            const parent = sk0.bones[bi], b = new T.Bone(); b.name = 'FR_Cloth_' + bones.length; parent.add(b);
            b.position.copy(parent.worldToLocal(sec.anchorBone.localToWorld(sec.anchorLocal.clone()))); b.updateMatrixWorld(true);
            inv.push(M.copy(b.matrixWorld).invert().multiply(parent.matrixWorld).multiply(sk0.boneInverses[bi]).clone());
            cb = { bone: b, index: bones.length, restLocal: b.position.clone(), share: level / L }; bones.push(b); sec.bones.set(key, cb);
            return cb;
        }
        const plan = new Map();                                          // mesh -> [[vertex, slot, twin index]]
        for (const jb of jobs) {
            if (!(jb.level > 0)) continue;
            const IA = jb.mesh.geometry.attributes.skinIndex.array, WA = jb.mesh.geometry.attributes.skinWeight.array, o = jb.i * 4;
            let l = plan.get(jb.mesh); if (!l) plan.set(jb.mesh, l = []);
            for (let q = 0; q < 4; q++) if (WA[o + q] > 0) l.push([o + q, twin(jb.sec, IA[o + q], jb.level).index]);
        }
        const sk = new T.Skeleton(bones, inv);
        for (const [mesh, l] of plan) {
            const old = mesh.geometry.attributes.skinIndex;
            const IA = bones.length > 256 && old.array instanceof Uint8Array ? Uint16Array.from(old.array) : old.array;
            for (const [at, idx] of l) IA[at] = idx;
            if (IA !== old.array) mesh.geometry.setAttribute('skinIndex', new T.BufferAttribute(IA, 4)); else old.needsUpdate = true;
            mesh.bind(sk, mesh.bindMatrix);
        }
        rest.forEach(([x], i) => { x.quaternion.copy(saved[i][0]); x.position.copy(saved[i][1]); }); actor.updateMatrixWorld(true);
        return { sectors, skeleton: sk, bones: bones.length - sk0.bones.length, vertices: jobs.filter(j => j.level > 0).length };
    }
    const _a = new T.Vector3(), _o = new T.Vector3(), _r = new T.Vector3(), _hip = new T.Vector3();
    const _m3 = new T.Matrix3(), _d = new T.Vector3(), _byParent = new Map();
    function placeClothBones(sec, off) {                                // every twin moves by its share of the sector's world offset
        _byParent.clear();
        for (const cb of sec.bones.values()) {
            const b = cb.bone; b.position.copy(cb.restLocal);
            if (off) {
                let d = _byParent.get(b.parent);                         // the offset in the parent's frame, once per parent
                if (!d) { d = _d.copy(off).applyMatrix3(_m3.setFromMatrix4(b.parent.matrixWorld).invert()).clone(); _byParent.set(b.parent, d); }
                b.position.addScaledVector(d, cb.share);
            }
            b.updateMatrixWorld();
        }
    }
    function clothStep(dt) {
        if (!cloth || !clothOn) return;
        dt = clamp(dt, 0, 1 / 20);
        const w = 2 * Math.PI * CLOTH.freq, kk = w * w, cd = 2 * CLOTH.damping * w;
        B.Hip.getWorldPosition(_hip);
        for (const c of cloth.sectors) {
            c.anchorBone.localToWorld(_a.copy(c.anchorLocal));
            if (!c.init || c.p.distanceToSquared(_a) > 0.25 || !(dt > 0)) { c.p.copy(_a); c.v.set(0, 0, 0); c.a0.copy(_a); c.init = true; }
            else {
                const vax = (_a.x - c.a0.x) / dt, vay = (_a.y - c.a0.y) / dt, vaz = (_a.z - c.a0.z) / dt;   // the anchor's velocity
                const n = Math.max(1, Math.ceil(dt * 240)), h = dt / n;
                for (let i = 0; i < n; i++) {
                    const ax = (_a.x - c.p.x) * kk - (c.v.x - vax) * cd - c.v.x * CLOTH.drag;
                    const ay = (_a.y - c.p.y) * kk - (c.v.y - vay) * cd - c.v.y * CLOTH.drag - CLOTH.gravity;
                    const az = (_a.z - c.p.z) * kk - (c.v.z - vaz) * cd - c.v.z * CLOTH.drag;
                    c.v.x += ax * h; c.v.y += ay * h; c.v.z += az * h; c.p.addScaledVector(c.v, h);
                }
                c.a0.copy(_a);
            }
            // limits: not too far, and (almost) never into the body
            _o.copy(c.p).sub(_a); const len = _o.length(); if (len > c.max) _o.multiplyScalar(c.max / len);
            _r.set(_a.x - _hip.x, 0, _a.z - _hip.z); const rl = _r.length();
            if (rl > 1e-4) { _r.divideScalar(rl); const d = _o.dot(_r); if (d < -CLOTH.inward) _o.addScaledVector(_r, -CLOTH.inward - d); }
            c.p.copy(_a).add(_o); c.off.copy(_o);
            placeClothBones(c, _o);
        }
    }
    /** Low / High: cloth off (default) or on; the first "on" builds it (once) */
    function setCloth(on) {
        on = !!on;
        if (on && !cloth) { try { cloth = buildCloth(); } catch (e) { cloth = null; } }
        clothOn = on && !!cloth;
        if (cloth && !clothOn) for (const c of cloth.sectors) { placeClothBones(c, null); c.init = false; c.off.set(0, 0, 0); }
        return clothOn;
    }

    /* ---------- public ---------- */
    /**
     * Start a shot from the current pose. Kinds: 'formF' | 'clip' | 'fadeaway' | 'layup' | 'dunk' (Phase 20B: plan.drive,
     * see "Drive plan" at the top of this file; the rig moves the actor itself, like the fadeaway).
     * @param {object} plan immersive/shotTiming.js planShot
     * @param {{ x:number, z:number, heading:number, speed:number, toBasket:number, clipName?: string, releaseTime?: number,
     *           category: string, distance: number, brake?: number }} c
     */
    function beginShot(plan, c) {
        frame0(); restoreRaw();
        const p0 = new T.Vector3().copy(ballLocal);
        const drive = plan.anim === 'layup' || plan.anim === 'dunk';
        const ds = drive ? setupDrive(plan, c) : null;                 // validates the plan before anything changes
        startFade(plan.anim === 'clip' ? 0.25 : drive ? 0.22 : 0.35);
        const k = clamp((c.speed - 1.5) / 2.8, 0, 1);
        shot = { plan, anim: plan.anim, t: 0, p0, vy, k, released: false, drift: { x: 0, z: 0 } };
        if (drive) Object.assign(shot, ds);
        else if (plan.anim === 'formF') {
            const cat = c.category === 'free_throw' ? 'free_throw' : c.category === 'two' ? 'two' : c.distance >= FORM_F.deepFrom ? 'deep' : 'three';
            shot.J = FORM_F.jump[cat] + FORM_F.moveJump * k; shot.jd = FORM_F.airTime[cat] + FORM_F.moveAir * k;
            shot.crouch = cat === 'free_throw' ? 0.75 : cat === 'deep' ? 1.15 : 1;
        } else if (plan.anim === 'faceaway') {
            const fa = plan.face;
            if (!fa || !fa.turn || !fa.timeline) throw new Error('player-rig: face plan');
            const lvl = clamp(Number(fa.level) || 0, 0, 2), z1 = clamp(1 - lvl, 0, 1), z3 = clamp(lvl - 1, 0, 1), z2 = 1 - z1 - z3;
            const mix = a3 => a3[0] * z1 + a3[1] * z2 + a3[2] * z3;
            const i = Math.min(1, Math.floor(lvl)), predicted = FACE.drift[i] + (FACE.drift[i + 1] - FACE.drift[i]) * (lvl - i);
            const hR = c.heading + fa.turn.sign * fa.turn.amount, ls = fa.lean === 'L' ? -1 : 1;
            Object.assign(shot, {
                timeline: fa.timeline, level: lvl, sign: fa.turn.sign < 0 ? -1 : 1, amount: fa.turn.amount, leanSign: ls,
                h0: c.heading, toBasket: c.toBasket, pivotSide: fa.turn.sign < 0 ? 'R' : 'L', pivotWorld: null,
                rootTake: new T.Vector3(c.x, 0, c.z), fwdDir: { x: Math.sin(hR), z: Math.cos(hR) },
                latDir: { x: -ls * Math.cos(hR), z: ls * Math.sin(hR) },          // right = (-cos h, sin h), left = -right
                lat: Math.max(0, Math.min(predicted * FACE_POSE.latShare, (Number.isFinite(fa.room) ? fa.room : Infinity) - FACE_POSE.roomMargin)),
                fwd: mix(FACE_POSE.forward)
            });
            shot.pivotLocal = { x: (shot.pivotSide === 'L' ? 1 : -1) * 0.17, z: 0.05 };
        } else if (plan.anim === 'fadeaway') {
            const f = plan.fade;
            shot.turn = plan.turn; shot.h0 = c.heading; shot.toBasket = c.toBasket;
            shot.pivotSide = plan.turn.sign < 0 ? 'R' : 'L';
            const ps = shot.pivotSide === 'L' ? 1 : -1;
            shot.pivotLocal = { x: ps * 0.17, z: 0.05 };
            shot.pivotWorld = null; shot.rootTake = new T.Vector3(c.x, 0, c.z);
            shot.awayDir = { x: Math.sin(c.toBasket), z: Math.cos(c.toBasket) };       // facing the basket at release
            shot.brakeDrop = clamp(c.brake || 0, 0, 1) * 0.12;
            shot.f = f;
        } else {
            const cl = clips[c.clipName];
            if (!cl) throw new Error('player-rig: no clip ' + c.clipName);
            mixer.stopAllAction(); mixer.uncacheClip(cl);                // fresh bindings: their originals are the rest pose
            reset();
            const ac = mixer.clipAction(cl); ac.setLoop(T.LoopOnce, 1); ac.clampWhenFinished = true; ac.reset().play(); ac.paused = true; ac.time = 0;
            mixer.update(0); actor.updateMatrixWorld(true);
            shot.clip = cl; shot.action = ac; shot.releaseTime = Number(c.releaseTime) || plan.tIdeal;
            shot.y0 = Math.min(wp(B.LFoot).y, wp(B.RFoot).y) - 0.09 - actor.position.y;
            shot.h0 = actor.worldToLocal(wp(B.Hip)).clone(); shot.pd = [0, 0]; shot.out = null;
        }
        label = plan.anim === 'fadeaway' && plan.fade.brake > 0 ? 'BRAKING' : 'GATHER';
    }
    /**
     * Phase 20B, for 20C's checks BEFORE the press is accepted / the takeoff: what this plan's motion would do from the
     * current pose, without changing anything (the pose, the shot in progress and the blend are restored).
     * @returns {{ contact: object, takeoffAt: {x,z}, contactAt: {x,z}, landAt: {x,z}, groundDistance: number, airSpeed: number }}
     */
    function measureDrive(plan, c) {
        const saved = { shot, fade, raw, label, pos: actor.position.clone(), rot: actor.rotation.y, bones: snap(), ball: ballLocal.clone() };
        try {
            frame0(); restoreRaw(); fade = null;
            const ds = setupDrive(plan, c);
            shot = Object.assign({ plan, anim: plan.anim, t: 0, p0: ballLocal.clone(), vy, k: 0, released: false, drift: { x: 0, z: 0 } }, ds);
            const contact = contactReport(shot), p = shot.path;
            return { contact, takeoffAt: { ...p.takeoffAt }, contactAt: { ...p.contactAt }, landAt: { x: p.landAt.x, z: p.landAt.z },
                     groundDistance: p.groundDistance, airSpeed: p.vAir, heading: p.heading };
        } finally {
            shot = saved.shot; fade = saved.fade; raw = saved.raw; label = saved.label;
            rest.forEach(([x], i) => { x.quaternion.copy(saved.bones[i][0]); x.position.copy(saved.bones[i][1]); });
            actor.position.copy(saved.pos); actor.rotation.y = saved.rot; ballLocal.copy(saved.ball); actor.updateMatrixWorld(true);
        }
    }

    /**
     * One shot frame at animation time a (s). The court moves the actor for Form F (momentum drift, facing); the
     * fadeaway and the clips move it themselves (pivot, travel, root motion): read back position / heading after.
     */
    function shotFrame(a, dt, st) {
        frame0(); restoreRaw();
        time += dt;
        if (st) { actor.position.set(st.x, 0, st.z); actor.rotation.y = st.heading; actor.updateMatrixWorld(true); }
        const pivoting = shot.anim === 'fadeaway' || shot.anim === 'faceaway';
        if (pivoting && !shot.pivotWorld && a >= (shot.anim === 'faceaway' ? shot.timeline.turnStart : shot.plan.fade.turnStart) - 1e-6) {
            // plant the pivot foot where the hips' frame has it at the start of the turn
            const pl = shot.pivotLocal, hd = actor.rotation.y, cs = Math.cos(hd), sn = Math.sin(hd);
            shot.pivotWorld = { x: actor.position.x + pl.x * cs + pl.z * sn, z: actor.position.z - pl.x * sn + pl.z * cs };
            shot.h0 = hd;
        }
        if (shot.anim === 'fadeaway') { if (!shot.pivotWorld) { shot.rootTake.set(actor.position.x, 0, actor.position.z); } fadeShot(Math.max(a, 0)); }
        else if (shot.anim === 'faceaway') { if (!shot.pivotWorld) { shot.rootTake.set(actor.position.x, 0, actor.position.z); } faceShot(Math.max(a, 0)); }
        else if (shot.drive) {
            if (!shot.contact && a >= shot.drive.contact - 1e-9) shot.contact = contactReport(shot);
            driveShot(Math.max(a, 0));
        }
        else if (shot.anim === 'clip') clipShot(a);
        else formShot(a);
        blend(dt);
        clothStep(dt);
        shot.t = a;
        ballSpin += dt * 2;
        return hasBall();
    }
    /** back to locomotion (with a blend from the last shot pose) */
    function endShot() {
        frame0(); restoreRaw();
        startFade(0.5);
        if (shot && shot.action) { shot.action.stop(); }
        shot = null; bp = 0; from = side; cross = nx = false;
    }
    /** a locomotion frame: the actor at (x, z, heading), the dribble (hasBall) or empty hands */
    let lastHas = null;
    function locomotion(dt, st) {
        frame0(); restoreRaw();
        time += dt;
        const hb = st.hasBall !== false;
        if (lastHas !== null && hb !== lastHas && !fade) startFade(0.28);       // the ball arrives / leaves: no snap
        lastHas = hb;
        actor.position.set(st.x, 0, st.z); actor.rotation.y = st.heading; actor.updateMatrixWorld(true);
        pose(dt, st);
        blend(dt);
        clothStep(dt);
    }
    function hasBall() { return !!shot ? !shot.released : hasBallNow; }
    /** the ball (world) as the hands / dribble have it now */
    function ballWorld(out = ballOut) { return actor.localToWorld(out.copy(ballLocal)); }
    function markReleased() { if (shot) shot.released = true; }
    function boneWorld(name, out = new T.Vector3()) {
        const map = { hips: 'Hip', head: 'Head', hand_R: 'RHand', hand_L: 'LHand', foot_R: 'RFoot', foot_L: 'LFoot', toe_R: 'RToeBase', toe_L: 'LToeBase' };
        const b = B[map[name] || name];
        return b ? b.getWorldPosition(out) : null;
    }
    function dispose() {
        mixer.stopAllAction(); mixer.uncacheRoot(model);
        const geos = new Set(), mats = new Set(), texs = new Set(), skels = new Set();
        for (const m of meshes) {
            geos.add(m.geometry); if (m.skeleton) skels.add(m.skeleton);
            for (const mt of Array.isArray(m.material) ? m.material : [m.material]) {
                if (!mt) continue; mats.add(mt);
                for (const k in mt) { const v = mt[k]; if (v && v.isTexture) texs.add(v); }
            }
        }
        geos.forEach(g => g.dispose()); texs.forEach(t => t.dispose()); mats.forEach(m => m.dispose()); skels.forEach(s => s.dispose());
        if (actor.parent) actor.parent.remove(actor);
    }

    return {
        group: actor, meshes, clips, meta, nativeHeight, scale: holder.scale.x,
        setShadows, locomotion, beginShot, shotFrame, endShot, ballWorld, markReleased, boneWorld, dispose, measureDrive, body, setCloth,
        /** Phase 20B-2 (OWNERSHIP §5.10): the rig plays plan.anim 'faceaway' itself (no stand-in needed) */
        supportsFaceaway: true,
        /** Phase 20B-2 (OWNERSHIP §5.8): null, or { point, force (N), hands, phase } while a dunking hand holds the rim */
        get rimLoad() { return shot && shot.loadOn ? shot.load : null; },
        get cloth() { return clothOn; },
        get clothInfo() { return cloth ? { on: clothOn, sectors: cloth.sectors.length, bones: cloth.bones, vertices: cloth.vertices,
                                           maxOffset: Math.max(0, ...cloth.sectors.map(c => c.off.length())) } : null; },
        get hasBall() { return hasBall(); },
        get inShot() { return !!shot; },
        get blending() { return fade !== null; },
        get state() { return label; },
        get ballSpin() { return ballSpin; },
        get dribble() { return { phase: bp, side: side < 0 ? 'R' : 'L', cross, gait: phase }; },
        get shotInfo() { return shot ? { anim: shot.anim, t: shot.t, released: shot.released, drift: { ...shot.drift }, pivot: shot.pivotWorld ? { ...shot.pivotWorld } : null,
                                         pivotSide: shot.pivotSide || null, clip: shot.clip ? shot.clip.name : null,
                                         face: shot.anim === 'faceaway' ? { level: shot.level, lean: shot.leanSign > 0 ? 'R' : 'L', lateral: shot.lat, forward: shot.fwd } : null,
                                         drive: shot.drive ? { hand: shot.hand, contact: shot.contact, shortBy: shot.shortBy, takeoffAt: { ...shot.path.takeoffAt },
                                                               contactAt: { ...shot.path.contactAt } } : null } : null; }
    };
}
