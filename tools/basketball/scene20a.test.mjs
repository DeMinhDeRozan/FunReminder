// Phase 20A (Neon) · graphics quality tier invariants and scene3d / courtModel contract checks (pure Node).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';
import { QUALITY_IDS, QUALITY_LEVELS } from '../../web/js/basketball/core/themes.js';

const IMM = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'web', 'js', 'basketball', 'immersive');

test('Phase 20A quality levels keep Low genuinely light and High remastered', () => {
    assert.deepEqual(QUALITY_IDS, ['auto', 'low', 'high']);
    const L = QUALITY_LEVELS.low, H = QUALITY_LEVELS.high;
    assert.equal(L.ibl, false);
    assert.equal(H.ibl, true);
    assert.equal(L.envIntensity, 0);
    assert.ok(H.envIntensity > 0);
    assert.equal(L.floodBeams, false);
    assert.equal(H.floodBeams, true);
    assert.equal(L.ambientMotes, 0);
    assert.ok(H.ambientMotes > 0);
    assert.equal(L.skyStars, 0);
    assert.ok(H.skyStars > 0);
    assert.equal(L.ballNormal, false);
    assert.equal(H.ballNormal, true);
    assert.equal(L.rimHooks, false);
    assert.equal(H.rimHooks, true);
    assert.ok(L.rainDrops > 0 && L.rainDrops < H.rainDrops);
    assert.ok(L.anisotropy < H.anisotropy);
    assert.ok(L.ballTexture[0] <= 512 && H.ballTexture[0] <= 2048);
    assert.ok(L.floorTexture <= 512 && H.floorTexture <= 2048);
    assert.ok(L.boardTexture <= 512 && H.boardTexture <= 2048);
});

test('Phase 20A scene3d and courtModel preserve hard constraints (contract exports, clear #040507, opaque board, no Galvanized_steel glow)', () => {
    const sc = readFileSync(join(IMM, 'scene3d.js'), 'utf8');
    assert.match(sc, /export function buildScene\s*\(/);
    assert.match(sc, /export function addModel\s*\(/);
    assert.match(sc, /export function addPlayer\s*\(/);
    assert.match(sc, /clearHex:\s*0x040507/);
    assert.match(sc, /dispose\s*\(\)/);
    assert.match(sc, /syncBallShadow\s*\(/);
    assert.match(sc, /setEnv\s*\(/);
    // Reduced motion gates weather / motes
    assert.match(sc, /if\s*\(reduced\)\s*return false/);

    const cm = readFileSync(join(IMM, 'courtModel.js'), 'utf8');
    assert.match(cm, /export function applyCourtEnv\s*\(/);
    assert.match(cm, /Galvanized_steel/);
    assert.match(cm, /emissiveIntensity\s*=\s*0/);
});
