/* FunReminder Basketball V2 · immersive/shotError.js (Phase 19). Pure: no DOM, no Three.js, no clock, no randomness.
 *
 * Turns the release timing into the launch the shared physics then flies (the core stays authoritative: nothing here
 * moves the ball, aims it at the rim afterwards or decides a result). From the make solved at the REAL release point
 * (where the hands let go), the timing error (immersive/shotTiming.js launchError) changes:
 *   - the launch angle (early = flatter, late = higher),
 *   - the speed, so that the ball lands `along` metres short / long at the rim plane (measured with the core's own
 *     trajectoryError, a short free-flight replay, so the miss distance is physical and continuous),
 *   - the direction (a small yaw: a mistimed fadeaway drifts to the side it turns away from),
 *   - the body's momentum: a good shooter cancels the run / the drift back; the uncompensated fraction of the
 *     player's velocity at release is added to the ball.
 * A perfect release (n = 0) gives exactly the make (plus nothing).
 */
import { trajectoryError } from '../core/assist.js';

const DEG = Math.PI / 180;

/** rebuild a launch from a horizontal direction (unit x, z), elevation (rad) and speed */
function build(ux, uz, th, s) { const h = s * Math.cos(th); return { x: ux * h, y: s * Math.sin(th), z: uz * h }; }

/**
 * @param {{ make: {x,y,z}, point: {x,y,z}, error: { along: number, angleDeg: number, lateral: number, momentum: number },
 *           carrier?: { x: number, z: number }, params?: object, spin?: Function }} o
 * @returns {{ velocity: {x,y,z}, speedFactor: number, angleDeg: number, yawDeg: number, momentum: {x,z} }}
 */
export function shotVelocity(o) {
    const m = o.make, e = o.error, p = o.point;
    const c0 = o.carrier || { x: 0, z: 0 };
    if (!e.along && !e.angleDeg && !e.lateral && !(e.momentum && (c0.x || c0.z)))       // a perfect release: the make itself
        return { velocity: { x: m.x, y: m.y, z: m.z }, speedFactor: 1, angleDeg: 0, yawDeg: 0, momentum: { x: 0, z: 0 } };
    const hm = Math.hypot(m.x, m.z), s0 = Math.hypot(m.x, m.y, m.z);
    if (!(hm > 1e-6) || !(s0 > 1e-6)) return { velocity: { ...m }, speedFactor: 1, angleDeg: 0, yawDeg: 0, momentum: { x: 0, z: 0 } };
    const ux = m.x / hm, uz = m.z / hm, th0 = Math.atan2(m.y, hm);
    const th = th0 + (e.angleDeg || 0) * DEG;
    let s = s0;
    if (e.along || e.angleDeg) {
        // the along-error of the rebuilt launch, aimed straight at the rim from the same point (the core's measure)
        const rx = -p.x, rz = -p.z, rd = Math.hypot(rx, rz) || 1, ax = rx / rd, az = rz / rd;
        const err = (t, v) => trajectoryError(p, build(ax, az, t, v), o.params, o.spin);
        const e0 = err(th0, s0), e1 = err(th, s0), e2 = err(th, s0 * 1.01);
        const k = (e2 - e1) / (0.01 * s0);                              // m of carry per m/s
        if (Number.isFinite(e0) && Number.isFinite(e1) && Number.isFinite(k) && Math.abs(k) > 1e-3) s = s0 + ((e.along || 0) - (e1 - e0)) / k;
        else s = s0 * (1 + (e.along || 0) * 0.04);
        s = Math.max(s0 * 0.7, Math.min(s0 * 1.3, s));
    }
    let v = build(ux, uz, th, s);
    // lateral miss at the rim: a yaw about +y (positive lateral = toward +z of the shot's left-hand side)
    const dist = Math.hypot(p.x, p.z) || 1, yaw = (e.lateral || 0) / dist;
    if (yaw) { const c = Math.cos(yaw), sn = Math.sin(yaw), x = v.x * c - v.z * sn, z = v.x * sn + v.z * c; v = { x, y: v.y, z }; }
    const c = o.carrier || { x: 0, z: 0 }, k2 = e.momentum || 0;
    const mom = { x: (c.x || 0) * k2, z: (c.z || 0) * k2 };
    v = { x: v.x + mom.x, y: v.y, z: v.z + mom.z };
    return { velocity: v, speedFactor: s / s0, angleDeg: (th - th0) / DEG, yawDeg: yaw / DEG, momentum: mom };
}
