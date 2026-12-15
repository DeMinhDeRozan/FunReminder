/* FunReminder Basketball V2 · core/prankRules.js (Phase 18). Pure ES module: no DOM, no Three.js, no clock.
 *
 * When Roo's "overinflated ball" prank may happen. One roll per eligible manual attempt (never per frame), with its own
 * random source (never the physics', which has none anyway): the caller passes `random` (hoopMode: the browser's crypto).
 *   - never in the first `warmup` completed attempts of the session,
 *   - at least `cooldown` completed attempts after the last prank,
 *   - at most `maxPerSession` pranks,
 *   - `probability` per eligible roll (1.5 %).
 * Eligibility (Free Play only, manual input, not in a tour, Roo's pranks on) is the controller's; this only counts.
 * forceNext() (development / tests) makes the next eligible roll a prank whatever the counters say.
 */
export const PRANK = Object.freeze({ probability: 0.015, warmup: 10, cooldown: 30, maxPerSession: 2 });

export function createPrankDice(o = {}) {
    const random = typeof o.random === 'function' ? o.random : () => 1;   // no source given: never by chance (forced only)
    const cfg = { ...PRANK, ...(o.config || {}) };
    let attempts = 0, last = -Infinity, count = 0, forced = false, rolls = 0;
    return {
        /** a real release happened (any kind: manual, auto, assisted) */
        attemptCompleted() { attempts++; },
        /** one eligible manual attempt is starting: true = it becomes the prank (the attempt is then not thrown) */
        roll() {
            if (forced) { forced = false; count++; last = attempts; return true; }
            if (count >= cfg.maxPerSession) return false;
            if (attempts < cfg.warmup) return false;
            if (attempts - last < cfg.cooldown) return false;
            rolls++;
            if (random() >= cfg.probability) return false;
            count++; last = attempts;
            return true;
        },
        forceNext() { forced = true; },
        get state() { return { attempts, lastAt: Number.isFinite(last) ? last : null, count, forced, rolls, config: { ...cfg } }; }
    };
}

/**
 * The prank's timeline (s from its start): inflate, burst, Roo, a fresh ball, done.
 * rooFor: how long Roo stays (the troll audio's length when it plays, a fixed beat when it does not).
 */
export const PRANK_TIMES = Object.freeze({ burst: 0.25, roo: 0.55, rooDefault: 3.12, rooOut: 0.3, respawn: 0.35, inflate: 0.15 });
export function prankPhase(t, rooFor = PRANK_TIMES.rooDefault) {
    const T = PRANK_TIMES, rooEnd = T.roo + rooFor;
    if (t < T.burst) { const k = Math.max(0, t) / T.burst; return { phase: 'inflate', scale: 1 + T.inflate * k * k * (3 - 2 * k), ball: true, roo: false }; }
    if (t < T.roo) return { phase: 'burst', scale: 0, ball: false, roo: false };
    if (t < rooEnd) return { phase: 'roo', scale: 0, ball: false, roo: true };
    if (t < rooEnd + T.rooOut) return { phase: 'rooOut', scale: 0, ball: false, roo: false };
    if (t < rooEnd + T.rooOut + T.respawn) { const k = (t - rooEnd - T.rooOut) / T.respawn; return { phase: 'respawn', scale: k * k * (3 - 2 * k), ball: true, roo: false }; }
    return { phase: 'done', scale: 1, ball: true, roo: false };
}
