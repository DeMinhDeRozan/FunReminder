// Shared test helpers (not a test file: the runner only picks *.test.mjs)
import assert from 'node:assert/strict';
import { POSITIONS } from '../../web/js/basketball/core/positions.js';
import { BACKBOARD, COURT } from '../../web/js/basketball/core/courtSpec.js';
import { aimDirection } from '../../web/js/basketball/core/assist.js';

export const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg ? msg + ': ' : ''}${a} != ${b} (tol ${tol})`);

/** Deterministic PRNG (mulberry32). */
export function rng(seed) {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6D2B79F5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}
export const range = (r, lo, hi) => lo + (hi - lo) * r();
export function unitVec(r) {
    const z = range(r, -1, 1), a = range(r, 0, 2 * Math.PI), s = Math.sqrt(1 - z * z);
    return { x: s * Math.cos(a), y: z, z: s * Math.sin(a) };
}

/** Total mechanical energy (J) of a ball state. */
export function energy(P, st) {
    const m = P.ball.mass, I = P.derived.inertia;
    const v2 = st.v.x ** 2 + st.v.y ** 2 + st.v.z ** 2, w2 = st.w.x ** 2 + st.w.y ** 2 + st.w.z ** 2;
    return 0.5 * m * v2 + 0.5 * I * w2 + m * P.gravity * st.p.y;
}

/* Independent reference distances (written separately from colliders.js) */
export function refTorusDist(p, centre, major) {         // distance from p to a +y-axis circle
    const lx = p.x - centre.x, ly = p.y - centre.y, lz = p.z - centre.z;
    return Math.hypot(Math.hypot(lx, lz) - major, ly);
}
export function refBoxDist(p, min, max) {                 // distance from p to a box (0 inside)
    const ax = Math.max(min.x - p.x, 0, p.x - max.x), ay = Math.max(min.y - p.y, 0, p.y - max.y), az = Math.max(min.z - p.z, 0, p.z - max.z);
    return Math.hypot(ax, ay, az);
}
export const stateJSON = st => JSON.stringify({ p: st.p, v: st.v, w: st.w, q: st.q, t: st.t, sleeping: st.sleeping });

/* Phase 04: one shot from Classic's reachable input envelope (see physics.tuning04.test.mjs). */
export function envelopeShot(rnd) {
    const pos = POSITIONS[Math.floor(rnd() * POSITIONS.length)];
    let rel;
    if (rnd() < 0.3) rel = { ...pos.release };
    else for (;;) {
        const x = range(rnd, BACKBOARD.max.x + 0.3, COURT.bounds.maxX), z = range(rnd, COURT.bounds.minZ, COURT.bounds.maxZ);
        if (Math.hypot(x, z) >= 1.2) { rel = { x, y: pos.releaseHeight, z }; break; }
    }
    const a = aimDirection(rel), sp = range(rnd, 2, 30), th = range(rnd, 25, 70) * Math.PI / 180;
    const az = (rnd() < 0.5 ? 0 : range(rnd, -10, 10)) * Math.PI / 180;
    const hx = a.x * Math.cos(az) - a.z * Math.sin(az), hz = a.x * Math.sin(az) + a.z * Math.cos(az);
    return { rel, v: { x: hx * sp * Math.cos(th), y: sp * Math.sin(th), z: hz * sp * Math.cos(th) },
        w: { x: range(rnd, -30, 30), y: range(rnd, -10, 10), z: range(rnd, -30, 30) } };
}

export const finiteState = s => [s.p, s.v, s.w].every(v => Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z)) &&
    Number.isFinite(s.q.x) && Number.isFinite(s.q.y) && Number.isFinite(s.q.z) && Number.isFinite(s.q.w);

