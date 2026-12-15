/**
 * FunReminder Basketball V2 · shot scoring (Phase 02C). Pure ES module: no DOM, no clock, no randomness.
 *
 * Fed once per completed fixed physics step, in order, with that step's swept segment (state.pPrev -> state.p),
 * its time span [t0, t1] and the contact records the step appended (events[from..to)). Within a step,
 * contact records and geometric crossings are processed in chronological order (records first on ties).
 *
 * Made basket (all required, in this order, for one release):
 *   1. ENTRY: the centre crosses the rim plane (y = RIM.centre.y) DOWNWARD with horizontal distance to the rim
 *      axis <= innerRadius - ball radius (+0.5 mm contact-skin tolerance): the whole ball is inside the opening.
 *      Rim contact never grants entry; a rim deflection that then brings the ball through the opening does.
 *   2. CLEARANCE: still moving down, the centre crosses y = RIM.centre.y - (ball radius + rim tube radius)
 *      inside the rim's inner radius: the whole ball is now below the ring, inside the hoop. Going back up
 *      through the rim plane before this cancels the entry (rim-out); the ball may re-enter later.
 *   3. EXIT: after clearance, the centre crosses the net-bottom height (y = RIM.centre.y - NET_MODEL.depth)
 *      downward. The make is time-stamped at that crossing. (The net is a damping volume that does not hold
 *      the ball laterally, so the exit is a height test, not a radius test.)
 * Void: an UPWARD crossing of the rim plane inside the opening, or of the net bottom inside the net, while not
 *   entered from above (ball came from below). A voided release cannot score.
 * Floor: any floor record before the make ends eligibility and resolves the release (miss or airball).
 * Classification of a make uses only contacts recorded before the make: bank (any backboard), else rim-in
 *   (any rim), else swish. Not made: airball when resolved by the floor with no rim, board or net touch
 *   before it; otherwise miss. The net is a damping volume (no contact records); "net touch" = the ball
 *   sphere overlaps the net frustum at the end of a step (sampled at 240 Hz; approximate distance).
 */
import { RIM, BALL } from './courtSpec.js';
import { NET_MODEL } from './colliders.js';
import { deepFreeze } from './units.js';

export const SCORING_GEOMETRY = deepFreeze({
    centre: { x: RIM.centre.x, z: RIM.centre.z },
    planeY: RIM.centre.y,
    entryRadius: RIM.innerRadius - BALL.radius + 0.0005,
    voidRadius: RIM.innerRadius,
    netTopRadius: NET_MODEL.topRadius,
    netBottomRadius: NET_MODEL.bottomRadius,
    netBottomY: RIM.centre.y - NET_MODEL.depth,
    clearY: RIM.centre.y - BALL.radius - RIM.tubeRadius,
    clearRadius: RIM.innerRadius,
    ballRadius: BALL.radius
});

export const RESULT_KINDS = deepFreeze(['swish', 'bank', 'rim-in', 'miss', 'airball']);

const G = SCORING_GEOMETRY;
/* Moving Hoop (Phase 05): a release may carry a hoop track { offsetAt(t, out) } (core/movingHoop.js). Every
   horizontal test then measures against the opening WHERE IT IS at that instant (crossing time / step end). */
const OFF = { x: 0, z: 0 }, NO_OFF = Object.freeze({ x: 0, z: 0 });
const offsetOf = (track, t) => (track ? track.offsetAt(t, OFF) : NO_OFF);
const hDist = (x, z, o = NO_OFF) => Math.hypot(x - G.centre.x - o.x, z - G.centre.z - o.z);
function netRadiusAt(y) {
    const f = (G.planeY - y) / (G.planeY - G.netBottomY);
    return G.netTopRadius + (G.netBottomRadius - G.netTopRadius) * (f < 0 ? 0 : f > 1 ? 1 : f);
}
/** true when a ball (centre c) overlaps the net frustum (approximate: radial gap + vertical gap).
 *  `offset` {x,z}: the hoop's horizontal displacement (Moving Hoop); default none. */
export function ballTouchesNet(c, offset = NO_OFF) {
    const R = G.ballRadius;
    const dy = c.y > G.planeY ? c.y - G.planeY : c.y < G.netBottomY ? G.netBottomY - c.y : 0;
    const dr = Math.max(0, hDist(c.x, c.z, offset) - netRadiusAt(c.y));
    return dr * dr + dy * dy < R * R;
}

/** @returns {Object} a scorer; call scorerBegin() for every release */
export function createScorer() {
    return { phase: 'idle', releaseId: 0, track: null, entered: false, cleared: false, voided: false, netTouched: false,
             rimContacts: 0, boardContacts: 0, entryT: NaN, result: null };
}

/** @param track optional moving-hoop track for this release ({ offsetAt(t, out) }, shot time); null = fixed hoop */
export function scorerBegin(sc, releaseId, track = null) {
    if (track && typeof track.offsetAt !== 'function') throw new Error('scorerBegin: track needs offsetAt(t, out)');
    sc.phase = 'live'; sc.releaseId = releaseId; sc.track = track || null; sc.entered = false; sc.cleared = false; sc.voided = false; sc.netTouched = false;
    sc.rimContacts = 0; sc.boardContacts = 0; sc.entryT = NaN; sc.result = null;
    return sc;
}

function finish(sc, t, made, reason) {
    let kind;
    if (made) kind = sc.boardContacts > 0 ? 'bank' : sc.rimContacts > 0 ? 'rim-in' : 'swish';
    else kind = (reason === 'floor' && !sc.rimContacts && !sc.boardContacts && !sc.netTouched) ? 'airball' : 'miss';
    sc.phase = 'resolved';
    sc.result = Object.freeze({ releaseId: sc.releaseId, made, kind, reason, t, rimContacts: sc.rimContacts,
        boardContacts: sc.boardContacts, netTouched: sc.netTouched, voided: sc.voided, entryT: sc.entryT });
    return sc.result;
}

/** Resolve an outstanding release without a make (gameplay timeout, superseded, settled). */
export function scorerResolve(sc, t, reason) {
    return sc.phase === 'live' ? finish(sc, t, false, reason) : null;
}

const cr = [0, 1, 2].map(() => ({ t: 0, level: 0, up: false, h: 0 }));
function crossing(k, pPrev, p, t0, t1, L, level, track) {
    const down = pPrev.y > L && p.y <= L, up = pPrev.y <= L && p.y > L;
    if (!down && !up) return k;
    const f = (pPrev.y - L) / (pPrev.y - p.y), c = cr[k];
    c.t = t0 + f * (t1 - t0); c.level = level; c.up = up;
    c.h = hDist(pPrev.x + (p.x - pPrev.x) * f, pPrev.z + (p.z - pPrev.z) * f, offsetOf(track, c.t));
    return k + 1;
}

function onCrossing(sc, c) {
    if (c.level === 0) {                                    // rim plane
        if (!c.up) { if (!sc.voided && !sc.entered && c.h <= G.entryRadius) { sc.entered = true; sc.entryT = c.t; } }
        else if (sc.entered) { sc.entered = false; sc.cleared = false; }   // rim-out through the top; may re-enter
        else if (c.h < G.voidRadius) sc.voided = true;      // came up through the hoop from below
    } else if (c.level === 1) {                             // whole ball below the ring
        if (!c.up) { if (sc.entered && c.h < G.clearRadius) sc.cleared = true; }
        else sc.cleared = false;
    } else if (!c.up) {                                     // net bottom, downward
        if (sc.cleared) return finish(sc, c.t, true, 'made');
    } else if (c.h < G.netBottomRadius) sc.voided = true;   // up into the net from below
    return null;
}

/**
 * Feed one completed fixed step. @returns the frozen result if this step resolved the release, else null.
 * Later steps (and later records in the same step) never change a resolved release.
 */
export function scorerStep(sc, pPrev, p, t0, t1, events, from = 0, to = events ? events.length : 0) {
    if (sc.phase !== 'live') return null;
    const tr = sc.track;
    let n = crossing(0, pPrev, p, t0, t1, G.planeY, 0, tr);
    n = crossing(n, pPrev, p, t0, t1, G.clearY, 1, tr);
    n = crossing(n, pPrev, p, t0, t1, G.netBottomY, 2, tr);
    for (let i = 1; i < n; i++) for (let j = i; j > 0 && cr[j].t < cr[j - 1].t; j--) { const a = cr[j]; cr[j] = cr[j - 1]; cr[j - 1] = a; }
    let ei = from, ci = 0;
    while (ei < to || ci < n) {
        if (ei < to && (ci >= n || events[ei].t <= cr[ci].t)) {
            const e = events[ei++];
            if (e.surface === 'rim') sc.rimContacts++;
            else if (e.surface === 'backboard') sc.boardContacts++;
            else if (e.surface === 'floor') return finish(sc, e.t, false, 'floor');
        } else {
            const r = onCrossing(sc, cr[ci++]);
            if (r) return r;
        }
    }
    if (!sc.netTouched && ballTouchesNet(p, offsetOf(tr, t1))) sc.netTouched = true;
    return null;
}
