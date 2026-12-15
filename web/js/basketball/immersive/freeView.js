/**
 * Phase 13: Free View camera for Immersive 3D (pure: no Three.js, no DOM, no clock).
 *
 * The camera only: the shooter still stands at the selected spot (or where the ball was picked up), and a throw keeps
 * its own frame of reference (pull down = power, sideways = left/right as the shooter faces the rim), whatever the
 * camera looks at. The eye is an explicit point with a look direction (yaw about +y, pitch), so the camera can move
 * independently of where it looks:
 *   rotate(dx, dy)          look around from the same eye (drag the court / one finger)
 *   pan(dx, dy, H, fov)     slide the eye in the view plane (right-drag, shift-drag / two fingers)
 *   dolly(m)                move along the look direction (wheel / pinch)
 *   move(keys, dt)          WASD walk on the ground plane of the look, Q/E down/up
 * Phase 18 (desktop, fullscreen): drive(keys, dt) is the same walk with inertia (smooth acceleration and damping,
 * frame-rate independent), and zoom(m) / climb(m) queue a wheel step that is eased in over a few frames.
 * Every move is clamped: above the floor, inside the arena, out of the shooter's head.
 */
import { COURT } from '../core/courtSpec.js';

export const FREE_VIEW = Object.freeze({
    rotatePerPx: 0.0055,          // rad per CSS px of drag
    pitchLimit: 1.45,             // rad (about 83 degrees) up or down
    walkSpeed: 6,                 // m/s with W/A/S/D
    climbSpeed: 3,                // m/s with Q/E
    wheelStep: 0.9,               // m per wheel notch
    minY: 0.35,                   // eye above the floor (m)
    maxY: 14,
    margin: 6,                    // m outside the court lines the eye may go (the arena around the court)
    headClear: 0.55,              // m: the eye never enters the shooter's head (around the hold point)
    accelTime: 0.12,              // s: time constant to reach the key speed (Phase 18 inertia)
    stopTime: 0.16,               // s: time constant to stop once the keys are up
    wheelEase: 0.1,               // s: a wheel step (zoom / height) is eased in with this time constant
    heightStep: 0.35              // m per Shift + wheel notch
});

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

/**
 * @param {{ eye: {x,y,z}, target: {x,y,z} }} pose  the camera to start from (the player view at the moment it turns on)
 */
export function createFreeView(pose) {
    const eye = { x: pose.eye.x, y: pose.eye.y, z: pose.eye.z };
    const dx0 = pose.target.x - eye.x, dy0 = pose.target.y - eye.y, dz0 = pose.target.z - eye.z;
    let yaw = Math.atan2(dz0, dx0), pitch = Math.atan2(dy0, Math.hypot(dx0, dz0));
    let avoid = null;                                                   // the shooter's hold point (head nearby)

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
    const vel = { f: 0, s: 0, v: 0 };                                  // Phase 18: walk speed along forward / side / up
    let zoomLeft = 0, climbLeft = 0;
    const api = {
        get eye() { return { ...eye }; },
        /** Phase 18: anything still moving (keys held, inertia, a queued wheel step)? */
        get moving() { return Math.abs(vel.f) + Math.abs(vel.s) + Math.abs(vel.v) > 1e-3 || Math.abs(zoomLeft) > 1e-3 || Math.abs(climbLeft) > 1e-3; },
        /** Phase 18: stop at once (fullscreen exit, blur, a reset) */
        halt() { vel.f = vel.s = vel.v = 0; zoomLeft = climbLeft = 0; },
        /** Phase 18: queue a wheel zoom (+ = forward along the look) / a height change (+ = up), eased in by drive() */
        zoom(m) { zoomLeft += m; },
        climb(m) { climbLeft += m; },
        /**
         * Phase 18: the walk with inertia. keys: 'w','a','s','d','q','e'. The speed eases toward the keys' speed
         * (accelTime) or toward 0 (stopTime) with an exponential that only depends on dt, so 30 or 144 frames per
         * second move the same distance. Returns true while anything still moves.
         */
        drive(keys, dt) {
            if (!(dt > 0)) return api.moving;
            dt = Math.min(dt, 0.1);
            const k = keys || new Set();
            const tf = (k.has('w') ? 1 : 0) - (k.has('s') ? 1 : 0), ts = (k.has('d') ? 1 : 0) - (k.has('a') ? 1 : 0), tv = (k.has('e') ? 1 : 0) - (k.has('q') ? 1 : 0);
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
            return api.moving;
        },
        get yaw() { return yaw; },
        get pitch() { return pitch; },
        /** the point looked at, `dist` m ahead */
        target(dist = 10) { const f = forward(); return { x: eye.x + f.x * dist, y: eye.y + f.y * dist, z: eye.z + f.z * dist }; },
        /** jump to a pose (e.g. back to the shooter) */
        set(p) {
            eye.x = p.eye.x; eye.y = p.eye.y; eye.z = p.eye.z;
            const dx = p.target.x - eye.x, dy = p.target.y - eye.y, dz = p.target.z - eye.z;
            yaw = Math.atan2(dz, dx); pitch = Math.atan2(dy, Math.hypot(dx, dz)); keep();
        },
        setAvoid(p) { avoid = p ? { x: p.x, y: p.y, z: p.z } : null; keep(); },
        /** Phase 19: carry the eye with the player (the follow camera): the same look direction, moved by d */
        translate(dx, dy, dz) { eye.x += dx; eye.y += dy; eye.z += dz; keep(); },
        /** Phase 19: the arrow keys (free camera): slide on the floor along the look (up / down) and sideways
         *  (left / right), with the same inertia as drive(); keys: 'up','down','left','right' */
        slide(keys, dt) { const m = new Set(); if (keys.has('up')) m.add('w'); if (keys.has('down')) m.add('s'); if (keys.has('left')) m.add('a'); if (keys.has('right')) m.add('d');
                          if (keys.has('q')) m.add('q'); if (keys.has('e')) m.add('e'); return api.drive(m, dt); },
        /** drag right = look right, drag down = look down (CSS px) */
        rotate(dxPx, dyPx) {
            yaw += dxPx * FREE_VIEW.rotatePerPx;
            pitch = clamp(pitch - dyPx * FREE_VIEW.rotatePerPx, -FREE_VIEW.pitchLimit, FREE_VIEW.pitchLimit);
        },
        /** drag the world with the pointer: the eye slides the other way, scaled so the ground at `dist` follows */
        pan(dxPx, dyPx, heightPx, fovDeg, dist = 8) {
            const mPerPx = 2 * dist * Math.tan((fovDeg * Math.PI / 180) / 2) / Math.max(1, heightPx);
            const r = right(), u = up();
            eye.x += (-dxPx * r.x + dyPx * u.x) * mPerPx; eye.y += (-dxPx * r.y + dyPx * u.y) * mPerPx; eye.z += (-dxPx * r.z + dyPx * u.z) * mPerPx;
            keep();
        },
        /** + = forward along the look */
        dolly(m) { const f = forward(); eye.x += f.x * m; eye.y += f.y * m; eye.z += f.z * m; keep(); },
        /** keys: a Set of 'w','a','s','d','q','e' (lower case) */
        move(keys, dt) {
            if (!keys || !keys.size || !(dt > 0)) return false;
            const h = { x: Math.cos(yaw), z: Math.sin(yaw) }, r = right();
            const f = (keys.has('w') ? 1 : 0) - (keys.has('s') ? 1 : 0), s = (keys.has('d') ? 1 : 0) - (keys.has('a') ? 1 : 0);
            const v = (keys.has('e') ? 1 : 0) - (keys.has('q') ? 1 : 0);
            const n = Math.hypot(f, s) || 1, w = FREE_VIEW.walkSpeed * dt / n;
            eye.x += (h.x * f + r.x * s) * w; eye.z += (h.z * f + r.z * s) * w; eye.y += v * FREE_VIEW.climbSpeed * dt;
            keep();
            return f !== 0 || s !== 0 || v !== 0;
        }
    };
    keep();
    return api;
}
