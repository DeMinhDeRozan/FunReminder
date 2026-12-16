/* FunReminder Basketball V2 · audio/soundDirector.js (Phase 11). Pure ES module: no DOM, no WebAudio, no clock, no
 * randomness of its own (the RNG and the clock are injected), so it runs under `node --test`.
 *
 * Input: normalised events of real shots, one per contact, each { type, t, ballId, s, ... }:
 *   release (t 0)                      the throw; the caller also hands over the predicted trace (core/assist.js
 *                                      simulateShot({ trace })) and the shot category captured at release
 *   board | rim | floor               real contacts (core ball:contact, surface backboard / rim / floor)
 *   net                                the first net touch (core ball:net); a touch is not a make
 *   score                              shot:result made === true (t = the make)
 *   miss                               shot:result made === false with a real reason (floor, timeout, settled)
 *   settled                            shot:settled
 * t is simulation seconds from the release; s is the impact speed in m/s (contact approach speed; net / score: ball
 * speed). The caller maps simulation time onto the audio clock per frame (frame()), so every sound lands at
 * audioT0 + (t - t0) / timeScale whatever order the callbacks came in (a frame's events are sorted by t here).
 *
 * Output: commands for the playback adapter
 *   { op: 'play', key, id, file, bus: 'sfx' | 'commentary', at, gain, rate, offset, duration, ballId, why }
 *   { op: 'stop', key, at, fade }        stop / fade one sound that was issued (also one that has not started yet)
 *   { op: 'stopAll', at, fade }          mute, hidden tab, alarm, court closed
 * Nothing here decides a result, points, stats or a reminder: it only reads results that the core already made.
 *
 * SFX rules: BASKETBALL_V2_PROGRESS.md §27 table (rows 1-10, top-down, first match). Combined clips are chosen from
 * the PREDICTED trace at the first contact of the clip and committed only when the real contact matches, the real
 * prefix still matches, the clip has measured anchors (audio-manifest.json) and the playback rate that lines the
 * anchors up with the predicted gaps lies in RATE_RANGE. A clip covers specific contacts (e.g. the first F of a bank),
 * never a whole kind; if the real shot leaves the prediction after a clip started, the unheard rest is faded out and
 * the remaining contacts get single sounds again (an already heard transient is never replayed).
 */
import { LINES, RIM, isBeyondThreePointLine } from '../core/courtSpec.js';

export const DIRECTOR = Object.freeze({
    sRef: Object.freeze({ rim: 2.5, board: 3, floor: 4, net: 6 }),   // m/s: speed that gives full gain
    gainMin: 0.15,
    minAudible: Object.freeze({ floor: 0.35, rim: 0.1, board: 0.1 }),   // m/s: slower touches make no sound
    jitter: 0.04,              // ±4 % playback rate on effects
    sameFileGap: 0.06,         // s per file, with a separate gap for dribbles
    dribbleGain: 0.6,
    rateRange: Object.freeze([0.85, 1.2]),
    anchorTol: 0.06,           // s: every later anchor of a clip must land this close to its predicted contact
    predictTol: 0.02,          // s: a real contact matches the prediction when it is this close (same kind, same order)
    boardRimMaxGap: 0.5,       // s: hit_board_and_rim only covers an R this soon after the B
    clipFade: 0.03,            // s: fade of the unheard rest of a clip after a deviation
    commentaryDelay: Object.freeze([0.15, 0.25]),
    commentaryFade: 0.08,
    commentaryLookahead: 0.06,
    commentaryStale: 0.5,      // s: a line whose moment passed (frames stalled) is dropped, never caught up
    releaseStale: 0.3,         // s: a "they shoot..." line not started by then is dropped (never after the result either)
    slowMoMinRate: 0.6,
    netSoftMiss: 0.35,         // row 9: brushed the net, no make
    netAfterRim: 0.7           // row 2 fallback: net after rim contacts
});

export const SFX = Object.freeze({
    swish: 'ball_swish', bounce: 'bounce', board: 'ball_hit_backboard', rim: 'hitting_rim',
    bank: 'hit_board_and_net_then_bounce', boardRim: 'hit_board_and_rim', rimNet: 'hit_rim_and_net',
    dunk: 'dunk_sound'          // 20B-2 (DeMinh): the slam at a dunk's rim contact (its release)
});
/** the anchor names of each combined clip, in time order (audio-manifest.json `anchors`) */
export const CLIP_ANCHORS = Object.freeze({
    hit_board_and_net_then_bounce: Object.freeze(['board', 'net', 'floor']),
    hit_board_and_rim: Object.freeze(['board', 'rim']),
    hit_rim_and_net: Object.freeze(['rim', 'net'])
});
/** a make's line by shot category (core/positions.js CATEGORIES). three_throw is the FREE THROW line. */
export const CATEGORY_LINE = Object.freeze({ full_court: 'fullcourt', logo: 'logo', free_throw: 'three_throw', three: '3_point', two: '2_point' });
/** who may cut whom on the commentary bus, by what the line talks about (higher cuts lower with an 80 ms fade; equal
 *  or lower is dropped, never queued). A result line takes the priority of its shot's category (shared files such as
 *  go_after_any_point_if_score too); every result is above every release line. The manifest's commentary.priority
 *  wins when present. */
export const COMMENTARY_PRIORITY = Object.freeze({ dunk: 4, layup: 2, takeoff: -1, full_court: 4, logo: 4, three: 3, free_throw: 2, two: 2, air_ball: 1, miss: 0, release: -1 });
export const MISS_POOL = 'failed_shot';
/** commentary triggers of the manifest's explicit line table (audio-manifest.json commentary.lines). 'prank' lines are
 *  Roo's (audio/hoopAudio.js playPrank, Phase 21.1): the director never offers them for a ball. */
export const TRIGGERS = Object.freeze(['takeoff', 'release', 'score', 'air_ball', 'miss', 'prank']);
/**
 * The commentary line table of a manifest: [{ id, trigger, categories, delay: 'now'|'late', next }]. Lines come only from
 * the explicit table (never from file names). An older manifest without the table gets the Phase 11 behaviour:
 * one score line per category, air_ball, and the failed_shot pool.
 * next (release lines only, optional; written by tools/resource_importer): the result lines that answer this release
 * line. When the release line of a ball really started (or is still pending), its result is picked among the linked
 * lines that fit the result (same trigger, the shot's category for a score); when none fits, the usual pick applies.
 */
export function commentaryLines(manifest) {
    const c = manifest && manifest.commentary;
    if (c && Array.isArray(c.lines)) return c.lines.map(l => Object.freeze({ id: l.id, trigger: l.trigger, categories: Object.freeze(l.categories.slice()), delay: l.delay === 'now' ? 'now' : 'late',
                                                                             next: Object.freeze(Array.isArray(l.next) ? l.next.slice() : []) }));
    const all = ['free_throw', 'two', 'three', 'logo', 'full_court'], out = [];
    for (const [cat, id] of Object.entries(CATEGORY_LINE)) out.push({ id, trigger: 'score', categories: [cat], delay: 'late' });
    out.push({ id: 'air_ball', trigger: 'air_ball', categories: all, delay: 'late' });
    for (const id of ((manifest && manifest.pools && manifest.pools[MISS_POOL]) || [])) out.push({ id, trigger: 'miss', categories: all, delay: 'late' });
    return out;
}

const LETTER = Object.freeze({ board: 'B', rim: 'R', floor: 'F', net: 'N', score: 'S' });
const SREF_OF = Object.freeze({ B: 'board', R: 'rim', F: 'floor', N: 'net', S: 'net' });
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

/** distance fallback tolerances (a pickup throw has no spot, so its category comes from where it left the hand) */
export const SHOT_CLASS = Object.freeze({ freeThrow: 4.19, freeThrowTol: 0.15, freeThrowLaneZ: 0.3, three: 6.75, logo: 12, fullCourt: 20 });

/**
 * Commentary category of a release. A spot release keeps its spot category (core/positions.js CATEGORIES); only a
 * release without a spot (pickup: point, no positionId) is classed by horizontal distance from the rim centre:
 * free throw ≈ 4.19 m (±0.15, |z| ≤ 0.3: on the free-throw line, the repo's line is 4.224 m), three beyond the line
 * (courtSpec isBeyondThreePointLine, radius 6.75 m), logo [12, 20) m, full court ≥ 20 m, else two.
 * @param {{ category?: string|null, point?: {x:number,z:number} }} r
 */
export function shotCategory(r) {
    if (r && r.category) return r.category;
    const p = r && r.point;
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.z)) return null;
    const d = Math.hypot(p.x - RIM.centre.x, p.z - RIM.centre.z);
    if (d >= SHOT_CLASS.fullCourt) return 'full_court';
    if (d >= SHOT_CLASS.logo) return 'logo';
    if (Math.abs(p.z) <= SHOT_CLASS.freeThrowLaneZ && Math.abs(d - SHOT_CLASS.freeThrow) <= SHOT_CLASS.freeThrowTol && Math.abs(p.x - LINES.freeThrowX) <= SHOT_CLASS.freeThrowTol + 0.05) return 'free_throw';
    if (isBeyondThreePointLine(p)) return 'three';            // ≥ 6.75 m, and the corner strip (|z| > 6.6 m)
    return 'two';
}

/** clamp(0.15 + 0.85 · min(1, s / sRef), 0.15, 1) */
export function contactGain(kind, s) {
    const ref = DIRECTOR.sRef[kind] || 1, x = Number.isFinite(s) && s > 0 ? s : 0;
    return clamp(DIRECTOR.gainMin + (1 - DIRECTOR.gainMin) * Math.min(1, x / ref), DIRECTOR.gainMin, 1);
}

/**
 * SFX row of a whole contact sequence (letters B, R, N, S, F in time order; N and S may both appear).
 * @returns {number} 1..10 (the first matching row of the table)
 */
export function sfxRow(letters, scored) {
    const seq = letters.filter(k => k === 'B' || k === 'R');
    const hasB = seq.includes('B'), hasR = seq.includes('R'), net = letters.includes('N');
    // rows 4 and 7 are told apart by the OPENING contact: B first (then an R) = row 4; R first (then a B) = row 7
    const iB = seq.indexOf('B'), bThenR = seq[0] === 'B' && seq.indexOf('R', iB + 1) >= 0;
    if (scored && !hasB && !hasR) return 1;
    if (scored && hasR && !hasB) return 2;
    if (scored && hasB && !hasR) return 3;
    if (bThenR) return 4;
    if (!scored && hasB && !hasR) return 5;
    if (!scored && hasR && !hasB) return 6;
    if (hasR && hasB && seq.indexOf('R') < iB) return 7;
    if (!scored && !hasB && !hasR && !net) return 8;
    if (!scored && net) return 9;
    return 10;
}
/** gain factor of the single ball_swish at N for a row (0 = that row plays no net sound). Row 7 lists no net sound;
 *  a MADE row-7 shot (rim, then board, then through) is not otherwise covered, so its N plays like row 10. */
export function netFactor(row, scored) {
    switch (row) {
        case 1: case 3: case 4: case 10: return 1;
        case 7: return scored ? 1 : 0;
        case 2: return DIRECTOR.netAfterRim;
        case 9: return DIRECTOR.netSoftMiss;
        default: return 0;                     // rows 5, 6, 7, 8: the table lists no net sound
    }
}

/**
 * @param {{ manifest: Object, rng?: () => number, lineRng?: () => number, canPlay?: (bus: 'sfx'|'commentary') => boolean, available?: (id: string) => boolean }} o
 */
export function createSoundDirector(o) {
    const files = new Map();
    let pools = {}, LINES = [], PRIO = {};
    /** the manifest tables (files, pools, commentary lines, priorities); no ball, line or voice state lives here */
    function useManifest(m) {
        files.clear();
        for (const f of (m && m.files) || []) files.set(f.id, f);
        pools = (m && m.pools) || {};
        LINES = commentaryLines(m);
        PRIO = Object.assign({}, COMMENTARY_PRIORITY, (m && m.commentary && m.commentary.priority) || {});
    }
    useManifest(o.manifest);
    const rng = typeof o.rng === 'function' ? o.rng : (() => 0.5);
    const lineRng = typeof o.lineRng === 'function' ? o.lineRng : rng;   // which commentary line (tests can fix it apart)
    const canPlay = typeof o.canPlay === 'function' ? o.canPlay : () => true;      // canPlay(bus): 'sfx' | 'commentary'
    const available = typeof o.available === 'function' ? o.available : () => true;
    const balls = new Map();
    const lastAt = new Map();                  // file id -> last scheduled start (audio s)
    const dribbler = { id: 'dribble', played: [], map: { t0: 0, a0: 0, ts: 1 } };
    const issued = [];                         // { key, at, end, ballId, bus } still possibly sounding
    let gather = null, gatherSeq = 0;
    let keyN = 0, pending = null, speaking = null;
    const lastLine = new Map();                // trigger -> file id last ACTUALLY started for it (not offered, not dropped)
    const log = [];                            // debug: newest last
    const note = (ballId, what, extra) => { log.push(Object.assign({ ballId, what }, extra || {})); if (log.length > 300) log.shift(); };
    const usable = id => { const f = files.get(id); return !!f && f.enabled !== false && available(id); };

    function ball(id) {
        let b = balls.get(id);
        if (!b) {
            b = { id, pred: [], predOK: true, category: null, map: { t0: 0, a0: 0, ts: 1 }, seq: [], counts: { B: 0, R: 0, F: 0 },
                  scored: false, nDone: false, netTouched: false, netInside: false, clip: null, clipTried: false,
                  commentDone: false, releaseDone: false, cancelled: false, played: [], blocked: [], deviations: [], lines: [] };
            balls.set(id, b);
            if (balls.size > 12) balls.delete(balls.keys().next().value);
        }
        return b;
    }
    const audioAt = (b, t) => b.map.a0 + (t - b.map.t0) / b.map.ts;
    const slowRate = b => (b.map.ts < 1 ? Math.max(DIRECTOR.slowMoMinRate, Math.sqrt(b.map.ts)) : 1);

    /* ---------- playback commands ---------- */
    function playFile(out, b, id, at, gain, rate, why, extra) {
        const f = files.get(id);
        if (!f || !usable(id)) { note(b.id, 'unavailable', { id, why }); return null; }
        const source = b === dribbler ? dribbler.id : id;
        const prev = lastAt.get(source);
        if (prev !== undefined && Math.abs(at - prev) < DIRECTOR.sameFileGap) { note(b.id, 'gap60', { id, why }); return null; }
        lastAt.set(source, at);
        const start = Number.isFinite(f.start) ? f.start : 0;
        const end = Number.isFinite(f.end) ? f.end : (Number.isFinite(f.duration) ? f.duration : null);
        const cmd = { op: 'play', key: 'k' + (++keyN), id, file: f.file, bus: f.bus, at, gain, rate, offset: start,
                      duration: end !== null ? Math.max(0.01, end - start) : null, ballId: b.id, why };
        if (extra) Object.assign(cmd, extra);
        out.push(cmd);
        issued.push({ key: cmd.key, at, end: at + (cmd.duration !== null ? cmd.duration / rate : 3), ballId: b.id, bus: f.bus });
        if (issued.length > 64) issued.shift();
        b.played.push({ id, why, at: +at.toFixed(4), gain: +gain.toFixed(3), rate: +rate.toFixed(4) });
        if (b.played.length > 24) b.played.shift();
        note(b.id, 'play', { id, why, at, gain, rate });
        return cmd;
    }
    function jitterRate(b) { return slowRate(b) * (1 + (rng() * 2 - 1) * DIRECTOR.jitter); }
    /** single effect: the transient (after the file's leading silence) lands on the contact */
    function single(out, b, id, t, gain, why) {
        const f = files.get(id), rate = jitterRate(b);
        const pre = f && Number.isFinite(f.start) && f.onsets && f.onsets.length ? Math.max(0, f.onsets[0].t - f.start) : 0;
        return playFile(out, b, id, audioAt(b, t) - pre / rate, gain, rate, why);
    }

    /* ---------- prediction bookkeeping ---------- */
    const predLetters = b => b.pred.map(p => p.k);
    function checkPrefix(b, k, t) {                // a real B/R/F/S against the predicted trace, in order
        if (!b.predOK) return;
        const i = b.seq.filter(x => x.k !== 'N').length - 1;   // index of this real contact among B/R/F/S
        const p = b.pred[i];
        if (!p || p.k !== k || Math.abs(p.t - t) > DIRECTOR.predictTol) { b.predOK = false; note(b.id, 'prediction-left', { at: k + '@' + t.toFixed(3), expected: p ? p.k + '@' + p.t.toFixed(3) : 'none' }); }
    }
    /** row of the shot as best known now: the prediction while it still holds, else the real sequence so far */
    function rowNow(b) {
        if (b.predOK && b.pred.length) {
            const L = predLetters(b), scored = L.includes('S');
            if (b.netTouched && !L.includes('N')) L.splice(Math.max(0, L.indexOf('S')), 0, 'N');
            return sfxRow(L, scored);
        }
        const L = b.seq.map(x => x.k);
        return sfxRow(L, b.scored || b.netInside);
    }

    function rowScored(b) { return b.predOK && b.pred.length ? b.pred.some(p => p.k === 'S') : (b.scored || b.netInside); }

    /* ---------- combined clips ---------- */
    function clipPlan(b, k, t, ordinal) {
        if (!b.predOK || b.clipTried) return null;
        const P = b.pred, L = predLetters(b);
        const at = (kind, n) => { let c = 0; for (const p of P) if (p.k === kind && ++c === n) return p; return null; };
        const iS = L.indexOf('S'), scored = iS >= 0;
        const firstF = (from) => { for (let i = from; i < P.length; i++) if (P[i].k === 'F') return P[i]; return null; };
        const row = sfxRow(L, scored);
        const me = at(k, ordinal);
        if (!me) return null;
        if (row === 3 && k === 'B' && ordinal === 1) {
            const f = firstF(iS + 1);
            return { id: SFX.bank, row, start: me, points: [me, P[iS], f], cover: [['B', 1], ['N', 1], f ? ['F', countBefore(P, 'F', f) + 1] : null] };
        }
        if (row === 4 && k === 'B') {
            const iMe = P.indexOf(me);
            let r = null;
            for (let i = iMe + 1; i < P.length; i++) if (P[i].k === 'R') { r = P[i]; break; }
            const firstBthenR = (() => { for (let i = 0; i < P.length; i++) if (P[i].k === 'B') { for (let j = i + 1; j < P.length; j++) if (P[j].k === 'R') return P[i]; } return null; })();
            if (!r || me !== firstBthenR) return null;
            if (r.t - me.t > DIRECTOR.boardRimMaxGap + 1e-9) { note(b.id, 'clip-skip', { id: SFX.boardRim, why: 'R ' + (r.t - me.t).toFixed(3) + ' s after B > 0.5 s' }); return { none: true }; }
            return { id: SFX.boardRim, row, start: me, points: [me, r], cover: [['B', ordinal], ['R', countBefore(P, 'R', r) + 1]] };
        }
        if (row === 2 && k === 'R') {
            const nR = L.slice(0, iS).filter(x => x === 'R').length;
            if (ordinal !== nR) return null;                      // only the LAST predicted R before the make
            return { id: SFX.rimNet, row, start: me, points: [me, P[iS]], cover: [['R', ordinal], ['N', 1]] };
        }
        return null;
    }
    function countBefore(P, kind, item) { let c = 0; for (const p of P) { if (p === item) break; if (p.k === kind) c++; } return c; }
    function tryClip(out, b, k, t, s, ordinal) {
        const plan = clipPlan(b, k, t, ordinal);
        if (!plan) return false;
        b.clipTried = true;
        if (plan.none) return false;
        const f = files.get(plan.id), names = CLIP_ANCHORS[plan.id];
        const fail = why => { note(b.id, 'clip-fallback', { id: plan.id, why }); b.deviations.push(plan.id + ': ' + why); return false; };
        if (!f || !usable(plan.id)) return fail('file unavailable');
        if (!f.anchors || names.some(n => !Number.isFinite(f.anchors[n]))) return fail('anchors missing');
        if (plan.points.some(p => !p)) return fail('predicted contact missing (' + names.join('/') + ')');
        const A = names.map(n => f.anchors[n]), Pt = plan.points.map(p => p.t);
        const dp = Pt[1] - Pt[0];
        if (!(dp > 0)) return fail('bad predicted gap');
        const base = (A[1] - A[0]) / dp;
        const errAt = r => Math.max(0, ...A.map((a, i) => Math.abs((a - A[0]) / r - (Pt[i] - Pt[0]))));
        if (base < DIRECTOR.rateRange[0] || base > DIRECTOR.rateRange[1]) return fail('rate ' + base.toFixed(3) + ' outside ' + DIRECTOR.rateRange.join('–'));
        if (errAt(base) > DIRECTOR.anchorTol) return fail('anchor error ' + errAt(base).toFixed(3) + ' s');
        let rate = base * (1 + (rng() * 2 - 1) * DIRECTOR.jitter);
        if (rate < DIRECTOR.rateRange[0] || rate > DIRECTOR.rateRange[1] || errAt(rate) > DIRECTOR.anchorTol) rate = base;   // jitter must not break the sync
        rate *= slowRate(b);
        const start = Number.isFinite(f.start) ? f.start : 0, lead = Math.max(0, A[0] - start);
        const cmd = playFile(out, b, plan.id, audioAt(b, t) - lead / rate, contactGain(SREF_OF[k], s), rate, 'row ' + plan.row + ' clip at ' + k + ordinal,
                             { anchors: names.map((n, i) => n + '@' + A[i]), predicted: Pt.map(x => +x.toFixed(4)) });
        if (!cmd) return false;
        const expect = [];
        plan.cover.forEach((c, i) => { if (c && i > 0) expect.push({ k: c[0], n: c[1], t: Pt[i], seen: false, name: names[i] }); });
        b.clip = { id: plan.id, key: cmd.key, startT: t, expect, rate, row: plan.row };
        return true;
    }
    /** is this real contact one the running clip already contains? */
    function coveredByClip(b, k, ordinal, t) {
        const c = b.clip;
        if (!c) return false;
        const e = c.expect.find(x => !x.seen && x.k === k && x.n === ordinal);
        if (!e) return false;
        // N is predicted as S (net bottom): accept the earlier touch; others must be on time
        if (k !== 'N' && Math.abs(e.t - t) > DIRECTOR.anchorTol) return false;
        e.seen = true;
        return true;
    }
    function deviate(out, b, t, why) {
        const c = b.clip;
        if (!c || !c.expect.some(x => !x.seen)) return;
        const at = audioAt(b, t);
        out.push({ op: 'stop', key: c.key, at, fade: DIRECTOR.clipFade, ballId: b.id });
        note(b.id, 'clip-deviation', { id: c.id, why });
        b.deviations.push(c.id + ': ' + why);
        c.expect = c.expect.filter(x => x.seen);                     // the rest gets single sounds again
    }
    /** missing expected contacts, judged at real time t */
    function checkExpected(out, b, t) {
        const c = b.clip;
        if (!c) return;
        const late = c.expect.find(x => !x.seen && x.t + DIRECTOR.anchorTol < t);
        if (late) deviate(out, b, t, 'expected ' + late.k + late.n + ' at ' + late.t.toFixed(3) + ' s did not happen');
    }

    /* ---------- commentary ---------- */
    /** the lines of one trigger that may describe this ball's category (enabled and loaded) */
    const drive = cat => cat === 'dunk' || cat === 'layup';
    function candidates(trigger, category) {
        const eligible = (kind, cat) => LINES.filter(l => l.trigger === kind && l.categories.includes(cat) && usable(l.id));
        if (drive(category)) {
            const specific = eligible(trigger === 'air_ball' ? 'miss' : trigger, category);
            if (specific.length || trigger === 'takeoff') return specific;
            category = 'two';       // no matching WAV yet, retain ordinary two-point commentary
        }
        if (trigger === 'miss' || trigger === 'air_ball') {
            return LINES.filter(l => l.trigger === trigger && !l.categories.some(drive) && usable(l.id));
        }
        return eligible(trigger, category);
    }
    /** one line at random among the candidates, avoiding the file last started for the same trigger when another exists */
    function pick(trigger, list) {
        if (!list.length) return null;
        const last = lastLine.get(trigger), fresh = list.length > 1 ? list.filter(l => l.id !== last) : list;
        return fresh[Math.min(fresh.length - 1, Math.floor(lineRng() * fresh.length))];
    }
    /** the release line of this ball: the one that started, else the one still waiting to start */
    function releaseLineOf(b) {
        const done = b.lines.find(x => x.trigger === 'release');
        if (done) return done.id;
        return pending && pending.ballId === b.id && pending.trigger === 'release' ? pending.id : null;
    }
    /** links (manifest commentary.lines[].next): narrow the result candidates to the lines linked from this ball's
     *  release line; a link that cannot fit this result (other trigger, other category, off, not loaded) is skipped,
     *  and with no fitting link the full list stays (a link never makes a shot silent) */
    function linked(b, trigger, list) {
        const rel = releaseLineOf(b);
        const L = rel ? LINES.find(l => l.id === rel) : null;
        if (!L || !L.next || !L.next.length) return list;
        const hit = list.filter(l => L.next.includes(l.id));
        if (hit.length) { note(b.id, 'commentary-linked', { from: rel, trigger, ids: hit.map(l => l.id) }); return hit; }
        note(b.id, 'commentary-link-unused', { from: rel, trigger });
        return list;
    }
    /**
     * Offer a line for ball b at simulation time t. trigger: takeoff | release | score | air_ball | miss. The choice is made now
     * (so 'now' lines land on the moment and 'late' ones 150-250 ms after); the play-time check in tick() decides again
     * whether it may still speak (mute, priority, freshness).
     */
    function offer(out, b, trigger, t, now, why) {
        const cat = b.category;
        const prio = trigger === 'score' ? (PRIO[cat] ?? 0) : PRIO[trigger];
        if (!canPlay('commentary')) { note(b.id, 'commentary-muted', { trigger }); return; }
        let list = candidates(trigger, cat);
        if (trigger === 'score' && !cat) { note(b.id, 'commentary-none', { why: 'no category' }); return; }
        if (trigger !== 'release' && trigger !== 'takeoff') list = linked(b, trigger, list);
        const line = pick(trigger, list);
        if (!line) { note(b.id, 'commentary-unavailable', { trigger, category: cat }); return; }
        const id = line.id;
        const cur = pending || (speaking && speaking.until > now ? speaking : null);
        if (cur && prio <= cur.prio) { note(b.id, 'commentary-dropped', { id, why: 'priority ' + prio + ' <= ' + cur.prio + ' (' + cur.id + ')' }); return; }
        if (pending) note(pending.ballId, 'commentary-dropped', { id: pending.id, why: 'replaced by ' + id });
        const delay = line.delay === 'now' ? 0 : DIRECTOR.commentaryDelay[0] + rng() * (DIRECTOR.commentaryDelay[1] - DIRECTOR.commentaryDelay[0]);
        pending = { id, trigger, prio, at: audioAt(b, t) + delay, ballId: b.id, why, stale: trigger === 'release' ? DIRECTOR.releaseStale : DIRECTOR.commentaryStale };
        note(b.id, 'commentary-pending', { id, at: pending.at, why });
    }
    function tick(now) {
        const out = [];
        if (!pending || pending.at - now > DIRECTOR.commentaryLookahead) return out;
        const p = pending; pending = null;
        const b = ball(p.ballId);
        if (b.cancelled) { note(p.ballId, 'commentary-dropped', { id: p.id, why: 'ball cancelled' }); return out; }
        if (p.trigger === 'release' && (b.scored || b.resultSeen)) { note(p.ballId, 'commentary-dropped', { id: p.id, why: 'result already in' }); return out; }
        if (!canPlay('commentary')) { note(p.ballId, 'commentary-muted', { id: p.id }); return out; }
        if (now - p.at > p.stale) { note(p.ballId, 'commentary-dropped', { id: p.id, why: 'stale ' + (now - p.at).toFixed(2) + ' s' }); return out; }
        let at = Math.max(p.at, now);
        if (speaking && speaking.until > at) {
            if (p.prio <= speaking.prio) { note(p.ballId, 'commentary-dropped', { id: p.id, why: 'speaking ' + speaking.id }); return out; }
            out.push({ op: 'stop', key: speaking.key, at: now, fade: DIRECTOR.commentaryFade, ballId: speaking.ballId });
            note(speaking.ballId, 'commentary-cut', { id: speaking.id, by: p.id });
            at = Math.max(at, now + DIRECTOR.commentaryFade);
            speaking = null;
        }
        if (!usable(p.id)) { note(p.ballId, 'commentary-unavailable', { id: p.id }); return out; }
        const f = files.get(p.id);
        const prev = lastAt.get(p.id);
        lastAt.delete(p.id);                                         // commentary is never jittered nor 60-ms merged with itself
        const cmd = playFile(out, b, p.id, at, 1, 1, 'commentary ' + p.trigger + ' ' + p.why);
        if (prev !== undefined && !cmd) lastAt.set(p.id, prev);
        if (!cmd) return out;
        lastLine.set(p.trigger, p.id);                               // only a line that really started counts as "just played"
        b.lines.push({ trigger: p.trigger, id: p.id });
        speaking = { id: p.id, trigger: p.trigger, prio: p.prio, key: cmd.key, ballId: p.ballId, until: at + (Number.isFinite(f.duration) ? f.duration : 3) };
        return out;
    }

    /* ---------- events ---------- */
    function contact(out, b, e, now) {
        const k = LETTER[e.type];
        if (k === 'N') {
            b.netTouched = true; b.netInside = !!e.inside;
            if (b.nDone) return;                                     // N counts once per ball (net and score in any order)
            b.nDone = true; b.seq.push({ k: 'N', t: e.t });
            if (coveredByClip(b, 'N', 1, e.t)) { b.blocked.push('N1'); note(b.id, 'covered', { k: 'N1', by: b.clip.id }); return; }
            const row = rowNow(b), f = netFactor(row, rowScored(b));
            if (f > 0) single(out, b, SFX.swish, e.t, contactGain('net', e.s) * f, 'row ' + row + ' N' + (f !== 1 ? ' ×' + f : ''));
            else note(b.id, 'silent', { k: 'N', why: 'row ' + row + ' lists no net sound' });
            return;
        }
        b.counts[k]++;
        const ord = b.counts[k];
        b.seq.push({ k, t: e.t });
        checkPrefix(b, k, e.t);
        if (b.clip && b.clip.expect.some(x => !x.seen)) {
            if (coveredByClip(b, k, ord, e.t)) { b.blocked.push(k + ord); note(b.id, 'covered', { k: k + ord, by: b.clip.id }); return; }
            const expected = b.clip.expect.some(x => !x.seen && x.k === k && x.n === ord);
            deviate(out, b, e.t, 'real ' + k + ord + (expected ? ' off time' : ' not in the clip'));
        }
        const kind = SREF_OF[k];
        const quiet = !(e.s >= DIRECTOR.minAudible[kind]) || (k === 'F' && e.kind !== 'impact');
        if (!b.clip && (k === 'B' || k === 'R') && tryClip(out, b, k, e.t, e.s, ord)) return;
        if (quiet) { note(b.id, 'silent', { k: k + ord, s: e.s }); return; }
        single(out, b, k === 'B' ? SFX.board : k === 'R' ? SFX.rim : SFX.bounce, e.t, contactGain(kind, e.s), k + ord);
    }
    function isAir(b) { return !b.scored && !b.netTouched && !b.seq.some(x => x.k === 'B' || x.k === 'R'); }
    function handle(out, e, now) {
        const b = ball(e.ballId);
        if (b.cancelled) return;
        if (e.t !== undefined) checkExpected(out, b, e.t);
        switch (e.type) {
            case 'board': case 'rim': case 'floor': case 'net':
                if (!canPlay('sfx')) { note(b.id, 'muted', { k: LETTER[e.type] }); trackOnly(b, e); break; }
                contact(out, b, e, now);
                if (e.type === 'floor' && !drive(b.category) && !b.commentDone && !b.scored) { b.commentDone = true; offer(out, b, isAir(b) ? 'air_ball' : 'miss', e.t, now, 'first F'); }
                break;
            case 'score':
                if (b.scored) break;
                b.scored = true; b.seq.push({ k: 'S', t: e.t });
                checkPrefix(b, 'S', e.t);
                if (!b.nDone) {                                       // the make before any net record: it is the N
                    if (canPlay('sfx')) contact(out, b, { type: 'net', t: e.t, s: e.s, inside: true }, now);
                    else { b.nDone = true; b.netTouched = true; }
                }
                if (!b.commentDone) { b.commentDone = true; offer(out, b, 'score', e.t, now, b.category || '?'); }
                break;
            case 'miss':
                b.resultSeen = true;
                if (b.clip) deviate(out, b, e.t, 'miss');
                if (!b.commentDone && !b.scored) { b.commentDone = true; offer(out, b, isAir(b) ? 'air_ball' : 'miss', e.t, now, e.reason || ''); }
                break;
            default: break;
        }
    }
    function trackOnly(b, e) {                                       // muted: keep the sequence right, play nothing
        const k = LETTER[e.type];
        if (k === 'N') { if (!b.nDone) { b.nDone = true; b.netTouched = true; b.seq.push({ k, t: e.t }); } return; }
        b.counts[k]++; b.seq.push({ k, t: e.t }); checkPrefix(b, k, e.t);
        if (b.clip) deviate([], b, e.t, 'muted');
    }

    const api = {
        dribble(now, speed) {
            const out = [];
            if (canPlay('sfx') && speed >= DIRECTOR.minAudible.floor) {
                single(out, dribbler, SFX.bounce, now, DIRECTOR.dribbleGain * contactGain('floor', speed), 'dribble');
            }
            return out;
        },
        // A plant can be cancelled without consuming a release ID. Reuse the
        // same bus, priority, alarm and mute policy as every other line.
        takeoff(attemptId, category, now) {
            if (!drive(category) || gather?.attemptId === attemptId) return [];
            const b = ball('plant-' + (++gatherSeq));
            b.category = category; b.map.a0 = now;
            gather = { attemptId, b };
            offer([], b, 'takeoff', 0, now, category);
            return tick(now);
        },
        cancelTakeoff(attemptId, now) {
            if (gather?.attemptId !== attemptId) return [];
            const id = gather.b.id;
            gather = null;
            const out = api.cancelBall(id, now);
            if (speaking?.ballId === id) {
                out.push({ op: 'stop', key: speaking.key, at: now, fade: DIRECTOR.commentaryFade, ballId: id });
                speaking = null;
            }
            return out;
        },
        /** a new throw. trace: predicted [{ k: 'B'|'R'|'S'|'F', t, s }]; category: core position category at release */
        /** returns the commands of the release line (one per ball: a repeated release callback adds nothing) */
        release(ballId, { trace, category, audioT, timeScale } = {}) {
            const b = ball(ballId), out = [];
            if (b.releaseDone) { note(ballId, 'release-repeat', {}); return out; }
            b.releaseDone = true;
            b.pred = Array.isArray(trace) ? trace.slice() : []; b.predOK = b.pred.length > 0;
            b.category = category || null;                            // captured once: a later spot change cannot reclassify
            b.map = { t0: 0, a0: Number.isFinite(audioT) ? audioT : 0, ts: timeScale > 0 ? timeScale : 1 };
            note(ballId, 'release', { category, trace: b.pred.map(p => p.k + '@' + p.t.toFixed(3)).join(' ') });
            const announced = gather && gather.b.category === category && gather.b.lines.length;
            if (gather && pending?.ballId === gather.b.id) pending = null;
            gather = null;
            if (!announced) offer(out, b, 'release', 0, b.map.a0, b.category || '?');
            // 20B-2 (DeMinh): a dunk's release is the hand slamming the ball through the rim: the slam sound at that
            // moment, only when the predicted flight scores (a short dunk let go below the rim stays silent)
            if (b.category === 'dunk' && b.pred.some(p => p.k === 'S')) {
                if (canPlay('sfx')) playFile(out, b, SFX.dunk, b.map.a0, 1, 1, 'dunk slam');
                else note(ballId, 'muted', { k: 'dunk' });
            }
            return out.concat(tick(b.map.a0));
        },
        /** the next events of this ball happen from simulation time t0, which is audio time a0 */
        frame(ballId, t0, a0, timeScale) { const b = ball(ballId); b.map = { t0, a0, ts: timeScale > 0 ? timeScale : (b.map.ts || 1) }; },
        /** a batch of normalised events (one frame or one callback). Sorted by t here; ties keep their order. */
        process(events, now) {
            const out = [];
            const list = events.map((e, i) => ({ e, i })).sort((a, b) => (a.e.t - b.e.t) || (a.i - b.i));
            for (const { e } of list) handle(out, e, now);
            return out.concat(tick(now));
        },
        tick,
        /** a manifest that arrives later (repo JSON after the built-in table): swap the tables only. Balls in flight,
         *  their captured category, the pending line, the voice speaking and the no-repeat memory are kept. */
        setManifest(m) { useManifest(m); note(null, 'manifest', { files: files.size, lines: LINES.length }); },
        nextDue() { return pending ? pending.at : Infinity; },
        /** a cancelled / superseded throw: drop its scheduled sounds and its pending line */
        cancelBall(ballId, now) {
            const out = [], b = balls.get(ballId);
            if (b) b.cancelled = true;
            if (pending && pending.ballId === ballId) { note(ballId, 'commentary-dropped', { id: pending.id, why: 'ball cancelled' }); pending = null; }
            for (const s of issued) if (s.ballId === ballId && s.at > now) out.push({ op: 'stop', key: s.key, at: now, fade: 0.01, ballId });
            return out;
        },
        /** mute both buses now (sound off, hidden tab, alarm/TTS, court closed): nothing is replayed afterwards */
        muteAll(now, why) {
            gather = null;
            if (pending) { note(pending.ballId, 'commentary-dropped', { id: pending.id, why: why || 'muted' }); pending = null; }
            speaking = null;
            for (const b of balls.values()) if (b.clip) b.clip.expect = b.clip.expect.filter(x => x.seen);
            issued.length = 0;
            return [{ op: 'stopAll', at: now, fade: 0.02, why: why || 'muted' }];
        },
        get log() { return log.slice(); },
        get pending() { return pending ? { ...pending } : null; },
        get speaking() { return speaking ? { ...speaking } : null; },
        /** debug view of one ball: real sequence (N = net touch, S = make), played and covered sounds */
        info(ballId) {
            const b = balls.get(ballId);
            if (!b) return null;
            return { ballId, seq: b.seq.map(x => x.k).join('>'), times: b.seq.map(x => +x.t.toFixed(3)), predicted: b.pred.map(p => p.k).join('>'),
                     predOK: b.predOK, scored: b.scored, played: b.played.slice(), blocked: b.blocked.slice(), deviations: b.deviations.slice(),
                     clip: b.clip ? { id: b.clip.id, rate: b.clip.rate, waiting: b.clip.expect.filter(x => !x.seen).map(x => x.k + x.n) } : null,
                     commentDone: b.commentDone, cancelled: b.cancelled, category: b.category, lines: b.lines.slice() };
        },
        get lastBallId() { let id = null; for (const k of balls.keys()) id = k; return id; }
    };
    return api;
}
