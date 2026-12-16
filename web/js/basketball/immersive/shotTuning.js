/* FunReminder Basketball V2 · immersive/shotTuning.js (Phase 19). Pure data: every number the Immersive 3D player
 * controller, the timing shot and the shot meter are tuned with, in ONE place (no DOM, no Three.js, no clock).
 *
 * Units: metres, seconds, milliseconds where the name says ms, radians unless the name says Deg.
 * These are starting values for playtesting (the brief's suggested ranges), not measured optima.
 */
import { LINES, COURT } from '../core/courtSpec.js';

const freeze = o => { for (const k of Object.keys(o)) if (o[k] && typeof o[k] === 'object') freeze(o[k]); return Object.freeze(o); };

/** player locomotion (immersive/playerMotion.js); speeds from the reference page */
export const MOVE = freeze({
    walkSpeed: 1.6,            // m/s, WASD
    sprintSpeed: 5.0,          // m/s, Shift + WASD (or the touch stick pushed past sprintStick)
    sprintStick: 0.85,         // touch stick deflection that sprints
    deadZone: 0.15,            // stick / key vector below this is no input
    accelRate: 3.0,            // 1/s: speed eases toward the target (frame-rate independent exponential)
    decelRate: 4.0,            // 1/s: easing from sprint to walk
    stopRate: 16,              // 1/s: on key-up, coast at most one short step (0.31 m from sprint)
    turnRate: 7.0,             // 1/s: heading eases toward the input direction
    stopBelow: 0.04,           // m/s: a glide under this with no input is a stop
    landBleed: 9,              // 1/s: a jump shot's glide after the landing (21.1: no slide without input)
    courtMargin: 0.35,         // m: the feet stay this far inside the court lines (the sidelines and baselines)
    idleBelow: 0.3,            // m/s: IDLE_DRIBBLE under this
    runAbove: 2.6,             // m/s: RUN_DRIBBLE above this (between: WALK_DRIBBLE)
    shotGlideRate: 2.2         // 1/s: speed bleed while a normal shot gathers (momentum kept, no dead stop)
});

/** Phase 20C. A drive starts on the normal shot input. Distances are at the gather.
 * Jump is the rig's hip rise, not a reach guarantee. Both finishes must pass its IK probe. */
export const DRIVE = freeze({
    rimOutSpeed: 4.5,                            // m/s down into the front of the rim
    dunk:  { near: 1.9, far: 4.1, speed: MOVE.runAbove, alignment: 0.85, jump: 1.17, contact: 0.56, offset: 0.04 },
    layup: { near: 1.5, far: 3.4, speed: 1.0, alignment: 0.65, jump: 0.90, contact: 0.44, offset: 0.60 },
    oneHandSpeed: 4.0, oneHandRise: 0.12,         // faster run-up adds hip rise for the one-hand finish; it flies on
                                                  // past the rim and falls from higher (20B-2, DeMinh)
    hangTwo: 0.18,                                // s: a two-hand dunk holds the rim, then drops from rest (20B-2)
    margin: 0.02, boardClear: 0.32,               // reach reserve and body clearance
    above: 0.01, layupHeight: 2.78,                 // dunk bottom above ring, layup ball centre
    gather: 0.42, extraAfter: 2.5, extraPerM: 0.05, recovery: 0.75,
    layupLaunch: { speedRange: { min: 1, max: 6 }, angleRangeDeg: { min: 25, max: 80 } },
    // Steeper arcs clear the near lip as it moves toward the shooter. On a
    // 5 m/s range, 18 bisections already resolve speed to within 0.00002 m/s.
    movingLayup: { startAtHoop: true, preferredAnglesDeg: [72, 76, 80, 68, 64], bisectionIterations: 18 }
});

/** Form F ("Form chuẩn (F)" of the reference page): its own timeline, seconds from the Space press */
export const FORM_F = freeze({
    gatherEnd: 0.35,           // ball from the dribble to the lower torso
    raiseEnd: 0.68,            // up to the set point by the right forehead
    extendEnd: 0.88,           // legs and shooting arm extend
    takeoff: 0.74,
    release: 0.88,             // the ball leaves the fingertips (the meter's ideal)
    followEnd: 1.04,           // wrist snap / follow-through
    armsDown: [1.9, 2.4],      // relaxed arms come down
    end: 2.45,
    minRelease: 0.45,          // an extremely early release still shows a believable gather and push (s)
    /* jump height (m) and air time (s) by shot category; a moving shooter jumps a little higher and longer */
    jump: { free_throw: 0.04, two: 0.16, three: 0.24, deep: 0.3 },
    airTime: { free_throw: 0.32, two: 0.4, three: 0.44, deep: 0.48 },
    moveJump: 0.12, moveAir: 0.08, // added at full sprint
    deepFrom: 8.0              // m from the rim: a "deep three" (stronger leg drive)
});

/** the corrected turnaround fadeaway (procedural, immersive/playerRig.js): seconds from the Space press */
export const FADE = freeze({
    brakeMin: 0.10, brakeMax: 0.25,   // running only: the braking step before the turn (by speed)
    gather: 0.16,                     // ball to the chest (overlaps the start of the turn)
    turnStart: 0.06,                  // after the brake (s): the pivot starts while the ball is still coming in
    turnTime: 0.5,                    // s for a 180° turn (scaled by the turn's size, clamped below)
    turnTimeMin: 0.38, turnTimeMax: 0.66,
    takeoffAt: 0.55,                  // fraction of the turn: the jump starts before the body has finished rotating
    releaseAfterTurn: 0.05,           // s after the body faces the basket
    airTime: 0.6, jump: 0.34,
    backDistance: 0.9,                // m away from the basket during the air time
    leanBackDeg: 14,
    land: 0.18, recover: 0.6,         // landing compression and recovery (s)
    minTurnDeg: 90, maxTurnDeg: 180  // front half squares up on the floor, back half turns through takeoff
});

/** Phase 20C. Predicted lateral travel for the feet clearance check, in metres.
 * The rig gets the remaining space separately, including in a blocked corner. */
export const FACE = freeze({
    ramp: 0.75, arcBuffer: 0.75, drift: [0.78, 0.48, 0.20], tieRad: 5 * Math.PI / 180,
    turnMin: 0.22, turnMax: 0.36, takeoffAt: 0.50, releaseAfterTurn: 0.04, releasePerLevel: 0.04,
    airTime: 0.50, airPerLevel: 0.06, land: 0.18, recover: 0.40, deepRecover: 0.20,
    windows: { standing: 0.55, walking: 0.45, running: 0.35 }, lateralPerW: 0.05
});

/** the shot meter and the shared timing model (immersive/shotTiming.js) */
export const METER = freeze({
    idealFrac: 0.72,           // the ideal release sits at this height of the bar
    holdLead: 0.06,            // s before the release pose: if Space is still held, the motion eases down ...
    holdRate: 0.3,             // ... to this fraction of its speed (never frozen) until Space comes up
    catchUp: 1.8,              // after a late release the rest of the motion plays this much faster ...
    catchUpMin: 0.03,          // ... but never in under this (s) and ...
    catchUpMax: 0.14,          // ... never longer than this (s) before the ball leaves the hands
    earlyRate: 2.4,            // an early release speeds the remaining motion up to this rate (bounded by FORM_F.minRelease)
    flashMs: 420               // the green flash after an Excellent release
});

/**
 * Green-window duration (ms, total width) for a STANDING normal shot by horizontal distance from the rim (m), on
 * Normal. Linear between anchors (no step at a category line). Brief: close 160–200, free throw 150–180, two 120–150,
 * three 90–120, deep three 65–90, logo 40–60, beyond half court 25–45, full court 15–30.
 */
export const WINDOW_MS = freeze([
    [0.0, 190], [1.6, 185], [LINES.freeThrowX, 165], [5.4, 136], [LINES.threePointRadius, 108], [7.6, 96],
    [8.6, 80], [10.4, 62], [COURT.halfCourtX, 50], [14.6, 36], [20.0, 27], [26.0, 20], [40.0, 18]
]);

/** normal shots on the move: the window shrinks smoothly with the speed at the gather */
export const MOVE_WINDOW = freeze({ walk: 0.9, run: 0.72, runSpeed: 3.2 });  // m/s at the running plateau for all styles
/** fadeaway multipliers on the distance window (standing / walking / running, by the speed at the gather) */
export const FADE_WINDOW = freeze({ standing: 0.45, walking: 0.35, running: 0.25 });
/** the court's difficulty setting scales every window (the same rule for every shot) */
export const DIFFICULTY_WINDOW = freeze({ easy: 1.4, normal: 1.0, hard: 0.75, realistic: 0.6 });
/** "Aim correction" (Easy / Normal / Hard, off by default): a wider window, and the shot counts as assisted */
export const ASSIST_WINDOW = 1.25;
/** never narrower than this (ms): hard, never technically impossible */
export const MIN_WINDOW_MS = 12;

/**
 * Release feedback by n = (release − ideal) / (window / 2). |n| ≤ 1 is inside the green window.
 */
export const FEEDBACK = freeze([
    { id: 'very_early', label: 'Very Early', below: -3.2 },
    { id: 'early', label: 'Early', below: -1.9 },
    { id: 'slightly_early', label: 'Slightly Early', below: -1 },
    { id: 'excellent', label: 'Excellent', below: 1 + 1e-9 },
    { id: 'slightly_late', label: 'Slightly Late', below: 1.9 },
    { id: 'late', label: 'Late', below: 3.2 },
    { id: 'very_late', label: 'Very Late', below: Infinity }
]);

/**
 * Timing error -> physical launch error (immersive/shotTiming.js launchError). w(n) = 0.75 n² inside the window
 * (0 at the centre, smooth), then 0.75 + 1.25 (|n| − 1) outside: continuous, no make/miss switch.
 *   along   signed miss at the rim plane along the aim (m): early = short (too little power), late = long
 *   angle   launch-angle offset (deg): early = flatter, late = higher
 *   momentum the share of the body's horizontal velocity NOT compensated (adds to the ball's velocity)
 *   lateral sideways miss (m) for a fadeaway (its rotation), in the direction of the turn
 */
export const ERROR = freeze({
    inside: 0.75, outside: 1.25,
    alongPerW: 0.09,           // m per unit of w: the window's edge is ~6.8 cm along the aim (a ball 12 cm, rim 22.5 cm)
    anglePerW: 1.2,            // deg per unit of w
    momentumPerW: 0.08, momentumMax: 0.6,
    fadeSensitivity: 1.15,     // a fadeaway's errors are larger for the same n (backward momentum, rotation)
    fadeLateralPerW: 0.05,
    maxW: 8                    // a capped error (a held-forever shot is still a shot, not a rocket)
});
