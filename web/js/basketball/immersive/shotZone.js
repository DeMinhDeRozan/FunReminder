/* FunReminder Basketball V2 · immersive/shotZone.js (Phase 19). Pure: no DOM, no Three.js, no clock.
 *
 * Where a shot is taken from, decided from the court geometry and the player's LEGAL TAKEOFF spot (the feet when the
 * shot is gathered), never from the hand's release point (a fadeaway travels ~1 m back in the air; the points are the
 * takeoff's). core/courtSpec.js lines: the three-point arc and corner segments decide two vs three; distance from the
 * rim (with no step at a line) decides the animation family and the difficulty.
 *
 *   free_throw  a normal, stationary shot from the free-throw spot (behind the line, inside its small circle)
 *   two         inside the arc (paint, baseline, elbows, mid-range, under the basket)
 *   three       beyond the arc, up to the logo zone (corners, wings, top, deep threes)
 *   logo        from the logo zone around half court
 *   full_court  beyond the logo zone (the far half, the opposite end)
 *
 * zoneId: the registered spot (core/positions.js) of the same category nearest to the takeoff, so per-spot stats keep
 * working with free movement (a left-wing three counts on "Left Wing Three") and old saved records stay valid.
 */
import { RIM, LINES, COURT, isBeyondThreePointLine } from '../core/courtSpec.js';
import { POSITIONS } from '../core/positions.js';
import { FACE } from './shotTuning.js';

export const ZONES = Object.freeze({
    freeThrowRadius: 0.5,          // m around the free-throw spot (x = LINES.freeThrowX, z = 0)
    freeThrowBehind: 0.12,         // m the feet may be in front of the line and still count (foot length / rounding)
    freeThrowStill: 0.3,           // m/s: a free throw is a set shot
    logoFrom: COURT.halfCourtX - 2.5,   // m from the rim: the logo zone starts (≈ 9.9 m, beyond any deep three)
    fullCourtFrom: COURT.halfCourtX + 3.0 // m from the rim: beyond the logo zone (≈ 15.4 m)
});

/** Smooth posture changes. Level 0 holds through the arc, level 2 starts at the logo line. */
export function faceLevel(distance) {
    const ramp = centre => {
        const t = Math.max(0, Math.min(1, (distance - centre + FACE.ramp) / (2 * FACE.ramp)));
        return t * t * (3 - 2 * t);
    };
    return ramp(LINES.threePointRadius + FACE.arcBuffer) + ramp(ZONES.logoFrom - FACE.ramp);
}

// Automatic faceaways use the eye angle. A manual fade squares the body to the rim directly.
export function rearRimAtPress(eye, heading, rim) {
    const dx = rim.x - eye.x, dz = rim.z - eye.z;
    const facing = dx || dz ? Math.atan2(dx, dz) : heading;
    const delta = Math.atan2(Math.sin(facing - heading), Math.cos(facing - heading));
    return Math.abs(delta) > Math.PI / 2 + 1e-12 ? { facing, delta } : null;
}

export function faceAtPress(spot, eye, heading, rim, area) {
    const rear = rearRimAtPress(eye, heading, rim);
    if (!rear) return null;
    const { facing, delta } = rear;
    const shortest = Math.abs(delta), distance = rimDistanceXZ(spot, rim);
    if (distance > ZONES.logoFrom) return null;

    // Ray distance to the first court edge. The locomotion area already excludes the foot margin.
    const edge = (p, v, lo, hi) => Math.abs(v) < 1e-12 ? Infinity : ((v > 0 ? hi : lo) - p) / v;
    const room = side => Math.max(0, Math.min(
        edge(spot.x, side * Math.cos(facing), area.minX, area.maxX),
        edge(spot.z, -side * Math.sin(facing), area.minZ, area.maxZ)));
    const space = { L: room(1), R: room(-1) };
    const roomDiff = space.R - space.L;
    const inward = roomDiff >= 0 ? 'R' : 'L';
    const tie = Math.PI - shortest <= FACE.tieRad + 1e-12;
    const shortSign = Math.sign(delta);
    const sign = tie && Math.abs(roomDiff) > 1e-12 ? Math.sign(roomDiff) : shortSign;
    // The opposite route must still finish facing the rim (e.g. 178° CW becomes 182° CCW).
    const amount = sign === shortSign ? shortest : 2 * Math.PI - shortest;
    const preferred = sign > 0 ? 'R' : 'L';
    const level = faceLevel(distance), i = Math.min(1, Math.floor(level));
    const drift = FACE.drift[i] + (FACE.drift[i + 1] - FACE.drift[i]) * (level - i);
    const lean = space[preferred] <= drift ? inward : preferred;
    return Object.freeze({ turn: Object.freeze({ sign, amount }), lean, leanBy: lean === preferred ? 'turn' : 'sideline',
                           room: space[lean], level, distance });
}

/** horizontal distance (m) from the rim centre */
export function rimDistanceXZ(p, rim = RIM.centre) { return Math.hypot(p.x - rim.x, p.z - rim.z); }

/**
 * @param {{x:number, z:number}} spot takeoff floor point
 * @param {{ speed?: number, style?: string }} [o] speed at the gather (m/s), shooting style ('normal' | 'fadeaway' | 'faceaway')
 * @returns {{ category: string, distance: number, beyondArc: boolean, deep: boolean, zoneId: string, freeThrow: boolean }}
 */
export function classifyShot(spot, o = {}) {
    const d = rimDistanceXZ(spot), beyond = isBeyondThreePointLine(spot);
    const style = o.style || 'normal', speed = Number(o.speed) || 0;
    let category;
    const ftDist = Math.hypot(spot.x - LINES.freeThrowX, spot.z);
    const ft = style === 'normal' && speed < ZONES.freeThrowStill && ftDist <= ZONES.freeThrowRadius &&
               spot.x >= LINES.freeThrowX - ZONES.freeThrowBehind;
    if (ft) category = 'free_throw';
    else if (!beyond) category = 'two';
    else if (d >= ZONES.fullCourtFrom) category = 'full_court';
    else if (d >= ZONES.logoFrom) category = 'logo';
    else category = 'three';
    return { category, distance: d, beyondArc: beyond, deep: category === 'three' && d >= 8.0, zoneId: zoneFor(spot, category), freeThrow: ft };
}

/** the registered spot of this category nearest to the floor point (stats key) */
export function zoneFor(spot, category) {
    let best = null, bd = Infinity;
    for (const p of POSITIONS) {
        if (p.category !== category) continue;
        const dd = Math.hypot(p.spot.x - spot.x, p.spot.z - spot.z);
        if (dd < bd) { bd = dd; best = p.id; }
    }
    return best;
}
