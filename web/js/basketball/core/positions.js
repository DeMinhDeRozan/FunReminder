/* FunReminder Basketball V2 · core/positions.js
 * Shooting position registry in world coordinates (see courtSpec.js for the axes: +z = shooter's LEFT).
 * Distances are DERIVED from coordinates. Nothing here depends on the viewport.
 *
 * speedRange / angleRangeDeg are STARTING values for the pull -> launch mapping (Phase 02C/03). They are
 * not proof that a shot is achievable: Phase 02C must verify every position with drag, without aim correction.
 *
 * Pure module: no browser globals, no clock, no randomness.
 */
import { vec3, deepFreeze, horizontalDistance, piecewiseLinear } from './units.js';
import { RIM, COURT, LINES, BACKBOARD, BALL, RELEASE_HEIGHTS, isInsideCourt, isBeyondThreePointLine, sideOfZ } from './courtSpec.js';

/** Standard basketball points. Logo and full court are ordinary threes (bonuses belong to later challenge rules). */
export const CATEGORIES = deepFreeze({
    free_throw: { points: 1, label: 'Free throw' },
    two:        { points: 2, label: 'Two-pointer' },
    three:      { points: 3, label: 'Three-pointer' },
    logo:       { points: 3, label: 'Logo shot' },
    full_court: { points: 3, label: 'Full-court shot' }
});

/** Starting launch configuration per category (m/s, degrees above horizontal). */
const LAUNCH = {
    free_throw: { speed: [5.5, 9.0],  angle: [25, 70] },
    two:        { speed: [5.5, 10.0], angle: [25, 70] },
    three:      { speed: [6.5, 11.5], angle: [25, 70] },
    logo:       { speed: [9.0, 16.0], angle: [25, 70] },
    full_court: { speed: [12.0, 24.0], angle: [25, 70] }
};

const WING = 6.90 / Math.SQRT2;           // 45° wing, 0.15 m behind the 6.75 m arc
const FULL_COURT_INSET = 0.30;            // stand just inside the opposite baseline
const CORNER_X = 0.50;                    // corner threes: 0.20 m outside the 6.60 m corner line, slightly in front of the rim

/* [id, English name, category, x, z, release height] — z > 0 is the shooter's left */
const DEFS = [
    ['ft',             'Free Throw',         'free_throw', LINES.freeThrowX, 0,                     RELEASE_HEIGHTS.setShot],
    ['elbow_left',     'Left Elbow',         'two',        LINES.freeThrowX, LINES.laneHalfWidth,   RELEASE_HEIGHTS.jumpShot],
    ['elbow_right',    'Right Elbow',        'two',        LINES.freeThrowX, -LINES.laneHalfWidth,  RELEASE_HEIGHTS.jumpShot],
    ['mid_range',      'Mid-range',          'two',        4.90,             0,                     RELEASE_HEIGHTS.jumpShot],
    ['three_top',      'Top of the Key Three', 'three',    6.90,             0,                     RELEASE_HEIGHTS.jumpShot],
    ['three_wing_left',  'Left Wing Three',  'three',      WING,             WING,                  RELEASE_HEIGHTS.jumpShot],
    ['three_wing_right', 'Right Wing Three', 'three',      WING,             -WING,                 RELEASE_HEIGHTS.jumpShot],
    ['three_corner_left',  'Left Corner Three',  'three',  CORNER_X,         6.80,                  RELEASE_HEIGHTS.jumpShot],
    ['three_corner_right', 'Right Corner Three', 'three',  CORNER_X,         -6.80,                 RELEASE_HEIGHTS.jumpShot],
    ['logo',           'Logo Shot',          'logo',       COURT.halfCourtX, 0,                     RELEASE_HEIGHTS.heave],
    ['full_court',     'Full Court',         'full_court', COURT.farBaselineX - FULL_COURT_INSET, 0, RELEASE_HEIGHTS.heave]
];

/** Distance anchors for the base trajectory preview (fraction of the predicted path that is shown). */
const PREVIEW_ANCHOR_IDS = [['ft', 1.00], ['mid_range', 0.75], ['three_top', 0.50], ['logo', 0.25], ['full_court', 0.10]];

const rimFloor = vec3(RIM.centre.x, 0, RIM.centre.z);

/** @type {ReadonlyArray<{x:number, y:number}>} (x = distance m, y = preview fraction) */
export const PREVIEW_ANCHORS = deepFreeze(PREVIEW_ANCHOR_IDS.map(([id, frac]) => {
    const d = DEFS.find(p => p[0] === id);
    return { x: horizontalDistance(vec3(d[3], 0, d[4]), rimFloor), y: frac, id };
}).sort((a, b) => a.x - b.x));

/**
 * Base preview fraction for a horizontal shooting distance (piecewise-linear, clamped).
 * @param {number} distance metres from the rim centre on the floor @returns {number} 0..1
 */
export function previewFractionForDistance(distance) { return piecewiseLinear(distance, PREVIEW_ANCHORS); }

/**
 * @typedef {Object} ShootingPosition
 * @property {string} id               stable id
 * @property {string} name             English display name
 * @property {keyof typeof CATEGORIES} category
 * @property {number} points           standard basketball points
 * @property {'left'|'right'|'centre'} side   shooter's view facing the basket
 * @property {{x:number,y:number,z:number}} spot      floor point (y = 0)
 * @property {number} releaseHeight    ball-centre height at release (m)
 * @property {{x:number,y:number,z:number}} release   release point (spot raised to releaseHeight; body offset ignored)
 * @property {number} distance         horizontal distance from the rim centre (m), derived
 * @property {{min:number,max:number}} speedRange      starting launch-speed range (m/s)
 * @property {{min:number,max:number}} angleRangeDeg   starting launch-angle range (degrees)
 * @property {number} previewBase      base preview fraction 0..1 before difficulty
 */

/** @type {ReadonlyArray<ShootingPosition>} */
export const POSITIONS = deepFreeze(DEFS.map(([id, name, category, x, z, h]) => {
    const spot = vec3(x, 0, z);
    const distance = horizontalDistance(spot, rimFloor);
    const L = LAUNCH[category];
    return {
        id, name, category, points: CATEGORIES[category].points, side: sideOfZ(z),
        spot, releaseHeight: h, release: vec3(x, h, z), distance,
        speedRange: { min: L.speed[0], max: L.speed[1] },
        angleRangeDeg: { min: L.angle[0], max: L.angle[1] },
        previewBase: previewFractionForDistance(distance)
    };
}));

/**
 * Phase 19 (Immersive 3D, free movement): a shooting position made where the player really is. Same shape as a
 * registered position (the solver, the lifecycle's points and the stats read it the same way); the category comes
 * from the caller (immersive/shotZone.js, from the court lines), the id names the registered spot whose zone it is in
 * (so the per-spot statistics keep their meaning and saved records stay valid).
 * @param {{x:number, z:number}} spot floor point (takeoff) @param {keyof typeof CATEGORIES} category
 * @param {{x:number,y:number,z:number}} release the real release point (hand) @param {string|null} id zone id
 * @returns {ShootingPosition}
 */
export function dynamicPosition(spot, category, release, id) {
    const L = LAUNCH[category];
    if (!L) throw new Error('dynamicPosition: unknown category ' + JSON.stringify(category));
    const s = vec3(spot.x, 0, spot.z), r = vec3(release.x, release.y, release.z), distance = horizontalDistance(s, rimFloor);
    return deepFreeze({
        id: id == null ? null : String(id), name: CATEGORIES[category].label, category, points: CATEGORIES[category].points,
        side: sideOfZ(s.z), spot: s, releaseHeight: r.y, release: r, distance,
        speedRange: { min: L.speed[0], max: L.speed[1] }, angleRangeDeg: { min: L.angle[0], max: L.angle[1] },
        previewBase: previewFractionForDistance(distance), dynamic: true
    });
}

export const POSITION_IDS = deepFreeze(POSITIONS.map(p => p.id));
export const DEFAULT_POSITION_ID = 'ft';

const BY_ID = new Map(POSITIONS.map(p => [p.id, p]));
/** @param {string} id @returns {ShootingPosition | undefined} */
export function getPosition(id) { return BY_ID.get(id); }

/**
 * Registry checks. Returns a list of problems (empty = valid).
 * @returns {string[]}
 */
export function validatePositions() {
    const e = [];
    if (new Set(POSITION_IDS).size !== POSITION_IDS.length) e.push('duplicate position id');
    for (const p of POSITIONS) {
        const tag = p.id + ': ';
        if (![p.spot.x, p.spot.y, p.spot.z, p.releaseHeight, p.distance].every(Number.isFinite)) e.push(tag + 'non-finite value');
        if (p.spot.y !== 0) e.push(tag + 'spot not on the floor');
        if (!isInsideCourt(p.spot)) e.push(tag + 'outside the court');
        if (!(p.spot.x > BACKBOARD.faceX + BALL.radius)) e.push(tag + 'not in front of the backboard');
        if (!(p.distance > RIM.majorRadius + BALL.radius)) e.push(tag + 'under the rim');
        if (!CATEGORIES[p.category] || p.points !== CATEGORIES[p.category].points) e.push(tag + 'bad category/points');
        const beyond = isBeyondThreePointLine(p.spot);
        if (p.points === 3 && !beyond) e.push(tag + 'three not beyond the arc');
        if (p.points === 2 && beyond) e.push(tag + 'two beyond the arc');
        if (p.category === 'free_throw' && Math.abs(p.spot.x - LINES.freeThrowX) > 1e-9) e.push(tag + 'free throw off the line');
        if (/_left$/.test(p.id) && p.side !== 'left') e.push(tag + 'named left but z <= 0');
        if (/_right$/.test(p.id) && p.side !== 'right') e.push(tag + 'named right but z >= 0');
        if (!(p.speedRange.min > 0 && p.speedRange.max > p.speedRange.min)) e.push(tag + 'bad speed range');
        if (!(p.angleRangeDeg.min > 0 && p.angleRangeDeg.max < 90 && p.angleRangeDeg.max > p.angleRangeDeg.min)) e.push(tag + 'bad angle range');
        if (!(p.previewBase >= 0 && p.previewBase <= 1)) e.push(tag + 'preview out of 0..1');
    }
    return e;
}
