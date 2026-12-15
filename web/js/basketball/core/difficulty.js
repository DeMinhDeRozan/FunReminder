/* FunReminder Basketball V2 · core/difficulty.js
 * Difficulty changes ONLY what the player is shown or explicitly opts into:
 *   - preview:      how much of the predicted trajectory is drawn (shorter with distance, see positions.js)
 *   - powerFeedback: how launch power is shown (Phase 10: a live meter at EVERY difficulty, the user's request;
 *                    powerTarget says whether the meter marks where the solved make sits)
 *   - aimCorrection: an optional, explicitly enabled, clearly labelled helper (Phase 13: Easy, Normal and Hard; never
 *     Realistic; OFF by default). Same strength on the three levels: the measured, tested Phase 04 value (0.5 of the
 *     way to the solved make, only inside AIM_CORRECTION's cone), so a level still differs by its preview only.
 * It never changes gravity, ball, rim, restitution, collision rules or any physical coefficient, and never
 * introduces randomness. The two features are independent: preview length is NOT a velocity correction.
 *
 * Pure module: no browser globals, no clock, no randomness.
 */
import { deepFreeze, clamp01 } from './units.js';
import { previewFractionForDistance } from './positions.js';

/**
 * @typedef {Object} DifficultyConfig
 * @property {string} id
 * @property {string} name
 * @property {{ enabled: boolean, scale: number }} preview
 *   shown fraction = clamp01(positionBaseFraction × scale) when enabled, else 0.
 *   "Fraction" = share of the predicted flight time from release to the rim, drawn from the release end.
 * @property {'numeric'|'meter'} powerFeedback  numeric = the meter reads "% of make", meter = plain %
 * @property {boolean} powerTarget  draw the make tick on the meter (never in Moving Hoop: the courts decide that)
 * @property {{ available: boolean, enabledByDefault: boolean, label: string, strength: number, validated: boolean }} aimCorrection
 *   strength is a 0..1 blend toward a solved make, applied only when available AND the player enabled it.
 *   Validated in Phase 02C (assist.js: capture cone azimuth 4°, speed 8 %, near-miss and boundary tests).
 */

/** @type {Readonly<Record<'easy'|'normal'|'hard'|'realistic', DifficultyConfig>>} */
export const DIFFICULTIES = deepFreeze({
    easy: {
        id: 'easy', name: 'Easy',
        preview: { enabled: true, scale: 1.5 },
        powerFeedback: 'numeric', powerTarget: true,
        aimCorrection: { available: true, enabledByDefault: false, label: 'Aim correction', strength: 0.5, validated: true }
    },
    normal: {
        id: 'normal', name: 'Normal',
        preview: { enabled: true, scale: 1.0 },
        powerFeedback: 'meter', powerTarget: true,
        aimCorrection: { available: true, enabledByDefault: false, label: 'Aim correction', strength: 0.5, validated: true }
    },
    hard: {
        id: 'hard', name: 'Hard',
        preview: { enabled: true, scale: 0.5 },
        powerFeedback: 'meter', powerTarget: true,
        aimCorrection: { available: true, enabledByDefault: false, label: 'Aim correction', strength: 0.5, validated: true }
    },
    realistic: {
        id: 'realistic', name: 'Realistic',
        preview: { enabled: false, scale: 0 },
        powerFeedback: 'meter', powerTarget: false,       // Phase 10: power is shown, but not where the make is
        aimCorrection: { available: false, enabledByDefault: false, label: '', strength: 0, validated: false }
    }
});

export const DIFFICULTY_IDS = deepFreeze(Object.keys(DIFFICULTIES));
export const DEFAULT_DIFFICULTY = 'normal';

/** @param {string} id @returns {DifficultyConfig} unknown ids fall back to Normal */
export function getDifficulty(id) {
    return (typeof id === 'string' && Object.hasOwn(DIFFICULTIES, id)) ? DIFFICULTIES[id] : DIFFICULTIES[DEFAULT_DIFFICULTY];
}

/**
 * Fraction of the predicted trajectory to draw.
 * @param {number | { distance: number }} positionOrDistance a ShootingPosition or a distance in metres
 * @param {string} difficultyId @returns {number} 0..1
 */
export function previewFraction(positionOrDistance, difficultyId) {
    const d = getDifficulty(difficultyId);
    if (!d.preview.enabled) return 0;
    const dist = typeof positionOrDistance === 'number' ? positionOrDistance : positionOrDistance.distance;
    return clamp01(previewFractionForDistance(dist) * d.preview.scale);
}

/**
 * Aim-correction strength to apply to a shot. 0 unless the difficulty offers it AND the player explicitly
 * enabled it. Realistic always returns 0 (Phase 13: Easy, Normal and Hard offer it).
 * @param {string} difficultyId @param {{ enabled?: boolean }} [opts] @returns {number} 0..1
 */
export function aimCorrectionStrength(difficultyId, opts = {}) {
    if (!(typeof difficultyId === 'string' && Object.hasOwn(DIFFICULTIES, difficultyId))) return 0;   // an unknown id never corrects
    const a = DIFFICULTIES[difficultyId].aimCorrection;
    return a.available && opts.enabled === true ? clamp01(a.strength) : 0;
}

/** @param {string} difficultyId @returns {'numeric'|'meter'} */
export function powerFeedback(difficultyId) { return getDifficulty(difficultyId).powerFeedback; }
/** @param {string} difficultyId @returns {boolean} the meter may mark the solved make's power */
export function powerTarget(difficultyId) { return getDifficulty(difficultyId).powerTarget === true; }
