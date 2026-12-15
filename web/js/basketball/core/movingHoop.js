/* FunReminder Basketball V2 · core/movingHoop.js (Phase 05). Pure ES module: no DOM, no clock, no randomness.
 *
 * Moving Hoop: the whole basket assembly (rim torus, backboard box, net damping volume) translates horizontally
 * along a fixed unit axis with a deterministic sinusoid driven ONLY by simulation time:
 *     offset(t) = axis · A · sin(2π·t / T + phase)
 * Within one fixed step [t, t + dt] the colliders move with the SECANT velocity (offset(t + dt) − offset(t)) / dt,
 * so the physics contract "pose += velocity · dt between steps" holds exactly and the next step's pose is exact.
 * The same offset function drives the colliders, the scorer's rim opening / net (scoring.js `hoop` option), the
 * preview, the solver and the renderer, so they can never disagree about where the hoop is.
 */
import { deepFreeze } from './units.js';
import { PHYSICS_DEFAULTS } from './courtSpec.js';

/** amplitude (m) and period (s); a reduced-motion court steps the phase per attempt instead of animating */
export const MOVING_HOOP = deepFreeze({ amplitude: 0.5, period: 5, reducedStepFraction: 0.37 });
export const MOVING_IDS = deepFreeze(['rim', 'backboard', 'net']);

/**
 * @param {{ axis: {x:number, z:number}, amplitude?: number, period?: number, phase?: number, dt?: number }} o
 *   axis: horizontal direction of travel (normalised here; e.g. from the rim toward the selected spot)
 */
export function createMovingHoop(o) {
    const len = Math.hypot(o && o.axis ? o.axis.x : NaN, o && o.axis ? o.axis.z : NaN);
    if (!(len > 1e-9)) throw new Error('createMovingHoop: axis must be a non-zero horizontal vector');
    const ax = o.axis.x / len, az = o.axis.z / len;
    const A = o.amplitude ?? MOVING_HOOP.amplitude, T = o.period ?? MOVING_HOOP.period, ph = o.phase ?? 0;
    const dt = o.dt ?? PHYSICS_DEFAULTS.fixedTimestep;
    if (!(A >= 0 && T > 0 && Number.isFinite(ph) && dt > 0)) throw new Error('createMovingHoop: bad amplitude/period/phase/dt');
    const along = t => A * Math.sin(2 * Math.PI * t / T + ph);
    const hoop = {
        axis: Object.freeze({ x: ax, z: az }), amplitude: A, period: T, phase: ph, dt,
        /** signed displacement along the axis (m) at simulation time t */
        along,
        /** horizontal offset of the assembly at time t */
        offsetAt(t, out = { x: 0, z: 0 }) { const s = along(t); out.x = ax * s; out.z = az * s; return out; },
        /** secant velocity over the fixed step that starts at t */
        velocityAt(t, out = { x: 0, z: 0 }) { const v = (along(t + dt) - along(t)) / dt; out.x = ax * v; out.z = az * v; return out; },
        /** move a world's basket colliders to their pose at time t (velocity = secant over the next step) */
        pose(world, t) { poseWorld(world, hoop.offsetAt(t, OFF), hoop.velocityAt(t, VEL)); return world; }
    };
    return Object.freeze(hoop);
}
const OFF = { x: 0, z: 0 }, VEL = { x: 0, z: 0 };

/* base geometry of each world's basket colliders, captured the first time the world is posed/restored */
const BASES = new WeakMap();
function bases(world) {
    let b = BASES.get(world);
    if (!b) {
        b = [];
        for (const c of world.colliders) {
            if (!MOVING_IDS.includes(c.id)) continue;
            if (c.type === 'box') b.push({ c, min: { ...c.min }, max: { ...c.max } });
            else b.push({ c, centre: { ...c.centre } });
        }
        BASES.set(world, b);
    }
    return b;
}
function poseWorld(world, off, vel) {
    for (const e of bases(world)) {
        const c = e.c;
        if (e.min) {
            c.min.x = e.min.x + off.x; c.min.z = e.min.z + off.z; c.min.y = e.min.y;
            c.max.x = e.max.x + off.x; c.max.z = e.max.z + off.z; c.max.y = e.max.y;
        } else { c.centre.x = e.centre.x + off.x; c.centre.y = e.centre.y; c.centre.z = e.centre.z + off.z; }
        c.velocity.x = vel.x; c.velocity.y = 0; c.velocity.z = vel.z;
    }
}
/** Register a world's CURRENT basket geometry as its base pose (call on a freshly built world). */
export function bindHoopWorld(world) { bases(world); return world; }
/** Put a world's basket back at its base pose, at rest (leaving Moving Hoop). */
export function restoreHoopWorld(world) { poseWorld(world, { x: 0, z: 0 }, { x: 0, z: 0 }); return world; }

/**
 * A moving hoop as seen by ONE shot: shot time t (0 at release) maps to hoop time t0 + t.
 * @returns {{ hoop, t0, offsetAt(t, out), pose(world, t) }}
 */
export function hoopTrack(hoop, t0) {
    if (!hoop || typeof hoop.offsetAt !== 'function') throw new Error('hoopTrack: need a moving hoop');
    if (!Number.isFinite(t0)) throw new Error('hoopTrack: t0 must be finite');
    return Object.freeze({
        hoop, t0,
        offsetAt: (t, out) => hoop.offsetAt(t0 + t, out),
        pose: (world, t) => hoop.pose(world, t0 + t)
    });
}
