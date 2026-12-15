/* FunReminder Basketball V2 · core/colliders.js
 * Static/kinematic collision geometry in world coordinates (see courtSpec.js for the axes) and the exact
 * signed-distance narrow phase used by physics.js. No collision response here.
 *
 * Collider shapes (tagged union; every collider has { id, type, surface, velocity, material? }):
 *   plane          { point, normal }                          unit normal, solid side behind it
 *   box            { min, max }                               axis-aligned, world space; rounded edges/corners come
 *                                                             from the exact closest-point distance (no AABB shortcut)
 *   torus          { centre, axis, majorRadius, tubeRadius }  unit axis; majorRadius = centre -> tube centreline
 *   dampingVolume  { centre, depth, topRadius, bottomRadius, linearDamping }
 *                  vertical frustum hanging DOWN from `centre` (top centre); not a solid: it only damps velocity
 * `velocity` is the collider's kinematic (translational) velocity in m/s. Physics treats the collider as moving with
 * it during a step; the caller moves the pose between steps (pose += velocity · dt). Rotation is not modelled.
 * `material` { restitution, friction } is optional; physics falls back to params.contact[surface].
 *
 * Pure module: no browser globals, no clock, no randomness.
 */
import { vec3, clone, deepFreeze } from './units.js';
import { COURT, BACKBOARD, RIM, PHYSICS_DEFAULTS } from './courtSpec.js';

export const COLLIDER_TYPES = deepFreeze(['plane', 'box', 'torus', 'dampingVolume']);

/* ---------- modelling choices (not FIBA-specified; documented starting values) ---------- */
/** Net: a damping frustum under the ring. FIBA net length is 0.40–0.45 m; the bottom opening lets the ball through. */
export const NET_MODEL = deepFreeze({ depth: 0.40, topRadius: RIM.innerRadius, bottomRadius: 0.15 });
/** Optional padded support stanchion, 2.0 m behind the target baseline (outside the court), board height. */
export const SUPPORT_MODEL = deepFreeze({ behindBaseline: 2.0, depthX: 0.30, halfWidthZ: 0.30, height: BACKBOARD.topY });
/** Materials for optional geometry that PHYSICS_DEFAULTS.contact does not cover. */
export const EXTRA_MATERIALS = deepFreeze({
    wall: { restitution: 0.55, friction: 0.40 },
    pole: { restitution: 0.30, friction: 0.50 }   // padded
});

const mat = m => ({ restitution: m.restitution, friction: m.friction });

/**
 * Fresh, mutable colliders for the standard court (new objects on every call, so a moving hoop can
 * edit its own copy). Floor from COURT.floor, board from BACKBOARD.min/max, +y-axis rim torus from RIM.
 * @param {{ net?: boolean, support?: boolean, walls?: boolean, wallMargin?: number }} [opts]
 *   net (default true), support stanchion (default false), four run-off walls `wallMargin` m outside the
 *   court lines (default false, margin 2.0 m).
 * @returns {Array<Object>}
 */
export function createCourtColliders(opts = {}) {
    const { net = true, support = false, walls = false, wallMargin = 2.0 } = opts;
    const list = [
        { id: 'floor', type: 'plane', surface: 'floor', point: clone(COURT.floor.point), normal: clone(COURT.floor.normal),
          velocity: vec3() },
        { id: 'backboard', type: 'box', surface: 'backboard', min: clone(BACKBOARD.min), max: clone(BACKBOARD.max),
          velocity: vec3() },
        { id: 'rim', type: 'torus', surface: 'rim', centre: clone(RIM.centre), axis: vec3(0, 1, 0),
          majorRadius: RIM.majorRadius, tubeRadius: RIM.tubeRadius, velocity: vec3() }
    ];
    if (net) list.push({ id: 'net', type: 'dampingVolume', surface: 'net', centre: clone(RIM.centre),
        depth: NET_MODEL.depth, topRadius: NET_MODEL.topRadius, bottomRadius: NET_MODEL.bottomRadius,
        linearDamping: PHYSICS_DEFAULTS.net.linearDamping, velocity: vec3() });
    if (support) {
        const x1 = COURT.baselineX - SUPPORT_MODEL.behindBaseline;
        list.push({ id: 'support', type: 'box', surface: 'pole',
            min: vec3(x1 - SUPPORT_MODEL.depthX, 0, -SUPPORT_MODEL.halfWidthZ), max: vec3(x1, SUPPORT_MODEL.height, SUPPORT_MODEL.halfWidthZ),
            material: mat(EXTRA_MATERIALS.pole), velocity: vec3() });
    }
    if (walls) {
        const b = COURT.bounds, m = wallMargin, W = EXTRA_MATERIALS.wall;
        list.push(
            { id: 'wall_baseline', type: 'plane', surface: 'wall', point: vec3(b.minX - m, 0, 0), normal: vec3(1, 0, 0), material: mat(W), velocity: vec3() },
            { id: 'wall_far_baseline', type: 'plane', surface: 'wall', point: vec3(b.maxX + m, 0, 0), normal: vec3(-1, 0, 0), material: mat(W), velocity: vec3() },
            { id: 'wall_left', type: 'plane', surface: 'wall', point: vec3(0, 0, b.maxZ + m), normal: vec3(0, 0, -1), material: mat(W), velocity: vec3() },
            { id: 'wall_right', type: 'plane', surface: 'wall', point: vec3(0, 0, b.minZ - m), normal: vec3(0, 0, 1), material: mat(W), velocity: vec3() }
        );
    }
    return list;
}

const fin = v => typeof v === 'number' && Number.isFinite(v);
const finV = v => !!v && fin(v.x) && fin(v.y) && fin(v.z);
const unit = v => finV(v) && Math.abs(v.x * v.x + v.y * v.y + v.z * v.z - 1) < 1e-9;

/**
 * Shape checks for one collider. Returns a list of problems (empty = valid).
 * @param {Object} c @returns {string[]}
 */
export function validateCollider(c) {
    const e = [];
    if (!c || typeof c !== 'object') return ['collider is not an object'];
    const tag = (c.id || '?') + ': ';
    if (typeof c.id !== 'string' || !c.id) e.push(tag + 'missing id');
    if (typeof c.surface !== 'string' || !c.surface) e.push(tag + 'missing surface');
    if (!COLLIDER_TYPES.includes(c.type)) e.push(tag + 'unknown type ' + c.type);
    if (c.velocity !== undefined && !finV(c.velocity)) e.push(tag + 'bad velocity');
    if (c.material !== undefined && !(c.material && c.material.restitution >= 0 && c.material.restitution <= 1 && c.material.friction >= 0))
        e.push(tag + 'bad material');
    if (c.type === 'plane' && !(finV(c.point) && unit(c.normal))) e.push(tag + 'plane needs point + unit normal');
    if (c.type === 'box' && !(finV(c.min) && finV(c.max) && c.max.x > c.min.x && c.max.y > c.min.y && c.max.z > c.min.z)) e.push(tag + 'bad box');
    if (c.type === 'torus' && !(finV(c.centre) && unit(c.axis) && c.majorRadius > 0 && c.tubeRadius > 0 && c.tubeRadius < c.majorRadius)) e.push(tag + 'bad torus');
    if (c.type === 'dampingVolume' && !(finV(c.centre) && c.depth > 0 && c.topRadius > 0 && c.bottomRadius > 0 && c.linearDamping >= 0)) e.push(tag + 'bad damping volume');
    return e;
}

/**
 * Exact signed distance from point p to a solid collider's surface (negative inside) and the unit outward
 * normal at the closest surface point (written into outNormal). Damping volumes return +Infinity.
 * Allocation-free. Deterministic tie-breaks for interior/degenerate points.
 * @param {Object} c @param {{x:number,y:number,z:number}} p @param {{x:number,y:number,z:number}} outNormal @returns {number}
 */
export function signedDistance(c, p, outNormal) {
    const n = outNormal;
    switch (c.type) {
        case 'plane': {
            n.x = c.normal.x; n.y = c.normal.y; n.z = c.normal.z;
            return (p.x - c.point.x) * n.x + (p.y - c.point.y) * n.y + (p.z - c.point.z) * n.z;
        }
        case 'box': {
            const mn = c.min, mx = c.max;
            const cx = p.x < mn.x ? mn.x : p.x > mx.x ? mx.x : p.x;
            const cy = p.y < mn.y ? mn.y : p.y > mx.y ? mx.y : p.y;
            const cz = p.z < mn.z ? mn.z : p.z > mx.z ? mx.z : p.z;
            const dx = p.x - cx, dy = p.y - cy, dz = p.z - cz, d2 = dx * dx + dy * dy + dz * dz;
            if (d2 > 0) {                                  // outside: face, edge or corner region, all exact
                const d = Math.sqrt(d2);
                n.x = dx / d; n.y = dy / d; n.z = dz / d; return d;
            }
            // inside (or on the surface): nearest face, ties broken in the order -x +x -y +y -z +z
            let best = p.x - mn.x; n.x = -1; n.y = 0; n.z = 0;
            let f = mx.x - p.x; if (f < best) { best = f; n.x = 1; n.y = 0; n.z = 0; }
            f = p.y - mn.y; if (f < best) { best = f; n.x = 0; n.y = -1; n.z = 0; }
            f = mx.y - p.y; if (f < best) { best = f; n.x = 0; n.y = 1; n.z = 0; }
            f = p.z - mn.z; if (f < best) { best = f; n.x = 0; n.y = 0; n.z = -1; }
            f = mx.z - p.z; if (f < best) { best = f; n.x = 0; n.y = 0; n.z = 1; }
            return -best;
        }
        case 'torus': {
            const a = c.axis, lx = p.x - c.centre.x, ly = p.y - c.centre.y, lz = p.z - c.centre.z;
            const h = lx * a.x + ly * a.y + lz * a.z;
            let rx = lx - h * a.x, ry = ly - h * a.y, rz = lz - h * a.z;
            let rho = Math.sqrt(rx * rx + ry * ry + rz * rz);
            if (rho > 1e-12) { rx /= rho; ry /= rho; rz /= rho; }
            else {                                          // on the axis: every centreline point is equally far
                let ex = 1, ey = 0, ez = 0;
                if (Math.abs(a.x) > 0.9) { ex = 0; ey = 1; }
                const k = ex * a.x + ey * a.y + ez * a.z;
                rx = ex - k * a.x; ry = ey - k * a.y; rz = ez - k * a.z;
                const l = Math.sqrt(rx * rx + ry * ry + rz * rz); rx /= l; ry /= l; rz /= l; rho = 0;
            }
            const q = rho - c.majorRadius;                   // w = q·radial + h·axis
            const wx = q * rx + h * a.x, wy = q * ry + h * a.y, wz = q * rz + h * a.z;
            const d = Math.sqrt(wx * wx + wy * wy + wz * wz);
            if (d > 1e-15) { n.x = wx / d; n.y = wy / d; n.z = wz / d; }
            else { n.x = rx; n.y = ry; n.z = rz; }
            return d - c.tubeRadius;
        }
        default:
            n.x = 0; n.y = 1; n.z = 0;
            return Infinity;
    }
}

/**
 * True when point p is inside a damping volume (vertical frustum hanging below c.centre).
 * @param {Object} c @param {{x:number,y:number,z:number}} p @returns {boolean}
 */
export function dampingVolumeContains(c, p) {
    const h = c.centre.y - p.y;
    if (h < 0 || h > c.depth) return false;
    const r = c.topRadius + (c.bottomRadius - c.topRadius) * (h / c.depth);
    const dx = p.x - c.centre.x, dz = p.z - c.centre.z;
    return dx * dx + dz * dz <= r * r;
}
