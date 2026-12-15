// Phase 08 · court themes, display preferences, graphics quality levels (pure)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { THEMES, THEME_IDS, getTheme, contrast, QUALITY_IDS, QUALITY_LEVELS, autoQuality, defaultHoopPrefs, normalizeHoopPrefs, stageBackground } from '../../web/js/basketball/core/themes.js';

test('three original palettes: default (the current court), outdoor, night; unknown ids fall back to default', () => {
    assert.deepEqual(THEME_IDS, ['default', 'outdoor', 'night']);
    assert.equal(getTheme('nope').id, 'default');
    assert.equal(THEMES.default.floor, '#8A5A32');                  // the court as it was before Phase 08
    assert.equal(THEMES.default.bg, '#0A1B1E');
    assert.ok(stageBackground('night').includes(THEMES.night.bg));
});

test('readable contrast in every theme (WCAG ratio): lines on floor and key, board markings, rim and net against the sky', () => {
    for (const id of THEME_IDS) {
        const t = THEMES[id];
        const checks = [['line/floor', t.line, t.floor, 3], ['line/paint', t.line, t.paint, 3], ['boardMark/board', t.boardMark, t.board, 3],
                        ['board/bg', t.board, t.bg, 3], ['rim/board', t.rim3d, t.board, 2.5], ['net/bg', t.net, t.bg, 3], ['rim2d/bg', t.rim, t.bgTop, 1.8]];
        for (const [name, a, b, min] of checks) assert.ok(contrast(a, b) >= min, `${id} ${name} ${contrast(a, b).toFixed(2)} < ${min}`);
    }
});

test('preferences: versioned, safe defaults for missing / foreign / hand-edited data', () => {
    assert.deepEqual(defaultHoopPrefs(), { v: 1, theme: 'default', quality: 'auto', aim: false, meter: true, pranks: true });   // Phase 13: + aim; Phase 18: + meter, pranks
    for (const bad of [null, undefined, 3, 'x', [], {}, { v: 2, theme: 'night' }, { v: 1, theme: 'disco', quality: 'ultra' }])
        assert.deepEqual(normalizeHoopPrefs(bad), defaultHoopPrefs());
    assert.deepEqual(normalizeHoopPrefs({ v: 1, theme: 'night', quality: 'low', extra: 1 }), { v: 1, theme: 'night', quality: 'low', aim: false, meter: true, pranks: true });
    assert.deepEqual(normalizeHoopPrefs({ v: 1, theme: 'night', quality: 'low', aim: true }), { v: 1, theme: 'night', quality: 'low', aim: true, meter: true, pranks: true });
    // Phase 18: the two switches keep a stored false; anything not a boolean is the default (on)
    assert.deepEqual(normalizeHoopPrefs({ v: 1, meter: false, pranks: false }), { v: 1, theme: 'default', quality: 'auto', aim: false, meter: false, pranks: false });
    assert.equal(normalizeHoopPrefs({ v: 1, meter: 0, pranks: 'no' }).meter, true);
    assert.equal(normalizeHoopPrefs({ v: 1, meter: 0, pranks: 'no' }).pranks, true);
    assert.equal(normalizeHoopPrefs({ v: 1, aim: 'yes' }).aim, false);
});

test('quality levels change drawing only; Auto picks from the device', () => {
    assert.deepEqual(QUALITY_IDS, ['auto', 'low', 'high']);
    const L = QUALITY_LEVELS.low, H = QUALITY_LEVELS.high;
    assert.ok(L.maxPixelRatio < H.maxPixelRatio && !L.antialias && H.antialias);
    assert.ok(L.ballSegments[0] < H.ballSegments[0] && L.rimSegments[1] < H.rimSegments[1] && L.previewEvery > H.previewEvery);
    assert.equal(autoQuality({ cores: 2 }), 'low');
    assert.equal(autoQuality({ cores: 8, memoryGB: 2 }), 'low');
    assert.equal(autoQuality({ cores: 8, memoryGB: 8 }), 'high');
    assert.equal(autoQuality({ saveData: true, cores: 16 }), 'low');
    assert.equal(autoQuality({}), 'high');
});
