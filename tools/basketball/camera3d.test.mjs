import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CAMERA3D, cameraKey, stepCamera } from '../../web/js/basketball/immersive/camera3d.js';
import { createFreeView, FREE_VIEW } from '../../web/js/basketball/immersive/freeView.js';

const spot = Object.freeze({ x: 4.224, z: 0 });
const start = () => stepCamera(null, spot, { type: 'reset' });
const frame = (prev, keys = [], dt = 1 / 60, player = spot, fullscreen = true) =>
    stepCamera(prev, player, { type: 'frame', fullscreen, keys: new Set(keys) }, dt);
const wheel = (prev, deltaY, shiftKey = false, deltaX = 0) =>
    stepCamera(prev, spot, { type: 'wheel', fullscreen: true, deltaX, deltaY, shiftKey });
function close(a, b) { assert.ok(Math.abs(a - b) < 1e-12, a + ' != ' + b); }

test('follow starts behind the shooter and carries the same look by the exact displacement', () => {
    const initial = start();
    assert.equal(initial.mode, 'follow');
    assert.equal(initial.fovDeg, 56);
    close(initial.eye.x, spot.x + 3.6);
    close(initial.eye.y, 2.3);
    close(initial.eye.z, -0.55);
    close(Math.hypot(...Object.keys(initial.eye).map(k => initial.eye[k] - initial.target[k])), 10);
    const next = frame(initial, [], 0.02, { x: 3, z: 1 });
    close(next.eye.x, 6.6);
    close(next.eye.z, 0.45);
    assert.equal(initial.yaw, next.yaw);
    assert.equal(initial.pitch, next.pitch);
});

test('desktop camera input is gated by fullscreen, while R resets from either mode', () => {
    assert.deepEqual(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'KeyQ', 'KeyE', 'KeyR', 'KeyW']
        .map(code => cameraKey(code, '')), ['left', 'right', 'up', 'down', 'q', 'e', 'reset', null]);
    assert.equal(cameraKey('', 'r'), 'reset');
    const initial = start();
    assert.deepEqual(frame(initial, ['left', 'e'], 0.1, spot, false), initial);
    assert.deepEqual(stepCamera(initial, spot, { type: 'wheel', fullscreen: false, deltaY: -1 }), initial);
    const up = frame(initial, ['e']);
    assert.equal(up.mode, 'follow');
    assert.ok(up.eye.y > initial.eye.y);
    const free = frame(up, ['left']);
    assert.equal(free.mode, 'free');
    const halted = stepCamera(free, spot, { type: 'halt' });
    assert.equal(halted.moving, false);
    const placed = stepCamera(halted, { x: 16, z: 2 }, { type: 'place' });
    assert.deepEqual(placed.eye, halted.eye);
    assert.deepEqual(stepCamera(free, spot, { type: 'reset' }), initial);
    assert.deepEqual(stepCamera(free, spot, { type: 'fullscreen', on: false }), initial);
});

test('the first arrow frame carries the player before detaching, Q/E alone keep following', () => {
    const initial = start(), player = { x: 5, z: 1 };
    const carried = frame(initial, [], 0, player);
    const free = frame(initial, ['up'], 0, player);
    assert.equal(free.mode, 'free');
    assert.deepEqual(free.eye, carried.eye);
    assert.deepEqual(frame(free).eye, free.eye);
    const down = frame(initial, ['q']);
    assert.equal(down.mode, 'follow');
    assert.ok(down.eye.y < initial.eye.y);
    const exit = stepCamera(down, spot, { type: 'fullscreen', on: false });
    assert.deepEqual(exit.eye, down.eye);
    assert.equal(exit.moving, false);
});

test('mixed drag, wheel, Shift+horizontal wheel and diagonal inertia match Phase 19 frame by frame', () => {
    const ref = createFreeView({ eye: { x: spot.x + 3.6, y: 2.3, z: -0.55 - Math.cos(-Math.PI / 2) * 3.6 },
                                 target: { x: spot.x - 7, y: 1.45, z: Math.cos(-Math.PI / 2) * 7 } });
    let cam = start();
    for (let i = 0; i < 120; i++) {
        if (i === 2 || i === 18) {
            cam = stepCamera(cam, spot, { type: 'drag', fullscreen: true, freeTouch: false, dx: 20, dy: -15 });
            ref.rotate(20, -15);
        }
        if (i === 5) { cam = wheel(cam, -120); ref.zoom(FREE_VIEW.wheelStep); }
        if (i === 8) { cam = wheel(cam, 0, true, 120); ref.climb(-FREE_VIEW.heightStep); }
        const keys = i < 24 ? ['up', 'right', 'q'] : i < 35 ? ['left', 'e'] : [];
        const dt = [1 / 144, 1 / 30, 0, 1 / 60, 0.17][i % 5];
        cam = frame(cam, keys, dt);
        ref.slide(new Set(keys), dt);
        assert.deepEqual(cam.eye, ref.eye);
        assert.deepEqual(cam.target, ref.target(10));
        assert.equal(cam.moving, ref.moving);
    }
    assert.equal(cam.moving, false);
});

test('touch Free View pans before pinch, dollies immediately and limits pitch', () => {
    const eye = { x: 6, y: 3, z: 1 }, target = { x: 0, y: 2, z: 0 };
    const ref = createFreeView({ eye, target });
    let cam = stepCamera(start(), spot, { type: 'pose', eye, target });
    cam = stepCamera(cam, spot, { type: 'drag', fullscreen: false, freeTouch: true, dx: 24, dy: 18, height: 540, fov: CAMERA3D.fov, pinch: 15 });
    ref.pan(12, 9, 540, CAMERA3D.fov);
    ref.dolly(15 * 0.02);
    cam = stepCamera(cam, spot, { type: 'wheel', freeTouch: true, deltaY: 1 });
    ref.dolly(-FREE_VIEW.wheelStep);
    assert.deepEqual(cam.eye, ref.eye);
    assert.equal(cam.moving, false);
    cam = stepCamera(cam, spot, { type: 'drag', fullscreen: false, freeTouch: true, dx: 50, dy: 10000 });
    assert.equal(cam.pitch, -FREE_VIEW.pitchLimit);
});

test('rotation and pinch require fullscreen or touch Free View', () => {
    const prev = wheel(wheel(frame(start(), ['right']), -1), 1, true);
    const before = structuredClone(prev);
    const drag = { type: 'drag', fullscreen: false, freeTouch: false, dx: 24, dy: 18 };
    const pinch = { ...drag, pinch: 15, height: 540, fov: CAMERA3D.fov };
    for (const input of [drag, pinch]) {
        assert.deepEqual(stepCamera(prev, spot, input), before);
        const desktop = stepCamera(prev, spot, { ...input, fullscreen: true });
        const touch = stepCamera(prev, spot, { ...input, freeTouch: true });
        assert.deepEqual(desktop, touch);
        if (input === pinch) assert.notDeepEqual(touch.eye, before.eye);
        else {
            assert.notEqual(touch.yaw, before.yaw);
            assert.notEqual(touch.pitch, before.pitch);
        }
    }
    assert.deepEqual(prev, before);
});

test('head avoidance and floor limits also apply to explicit poses', () => {
    const initial = start();
    const cam = frame(initial, [], 0, { ...spot, head: initial.eye });
    close(cam.eye.y, initial.eye.y + FREE_VIEW.headClear);
    const pose = stepCamera(cam, spot, { type: 'pose', eye: { x: 5, y: -1, z: 0 }, target: initial.target });
    assert.equal(pose.eye.y, FREE_VIEW.minY);
});

test('camera states replay independently without mutating previous state, player or input', () => {
    const prev = wheel(frame(start(), ['down']), -1);
    const player = { x: 4, z: 2, head: { x: 4, y: 1.6, z: 2 } };
    const input = { type: 'frame', fullscreen: true, keys: new Set(['left']) };
    const before = structuredClone({ prev, player, input });
    const a = stepCamera(prev, player, input, 1 / 60);
    const b = stepCamera(prev, player, input, 1 / 60);
    assert.deepEqual(a, b);
    assert.deepEqual({ prev, player, input }, before);
    assert.notEqual(a.eye, prev.eye);
    assert.notEqual(a.avoid, player.head);
    assert.notDeepEqual(a.eye, stepCamera(prev, player, input, 1 / 30).eye);
});

/* ---------- Phase 20B (Opus): layup / dunk framing, fov carried, blends, reduced motion ---------- */
import { SHOT_CAMERA } from '../../web/js/basketball/immersive/camera3d.js';

const RIMC = { x: 0, y: 3.041, z: 0 };
const drivePlayer = (t, end = 2) => { const u = Math.min(1, t / 1); return { x: 4 - 3.4 * u, z: 1.2 - 1.0 * u, head: { x: 4 - 3.4 * u, y: 1.6 + 0.9 * Math.sin(Math.PI * Math.min(1, t)), z: 1.2 - u }, shot: { anim: 'dunk', t, end, target: RIMC } }; };
function inView(cam, p, halfDeg) {
    const f = { x: cam.target.x - cam.eye.x, y: cam.target.y - cam.eye.y, z: cam.target.z - cam.eye.z }, d = { x: p.x - cam.eye.x, y: p.y - cam.eye.y, z: p.z - cam.eye.z };
    const c = (f.x * d.x + f.y * d.y + f.z * d.z) / Math.hypot(f.x, f.y, f.z) / Math.hypot(d.x, d.y, d.z);
    return Math.acos(Math.min(1, c)) * 180 / Math.PI < halfDeg;
}
function run(cam, from, to, dt, playerAt, extra = {}) {
    for (let t = from; t < to - 1e-9; t += dt) cam = stepCamera(cam, playerAt(t + dt), { type: 'frame', fullscreen: false, keys: new Set(), ...extra }, dt);
    return cam;
}

test('20B: a layup / dunk takes the follow camera side-on, the player and the rim in view, fov eased', () => {
    let cam = stepCamera(null, drivePlayer(0), { type: 'reset' });
    cam = run(cam, 0, 0.9, 1 / 60, drivePlayer);
    assert.equal(cam.mode, 'shot');
    assert.equal(cam.moving, true);
    assert.ok(Math.abs(cam.fovDeg - SHOT_CAMERA.fov) < 0.6, cam.fovDeg);
    const p = drivePlayer(0.9);
    assert.ok(inView(cam, p.head, 24) && inView(cam, RIMC, 24) && inView(cam, { x: p.x, y: 0.05, z: p.z }, 24));
    assert.ok(cam.shotSide === 1 || cam.shotSide === -1);
    // other kinds are never framed
    let c2 = stepCamera(null, drivePlayer(0), { type: 'reset' });
    c2 = run(c2, 0, 0.5, 1 / 60, t => ({ ...drivePlayer(t), shot: { anim: 'formF', t, end: 2 } }));
    assert.equal(c2.mode, 'follow'); assert.equal(c2.fovDeg, CAMERA3D.fov);
});

test('20B: back behind the player with a blend at shot.end, then the exact Phase 19 follow', () => {
    let cam = run(stepCamera(null, drivePlayer(0), { type: 'reset' }), 0, 1.2, 1 / 60, t => drivePlayer(Math.min(t, 1.2), 1.2));
    const after = t => ({ x: 0.6, z: 0.2, head: { x: 0.6, y: 1.6, z: 0.2 }, shot: null });
    cam = stepCamera(cam, after(0), { type: 'frame', fullscreen: false, keys: new Set() }, 1 / 60);
    assert.equal(cam.mode, 'follow'); assert.ok(cam.blend && cam.blend.dur === SHOT_CAMERA.blendOut);
    cam = run(cam, 0, SHOT_CAMERA.blendOut + 0.05, 1 / 60, after);
    assert.equal(cam.blend, null); assert.equal(cam.moving, false); assert.equal(cam.fovDeg, CAMERA3D.fov);
    const home = stepCamera(null, after(0), { type: 'reset' });
    for (const k of ['x', 'y', 'z']) { close(cam.eye[k], home.eye[k]); assert.ok(Math.abs(cam.target[k] - home.target[k]) < 1e-9); }
    // and from there the follow translates exactly with the player again
    const moved = stepCamera(cam, { x: 1.6, z: 0.7, head: null }, { type: 'frame', fullscreen: false, keys: new Set() }, 1 / 60);
    close(moved.eye.x - cam.eye.x, 1); close(moved.eye.z - cam.eye.z, 0.5);
});

test('20B: the free camera is never taken over; reduced motion cuts; R can blend; frame-rate independent', () => {
    let free = stepCamera(stepCamera(null, drivePlayer(0), { type: 'reset' }), drivePlayer(0), { type: 'frame', fullscreen: true, keys: new Set(['left']) }, 1 / 60);
    assert.equal(free.mode, 'free');
    free = run(free, 0, 0.6, 1 / 60, drivePlayer, { fullscreen: true });
    assert.equal(free.mode, 'free'); assert.equal(free.fovDeg, CAMERA3D.fov);
    // reduced motion: no framing; already framed -> an immediate cut home
    let rm = run(stepCamera(null, drivePlayer(0), { type: 'reset' }), 0, 0.6, 1 / 60, drivePlayer, { reducedMotion: true });
    assert.equal(rm.mode, 'follow'); assert.equal(rm.fovDeg, CAMERA3D.fov);
    let sh = run(stepCamera(null, drivePlayer(0), { type: 'reset' }), 0, 0.6, 1 / 60, drivePlayer);
    const cut = stepCamera(sh, drivePlayer(0.6), { type: 'frame', fullscreen: false, keys: new Set(), reducedMotion: true }, 1 / 60);
    assert.equal(cut.mode, 'follow'); assert.equal(cut.blend, null);
    const home = stepCamera(null, drivePlayer(0.6), { type: 'reset' });
    for (const k of ['x', 'y', 'z']) close(cut.eye[k], home.eye[k]);
    // R with a blend eases, without one it cuts (Phase 19)
    const rb = stepCamera(sh, drivePlayer(0.6), { type: 'reset', blend: 0.4 });
    assert.equal(rb.mode, 'follow'); assert.ok(rb.blend); assert.deepEqual(rb.eye, sh.eye);
    const r0 = stepCamera(sh, drivePlayer(0.6), { type: 'reset' });          // (avoid is kept by a reset, as in Phase 19)
    assert.deepEqual({ ...r0, avoid: null }, home);
    // 30 fps and 120 fps end within 3 cm of each other
    const a = run(stepCamera(null, drivePlayer(0), { type: 'reset' }), 0, 0.8, 1 / 30, drivePlayer);
    const b = run(stepCamera(null, drivePlayer(0), { type: 'reset' }), 0, 0.8, 1 / 120, drivePlayer);
    assert.ok(Math.hypot(a.eye.x - b.eye.x, a.eye.y - b.eye.y, a.eye.z - b.eye.z) < 0.03);
    // pure: previous state, player and input are not changed
    const prev = structuredClone(sh), pl = drivePlayer(0.7), plc = structuredClone(pl);
    stepCamera(sh, pl, { type: 'frame', fullscreen: false, keys: new Set() }, 1 / 60);
    assert.deepEqual(sh, prev); assert.deepEqual(pl, plc);
});
