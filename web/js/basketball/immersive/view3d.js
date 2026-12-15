/* FunReminder Basketball V2 · immersive/view3d.js (Phase 07 follow-up). Pure ES module: no DOM, no Three.js.
 *
 * The player's view for the Immersive 3D court while getting ready / aiming. The camera is the shooter's eyes:
 * standing at the ball's release spot, a short step behind the release point (over the shooting hand), at a fixed
 * adult eye height that does NOT depend on the release height, looking along the horizontal line to the rim.
 * The ball is held in the lower foreground, in front of the eyes. Pitch and vertical field of view are solved so
 * that, top to bottom, the frame holds the top of the backboard (lifted toward the apex of the solved make, by
 * at most 10°) and the held ball near the bottom edge. The field of view is clamped; when the clamp bites
 * the ball stays framed and the top may clip (long heaves: the apex leaves the frame and comes back down).
 * World coordinates are core/courtSpec.js (+x toward half court, +z the shooter's left), so a left-wing view has
 * the basket to the right of straight ahead only through the true geometry, never a mirrored camera.
 */
import { RIM, BACKBOARD, BALL } from '../core/courtSpec.js';

export const VIEW3D = Object.freeze({
    eyeHeight: 1.75,      // m, adult eye height standing (independent of the release height)
    eyeBack: 1.0,         // m behind the release point, on the line away from the rim (the shooter's head)
    holdForward: 0.85,    // m in front of the eyes: the ball held at chest height in the foreground
    holdDrop: 0.36,       // m below the eyes
    topNdc: 0.9,          // where the top target sits (NDC, 1 = top edge)
    ballNdc: -0.8,        // where the bottom of the held ball sits (NDC, -1 = bottom edge)
    ballNdcMin: -0.95,    // close to the basket the ball may sink this low so the board top stays in frame
    minFovDeg: 40, maxFovDeg: 64,
    apexAboveBoardDeg: 10,  // the arc may lift the frame's top this far above the board top, no more (no fish-eye)
    liftTime: 0.12,       // s: drawn ball eases from the hold to the true simulated position after release
    gravity: 9.81
});

const DEG = Math.PI / 180;

/**
 * @param {{x,y,z}} release the actual release point (registered spot or where the ball came to rest)
 * @param {{x,y,z}} [velocity] the solved make from that point (frames its apex), optional
 * @returns {{ eye, hold, dir:{x,z}, pitchRad, fovDeg, rimDistance, aTop, aBall, target }}
 */
export function playerView(release, velocity) {
    const V = VIEW3D;
    let ux = RIM.centre.x - release.x, uz = RIM.centre.z - release.z;
    const d = Math.hypot(ux, uz);
    if (d > 1e-6) { ux /= d; uz /= d; } else { ux = -1; uz = 0; }
    const eye = { x: release.x - ux * V.eyeBack, y: V.eyeHeight, z: release.z - uz * V.eyeBack };
    const hold = { x: eye.x + ux * V.holdForward, y: V.eyeHeight - V.holdDrop, z: eye.z + uz * V.holdForward };
    // top target: board top (its centre line) or the apex of the solved make, whichever is higher in view
    const boardH = Math.hypot(BACKBOARD.max.x - eye.x, 0 - eye.z);
    let aTop = Math.atan2(BACKBOARD.max.y - V.eyeHeight, boardH);
    if (velocity && velocity.y > 0) {
        const tUp = velocity.y / V.gravity, apexY = release.y + velocity.y * tUp / 2;
        const ax = release.x + velocity.x * tUp, az = release.z + velocity.z * tUp;
        const aApex = Math.atan2(apexY + BALL.radius - V.eyeHeight, Math.max(0.5, Math.hypot(ax - eye.x, az - eye.z)));
        aTop = Math.max(aTop, Math.min(aApex, aTop + V.apexAboveBoardDeg * DEG));
    }
    const aBall = Math.atan2(hold.y - BALL.radius - V.eyeHeight, V.holdForward);
    // solve pitch p with tan(aTop - p) / tan(p - aBall) = topNdc / -ballNdc (monotonic in p on (aBall, aTop))
    const want = V.topNdc / -V.ballNdc;
    let lo = aBall + 1e-4, hi = aTop - 1e-4;
    for (let i = 0; i < 60; i++) {
        const p = (lo + hi) / 2, r = Math.tan(aTop - p) / Math.tan(p - aBall);
        if (r > want) lo = p; else hi = p;
    }
    let pitch = (lo + hi) / 2;
    let t = Math.tan(aTop - pitch) / V.topNdc;
    let fovDeg = 2 * Math.atan(t) / DEG;
    if (fovDeg > V.maxFovDeg || fovDeg < V.minFovDeg) {           // keep the ball framed, let the top clip
        fovDeg = Math.min(V.maxFovDeg, Math.max(V.minFovDeg, fovDeg));
        t = Math.tan(fovDeg * DEG / 2);
        pitch = aBall + Math.atan(-V.ballNdc * t);
        // Phase 08: very close to the basket (a retry from where the ball stopped) the board top would clip:
        // tilt up until it fits, letting the held ball sink toward the bottom edge (never below ballNdcMin)
        const fitTop = aTop - Math.atan(0.98 * t), lowest = aBall + Math.atan(-V.ballNdcMin * t);
        if (fitTop > pitch) pitch = Math.min(fitTop, lowest);
    }
    const target = { x: eye.x + ux * Math.cos(pitch), y: eye.y + Math.sin(pitch), z: eye.z + uz * Math.cos(pitch) };
    return Object.freeze({ eye: Object.freeze(eye), hold: Object.freeze(hold), dir: Object.freeze({ x: ux, z: uz }),
                           pitchRad: pitch, fovDeg, rimDistance: d, aTop, aBall, target: Object.freeze(target) });
}

/** NDC height of a world point seen from a view (for tests and framing checks), or NaN behind the eye */
export function ndcY(view, p) {
    const hx = p.x - view.eye.x, hz = p.z - view.eye.z, fwd = hx * view.dir.x + hz * view.dir.z;
    if (!(fwd > 1e-6)) return NaN;
    const a = Math.atan2(p.y - view.eye.y, fwd);
    return Math.tan(a - view.pitchRad) / Math.tan(view.fovDeg * DEG / 2);
}
