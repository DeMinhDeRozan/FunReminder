// Phase 14 (replaces the Phase 13 mannequin checks): the approved v5 shooter. The served GLB (five clips, skin,
// credit, ball anchors, no render ball), the category -> clip table, release times and the shot timing
// (immersive/shooterMotion.js, pure).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { POSITIONS } from '../../web/js/basketball/core/positions.js';
import { BALL } from '../../web/js/basketball/core/courtSpec.js';
import { CATEGORY_CLIP, CLIP_NAMES, SHOT_TIMING, clipForCategory, releaseTimeOf, loadEndOf, loadTimeFor, followLoad, catchUpFor,
         shotTime, reducedShotTime, anchorAt, convergeWeight, validateClips, FADEAWAY_CLIP, FADEAWAY_CATEGORIES, SHOT_STYLES, styleApplies,
         clipFor, fadeawayShotTime, catchUpWindow, replayLag, foldActive } from '../../web/js/basketball/immersive/shooterMotion.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const GLB = join(ROOT, 'web', 'assets', 'models', 'basketball', 'shooter.glb');
const buf = readFileSync(GLB);
const json = JSON.parse(buf.subarray(20, 20 + buf.readUInt32LE(12)).toString('utf8'));
const meta = json.scenes[0].extras.shooter;
// the user's approved table (Release frame counted from 1, 30 fps)
const TABLE = { FreeThrow: [58, 25], TwoPointer: [48, 16], ThreePointer: [54, 17], Logo: [64, 20], FullCourt: [72, 22], Turnaround_TwoHand: [137, 81] };
// Phase 17: the V9 build report (tools/build_fadeaway_v9.py): per-frame numbers of the written GLB and of the V8 source
const REPORT = JSON.parse(readFileSync(join(ROOT, 'tools', 'basketball', 'fixtures', 'fadeaway_v9_report.json'), 'utf8'));

test('Phase 14 shooter: every position category plays its own clip, never chosen by points', () => {
    assert.deepEqual({ ...CATEGORY_CLIP }, { free_throw: 'FreeThrow', two: 'TwoPointer', three: 'ThreePointer', logo: 'Logo', full_court: 'FullCourt' });
    const seen = new Set();
    for (const p of POSITIONS) { const c = clipForCategory(p.category); assert.ok(CLIP_NAMES.includes(c), p.id); seen.add(c); }
    assert.equal(seen.size, 5, 'all five clips are reachable from the registry');
    const byId = Object.fromEntries(POSITIONS.map(p => [p.id, clipForCategory(p.category)]));
    assert.equal(byId.logo, 'Logo'); assert.equal(byId.full_court, 'FullCourt');
    assert.equal(byId.three_wing_left, 'ThreePointer'); assert.equal(byId.three_corner_right, 'ThreePointer');
    assert.equal(byId.elbow_left, byId.mid_range);
    // logo / full court / three all score 3, yet play three different clips
    const threes = POSITIONS.filter(p => p.points === 3).map(p => clipForCategory(p.category));
    assert.deepEqual([...new Set(threes)].sort(), ['FullCourt', 'Logo', 'ThreePointer']);
});

test('Phase 14 shooter: the served GLB holds exactly the five approved clips, each from 0 s, release times from the Actions', () => {
    assert.deepEqual(validateClips(meta), []);
    // Phase 15: the five approved shots stay, plus exactly one more clip (the approved turnaround fadeaway)
    assert.deepEqual(json.animations.map(a => a.name).sort(), [...CLIP_NAMES, FADEAWAY_CLIP].sort());
    for (const a of json.animations) {
        const [frames, rel] = TABLE[a.name], c = meta.clips[a.name];
        const ins = a.samplers.map(s => json.accessors[s.input]);
        assert.equal(Math.min(...ins.map(i => i.min[0])), 0, a.name + ' starts at 0 s');
        assert.ok(Math.abs(Math.max(...ins.map(i => i.max[0])) - (frames - 1) / 30) < 1e-4, a.name + ' duration');
        assert.equal(c.frames, frames); assert.equal(c.releaseFrame, rel); assert.equal(c.fps, 30);
        assert.ok(Math.abs(c.releaseTime - (rel - 1) / 30) < 1e-6, a.name + ' release time');
        assert.equal(c.ballAnchor.length, rel, 'anchors from the hold to Release only (no preview flight)');
        assert.ok(a.channels.length > 100, a.name + ' animates the skeleton');
        for (const ch of a.channels) assert.ok(json.nodes[ch.target.node] && ['translation', 'rotation', 'scale'].includes(ch.target.path));
    }
    assert.ok(Math.abs(meta.clips.ThreePointer.releaseTime - 0.5333333) < 1e-6, 'ThreePointer lets go at 0.533 s');
    assert.equal(meta.ballRadius, BALL.radius, 'the approved preview ball is the game ball size (fingers sit on its surface)');
    assert.equal(releaseTimeOf(17, 30), 16 / 30);
});

test('Phase 14 shooter: the clips keep the approved motion (heights off the floor, hip travel, release height order)', () => {
    const c = meta.clips;
    assert.ok(c.FreeThrow.maxSoleHeight < 0.005, 'free throw: the toes stay on the floor');
    assert.ok(Math.abs(c.TwoPointer.maxSoleHeight - 0.07) < 0.02, 'two: about 7 cm');
    assert.ok(Math.abs(c.ThreePointer.maxSoleHeight - 0.20) < 0.02, 'three: about 20 cm');
    assert.ok(Math.abs(c.Logo.maxSoleHeight - 0.32) < 0.02, 'logo: about 32 cm');
    assert.ok(Math.abs(c.FullCourt.maxSoleHeight - 0.41) < 0.02, 'full court: about 41 cm');
    assert.ok(c.TwoPointer.maxSoleHeight < c.ThreePointer.maxSoleHeight && c.ThreePointer.maxSoleHeight < c.Logo.maxSoleHeight && c.Logo.maxSoleHeight < c.FullCourt.maxSoleHeight);
    const travel = n => c[n].hipEnd[2] - c[n].hipStart[2];
    assert.ok(travel('Logo') > 0.3 && travel('FullCourt') > travel('Logo'), 'logo and full court go forward (+z) and step');
    assert.ok(Math.abs(travel('FreeThrow')) < 0.05, 'free throw stays put');
    for (const n of CLIP_NAMES) {
        const a = c[n].ballAnchor, h = c[n].handR;
        assert.ok(a.at(-1)[1] > a[0][1] + 0.5, n + ': the ball goes up to the release');
        assert.ok(Math.hypot(a[0][0] - h[0][0], a[0][1] - h[0][1], a[0][2] - h[0][2]) < 0.3, n + ': the ball starts in the hands');
    }
});

test('Phase 14 shooter: the served GLB is small, skinned with fingers and twist bones, credited, with no render ball', () => {
    assert.ok(statSync(GLB).size < 2.5 * 1024 * 1024, 'under 2.5 MiB (' + statSync(GLB).size + ' B)');
    assert.equal(buf.readUInt32LE(0), 0x46546c67);
    assert.equal(json.skins.length, 1);
    const names = json.skins[0].joints.map(j => json.nodes[j].name);
    assert.equal(names.length, 191);
    for (const n of ['CC_Base_Hip_02', 'CC_Base_R_Hand_081', 'CC_Base_R_Index3_093', 'CC_Base_R_Thumb3_090', 'CC_Base_L_Pinky3_067',
                     'CC_Base_R_ForearmTwist02_079', 'CC_Base_L_ForearmTwist01_052', 'CC_Base_R_ToeBase_023']) assert.ok(names.includes(n), n);
    const meshNodes = json.nodes.filter(n => n.mesh != null);
    assert.ok(meshNodes.length >= 15, 'body, clothes, hair, eyes ... (' + meshNodes.length + ')');
    assert.ok(meshNodes.every(n => n.skin === 0), 'every mesh is skinned to the one skeleton');
    for (const m of json.meshes) for (const p of m.primitives) {
        for (const k of ['POSITION', 'NORMAL', 'TEXCOORD_0', 'JOINTS_0', 'WEIGHTS_0']) assert.ok(k in p.attributes, m.name + ' ' + k);
    }
    // no second ball: no node / mesh / material of the preview ball, no sphere-sized unskinned mesh, no camera, no light
    const all = JSON.stringify(json.nodes.map(n => n.name)) + JSON.stringify(json.meshes.map(m => m.name)) + JSON.stringify(json.materials.map(m => m.name));
    assert.ok(!/Basketball|Ball_|Ball Seam|Seams/i.test(all), 'preview ball removed');
    assert.ok(!json.cameras && !(json.extensions && json.extensions.KHR_lights_punctual), 'no camera, no light');
    assert.ok(json.materials.every(m => !/basketball/i.test(m.name)));
    const credit = json.asset.extras;
    assert.equal(credit.title, 'Man Player'); assert.equal(credit.author, 'RiverofCreative'); assert.equal(credit.license, 'CC BY 4.0');
    assert.match(credit.source, /sketchfab\.com\/3d-models\/man-player-4c7133dbb06e4136891d59231372d818/);
    assert.match(credit.changes, /re-posed/); assert.match(credit.changes, /five/);
    assert.ok(!/vmmaniac|Maniqui/i.test(JSON.stringify(json.asset)), 'no credit left from the old mannequin');
});

test('Phase 14 shot timing: load follows the pull continuously, the hand-off is bounded, the clip then runs to its end', () => {
    const c = meta.clips.ThreePointer;
    const le = loadEndOf(c);
    assert.ok(le > 0 && le < c.releaseTime, 'the gather is before Release');
    assert.equal(loadTimeFor(c, 0), 0); assert.equal(loadTimeFor(c, 1), le); assert.equal(loadTimeFor(c, 7), le);
    let x = 0;
    for (let i = 0; i < 30; i++) x = followLoad(x, le, 1 / 60);
    assert.ok(Math.abs(x - le) < 1e-3, 'follows the pull');
    let y = le;
    for (let i = 0; i < 30; i++) y = followLoad(y, 0, 1 / 60);
    assert.ok(y < 1e-3, 'pulling back / cancelling eases back to the hold');
    assert.ok(followLoad(0, le, 1 / 60) < le / 2, 'no jump in one frame');
    for (const n of CLIP_NAMES) {
        const k = meta.clips[n];
        for (const c0 of [0, loadEndOf(k) / 2, loadEndOf(k)]) {
            const up = catchUpFor(k, c0);
            assert.ok(up >= SHOT_TIMING.catchUpMin - 1e-9 && up <= SHOT_TIMING.catchUpMax + 1e-9, n + ' bounded hand-off');
            assert.ok(up < k.releaseTime, n + ': never waits for the whole wind-up');
            const a = shotTime(k, 0, c0), b = shotTime(k, up - 1e-6, c0), h = shotTime(k, up, c0), e = shotTime(k, 99, c0);
            assert.ok(Math.abs(a.time - c0) < 1e-9 && !a.handoff, 'starts where the pull left the body');
            assert.ok(b.time <= k.releaseTime && !b.handoff);
            assert.ok(h.handoff && Math.abs(h.time - k.releaseTime) < 1e-9, n + ': the hand-off is the clip Release');
            assert.ok(e.done && Math.abs(e.time - k.duration) < 1e-9, n + ': plays to the last frame');
            const mid = shotTime(k, up + 0.3, c0);
            assert.ok(Math.abs(mid.time - (k.releaseTime + 0.3)) < 1e-9, 'after the hand-off the clip runs at 1x');
        }
    }
    assert.equal(convergeWeight(0), 1); assert.equal(convergeWeight(SHOT_TIMING.converge), 0);
    assert.ok(convergeWeight(1e-4) > 0.999, 'no velocity jump at the hand-off');
});

test('Phase 14 shot timing: ball anchors interpolate between frames and hold at Release; reduced motion is static', () => {
    const c = meta.clips.FreeThrow;
    assert.deepEqual(anchorAt(c, 0).map(v => +v.toFixed(4)), c.ballAnchor[0]);
    const m = anchorAt(c, 0.5 / 30), a = c.ballAnchor[0], b = c.ballAnchor[1];
    for (let i = 0; i < 3; i++) assert.ok(Math.abs(m[i] - (a[i] + b[i]) / 2) < 1e-9);
    assert.deepEqual(anchorAt(c, 5).map(v => +v.toFixed(4)), c.ballAnchor.at(-1));
    for (let t = 0; t < 2; t += 0.05) {
        const r = reducedShotTime(c, t);
        assert.ok(r.time === c.releaseTime || r.time === 0, 'only the release pose or the hold pose');
        assert.equal(r.handoff, true); assert.equal(convergeWeight(r.sinceHandoff), 0, 'no fold animation');
    }
    assert.deepEqual(validateClips(null), ['not a v5 shooter']);
    assert.deepEqual(validateClips({ version: 4, clips: {} }), ['not a v5 shooter']);
});

// ---------------------------------------------------------------------------------------------------------------
// Phase 17: Fadeaway V9 (the supplied V8 Turnaround_TwoHand, second rotation retimed, head smoothed, shoes out of the floor)
const fa = meta.clips[FADEAWAY_CLIP];
const R9 = REPORT.rows, R8 = REPORT.v8rows;

test('Phase 17 fadeaway V9: 137 frames at 30 fps, Release F81 = 80/30 s, end 136/30 s, 81 ball anchors, metadata read from the clip', () => {
    assert.equal(meta.version, 9);
    assert.equal(fa.frames, 137); assert.equal(fa.fps, 30); assert.equal(fa.releaseFrame, 81);
    assert.ok(Math.abs(fa.releaseTime - 80 / 30) < 1e-5); assert.ok(Math.abs(fa.duration - 136 / 30) < 1e-5);
    assert.equal(fa.ballAnchor.length, 81, 'F1..F81, nothing of a preview flight after Release');
    assert.equal(fa.floorY, 0); assert.deepEqual(fa.releaseForward, [0, 0, 1]);
    assert.deepEqual(fa.categories, ['two', 'three']);
    assert.ok(fa.takeoffFrame >= 70 && fa.takeoffFrame <= 75, 'takeoff ~2.38 s (F' + fa.takeoffFrame + ')');
    assert.ok(fa.landingFrame >= 88 && fa.landingFrame <= 96, 'landing ~3.0-3.1 s (F' + fa.landingFrame + ')');
    assert.deepEqual(validateClips(meta), []);
    const ch = json.animations.find(a => a.name === FADEAWAY_CLIP).channels;
    assert.ok(ch.some(c => json.nodes[c.target.node].name === 'CC_Base_Hip_02' && c.target.path === 'translation'), 'hip translation kept');
    const inp = json.accessors[json.animations.find(a => a.name === FADEAWAY_CLIP).samplers[0].input];
    assert.equal(inp.count, 137); assert.ok(Math.abs(inp.max[0] - 136 / 30) < 1e-4);
});

test('Phase 17 fadeaway V9: the V8 motion kept, only the second rotation slowed (frames before F47 identical, after takeoff shifted by 10)', () => {
    const near = (a, b, e) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < e;
    for (let f = 1; f <= 46; f++) assert.ok(near(R9[f - 1].hips, R8[f - 1].hips, 1e-3) && near(R9[f - 1].handR, R8[f - 1].handR, 1e-3), 'F' + f + ' unchanged');
    for (let f = 73; f <= 137; f++) assert.ok(near(R9[f - 1].handR, R8[f - 11].handR, 2e-3) && near(R9[f - 1].hips, R8[f - 11].hips, 2e-3), 'F' + f + ' = V8 F' + (f - 10));
    assert.equal(REPORT.oldTime.length, 137);
    for (let i = 1; i < REPORT.oldTime.length; i++) assert.ok(REPORT.oldTime[i] >= REPORT.oldTime[i - 1] - 1e-9, 'V8 time never runs backwards');
    // clockwise all the way (the hips' yaw only ever goes one way), 120 + 240 = 360
    const y = R9.map(r => r.hipYaw), turn = y.at(-1) - y[0];
    assert.ok(Math.abs(Math.abs(turn) - 360) < 3, 'total turn ' + turn.toFixed(1));
    const sgn = Math.sign(turn);
    for (let i = 1; i < y.length; i++) assert.ok((y[i] - y[i - 1]) * sgn > -0.5, 'no reversed spin at F' + (i + 1));
    const y8 = R8.map(r => r.hipYaw); assert.ok(Math.sign(y8.at(-1) - y8[0]) === sgn, 'same direction as V8 (never mirrored)');
});

test('Phase 17 fadeaway V9: slower second rotation, no head spike, smooth acceleration up to the takeoff', () => {
    assert.ok(REPORT.v8.hipRateMax > 560 && REPORT.v8.headRateMax > 1100, 'V8 as measured');
    assert.ok(REPORT.v9.hipRateMax < 430, 'hips ' + REPORT.v9.hipRateMax.toFixed(0) + ' deg/s');
    assert.ok(REPORT.v9.headRateMax < 520, 'head ' + REPORT.v9.headRateMax.toFixed(0) + ' deg/s');
    // the hips speed up steadily from the hold to the takeoff (no jerk): frame-to-frame change bounded
    for (let f = 48; f < fa.takeoffFrame; f++) assert.ok(Math.abs(R9[f].hipRate - R9[f - 1].hipRate) < 40, 'hip acceleration at F' + (f + 1));
    for (let f = 2; f <= 137; f++) assert.ok(Math.abs(R9[f - 1].headRate - R9[f - 2].headRate) < 160, 'head jerk at F' + f);
});

test('Phase 17 fadeaway V9: no shoe below the floor at any frame (deformed mesh, limit 5 mm), left pivot kept, legs never crossed', () => {
    assert.ok(REPORT.v8.worstSole < -0.08, 'V8 had the right shoe 8 cm in the floor');
    for (const r of R9) assert.ok(Math.min(r.soleL, r.soleR) >= -0.005, 'F' + r.f + ' ' + (1000 * Math.min(r.soleL, r.soleR)).toFixed(1) + ' mm');
    const pivot = R9.filter(r => r.f >= 12 && r.f <= 70 && r.soleL < 0.004).map(r => r.ankleL);
    let d = 0; for (const a of pivot) for (const b of pivot) d = Math.max(d, Math.hypot(a[0] - b[0], a[2] - b[2]));
    assert.ok(pivot.length > 40 && d < 0.05, 'left pivot planted (' + pivot.length + ' frames, ankle within ' + (100 * d).toFixed(1) + ' cm)');
    for (const r of R9) {
        const lx = r.thighR[0] - r.thighL[0], lz = r.thighR[2] - r.thighL[2], n = Math.hypot(lx, lz);
        const s = ((r.ankleR[0] - r.ankleL[0]) * lx + (r.ankleR[2] - r.ankleL[2]) * lz) / n;
        assert.ok(s > 0.1, 'F' + r.f + ' feet stay on their own sides (' + s.toFixed(3) + ' m)');
    }
    const back = R9.at(-1).hips[2] - R9[0].hips[2];
    assert.ok(back < -0.8, 'lands ~1 m back from the start (' + back.toFixed(2) + ' m along -z)');
    assert.ok(fa.maxSoleHeight > 0.35 && fa.maxSoleHeight < 0.55, 'jump height kept');
});

test('Phase 17 fadeaway V9: the ball anchors are the V8 ones on the new timeline and stay in the hands up to Release', () => {
    for (const r of R9.slice(0, 81)) assert.ok(r.anchorToHand > 0.15 && r.anchorToHand < 0.26, 'F' + r.f + ' ball ' + r.anchorToHand.toFixed(3) + ' m from the right hand');
    const v8a = JSON.parse(readFileSync(join(ROOT, 'tools', 'basketball', 'fixtures', 'fadeaway_v9_report.json'), 'utf8')).oldTime;
    assert.ok(Math.abs(v8a[80] - 70 / 30) < 1e-6, 'V9 F81 is V8 F71 (the V8 Release)');
    assert.ok(Math.abs(fa.ballAnchor[80][1] - 2.568) < 0.01, 'release height in the hands 2.568 m');
});

test('Phase 17 fadeaway: style -> clip only for two / three; models without the clip fall back to the normal shot', () => {
    assert.deepEqual([...SHOT_STYLES], ['normal', 'fadeaway']); assert.deepEqual([...FADEAWAY_CATEGORIES], ['two', 'three']);
    for (const p of POSITIONS) {
        assert.equal(clipFor(p.category, 'normal', true), clipForCategory(p.category));
        assert.equal(clipFor(p.category, 'fadeaway', false), clipForCategory(p.category));
        assert.equal(clipFor(p.category, 'fadeaway', true), ['two', 'three'].includes(p.category) ? FADEAWAY_CLIP : clipForCategory(p.category));
    }
    const five = JSON.parse(JSON.stringify(meta)); delete five.clips[FADEAWAY_CLIP]; five.variants = {}; five.version = 5;
    assert.deepEqual(validateClips(five), [], 'a five-clip v5 model is still valid');
    const old = JSON.parse(JSON.stringify(meta)); old.version = 8; assert.deepEqual(validateClips(old), [], 'v8 metadata accepted');
    const bad = JSON.parse(JSON.stringify(meta)); bad.clips[FADEAWAY_CLIP].ballAnchor.pop(); assert.deepEqual(validateClips(bad), ['fadeaway anchors']);
    const bad2 = JSON.parse(JSON.stringify(meta)); bad2.clips[FADEAWAY_CLIP].releaseTime = 1; assert.deepEqual(validateClips(bad2), ['fadeaway release']);
    assert.deepEqual(validateClips({ version: 4, clips: {} }), ['not a v5 shooter']);
});

test('Phase 17 fadeaway timing: F1 held while pulling, the clip at 1x from the input, one hand-off at its own Release marker', () => {
    const s0 = fadeawayShotTime(fa, 0), sR = fadeawayShotTime(fa, fa.releaseTime - 1e-6), sH = fadeawayShotTime(fa, fa.releaseTime);
    assert.equal(s0.time, 0); assert.equal(sR.handoff, false); assert.equal(sH.handoff, true);
    assert.ok(Math.abs(fadeawayShotTime(fa, 1).time - 1) < 1e-9, '1x');
    let n = 0, prev = false;
    for (let t = 0; t <= fa.duration + 0.3; t += 1 / 240) { const st = fadeawayShotTime(fa, t); if (st.handoff && !prev) n++; prev = st.handoff; }
    assert.equal(n, 1, 'exactly one hand-off');
    assert.ok(fadeawayShotTime(fa, 9).done);
    assert.ok(SHOT_TIMING.fadeHoldFar > SHOT_TIMING.fadeHold, 'a longer glide back after landing ~1 m away');
});
