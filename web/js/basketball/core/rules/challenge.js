/* FunReminder Basketball V2 · core/rules/challenge.js (Phase 05). Pure ES module: no DOM, no clock, no network.
 *
 * Challenge: a simple local round of CHALLENGE.shots attempts. One attempt = one COMPLETED release: the single
 * shot:result of a release whose reason is not 'cancelled' or 'superseded' (those are ignored, and so is a second
 * result for a releaseId already counted). Score = the result's own `points` (the position point values the
 * lifecycle already applies: 0 for a miss). The round is over after the last attempt; results arriving after that
 * are ignored until restart(). State lives in memory only (no storage in this phase).
 */
export const CHALLENGE = Object.freeze({ shots: 10 });
const IGNORED = new Set(['cancelled', 'superseded']);

/** @param {{ shots?: number }} [opts] */
export function createChallengeRound(opts = {}) {
    const shots = opts.shots ?? CHALLENGE.shots;
    if (!(Number.isInteger(shots) && shots > 0)) throw new Error('createChallengeRound: shots must be a positive integer');
    let round = 0, attempts = 0, makes = 0, score = 0, perfect = 0, best = 0, counted = new Set(), log = [];
    const api = {
        shots,
        get round() { return round; },
        get attempts() { return attempts; },
        get makes() { return makes; },
        get score() { return score; },
        get perfect() { return perfect; },
        get remaining() { return shots - attempts; },
        get done() { return attempts >= shots; },
        get best() { return best; },
        get log() { return log.slice(); },
        /**
         * Count one shot:result payload. @returns {'counted'|'ignored'|'duplicate'|'done'}
         */
        record(p) {
            if (!p || typeof p !== 'object' || !Number.isFinite(p.releaseId)) return 'ignored';
            if (IGNORED.has(p.reason)) return 'ignored';
            if (attempts >= shots) return 'done';
            if (counted.has(p.releaseId)) return 'duplicate';
            counted.add(p.releaseId);
            attempts++;
            const pts = p.made === true && Number.isFinite(p.points) ? p.points : 0;
            if (p.made === true) makes++;
            if (p.perfectSwish === true) perfect++;
            score += pts;
            log.push(Object.freeze({ releaseId: p.releaseId, made: p.made === true, kind: p.kind, points: pts, perfectSwish: p.perfectSwish === true }));
            if (attempts >= shots && score > best) best = score;
            return 'counted';
        },
        /** start a fresh round (the best score of this page visit is kept in memory) */
        restart() { round++; attempts = 0; makes = 0; score = 0; perfect = 0; counted = new Set(); log = []; return api; },
        summary() { return Object.freeze({ shots, attempts, makes, score, perfect, done: attempts >= shots, best }); }
    };
    return api;
}
