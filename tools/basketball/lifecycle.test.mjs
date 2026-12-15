// Phase 02C · shot lifecycle + advance() per-step observer
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as Ph from '../../web/js/basketball/core/physics.js';
import { createShotLifecycle } from '../../web/js/basketball/core/shotLifecycle.js';
import * as A from '../../web/js/basketball/core/assist.js';
import { getPosition } from '../../web/js/basketball/core/positions.js';

const ft = getPosition('ft'), sol = A.solvePosition(ft);
const make = (f = 1) => A.launchVelocity(ft.release, sol.angleDeg, sol.speed * f);
function record(lc) { const log = []; for (const k of ['shot:release', 'shot:result', 'shot:settled']) lc.on(k, p => log.push([k, p])); return log; }
const results = log => log.filter(e => e[0] === 'shot:result').map(e => e[1]);

test('advance() observer sees every step in order; results identical with and without it', () => {
    const w = Ph.createWorld(), a = Ph.createBallState(ft.release, make()), b = Ph.createBallState(ft.release, make());
    const sa = Ph.createStepper(), sb = Ph.createStepper(), ea = [], eb = [];
    let calls = 0, lastT = 0, covered = 0;
    for (let i = 0; i < 20; i++) {
        const ra = Ph.advance(sa, a, w, 0.1, ea);
        const rb = Ph.advance(sb, b, w, 0.1, eb, (s, ev, from, to) => {
            calls++; assert.ok(s.t > lastT); lastT = s.t; assert.equal(from, covered); covered = to;
        });
        assert.deepEqual(ra, rb);
    }
    assert.equal(calls, 20 * 24); assert.equal(covered, eb.length);
    assert.deepEqual(JSON.stringify([a, ea]), JSON.stringify([b, eb]));
    assert.equal(sa.droppedTime, sb.droppedTime);
});

test('one result per release; clean reset on the next release; superseded resolution', () => {
    const lc = createShotLifecycle(), log = record(lc);
    const id1 = lc.release({ position: 'ft', velocity: make() });
    for (let i = 0; i < 60; i++) lc.frame(1 / 30);               // 2 s: made, then more steps
    let r = results(log); assert.equal(r.length, 1); assert.equal(r[0].releaseId, id1); assert.equal(r[0].kind, 'swish'); assert.equal(r[0].points, 1);
    const id2 = lc.release({ position: 'ft', velocity: make(1.035) });
    assert.equal(lc.scorer.rimContacts, 0); assert.equal(lc.state.t, 0); assert.ok(id2 > id1);
    lc.frame(0.2);
    const id3 = lc.release({ position: 'ft', velocity: make() });        // id2 still in flight
    r = results(log); assert.equal(r.length, 2); assert.equal(r[1].releaseId, id2); assert.equal(r[1].reason, 'superseded');
    for (let i = 0; i < 60; i++) lc.frame(1 / 30);
    r = results(log); assert.equal(r.length, 3); assert.equal(r[2].releaseId, id3); assert.equal(r[2].made, true);
    assert.equal(log.filter(e => e[0] === 'shot:release').length, 3);
});

test('a frame that batches many steps completes the make before its last step', () => {
    const lc = createShotLifecycle(), log = record(lc);
    lc.release({ position: 'ft', velocity: make() });
    const ref = A.simulateShot(ft.release, make());
    while (lc.state.t < ref.t - 0.05) lc.frame(1 / 240);
    const before = lc.state.t;
    const st = lc.frame(0.1);                                       // 24 steps in one call
    assert.equal(st.steps, 24);
    const r = results(log)[0];
    assert.ok(r && r.t > before && r.t < lc.state.t - 1 / 240, 'result inside the batch, not at its end');
    assert.equal(r.t, ref.t);
});

test('same shot at 10, 60 and 144 FPS: identical result, kind and simulation timestamp', (t) => {
    const got = [10, 60, 144].map(fps => {
        const lc = createShotLifecycle(), log = record(lc);
        lc.release({ position: 'ft', velocity: make(0.995) });
        for (let i = 0; i < fps * 3; i++) lc.frame(1 / fps);
        return results(log)[0];
    });
    t.diagnostic(got.map(r => `${r.kind} t=${r.t}`).join(' | '));
    for (const r of got) { assert.equal(r.made, got[0].made); assert.equal(r.kind, got[0].kind); assert.equal(r.t, got[0].t); }
    assert.equal(got[0].kind, 'rim-in');
});

test('gameplay timeout resolves while the ball is still moving; physics continues and settles later', (t) => {
    const lc = createShotLifecycle({ timeout: 0.5 }), log = record(lc);
    lc.release({ position: 'ft', velocity: make() });
    for (let i = 0; i < 240 * 30 && !log.some(e => e[0] === 'shot:settled'); i++) lc.frame(1 / 60);
    const r = results(log), settled = log.find(e => e[0] === 'shot:settled');
    assert.equal(r.length, 1); assert.equal(r[0].reason, 'timeout'); assert.equal(r[0].made, false);
    assert.ok(Math.abs(r[0].t - 0.5) < 1 / 240 + 1e-9);
    assert.ok(settled, 'physical sleep reported separately'); assert.ok(settled[1].t > r[0].t + 1);
    assert.ok(Math.abs(settled[1].restPos.y - 0.12) < 1e-3, 'came to rest on the floor by physics');
    t.diagnostic(`timeout at ${r[0].t.toFixed(4)} s, settled at ${settled[1].t.toFixed(4)} s`);
    // the ball was not stopped or moved by the timeout: same trajectory as an untimed lifecycle
    const lc2 = createShotLifecycle(); lc2.release({ position: 'ft', velocity: make() });
    while (lc2.state.t < lc.state.t - 1e-9) lc2.frame(1 / 60);
    assert.deepEqual(lc2.state.p, lc.state.p);
});

test('ball:contact events are forwarded with the release id; payloads frozen', () => {
    const lc = createShotLifecycle(), c = [];
    lc.on('ball:contact', p => c.push(p));
    const id = lc.release({ position: 'ft', velocity: make(1.035) });
    for (let i = 0; i < 90; i++) lc.frame(1 / 30);
    assert.ok(c.some(e => e.surface === 'backboard') && c.some(e => e.surface === 'rim'));
    assert.ok(c.every(e => e.releaseId === id && Object.isFrozen(e)));
});

/* ---------- Phase 02C follow-up: re-entrancy and atomic release ---------- */
const DT = 1 / 240;
const drop = () => ({ point: { x: 5, y: 0.121, z: 0 }, velocity: { x: 0, y: -2, z: 0 } });
const high = () => ({ point: { x: 5, y: 2, z: 0 }, velocity: { x: 0, y: 0, z: 0 } });   // in the air for ~0.6 s
const ftShot = () => ({ position: 'ft', velocity: { x: -4, y: 6, z: 0 } });
function runUntil(lc, pred, maxFrames = 2400) { for (let i = 0; i < maxFrames && !pred(); i++) lc.frame(1 / 60); }

test('A: release() from a ball:contact listener — old ball dropped, new ball isolated and later gets its own outcome', () => {
    const lc = createShotLifecycle(), log = record(lc), contacts = [], seen = {};
    lc.on('ball:contact', p => contacts.push(p));
    let once = true;
    lc.on('ball:contact', () => {
        if (!once) return; once = false;
        seen.resultInside = lc.result; seen.idInside = lc.releaseId;
        seen.id2 = lc.release(ftShot());
    });
    lc.on('shot:result', p => { if (p.releaseId === 1) seen.resultOf1 = p; });
    lc.release(drop());
    const fr = lc.frame(0.1);
    assert.equal(seen.resultInside, null, 'release 1 unresolved inside its own contact callback');
    assert.equal(seen.idInside, 1); assert.equal(seen.id2, 2); assert.equal(lc.releaseId, 2);
    // release 1: exactly one result (superseded), committed to lc.result of the callback's view
    let r = results(log); assert.equal(r.length, 1); assert.equal(r[0].releaseId, 1); assert.equal(r[0].reason, 'superseded');
    // nothing of the old ball leaks onto release 2 within the same batch
    assert.equal(lc.state.t, 0, 'new ball has not consumed any time yet');
    assert.equal(lc.scorer.phase, 'live'); assert.equal(lc.result, null);
    assert.ok(contacts.length === 1 && contacts[0].releaseId === 1, 'only the old ball\'s first contact was reported');
    assert.ok(fr.steps < 24, 'batch stopped when the ball was replaced');
    // time policy: unused whole steps stay in the accumulator and go to the NEW ball on the next frame
    const carried = 24 - fr.steps;
    assert.ok(Math.abs(lc.stepper.accumulator - carried * DT) < 1e-9);
    const nx = lc.frame(0);
    assert.equal(nx.steps, carried); assert.ok(Math.abs(lc.state.t - carried * DT) < 1e-9);
    // release 2 finishes on its own, once, with its own id and simulation time
    runUntil(lc, () => results(log).length >= 2);
    r = results(log); assert.equal(r.length, 2); assert.equal(r[1].releaseId, 2);
    assert.ok(r[1].t > 0 && r[1].t <= lc.state.t + 1e-9); assert.equal(lc.result, r[1]);
    assert.ok(log.filter(e => e[0] === 'shot:release').map(e => e[1].releaseId).join() === '1,2');
    assert.ok(contacts.filter(c => c.releaseId === 2).every(c => c.t > 0));
});

test('A\': the superseded result is committed before its listener runs', () => {
    const lc = createShotLifecycle(); let inside;
    lc.release(high());
    lc.on('shot:result', p => { inside = [lc.result, lc.releaseId, p]; });
    lc.frame(1 / 240);                                       // ball not yet resolved
    lc.release(ftShot());
    assert.equal(inside[2].reason, 'superseded'); assert.equal(inside[0], inside[2]); assert.equal(inside[1], 1);
    assert.equal(lc.releaseId, 2); assert.equal(lc.result, null);
});

test('B: release() from a shot:result listener — lc.result tracks the active release, in the callback and after', () => {
    const lc = createShotLifecycle(), log = record(lc), contacts = [], seen = {};
    lc.on('ball:contact', p => contacts.push(p));
    lc.on('shot:result', p => {
        if (p.releaseId !== 1) return;
        seen.inside = lc.result; seen.payload = p; seen.idInside = lc.releaseId;
        seen.id2 = lc.release(ftShot());
    });
    lc.release(drop());
    const fr = lc.frame(0.1);
    assert.equal(seen.inside, seen.payload, 'result committed before notification'); assert.equal(seen.idInside, 1);
    assert.equal(seen.payload.reason, 'floor'); assert.equal(seen.id2, 2);
    assert.equal(lc.releaseId, 2); assert.equal(lc.scorer.phase, 'live');
    assert.equal(lc.result, null, 'lc.result does not keep release 1\'s result once release 2 is active');
    assert.equal(lc.state.t, 0); assert.ok(fr.steps < 24);
    assert.equal(results(log).length, 1); assert.equal(contacts.filter(c => c.releaseId === 1).length, 1);
    lc.frame(0.05);                                           // a subsequent frame: carried steps + new time, all on ball 2
    assert.ok(lc.state.t > 0);
    runUntil(lc, () => results(log).length >= 2);
    const r = results(log); assert.equal(r.length, 2); assert.equal(r[1].releaseId, 2); assert.equal(lc.result, r[1]);
    assert.ok(contacts.filter(c => c.releaseId === 2).length >= 1);
    assert.equal(log.filter(e => e[0] === 'shot:settled').filter(e => e[1].releaseId === 1).length, 0, 'old ball never reports settled');
});

test('replacement from a settled/timeout callback never attributes later events to the old ball', () => {
    const lc = createShotLifecycle({ timeout: 0.5 }), log = record(lc);
    let swapped = false;
    lc.on('shot:result', p => { if (p.releaseId === 1 && p.reason === 'timeout' && !swapped) { swapped = true; lc.release(ftShot()); } });
    lc.release({ position: 'ft', velocity: make() });
    for (let i = 0; i < 60 && lc.releaseId === 1; i++) lc.frame(1 / 60);
    assert.equal(lc.releaseId, 2); assert.equal(lc.state.t, 0);
    runUntil(lc, () => results(log).length >= 2 && log.some(e => e[0] === 'shot:settled' && e[1].releaseId === 2), 4000);
    for (const [k, p] of log) if (k === 'shot:settled') assert.equal(p.releaseId, 2);
    assert.deepEqual(results(log).map(r => r.releaseId), [1, 2]);
});

test('failed release is atomic: unknown position, non-finite velocity, non-finite point/spin leave the live shot untouched', () => {
    const lc = createShotLifecycle(), log = record(lc), contacts = [];
    lc.on('ball:contact', p => contacts.push(p));
    const id = lc.release(high());
    lc.frame(1 / 60);
    const before = { state: lc.state, scorer: lc.scorer, shot: lc.shot, t: lc.state.t, nLog: log.length };
    const bad = [
        { position: 'typo', velocity: { x: -4, y: 6, z: 0 } },
        { position: 'typo', point: { x: 1, y: 2, z: 0 }, velocity: { x: -4, y: 6, z: 0 } },
        { position: 'ft', velocity: { x: NaN, y: 6, z: 0 } },
        { position: 'ft', velocity: { x: 0, y: Infinity, z: 0 } },
        { position: 'ft' },
        { velocity: { x: 1, y: 1, z: 0 } },
        { point: { x: 1, y: NaN, z: 0 }, velocity: { x: 1, y: 1, z: 0 } },
        { position: 'ft', velocity: { x: 1, y: 1, z: 0 }, angularVelocity: { x: 0, y: NaN, z: 0 } },
        null
    ];
    for (const o of bad) {
        assert.throws(() => lc.release(o));
        assert.equal(lc.releaseId, id); assert.equal(lc.state, before.state); assert.equal(lc.scorer, before.scorer);
        assert.equal(lc.shot, before.shot); assert.equal(lc.result, null); assert.equal(lc.scorer.phase, 'live');
        assert.equal(lc.state.t, before.t); assert.equal(log.length, before.nLog, 'no event emitted');
    }
    assert.ok(!results(log).some(r => r.reason === 'superseded'));
    runUntil(lc, () => results(log).length >= 1);
    const r = results(log); assert.equal(r.length, 1); assert.equal(r[0].releaseId, id); assert.equal(r[0].reason, 'floor');
    assert.ok(contacts.length >= 1 && contacts.every(c => c.releaseId === id));
});

test('valid point-only release still works, and a failed release after a finished shot changes nothing', () => {
    const lc = createShotLifecycle(), log = record(lc);
    const id = lc.release(drop());
    runUntil(lc, () => results(log).length >= 1);
    assert.equal(id, 1); assert.equal(results(log)[0].positionId, null);
    const res = lc.result;
    assert.throws(() => lc.release({ position: 'nope', velocity: { x: 0, y: 0, z: 0 } }));
    assert.equal(lc.result, res); assert.equal(lc.releaseId, 1);
    assert.equal(lc.release({ point: { x: 3, y: 1, z: 0 }, velocity: { x: 0, y: 0, z: 0 } }), 2);
    assert.equal(lc.result, null); assert.equal(lc.state.t, 0);
});

test('advance(): an observer returning false stops the batch and keeps the unused steps', () => {
    const w = Ph.createWorld(), s = Ph.createBallState(ft.release, make()), st = Ph.createStepper();
    let n = 0;
    const r = Ph.advance(st, s, w, 0.1, null, () => (++n === 5 ? false : undefined));
    assert.equal(r.steps, 5); assert.ok(Math.abs(s.t - 5 * DT) < 1e-12);
    assert.ok(Math.abs(st.accumulator - 19 * DT) < 1e-9);
    assert.equal(Ph.advance(st, s, w, 0).steps, 19);
});

// Phase 03 · malformed position object (copied from getPosition('ft') with a bad category)
test('malformed position object is rejected before superseding; the live shot finishes exactly once', () => {
    const lc = createShotLifecycle(), log = record(lc);
    const id = lc.release({ position: 'ft', velocity: make() });        // live clean make
    lc.frame(0.2);
    assert.equal(lc.scorer.phase, 'live');
    const before = { shot: lc.shot, t: lc.state.t, n: log.length };
    for (const category of ['typo', 'toString', '__proto__', 'constructor', undefined, 3]) {
        const bad = { ...getPosition('ft'), category };
        assert.throws(() => lc.release({ position: bad, velocity: make() }), /category/);
        assert.equal(lc.shot, before.shot); assert.equal(lc.releaseId, id); assert.equal(lc.state.t, before.t);
        assert.equal(lc.scorer.phase, 'live'); assert.equal(log.length, before.n);
    }
    assert.throws(() => lc.release({ position: 42, velocity: make() }));
    runUntil(lc, () => results(log).length >= 1);
    for (let i = 0; i < 30; i++) lc.frame(1 / 30);
    const r = results(log);
    assert.equal(r.length, 1); assert.equal(r[0].releaseId, id); assert.equal(r[0].made, true);
    assert.equal(r[0].points, 1); assert.equal(r[0].positionId, 'ft');
    assert.equal(lc.result, r[0]); assert.equal(lc.scorer.phase, 'resolved');
});

test('valid position objects keep working; metadata is captured at release (later mutation is ignored)', () => {
    const lc = createShotLifecycle(), log = record(lc);
    const copy = { ...getPosition('ft') };                              // valid, unfrozen copy
    lc.release({ position: copy, velocity: make() });
    copy.category = 'typo'; copy.id = 'changed'; copy.distance = 99;   // mutate mid-flight
    runUntil(lc, () => results(log).length >= 1);
    const r = results(log)[0];
    assert.equal(r.made, true); assert.equal(r.points, 1); assert.equal(r.positionId, 'ft');
    assert.equal(r.distance, getPosition('ft').distance);
    assert.equal(log.find(e => e[0] === 'shot:release')[1].positionId, 'ft');
    // registered id and point-only still accepted
    assert.equal(lc.release({ position: 'three_top', velocity: make() }), 2);
    assert.equal(lc.release({ point: { x: 3, y: 1, z: 0 }, velocity: { x: 0, y: 0, z: 0 } }), 3);
});
