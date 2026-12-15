// Phase 03 · Classic 2D on the shared core: projection, pull -> launch, preview, reminder adapter, import rules
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';
import * as V from '../../web/js/basketball/classic/view2d.js';
import * as AIM from '../../web/js/basketball/classic/aim.js';
import { createReminderSubmitter } from '../../web/js/basketball/adapters/reminderSubmit.js';
import { POSITIONS, getPosition } from '../../web/js/basketball/core/positions.js';
import { createWorld, createBallState, step } from '../../web/js/basketball/core/physics.js';
import { createCourtColliders } from '../../web/js/basketball/core/colliders.js';
import { simulateShot } from '../../web/js/basketball/core/assist.js';
import { previewFraction, DIFFICULTY_IDS } from '../../web/js/basketball/core/difficulty.js';
import { RIM, BALL } from '../../web/js/basketball/core/courtSpec.js';

const world = () => createWorld(undefined, createCourtColliders({ walls: true }));
const W = world(), solve = AIM.createSolver(W.params);

test('view2d: shot plane, isotropic camera, board silhouette vs slice', () => {
    const ft = getPosition('ft'), pl = V.shotPlane(ft.release);
    assert.ok(Math.abs(pl.dx - 1) < 1e-12 && Math.abs(pl.dz) < 1e-12); assert.ok(Math.abs(pl.distance - ft.distance) < 1e-12);
    const cam = V.createCamera(pl, 360, 300, ft.distance);
    const a = cam.toScreen({ x: 1, y: 1, z: 0 }), b = cam.toScreen({ x: 2, y: 2, z: 0 });
    assert.ok(Math.abs((a.x - b.x) - cam.k) < 1e-9 && Math.abs((a.y - b.y) - cam.k) < 1e-9, 'same px/m on both axes, shooter on the left');
    assert.deepEqual(cam.screenToPlaneVec(cam.k, -cam.k), { a: 1, b: 1 });
    const bf = V.boardInPlane(pl);
    assert.ok(bf.slice && Math.abs(bf.slice.lo - bf.silhouette.lo) < 1e-12 && Math.abs(bf.slice.hi - bf.silhouette.hi) < 1e-12);
    assert.equal(V.boardInPlane(V.shotPlane(getPosition('three_corner_left').release)).slice, null, 'a corner shot plane never cuts the board');
    assert.ok(V.boardInPlane(V.shotPlane(getPosition('three_wing_right').release)).slice, 'a wing plane cuts it (bank possible)');
    // every position framed: release and rim inside the stage, ball never smaller than minBallPx
    for (const [w, h] of [[320, 132], [360, 290], [1280, 390]]) for (const p of POSITIONS) {
        const c = V.createCamera(V.shotPlane(p.release), w, h, p.distance), r = c.toScreen(p.release);
        assert.ok(r.x > 0 && r.x < w && r.y > 0 && r.y < h, `${p.id} release on screen at ${w}x${h}`);
        assert.ok(c.rim.x > r.x && c.rim.x < w && c.rim.y > 0, `${p.id} rim right of the shooter`);
        assert.ok(c.ballPx >= V.VIEW_DEFAULTS.minBallPx && c.rimHalfPx >= c.ballPx);
    }
});

test('aim: the perfect pull (62 % along the solved angle) reproduces the solved make for all 11 positions', () => {
    for (const p of POSITIONS) {
        const s = solve(p.release, p);
        assert.equal(s.made, true, p.id);
        for (const maxPull of [56, 100, 150]) {
            const r = AIM.launchFromPull(AIM.perfectLaunchVector(s, maxPull), maxPull, { release: p.release, pos: p, solution: s });
            assert.ok(Math.abs(r.speed - s.speed) < 1e-9 && Math.abs(r.angleDeg - s.angleDeg) < 1e-9, p.id);
            assert.ok(simulateShot(p.release, r.velocity, { world: W }).made, p.id + ' replays as a make');
        }
    }
    assert.equal(solve(getPosition('ft').release, getPosition('ft')), solve(getPosition('ft').release, getPosition('ft')), 'cached');
});

test('aim: pull mapping is monotonic, clamped and cancels below the minimum pull', () => {
    const p = getPosition('three_top'), s = solve(p.release, p), ctx = { release: p.release, pos: p, solution: s };
    assert.equal(AIM.launchFromPull({ a: 10, b: 10 }, 150, ctx), null);
    let prev = -1;
    for (let u = 0; u <= 1.0001; u += 0.05) { const sp = AIM.speedForPull(u, s.speed, p.speedRange); assert.ok(sp > prev); prev = sp; }
    assert.ok(Math.abs(AIM.speedForPull(0.62, s.speed, p.speedRange) - s.speed) < 1e-12);
    assert.equal(AIM.speedForPull(2, s.speed, p.speedRange), AIM.speedForPull(1, s.speed, p.speedRange));
    assert.equal(AIM.launchFromPull({ a: 100, b: 0 }, 150, ctx).angleDeg, p.angleRangeDeg.min);
    assert.equal(AIM.launchFromPull({ a: -100, b: 5 }, 150, ctx).angleDeg, p.angleRangeDeg.max);
    assert.equal(AIM.launchFromPull({ a: 0, b: 400 }, 150, ctx).u, 1);
    // a retry from where a missed ball lies: aimed from that point, at the rim
    const rest = { x: 6, y: BALL.radius, z: -1.2 }, sr = solve(rest, p);
    const v = AIM.launchFromPull(AIM.perfectLaunchVector(sr, 150), 150, { release: rest, pos: p, solution: sr }).velocity;
    const az = Math.atan2(v.z, v.x), want = Math.atan2(RIM.centre.z - rest.z, RIM.centre.x - rest.x);
    assert.ok(Math.abs(az - want) < 1e-9);
});

test('preview: production step() on a cloned state, cut to the difficulty fraction, cached while unchanged', () => {
    const p = getPosition('ft'), s = solve(p.release, p), w = world(), pv = AIM.createPreview(w);
    const full = pv.path(p.release, s.velocity, 1);
    // independent replay with the same step(): sampled points must match exactly
    const st = createBallState(p.release, s.velocity), dt = w.params.fixedTimestep;
    for (let i = 1; i < full.points.length; i++) {
        step(st, w, dt, []); step(st, w, dt, []);
        assert.deepEqual([full.points[i].x, full.points[i].y, full.points[i].z], [st.p.x, st.p.y, st.p.z]);
    }
    assert.ok(full.tRim > 0.9 && full.tRim < 1.2, 'ft reaches the rim plane falling after ~1 s');
    assert.equal(pv.stats.computed, 1);
    pv.path(p.release, s.velocity, 1); assert.equal(pv.stats.hits, 1);
    pv.path(p.release, { ...s.velocity, x: s.velocity.x * 1.01 }, 1); assert.equal(pv.stats.computed, 2);
    // difficulty fractions: realistic none, hard < normal < easy; never longer with distance
    const lens = {};
    for (const d of DIFFICULTY_IDS) {
        const f = previewFraction(p.distance, d), path = AIM.createPreview(w).path(p.release, s.velocity, f);
        lens[d] = path.points.length;
        if (f > 0) assert.ok(path.points.at(-1).t <= f * path.tRim + 1e-9);
    }
    assert.equal(lens.realistic, 0); assert.ok(lens.hard < lens.normal && lens.normal <= lens.easy);
    let last = Infinity;
    for (const q of [...POSITIONS].sort((a, b) => a.distance - b.distance)) {
        const sq = solve(q.release, q), path = AIM.createPreview(w).path(q.release, sq.velocity, previewFraction(q, 'normal'));
        const shown = path.points.at(-1).t / path.tRim;
        assert.ok(shown <= last + 1e-6, q.id); last = shown;
    }
    // the preview never touches the world it reads
    assert.deepEqual(JSON.stringify(w.colliders), JSON.stringify(world().colliders));
});

test('Aim correction is opt-in at release only; Realistic leaves the velocity alone (Phase 13: Easy/Normal/Hard)', () => {
    const p = getPosition('ft'), s = solve(p.release, p), near = { x: s.velocity.x * 0.99, y: s.velocity.y * 0.99, z: 0 };
    assert.deepEqual(AIM.correctAtRelease(near, { difficultyId: 'realistic', enabled: true, release: p.release }).velocity, near);
    for (const d of ['normal', 'hard']) assert.equal(AIM.correctAtRelease(near, { difficultyId: d, enabled: true, release: p.release }).applied, true, d);
    assert.equal(AIM.correctAtRelease(near, { difficultyId: 'easy', enabled: false, release: p.release }).applied, false);
    assert.equal(AIM.correctAtRelease(near, { difficultyId: 'easy', enabled: 'yes', release: p.release }).applied, false);
    const c = AIM.correctAtRelease(near, { difficultyId: 'easy', enabled: true, release: p.release });
    assert.equal(c.applied, true);
});

test('reminder adapter: one submission per armId, claimed before send, stale/blocked/invalid refused', () => {
    let current = 1, allowed = true; const sent = [];
    const sub = createReminderSubmitter({
        send: id => { sent.push(id); assert.equal(sub.submit(id), 'duplicate', 're-entrant submit during send'); current = null; },
        currentArmId: () => current, allowed: () => allowed
    });
    assert.equal(sub.submit(1), 'sent'); assert.equal(sub.submit(1), 'duplicate');      // make + Just save it / delayed callback
    assert.deepEqual(sent, [1]); assert.equal(sub.isClaimed(1), true);
    assert.equal(sub.submit(2), 'stale');                                                 // not the armed one
    current = 2; allowed = false; assert.equal(sub.submit(2), 'blocked'); assert.equal(sub.isClaimed(2), false);
    allowed = true; assert.equal(sub.submit(2), 'sent');
    for (const bad of [0, -1, 1.5, '3', null, undefined, NaN]) assert.equal(sub.submit(bad), 'invalid');
    assert.equal(sub.sent, 2); assert.deepEqual(sent, [1, 2]);
    let n = 0;
    const thrower = createReminderSubmitter({ send: () => { n++; throw new Error('network'); }, currentArmId: () => 7, allowed: () => true });
    assert.throws(() => thrower.submit(7)); assert.equal(thrower.submit(7), 'duplicate'); assert.equal(n, 1);
    assert.throws(() => createReminderSubmitter({ send: () => {} }));
});

const BB = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'web', 'js', 'basketball');
const src = (d, f) => readFileSync(join(BB, d, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"])\/\/.*$/gm, '$1');
const imports = (d, f) => [...src(d, f).matchAll(/\bimport\b(?!\s*\()[^'"]*['"]([^'"]+)['"]/g)].map(m => m[1]);

test('Phase 03 import rules: no network, no 3D, only hoopMode holds the reminder adapter, pure helpers stay pure', () => {
    const files = [...readdirSync(join(BB, 'classic')).map(f => ['classic', f]), ...readdirSync(join(BB, 'adapters')).map(f => ['adapters', f])];
    assert.deepEqual(files.map(x => x[1]).sort(), ['aim.js', 'aimBar.js', 'court2d.js', 'hoopMode.js', 'powerMeter.js', 'reminderSubmit.js', 'view2d.js']);   // Phase 10: + powerMeter; Phase 13: + aimBar
    for (const [d, f] of files) {
        const s = src(d, f);
        assert.ok(!/\bfetch\s*\(|XMLHttpRequest|WebSocket|sendBeacon/.test(s), f + ' uses the network');
        assert.ok(!/\bTHREE\b|three(\.module)?(\.min)?\.js|render3d|vendor\//.test(s), f + ' references 3D');
        // Phase 07: the ONE dynamic import is hoopMode's Immersive 3D module, by a constant path (lazy, after selection)
        const dyn = [...s.matchAll(/\bimport\s*\(([^)]*)\)/g)].map(m => m[1].trim());
        assert.deepEqual(dyn, f === 'hoopMode.js' ? ['IMMERSIVE_MODULE'] : [], f + ' has an unexpected dynamic import');
        assert.ok(!/talkToBot|SEND_URL|handleSend\s*\(/.test(s) || f === 'hoopMode.js', f + ' touches the page send path');
        for (const i of imports(d, f)) assert.match(i, /^\.\.?\/(core\/(rules\/)?|classic\/|adapters\/|audio\/)?[A-Za-z0-9]+\.js$/);   // Phase 05: core/rules/; Phase 11: audio/
    }
    assert.match(src('classic', 'hoopMode.js'), /export const IMMERSIVE_MODULE = '\.\.\/immersive\/court3d\.js';/);
    const holders = files.filter(([d, f]) => imports(d, f).some(i => i.endsWith('reminderSubmit.js'))).map(x => x[1]);
    assert.deepEqual(holders, ['hoopMode.js']);
    assert.ok(!/\bsend\b/.test(src('classic', 'court2d.js').replace(/hooks\.\w+/g, '')), 'the court never sees a send capability');
    for (const [d, f] of [['classic', 'aim.js'], ['classic', 'view2d.js'], ['adapters', 'reminderSubmit.js']]) {
        const s = src(d, f);
        assert.ok(!/\bdocument\b|\bwindow\b|localStorage|sessionStorage|requestAnimationFrame|Date\.now|performance\.now|Math\.random/.test(s), f + ' is not pure');
    }
});

test('Phase 11 import rules: court sound reads only its own repo assets; director and event layer are pure', () => {
    const files = readdirSync(join(BB, 'audio')).sort();
    assert.deepEqual(files, ['audioOutput.js', 'hoopAudio.js', 'manifestFallback.js', 'shotEvents.js', 'soundDirector.js']);
    for (const f of files) {
        const s = src('audio', f);
        assert.ok(!/\bTHREE\b|vendor\/|\bimport\s*\(/.test(s), f + ' references 3D or imports dynamically');
        assert.ok(!/talkToBot|SEND_URL|handleSend|reminderSubmit|\bsend\s*\(/.test(s), f + ' touches the send path');
        assert.ok(!/XMLHttpRequest|WebSocket|sendBeacon|https?:\/\//.test(s), f + ' reaches outside the repo');
        assert.ok(!/\bfetch\s*\(/.test(s) || f === 'audioOutput.js', f + ' fetches');
        for (const m of s.matchAll(/^\s*import\b[^'"();]*?\bfrom\s*['"]([^'"]+)['"]/gm)) assert.match(m[1], /^\.\.?\/(core\/)?[A-Za-z0-9]+\.js$/);
    }
    for (const f of ['soundDirector.js', 'shotEvents.js', 'manifestFallback.js']) {
        const s = src('audio', f);
        assert.ok(!/\bdocument\b|\bwindow\b|AudioContext|\bAudio\b|localStorage|requestAnimationFrame|Date\.now|performance\.now|Math\.random|setTimeout/.test(s), f + ' is not pure');
    }
    assert.match(src('audio', 'audioOutput.js'), /new URL\('\.\.\/\.\.\/\.\.\/assets\/audio\/', import\.meta\.url\)/, 'asset URLs relative to the module (sub-path safe)');
});

test('Phase 07 import rules: the 3D court loads only the pinned local three.js, no network, no reminder path', () => {
    const files = readdirSync(join(BB, 'immersive'));
    // Phase 11: + netSim (drawn net / rim wobble); Phase 12: + screen3d (the 3D screen) and courtModel (the court model)
    // Phase 13: + freeView (Free View camera, pure), shooterMotion (the shooter's pose curves, pure) and shooter3d (the
    // rigged shooter: its own local GLB, the vendored GLTFLoader, no other network, no send path)
    // Phase 18: + prankFx (Roo's prank: pooled Three.js particles) and rooPeek (Roo's DOM peek); no network, no send path
    // Phase 19: + playerMotion / shotTiming / shotTuning / shotZone / shotError (pure: locomotion, timing, tuning,
    // zones, launch error), playerRig (the procedural player on the same rig: Three.js only), shotMeter and
    // touchControls (DOM only); no network, no send path
    // Phase 19.5: scene, camera math and shot flow split from the lazy court shell.
    assert.deepEqual(files.sort(), ['camera3d.js', 'court3d.js', 'courtModel.js', 'freeView.js', 'netSim.js', 'playerMotion.js', 'playerRig.js', 'prankFx.js', 'rooPeek.js', 'scene3d.js', 'screen3d.js',
        'shooter3d.js', 'shooterMotion.js', 'shotError.js', 'shotFlow3d.js', 'shotMeter.js', 'shotTiming.js', 'shotTuning.js', 'shotZone.js', 'touchControls.js', 'view3d.js']);
    for (const f of ['playerMotion.js', 'shotTiming.js', 'shotTuning.js', 'shotZone.js', 'shotError.js']) {
        const t = src('immersive', f);
        assert.ok(!/\bdocument\b|\bwindow\b|THREE|localStorage|requestAnimationFrame|Date\.now|performance\.now|Math\.random|\bfetch\s*\(|\bimport\s*\(/.test(t), f + ' is not pure');
        for (const i of imports('immersive', f)) assert.match(i, /^(\.\.\/core\/[A-Za-z]+\.js|\.\/(shotTuning|shotTiming)\.js)$/, f + ' imports ' + i);
    }
    const pr = src('immersive', 'playerRig.js');
    assert.deepEqual([...pr.matchAll(/^\s*import\b[^'"]*['"]([^'"]+)['"]/gm)].map(m => m[1]).sort(), ['../../vendor/three/0.187.0/three.module.js', './shotTuning.js']);
    assert.ok(!/\bfetch\s*\(|XMLHttpRequest|WebSocket|sendBeacon|\bimport\s*\(|localStorage|Math\.random|Date\.now|performance\.now|\bdocument\b/.test(pr), 'playerRig: network, clock or DOM');
    for (const f of ['shotMeter.js', 'touchControls.js']) {
        assert.deepEqual(imports('immersive', f), [], f + ' has no imports');
        assert.ok(!/\bfetch\s*\(|XMLHttpRequest|WebSocket|sendBeacon|\bimport\s*\(|localStorage|talkToBot|SEND_URL|handleSend|reminderSubmit/.test(src('immersive', f)), f + ': network or send path');
    }
    for (const f of ['prankFx.js', 'rooPeek.js']) {
        const ps = src('immersive', f);
        assert.ok(!/\bfetch\s*\(|XMLHttpRequest|WebSocket|sendBeacon|^\s*import\b|\bimport\s*\(|localStorage|talkToBot|SEND_URL|handleSend|reminderSubmit/m.test(ps), f + ': network, imports or send path');
    }
    assert.match(src('immersive', 'rooPeek.js'), /~Have funnnn~/);
    const smv = src('immersive', 'shooterMotion.js');
    assert.ok(!/\bdocument\b|\bwindow\b|THREE|localStorage|requestAnimationFrame|Date\.now|performance\.now|Math\.random|\bimport\b/.test(smv), 'shooterMotion.js is not pure');
    const s3 = src('immersive', 'shooter3d.js');
    assert.deepEqual([...s3.matchAll(/^\s*import\b[^'"]*['"]([^'"]+)['"]/gm)].map(m => m[1]).sort(), ['../../vendor/three/0.187.0/examples/jsm/loaders/GLTFLoader.js',
        '../../vendor/three/0.187.0/three.module.js', './shooterMotion.js']);
    // the ?v= is the shot manifest's asset.urlVersion (tools/basketball/shots.json, generated into shooter3d.js)
    const shotsV = JSON.parse(readFileSync(join(BB, '..', '..', '..', 'tools', 'basketball', 'shots.json'), 'utf8')).asset.urlVersion;
    assert.match(s3, new RegExp(`new URL\\('\\.\\./\\.\\./\\.\\./assets/models/basketball/shooter\\.glb\\?v=${shotsV}', import\\.meta\\.url\\)`));
    assert.equal((s3.match(/\bfetch\s*\(/g) || []).length, 1);
    assert.ok(!/XMLHttpRequest|WebSocket|sendBeacon|\bimport\s*\(|talkToBot|SEND_URL|handleSend|reminderSubmit|localStorage|Math\.random/.test(s3), 'shooter3d: network or send path');
    const fvs = src('immersive', 'freeView.js');
    assert.ok(!/\bdocument\b|\bwindow\b|THREE|localStorage|requestAnimationFrame|Date\.now|performance\.now|Math\.random|\bimport\s*\(/.test(fvs), 'freeView.js is not pure');
    assert.deepEqual(imports('immersive', 'freeView.js'), ['../core/courtSpec.js']);
    const ns = src('immersive', 'netSim.js');                        // the drawn net is pure too (no Three.js, no clock)
    assert.ok(!/\bdocument\b|\bwindow\b|THREE|localStorage|requestAnimationFrame|Date\.now|performance\.now|Math\.random|\bimport\s*\(/.test(ns), 'netSim.js is not pure');
    assert.deepEqual(imports('immersive', 'netSim.js').sort(), ['../core/colliders.js', '../core/courtSpec.js']);
    const pv = src('immersive', 'view3d.js');                       // the camera maths is pure
    assert.ok(!/\bdocument\b|\bwindow\b|THREE|localStorage|requestAnimationFrame|Date\.now|performance\.now|Math\.random|\bimport\s*\(/.test(pv), 'view3d.js is not pure');
    assert.deepEqual(imports('immersive', 'view3d.js'), ['../core/courtSpec.js']);
    const pinned = '../../vendor/three/0.187.0/three.module.js';
    const local = {
        'court3d.js': ['camera3d', 'scene3d', 'shotFlow3d', 'netSim', 'screen3d', 'courtModel', 'shooter3d',
                       'prankFx', 'rooPeek', 'playerRig', 'playerMotion', 'shotTiming', 'shotTuning', 'shotMeter', 'touchControls'],
        'scene3d.js': ['netSim', 'courtModel'],
        'shotFlow3d.js': ['playerMotion', 'shooterMotion', 'shotTiming', 'shotZone', 'shotError', 'shotTuning'],
        'camera3d.js': ['freeView', 'playerMotion']
    };
    for (const [f, modules] of Object.entries(local)) {
        const s = src('immersive', f);
        assert.ok(!/\bfetch\s*\(|XMLHttpRequest|WebSocket|sendBeacon|\bimport\s*\(/.test(s), f + ': network or dynamic import');
        assert.ok(!/talkToBot|SEND_URL|handleSend|reminderSubmit|\bsend\b/.test(s.replace(/hooks\.\w+/g, '')), f + ': touches the send path');
        const im = imports('immersive', f);
        const usesThree = f === 'court3d.js' || f === 'scene3d.js';
        assert.equal(im.includes(pinned), usesThree, f + ': pinned local three.js');
        const siblings = im.filter(i => i.startsWith('./')).sort();
        assert.deepEqual(siblings, modules.map(m => './' + m + '.js').sort(), f + ': local imports');
        for (const i of im) {
            if (i === pinned || siblings.includes(i)) continue;
            assert.match(i, /^\.\.\/(core|classic)\/[A-Za-z0-9]+\.js$/, f + ' imports ' + i);
        }
        if (f === 'camera3d.js') {
            assert.deepEqual(im.filter(i => i.startsWith('../')), ['../core/courtSpec.js']);
            assert.ok(!/\bdocument\b|\bwindow\b|THREE|localStorage|requestAnimationFrame|Date\.now|performance\.now|Math\.random/.test(s), 'camera3d.js is not pure');
        }
    }
    // Phase 12: the screen has no imports, no network and no send path
    const sc = src('immersive', 'screen3d.js');
    assert.deepEqual(imports('immersive', 'screen3d.js'), []);
    assert.ok(!/\bfetch\s*\(|XMLHttpRequest|WebSocket|sendBeacon|\bimport\s*\(|talkToBot|SEND_URL|handleSend|reminderSubmit/.test(sc), 'screen3d: network or send path');
    // Phase 12: the model loader fetches only its own local file (relative to the module), with the vendored GLTFLoader
    const cm = src('immersive', 'courtModel.js');
    const stmtImports = t => [...t.matchAll(/^\s*import\b[^'"]*['"]([^'"]+)['"]/gm)].map(m => m[1]);   // statements (import.meta is not one)
    assert.deepEqual(stmtImports(cm).sort(), ['../../vendor/three/0.187.0/examples/jsm/loaders/GLTFLoader.js',
        '../../vendor/three/0.187.0/three.module.js', '../core/courtSpec.js']);
    assert.match(cm, /new URL\('\.\.\/\.\.\/\.\.\/assets\/models\/basketball\/court\.glb', import\.meta\.url\)/);
    assert.equal((cm.match(/\bfetch\s*\(/g) || []).length, 1);
    assert.ok(!/https?:\/\/|XMLHttpRequest|WebSocket|sendBeacon|\bimport\s*\(|talkToBot|SEND_URL|handleSend|reminderSubmit/.test(cm.replace(/^\s*\*.*$/gm, '')), 'courtModel: remote URL or send path');
    const vendor = join(BB, '..', 'vendor', 'three', '0.187.0');
    assert.deepEqual(readdirSync(vendor).sort(), ['LICENSE', 'README.md', 'examples', 'three.core.js', 'three.module.js']);
    const ex = join(vendor, 'examples', 'jsm');
    assert.deepEqual([...readdirSync(join(ex, 'loaders')), ...readdirSync(join(ex, 'utils'))].sort(), ['BufferGeometryUtils.js', 'GLTFLoader.js', 'SkeletonUtils.js']);
    for (const f of ['loaders/GLTFLoader.js', 'utils/BufferGeometryUtils.js', 'utils/SkeletonUtils.js']) {
        const t = readFileSync(join(ex, f), 'utf8');
        for (const m of t.matchAll(/^\s*(?:import|export)[^'"]*from\s*['"]([^'"]+)['"]/gm))
            assert.match(m[1], /^(\.\.\/\.\.\/\.\.\/three\.module\.js|\.\.\/utils\/(BufferGeometryUtils|SkeletonUtils)\.js)$/, f + ' imports ' + m[1]);
    }
    assert.match(readFileSync(join(vendor, 'LICENSE'), 'utf8'), /MIT License/);
    assert.match(readFileSync(join(vendor, 'three.core.js'), 'utf8').slice(0, 4000), /REVISION = '187'/);
});
