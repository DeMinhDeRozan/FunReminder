/* FunReminder Basketball V2 · audio/shotEvents.js (Phase 11). Pure ES module (no DOM, no clock): turns ONE court's
 * shot lifecycle into the normalised audio events of audio/soundDirector.js, frame by frame.
 *
 * Native lifecycle events reused (core/shotLifecycle.js): shot:takeoff, shot:takeoff-cancel, shot:release, ball:contact, shot:result.
 * Added for audio (Phase 11, also in shotLifecycle.js): ball:net (first net touch, timestamped) and
 * frame:begin / frame:end (the simulation-time bracket of one frame() call).
 *
 *   ball:contact backboard  -> { type: 'board', t, ballId, s: speed (approach m/s), kind }
 *   ball:contact rim        -> { type: 'rim',   ... }
 *   ball:contact floor      -> { type: 'floor', ... }       (kind 'impact' = a bounce, 'contact' = starts to roll)
 *   ball:contact wall/pole  -> nothing (never board, never floor)
 *   ball:net                -> { type: 'net', t, ballId, s: ball speed, inside }
 *   shot:result made        -> { type: 'score', t, ballId, s: ball speed at the make }
 *   shot:result miss        -> { type: 'miss',  t, ballId, s: 0, reason }   (floor / timeout / settled)
 *   shot:result cancelled / superseded -> sink.cancel(ballId)  (no sound, no line)
 * ballId = releaseId; t = simulation seconds since that release (the lifecycle's own clock).
 * Events are collected between frame:begin and frame:end and handed over as one batch (the director sorts by t);
 * events outside a frame (a host cancel, a superseding release) go out at once.
 *
 * At release the predicted contact trace comes from core/assist.js simulateShot({ trace }) on an independent world
 * (same colliders, same Moving Hoop track, real release point, v0, w0 after any assist correction). It is only
 * used to choose sounds: never for results, stats or reminders.
 */
import { simulateShot } from '../core/assist.js';
import { createWorld } from '../core/physics.js';
import { createCourtColliders } from '../core/colliders.js';
import { bindHoopWorld } from '../core/movingHoop.js';
import { shotCategory } from './soundDirector.js';

const SURFACE = Object.freeze({ backboard: 'board', rim: 'rim', floor: 'floor' });
const DROPPED = new Set(['cancelled', 'superseded']);

/** predicted { k, t, s } trace of the shot that lc has just released (independent world: nothing is shared) */
export function predictTrace(lc) {
    const st = lc.state, sh = lc.shot;
    if (!st || !sh) return [];
    const track = sh.track || null;
    const world = createWorld(lc.world.params, createCourtColliders({ walls: true }));
    if (track) bindHoopWorld(world);
    const trace = [];
    try {
        simulateShot({ x: st.p.x, y: st.p.y, z: st.p.z }, { x: st.v.x, y: st.v.y, z: st.v.z },
                     { world, angularVelocity: { x: st.w.x, y: st.w.y, z: st.w.z }, track, trace });
    } catch (e) { return []; }
    return trace;
}

/**
 * @param {Object} lc a court's shot lifecycle
 * @param {{ takeoff?(p), cancelTakeoff?(p), release(o), frame(ballId, t0), events(list), cancel(ballId) }} sink
 * @param {{ predict?: boolean }} [opts]
 * @returns {() => void} detach
 */
export function attachShotEvents(lc, sink, opts = {}) {
    const offs = [];
    let batch = null;
    const push = e => { if (batch) batch.push(e); else sink.events([e]); };
    offs.push(lc.on('ball:dribble', p => sink.dribble?.(p.speed)));
    // Takeoff is an attempt, not a release. It can still be cancelled.
    offs.push(lc.on('shot:takeoff', p => sink.takeoff?.(p)));
    offs.push(lc.on('shot:takeoff-cancel', p => sink.cancelTakeoff?.(p)));
    offs.push(lc.on('shot:release', p => {
        const st = lc.state, pos = lc.position;
        const point = st ? { x: st.p.x, y: st.p.y, z: st.p.z } : null;
        const trace = opts.predict === false ? [] : predictTrace(lc);
        sink.release({ ballId: p.releaseId, trace, point, positionId: p.positionId,
                       category: p.finish ? p.style : shotCategory({ category: pos && pos.category, point }) });
    }));
    offs.push(lc.on('frame:begin', p => { batch = []; sink.frame(p.releaseId, p.t0); }));
    offs.push(lc.on('frame:end', () => { const b = batch; batch = null; if (b && b.length) sink.events(b); }));
    offs.push(lc.on('ball:contact', e => {
        const type = SURFACE[e.surface];
        if (type) push({ type, t: e.t, ballId: e.releaseId, s: e.speed, kind: e.kind });
    }));
    offs.push(lc.on('ball:net', e => push({ type: 'net', t: e.t, ballId: e.releaseId, s: e.speed, inside: e.inside })));
    offs.push(lc.on('shot:result', p => {
        if (DROPPED.has(p.reason)) { sink.cancel(p.releaseId); return; }
        const v = lc.releaseId === p.releaseId && lc.state ? lc.state.v : null;
        if (p.made) push({ type: 'score', t: p.t, ballId: p.releaseId, s: v ? Math.hypot(v.x, v.y, v.z) : 0 });
        else push({ type: 'miss', t: p.t, ballId: p.releaseId, s: 0, reason: p.reason });
    }));
    return () => { for (const off of offs.splice(0)) off(); batch = null; };
}
