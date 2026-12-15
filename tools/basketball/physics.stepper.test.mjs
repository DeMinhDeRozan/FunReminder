// Phase 02B · fixed-step driver (advance), frame-rate invariance, hitches, dropped-time accounting, snapshot
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as Ph from '../../web/js/basketball/core/physics.js';
import { near, stateJSON } from './_helpers.mjs';

const DT = 1 / 240;
/* a busy scene: a spinning shot off the board and rim onto the floor */
const scene = () => Ph.createBallState({ x: 0.6, y: 3.9, z: 0.15 }, { x: -2.2, y: 1.0, z: 0 }, { x: 0, y: 0, z: -12 });

test('stepper defaults: dt 1/240, maxFrameDt 0.25 s, maxSubSteps 24', () => {
    const s = Ph.createStepper();
    assert.deepEqual(s, { dt: 1 / 240, accumulator: 0, maxSubSteps: 24, maxFrameDt: 0.25, droppedTime: 0 });
    assert.throws(() => Ph.createStepper({ dt: 0 })); assert.throws(() => Ph.createStepper({ maxSubSteps: 2.5 }));
});

test('equal elapsed time at 10/24/30/60/120/144/240 FPS gives identical steps, states and events', (t) => {
    const T = 3, out = [];
    for (const fps of [10, 24, 30, 60, 120, 144, 240]) {
        const w = Ph.createWorld(), st = Ph.createStepper(), s = scene(), ev = [];
        let steps = 0, dropped = 0;
        for (let f = 0; f < fps * T; f++) {
            const r = Ph.advance(st, s, w, 1 / fps, ev);
            steps += r.steps; dropped += r.dropped;
            assert.ok(r.alpha >= 0 && r.alpha < 1, `alpha ${r.alpha}`);
            assert.ok(r.steps <= 24);
        }
        out.push({ fps, steps, dropped, state: stateJSON(s), events: JSON.stringify(ev), n: ev.length, acc: st.accumulator });
    }
    const ref = out[out.length - 1];
    for (const o of out) {
        assert.equal(o.steps, 720, `${o.fps} FPS steps`); assert.equal(o.dropped, 0, `${o.fps} FPS dropped`);
        assert.equal(o.state, ref.state, `${o.fps} FPS final state`); assert.equal(o.events, ref.events, `${o.fps} FPS events`);
        assert.ok(o.acc < 1e-9);
    }
    t.diagnostic(`3 s at 10/24/30/60/120/144/240 FPS: 720 steps each, ${ref.n} identical events, bit-identical final state, 0 s dropped`);
});

test('a hitch: frame clamp and sub-step cap each drop time once, the fraction is kept, totals balance', (t) => {
    const w = Ph.createWorld(), st = Ph.createStepper(), s = scene(), ev = [];
    const frames = [1 / 144, 1 / 144, 0.5, 1 / 60, 0.2, 1 / 60, NaN, -1, 0];
    let fed = 0, steps = 0, dropped = 0;
    const res = frames.map(f => { const r = Ph.advance(st, s, w, f, ev); if (f > 0) fed += f; steps += r.steps; dropped += r.dropped; return r; });
    // frame 3 (0.5 s): 0.25 s clamped off, then 60 + fraction steps wanted, 24 run, 36 dropped
    near(res[2].dropped, 0.25 + 36 * (1 / 240), 1e-12); assert.equal(res[2].steps, 24);
    near(res[2].alpha, res[1].alpha, 1e-9, 'fraction preserved across the hitch');
    // frame 5 (0.2 s): no clamp, 48 + fraction wanted, 24 run, 24 dropped
    assert.equal(res[4].steps, 24); near(res[4].dropped, 24 / 240, 1e-12);
    for (const k of [6, 7, 8]) { assert.equal(res[k].steps, 0); assert.equal(res[k].dropped, 0); }
    for (const r of res) assert.ok(r.alpha >= 0 && r.alpha < 1);
    near(fed, steps * st.dt + st.droppedTime + st.accumulator, 1e-12, 'time fed = simulated + dropped + remainder');
    near(st.droppedTime, dropped, 1e-15);
    near(s.t, steps * st.dt, 1e-12);
    t.diagnostic(`hitch run: fed ${fed.toFixed(6)} s = ${steps} steps (${(steps * st.dt).toFixed(6)} s) + dropped ${st.droppedTime.toFixed(6)} s + remainder ${st.accumulator.toExponential(3)} s`);
});

test('below 10 FPS the simulation runs slower than real time instead of spiralling', () => {
    const w = Ph.createWorld(), st = Ph.createStepper(), s = scene();
    for (let f = 0; f < 50; f++) { const r = Ph.advance(st, s, w, 1 / 5, []); assert.equal(r.steps, 24); }
    near(s.t, 50 * 24 / 240, 1e-9); near(st.droppedTime, 50 * (0.2 - 0.1), 1e-9);
});

test('snapshot copies into caller-owned storage and stays independent', () => {
    const w = Ph.createWorld(), s = scene();
    for (let i = 0; i < 30; i++) Ph.step(s, w, DT);
    const out = Ph.snapshot(s, {}), p = out.p, q = out.q;
    assert.deepEqual(out.p, s.p); assert.notEqual(out.p, s.p); assert.notEqual(out.q, s.q); assert.equal(out.t, s.t);
    out.p.x = 99; assert.notEqual(s.p.x, 99);
    Ph.step(s, w, DT); assert.equal(out.p.x, 99);
    Ph.snapshot(s, out); assert.equal(out.p, p); assert.equal(out.q, q); assert.deepEqual(out.p, s.p);   // reused objects
    assert.deepEqual(Object.keys(Ph.snapshot(s)).sort(), ['p', 'pPrev', 'q', 'restTime', 'sleeping', 't', 'v', 'w']);
});
