// Phase 11 · drawn net (PBD) and rim wobble of the Immersive 3D court: pure, graphics only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createNetSim, createRimWobble, rimFrame, NET_SIM, RIM_WOBBLE } from '../../web/js/basketball/immersive/netSim.js';
import { RIM, BALL, BACKBOARD } from '../../web/js/basketball/core/courtSpec.js';
import { NET_MODEL } from '../../web/js/basketball/core/colliders.js';
import { QUALITY_LEVELS } from '../../web/js/basketball/core/themes.js';

const HIGH = QUALITY_LEVELS.high, LOW = QUALITY_LEVELS.low;
const sim = q => createNetSim({ cols: q.netCols, rows: q.netRows, iters: q.netIters, step: q.netStep, maxSteps: q.netMaxSteps });
const node = (s, k) => ({ x: s.positions[k * 3], y: s.positions[k * 3 + 1], z: s.positions[k * 3 + 2] });

test('quality knobs: high = reference config (1/480 s, ≤60 steps, 12×9, 6 iters, shadow map 2048); low is lighter', () => {
    assert.equal(HIGH.netStep, 1 / 480); assert.equal(HIGH.netMaxSteps, 60); assert.equal(HIGH.shadowMap, 2048);
    assert.deepEqual([HIGH.netCols, HIGH.netRows, HIGH.netIters], [12, 9, 6]);
    assert.ok(LOW.netCols * LOW.netRows < HIGH.netCols * HIGH.netRows / 2);
    assert.ok(LOW.netStep > HIGH.netStep && LOW.netMaxSteps * LOW.netIters < HIGH.netMaxSteps * HIGH.netIters / 10);
    assert.equal(LOW.shadowMap, 0); assert.equal(LOW.shadows, false); assert.equal(HIGH.shadows, true);
    assert.ok(LOW.ballTexture[0] < HIGH.ballTexture[0] && !LOW.ballBump && HIGH.ballBump);
});
test('the net hangs from the rim: hooks pinned to the drawn ring, rest shape inside the core net volume', () => {
    for (const q of [HIGH, LOW]) {
        const s = sim(q);
        s.reset();
        for (let i = 0; i < 60; i++) s.advance(1 / 60, 0, null, null, null);
        assert.ok(s.hookError() < 1e-9);
        let lowest = Infinity;
        for (let k = 0; k < s.nodes; k++) {
            const p = node(s, k), h = Math.hypot(p.x - RIM.centre.x, p.z - RIM.centre.z);
            assert.ok(h <= NET_MODEL.topRadius + 0.02, 'inside the top radius');
            assert.ok(p.x > BACKBOARD.faceX);
            lowest = Math.min(lowest, p.y);
        }
        assert.ok(lowest > RIM.centre.y - NET_MODEL.depth - 0.06 && lowest < RIM.centre.y - NET_MODEL.depth + 0.04, 'net bottom near the core depth: ' + lowest);
        assert.ok(s.energy() < 0.05, 'at rest');
    }
});
test('a ball through the middle deforms the net locally, then it settles back', () => {
    const s = sim(HIGH);
    s.reset();
    for (let i = 0; i < 30; i++) s.advance(1 / 60, 0, null, null, null);
    const rest = Array.from(s.positions);
    // ball falls through slightly off-centre toward +z at 5 m/s
    let prev = { x: 0, y: RIM.centre.y + 0.3, z: 0.05 };
    let maxNear = 0, maxFar = 0;
    for (let f = 0; f < 12; f++) {
        const cur = { x: 0, y: prev.y - 5 / 60, z: 0.05 };
        s.advance(1 / 60, 0, null, prev, cur);
        prev = cur;
        for (let k = s.cols; k < s.nodes; k++) {
            const p = node(s, k), d = Math.hypot(p.x - rest[k * 3], p.y - rest[k * 3 + 1], p.z - rest[k * 3 + 2]);
            if (rest[k * 3 + 2] > 0.05) maxNear = Math.max(maxNear, d); else if (rest[k * 3 + 2] < -0.08) maxFar = Math.max(maxFar, d);
        }
    }
    assert.ok(s.touches > 0 && s.maxPush > 0.001, 'the ball pushed strands');
    assert.ok(maxNear > 0.02, 'nodes on the ball side bulge: ' + maxNear);
    assert.ok(maxNear > maxFar, 'local: the far side moves less (' + maxNear + ' vs ' + maxFar + ')');
    assert.ok(s.deviation() <= NET_SIM.maxDev + 1e-9, 'amplitude bounded');
    for (let i = 0; i < 240; i++) s.advance(1 / 60, 0, null, null, null);
    assert.ok(s.deviation() < 0.02 && s.energy() < 0.05, 'settled: ' + s.deviation());
});
test('a ball brushing the outside moves only the touched side; one far away moves nothing', () => {
    const s = sim(HIGH); s.reset();
    for (let i = 0; i < 30; i++) s.advance(1 / 60, 0, null, null, null);
    const ox = RIM.centre.x + NET_MODEL.topRadius + BALL.radius - 0.03;
    let prev = { x: ox, y: RIM.centre.y + 0.1, z: 0 };
    for (let f = 0; f < 10; f++) { const cur = { x: ox, y: prev.y - 0.08, z: 0 }; s.advance(1 / 60, 0, null, prev, cur); prev = cur; }
    assert.ok(s.touches > 0);
    const far = sim(HIGH); far.reset();
    for (let f = 0; f < 10; f++) far.advance(1 / 60, 0, null, { x: 3, y: 3, z: 0 }, { x: 3, y: 2.9, z: 0 });
    assert.equal(far.touches, 0);
});
test('never behind the board face, never more than maxDev from rest, even with a ball jammed against it', () => {
    const s = sim(HIGH); s.reset();
    const b = { x: RIM.centre.x - 0.12, y: RIM.centre.y - 0.15, z: 0 };
    for (let f = 0; f < 90; f++) s.advance(1 / 60, 0, null, b, b);
    for (let k = 0; k < s.nodes; k++) assert.ok(node(s, k).x >= BACKBOARD.faceX + NET_SIM.boardGap - 1e-9);
    assert.ok(s.deviation() <= NET_SIM.maxDev + 1e-9);
});
test('Moving Hoop and rim tilt: the hooks follow the drawn rim', () => {
    const s = sim(LOW); s.reset();
    s.advance(1 / 60, 0.02, { x: 0.3, z: -0.2 }, null, null);
    assert.ok(s.hookError() < 1e-9);
    const F = rimFrame(0.02, { x: 0.3, z: -0.2 });
    assert.ok(Math.abs(F.centre.z - (RIM.centre.z - 0.2)) < 1e-12 && F.centre.y < RIM.centre.y, 'tilted front down');
});
test('fixed steps: 1/480 s on high, capped at 60 per frame; the rest of a long frame is dropped', () => {
    const s = sim(HIGH);
    assert.equal(s.advance(1 / 60, 0, null, null, null), 8);
    assert.equal(s.advance(1, 0, null, null, null), 60);
    const l = sim(LOW);
    assert.equal(l.advance(1, 0, null, null, null), LOW.netMaxSteps);
});
test('rim wobble: a rim hit tilts the front down, bounded, then it returns to rest', () => {
    const r = createRimWobble();
    r.kick({ x: RIM.centre.x + RIM.majorRadius, y: RIM.centre.y + 0.02, z: 0 }, { x: 0.3, y: 0.95, z: 0 }, 6);
    let peak = 0;
    for (let i = 0; i < 480; i++) { r.step(1 / 480); peak = Math.max(peak, r.tilt); }
    assert.ok(peak > 0.005 && peak <= RIM_WOBBLE.maxTilt + 1e-12, 'peak ' + peak);
    for (let i = 0; i < 480 * 3; i++) r.step(1 / 480);
    assert.ok(r.resting, 'back at rest after ~4 s: ' + r.tilt);
    const big = createRimWobble();
    big.kick({ x: 0.24, y: RIM.centre.y, z: 0 }, { x: 0, y: 1, z: 0 }, 400);
    for (let i = 0; i < 960; i++) { big.step(1 / 480); assert.ok(big.tilt <= RIM_WOBBLE.maxTilt + 1e-12 && big.tilt >= RIM_WOBBLE.minTilt - 1e-12); }
    assert.ok(RIM_WOBBLE.maxTilt * (RIM.majorRadius + RIM.centre.x - BACKBOARD.faceX) < 0.02, 'front edge moves < 2 cm from the core torus');
});
