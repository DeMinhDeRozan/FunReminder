/* FunReminder Basketball V2 · immersive/court3d.js (Phase 07, gameplay Phase 19). Optional Immersive 3D court on the
 * shared core.
 *
 * Loaded ONLY by a dynamic import() after the player picks "Immersive 3D" (classic/hoopMode.js), so normal chat and
 * Classic never request this file or Three.js. It renders the SAME world-space simulation as Classic: one
 * core/shotLifecycle.js world (fixed 1/240 s steps, rim torus, backboard box, net damping, production scorer), the
 * same Moving Hoop track, the same release-spin policy and solver. Results go to the controller through the same
 * hooks (onRelease / onResult / onDropped / onRest ...), so mode rules, stats, audio and the Reminder submit adapter
 * are the controller's, unchanged. Only one court is mounted at a time (one live simulation, one animation loop).
 *
 * World axes are Three.js axes (core/courtSpec.js: right-handed, y up, +x toward half court, +z the shooter's left),
 * so world points are used as scene coordinates directly.
 *
 * Phase 19 (gameplay): the player is a real, rigged basketball player (immersive/playerRig.js on shooter.glb) who
 * moves freely on the court and dribbles (WASD, Shift sprints; a stick on touch screens). Space starts a shot from
 * wherever he is; letting go in the green window of the timing meter (immersive/shotMeter.js) is a good release.
 * The shot's category comes from the takeoff spot and the court lines (immersive/shotZone.js), the ball leaves from
 * the real hand point, and the timing error becomes a physical launch error (immersive/shotError.js): the shared
 * physics then flies it, nothing pulls it in. Form F for every normal shot, the approved clips for Logo / Full Court,
 * a continuous turnaround fadeaway (G). The left mouse button does not shoot. The camera follows the player; in
 * fullscreen on a desktop it is free (arrows, right-drag, wheel, Shift+wheel, Q/E, R). States:
 *   idle | aim (ball in the hands, dribbling) | drag (Space held, the meter rising) | windup (let go, the motion
 *   runs to the release) | fly | scored | return (the ball comes back to the player) | prank
 * The player's own states (IDLE_DRIBBLE ... RECOVERY, BALL_RETURN) are in playerInfo().
 *
 * Phase 12: its own screen (immersive/screen3d.js: canvas, pass-through HUD, control panel, real fullscreen with a
 * CSS fallback) and the outdoor court model (immersive/courtModel.js, loaded once per court when it mounts). The
 * game's own hoop (collider boxes, netSim) stays the target; the model's target-end hoop is hidden.
 */
import * as THREE from '../../vendor/three/0.187.0/three.module.js';
import { createShotLifecycle } from '../core/shotLifecycle.js';
import { createWorld } from '../core/physics.js';
import { createCourtColliders, NET_MODEL, SUPPORT_MODEL } from '../core/colliders.js';
import { getPosition, DEFAULT_POSITION_ID, dynamicPosition } from '../core/positions.js';
import { DEFAULT_DIFFICULTY, getDifficulty } from '../core/difficulty.js';
import { BALL, BACKBOARD, COURT, LINES, RIM, RELEASE_HEIGHTS } from '../core/courtSpec.js';
import { releaseSpin, solveMovingShot, rimPlaneTime } from '../core/assist.js';
import { createMovingHoop, hoopTrack, bindHoopWorld, restoreHoopWorld, MOVING_HOOP } from '../core/movingHoop.js';
import { createSolver, createPreview, rimDistance } from '../classic/aim.js';
import { shotPlane } from '../classic/view2d.js';
import { PICKUP } from '../classic/court2d.js';
import { QUALITY_IDS, QUALITY_LEVELS, DEFAULT_QUALITY, AUTO_QUALITY, autoQuality } from '../core/themes.js';
import { createNetSim, createRimWobble } from './netSim.js';
import { createScreen3d } from './screen3d.js';
import { createFreeView, FREE_VIEW } from './freeView.js';
import { loadCourtModel, placeCourtModel, measureCourtModel, COURT_MODEL_URL, MODEL_SCALE } from './courtModel.js';
import { loadShooter, SHOOTER_URL, SHOOTER_CREDIT } from './shooter3d.js';
import { clipForCategory } from './shooterMotion.js';
import { createPlayerRig } from './playerRig.js';
import { createLocomotion, inputVector, headingToRim, shotState } from './playerMotion.js';
import { planShot, createShotClock, evaluateRelease, chooseTurn, meterFill, meterWindow, launchError } from './shotTiming.js';
import { classifyShot } from './shotZone.js';
import { shotVelocity } from './shotError.js';
import { MOVE, FORM_F } from './shotTuning.js';
import { createShotMeter } from './shotMeter.js';
import { createTouchControls } from './touchControls.js';
import { createPrankFx } from './prankFx.js';
import { createRooPeek } from './rooPeek.js';
import { prankPhase, PRANK_TIMES } from '../core/prankRules.js';

/** Phase 19: the hints (what the keys do right now) */
export const HINT3D = 'WASD move · Shift sprint · hold Space, let go in the green · G fadeaway · Esc cancels · Enter shoots for you';
/** Phase 19: fullscreen on a desktop (the free camera controls are fullscreen only) */
export const HINT3D_FS = 'WASD move · Shift sprint · Space: hold, let go in the green · G fadeaway · Esc cancels · Arrows move the camera · Right-drag looks · Wheel zooms · Shift+wheel height · Q/E down/up · R resets';
/** Phase 19: touch screens */
export const HINT3D_TOUCH = 'Stick moves (push all the way to sprint) · hold SHOOT, let go in the green';
const SCENE3D = Object.freeze({ bg: 0x040507, fogNear: 24, fogFar: 75, exposure: 1.05 });

export const THREE_VERSION = THREE.REVISION;
/** kept for old callers (Phase 07-18 pull aiming); Phase 19 shots have no pull */
export const AIM3D = Object.freeze({ yawMaxDeg: 12, wheelStepDeg: 1, keyStepDeg: 1 });
/** Phase 19: the follow camera, behind the player on the line away from the basket */
export const CAMERA3D = Object.freeze({ back: 3.6, height: 2.3, side: 0.55, look: 7, lookY: 1.45, fov: 56 });
const median = a => { const b = a.slice().sort((x, y) => x - y); return b.length ? b[b.length >> 1] : 0; };
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const DEG = Math.PI / 180;

/* ---------- Phase 11: canvas textures after the reference page (painted once per size, reused by rebuilds) ----------
   Ball: pebbled leather with the 8-panel seams computed per pixel on the equirectangular map (+ a bump map on High).
   Floor: neutral wood planks / asphalt grain, tinted by the theme's floor colour. Board: acrylic face with a dark
   metal frame band inside the collider box. Net: braided rope. No image file, no network. */
const painted = new Map();
const paintOnce = (key, make) => { if (!painted.has(key)) painted.set(key, make()); return painted.get(key); };
const mkCanvas = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };
function seeded(seed) { let x = seed >>> 0; return () => { x = (x * 1664525 + 1013904223) >>> 0; return x / 4294967296; }; }
function paintBall(W, H, withBump) {
    return paintOnce('ball' + W + 'x' + H + (withBump ? 'b' : ''), () => {
        const rnd = seeded(7), r = (a, b) => a + rnd() * (b - a);
        const cb = mkCanvas(W, H), gb = cb.getContext('2d');
        gb.fillStyle = '#7a7a7a'; gb.fillRect(0, 0, W, H);
        const k = W / 1024, pebbles = Math.round(85000 * (W * H) / (1024 * 512));
        for (let i = 0; i < pebbles; i++) {                                     // pebbles, stretched toward the poles
            const x = rnd() * W, y = rnd() * H, lat = (0.5 - y / H) * Math.PI, sx = Math.min(1 / Math.max(0.12, Math.cos(lat)), 8), rr = r(0.7, 1.4) * Math.max(k, 0.5);
            gb.fillStyle = 'rgba(255,255,255,' + r(0.22, 0.5).toFixed(2) + ')';
            gb.beginPath(); gb.ellipse(x, y, rr * sx, rr, 0, 0, Math.PI * 2); gb.fill();
        }
        const bimg = gb.getImageData(0, 0, W, H), bd = bimg.data;
        const cm = mkCanvas(W, H), gm = cm.getContext('2d'), cimg = gm.createImageData(W, H), cd = cimg.data;
        const SEAM = 0.021 * Math.max(1, 512 / H);                               // seams stay readable on small maps
        for (let y = 0; y < H; y++) {
            const th = Math.PI * (y + 0.5) / H, st = Math.sin(th), ct = Math.cos(th);
            for (let x = 0; x < W; x++) {
                const ph = 2 * Math.PI * (x + 0.5) / W, dx = -Math.cos(ph) * st, dy = ct, dz = Math.sin(ph) * st;
                const dA = Math.abs(Math.asin(clamp(dx, -1, 1))), dB = Math.abs(Math.asin(clamp(dy, -1, 1)));
                const ang = Math.acos(Math.min(1, Math.abs(dx))), psi = Math.atan2(dz, dy);
                const dC = Math.abs(ang - (0.86 + 0.3 * Math.cos(2 * psi))) * 0.9;
                const sd = Math.min(dA, dB, dC);
                const seam = 1 - Math.min(1, Math.max(0, (sd - SEAM * 0.55) / (SEAM * 0.6)));
                const edge = Math.max(0, 1 - sd / (SEAM * 2.6));
                const i = (y * W + x) * 4, peb = bd[i] / 255, n = 0.9 + 0.1 * rnd();
                let cr = 190 * (0.78 + 0.32 * peb) * n, cg = 82 * (0.78 + 0.32 * peb) * n, cbl = 34 * (0.8 + 0.3 * peb) * n;
                cr *= 1 - 0.18 * edge; cg *= 1 - 0.18 * edge; cbl *= 1 - 0.18 * edge;
                cd[i] = cr + (24 - cr) * seam; cd[i + 1] = cg + (19 - cg) * seam; cd[i + 2] = cbl + (16 - cbl) * seam; cd[i + 3] = 255;
                const bv = bd[i] * (1 - 0.45 * edge) * (1 - 0.85 * seam);
                bd[i] = bd[i + 1] = bd[i + 2] = bv;
            }
        }
        gm.putImageData(cimg, 0, 0);
        if (withBump) gb.putImageData(bimg, 0, 0);
        return { map: cm, bump: withBump ? cb : null };
    });
}
function paintWood(S) {
    return paintOnce('wood' + S, () => {
        const rnd = seeded(11), r = (a, b) => a + rnd() * (b - a), c = mkCanvas(S, S), g = c.getContext('2d'), plank = S / 16;
        for (let px = 0; px < S; px += plank) {
            let y = -rnd() * S;
            while (y < S) {
                const L = r(0.25, 0.6) * S, li = r(80, 94);
                g.fillStyle = 'hsl(30,8%,' + li + '%)'; g.fillRect(px, y, plank, L);
                for (let k = 0; k < 18; k++) {
                    g.strokeStyle = 'hsla(28,10%,' + (li - r(10, 22)) + '%,' + r(0.08, 0.25).toFixed(2) + ')'; g.lineWidth = r(0.5, 1.6) * S / 1024;
                    const gx = px + r(2, plank - 2), amp = r(0.5, 3) * S / 1024, fr = r(0.004, 0.02) * 1024 / S, phs = r(0, 6);
                    g.beginPath(); for (let yy = y; yy < y + L; yy += 6) g.lineTo(gx + Math.sin(yy * fr + phs) * amp, yy); g.stroke();
                }
                g.fillStyle = 'rgba(40,30,20,.45)'; g.fillRect(px, y + L - 1, plank, 2);
                y += L;
            }
            g.fillStyle = 'rgba(30,22,14,.5)'; g.fillRect(px, 0, Math.max(1, S / 700), S);
        }
        return c;
    });
}
function paintAsphalt(S) {
    return paintOnce('asphalt' + S, () => {
        const rnd = seeded(13), c = mkCanvas(S, S), g = c.getContext('2d');
        g.fillStyle = '#d8d8d8'; g.fillRect(0, 0, S, S);
        for (let i = 0; i < S * S / 6; i++) { const v = 150 + Math.floor(rnd() * 105); g.fillStyle = 'rgb(' + v + ',' + v + ',' + v + ')'; g.fillRect(rnd() * S, rnd() * S, 1 + rnd() * 1.5, 1 + rnd() * 1.5); }
        return c;
    });
}
function paintBoard(S) {
    return paintOnce('board' + S, () => {
        const W = S, Hh = Math.round(S * BACKBOARD.height / BACKBOARD.width), c = mkCanvas(W, Hh), g = c.getContext('2d');
        const grd = g.createLinearGradient(0, 0, 0, Hh); grd.addColorStop(0, '#ffffff'); grd.addColorStop(1, '#e9edf0');
        g.fillStyle = grd; g.fillRect(0, 0, W, Hh);
        const px = W / BACKBOARD.width, band = 0.035 * px;                       // 3.5 cm metal frame, inside the board
        g.strokeStyle = '#24272b'; g.lineWidth = band * 2; g.strokeRect(0, 0, W, Hh);
        g.strokeStyle = 'rgba(255,255,255,.55)'; g.lineWidth = Math.max(1, 0.006 * px); g.strokeRect(band * 1.1, band * 1.1, W - band * 2.2, Hh - band * 2.2);
        return c;
    });
}
function paintRope() {
    return paintOnce('rope', () => {
        const W = 32, Hh = 128, c = mkCanvas(W, Hh), g = c.getContext('2d');
        g.fillStyle = '#c8c8c4'; g.fillRect(0, 0, W, Hh);
        for (let k = -Hh; k < Hh * 2; k += 10) {
            const grd = g.createLinearGradient(0, k, W, k + 18);
            grd.addColorStop(0, 'rgba(255,255,255,.95)'); grd.addColorStop(0.5, 'rgba(240,240,236,.7)'); grd.addColorStop(1, 'rgba(120,120,116,.6)');
            g.strokeStyle = grd; g.lineWidth = 6; g.beginPath(); g.moveTo(0, k); g.lineTo(W, k + 18); g.stroke();
        }
        return c;
    });
}

/** WebGL2 available? (a throwaway canvas; the context is released at once) */
export function hasWebGL2() {
    try {
        const c = document.createElement('canvas'), gl = c.getContext('webgl2');
        if (!gl) return false;
        const lose = gl.getExtension('WEBGL_lose_context'); if (lose) lose.loseContext();
        return true;
    } catch (e) { return false; }
}

/** a horizontal-plane yaw rotation of a launch velocity (positive = toward the shooter's left, +z side of the aim) */
export function yawVelocity(v, yawDeg) {
    const a = yawDeg * DEG, c = Math.cos(a), s = Math.sin(a);
    return { x: v.x * c + v.z * s, y: v.y, z: -v.x * s + v.z * c };
}

/**
 * @param {{ stage: HTMLElement, canvas2d?: HTMLCanvasElement, hooks: Object }} o  hooks as classic/court2d.js, plus onFatal(reason)
 */
export function createImmersiveCourt({ stage, canvas2d, hooks, firstReleaseId, quality, modelUrl, shooterUrl }) {
    const world = bindHoopWorld(createWorld(undefined, createCourtColliders({ walls: true })));
    const lc = createShotLifecycle({ world, firstReleaseId });
    const solveFrom = createSolver(world.params, releaseSpin);
    const preview = createPreview(world, releaseSpin);
    const net3d = world.colliders.find(c => c.id === 'net');

    /* pos: the SELECTED spot (where the player is put by a spot change, a new mode, a mount). shotPos: where the
       current / last shot really came from (Phase 19: a position made at the takeoff, core/positions.js
       dynamicPosition, whose id is the registered spot of its zone for the stats). release: its hand point. */
    let pos = getPosition(DEFAULT_POSITION_ID), difficultyId = DEFAULT_DIFFICULTY, aimCorrection = false;
    let shotPos = pos, release = pos.release;
    let W = 0, H = 0;
    let state = 'idle';
    let currentRelease = 0, resultSeen = 0, autoShot = false, missT = -1, alpha = 0;
    let ret = null, lastFloorSpot = null, pulse = -1, pop = -1;
    /* Phase 11: drawn rim wobble (court-level: survives quality rebuilds) and how long the net / rim keep simulating
       after the last disturbance (a ball near the basket, a rim hit). Graphics only. */
    const wobble = createRimWobble();
    let fxAwake = 0, fxSince = 0;
    const FX = Object.freeze({ awake: 1.2, cap: 6, calmSpeed: 0.03, near: 0.9 });
    let raf = 0, lastT = 0, mounted = false, ac = null, ro = null, listeners = 0, inFrame = false, frameCount = 0;
    let moving = null, hoopTime = 0, hoopAcc = 0, flightTrack = null, banner = null, fatal = false;
    /* Phase 12: the 3D screen (persistent across quality rebuilds and fullscreen; mounted / unmounted with the court) */
    const screen = createScreen3d(stage, {
        onBack: () => { try { hooks.backToClassic && hooks.backToClassic(); } catch (e) {} },
        onFullscreen: on => { onFullscreenCamera(on); try { hooks.fullscreenChange && hooks.fullscreenChange(on); } catch (e) {} },
        onEscape: () => escapeCancel(),
        onResize: () => onResize(),
        onFreeView: on => setFreeView(on),
        onToShooter: () => toShooter(),
        onShotStyle: on => setShotStyle(on ? 'fadeaway' : 'normal')
    });

    /* ---------- Phase 19: the player (free movement, the real rig) ---------- */
    const loco = createLocomotion({ x: pos.spot.x, z: pos.spot.z });
    let spotDirty = true;                          // the next reset() puts the player on the selected spot
    const moveKeys = new Set();                    // w a s d (+ shift) while the game view is active
    const camKeys = new Set();                     // arrows, q, e (fullscreen camera)
    let attempt = null, attemptSeq = 0;            // the shot in progress (press -> release -> follow-through)
    let lastFollow = { x: loco.x, z: loco.z };
    /* The camera: always a free-view camera (immersive/freeView.js). 'follow' carries it with the player (the
       reference page's orbit-follow); in fullscreen on a desktop the free-camera controls work (right-drag looks,
       wheel zooms, Shift+wheel height, Q/E, arrows); the arrows leave the player behind ('free') until R. Touch
       screens keep Free View as a mode of its own (one / two-finger gestures, the camera keeps following). */
    let fv = null, camGesture = null, camMode = 'follow';
    const camPtrs = new Map();
    let fsCam = false, fvBy = null, freeTouch = false;
    const touchy = () => { try { return !!(window.matchMedia && matchMedia('(pointer: coarse)').matches) || (navigator.maxTouchPoints > 0 && !(window.matchMedia && matchMedia('(pointer: fine)').matches)); } catch (e) { return false; } };
    function paintCameraMode() {
        screen.setCameraMode({ freeViewButton: touchy() && !fsCam, fullscreenCamera: fsCam });
        screen.setFreeView(fsCam || freeTouch);
    }
    function onFullscreenCamera(on) {
        fsCam = !!on && !touchy();
        camKeys.clear(); moveKeys.clear(); if (fv) fv.halt();
        fvBy = fsCam ? 'fs' : freeTouch ? 'user' : null;
        if (!on) {
            if (camMode === 'free') camReset();
            if (attempt && !attempt.fired && !attempt.prank) cancelShot('fullscreen');
        }
        paintCameraMode(); paintHint();
    }
    /* Phase 19: where a key belongs to the page, not the game: text fields and selects take every key; a focused
       button keeps Space / Enter (it presses the button) but lets WASD, Shift and the arrows reach the game */
    const NON_TEXT = /^(button|checkbox|radio|range|color|file|image|reset|submit)$/i;
    const textual = el => !!el && (el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || !!el.isContentEditable ||
                                   (el.tagName === 'INPUT' && !NON_TEXT.test(el.type || 'text')));
    const typing = e => textual(e.target);
    const onButton = e => !!(e.target && (e.target.tagName === 'BUTTON' || (e.target.tagName === 'INPUT' && NON_TEXT.test(e.target.type || ''))));
    const meter = createShotMeter(screen.root);    // Phase 19: the timing meter (green window, ideal point, feedback)
    const touch = createTouchControls(screen.root, {
        onShootDown: t => pressShot(t, { from: 'touch' }),
        onShootUp: t => releaseShot(t),
        onShootCancel: () => { if (attempt && !attempt.ev && !attempt.fired) cancelShot('touch'); }
    });
    /* Phase 12: the court model, once per mount (never per quality change, fullscreen or resize) */
    let gltf = null, modelState = 'idle', modelError = null, modelAc = null, modelBytes = 0, modelMs = 0;
    /* the player's rig (immersive/playerRig.js on shooter.glb): fetched once per mount, kept across quality rebuilds
       and fullscreen; without it (loading, failed) the game plays the same with an invisible player */
    let player = null, shooterState = 'idle', shooterError = null, shooterAc = null, shooterLoads = 0, shooterBytes = 0;
    const session = { shots: 0, made: 0, swish: 0 };
    const OFF = { x: 0, z: 0 };
    const ballPx = { x: 0, y: 0 };
    let three = null;
    let held = false;                              // test/diagnostic: the loop draws but does not advance (debug.hold)
    const isHeld = () => held;
    const contacts = [];                           // diagnostic log of this court's contacts (last 40)
    /* Phase 08: graphics quality (drawing only) */
    let qualityPref = QUALITY_IDS.includes(quality) ? quality : DEFAULT_QUALITY;
    let autoLevel = deviceLevel(), autoSamples = [], autoDowngraded = false, pendingRebuild = false;
    const frameMs = [];                            // last 120 frame intervals while animating (diagnostics)
    let cac = null, canvasListeners = 0;           // listeners on the current canvas (replaced on rebuild)
    let lastPointerIn = false;                     // the last press on the page was in the game view
    const levelNow = () => (qualityPref === 'auto' ? autoLevel : qualityPref);
    function deviceLevel() {
        try {
            const n = typeof navigator !== 'undefined' ? navigator : {};
            return autoQuality({ cores: n.hardwareConcurrency, memoryGB: n.deviceMemory, saveData: !!(n.connection && n.connection.saveData) });
        } catch (e) { return 'high'; }
    }

    const setState = s => { if (s !== state) { state = s; try { hooks.stateChange && hooks.stateChange(s); } catch (e) {} paintHint(); } };
    /* Phase 13: where a throw stops (input, release, result, storage), for ?hoopdebug=1 and the tests */
    const DEBUG = (() => { try { return /[?&]hoopdebug=1\b/.test(location.search); } catch (e) { return false; } })();
    const inputLog = [];
    let debugEl = null;
    function trace(line) {
        inputLog.push(line); if (inputLog.length > 10) inputLog.shift();
        paintDebug();
    }
    function paintDebug() {
        if (!DEBUG || !screen) return;
        if (!debugEl) { debugEl = document.createElement('pre'); debugEl.className = 'h3-debug'; debugEl.setAttribute('aria-hidden', 'true'); }
        if (debugEl.parentNode !== screen.hud) screen.hud.appendChild(debugEl);
        let extra = '';
        try { extra = hooks.debugInfo ? hooks.debugInfo() : ''; } catch (e) { extra = 'debugInfo failed'; }
        debugEl.textContent = 'state ' + state + ' · canAim ' + (() => { try { return !!hooks.canAim(); } catch (e) { return '?'; } })() + ' · reduced ' + (() => { try { return !!hooks.reduced(); } catch (e) { return '?'; } })()
            + '\nHUD shots ' + session.shots + ' made ' + session.made + (extra ? '\n' + extra : '') + '\n' + inputLog.join('\n');
    }
    /* Phase 13: the hint says what the keys do right now */
    function paintHint() {
        if (!screen) return;
        let t;
        try {
            if (hooks.reduced()) t = 'Reduced motion: walk with WASD · Have a go shoots (Space shots are off)';
            else if (!hooks.canAim()) t = hooks.aimBlockedHint ? hooks.aimBlockedHint() : 'The ball is not live yet';
            else if (state === 'drag') t = 'Let go of Space in the green · Esc cancels';
            else if (state === 'windup' && attempt && !attempt.fired) t = 'Shooting… Esc cancels before the release';
            else if (fsCam) t = HINT3D_FS;
            else if (touch.shown) t = HINT3D_TOUCH;
        } catch (e) { t = null; }
        screen.setHint(t || HINT3D);
    }
    const sfx = n => { try { hooks.sfx(n); } catch (e) {} };

    /* ---------- lifecycle events (same contract as Classic) ---------- */
    lc.on('ball:contact', e => {
        if (e.releaseId !== currentRelease) return;
        if (lc.state && e.normal) {                                    // diagnostics: where, when, which way, how fast
            const s = lc.state, n = e.normal;
            contacts.push({ releaseId: e.releaseId, surface: e.surface, kind: e.kind, t: e.t, point: e.point, normal: n,
                            vnIn: -e.speed, vnOut: s.v.x * n.x + s.v.y * n.y + s.v.z * n.z,
                            p: { x: s.p.x, y: s.p.y, z: s.p.z }, hoopTime: flightTrack ? flightTrack.t0 + e.t : hoopTime });
            if (contacts.length > 40) contacts.shift();
        }
        if (e.surface === 'floor' && lc.state) {
            const spot = { x: lc.state.p.x, y: pos.releaseHeight, z: lc.state.p.z };
            if (playable(spot)) lastFloorSpot = Object.freeze(spot);
        }
        // Phase 11: a real rim impact (core contact point, normal, speed) kicks the drawn rim (moving basket offset removed)
        if (e.surface === 'rim' && e.kind === 'impact' && e.point && e.normal && !hooks.reduced()) {
            const o = moving ? moving.offsetAt(flightTrack ? flightTrack.t0 + e.t : hoopTime, { x: 0, z: 0 }) : OFF;
            wobble.kick({ x: e.point.x - o.x, y: e.point.y, z: e.point.z - o.z }, e.normal, e.speed);
            fxAwake = FX.awake; fxSince = 0;
        }
        // Phase 11: contact sounds come from audio/hoopAudio.js (one source for every impact, both renderers)
    });
    lc.on('shot:result', p => {
        if (p.releaseId !== currentRelease || resultSeen === p.releaseId) { trace('result #' + p.releaseId + ' ignored (current #' + currentRelease + ')'); return; }
        resultSeen = p.releaseId;
        trace('result #' + p.releaseId + ' ' + (p.made ? 'made ' + p.kind : 'miss') + (p.reason ? ' (' + p.reason + ')' : ''));
        if (p.reason === 'superseded' || p.reason === 'cancelled') { try { hooks.onDropped && hooks.onDropped(p); } catch (e) {} return; }
        session.shots++; if (p.made) session.made++; if (p.made && p.kind === 'swish') session.swish++;
        paintSession();
        if (p.made) {
            setState('scored');
            if (!hooks.reduced()) pulse = 0;                                   // the net reacts to the ball itself (netSim)
            if (p.perfectSwish) banner = { text: 'Perfect Swish', t: 0 };
        } else missT = 0;
        hooks.onResult(p, { auto: autoShot });
    });

    /* ---------- aim: the make from a point (the shot's own position; the moving basket where it is then) ---------- */
    const solution = () => solveFrom(release, shotPos);
    function playable(spot) {
        const b = COURT.bounds;
        return rimDistance(spot) >= PICKUP.minRimDistance && spot.x > BACKBOARD.max.x + 0.3 &&
               spot.x < b.maxX && spot.z > b.minZ && spot.z < b.maxZ;
    }

    /* ---------- Moving Hoop (same clock rules as Classic) ---------- */
    function hoopNow() {
        if (flightTrack && lc.state && (state === 'fly' || state === 'scored'))
            return flightTrack.t0 + Math.max(0, lc.state.t - lc.stepper.dt * (1 - alpha));
        return hoopTime;
    }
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
    function makeFrom(point, p) {
        p = p || shotPos;
        if (moving) { const m = solveMovingShot(point, p, hoopTrack(moving, hoopTime), world.params, releaseSpin); if (m) return m.velocity; }
        return solveFrom(point, p).velocity;
    }
    function autoVelocity() { return makeFrom(release, shotPos); }

    /* ---------- Phase 19: the player's place, the ball in the hands ---------- */
    const holdScratch = { x: 0, y: 0, z: 0 }, rigBall = new THREE.Vector3();
    /** where the ball is held now: the rig's hands (dribble, shot), or a plain hold point when there is no rig */
    function holdPoint() {
        if (player) { const b = player.ballWorld(rigBall); holdScratch.x = b.x; holdScratch.y = b.y; holdScratch.z = b.z; return holdScratch; }
        const h = loco.heading;
        holdScratch.x = loco.x + Math.sin(h) * 0.32; holdScratch.y = 1.05; holdScratch.z = loco.z + Math.cos(h) * 0.32;
        return holdScratch;
    }
    /** a standing release point at the player (instant shots, the fallback without a rig) */
    function standingRelease(category) {
        const d = headingToRim(loco), y = category === 'free_throw' ? RELEASE_HEIGHTS.setShot : category === 'two' || category === 'three' ? RELEASE_HEIGHTS.jumpShot : RELEASE_HEIGHTS.heave;
        return { x: loco.x + Math.sin(d) * 0.3, y: Number.isFinite(y) ? y : 2.2, z: loco.z + Math.cos(d) * 0.3 };
    }
    /** the shot position where the player stands now (Have a go, Shoot for me from the reduced path, tests) */
    function positionHere(style, point) {
        // standing on the selected spot: exactly the registered position (its release point, its solved make)
        if (!point && Math.hypot(loco.x - pos.spot.x, loco.z - pos.spot.z) < 0.01 && loco.speed < MOVE.idleBelow)
            return { zone: { category: pos.category, zoneId: pos.id, distance: pos.distance }, position: pos, point: pos.release };
        const z = classifyShot({ x: loco.x, z: loco.z }, { speed: loco.speed, style: style || 'normal' });
        const p = point || standingRelease(z.category);
        return { zone: z, position: dynamicPosition({ x: loco.x, z: loco.z }, z.category, p, z.zoneId), point: p };
    }
    function placePlayer(spot, smooth) {
        loco.place({ x: spot.x, z: spot.z });
        const d = { x: loco.x - lastFollow.x, z: loco.z - lastFollow.z };
        lastFollow = { x: loco.x, z: loco.z };
        if (fv) { if (smooth && camMode === 'follow') fv.translate(d.x, 0, d.z); else camReset(); }
        if (player) player.locomotion(0, { x: loco.x, z: loco.z, heading: loco.heading, speed: 0, hasBall: holds() });
    }
    const holds = () => state === 'aim' && !hooks.ballInNet() && !ret;

    /* ---------- shots ---------- */
    /* Phase 18: Roo's prank (the overinflated ball). The controller rolls once per eligible manual attempt (Free Play,
       Roo's pranks on; hooks.prankRoll); a prank replaces that attempt before anything is released: the ball inflates,
       bursts (immersive/prankFx.js), Roo peeks in with his line (immersive/rooPeek.js, hooks.prankAudio), then a fresh
       ball pops into the hands. Nothing is released, counted, said or scored. Phase 19: rolled when Space is pressed
       (the player gathers the ball and holds it while it swells). */
    let prank = null, prankFx = null, prankSeq = 0, pranks = 0;
    const roo = createRooPeek(screen.root, { reduced: () => hooks.reduced() });
    function rollPrank() { try { return !!(hooks.prankRoll && hooks.prankRoll({ manual: true, fadeaway: fadeawayNow() })); } catch (e) { return false; } }
    function startPrank(from) {
        meter.hide();
        prank = { id: ++prankSeq, t: 0, from, burst: false, rooShown: false, rooHidden: false, rooFor: PRANK_TIMES.rooDefault, audio: null, shakeAt: -1 };
        pranks++;
        setState('prank');
        trace('Roo\'s prank #' + prank.id + ' (' + from + '): the ball is overinflated');
        try { hooks.prankEvent && hooks.prankEvent('start', { from }); } catch (e) {}
        startLoop();
    }
    function stepPrank(dt) {
        const pr = prank; pr.t += dt;
        const ph = prankPhase(pr.t, pr.rooFor);
        if (!pr.burst && pr.t >= PRANK_TIMES.burst) {
            pr.burst = true;
            const b = three ? three.ball.position : ballWorld(), at = { x: b.x, y: b.y, z: b.z };
            if (three) {
                if (!prankFx) prankFx = createPrankFx(THREE, three.scene, { reduced: () => hooks.reduced() });
                prankFx.burst(at, three.camera);
            }
            pr.shakeAt = hooks.reduced() ? -1 : pr.t;
            try { hooks.prankEvent && hooks.prankEvent('burst', { at }); } catch (e) {}
        }
        if (!pr.rooShown && pr.t >= PRANK_TIMES.roo) {
            pr.rooShown = true; roo.show();
            let a = null;
            try { a = hooks.prankAudio ? hooks.prankAudio() : null; } catch (e) { a = null; }
            pr.audio = a; pr.rooFor = a && a.started && a.duration > 0.5 ? a.duration : PRANK_TIMES.rooDefault;
            try { hooks.prankEvent && hooks.prankEvent('roo', { audio: !!(a && a.started) }); } catch (e) {}
        }
        if (ph.phase === 'rooOut' && !pr.rooHidden) { pr.rooHidden = true; roo.hide(); }
        if (ph.phase === 'done') finishPrank();
    }
    function finishPrank() {
        prank = null; roo.hide();
        endAttempt();
        setState(hooks.canAim() ? 'aim' : 'idle');
        trace('prank over: a fresh ball');
        hooks.status('Roo swapped in a fresh ball. Your shot.');
        try { hooks.prankEvent && hooks.prankEvent('done', {}); } catch (e) {}
        pop = 0; startLoop(); draw();
    }
    function abortPrank(why) {
        if (!prank) return;
        prank = null; roo.hide(true); if (prankFx) prankFx.clear();
        try { hooks.prankEvent && hooks.prankEvent('abort', { why }); } catch (e) {}
        trace('prank dropped (' + why + ')');
    }

    /* Phase 15 / 19: the shooting style 'normal' | 'fadeaway' (G or the Fadeaway button). The style is locked for a
       whole attempt from the press until the ball is back in the hands; a change in between applies to the next. */
    let shotStyle = 'normal', lockedStyle = null;
    function styleOffered() { return !!player && !hooks.reduced(); }
    function setShotStyle(st) {
        shotStyle = st === 'fadeaway' ? 'fadeaway' : 'normal';
        trace('shot style ' + shotStyle + (lockedStyle ? ' (this attempt stays ' + lockedStyle + ')' : ''));
        paintStyle(); draw(); startLoop();
    }
    function paintStyle() { if (screen.setShotStyle) screen.setShotStyle({ shown: styleOffered(), on: shotStyle === 'fadeaway', locked: lockedStyle !== null && lockedStyle !== shotStyle }); }
    function fadeawayNow() { return styleOffered() && (lockedStyle || shotStyle) === 'fadeaway'; }

    /** which motion a category plays: Form F for every normal shot, the approved clips for Logo / Full Court, the
     *  procedural turnaround for a fadeaway (two, three; a fadeaway from the logo or beyond plays the long clip) */
    function animFor(category, style) {
        if (category === 'logo' || category === 'full_court') {
            const clip = clipForCategory(category);
            const m = player && player.meta && player.meta.clips ? player.meta.clips[clip] : null;
            if (player && player.clips[clip] && m) return { anim: 'clip', clip, release: m.releaseTime, duration: m.duration };
            return { anim: 'formF' };
        }
        return { anim: style === 'fadeaway' && player ? 'fadeaway' : 'formF' };
    }
    /**
     * Space down (or the touch button, Enter / Shoot for me with auto): plan the shot from where the player is and
     * what the body is doing, start the motion. Returns true when an attempt started.
     */
    function pressShot(stamp, o = {}) {
        const auto = o.auto === true;
        if (attempt || prank) return false;
        if (hooks.reduced() && !auto) { trace('press refused (reduced motion)'); try { hooks.refused && hooks.refused('reduced'); } catch (e) {} paintHint(); return false; }
        if (!hooks.canAim()) { trace('press refused (not live)'); try { hooks.refused && hooks.refused('not-live'); } catch (e) {} paintHint(); return false; }
        if (state !== 'aim' || ret) {
            trace('press refused (' + (ret ? 'the ball is coming back' : state) + ')');
            return false;
        }
        if (hooks.ballInNet()) return false;
        const style = fadeawayNow() ? 'fadeaway' : 'normal';
        const spot = { x: loco.x, z: loco.z }, toB = headingToRim(spot);
        const zone = classifyShot(spot, { speed: loco.speed, style });
        const a = animFor(zone.category, style);
        const turn = a.anim === 'fadeaway' ? chooseTurn(loco.heading, toB, spot.z) : null;
        const assist = aimCorrection && difficultyId !== 'realistic';
        const plan = planShot({ anim: a.anim, speed: loco.speed, distance: zone.distance, category: zone.category, turn,
                                clipRelease: a.release, clipDuration: a.duration, difficultyId, assist });
        const plain = assist ? planShot({ anim: a.anim, speed: loco.speed, distance: zone.distance, category: zone.category, turn,
                                          clipRelease: a.release, clipDuration: a.duration, difficultyId, assist: false }) : plan;
        lockedStyle = style;
        attempt = { id: ++attemptSeq, plan, plain, clock: createShotClock(plan), stamp: Number.isFinite(stamp) ? stamp : performance.now(),
                    wall: o.from !== 'debug',              // the meter follows the wall clock (event timestamps), not frame dt
                    zone, toB, spot, takeoff: null, ev: null, fired: false, auto, from: o.from || 'key', anim: a, prank: false,
                    releaseId: null, point: null, error: null, style, gait: plan.gait, speed0: loco.speed, h0: loco.heading };
        if (player) {
            player.beginShot(plan, { x: loco.x, z: loco.z, heading: loco.heading, speed: loco.speed, toBasket: toB, clipName: a.clip,
                                     releaseTime: a.release, category: zone.category, distance: zone.distance,
                                     brake: plan.fade && plan.fade.brake > 0 ? 1 : 0 });
        }
        trace('press #' + attempt.id + ' ' + plan.anim + ' ' + zone.category + ' ' + zone.distance.toFixed(2) + ' m, ' + plan.gait +
              ', window ' + plan.windowMs.toFixed(0) + ' ms' + (auto ? ' (auto)' : ''));
        paintStyle();
        // Phase 18: one prank roll per manual attempt, before anything is released (Enter / Shoot for me never roll)
        if (!auto && rollPrank()) { attempt.prank = true; startPrank('press'); return true; }
        if (auto) { attempt.clock.releaseAuto(); setState('windup'); }
        else {
            meter.start(meterWindow(plan));
            setState('drag');
            hooks.status('Let go in the green.');
        }
        startLoop();
        return true;
    }
    /** Space up: the timing, from the event timestamps (frame-rate independent) */
    function releaseShot(stamp, why) {
        const at = attempt;
        if (!at || at.ev || at.auto || at.prank || at.fired) return false;
        const t = Number.isFinite(stamp) ? (stamp - at.stamp) / 1000 : at.clock.t;
        applyRelease(at, t, why);
        return true;
    }
    function applyRelease(at, t, why) {
        at.ev = evaluateRelease(at.plan, t);
        at.clock.release(at.ev.t);
        meter.set(meterFill(at.plan, at.ev.t)); meter.result(at.ev);
        trace('up #' + at.id + ' ' + at.ev.label + ' (' + (at.ev.offsetMs >= 0 ? '+' : '') + at.ev.offsetMs.toFixed(0) + ' ms of ±' + (at.plan.windowMs / 2).toFixed(0) + ')' + (why ? ' [' + why + ']' : ''));
        setState('windup');
    }
    /** the ball leaves the hands: the real hand point, the make from there, the timing error, the core flies it */
    function fireAttempt() {
        const at = attempt;
        at.fired = true; meter.hide();
        let P;
        if (player) { const b = player.ballWorld(rigBall); P = { x: b.x, y: b.y, z: b.z }; player.markReleased(); }
        else P = standingRelease(at.zone.category);
        const spot = at.takeoff || { x: loco.x, z: loco.z };
        const zone = classifyShot(spot, { speed: at.speed0, style: at.style });
        const posNow = dynamicPosition(spot, zone.category, P, zone.zoneId);
        shotPos = posNow; release = posNow.release; at.zone = zone; at.point = P;
        const make = makeFrom(P, posNow);
        const n = at.auto ? 0 : at.ev.n;
        const err = launchError(n, { style: at.style, turnSign: at.plan.turn ? at.plan.turn.sign : 1 });
        const sv = shotVelocity({ make, point: P, error: err, carrier: loco.velocity, params: world.params, spin: releaseSpin });
        // Easy / assist: the wider window counts as assistance only when it made the difference
        const plainN = at.auto ? 0 : (at.ev.t - at.plain.tIdeal) / at.plain.half;
        const assistUsed = at.auto || (at.plan !== at.plain && Math.abs(plainN) > 1 && Math.abs(n) <= 1);
        at.error = { n, w: err.w, along: err.along, angleDeg: err.angleDeg, lateral: err.lateral, momentum: err.momentum,
                     speedFactor: sv.speedFactor, yawDeg: sv.yawDeg, carrier: loco.velocity };
        at.releaseId = shoot(sv.velocity, { auto: at.auto, assistUsed, pulled: !at.auto, timing: at.ev ? at.ev.id : 'auto' }, P);
        trace('release #' + at.releaseId + ' ' + zone.category + ' (' + posNow.id + ') from (' + P.x.toFixed(2) + ', ' + P.y.toFixed(2) + ', ' + P.z.toFixed(2) + ') at ' +
              at.clock.firedAt.toFixed(3) + ' s · n ' + n.toFixed(2) + (assistUsed && !at.auto ? ' assisted' : ''));
    }
    function shoot(velocity, meta, point) {
        const angularVelocity = releaseSpin(velocity);
        const hoop = moving ? hoopTrack(moving, hoopTime) : undefined;
        const id = lc.release({ position: shotPos, point: point || release, velocity, angularVelocity, assistUsed: meta.assistUsed === true, hoop });
        flightTrack = hoop || null; hoopAcc = 0; banner = null;
        currentRelease = id; autoShot = !!meta.auto; missT = -1; alpha = 0; lastFloorSpot = null;
        setState('fly');
        trace('core release #' + id + (autoShot ? ' (Shoot for me)' : '') + (meta.assistUsed ? ' assisted' : ''));
        try { hooks.onRelease({ auto: autoShot, assistUsed: meta.assistUsed === true, releaseId: id, positionId: shotPos.id || pos.id }); } catch (e) {}
        startLoop();
        return id;
    }
    /** the motion is over (or dropped): the body blends back to the dribble / the run */
    function endAttempt() {
        if (!attempt) return;
        attempt = null; meter.hide();
        if (player && player.inShot) player.endShot();
    }
    function autoThrow() {
        if (state !== 'aim' || !hooks.canAim() || hooks.reduced() || ret) return false;
        return pressShot(performance.now(), { auto: true, from: 'auto' });
    }
    function instantShot(speedFactor) {
        if (state !== 'aim' || !hooks.canAim()) return 0;
        endAttempt();
        const here = positionHere('normal');
        shotPos = here.position; release = here.point;
        const v0 = autoVelocity(), f = Number.isFinite(speedFactor) && speedFactor > 0 ? speedFactor : 1;
        const t0 = hoopTime;
        const id = shoot({ x: v0.x * f, y: v0.y * f, z: v0.z * f }, { auto: true, assistUsed: true }, release);
        for (let i = 0; i < 200 && currentRelease === id && !lc.result; i++) lc.frame(0.1);
        if (currentRelease !== id) return id;
        flightTrack = null;
        if (moving) { hoopTime = t0 + moving.period * MOVING_HOOP.reducedStepFraction; moving.pose(world, hoopTime); }
        reset();
        return id;
    }
    /* Phase 19: after a miss the ball comes back to the player wherever he is (no teleport, no spot reset) */
    function pickup() {
        endFlightClock();
        missT = -1;
        const from = { ...ballWorld() };
        if (hooks.reduced()) { ret = null; pop = 0; setState(hooks.canAim() ? 'aim' : 'idle'); }
        else { startReturn(from); setState('return'); startLoop(); }
        try { hooks.onRest({ onRack: true, missed: true }); } catch (e) {}
    }
    function startReturn(from) {
        const h = holdPoint(), d = Math.hypot(h.x - from.x, h.y - from.y, h.z - from.z);
        ret = { from: { x: from.x, y: from.y, z: from.z }, t: 0, dur: clamp(0.4 + d * 0.07, 0.4, 1.3) };
    }
    function reset() {
        const afterShot = state === 'fly' || state === 'scored' || state === 'return';
        const from = afterShot && three ? { ...ballWorld() } : null;
        lc.resolveNow('cancelled');
        if (flightTrack) endFlightClock();
        currentRelease = -1; missT = -1;
        endAttempt();                                  // a shot in progress is dropped (nothing was released)
        abortPrank('reset');                           // Phase 18: so is a prank (Roo leaves, the effect stops)
        meter.hide(); lockedStyle = null;
        pulse = -1; banner = null; ret = null;
        if (spotDirty) { spotDirty = false; shotPos = pos; release = pos.release; placePlayer(pos.spot, false); placeMarks(); }
        setState(hooks.canAim() ? 'aim' : 'idle');
        // the ball flies back to the hands from where it was (a made shot under the basket) unless motion is reduced
        if (from && !hooks.reduced() && state === 'aim' && !hooks.ballInNet()) startReturn(from);
        paintStyle();
        startLoop(); draw();
    }

    /* ---------- update ---------- */
    const dirScratch = { x: 0, z: 0, m: 0 };
    function moveInput() {
        if (touch.shown && touch.axis.m > 0) {
            const a = touch.axis, v = inputVector(a.x, -a.y, camHeading());
            dirScratch.x = v.x; dirScratch.z = v.z; dirScratch.m = a.m;
            return { dir: dirScratch, sprint: a.m > MOVE.sprintStick, analog: true };
        }
        if (!moveKeys.size) return { dir: null, sprint: false, analog: false };
        const ix = (moveKeys.has('d') ? 1 : 0) - (moveKeys.has('a') ? 1 : 0), iy = (moveKeys.has('w') ? 1 : 0) - (moveKeys.has('s') ? 1 : 0);
        const v = inputVector(ix, iy, camHeading());
        dirScratch.x = v.x; dirScratch.z = v.z; dirScratch.m = v.m;
        return { dir: v.m > 0 ? dirScratch : null, sprint: moveKeys.has('shift'), analog: false };
    }
    /** the camera's horizontal look as a player heading (W walks that way) */
    function camHeading() { return fv ? Math.PI / 2 - fv.yaw : -Math.PI / 2; }
    function stepPlayer(dt) {
        const at = attempt;
        if (at) {
            const plan = at.plan;
            if (!at.prank) {
                // the time held, from the same clock as the key events (a slow frame cannot make the meter lag behind
                // what the release will be judged on); the debug / test path uses the game clock
                const heldT = at.wall && !isHeld() ? (performance.now() - at.stamp) / 1000 : at.clock.t;
                // overcharge: Space still down when the indicator reaches the top
                if (!at.ev && !at.auto && heldT >= plan.tFill) applyRelease(at, plan.tFill, 'overcharge');
                const r = at.clock.step(dt), a = at.clock.a;
                if (!at.fired && !at.ev && !at.auto) meter.set(meterFill(plan, heldT));
                const takeoffAt = plan.anim === 'fadeaway' ? plan.fade.takeoff : plan.anim === 'clip' ? plan.tIdeal * 0.8 : FORM_F.takeoff;
                if (!at.takeoff && a >= takeoffAt) at.takeoff = { x: loco.x, z: loco.z };
                // the body: Form F keeps the momentum and turns to the basket; the fadeaway brakes (running) and the
                // rig moves it (pivot, drift back); a long clip carries its own root motion
                if (plan.anim === 'formF') loco.step(dt, null, { locked: true, bleed: MOVE.shotGlideRate, face: a < FORM_F.takeoff ? at.toB : undefined });
                else if (plan.anim === 'fadeaway') { if (!player || !player.shotInfo.pivot) loco.step(dt, null, { locked: true, bleed: a < plan.fade.brake ? 9 : 4 }); }
                else if (a < 0.6) loco.step(dt, null, { locked: true, bleed: 6, face: at.toB });
                if (r.released) {
                    if (player) {
                        player.shotFrame(plan.release, 0, { x: loco.x, z: loco.z, heading: loco.heading });
                        if (plan.anim !== 'formF') loco.sync(player.group.position.x, player.group.position.z, player.group.rotation.y);
                    }
                    if (!at.takeoff) at.takeoff = { x: loco.x, z: loco.z };
                    fireAttempt();
                    if (attempt !== at) return;
                }
                if (player) {
                    player.shotFrame(at.clock.a, dt, { x: loco.x, z: loco.z, heading: loco.heading });
                    if (plan.anim !== 'formF') loco.sync(player.group.position.x, player.group.position.z, player.group.rotation.y);
                }
                const inp = at.fired ? moveInput() : null;
                if (at.clock.a >= plan.end - 0.02 || (at.fired && at.clock.a > plan.release + 0.55 && inp && inp.dir)) endAttempt();
            } else {                                                   // Roo's prank: the player gathers the ball and holds it
                if (at.clock.a < 0.3) at.clock.step(dt);
                loco.step(dt, null, { locked: true, bleed: 9 });
                if (player) player.shotFrame(Math.min(at.clock.a, 0.3), dt, { x: loco.x, z: loco.z, heading: loco.heading });
            }
            if (attempt) return;
        }
        const inp = moveInput();
        loco.step(dt, state === 'prank' ? null : inp.dir, { sprint: inp.sprint, analog: inp.analog });
        if (player) player.locomotion(dt, { x: loco.x, z: loco.z, heading: loco.heading, speed: loco.speed, hasBall: holds() });
    }
    function update(dt) {
        if (moving && !hooks.reduced() && !flightTrack) {
            hoopAcc += Math.min(dt, 0.25);
            const n = Math.floor(hoopAcc / lc.stepper.dt + 1e-9);
            if (n > 0) { hoopTime += n * lc.stepper.dt; hoopAcc -= n * lc.stepper.dt; moving.pose(world, hoopTime); }
        }
        const fx = Math.min(dt, 0.1);
        if (banner) { banner.t += fx; if (banner.t > 1.6) banner = null; }
        if (state === 'fly' || state === 'scored') {
            const r = lc.frame(dt); alpha = r.alpha;
            const s = lc.state;
            if (state === 'fly' && missT >= 0) {
                missT += dt;
                const sp = Math.hypot(s.v.x, s.v.y, s.v.z), supported = s.p.y <= BALL.radius + 0.002;
                if (s.sleeping || (supported && sp < PICKUP.slowSpeed) || (missT > PICKUP.lowAfter && s.p.y < PICKUP.lowHeight) || missT > PICKUP.maxWait) pickup();
            }
        }
        stepPlayer(fx);
        stepHoopFx(dt);
        if (state === 'prank' && prank) stepPrank(fx);
        if (prankFx && prankFx.active) prankFx.update(Math.min(dt, 0.05));
        if (ret) {
            ret.t += fx / ret.dur;
            if (ret.t >= 1) {
                ret = null;
                if (state === 'return') setState(hooks.canAim() ? 'aim' : 'idle');   // a missed ball back in the hands
                else draw();
            }
        }
        if (pulse >= 0) { pulse += fx; if (pulse > 0.8) pulse = -1; }
        if (pop >= 0) { pop += fx; if (pop > 0.3) pop = -1; }
        updateCamera(fx);
    }
    /** Phase 11: drawn net (fixed steps of its quality level, at most its step cap per frame) and rim wobble (1/480 s) */
    const fxOff = { x: 0, z: 0 };
    function stepHoopFx(dt) {
        if (!three) return;
        const t = three, o = moving ? moving.offsetAt(hoopNow(), fxOff) : OFF;
        if (hooks.reduced()) {                                       // nothing decorative moves: net and rim at rest
            if (fxAwake > 0 || wobble.tilt !== 0 || t.netBall) { wobble.reset(); t.netSim.reset(0, o); fxAwake = 0; t.netBall = null; }
            return;
        }
        const flying = (state === 'fly' || state === 'scored') && lc.state;
        let b = null;
        if (flying) { const w = ballWorld(); b = { x: w.x, y: w.y, z: w.z }; }
        const near = b && Math.hypot(b.x - RIM.centre.x - o.x, b.y - (RIM.centre.y - NET_MODEL.depth / 2), b.z - RIM.centre.z - o.z) < FX.near;
        if (near) { fxAwake = FX.awake; fxSince = 0; }
        if (!(fxAwake > 0) && !moving) { t.netBall = null; return; }
        let left = Math.min(dt, 0.125);
        while (left > 1e-9) { const h = Math.min(left, 1 / 480); wobble.step(h); left -= h; }
        t.netSim.advance(Math.min(dt, 0.25), wobble.tilt, o, near ? (t.netBall || b) : null, near ? b : null);
        t.netBall = near ? b : null;
        fxSince += dt; fxAwake -= dt;
        if (fxAwake <= 0 && fxSince < FX.cap && (t.netSim.energy() > FX.calmSpeed || !wobble.resting)) fxAwake = 0.1;   // until calm (bounded)
        if (fxSince >= FX.cap) fxAwake = 0;
    }
    const _m4 = new THREE.Matrix4(), _q4 = new THREE.Quaternion(), _p3 = new THREE.Vector3(), _d3 = new THREE.Vector3(), _s3 = new THREE.Vector3(1, 1, 1);
    const UP3 = new THREE.Vector3(0, 1, 0), ONE3 = new THREE.Vector3(1, 1, 1), QI = new THREE.Quaternion();
    function drawNet(t) {
        const ns = t.netSim, X = ns.positions, A = ns.segA, B = ns.segB;
        for (let s = 0; s < A.length; s++) {
            const a = A[s] * 3, c = B[s] * 3;
            _d3.set(X[c] - X[a], X[c + 1] - X[a + 1], X[c + 2] - X[a + 2]);
            const L = _d3.length();
            _p3.set((X[a] + X[c]) / 2, (X[a + 1] + X[c + 1]) / 2, (X[a + 2] + X[c + 2]) / 2);
            _q4.setFromUnitVectors(UP3, _d3.multiplyScalar(1 / Math.max(L, 1e-6)));
            _s3.set(1, L, 1);
            t.net.setMatrixAt(s, _m4.compose(_p3, _q4, _s3));
        }
        t.net.instanceMatrix.needsUpdate = true;
        if (t.knots) {
            for (let k = 0, n = ns.nodes - ns.cols; k < n; k++) { const j = (k + ns.cols) * 3; _p3.set(X[j], X[j + 1], X[j + 2]); t.knots.setMatrixAt(k, _m4.compose(_p3, QI, ONE3)); }
            t.knots.instanceMatrix.needsUpdate = true;
        }
    }
    /* ---------- Phase 19 camera ---------- */
    function followPose() {
        const d = headingToRim(loco), fx = Math.sin(d), fz = Math.cos(d), C = CAMERA3D;
        // behind the player on the line away from the basket, a little to his right (the shooting hand and the ball
        // stay in view, the rim over his left shoulder)
        const rx = -fz, rz = fx;
        return { eye: { x: loco.x - fx * C.back + rx * C.side, y: C.height, z: loco.z - fz * C.back + rz * C.side },
                 target: { x: loco.x + fx * C.look, y: C.lookY, z: loco.z + fz * C.look } };
    }
    function camReset() {
        if (!fv) return;
        fv.halt(); fv.set(followPose()); camMode = 'follow';
        lastFollow = { x: loco.x, z: loco.z };
    }
    function updateCamera(dt) {
        if (!fv) return;
        const dx = loco.x - lastFollow.x, dz = loco.z - lastFollow.z;
        lastFollow.x = loco.x; lastFollow.z = loco.z;
        if (camMode === 'follow' && (dx || dz)) fv.translate(dx, 0, dz);
        if (fsCam) {
            if (camKeys.has('up') || camKeys.has('down') || camKeys.has('left') || camKeys.has('right')) { if (camMode !== 'free') { camMode = 'free'; trace('camera: free (arrows)'); } }
            fv.slide(camKeys, dt);
        }
        if (player) fv.setAvoid(player.boneWorld('head', headScratch));
    }
    const headScratch = new THREE.Vector3();
    function busy() {
        return state === 'fly' || state === 'scored' || state === 'return' || state === 'drag' || state === 'windup' ||
               pulse >= 0 || pop >= 0 || banner !== null || (moving !== null && !hooks.reduced()) ||
               fxAwake > 0 || camKeys.size > 0 || (fv !== null && fv.moving) ||
               state === 'prank' || (prankFx !== null && prankFx.active) ||
               attempt !== null || ret !== null || moveKeys.size > 0 || loco.speed > 0 || (touch.shown && touch.axis.m > 0) ||
               (player !== null && (player.blending || state === 'aim'));        // the dribble never stops while the ball is live
    }

    /* ---------- scene ---------- */
    /** Phase 11: textures for this scene (canvases are painted once and shared; the GPU textures are this scene's) */
    function textures(q) {
        const tex = [];
        const mk = (canvas, srgb, setup) => { const t = new THREE.CanvasTexture(canvas); if (srgb) t.colorSpace = THREE.SRGBColorSpace; if (setup) setup(t); tex.push(t); return t; };
        const bc = paintBall(q.ballTexture[0], q.ballTexture[1], q.ballBump);
        const ball = mk(bc.map, true), ballBump = bc.bump ? mk(bc.bump, false) : null;
        const rep = t => { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(14, 14); };
        const wood = mk(paintWood(q.floorTexture), true, rep), asphalt = mk(paintAsphalt(q.floorTexture), true, rep);
        const board = mk(paintBoard(q.boardTexture), true);
        const rope = q.knots ? mk(paintRope(), true, t => { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(1, 14); }) : null;
        return { list: tex, ball, ballBump, wood, asphalt, board, rope };
    }
    function floorLines(segs) {
        const pts = [], y = 0.004, seg = (a, b) => { pts.push(a.x, y, a.z, b.x, y, b.z); };
        const arc = (cx, cz, r, a0, a1, n) => { for (let i = 0; i < n; i++) { const t0 = a0 + (a1 - a0) * i / n, t1 = a0 + (a1 - a0) * (i + 1) / n;
            seg({ x: cx + r * Math.cos(t0), z: cz + r * Math.sin(t0) }, { x: cx + r * Math.cos(t1), z: cz + r * Math.sin(t1) }); } };
        const b = COURT.bounds;
        seg({ x: b.minX, z: b.minZ }, { x: b.maxX, z: b.minZ }); seg({ x: b.maxX, z: b.minZ }, { x: b.maxX, z: b.maxZ });
        seg({ x: b.maxX, z: b.maxZ }, { x: b.minX, z: b.maxZ }); seg({ x: b.minX, z: b.maxZ }, { x: b.minX, z: b.minZ });
        seg({ x: COURT.halfCourtX, z: b.minZ }, { x: COURT.halfCourtX, z: b.maxZ });
        arc(COURT.halfCourtX, 0, LINES.centreCircleRadius, 0, 2 * Math.PI, segs);
        const L = LINES.laneHalfWidth, ft = LINES.freeThrowX;
        seg({ x: b.minX, z: -L }, { x: ft, z: -L }); seg({ x: ft, z: -L }, { x: ft, z: L }); seg({ x: ft, z: L }, { x: b.minX, z: L });
        arc(ft, 0, LINES.centreCircleRadius, -Math.PI / 2, Math.PI / 2, segs / 2);
        const cz = LINES.cornerThreeZ, ex = LINES.cornerThreeEndX, R = LINES.threePointRadius, a = Math.atan2(cz, ex);
        seg({ x: b.minX, z: cz }, { x: ex, z: cz }); seg({ x: b.minX, z: -cz }, { x: ex, z: -cz });
        arc(0, 0, R, -a, a, segs);
        const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
        return new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color: 0xEEE7D2, transparent: true, opacity: 0.85 }));
    }
    function build() {
        const level = levelNow(), q = QUALITY_LEVELS[level];
        const canvas = document.createElement('canvas');
        canvas.id = 'hoopCanvas3d'; canvas.className = 'court-canvas3d';
        canvas.setAttribute('aria-hidden', 'true');
        canvas.style.cssText = 'display:block;width:100%;height:100%;touch-action:none;';
        let renderer;
        try { renderer = new THREE.WebGLRenderer({ canvas, antialias: q.antialias, alpha: false, powerPreference: 'low-power' }); }
        catch (e) { throw new Error('webgl2-unavailable'); }
        renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, q.maxPixelRatio));
        renderer.setClearColor(SCENE3D.bg, 1);
        // Phase 11: filmic tone mapping as the reference; real shadows on High only (Low keeps the blob shadow)
        renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = SCENE3D.exposure;
        renderer.shadowMap.enabled = q.shadows; if (q.shadows) renderer.shadowMap.type = THREE.PCFSoftShadowMap;
        const T = textures(q);
        const scene = new THREE.Scene();
        scene.background = new THREE.Color(SCENE3D.bg);
        scene.fog = new THREE.Fog(SCENE3D.bg, SCENE3D.fogNear, SCENE3D.fogFar);
        const camera = new THREE.PerspectiveCamera(55, 1, 0.05, 120);
        // Phase 12: an evening court after the reference page: a low cool sky, the warm key spot over the free-throw
        // area onto the basket, a cool back light, a warm fill, and two wide floodlights so the whole 28 m court and
        // the far end read at night (spots only: cheap on phones; real shadows from the key light on High)
        const hemi = new THREE.HemisphereLight(0x8FA3B8, 0x0A0806, 0.55); scene.add(hemi);
        const sun = new THREE.DirectionalLight(0xFFE2C4, 0.55); sun.position.set(8, 12, 5); scene.add(sun);
        const key = new THREE.SpotLight(0xFFF0DC, 170, 32, 0.6, 0.55, 1.6);
        key.position.set(4.8, 8.5, 2.2); key.target.position.set(0.6, 1.4, 0); scene.add(key); scene.add(key.target);
        if (q.shadows) {
            key.castShadow = true; key.shadow.mapSize.set(q.shadowMap, q.shadowMap);
            key.shadow.bias = -0.0002; key.shadow.normalBias = 0.015; key.shadow.camera.near = 2; key.shadow.camera.far = 22;
        }
        const back = new THREE.SpotLight(0xA9C8FF, 60, 26, 0.7, 0.6, 1.6);
        back.position.set(-4.5, 7, -3.5); back.target.position.set(0.2, 2.6, 0); scene.add(back); scene.add(back.target);
        const floodA = new THREE.SpotLight(0xFFE9C8, 140, 40, 0.95, 0.8, 1.4);
        floodA.position.set(7, 14, -9); floodA.target.position.set(7, 0, 0); scene.add(floodA); scene.add(floodA.target);
        const floodB = new THREE.SpotLight(0xFFE9C8, 140, 40, 0.95, 0.8, 1.4);
        floodB.position.set(19, 14, 9); floodB.target.position.set(19, 0, 0); scene.add(floodB); scene.add(floodB.target);

        const b = COURT.bounds, cw = b.maxX - b.minX + 6, cd = b.maxZ - b.minZ + 6;
        // the plain floor: shown until the court model is in (and if it never comes), hidden under it afterwards
        const floor = new THREE.Mesh(new THREE.PlaneGeometry(cw, cd), new THREE.MeshStandardMaterial({ color: 0x3A4C62, map: T.asphalt, roughness: 0.8, metalness: 0 }));
        floor.rotation.x = -Math.PI / 2; floor.position.set((b.minX + b.maxX) / 2, 0, 0); floor.receiveShadow = q.shadows; scene.add(floor);
        const paint = new THREE.Mesh(new THREE.PlaneGeometry(LINES.freeThrowX - b.minX, LINES.laneHalfWidth * 2),
                                     new THREE.MeshLambertMaterial({ color: 0x24344A, transparent: true, opacity: 0.55, depthWrite: false }));
        paint.rotation.x = -Math.PI / 2; paint.position.set((LINES.freeThrowX + b.minX) / 2, 0.002, 0); scene.add(paint);
        const lines = floorLines(q.lineCircleSegments); scene.add(lines);
        const spotMark = new THREE.Mesh(new THREE.RingGeometry(0.16, 0.22, 32), new THREE.MeshBasicMaterial({ color: 0xD9A441, transparent: true, opacity: 0.7, side: THREE.DoubleSide }));
        spotMark.rotation.x = -Math.PI / 2; spotMark.position.y = 0.006; scene.add(spotMark);
        // where the ball came to rest and will be shot from (only when that is not the selected spot)
        const retryMark = new THREE.Mesh(new THREE.RingGeometry(0.13, 0.19, 32), new THREE.MeshBasicMaterial({ color: 0x7FD1C7, transparent: true, opacity: 0.85, side: THREE.DoubleSide }));
        retryMark.rotation.x = -Math.PI / 2; retryMark.position.y = 0.007; retryMark.visible = false; scene.add(retryMark);

        // support (fixed) + the moving basket group (board, bracket, rim, net)
        const sx = COURT.baselineX - SUPPORT_MODEL.behindBaseline;
        const support = new THREE.Mesh(new THREE.BoxGeometry(SUPPORT_MODEL.depthX, SUPPORT_MODEL.height, SUPPORT_MODEL.halfWidthZ * 2), new THREE.MeshStandardMaterial({ color: 0x23262B, roughness: 0.55, metalness: 0.4 }));
        support.position.set(sx, SUPPORT_MODEL.height / 2, 0); scene.add(support);
        const hoop = new THREE.Group(); scene.add(hoop);
        const bw = BACKBOARD.max.x - BACKBOARD.min.x, bh = BACKBOARD.max.y - BACKBOARD.min.y, bd = BACKBOARD.max.z - BACKBOARD.min.z;
        // OPAQUE board (depth-written, drawn with the other opaque meshes): a ball behind it is hidden, one in front
        // is drawn over it, so a ball can never seem to pass through the board's solid volume. Exactly the collider box.
        // Phase 11: acrylic face with a dark metal frame band painted INSIDE the box (nothing sticks out of the collider)
        const board = new THREE.Mesh(new THREE.BoxGeometry(bw, bh, bd), new THREE.MeshStandardMaterial({ color: 0xF2F2EE, map: T.board, roughness: 0.32, metalness: 0.05 }));
        board.position.set((BACKBOARD.min.x + BACKBOARD.max.x) / 2, (BACKBOARD.min.y + BACKBOARD.max.y) / 2, (BACKBOARD.min.z + BACKBOARD.max.z) / 2);
        board.castShadow = q.shadows; board.receiveShadow = q.shadows; hoop.add(board);
        const boardEdges = new THREE.LineSegments(new THREE.EdgesGeometry(board.geometry), new THREE.LineBasicMaterial({ color: 0x2A2D31 }));
        boardEdges.position.copy(board.position); hoop.add(boardEdges);
        const boxPts = [[-0.295, 0.0], [0.295, 0.0], [0.295, 0.45], [-0.295, 0.45], [-0.295, 0.0]].map(([z, y]) => new THREE.Vector3(BACKBOARD.max.x + 0.003, RIM.topHeight + 0.15 - 0.15 + y, z));
        const boxLine = new THREE.Line(new THREE.BufferGeometry().setFromPoints(boxPts), new THREE.LineBasicMaterial({ color: 0xC8372A })); hoop.add(boxLine);
        const boardToSupport = new THREE.Mesh(new THREE.BoxGeometry(Math.abs(BACKBOARD.min.x - sx), 0.08, 0.08), support.material);
        boardToSupport.position.set((BACKBOARD.min.x + sx) / 2, (BACKBOARD.min.y + BACKBOARD.max.y) / 2, 0); hoop.add(boardToSupport);
        // Phase 11: the rim and its bracket hang on a pivot at the board face; the pivot tilts with the drawn wobble
        const rimPivot = new THREE.Group(); rimPivot.position.set(BACKBOARD.faceX, RIM.centre.y, RIM.centre.z); hoop.add(rimPivot);
        const rimMat = new THREE.MeshStandardMaterial({ color: 0xD9561A, roughness: 0.38, metalness: 0.25 });
        const rim = new THREE.Mesh(new THREE.TorusGeometry(RIM.majorRadius, Math.max(RIM.tubeRadius, 0.012), q.rimSegments[0], q.rimSegments[1]), rimMat);
        rim.rotation.x = Math.PI / 2; rim.position.set(RIM.centre.x - BACKBOARD.faceX, 0, 0); rim.castShadow = q.shadows; rimPivot.add(rim);
        const bracket = new THREE.Mesh(new THREE.BoxGeometry(Math.abs(BACKBOARD.max.x - (RIM.centre.x - RIM.majorRadius)), 0.03, 0.1), rimMat);
        bracket.position.set((BACKBOARD.max.x + RIM.centre.x - RIM.majorRadius) / 2 - BACKBOARD.faceX, 0, 0); bracket.castShadow = q.shadows; rimPivot.add(bracket);
        // Phase 11: the net is a rope lattice (immersive/netSim.js), drawn in world space as instanced strands + knots
        const netSim = createNetSim({ cols: q.netCols, rows: q.netRows, iters: q.netIters, step: q.netStep, maxSteps: q.netMaxSteps });
        const ropeMat = new THREE.MeshStandardMaterial({ color: 0xF4EFE2, map: T.rope, bumpMap: T.rope, bumpScale: 0.8, roughness: 0.86 });
        const net = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.0033, 0.0033, 1, q.ropeRadialSegments, 1, true), ropeMat, netSim.segA.length);
        net.instanceMatrix.setUsage(THREE.DynamicDrawUsage); net.frustumCulled = false; net.castShadow = q.shadows; scene.add(net);
        const knots = q.knots ? new THREE.InstancedMesh(new THREE.SphereGeometry(0.0058, 8, 6), ropeMat, netSim.nodes - netSim.cols) : null;
        if (knots) { knots.instanceMatrix.setUsage(THREE.DynamicDrawUsage); knots.frustumCulled = false; knots.castShadow = q.shadows; scene.add(knots); }
        const ring = new THREE.Mesh(new THREE.RingGeometry(RIM.majorRadius, RIM.majorRadius + 0.05, 48), new THREE.MeshBasicMaterial({ color: 0xF4D48A, transparent: true, opacity: 0, side: THREE.DoubleSide }));
        ring.rotation.x = -Math.PI / 2; ring.position.set(RIM.centre.x, RIM.centre.y + 0.01, RIM.centre.z); hoop.add(ring);

        const ball = new THREE.Mesh(new THREE.SphereGeometry(BALL.radius, q.ballSegments[0], q.ballSegments[1]),
                                    new THREE.MeshStandardMaterial({ map: T.ball, bumpMap: T.ballBump, bumpScale: T.ballBump ? 1.2 : 0, roughness: 0.74, metalness: 0 }));
        ball.castShadow = q.shadows; scene.add(ball);
        const shadow = new THREE.Mesh(new THREE.CircleGeometry(BALL.radius, 24), new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.3 }));
        shadow.rotation.x = -Math.PI / 2; shadow.position.y = 0.005; scene.add(shadow);
        const dotsGeo = new THREE.BufferGeometry(); dotsGeo.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(3 * 400), 3)); dotsGeo.setDrawRange(0, 0);
        const dots = new THREE.Points(dotsGeo, new THREE.PointsMaterial({ color: 0xF4D48A, size: 0.06, transparent: true, opacity: 0.85 }));
        scene.add(dots);

        // DOM overlays inside the stage: the arc control (pointer / touch / keys) and the text label / banner
        const arc = document.createElement('label');
        arc.className = 'court3d-arc';
        // Phase 08: a vertical control on the stage's right edge, middle height: the hoop is always centred in the
        // player's view, so the edge never covers board, rim or the held ball on any screen width
        arc.style.cssText = 'position:absolute;right:6px;top:50%;transform:translateY(-50%);display:flex;flex-direction:column;align-items:center;gap:4px;' +
                            'padding:6px 3px;border-radius:16px;background:rgba(14,16,20,.74);border:1px solid rgba(255,255,255,.09);color:#e9ecef;font:600 11px/1 system-ui,sans-serif;z-index:3;backdrop-filter:blur(8px);';
        arc.textContent = 'Arc';
        const arcIn = document.createElement('input');
        arcIn.type = 'range'; arcIn.id = 'hoopArc'; arcIn.step = '1'; arcIn.setAttribute('aria-label', 'Shot arc in degrees');
        arcIn.style.cssText = 'writing-mode:vertical-lr;direction:rtl;width:32px;height:96px;margin:0;accent-color:#ff7a2f;touch-action:none;';
        const arcOut = document.createElement('span'); arcOut.style.cssText = 'min-width:28px;text-align:right;font-variant-numeric:tabular-nums;';
        arc.appendChild(arcIn); arc.appendChild(arcOut); arc.hidden = true;
        const label = document.createElement('div');
        label.className = 'court3d-label';
        label.style.cssText = 'position:absolute;left:0;top:0;transform:translate(-50%,-100%);max-width:60%;padding:3px 8px;border-radius:8px;pointer-events:none;' +
                              'background:rgba(4,5,7,.72);color:#ffd3b5;font:600 12px/1.25 system-ui,sans-serif;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;z-index:1;';
        const bannerEl = document.createElement('div');
        bannerEl.style.cssText = 'position:absolute;left:50%;top:22%;transform:translateX(-50%);color:#ff7a2f;font:800 22px/1 system-ui,sans-serif;' +
                                 'text-shadow:0 2px 8px rgba(0,0,0,.6);pointer-events:none;z-index:1;';
        const chip = document.createElement('div');
        chip.className = 'court3d-retry'; chip.hidden = true;
        chip.style.cssText = 'position:absolute;left:12px;top:36px;max-width:58%;padding:4px 9px;border-radius:999px;background:rgba(14,16,20,.8);' +
                             'color:#9fd8ff;font:600 11px/1.2 system-ui,sans-serif;z-index:2;pointer-events:none;';
        // Phase 08: where the ball is when a long flight takes it out of the frame (an edge marker, not a control)
        const offEl = document.createElement('div');
        offEl.className = 'court3d-offscreen'; offEl.hidden = true; offEl.setAttribute('aria-hidden', 'true');
        offEl.style.cssText = 'position:absolute;left:0;top:0;width:22px;height:22px;margin:-11px 0 0 -11px;border-radius:50%;pointer-events:none;z-index:2;' +
                              'background:rgba(232,116,59,.92);box-shadow:0 0 0 2px rgba(255,255,255,.75);';
        const offArrow = document.createElement('div');
        offArrow.style.cssText = 'position:absolute;left:50%;top:50%;width:0;height:0;margin:-6px 0 0 -5px;border-left:5px solid transparent;border-right:5px solid transparent;border-bottom:9px solid #fff;';
        offEl.appendChild(offArrow);
        const mats = { hemi, sun, key, floor: floor.material, paint: paint.material, lines: lines.material, support: support.material, arm: boardToSupport.material,
                       board: board.material, edges: boardEdges.material, box: boxLine.material, rim: rimMat, net: ropeMat };
        netSim.reset(0, null);
        const t = { renderer, scene, camera, canvas, ball, shadow, hoop, board, net, knots, netSim, rimPivot, ring, rim, rimMat, dots, spotMark, retryMark, chip, tex: T, arc, arcIn, arcOut, label, bannerEl,
                    offEl, offArrow, mats, level, q, netBall: null, floor, paint, model: null, modelInfo: null };
        if (gltf) addModel(t);                          // a quality rebuild reuses the parsed model (no new download)
        if (player) { player.setShadows(q.shadows); scene.add(player.group); }     // ... and the parsed player
        return t;
    }
    /* ---------- Phase 12: the court model ---------- */
    /** put a placed copy of the parsed model in a scene (first load and every quality rebuild) */
    function addModel(t) {
        const placed = placeCourtModel(gltf, { shadows: t.q.shadows, anisotropy: Math.min(t.q.antialias ? 8 : 2, t.renderer.capabilities.getMaxAnisotropy()) });
        t.model = placed.group; t.modelInfo = placed.info;
        t.scene.add(placed.group);
        t.floor.visible = false;                                         // the model's floor takes over (lines stay the game's)
    }
    /** once per mount: fetch + parse, then show; never blocks a shot; errors leave the plain court playable */
    function startModel() {
        if (gltf || modelState === 'loading') return;
        modelState = 'loading'; modelError = null;
        const ac2 = modelAc = new AbortController(), t0 = performance.now();
        screen.setLoading('loading', 'Loading the court…', 0);
        loadCourtModel(modelUrl || COURT_MODEL_URL, ac2.signal, ev => {
            if (ac2 !== modelAc || !mounted) return;
            if (ev && ev.total) { modelBytes = ev.total; screen.setLoading('loading', 'Loading the court…', ev.loaded / ev.total); }
            else if (ev && ev.loaded) modelBytes = ev.loaded;
        }).then(g => {
            if (ac2 !== modelAc || !mounted) return;                     // left (or reloaded) while it was loading
            gltf = g; modelState = 'ready'; modelMs = performance.now() - t0; modelAc = null; modelBytes = g.byteLength || modelBytes;
            screen.setLoading(null);
            if (three) { addModel(three); draw(); startLoop(); }
        }, e => {
            if (ac2 !== modelAc) return;
            modelAc = null;
            if (!mounted) { modelState = 'idle'; return; }
            modelState = 'error'; modelError = String(e && e.message || e);
            screen.setLoading('error', "The court model didn't load. Keep playing on the plain court, or go back to Classic.");
        });
    }
    /** once per mount, after the court model; a failure leaves the game playable with an invisible player */
    function startShooter() {
        if (player || shooterState === 'loading') return;
        shooterState = 'loading'; shooterError = null; shooterLoads++;
        const ac2 = shooterAc = new AbortController();
        loadShooter(shooterUrl || SHOOTER_URL, ac2.signal).then(g => {
            if (ac2 !== shooterAc || !mounted) return;
            shooterAc = null;
            try { player = createPlayerRig(g, { shadows: !!(three && three.q.shadows), seed: 19 }); shooterBytes = g.byteLength || 0; shooterState = 'ready'; }
            catch (e) { shooterState = 'error'; shooterError = String(e && e.message || e); return; }
            if (three) { three.scene.add(player.group); }
            player.locomotion(0, { x: loco.x, z: loco.z, heading: loco.heading, speed: 0, hasBall: holds() });
            screen.setCredit(SHOOTER_CREDIT);
            paintStyle(); draw(); startLoop();
        }, e => {
            if (ac2 !== shooterAc) return;
            shooterAc = null;
            if (!mounted) { shooterState = 'idle'; return; }
            shooterState = 'error'; shooterError = String(e && e.message || e);
        });
    }
    const coreScratch = { x: 0, y: 0, z: 0 };
    /** the simulated ball between two physics steps, or null when the core is not flying one */
    function coreBall() {
        if (!((state === 'fly' || state === 'scored') && lc.state)) return null;
        const s = lc.state;
        coreScratch.x = s.pPrev.x + (s.p.x - s.pPrev.x) * alpha; coreScratch.y = s.pPrev.y + (s.p.y - s.pPrev.y) * alpha; coreScratch.z = s.pPrev.z + (s.p.z - s.pPrev.z) * alpha;
        return coreScratch;
    }
    function paintSession() {
        const pct = session.shots ? Math.round(100 * session.made / session.shots) : 0;
        screen.setStats('Shots ' + session.shots + '   ·   Made ' + session.made + ' (' + pct + '%)   ·   Swish ' + session.swish);
    }
    /** touch screens: Free View on / off (camera gestures on the court; the camera keeps following the player) */
    function setFreeView(onOff) {
        onOff = !!onOff;
        if (fsCam) return;
        if (onOff === freeTouch) return;
        freeTouch = onOff; fvBy = onOff ? 'user' : null;
        camPtrs.clear(); camGesture = null;
        if (!onOff) camReset();
        trace('free view ' + (onOff ? 'on' : 'off'));
        paintCameraMode(); paintStyle(); paintHint(); draw(); startLoop();
    }
    /** R / the button: the camera back behind the player, following again */
    function toShooter() { camReset(); trace('camera reset'); draw(); startLoop(); }
    function placeMarks() {
        if (!three) return;
        three.spotMark.position.x = pos.spot.x; three.spotMark.position.z = pos.spot.z;
        three.retryMark.visible = false; three.chip.hidden = true;
    }
    function applyCamera() {
        if (!three || !fv) return;
        const cam = three.camera, e = fv.eye, t = fv.target(10);
        if (cam.fov !== CAMERA3D.fov) { cam.fov = CAMERA3D.fov; cam.updateProjectionMatrix(); }
        cam.position.set(e.x, e.y, e.z); cam.lookAt(t.x, t.y, t.z); cam.updateMatrixWorld();
    }
    function layout() {
        if (!three) return false;
        const w = screen.gl.clientWidth, h = screen.gl.clientHeight;
        if (!w || !h) return false;
        W = w; H = h;
        three.renderer.setSize(W, H, false);
        three.camera.aspect = W / H; three.camera.updateProjectionMatrix();
        layoutTouch();
        return true;
    }
    function layoutTouch() {
        const show = touchy() && mounted;
        if (touch.shown !== show) { touch.setShown(show); paintHint(); }
        if (!show) return;
        try {
            const p = screen.panel, sr = screen.root.getBoundingClientRect(), pr = p.getBoundingClientRect();
            const overlaps = !p.classList.contains('collapsed') && pr.bottom > sr.bottom - 150;
            touch.setBottom(overlaps ? sr.bottom - pr.top + 10 : 18);
        } catch (e) {}
    }
    const v3 = new THREE.Vector3();
    function toScreen(p, out) {
        v3.set(p.x, p.y, p.z).project(three.camera);
        out.x = (v3.x + 1) / 2 * W; out.y = (1 - v3.y) / 2 * H; out.behind = v3.z > 1;
        return out;
    }
    const anchor = () => (three && W ? toScreen(holdPoint(), {}) : { x: 0, y: 0 });
    function ballRadiusPx() {
        if (!three || !W) return 10;
        const h = holdPoint(), d = three.camera.position.distanceTo(v3.set(h.x, h.y, h.z));
        return Math.max(6, BALL.radius / (d * Math.tan(three.camera.fov * DEG / 2)) * H / 2);
    }

    /* ---------- drawing ---------- */
    const scratch = { x: 0, y: 0, z: 0 };
    /** the ball as drawn: the core's flight (from the very hand point it left), the net (reduced + armed reminder),
     *  the way back to the hands (to wherever the player is now), or the hands themselves (dribble, gather, shot) */
    function ballWorld() {
        if ((state === 'fly' || state === 'scored') && lc.state) {
            const s = lc.state;
            scratch.x = s.pPrev.x + (s.p.x - s.pPrev.x) * alpha; scratch.y = s.pPrev.y + (s.p.y - s.pPrev.y) * alpha; scratch.z = s.pPrev.z + (s.p.z - s.pPrev.z) * alpha;
            return scratch;
        }
        if (hooks.ballInNet() && state === 'aim') {
            const o = moving ? moving.offsetAt(hoopNow(), OFF) : OFF;
            scratch.x = RIM.centre.x + o.x; scratch.y = RIM.centre.y - 0.22; scratch.z = RIM.centre.z + o.z; return scratch;
        }
        const h = holdPoint();
        if (ret) {
            const u = Math.min(ret.t, 1), e = 1 - Math.pow(1 - u, 3);
            scratch.x = ret.from.x + (h.x - ret.from.x) * e; scratch.y = ret.from.y + (h.y - ret.from.y) * e + 0.6 * Math.sin(Math.PI * u);
            scratch.z = ret.from.z + (h.z - ret.from.z) * e;
            return scratch;
        }
        scratch.x = h.x; scratch.y = h.y; scratch.z = h.z;
        return scratch;
    }
    const spinQ = new THREE.Quaternion(), spinAxis = new THREE.Vector3(1, 0, 0), meterPx = { x: 0, y: 0 };
    function draw() {
        if (!three || !mounted || !W) return;
        const t = three, o = moving ? moving.offsetAt(hoopNow(), OFF) : OFF;
        applyCamera();
        t.hoop.position.set(o.x, 0, o.z);
        const bw = ballWorld();
        t.ball.position.set(bw.x, bw.y, bw.z);
        if ((state === 'fly' || state === 'scored') && lc.state) { const q = lc.state.q; t.ball.quaternion.set(q.x, q.y, q.z, q.w); }
        else if (player && !hooks.reduced()) {                          // the dribble spins the ball forward
            spinAxis.set(Math.cos(loco.heading), 0, -Math.sin(loco.heading));
            t.ball.quaternion.copy(spinQ.setFromAxisAngle(spinAxis, player.ballSpin));
        }
        const sc = pop >= 0 ? 0.2 + 0.8 * (1 - Math.pow(1 - pop / 0.3, 2)) : 1;
        t.ball.scale.setScalar(sc);
        t.ball.visible = state !== 'idle';
        if (state === 'prank' && prank) {                 // Phase 18: the ball swells and trembles, then it is gone
            const ph = prankPhase(prank.t, prank.rooFor);
            t.ball.visible = ph.ball;
            if (ph.ball) {
                const j = ph.phase === 'inflate' && !hooks.reduced() ? Math.sin(prank.t * 95) * 0.012 * (prank.t / PRANK_TIMES.burst) : 0;
                t.ball.scale.set(ph.scale * (1 + j), ph.scale * (1 - j * 0.8), ph.scale * (1 + j));
                if (j) t.ball.position.x += Math.sin(prank.t * 137) * 0.004;
            }
        }
        if (prank && prank.shakeAt >= 0 && three) {        // a brief, small camera shake at the pop (never with reduced motion)
            const age = prank.t - prank.shakeAt;
            if (age >= 0 && age < 0.32) { const a = 0.022 * (1 - age / 0.32); t.camera.position.x += Math.sin(age * 90) * a; t.camera.position.y += Math.cos(age * 117) * a * 0.7; t.camera.updateMatrixWorld(); }
        }
        // High: the key light casts the real shadow near the basket; the blob stands in elsewhere and on Low
        t.shadow.visible = t.ball.visible && (!t.q.shadows || bw.x > 9); t.shadow.position.x = bw.x; t.shadow.position.z = bw.z;
        t.shadow.material.opacity = 0.32 * clamp(1 - bw.y / 6, 0.15, 1);
        t.rimPivot.rotation.z = -wobble.tilt;                        // + tilt = front edge down (about the board-side axis)
        drawNet(t);
        t.ring.material.opacity = pulse >= 0 ? 0.9 * (1 - pulse / 0.8) : 0;
        t.ring.scale.setScalar(pulse >= 0 ? 1 + pulse * 0.8 : 1);
        t.dots.geometry.setDrawRange(0, 0);
        t.renderer.render(t.scene, t.camera);
        // overlays (screen positions from the same camera)
        const p = toScreen(bw, ballPx);
        const label = hooks.label(), idle = hooks.idleText ? hooks.idleText() : null;
        const txt = state === 'idle' ? (idle || '') : (label && state !== 'scored' ? label : '');
        t.label.textContent = txt; t.label.hidden = !txt;
        if (txt) { t.label.style.left = (state === 'idle' ? W / 2 : p.x) + 'px'; t.label.style.top = (state === 'idle' ? H / 2 : p.y - ballRadiusPx() - 6) + 'px'; }
        t.bannerEl.textContent = banner ? banner.text : ''; t.bannerEl.hidden = !banner;
        if (player && (meter.info.shown || meter.info.feedbackShown)) {      // the meter beside the player
            const c = player.boneWorld('hips', headScratch); c.y += 0.25;
            const q = toScreen(c, meterPx), d = Math.max(1, three.camera.position.distanceTo(c));
            if (!q.behind) meter.place(q.x + clamp(260 / d, 40, 140), q.y, W, H);
        }
        t.arc.hidden = true; t.arc.style.display = 'none';           // Phase 19: no Arc control (the timing decides)
        const out = t.ball.visible && (state === 'fly' || state === 'scored') && (p.behind || p.x < 0 || p.x > W || p.y < 0 || p.y > H);
        t.offEl.hidden = !out; offscreen = null;
        if (out) {
            let dx = p.x - W / 2, dy = p.y - H / 2;
            if (p.behind) { dx = -dx; dy = -dy; }
            const m = 14, sx = (W / 2 - m) / Math.max(Math.abs(dx), 1e-6), sy = (H / 2 - m) / Math.max(Math.abs(dy), 1e-6), s = Math.min(sx, sy);
            offscreen = { x: W / 2 + dx * s, y: H / 2 + dy * s };
            t.offEl.style.left = offscreen.x + 'px'; t.offEl.style.top = offscreen.y + 'px';
            t.offArrow.style.transform = 'rotate(' + (Math.atan2(dy, dx) / DEG + 90) + 'deg)';
        }
    }
    let offscreen = null;

    /* ---------- loop: one owner for the next frame (as Classic) ---------- */
    function frame(now) {
        raf = 0;
        if (!mounted || document.hidden || fatal) return;
        frameCount++;
        inFrame = true;
        try {
            let dt = (now - lastT) / 1000; lastT = now;
            if (!(dt >= 0)) dt = 0;
            sampleFrame(dt * 1000);
            if (!held) update(dt);
            draw();
        } finally { inFrame = false; }
        if (pendingRebuild) { pendingRebuild = false; rebuildScene(); }
        if (busy() && !raf && mounted && !document.hidden && !fatal) raf = requestAnimationFrame(frame);
    }
    /** frame intervals while animating; Auto steps down to Low once when a busy window is slow (median) */
    function sampleFrame(ms) {
        if (!(ms > 0 && ms < 250) || frameCount < 3) return;
        frameMs.push(ms); if (frameMs.length > 120) frameMs.shift();
        if (qualityPref !== 'auto' || autoLevel === 'low' || autoDowngraded || !(state === 'fly' || state === 'drag' || state === 'scored')) return;
        autoSamples.push(ms);
        if (autoSamples.length < AUTO_QUALITY.windowFrames) return;
        const slow = median(autoSamples) > AUTO_QUALITY.slowFrameMs; autoSamples = [];
        if (slow) { autoLevel = 'low'; autoDowngraded = true; pendingRebuild = true; }
    }
    /** a new renderer / scene at the current quality; the simulation, shot and result are untouched */
    function rebuildScene() {
        if (!three || !mounted) return;
        if (cac) cac.abort(); cac = null; listeners -= canvasListeners; canvasListeners = 0;   // before the forced context loss
        disposeScene();
        try { three = build(); }
        catch (e) { fatal = true; stopLoop(); try { hooks.onFatal && hooks.onFatal('start-failed'); } catch (err) {} return; }
        attachScene();
        layout(); applyCamera(); placeMarks();
        draw(); startLoop();
    }
    function startLoop() {
        if (inFrame || raf || !mounted || document.hidden || fatal) return;
        if (!busy()) { draw(); return; }
        lastT = performance.now();
        raf = requestAnimationFrame(frame);
    }
    function stopLoop() { if (raf) cancelAnimationFrame(raf); raf = 0; }

    /* ---------- input ---------- */
    /** the game view takes the keys: fullscreen, the court focused, or the last press was on it (page idle) */
    function gameActive() {
        if (!mounted || fatal) return false;
        if (screen.fullscreen) return true;
        const a = document.activeElement;
        if (a && a !== document.body && stage.contains(a)) return !textual(a);
        if ((!a || a === document.body) && lastPointerIn) {
            try { const r = stage.getBoundingClientRect(); return r.bottom > 0 && r.top < (window.innerHeight || 0) && r.width > 0; } catch (e) { return false; }
        }
        return false;
    }
    const dialogOpen = () => { try { return !!document.querySelector('dialog[open], [role="dialog"]:not([hidden]):not([aria-hidden="true"])'); } catch (e) { return false; } };
    /** Free View camera gesture (touch): one pointer looks, two pointers pan + pinch; right mouse (fullscreen) looks */
    function camMove(e) {
        if (!fv) return;
        const prev = camPtrs.get(e.pointerId), now = { x: e.clientX, y: e.clientY };
        if (camPtrs.size >= 2) {
            const ids = [...camPtrs.keys()], other = camPtrs.get(ids[0] === e.pointerId ? ids[1] : ids[0]);
            const d0 = Math.hypot(prev.x - other.x, prev.y - other.y), d1 = Math.hypot(now.x - other.x, now.y - other.y);
            const rect = three.canvas.getBoundingClientRect();
            fv.pan((now.x - prev.x) / 2, (now.y - prev.y) / 2, rect.height, three.camera.fov);
            fv.dolly((d1 - d0) * 0.02);
        } else if (camGesture === 'pan') {
            const rect = three.canvas.getBoundingClientRect();
            fv.pan(now.x - prev.x, now.y - prev.y, rect.height, three.camera.fov);
        } else fv.rotate(now.x - prev.x, now.y - prev.y);
        camPtrs.set(e.pointerId, now);
        draw();
    }
    let cancels = 0;
    /* Phase 18 / 19: cancelling. Before the ball leaves the hands: Esc, a fullscreen exit, losing the focus, the page
       hidden. Nothing is released, counted, said or scored; the body blends back to the dribble with the ball. */
    function cancelShot(why) {
        const at = attempt;
        if (!at || at.fired || at.prank) return false;
        endAttempt(); lockedStyle = null;
        setState(hooks.canAim() ? 'aim' : 'idle'); paintStyle();
        cancels++;
        trace('shot cancelled (' + why + ')');
        screen.toast('Shot cancelled');
        hooks.status('Shot cancelled. Take your time.');
        startLoop(); draw();
        return true;
    }
    function escapeCancel() { if (attempt && !attempt.fired) cancelShot('escape'); }
    function listen(target, type, fn, opts) { target.addEventListener(type, fn, { ...(opts || {}), signal: ac.signal }); listeners++; }

    function canvasListen(target, type, fn, opts) { target.addEventListener(type, fn, { ...(opts || {}), signal: cac.signal }); listeners++; canvasListeners++; }
    /** put the current scene's canvas and overlays in the stage and listen to them (mount and quality rebuilds) */
    function attachScene() {
        screen.gl.appendChild(three.canvas); screen.root.firstChild.appendChild(three.arc);
        for (const e of [three.chip, three.label, three.bannerEl, three.offEl]) screen.hud.appendChild(e);
        cac = new AbortController();
        const cv = three.canvas, listen = canvasListen;
        listen(cv, 'webglcontextlost', e => {
            e.preventDefault(); fatal = true; stopLoop();
            try { hooks.onFatal && hooks.onFatal('context-lost'); } catch (err) {}
        });
        listen(cv, 'pointerdown', e => {
            if (!W) return;
            lastPointerIn = true;
            try { if (document.activeElement !== stage && !stage.contains(document.activeElement)) stage.focus({ preventScroll: true }); } catch (err) {}
            const mouse = e.pointerType === 'mouse';
            // Phase 19: no shooting with the mouse (Space shoots); the right button looks around in fullscreen
            if (mouse) {
                if (e.button === 2 && fsCam && fv) {
                    e.preventDefault(); try { cv.setPointerCapture(e.pointerId); } catch (err) {}
                    camPtrs.set(e.pointerId, { x: e.clientX, y: e.clientY }); camGesture = 'look'; trace('down right: camera look');
                } else if (e.button === 0) trace('left click: no shot (hold Space to shoot)');
                return;
            }
            if (freeTouch && fv) {                                     // touch Free View: the court moves the camera
                e.preventDefault();
                try { cv.setPointerCapture(e.pointerId); } catch (err) {}
                camPtrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
                camGesture = camPtrs.size >= 2 ? 'touch2' : 'look';
            }
        });
        listen(cv, 'pointermove', e => { if (camPtrs.has(e.pointerId)) { e.preventDefault(); camMove(e); } });
        const camEnd = e => { if (camPtrs.delete(e.pointerId)) { camGesture = camPtrs.size ? 'look' : null; } };
        listen(cv, 'pointerup', camEnd);
        listen(cv, 'pointercancel', camEnd);
        listen(cv, 'lostpointercapture', camEnd);
        listen(cv, 'contextmenu', e => { if (fsCam || freeTouch) e.preventDefault(); });   // right-drag looks (fullscreen camera)
        listen(cv, 'wheel', e => {
            if (fsCam && fv) {                                          // Phase 18: eased zoom, Shift = height
                e.preventDefault();
                const d = e.deltaY || e.deltaX;                         // Shift+wheel arrives as a horizontal wheel on some systems
                if (!d) return;
                if (e.shiftKey) fv.climb((d < 0 ? 1 : -1) * FREE_VIEW.heightStep); else fv.zoom((d < 0 ? 1 : -1) * FREE_VIEW.wheelStep);
                startLoop(); return;
            }
            if (freeTouch && fv) { e.preventDefault(); fv.dolly((e.deltaY < 0 ? 1 : -1) * FREE_VIEW.wheelStep); draw(); }
        }, { passive: false });
    }
    const MOVE_CODES = { KeyW: 'w', KeyA: 'a', KeyS: 's', KeyD: 'd' };
    const CAM_CODES = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right', KeyQ: 'q', KeyE: 'e' };
    function clearKeys() { moveKeys.clear(); camKeys.clear(); if (fv) fv.halt(); }
    function onKeyDown(e) {
        if (e.ctrlKey || e.metaKey || e.altKey) return;
        if (!gameActive() || typing(e) || dialogOpen()) return;
        const code = e.code, k = (e.key || '').toLowerCase();
        if (k === 'escape') return;                                     // the screen's capture listener cancels (never preventDefault: fullscreen exit stays native)
        if ((code === 'Space' || e.key === ' ' || e.key === 'Enter') && onButton(e)) return;   // the button's own key
        if (code === 'Space' || e.key === ' ') {
            e.preventDefault();                                         // never scroll the page from the game view
            if (!e.repeat) pressShot(e.timeStamp, { from: 'space' });
            return;
        }
        if (e.key === 'Enter') { if (!e.repeat && hooks.keyShoot()) e.preventDefault(); return; }
        if (e.key === 'Shift') { moveKeys.add('shift'); return; }
        const mk = MOVE_CODES[code] || (/^[wasd]$/.test(k) ? k : null);
        if (mk) { e.preventDefault(); if (!moveKeys.has(mk)) { moveKeys.add(mk); startLoop(); } return; }
        const ck = CAM_CODES[code];
        if (ck) {
            if (ck === 'up' || ck === 'down' || ck === 'left' || ck === 'right') e.preventDefault();   // the page never scrolls
            if (fsCam && !camKeys.has(ck)) { camKeys.add(ck); startLoop(); }
            return;
        }
        if ((code === 'KeyG' || k === 'g') && !e.repeat) { if (styleOffered()) { setShotStyle(shotStyle === 'fadeaway' ? 'normal' : 'fadeaway'); screen.toast(shotStyle === 'fadeaway' ? 'Fadeaway on' : 'Fadeaway off', 900); } return; }
        if ((code === 'KeyR' || k === 'r') && !e.repeat) { toShooter(); return; }
    }
    function onKeyUp(e) {
        const code = e.code, k = (e.key || '').toLowerCase();
        if (code === 'Space' || e.key === ' ') { if (attempt && !attempt.ev) { e.preventDefault(); releaseShot(e.timeStamp); } return; }
        if (e.key === 'Shift') { moveKeys.delete('shift'); return; }
        const mk = MOVE_CODES[code] || (/^[wasd]$/.test(k) ? k : null);
        if (mk) { moveKeys.delete(mk); return; }
        const ck = CAM_CODES[code]; if (ck) camKeys.delete(ck);
    }
    /** focus lost / page hidden: no key stays down; a shot not yet released is cancelled (never fired blind) */
    function focusLost(why) {
        clearKeys(); camPtrs.clear(); camGesture = null; touch.reset();
        if (attempt && !attempt.fired && !attempt.prank && !attempt.auto) cancelShot(why);
    }
    function mount() {
        if (mounted) return;
        screen.mount();
        try { three = build(); }                           // throws when WebGL2 cannot start: the controller falls back
        catch (e) { screen.unmount(); throw e; }
        mounted = true; fatal = false; ac = new AbortController(); listeners = 0; canvasListeners = 0;
        if (canvas2d) canvas2d.style.display = 'none';
        fsCam = false; freeTouch = false; spotDirty = true;
        placePlayer(pos.spot, false);
        fv = createFreeView(followPose()); camMode = 'follow'; lastFollow = { x: loco.x, z: loco.z };
        paintCameraMode();
        stage.classList.add('court-3d');
        if (!stage.hasAttribute('tabindex')) stage.setAttribute('tabindex', '0');
        try { for (const part of (hooks.screenParts ? hooks.screenParts() : [])) screen.adopt(part.el, part.slot); } catch (e) {}
        attachScene();
        paintSession();
        paintHint(); paintDebug();
        startModel();
        startShooter();
        // a button clicked with the mouse / a finger gives the focus back to the game (Space must not press it again);
        // keyboard users keep their place (a keyboard click has detail 0)
        listen(screen.root, 'click', e => {
            const b = e.target && e.target.closest && e.target.closest('button');
            if (b && e.detail > 0 && screen.root.contains(b)) { try { b.blur(); stage.focus({ preventScroll: true }); } catch (err) {} }
        });
        listen(document, 'keydown', onKeyDown);
        listen(document, 'keyup', onKeyUp);
        listen(document, 'pointerdown', e => { lastPointerIn = !!(e.target && stage.contains(e.target)); }, { capture: true });
        listen(document, 'visibilitychange', () => { focusLost('hidden'); if (document.hidden) stopLoop(); else { draw(); startLoop(); } });
        listen(window, 'blur', () => focusLost('blur'));
        // a resize / rotation is a cut: the shot in progress goes on
        if (window.ResizeObserver) { ro = new ResizeObserver(onResize); ro.observe(screen.gl); listeners++; }
        else listen(window, 'resize', onResize);
        layout(); placeMarks();
        startLoop(); draw();
    }
    /** a resize, rotation or fullscreen change: new size, projection; the shot goes on */
    function onResize() {
        if (!mounted) return;
        if (layout()) { draw(); startLoop(); }
    }
    function disposeScene() {
        if (!three) return;
        if (prankFx) { prankFx.dispose(); prankFx = null; }            // Phase 18: its pool lives in this scene
        const t = three; three = null;
        t.scene.traverse(o => {
            if (o.geometry) o.geometry.dispose();
            const mats = o.material ? (Array.isArray(o.material) ? o.material : [o.material]) : [];
            for (const m of mats) { if (m.map) m.map.dispose(); if (m.bumpMap) m.bumpMap.dispose(); m.dispose(); }
            if (o.isInstancedMesh) o.dispose();
        });
        for (const x of t.tex.list) x.dispose();                                    // the unused floor grain too
        t.renderer.renderLists.dispose();
        t.renderer.dispose();
        try { t.renderer.forceContextLoss(); } catch (e) {}
        for (const el of [t.canvas, t.arc, t.chip, t.label, t.bannerEl, t.offEl]) if (el.parentNode) el.parentNode.removeChild(el);
    }
    function dispose() {
        if (!mounted) return;
        mounted = false; stopLoop();
        clearKeys(); camPtrs.clear(); camGesture = null; freeTouch = false; screen.setFreeView(false);
        endAttempt(); meter.hide(); meter.clearFeedback(); touch.setShown(false);
        lc.resolveNow('cancelled'); currentRelease = -1;     // nothing of this court can report after it is gone
        if (cac) cac.abort(); cac = null; canvasListeners = 0;
        if (ac) ac.abort(); ac = null;                      // listeners first: the forced context loss must not report
        if (ro) ro.disconnect(); ro = null;
        listeners = 0;
        disposeScene();
        if (modelAc) { modelAc.abort(); modelAc = null; }   // leaving while the model loads: nothing arrives later
        gltf = null; if (modelState !== 'error') modelState = 'idle';   // the parsed model is freed with the court
        if (shooterAc) { shooterAc.abort(); shooterAc = null; }
        if (player) { player.dispose(); player = null; }
        abortPrank('closed'); roo.dispose(); if (prankFx) { prankFx.dispose(); prankFx = null; }
        if (shooterState !== 'error') shooterState = 'idle';
        fv = null;
        screen.setCredit(null);
        screen.setLoading(null);
        screen.unmount();                                   // exits only a fullscreen it entered; page controls go back
        stage.classList.remove('court-3d', 'dragging');
        if (canvas2d) canvas2d.style.display = '';
    }

    /* ---------- test hook helpers (canvas px of the 3D canvas) ---------- */
    function testLayout() {
        const a = anchor();
        return { W, H, R: ballRadiusPx(), S: a, K: NaN, maxPull: 0, positionId: pos.id, difficultyId, renderer: '3d', arcDeg: NaN, solvedArcDeg: solution().angleDeg };
    }
    /** a whole shot from the current place with a given timing (tests): press, advance, let go offsetMs from ideal */
    function debugShot(o = {}) {
        if (o.style) setShotStyle(o.style);
        const ok = pressShot(0, { from: 'debug', auto: o.auto === true });
        if (!ok || !attempt) return null;
        const at = attempt, plan = at.plan, step = o.dt || 1 / 60;
        const tUp = o.overcharge ? Infinity : plan.tIdeal + (Number(o.offsetMs) || 0) / 1000;
        if (!at.auto && !at.prank) {
            let guard = 0;
            while (attempt === at && !at.ev && guard++ < 2000) {
                if (at.clock.t + step >= tUp) { update(Math.max(0, tUp - at.clock.t)); if (attempt === at && !at.ev) applyRelease(at, tUp, 'debug'); break; }
                update(step);
            }
        }
        if (o.untilRelease !== false) { let guard = 0; while (attempt === at && !at.fired && guard++ < 2000) update(step); }
        draw();
        return attemptInfo(at);
    }
    function attemptInfo(at) {
        if (!at) return null;
        return { id: at.id, anim: at.plan.anim, category: at.zone.category, zoneId: at.zone.zoneId, distance: at.zone.distance, gait: at.plan.gait,
                 windowMs: at.plan.windowMs, tIdeal: at.plan.tIdeal, tFill: at.plan.tFill, fade: at.plan.fade, turn: at.plan.turn,
                 ev: at.ev ? { ...at.ev } : null, fired: at.fired, firedAt: at.clock.firedAt, a: at.clock.a, t: at.clock.t, auto: at.auto,
                 releaseId: at.releaseId, point: at.point, takeoff: at.takeoff, spot: at.spot, error: at.error, style: at.style, prank: at.prank };
    }
    let lastAttempt = null;
    const trackAttempt = () => { if (attempt) lastAttempt = attempt; };

    return {
        renderer: '3d', threeRevision: THREE.REVISION,
        mount, dispose, reset, autoThrow, layout,
        get state() { return state; },
        get mounted() { return mounted; },
        get looping() { return raf !== 0; },
        get frames() { return frameCount; },
        get listeners() { return listeners; },
        get releaseId() { return currentRelease; },
        get position() { return pos; },
        get shotPosition() { return shotPos; },
        get difficulty() { return difficultyId; },
        get aimCorrection() { return aimCorrection; },
        aimBar: null,
        aimNow() { return null; },
        get canvas() { return three ? three.canvas : null; },
        get arc() { return NaN; }, setArc() {},
        lifecycle: lc, preview,
        setPosition(id) { const p = getPosition(id); if (!p || p === pos) return; pos = p; spotDirty = true; paintStyle(); if (moving) makeHoop(); if (state === 'idle' || state === 'aim' || state === 'drag' || state === 'windup') reset(); else placeMarks(); },
        setDifficulty(id) { difficultyId = getDifficulty(id).id; draw(); },
        setAimCorrection(on) { aimCorrection = on === true; draw(); },
        /** Phase 18 / 19: "Show Shot Power Meter" (the timing and the shot are the same either way) */
        setPowerMeter(on) { meter.setEnabled(on !== false); draw(); },
        get powerMeterShown() { return meter.enabled; },
        get meter() { return meter.info; },
        /** Phase 12: no colour themes in 3D (one evening scene); kept so an old caller cannot break the court */
        setTheme() {},
        get theme() { return null; },
        get fullscreen() { return screen.fullscreen; },
        enterFullscreen: () => screen.enterFullscreen(),
        exitFullscreen: () => screen.exitFullscreen(),
        get screen() { return screen; },
        get shooterRig() { return player; },
        get playerRig() { return player; },
        shooterTrace() { return []; },
        shooterInfo() {
            const s = player;
            const out = { state: shooterState, error: shooterError, url: shooterUrl || SHOOTER_URL, bytes: shooterBytes, loads: shooterLoads,
                          inScene: !!(s && three && s.group.parent === three.scene), visible: !!(s && s.group.visible),
                          credit: !!(screen.creditEl && !screen.creditEl.hidden), category: shotPos.category,
                          style: { chosen: shotStyle, locked: lockedStyle, offered: styleOffered() } };
            if (s) {
                const p = n => { const v = s.boneWorld(n); return v ? { x: v.x, y: v.y, z: v.z } : null; };
                const b = ballWorld();
                out.rigState = s.state; out.dribble = s.dribble; out.shot = s.shotInfo; out.hasBall = s.hasBall;
                out.ball = { x: b.x, y: b.y, z: b.z };
                out.handR = p('hand_R'); out.handL = p('hand_L'); out.head = p('head'); out.hips = p('hips');
                out.toeR = p('toe_R'); out.toeL = p('toe_L'); out.footR = p('foot_R'); out.footL = p('foot_L');
                out.group = { x: s.group.position.x, z: s.group.position.z, heading: s.group.rotation.y };
            }
            return out;
        },
        /** Phase 19: the player (locomotion, rig state) */
        playerInfo() {
            return { x: loco.x, z: loco.z, heading: loco.heading, speed: loco.speed, velocity: loco.velocity, gait: loco.state,
                     state: attempt ? (player ? player.state : shotState(attempt.plan, attempt.clock.a)) : (player ? player.state : loco.state),
                     keys: [...moveKeys], hasBall: attempt ? !attempt.fired : holds(), rig: !!player,
                     ballReturning: !!ret, ready: state === 'aim' && !ret && !attempt && !prank && !hooks.ballInNet() };
        },
        placePlayer(x, z, h) { loco.place({ x, z }, h); const d = { x: loco.x - lastFollow.x, z: loco.z - lastFollow.z }; if (fv && camMode === 'follow') fv.translate(d.x, 0, d.z); lastFollow = { x: loco.x, z: loco.z }; draw(); startLoop(); return { x: loco.x, z: loco.z }; },
        /** tests: hold movement keys / the stick as if pressed ({x, y} or a Set-like list) */
        setMoveKeys(list) { moveKeys.clear(); for (const k of list || []) moveKeys.add(k); startLoop(); },
        get attempt() { trackAttempt(); return attemptInfo(attempt); },
        get lastAttempt() { trackAttempt(); return attemptInfo(lastAttempt); },
        pressShot: (stamp, o) => { const r = pressShot(Number.isFinite(stamp) ? stamp : performance.now(), o); trackAttempt(); return r; },
        releaseShot: stamp => releaseShot(Number.isFinite(stamp) ? stamp : performance.now()),
        modelInfo() {
            return { state: modelState, error: modelError, url: modelUrl || COURT_MODEL_URL, bytes: modelBytes, loadMs: Math.round(modelMs), scale: MODEL_SCALE,
                     placed: three && three.modelInfo ? { ...three.modelInfo } : null, inScene: !!(three && three.model && three.model.parent),
                     plainFloor: three ? three.floor.visible : null, measured: three && three.model ? measureCourtModel(three.model) : null };
        },
        get session() { return { ...session }; },
        /** Phase 08: 'auto' | 'low' | 'high'; a different level rebuilds the renderer, never the simulation */
        setQuality(qp) {
            qualityPref = QUALITY_IDS.includes(qp) ? qp : DEFAULT_QUALITY;
            if (qualityPref !== 'auto') autoSamples = [];
            if (three && mounted && three.level !== levelNow()) { if (inFrame) pendingRebuild = true; else rebuildScene(); }
        },
        get quality() { return qualityPref; },
        get qualityLevel() { return three ? three.level : levelNow(); },
        /** diagnostics: frame intervals while animating, draw calls and GPU resources of the last frame */
        perf() {
            const i = three ? three.renderer.info : null;
            const sorted = frameMs.slice().sort((a, b) => a - b);
            return { level: three ? three.level : levelNow(), pixelRatio: three ? three.renderer.getPixelRatio() : 0,
                     antialias: three ? !!three.renderer.getContext().getContextAttributes().antialias : null,
                     frames: frameMs.length, medianMs: median(frameMs), p95Ms: sorted.length ? sorted[Math.floor(sorted.length * 0.95)] : 0,
                     calls: i ? i.render.calls : 0, triangles: i ? i.render.triangles : 0, points: i ? i.render.points : 0,
                     geometries: i ? i.memory.geometries : 0, textures: i ? i.memory.textures : 0, programs: i && i.programs ? i.programs.length : 0,
                     autoDowngraded, autoLevel };
        },
        resetFrameStats() { frameMs.length = 0; },
        celebrate() { if (!hooks.reduced()) pulse = 0; startLoop(); },
        setMovingHoop, instantShot,
        get moving() { return moving !== null; },
        hoopInfo() {
            const o = moving ? moving.offsetAt(hoopNow(), { x: 0, z: 0 }) : { x: 0, z: 0 };
            const rim = world.colliders.find(c => c.id === 'rim'), board = world.colliders.find(c => c.id === 'backboard');
            return { moving: !!moving, time: hoopNow(), offset: o, flying: !!flightTrack, drawnOffset: three ? { x: three.hoop.position.x, z: three.hoop.position.z } : null,
                     rimCentre: { x: rim.centre.x, z: rim.centre.z }, rimVelocity: { x: rim.velocity.x, z: rim.velocity.z },
                     boardMinX: board.min.x, netCentre: { x: net3d.centre.x, z: net3d.centre.z } };
        },
        movingSolutions() {
            const here = positionHere('normal');              // what shootVelocity would shoot from right now
            const fixed = solveFrom(here.point, here.position).velocity, fixedArrival = rimPlaneTime(here.point, fixed, world.params, releaseSpin);
            if (!moving) return { fixed, fixedArrival, moving: null, t0: hoopTime };
            const m = solveMovingShot(here.point, here.position, hoopTrack(moving, hoopTime), world.params, releaseSpin);
            return { fixed, fixedArrival, moving: m ? m.velocity : null, offset: m ? m.offset : null, t0: hoopTime, period: moving.period, amplitude: moving.amplitude };
        },
        /** tests: shoot this velocity from where the player stands (no motion) */
        shootVelocity(v) {
            if (state !== 'aim' || !hooks.canAim() || hooks.reduced() || attempt) return 0;
            const here = positionHere('normal'); shotPos = here.position; release = here.point;
            return shoot(v, { auto: false, assistUsed: false }, release);
        },
        get banner() { return banner ? banner.text : null; },
        pop() { pop = 0; startLoop(); },
        redraw: draw,
        ball: ballPx,
        anchor: () => { if (three && W) { draw(); } return state === 'aim' || state === 'idle' || state === 'drag' || state === 'windup' ? anchor() : { x: ballPx.x, y: ballPx.y }; },
        auto: () => { const here = positionHere('normal'); const v = makeFrom(here.point, here.position); return { vx: v.x, vy: v.y, vz: v.z }; },
        testLayout,
        trial() { return false; },
        perfectPull: () => ({ x: 0, y: 0 }),
        get contacts() { return contacts.slice(); },
        debug: {
            hold(on) { held = on === true; if (!held) startLoop(); },
            advance(dt) { let left = dt; while (left > 1e-9) { const h = Math.min(left, 1 / 60); update(h); left -= h; } draw(); return lc.state ? { t: lc.state.t, p: { ...lc.state.p } } : null; },
            drawnBall() { const b = ballWorld(); return { x: b.x, y: b.y, z: b.z }; },
            /** Phase 19: a whole timed shot ({ offsetMs, style, auto, overcharge, untilRelease }) */
            shot(o) { const r = debugShot(o); trackAttempt(); return r; },
            autoSample(ms, n) { const s = state; for (let i = 0; i < (n || 1); i++) { if (s === 'fly' || s === 'drag' || s === 'scored') sampleFrame(ms); } if (pendingRebuild && !inFrame) { pendingRebuild = false; rebuildScene(); } return { autoLevel, autoDowngraded }; }
        },
        /** dry run of a launch from where the player stands (fresh world, fixed hoop): result and contacts */
        probeLaunch(v) {
            const here = positionHere('normal');
            const t = createShotLifecycle({ world: createWorld(world.params, createCourtColliders({ walls: true })) });
            const cs = []; let res = null;
            t.on('ball:contact', e => cs.push({ surface: e.surface, t: e.t, point: e.point, normal: e.normal, speed: e.speed }));
            t.on('shot:result', q => { res = q; });
            t.release({ position: here.position, point: here.point, velocity: v, angularVelocity: releaseSpin(v) });
            for (let i = 0; i < 400 && !res; i++) t.frame(1 / 50);
            return { made: !!(res && res.made), kind: res && res.kind, contacts: cs };
        },
        probeVelocity(k) {
            const here = positionHere('normal'), v0 = makeFrom(here.point, here.position), v = { x: v0.x * k, y: v0.y * k, z: v0.z * k };
            const t = createShotLifecycle({ world: createWorld(world.params, createCourtColliders({ walls: true })) });
            const cs = []; let res = null;
            t.on('ball:contact', e => cs.push({ surface: e.surface, t: e.t, point: e.point, speed: e.speed }));
            t.on('shot:result', q => { res = q; });
            t.release({ position: here.position, point: here.point, velocity: v, angularVelocity: releaseSpin(v) });
            for (let i = 0; i < 400 && !res; i++) t.frame(1 / 50);
            return { made: !!(res && res.made), kind: res && res.kind, contacts: cs };
        },
        get freeView() { return fv ? { eye: fv.eye, yaw: fv.yaw, pitch: fv.pitch, mode: camMode } : null; },
        setFreeView(onOff) { setFreeView(onOff); },
        setShotStyle(st) { setShotStyle(st); },
        get shotStyle() { return { chosen: shotStyle, locked: lockedStyle, offered: styleOffered() }; },
        get prank() { return prank ? { id: prank.id, t: prank.t, from: prank.from, phase: prankPhase(prank.t, prank.rooFor).phase, burst: prank.burst,
                                        roo: roo.visible, audio: prank.audio, rooFor: prank.rooFor } : null; },
        get prankStats() { return { count: pranks, fxActive: !!(prankFx && prankFx.active), rooVisible: roo.visible, bubble: roo.bubble.textContent }; },
        get cameraMode() { return { fullscreen: fsCam, freeView: fsCam || freeTouch, by: fvBy, keys: [...camKeys], moving: !!(fv && fv.moving), touch: touchy(), mode: camMode }; },
        get cancels() { return cancels; },
        cancelShot(why) { return cancelShot(why || 'api'); },
        get windup() { const at = attempt; return at ? { id: at.id, t: at.clock.t, fired: at.fired, releaseTime: at.plan.release, tFire: at.clock.firedAt, releaseId: at.releaseId, point: at.point } : null; },
        setFreeViewPose(eye, target) { if (!fv) return false; fv.set({ eye, target }); camMode = 'free'; draw(); startLoop(); return true; },
        toShooter() { toShooter(); },
        refreshHint() { paintHint(); paintDebug(); },
        get inputLog() { return inputLog.slice(); },
        view: () => (fv ? { eye: fv.eye, target: fv.target(10), fovDeg: CAMERA3D.fov } : null),
        get touchControls() { return { shown: touch.shown, axis: { ...touch.axis }, pressed: touch.pressed }; },
        sceneInfo() {
            if (!three) return null;
            three.scene.updateMatrixWorld(true);
            const bb = new THREE.Box3().setFromObject(three.board), col = world.colliders.find(c => c.id === 'backboard');
            const bm = three.board.material;
            const info = three.renderer.info;
            return { geometries: info.memory.geometries, textures: info.memory.textures, calls: info.render.calls,
                     ballVisible: three.ball.visible, ball: { x: three.ball.position.x, y: three.ball.position.y, z: three.ball.position.z },
                     quaternion: { x: three.ball.quaternion.x, y: three.ball.quaternion.y, z: three.ball.quaternion.z, w: three.ball.quaternion.w },
                     camera: { x: three.camera.position.x, y: three.camera.position.y, z: three.camera.position.z, fov: three.camera.fov },
                     dots: three.dots.geometry.drawRange.count,
                     boardBox: { min: { ...bb.min }, max: { ...bb.max } }, boardCollider: { min: { ...col.min }, max: { ...col.max } },
                     boardMaterial: { transparent: bm.transparent, opacity: bm.opacity, depthWrite: bm.depthWrite, depthTest: bm.depthTest },
                     ballOnScreen: toScreen(three.ball.position, {}), rimOnScreen: toScreen(three.rim.getWorldPosition(new THREE.Vector3()), {}),
                     boardTopOnScreen: toScreen(new THREE.Vector3(BACKBOARD.max.x, BACKBOARD.max.y, 0).add(three.hoop.position), {}),
                     retryMark: null, spotMark: { x: three.spotMark.position.x, z: three.spotMark.position.z }, chip: '',
                     theme: null, quality: qualityPref, level: three.level, pixelRatio: three.renderer.getPixelRatio(),
                     clear: '#' + three.renderer.getClearColor(new THREE.Color()).getHexString(),
                     follow: { pitchDeg: 0, yawDeg: 0 }, offscreen: offscreen ? { ...offscreen } : null, camTween: false,
                     net: { cols: three.netSim.cols, rows: three.netSim.rows, step: three.netSim.step, maxSteps: three.netSim.maxSteps, strands: three.netSim.segA.length,
                            deviation: three.netSim.deviation(), hookError: three.netSim.hookError(), speed: three.netSim.energy(), touches: three.netSim.touches,
                            lowest: (() => { let m = Infinity; const X = three.netSim.positions; for (let i = 1; i < X.length; i += 3) m = Math.min(m, X[i]); return m; })() },
                     rimTilt: wobble.tilt, shadows: three.renderer.shadowMap.enabled, shadowMap: three.q.shadowMap,
                     ballMap: three.tex.ball.image ? [three.tex.ball.image.width, three.tex.ball.image.height] : null, ballBump: !!three.tex.ballBump,
                     viewEye: fv ? fv.eye : null, freeView: fsCam || freeTouch, player: { x: loco.x, z: loco.z },
                     W, H };
        }
    };
}
