/* FunReminder Basketball V2 · core/courtSpec.js
 * The one court + ball specification shared by every renderer (2D and 3D) and the future collision code.
 * SI units (m, s, kg). Physical data only: colours, themes, pixel sizes and camera settings belong to renderers.
 * Dimensions follow FIBA; physical coefficients are documented STARTING values for Phase 02B/04 tuning.
 *
 * COORDINATE SYSTEM (right-handed, y up, the same handedness as Three.js):
 *   origin  = floor point directly below the target rim centre
 *   +y      = up
 *   +x      = from the target rim toward half court (the shooter stands at x > 0)
 *   +z      = x × y. A shooter facing the target basket faces -x, so their RIGHT is (-x) × (+y) = -z.
 *             => +z is the shooter's LEFT, -z the shooter's RIGHT.
 *   Left/right position names are always from the shooter's view facing the target basket
 *   (the usual "left wing" / "right corner" convention): left => z > 0, right => z < 0.
 *
 * Pure module: no browser globals, no clock, no randomness.
 */
import { vec3, deepFreeze } from './units.js';

/** Unit axes, for renderers and tests. */
export const AXES = deepFreeze({
    up: vec3(0, 1, 0),
    towardHalfCourt: vec3(1, 0, 0),
    shooterLeft: vec3(0, 0, 1),           // = x × y = +z, the shooter's left when facing the basket (see header)
    shooterRight: vec3(0, 0, -1)
});

/* ---------- rim (target basket) ---------- */
const RIM_INNER_RADIUS = 0.225;          // FIBA ring inner diameter 450 mm
const RIM_TUBE_RADIUS = 0.009;           // ring bar 16–20 mm diameter -> ~9 mm radius
const RIM_TOP_HEIGHT = 3.05;             // FIBA: upper edge of the ring 3.05 m above the floor
const RIM_INNER_EDGE_TO_BOARD = 0.151;   // FIBA: inside edge of the ring to the backboard face

export const RIM = deepFreeze({
    innerRadius: RIM_INNER_RADIUS,                        // clear opening (what the ball must pass through)
    tubeRadius: RIM_TUBE_RADIUS,                          // radius of the ring bar (torus minor radius)
    majorRadius: RIM_INNER_RADIUS + RIM_TUBE_RADIUS,      // torus major radius: centre to bar centreline
    topHeight: RIM_TOP_HEIGHT,
    centre: vec3(0, RIM_TOP_HEIGHT - RIM_TUBE_RADIUS, 0), // torus centre (bar centreline plane)
    innerEdgeToBoard: RIM_INNER_EDGE_TO_BOARD
});

/* ---------- backboard ---------- */
const BOARD_FACE_X = -(RIM_INNER_RADIUS + RIM_INNER_EDGE_TO_BOARD);   // -0.376
const BOARD_THICKNESS = 0.03;                                          // collision/visual depth (starting value)
export const BACKBOARD = deepFreeze({
    width: 1.80,                 // along z
    height: 1.05,                // along y
    bottomY: 2.90,               // lower edge above the floor
    topY: 2.90 + 1.05,
    faceX: BOARD_FACE_X,         // the playing face, facing +x
    backX: BOARD_FACE_X - BOARD_THICKNESS,
    thickness: BOARD_THICKNESS,
    centreZ: 0,
    /** axis-aligned box, for later collider construction */
    min: vec3(BOARD_FACE_X - BOARD_THICKNESS, 2.90, -0.90),
    max: vec3(BOARD_FACE_X, 2.90 + 1.05, 0.90)
});

/* ---------- court ---------- */
const COURT_LENGTH = 28.0, COURT_WIDTH = 15.0;
const BOARD_FROM_BASELINE = 1.20;                                     // FIBA: board face 1.20 m inside the baseline
const BASELINE_X = BOARD_FACE_X - BOARD_FROM_BASELINE;                // -1.576
export const COURT = deepFreeze({
    length: COURT_LENGTH,
    width: COURT_WIDTH,
    baselineX: BASELINE_X,                                    // target end
    farBaselineX: BASELINE_X + COURT_LENGTH,                  // opposite baseline (full-court shots)
    halfCourtX: BASELINE_X + COURT_LENGTH / 2,                // centre line / logo
    sidelineZ: COURT_WIDTH / 2,                               // sidelines at z = ±7.5
    boardFromBaseline: BOARD_FROM_BASELINE,
    /** inclusive playing-area bounds on the floor plane */
    bounds: { minX: BASELINE_X, maxX: BASELINE_X + COURT_LENGTH, minZ: -COURT_WIDTH / 2, maxZ: COURT_WIDTH / 2 },
    /** floor plane: point + unit normal */
    floor: { point: vec3(0, 0, 0), normal: vec3(0, 1, 0) }
});

/* ---------- court lines (geometry only; drawing them is a renderer's job) ---------- */
const THREE_RADIUS = 6.75, CORNER_THREE = 6.60;
export const LINES = deepFreeze({
    freeThrowFromBaseline: 5.80,
    freeThrowX: BASELINE_X + 5.80,                            // 4.224 m from the rim centre
    laneHalfWidth: 2.45,                                      // restricted area 4.90 m wide
    threePointRadius: THREE_RADIUS,                           // arc, measured from the rim centre on the floor
    cornerThreeZ: CORNER_THREE,                               // straight corner segments at |z| = 6.60 (0.90 m from the sideline)
    cornerThreeEndX: Math.sqrt(THREE_RADIUS * THREE_RADIUS - CORNER_THREE * CORNER_THREE),  // where the arc meets them (≈1.415)
    centreCircleRadius: 1.80
});

/* ---------- ball (FIBA size 7) ---------- */
export const BALL = deepFreeze({
    radius: 0.12,                // circumference ≈ 0.754 m (spec 0.749–0.780)
    mass: 0.60,                  // kg (spec 0.567–0.650)
    inertiaFactor: 2 / 3         // I = k·m·r², thin spherical shell approximation
});

/* ---------- release heights (ball centre at release) ---------- */
export const RELEASE_HEIGHTS = deepFreeze({
    setShot: 2.20,               // free throw
    jumpShot: 2.40,              // twos and threes
    heave: 2.30                  // logo and full court
});

/* ---------- physics defaults: STARTING values, identical for every difficulty ---------- */
export const PHYSICS_DEFAULTS = deepFreeze({
    gravity: 9.81,                       // m/s², along -y
    fixedTimestep: 1 / 240,              // s
    airDensity: 1.2,                     // kg/m³
    dragCoefficient: 0.5,                // quadratic drag Cd (≈5.8 m/s² at 16 m/s with the ball above)
    magnus: { liftPerSpinRatio: 1.0, maxLiftCoefficient: 0.35 },   // C_L ≈ k·(rω/|v|), capped
    airSpinDamping: 0.05,                // 1/s, slow decay of ω in flight
    contact: {
        floor:     { restitution: 0.79, friction: 0.60 },   // Phase 04: 1.80 m drop → underside 1.053 m (FIBA 2026 Equipment §2.4: 1.035–1.085)
        rim:       { restitution: 0.60, friction: 0.30 },
        backboard: { restitution: 0.70, friction: 0.25 }
    },
    rollingResistance: 0.012,            // dimensionless coefficient (decel ≈ c·g while rolling)
    net: { linearDamping: 3.0 }          // 1/s inside the net volume; the net is not a rigid collider
});

/**
 * Internal consistency checks. Returns a list of problems (empty = consistent).
 * @returns {string[]}
 */
export function validateCourtSpec() {
    const e = [];
    const near = (a, b, tol = 1e-9) => Math.abs(a - b) <= tol;
    if (!near(RIM.majorRadius, RIM.innerRadius + RIM.tubeRadius)) e.push('rim major radius != inner + tube');
    if (!(RIM.majorRadius > RIM.innerRadius)) e.push('rim major radius must exceed inner radius');
    if (!near(RIM.centre.y + RIM.tubeRadius, RIM.topHeight)) e.push('rim centre height inconsistent with top height');
    if (!(BALL.radius < RIM.innerRadius)) e.push('ball does not fit through the rim');
    if (!near(BACKBOARD.faceX + RIM.innerRadius + RIM.innerEdgeToBoard, 0)) e.push('board face not 151 mm from the inner rim edge');
    if (!(BACKBOARD.faceX < -RIM.majorRadius - RIM.tubeRadius)) e.push('backboard intersects the rim');
    if (!(BACKBOARD.bottomY < RIM.topHeight && BACKBOARD.topY > RIM.topHeight)) e.push('rim height not within the board');
    if (!(COURT.baselineX < BACKBOARD.backX)) e.push('backboard outside the court');
    if (!near(COURT.farBaselineX - COURT.baselineX, COURT.length)) e.push('court length inconsistent');
    if (!near(COURT.halfCourtX - COURT.baselineX, COURT.length / 2)) e.push('half-court line inconsistent');
    if (!(LINES.cornerThreeZ < COURT.sidelineZ)) e.push('corner three outside the sideline');
    if (!(LINES.freeThrowX > RIM.majorRadius && LINES.freeThrowX < LINES.threePointRadius)) e.push('free-throw line out of range');
    for (const k of Object.keys(RELEASE_HEIGHTS)) if (!(RELEASE_HEIGHTS[k] > 0 && RELEASE_HEIGHTS[k] < RIM.topHeight)) e.push('release height ' + k + ' out of range');
    return e;
}

/**
 * True when a floor point lies inside the playing area (inclusive), optionally shrunk by `margin`.
 * @param {{x:number, z:number}} p @param {number} [margin] @returns {boolean}
 */
export function isInsideCourt(p, margin = 0) {
    const b = COURT.bounds;
    return p.x >= b.minX + margin && p.x <= b.maxX - margin && p.z >= b.minZ + margin && p.z <= b.maxZ - margin;
}

/**
 * True when a floor point is beyond (not on) the three-point line.
 * @param {{x:number, z:number}} p @returns {boolean}
 */
export function isBeyondThreePointLine(p) {
    if (p.x <= LINES.cornerThreeEndX) return Math.abs(p.z) > LINES.cornerThreeZ;
    return Math.hypot(p.x, p.z) > LINES.threePointRadius;
}

/**
 * Shooter-view side of a floor point: z > 0 is left, z < 0 is right (see header).
 * @param {number} z @param {number} [tol] @returns {'left'|'right'|'centre'}
 */
export function sideOfZ(z, tol = 1e-6) { return z > tol ? 'left' : z < -tol ? 'right' : 'centre'; }
