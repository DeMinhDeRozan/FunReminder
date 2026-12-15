// Phase 11 · SoundDirector: SFX table rows, combined clips, thresholds, commentary decisions. Pure: node --test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readdirSync } from 'node:fs';
import { createSoundDirector, commentaryLines, sfxRow, contactGain, shotCategory, DIRECTOR, SFX, COMMENTARY_PRIORITY } from '../../web/js/basketball/audio/soundDirector.js';
import { AUDIO_MANIFEST } from '../../web/js/basketball/audio/manifestFallback.js';

/** LIVE = the manifest the game reads (tools/resource_importer edits it: lines added, removed, linked). The director's
 *  behaviour tests run on MANIFEST, a frozen copy of the Phase 12 manifest (fixtures/audio-manifest.phase12.json), so
 *  they test the rules, not today's set of voice files; the LIVE checks below test that what is on disk is consistent. */
const LIVE = JSON.parse(readFileSync(new URL('../../web/assets/audio/audio-manifest.json', import.meta.url), 'utf8'));
const MANIFEST = JSON.parse(readFileSync(new URL('./fixtures/audio-manifest.phase12.json', import.meta.url), 'utf8'));
const clipOf = id => MANIFEST.files.find(f => f.id === id);
/** the Phase 11 tests below check effects and the one-result-line rules: they use the manifest WITHOUT the Phase 12
 *  commentary table (commentaryLines() then gives the legacy table: one score line per category, air_ball, the
 *  failed_shot pool, no release lines). The Phase 12 pairing tests at the end use the real manifest. */
const LEGACY = (() => { const m = JSON.parse(JSON.stringify(MANIFEST)); delete m.commentary; return m; })();

/** a director with a fixed RNG (0.5 = no jitter, middle delay), all files available */
function make(o = {}) {
    const st = { on: true, ...o };
    const seq = o.rngSeq ? o.rngSeq.slice() : null;
    const lseq = o.lineSeq ? o.lineSeq.slice() : null;
    const d = createSoundDirector({ manifest: o.manifest || LEGACY, rng: () => (seq && seq.length ? seq.shift() : 0.5),
                                    lineRng: o.lineSeq ? () => (lseq.length ? lseq.shift() : 0.5) : undefined,
                                    canPlay: bus => st.on && (bus !== 'commentary' || st.talk !== false), available: o.available });
    return { d, st };
}
const E = (type, t, s, extra) => Object.assign({ type, t, ballId: 1, s }, extra || {});
const plays = out => out.filter(c => c.op === 'play');
const files = out => plays(out).map(c => c.id);
/** run one ball: release with trace, then each event as its own batch, then flush commentary */
function run(d, trace, events, o = {}) {
    let out = d.release(o.ballId || 1, { trace, category: o.category || 'two', audioT: 10 }), clock = 10;
    const until = now => { for (; clock < now; clock += 0.01) out = out.concat(d.tick(clock)); };   // the per-frame tick
    for (const e of events) {
        const now = 10 + (Array.isArray(e) ? e[0].t : e.t);
        until(now);
        out = out.concat(d.process(Array.isArray(e) ? e : [e], now));
    }
    until(20);
    return out;
}
const T = (...xs) => xs.map(([k, t, s]) => ({ k, t, s: s || 3 }));

test('manifest fallback table equals audio-manifest.json (same generator)', () => {
    assert.deepEqual(JSON.parse(JSON.stringify(AUDIO_MANIFEST)), LIVE);
});
test('LIVE manifest: every commentary line has one enabled-flagged file entry, a known trigger, categories, and links to existing result lines', () => {
    const lines = LIVE.commentary.lines, ids = new Set(lines.map(l => l.id));
    const com = LIVE.files.filter(f => f.bus === 'commentary');
    assert.deepEqual(com.map(f => f.id).sort(), [...ids].sort());
    for (const f of LIVE.files) assert.equal(typeof f.enabled, 'boolean');
    for (const l of lines) {
        assert.ok(['takeoff', 'release', 'score', 'air_ball', 'miss'].includes(l.trigger), l.id);
        assert.ok(l.categories.length > 0 && l.categories.every(c => ['free_throw', 'two', 'three', 'logo', 'full_court', 'dunk', 'layup'].includes(c)), l.id);
        assert.ok(l.delay === 'now' || l.delay === 'late', l.id);
        for (const t of l.next || []) { assert.equal(l.trigger, 'release', l.id + ' only release lines link'); assert.ok(ids.has(t), l.id + ' -> ' + t); assert.notEqual(lines.find(x => x.id === t).trigger, 'release', t); }
    }
    assert.deepEqual(LIVE.pools.failed_shot, lines.filter(l => l.trigger === 'miss').map(l => l.id));
    const sfx = LIVE.files.filter(f => f.bus === 'sfx').map(f => f.file).sort();
    // 20B-2: the Phase 12 effects plus DeMinh's dunk slam
    assert.deepEqual(sfx, [...MANIFEST.files.filter(f => f.bus === 'sfx').map(f => f.file), 'sfx/dunk_sound.mp3'].sort());
});
test('manifest: 7 sfx + 23 commentary, exact names, explicit pool of six, every combined clip anchored', () => {
    const sfx = MANIFEST.files.filter(f => f.bus === 'sfx').map(f => f.file).sort();
    assert.deepEqual(sfx, ['sfx/ball_hit_backboard.mp3', 'sfx/ball_swish.mp3', 'sfx/bounce.mp3', 'sfx/hit_board_and_net_then_bounce.mp3',
                           'sfx/hit_board_and_rim.mp3', 'sfx/hit_rim_and_net.mp3', 'sfx/hitting_rim.mp3']);
    assert.equal(MANIFEST.files.filter(f => f.bus === 'commentary').length, 23);
    assert.deepEqual(MANIFEST.pools.failed_shot, ['failed_shot', 'failed_shot_CJ', 'failed_shot_big_smoke', 'failed_shot__big_smoke_2', 'failed_shot_joke_1', 'failed_shot_joke_2']);
    for (const f of MANIFEST.files) assert.equal(typeof f.enabled, 'boolean');
    for (const id of ['hit_board_and_net_then_bounce', 'hit_board_and_rim', 'hit_rim_and_net'])
        for (const n of MANIFEST.combined[id]) assert.ok(Number.isFinite(clipOf(id).anchors[n]), id + ' ' + n);
});

test('row table: first match wins', () => {
    assert.equal(sfxRow(['N', 'S', 'F'], true), 1);
    assert.equal(sfxRow(['R', 'R', 'N', 'S'], true), 2);
    assert.equal(sfxRow(['B', 'N', 'S', 'F'], true), 3);
    assert.equal(sfxRow(['B', 'R', 'S'], true), 4);
    assert.equal(sfxRow(['B', 'R', 'F'], false), 4);
    assert.equal(sfxRow(['B', 'F'], false), 5);
    assert.equal(sfxRow(['R', 'R', 'F'], false), 6);
    assert.equal(sfxRow(['R', 'B', 'F'], false), 7);
    assert.equal(sfxRow(['F'], false), 8);
    assert.equal(sfxRow(['N', 'F'], false), 9);
    assert.equal(sfxRow(['R', 'B', 'N', 'S'], true), 7);
});
test('gain formula and sRef', () => {
    assert.equal(contactGain('rim', 0), 0.15);
    assert.equal(contactGain('rim', 2.5), 1);
    assert.equal(contactGain('rim', 99), 1);
    assert.ok(Math.abs(contactGain('board', 1.5) - (0.15 + 0.85 * 0.5)) < 1e-12);
    assert.ok(Math.abs(contactGain('floor', 2) - (0.15 + 0.85 * 0.5)) < 1e-12);
    assert.ok(Math.abs(contactGain('net', 3) - (0.15 + 0.85 * 0.5)) < 1e-12);
});

test('row 1 swish: ball_swish at N, bounce at F, one 2_point line 150-250 ms after the make', () => {
    const { d } = make();
    const out = run(d, T(['S', 0.9], ['F', 1.3, 5]), [E('net', 0.85, 6, { inside: true }), E('score', 0.9, 6), E('floor', 1.3, 5, { kind: 'impact' })]);
    assert.deepEqual(files(out), ['ball_swish', '2_point', 'bounce']);
    const sw = plays(out)[0];
    assert.equal(sw.gain, 1);
    const c = plays(out).find(x => x.id === '2_point');
    assert.ok(c.at >= 10.9 + 0.15 - 1e-9 && c.at <= 10.9 + 0.25 + 1e-9, String(c.at));
    assert.equal(c.rate, 1, 'commentary plays at its own rate');
    assert.equal(d.info(1).seq, 'N>S>F');
});
test('net and score in either order, or in the same batch: one N', () => {
    for (const order of [['net', 'score'], ['score', 'net']]) {
        const { d } = make();
        const evs = order.map((k, i) => E(k, 0.9 + i * 0.004, 6, { inside: true }));
        const out = run(d, T(['S', 0.9]), [evs]);
        assert.equal(files(out).filter(f => f === 'ball_swish').length, 1, order.join());
    }
    const { d } = make();
    const out = run(d, T(['S', 0.9]), [[E('score', 0.9, 6), E('net', 0.9, 6, { inside: true })]]);
    assert.equal(files(out).filter(f => f === 'ball_swish').length, 1);
    assert.equal(d.info(1).seq, 'S>N', 'sorted by t, ties keep batch order');
});
test('a frame batch is processed by t, not by callback order', () => {
    const { d } = make();
    const out = run(d, T(['B', 0.5], ['F', 0.9]), [[E('floor', 0.9, 5, { kind: 'impact' }), E('board', 0.5, 4, { kind: 'impact' })]]);
    assert.deepEqual(files(out).slice(0, 2), ['ball_hit_backboard', 'bounce']);
    assert.equal(d.info(1).seq, 'B>F');
});

test('row 2 rim-in: last R plays hit_rim_and_net when the anchors fit; earlier R single; no extra swish', () => {
    const c = clipOf('hit_rim_and_net'), gap = c.anchors.net - c.anchors.rim;
    const { d } = make();
    const r2 = 0.95, s = r2 + gap / 1.0;
    const out = run(d, T(['R', 0.8], ['R', r2], ['S', s], ['F', s + 0.4, 5]),
        [E('rim', 0.8, 2, { kind: 'impact' }), E('rim', r2, 2, { kind: 'impact' }), E('net', s - 0.05, 4, { inside: true }), E('score', s, 4), E('floor', s + 0.4, 5, { kind: 'impact' })]);
    assert.deepEqual(files(out), ['hitting_rim', 'hit_rim_and_net', '2_point', 'bounce']);
    const clip = plays(out)[1];
    assert.ok(Math.abs(clip.rate - 1) < 1e-9);
    assert.ok(Math.abs(clip.at - (10 + r2 - (c.anchors.rim - c.start))) < 1e-9, 'rim anchor lands on the real R');
    assert.deepEqual(d.info(1).blocked, ['N1']);
});
test('row 2 fallback (rate out of range): each R hitting_rim, N ball_swish ×0.7', () => {
    const { d } = make();
    const out = run(d, T(['R', 0.8], ['S', 0.84]), [E('rim', 0.8, 2.5, { kind: 'impact' }), E('net', 0.83, 6, { inside: true }), E('score', 0.84, 6)]);
    assert.deepEqual(files(out), ['hitting_rim', 'ball_swish', '2_point']);
    assert.ok(Math.abs(plays(out)[1].gain - 0.7) < 1e-9);
    assert.ok(d.log.some(l => l.what === 'clip-fallback' && /rate/.test(l.why)));
});

function bankTimes() {
    const c = clipOf('hit_board_and_net_then_bounce'), A = c.anchors;
    return { b: 0.6, s: 0.6 + (A.net - A.board), f: 0.6 + (A.floor - A.board), c };
}
test('row 3 bank-in: one combined clip at B covers N and the first F; a later F bounces', () => {
    const { b, s, f, c } = bankTimes();
    const { d } = make();
    const out = run(d, T(['B', b], ['S', s], ['F', f, 5], ['F', f + 0.6, 3]),
        [E('board', b, 4, { kind: 'impact' }), E('net', s - 0.1, 5, { inside: true }), E('score', s, 5), E('floor', f + 0.01, 5, { kind: 'impact' }), E('floor', f + 0.6, 3, { kind: 'impact' })]);
    assert.deepEqual(files(out), ['hit_board_and_net_then_bounce', '2_point', 'bounce']);
    assert.deepEqual(d.info(1).blocked, ['N1', 'F1']);
    assert.ok(Math.abs(plays(out)[0].at - (10 + b - (c.anchors.board - c.start))) < 1e-9);
});
test('row 3 fallback without anchors: B board, N swish, F bounce', () => {
    const m = JSON.parse(JSON.stringify(LEGACY));
    delete m.files.find(f => f.id === 'hit_board_and_net_then_bounce').anchors;
    const { b, s, f } = bankTimes();
    const { d } = make({ manifest: m });
    const out = run(d, T(['B', b], ['S', s], ['F', f, 5]), [E('board', b, 4, { kind: 'impact' }), E('net', s - 0.1, 5, { inside: true }), E('score', s, 5), E('floor', f, 5, { kind: 'impact' })]);
    assert.deepEqual(files(out), ['ball_hit_backboard', 'ball_swish', '2_point', 'bounce']);
    assert.ok(d.log.some(l => l.what === 'clip-fallback' && l.why === 'anchors missing'));
});
test('a combined clip whose reality diverges fades its unheard rest and falls back to single sounds', () => {
    const { b, s, f } = bankTimes();
    const { d } = make();
    // predicted bank-in, but the ball hits the rim after the board and rattles out
    const out = run(d, T(['B', b], ['S', s], ['F', f, 5]),
        [E('board', b, 4, { kind: 'impact' }), E('rim', b + 0.2, 2, { kind: 'impact' }), E('miss', b + 1.2, 0, { reason: 'floor' }), E('floor', b + 1.2, 5, { kind: 'impact' })]);
    const stop = out.find(c => c.op === 'stop');
    assert.ok(stop, 'the clip is stopped');
    assert.ok(Math.abs(stop.at - (10 + b + 0.2)) < 1e-9 && stop.fade > 0);
    assert.deepEqual(files(out).filter(x => x !== 'failed_shot' && !x.startsWith('failed_shot')), ['hit_board_and_net_then_bounce', 'hitting_rim', 'bounce']);
    assert.ok(d.info(1).deviations.length >= 1);
    assert.equal(files(out).filter(x => x === 'hit_board_and_net_then_bounce').length, 1, 'never replayed');
});
test('expected contact never comes: the clip is cut when time passes its anchor', () => {
    const { b, s, f } = bankTimes();
    const { d } = make();
    const out = run(d, T(['B', b], ['S', s], ['F', f, 5]), [E('board', b, 4, { kind: 'impact' }), E('miss', s + 0.3, 0, { reason: 'timeout' })]);
    assert.ok(out.some(c => c.op === 'stop'));
});

test('row 4 B→R made: hit_board_and_rim covers the first R after B; later R single; N swish; F bounce', () => {
    const c = clipOf('hit_board_and_rim'), gap = c.anchors.rim - c.anchors.board;
    const { d } = make();
    const b = 0.6, r = b + gap, r2 = r + 0.3, s = r2 + 0.2;
    const out = run(d, T(['B', b], ['R', r], ['R', r2], ['S', s], ['F', s + 0.4]),
        [E('board', b, 4, { kind: 'impact' }), E('rim', r, 2, { kind: 'impact' }), E('rim', r2, 2, { kind: 'impact' }), E('net', s - 0.02, 4, { inside: true }), E('score', s, 4), E('floor', s + 0.4, 5, { kind: 'impact' })]);
    assert.deepEqual(files(out), ['hit_board_and_rim', 'hitting_rim', 'ball_swish', '2_point', 'bounce']);
    assert.deepEqual(d.info(1).blocked, ['R1']);
});
test('row 4 B→R miss: clip, then a failed_shot line, no swish', () => {
    const c = clipOf('hit_board_and_rim'), gap = c.anchors.rim - c.anchors.board;
    const { d } = make();
    const out = run(d, T(['B', 0.6], ['R', 0.6 + gap], ['F', 1.5]), [E('board', 0.6, 4, { kind: 'impact' }), E('rim', 0.6 + gap, 2, { kind: 'impact' }), E('floor', 1.5, 5, { kind: 'impact' }), E('miss', 1.5, 0, { reason: 'floor' })]);
    const f = files(out);
    assert.deepEqual(f.slice(0, 2), ['hit_board_and_rim', 'bounce']);
    assert.equal(f.filter(x => x.startsWith('failed_shot')).length, 1);
    assert.ok(!f.includes('ball_swish'));
});
test('row 4 R more than 0.5 s after B: no clip, single sounds at the real B and R', () => {
    const { d } = make();
    const out = run(d, T(['B', 0.6], ['R', 1.11], ['F', 1.6]), [E('board', 0.6, 4, { kind: 'impact' }), E('rim', 1.11, 2, { kind: 'impact' }), E('floor', 1.6, 5, { kind: 'impact' })]);
    assert.deepEqual(files(out).slice(0, 3), ['ball_hit_backboard', 'hitting_rim', 'bounce']);
    assert.ok(d.log.some(l => l.what === 'clip-skip'));
});
test('0.5 s threshold is inclusive (gap exactly 0.5 s: clip considered, rate then decides)', () => {
    const { d } = make();
    run(d, T(['B', 0.6], ['R', 1.1], ['F', 1.6]), [E('board', 0.6, 4, { kind: 'impact' })]);
    assert.ok(!d.log.some(l => l.what === 'clip-skip'));
    assert.ok(d.log.some(l => l.what === 'clip-fallback' && /rate/.test(l.why)), 'rate 0.35 is outside 0.85-1.2');
});
test('row 5 board only miss: backboard each B, bounce each F, pool line', () => {
    const { d } = make();
    const out = run(d, T(['B', 0.6], ['F', 1.4]), [E('board', 0.6, 4, { kind: 'impact' }), E('floor', 1.4, 5, { kind: 'impact' }), E('miss', 1.4, 0, { reason: 'floor' })]);
    const f = files(out);
    assert.deepEqual(f.slice(0, 2), ['ball_hit_backboard', 'bounce']);
    assert.equal(f.filter(x => x.startsWith('failed_shot')).length, 1);
});
test('row 6 rim-only miss: hitting_rim at each R', () => {
    const { d } = make();
    const out = run(d, T(['R', 0.6], ['R', 0.75], ['F', 1.4]), [E('rim', 0.6, 3, { kind: 'impact' }), E('rim', 0.75, 1, { kind: 'impact' }), E('floor', 1.4, 5, { kind: 'impact' })]);
    assert.deepEqual(files(out).slice(0, 3), ['hitting_rim', 'hitting_rim', 'bounce']);
    assert.ok(plays(out)[1].gain < plays(out)[0].gain, 'gain follows impact speed');
});
test('row 7 R→B: rim then board singles', () => {
    const { d } = make();
    const out = run(d, T(['R', 0.6], ['B', 0.7], ['F', 1.4]), [E('rim', 0.6, 3, { kind: 'impact' }), E('board', 0.7, 2, { kind: 'impact' }), E('floor', 1.4, 5, { kind: 'impact' })]);
    assert.deepEqual(files(out).slice(0, 3), ['hitting_rim', 'ball_hit_backboard', 'bounce']);
});
test('row 7 R→B→R (opening contact R): singles only, the board+rim clip is row 4 only (a 3D free-throw rim-out)', () => {
    assert.equal(sfxRow(['R', 'B', 'R', 'F'], false), 7);
    assert.equal(sfxRow(['R', 'B', 'R', 'N', 'S', 'F'], true), 7);
    const { d } = make();
    const out = run(d, T(['R', 0.6], ['B', 0.66], ['R', 0.75], ['F', 1.4]),
        [E('rim', 0.6, 3, { kind: 'impact' }), E('board', 0.66, 2, { kind: 'impact' }), E('rim', 0.75, 2, { kind: 'impact' }), E('floor', 1.4, 5, { kind: 'impact' })]);
    assert.deepEqual(files(out).slice(0, 4), ['hitting_rim', 'ball_hit_backboard', 'hitting_rim', 'bounce']);
    assert.ok(!files(out).includes('hit_board_and_rim'));
});
test('row 8 air ball (also a short shot that lands before rim height): only bounce, air_ball line', () => {
    for (const tF of [1.2, 0.45]) {
        const { d } = make();
        const out = run(d, T(['F', tF]), [E('floor', tF, 6, { kind: 'impact' }), E('miss', tF, 0, { reason: 'floor' })]);
        assert.deepEqual(files(out), ['bounce', 'air_ball']);
    }
});
test('row 9 net graze without a make: ball_swish ×0.35 and a pool line (not air_ball)', () => {
    const { d } = make();
    const out = run(d, T(['F', 1.4]), [E('net', 0.9, 6, { inside: false }), E('floor', 1.4, 5, { kind: 'impact' }), E('miss', 1.4, 0, { reason: 'floor' })]);
    const p = plays(out);
    assert.equal(p[0].id, 'ball_swish');
    assert.ok(Math.abs(p[0].gain - 0.35) < 1e-9);
    assert.ok(p.some(x => x.id.startsWith('failed_shot')) && !p.some(x => x.id === 'air_ball'));
});
test('floor bounces before and after the result keep sounding; no extra commentary', () => {
    const { d } = make();
    const out = run(d, T(['F', 0.9]), [E('floor', 0.9, 6, { kind: 'impact' }), E('miss', 0.9, 0, { reason: 'floor' }), E('floor', 1.6, 3, { kind: 'impact' }), E('floor', 2.1, 1.5, { kind: 'impact' }), E('floor', 2.4, 0.2, { kind: 'impact' })]);
    const f = files(out);
    assert.equal(f.filter(x => x === 'bounce').length, 3, 'the 0.2 m/s tap is too slow to hear');
    assert.equal(f.filter(x => x === 'air_ball').length, 1);
});
test('miss and the first F in the same frame: one commentary', () => {
    const { d } = make();
    const out = run(d, T(['R', 0.6], ['F', 1.4]), [E('rim', 0.6, 3, { kind: 'impact' }), [E('miss', 1.4, 0, { reason: 'floor' }), E('floor', 1.4, 5, { kind: 'impact' })]]);
    assert.equal(files(out).filter(x => x.startsWith('failed_shot') || x === 'air_ball').length, 1);
});
test('60 ms: the same file never starts twice within 60 ms; 61 ms apart is fine', () => {
    const { d } = make();
    const out = run(d, [], [E('rim', 0.6, 3, { kind: 'impact' }), E('rim', 0.65, 3, { kind: 'impact' }), E('rim', 0.711, 3, { kind: 'impact' })]);
    assert.equal(files(out).filter(x => x === 'hitting_rim').length, 2);
    assert.ok(d.log.some(l => l.what === 'gap60'));
});
test('±4 % rate jitter on effects, none on commentary', () => {
    const { d } = make({ rngSeq: [1, 0, 0.5] });
    const out = run(d, [], [E('rim', 0.6, 3, { kind: 'impact' }), E('board', 0.9, 3, { kind: 'impact' })]);
    const [a, b] = plays(out);
    assert.ok(Math.abs(a.rate - 1.04) < 1e-9 && Math.abs(b.rate - 0.96) < 1e-9);
});
test('slow motion lowers the effect rate (min 0.6) and maps time by timeScale; commentary stays at rate 1', () => {
    const { d } = make();
    d.release(1, { trace: T(['S', 0.9]), category: 'three', audioT: 0, timeScale: 0.25 });
    const out = d.process([E('score', 0.9, 6)], 0).concat(d.tick(0.9 / 0.25 + 0.2));
    const sw = plays(out).find(x => x.id === 'ball_swish'), c = plays(out).find(x => x.id === '3_point');
    assert.ok(sw.rate >= 0.6 - 1e-9 && sw.rate < 1);
    assert.ok(Math.abs(sw.at - 0.9 / 0.25) < 0.05);
    assert.equal(c.rate, 1);
});

test('commentary category: spot category first; pickup throws by distance', () => {
    assert.equal(shotCategory({ category: 'logo', point: { x: 1, z: 0 } }), 'logo');
    assert.equal(shotCategory({ point: { x: 4.224, z: 0 } }), 'free_throw');
    assert.equal(shotCategory({ point: { x: 4.19, z: 0.2 } }), 'free_throw');
    assert.equal(shotCategory({ point: { x: 4.224, z: 1.0 } }), 'two', 'off the free-throw line');
    assert.equal(shotCategory({ point: { x: 6.9, z: 0 } }), 'three');
    assert.equal(shotCategory({ point: { x: 0.5, z: 6.8 } }), 'three', 'corner');
    assert.equal(shotCategory({ point: { x: 5.5, z: 0 } }), 'two');
    assert.equal(shotCategory({ point: { x: 12, z: 0 } }), 'logo');
    assert.equal(shotCategory({ point: { x: 19.99, z: 0 } }), 'logo');
    assert.equal(shotCategory({ point: { x: 20, z: 0 } }), 'full_court');
    assert.equal(shotCategory({ point: { x: 26.1, z: 0 } }), 'full_court');
});
test('make line by category: fullcourt > logo > three_throw > 3_point > 2_point; free throw is three_throw, never for a 3', () => {
    const want = { full_court: 'fullcourt', logo: 'logo', free_throw: 'three_throw', three: '3_point', two: '2_point' };
    for (const [cat, line] of Object.entries(want)) {
        const { d } = make();
        const out = run(d, T(['S', 0.9]), [E('score', 0.9, 6)], { category: cat });
        assert.deepEqual(files(out).filter(x => x !== 'ball_swish'), [line], cat);
    }
    const P = MANIFEST.commentary.priority;                  // fullcourt = logo > 3_point > three_throw = 2_point > air_ball > failed_shot*
    for (const Q of [P, COMMENTARY_PRIORITY])
        assert.ok(Q.full_court === Q.logo && Q.logo > Q.three && Q.three > Q.free_throw && Q.free_throw === Q.two && Q.two > Q.air_ball
            && Q.air_ball > Q.miss && Q.miss > Q.release);
});
test('one commentary decision per ball (score then miss / duplicate score)', () => {
    const { d } = make();
    const out = run(d, T(['S', 0.9]), [E('score', 0.9, 6), E('score', 0.95, 6), E('miss', 1.0, 0, { reason: 'floor' }), E('floor', 1.3, 5, { kind: 'impact' })]);
    assert.equal(files(out).filter(x => x === '2_point' || x.startsWith('failed_shot') || x === 'air_ball').length, 1);
});
test('miss pool: never the file that last played when another is available; only enabled members', () => {
    const { d } = make({ rngSeq: Array(400).fill(0) });
    let last = null;
    for (let i = 1; i <= 12; i++) {
        d.release(i, { trace: [], category: 'two', audioT: i * 10 });
        let out = d.process([{ type: 'miss', t: 1, ballId: i, s: 0, reason: 'floor' }, { type: 'rim', t: 0.5, ballId: i, s: 2, kind: 'impact' }], i * 10 + 1);
        for (let c = i * 10 + 1; c < i * 10 + 9; c += 0.02) out = out.concat(d.tick(c));
        const f = files(out).find(x => x.startsWith('failed_shot'));
        assert.ok(f && f !== last, i + ': ' + f + ' after ' + last);
        last = f;
    }
    const m = JSON.parse(JSON.stringify(MANIFEST));
    for (const f of m.files) if (f.id.startsWith('failed_shot') && f.id !== 'failed_shot_joke_2') f.enabled = false;
    const { d: d2 } = make({ manifest: m });
    for (let i = 1; i <= 3; i++) {
        d2.release(i, { trace: [], audioT: i * 10 });
        let out = d2.process([{ type: 'rim', t: 0.5, ballId: i, s: 2, kind: 'impact' }, { type: 'miss', t: 1, ballId: i, s: 0 }], i * 10 + 1);
        for (let c = i * 10 + 1; c < i * 10 + 9; c += 0.02) out = out.concat(d2.tick(c));
        assert.deepEqual(files(out).filter(x => x.startsWith('failed')), ['failed_shot_joke_2'], 'the only enabled member may repeat');
    }
});
test('commentary priority: a higher line fades the old one in 80 ms; equal or lower is dropped, never queued', () => {
    const { d } = make();
    d.release(1, { trace: [], category: 'two', audioT: 0 });
    let out = d.process([{ type: 'score', t: 0.5, ballId: 1, s: 5 }], 0.5).concat(d.tick(0.8));
    assert.deepEqual(files(out), ['ball_swish', '2_point']);
    d.release(2, { trace: [], category: 'two', audioT: 1 });
    out = d.process([{ type: 'score', t: 0.1, ballId: 2, s: 5 }], 1.1).concat(d.tick(1.5));
    assert.ok(!files(out).includes('2_point'), 'equal priority while speaking: dropped');
    assert.ok(d.log.some(l => l.what === 'commentary-dropped' && l.ballId === 2));
    out = d.tick(5);
    assert.deepEqual(files(out), [], 'not queued');
    d.release(3, { trace: [], category: 'full_court', audioT: 1.2 });
    out = d.process([{ type: 'score', t: 0.1, ballId: 3, s: 5 }], 1.3).concat(d.tick(1.6));
    const stop = out.find(c => c.op === 'stop'), p = plays(out).find(c => c.id === 'fullcourt');
    assert.ok(stop && Math.abs(stop.fade - 0.08) < 1e-12, 'old line faded in 80 ms');
    assert.ok(p && p.at >= 1.6 + 0.08 - 1e-9);
});
test('a pending line is re-checked at play time (mute during the 150-250 ms wait drops it for good)', () => {
    const { d, st } = make();
    d.release(1, { trace: [], category: 'three', audioT: 0 });
    let out = d.process([{ type: 'score', t: 0.5, ballId: 1, s: 5 }], 0.5);
    assert.ok(d.pending);
    st.on = false;
    out = d.tick(0.8);
    assert.deepEqual(files(out), []);
    st.on = true;
    assert.deepEqual(files(d.tick(1.5)), [], 'never retried');
});
test('soundOn() === false: neither bus plays anything; after unmute only new sounds', () => {
    const { d, st } = make();
    st.on = false;
    let out = run(d, T(['B', 0.6], ['S', 1.0]), [E('board', 0.6, 4, { kind: 'impact' }), E('score', 1.0, 4), E('floor', 1.4, 5, { kind: 'impact' })]);
    assert.deepEqual(plays(out), []);
    st.on = true;
    out = d.process([E('floor', 1.9, 4, { kind: 'impact' })], 12).concat(d.tick(20));
    assert.deepEqual(files(out), ['bounce']);
});
test('muteAll (tab hidden / alarm or TTS mid-clip): stops everything, drops pending, no catch-up', () => {
    const { b, s, f } = bankTimes();
    const { d } = make();
    d.release(1, { trace: T(['B', b], ['S', s], ['F', f]), category: 'two', audioT: 0 });
    d.process([E('board', b, 4, { kind: 'impact' })], b);
    const m = d.muteAll(b + 0.1, 'alarm');
    assert.deepEqual(m.map(c => c.op), ['stopAll']);
    let out = d.process([E('net', s - 0.1, 5, { inside: true }), E('score', s, 5)], s);
    out = out.concat(d.tick(s + 0.2), d.process([E('floor', f, 5, { kind: 'impact' })], f));
    // the clip's unheard rest is not replayed: covered contacts were unmarked, so they play as singles
    assert.ok(!files(out).includes('hit_board_and_net_then_bounce'));
    assert.deepEqual(files(out), ['ball_swish', '2_point', 'bounce']);
});
test('cancelled ball: its scheduled sounds are stopped, its pending line dropped, later events ignored', () => {
    const { d } = make();
    d.release(1, { trace: [], category: 'two', audioT: 0 });
    d.process([{ type: 'score', t: 0.5, ballId: 1, s: 5 }], 0.3);
    const out = d.cancelBall(1, 0.31);
    assert.ok(out.some(c => c.op === 'stop'));
    assert.equal(d.pending, null);
    assert.deepEqual(plays(d.process([{ type: 'floor', t: 0.9, ballId: 1, s: 5, kind: 'impact' }], 0.9)), []);
});
test('failed / disabled clip: falls back, never marks the singles as played', () => {
    const { b, s, f } = bankTimes();
    const { d } = make({ available: id => id !== 'hit_board_and_net_then_bounce' });
    const out = run(d, T(['B', b], ['S', s], ['F', f, 5]), [E('board', b, 4, { kind: 'impact' }), E('net', s - 0.1, 5, { inside: true }), E('score', s, 5), E('floor', f, 5, { kind: 'impact' })]);
    assert.deepEqual(files(out), ['ball_hit_backboard', 'ball_swish', '2_point', 'bounce']);
    assert.deepEqual(d.info(1).blocked, []);
});
test('prediction off: no combined clip; first-contact mismatch is detected', () => {
    const { d } = make();
    const out = run(d, T(['R', 0.6], ['S', 0.9]), [E('board', 0.6, 4, { kind: 'impact' }), E('floor', 1.4, 5, { kind: 'impact' })]);
    assert.deepEqual(files(out).slice(0, 2), ['ball_hit_backboard', 'bounce']);
    assert.equal(d.info(1).predOK, false);
});
test('FREE PLAY: the director has no ban input; lines still play (the caller gates only on sound)', () => {
    const { d } = make();
    const out = run(d, T(['S', 0.9]), [E('score', 0.9, 6)], { category: 'three' });
    assert.ok(files(out).includes('3_point'));
});
test('wall and pole are never board or floor (unknown types are ignored)', () => {
    const { d } = make();
    const out = run(d, [], [E('wall', 0.6, 4), E('pole', 0.7, 4)]);
    assert.deepEqual(plays(out), []);
    assert.equal(d.info(1).seq, '');
});
test('SFX names resolve to the eight exact files', () => {
    const want = ['ball_swish', 'bounce', 'hit_board_and_net_then_bounce', 'hit_board_and_rim', 'hit_rim_and_net', 'hitting_rim', 'ball_hit_backboard', 'dunk_sound'];
    assert.deepEqual(Object.values(SFX).sort(), want.slice().sort());
    for (const id of want) assert.ok((id === 'dunk_sound' ? LIVE : MANIFEST).files.find(f => f.id === id && f.file === 'sfx/' + id + '.mp3'));
    assert.ok(DIRECTOR.rateRange[0] === 0.85 && DIRECTOR.rateRange[1] === 1.2 && DIRECTOR.sameFileGap === 0.06);
});

test('commentary off alone keeps the effects', () => {
    const { d, st } = make();
    st.talk = false;
    const out = run(d, T(['S', 0.9], ['F', 1.3]), [E('score', 0.9, 6), E('floor', 1.3, 5, { kind: 'impact' })], { category: 'three' });
    assert.deepEqual(files(out), ['ball_swish', 'bounce']);
});


/* ---------------- Phase 12: one release line + one result line per ball, from the explicit table ---------------- */
const ALLC = ['free_throw', 'two', 'three', 'logo', 'full_court'];
const TABLE = {   // the required table: trigger, categories
    any_point: ['release', ALLC], when_throw_any: ['release', ALLC], when_throw_three_1: ['release', ['three']],
    'when throw_three_2': ['release', ['three']], when_throw_three_or_logo: ['release', ['three', 'logo']], when_throw_logo: ['release', ['logo']],
    when_full_court: ['release', ['full_court']],
    go_after_a_3_or_2: ['score', ['three', 'two']], go_after_a_3_or_logo_or_full_court: ['score', ['three', 'logo', 'full_court']],
    go_after_any_point_if_score: ['score', ALLC], go_after_logo_or_fulcourt: ['score', ['logo', 'full_court']],
    three_throw: ['score', ['free_throw']], '2_point': ['score', ['two']], '3_point': ['score', ['three']], logo: ['score', ['logo']], fullcourt: ['score', ['full_court']]
};
const lineOf = id => MANIFEST.commentary.lines.find(l => l.id === id);
const relOut = out => plays(out).filter(c => c.bus === 'commentary' && /commentary release/.test(c.why)).map(c => c.id);
const resOut = out => plays(out).filter(c => c.bus === 'commentary' && !/commentary release/.test(c.why)).map(c => c.id);
/** a director on the real manifest; rng returns the values given, then 0.5 */
const full = (lineSeq, o = {}) => make({ manifest: MANIFEST, lineSeq: lineSeq || [], ...o });
function score(d, category, rngSeq, o = {}) {
    return run(d, T(['S', 0.9], ['F', 1.3, 5]), [E('net', 0.86, 5, { inside: true }), E('score', 0.9, 6), E('floor', 1.3, 5, { kind: 'impact' })], { category, ...o });
}

test('P12 manifest: the files on disk, names byte for byte (spaces, fulcourt), every line has an explicit trigger and categories', () => {
    const disk = readdirSync(new URL('../../web/assets/audio/commentary/', import.meta.url)).filter(f => f.endsWith('.wav')).sort();
    assert.deepEqual(LIVE.files.filter(f => f.bus === 'commentary').map(f => f.file.slice('commentary/'.length)).sort(), disk);
    const fixed = MANIFEST.files.filter(f => f.bus === 'commentary').map(f => f.file);
    assert.ok(fixed.includes('commentary/when throw_three_2.wav') && fixed.includes('commentary/go_after_logo_or_fulcourt.wav'));
    for (const [id, [trigger, cats]] of Object.entries(TABLE)) {
        const l = lineOf(id);
        assert.ok(l, id); assert.equal(l.trigger, trigger, id); assert.deepEqual(l.categories.slice().sort(), cats.slice().sort(), id);
    }
    assert.deepEqual(MANIFEST.commentary.versions.when_throw_three, ['when_throw_three_1', 'when throw_three_2']);
    assert.deepEqual(MANIFEST.commentary.versions.failed_shot_joke, ['failed_shot_joke_1', 'failed_shot_joke_2']);
    assert.equal(lineOf('air_ball').trigger, 'air_ball');
    for (const id of MANIFEST.pools.failed_shot) assert.equal(lineOf(id).trigger, 'miss');
    assert.equal(lineOf('go_after_a_3_or_2').delay, 'now'); assert.equal(lineOf('2_point').delay, 'late');
    assert.deepEqual(commentaryLines(LEGACY).filter(l => l.trigger === 'release'), []);
});
test('P12 every release line can be chosen for every category it lists, and never for another', () => {
    for (const cat of ALLC) {
        const want = Object.entries(TABLE).filter(([, [tr, c]]) => tr === 'release' && c.includes(cat)).map(([id]) => id).sort();
        const got = new Set();
        for (let i = 0; i < want.length; i++) {
            const { d } = full([(i + 0.5) / want.length]);
            got.add(relOut(d.release(1, { trace: T(['F', 1.4]), category: cat, audioT: 10 }))[0]);
        }
        assert.deepEqual([...got].sort(), want, cat);
    }
});
test('P12 both takes of when…three_1/2 belong to three only; logo keeps when_throw_three_or_logo; two and free throw get the two shared lines', () => {
    const rel = (cat, r) => { const { d } = full([r]); return relOut(d.release(1, { trace: [], category: cat, audioT: 10 }))[0]; };
    const three = new Set([0.01, 0.2, 0.4, 0.6, 0.8, 0.99].map(r => rel('three', r)));
    assert.ok(three.has('when_throw_three_1') && three.has('when throw_three_2'));
    for (const cat of ['two', 'free_throw', 'logo', 'full_court']) for (const r of [0.01, 0.3, 0.6, 0.99]) assert.ok(!/throw_three_[12]$/.test(rel(cat, r)), cat);
    assert.ok(new Set([0.01, 0.3, 0.6, 0.99].map(r => rel('logo', r))).has('when_throw_three_or_logo'));
    for (const cat of ['two', 'free_throw']) assert.deepEqual([...new Set([0.01, 0.99].map(r => rel(cat, r)))].sort(), ['any_point', 'when_throw_any']);
});
test('P12 every score line can be chosen for every category it lists; go_after_a_3_or_2 after a made three AND a made two', () => {
    for (const cat of ALLC) {
        const want = Object.entries(TABLE).filter(([, [tr, c]]) => tr === 'score' && c.includes(cat)).map(([id]) => id).sort();
        const got = new Set();
        for (let i = 0; i < want.length; i++) {
            // rng order: release pick, then score pick (then the late delay)
            const { d } = full([0.5, (i + 0.5) / want.length]);
            got.add(resOut(score(d, cat))[0]);
        }
        assert.deepEqual([...got].sort(), want, cat);
    }
    for (const cat of ['three', 'two']) {
        const ok = [0.01, 0.25, 0.5, 0.75, 0.99].some(r => { const { d } = full([0.5, r]); return resOut(score(d, cat))[0] === 'go_after_a_3_or_2'; });
        assert.ok(ok, cat);
    }
    for (const cat of ['free_throw', 'logo', 'full_court'])
        for (const r of [0.01, 0.3, 0.6, 0.99]) { const { d } = full([0.5, r]); assert.notEqual(resOut(score(d, cat))[0], 'go_after_a_3_or_2', cat); }
});
test('P12 acceptance pair: three released -> when throw_three_2, made -> go_after_a_3_or_2 at the score (no 150 ms wait), one line each', () => {
    const relIds = MANIFEST.commentary.lines.filter(l => l.trigger === 'release' && l.categories.includes('three')).map(l => l.id);
    const scoreIds = MANIFEST.commentary.lines.filter(l => l.trigger === 'score' && l.categories.includes('three')).map(l => l.id);
    const r1 = (relIds.indexOf('when throw_three_2') + 0.5) / relIds.length, r2 = (scoreIds.indexOf('go_after_a_3_or_2') + 0.5) / scoreIds.length;
    const { d } = full([r1, r2]);
    const out = score(d, 'three');
    assert.deepEqual(relOut(out), ['when throw_three_2']); assert.deepEqual(resOut(out), ['go_after_a_3_or_2']);
    const go = plays(out).find(c => c.id === 'go_after_a_3_or_2');
    assert.ok(Math.abs(go.at - (10 + 0.9 + DIRECTOR.commentaryFade)) < 0.02, 'at the score (+80 ms fade of the release line): ' + go.at);
    assert.ok(out.some(c => c.op === 'stop'), 'the release line still speaking is cut');
    // the same throw only grazing the net, then the floor: a miss line, never a make line or air_ball
    const { d: d2 } = full([r1, 0.5]);
    const o2 = run(d2, T(['F', 1.3, 5]), [E('net', 0.86, 3, { inside: false }), E('floor', 1.3, 5, { kind: 'impact' }), E('miss', 1.3, 0, { reason: 'floor' })], { category: 'three' });
    const res = resOut(o2);
    assert.equal(res.length, 1); assert.ok(MANIFEST.pools.failed_shot.includes(res[0]), res[0]);
});
test('P12 an old score line keeps its 150-250 ms delay; never a new AND an old line for one make', () => {
    const scoreIds = MANIFEST.commentary.lines.filter(l => l.trigger === 'score' && l.categories.includes('two')).map(l => l.id);
    const { d } = full([0.5, (scoreIds.indexOf('2_point') + 0.5) / scoreIds.length]);
    const out = score(d, 'two');
    assert.deepEqual(resOut(out), ['2_point']);
    const at = plays(out).find(c => c.id === '2_point').at;
    assert.ok(at >= 10.9 + 0.15 - 1e-6 && at <= 10.9 + 0.25 + 1e-6, at);
});
test('P12 a cancelled throw or a pull without release: no line; a repeated release / result callback adds nothing', () => {
    const { d } = full();
    assert.deepEqual(d.process([], 10), []);                      // nothing released: nothing to say
    const a = d.release(5, { trace: [], category: 'two', audioT: 10 });
    assert.equal(relOut(a).length, 1);
    assert.deepEqual(d.release(5, { trace: [], category: 'three', audioT: 10.1 }), []);
    assert.equal(d.info(5).category, 'two');
    let out = d.process([E('score', 0.9, 6, { ballId: 5 }), E('score', 0.95, 6, { ballId: 5 }), E('miss', 1, 0, { ballId: 5, reason: 'floor' })], 10.9);
    for (let t = 10.9; t < 12; t += 0.01) out = out.concat(d.tick(t));
    assert.equal(resOut(out).length, 1);
    const { d: c } = full();
    let o2 = c.release(7, { trace: [], category: 'three', audioT: 20 });
    o2 = o2.concat(c.cancelBall(7, 20.2), c.process([E('score', 0.9, 6, { ballId: 7 })], 20.9));
    for (let t = 20.9; t < 22; t += 0.01) o2 = o2.concat(c.tick(t));
    assert.deepEqual(resOut(o2), []);
});
test('P12 the category is captured at release: a spot change mid-flight cannot change the result line', () => {
    const scoreIds = MANIFEST.commentary.lines.filter(l => l.trigger === 'score' && l.categories.includes('logo')).map(l => l.id);
    const { d } = full([0.5, (scoreIds.indexOf('logo') + 0.5) / scoreIds.length]);
    const out = d.release(3, { trace: [], category: 'logo', audioT: 10 });
    d.release(3, { trace: [], category: 'two', audioT: 10.2 });     // a late duplicate with another spot changes nothing
    let o = out.concat(d.process([E('score', 2.0, 9, { ballId: 3 })], 12));
    for (let t = 12; t < 13; t += 0.01) o = o.concat(d.tick(t));
    assert.deepEqual(resOut(o), ['logo']);
});
test('P12 a release line never starts after the result, nor late (not loaded at release: silent, not replayed)', () => {
    let loaded = false;
    const { d } = make({ manifest: MANIFEST, lineSeq: [], available: id => loaded || !/^(any_point|when)/.test(id) });
    const a = d.release(1, { trace: [], category: 'two', audioT: 10 });
    assert.deepEqual(relOut(a), []);
    loaded = true;
    let out = [];
    for (let t = 10; t < 10.8; t += 0.01) out = out.concat(d.tick(t));
    assert.deepEqual(relOut(out), []);
    assert.ok(d.log.some(l => l.what === 'commentary-unavailable'));
});
test('P12 a new release does not cut a result line; equal results drop, higher cut (shared file takes its shot priority)', () => {
    const { d } = full();
    let out = score(d, 'full_court');                              // ball 1: a full-court make speaks
    const t0 = 10 + 1.4;
    out = d.release(2, { trace: [], category: 'two', audioT: t0 });
    assert.deepEqual(relOut(out), [], 'release below a speaking result line');
    assert.ok(d.log.some(l => l.ballId === 2 && l.what === 'commentary-dropped'));
});
test('P12 FREE PLAY and both courts: the director has no ban or court input; lines play for every ball id', () => {
    for (const id of [1, 1000001]) {
        const { d } = full();
        assert.equal(relOut(d.release(id, { trace: [], category: 'free_throw', audioT: 10 })).length, 1);
    }
});
test('P12 avoid repeating the file just played for the same trigger; a dropped file does not count as played', () => {
    const { d } = full([0, 0, 0, 0, 0, 0, 0, 0]);                  // rng 0: always the first candidate
    const ids = [];
    for (let i = 1; i <= 3; i++) { ids.push(relOut(d.release(i, { trace: [], category: 'two', audioT: 10 + i * 10 }))[0]); }
    assert.deepEqual(ids, ['any_point', 'when_throw_any', 'any_point']);
    const { d: m } = make({ manifest: MANIFEST, lineSeq: [0, 0, 0] });
    const { d: m2, st } = make({ manifest: MANIFEST, lineSeq: [0, 0, 0, 0] });
    st.on = false; m2.release(1, { trace: [], category: 'two', audioT: 10 });   // muted: dropped, not "played"
    st.on = true;
    assert.deepEqual(relOut(m2.release(2, { trace: [], category: 'two', audioT: 20 })), ['any_point']);
    void m;
});
test('P12 miss lines: air ball -> air_ball; any other miss -> failed_shot pool (all six reachable), never a make line', () => {
    const got = new Set();
    for (let i = 0; i < 6; i++) {
        const { d } = full([0.5, (i + 0.5) / 6]);
        const out = run(d, T(['R', 0.8], ['F', 1.3, 5]), [E('rim', 0.8, 3, { kind: 'impact' }), E('floor', 1.3, 5, { kind: 'impact' }), E('miss', 1.3, 0, { reason: 'floor' })], { category: 'three' });
        got.add(resOut(out)[0]);
    }
    assert.deepEqual([...got].sort(), MANIFEST.pools.failed_shot.slice().sort());
    const { d } = full();
    const out = run(d, T(['F', 1.0, 6]), [E('floor', 1.0, 6, { kind: 'impact' }), E('miss', 1.0, 0, { reason: 'floor' })], { category: 'two' });
    assert.deepEqual(resOut(out), ['air_ball']);
});
test('P12 review: a manifest arriving mid-flight swaps the tables only; the first ball keeps its release line and gets one score line', () => {
    // played from the built-in table, then the repo JSON arrives after the release (GPT_FEEDBACK Phase 12 review)
    const { d } = make({ manifest: { files: [], pools: {} }, lineSeq: [0, 0, 0] });   // worst case: the first table has nothing
    const { d: f } = make({ manifest: MANIFEST, lineSeq: [0, 0, 0] });
    for (const dir of [d, f]) {
        const rel = dir.release(1, { trace: T(['S', 0.9], ['F', 1.3, 5]), category: 'free_throw', audioT: 10 });
        dir.setManifest(MANIFEST);
        let out = rel;
        for (let c = 10; c < 10.85; c += 0.01) out = out.concat(dir.tick(c));
        out = out.concat(dir.process([E('net', 0.85, 6, { inside: true })], 10.85), dir.process([E('score', 0.9, 6)], 10.9));
        for (let c = 10.9; c < 11.3; c += 0.01) out = out.concat(dir.tick(c));
        out = out.concat(dir.process([E('floor', 1.3, 5, { kind: 'impact' })], 11.3));
        for (let c = 11.3; c < 13; c += 0.01) out = out.concat(dir.tick(c));
        const i = dir.info(1);
        assert.equal(i.category, 'free_throw');
        assert.ok(resOut(out).length === 1 && ['three_throw', 'go_after_any_point_if_score'].includes(resOut(out)[0]), JSON.stringify(resOut(out)));
        assert.ok(relOut(out).length <= 1);
        assert.ok(files(out).includes(SFX.swish) && files(out).includes(SFX.bounce), JSON.stringify(files(out)));
    }
    // the swap keeps the no-repeat memory and later balls use the new table
    const { d: g } = make({ manifest: MANIFEST, lineSeq: [0, 0, 0, 0] });
    const a = relOut(g.release(1, { trace: [], category: 'two', audioT: 10 }));
    g.setManifest(MANIFEST);
    const b = relOut(g.release(2, { trace: [], category: 'two', audioT: 20 }));
    assert.notDeepEqual(a, b);
});

test('drive commentary follows takeoff and the actual result, once each, including a cancelled plant', () => {
    const rows = ['dunk', 'layup'].flatMap(category => ['takeoff', 'score', 'miss'].map(trigger => ({
        id: category + '_' + trigger, categories: [category], trigger, delay: 'now'
    })));
    const manifest = { ...MANIFEST, files: [...MANIFEST.files, ...rows.map(({ id }) => ({
        id, bus: 'commentary', file: 'commentary/' + id + '.wav', duration: 1, enabled: true
    }))], commentary: { ...MANIFEST.commentary, lines: [...MANIFEST.commentary.lines, ...rows] } };
    for (const category of ['dunk', 'layup']) {
        for (const result of ['score', 'miss']) {
            const { d } = make({ manifest });
            assert.deepEqual(files(d.takeoff(7, category, 10)), [category + '_takeoff']);
            assert.deepEqual(d.takeoff(7, category, 10), []);
            assert.deepEqual(d.release(1, { category, audioT: 10.3 }), []);
            if (result === 'miss') assert.ok(!files(d.process([E('floor', 0.1, 3)], 10.4)).includes(category + '_miss'));
            const event = E(result, 0.2, 4);
            assert.deepEqual(files(d.process([event], 10.5)).filter(id => id.startsWith(category)), [category + '_' + result]);
            assert.deepEqual(files(d.process([event], 10.5)), []);
        }
        const { d, st } = make({ manifest });
        const [plant] = plays(d.takeoff(8, category, 12));
        assert.deepEqual(d.cancelTakeoff(9, 12.1), []);
        assert.ok(d.cancelTakeoff(8, 12.1).some(c => c.op === 'stop' && c.key === plant.key));
        st.talk = false;
        assert.deepEqual(d.takeoff(9, category, 13), []);
    }
});

test('missing drive files keep the two-point release and result pool', () => {
    for (const category of ['dunk', 'layup']) {
        const { d } = make({ manifest: MANIFEST, lineSeq: [0, 0] });
        assert.deepEqual(d.takeoff(9, category, 9.6), []);
        const ordinary = make({ manifest: MANIFEST, lineSeq: [0, 0] }).d;
        const events = [E('score', 0.6, 3)];
        assert.deepEqual(files(run(d, [], events, { category })), files(run(ordinary, [], events)));
    }
});
