// Phase 02A · core/difficulty.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as D from '../../web/js/basketball/core/difficulty.js';
import * as C from '../../web/js/basketball/core/courtSpec.js';
import { POSITIONS, getPosition } from '../../web/js/basketball/core/positions.js';

const near = (a, b, tol = 1e-9) => assert.ok(Math.abs(a - b) <= tol, `${a} != ${b}`);
const snapshot = () => JSON.stringify({ g: C.PHYSICS_DEFAULTS, b: C.BALL, r: C.RIM, bb: C.BACKBOARD, c: C.COURT });

test('four difficulties, Normal by default, unknown ids fall back to Normal', () => {
    assert.deepEqual([...D.DIFFICULTY_IDS], ['easy', 'normal', 'hard', 'realistic']);
    assert.equal(D.DEFAULT_DIFFICULTY, 'normal');
    assert.equal(D.getDifficulty('???').id, 'normal');
    for (const k of ['constructor', 'toString', '__proto__', 'hasOwnProperty', 'valueOf']) assert.equal(D.getDifficulty(k).id, 'normal', k);
    for (const k of [undefined, null, 1, {}]) assert.equal(D.getDifficulty(k).id, 'normal');
    assert.equal(D.previewFraction(5, 'constructor'), D.previewFraction(5, 'normal'));
    assert.equal(D.aimCorrectionStrength('__proto__', { enabled: true }), 0);
    for (const id of D.DIFFICULTY_IDS) assert.ok(Object.isFrozen(D.getDifficulty(id)) && Object.isFrozen(D.getDifficulty(id).aimCorrection));
});

test('preview and aim correction are separate settings', () => {
    for (const id of D.DIFFICULTY_IDS) {
        const d = D.getDifficulty(id);
        assert.ok('preview' in d && 'aimCorrection' in d);
        assert.notEqual(d.preview, d.aimCorrection);
    }
    // a full preview on Normal comes with zero correction unless the player turns it on (Phase 13)
    near(D.previewFraction(getPosition('ft'), 'normal'), 1);
    assert.equal(D.aimCorrectionStrength('normal'), 0);
    assert.equal(D.aimCorrectionStrength('normal', { enabled: false }), 0);
});

test('Realistic never corrects a shot, even if asked (Phase 13: only Realistic)', () => {
    const a = D.getDifficulty('realistic').aimCorrection;
    assert.equal(a.available, false); assert.equal(a.strength, 0);
    assert.equal(D.aimCorrectionStrength('realistic'), 0);
    assert.equal(D.aimCorrectionStrength('realistic', { enabled: true }), 0);
});

test('Aim correction on Easy, Normal and Hard: opt-in, labelled, off by default, validated, one strength (Phase 13)', () => {
    for (const id of ['easy', 'normal', 'hard']) {
        const a = D.getDifficulty(id).aimCorrection;
        assert.equal(a.available, true); assert.equal(a.enabledByDefault, false); assert.equal(a.validated, true);
        assert.ok(a.label.length > 0 && !/easy only/i.test(a.label));
        assert.equal(D.aimCorrectionStrength(id), 0);
        assert.equal(D.aimCorrectionStrength(id, { enabled: false }), 0);
        assert.equal(D.aimCorrectionStrength(id, { enabled: 'yes' }), 0);     // must be exactly true
        assert.equal(D.aimCorrectionStrength(id, { enabled: true }), 0.5);     // the Phase 04 value, same on the three levels
    }
});

test('Realistic has no trajectory preview by default', () => {
    assert.equal(D.getDifficulty('realistic').preview.enabled, false);
    for (const p of POSITIONS) assert.equal(D.previewFraction(p, 'realistic'), 0);
    // Phase 10 (user request): a live power meter at every difficulty; Realistic shows no make target on it
    assert.equal(D.powerFeedback('realistic'), 'meter');
    assert.equal(D.powerTarget('realistic'), false);
    for (const id of ['easy', 'normal', 'hard']) assert.equal(D.powerTarget(id), true, id);
    for (const id of D.DIFFICULTY_IDS) assert.notEqual(D.powerFeedback(id), 'none', id);
});

test('Normal preview equals the distance anchors; Easy ≥ Normal ≥ Hard', () => {
    for (const p of POSITIONS) {
        near(D.previewFraction(p, 'normal'), p.previewBase);
        near(D.previewFraction(p.distance, 'normal'), p.previewBase);      // number or position
        const e = D.previewFraction(p, 'easy'), n = D.previewFraction(p, 'normal'), h = D.previewFraction(p, 'hard');
        assert.ok(e >= n && n > h && h > 0 && e <= 1, p.id);
    }
});

test('preview never grows with distance, for every difficulty', () => {
    for (const id of D.DIFFICULTY_IDS) {
        let prev = Infinity;
        for (let d = 0; d <= 30; d += 0.05) {
            const f = D.previewFraction(d, id);
            assert.ok(f >= 0 && f <= 1 && f <= prev + 1e-12, `${id} at ${d}`); prev = f;
        }
    }
    near(D.previewFraction(getPosition('full_court'), 'normal'), 0.10);
});

test('difficulty never touches physical constants', () => {
    const before = snapshot();
    for (const id of [...D.DIFFICULTY_IDS, 'bogus']) {
        for (const p of POSITIONS) D.previewFraction(p, id);
        D.aimCorrectionStrength(id, { enabled: true }); D.powerFeedback(id); D.getDifficulty(id);
    }
    assert.equal(snapshot(), before);
    // and a difficulty config carries no physical parameters at all
    const banned = /gravity|radius|mass|restitution|friction|drag|magnus|timestep|density|rim|ball|collision|random|seed/i;
    const keys = [];
    const walk = o => { for (const [k, v] of Object.entries(o)) { keys.push(k); if (v && typeof v === 'object') walk(v); } };
    walk(D.DIFFICULTIES);
    for (const k of keys) assert.ok(!banned.test(k), 'physical key in difficulty config: ' + k);
});
