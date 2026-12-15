// Phase 02C · scoring: real simulated shots + scripted edge cases
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as S from '../../web/js/basketball/core/scoring.js';
import * as A from '../../web/js/basketball/core/assist.js';
import { getPosition } from '../../web/js/basketball/core/positions.js';
import { RIM } from '../../web/js/basketball/core/courtSpec.js';

const G = S.SCORING_GEOMETRY, Y = G.planeY;
const ft = getPosition('ft'), wing = getPosition('three_wing_left');
const rot = (v, az) => { const c = Math.cos(az * Math.PI / 180), s = Math.sin(az * Math.PI / 180); return { x: v.x * c - v.z * s, y: v.y, z: v.x * s + v.z * c }; };
const shot = (pos, f, az = 0) => { const sol = A.solvePosition(pos); return A.simulateShot(pos.release, rot(A.launchVelocity(pos.release, sol.angleDeg, sol.speed * f), az)); };
const ev = (t, surface) => Object.freeze({ t, surface, colliderId: surface, kind: 'impact' });
/* feed a polyline of points (one per step, dt = 1) with optional events keyed by step index */
function feed(points, events = {}) {
    const sc = S.scorerBegin(S.createScorer(), 7), out = [];
    for (let i = 1; i < points.length; i++) {
        const e = events[i] || [];
        const r = S.scorerStep(sc, points[i - 1], points[i], i - 1, i, e, 0, e.length);
        if (r) out.push(r);
    }
    return { sc, out };
}
const P = (x, y, z = 0) => ({ x, y, z });
const straightDown = [P(0, Y + 0.3), P(0, Y + 0.05), P(0, Y - 0.1), P(0, Y - 0.25), P(0, G.netBottomY - 0.05), P(0, 1)];

test('real simulated shots: swish, rim-in, bank, miss, airball', (t) => {
    const cases = [['swish', ft, 1], ['rim-in', ft, 0.995], ['bank', ft, 1.035], ['miss', ft, 0.99], ['airball', wing, 0.95]];
    for (const [kind, pos, f] of cases) {
        const r = shot(pos, f);
        t.diagnostic(`${pos.id} ×${f}: ${r.kind} (${r.reason}) t=${r.t.toFixed(4)} rim ${r.rimContacts} board ${r.boardContacts} net ${r.netTouched}`);
        assert.equal(r.kind, kind); assert.equal(r.made, ['swish', 'rim-in', 'bank'].includes(kind));
        if (kind === 'swish') assert.equal(r.rimContacts + r.boardContacts, 0);
        if (kind === 'rim-in') { assert.ok(r.rimContacts > 0); assert.equal(r.boardContacts, 0); }
        if (kind === 'bank') assert.ok(r.boardContacts > 0);
        if (kind === 'airball') { assert.equal(r.reason, 'floor'); assert.equal(r.rimContacts + r.boardContacts, 0); assert.equal(r.netTouched, false); }
        assert.ok(Object.isFrozen(r));
    }
});

test('straight-down scripted pass scores once and is timestamped at the net-bottom crossing', () => {
    const { out } = feed([...straightDown, ...straightDown]);           // duplicate crossings after the make
    assert.equal(out.length, 1); assert.equal(out[0].kind, 'swish');
    assert.ok(out[0].t > 3 && out[0].t < 4);
});

test('a single rim-plane crossing is not a make (ball stops above the net bottom, then rises out)', () => {
    const { out, sc } = feed([P(0, Y + 0.3), P(0, Y - 0.2), P(0, Y + 0.3)]);
    assert.equal(out.length, 0); assert.equal(sc.entered, false); assert.equal(sc.phase, 'live');
});

test('upward entry from below voids the release, even if it later comes down through the hoop', () => {
    const { out, sc } = feed([P(0, 2.0), P(0, Y + 0.5), ...straightDown, P(0, 0.12)], { 8: [ev(7.5, 'floor')] });
    assert.ok(sc.voided);
    assert.equal(out.length, 1); assert.equal(out[0].made, false);
});

test('side entry beneath the rim never scores', () => {
    const { out } = feed([P(1.5, Y - 0.2), P(0.5, Y - 0.2), P(0, Y - 0.25), P(0, G.netBottomY - 0.1), P(0, 1)]);
    assert.equal(out.length, 0);
});

test('rim contact alone never grants entry: crossing outside the opening with rim records', () => {
    const h = G.entryRadius + 0.01;
    const { out, sc } = feed([P(h, Y + 0.2), P(h, Y - 0.2), P(h, G.netBottomY - 0.1)], { 1: [ev(0.5, 'rim')], 2: [ev(1.5, 'rim')] });
    assert.equal(out.length, 0); assert.equal(sc.entered, false); assert.equal(sc.rimContacts, 2);
});

test('a rim deflection that then goes through the opening is a rim-in', () => {
    const { out } = feed([P(0.3, Y + 0.3), P(0.1, Y + 0.1), ...straightDown.slice(1)], { 1: [ev(0.6, 'rim')] });
    assert.equal(out.length, 1); assert.equal(out[0].kind, 'rim-in');
});

test('floor before passage ends eligibility (airball / miss)', () => {
    let r = feed([P(1, 1), P(1, 0.12), ...straightDown], { 1: [ev(0.9, 'floor')] }).out;
    assert.equal(r.length, 1); assert.equal(r[0].kind, 'airball');
    r = feed([P(1, 3.2), P(1, 1), P(1, 0.12)], { 1: [ev(0.3, 'backboard')], 2: [ev(1.9, 'floor')] }).out;
    assert.equal(r[0].kind, 'miss');
});

test('event order inside one step: a contact after the make cannot change it, one before it can', () => {
    const seg = [P(0, Y + 0.3), P(0, Y - 0.2), P(0, G.netBottomY - 0.2)];   // step 2 crosses net bottom at t ≈ 1.5
    const crossT = 1 + (Y - 0.2 - G.netBottomY) / (Y - 0.2 - (G.netBottomY - 0.2));
    let r = feed(seg, { 2: [ev(crossT + 0.01, 'backboard')] }).out[0];
    assert.equal(r.kind, 'swish'); assert.equal(r.boardContacts, 0);
    r = feed(seg, { 2: [ev(crossT - 0.01, 'backboard')] }).out[0];
    assert.equal(r.kind, 'bank');
    r = feed(seg, { 2: [ev(crossT - 0.01, 'floor')] }).out[0];
    assert.equal(r.made, false);
});

test('geometry comes from the shared spec', () => {
    assert.equal(G.planeY, RIM.centre.y);
    assert.ok(Math.abs(G.entryRadius - (RIM.innerRadius - 0.12)) < 1e-3);
    assert.ok(G.clearY < Y && G.netBottomY < G.clearY);
    assert.equal(S.ballTouchesNet(P(0, Y - 0.2)), true); assert.equal(S.ballTouchesNet(P(2, 1)), false);
});
