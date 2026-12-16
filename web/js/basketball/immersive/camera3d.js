/**
 * Phase 19.5 / 20B / 21 · Camera module (pure: no DOM, no Three.js, no clock, no storage).
 * stepCamera(previous, player, input, dt) -> new state. Pass null for the first pose.
 *
 * Phase 21 / 21.1: three presets (DeMinh named them; no "2K", no "low" / "high") and no free camera.
 *   - 'spin' (default, "SPIN"): behind the player on the line away from the rim, eye 4.5 m up, 5.5 m back,
 *     0.35 m to the side, 64 deg FOV, always aiming at the rim centre (DeMinh's numbers). Pulls back on
 *     narrow / portrait screens. Layup / dunk framing swings to a side-on three-quarter view, then eases back.
 *   - 'pin' ("PIN"): fixed on the centre line (z = 0), slides only along x, always aiming at the rim; pulls back
 *     when the player is near a sideline so the 0-degree corners stay in frame.
 *   - 'broadcast': a TV camera fixed in the z < 0 stands (x = COURT.halfCourtX, y 5.6 m, z -13.4 m, 48 deg) that
 *     only pans / tilts to follow the player and zooms in place on layups / dunks.
 *   - Old saved names '2k-low' / '2k-fixed' map to 'spin' / 'pin' (normalizeCameraPreset).
 *   - Dunk impact shake (shot.contact) works in every preset; reducedMotion disables framing, blends and shake.
 *
 * player = { x, z, head?, heading?, shot? } in metres.
 *   head is { x, y, z } or null (clear avoidance; also the height the shot framing keeps in view).
 *   heading (rad, facing (sin h, cos h)) is only used when the player stands on the rim's axis.
 *   shot (optional) = { anim, t, end, target?, contact? }: anim 'layup' | 'dunk' is framed.
 * dt is seconds, used only by 'frame'. Events have dt = 0 and never advance a frame.
 * input is one of:
 *   { type: 'frame', reducedMotion?, aspect?, preset? }
 *   { type: 'reset', preset?, blend?, aspect? }
 *   { type: 'preset', preset, blend?, reducedMotion?, aspect? }
 *   { type: 'place', aspect? }
 *   { type: 'resize', aspect }
 *   { type: 'halt' | 'fullscreen', on? }
 *
 * State = { eye, target, fovDeg, yaw, pitch, preset, mode, moving, lastFollow, avoid,
 *           blend, look, shotSide, aspect, shake }.
 * mode is 'follow' or 'shot'.
 */
import { COURT, RIM } from '../core/courtSpec.js';
import { headingToRim } from './playerMotion.js';

export const CAMERA_PRESETS = Object.freeze(['spin', 'pin', 'broadcast']);
export const DEFAULT_CAMERA_PRESET = 'spin';

/** names saved before the 21.1 rename (DeMinh: no "2K", no "low" / "high"; SPIN and PIN) */
export const LEGACY_CAMERA_PRESETS = Object.freeze({ '2k-low': 'spin', '2k-fixed': 'pin' });
export function normalizeCameraPreset(preset) {
    if (LEGACY_CAMERA_PRESETS[preset]) return LEGACY_CAMERA_PRESETS[preset];
    return CAMERA_PRESETS.includes(preset) ? preset : DEFAULT_CAMERA_PRESET;
}

/** Phase 21: 'spin' follow camera + arena/head clamps (moved from removed freeView.js) */
export const CAMERA3D = Object.freeze({
    back: 5.5,          // m behind the player on the line away from the rim (wide enough for both 0-deg corner 3s)
    height: 4.5,       // m eye height, elevated above the player's head
    side: 0.35,         // m slight offset to the shooter's right so the rim clears the head
    fov: 64,            // deg wide vertical FOV so both 0-deg corners fit at 16:10
    narrow: 1.0,        // portrait pullback below this aspect (width / height)
    farMax: 1.45,       // maximum pullback multiplier on narrow portrait phones (e.g. 412x860)
    // Clamps moved from FREE_VIEW (D21)
    minY: 0.35,         // m eye above the floor
    maxY: 14,           // m eye ceiling
    margin: 6,          // m outside the court lines the eye may go
    headClear: 0.55     // m minimum clearance from the player's head
});

/** Phase 21: 'broadcast' fixed TV stands camera at mid-court (pans/tilts to follow the player, never translates) */
export const BROADCAST_CAMERA = Object.freeze({
    x: COURT.halfCourtX, // m fixed at mid-court stands (12.424 m)
    height: 5.6,         // m slightly lower TV stands height
    sideZ: -13.4,        // m pulled back slightly in the z < 0 stands (inside COURT.minZ - margin = -13.5) so right 0-deg corner fits
    fov: 48,             // deg TV vertical FOV on desktop (covers player, rim and right 0-deg corner)
    narrow: 1.1,         // portrait lens widening below this aspect
    portraitFov: 62,     // deg vertical FOV on narrow portrait phones so player + rim both fit
    playerLookY: 1.45,   // m fallback vertical aim height when ball is omitted
    ballMinY: 1.25,      // m floor clamp on ball aim so dribble bounces do not bob the camera vertically
    ease: 0.14,          // s smooth pan/tilt time constant tracking the ball in flight or dribble
    // Broadcast layup / dunk: zoom lens in place from the same fixed stands position
    shotFov: 36,
    shotPortraitFov: 48,
    shotEase: 0.22
});

/** Phase 20B / 21: layup / dunk framing and dunk impact shake */
export const SHOT_CAMERA = Object.freeze({
    anims: Object.freeze(['layup', 'dunk']),
    side: 3.4,          // m to the side of the drive line, from the midpoint between the player and the rim
    back: 3.3,          // m back along the drive (a three-quarter view: the player and the rim overlap less sideways)
    lift: 0.9,          // m above the look point
    topRoom: 0.24,      // m: look point raised so the rim and the board sit below the top HUD ...
    room: 1.16,         // ... and the camera moves back this much so the feet still fit
    shake: 0.035,       // m: dunk impact shake (rim contact; none under reduced motion) ...
    shakeTime: 0.28,    // s: ... dying out over this long
    shakeHz: 23,        // ... at about this rate
    narrow: 1.2,        // a screen narrower than this aspect (width / height) moves the camera back ...
    farMax: 1.7,        // ... up to this many times the distance (portrait phones)
    ease: 0.2,          // s: time constant the eye and the look follow the moving framing with
    fov: 50,
    blendOut: 0.6       // s: back to follow after the shot
});

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const sm = u => { u = clamp(u, 0, 1); return u * u * (3 - 2 * u); };
const lerp = (a, b, k) => a + (b - a) * k;
const lerp3 = (a, b, k) => ({ x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k, z: a.z + (b.z - a.z) * k });

function narrowFactor(aspect, narrow, farMax) {
    return aspect > 0 && aspect < narrow ? Math.min(farMax, narrow / aspect) : 1;
}

function twoKPose(loco, aspect, rim = RIM.centre) {
    // Within 0.9 m of the rim's axis (after a dunk) the line to the basket is undefined: use the heading
    const near = Number.isFinite(loco.heading) && Math.hypot(loco.x - rim.x, loco.z - rim.z) < 0.9;
    const d = near ? loco.heading : headingToRim(loco), fx = Math.sin(d), fz = Math.cos(d), C = CAMERA3D;
    // Behind the player on the line away from the basket, slightly to their right, always aiming at the rim centre
    const rx = -fz, rz = fx;
    const far = narrowFactor(aspect, C.narrow, C.farMax);
    const back = C.back * far;
    return {
        eye: { x: loco.x - fx * back + rx * C.side, y: C.height, z: loco.z - fz * back + rz * C.side },
        target: { x: rim.x, y: rim.y, z: rim.z },
        fov: C.fov
    };
}

function pinPose(loco, aspect, rim = RIM.centre) {
    const C = CAMERA3D;
    const far = narrowFactor(aspect, C.narrow, C.farMax);
    const fov = 68;
    const effAspect = aspect > 0 ? aspect : 1.6;
    const halfH = Math.tan((fov * Math.PI) / 360) * effAspect;
    // Pull back along x enough that the player stays comfortably inside the horizontal frame even on the sideline (|z| = 7.15)
    const sideBack = (Math.abs(loco.z) + 1.1) / Math.max(0.25, halfH * 0.78);
    const back = Math.max(C.back * far, sideBack);
    const eyeX = Math.max(8.5 * far, loco.x + back);
    const eyeY = C.height + 0.35 + Math.max(0, (eyeX - loco.x - C.back) * 0.22);
    // Fixed on the centre line (z = 0), slides only along x with the player, always aiming at the rim centre
    return {
        eye: { x: eyeX, y: eyeY, z: 0 },
        target: { x: rim.x, y: rim.y, z: rim.z },
        fov
    };
}

function broadcastPose(loco, aspect) {
    const B = BROADCAST_CAMERA;
    const narrowT = aspect > 0 && aspect < B.narrow ? clamp((B.narrow - aspect) / (B.narrow - 0.45), 0, 1) : 0;
    const fov = lerp(B.fov, B.portraitFov, narrowT);
    const b = loco.ball;
    const target = b
        ? { x: b.x, y: Math.max(B.ballMinY, b.y), z: b.z }
        : { x: loco.x, y: loco.head ? Math.max(B.playerLookY, loco.head.y * 0.9) : B.playerLookY, z: loco.z };
    return {
        eye: { x: B.x, y: B.height, z: B.sideZ },
        target,
        fov
    };
}

function followPose(preset, loco, aspect) {
    if (preset === 'broadcast') return broadcastPose(loco, aspect);
    if (preset === 'pin') return pinPose(loco, aspect);
    return twoKPose(loco, aspect);
}

/** SPIN layup / dunk framing: side-on three-quarter view keeping player and rim in view */
function shotPoseFollow(player, side, aspect) {
    const sh = player.shot, R = sh.target || RIM.centre, hy = player.head ? player.head.y : 1.6;
    let dx = R.x - player.x, dz = R.z - player.z, n = Math.hypot(dx, dz);
    if (n < 0.3) { const h = Number(player.heading) || 0; dx = Math.sin(h); dz = Math.cos(h); n = 1; }
    const ux = dx / n, uz = dz / n, nx = -uz, nz = ux, S = SHOT_CAMERA;
    const m = { x: (player.x + R.x) / 2, y: (Math.max(R.y, hy) + 0.35) / 2 + S.topRoom, z: (player.z + R.z) / 2 };
    const far = narrowFactor(aspect, S.narrow, S.farMax) * S.room;
    return {
        eye: { x: m.x + (nx * side * S.side - ux * S.back) * far, y: m.y + S.lift * far, z: m.z + (nz * side * S.side - uz * S.back) * far },
        look: { x: m.x, y: m.y, z: m.z },
        fov: S.fov,
        nx, nz, m
    };
}

/** Broadcast layup / dunk framing: stay fixed at the mid-court stands, zoom lens in on the drive */
function shotPoseBroadcast(player, aspect) {
    const sh = player.shot, R = sh.target || RIM.centre, hy = player.head ? player.head.y : 1.6, B = BROADCAST_CAMERA;
    const narrowT = aspect > 0 && aspect < B.narrow ? clamp((B.narrow - aspect) / (B.narrow - 0.45), 0, 1) : 0;
    const m = { x: (player.x + R.x) / 2, y: (Math.max(R.y, hy) + 0.35) / 2 + SHOT_CAMERA.topRoom, z: (player.z + R.z) / 2 };
    const fov = lerp(B.shotFov, B.shotPortraitFov, narrowT);
    return {
        eye: { x: B.x, y: B.height, z: B.sideZ },
        look: m,
        fov
    };
}

function framed(player) {
    const sh = player && player.shot;
    return !!sh && SHOT_CAMERA.anims.includes(sh.anim) && !(Number(sh.t) >= Number(sh.end));
}

export function stepCamera(previous, player, input = { type: 'frame' }, dt = 0) {
    const eye = previous ? { ...previous.eye } : {};
    if (previous && previous.shake) { eye.x -= previous.shake.x; eye.y -= previous.shake.y; eye.z -= previous.shake.z; }
    let {
        yaw = 0, pitch = 0,
        preset = DEFAULT_CAMERA_PRESET,
        mode = 'follow',
        avoid = null,
        lastFollow = null,
        fovDeg = CAMERA3D.fov,
        blend = null,
        look = null,
        shotSide = 0,
        aspect = 0
    } = previous || {};
    if (blend) blend = { from: blend.from, t: blend.t, dur: blend.dur };

    if (input && Number(input.aspect) > 0) aspect = Number(input.aspect);
    const nextPreset = input && input.preset !== undefined ? normalizeCameraPreset(input.preset) : normalizeCameraPreset(preset);

    const forward = () => ({ x: Math.cos(pitch) * Math.cos(yaw), y: Math.sin(pitch), z: Math.cos(pitch) * Math.sin(yaw) });
    const right = () => ({ x: -Math.sin(yaw), y: 0, z: Math.cos(yaw) });

    function keep() {
        const b = COURT.bounds, m = CAMERA3D.margin;
        eye.x = clamp(eye.x, b.minX - m, b.maxX + m);
        eye.z = clamp(eye.z, b.minZ - m, b.maxZ + m);
        eye.y = clamp(eye.y, CAMERA3D.minY, CAMERA3D.maxY);
        if (avoid) {
            const ax = eye.x - avoid.x, ay = eye.y - avoid.y, az = eye.z - avoid.z, d = Math.hypot(ax, ay, az);
            if (d < CAMERA3D.headClear) {
                const k = d > 1e-6 ? CAMERA3D.headClear / d : 0;
                if (k) { eye.x = avoid.x + ax * k; eye.y = avoid.y + ay * k; eye.z = avoid.z + az * k; }
                else eye.y = avoid.y + CAMERA3D.headClear;
                eye.y = clamp(eye.y, CAMERA3D.minY, CAMERA3D.maxY);
            }
        }
    }

    function setPose(p) {
        eye.x = p.eye.x; eye.y = p.eye.y; eye.z = p.eye.z;
        const dx = p.target.x - eye.x, dy = p.target.y - eye.y, dz = p.target.z - eye.z;
        yaw = Math.atan2(dz, dx); pitch = Math.atan2(dy, Math.hypot(dx, dz));
        if (Number.isFinite(p.fov)) fovDeg = p.fov;
        keep();
    }

    function aimAt(p) {
        const dx = p.x - eye.x, dy = p.y - eye.y, dz = p.z - eye.z;
        yaw = Math.atan2(dz, dx); pitch = Math.atan2(dy, Math.hypot(dx, dz));
    }

    function lookPoint() {
        const f = forward(), d = look ? Math.hypot(look.x - eye.x, look.y - eye.y, look.z - eye.z) : 10;
        return { x: eye.x + f.x * d, y: eye.y + f.y * d, z: eye.z + f.z * d };
    }

    function blendHome(dur) {
        const from = { eye: { ...eye }, look: lookPoint(), fov: fovDeg };
        mode = 'follow'; look = null; shotSide = 0; lastFollow = { x: player.x, z: player.z };
        if (dur > 0) blend = { from, t: 0, dur };
        else { blend = null; setPose(followPose(preset, player, aspect)); }
    }

    function stepBlend(dtt) {
        blend.t = Math.min(blend.dur, blend.t + dtt);
        const k = sm(blend.t / blend.dur), F = followPose(preset, player, aspect);
        const e = lerp3(blend.from.eye, F.eye, k), tg = lerp3(blend.from.look, F.target, k);
        eye.x = e.x; eye.y = e.y; eye.z = e.z; aimAt(tg); keep();
        fovDeg = lerp(blend.from.fov, F.fov, k);
        if (blend.t >= blend.dur) { blend = null; setPose(F); }
    }

    function stepBroadcastFollow(dtt, rm) {
        const B = BROADCAST_CAMERA;
        const P = broadcastPose(player, aspect);
        // Eye stays fixed in the mid-court stands; only pan/tilt (and portrait fov) track the player
        eye.x = P.eye.x; eye.y = P.eye.y; eye.z = P.eye.z;
        if (rm || !(dtt > 0)) {
            look = { ...P.target };
            aimAt(look);
            fovDeg = P.fov;
            keep();
        } else {
            const w = 1 - Math.exp(-Math.min(dtt, 0.1) / B.ease);
            const curLook = look || P.target;
            look = lerp3(curLook, P.target, w);
            keep();
            aimAt(look);
            fovDeg = lerp(fovDeg, P.fov, w);
        }
    }

    function stepShot(dtt) {
        if (preset === 'broadcast') {
            const P = shotPoseBroadcast(player, aspect);
            if (!look) look = lookPoint();
            const w = dtt > 0 ? 1 - Math.exp(-Math.min(dtt, 0.1) / BROADCAST_CAMERA.shotEase) : 0;
            // Fixed stands position: only pan/tilt & zoom lens
            eye.x = P.eye.x; eye.y = P.eye.y; eye.z = P.eye.z;
            look = lerp3(look, P.look, w);
            keep(); aimAt(look);
            fovDeg = lerp(fovDeg, P.fov, w);
            return;
        }
        if (!shotSide) {
            const p0 = shotPoseFollow(player, 1, aspect);
            shotSide = (eye.x - p0.m.x) * p0.nx + (eye.z - p0.m.z) * p0.nz < 0 ? -1 : 1;
            const f = forward(), d0 = Math.hypot(p0.look.x - eye.x, p0.look.y - eye.y, p0.look.z - eye.z);
            look = { x: eye.x + f.x * d0, y: eye.y + f.y * d0, z: eye.z + f.z * d0 };
        }
        const P = shotPoseFollow(player, shotSide, aspect), w = dtt > 0 ? 1 - Math.exp(-Math.min(dtt, 0.1) / SHOT_CAMERA.ease) : 0;
        // Swing round the look point (azimuth, distance and height eased apart), so the eye never cuts through the player
        const ax = eye.x - look.x, az = eye.z - look.z, bx = P.eye.x - P.look.x, bz = P.eye.z - P.look.z;
        const ta = Math.atan2(az, ax), tb = Math.atan2(bz, bx), dt0 = Math.atan2(Math.sin(tb - ta), Math.cos(tb - ta));
        const th = ta + dt0 * w, r = Math.hypot(ax, az) + (Math.hypot(bx, bz) - Math.hypot(ax, az)) * w;
        const hh = (eye.y - look.y) + ((P.eye.y - P.look.y) - (eye.y - look.y)) * w;
        look = lerp3(look, P.look, w);
        eye.x = look.x + r * Math.cos(th); eye.y = look.y + hh; eye.z = look.z + r * Math.sin(th); keep(); aimAt(look);
        fovDeg += (P.fov - fovDeg) * w;
    }

    const type = input ? input.type : 'frame';
    const presetChanged = previous && nextPreset !== preset;
    preset = nextPreset;

    const reset = !previous || type === 'reset';
    if (reset) {
        if (previous && type === 'reset' && input.blend > 0 && input.reducedMotion !== true) blendHome(input.blend);
        else {
            setPose(followPose(preset, player, aspect));
            mode = 'follow'; blend = null; look = null; shotSide = 0;
            lastFollow = { x: player.x, z: player.z };
        }
    } else if (type === 'preset' || presetChanged) {
        const rm = input && input.reducedMotion === true;
        const dur = !rm && input && Number(input.blend) > 0 ? Number(input.blend) : 0;
        blendHome(dur);
    } else if (type === 'resize') {
        if (mode === 'follow' && !blend) {
            setPose(followPose(preset, player, aspect));
        }
    } else if (type === 'place' || type === 'frame') {
        const prevAspect = previous ? previous.aspect : aspect;
        const dx = player.x - lastFollow.x, dz = player.z - lastFollow.z;
        lastFollow = { x: player.x, z: player.z };
        if (mode === 'follow' && !blend) {
            if (preset === 'spin' || preset === 'pin') {
                if (aspect !== prevAspect || dx || dz || type === 'place') {
                    setPose(followPose(preset, player, aspect));
                }
            } else if (type === 'place') {
                setPose(broadcastPose(player, aspect));
                look = null;
            }
        }
        if (type === 'frame') {
            const rm = input.reducedMotion === true;
            if (mode === 'follow' && !rm && framed(player)) { mode = 'shot'; blend = null; look = null; }
            else if (mode === 'shot' && (rm || !framed(player))) blendHome(rm ? 0 : SHOT_CAMERA.blendOut);
            if (blend && rm) { blend.t = blend.dur; stepBlend(0); }
            if (mode === 'shot') stepShot(dt);
            else if (blend) stepBlend(Math.max(0, dt));
            else if (preset === 'broadcast') stepBroadcastFollow(dt, rm);
            if (player.head !== undefined) {
                const h = player.head;
                avoid = h ? { x: h.x, y: h.y, z: h.z } : null;
                keep();
            }
        }
    }
    // 'halt' and 'fullscreen' are explicit no-ops on mode/pose (no free camera)

    const f = forward();
    const target = { x: eye.x + f.x * 10, y: eye.y + f.y * 10, z: eye.z + f.z * 10 };

    // Dunk impact shake from shot.contact (s): translation of eye and target only, undone on next step;
    // works in both presets, off under reduced motion or outside shot framing
    let shake = null;
    const sh = player && player.shot;
    if (type === 'frame' && mode === 'shot' && input.reducedMotion !== true && sh && sh.anim === 'dunk' && Number.isFinite(sh.contact)) {
        const k = Number(sh.t) - sh.contact, T = SHOT_CAMERA.shakeTime;
        if (k >= 0 && k < T) {
            const a = SHOT_CAMERA.shake * (1 - k / T) ** 2, w = 2 * Math.PI * SHOT_CAMERA.shakeHz * k, r = right();
            const sy = -a * Math.sin(w), ss = 0.5 * a * Math.sin(1.37 * w + 1);
            shake = { x: r.x * ss, y: sy, z: r.z * ss };
            eye.x += shake.x; eye.y += shake.y; eye.z += shake.z;
            target.x += shake.x; target.y += shake.y; target.z += shake.z;
        }
    }

    const moving = mode === 'shot' || blend !== null;
    return {
        eye, target, fovDeg, yaw, pitch, preset, mode, moving, lastFollow, avoid,
        blend: blend && { from: blend.from, t: blend.t, dur: blend.dur },
        look: look && { ...look }, shotSide, aspect, shake
    };
}
