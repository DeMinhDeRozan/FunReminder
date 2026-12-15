// Phase 02A · core/positions.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as P from '../../web/js/basketball/core/positions.js';
import { RIM, COURT, LINES, RELEASE_HEIGHTS, isInsideCourt } from '../../web/js/basketball/core/courtSpec.js';
import { cross, dot, vec3 } from '../../web/js/basketball/core/units.js';

const near = (a, b, tol = 1e-9) => assert.ok(Math.abs(a - b) <= tol, `${a} != ${b}`);
const EXPECTED = ['ft', 'elbow_left', 'elbow_right', 'mid_range', 'three_top', 'three_wing_left', 'three_wing_right',
                  'three_corner_left', 'three_corner_right', 'logo', 'full_court'];

test('registry validates and contains the full Section 7 set', () => {
    assert.deepEqual(P.validatePositions(), []);
    assert.deepEqual([...P.POSITION_IDS].sort(), [...EXPECTED].sort());
    assert.equal(P.getPosition(P.DEFAULT_POSITION_ID).id, 'ft');
    assert.equal(P.getPosition('nope'), undefined);
});

test('position ids are unique', () => {
    assert.equal(new Set(P.POSITION_IDS).size, P.POSITION_IDS.length);
});

test('every position has valid, in-court world coordinates and the required fields', () => {
    for (const p of P.POSITIONS) {
        assert.equal(typeof p.name, 'string'); assert.ok(p.name.length > 0);
        for (const v of [p.spot.x, p.spot.y, p.spot.z, p.release.x, p.release.y, p.release.z]) assert.ok(Number.isFinite(v), p.id);
        assert.equal(p.spot.y, 0, p.id);
        assert.ok(isInsideCourt(p.spot), p.id);
        near(p.release.x, p.spot.x); near(p.release.z, p.spot.z); near(p.release.y, p.releaseHeight);
        assert.ok(p.speedRange.max > p.speedRange.min && p.speedRange.min > 0, p.id);
        assert.ok(p.angleRangeDeg.min > 0 && p.angleRangeDeg.max < 90, p.id);
        assert.ok(p.previewBase >= 0 && p.previewBase <= 1, p.id);
        assert.ok(Object.isFrozen(p) && Object.isFrozen(p.spot), p.id);
    }
});

test('distance is derived from world coordinates', () => {
    for (const p of P.POSITIONS) near(p.distance, Math.hypot(p.spot.x - RIM.centre.x, p.spot.z - RIM.centre.z));
    near(P.getPosition('ft').distance, LINES.freeThrowX);
    near(P.getPosition('logo').spot.x, COURT.halfCourtX);
    assert.ok(COURT.farBaselineX - P.getPosition('full_court').spot.x <= 0.5);       // from the opposite baseline
    near(P.getPosition('three_top').distance, 6.90);
    for (const id of ['three_wing_left', 'three_wing_right']) near(P.getPosition(id).distance, 6.90);
});

test('standard basketball points (logo and full court are ordinary threes)', () => {
    const pts = Object.fromEntries(P.POSITIONS.map(p => [p.id, p.points]));
    assert.deepEqual(pts, { ft: 1, elbow_left: 2, elbow_right: 2, mid_range: 2, three_top: 3, three_wing_left: 3,
        three_wing_right: 3, three_corner_left: 3, three_corner_right: 3, logo: 3, full_court: 3 });
});

test('left/right names match the shooter-view convention and mirror exactly', () => {
    // a shooter at the free-throw line facing the basket: right-hand vector = facing × up = -z
    const right = cross(vec3(), vec3(-1, 0, 0), vec3(0, 1, 0));
    for (const p of P.POSITIONS) {
        if (p.id.endsWith('_left')) { assert.equal(p.side, 'left'); assert.ok(dot(p.spot, right) < 0, p.id); }
        if (p.id.endsWith('_right')) { assert.equal(p.side, 'right'); assert.ok(dot(p.spot, right) > 0, p.id); }
        if (!/_(left|right)$/.test(p.id)) assert.equal(p.side, 'centre', p.id);
    }
    for (const base of ['elbow', 'three_wing', 'three_corner']) {
        const l = P.getPosition(base + '_left'), r = P.getPosition(base + '_right');
        near(l.spot.x, r.spot.x); near(l.spot.z, -r.spot.z); near(l.distance, r.distance);
    }
});

test('release heights come from the court spec', () => {
    assert.equal(P.getPosition('ft').releaseHeight, RELEASE_HEIGHTS.setShot);
    assert.equal(P.getPosition('three_top').releaseHeight, RELEASE_HEIGHTS.jumpShot);
    assert.equal(P.getPosition('full_court').releaseHeight, RELEASE_HEIGHTS.heave);
});

test('preview anchors: 100 / 75 / 50 / 25 / 10 % at the anchor positions, by derived distance', () => {
    const want = { ft: 1.00, mid_range: 0.75, three_top: 0.50, logo: 0.25, full_court: 0.10 };
    for (const [id, f] of Object.entries(want)) {
        near(P.getPosition(id).previewBase, f);
        near(P.previewFractionForDistance(P.getPosition(id).distance), f);
    }
    for (const a of P.PREVIEW_ANCHORS) near(a.x, P.getPosition(a.id).distance);
});

test('preview interpolation is piecewise-linear and clamped', () => {
    const ft = P.getPosition('ft').distance, mid = P.getPosition('mid_range').distance;
    near(P.previewFractionForDistance((ft + mid) / 2), 0.875);
    near(P.previewFractionForDistance(0), 1.0);
    near(P.previewFractionForDistance(40), 0.10);
});

test('base preview decreases as shooting distance increases', () => {
    let prev = Infinity;
    for (let d = 0; d <= 30; d += 0.05) {
        const f = P.previewFractionForDistance(d);
        assert.ok(f <= prev + 1e-12, `not non-increasing at ${d}`); prev = f;
    }
    const order = ['ft', 'mid_range', 'three_top', 'logo', 'full_court'].map(id => P.getPosition(id));
    for (let i = 1; i < order.length; i++) {
        assert.ok(order[i].distance > order[i - 1].distance);
        assert.ok(order[i].previewBase < order[i - 1].previewBase);
    }
    const sorted = [...P.POSITIONS].sort((a, b) => a.distance - b.distance);
    for (let i = 1; i < sorted.length; i++) assert.ok(sorted[i].previewBase <= sorted[i - 1].previewBase + 1e-12);
});
