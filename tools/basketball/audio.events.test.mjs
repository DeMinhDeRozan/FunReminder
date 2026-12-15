// Phase 11 · audio events: lifecycle ball:net / frame brackets, simulateShot trace, attachShotEvents normalisation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createShotLifecycle } from '../../web/js/basketball/core/shotLifecycle.js';
import * as A from '../../web/js/basketball/core/assist.js';
import { createWorld } from '../../web/js/basketball/core/physics.js';
import { createCourtColliders } from '../../web/js/basketball/core/colliders.js';
import { getPosition, POSITIONS } from '../../web/js/basketball/core/positions.js';
import { createMovingHoop, hoopTrack, bindHoopWorld } from '../../web/js/basketball/core/movingHoop.js';
import { attachShotEvents, predictTrace } from '../../web/js/basketball/audio/shotEvents.js';

const courtLc = () => createShotLifecycle({ world: bindHoopWorld(createWorld(undefined, createCourtColliders({ walls: true }))) });
/** a sweep of real shots: each position, solved speed × factors, a few aim offsets */
function sweep() {
    const out = [];
    for (const pos of POSITIONS) {
        const sol = A.solvePosition(pos);
        for (const f of [0.93, 0.97, 0.99, 1, 1.01, 1.03, 1.06]) for (const yaw of [0, 0.012, -0.02]) {
            const v = A.launchVelocity(pos.release, sol.angleDeg, sol.speed * f);
            const c = Math.cos(yaw), s = Math.sin(yaw);
            out.push({ pos, v: { x: v.x * c - v.z * s, y: v.y, z: v.x * s + v.z * c } });
        }
    }
    return out;
}
function realShot(lc, shot, frames = 400, dt = 1 / 60, extra = {}) {
    const log = [];
    for (const k of ['ball:contact', 'ball:net', 'shot:result', 'frame:begin', 'frame:end']) lc.on(k, p => log.push([k, p]));
    lc.release({ position: shot.pos.id, velocity: shot.v, angularVelocity: A.releaseSpin(shot.v), ...extra });
    let floor = false;
    for (let i = 0; i < frames && !floor; i++) { lc.frame(dt); floor = log.some(e => e[0] === 'ball:contact' && e[1].surface === 'floor'); }
    return log;
}
const lettersOf = log => {
    const L = [];
    for (const [k, p] of log) {
        if (k === 'ball:contact' && { backboard: 1, rim: 1, floor: 1 }[p.surface]) L.push({ k: { backboard: 'B', rim: 'R', floor: 'F' }[p.surface], t: p.t });
        if (k === 'shot:result' && p.made) L.push({ k: 'S', t: p.t });
    }
    return L;
};

test('ball:net: at most one per release, before the first floor contact; every netTouched result had one, earlier', () => {
    let touched = 0, grazes = 0;
    for (const shot of sweep()) {
        const lc = courtLc(), log = realShot(lc, shot);
        const nets = log.filter(e => e[0] === 'ball:net'), res = log.find(e => e[0] === 'shot:result');
        assert.ok(nets.length <= 1);
        const firstFloor = log.find(e => e[0] === 'ball:contact' && e[1].surface === 'floor');
        if (nets.length && firstFloor) assert.ok(nets[0][1].t <= firstFloor[1].t + 1e-9);
        if (res && res[1].netTouched) { touched++; assert.ok(nets.length === 1 && nets[0][1].t <= res[1].t + 1e-9, 'net event for a netTouched result'); }
        if (nets.length && res && !res[1].made) grazes++;
    }
    assert.ok(touched > 20, 'sweep touches the net often: ' + touched);
    assert.ok(grazes > 0, 'at least one net touch without a make in the sweep: ' + grazes);
});
test('no ball:net / frame listener: results are byte-identical (the audio hooks change nothing)', () => {
    for (const shot of sweep().filter((_, i) => i % 7 === 0)) {
        const a = courtLc(), b = courtLc(), ra = [], rb = [];
        a.on('shot:result', p => ra.push(p)); b.on('shot:result', p => rb.push(p));
        b.on('ball:net', () => {}); b.on('frame:begin', () => {}); b.on('frame:end', () => {});
        for (const lc of [a, b]) { lc.release({ position: shot.pos.id, velocity: shot.v, angularVelocity: A.releaseSpin(shot.v) }); for (let i = 0; i < 300; i++) lc.frame(1 / 60); }
        assert.equal(JSON.stringify([ra, a.state]), JSON.stringify([rb, b.state]));
    }
});
test('frame:begin / frame:end bracket the events of each frame in simulation time', () => {
    const lc = courtLc(), log = realShot(lc, sweep()[3]);
    let open = null;
    for (const [k, p] of log) {
        if (k === 'frame:begin') { assert.equal(open, null); open = p.t0; continue; }
        if (k === 'frame:end') { assert.ok(p.t1 >= open); open = null; continue; }
        if (open !== null) assert.ok(p.t > open - 1e-12);
    }
});
test('trace: simulateShot({ trace }) equals the real B/R/S/F sequence and times; result unchanged; ends at the first F', () => {
    let same = 0, n = 0, made = 0;
    for (const shot of sweep()) {
        const lc = courtLc(), log = realShot(lc, shot);
        const trace = [], r1 = A.simulateShot(shot.pos.release, shot.v, { angularVelocity: A.releaseSpin(shot.v), world: createWorld(undefined, createCourtColliders({ walls: true })), trace });
        const r0 = A.simulateShot(shot.pos.release, shot.v, { angularVelocity: A.releaseSpin(shot.v), world: createWorld(undefined, createCourtColliders({ walls: true })) });
        assert.deepEqual(r1, r0, 'the trace does not change the result');
        const real = lettersOf(log);
        n++;
        if (JSON.stringify(real.map(x => [x.k, +x.t.toFixed(9)])) === JSON.stringify(trace.map(x => [x.k, +x.t.toFixed(9)]))) same++;
        if (trace.some(x => x.k === 'S')) { made++; assert.ok(trace[trace.length - 1].k === 'F' || trace[trace.length - 1].t > 7.9, 'traced on to the first F after the make'); }
        assert.ok(trace.filter(x => x.k === 'F').length <= 1);
    }
    assert.equal(same, n, 'prediction matches reality for every deterministic shot');
    assert.ok(made > 10);
});
test('trace with a Moving Hoop track matches the real moving shot', () => {
    const pos = getPosition('three_top'), h = createMovingHoop({ axis: { x: 0, z: 1 } });
    for (const t0 of [0, 1.1, 2.7]) {
        const track = hoopTrack(h, t0), sol = A.solveMovingShot(pos.release, pos, track);
        const v = sol && sol.velocity ? sol.velocity : A.launchVelocity(pos.release, A.solvePosition(pos).angleDeg, A.solvePosition(pos).speed);
        const lc = courtLc(), events = [];
        const detach = attachShotEvents(lc, { release: o => events.push(['release', o]), frame: () => {}, events: l => events.push(...l.map(e => ['ev', e])), cancel: id => events.push(['cancel', id]) });
        lc.release({ position: pos.id, velocity: v, angularVelocity: A.releaseSpin(v), hoop: track });
        for (let i = 0; i < 400; i++) { lc.frame(1 / 60); if (events.some(e => e[0] === 'ev' && e[1].type === 'floor')) break; }
        detach();
        const pred = events[0][1].trace.map(x => x.k + '@' + x.t.toFixed(6));
        const real = [];
        for (const [k, e] of events) if (k === 'ev' && e.type !== 'net' && e.type !== 'miss') real.push({ board: 'B', rim: 'R', floor: 'F', score: 'S' }[e.type] + '@' + e.t.toFixed(6));
        assert.deepEqual(real.slice(0, pred.length), pred, 't0 ' + t0);
    }
});
test('attachShotEvents: normalised { type, t, ballId, s }; wall/pole dropped; cancel on cancelled/superseded; one batch per frame', () => {
    const lc = courtLc(), got = { release: [], frames: 0, batches: [], cancel: [] };
    const detach = attachShotEvents(lc, { release: o => got.release.push(o), frame: () => got.frames++, events: l => got.batches.push(l), cancel: id => got.cancel.push(id) });
    const pos = getPosition('ft'), sol = A.solvePosition(pos), v = A.launchVelocity(pos.release, sol.angleDeg, sol.speed);
    const id = lc.release({ position: 'ft', velocity: v, angularVelocity: A.releaseSpin(v) });
    for (let i = 0; i < 200; i++) lc.frame(1 / 60);
    assert.equal(got.release.length, 1);
    assert.equal(got.release[0].ballId, id);
    assert.equal(got.release[0].category, 'free_throw');
    assert.ok(got.release[0].trace.length >= 2);
    const all = got.batches.flat();
    for (const e of all) {
        assert.ok(['board', 'rim', 'floor', 'net', 'score', 'miss'].includes(e.type), e.type);
        assert.equal(e.ballId, id); assert.ok(Number.isFinite(e.t) && Number.isFinite(e.s));
    }
    assert.equal(all.filter(e => e.type === 'score').length, 1);
    assert.ok(all.some(e => e.type === 'net'));
    // a superseding release cancels the old ball, a host cancel too
    const id2 = lc.release({ position: 'ft', velocity: v, angularVelocity: A.releaseSpin(v) });
    lc.frame(0.1);
    lc.release({ position: 'ft', velocity: v, angularVelocity: A.releaseSpin(v) });
    assert.deepEqual(got.cancel, [id2]);
    lc.resolveNow('cancelled');
    assert.equal(got.cancel.length, 2);
    detach();
    const n = got.batches.length;
    lc.release({ position: 'ft', velocity: v }); lc.frame(0.5);
    assert.equal(got.batches.length, n, 'detached: nothing more');
});
test('pickup release (point, no spot) is classed by distance', () => {
    const lc = courtLc(), got = [];
    attachShotEvents(lc, { release: o => got.push(o), frame: () => {}, events: () => {}, cancel: () => {} });
    for (const [x, want] of [[4.224, 'free_throw'], [5.5, 'two'], [7.2, 'three'], [13, 'logo'], [22, 'full_court']]) {
        lc.release({ point: { x, y: 2.0, z: 0 }, velocity: { x: -5, y: 6, z: 0 } });
        assert.equal(got[got.length - 1].category, want, String(x));
        assert.equal(got[got.length - 1].positionId, null);
    }
});
test('predictTrace on an idle lifecycle is empty', () => {
    assert.deepEqual(predictTrace(courtLc()), []);
});

/* Phase 12: the category the commentary uses is the one captured at shot:release, once per releaseId */
test('P12 rack releases keep their spot category (all 11 spots); a pickup is classed by where it really left the hand', () => {
    const lc = courtLc(), got = [];
    attachShotEvents(lc, { release: o => got.push(o), frame: () => {}, events: () => {}, cancel: () => {} });
    for (const pos of POSITIONS) {
        lc.release({ position: pos.id, velocity: { x: -5, y: 6, z: 0 } });
        assert.equal(got[got.length - 1].category, pos.category, pos.id);
    }
    // a pickup throw from beside the right-wing three spot, inside the arc: two, not three (the real release point decides)
    const wing = getPosition('three_wing_right').release;
    lc.release({ point: { x: wing.x * 0.7, y: 2, z: wing.z * 0.7 }, velocity: { x: -5, y: 6, z: 0 } });
    assert.equal(got[got.length - 1].category, 'two');
});
test('P12 one release event per releaseId; a spot change mid-flight does not reach the captured category; no pull -> no event', () => {
    const lc = courtLc(), got = [];
    attachShotEvents(lc, { release: o => got.push(o), frame: () => {}, events: () => {}, cancel: () => {} });
    for (let i = 0; i < 30; i++) lc.frame(1 / 60);                // idle frames: nothing
    assert.equal(got.length, 0);
    const pos = getPosition('logo'), sol = A.solvePosition(pos);
    lc.release({ position: 'logo', velocity: A.launchVelocity(pos.release, sol.angleDeg, sol.speed) });
    const cat = got[0].category;
    for (let i = 0; i < 60; i++) lc.frame(1 / 60);                // the host changes #hoopPos meanwhile: the lifecycle keeps its shot
    assert.equal(cat, 'logo'); assert.equal(got.length, 1);
    assert.equal(lc.position.category, 'logo');
});
