// Phase 07 follow-up · the Immersive 3D player's view (pure camera maths)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { playerView, ndcY, VIEW3D } from '../../web/js/basketball/immersive/view3d.js';
import { POSITIONS, getPosition } from '../../web/js/basketball/core/positions.js';
import { solvePosition, releaseSpin } from '../../web/js/basketball/core/assist.js';
import { RIM, BACKBOARD } from '../../web/js/basketball/core/courtSpec.js';

const viewOf = p => playerView(p.release, solvePosition(p, undefined, releaseSpin).velocity);

test('every registered spot: eye at a fixed height, a step behind the release, on the line to the rim, same side', () => {
    for (const p of POSITIONS) {
        const v = viewOf(p);
        assert.equal(v.eye.y, VIEW3D.eyeHeight, p.id + ' eye height is independent of the release height');
        assert.ok(Math.abs(Math.hypot(v.eye.x - p.release.x, v.eye.z - p.release.z) - VIEW3D.eyeBack) < 1e-9, p.id);
        const toRim = Math.hypot(RIM.centre.x - v.eye.x, RIM.centre.z - v.eye.z);
        assert.ok(Math.abs(toRim - (p.distance + VIEW3D.eyeBack)) < 1e-6, p.id + ' straight behind the release, away from the rim');
        if (p.spot.z !== 0) assert.equal(Math.sign(v.eye.z), Math.sign(p.spot.z), p.id + ' left/right kept');
        assert.ok(v.fovDeg >= VIEW3D.minFovDeg && v.fovDeg <= VIEW3D.maxFovDeg, p.id);
    }
});

test('framing: board top above the rim above the held ball, all inside the frame, ball in the lower half', () => {
    for (const p of POSITIONS) {
        const v = viewOf(p);
        const top = ndcY(v, { x: BACKBOARD.max.x, y: BACKBOARD.max.y, z: 0 }), rim = ndcY(v, RIM.centre), ball = ndcY(v, v.hold);
        assert.ok(top < 1 && top > rim && rim > 0 && ball < -0.3 && ball > -1, `${p.id}: top ${top.toFixed(2)} rim ${rim.toFixed(2)} ball ${ball.toFixed(2)}`);
    }
});

test('a retry from where the ball stopped is viewed from THAT point, not from the selected spot', () => {
    const wing = getPosition('three_wing_right'), near = { x: 1.2, y: wing.releaseHeight, z: -1.0 };
    const v = playerView(near), w = viewOf(wing);
    assert.ok(Math.hypot(v.eye.x - near.x, v.eye.z - near.z) < VIEW3D.eyeBack + 1e-9);
    assert.ok(Math.hypot(v.eye.x - w.eye.x, v.eye.z - w.eye.z) > 4);
});

test('Phase 08: close to the basket (a retry origin) the board top stays in frame, the ball no lower than -0.95', () => {
    for (const r of [{ x: 1.5, y: 2.2, z: 1.8 }, { x: 2.5, y: 2.2, z: 0 }, { x: 1.2, y: 2.2, z: -2.2 }, { x: 3.0, y: 2.2, z: 3.0 }]) {
        const v = playerView(r);
        const top = ndcY(v, { x: BACKBOARD.max.x, y: BACKBOARD.max.y, z: 0 }), rim = ndcY(v, RIM.centre), ball = ndcY(v, { ...v.hold, y: v.hold.y - 0.12 });
        assert.ok(top <= 1 && rim < top && ball >= VIEW3D.ballNdcMin - 1e-9 && ball < rim, JSON.stringify({ r, top, rim, ball }));
    }
});
