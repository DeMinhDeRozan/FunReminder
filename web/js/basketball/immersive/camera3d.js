/**
 * Phase 19.5 · Camera interface (owner: Opus). Phase 20B adds the layup / dunk framing (below).
 * stepCamera(previous, player, input, dt) -> new state. Pass null for the first pose. Pure: no DOM, no clock.
 * player = { x, z, head?, heading?, shot? } in metres.
 *   head is { x, y, z } or null (clear avoidance; also the height the shot framing keeps in view).
 *   heading (rad, facing (sin h, cos h)) is only used when the player stands on the rim's axis.
 *   shot (Phase 20B, optional) = { anim, t, end, target?, contact? }: anim 'layup' | 'dunk' is framed (other kinds are not),
 *   t the shot's animation time, end its end (s), target the rim centre { x, y, z } (default: the court's rim),
 *   contact (20B-2, optional) the dunk's rim contact time (s): a short impact shake, none under reduced motion.
 *   Leave shot undefined (or null) and the result is exactly the Phase 19 camera.
 * dt is seconds, used only by 'frame'. Events have dt = 0 and never advance a frame.
 * input is one of
 *   { type: 'frame', fullscreen, keys, reducedMotion?, aspect? }  keys is a Set of up/down/left/right/q/e;
 *       reducedMotion: no shot framing, and any blend is a cut; aspect (canvas width / height): a narrow screen
 *       moves the shot framing back so the player and the rim still fit
 *   { type: 'reset', blend? }  R: behind the player, following; blend (s, default 0) eases there instead of a cut
 *   { type: 'halt' | 'place' }  stop inertia / carry on player placement
 *   { type: 'fullscreen', on }  stop on transition, reset free mode on exit
 *   { type: 'pose', eye, target }  explicit free camera, both points in metres
 *   { type: 'wheel', fullscreen, freeTouch, deltaX, deltaY, shiftKey }
 *   { type: 'drag', fullscreen, freeTouch, dx, dy, pinch?, height?, fov? }  captured pointer, CSS px.
 *   A drag is ignored unless fullscreen or freeTouch is true.
 *   pinch is the change in two-pointer distance in px, height the canvas height, fov in degrees.
 * fullscreen means desktop camera controls are enabled. The shell owns focus, capture and scrolling.
 * State = { eye, target, fovDeg, yaw, pitch, mode, moving, lastFollow, avoid, vel, zoomLeft, climbLeft,
 *           blend, look, shotSide, shake }. shake = null or the { x, y, z } offset added to eye and target this frame.
 * Angles are radians except fovDeg (carried from the previous state). mode is 'follow', 'free' or 'shot'.
 * vel = { f, s, v } in m/s. blend = null or { from: { eye, look, fov }, t, dur } (a follow camera easing back
 * behind the player). look = the point the shot framing looks at (null outside 'shot'). shotSide = -1 | 1 | 0.
 * Mode precedence: 'free' (the user chose it) is never overridden by the shot framing; 'shot' only takes over
 * from 'follow' (a layup / dunk, not under reduced motion) and hands back to 'follow' with a blend at shot.end.
 * Fullscreen arrows in 'shot' detach to 'free' as they do from 'follow'.
 * cameraKey(code, lowerCaseKey) -> 'up' | 'down' | 'left' | 'right' | 'q' | 'e' | 'reset' | null.
 */
import { COURT, RIM } from '../core/courtSpec.js';
import { headingToRim } from './playerMotion.js';
import { FREE_VIEW } from './freeView.js';

/** Phase 19: the follow camera, behind the player on the line away from the basket */
export const CAMERA3D = Object.freeze({ back: 3.6, height: 2.3, side: 0.55, look: 7, lookY: 1.45, fov: 56 });
/** Phase 20B: the layup / dunk framing, side-on to the drive, the player and the rim both in view */
export const SHOT_CAMERA = Object.freeze({
    anims: Object.freeze(['layup', 'dunk']),
    side: 3.4,          // m to the side of the drive line, from the midpoint between the player and the rim
    back: 3.3,          // m back along the drive (a three-quarter view: the player and the rim overlap less sideways)
    lift: 0.9,          // m above the look point
    topRoom: 0.24,      // m: 20B-2 (QA F2) the look point is raised so the rim and the board sit below the top HUD ...
    room: 1.16,         // ... and the camera moves back this much so the feet still fit
    shake: 0.035,       // m: dunk impact shake (rim contact; none under reduced motion) ...
    shakeTime: 0.28,    // s: ... dying out over this long
    shakeHz: 23,        // ... at about this rate
    narrow: 1.2,        // a screen narrower than this aspect (width / height) moves the camera back ...
    farMax: 1.7,        // ... up to this many times the distance (portrait phones)
    ease: 0.2,          // s: time constant the eye and the look follow the moving framing with
    fov: 50,
    blendOut: 0.6       // s: back behind the player after the shot
});
const sm = u => { u = clamp(u, 0, 1); return u * u * (3 - 2 * u); };
const lerp3 = (a, b, k) => ({ x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k, z: a.z + (b.z - a.z) * k });
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const CAM_CODES = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right', KeyQ: 'q', KeyE: 'e' };

export function cameraKey(code, key) {
    return CAM_CODES[code] || (code === 'KeyR' || key === 'r' ? 'reset' : null);
}

function followPose(loco) {
    // Phase 20B: within 0.9 m of the rim's axis (after a dunk) the line to the basket is undefined: use the heading
    const near = Number.isFinite(loco.heading) && Math.hypot(loco.x - RIM.centre.x, loco.z - RIM.centre.z) < 0.9;
    const d = near ? loco.heading : headingToRim(loco), fx = Math.sin(d), fz = Math.cos(d), C = CAMERA3D;
    // behind the player on the line away from the basket, a little to his right (the shooting hand and the ball
    // stay in view, the rim over his left shoulder)
    const rx = -fz, rz = fx;
    return { eye: { x: loco.x - fx * C.back + rx * C.side, y: C.height, z: loco.z - fz * C.back + rz * C.side },
             target: { x: loco.x + fx * C.look, y: C.lookY, z: loco.z + fz * C.look } };
}

/** the layup / dunk framing for this frame (side: -1 | 1, the side of the drive line the camera stays on) */
function shotPose(player, side, aspect) {
    const sh = player.shot, R = sh.target || RIM.centre, hy = player.head ? player.head.y : 1.6;
    let dx = R.x - player.x, dz = R.z - player.z, n = Math.hypot(dx, dz);
    if (n < 0.3) { const h = Number(player.heading) || 0; dx = Math.sin(h); dz = Math.cos(h); n = 1; }
    const ux = dx / n, uz = dz / n, nx = -uz, nz = ux, S = SHOT_CAMERA;
    // look at the middle of everything that must stay in view: the feet (floor) up to the rim / the head (+ a margin)
    const m = { x: (player.x + R.x) / 2, y: (Math.max(R.y, hy) + 0.35) / 2 + S.topRoom, z: (player.z + R.z) / 2 };
    const far = (aspect > 0 && aspect < S.narrow ? Math.min(S.farMax, S.narrow / aspect) : 1) * S.room;
    return { eye: { x: m.x + (nx * side * S.side - ux * S.back) * far, y: m.y + S.lift * far, z: m.z + (nz * side * S.side - uz * S.back) * far },
             look: { x: m.x, y: m.y, z: m.z }, nx, nz, m };
}
function framed(player) {
    const sh = player && player.shot;
    return !!sh && SHOT_CAMERA.anims.includes(sh.anim) && !(Number(sh.t) >= Number(sh.end));
}

// freeView keeps velocity, wheel remainders and avoidance private. Use the same equations
// on explicit state here. The camera tests replay identical steps against createFreeView.
export function stepCamera(previous, player, input, dt = 0) {
    const eye = previous ? { ...previous.eye } : {};
    if (previous && previous.shake) { eye.x -= previous.shake.x; eye.y -= previous.shake.y; eye.z -= previous.shake.z; }   // undo last frame's shake
    const vel = previous ? { ...previous.vel } : { f: 0, s: 0, v: 0 };
    let { yaw, pitch, mode = 'follow', avoid = null, zoomLeft = 0, climbLeft = 0, lastFollow, fovDeg = CAMERA3D.fov, blend = null, look = null,
          shotSide = 0 } = previous || {};
    if (blend) blend = { from: blend.from, t: blend.t, dur: blend.dur };
    const forward = () => ({ x: Math.cos(pitch) * Math.cos(yaw), y: Math.sin(pitch), z: Math.cos(pitch) * Math.sin(yaw) });
    const right = () => ({ x: -Math.sin(yaw), y: 0, z: Math.cos(yaw) });
    const up = () => { const f = forward(), r = right(); return { x: r.y * f.z - r.z * f.y, y: r.z * f.x - r.x * f.z, z: r.x * f.y - r.y * f.x }; };
    function keep() {
        const b = COURT.bounds, m = FREE_VIEW.margin;
        eye.x = clamp(eye.x, b.minX - m, b.maxX + m); eye.z = clamp(eye.z, b.minZ - m, b.maxZ + m);
        eye.y = clamp(eye.y, FREE_VIEW.minY, FREE_VIEW.maxY);
        if (avoid) {                                                    // push the eye out of the shooter's head
            const ax = eye.x - avoid.x, ay = eye.y - avoid.y, az = eye.z - avoid.z, d = Math.hypot(ax, ay, az);
            if (d < FREE_VIEW.headClear) {
                const k = d > 1e-6 ? FREE_VIEW.headClear / d : 0;
                if (k) { eye.x = avoid.x + ax * k; eye.y = avoid.y + ay * k; eye.z = avoid.z + az * k; }
                else eye.y = avoid.y + FREE_VIEW.headClear;
                eye.y = clamp(eye.y, FREE_VIEW.minY, FREE_VIEW.maxY);
            }
        }
    }

    function setPose(p) {
        eye.x = p.eye.x; eye.y = p.eye.y; eye.z = p.eye.z;
        const dx = p.target.x - eye.x, dy = p.target.y - eye.y, dz = p.target.z - eye.z;
        yaw = Math.atan2(dz, dx); pitch = Math.atan2(dy, Math.hypot(dx, dz)); keep();
    }
    function slide(keys, dt) {
        if (!(dt > 0)) return;
        dt = Math.min(dt, 0.1);
        const tf = (keys.has('up') ? 1 : 0) - (keys.has('down') ? 1 : 0), ts = (keys.has('right') ? 1 : 0) - (keys.has('left') ? 1 : 0), tv = (keys.has('e') ? 1 : 0) - (keys.has('q') ? 1 : 0);
        const n = Math.hypot(tf, ts) || 1;
        const ease = (cur, target, held) => cur + (target - cur) * (1 - Math.exp(-dt / (held ? FREE_VIEW.accelTime : FREE_VIEW.stopTime)));
        vel.f = ease(vel.f, tf * FREE_VIEW.walkSpeed / n, tf !== 0); vel.s = ease(vel.s, ts * FREE_VIEW.walkSpeed / n, ts !== 0);
        vel.v = ease(vel.v, tv * FREE_VIEW.climbSpeed, tv !== 0);
        // a glide under 0.1 m/s with its key up is over (the exponential would creep on for seconds)
        if (tf === 0 && Math.abs(vel.f) < 0.1) vel.f = 0;
        if (ts === 0 && Math.abs(vel.s) < 0.1) vel.s = 0;
        if (tv === 0 && Math.abs(vel.v) < 0.1) vel.v = 0;
        const h = { x: Math.cos(yaw), z: Math.sin(yaw) }, r = right(), f = forward();
        eye.x += (h.x * vel.f + r.x * vel.s) * dt; eye.z += (h.z * vel.f + r.z * vel.s) * dt; eye.y += vel.v * dt;
        const w = 1 - Math.exp(-dt / FREE_VIEW.wheelEase);
        if (zoomLeft) { const d = Math.abs(zoomLeft) < 0.01 ? zoomLeft : zoomLeft * w; zoomLeft -= d; eye.x += f.x * d; eye.y += f.y * d; eye.z += f.z * d; }
        if (climbLeft) { const d = Math.abs(climbLeft) < 0.01 ? climbLeft : climbLeft * w; climbLeft -= d; eye.y += d; }
        keep();
    }
    function pan(dxPx, dyPx, heightPx, fovDeg, dist = 8) {
        const mPerPx = 2 * dist * Math.tan((fovDeg * Math.PI / 180) / 2) / Math.max(1, heightPx);
        const r = right(), u = up();
        eye.x += (-dxPx * r.x + dyPx * u.x) * mPerPx; eye.y += (-dxPx * r.y + dyPx * u.y) * mPerPx; eye.z += (-dxPx * r.z + dyPx * u.z) * mPerPx;
        keep();
    }
    function dolly(m) { const f = forward(); eye.x += f.x * m; eye.y += f.y * m; eye.z += f.z * m; keep(); }
    function aimAt(p) { const dx = p.x - eye.x, dy = p.y - eye.y, dz = p.z - eye.z; yaw = Math.atan2(dz, dx); pitch = Math.atan2(dy, Math.hypot(dx, dz)); }
    function lookPoint() { const f = forward(), d = look ? Math.hypot(look.x - eye.x, look.y - eye.y, look.z - eye.z) : 10; return { x: eye.x + f.x * d, y: eye.y + f.y * d, z: eye.z + f.z * d }; }
    /** start easing back behind the player from where the camera is now (a cut under reduced motion) */
    function blendHome(dur) {
        const from = { eye: { ...eye }, look: lookPoint(), fov: fovDeg };
        mode = 'follow'; look = null; shotSide = 0; lastFollow = { x: player.x, z: player.z };
        if (dur > 0) blend = { from, t: 0, dur };
        else { blend = null; setPose(followPose(player)); fovDeg = CAMERA3D.fov; }
    }
    function stepBlend(dtt) {
        blend.t = Math.min(blend.dur, blend.t + dtt);
        const k = sm(blend.t / blend.dur), F = followPose(player);
        const e = lerp3(blend.from.eye, F.eye, k), tg = lerp3(blend.from.look, F.target, k);
        eye.x = e.x; eye.y = e.y; eye.z = e.z; aimAt(tg); keep();
        fovDeg = blend.from.fov + (CAMERA3D.fov - blend.from.fov) * k;
        if (blend.t >= blend.dur) { blend = null; setPose(F); fovDeg = CAMERA3D.fov; }
    }
    function stepShot(dtt, aspect) {
        if (!shotSide) {                                   // stay on the side of the drive the camera is already on
            const p0 = shotPose(player, 1, aspect); shotSide = (eye.x - p0.m.x) * p0.nx + (eye.z - p0.m.z) * p0.nz < 0 ? -1 : 1;
            const f = forward(), d0 = Math.hypot(p0.look.x - eye.x, p0.look.y - eye.y, p0.look.z - eye.z);
            look = { x: eye.x + f.x * d0, y: eye.y + f.y * d0, z: eye.z + f.z * d0 };
        }
        const P = shotPose(player, shotSide, aspect), w = dtt > 0 ? 1 - Math.exp(-Math.min(dtt, 0.1) / SHOT_CAMERA.ease) : 0;
        // swing round the look point (azimuth, distance and height eased apart), so the eye never cuts through the player
        const ax = eye.x - look.x, az = eye.z - look.z, bx = P.eye.x - P.look.x, bz = P.eye.z - P.look.z;
        const ta = Math.atan2(az, ax), tb = Math.atan2(bz, bx), dt0 = Math.atan2(Math.sin(tb - ta), Math.cos(tb - ta));
        const th = ta + dt0 * w, r = Math.hypot(ax, az) + (Math.hypot(bx, bz) - Math.hypot(ax, az)) * w, hh = (eye.y - look.y) + ((P.eye.y - P.look.y) - (eye.y - look.y)) * w;
        look = lerp3(look, P.look, w);
        eye.x = look.x + r * Math.cos(th); eye.y = look.y + hh; eye.z = look.z + r * Math.sin(th); keep(); aimAt(look);
        fovDeg += (SHOT_CAMERA.fov - fovDeg) * w;
    }

    const reset = !previous || input.type === 'reset' || (input.type === 'fullscreen' && !input.on && mode === 'free');
    if (reset || input.type === 'halt' || input.type === 'fullscreen') {
        vel.f = vel.s = vel.v = zoomLeft = climbLeft = 0;
        if (reset) {
            if (previous && input.type === 'reset' && input.blend > 0) blendHome(input.blend);
            else {
                setPose(followPose(player));
                mode = 'follow'; fovDeg = CAMERA3D.fov; blend = null; look = null; shotSide = 0;
                lastFollow = { x: player.x, z: player.z };
            }
        }
    } else if (input.type === 'pose') {
        setPose(input);
        mode = 'free'; blend = null; look = null; shotSide = 0;
    } else if (input.type === 'place' || input.type === 'frame') {
        const dx = player.x - lastFollow.x, dz = player.z - lastFollow.z;
        lastFollow = { x: player.x, z: player.z };
        if (mode === 'follow' && !blend && (dx || dz || input.type === 'place')) {
            eye.x += dx; eye.z += dz; keep();
        }
        if (input.type === 'frame') {
            const rm = input.reducedMotion === true;
            if (mode === 'follow' && !rm && framed(player)) { mode = 'shot'; blend = null; }
            else if (mode === 'shot' && (rm || !framed(player))) blendHome(rm ? 0 : SHOT_CAMERA.blendOut);
            if (blend && rm) { blend.t = blend.dur; stepBlend(0); }
            if (input.fullscreen) {
                const k = input.keys;
                if (k.has('up') || k.has('down') || k.has('left') || k.has('right')) { mode = 'free'; blend = null; look = null; shotSide = 0; }
                slide(k, dt);
            }
            if (mode === 'shot') stepShot(dt, Number(input.aspect) || 0);
            else if (blend) stepBlend(Math.max(0, dt));
            if (player.head !== undefined) {
                const h = player.head;
                avoid = h ? { x: h.x, y: h.y, z: h.z } : null;
                keep();
            }
        }
    } else if (input.type === 'wheel') {
        if (input.fullscreen) {
            const d = input.deltaY || input.deltaX;
            if (d && input.shiftKey) climbLeft += (d < 0 ? 1 : -1) * FREE_VIEW.heightStep;
            else if (d) zoomLeft += (d < 0 ? 1 : -1) * FREE_VIEW.wheelStep;
        } else if (input.freeTouch) dolly((input.deltaY < 0 ? 1 : -1) * FREE_VIEW.wheelStep);
    } else if (input.type === 'drag' && (input.fullscreen || input.freeTouch)) {
        if (input.pinch !== undefined) {
            pan(input.dx / 2, input.dy / 2, input.height, input.fov);
            dolly(input.pinch * 0.02);
        } else {
            yaw += input.dx * FREE_VIEW.rotatePerPx;
            pitch = clamp(pitch - input.dy * FREE_VIEW.rotatePerPx, -FREE_VIEW.pitchLimit, FREE_VIEW.pitchLimit);
        }
    }
    const f = forward();
    const target = { x: eye.x + f.x * 10, y: eye.y + f.y * 10, z: eye.z + f.z * 10 };
    // 20B-2: a short dunk impact shake from shot.contact (the rim contact time, s); a translation of eye and target only,
    // taken off again at the next step; none under reduced motion, outside the shot framing or without shot.contact
    let shake = null;
    const sh = player && player.shot;
    if (input.type === 'frame' && mode === 'shot' && input.reducedMotion !== true && sh && sh.anim === 'dunk' && Number.isFinite(sh.contact)) {
        const k = Number(sh.t) - sh.contact, T = SHOT_CAMERA.shakeTime;
        if (k >= 0 && k < T) {
            const a = SHOT_CAMERA.shake * (1 - k / T) ** 2, w = 2 * Math.PI * SHOT_CAMERA.shakeHz * k, r = right();
            const sy = -a * Math.sin(w), ss = 0.5 * a * Math.sin(1.37 * w + 1);
            shake = { x: r.x * ss, y: sy, z: r.z * ss };
            eye.x += shake.x; eye.y += shake.y; eye.z += shake.z; target.x += shake.x; target.y += shake.y; target.z += shake.z;
        }
    }
    const moving = Math.abs(vel.f) + Math.abs(vel.s) + Math.abs(vel.v) > 1e-3 || Math.abs(zoomLeft) > 1e-3 || Math.abs(climbLeft) > 1e-3 ||
                   mode === 'shot' || blend !== null;
    return { eye, target, fovDeg, yaw, pitch, mode, moving, lastFollow, avoid, vel, zoomLeft, climbLeft,
             blend: blend && { from: blend.from, t: blend.t, dur: blend.dur }, look: look && { ...look }, shotSide, shake };
}
