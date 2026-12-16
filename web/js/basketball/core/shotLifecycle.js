/**
 * FunReminder Basketball V2 · renderer-independent shot lifecycle (Phase 02C). Pure ES module.
 *
 * Owns one ball, the fixed-step stepper and a scorer. The host feeds real frame time to frame(); everything
 * else runs on SIMULATION time (state.t, which restarts at 0 on every release), so results do not depend on
 * the frame rate. Events (synchronous, payloads frozen):
 *   shot:takeoff { attemptId, style } and shot:takeoff-cancel { attemptId } are pre-release
 *   drive cues only. Neither reserves a release ID or creates a scoring attempt.
 *   Immersive drives optionally carry finish ('layup', 'dunk' or 'rim_out') on release and result.
 *   The scorer still decides kind (including bank) and the takeoff category still decides points.
 *   'shot:release' { releaseId, positionId, v0, w0, assistUsed, t }
 *   'ball:contact' { releaseId, surface, kind, speed, t, point, normal }   (point/normal: frozen, Phase 07 diagnostics)
 *   'shot:result'  { releaseId, made, kind, reason, points, positionId, distance, rimContacts, boardContacts, netTouched,
 *                    perfectSwish, t }   perfectSwish: made with zero rim AND zero board contacts (Phase 05 display only;
 *                    it is a property of this one result, never a second score)
 *   'shot:settled' { releaseId, restPos, t }
 *   'ball:net'     { releaseId, t, speed, inside, point }   (audio, Phase 11) the FIRST time per release that the ball
 *                  sphere overlaps the net frustum (scoring.js ballTouchesNet, the same shared geometry for both
 *                  renderers, Moving Hoop offset included), before any floor contact. t = end of that fixed step
 *                  (240 Hz sampling, as the scorer's netTouched). inside: centre within the entry radius and moving
 *                  down. A touch is not a make: only shot:result.made is.
 *   'frame:begin' { releaseId, t0 } / 'frame:end' { releaseId, t1 }  (audio, Phase 11) brackets of one frame() call in
 *                  simulation time, so a listener can map the contacts of that frame onto its own clock in order.
 * Exactly one shot:result per release: 'made' | 'floor' | 'timeout' (gameplay timeout, default 8 s of
 * simulation time; the ball keeps its real state and keeps simulating) | 'settled' (ball physically asleep
 * before anything else) | 'superseded' (a new release while unresolved). shot:settled is separate and fires
 * at most once per release, when physics puts the ball to sleep. Reminder submission and mode effects
 * belong to the host (listen to shot:result); this module never calls them.
 * Moving Hoop (Phase 05): release({ ..., hoop }) with a track from core/movingHoop.js hoopTrack(). The lifecycle then
 * poses the world's basket colliders from the shot's SIMULATION time before every fixed step (pose at t, secant
 * velocity over [t, t + dt]) and the scorer measures the opening at the same time, so physics, scoring and the
 * renderer (which reads the same track) agree. Without `hoop` nothing is posed (the fixed court is untouched).
 */
import { createWorld, createBallState, createStepper, advance } from './physics.js';
import { createScorer, scorerBegin, scorerStep, scorerResolve, ballTouchesNet, SCORING_GEOMETRY } from './scoring.js';
import { getPosition, CATEGORIES } from './positions.js';
import { clone, isFiniteVec } from './units.js';

export const LIFECYCLE_DEFAULTS = Object.freeze({ timeout: 8 });
const NET_OFF = { x: 0, z: 0 }, NO_NET_OFF = Object.freeze({ x: 0, z: 0 });

/**
 * @param {{ world?: Object, stepper?: Object, timeout?: number }} [opts]
 */
export function createShotLifecycle(opts = {}) {
    const timeout = opts.timeout ?? LIFECYCLE_DEFAULTS.timeout;
    if (!(timeout > 0)) throw new Error('createShotLifecycle: bad timeout');
    const listeners = new Map();
    /* Phase 07: release ids can start above 1 so that two courts of one page (Classic, then Immersive 3D) never
       reuse an id (the stats recorder counts each id once). Default 1, as before. */
    const firstId = opts.firstReleaseId ?? 1;
    if (!Number.isSafeInteger(firstId) || firstId < 1) throw new Error('firstReleaseId must be a positive integer');
    let shot = null, nextId = firstId - 1, releasing = false;
    const lc = {
        world: opts.world || createWorld(),
        stepper: opts.stepper || createStepper(),
        timeout,
        on(type, fn) {
            if (!listeners.has(type)) listeners.set(type, new Set());
            listeners.get(type).add(fn);
            return () => listeners.get(type).delete(fn);
        },
        dribble(speed) { emit('ball:dribble', { speed }); },
        takeoff(attemptId, style) { emit('shot:takeoff', { attemptId, style }); },
        cancelTakeoff(attemptId) { emit('shot:takeoff-cancel', { attemptId }); },
        release, frame, resolveNow
    };
    // views of the ACTIVE shot (null/0 before the first release)
    Object.defineProperties(lc, {
        shot:      { get: () => shot },
        state:     { get: () => (shot ? shot.state : null) },
        scorer:    { get: () => (shot ? shot.scorer : createScorer()) },
        releaseId: { get: () => (shot ? shot.id : 0) },
        position:  { get: () => (shot ? shot.position : null) },
        result:    { get: () => (shot ? shot.result : null) },
        settled:   { get: () => (shot ? shot.settled : false) }
    });
    const netListened = () => { const l = listeners.get('ball:net'); return !!(l && l.size); };
    function emit(type, payload) {
        const set = listeners.get(type);
        const p = Object.freeze(payload);
        if (set) for (const fn of [...set]) fn(p);
        return p;
    }
    /** commit the result to its shot first, then notify */
    function publish(sh, r) {
        const m = sh.meta;                       // captured and validated by release(); publish() cannot throw on it
        const payload = Object.freeze({ releaseId: sh.id, made: r.made, kind: r.kind, reason: r.reason,
            style: m.style, ...(m.finish && { finish: m.finish }), points: r.made ? m.points : 0,
            positionId: m.positionId, distance: m.distance, rimContacts: r.rimContacts,
            boardContacts: r.boardContacts, netTouched: r.netTouched,
            perfectSwish: r.made === true && r.rimContacts === 0 && r.boardContacts === 0, t: r.t });
        sh.result = payload;
        emit('shot:result', payload);
    }
    /** one completed fixed step of shot `sh`; returns false once `sh` is no longer the active shot */
    function onStep(sh, state, events, from, to) {
        for (let i = from; i < to; i++) {
            const e = events[i];
            if (e.surface === 'floor') sh.floorSeen = true;
            emit('ball:contact', { releaseId: sh.id, surface: e.surface, kind: e.kind, speed: e.approachSpeed, t: e.t, point: e.point, normal: e.normal });
            if (shot !== sh) return false;
        }
        if (!sh.netT && !sh.floorSeen && netListened()) {               // Phase 11 audio: first net touch, timestamped
            const off = sh.track ? sh.track.offsetAt(state.t, NET_OFF) : NO_NET_OFF;
            if (ballTouchesNet(state.p, off)) {
                const G = SCORING_GEOMETRY, v = state.v;
                const h = Math.hypot(state.p.x - G.centre.x - off.x, state.p.z - G.centre.z - off.z);
                sh.netT = state.t;
                emit('ball:net', { releaseId: sh.id, t: state.t, speed: Math.hypot(v.x, v.y, v.z), inside: h <= G.entryRadius && v.y < 0,
                                   point: Object.freeze({ x: state.p.x, y: state.p.y, z: state.p.z }) });
                if (shot !== sh) return false;
            }
        }
        const r = scorerStep(sh.scorer, state.pPrev, state.p, state.t - lc.stepper.dt, state.t, events, from, to);
        if (r) { publish(sh, r); if (shot !== sh) return false; }
        if (sh.scorer.phase === 'live' && state.t >= timeout - 1e-9) {
            publish(sh, scorerResolve(sh.scorer, state.t, 'timeout'));
            if (shot !== sh) return false;
        }
        if (state.sleeping && !sh.settled) {
            if (sh.scorer.phase === 'live') {
                publish(sh, scorerResolve(sh.scorer, state.t, 'settled'));
                if (shot !== sh) return false;
            }
            sh.settled = true;
            emit('shot:settled', { releaseId: sh.id, restPos: Object.freeze(clone(state.p)), t: state.t });
            if (shot !== sh) return false;
        }
        if (sh.track) sh.track.pose(lc.world, state.t);       // pose for the NEXT step [t, t + dt]
        return true;
    }
    /**
     * @param {{ position?: string|Object, point?: {x,y,z}, velocity: {x,y,z}, angularVelocity?: {x,y,z}, assistUsed?: boolean,
     *           hoop?: { offsetAt(t, out), pose(world, t) } }} o   hoop: Moving Hoop track (shot time), optional
     * @returns {number} releaseId. Throws (changing nothing) on an unknown position, a missing point, or a
     *   non-finite point/velocity/angularVelocity.
     */
    function release(o) {
        if (releasing) throw new Error('release: re-entered from the superseded-result listener of release()');
        // ---- validate and build everything first; nothing below may throw before the commit ----
        if (!o || typeof o !== 'object') throw new Error('release: options object required');
        let pos = null;
        if (typeof o.position === 'string') {
            pos = getPosition(o.position);
            if (!pos) throw new Error('release: unknown position ' + JSON.stringify(o.position));
        } else if (o.position) {
            pos = o.position;
            if (typeof pos !== 'object') throw new Error('release: position must be a registered id or a position object');
            // own-key check: an inherited name ('toString', '__proto__') or a typo must not reach publish()
            if (typeof pos.category !== 'string' || !Object.hasOwn(CATEGORIES, pos.category))
                throw new Error('release: unknown position category ' + JSON.stringify(pos.category));
            if (pos.id != null && typeof pos.id !== 'string') throw new Error('release: position id must be a string');
        }
        // scoring metadata is captured NOW, before anything is superseded, so publish() never reads the caller's object again
        const finish = ['dunk', 'rim_out', 'layup'].includes(o.finish) ? o.finish : undefined;
        const style = finish === 'rim_out' ? 'dunk' : finish || (o.style === 'fade' || o.style === 'face' ? o.style : 'jump');
        const meta = Object.freeze(pos
            ? { finish, style,
                points: CATEGORIES[pos.category].points, positionId: pos.id ?? null,
                distance: Number.isFinite(pos.distance) ? pos.distance : NaN }
            : { style, points: 0, positionId: null, distance: NaN });
        const point = o.point || (pos && pos.release);
        if (!point) throw new Error('release: need a position or a point');
        if (!isFiniteVec(o.velocity)) throw new Error('release: velocity must be a finite vector');
        const state = createBallState(point, o.velocity, o.angularVelocity);   // also validates point / spin
        const v0 = Object.freeze(clone(o.velocity));
        const w0 = Object.freeze(clone(o.angularVelocity || { x: 0, y: 0, z: 0 }));
        const track = o.hoop || null;
        if (track && !(typeof track.offsetAt === 'function' && typeof track.pose === 'function')) throw new Error('release: hoop must be a moving-hoop track');
        const next = { id: nextId + 1, state, scorer: scorerBegin(createScorer(), nextId + 1, track), position: pos, meta, result: null, settled: false, track,
                       netT: 0, floorSeen: false };
        // ---- commit ----
        if (shot && shot.scorer.phase === 'live') {
            releasing = true;
            try { publish(shot, scorerResolve(shot.scorer, shot.state.t, 'superseded')); }
            finally { releasing = false; }
        }
        nextId = next.id; shot = next;
        if (track) track.pose(lc.world, 0);
        emit('shot:release', { style, ...(meta.finish && { finish: meta.finish }), releaseId: next.id, positionId: meta.positionId, v0, w0, assistUsed: o.assistUsed === true, t: 0 });
        return next.id;
    }
    /** Feed real elapsed time (s). Returns advance()'s { steps, alpha, dropped }. */
    function frame(frameDt) {
        if (!shot) return { steps: 0, alpha: 0, dropped: 0 };
        const sh = shot;
        if (listeners.has('frame:begin')) emit('frame:begin', { releaseId: sh.id, t0: sh.state.t });
        const r = advance(lc.stepper, sh.state, lc.world, frameDt, null, (s, e, f, t) => onStep(sh, s, e, f, t));
        if (listeners.has('frame:end')) emit('frame:end', { releaseId: sh.id, t1: sh.state.t });
        return r;
    }
    /** Host-side cancel (e.g. mode change): resolve an outstanding release with the given reason. */
    function resolveNow(reason = 'cancelled') {
        if (shot && shot.scorer.phase === 'live') publish(shot, scorerResolve(shot.scorer, shot.state.t, reason));
    }
    return lc;
}
