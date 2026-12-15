// Phase 09 · the service worker precaches exactly the Classic/shared basketball module graph (and nothing 3D)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname, posix } from 'node:path';

const WEB = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'web');
const SW = readFileSync(join(WEB, 'sw.js'), 'utf8');
const strip = s => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"])\/\/.*$/gm, '$1');
const list = name => {
    const m = strip(SW).match(new RegExp('const ' + name + ' = \\[([\\s\\S]*?)\\];'));
    assert.ok(m, name + ' list not found in sw.js');
    return [...m[1].matchAll(/'([^']+)'/g)].map(x => x[1]);
};
/** static import/export-from graph of one module, as web-relative paths */
function graph(entry) {
    const seen = new Set(), stack = [entry];
    while (stack.length) {
        const f = stack.pop();
        if (seen.has(f)) continue;
        seen.add(f);
        for (const m of strip(readFileSync(join(WEB, f), 'utf8')).matchAll(/^\s*(?:import|export)\b[^'"();]*?\bfrom\s*['"]([^'"]+)['"]|^\s*import\s*['"]([^'"]+)['"]/gm))
            stack.push(posix.normalize(posix.join(posix.dirname(f), m[1] || m[2])));
    }
    return [...seen].sort();
}

test('sw.js version was bumped for the basketball release', () => {
    assert.match(SW, /const VERSION = 'fr-v2\.14\.0';/);                // Phase 19: free movement + timing shots (hoopMode, positions changed)
});

test('BASKETBALL is exactly the static import graph of classic/hoopMode.js', () => {
    const g = graph('js/basketball/classic/hoopMode.js');
    assert.deepEqual([...list('BASKETBALL')].sort(), g);
    assert.equal(g.length, 26);                       // Phase 10: + classic/powerMeter.js; Phase 11: + 5 audio modules; Phase 13: + classic/aimBar.js; Phase 18: + core/prankRules.js
    assert.ok(g.includes('js/basketball/adapters/reminderSubmit.js'));
});

test('no Immersive module or vendored Three.js is precached, and Classic never imports them statically', () => {
    const all = [...list('PRECACHE'), ...list('BASKETBALL')];
    assert.deepEqual(all.filter(u => /immersive|vendor|three/i.test(u)), []);
    assert.deepEqual(graph('js/basketball/classic/hoopMode.js').filter(u => /immersive|vendor/.test(u)), []);
    assert.match(SW, /\.\.\.BASKETBALL/);
});

test('Phase 12: the court model is never precached nor kept by the worker (browser HTTP cache only)', () => {
    const all = [...list('PRECACHE'), ...list('BASKETBALL')];
    assert.deepEqual(all.filter(u => /\.glb$|assets\/models/i.test(u)), []);
    const pat = strip(SW).match(/if \(\/\\\.\(([^)]*)\)\$\/i\.test\(url\.pathname\)\)/);
    assert.ok(pat, 'static-file pattern found');
    assert.ok(!pat[1].split('|').includes('glb') && !pat[1].split('|').includes('gltf'), 'glb is not cached at runtime: ' + pat[1]);
    assert.ok(existsSync(join(WEB, 'assets/models/basketball/court.glb')), 'served model present');
    assert.ok(existsSync(join(WEB, 'assets/models/basketball/shooter.glb')), 'Phase 13: served shooter present (same rule: never precached)');
});

test('every precache URL exists as a non-empty file with a served type the worker can cache', () => {
    const TYPES = { js: 'text/javascript', css: 'text/css', html: 'text/html', png: 'image/png', webp: 'image/webp', webmanifest: 'application/manifest+json' };
    for (const u of [...list('PRECACHE').filter(u => u !== './' && !u.startsWith('...')), ...list('BASKETBALL')]) {
        const f = join(WEB, u);
        assert.ok(existsSync(f) && statSync(f).size > 0, 'missing precache file ' + u);
        assert.ok(TYPES[u.split('.').pop()], 'unexpected type for ' + u);
    }
    assert.ok(list('PRECACHE').includes('./') && list('PRECACHE').includes('index.html'), 'page shell for offline Classic');
});

test('static lookups only read this version\'s caches (no cross-version caches.match)', () => {
    assert.doesNotMatch(strip(SW), /caches\.match\(/);
    assert.match(SW, /for \(const name of \[SHELL, RUNTIME\]\)/);
    // API, push and the other exclusions are untouched
    assert.match(SW, /if \(url\.origin !== self\.location\.origin\) return;/);
    assert.match(SW, /if \(req\.method !== 'GET'\) return;/);
    assert.match(SW, /self\.addEventListener\('push'/);
    assert.match(SW, /self\.addEventListener\('notificationclick'/);
});

test('Phase 11: no audio file or manifest is precached; mp3/wav/json are runtime-cached only when fetched and OK', () => {
    const all = [...list('PRECACHE'), ...list('BASKETBALL')];
    assert.deepEqual(all.filter(u => /assets\/audio|\.mp3$|\.wav$|audio-manifest/.test(u)), []);
    const code = strip(SW);
    assert.match(code, /mp3\|wav\|webmanifest\|json/);
    assert.match(code, /res\.ok && res\.type === 'basic'/, 'error responses are never cached');
    assert.match(code, /req\.headers\.has\('range'\)\) return;/, 'range requests (an <audio> element streaming) bypass the cache');
});
