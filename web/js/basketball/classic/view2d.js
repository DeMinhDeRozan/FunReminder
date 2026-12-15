/* FunReminder Basketball V2 · classic/view2d.js (Phase 03). Pure ES module: no DOM, no clock.
 *
 * Side-view projection of the world-space court for the Classic Canvas 2D renderer.
 * The view plane is the vertical plane through the rim axis and the actual release point ("shot plane").
 *   u = horizontal distance along the plane from the rim axis toward the shooter (m), y = world height (m).
 *   Screen: the shooter is on the LEFT, the rim to the right, the backboard right of the rim (the old look).
 *   screen x = originX - u·k, screen y = floorY - y·k  (k px/m, the SAME scale on both axes, so a pull
 *   direction on screen is the launch direction in the plane and the 2D view never distorts distances).
 * Depth (distance from the plane) is not drawn: a ball deflected sideways by the rim is shown projected.
 */
import { RIM, BACKBOARD, BALL } from '../core/courtSpec.js';
import { NET_MODEL } from '../core/colliders.js';

/** Horizontal unit direction from the rim axis toward a release point, and the distance. */
export function shotPlane(release) {
    const dx = release.x - RIM.centre.x, dz = release.z - RIM.centre.z, d = Math.hypot(dx, dz);
    if (!(d > 1e-6)) return Object.freeze({ dx: 1, dz: 0, distance: 0 });
    return Object.freeze({ dx: dx / d, dz: dz / d, distance: d });
}

/** along-plane coordinate u of a world point */
export function planeU(plane, p) { return (p.x - RIM.centre.x) * plane.dx + (p.z - RIM.centre.z) * plane.dz; }

/** u range covered by the backboard box projected on the plane (its silhouette), and the slice if the plane cuts it */
export function boardInPlane(plane) {
    const xs = [BACKBOARD.min.x, BACKBOARD.max.x], zs = [BACKBOARD.min.z, BACKBOARD.max.z];
    let lo = Infinity, hi = -Infinity;
    for (const x of xs) for (const z of zs) {
        const u = (x - RIM.centre.x) * plane.dx + (z - RIM.centre.z) * plane.dz;
        lo = Math.min(lo, u); hi = Math.max(hi, u);
    }
    // slice: points rim + u·dir with x inside the board's x range and z inside its z range
    let sLo = -Infinity, sHi = Infinity;
    const clip = (d, c, mn, mx) => {             // c + u·d in [mn, mx]
        if (Math.abs(d) < 1e-12) { if (c < mn || c > mx) { sLo = 1; sHi = 0; } return; }
        let a = (mn - c) / d, b = (mx - c) / d; if (a > b) [a, b] = [b, a];
        sLo = Math.max(sLo, a); sHi = Math.min(sHi, b);
    };
    clip(plane.dx, RIM.centre.x, BACKBOARD.min.x, BACKBOARD.max.x);
    clip(plane.dz, RIM.centre.z, BACKBOARD.min.z, BACKBOARD.max.z);
    return { silhouette: { lo, hi }, slice: sLo <= sHi ? { lo: sLo, hi: sHi } : null,
             bottom: BACKBOARD.min.y, top: BACKBOARD.max.y };
}

export const VIEW_DEFAULTS = Object.freeze({
    behindRim: 1.15,      // m of court shown behind the rim axis (board + a little space)
    beyondShooter: 0.9,   // m shown behind the shooter
    minTop: 4.6,          // m of height always shown (board top is 3.95)
    padX: 10, padTop: 22, padBottom: 14,
    minBallPx: 6          // a full-court framing would draw the ball ~2 px: never smaller than this
});

/**
 * Camera for a stage of W×H CSS px. `frameDistance` = farthest shooting distance to keep in view (the
 * selected position, or the rest point if farther), so the zoom does not jump between shots.
 */
export function createCamera(plane, W, H, frameDistance, opts = {}) {
    const o = { ...VIEW_DEFAULTS, ...opts };
    const uMin = -o.behindRim, uMax = Math.max(frameDistance, 1) + o.beyondShooter;
    const top = Math.max(o.minTop, opts.top || 0);
    const availW = Math.max(1, W - 2 * o.padX), availH = Math.max(1, H - o.padTop - o.padBottom);
    const k = Math.min(availW / (uMax - uMin), availH / top);
    const originX = o.padX + (availW - (uMax - uMin) * k) / 2 + uMax * k;
    const floorY = H - o.padBottom;
    const ballPx = Math.max(BALL.radius * k, o.minBallPx);
    const cam = {
        plane, W, H, k, originX, floorY, ballPx,
        rimHalfPx: Math.max(RIM.majorRadius * k, ballPx * 1.6),     // drawn opening never narrower than the drawn ball
        uToX: u => originX - u * k,
        yToY: y => floorY - y * k,
        /** world point -> screen {x, y} */
        toScreen(p, out) { const r = out || {}; r.x = originX - planeU(plane, p) * k; r.y = floorY - p.y * k; return r; },
        /** screen vector (px) -> in-plane vector { a: toward the rim (m), b: up (m) } */
        screenToPlaneVec(sx, sy) { return { a: sx / k, b: -sy / k }; },
        rim: { x: originX, y: floorY - RIM.centre.y * k },
        net: { depthPx: NET_MODEL.depth * k, bottomHalfPx: NET_MODEL.bottomRadius * k }
    };
    return Object.freeze(cam);
}
