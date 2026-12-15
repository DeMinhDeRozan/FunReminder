/* FunReminder Basketball V2 · classic/aim.js (Phase 03). Pure ES module: no DOM, no clock, no randomness.
 *
 * Renderer-independent aiming for the Classic court (reusable by 3D later):
 *  - solveFrom(): the unassisted make from the ACTUAL release point (the registered spot, or the point where a
 *    missed ball came to rest). Uses assist.js (real step() + production scorer). Cached per release point.
 *  - launchFromPull(): drag gesture -> launch velocity. The pull is opposite to the launch; its direction is the
 *    elevation angle (clamped to the position's angleRangeDeg) and its length u = |pull| / maxPull (0..1) maps
 *    piecewise-linearly onto speed: u = PERFECT_PULL gives exactly the solved make speed, so "62 % of the
 *    maximum pull, along the solved angle" is the perfect shot (same contract as the old court and its tests).
 *    No assist is applied here; Easy aim correction is a separate, opt-in call made ONCE at release.
 *  - previewPath(): predicted path from a CLONED ball state using the production physics step() and world
 *    (collisions included), cut to `fraction` of the predicted release->rim time (difficulty.previewFraction).
 *    Cached while the inputs (release, velocity, fraction, world) are unchanged.
 */
import { createBallState, step } from '../core/physics.js';
import { solvePosition, solveSpeed, launchVelocity, simulateShot, applyAimCorrection, SOLVER_CONFIG, AIM_CORRECTION } from '../core/assist.js';
import { aimCorrectionStrength } from '../core/difficulty.js';
import { SCORING_GEOMETRY } from '../core/scoring.js';
import { RIM } from '../core/courtSpec.js';
import { clamp, degToRad, radToDeg } from '../core/units.js';

/* nearSlope (Phase 04 decision 3): local slope of the speed mapping at the perfect fraction, relative to the old
   piecewise-linear mapping (0.3 = 3.3x finer control there). Same endpoints, strictly increasing, no plateau. */
export const PULL = Object.freeze({ minPx: 16, perfect: 0.62, lowFactor: 0.6, highFactor: 1.3, nearSlope: 0.3 });
export const PREVIEW = Object.freeze({ maxTime: 6, sampleEvery: 2 });    // s; keep every 2nd 1/240 s step

const key = p => p.x + ',' + p.y + ',' + p.z;
const same = (a, b) => a.x === b.x && a.y === b.y && a.z === b.z;

/**
 * Make solution from a release point. Registered spot: solvePosition (validated inside speedRange).
 * Any other point: preferred angles inside the position's angleRangeDeg, wide speed bracket, replayed.
 * @returns {{ angleDeg, speed, velocity, made: boolean }} (made false = best-effort aim, no clean make found)
 */
export function createSolver(params, spin) {        // spin policy is bound to this cache (immutable)
    const cache = new Map();
    return function solveFrom(release, pos) {
        const k = pos.id + '|' + key(release);
        if (cache.has(k)) return cache.get(k);
        let sol = null;
        if (same(release, pos.release)) {
            const s = solvePosition(pos, params, spin);
            if (s) sol = { angleDeg: s.angleDeg, speed: s.speed, velocity: s.velocity, made: true };
        }
        if (!sol) {
            let fallback = null;
            for (const ang of SOLVER_CONFIG.preferredAnglesDeg) {
                if (ang < pos.angleRangeDeg.min || ang > pos.angleRangeDeg.max) continue;
                const speed = solveSpeed(release, ang, { min: 1, max: 30 }, params, spin);
                if (speed === null) continue;
                const velocity = launchVelocity(release, ang, speed);
                const cand = { angleDeg: ang, speed, velocity, made: false };
                if (simulateShot(release, velocity, { params, spin }).made) { sol = { ...cand, made: true }; break; }
                if (!fallback) fallback = cand;
            }
            if (!sol) sol = fallback || { angleDeg: 52, speed: pos.speedRange.min, velocity: launchVelocity(release, 52, pos.speedRange.min), made: false };
        }
        Object.freeze(sol.velocity); Object.freeze(sol);
        if (cache.size > 64) cache.clear();
        cache.set(k, sol);
        return sol;
    };
}

/** speed endpoints of the pull mapping for a solved make speed */
export function pullSpeedRange(sStar, range) {
    return { lo: Math.min(range.min, sStar * PULL.lowFactor), hi: Math.max(range.max, sStar * PULL.highFactor) };
}
/**
 * speed mapping for a pull fraction u (0..1): u = 0 -> low, u = perfect -> sStar, u = 1 -> high (unchanged endpoints).
 * Each side is a quadratic blend whose slope at the perfect point is nearSlope x the old linear slope:
 *   below: g(x) = a·x + (1-a)·(1-(1-x)²), above: h(x) = a·x + (1-a)·x², a = nearSlope, x in [0, 1].
 * g' = a + 2(1-a)(1-x) > 0 and h' = a + 2(1-a)x > 0: strictly increasing, continuous, no flat plateau, no snapping.
 */
export function speedForPull(u, sStar, range) {
    const { lo, hi } = pullSpeedRange(sStar, range), a = PULL.nearSlope;
    u = clamp(u, 0, 1);
    if (u <= PULL.perfect) {
        const x = u / PULL.perfect;
        return lo + (sStar - lo) * (a * x + (1 - a) * (1 - (1 - x) * (1 - x)));
    }
    const x = (u - PULL.perfect) / (1 - PULL.perfect);
    return sStar + (hi - sStar) * (a * x + (1 - a) * x * x);
}
/** power feedback from the ACTUAL launch speed: fraction of [low, high], where the solved make sits, % of the make speed */
export function launchPower(speed, sStar, range) {
    const { lo, hi } = pullSpeedRange(sStar, range);
    return { fraction: clamp((speed - lo) / (hi - lo), 0, 1), perfectFraction: (sStar - lo) / (hi - lo), pctOfMake: speed / sStar * 100 };
}

/**
 * @param {{ a: number, b: number }} launch launch-direction vector in screen px (a toward the rim, b up) = -pull
 * @param {number} maxPull px
 * @param {{ release, pos, solution }} ctx
 * @returns {null | { u, angleDeg, speed, velocity }} null when the pull is below PULL.minPx (cancel)
 */
export function launchFromPull(launch, maxPull, ctx) {
    const len = Math.hypot(launch.a, launch.b);
    if (!(len >= PULL.minPx)) return null;
    const u = Math.min(len, maxPull) / maxPull;
    const r = ctx.pos.angleRangeDeg;
    const angleDeg = clamp(radToDeg(Math.atan2(launch.b, launch.a)), r.min, r.max);
    const speed = speedForPull(u, ctx.solution.speed, ctx.pos.speedRange);
    return { u, angleDeg, speed, velocity: launchVelocity(ctx.release, angleDeg, speed),
             power: launchPower(speed, ctx.solution.speed, ctx.pos.speedRange) };
}

/** the pull (screen px, a toward rim / b up, i.e. the LAUNCH direction) that reproduces the solved make */
export function perfectLaunchVector(solution, maxPull) {
    const th = degToRad(solution.angleDeg), l = maxPull * PULL.perfect;
    return { a: Math.cos(th) * l, b: Math.sin(th) * l };
}

/** Aim correction (Phase 13: Easy, Normal, Hard; never Realistic), opt-in, applied once at release. Returns the velocity to launch. */
export function correctAtRelease(velocity, { difficultyId, enabled, release, params, spin }) {
    return applyAimCorrection(velocity, { difficultyId, enabled: enabled === true, release, params, spin });
}

/**
 * Horizontal angle (degrees) between a launch and a velocity that points at the make, as the shooter faces the rim.
 * + = to the shooter's RIGHT. Pure.
 */
export function aimErrorDeg(v, target) {
    const fl = Math.hypot(target.x, target.z), vl = Math.hypot(v.x, v.z);
    if (!(fl > 0) || !(vl > 0)) return 0;
    const fx = target.x / fl, fz = target.z / fl, rx = -fz, rz = fx;     // facing f, y up: right = (-f.z, 0, f.x)
    return radToDeg(Math.atan2(v.x * rx + v.z * rz, v.x * fx + v.z * fz));
}

/** Phase 13 aim bar range: half widths in degrees (Immersive left/right; Classic flatter/steeper) */
export const AIM_BAR = Object.freeze({ yawRangeDeg: 12, arcRangeDeg: 15 });

/**
 * Phase 13: what the aim bar shows for a launch, from the SAME correction call the release makes (so the bar, the
 * preview and the release agree). Pure.
 * @param {{x,y,z}} velocity the launch this pull makes now (court's own launch mapping)
 * @param {{ axis: 'yaw'|'arc', solution: { velocity: {x,y,z}, angleDeg: number }, angleDeg?: number, difficultyId: string,
 *           enabled: boolean, moving?: boolean, release, params?, spin? }} ctx
 * @returns {{ errDeg, rangeDeg, zoneDeg: number|null, inZone: boolean, correction: object|null }}
 *   correction: the correctAtRelease() result (null when correction is off, Realistic or Moving Hoop)
 */
export function aimReadout(velocity, ctx) {
    const yaw = ctx.axis !== 'arc';
    const errDeg = yaw ? aimErrorDeg(velocity, ctx.solution.velocity) : (ctx.angleDeg - ctx.solution.angleDeg);
    const can = ctx.enabled === true && !ctx.moving && aimCorrectionStrength(ctx.difficultyId, { enabled: true }) > 0;
    const correction = can ? correctAtRelease(velocity, { difficultyId: ctx.difficultyId, enabled: true, release: ctx.release, params: ctx.params, spin: ctx.spin }) : null;
    return { errDeg, rangeDeg: yaw ? AIM_BAR.yawRangeDeg : AIM_BAR.arcRangeDeg,
             zoneDeg: can && yaw ? AIM_CORRECTION.captureAzimuthDeg : null,
             inZone: !!(correction && correction.applied), correction };
}

/**
 * Preview cache bound to one world. path(release, velocity, fraction, track?) -> { points: [{x,y,z,t}], tRim, fraction }
 * Points are ball-centre positions from the production step() on a cloned state, up to fraction·tRim.
 * Moving Hoop (Phase 05): with a hoop `track` (core/movingHoop.js hoopTrack) the world's basket is posed at the
 * FUTURE pose of every step (shot time t -> hoop time t0 + t), exactly as the lifecycle will, and put back at the
 * release pose (t = 0) afterwards.
 */
export function createPreview(world, spin) {         // spin policy bound to this cache
    let last = null, lastKey = '';
    const stats = { computed: 0, hits: 0 };
    function path(release, velocity, fraction, track) {
        const k = key(release) + '|' + key(velocity) + '|' + fraction + '|' + (track ? track.t0 : '-');
        if (last && k === lastKey) { stats.hits++; return last; }
        stats.computed++;
        const out = { points: [], tRim: NaN, fraction };
        if (fraction > 0) {
            const s = createBallState(release, velocity, typeof spin === 'function' ? spin(velocity) : undefined), dt = world.params.fixedTimestep, Y = SCORING_GEOMETRY.planeY;
            const all = [{ x: s.p.x, y: s.p.y, z: s.p.z, t: 0 }];
            let tRim = NaN, firstFloor = NaN;
            const ev = [];
            for (let i = 1, n = Math.ceil(PREVIEW.maxTime / dt); i <= n; i++) {
                ev.length = 0;
                if (track) track.pose(world, s.t);
                step(s, world, dt, ev);
                if (i % PREVIEW.sampleEvery === 0) all.push({ x: s.p.x, y: s.p.y, z: s.p.z, t: s.t });
                if (s.v.y < 0 && s.pPrev.y > Y && s.p.y <= Y) { tRim = s.t; break; }
                if (isNaN(firstFloor) && ev.some(e => e.surface === 'floor')) firstFloor = s.t;
                if (!isNaN(firstFloor) || s.sleeping) break;
            }
            if (track) track.pose(world, 0);
            if (isNaN(tRim)) tRim = isNaN(firstFloor) ? s.t : firstFloor;   // never reaches the rim plane falling
            const tEnd = fraction * tRim;
            out.points = all.filter(p => p.t <= tEnd + 1e-9);
            out.tRim = tRim;
        }
        last = Object.freeze(out); lastKey = k;
        return last;
    }
    return { path, stats };
}

/** horizontal distance from a release point to the rim axis (for previewFraction) */
export function rimDistance(p) { return Math.hypot(p.x - RIM.centre.x, p.z - RIM.centre.z); }
