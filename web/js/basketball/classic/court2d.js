/* FunReminder Basketball V2 · classic/court2d.js (Phase 03). Classic Canvas 2D court on the shared core.
 *
 * The ball is the shared world-space simulation (core/shotLifecycle.js: fixed 1/240 s steps, drag, Magnus,
 * rim torus, backboard box, net damping, production scorer). This file only PROJECTS it (view2d.js) and maps
 * input to launches (aim.js). It never decides what a make means: the controller (hoopMode.js) gets
 * hooks.onResult() once per release and owns reminders / free play. No network, no reminder code here.
 *
 * Ball states (also the test hook's `state`): idle (no ball) | aim (ball live, can be dragged) | drag |
 * fly (simulating, until the result and the ball's pick-up) | return ("Shoot for me" fetching it) | scored.
 * One requestAnimationFrame loop per mounted court, only while something moves and the page is visible.
 * mount() attaches every listener through one AbortController + a ResizeObserver; dispose() removes them all.
 *
 * Moving Hoop (Phase 05, setMovingHoop): the basket oscillates along the selected spot's shot plane
 * (core/movingHoop.js). Its time is SIMULATION time in whole fixed steps: between shots it advances by fixed steps
 * from frame time; during a flight it IS the shot's start time + the shot's simulation time (the lifecycle poses the
 * colliders and the scorer from the same track). Drawing, preview and "Shoot for me" read the same function.
 * Under reduced motion the hoop does not animate: it steps to a new phase once per attempt.
 */
import { createShotLifecycle } from '../core/shotLifecycle.js';
import { createWorld } from '../core/physics.js';
import { createCourtColliders, dampingVolumeContains } from '../core/colliders.js';
import { getPosition, DEFAULT_POSITION_ID } from '../core/positions.js';
import { previewFraction, powerFeedback, powerTarget, DEFAULT_DIFFICULTY, getDifficulty } from '../core/difficulty.js';
import { createPowerMeter } from './powerMeter.js';
import { BALL, BACKBOARD, COURT } from '../core/courtSpec.js';
import { shotPlane, planeU, boardInPlane, createCamera } from './view2d.js';
import { createSolver, launchFromPull, perfectLaunchVector, createPreview, rimDistance, aimReadout } from './aim.js';
import { createAimBar } from './aimBar.js';
import { releaseSpin, solveMovingShot, rimPlaneTime } from '../core/assist.js';
import { createMovingHoop, hoopTrack, bindHoopWorld, restoreHoopWorld, MOVING_HOOP } from '../core/movingHoop.js';
import { getTheme } from '../core/themes.js';

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const TAU = 6.283;
/** when a missed ball counts as "at rest". Phase 16: it then rolls back to the hands on the SELECTED spot (the next
 *  shot is always from the chosen position; never from where the ball stopped). minRimDistance is kept for the
 *  playable() check the courts still expose. */
export const PICKUP = Object.freeze({ slowSpeed: 0.6, lowAfter: 0.8, lowHeight: 0.5, maxWait: 2.0, minRimDistance: 1.2 });

/**
 * @param {{ stage: HTMLElement, canvas: HTMLCanvasElement, hooks: Object }} o
 * hooks: canAim() · reduced() · ballInNet() · label() · onRelease({auto, assistUsed, releaseId, positionId}) ·
 *        onResult(payload, {auto}) (completed releases) · onDropped(payload) (cancelled / superseded) ·
 *        onRest({ onRack }) · keyShoot() · sfx(name) · status(text) · stateChange(state)
 */
export function createClassicCourt({ stage, canvas, hooks, theme }) {
    const g = canvas.getContext('2d');
    const world = bindHoopWorld(createWorld(undefined, createCourtColliders({ walls: true })));
    const lc = createShotLifecycle({ world });
    const solveFrom = createSolver(world.params, releaseSpin);   // one release-spin policy for solver, preview,
    const preview = createPreview(world, releaseSpin);            // correction and the actual release
    const net3d = world.colliders.find(c => c.id === 'net');
    const meter = createPowerMeter(stage, { placement: 'bottom-right' });                      // Phase 10: live power while a pull is active
    const aimBar = createAimBar(stage, { placement: '2d' });                                    // Phase 13: flatter / steeper than the make, above the meter

    let pos = getPosition(DEFAULT_POSITION_ID), difficultyId = DEFAULT_DIFFICULTY, aimCorrection = false;
    let release = pos.release, plane = shotPlane(release), cam = null;
    let W = 0, H = 0, dpr = 1, maxPull = 100;
    let state = 'idle', drag = null, pull = { x: 0, y: 0 };
    let currentRelease = 0, resultSeen = 0, made = false, autoShot = false, missT = -1, alpha = 0;
    let ret = null;                               // { from: {x,y}, t }
    let lastFloorSpot = null;                     // last floor contact of this flight that is a playable spot
    let parts = [], pulse = -1, pop = -1;
    const net = { x: 0, vx: 0, y: 0, vy: 0 };
    let raf = 0, lastT = 0, mounted = false, ac = null, ro = null, listeners = 0;
    let inFrame = false, frameCount = 0;          // the loop owns the next request while a frame is running
    const ballPx = { x: 0, y: 0 };                // where the ball is drawn (test hook)
    const scratch = { x: 0, y: 0, z: 0 };
    let moving = null, hoopTime = 0, hoopAcc = 0, flightTrack = null;   // Moving Hoop (null = fixed hoop)
    let banner = null;                            // { text, t } e.g. "Perfect Swish", drawn over the court
    const OFF = { x: 0, z: 0 };
    let th = getTheme(theme);                     // Phase 08: court colours (drawing only)

    const setState = s => { if (s !== state) { state = s; try { hooks.stateChange && hooks.stateChange(s); } catch (e) {} } };
    const sfx = n => { try { hooks.sfx(n); } catch (e) {} };

    /* ---------- lifecycle events: one result per release, consumed once ---------- */
    lc.on('ball:contact', e => {
        if (e.releaseId !== currentRelease) return;
        if (e.surface === 'floor' && lc.state) {                      // remember the last playable spot it landed on
            const spot = { x: lc.state.p.x, y: pos.releaseHeight, z: lc.state.p.z };
            if (playable(spot)) lastFloorSpot = Object.freeze(spot);
        }
        // Phase 11: contact sounds come from audio/hoopAudio.js (one source for every impact, both renderers)
    });
    lc.on('shot:result', p => {
        if (p.releaseId !== currentRelease || resultSeen === p.releaseId) return;
        resultSeen = p.releaseId;
        if (p.reason === 'superseded' || p.reason === 'cancelled') { try { hooks.onDropped && hooks.onDropped(p); } catch (e) {} return; }
        if (p.made) {
            made = true; setState('scored');
            if (!hooks.reduced()) { pulse = 0; net.vy += 380; burst(); }       // decorative: off under reduced motion
            if (p.perfectSwish) banner = { text: 'Perfect Swish', t: 0 };   // the result sound is the controller's (one per result)
        } else { made = false; missT = 0; }
        hooks.onResult(p, { auto: autoShot });
    });

    /* ---------- camera / layout ---------- */
    function frameDistance() { return Math.max(pos.distance, rimDistance(release)); }
    function relayout() {
        if (!W || !H) return;
        cam = createCamera(plane, W, H, frameDistance());
        maxPull = clamp(H * 0.36, 56, 150);
    }
    function layout() {
        const w = stage.clientWidth, h = stage.clientHeight;
        if (!w || !h) return false;
        W = w; H = h;
        dpr = Math.min(window.devicePixelRatio || 1, 2);
        canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
        g.setTransform(dpr, 0, 0, dpr, 0, 0);
        relayout();
        return true;
    }
    function setRelease(p) { release = p; plane = shotPlane(p); relayout(); }
    const solution = () => solveFrom(release, pos);
    const anchor = () => cam ? cam.toScreen(release, {}) : { x: 0, y: 0 };
    const rackScreen = () => cam ? { x: cam.originX - planeU(plane, pos.release) * cam.k, y: cam.yToY(pos.release.y) } : { x: 0, y: 0 };
    const netScreen = () => ({ x: rimX(), y: cam.rim.y + cam.ballPx * 1.1 });

    /* ---------- Moving Hoop ---------- */
    /** hoop time shown now: inside a flight the shot's own (interpolated) simulation time, else the stepped clock */
    function hoopNow() {
        if (flightTrack && lc.state && (state === 'fly' || state === 'scored'))
            return flightTrack.t0 + Math.max(0, lc.state.t - lc.stepper.dt * (1 - alpha));
        return hoopTime;
    }
    /** along-plane (u) displacement of the hoop at the time shown, m */
    function hoopU() { if (!moving) return 0; const o = moving.offsetAt(hoopNow(), OFF); return o.x * plane.dx + o.z * plane.dz; }
    function rimX() { return cam.rim.x - hoopU() * cam.k; }
    /** leave the flight's clock: the stepped clock carries on from the shot's start + its simulation time */
    function endFlightClock() {
        if (flightTrack && lc.state) hoopTime = flightTrack.t0 + lc.state.t;
        flightTrack = null; hoopAcc = 0;
        if (moving) moving.pose(world, hoopTime);
    }
    function makeHoop() {
        const pl = shotPlane(pos.release);
        moving = createMovingHoop({ axis: { x: pl.dx, z: pl.dz }, dt: world.params.fixedTimestep });
        moving.pose(world, hoopTime);
    }
    function setMovingHoop(on) {
        lc.resolveNow('cancelled'); currentRelease = -1; flightTrack = null;
        if (on) { hoopTime = 0; hoopAcc = 0; makeHoop(); }
        else { moving = null; hoopTime = 0; restoreHoopWorld(world); }
        reset();
    }
    /** the auto-shot velocity at the actual release instant: against the hoop's FUTURE poses when it moves */
    function autoVelocity() {
        if (!moving) return solution().velocity;
        const m = solveMovingShot(release, pos, hoopTrack(moving, hoopTime), world.params, releaseSpin);
        return m ? m.velocity : solution().velocity;
    }

    /* ---------- shots ---------- */
    function shoot(velocity, meta) {
        const onRack = release === pos.release;
        const angularVelocity = releaseSpin(velocity);              // from the FINAL launch velocity
        const hoop = moving ? hoopTrack(moving, hoopTime) : undefined;
        const id = onRack ? lc.release({ position: pos.id, velocity, angularVelocity, assistUsed: meta.assistUsed === true, hoop })
                          : lc.release({ point: release, velocity, angularVelocity, assistUsed: meta.assistUsed === true, hoop });
        flightTrack = hoop || null; hoopAcc = 0; banner = null;
        currentRelease = id; autoShot = !!meta.auto; made = false; missT = -1; alpha = 0; lastFloorSpot = null;
        drag = null; stage.classList.remove('dragging');
        setState('fly');
        try { hooks.onRelease({ auto: autoShot, assistUsed: meta.assistUsed === true, releaseId: id, positionId: pos.id }); } catch (e) {}
        startLoop();
        return id;
    }
    function dragRelease() {
        stage.classList.remove('dragging');
        const r = launchFromPull({ a: -pull.x, b: pull.y }, maxPull, { release, pos, solution: solution() });
        if (!r) { pull = { x: 0, y: 0 }; setState('aim'); hooks.status('Pull the ball back further, then let go.'); draw(); return; }
        // Phase 13: opt-in on Easy / Normal / Hard (never Realistic), once per release, fixed hoop only; the same readout
        // the aim bar showed; assistUsed only when the correction actually changed the velocity
        const a = readout(r);
        const v = a.correction ? a.correction.velocity : r.velocity, assistUsed = !!(a.correction && a.correction.applied);
        shoot(v, { auto: false, assistUsed });
    }
    /** explicit "Shoot for me": fetch the ball back to the spot if needed, then the solved make from the spot */
    function autoThrow() {
        if (state !== 'aim' || !hooks.canAim() || hooks.reduced()) return false;
        if (release !== pos.release) {
            const from = { x: ballPx.x, y: ballPx.y };
            setRelease(pos.release);
            ret = { from, t: 0, thenShoot: true }; setState('return'); startLoop();
            return true;
        }
        shoot(autoVelocity(), { auto: true, assistUsed: true });
        return true;
    }
    /** Reduced motion in the game modes: one deterministic attempt, simulated to its result at once, nothing animated.
        `speedFactor` scales the solved make (a fixed per-attempt table in the controller). Returns the releaseId. */
    function instantShot(speedFactor) {
        if (state !== 'aim' || !hooks.canAim()) return 0;
        setRelease(pos.release);
        const v0 = autoVelocity(), f = Number.isFinite(speedFactor) && speedFactor > 0 ? speedFactor : 1;
        const t0 = hoopTime;
        const id = shoot({ x: v0.x * f, y: v0.y * f, z: v0.z * f }, { auto: true, assistUsed: true });
        for (let i = 0; i < 200 && currentRelease === id && !lc.result; i++) lc.frame(0.1);
        if (currentRelease !== id) return id;                 // the result handler already moved on
        flightTrack = null;
        if (moving) { hoopTime = t0 + moving.period * MOVING_HOOP.reducedStepFraction; moving.pose(world, hoopTime); }
        reset();
        return id;
    }
    function playable(spot) {
        const b = COURT.bounds;
        return rimDistance(spot) >= PICKUP.minRimDistance && spot.x > BACKBOARD.max.x + 0.3 &&
               spot.x < b.maxX && spot.z > b.minZ && spot.z < b.maxZ;
    }
    /* the missed ball is picked up where it lies; if it ran under/behind the hoop or off the court, from the
       last playable spot it landed on during this flight; failing that, back on the selected spot */
    /* Phase 16 (user decision): after a miss the next attempt is ALWAYS from the selected spot, never from where the
       ball stopped. The ball rolls back into the hands (0.4 s, the same return as Shoot for me, without the shot);
       with reduced motion it is simply back on the spot. */
    function pickup() {
        endFlightClock();
        missT = -1; pop = 0;
        const from = { x: ballPx.x, y: ballPx.y };
        setRelease(pos.release);
        if (hooks.reduced()) setState(hooks.canAim() ? 'aim' : 'idle');
        else { ret = { from, t: 0, thenShoot: false }; setState('return'); startLoop(); }
        try { hooks.onRest({ onRack: true, missed: true }); } catch (e) {}
    }
    /** back to the spot, nothing flying (arm / unarm / mode change / after a celebration) */
    function reset() {
        lc.resolveNow('cancelled');
        if (flightTrack) endFlightClock();
        currentRelease = -1;                       // ignore anything still attributed to the dropped shot
        if (drag !== null) { try { canvas.releasePointerCapture(drag); } catch (e) {} }
        drag = null; pull = { x: 0, y: 0 }; ret = null; missT = -1; made = false;
        stage.classList.remove('dragging'); meter.hide(); aimBar.hide();
        parts = []; pulse = -1; banner = null;
        setRelease(pos.release);
        setState(hooks.canAim() ? 'aim' : 'idle');
        startLoop(); draw();
    }

    /* ---------- update ---------- */
    function update(dt) {
        if (moving && !hooks.reduced() && !flightTrack) {     // between shots: whole fixed steps of frame time
            hoopAcc += Math.min(dt, 0.25);
            const n = Math.floor(hoopAcc / lc.stepper.dt + 1e-9);
            if (n > 0) { hoopTime += n * lc.stepper.dt; hoopAcc -= n * lc.stepper.dt; moving.pose(world, hoopTime); }
        }
        if (banner) { banner.t += Math.min(dt, 0.1); if (banner.t > 1.6) banner = null; }
        if (state === 'fly' || state === 'scored') {
            const r = lc.frame(dt); alpha = r.alpha;
            const s = lc.state;
            if (s && net3d && dampingVolumeContains(net3d, s.p)) { net.vx += s.v.x * 0.4 * cam.k * dt; net.vy += 2.2 * cam.k * dt; }
            if (state === 'fly' && missT >= 0) {
                missT += dt;
                const sp = Math.hypot(s.v.x, s.v.y, s.v.z), supported = s.p.y <= BALL.radius + 0.002;
                if (s.sleeping || (supported && sp < PICKUP.slowSpeed) || (missT > PICKUP.lowAfter && s.p.y < PICKUP.lowHeight) || missT > PICKUP.maxWait) pickup();
            }
        }
        const fx = Math.min(dt, 0.1);
        net.vx += (-150 * net.x - 7 * net.vx) * fx; net.x += net.vx * fx;
        net.vy += (-150 * net.y - 7 * net.vy) * fx; net.y += net.vy * fx;
        if (state === 'return') {
            ret.t += dt / 0.4;
            if (ret.t >= 1) {
                const go = ret.thenShoot; ret = null;
                if (go) { setState('aim'); shoot(autoVelocity(), { auto: true, assistUsed: true }); }
                else setState(hooks.canAim() ? 'aim' : 'idle');           // a missed ball back in the hands, on the spot
            }
        }
        if (pulse >= 0) { pulse += fx; if (pulse > 0.8) pulse = -1; }
        if (pop >= 0) { pop += fx; if (pop > 0.3) pop = -1; }
        const gp = 9.81 * (cam ? cam.k : 60) * 0.55;
        for (let i = parts.length - 1; i >= 0; i--) {
            const p = parts[i]; p.vy += gp * fx; p.x += p.vx * fx; p.y += p.vy * fx; p.r += p.vr * fx; p.life -= fx;
            if (p.life <= 0 || p.y > H + 20) parts.splice(i, 1);
        }
    }
    function busy() {
        return state === 'fly' || state === 'scored' || state === 'return' || state === 'drag' ||
               parts.length > 0 || pulse >= 0 || pop >= 0 || banner !== null ||
               (moving !== null && !hooks.reduced()) ||         // the hoop itself moves (not under reduced motion)
               Math.abs(net.x) + Math.abs(net.y) + Math.abs(net.vx) + Math.abs(net.vy) > 0.4;
    }
    function burst() {
        if (!cam) return;
        for (let i = 0; i < 46; i++) {
            const a = -Math.PI / 2 + (Math.random() - 0.5) * 2.5, sp = 160 + Math.random() * 360;   // cosmetic only
            parts.push({ x: rimX(), y: cam.rim.y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life: 1.5 + Math.random() * 0.5,
                         s: 4 + Math.random() * 4, r: Math.random() * 6, vr: (Math.random() - 0.5) * 12, c: ['#D9A441', '#F4D48A', '#EEE7D2', '#E8743B'][i % 4] });
        }
    }

    /* ---------- where the ball is drawn ---------- */
    function placeBall() {
        if (!cam) return 0;
        if (state === 'fly' || state === 'scored') {
            const s = lc.state;
            scratch.x = s.pPrev.x + (s.p.x - s.pPrev.x) * alpha; scratch.y = s.pPrev.y + (s.p.y - s.pPrev.y) * alpha; scratch.z = s.pPrev.z + (s.p.z - s.pPrev.z) * alpha;
            cam.toScreen(scratch, ballPx);
            // spin about the plane normal, from the real orientation quaternion
            // v' = v + 2w(q×v) + 2 q×(q×v) for the in-plane reference direction v = (dx, 0, dz)
            const q = s.q, vx = plane.dx, vz = plane.dz;
            const tx = 2 * (q.y * vz), ty = 2 * (q.z * vx - q.x * vz), tz = 2 * (-q.y * vx);
            const rx = vx + q.w * tx + (q.y * tz - q.z * ty), ry = q.w * ty + (q.z * tx - q.x * tz), rz = vz + q.w * tz + (q.x * ty - q.y * tx);
            const a = rx * plane.dx + rz * plane.dz;          // along u; screen vector is (-a, -ry)
            return Math.atan2(-ry, -a) - Math.PI;
        }
        if (hooks.ballInNet() && state === 'aim') { const n = netScreen(); ballPx.x = n.x; ballPx.y = n.y; return 0; }
        const a = anchor();
        if (state === 'return' && ret) {
            const e = 1 - Math.pow(1 - Math.min(ret.t, 1), 3);
            ballPx.x = ret.from.x + (a.x - ret.from.x) * e; ballPx.y = ret.from.y + (a.y - ret.from.y) * e; return 0;
        }
        if (state === 'drag') {
            const len = Math.hypot(pull.x, pull.y), f = len > maxPull ? maxPull / len : 1;
            ballPx.x = clamp(a.x + pull.x * f, cam.ballPx, W - cam.ballPx); ballPx.y = Math.min(a.y + pull.y * f, cam.floorY - cam.ballPx);
            return 0;
        }
        ballPx.x = a.x; ballPx.y = a.y; return 0;
    }

    /* ---------- drawing ---------- */
    function drawCourt(front) {
        const R = cam.ballPx, rimY = cam.rim.y, hu = hoopU(), rx = cam.rim.x - hu * cam.k, RLx = rx - cam.rimHalfPx, RRx = rx + cam.rimHalfPx;
        if (!front) {
            g.strokeStyle = th.floorLine2d; g.lineWidth = 1; g.beginPath(); g.moveTo(10, cam.floorY + 6); g.lineTo(W - 10, cam.floorY + 6); g.stroke();
            // the selected spot on the floor
            const sx = cam.uToX(planeU(plane, pos.spot));
            g.strokeStyle = 'rgba(217,164,65,.35)'; g.lineWidth = 2; g.beginPath(); g.moveTo(sx - R, cam.floorY + 6); g.lineTo(sx + R, cam.floorY + 6); g.stroke();
            const bd = boardInPlane(plane), y0 = cam.yToY(bd.top), y1 = cam.yToY(bd.bottom);
            const rect = (lo, hi) => { const xa = cam.uToX(hi + hu), xb = cam.uToX(lo + hu); return [Math.min(xa, xb), y0, Math.max(Math.abs(xb - xa), 4), y1 - y0]; };
            if (!bd.slice || bd.silhouette.hi - bd.silhouette.lo > 0.08) {      // the board seen at an angle: faint
                g.globalAlpha = 0.22; g.fillStyle = th.board; const r = rect(bd.silhouette.lo, bd.silhouette.hi); g.fillRect(r[0], r[1], r[2], r[3]); g.globalAlpha = 1;
            }
            if (bd.slice) {
                const r = rect(bd.slice.lo, bd.slice.hi); r[2] = Math.max(r[2], 8);
                g.fillStyle = th.board; g.strokeStyle = th.boardMark; g.lineWidth = 2;
                g.beginPath(); if (g.roundRect) g.roundRect(r[0], r[1], r[2], r[3], 3); else g.rect(r[0], r[1], r[2], r[3]); g.fill(); g.stroke();
                g.fillStyle = th.rim; g.fillRect(RRx, rimY - 3, Math.max(4, r[0] - RRx + 2), 6);      // bracket
            }
        } else {
            g.lineCap = 'round'; g.strokeStyle = th.rim; g.lineWidth = 5;
            g.beginPath(); g.moveTo(RLx, rimY); g.lineTo(RRx, rimY); g.stroke();
            g.strokeStyle = th.rimHi; g.lineWidth = 1.4;
            g.beginPath(); g.moveTo(RLx + 2, rimY - 1.2); g.lineTo(RRx - 2, rimY - 1.2); g.stroke();
            g.fillStyle = th.rim; g.beginPath(); g.arc(RLx, rimY, 4, 0, TAU); g.fill();
        }
    }
    function drawNet() {
        const rx = rimX(), RLx = rx - cam.rimHalfPx, RRx = rx + cam.rimHalfPx;
        const tl = RLx + 2, tr = RRx - 2, ty = cam.rim.y + 2, depth = Math.max(cam.net.depthPx, cam.ballPx * 2.6) + net.y * 0.5, N = 6;
        const bh = (tr - tl) * 0.3, bc = (tl + tr) / 2 + net.x * 0.6, by = ty + depth;
        const strand = [];
        for (let i = 0; i <= N; i++) { const u = i / N, x0 = tl + (tr - tl) * u, x1 = bc - bh + 2 * bh * u; strand.push({ x0, x1, cx: (x0 + x1) / 2 + net.x * 0.4, cy: ty + depth * 0.5 }); }
        const q = (s, f) => ({ x: (1 - f) * (1 - f) * s.x0 + 2 * (1 - f) * f * s.cx + f * f * s.x1, y: (1 - f) * (1 - f) * ty + 2 * (1 - f) * f * s.cy + f * f * by });
        g.globalAlpha = 0.8; g.strokeStyle = th.net; g.lineWidth = 1.3; g.lineCap = 'round';
        strand.forEach(s => { g.beginPath(); g.moveTo(s.x0, ty); g.quadraticCurveTo(s.cx, s.cy, s.x1, by); g.stroke(); });
        for (let j = 1; j <= 3; j++) { const f = j / 4; g.beginPath(); strand.forEach((s, i) => { const p = q(s, f + (i % 2 ? 0.06 : 0)); if (i) g.lineTo(p.x, p.y); else g.moveTo(p.x, p.y); }); g.stroke(); }
        g.beginPath(); strand.forEach((s, i) => { if (i) g.lineTo(s.x1, by); else g.moveTo(s.x1, by); }); g.stroke();
        g.globalAlpha = 1;
    }
    function drawBall(scale, rot) {
        const r = cam.ballPx * scale, lift = clamp((cam.floorY - ballPx.y) / H, 0, 1);
        g.fillStyle = 'rgba(0,0,0,' + (0.3 - lift * 0.22) + ')';
        g.beginPath(); g.ellipse(ballPx.x, cam.floorY + 6, r * (1 - lift * 0.5), r * 0.22, 0, 0, TAU); g.fill();
        if (ballPx.y < -r) {                                    // above the top of the court: a marker, not nothing
            g.fillStyle = 'rgba(232,116,59,.9)'; g.beginPath(); g.moveTo(ballPx.x, 4); g.lineTo(ballPx.x - 6, 14); g.lineTo(ballPx.x + 6, 14); g.fill();
            return;
        }
        g.save(); g.translate(ballPx.x, ballPx.y); g.rotate(rot);
        g.beginPath(); g.arc(0, 0, r, 0, TAU); g.clip();
        const gr = g.createRadialGradient(-r * 0.35, -r * 0.4, r * 0.1, 0, 0, r * 1.1);
        gr.addColorStop(0, '#F59A55'); gr.addColorStop(0.6, '#E0702B'); gr.addColorStop(1, '#B24E14');
        g.fillStyle = gr; g.fillRect(-r, -r, r * 2, r * 2);
        g.strokeStyle = 'rgba(40,16,4,.8)'; g.lineWidth = Math.max(1.3, r * 0.09);
        g.beginPath(); g.moveTo(-r, 0); g.lineTo(r, 0); g.moveTo(0, -r); g.lineTo(0, r); g.stroke();
        g.beginPath(); g.arc(-r * 1.3, 0, r * 1.02, -1.1, 1.1); g.stroke();
        g.beginPath(); g.arc(r * 1.3, 0, r * 1.02, Math.PI - 1.1, Math.PI + 1.1); g.stroke();
        g.restore();
        g.strokeStyle = 'rgba(40,16,4,.55)'; g.lineWidth = 1; g.beginPath(); g.arc(ballPx.x, ballPx.y, Math.max(1, r - 0.5), 0, TAU); g.stroke();
    }
    function drawLabel(text) {
        g.font = '600 12px "Be Vietnam Pro", system-ui, sans-serif';
        const max = Math.min(W - 24, 210) - 20;
        let s = text;
        if (g.measureText(s).width > max) { while (s.length > 1 && g.measureText(s + '…').width > max) s = s.slice(0, -1); s = s.trimEnd() + '…'; }
        const w = g.measureText(s).width + 20, h = 22;
        const x = clamp(ballPx.x, w / 2 + 6, W - w / 2 - 6), y = Math.max(h / 2 + 6, ballPx.y - cam.ballPx - 16);
        g.fillStyle = 'rgba(15,36,39,.92)'; g.strokeStyle = 'rgba(217,164,65,.8)'; g.lineWidth = 1.2;
        g.beginPath(); if (g.roundRect) g.roundRect(x - w / 2, y - h / 2, w, h, 11); else g.rect(x - w / 2, y - h / 2, w, h);
        g.fill(); g.stroke();
        g.fillStyle = '#EEE7D2'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(s, x, y + 0.5);
    }
    function drawBanner(b) {
        const a = hooks.reduced() ? 1 : clamp(Math.min(b.t / 0.15, (1.6 - b.t) / 0.4), 0, 1);
        g.save(); g.globalAlpha = a;
        g.font = '800 20px "Be Vietnam Pro", system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
        const x = clamp(rimX(), 90, W - 90), y = Math.max(24, cam.rim.y - cam.ballPx * 4);
        g.lineWidth = 4; g.strokeStyle = 'rgba(15,36,39,.9)'; g.strokeText(b.text, x, y);
        g.fillStyle = '#F4D48A'; g.fillText(b.text, x, y);
        g.restore();
    }
    function drawEmptySpot() {
        const a = anchor(), R = cam.ballPx;
        g.setLineDash([5, 5]); g.strokeStyle = 'rgba(217,164,65,.45)'; g.lineWidth = 2;
        g.beginPath(); g.arc(a.x, a.y, R + 4, 0, TAU); g.stroke(); g.setLineDash([]);
        g.fillStyle = 'rgba(141,162,158,.9)'; g.font = '600 12px "Be Vietnam Pro", system-ui, sans-serif';
        g.textAlign = 'center'; g.textBaseline = 'middle';
        let t = 'Your reminder lands here';
        try { if (hooks.idleText) t = hooks.idleText() || t; } catch (e) {}
        g.fillText(t, clamp(a.x, 96, W - 96), Math.min(a.y + R + 24, H - 10));
    }
    function readout(L) {
        return aimReadout(L.velocity, { axis: 'arc', angleDeg: L.angleDeg, solution: solution(), difficultyId, enabled: aimCorrection,
                                        moving: !!moving, release, params: world.params, spin: releaseSpin });
    }
    let lastAim = null, lastAimKey = '';
    function readoutCached(L) {
        const k = L.velocity.x + ',' + L.velocity.y + ',' + L.velocity.z + '|' + difficultyId + '|' + aimCorrection + '|' + !!moving;
        if (k !== lastAimKey) { lastAim = readout(L); lastAimKey = k; }
        return lastAim;
    }
    /** current drag launch (or null) */
    function currentLaunch() { return launchFromPull({ a: -pull.x, b: pull.y }, maxPull, { release, pos, solution: solution() }); }
    function drawAimAids() {
        const a = anchor();
        g.strokeStyle = 'rgba(217,164,65,.55)'; g.lineWidth = 3; g.lineCap = 'round';
        g.beginPath(); g.moveTo(a.x, a.y); g.lineTo(ballPx.x, ballPx.y); g.stroke();
        const L = currentLaunch();
        if (!L) { meter.hide(); aimBar.hide(); return; }
        aimBar.show(readoutCached(L));
        const frac = previewFraction(rimDistance(release), difficultyId);
        if (frac > 0) {
            const path = preview.path(release, L.velocity, frac, moving ? hoopTrack(moving, hoopTime) : null), pt = {};
            g.fillStyle = 'rgba(232, 116, 59, .85)';
            let lastT = -1, i = 0;
            for (const p of path.points) {
                if (p.t - lastT < 0.05) continue;
                lastT = p.t; i++;
                cam.toScreen(p, pt);
                if (pt.y > H || pt.x < 0 || pt.x > W) break;
                g.globalAlpha = Math.max(0.15, 1 - i / 28);
                g.beginPath(); g.arc(pt.x, pt.y, Math.max(1.6, 3.4 - i * 0.07), 0, TAU); g.fill();
            }
            g.globalAlpha = 1;
        }
        showPower(L);
    }
    /** Phase 10: the live meter (stage edge, off the pull path) replaces the old canvas readout under the ball */
    function showPower(L) {
        if (!L) { meter.hide(); return; }
        meter.show(L.power, {
            target: !moving && powerTarget(difficultyId),
            pctText: powerFeedback(difficultyId) === 'numeric' ? Math.round(L.power.pctOfMake) + '% of make' : null
        });
    }
    function draw() {
        if (!cam || !W || !H) return;
        g.clearRect(0, 0, W, H);
        if (state !== 'drag') { meter.hide(); aimBar.hide(); }   // release, cancel, lost capture, reset: the meter goes with the pull
        const rot = placeBall();
        drawCourt(false);
        if (state === 'drag') drawAimAids();
        if (state === 'idle') drawEmptySpot();
        else {
            if (state === 'aim' || state === 'drag') { const a = anchor(); if (!hooks.ballInNet()) { g.strokeStyle = 'rgba(217,164,65,.35)'; g.lineWidth = 2; g.beginPath(); g.arc(a.x, a.y, cam.ballPx + 5, 0, TAU); g.stroke(); } }
            drawBall(pop >= 0 ? 0.2 + 0.8 * (1 - Math.pow(1 - pop / 0.3, 2)) : 1, rot);
        }
        drawNet();
        drawCourt(true);
        if (pulse >= 0) {
            const k = pulse / 0.8, rw = cam.rimHalfPx * 2;
            g.strokeStyle = 'rgba(244,212,138,' + (1 - k) + ')'; g.lineWidth = 3;
            g.beginPath(); g.ellipse(rimX(), cam.rim.y, rw * (0.5 + k * 0.9), rw * (0.18 + k * 0.3), 0, 0, TAU); g.stroke();
        }
        parts.forEach(p => { g.save(); g.translate(p.x, p.y); g.rotate(p.r); g.globalAlpha = clamp(p.life, 0, 1); g.fillStyle = p.c; g.fillRect(-p.s / 2, -p.s / 4, p.s, p.s / 2); g.restore(); });
        const label = hooks.label();
        if (label && state !== 'scored' && state !== 'idle') drawLabel(label);
        if (banner) drawBanner(banner);
    }

    /* ---------- loop ----------
       ONE owner for the next animation frame: `raf` is the only pending request. While frame() runs (inFrame),
       anything it triggers (the "Shoot for me" return finishing into shoot(), a result callback that resets the
       ball...) must not request another frame: the tail of frame() decides once, after update() and draw(). */
    function frame(now) {
        raf = 0;
        if (!mounted || document.hidden) return;
        frameCount++;
        inFrame = true;
        try {
            let dt = (now - lastT) / 1000; lastT = now;
            if (!(dt >= 0)) dt = 0;
            update(dt); draw();
        } finally { inFrame = false; }
        if (busy() && !raf && mounted && !document.hidden) raf = requestAnimationFrame(frame);
    }
    function startLoop() {
        if (inFrame || raf || !mounted || document.hidden) return;
        if (!busy()) { draw(); return; }
        lastT = performance.now();                 // a resumed loop never sees the hidden time as one huge frame
        raf = requestAnimationFrame(frame);
    }
    function stopLoop() { if (raf) cancelAnimationFrame(raf); raf = 0; }

    /* ---------- input ---------- */
    const local = e => { const r = canvas.getBoundingClientRect(); return { x: (e.clientX - r.left) * (W / r.width), y: (e.clientY - r.top) * (H / r.height) }; };
    function cancelDrag() {
        drag = null; pull = { x: 0, y: 0 }; stage.classList.remove('dragging'); meter.hide(); aimBar.hide();
        if (state === 'drag') setState('aim');     // the ball goes back to its anchor (fixes the old rack/anchor desync)
        draw();
    }
    function listen(target, type, fn, opts) { target.addEventListener(type, fn, { ...(opts || {}), signal: ac.signal }); listeners++; }

    function mount() {
        if (mounted) return;
        mounted = true; ac = new AbortController(); listeners = 0;
        listen(canvas, 'pointerdown', e => {
            if (!cam) return;
            const p = local(e), a = anchor();
            const near = Math.hypot(p.x - a.x, p.y - a.y) <= Math.max(cam.ballPx * 2.4, 28);
            // Phase 13: a refused grab on the ball says why (reduced motion, no ball loaded, round over)
            const why = hooks.reduced() ? 'reduced' : !hooks.canAim() ? 'not-live' : null;
            if (why) { if (near) { try { hooks.refused && hooks.refused(why); } catch (err) {} } return; }
            if (state !== 'aim' || !near) return;
            e.preventDefault();
            try { canvas.setPointerCapture(e.pointerId); } catch (err) {}
            drag = e.pointerId; pull = { x: p.x - a.x, y: p.y - a.y }; setState('drag'); stage.classList.add('dragging');
            hooks.status('Pull back, aim along the dots, let go.'); startLoop();
        });
        listen(canvas, 'pointermove', e => { if (state === 'drag' && e.pointerId === drag) { e.preventDefault(); const p = local(e), a = anchor(); pull = { x: p.x - a.x, y: p.y - a.y }; } });
        listen(canvas, 'pointerup', e => { if (state === 'drag' && e.pointerId === drag) { drag = null; dragRelease(); } });
        listen(canvas, 'pointercancel', e => { if (state === 'drag' && e.pointerId === drag) cancelDrag(); });
        listen(canvas, 'lostpointercapture', e => { if (state === 'drag' && e.pointerId === drag) cancelDrag(); });
        listen(stage, 'keydown', e => {
            if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) { if (hooks.keyShoot()) e.preventDefault(); }
        });
        listen(document, 'visibilitychange', () => { if (document.hidden) stopLoop(); else { draw(); startLoop(); } });
        if (window.ResizeObserver) { ro = new ResizeObserver(() => { if (layout()) draw(); }); ro.observe(stage); listeners++; }
        else listen(window, 'resize', () => { if (layout()) draw(); });
        layout();
        startLoop(); draw();
    }
    function dispose() {
        if (!mounted) return;
        mounted = false; stopLoop();
        if (state === 'drag') cancelDrag();
        meter.dispose(); aimBar.dispose();
        if (ac) ac.abort(); ac = null;
        if (ro) ro.disconnect(); ro = null;
        listeners = 0;
    }

    /* ---------- test hook helpers (pixels, like the old court) ---------- */
    function screenAuto() { const v = solution().velocity, k = cam ? cam.k : 1; return { vx: (v.x * -plane.dx + v.z * -plane.dz) * k, vy: -v.y * k }; }
    function testLayout() {
        if (!cam) return { W, H };
        return { W, H, R: cam.ballPx, rimY: cam.rim.y, S: rackScreen(), RL: { x: cam.rim.x - cam.rimHalfPx, y: cam.rim.y }, RR: { x: cam.rim.x + cam.rimHalfPx, y: cam.rim.y },
                 K: cam.k, maxPull, G: 9.81 * cam.k, positionId: pos.id, difficultyId, boardTop: cam.yToY(BACKBOARD.max.y) };
    }
    /** run one drag shot from the spot through the real physics, nothing drawn (pull in px, screen axes) */
    function trial(px, py) {
        const r = launchFromPull({ a: -px, b: py }, maxPull, { release: pos.release, pos, solution: solveFrom(pos.release, pos) });
        if (!r) return false;
        const t = createShotLifecycle({ world: createWorld(world.params, createCourtColliders({ walls: true })) });
        t.release({ position: pos.id, velocity: r.velocity, angularVelocity: releaseSpin(r.velocity) });
        let res = null; t.on('shot:result', p => { res = p; });
        for (let i = 0; i < 400 && !res; i++) t.frame(1 / 50);
        return !!(res && res.made);
    }

    return {
        mount, dispose, reset, autoThrow, layout,
        get state() { return state; },
        get mounted() { return mounted; },
        get looping() { return raf !== 0; },
        get frames() { return frameCount; },
        get listeners() { return listeners; },
        get releaseId() { return currentRelease; },
        get position() { return pos; },
        get difficulty() { return difficultyId; },
        get aimCorrection() { return aimCorrection; },
        get aimBar() { return aimBar; },
        aimNow() { const L = state === 'drag' ? currentLaunch() : null; if (!L) return null; const a = readout(L); return { errDeg: a.errDeg, inZone: a.inZone, zoneDeg: a.zoneDeg, applies: !!a.correction }; },
        lifecycle: lc, preview,
        setPosition(id) { const p = getPosition(id); if (!p || p === pos) return; pos = p; if (moving) makeHoop(); if (state === 'idle' || state === 'aim') reset(); else relayout(); },
        setDifficulty(id) { difficultyId = getDifficulty(id).id; draw(); },
        setAimCorrection(on) { aimCorrection = on === true; draw(); },
        /** Phase 18: "Show Shot Power Meter" (the power and the shot are the same either way) */
        setPowerMeter(on) { meter.setEnabled(on !== false); draw(); },
        get powerMeterShown() { return meter.enabled; },
        /** Phase 08: colours only (mid-shot safe) */
        setTheme(id) { th = getTheme(id); draw(); },
        get theme() { return th.id; },
        celebrate() { if (!hooks.reduced()) { pulse = 0; net.vy += 380; burst(); } startLoop(); },
        setMovingHoop, instantShot,
        get moving() { return moving !== null; },
        hoopInfo() {
            const o = moving ? moving.offsetAt(hoopNow(), { x: 0, z: 0 }) : { x: 0, z: 0 };
            const rim = world.colliders.find(c => c.id === 'rim'), board = world.colliders.find(c => c.id === 'backboard');
            return { moving: !!moving, time: hoopNow(), offset: o, u: hoopU(), rimX: cam ? rimX() : NaN, flying: !!flightTrack,
                     rimCentre: { x: rim.centre.x, z: rim.centre.z }, rimVelocity: { x: rim.velocity.x, z: rim.velocity.z },
                     boardMinX: board.min.x, netCentre: { x: net3d.centre.x, z: net3d.centre.z } };
        },
        /** test hook: the moving-hoop make for the current instant, and the fixed-hoop make (where the hoop WAS) */
        movingSolutions() {
            const fixed = solution().velocity, fixedArrival = rimPlaneTime(release, fixed, world.params, releaseSpin);
            if (!moving) return { fixed, fixedArrival, moving: null, t0: hoopTime };
            const m = solveMovingShot(release, pos, hoopTrack(moving, hoopTime), world.params, releaseSpin);
            return { fixed, fixedArrival, moving: m ? m.velocity : null, offset: m ? m.offset : null, t0: hoopTime,
                     period: moving.period, amplitude: moving.amplitude };
        },
        /** test hook: release one exact velocity now (the same path as a drag release) */
        shootVelocity(v) { if (state !== 'aim' || !hooks.canAim() || hooks.reduced()) return 0; return shoot(v, { auto: false, assistUsed: false }); },
        get banner() { return banner ? banner.text : null; },
        pop() { pop = 0; startLoop(); },
        redraw: draw,
        ball: ballPx,
        anchor: () => { if (cam) placeBall(); return state === 'drag' || state === 'aim' || state === 'idle' ? anchor() : { x: ballPx.x, y: ballPx.y }; },
        auto: screenAuto, testLayout, trial,
        perfectPull: () => { const l = perfectLaunchVector(solution(), maxPull); return { x: -l.a, y: l.b }; }
    };
}
