// The shot manifest (tools/basketball/shots.json): the generated block in immersive/shooterMotion.js and
// immersive/shooter3d.js is the manifest, and every clip / style table of the game is derived from it.
// (The Python side, builders and the served GLB: tools/basketball/test_shot_manifest.py.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SHOT_MANIFEST, SHOT_TABLES, shotTables, CATEGORY_CLIP, CLIP_NAMES, SHOT_STYLES, STYLE_CLIPS, FADEAWAY_CLIP,
         FADEAWAY_CATEGORIES, clipFor, clipForCategory, clipTiming, styleApplies } from '../../web/js/basketball/immersive/shooterMotion.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const M = JSON.parse(readFileSync(join(ROOT, 'tools', 'basketball', 'shots.json'), 'utf8'));

test('the generated SHOT_MANIFEST is shots.json (run shot_manifest.py --write after editing it)', () => {
    assert.deepEqual(SHOT_MANIFEST.map(s => ({ ...s, categories: [...s.categories] })),
        M.shots.map(s => ({ clip: s.clip, style: s.style, label: s.label || '', timing: s.timing || 'clip', categories: s.categories })));
    assert.ok(Object.isFrozen(SHOT_MANIFEST) && SHOT_MANIFEST.every(s => Object.isFrozen(s) && Object.isFrozen(s.categories)));
});

test('the game tables come from the manifest (same values as the Phase 17 hard-coded ones)', () => {
    assert.deepEqual({ ...CATEGORY_CLIP }, { free_throw: 'FreeThrow', two: 'TwoPointer', three: 'ThreePointer', logo: 'Logo', full_court: 'FullCourt' });
    assert.deepEqual([...CLIP_NAMES], ['FreeThrow', 'TwoPointer', 'ThreePointer', 'Logo', 'FullCourt']);
    assert.deepEqual([...SHOT_STYLES], ['normal', 'fadeaway']);
    assert.deepEqual({ ...STYLE_CLIPS }, { fadeaway: 'Turnaround_TwoHand' });
    assert.equal(FADEAWAY_CLIP, 'Turnaround_TwoHand');
    assert.deepEqual([...FADEAWAY_CATEGORIES], ['two', 'three']);
    assert.equal(clipTiming('Turnaround_TwoHand'), 'windup');
    assert.equal(clipTiming('TwoPointer'), 'clip');
    assert.equal(clipTiming('NoSuchClip'), 'clip');
    assert.equal(clipForCategory('nope'), 'TwoPointer');
});

test('shooter3d.js asks for the manifest\'s asset version and shows its credit', () => {
    const s3 = readFileSync(join(ROOT, 'web', 'js', 'basketball', 'immersive', 'shooter3d.js'), 'utf8');
    const v = M.asset.urlVersion;
    assert.match(s3, new RegExp(`new URL\\('\\.\\./\\.\\./\\.\\./assets/models/basketball/shooter\\.glb\\?v=${v}', import\\.meta\\.url\\)`));
    assert.match(s3, new RegExp(`SHOOTER_ASSET_VERSION = ${v};`));
    assert.ok(s3.includes(JSON.stringify(M.asset.creditChanges)));
    assert.ok(!/Turnaround_TwoHand|'FreeThrow'|"FreeThrow"/.test(s3), 'shooter3d.js names no clip of its own');
});

test('clipFor takes the clips a model really has (true/false, or a Set / array of names)', () => {
    assert.equal(clipFor('two', 'fadeaway', true), 'Turnaround_TwoHand');
    assert.equal(clipFor('two', 'fadeaway', new Set(['Turnaround_TwoHand'])), 'Turnaround_TwoHand');
    assert.equal(clipFor('three', 'fadeaway', ['Turnaround_TwoHand']), 'Turnaround_TwoHand');
    assert.equal(clipFor('two', 'fadeaway', new Set()), 'TwoPointer');
    assert.equal(clipFor('two', 'fadeaway', false), 'TwoPointer');
    assert.equal(clipFor('free_throw', 'fadeaway', true), 'FreeThrow', 'a style only where it applies');
    assert.equal(clipFor('two', 'leaner', true), 'TwoPointer', 'unknown style: the normal clip');
    assert.equal(styleApplies('normal', 'two'), false);
});

test('a new style is data: shotTables derives it with no code change', () => {
    const t = shotTables([...SHOT_MANIFEST, { clip: 'Leaner_OneHand', style: 'leaner', label: 'Leaner', timing: 'windup', categories: ['two'] }]);
    assert.deepEqual([...t.styles], ['normal', 'fadeaway', 'leaner']);
    assert.equal(t.styleClip.leaner, 'Leaner_OneHand');
    assert.deepEqual([...t.styleCategories.leaner], ['two']);
    assert.equal(t.styleLabel.leaner, 'Leaner');
    assert.equal(t.clipTiming.Leaner_OneHand, 'windup');
    assert.deepEqual({ ...t.categoryClip }, { ...SHOT_TABLES.categoryClip }, 'normal clips untouched');
});
