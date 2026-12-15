// Phase 04 decision 3 measurement: actual contiguous make windows in drag pixels (radial pull length along the
// solved angle), from the registered spot, with the gameplay release spin, at maxPull 56 / 100 / 150 px.
// Compares the current mapping (aim.js speedForPull) with the old piecewise-linear one. Usage: node tools/basketball/measurePull.mjs
import { createWorld } from '../../web/js/basketball/core/physics.js';
import { createCourtColliders } from '../../web/js/basketball/core/colliders.js';
import { POSITIONS } from '../../web/js/basketball/core/positions.js';
import { simulateShot, launchVelocity, releaseSpin } from '../../web/js/basketball/core/assist.js';
import * as AIM from '../../web/js/basketball/classic/aim.js';

const W = createWorld(undefined, createCourtColliders({ walls: true })), solve = AIM.createSolver(W.params, releaseSpin);
const linear = (u, s, r) => { const { lo, hi } = AIM.pullSpeedRange(s, r), p = AIM.PULL.perfect;
    return u <= p ? lo + (s - lo) * (u / p) : s + (hi - s) * ((u - p) / (1 - p)); };
const STEP = 0.05;   // px
function windowPx(pos, sol, maxPull, map) {
    const made = len => { const u = Math.min(len, maxPull) / maxPull;
        return simulateShot(pos.release, launchVelocity(pos.release, sol.angleDeg, map(u, sol.speed, pos.speedRange)), { world: W, spin: releaseSpin }).made; };
    const L0 = maxPull * AIM.PULL.perfect;
    if (!made(L0)) return 0;
    let a = 0, b = 0;
    while (L0 + a - STEP >= AIM.PULL.minPx && made(L0 + a - STEP)) a -= STEP;
    while (L0 + b + STEP <= maxPull && made(L0 + b + STEP)) b += STEP;
    return +(b - a).toFixed(2);
}
console.log('position            maxPull 56: old -> new   100: old -> new   150: old -> new   (px, ×)');
const rows = [];
for (const pos of POSITIONS) {
    const sol = solve(pos.release, pos), r = { id: pos.id };
    for (const mp of [56, 100, 150]) r[mp] = [windowPx(pos, sol, mp, linear), windowPx(pos, sol, mp, AIM.speedForPull)];
    rows.push(r);
    console.log(pos.id.padEnd(20), [56, 100, 150].map(mp => `${String(r[mp][0]).padStart(5)} -> ${String(r[mp][1]).padStart(5)} (${(r[mp][1] / r[mp][0]).toFixed(2)}×)`).join('   '));
}
if (process.argv.includes('--json')) console.log(JSON.stringify(rows));
