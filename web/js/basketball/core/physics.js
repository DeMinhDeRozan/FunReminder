/* FunReminder Basketball V2 · core/physics.js
 * The one world-space ball simulation shared by Classic 2D and Immersive 3D (contract: BASKETBALL_V2_PROGRESS.md §14.2).
 *
 * Contract
 *  - Explicit state, mutated in place: step(state, world, dt, events) changes `state` and appends frozen,
 *    freshly allocated contact records to `events`. Nothing else is written; no per-step allocation except
 *    those records (module-level scratch never escapes; step is not re-entrant, JS is single-threaded).
 *  - Output depends only on (state, world, dt): no DOM, canvas, renderer, clock, randomness, storage or network.
 *    Transcendentals used: Math.sqrt, Math.exp (air spin damping, net damping), Math.sin/cos (quaternion).
 *  - Difficulty, preview and aim correction are NOT inputs: params reject unknown keys.
 *
 * Model (per fixed step, split into segments at each time of impact)
 *  1. contact pass: colliders within `contactSkin` of the ball are in contact. Approaching faster than
 *     `restingSpeed` -> impulse with restitution + Coulomb friction at the contact point (spin transfer, shell
 *     inertia). Otherwise -> supported: normal relative velocity removed, inward acceleration projected out.
 *  2. continuous sweep: earliest time of impact against every solid collider along the step's quadratic
 *     path (conservative advancement on the exact signed distance + bisection). Colliders already in contact
 *     are swept for a re-approach (gap shrinking by more than sweepSkin), which catches concave sliding.
 *  3. free flight to that time with RK4 (exact for constant gravity; quadratic drag + capped Magnus lift),
 *     quaternion rotation, air spin damping, net damping for the time spent inside, supported friction +
 *     rolling resistance.
 *  Ball sleeps only when supported by static colliders and slow for `sleep.time`.
 *
 * Pure module.
 */
import { vec3, clone, copy, set, addScaled, dot, cross, length, lengthSq, isFiniteVec, deepFreeze } from './units.js';
import { BALL, PHYSICS_DEFAULTS } from './courtSpec.js';
import { createCourtColliders, validateCollider, signedDistance, dampingVolumeContains } from './colliders.js';

/* ---------- parameters ---------- */

/** Numerical solver settings (not physical constants). */
export const SOLVER_DEFAULTS = deepFreeze({
    contactSkin: 1.5e-4,      // m: a collider this close counts as "in contact" at the start of a segment
    sweepSkin: 5e-5,          // m: the sweep stops this far from the surface (never inside it)
    restingSpeed: 0.05,       // m/s: slower normal approach = supported contact, not a bounce (> g·dt ≈ 0.041)
    releaseDistance: 1e-3,    // m: contact history is cleared beyond this gap (hysteresis)
    maxSegments: 16,          // impact segments per fixed step (overflow is counted in state.overflowSteps)
    contactIterations: 4,     // sequential impulse passes for simultaneous contacts
    sweepMinFraction: 1 / 64, // smallest conservative-advancement stride, as a fraction of the segment
    bisectionIterations: 60,
    netSamples: 8             // samples per segment to measure time spent inside a damping volume
});

/** Sleep thresholds (starting values). */
export const SLEEP_DEFAULTS = deepFreeze({ linearSpeed: 0.02, angularSpeed: 0.5, time: 0.25 });

function baseParams() {
    const D = PHYSICS_DEFAULTS, mat = m => ({ restitution: m.restitution, friction: m.friction });
    return {
        gravity: D.gravity,
        fixedTimestep: D.fixedTimestep,
        airDensity: D.airDensity,
        dragCoefficient: D.dragCoefficient,
        magnus: { liftPerSpinRatio: D.magnus.liftPerSpinRatio, maxLiftCoefficient: D.magnus.maxLiftCoefficient },
        airSpinDamping: D.airSpinDamping,
        rollingResistance: D.rollingResistance,
        ball: { radius: BALL.radius, mass: BALL.mass, inertiaFactor: BALL.inertiaFactor },
        contact: { floor: mat(D.contact.floor), rim: mat(D.contact.rim), backboard: mat(D.contact.backboard) },
        sleep: { ...SLEEP_DEFAULTS },
        solver: { ...SOLVER_DEFAULTS }
    };
}

function mergeStrict(target, src, path) {
    for (const k of Object.keys(src)) {
        if (!Object.prototype.hasOwnProperty.call(target, k)) throw new Error('Unknown physics parameter: ' + path + k);
        const sv = src[k], tv = target[k];
        if (tv && typeof tv === 'object') {
            if (!sv || typeof sv !== 'object') throw new Error('Physics parameter ' + path + k + ' must be an object');
            mergeStrict(tv, sv, path + k + '.');
        } else {
            if (typeof sv !== 'number' || !Number.isFinite(sv)) throw new Error('Physics parameter ' + path + k + ' must be a finite number');
            target[k] = sv;
        }
    }
}

/**
 * Frozen physics parameters derived from BALL and PHYSICS_DEFAULTS, with optional overrides (tests, tuning).
 * Unknown keys throw (so difficulty/preview/aim settings can never reach physics).
 * @param {Object} [overrides] @returns {Readonly<Object>}
 */
export function createPhysicsParams(overrides = {}) {
    const p = baseParams();
    mergeStrict(p, overrides || {}, '');
    const b = p.ball;
    const bad = [];
    if (!(p.gravity >= 0)) bad.push('gravity');
    if (!(p.fixedTimestep > 0)) bad.push('fixedTimestep');
    if (!(p.airDensity >= 0 && p.dragCoefficient >= 0 && p.airSpinDamping >= 0 && p.rollingResistance >= 0)) bad.push('air/rolling');
    if (!(b.radius > 0 && b.mass > 0 && b.inertiaFactor > 0 && b.inertiaFactor <= 1)) bad.push('ball');
    for (const k of Object.keys(p.contact)) { const m = p.contact[k]; if (!(m.restitution >= 0 && m.restitution <= 1 && m.friction >= 0)) bad.push('contact.' + k); }
    if (!(p.solver.sweepSkin > 0 && p.solver.contactSkin > p.solver.sweepSkin)) bad.push('solver skins');
    if (bad.length) throw new Error('Invalid physics parameters: ' + bad.join(', '));
    const area = Math.PI * b.radius * b.radius;
    p.derived = {
        area,
        dragK: 0.5 * p.airDensity * p.dragCoefficient * area / b.mass,   // drag accel = dragK·|v|·v
        liftK: 0.5 * p.airDensity * area / b.mass,                       // lift accel = liftK·C_L·|v|²
        inertia: b.inertiaFactor * b.mass * b.radius * b.radius
    };
    return deepFreeze(p);
}

/**
 * @param {Object} [params] params from createPhysicsParams (or an overrides object)
 * @param {Array<Object>} [colliders] defaults to createCourtColliders(); [] = isolated free flight.
 *   The array is copied; the collider objects are shared so the caller can move them.
 * @returns {{ params: Readonly<Object>, colliders: Object[] }}
 */
export function createWorld(params, colliders) {
    const P = params && params.derived ? params : createPhysicsParams(params || {});
    const list = (colliders === undefined ? createCourtColliders() : colliders).slice();
    const ids = new Set();
    for (const c of list) {
        const e = validateCollider(c);
        if (e.length) throw new Error('Invalid collider: ' + e.join('; '));
        if (ids.has(c.id)) throw new Error('Duplicate collider id: ' + c.id);
        ids.add(c.id);
        if (c.type !== 'dampingVolume' && !c.material && !P.contact[c.surface]) throw new Error('No material for collider ' + c.id);
        if (!c.velocity) c.velocity = vec3();
    }
    return { params: P, colliders: list };
}

/* ---------- state ---------- */

/**
 * New ball state. Inputs are cloned (frozen shooting positions and other balls are never aliased).
 * @param {{x,y,z}} position centre (m) @param {{x,y,z}} [velocity] @param {{x,y,z}} [angularVelocity] world frame, rad/s
 */
export function createBallState(position, velocity, angularVelocity) {
    if (!isFiniteVec(position)) throw new Error('createBallState: position must be a finite vector');
    if (velocity !== undefined && !isFiniteVec(velocity)) throw new Error('createBallState: bad velocity');
    if (angularVelocity !== undefined && !isFiniteVec(angularVelocity)) throw new Error('createBallState: bad angular velocity');
    return {
        p: clone(position),
        v: velocity ? clone(velocity) : vec3(),
        w: angularVelocity ? clone(angularVelocity) : vec3(),
        q: { x: 0, y: 0, z: 0, w: 1 },
        pPrev: clone(position),
        t: 0,
        sleeping: false,
        restTime: 0,
        contacts: Object.create(null),   // per-ball contact history: colliderId -> touching (boolean)
        overflowSteps: 0                 // steps that hit solver.maxSegments (should stay 0)
    };
}

/**
 * Copy a state's render-relevant values into caller-owned storage.
 * @param {Object} state @param {Object} [out] @returns {Object} out
 */
export function snapshot(state, out) {
    const o = out || {};
    o.p = copy(o.p || vec3(), state.p);
    o.v = copy(o.v || vec3(), state.v);
    o.w = copy(o.w || vec3(), state.w);
    const q = o.q || (o.q = { x: 0, y: 0, z: 0, w: 1 });
    q.x = state.q.x; q.y = state.q.y; q.z = state.q.z; q.w = state.q.w;
    o.pPrev = copy(o.pPrev || vec3(), state.pPrev);
    o.t = state.t; o.sleeping = state.sleeping; o.restTime = state.restTime;
    return o;
}

/* ---------- scratch (module-level, never escapes) ---------- */
const S = {
    p0: vec3(), v0: vec3(), a0: vec3(), pt: vec3(), n: vec3(), r: vec3(), vc: vec3(), vt: vec3(), tmp: vec3(),
    mag: vec3(), k1: vec3(), k2: vec3(), k3: vec3(), k4: vec3(), v2: vec3(), v3: vec3(), v4: vec3()
};
const within = [], dist = [], normals = [], fired = [];
const supIdx = [], supN = [], supForce = [], supJ0 = [];
let supCount = 0;
function ensureScratch(n) {
    while (normals.length < n) { normals.push(vec3()); supN.push(vec3()); within.push(0); dist.push(0); fired.push(0); supIdx.push(0); supForce.push(0); supJ0.push(0); }
}

/* ---------- forces ---------- */
/* external acceleration (gravity + drag + Magnus); with supports, the inward normal part is projected out */
function accel(P, v, w, out) {
    set(out, 0, -P.gravity, 0);
    const sp2 = lengthSq(v);
    if (sp2 > 0) {
        const sp = Math.sqrt(sp2), D = P.derived;
        if (D.dragK > 0) addScaled(out, out, v, -D.dragK * sp);
        if (D.liftK > 0) {
            cross(S.mag, w, v);                                  // ω × v: lift direction (backspin -> up)
            const cm = length(S.mag);                            // = |ω⊥|·|v|
            if (cm > 1e-12) {
                let cl = P.magnus.liftPerSpinRatio * (P.ball.radius * cm / sp2);   // spin ratio r|ω⊥|/|v|
                if (cl > P.magnus.maxLiftCoefficient) cl = P.magnus.maxLiftCoefficient;
                addScaled(out, out, S.mag, D.liftK * cl * sp2 / cm);
            }
        }
    }
    for (let it = 0; it < 4 && supCount > 0; it++) {
        let any = false;
        for (let j = 0; j < supCount; j++) {
            const an = dot(out, supN[j]);
            if (an < 0) { addScaled(out, out, supN[j], -an); any = true; }
        }
        if (!any) break;
    }
    return out;
}
/* same as accel() at the segment start, also recording the normal force each support carries */
function startAccel(P, v, w, out) {
    const keep = supCount; supCount = 0;
    accel(P, v, w, out);
    supCount = keep;
    for (let j = 0; j < supCount; j++) supForce[j] = 0;
    for (let it = 0; it < 4 && supCount > 0; it++) {
        let any = false;
        for (let j = 0; j < supCount; j++) {
            const an = dot(out, supN[j]);
            if (an < 0) { addScaled(out, out, supN[j], -an); supForce[j] -= an * P.ball.mass; any = true; }
        }
        if (!any) break;
    }
    return out;
}

/* RK4 free flight over h (ω held constant; acceleration does not depend on position). Exact for constant g. */
function integrateFree(P, st, h) {
    const v0 = copy(S.v0, st.v), w = st.w;
    accel(P, v0, w, S.k1);
    addScaled(S.v2, v0, S.k1, h / 2); accel(P, S.v2, w, S.k2);
    addScaled(S.v3, v0, S.k2, h / 2); accel(P, S.v3, w, S.k3);
    addScaled(S.v4, v0, S.k3, h);     accel(P, S.v4, w, S.k4);
    const c = h / 6;
    st.p.x += c * (v0.x + 2 * S.v2.x + 2 * S.v3.x + S.v4.x);
    st.p.y += c * (v0.y + 2 * S.v2.y + 2 * S.v3.y + S.v4.y);
    st.p.z += c * (v0.z + 2 * S.v2.z + 2 * S.v3.z + S.v4.z);
    st.v.x += c * (S.k1.x + 2 * S.k2.x + 2 * S.k3.x + S.k4.x);
    st.v.y += c * (S.k1.y + 2 * S.k2.y + 2 * S.k3.y + S.k4.y);
    st.v.z += c * (S.k1.z + 2 * S.k2.z + 2 * S.k3.z + S.k4.z);
}

/* q <- rotation(ω·h) ⊗ q, world-frame angular velocity, renormalised */
function rotate(q, w, h) {
    const wl = length(w), th = wl * h;
    if (!(th > 1e-15)) return;
    const s = Math.sin(th / 2) / wl, c = Math.cos(th / 2);
    const ax = w.x * s, ay = w.y * s, az = w.z * s;
    const x = c * q.x + ax * q.w + ay * q.z - az * q.y;
    const y = c * q.y - ax * q.z + ay * q.w + az * q.x;
    const z = c * q.z + ax * q.y - ay * q.x + az * q.w;
    const ww = c * q.w - ax * q.x - ay * q.y - az * q.z;
    const l = Math.sqrt(x * x + y * y + z * z + ww * ww);
    q.x = x / l; q.y = y / l; q.z = z / l; q.w = ww / l;
}

/* ---------- contact helpers ---------- */
function materialOf(P, c) { return c.material || P.contact[c.surface]; }

/* relative velocity of the ball's contact point (r = -R·n) w.r.t. the collider, into S.vc; returns normal part */
function contactVelocity(st, c, n, R) {
    set(S.r, -R * n.x, -R * n.y, -R * n.z);
    cross(S.vc, st.w, S.r);
    S.vc.x += st.v.x - c.velocity.x; S.vc.y += st.v.y - c.velocity.y; S.vc.z += st.v.z - c.velocity.z;
    return dot(S.vc, n);
}

/* tangential friction impulse toward sticking, at most `limit` (N·s). Uses S.r / S.vc. Returns |Jt|. */
function applyFriction(P, st, n, vn, limit) {
    addScaled(S.vt, S.vc, n, -vn);
    const vtl = length(S.vt);
    if (!(vtl > 1e-12) || !(limit > 0)) return 0;
    const m = P.ball.mass, k = P.ball.inertiaFactor;
    let j = vtl * m * k / (1 + k);                       // impulse that stops slip (shell: Δv_t = J(1+1/k)/m)
    if (j > limit) j = limit;
    const s = -j / vtl;                                  // Jt = s·vt
    addScaled(st.v, st.v, S.vt, s / m);
    cross(S.tmp, S.r, S.vt);                             // Δω = (r × Jt) / I
    addScaled(st.w, st.w, S.tmp, s / P.derived.inertia);
    return j;
}

function emit(events, kind, c, t, p, n, R, approach, tangential, impulse) {
    if (!events) return 0;
    events.push(Object.freeze({
        t, colliderId: c.id, surface: c.surface,
        point: Object.freeze(vec3(p.x - n.x * R, p.y - n.y * R, p.z - n.z * R)),
        normal: Object.freeze(vec3(n.x, n.y, n.z)),
        approachSpeed: approach, tangentialSpeed: tangential, impulse, kind
    }));
    return 1;
}

/* point of the ball centre relative to a collider that has moved for `tau` seconds since the step start */
function relPoint(out, p, c, tau) {
    out.x = p.x - c.velocity.x * tau; out.y = p.y - c.velocity.y * tau; out.z = p.z - c.velocity.z * tau;
    return out;
}

/* relative normal speeds up to this (m/s) are rounding noise of a resting contact, not separation */
const SEPARATING_EPS = 1e-9;

function contactPass(P, st, cols, t0, tau, events) {
    const R = P.ball.radius, m = P.ball.mass, sv = P.solver;
    let emitted = 0;
    supCount = 0;
    for (let i = 0; i < cols.length; i++) {
        const c = cols[i];
        within[i] = 0; fired[i] = 0;
        if (c.type === 'dampingVolume') continue;
        const d = signedDistance(c, relPoint(S.pt, st.p, c, tau), normals[i]) - R;
        dist[i] = d;
        if (d <= sv.contactSkin) {
            within[i] = 1;
            if (d < 0) addScaled(st.p, st.p, normals[i], -d);     // numerical push-out (sub-micrometre in practice)
        } else if (d > sv.releaseDistance && st.contacts[c.id]) st.contacts[c.id] = false;
    }
    // impacts, sequential impulses for simultaneous contacts
    for (let it = 0; it < sv.contactIterations; it++) {
        let any = false;
        for (let i = 0; i < cols.length; i++) {
            if (!within[i]) continue;
            const c = cols[i], n = normals[i];
            const vn = contactVelocity(st, c, n, R);
            if (vn >= -sv.restingSpeed) continue;
            any = true;
            const M = materialOf(P, c);
            addScaled(S.vt, S.vc, n, -vn);
            const vtl = length(S.vt);
            const jn = -(1 + M.restitution) * vn * m;
            addScaled(st.v, st.v, n, jn / m);
            const jt = applyFriction(P, st, n, vn, M.friction * jn);
            if (!fired[i]) {
                fired[i] = 1;
                emitted += emit(events, 'impact', c, t0 + tau, st.p, n, R, -vn, vtl, Math.sqrt(jn * jn + jt * jt));
            }
            st.contacts[c.id] = true;
        }
        if (!any) break;
    }
    // supports: slow inward (or zero) relative normal motion is removed (inelastic); inward acceleration is
    // projected out later. A contact that is really separating (relative vn above numerical noise) is left
    // alone, whatever its speed: it is neither a support nor a new contact event.
    for (let i = 0; i < cols.length; i++) {
        if (!within[i]) continue;
        const c = cols[i], n = normals[i];
        const vn = contactVelocity(st, c, n, R);            // relative to the (possibly moving) collider
        if (vn > SEPARATING_EPS) continue;
        addScaled(S.vt, S.vc, n, -vn);                      // pre-response slip of the contact point (spin + collider velocity)
        const vtl = length(S.vt);
        addScaled(st.v, st.v, n, -vn);
        supIdx[supCount] = i; copy(supN[supCount], n); supJ0[supCount] = vn < 0 ? -vn * m : 0; supCount++;
        if (!st.contacts[c.id] && !fired[i]) emitted += emit(events, 'contact', c, t0 + tau, st.p, n, R, vn < 0 ? -vn : 0, vtl, Math.abs(vn) * m);
        st.contacts[c.id] = true;
    }
    return emitted;
}

/* earliest time s in (0, rem] at which the gap to collider c drops to `thr` (or Infinity). The start gap is
   always > thr. Colliders already in contact are swept too, with thr = gap0 - sweepSkin, so a ball sliding
   along a concave surface (inside of the ring) cannot run into it unnoticed. */
let swC = null, swTau = 0, swR = 0;
function sweepGap(s) {                                   // gap along the segment's quadratic path (no closures)
    const c = swC, u = c.velocity, p0 = S.p0, v0 = S.v0, a0 = S.a0, pt = S.pt, hs = 0.5 * s * s, tt = swTau + s;
    pt.x = p0.x + v0.x * s + a0.x * hs - u.x * tt;
    pt.y = p0.y + v0.y * s + a0.y * hs - u.y * tt;
    pt.z = p0.z + v0.z * s + a0.z * hs - u.z * tt;
    return signedDistance(c, pt, S.n) - swR;
}
function sweep(P, c, tau, rem, thr) {
    const sv = P.solver, u = c.velocity, v0 = S.v0, a0 = S.a0;
    swC = c; swTau = tau; swR = P.ball.radius;
    const sdAt = sweepGap;
    const rx = v0.x - u.x, ry = v0.y - u.y, rz = v0.z - u.z;
    const V = Math.sqrt(rx * rx + ry * ry + rz * rz) + length(a0) * rem + 1e-12;   // Lipschitz bound of d(s)
    let s = 0, d = sdAt(0);
    if (d - thr > V * rem) return Infinity;                                        // cannot reach this step
    const minStep = rem * sv.sweepMinFraction;
    for (let guard = 0; guard < 1 / sv.sweepMinFraction + 2; guard++) {
        let stride = (d - thr) / V;                                                // cannot cross thr sooner (Lipschitz)
        if (stride < minStep) stride = minStep;
        let sn = s + stride; if (sn > rem) sn = rem;
        const dn = sdAt(sn);
        if (dn <= thr) {
            let lo = s, hi = sn;
            for (let k = 0; k < sv.bisectionIterations && hi - lo > 1e-14; k++) {
                const mid = 0.5 * (lo + hi);
                if (sdAt(mid) <= thr) hi = mid; else lo = mid;
            }
            return hi;
        }
        if (sn >= rem) return Infinity;
        s = sn; d = dn;
    }
    return Infinity;
}

function netDamping(P, st, cols, tau, seg) {
    const ns = P.solver.netSamples, p0 = S.p0, v0 = S.v0, a0 = S.a0, pt = S.pt;
    for (let i = 0; i < cols.length; i++) {
        const c = cols[i];
        if (c.type !== 'dampingVolume' || !(c.linearDamping > 0)) continue;
        let inside = 0;
        for (let k = 0; k < ns; k++) {
            const s = (k + 0.5) / ns * seg, hs = 0.5 * s * s, tt = tau + s;
            pt.x = p0.x + v0.x * s + a0.x * hs - c.velocity.x * tt;
            pt.y = p0.y + v0.y * s + a0.y * hs - c.velocity.y * tt;
            pt.z = p0.z + v0.z * s + a0.z * hs - c.velocity.z * tt;
            if (dampingVolumeContains(c, pt)) inside++;
        }
        if (!inside) continue;
        const f = Math.exp(-c.linearDamping * seg * inside / ns), u = c.velocity;
        st.v.x = u.x + (st.v.x - u.x) * f; st.v.y = u.y + (st.v.y - u.y) * f; st.v.z = u.z + (st.v.z - u.z) * f;
    }
}

function supportFriction(P, st, cols, seg) {
    const R = P.ball.radius, m = P.ball.mass, k = P.ball.inertiaFactor;
    for (let j = 0; j < supCount; j++) {
        const c = cols[supIdx[j]], n = supN[j], M = materialOf(P, c);
        const N = supForce[j];
        const vn = contactVelocity(st, c, n, R);
        applyFriction(P, st, n, vn, M.friction * (N * seg + supJ0[j]));
        supJ0[j] = 0;
        const nm = N / m;
        if (!(nm > 0) || !(P.rollingResistance > 0)) continue;
        // rolling resistance: slows the centre's tangential motion and the matching spin together
        const u = c.velocity;
        set(S.tmp, st.v.x - u.x, st.v.y - u.y, st.v.z - u.z);
        addScaled(S.vt, S.tmp, n, -dot(S.tmp, n));
        const s = length(S.vt);
        if (s > 0) {
            const ds = Math.min(s, P.rollingResistance * nm * seg), f = (s - ds) / s;
            addScaled(st.v, st.v, S.vt, f - 1);
            const wn = dot(st.w, n);
            addScaled(S.tmp, st.w, n, -wn);                      // ω⊥
            addScaled(st.w, st.w, S.tmp, f - 1);
        }
        // torsional (pivot) spin about the normal decays at c_rr·(N/m)/(k·R)
        const wn = dot(st.w, n);
        if (wn !== 0) {
            const dw = Math.min(Math.abs(wn), P.rollingResistance * nm * seg / (k * R));
            addScaled(st.w, st.w, n, wn > 0 ? -dw : dw);
        }
    }
}

/**
 * Advance one ball by dt seconds (normally params.fixedTimestep). Mutates state; appends frozen contact
 * records ({ t, colliderId, surface, point, normal, approachSpeed, tangentialSpeed, impulse, kind }) to
 * `events` if given, in chronological order. pPrev = position at the start of this call.
 * @returns {number} number of events appended
 */
export function step(state, world, dt, events) {
    if (!(dt > 0) || !Number.isFinite(dt)) return 0;
    const P = world.params, cols = world.colliders, sv = P.solver;
    copy(state.pPrev, state.p);
    const t0 = state.t;
    if (state.sleeping) { state.t = t0 + dt; return 0; }
    ensureScratch(cols.length);
    let emitted = 0, tau = 0, segs = 0;
    while (tau < dt) {
        if (segs >= sv.maxSegments) { state.overflowSteps++; break; }
        const rem = dt - tau;
        emitted += contactPass(P, state, cols, t0, tau, events);
        startAccel(P, state.v, state.w, S.a0);
        copy(S.p0, state.p); copy(S.v0, state.v);
        let seg = rem, hit = -1;
        for (let i = 0; i < cols.length; i++) {
            const c = cols[i];
            if (c.type === 'dampingVolume') continue;
            let thr = sv.sweepSkin;
            if (within[i]) {                                   // in contact: only a re-approach counts
                const d0 = signedDistance(c, relPoint(S.pt, state.p, c, tau), S.n) - P.ball.radius;
                thr = d0 - sv.sweepSkin;
            }
            const s = sweep(P, c, tau, rem, thr);
            if (s < seg) { seg = s; hit = i; }
        }
        if (seg > 0) {
            integrateFree(P, state, seg);
            rotate(state.q, state.w, seg);
            if (P.airSpinDamping > 0) { const f = Math.exp(-P.airSpinDamping * seg); state.w.x *= f; state.w.y *= f; state.w.z *= f; }
            netDamping(P, state, cols, tau, seg);
            supportFriction(P, state, cols, seg);
        }
        tau = (hit < 0 || seg >= rem) ? dt : tau + seg;
        segs++;
    }
    // physical sleep: supported by static colliders and slow for sleep.time
    let staticSupport = supCount > 0;
    for (let j = 0; j < supCount && staticSupport; j++) { const u = cols[supIdx[j]].velocity; if (u.x || u.y || u.z) staticSupport = false; }
    if (staticSupport && length(state.v) < P.sleep.linearSpeed && length(state.w) < P.sleep.angularSpeed) {
        state.restTime += dt;
        if (state.restTime >= P.sleep.time) { state.sleeping = true; set(state.v, 0, 0, 0); set(state.w, 0, 0, 0); }
    } else state.restTime = 0;
    state.t = t0 + dt;
    return emitted;
}

/* ---------- fixed-step driver ---------- */
const OBS_EVENTS = [];

/**
 * @param {{ dt?: number, maxSubSteps?: number, maxFrameDt?: number }} [opts]
 * @returns {{ dt: number, accumulator: number, maxSubSteps: number, maxFrameDt: number, droppedTime: number }}
 */
export function createStepper(opts = {}) {
    const st = {
        dt: opts.dt ?? PHYSICS_DEFAULTS.fixedTimestep,
        accumulator: 0,
        maxSubSteps: opts.maxSubSteps ?? 24,
        maxFrameDt: opts.maxFrameDt ?? 0.25,
        droppedTime: 0
    };
    if (!(st.dt > 0) || !(Number.isInteger(st.maxSubSteps) && st.maxSubSteps > 0) || !(st.maxFrameDt > 0)) throw new Error('createStepper: bad options');
    return st;
}

/**
 * Feed real elapsed frame time (from the renderer; physics never reads a clock) and run whole fixed steps.
 * Time beyond maxFrameDt, and whole steps beyond maxSubSteps, are dropped (reported once each, not replayed:
 * below 1/(maxSubSteps·dt) FPS the game runs slower than real time instead of spiralling). The fractional
 * remainder is kept; alpha = remainder / dt in [0, 1) for render interpolation.
 * Optional `onStep(state, events, from, to)` is called after EVERY completed fixed step, in order, so a
 * consumer (scoring) sees each step's pPrev -> p and the records that step appended (events[from..to)).
 * When `events` is omitted but `onStep` is given, a scratch array is used and cleared after each callback.
 * If `onStep` returns exactly `false` the batch stops after that step (e.g. the consumer replaced the ball):
 * `steps` counts the steps actually run and the unused whole steps stay in the accumulator for the next call.
 * @returns {{ steps: number, alpha: number, dropped: number }}
 */
export function advance(stepper, state, world, frameDt, events, onStep) {
    const dt = stepper.dt;
    let f = (typeof frameDt === 'number' && frameDt > 0 && Number.isFinite(frameDt)) ? frameDt : 0;
    let dropped = 0;
    if (f > stepper.maxFrameDt) { dropped += f - stepper.maxFrameDt; f = stepper.maxFrameDt; }
    stepper.accumulator += f;
    let n = Math.floor(stepper.accumulator / dt + 1e-9);
    if (n > stepper.maxSubSteps) {
        const extra = n - stepper.maxSubSteps;
        dropped += extra * dt; stepper.accumulator -= extra * dt; n = stepper.maxSubSteps;
    }
    let ran = n;
    if (typeof onStep === 'function') {
        const ev = events || OBS_EVENTS;
        for (let i = 0; i < n; i++) {
            const from = ev.length;
            step(state, world, dt, ev);
            const keep = onStep(state, ev, from, ev.length);
            if (!events) ev.length = 0;
            if (keep === false) { ran = i + 1; break; }
        }
    } else for (let i = 0; i < n; i++) step(state, world, dt, events);
    stepper.accumulator -= ran * dt;
    if (stepper.accumulator < 0) stepper.accumulator = 0;          // float noise below 1e-9 steps
    let alpha = stepper.accumulator / dt;
    if (alpha >= 1) alpha = 1 - 1e-12;
    stepper.droppedTime += dropped;
    return { steps: ran, alpha, dropped };
}
