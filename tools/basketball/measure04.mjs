// Phase 04 measurement harness (not a test: the runner only picks *.test.mjs).
// Usage: node tools/basketball/measure04.mjs [--json] [--overrides '{"contact":{"rim":{"restitution":0.5}}}'] [--net 6] [--spin 0]
// Prints the physical behaviour of the shared core: drop bounce, rolling, net, rim/board contacts, per-position
// shot tolerance at assist 0, and a seeded fuzz. Everything runs on the production step() at 1/240 s.
import { createWorld, createBallState, step } from '../../web/js/basketball/core/physics.js';
import { createCourtColliders, signedDistance } from '../../web/js/basketball/core/colliders.js';
import { POSITIONS } from '../../web/js/basketball/core/positions.js';
import { RIM, BALL, BACKBOARD, COURT } from '../../web/js/basketball/core/courtSpec.js';
import { solveSpeed, launchVelocity, aimDirection, SOLVER_CONFIG } from '../../web/js/basketball/core/assist.js';
import { createScorer, scorerBegin, scorerStep } from '../../web/js/basketball/core/scoring.js';
import { rng, range, envelopeShot, finiteState } from './_helpers.mjs';
import { speedForPull } from '../../web/js/basketball/classic/aim.js';

const args = process.argv.slice(2);
const opt = k => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
const OVR = opt('--overrides') ? JSON.parse(opt('--overrides')) : {};
const NET = opt('--net') !== undefined ? Number(opt('--net')) : undefined;
const SPIN = opt('--spin') !== undefined ? Number(opt('--spin')) : 0;        // backspin rev/s on every shot; the solver solves with it too (--spin 3 = gameplay RELEASE_SPIN)
const FUZZ = Number(opt('--fuzz') || 10000);
const R = BALL.radius;

function world(colliderOpts = {}) {
    const cols = createCourtColliders({ walls: true, ...colliderOpts });
    if (NET !== undefined) for (const c of cols) if (c.type === 'dampingVolume') c.linearDamping = NET;
    return createWorld(OVR, cols);
}
const W = world(), DT = W.params.fixedTimestep;

/* backspin about normalize(v × up) */
function backspin(v, revPerSec) {
    if (!revPerSec) return undefined;
    const ax = { x: -v.z, y: 0, z: v.x }, n = Math.hypot(ax.x, ax.z) || 1, w = 2 * Math.PI * revPerSec;
    // v × up = (vx,vy,vz)×(0,1,0) = (-vz, 0, vx)
    return { x: ax.x / n * w, y: 0, z: ax.z / n * w };
}

function shoot(release, velocity, w = W, spin = SPIN, collect = false) {
    const s = createBallState(release, velocity, backspin(velocity, spin)), sc = scorerBegin(createScorer(), 1), ev = [];
    const n = Math.ceil(SOLVER_CONFIG.maxShotTime / DT);
    let res = null, inNet = 0, netIn = null, netOut = null;
    for (let i = 0; i < n; i++) {
        const from = ev.length;
        step(s, w, DT, ev);
        if (!res) {
            res = scorerStep(sc, s.pPrev, s.p, s.t - DT, s.t, ev, from, ev.length);
            if (res && !collect) break;
        }
        if (collect) {
            const rh = Math.hypot(s.p.x - RIM.centre.x, s.p.z - RIM.centre.z);
            const inside = rh < RIM.innerRadius && s.p.y < RIM.centre.y && s.p.y > RIM.centre.y - 0.40;
            if (inside) { inNet += DT; if (!netIn) netIn = Math.hypot(s.v.x, s.v.y, s.v.z); }
            else if (netIn && !netOut && s.p.y <= RIM.centre.y - 0.40) netOut = Math.hypot(s.v.x, s.v.y, s.v.z);
            if (res && s.t > res.t + 0.5) break;
        }
    }
    const impacts = ev.filter(e => e.kind === 'impact');
    const before = res ? impacts.filter(e => e.t <= res.t) : impacts;
    return {
        made: !!(res && res.made), kind: res ? res.kind : 'timeout',
        rimHits: before.filter(e => e.surface === 'rim' && e.approachSpeed > 0.5).length,   // visible bounces only
        boardHits: before.filter(e => e.surface === 'backboard').length,
        inNet, netIn, netOut, events: ev
    };
}

const out = {};

/* 1. drop bounce: bottom of ball at 1.80 m, rebound measured to the top of the ball */
{
    const s = createBallState({ x: 3, y: 1.80 + R, z: 3 }, { x: 0, y: 0, z: 0 });
    let falling = true, peaks = [], last = s.p.y;
    for (let i = 0; i < 240 * 6 && peaks.length < 3; i++) {
        step(s, W, DT, null);
        if (falling && s.v.y > 0) falling = false;
        if (!falling && s.v.y <= 0) { peaks.push(s.p.y + R); falling = true; }
        last = s.p.y;
    }
    out.drop = { reboundTopM: +peaks[0].toFixed(3), reboundUndersideM: +(peaks[0] - 2 * R).toFixed(3), secondTopM: +(peaks[1] || 0).toFixed(3),
        fiba2026Underside: '1.035–1.085 (top 1.275–1.325)' };
}

/* 2. sliding → rolling on the floor: v/(ωR) after 1 s */
{
    const s = createBallState({ x: 4, y: R, z: 0 }, { x: -4, y: 0, z: 0 });
    for (let i = 0; i < 240; i++) step(s, W, DT, null);
    const v = Math.hypot(s.v.x, s.v.z), wR = Math.hypot(s.w.x, s.w.z) * R;
    out.rolling = { v: +v.toFixed(3), wR: +wR.toFixed(3), ratio: +(v / wR).toFixed(4) };
}

/* 3. per position: solved make + one-at-a-time tolerance (contiguous window around the solved shot) */
function windowAround(f, lo, hi, stepSize) {
    // contiguous made interval containing 0 (f(0) must be made); scans outwards
    if (!f(0).made) return null;
    let a = 0, b = 0;
    while (a - stepSize >= lo && f(a - stepSize).made) a -= stepSize;
    while (b + stepSize <= hi && f(b + stepSize).made) b += stepSize;
    return [a, b];
}
function solve(pos) {
    for (const ang of SOLVER_CONFIG.preferredAnglesDeg) {
        if (ang < pos.angleRangeDeg.min || ang > pos.angleRangeDeg.max) continue;
        const sp = solveSpeed(pos.release, ang, pos.speedRange, W.params, SPIN ? v => backspin(v, SPIN) : undefined);   // solve WITH the replay spin
        if (sp === null) continue;
        if (shoot(pos.release, launchVelocity(pos.release, ang, sp)).made) return { ang, sp };
    }
    return null;
}
function rotY(v, deg) {
    const a = deg * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
    return { x: v.x * c + v.z * s, y: v.y, z: -v.x * s + v.z * c };
}
out.positions = [];
for (const pos of POSITIONS) {
    const sol = solve(pos);
    if (!sol) { out.positions.push({ id: pos.id, solved: false }); continue; }
    const base = launchVelocity(pos.release, sol.ang, sol.sp);
    const spd = windowAround(d => shoot(pos.release, launchVelocity(pos.release, sol.ang, sol.sp * (1 + d))), -0.06, 0.06, 0.0005);
    const ang = windowAround(d => shoot(pos.release, launchVelocity(pos.release, sol.ang + d, sol.sp)), -6, 6, 0.05);
    const az = windowAround(d => shoot(pos.release, rotY(base, d)), -6, 6, 0.05);
    // outcome mix over a speed sweep ±3 % (what a player near the right pull sees)
    const mix = { swish: 0, 'rim-in': 0, bank: 0, miss: 0, airball: 0, timeout: 0 }; let rattle = 0, made = 0, rimHitsMade = 0;
    for (let d = -0.03; d <= 0.03 + 1e-9; d += 0.002) for (let z = -2; z <= 2; z += 1) {
        const r = shoot(pos.release, rotY(launchVelocity(pos.release, sol.ang, sol.sp * (1 + d)), z));
        mix[r.kind] = (mix[r.kind] || 0) + 1; if (r.rimHits >= 3) rattle++; if (r.made) { made++; rimHitsMade += r.rimHits; }
    }
    // the same speed window in drag pixels (Classic pull mapping), at the largest and smallest maxPull
    const pullPx = maxPull => {
        if (!spd) return 0;
        const uOf = target => { let lo = 0, hi = 1; for (let i = 0; i < 50; i++) { const m = (lo + hi) / 2; if (speedForPull(m, sol.sp, pos.speedRange) < target) lo = m; else hi = m; } return lo; };
        return +((uOf(sol.sp * (1 + spd[1])) - uOf(sol.sp * (1 + spd[0]))) * maxPull).toFixed(1);
    };
    out.positions.push({
        id: pos.id, d: +pos.distance.toFixed(2), px150: pullPx(150), px56: pullPx(56), angle: sol.ang, speed: +sol.sp.toFixed(3),
        speedWinPct: spd ? +((spd[1] - spd[0]) * 100).toFixed(2) : 0,
        angleWinDeg: ang ? +(ang[1] - ang[0]).toFixed(2) : 0,
        azWinDeg: az ? +(az[1] - az[0]).toFixed(2) : 0,
        mix, rattle3: rattle, madeRimHitsAvg: made ? +(rimHitsMade / made).toFixed(2) : 0
    });
}

/* 4. net: a clean free-throw swish, speed into / out of the net and time inside */
{
    const ft = POSITIONS.find(p => p.id === 'ft'), sol = solve(ft);
    const r = shoot(ft.release, launchVelocity(ft.release, sol.ang, sol.sp), W, SPIN, true);
    out.net = { kind: r.kind, inNetS: +r.inNet.toFixed(3), vIn: +(r.netIn || 0).toFixed(2), vOut: +(r.netOut || 0).toFixed(2),
        keptPct: r.netIn && r.netOut ? +(100 * r.netOut / r.netIn).toFixed(0) : null };
}

/* 5. rim and board impacts: normal restitution and tangential speed kept, from fuzzed near shots */
{
    // direct probes: ball thrown at the rim front and at the board face
    const probe = (p, v) => { const s = createBallState(p, v), ev = []; for (let i = 0; i < 240; i++) step(s, W, DT, ev); return ev.find(e => e.kind === 'impact'); };
    const rimFront = { x: RIM.centre.x + RIM.majorRadius + R + 0.30, y: RIM.centre.y + 0.05, z: 0 };
    const eRim = probe(rimFront, { x: -4, y: -0.5, z: 0 });
    const boardP = { x: BACKBOARD.max.x + R + 0.30, y: (BACKBOARD.min.y + BACKBOARD.max.y) / 2, z: 0.2 };
    const eBoard = probe(boardP, { x: -6, y: 1, z: 0 });
    out.contacts = {
        rim: eRim ? { approach: +eRim.approachSpeed.toFixed(2), tangential: +eRim.tangentialSpeed.toFixed(2) } : null,
        board: eBoard ? { approach: +eBoard.approachSpeed.toFixed(2), tangential: +eBoard.tangentialSpeed.toFixed(2) } : null
    };
}

/* 6. seeded fuzz over Classic's reachable input envelope (+ targeted long-shot perturbations).
   End-of-step overlap = bounded-penetration evidence, not a proof of no tunnelling (swept tests cover that). */
function fuzz(shots) {
    const solids = W.colliders.filter(c => c.type !== 'dampingVolume'), nrm = { x: 0, y: 0, z: 0 };
    let nonFinite = 0, overlapSteps = 0, maxPen = 0, unresolved = 0, maxResolve = 0, asleep = 0, bouncing8 = 0, made = 0;
    const roll8 = [], t0 = Date.now();
    for (const sh of shots) {
        const s = createBallState(sh.rel, sh.v, sh.w), sc = scorerBegin(createScorer(), 1), ev = [];
        let res = null, lastAir = 0, slept = false, bad = false;
        for (let k = 0; k < 240 * 8; k++) {
            const from = ev.length;
            step(s, W, DT, ev);
            if (!finiteState(s)) { bad = true; break; }
            for (const c of solids) { const d = signedDistance(c, s.p, nrm); if (d < R - 1e-3) { overlapSteps++; maxPen = Math.max(maxPen, R - d); } }
            if (!res) { res = scorerStep(sc, s.pPrev, s.p, s.t - DT, s.t, ev, from, ev.length); if (res) maxResolve = Math.max(maxResolve, res.t); }
            if (s.p.y > R + 0.005 || Math.abs(s.v.y) > 0.05) lastAir = s.t;
            if (s.sleeping) { slept = true; break; }
        }
        if (bad) { nonFinite++; continue; }
        if (!res) unresolved++; else if (res.made) made++;
        if (slept) asleep++; else { if (s.t - lastAir < 0.05) bouncing8++; roll8.push(Math.hypot(s.v.x, s.v.z)); }
    }
    roll8.sort((a, b) => a - b);
    const pct = f => roll8.length ? +roll8[Math.min(roll8.length - 1, Math.floor(f * roll8.length))].toFixed(2) : 0;
    return { shots: shots.length, nonFiniteState: nonFinite, overlapStepsBeyond1mm: overlapSteps, maxOverlapMm: +(maxPen * 1000).toFixed(3),
        resultWithin8s: shots.length - unresolved, maxResultS: +maxResolve.toFixed(2), made,
        asleepWithin8s: asleep, stillBouncingAt8s: bouncing8, rollingSpeedAt8s: { p50: pct(0.5), p90: pct(0.9), max: pct(1) }, ms: Date.now() - t0 };
}
{
    const rnd = rng(20261210), shots = [];
    for (let i = 0; i < FUZZ; i++) {
        const sh = envelopeShot(rnd);
        if (SPIN) sh.w = backspin(sh.v, SPIN);
        shots.push(sh);
    }
    out.fuzz = fuzz(shots);
    const r2 = rng(26120410), long = [];
    for (const id of ['logo', 'full_court']) {
        const pos = POSITIONS.find(p => p.id === id), sol = solve(pos);
        for (let i = 0; i < 500; i++) {
            const v = launchVelocity(pos.release, sol.ang + range(r2, -3, 3), sol.sp * (1 + range(r2, -0.05, 0.3)));
            long.push({ rel: { ...pos.release }, v: rotY(v, range(r2, -2, 2)), w: backspin(v, SPIN) });
        }
    }
    out.fuzzLong = fuzz(long);
}

if (args.includes('--json')) console.log(JSON.stringify(out, null, 1));
else {
    console.log('drop', out.drop, '\nrolling', out.rolling, '\nnet', out.net, '\ncontacts', out.contacts, '\nfuzz', out.fuzz, '\nfuzzLong', out.fuzzLong);
    console.log('pos       d     ang  speed   spd%  px150 px56  ang°  az°   swish rimIn bank miss air  rattle3 rimHits/make');
    for (const p of out.positions) {
        if (!p.solved && p.solved !== undefined) { console.log(p.id, 'UNSOLVED'); continue; }
        console.log(p.id.padEnd(9), String(p.d).padStart(5), String(p.angle).padStart(4), String(p.speed).padStart(6),
            String(p.speedWinPct).padStart(6), String(p.px150).padStart(6), String(p.px56).padStart(5), String(p.angleWinDeg).padStart(5), String(p.azWinDeg).padStart(5),
            String(p.mix.swish).padStart(6), String(p.mix['rim-in']).padStart(5), String(p.mix.bank).padStart(4),
            String(p.mix.miss).padStart(4), String(p.mix.airball).padStart(4), String(p.rattle3).padStart(8), String(p.madeRimHitsAvg).padStart(8));
    }
}
