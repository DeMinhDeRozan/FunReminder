/* FunReminder Basketball V2 · core/units.js
 * World units: metres (m), seconds (s), kilograms (kg). Angles in radians unless a name ends in "Deg".
 *
 * Vector representation (shared by every core module, Phase 02B physics included):
 *   a plain object { x, y, z } of finite numbers. Same field names as Three.js Vector3, so a renderer
 *   can copy values across without conversion, but no renderer type is ever imported here.
 *
 * Allocation rule: every vector operation that produces a vector writes into a caller-supplied `out`
 * and returns it. `out` may alias any input. Only vec3()/clone() allocate.
 *
 * Pure module: no browser globals, no clock, no randomness, no imports.
 */

/** @typedef {{ x: number, y: number, z: number }} Vec3 */

/** Below this length a vector is treated as zero (normalize returns the zero vector). */
export const EPSILON = 1e-9;

/** @param {number} [x] @param {number} [y] @param {number} [z] @returns {Vec3} */
export function vec3(x = 0, y = 0, z = 0) { return { x, y, z }; }

/** @param {Vec3} a @returns {Vec3} a new vector equal to a */
export function clone(a) { return { x: a.x, y: a.y, z: a.z }; }

/** @param {Vec3} out @param {number} x @param {number} y @param {number} z @returns {Vec3} */
export function set(out, x, y, z) { out.x = x; out.y = y; out.z = z; return out; }

/** @param {Vec3} out @param {Vec3} a @returns {Vec3} */
export function copy(out, a) { out.x = a.x; out.y = a.y; out.z = a.z; return out; }

/** out = a + b @param {Vec3} out @param {Vec3} a @param {Vec3} b @returns {Vec3} */
export function add(out, a, b) { out.x = a.x + b.x; out.y = a.y + b.y; out.z = a.z + b.z; return out; }

/** out = a - b @param {Vec3} out @param {Vec3} a @param {Vec3} b @returns {Vec3} */
export function sub(out, a, b) { out.x = a.x - b.x; out.y = a.y - b.y; out.z = a.z - b.z; return out; }

/** out = a * s @param {Vec3} out @param {Vec3} a @param {number} s @returns {Vec3} */
export function scale(out, a, s) { out.x = a.x * s; out.y = a.y * s; out.z = a.z * s; return out; }

/** out = a + b * s (the integration workhorse) @param {Vec3} out @param {Vec3} a @param {Vec3} b @param {number} s @returns {Vec3} */
export function addScaled(out, a, b, s) { out.x = a.x + b.x * s; out.y = a.y + b.y * s; out.z = a.z + b.z * s; return out; }

/** @param {Vec3} a @param {Vec3} b @returns {number} */
export function dot(a, b) { return a.x * b.x + a.y * b.y + a.z * b.z; }

/** out = a × b (right-handed). Safe when out aliases a or b. @param {Vec3} out @param {Vec3} a @param {Vec3} b @returns {Vec3} */
export function cross(out, a, b) {
    const x = a.y * b.z - a.z * b.y, y = a.z * b.x - a.x * b.z, z = a.x * b.y - a.y * b.x;
    out.x = x; out.y = y; out.z = z; return out;
}

/** @param {Vec3} a @returns {number} */
export function lengthSq(a) { return a.x * a.x + a.y * a.y + a.z * a.z; }

/** @param {Vec3} a @returns {number} */
export function length(a) { return Math.sqrt(a.x * a.x + a.y * a.y + a.z * a.z); }

/** @param {Vec3} a @param {Vec3} b @returns {number} */
export function distance(a, b) { const dx = a.x - b.x, dy = a.y - b.y, dz = a.z - b.z; return Math.sqrt(dx * dx + dy * dy + dz * dz); }

/** Distance on the floor plane (ignores y). @param {Vec3} a @param {Vec3} b @returns {number} */
export function horizontalDistance(a, b) { const dx = a.x - b.x, dz = a.z - b.z; return Math.sqrt(dx * dx + dz * dz); }

/**
 * out = a / |a|. A vector shorter than EPSILON (or non-finite) gives the zero vector, never NaN.
 * @param {Vec3} out @param {Vec3} a @returns {Vec3}
 */
export function normalize(out, a) {
    const len = Math.sqrt(a.x * a.x + a.y * a.y + a.z * a.z);
    if (!(len > EPSILON) || !Number.isFinite(len)) { out.x = 0; out.y = 0; out.z = 0; return out; }
    const k = 1 / len;
    out.x = a.x * k; out.y = a.y * k; out.z = a.z * k; return out;
}

/** @param {Vec3} a @returns {boolean} true when every component is a finite number */
export function isFiniteVec(a) { return !!a && Number.isFinite(a.x) && Number.isFinite(a.y) && Number.isFinite(a.z); }

/* ---------- scalars ---------- */

/** @param {number} v @param {number} lo @param {number} hi @returns {number} */
export function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }

/** @param {number} v @returns {number} v clamped to [0, 1] */
export function clamp01(v) { return v < 0 ? 0 : v > 1 ? 1 : v; }

/** Unclamped linear interpolation. @param {number} a @param {number} b @param {number} t @returns {number} */
export function lerp(a, b, t) { return a + (b - a) * t; }

/** t such that lerp(a, b, t) = v; 0 when a === b. @param {number} a @param {number} b @param {number} v @returns {number} */
export function inverseLerp(a, b, v) { return a === b ? 0 : (v - a) / (b - a); }

/**
 * Piecewise-linear interpolation through points sorted by ascending x; clamped to the end values outside.
 * @param {number} x @param {ReadonlyArray<{x: number, y: number}>} points @returns {number}
 */
export function piecewiseLinear(x, points) {
    const n = points.length;
    if (n === 0) return NaN;
    if (x <= points[0].x) return points[0].y;
    if (x >= points[n - 1].x) return points[n - 1].y;
    for (let i = 1; i < n; i++) {
        if (x <= points[i].x) {
            const a = points[i - 1], b = points[i];
            return lerp(a.y, b.y, inverseLerp(a.x, b.x, x));
        }
    }
    return points[n - 1].y;
}

/** @param {number} deg @returns {number} */
export function degToRad(deg) { return deg * Math.PI / 180; }

/** @param {number} rad @returns {number} */
export function radToDeg(rad) { return rad * 180 / Math.PI; }

/** Recursively Object.freeze a plain-data tree (used for shared config). @template T @param {T} o @returns {T} */
export function deepFreeze(o) {
    if (o && typeof o === 'object' && !Object.isFrozen(o)) {
        Object.freeze(o);
        for (const k of Object.keys(o)) deepFreeze(o[k]);
    }
    return o;
}
