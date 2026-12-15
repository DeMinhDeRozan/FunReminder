/**
 * FunReminder Basketball V2 · shooting solver and Easy aim correction (Phase 02C). Pure ES module.
 *
 * Solver: everything uses the real physics step() with the given params (default: drag + Magnus, zero spin).
 *  - Aim: horizontal direction from the actual release point to RIM.centre (wings and corners included).
 *  - trajectoryError(): CONTINUOUS signed error in metres, from a collider-free flight with the same params:
 *    along-aim distance of the centre when it comes DOWN through the rim plane, minus the release->rim
 *    distance (+ long, - short). If the apex stays below the rim plane: (apex along-aim distance - D)
 *    - APEX_PENALTY·(plane - apex height), which joins continuously at apex = plane. Bisection runs on this
 *    error (the made/missed boolean is not monotonic), then every solution is REPLAYED on the full court with
 *    the production scorer (scoring.js); only replayed makes are reported.
 *  - Bounded: fixed angle list, fixed bisection count, fixed simulated-time cap.
 *
 * Easy aim correction (opt-in, difficulty.js decides the strength: 0 unless Easy AND enabled === true):
 *  - For an input launch velocity v, solve the make speed s* at v's own elevation angle, aimed at the rim (v*).
 *  - Capture cone: horizontal aim error |azimuth(v) - azimuth(v*)| <= captureAzimuthDeg (4°) AND
 *    | |v|/s* - 1 | <= speedTolerance (8 %). (Azimuth, not the 3D angle: at a 52° launch a 4° aim error is
 *    only ~2.5° in 3D.)
 *  - Never makes a shot worse: the raw shot is replayed first (simulateShot) and left alone if it scores.
 *  - Inside the cone: v' = v + strength·(v* - v). Disabled, non-Easy, outside the cone, unsolvable or already
 *    made: the input velocity is returned unchanged (a copy). Trajectory preview is not touched here.
 */
import { createWorld, createBallState, step } from './physics.js';
import { createScorer, scorerBegin, scorerStep, SCORING_GEOMETRY } from './scoring.js';
import { bindHoopWorld } from './movingHoop.js';
import { RIM } from './courtSpec.js';
import { POSITIONS } from './positions.js';
import { aimCorrectionStrength } from './difficulty.js';
import { deepFreeze, degToRad, radToDeg } from './units.js';

export const SOLVER_CONFIG = deepFreeze({
    preferredAnglesDeg: [52, 50, 54, 48, 56, 46, 58, 44, 60, 42, 62, 40, 64, 38, 66, 36, 34, 32, 30, 28, 26],
    bisectionIterations: 48,
    maxFlightTime: 6,       // s, free-flight error evaluation cap
    maxShotTime: 8,         // s, full-court replay cap
    apexPenalty: 4
});

export const AIM_CORRECTION = deepFreeze({ captureAzimuthDeg: 4, speedTolerance: 0.08 });

/* ---------- gameplay release spin (Phase 04) ----------
   One deterministic policy for every difficulty and position: backspin of RELEASE_SPIN.revPerSec about
   normalize(v × up). A reasonable game default (≈ the 3 Hz Silverberg cites for a free throw), not a proven optimum
   for every spot. physics.js keeps ω = 0 for callers that omit spin; gameplay passes this policy EXPLICITLY to the
   solver, replay, Easy correction, preview and lifecycle release, always derived from the FINAL launch velocity. */
export const RELEASE_SPIN = deepFreeze({ revPerSec: 3, minHorizontalSpeed: 1e-6 });
/** backspin (rad/s, world frame) for a launch velocity; zero when the launch has no horizontal component */
export function releaseSpin(velocity) {
    const h = Math.hypot(velocity.x, velocity.z);
    if (!(h > RELEASE_SPIN.minHorizontalSpeed)) return Object.freeze({ x: 0, y: 0, z: 0 });
    const w = 2 * Math.PI * RELEASE_SPIN.revPerSec;                  // v × up = (-vz, 0, vx)
    return Object.freeze({ x: -velocity.z / h * w, y: 0, z: velocity.x / h * w });
}
const spinOf = (spin, v) => (typeof spin === 'function' ? spin(v) : undefined);

/** horizontal unit vector from the release point to the rim axis (x, z), and the horizontal distance */
export function aimDirection(release) {
    const dx = RIM.centre.x - release.x, dz = RIM.centre.z - release.z, d = Math.hypot(dx, dz);
    return { x: dx / d, z: dz / d, distance: d };
}

/** launch velocity for an elevation angle (deg) and speed, aimed at the rim */
export function launchVelocity(release, angleDeg, speed) {
    const a = aimDirection(release), th = degToRad(angleDeg), h = speed * Math.cos(th);
    return { x: a.x * h, y: speed * Math.sin(th), z: a.z * h };
}

const freeWorlds = new WeakMap();
function freeWorld(params) {
    const key = params || freeWorlds;
    if (!freeWorlds.has(key)) freeWorlds.set(key, createWorld(params, []));
    return freeWorlds.get(key);
}

/** Continuous signed along-aim error at the rim plane (m). @param params physics params or overrides
 *  @param {Function} [spin] release-spin policy (velocity -> ω); omitted = no spin */
export function trajectoryError(release, velocity, params, spin) {
    const w = freeWorld(params), dt = w.params.fixedTimestep, Y = SCORING_GEOMETRY.planeY;
    const a = aimDirection(release), s = createBallState(release, velocity, spinOf(spin, velocity));
    const along = p => (p.x - release.x) * a.x + (p.z - release.z) * a.z;
    let apexY = s.p.y, apexS = 0;
    for (let i = 0, n = Math.ceil(SOLVER_CONFIG.maxFlightTime / dt); i < n; i++) {
        step(s, w, dt, null);
        if (s.p.y > apexY) { apexY = s.p.y; apexS = along(s.p); }
        if (s.v.y < 0) {
            if (apexY < Y) return apexS - a.distance - SOLVER_CONFIG.apexPenalty * (Y - apexY);
            if (s.p.y <= Y) {
                const f = (s.pPrev.y - Y) / (s.pPrev.y - s.p.y), sp = along(s.pPrev);
                return sp + (along(s.p) - sp) * f - a.distance;
            }
        }
    }
    return NaN;
}

/** make speed at a given elevation angle (bisection on trajectoryError), or null if not bracketed */
export function solveSpeed(release, angleDeg, range, params, spin, iterations = SOLVER_CONFIG.bisectionIterations) {
    let lo = range.min, hi = range.max;
    const eLo = trajectoryError(release, launchVelocity(release, angleDeg, lo), params, spin);
    const eHi = trajectoryError(release, launchVelocity(release, angleDeg, hi), params, spin);
    if (!(eLo < 0 && eHi > 0)) return null;
    for (let i = 0; i < iterations; i++) {
        const mid = 0.5 * (lo + hi);
        if (trajectoryError(release, launchVelocity(release, angleDeg, mid), params, spin) < 0) lo = mid; else hi = mid;
    }
    return 0.5 * (lo + hi);
}

/** Replay a fresh shot on the full court with the production scorer.
 *  opts: { world?, params?, angularVelocity? (explicit), spin? (policy, used when angularVelocity is absent),
 *          track? (Moving Hoop track, core/movingHoop.js: the world's basket is posed from shot time before every
 *          step and the scorer follows it; with a track and no `world`, a fresh court world is used) } */
export function simulateShot(release, velocity, opts = {}) {
    const track = opts.track || null;
    const w = opts.world || (track ? bindHoopWorld(createWorld(opts.params)) : createWorld(opts.params)), dt = w.params.fixedTimestep;
    const s = createBallState(release, velocity, opts.angularVelocity !== undefined ? opts.angularVelocity : spinOf(opts.spin, velocity)), sc = scorerBegin(createScorer(), 1, track), ev = [];
    /* Phase 11 (audio only): opts.trace, an array, receives the contact trace of this shot { k, t, s } in time order:
       'B' backboard, 'R' rim, 'S' the make (scorer, net contacts ignored), 'F' floor (k = surface letter, t = shot time,
       s = approach speed m/s). With a trace the run does NOT stop at the result: it goes on to the first floor contact
       (or the time cap), so a make is followed by its bounce. The returned result is the same as without a trace. */
    const trace = Array.isArray(opts.trace) ? opts.trace : null;
    let result = null;
    for (let i = 0, n = Math.ceil(SOLVER_CONFIG.maxShotTime / dt); i < n; i++) {
        const from = ev.length;
        if (track) track.pose(w, s.t);
        step(s, w, dt, ev);
        if (!trace) {
            const r = scorerStep(sc, s.pPrev, s.p, s.t - dt, s.t, ev, from, ev.length);
            if (r) return r;
            continue;
        }
        let floor = false;
        for (let j = from; j < ev.length; j++) {
            const e = ev[j], k = TRACE_LETTER[e.surface];
            if (k) trace.push(Object.freeze({ k, t: e.t, s: e.approachSpeed }));
            if (k === 'F') floor = true;
        }
        if (!result) {
            const r = scorerStep(sc, s.pPrev, s.p, s.t - dt, s.t, ev, from, ev.length);
            if (r) {
                result = r;
                if (r.made) {                                           // 'S' in time order among this step's contacts
                    let at = trace.length;
                    while (at > 0 && trace[at - 1].t > r.t) at--;
                    trace.splice(at, 0, Object.freeze({ k: 'S', t: r.t, s: Math.hypot(s.v.x, s.v.y, s.v.z) }));
                }
            }
        }
        if (floor) break;
    }
    return result || Object.freeze({ releaseId: 1, made: false, kind: 'miss', reason: 'timeout', t: s.t });
}
const TRACE_LETTER = Object.freeze({ backboard: 'B', rim: 'R', floor: 'F' });

/**
 * Unassisted make for a position: first preferred angle (inside angleRangeDeg) whose solved speed lies in
 * speedRange and whose replay scores. @returns {null | { positionId, angleDeg, speed, velocity, result }}
 */
export function solvePosition(pos, params, spin) {
    for (const ang of SOLVER_CONFIG.preferredAnglesDeg) {
        if (ang < pos.angleRangeDeg.min || ang > pos.angleRangeDeg.max) continue;
        const speed = solveSpeed(pos.release, ang, pos.speedRange, params, spin);
        if (speed === null) continue;
        const velocity = launchVelocity(pos.release, ang, speed);
        const result = simulateShot(pos.release, velocity, { params, spin });
        if (result.made) return Object.freeze({ positionId: pos.id, angleDeg: ang, speed, velocity: Object.freeze(velocity), result });
    }
    return null;
}

export function solveAllPositions(params, spin) { return POSITIONS.map(p => solvePosition(p, params, spin)); }

/** shot time at which a collider-free flight comes DOWN through the rim plane (NaN if it never does) */
export function rimPlaneTime(release, velocity, params, spin) {
    const w = freeWorld(params), dt = w.params.fixedTimestep, Y = SCORING_GEOMETRY.planeY;
    const s = createBallState(release, velocity, spinOf(spin, velocity));
    for (let i = 0, n = Math.ceil(SOLVER_CONFIG.maxFlightTime / dt); i < n; i++) {
        step(s, w, dt, null);
        if (s.v.y < 0 && s.p.y <= Y && s.pPrev.y > Y) return s.t - dt + dt * (s.pPrev.y - Y) / (s.pPrev.y - s.p.y);
    }
    return NaN;
}

export const MOVING_SOLVER = deepFreeze({ iterations: 8, tolerance: 1e-4 });
/**
 * Moving Hoop (Phase 05): a make against a hoop that moves along a track (shot time). The free flight is
 * translation-invariant, so for a guessed arrival time T the shot is solved as a fixed-hoop shot from the release
 * point shifted by -offset(T) (= aimed at where the hoop WILL be), T is re-measured, and the fixed point is iterated.
 * Every candidate is then REPLAYED against the moving court (simulateShot with the same track); only replayed
 * makes are returned. @returns {null | { angleDeg, speed, velocity, arrival, offset, result }}
 */
export function solveMovingShot(release, pos, track, params, spin, search = SOLVER_CONFIG) {
    // A close finish can be nearer the hoop than its travel amplitude. Start
    // that search at the live hoop so the first iteration aims the right way.
    const seed = search.startAtHoop ? track.offsetAt(0, { x: 0, z: 0 }) : { x: 0, z: 0 };
    const off = { x: 0, z: 0 };
    for (const ang of search.preferredAnglesDeg) {
        if (ang < pos.angleRangeDeg.min || ang > pos.angleRangeDeg.max) continue;
        off.x = seed.x; off.z = seed.z;
        let v = null, T = NaN, speed = null;
        for (let k = 0; k < MOVING_SOLVER.iterations; k++) {
            const rel = { x: release.x - off.x, y: release.y, z: release.z - off.z };
            speed = solveSpeed(rel, ang, pos.speedRange, params, spin, search.bisectionIterations);
            if (speed === null) { v = null; break; }
            v = launchVelocity(rel, ang, speed);
            T = rimPlaneTime(release, v, params, spin);
            if (!Number.isFinite(T)) { v = null; break; }
            const o = track.offsetAt(T, { x: 0, z: 0 });
            const d = Math.hypot(o.x - off.x, o.z - off.z);
            off.x = o.x; off.z = o.z;
            if (d < MOVING_SOLVER.tolerance) break;
        }
        if (!v) continue;
        const result = simulateShot(release, v, { params, spin, track });
        if (result.made) return Object.freeze({ angleDeg: ang, speed, velocity: Object.freeze(v), arrival: T,
                                                offset: Object.freeze({ x: off.x, z: off.z }), result });
    }
    return null;
}

/**
 * Easy aim correction. @param {{x,y,z}} velocity player's launch velocity
 * @param {{ difficultyId: string, enabled?: boolean, release: {x,y,z}, params?: Object }} ctx
 * @returns {{ velocity: {x,y,z}, applied: boolean, reason: string, target?: {x,y,z} }}
 */
export function applyAimCorrection(velocity, ctx) {
    const out = v => ({ x: v.x, y: v.y, z: v.z });
    const k = aimCorrectionStrength(ctx.difficultyId, { enabled: ctx.enabled });
    if (!(k > 0)) return { velocity: out(velocity), applied: false, reason: 'off' };
    const sp = Math.hypot(velocity.x, velocity.y, velocity.z);
    if (!(sp > 0)) return { velocity: out(velocity), applied: false, reason: 'out-of-cone' };
    const ang = radToDeg(Math.atan2(velocity.y, Math.hypot(velocity.x, velocity.z)));
    const sStar = solveSpeed(ctx.release, ang, { min: sp * 0.5, max: sp * 1.5 }, ctx.params, ctx.spin);
    if (sStar === null) return { velocity: out(velocity), applied: false, reason: 'unsolvable' };
    const t = launchVelocity(ctx.release, ang, sStar);
    let az = radToDeg(Math.atan2(velocity.z, velocity.x) - Math.atan2(t.z, t.x));
    az = ((az % 360) + 540) % 360 - 180;
    if (Math.abs(az) > AIM_CORRECTION.captureAzimuthDeg || Math.abs(sp / sStar - 1) > AIM_CORRECTION.speedTolerance)
        return { velocity: out(velocity), applied: false, reason: 'out-of-cone', target: t };
    if (simulateShot(ctx.release, velocity, { params: ctx.params }).made) return { velocity: out(velocity), applied: false, reason: 'already-made', target: t };
    return { velocity: { x: velocity.x + k * (t.x - velocity.x), y: velocity.y + k * (t.y - velocity.y), z: velocity.z + k * (t.z - velocity.z) },
             applied: true, reason: 'applied', target: t };
}
