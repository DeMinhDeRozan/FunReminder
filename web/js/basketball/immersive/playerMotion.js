/* FunReminder Basketball V2 · immersive/playerMotion.js (Phase 19). Pure: no DOM, no Three.js, no clock.
 *
 * The player's locomotion on the court and the shot state names, frame-rate independent (every ease is an
 * exponential of dt). After the reference page's drive(): the body has a heading and a speed along it; the input
 * direction is relative to the camera's horizontal look (W = away from the camera), diagonals are normalised (no
 * speed advantage), the speed eases toward walk (1.6 m/s) or sprint (5 m/s, Shift) and the heading turns toward the
 * input. Travel follows the keys immediately, even while the body finishes its turn. The feet stay inside
 * the court lines, sliding along a line or stepping in place if the input points straight into it.
 *
 * Heading convention: facing (sin h, cos h) on the floor; Three.js rotation.y = h.
 */
import { COURT, RIM } from '../core/courtSpec.js';
import { MOVE } from './shotTuning.js';

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));

/** the camera-relative input vector on the floor (unit or shorter), from key / stick axes */
export function inputVector(ix, iy, camYaw) {
    // camYaw: the camera's horizontal look as a heading (facing (sin, cos)); W (iy = +1) walks that way
    const fx = Math.sin(camYaw), fz = Math.cos(camYaw);
    // right of the look direction: f × up = (−fz, 0, fx)
    let x = fx * iy + -fz * ix, z = fz * iy + fx * ix;
    const m = Math.hypot(x, z);
    if (m > 1) { x /= m; z /= m; }
    return { x, z, m: Math.min(1, m) };
}

/** heading (rad) from the floor point toward the rim */
export function headingToRim(p) { return Math.atan2(RIM.centre.x - p.x, RIM.centre.z - p.z); }

/** court bounds the feet may use */
export function playArea(margin = MOVE.courtMargin) {
    const b = COURT.bounds;
    return { minX: b.minX + margin, maxX: b.maxX - margin, minZ: b.minZ + margin, maxZ: b.maxZ - margin };
}

/**
 * @param {{ x: number, z: number, heading?: number }} start
 */
export function createLocomotion(start) {
    const area = playArea();
    const s = { x: clamp(start.x, area.minX, area.maxX), z: clamp(start.z, area.minZ, area.maxZ),
                heading: Number.isFinite(start.heading) ? start.heading : headingToRim(start), v: 0, vx: 0, vz: 0, target: 0 };
    return {
        get x() { return s.x; }, get z() { return s.z; }, get heading() { return s.heading; }, get speed() { return s.v; },
        get velocity() { return { x: s.vx, z: s.vz }; }, get targetSpeed() { return s.target; },
        get state() { return s.v < MOVE.idleBelow ? 'IDLE_DRIBBLE' : s.v > MOVE.runAbove ? 'RUN_DRIBBLE' : 'WALK_DRIBBLE'; },
        area,
        /** put the player somewhere (a spot preset, a reset): standing, facing h (or the rim) */
        place(p, h) {
            s.x = clamp(p.x, area.minX, area.maxX); s.z = clamp(p.z, area.minZ, area.maxZ);
            s.heading = Number.isFinite(h) ? h : headingToRim(s); s.v = 0; s.vx = s.vz = 0; s.target = 0;
        },
        /** stop at once (focus lost, a shot that ends the run) */
        halt() { s.v = 0; s.vx = s.vz = 0; s.target = 0; },
        /**
         * One step.
         * @param {number} dt s
         * @param {{ x: number, z: number, m: number }|null} dir camera-relative input (inputVector), null = none
         * @param {{ sprint?: boolean, analog?: boolean, locked?: boolean, bleed?: number, face?: number }} [o]
         *   locked: no steering (a shot in progress); bleed: 1/s speed decay while locked; face: turn toward this heading
         */
        step(dt, dir, o = {}) {
            if (!(dt > 0)) return this;
            dt = Math.min(dt, 0.1);
            let target = 0;
            const active = !o.locked && dir && dir.m > MOVE.deadZone;
            if (active) {
                const full = o.sprint ? MOVE.sprintSpeed : MOVE.walkSpeed;
                target = o.analog ? full * clamp((dir.m - MOVE.deadZone) / (1 - MOVE.deadZone), 0, 1) : full;
                const d = wrap(Math.atan2(dir.x, dir.z) - s.heading);
                s.heading = wrap(s.heading + d * (1 - Math.exp(-dt * MOVE.turnRate)));
            } else if (Number.isFinite(o.face)) {
                const d = wrap(o.face - s.heading);
                s.heading = wrap(s.heading + d * (1 - Math.exp(-dt * MOVE.turnRate * 1.3)));
            }
            s.target = target;
            let wx, wz;
            if (o.locked) {
                // a shot in progress: the body keeps the momentum it had (its velocity vector, decaying), whatever
                // way it turns to face the basket
                const k = Math.exp(-dt * (Number.isFinite(o.bleed) ? o.bleed : MOVE.shotGlideRate));
                s.vx *= k; s.vz *= k; s.v = Math.hypot(s.vx, s.vz);
                if (s.v < MOVE.stopBelow * 0.25) { s.v = 0; s.vx = s.vz = 0; }
                wx = s.vx * dt; wz = s.vz * dt;
            } else {
                // the exact solution of v' = rate (target - v) over dt (speed AND distance), so 30 or 144 frames per
                // second walk the same distance
                const rate = !active ? MOVE.stopRate : target > s.v ? MOVE.accelRate : MOVE.decelRate, e = Math.exp(-dt * rate), v0 = s.v;
                s.v = target + (v0 - target) * e;
                let dist = target * dt + (v0 - target) * (1 - e) / rate;
                if (!active && s.v < MOVE.stopBelow) { s.v = 0; dist = Math.min(dist, v0 * dt); }
                // Never steer with an old shot heading, or coast in a new direction on key-up.
                const dx = active ? dir.x : s.vx, dz = active ? dir.z : s.vz;
                const scale = dist / (Math.hypot(dx, dz) || 1);
                wx = dx * scale; wz = dz * scale;
            }
            const nx = clamp(s.x + wx, area.minX, area.maxX), nz = clamp(s.z + wz, area.minZ, area.maxZ);
            const want = Math.hypot(wx, wz), got = Math.hypot(nx - s.x, nz - s.z);
            // against a line: with the input still held the player keeps walking / running (along the line, or on the
            // spot straight into it) and never steps out (21.1, DeMinh); without input the speed is what the feet do
            if (want > 1e-9 && got < want * 0.999 && !active) s.v = got / dt;
            s.vx = (nx - s.x) / dt; s.vz = (nz - s.z) / dt;
            s.x = nx; s.z = nz;
            return this;
        },
        /** move the body by a root-motion offset (a clip's hip travel, the fadeaway's drift): kept inside the area */
        shift(dx, dz) { s.x = clamp(s.x + dx, area.minX, area.maxX); s.z = clamp(s.z + dz, area.minZ, area.maxZ); },
        turnTo(h) { s.heading = wrap(h); },
        /** take the body's place back from an animation that moved it (the fadeaway's pivot and drift, a clip's root
         *  motion): kept inside the area; the speed is not changed */
        sync(x, z, h) { s.x = clamp(x, area.minX, area.maxX); s.z = clamp(z, area.minZ, area.maxZ); if (Number.isFinite(h)) s.heading = wrap(h); }
    };
}

/**
 * The shot state for the HUD / tests at time t (s after the press) of a planned shot (immersive/shotTiming.js).
 * Phases may overlap in the motion (the turn and the takeoff); this names the one that leads.
 */
export function shotState(plan, t) {
    if (plan.fade || plan.face) {
        const f = plan.fade || plan.face.timeline;
        if (t < f.brake) return 'BRAKING';
        if (t < f.turnStart) return 'GATHER';
        if (t < f.takeoff) return 'TURNAROUND';
        if (t < f.release - 0.02) return 'TAKEOFF';
        if (t < f.release + 0.04) return 'RELEASE';
        if (t < f.land - 0.02) return 'FOLLOW_THROUGH';
        if (t < f.land + 0.2) return 'LANDING';
        return 'RECOVERY';
    }
    if (plan.anim === 'clip') {
        const r = plan.tIdeal;
        if (t < r * 0.45) return 'GATHER';
        if (t < r - 0.05) return 'SHOOTING';
        if (t < r + 0.06) return 'RELEASE';
        if (t < plan.end - 0.45) return 'FOLLOW_THROUGH';
        return 'RECOVERY';
    }
    if (t < 0.35) return 'GATHER';
    if (t < 0.74) return 'SHOOTING';
    if (t < 0.86) return 'TAKEOFF';
    if (t < 0.92) return 'RELEASE';
    if (t < 1.04) return 'FOLLOW_THROUGH';
    if (t < 1.4) return 'LANDING';
    return 'RECOVERY';
}
