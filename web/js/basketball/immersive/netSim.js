/* FunReminder Basketball V2 · immersive/netSim.js (Phase 11). Pure ES module (no DOM, no Three.js, no clock): the
 * DRAWN net and the DRAWN rim wobble of the Immersive 3D court. Graphics only: nothing here feeds the shot, the
 * contacts, the result, stats or audio. The simulation of record stays core/physics.js + core/scoring.js (the net is
 * a damping volume there); this module only makes what is drawn react to the ball that the core moved.
 *
 * Net: a position-based (PBD) rope lattice after the reference page (../Comment/basketball-net.html, class Net):
 * diamond strands (rows alternate by half a mesh), a stretch limit two rows down (×1.02), an anti-collapse limit
 * between neighbours of a row (×0.55), gravity and damping. The top row is pinned to the hooks of the DRAWN rim
 * (Moving Hoop offset and wobble included). The ball (a kinematic sphere at the core's position, interpolated inside
 * the frame) pushes the strands it overlaps, so the net bulges locally where the ball goes through or brushes it.
 * Every node is kept within `maxDev` of its rest place in the hoop frame and in front of the board face, so the
 * drawing never strays far from the core's net volume (frustum of NET_MODEL) nor through the board.
 *
 * Rim: a damped torsion spring about the board-side bracket (an axis along z at the board face), kicked by the
 * angular impulse of each core rim contact (point, normal, approach speed), clamped to [minTilt, maxTilt] so the
 * drawn front edge moves at most ~1.4 cm away from the torus the core collides with, then it settles back to rest.
 *
 * Axes: core/courtSpec.js (y up, +x toward half court; the board face is at BACKBOARD.faceX < 0).
 */
import { RIM, BALL, BACKBOARD } from '../core/courtSpec.js';
import { NET_MODEL } from '../core/colliders.js';

export const NET_SIM = Object.freeze({
    hookDrop: 0.012,             // m: strands hang from hooks just under the bar
    thickness: 0.004,            // m: strand radius used against the ball
    damp: 0.9,                   // 1/s velocity damping
    gravity: 9.81,
    maxDev: 0.11,                // m: a node never leaves this ball around its rest place (hoop frame)
    boardGap: 0.005,             // m: nodes stay this far in front of the board face
    reach: 0.62                  // m: the ball only touches the net when its centre is this close to the net middle
});
/** reference-like rim spring (2π·8 rad/s, ζ 0.07); the impulse divisor and clamps are for the drawing only */
export const RIM_WOBBLE = Object.freeze({ w: 2 * Math.PI * 8, zeta: 0.07, inertia: 1.4, minTilt: -0.006, maxTilt: 0.03, impulseScale: 1 });
/** Phase 20D: breakaway rim spring under dunk hand loads (visual only; kick keeps RIM_WOBBLE unchanged) */
export const RIM_HANG = Object.freeze({
    wLoad: 2 * Math.PI * 9.0, zetaLoad: 0.58,
    wFree: 2 * Math.PI * 7.5, zetaFree: 0.086,
    minTilt: -0.038, maxTilt: 0.15, oneHandMax: 0.08, stopRestitution: 0.58, loadScale: 1.04
});
// A missed dunk still receives the ordinary ball kick. Limit the combined
// travel and damp the return as soon as the hands begin to pull away.
const RIM_SLAP = Object.freeze({
    ...RIM_HANG, loadScale: 0.40, maxTilt: 0.0235, minTilt: -0.006,
    wFree: 2 * Math.PI * 13, zetaFree: 0.68, stopRestitution: 0.1
});
/** Phase 20D: backboard & stanchion vibration driven by breakaway rim motion (visual only, m / rad) */
export const HOOP_SHAKE = Object.freeze({
    armTilt: RIM_WOBBLE.maxTilt + 0.002,         // only breakaway dunks shake the board/pole; ball kicks stay collider-exact
    boardW: 2 * Math.PI * 10.5, boardZeta: 0.14, boardDrive: 0.085, boardStatic: 0.038, maxBoardPitch: 0.011,
    boardXScale: 0.36, boardYScale: 0.42,
    poleW: 2 * Math.PI * 5.8, poleZeta: 0.18, poleDrive: 0.0095, poleStatic: 0.0042, maxPoleAngle: 0.00095
});

const PIVOT = Object.freeze({ x: BACKBOARD.faceX, y: RIM.centre.y, z: RIM.centre.z });
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

/** rim wobble: tilt (rad, + = front edge down) about the board-side axis */
export function createRimWobble(opts = {}) {
    const C = { ...RIM_WOBBLE, ...opts };
    const H = { ...RIM_HANG, ...opts.hang };
    const oneHand = { ...H, maxTilt: Math.min(H.maxTilt, H.oneHandMax) };
    const s = { tilt: 0, v: 0, spring: null, loaded: false };
    return {
        get tilt() { return s.tilt; },
        get speed() { return s.v; },
        get dunking() { return s.spring !== null; },
        /** a core rim contact: point (world, hoop offset removed), normal (rim -> ball), approach speed (m/s) */
        kick(point, normal, speed) {
            if (!point || !normal || !(speed > 0)) return;
            const J = BALL.mass * speed * C.impulseScale;               // impulse ON the rim: -normal · J
            const jx = -normal.x * J, jy = -normal.y * J;
            const rx = point.x - PIVOT.x, ry = point.y - PIVOT.y;
            // torque about +z; + tilt = front (+x) edge down = negative rotation about z
            const tz = rx * jy - ry * jx;
            s.v += -tz / C.inertia;
        },
        /** The rig reuses its load. Retain only the selected spring and phase flag. */
        hang(load, h) {
            if (!load || !load.point || !load.force || !(h > 0)) return;
            const rx = load.point.x - PIVOT.x, ry = load.point.y - PIVOT.y;
            const fx = load.force.x, fy = load.force.y;
            if (!Number.isFinite(rx) || !Number.isFinite(ry) || !Number.isFinite(fx) || !Number.isFinite(fy)) return;
            const tz = rx * fy - ry * fx;
            s.spring = load.outcome === 'rimOut' ? RIM_SLAP : load.hands === 1 ? oneHand : H;
            s.v += (-tz * s.spring.loadScale / C.inertia) * h;
            s.loaded = load.phase !== 'release';
        },
        step(h) {
            const spring = s.spring, loaded = s.loaded;
            s.loaded = false;
            const w = spring ? (loaded ? spring.wLoad : spring.wFree) : C.w;
            const z = spring ? (loaded ? spring.zetaLoad : spring.zetaFree) : C.zeta;
            const lo = spring ? spring.minTilt : C.minTilt;
            const hi = spring ? spring.maxTilt : C.maxTilt;
            const reb = spring ? spring.stopRestitution : 0.3;
            s.v += (-w * w * s.tilt - 2 * z * w * s.v) * h;
            s.tilt += s.v * h;
            if (s.tilt < lo) { s.tilt = lo; if (s.v < 0) s.v *= -reb; }
            if (s.tilt > hi) { s.tilt = hi; if (s.v > 0) s.v *= -reb; }
            if (spring && !loaded && Math.abs(s.tilt) < 1e-4 && Math.abs(s.v) < 1e-3) {
                s.spring = null;
                s.tilt = s.v = 0;
            }
        },
        reset() { s.tilt = 0; s.v = 0; s.spring = null; s.loaded = false; },
        get resting() { return Math.abs(s.tilt) < 1e-4 && Math.abs(s.v) < 1e-3; }
    };
}

/** Phase 20D: backboard & stanchion vibration driven by rim tilt velocity (pure, visual only). */
export function createHoopShake(opts = {}) {
    const scale = opts.scale === undefined ? 1 : Math.max(0, +opts.scale || 0);
    const poleOn = opts.pole !== false;
    const K = { ...HOOP_SHAKE, ...opts };
    let armed = false, prevTilt = 0;
    let bp = 0, bv = 0, pa = 0, pv = 0;
    return {
        get boardPitch() { return bp; },
        get boardX() { return bp * K.boardXScale; },
        get boardY() { return -bp * K.boardYScale; },
        get poleAngle() { return poleOn ? pa : 0; },
        get resting() { return !armed && bp === 0 && bv === 0 && pa === 0 && pv === 0; },
        step(dt, rimTilt) {
            const rt = Number.isFinite(rimTilt) ? rimTilt : 0;
            if (!(scale > 0)) { prevTilt = rt; return; }
            if (!armed && Math.abs(rt) >= K.armTilt) armed = true;
            if (!armed) { prevTilt = rt; return; }
            const d = Math.min(Math.max(dt || 0, 0), 0.1);
            const vRim = d > 1e-6 ? clamp((rt - prevTilt) / d, -8, 8) : 0;
            prevTilt = rt;
            // Fixed substeps keep the stiff 10.5 Hz board spring stable even at low frame rates
            const n = Math.max(1, Math.ceil(d * 240)), h = d / n;
            for (let i = 0; i < n; i++) {
                const bt = rt * K.boardStatic * scale;
                bv += (-K.boardW * K.boardW * (bp - bt) - 2 * K.boardZeta * K.boardW * bv + vRim * K.boardDrive * scale) * h;
                bp = clamp(bp + bv * h, -K.maxBoardPitch * scale, K.maxBoardPitch * scale);
                if (poleOn) {
                    const pt = rt * K.poleStatic * scale;
                    pv += (-K.poleW * K.poleW * (pa - pt) - 2 * K.poleZeta * K.poleW * pv + vRim * K.poleDrive * scale) * h;
                    pa = clamp(pa + pv * h, -K.maxPoleAngle * scale, K.maxPoleAngle * scale);
                }
            }
            if (Math.abs(rt) < 1e-4 && Math.abs(bp) < 2e-5 && Math.abs(bv) < 2e-4 && Math.abs(pa) < 5e-6 && Math.abs(pv) < 5e-5) {
                armed = false; bp = bv = pa = pv = 0;
            }
        },
        reset() { armed = false; prevTilt = 0; bp = bv = pa = pv = 0; }
    };
}

/** the drawn rim frame for a tilt and a hoop offset: centre, normal, radial axis e1 (x-ish) and e2 (= +z) */
export function rimFrame(tilt, off) {
    const ca = Math.cos(tilt), sa = Math.sin(tilt), ox = off ? off.x : 0, oz = off ? off.z : 0;
    const rx = RIM.centre.x - PIVOT.x, ry = RIM.centre.y - PIVOT.y;
    return {
        centre: { x: PIVOT.x + ox + rx * ca + ry * sa, y: PIVOT.y - rx * sa + ry * ca, z: PIVOT.z + oz },
        normal: { x: sa, y: ca, z: 0 },
        e1: { x: ca, y: -sa, z: 0 },
        pivot: { x: PIVOT.x + ox, y: PIVOT.y, z: PIVOT.z + oz }
    };
}
function ringPoint(F, phi, rad, drop, out) {
    const c = Math.cos(phi) * rad, s = Math.sin(phi) * rad;
    out.x = F.centre.x + F.e1.x * c - F.normal.x * drop;
    out.y = F.centre.y + F.e1.y * c - F.normal.y * drop;
    out.z = F.centre.z + s;
    return out;
}

/**
 * @param {{ cols?: number, rows?: number, iters?: number, step?: number, maxSteps?: number }} q  quality knobs
 */
export function createNetSim(q = {}) {
    const N = q.cols || 12, R = q.rows || 9, n = N * R;
    const iters = q.iters || 6, H = q.step || 1 / 480, maxSteps = q.maxSteps || 60;
    const whipScale = q.whip === undefined ? 1 : Math.max(0, +q.whip || 0);
    const topR = NET_MODEL.topRadius, botR = NET_MODEL.bottomRadius, L = NET_MODEL.depth;
    const x = new Float64Array(n * 3), v = new Float64Array(n * 3), xp = new Float64Array(n * 3);
    const touched = new Uint8Array(n);
    const rest = new Float64Array(n * 3);        // hoop frame (untilted, no offset): rest places
    const w = new Float64Array(n), phi = new Float64Array(n), rad = new Float64Array(n), drop = new Float64Array(n);
    const id = (r, i) => r * N + ((i % N) + N) % N;
    const F0 = rimFrame(0, null), tmp = { x: 0, y: 0, z: 0 };
    for (let r = 0; r < R; r++) for (let i = 0; i < N; i++) {
        const k = id(r, i), s = r / (R - 1);
        phi[k] = (i + 0.5 * (r & 1)) * 2 * Math.PI / N;
        rad[k] = topR + (botR - topR) * Math.pow(s, 0.75);
        drop[k] = NET_SIM.hookDrop + s * L;
        ringPoint(F0, phi[k], rad[k], drop[k], tmp);
        rest[k * 3] = tmp.x; rest[k * 3 + 1] = tmp.y; rest[k * 3 + 2] = tmp.z;
        w[k] = r === 0 ? 0 : 1;
    }
    x.set(rest);
    const ca = [], cb = [], cr = [], ct = [], ck = [], segs = [];
    const addC = (a, b, type, scale, stiff) => {
        const dx = x[b * 3] - x[a * 3], dy = x[b * 3 + 1] - x[a * 3 + 1], dz = x[b * 3 + 2] - x[a * 3 + 2];
        ca.push(a); cb.push(b); cr.push(Math.sqrt(dx * dx + dy * dy + dz * dz) * scale); ct.push(type); ck.push(stiff);
        return ca.length - 1;
    };
    for (let r = 0; r < R - 1; r++) for (let i = 0; i < N; i++) {
        const js = (r & 1) ? [i, i + 1] : [i - 1, i];
        for (const j of js) segs.push(addC(id(r, i), id(r + 1, j), 0, 1, 1));
    }
    for (let r = 0; r < R - 2; r++) for (let i = 0; i < N; i++) addC(id(r, i), id(r + 2, i), 1, 1.02, 0.9);
    for (let r = 1; r < R; r++) for (let i = 0; i < N; i++) addC(id(r, i), id(r, i + 1), 2, 0.55, 0.5);
    const CA = Int32Array.from(ca), CB = Int32Array.from(cb), CR = Float64Array.from(cr), CT = Int8Array.from(ct), CK = Float64Array.from(ck);
    const segA = Int32Array.from(segs.map(s => ca[s])), segB = Int32Array.from(segs.map(s => cb[s]));
    let acc = 0, touches = 0, frame = null, maxPush = 0, stepsLast = 0, lastTilt = 0;

    function solve() {
        for (let k = 0, m = CA.length; k < m; k++) {
            const a = CA[k], b = CB[k], wa = w[a], wb = w[b], W = wa + wb;
            if (W === 0) continue;
            const a3 = a * 3, b3 = b * 3;
            const dx = x[b3] - x[a3], dy = x[b3 + 1] - x[a3 + 1], dz = x[b3 + 2] - x[a3 + 2];
            const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
            if (d < 1e-9) continue;
            const rl = CR[k], type = CT[k];
            if (type === 1 && d <= rl) continue;
            if (type === 2 && d >= rl) continue;
            const s = CK[k] * (d - rl) / (W * d);
            x[a3] += dx * s * wa; x[a3 + 1] += dy * s * wa; x[a3 + 2] += dz * s * wa;
            x[b3] -= dx * s * wb; x[b3 + 1] -= dy * s * wb; x[b3 + 2] -= dz * s * wb;
        }
    }
    /** the ball (kinematic: the core decides where it is) pushes the strands it overlaps */
    function collide(b) {
        const R2 = BALL.radius + NET_SIM.thickness;
        let hit = false;
        for (let s = 0, m = segA.length; s < m; s++) {
            const a = segA[s], c = segB[s], a3 = a * 3, c3 = c * 3;
            const ax = x[a3], ay = x[a3 + 1], az = x[a3 + 2];
            const ex = x[c3] - ax, ey = x[c3 + 1] - ay, ez = x[c3 + 2] - az;
            const ee = ex * ex + ey * ey + ez * ez;
            let t = ee > 1e-12 ? ((b.x - ax) * ex + (b.y - ay) * ey + (b.z - az) * ez) / ee : 0;
            t = t < 0 ? 0 : t > 1 ? 1 : t;
            const dx = ax + ex * t - b.x, dy = ay + ey * t - b.y, dz = az + ez * t - b.z;
            const d2 = dx * dx + dy * dy + dz * dz;
            if (d2 >= R2 * R2) continue;
            const d = Math.sqrt(d2);
            if (d < 1e-9) continue;
            const nx = dx / d, ny = dy / d, nz = dz / d, u = 1 - t, wa = w[a], wc = w[c];
            const den = wa * u * u + wc * t * t;
            if (den <= 0) continue;
            const sc = (R2 - d) / den;
            x[a3] += sc * wa * u * nx; x[a3 + 1] += sc * wa * u * ny; x[a3 + 2] += sc * wa * u * nz;
            x[c3] += sc * wc * t * nx; x[c3 + 1] += sc * wc * t * ny; x[c3 + 2] += sc * wc * t * nz;
            touched[a] = 1; touched[c] = 1;
            if (R2 - d > maxPush) maxPush = R2 - d;
            hit = true;
        }
        return hit;
    }
    /** keep every node near its rest place (hoop frame) and in front of the board face */
    function limit(F) {
        const md = NET_SIM.maxDev, ca_ = F.e1.x, sa_ = F.normal.x, faceX = BACKBOARD.faceX + (F.pivot.x - PIVOT.x) + NET_SIM.boardGap;
        for (let k = N; k < n; k++) {
            const j = k * 3;
            // rest place of this node in the drawn frame: rotate the rest offset about the pivot by the tilt, then offset
            const rx = rest[j] - PIVOT.x, ry = rest[j + 1] - PIVOT.y;
            const px = F.pivot.x + rx * ca_ + ry * sa_, py = PIVOT.y - rx * sa_ + ry * ca_, pz = rest[j + 2] + (F.pivot.z - PIVOT.z);
            let dx = x[j] - px, dy = x[j + 1] - py, dz = x[j + 2] - pz;
            const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
            if (d > md) { const s = md / d; x[j] = px + dx * s; x[j + 1] = py + dy * s; x[j + 2] = pz + dz * s; }
            if (x[j] < faceX) x[j] = faceX;
        }
    }
    function pin(F) {
        for (let i = 0; i < N; i++) { ringPoint(F, phi[i], rad[i], drop[i], tmp); x[i * 3] = tmp.x; x[i * 3 + 1] = tmp.y; x[i * 3 + 2] = tmp.z; }
    }
    function substep(h, F, ball, whip, bvx, bvy, bvz) {
        pin(F);
        const damp = Math.exp(-NET_SIM.damp * h), g = NET_SIM.gravity;
        for (let k = N; k < n; k++) {
            const j = k * 3;
            xp[j] = x[j]; xp[j + 1] = x[j + 1]; xp[j + 2] = x[j + 2];
            v[j] *= damp; v[j + 1] = (v[j + 1] - g * h) * damp; v[j + 2] *= damp;
            x[j] += v[j] * h; x[j + 1] += v[j + 1] * h; x[j + 2] += v[j + 2] * h;
        }
        const mid = { x: F.centre.x - F.normal.x * L / 2, y: F.centre.y - F.normal.y * L / 2, z: F.centre.z };
        const near = ball && Math.hypot(ball.x - mid.x, ball.y - mid.y, ball.z - mid.z) < NET_SIM.reach;
        if (whip > 0 && near) touched.fill(0);
        let hit = false;
        for (let it = 0; it < iters; it++) {
            solve();
            if (near && collide(ball)) hit = true;
            limit(F);
        }
        const ih = 1 / h;
        for (let k = N; k < n; k++) {
            const j = k * 3;
            v[j] = (x[j] - xp[j]) * ih; v[j + 1] = (x[j + 1] - xp[j + 1]) * ih; v[j + 2] = (x[j + 2] - xp[j + 2]) * ih;
        }
        // Phase 20D: downward slam wake & skirt snap when the ball plunges through the net (visual only)
        if (near && whip > 0 && ball) {
            const wakeR = BALL.radius + 0.085, wakeR2 = wakeR * wakeR;
            const gain = clamp(whip * h * 48, 0, 0.55);
            const flare = whip * Math.min(9, Math.max(0, -bvy)) * h * 42;
            for (let k = N; k < n; k++) {
                const j = k * 3;
                const dx = x[j] - ball.x, dy = x[j + 1] - ball.y, dz = x[j + 2] - ball.z;
                const d2 = dx * dx + dy * dy + dz * dz;
                if (!touched[k] && d2 >= wakeR2) continue;
                const prox = touched[k] ? 1 : (1 - Math.sqrt(d2) / wakeR);
                const rowFrac = Math.floor(k / N) / (R - 1);
                const rx = x[j] - F.centre.x, rz = x[j + 2] - F.centre.z, rl = Math.hypot(rx, rz) || 1;
                const g2 = gain * prox;
                v[j] += (bvx * 0.35 - v[j]) * g2 * 0.4 + (rx / rl) * flare * prox * (0.45 + 0.95 * rowFrac);
                v[j + 1] += (bvy * 0.95 - v[j + 1]) * g2;
                v[j + 2] += (bvz * 0.35 - v[j + 2]) * g2 * 0.4 + (rz / rl) * flare * prox * (0.45 + 0.95 * rowFrac);
            }
        }
        if (hit) touches++;
    }
    return {
        cols: N, rows: R, nodes: n, step: H, maxSteps, iters,
        positions: x, segA, segB,
        /**
         * advance by real frame time dt. tilt / off: the drawn rim; ballFrom -> ballTo: where the drawn ball was at
         * the previous frame and is now (null when no ball is near). At most maxSteps fixed steps; the rest is dropped.
         */
        advance(dt, tilt, off, ballFrom, ballTo) {
            lastTilt = Number.isFinite(tilt) ? tilt : 0;
            frame = rimFrame(lastTilt, off);
            acc = Math.min(acc + Math.max(0, dt), H * maxSteps);
            const steps = Math.floor(acc / H + 1e-9);
            acc -= steps * H;
            let bvx = 0, bvy = 0, bvz = 0, whip = 0;
            if (ballFrom && ballTo && dt > 1e-6 && whipScale > 0) {
                bvx = (ballTo.x - ballFrom.x) / dt;
                bvy = (ballTo.y - ballFrom.y) / dt;
                bvz = (ballTo.z - ballFrom.z) / dt;
                const down = -bvy;
                const bySpeed = clamp((down - 5.2) / 3.8, 0, 1);
                const byDunk = down > 2.5 ? clamp((Math.abs(lastTilt) - RIM_WOBBLE.maxTilt) / 0.055, 0, 1) : 0;
                whip = Math.min(1, bySpeed + byDunk) * whipScale;
            }
            const b = { x: 0, y: 0, z: 0 };
            for (let i = 1; i <= steps; i++) {
                let ball = null;
                if (ballTo) {
                    const f = i / steps, a = ballFrom || ballTo;
                    b.x = a.x + (ballTo.x - a.x) * f; b.y = a.y + (ballTo.y - a.y) * f; b.z = a.z + (ballTo.z - a.z) * f;
                    ball = b;
                }
                substep(H, frame, ball, whip, bvx, bvy, bvz);
            }
            stepsLast = steps;
            if (!steps) pin(frame);
            return steps;
        },
        /** back to rest at the current rim (new court, reduced motion, rebuild) */
        reset(tilt = 0, off = null) {
            lastTilt = Number.isFinite(tilt) ? tilt : 0;
            const F = rimFrame(lastTilt, off);
            for (let k = 0; k < n; k++) { ringPoint(F, phi[k], rad[k], drop[k], tmp); x[k * 3] = tmp.x; x[k * 3 + 1] = tmp.y; x[k * 3 + 2] = tmp.z; }
            v.fill(0); acc = 0; maxPush = 0;
        },
        get tilt() { return lastTilt; },
        /** largest node speed (m/s): the net is still moving */
        energy() { let m = 0; for (let k = N; k < n; k++) { const j = k * 3; const s = v[j] * v[j] + v[j + 1] * v[j + 1] + v[j + 2] * v[j + 2]; if (s > m) m = s; } return Math.sqrt(m); },
        /** largest distance of a node from its rest place in the current frame (m) */
        deviation() {
            const F = frame || rimFrame(0, null);
            let m = 0;
            for (let k = N; k < n; k++) {
                const j = k * 3, rx = rest[j] - PIVOT.x, ry = rest[j + 1] - PIVOT.y;
                const px = F.pivot.x + rx * F.e1.x + ry * F.normal.x, py = PIVOT.y - rx * F.normal.x + ry * F.e1.x, pz = rest[j + 2] + (F.pivot.z - PIVOT.z);
                const d = Math.hypot(x[j] - px, x[j + 1] - py, x[j + 2] - pz); if (d > m) m = d;
            }
            return m;
        },
        /** top-row hook positions against the drawn ring (m): 0 when pinned */
        hookError() {
            const F = frame || rimFrame(0, null);
            let m = 0;
            for (let i = 0; i < N; i++) { ringPoint(F, phi[i], rad[i], drop[i], tmp); m = Math.max(m, Math.hypot(x[i * 3] - tmp.x, x[i * 3 + 1] - tmp.y, x[i * 3 + 2] - tmp.z)); }
            return m;
        },
        get touches() { return touches; },
        get maxPush() { return maxPush; },
        get stepsLast() { return stepsLast; }
    };
}
