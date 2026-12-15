// Commentary links (tools/resource_importer): a release line's "next" narrows the result line of the same ball.
// Pure: node --test. Runs on the frozen Phase 12 manifest plus links added here, so it does not depend on today's files.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createSoundDirector, commentaryLines } from '../../web/js/basketball/audio/soundDirector.js';

const BASE = JSON.parse(readFileSync(new URL('./fixtures/audio-manifest.phase12.json', import.meta.url), 'utf8'));
/** the Phase 12 manifest with links: { releaseId: [resultIds] } */
function withLinks(links) {
    const m = JSON.parse(JSON.stringify(BASE));
    for (const l of m.commentary.lines) if (links[l.id]) l.next = links[l.id].slice();
    return m;
}
function make(manifest, lineSeq, o = {}) {
    const seq = lineSeq.slice();
    return createSoundDirector({ manifest, rng: () => 0.5, lineRng: () => (seq.length ? seq.shift() : 0.5),
                                 canPlay: () => true, available: o.available });
}
const E = (type, t, s, extra) => Object.assign({ type, t, ballId: 1, s }, extra || {});
const say = out => out.filter(c => c.op === 'play' && c.bus === 'commentary').map(c => c.id);
/** release (category), then a make or a miss; returns [release line, result line] */
function shot(d, category, made, ballId = 1, t0 = 10) {
    let out = d.release(ballId, { trace: [], category, audioT: t0 });
    for (let c = t0; c < t0 + 0.9; c += 0.01) out = out.concat(d.tick(c));
    const ev = made ? [E('net', 0.86, 5, { inside: true, ballId }), E('score', 0.9, 6, { ballId })]
                    : [E('rim', 0.8, 3, { kind: 'impact', ballId }), E('floor', 1.3, 5, { kind: 'impact', ballId }), E('miss', 1.3, 0, { reason: 'floor', ballId })];   // a rim-out, not an air ball
    out = out.concat(d.process(ev, t0 + (made ? 0.9 : 1.3)));
    for (let c = t0 + 0.9; c < t0 + 6; c += 0.01) out = out.concat(d.tick(c));
    return say(out);
}
const relIds = cat => BASE.commentary.lines.filter(l => l.trigger === 'release' && l.categories.includes(cat)).map(l => l.id);
const pickRel = (cat, id) => (relIds(cat).indexOf(id) + 0.5) / relIds(cat).length;

test('links: commentaryLines() keeps next; a line without next gets []', () => {
    const L = commentaryLines(withLinks({ when_throw_logo: ['logo'] }));
    assert.deepEqual(L.find(l => l.id === 'when_throw_logo').next, ['logo']);
    assert.deepEqual(L.find(l => l.id === 'any_point').next, []);
});

test('links: a linked release line always gets its linked result line (every rng value)', () => {
    const m = withLinks({ 'when throw_three_2': ['3_point'] });
    for (const r of [0.01, 0.3, 0.6, 0.99]) {
        const d = make(m, [pickRel('three', 'when throw_three_2'), r]);
        assert.deepEqual(shot(d, 'three', true), ['when throw_three_2', '3_point'], 'rng ' + r);
    }
});

test('links: several links -> the pick stays random among them only', () => {
    const m = withLinks({ when_throw_any: ['go_after_any_point_if_score', '2_point'] });
    const got = new Set();
    for (const r of [0.01, 0.3, 0.6, 0.99]) {
        const d = make(m, [pickRel('two', 'when_throw_any'), r]);
        got.add(shot(d, 'two', true)[1]);
    }
    assert.deepEqual([...got].sort(), ['2_point', 'go_after_any_point_if_score']);
});

test('links: a link that does not fit the shot (other category, other trigger) falls back to the normal pick, never silence', () => {
    // when_throw_any is said on a two; its only link is the logo make line, which never describes a two
    const m = withLinks({ when_throw_any: ['logo'] });
    const d = make(m, [pickRel('two', 'when_throw_any'), 0.5]);
    const [rel, res] = shot(d, 'two', true);
    assert.equal(rel, 'when_throw_any');
    assert.ok(['go_after_a_3_or_2', 'go_after_any_point_if_score', '2_point'].includes(res), res);
    assert.ok(d.log.some(l => l.what === 'commentary-link-unused'));
    // a miss after a release that only links make lines: the miss pool as usual
    const d2 = make(withLinks({ when_throw_any: ['2_point'] }), [pickRel('two', 'when_throw_any'), 0.5]);
    const r2 = shot(d2, 'two', false);
    assert.ok(BASE.pools.failed_shot.includes(r2[1]), r2[1]);
});

test('links: a miss can be linked too (release -> one failed_shot take)', () => {
    const m = withLinks({ when_full_court: ['failed_shot_CJ'] });
    for (const r of [0.01, 0.99]) {
        const d = make(m, [pickRel('full_court', 'when_full_court'), r]);
        assert.deepEqual(shot(d, 'full_court', false), ['when_full_court', 'failed_shot_CJ']);
    }
});

test('links: a disabled or not loaded linked line is skipped', () => {
    const m = withLinks({ when_throw_logo: ['logo', 'go_after_logo_or_fulcourt'] });
    m.files.find(f => f.id === 'logo').enabled = false;
    for (const r of [0.01, 0.99]) {
        const d = make(m, [pickRel('logo', 'when_throw_logo'), r]);
        assert.deepEqual(shot(d, 'logo', true), ['when_throw_logo', 'go_after_logo_or_fulcourt']);
    }
    const d = make(withLinks({ when_throw_logo: ['logo'] }), [pickRel('logo', 'when_throw_logo'), 0.5], { available: id => id !== 'logo' });
    const [, res] = shot(d, 'logo', true);
    assert.ok(res && res !== 'logo', res);
});

test('links: only the ball\'s own release line counts; a ball whose release line was muted is picked normally', () => {
    const m = withLinks({ any_point: ['2_point'] });
    // ball 1 says any_point; ball 2 (no release line: muted) must not inherit ball 1's link
    let talk = true;
    const seq = [pickRel('two', 'any_point'), 0.5, 0.01];
    const d = createSoundDirector({ manifest: m, rng: () => 0.5, lineRng: () => (seq.length ? seq.shift() : 0.5), canPlay: bus => bus !== 'commentary' || talk });
    assert.deepEqual(shot(d, 'two', true, 1, 10), ['any_point', '2_point']);
    talk = false;
    let out = d.release(2, { trace: [], category: 'two', audioT: 30 });
    talk = true;
    out = out.concat(d.process([E('net', 0.86, 5, { inside: true, ballId: 2 }), E('score', 0.9, 6, { ballId: 2 })], 30.9));
    for (let c = 30.9; c < 34; c += 0.01) out = out.concat(d.tick(c));
    assert.deepEqual(say(out), ['go_after_a_3_or_2']);   // rng 0.01: the first two-candidate, not the linked 2_point
    assert.ok(!d.log.some(l => l.ballId === 2 && l.what === 'commentary-linked'));
});

test('links: without any next the Phase 12 choice is unchanged (same lines for the same rng)', () => {
    for (const cat of ['two', 'three', 'logo']) for (const r of [0.1, 0.5, 0.9]) {
        const a = shot(make(BASE, [0.5, r]), cat, true), b = shot(make(withLinks({}), [0.5, r]), cat, true);
        assert.deepEqual(a, b);
    }
});
