/* Phase 18: fullscreen free camera with inertia, Roo's prank dice and timeline, the two new court prefs */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFreeView, FREE_VIEW } from '../../web/js/basketball/immersive/freeView.js';
import { createPrankDice, PRANK, PRANK_TIMES, prankPhase } from '../../web/js/basketball/core/prankRules.js';
import { defaultHoopPrefs, normalizeHoopPrefs } from '../../web/js/basketball/core/themes.js';
import { readFileSync, statSync } from 'node:fs';

const pose = { eye: { x: 6, y: 1.75, z: 0 }, target: { x: 0, y: 3, z: 0 } };
const run = (f, keys, seconds, fps) => { const dt = 1 / fps; for (let i = 0; i < Math.round(seconds * fps); i++) f.drive(new Set(keys), dt); return f.eye; };

test('drive: eases in, keeps going a little after the key is let go, then stops (inertia)', () => {
    const f = createFreeView(pose);
    f.drive(new Set(['w']), 1 / 60); const first = 6 - f.eye.x;
    assert.ok(first > 0 && first < FREE_VIEW.walkSpeed / 60 * 0.5, 'the first frame is slower than full speed');
    run(f, ['w'], 0.5, 60); assert.ok(f.moving);
    const x0 = f.eye.x; f.drive(new Set(), 1 / 60); assert.ok(f.eye.x < x0, 'glides on after the key is let go');
    run(f, [], 1.5, 60); assert.equal(f.moving, false, 'and comes to rest');
});
test('drive: the same path at 30, 60 and 144 fps (frame-rate independent)', () => {
    const ends = [30, 60, 144].map(fps => { const f = createFreeView(pose); run(f, ['w', 'd'], 0.6, fps); run(f, [], 1, fps); return f.eye; });
    for (const e of ends.slice(1)) assert.ok(Math.hypot(e.x - ends[0].x, e.z - ends[0].z) < 0.06, JSON.stringify(ends));
});
test('drive: never under the floor, Q at the floor does nothing; halt stops at once', () => {
    const f = createFreeView(pose); run(f, ['q'], 5, 60);
    assert.ok(f.eye.y >= FREE_VIEW.minY - 1e-9, 'eye y ' + f.eye.y);
    const g = createFreeView(pose); run(g, ['s'], 0.4, 60); assert.ok(g.moving); g.halt(); assert.equal(g.moving, false);
    const e = g.eye; g.drive(new Set(), 1 / 60); assert.deepEqual(g.eye, e);
});
test('zoom / climb: a wheel step is eased in over a few frames and lands on the full step', () => {
    const f = createFreeView(pose), x0 = f.eye.x;
    f.zoom(1); f.drive(new Set(), 1 / 60); const part = x0 - f.eye.x;
    assert.ok(part > 0 && part < 0.6, 'eased, not a jump: ' + part);
    run(f, [], 1, 60); const fx = Math.cos(f.pitch) * Math.cos(f.yaw); assert.ok(Math.abs((f.eye.x - x0) - fx) < 0.05, 'whole step ' + (x0 - f.eye.x));
    const y1 = f.eye.y; f.climb(FREE_VIEW.heightStep); run(f, [], 1, 60); assert.ok(Math.abs(f.eye.y - y1 - FREE_VIEW.heightStep) < 0.05);
    f.climb(-50); run(f, [], 2, 60); assert.ok(f.eye.y >= FREE_VIEW.minY - 1e-9);
});

const seq = (vals) => { let i = 0; return () => vals[Math.min(i++, vals.length - 1)]; };
test('prank dice: never in the first 10 attempts; 1.5 %; one roll per call', () => {
    assert.deepEqual({ ...PRANK }, { probability: 0.015, warmup: 10, cooldown: 30, maxPerSession: 2 });
    const d = createPrankDice({ random: () => 0 });           // a die that always says yes
    for (let i = 0; i < 10; i++) { assert.equal(d.roll(), false, 'attempt ' + i); d.attemptCompleted(); }
    assert.equal(d.state.rolls, 0, 'no die thrown in the warm-up');
    assert.equal(d.roll(), true);
    const e = createPrankDice({ random: seq([0.015, 0.0149]) });
    for (let i = 0; i < 10; i++) e.attemptCompleted();
    assert.equal(e.roll(), false, '0.015 is not < 1.5 %'); assert.equal(e.roll(), true); assert.equal(e.state.rolls, 2);
});
test('prank dice: 30 attempts of cool-down, at most 2 a session, forced (dev) skips the dice', () => {
    const d = createPrankDice({ random: () => 0 });
    for (let i = 0; i < 10; i++) d.attemptCompleted();
    assert.equal(d.roll(), true);
    for (let i = 0; i < 29; i++) { d.attemptCompleted(); assert.equal(d.roll(), false, 'cool-down ' + i); }
    d.attemptCompleted(); assert.equal(d.roll(), true, 'after 30');
    for (let i = 0; i < 100; i++) { d.attemptCompleted(); assert.equal(d.roll(), false, 'max 2'); }
    assert.equal(d.state.count, 2);
    const f = createPrankDice({ random: () => 0.99 }); f.forceNext(); assert.equal(f.roll(), true); assert.equal(f.roll(), false);
    const n = createPrankDice(); for (let i = 0; i < 50; i++) n.attemptCompleted();
    for (let i = 0; i < 200; i++) assert.equal(n.roll(), false, 'no random source: never by chance');
});
test('prank dice: the rate over many sessions is about 1.5 % per eligible roll', () => {
    let s = 12345; const lcg = () => (s = (s * 1103515245 + 12345) % 2147483648) / 2147483648;
    let hits = 0, rolls = 0;
    for (let k = 0; k < 4000; k++) {
        const d = createPrankDice({ random: lcg, config: { maxPerSession: 1e9, cooldown: 0, warmup: 0 } });
        for (let i = 0; i < 10; i++) { const r = d.roll(); hits += r; rolls++; d.attemptCompleted(); }
    }
    assert.ok(Math.abs(hits / rolls - 0.015) < 0.004, hits / rolls);
});
test('prank timeline: inflate 0–0.25 s (+15 %), burst, Roo from 0.55 s for the audio, then a fresh ball', () => {
    assert.equal(prankPhase(0).phase, 'inflate'); assert.ok(Math.abs(prankPhase(0.2499).scale - 1.15) < 0.01);
    assert.equal(prankPhase(0.3).phase, 'burst'); assert.equal(prankPhase(0.3).ball, false);
    assert.equal(prankPhase(0.56).phase, 'roo'); assert.equal(prankPhase(0.56).roo, true);
    assert.equal(prankPhase(0.55 + 3.1).phase, 'roo');
    assert.equal(prankPhase(0.55 + 3.12 + 0.1).phase, 'rooOut');
    assert.equal(prankPhase(0.55 + 3.12 + 0.3 + 0.1).phase, 'respawn');
    assert.equal(prankPhase(10).phase, 'done'); assert.equal(prankPhase(10).scale, 1);
    assert.equal(prankPhase(0.55 + 1 + 0.31 + 0.36, 1).phase, 'done', 'Roo stays for the given length');
    assert.equal(PRANK_TIMES.burst, 0.25); assert.equal(PRANK_TIMES.roo, 0.55);
});
test('prefs: "Show Shot Power Meter" and "Roo\'s Random Pranks" default on and keep a saved off', () => {
    assert.equal(defaultHoopPrefs().meter, true); assert.equal(defaultHoopPrefs().pranks, true);
    assert.equal(normalizeHoopPrefs({ v: 1, meter: false }).meter, false);
    assert.equal(normalizeHoopPrefs({ v: 1, pranks: false }).pranks, false);
    assert.equal(normalizeHoopPrefs({ v: 1, theme: 'night' }).meter, true, 'an older save gets the default');
});
test('prank audio: the copied troll.wav is served from assets (no absolute path, no synthesis)', () => {
    const wav = new URL('../../web/assets/audio/fx/troll.wav', import.meta.url);
    const b = readFileSync(wav); assert.equal(b.toString('ascii', 0, 4), 'RIFF'); assert.equal(statSync(wav).size, 275228);
    const ha = readFileSync(new URL('../../web/js/basketball/audio/hoopAudio.js', import.meta.url), 'utf8');
    assert.match(ha, /file: 'fx\/troll\.wav'/);
    for (const f of ['audio/hoopAudio.js', 'audio/audioOutput.js', 'immersive/court3d.js', 'immersive/prankFx.js', 'immersive/rooPeek.js', 'classic/hoopMode.js'])
        assert.ok(!/[A-Z]:\\\\|Downloads|OscillatorNode|createOscillator/.test(readFileSync(new URL('../../web/js/basketball/' + f, import.meta.url), 'utf8')), f);
});
