// Phase 02A · every core module is pure, renderer-free and loadable as a native browser ES module
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';

const CORE = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'web', 'js', 'basketball', 'core');
const FILES = readdirSync(CORE).filter(f => f.endsWith('.js')).sort();
const RULES = readdirSync(join(CORE, 'rules')).filter(f => f.endsWith('.js')).map(f => 'rules/' + f).sort();   // Phase 05
const code = f => readFileSync(join(CORE, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"])\/\/.*$/gm, '$1');

test('the Phase 02A + 02B core modules exist (no scoring/lifecycle/solver placeholders yet)', () => {
    assert.deepEqual(FILES, ['assist.js', 'colliders.js', 'courtSpec.js', 'difficulty.js', 'movingHoop.js', 'physics.js', 'positions.js', 'prankRules.js', 'scoring.js', 'shotLifecycle.js', 'themes.js', 'units.js']);
    assert.deepEqual(RULES, ['rules/challenge.js', 'rules/stats.js']);
});

test('physics and colliders depend only on units/courtSpec/colliders (never difficulty, positions or a renderer)', () => {
    const imports = f => [...code(f).matchAll(/\bimport\b[^'"]*['"]([^'"]+)['"]/g)].map(m => m[1]).sort();
    assert.deepEqual(imports('colliders.js'), ['./courtSpec.js', './units.js']);
    assert.deepEqual(imports('physics.js'), ['./colliders.js', './courtSpec.js', './units.js']);
    for (const f of ['colliders.js', 'physics.js']) assert.ok(!/difficult|preview|aimCorrection/i.test(code(f)), f + ' mentions difficulty');
});

test('02C import graph: only assist.js reads difficulty; scoring/lifecycle never; no reminder/submit path in core', () => {
    const imports = f => [...code(f).matchAll(/\bimport\b[^'"]*['"]([^'"]+)['"]/g)].map(m => m[1]).sort();
    assert.deepEqual(imports('scoring.js'), ['./colliders.js', './courtSpec.js', './units.js']);
    assert.deepEqual(imports('shotLifecycle.js'), ['./physics.js', './positions.js', './scoring.js', './units.js']);
    assert.deepEqual(imports('assist.js'), ['./courtSpec.js', './difficulty.js', './movingHoop.js', './physics.js', './positions.js', './scoring.js', './units.js']);
    assert.deepEqual(imports('movingHoop.js'), ['./courtSpec.js', './units.js']);
    assert.deepEqual(imports('rules/challenge.js'), []);
    assert.deepEqual(imports('rules/stats.js'), []);
    for (const f of FILES.filter(f => f !== 'assist.js' && f !== 'difficulty.js')) assert.ok(!imports(f).includes('./difficulty.js'), f);
    for (const f of [...FILES, ...RULES]) assert.ok(!/handleSend|talkToBot|origSend|reminder:submit|submitter|Submit/.test(code(f)), f + ' touches reminder submission');
});

const FORBIDDEN = [
    [/\bdocument\b/, 'document'], [/\bwindow\b/, 'window'], [/\bnavigator\b/, 'navigator'],
    [/\b(local|session)Storage\b/, 'web storage'], [/\bindexedDB\b/, 'indexedDB'],
    [/\bTHREE\b/, 'Three.js global'], [/three(\.module)?(\.min)?\.js/, 'Three.js file'], [/getContext\s*\(/, 'canvas'], [/requestAnimationFrame/, 'rAF'],
    [/Date\.now|new Date\b|performance\.now/, 'clock'], [/Math\.random/, 'randomness'],
    [/\bfetch\s*\(|XMLHttpRequest|WebSocket/, 'network'], [/\brequire\s*\(|\bprocess\b|['"]node:/, 'Node-only API']
];

for (const f of [...FILES, ...RULES]) {
    test(`${f}: no DOM, renderer, clock, randomness, network or Node-only dependency`, () => {
        const src = code(f);
        for (const [re, what] of FORBIDDEN) assert.ok(!re.test(src), `${f} uses ${what}`);
    });
    test(`${f}: imports are browser-native relative specifiers inside core/`, () => {
        const specs = [...code(f).matchAll(/\bimport\b[^'"]*['"]([^'"]+)['"]/g)].map(m => m[1]);
        for (const s of specs) assert.match(s, /^\.\/[A-Za-z]+\.js$/, `${f} imports ${s}`);
        assert.ok(!/\bimport\s*\(/.test(code(f)), 'no dynamic import in core');
    });
}

test('all modules import cleanly and expose their public API', async () => {
    const want = {
        'units.js': ['vec3', 'add', 'sub', 'scale', 'addScaled', 'dot', 'cross', 'length', 'normalize', 'clamp', 'lerp', 'piecewiseLinear'],
        'courtSpec.js': ['AXES', 'RIM', 'BACKBOARD', 'COURT', 'LINES', 'BALL', 'RELEASE_HEIGHTS', 'PHYSICS_DEFAULTS', 'validateCourtSpec'],
        'positions.js': ['POSITIONS', 'POSITION_IDS', 'getPosition', 'CATEGORIES', 'PREVIEW_ANCHORS', 'previewFractionForDistance', 'validatePositions'],
        'difficulty.js': ['DIFFICULTIES', 'DIFFICULTY_IDS', 'getDifficulty', 'previewFraction', 'aimCorrectionStrength', 'powerFeedback', 'powerTarget'],
        'colliders.js': ['createCourtColliders', 'signedDistance', 'dampingVolumeContains', 'validateCollider', 'NET_MODEL'],
        'physics.js': ['createBallState', 'createPhysicsParams', 'createWorld', 'step', 'createStepper', 'advance', 'snapshot'],
        'scoring.js': ['SCORING_GEOMETRY', 'RESULT_KINDS', 'createScorer', 'scorerBegin', 'scorerStep', 'scorerResolve', 'ballTouchesNet'],
        'shotLifecycle.js': ['createShotLifecycle', 'LIFECYCLE_DEFAULTS'],
        'movingHoop.js': ['MOVING_HOOP', 'createMovingHoop', 'hoopTrack', 'bindHoopWorld', 'restoreHoopWorld'],
        'themes.js': ['THEMES', 'THEME_IDS', 'DEFAULT_THEME', 'getTheme', 'QUALITY_IDS', 'QUALITY_NAMES', 'DEFAULT_QUALITY', 'QUALITY_LEVELS', 'AUTO_QUALITY', 'autoQuality',
                      'PREFS_VERSION', 'defaultHoopPrefs', 'normalizeHoopPrefs', 'stageBackground', 'contrast'],
        'prankRules.js': ['PRANK', 'createPrankDice', 'PRANK_TIMES', 'prankPhase'],
        'rules/challenge.js': ['CHALLENGE', 'createChallengeRound'],
        'rules/stats.js': ['STATS_VERSION', 'STREAK_MILESTONES', 'emptyStats', 'normalizeStats', 'statsHaveRecords', 'mergeStats', 'createStatsRecorder', 'createStoredStats'],
        'assist.js': ['solveMovingShot', 'rimPlaneTime', 'SOLVER_CONFIG', 'AIM_CORRECTION', 'aimDirection', 'launchVelocity', 'trajectoryError', 'solveSpeed', 'simulateShot', 'solvePosition', 'solveAllPositions', 'applyAimCorrection']
    };
    for (const f of [...FILES, ...RULES]) {
        const m = await import(new URL('file://' + join(CORE, f)).href);
        for (const name of want[f]) assert.ok(name in m, `${f} missing ${name}`);
    }
});
