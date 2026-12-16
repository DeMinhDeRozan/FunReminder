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
 * automatic faceaway and N/M + shot for a fadeaway. The left mouse button does not shoot. The camera follows the player; in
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
import { createCourtColliders, NET_MODEL } from '../core/colliders.js';
import { BALL, BACKBOARD, COURT, RIM } from '../core/courtSpec.js';
import { releaseSpin, solveMovingShot, rimPlaneTime } from '../core/assist.js';
import { hoopTrack, bindHoopWorld } from '../core/movingHoop.js';
import { createSolver, createPreview, rimDistance } from '../classic/aim.js';
import { PICKUP } from '../classic/court2d.js';
import { QUALITY_IDS, DEFAULT_QUALITY, AUTO_QUALITY, autoQuality } from '../core/themes.js';
import { createRimWobble } from './netSim.js';
import { createScreen3d } from './screen3d.js';
import { loadCourtModel, measureCourtModel, COURT_MODEL_URL, MODEL_SCALE } from './courtModel.js';
import { loadShooter, SHOOTER_URL } from './shooter3d.js';
import { createPlayerRig } from './playerRig.js';
import { inputVector, shotState } from './playerMotion.js';
import { meterWindow, meterFill } from './shotTiming.js';
import { MOVE } from './shotTuning.js';
import { buildScene, addModel, addPlayer } from './scene3d.js';
import { CAMERA3D, CAMERA_PRESETS, DEFAULT_CAMERA_PRESET, normalizeCameraPreset, stepCamera } from './camera3d.js';
import { createOccluderFader } from './cameraOcclusion.js';
import { createShotFlow } from './shotFlow3d.js';
import { createShotMeter } from './shotMeter.js';
import { createTouchControls } from './touchControls.js';
import { createPrankFx } from './prankFx.js';
import { createRooPeek } from './rooPeek.js';
import { prankPhase, PRANK_TIMES } from '../core/prankRules.js';

/** Visual only. Opus supplies world-space hand loads, Neon implements hang.
 * Keep fractional time for the next frame, so every load has the same 1/480 s step. */
export function advanceRim(wobble, load, dt, carry = 0) {
    const h = 1 / 480;
    let left = carry + Math.min(dt, 0.125);
    while (left >= h - 1e-12) {
        if (load != null) wobble.hang?.(load, h);
        wobble.step(h);
        left -= h;
    }
    return Math.max(0, left);
}

/** Phase 21 (D31): all control hints consolidated into one box toggled by "?" */
export const HINT3D = 'Move: WASD or Arrow keys · Shift to sprint\nShoot: hold Space, release in the green · Enter shoots for you\nFadeaway: hold N or M + Space · Faceaway: shoot facing away\nCancel: Esc before release';
/** Phase 21: touch screens */
export const HINT3D_TOUCH = 'Move: left stick (push all the way to sprint)\nShoot: hold SHOOT, release in the green';

export const THREE_VERSION = THREE.REVISION;
/** kept for old callers (Phase 07-18 pull aiming); Phase 19 shots have no pull */
export const AIM3D = Object.freeze({ yawMaxDeg: 12, wheelStepDeg: 1, keyStepDeg: 1 });
export { CAMERA3D, CAMERA_PRESETS };
const median = a => { const b = a.slice().sort((x, y) => x - y); return b.length ? b[b.length >> 1] : 0; };
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const DEG = Math.PI / 180;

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
export function createImmersiveCourt({ stage, canvas2d, hooks, firstReleaseId, quality, cameraPreset: initialCameraPreset, modelUrl, shooterUrl }) {
    const world = bindHoopWorld(createWorld(undefined, createCourtColliders({ walls: true })));
    const lc = createShotLifecycle({ world, firstReleaseId });
    const solveFrom = createSolver(world.params, releaseSpin);
    const preview = createPreview(world, releaseSpin);
    const net3d = world.colliders.find(c => c.id === 'net');

    let W = 0, H = 0;
    let resultSeen = 0, pulse = -1, pop = -1, banner = null, fatal = false;
    /* Phase 11: drawn rim wobble (court-level: survives quality rebuilds) and how long the net / rim keep simulating
       after the last disturbance (a ball near the basket, a rim hit). Graphics only. */
    const wobble = createRimWobble();
    let rimCarry = 0;
    let fxAwake = 0, fxSince = 0;
    const FX = Object.freeze({ awake: 1.2, cap: 6, calmSpeed: 0.03, near: 0.9 });
    let raf = 0, lastT = 0, mounted = false, ac = null, ro = null, listeners = 0, inFrame = false, frameCount = 0;
    /* Phase 12: the 3D screen (persistent across quality rebuilds and fullscreen; mounted / unmounted with the court) */
    const screen = createScreen3d(stage, {
        onBack: () => { try { hooks.backToClassic && hooks.backToClassic(); } catch (e) {} },
        onFullscreen: on => { onFullscreenCamera(on); try { hooks.fullscreenChange && hooks.fullscreenChange(on); } catch (e) {} },
        onEscape: () => escapeCancel(),
        onResize: () => onResize()
    });

    /* ---------- Phase 19 / 21: the player (free movement, the real rig) and preset camera ---------- */
    const fadeKeys = new Set();
    const moveKeys = new Set();                    // w a s d / arrows (+ shift) while the game view is active
    const CAMERA_STORAGE_KEY = 'hoop3dCamera';
    function readCameraPreset(explicit) {
        if (explicit !== undefined && explicit !== null) return normalizeCameraPreset(explicit);
        try { return normalizeCameraPreset(localStorage.getItem(CAMERA_STORAGE_KEY)); }
        catch (e) { return DEFAULT_CAMERA_PRESET; }
    }
    let cameraPreset = readCameraPreset(initialCameraPreset);
    let fv = null, detachedMode = 'follow';
    const touchy = () => { try { return !!(window.matchMedia && matchMedia('(pointer: coarse)').matches) || (navigator.maxTouchPoints > 0 && !(window.matchMedia && matchMedia('(pointer: fine)').matches)); } catch (e) { return false; } };
    function setCameraPreset(preset) {
        const next = normalizeCameraPreset(preset);
        cameraPreset = next;
        try { localStorage.setItem(CAMERA_STORAGE_KEY, next); } catch (e) {}
        if (fv) fv = stepCamera(fv, loco, { type: 'preset', preset: next, blend: hooks.reduced() ? 0 : 0.35, reducedMotion: hooks.reduced(), aspect: W && H ? W / H : 0 });
        trace('camera preset: ' + next);
        draw(); startLoop();
        return next;
    }
    function onFullscreenCamera(on) {
        moveKeys.clear(); fadeKeys.clear();
        if (fv) fv = stepCamera(fv, loco, { type: 'fullscreen', on });
        if (!on) {
            if (flow.attempt && !flow.attempt.fired && !flow.attempt.prank) cancelShot('fullscreen');
        }
        paintHint();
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
        onShootDown: (t, fade = false) => pressShot(t, { from: 'touch', fade }),
        onShootUp: t => releaseShot(t),
        onShootCancel: () => { if (flow.attempt && !flow.attempt.ev && !flow.attempt.fired) cancelShot('touch'); }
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
        debugEl.textContent = 'state ' + flow.state + ' · canAim ' + (() => { try { return !!hooks.canAim(); } catch (e) { return '?'; } })() + ' · reduced ' + (() => { try { return !!hooks.reduced(); } catch (e) { return '?'; } })()
            + '\nHUD shots ' + session.shots + ' made ' + session.made + (extra ? '\n' + extra : '') + '\n' + inputLog.join('\n');
    }
    /* Phase 13: the hint says what the keys do right now */
    function paintHint() {
        if (!screen) return;
        let t;
        try {
            const base = touch.shown ? (HINT3D_TOUCH + (touch.fadeButton ? '\nFadeaway: hold FADE, release in the green' : '')) : HINT3D;
            if (hooks.reduced()) t = 'Reduced motion: walk with WASD / Arrows · Have a go shoots (Space shots are off)\n' + base;
            else if (!hooks.canAim()) t = (hooks.aimBlockedHint ? hooks.aimBlockedHint() : 'The ball is not live yet') + '\n' + base;
            else if (flow.state === 'drag') t = 'Let go of Space in the green · Esc cancels\n' + base;
            else if (flow.state === 'windup' && flow.attempt && !flow.attempt.fired) t = 'Shooting… Esc cancels before the release\n' + base;
            else t = base;
        } catch (e) { t = null; }
        screen.setHint(t || HINT3D);
    }

    const flow = createShotFlow({
        world, lc, solveFrom, rigBall: new THREE.Vector3(), hooks, screen, trace, paintHint, startLoop, draw,
        // The flow supplies the active plan and its clock. The shell maps both to the HUD.
        meter: {
            start(plan) { meter.start(meterWindow(plan)); },
            set(plan, t) { meter.set(meterFill(plan, t)); },
            result(ev) { meter.result(ev); },
            hide() { meter.hide(); }
        },
        fadeHeld: () => fadeKeys.size > 0,
        moveInput, isHeld, placePlayer, placeMarks, ballWorld, rollPrank, startPrank, abortPrank,
        get player() { return player; },
        get hasScene() { return !!three; },
        get prank() { return prank; },
        stepBanner(fx) { if (banner) { banner.t += fx; if (banner.t > 1.6) banner = null; } },
        clearBanner() { banner = null; },
        clearCelebration() { pulse = -1; banner = null; },
        popBall() { pop = 0; }
    });
    const { loco, holds, holdPoint, hoopNow, solution, positionHere, makeFrom, setState,
            pressShot, releaseShot, applyRelease, cancelShot, endAttempt, autoThrow, instantShot,
            reset, setMovingHoop, styleOffered, fadeawayNow } = flow;

    /* ---------- lifecycle events (same contract as Classic) ---------- */
    lc.on('ball:contact', e => {
        if (e.releaseId !== flow.currentRelease) return;
        if (lc.state && e.normal) {                                    // diagnostics: where, when, which way, how fast
            const s = lc.state, n = e.normal;
            contacts.push({ releaseId: e.releaseId, surface: e.surface, kind: e.kind, t: e.t, point: e.point, normal: n,
                            vnIn: -e.speed, vnOut: s.v.x * n.x + s.v.y * n.y + s.v.z * n.z,
                            p: { x: s.p.x, y: s.p.y, z: s.p.z }, hoopTime: flow.flightTrack ? flow.flightTrack.t0 + e.t : flow.hoopTime });
            if (contacts.length > 40) contacts.shift();
        }
        if (e.surface === 'floor' && lc.state) {
            const spot = { x: lc.state.p.x, y: flow.pos.releaseHeight, z: lc.state.p.z };
            if (playable(spot)) flow.noteFloor(spot);
        }
        // Phase 11: a real rim impact (core contact point, normal, speed) kicks the drawn rim (moving basket offset removed)
        if (e.surface === 'rim' && e.kind === 'impact' && e.point && e.normal && !hooks.reduced()) {
            const o = flow.moving ? flow.moving.offsetAt(flow.flightTrack ? flow.flightTrack.t0 + e.t : flow.hoopTime, { x: 0, z: 0 }) : OFF;
            wobble.kick({ x: e.point.x - o.x, y: e.point.y, z: e.point.z - o.z }, e.normal, e.speed);
            fxAwake = FX.awake; fxSince = 0;
        }
        // Phase 11: contact sounds come from audio/hoopAudio.js (one source for every impact, both renderers)
    });
    lc.on('shot:result', p => {
        if (p.releaseId !== flow.currentRelease || resultSeen === p.releaseId) { trace('result #' + p.releaseId + ' ignored (current #' + flow.currentRelease + ')'); return; }
        resultSeen = p.releaseId;
        trace('result #' + p.releaseId + ' ' + (p.made ? 'made ' + p.kind : 'miss') + (p.reason ? ' (' + p.reason + ')' : ''));
        if (p.reason === 'superseded' || p.reason === 'cancelled') { try { hooks.onDropped && hooks.onDropped(p); } catch (e) {} return; }
        session.shots++; if (p.made) session.made++; if (p.made && p.kind === 'swish') session.swish++;
        paintSession();
        if (p.made) {
            setState('scored');
            if (!hooks.reduced()) pulse = 0;                                   // the net reacts to the ball itself (netSim)
            if (p.finish === 'dunk') banner = { text: 'Dunk!', t: 0 };
            else if (p.perfectSwish) banner = { text: 'Perfect Swish', t: 0 };
        } else flow.onMiss();
        hooks.onResult(p, { auto: flow.autoShot });
    });

    function playable(spot) {
        const b = COURT.bounds;
        return rimDistance(spot) >= PICKUP.minRimDistance && spot.x > BACKBOARD.max.x + 0.3 &&
               spot.x < b.maxX && spot.z > b.minZ && spot.z < b.maxZ;
    }

    function placePlayer(spot) {
        loco.place({ x: spot.x, z: spot.z });
        camReset();
        if (player) player.locomotion(0, { x: loco.x, z: loco.z, heading: loco.heading, speed: 0, hasBall: holds() });
    }

    /* Phase 18: Roo's prank (the overinflated ball). The controller rolls once per eligible manual attempt (Free Play,
       hooks.prankRoll); a prank replaces that attempt before anything is released: the ball inflates,
       bursts (immersive/prankFx.js), Roo peeks in with his line (immersive/rooPeek.js, hooks.prankAudio), then a fresh
       ball pops into the hands. Nothing is released, counted, said or scored. Phase 19: rolled when Space is pressed
       (the player gathers the ball and holds it while it swells). */
    let prank = null, prankFx = null, prankSeq = 0, pranks = 0;
    const roo = createRooPeek(screen.root, { reduced: () => hooks.reduced() });
    function rollPrank(streak) { try { return !!(hooks.prankRoll && hooks.prankRoll({ manual: true, streak, fadeaway: fadeawayNow() })); } catch (e) { return false; } }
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
            // The ball has gone. Roo's line can finish while the player moves.
            endAttempt();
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

    /* ---------- update ---------- */
    const dirScratch = { x: 0, z: 0, m: 0 };
    function moveInput() {
        if (touch.shown && touch.axis.m > MOVE.deadZone && (!moveKeys.size || (moveKeys.size === 1 && moveKeys.has('shift')))) {
            const a = touch.axis, v = inputVector(a.x, -a.y, camHeading());
            dirScratch.x = v.x; dirScratch.z = v.z; dirScratch.m = a.m;
            return { dir: dirScratch, sprint: a.m > MOVE.sprintStick, analog: true };
        }
        if (!moveKeys.size) return { dir: null, sprint: false, analog: false };
        const ix = (keyHeld('d', 'right') ? 1 : 0) - (keyHeld('a', 'left') ? 1 : 0), iy = (keyHeld('w', 'up') ? 1 : 0) - (keyHeld('s', 'down') ? 1 : 0);
        const v = inputVector(ix, iy, camHeading());
        dirScratch.x = v.x; dirScratch.z = v.z; dirScratch.m = v.m;
        return { dir: v.m > 0 ? dirScratch : null, sprint: moveKeys.has('shift'), analog: false };
    }
    /** the camera's horizontal look as a player heading (W walks that way) */
    function camHeading() { return fv ? Math.PI / 2 - fv.yaw : -Math.PI / 2; }
    function update(dt) {
        const fx = Math.min(dt, 0.1);
        const hits = player?.dribbleHits;
        flow.stepShot(dt);
        if (player && holds() && player.dribbleHits > hits) lc.dribble(player.lastDribbleHit.speed);
        stepHoopFx(dt);
        if (flow.state === 'prank' && prank) stepPrank(fx);
        if (prankFx && prankFx.active) prankFx.update(Math.min(dt, 0.05));
        flow.stepReturn(fx);
        if (pulse >= 0) { pulse += fx; if (pulse > 0.8) pulse = -1; }
        if (pop >= 0) { pop += fx; if (pop > 0.3) pop = -1; }
        updateCamera(fx);
        if (three) three.update(fx, { reduced: hooks.reduced(), camera: three.camera });
    }
    /** Phase 11: drawn net (fixed steps of its quality level, at most its step cap per frame) and rim wobble (1/480 s) */
    const fxOff = { x: 0, z: 0 };
    function stepHoopFx(dt) {
        if (!three) return;
        const t = three, o = flow.moving ? flow.moving.offsetAt(hoopNow(), fxOff) : OFF;
        if (hooks.reduced()) {                                       // nothing decorative moves: net and rim at rest
            rimCarry = 0;
            if (fxAwake > 0 || wobble.tilt !== 0 || t.netBall) { wobble.reset(); t.netSim.reset(0, o); fxAwake = 0; t.netBall = null; }
            return;
        }
        const flying = (flow.state === 'fly' || flow.state === 'scored') && lc.state;
        let b = null;
        if (flying) { const w = ballWorld(); b = { x: w.x, y: w.y, z: w.z }; }
        const near = b && Math.hypot(b.x - RIM.centre.x - o.x, b.y - (RIM.centre.y - NET_MODEL.depth / 2), b.z - RIM.centre.z - o.z) < FX.near;
        const load = player?.rimLoad;
        if (near || load) { fxAwake = FX.awake; fxSince = 0; }
        if (!(fxAwake > 0) && !flow.moving) { t.netBall = null; return; }
        rimCarry = advanceRim(wobble, load, dt, rimCarry);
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
    /* ---------- Phase 19 / 21 camera ---------- */
    function camReset() {
        if (fv) fv = stepCamera(fv, loco, { type: 'reset', preset: cameraPreset, aspect: W && H ? W / H : 0 });
    }
    const ballCamScratch = { x: 0, y: 0, z: 0 };
    function updateCamera(dt) {
        if (!fv) return;
        const head = player ? player.boneWorld('head', headScratch) || null : undefined;
        const bw = ballWorld();
        ballCamScratch.x = bw.x; ballCamScratch.y = bw.y; ballCamScratch.z = bw.z;
        const at = flow.attempt;
        const shot = at && at.plan.drive && !at.prank
            ? { anim: at.plan.anim, t: at.clock.a, end: at.plan.end, target: at.plan.drive.rim.centre, contact: at.plan.drive.contact } : undefined;
        fv = stepCamera(fv, { x: loco.x, z: loco.z, heading: loco.heading, head, ball: ballCamScratch, shot },
            { type: 'frame', preset: cameraPreset, reducedMotion: hooks.reduced(), aspect: W && H ? W / H : 0 }, dt);
    }
    const headScratch = new THREE.Vector3();
    function busy() {
        return flow.state === 'fly' || flow.state === 'scored' || flow.state === 'return' || flow.state === 'drag' || flow.state === 'windup' ||
               pulse >= 0 || pop >= 0 || banner !== null || (flow.moving !== null && !hooks.reduced()) ||
               !!(three && three.animating && !hooks.reduced()) ||
               fxAwake > 0 || (fv !== null && fv.moving) ||
               flow.state === 'prank' || (prankFx !== null && prankFx.active) ||
               flow.attempt !== null || flow.ret !== null || moveKeys.size > 0 || loco.speed > 0 || (touch.shown && touch.axis.m > 0) ||
               (player !== null && (player.blending || flow.state === 'aim'));        // the dribble never stops while the ball is live
    }

    /* ---------- scene ---------- */
    function build() {
        const level = levelNow();
        if (player) player.setCloth(level === 'high');
        return buildScene(level, { gltf, player, reduced: hooks.reduced() });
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
            if (three) { addModel(three, gltf); draw(); startLoop(); }
        }, e => {
            if (ac2 !== modelAc) return;
            modelAc = null;
            if (!mounted) { modelState = 'idle'; return; }
            modelState = 'error'; modelError = String(e && e.message || e);
            screen.setLoading('error', "The court model didn't load. Keep playing on the plain court, or go back to 2D.");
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
            if (three) addPlayer(three, player);
            player.setCloth(levelNow() === 'high');
            player.locomotion(0, { x: loco.x, z: loco.z, heading: loco.heading, speed: 0, hasBall: holds() });
            draw(); startLoop();
        }, e => {
            if (ac2 !== shooterAc) return;
            shooterAc = null;
            if (!mounted) { shooterState = 'idle'; return; }
            shooterState = 'error'; shooterError = String(e && e.message || e);
        });
    }
    function paintSession() {
        const pct = session.shots ? Math.round(100 * session.made / session.shots) : 0;
        screen.setStats('Shots ' + session.shots + '   ·   Made ' + session.made + ' (' + pct + '%)   ·   Swish ' + session.swish);
    }
    function placeMarks() {
        if (!three) return;
        three.spotMark.position.x = flow.pos.spot.x; three.spotMark.position.z = flow.pos.spot.z;
        three.retryMark.visible = false; three.chip.hidden = true;
    }
    function applyCamera() {
        if (!three || !fv) return;
        const cam = three.camera, e = fv.eye, t = fv.target;
        if (cam.fov !== fv.fovDeg) { cam.fov = fv.fovDeg; cam.updateProjectionMatrix(); }
        cam.position.set(e.x, e.y, e.z); cam.lookAt(t.x, t.y, t.z); cam.updateMatrixWorld();
        seeThrough();
    }
    /* Phase 21.1: poles and posts between the camera and the player fade (cameraOcclusion.js; visual only). The
       candidates are the scene's static, tall and thin meshes; the hoop (it can move), the ball and the rig are not. */
    const occluders = createOccluderFader(THREE);
    let occlScene = null, occlModel = null, occlT = 0, occlOn = true;
    const occlHead = new THREE.Vector3(), occlPts = [{ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, null];
    function seeThrough() {
        const t = three;
        if (occlScene !== t.scene || occlModel !== t.model) {
            occluders.collect([t.scene], [t.hoop, t.ball, player && player.group, t.spotMark, t.retryMark]);
            occlScene = t.scene; occlModel = t.model;
        }
        const head = player ? player.boneWorld('head', occlHead) : null;
        occlPts[0].x = head ? head.x : loco.x; occlPts[0].y = head ? head.y : 1.7; occlPts[0].z = head ? head.z : loco.z;
        occlPts[1].x = loco.x; occlPts[1].y = 0.9; occlPts[1].z = loco.z;
        occlPts[2] = ballWorld();
        const now = performance.now(), dt = occlT ? (now - occlT) / 1000 : 0; occlT = now;
        if (occlOn) occluders.update(t.camera.position, occlPts, dt, hooks.reduced()); else occluders.update(t.camera.position, [], 0, true);
    }
    function layout() {
        if (!three) return false;
        const w = screen.gl.clientWidth, h = screen.gl.clientHeight;
        if (!w || !h) return false;
        W = w; H = h;
        three.resize(W, H);
        three.camera.aspect = W / H; three.camera.updateProjectionMatrix();
        if (fv) fv = stepCamera(fv, loco, { type: 'resize', aspect: W / H });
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
        if ((flow.state === 'fly' || flow.state === 'scored') && lc.state) {
            const s = lc.state;
            scratch.x = s.pPrev.x + (s.p.x - s.pPrev.x) * flow.alpha; scratch.y = s.pPrev.y + (s.p.y - s.pPrev.y) * flow.alpha; scratch.z = s.pPrev.z + (s.p.z - s.pPrev.z) * flow.alpha;
            return scratch;
        }
        if (hooks.ballInNet() && flow.state === 'aim') {
            const o = flow.moving ? flow.moving.offsetAt(hoopNow(), OFF) : OFF;
            scratch.x = RIM.centre.x + o.x; scratch.y = RIM.centre.y - 0.22; scratch.z = RIM.centre.z + o.z; return scratch;
        }
        const h = holdPoint();
        if (flow.ret) {
            const u = Math.min(flow.ret.t, 1), e = 1 - Math.pow(1 - u, 3);
            scratch.x = flow.ret.from.x + (h.x - flow.ret.from.x) * e; scratch.y = flow.ret.from.y + (h.y - flow.ret.from.y) * e + 0.6 * Math.sin(Math.PI * u);
            scratch.z = flow.ret.from.z + (h.z - flow.ret.from.z) * e;
            return scratch;
        }
        scratch.x = h.x; scratch.y = h.y; scratch.z = h.z;
        return scratch;
    }
    const spinQ = new THREE.Quaternion(), spinAxis = new THREE.Vector3(1, 0, 0), meterPx = { x: 0, y: 0 };
    function draw() {
        if (!three || !mounted || !W) return;
        const t = three, o = flow.moving ? flow.moving.offsetAt(hoopNow(), OFF) : OFF;
        // Keep the rim clear during a drive, including the hold and landing. Status and alarms stay visible.
        screen.root.classList.toggle('h3-drive', !!flow.attempt?.plan.drive && !flow.attempt.prank);
        applyCamera();
        t.hoop.position.set(o.x, 0, o.z);
        const bw = ballWorld();
        t.ball.position.set(bw.x, bw.y, bw.z);
        if ((flow.state === 'fly' || flow.state === 'scored') && lc.state) { const q = lc.state.q; t.ball.quaternion.set(q.x, q.y, q.z, q.w); }
        else if (player && !hooks.reduced()) {                          // the dribble spins the ball forward
            spinAxis.set(Math.cos(loco.heading), 0, -Math.sin(loco.heading));
            t.ball.quaternion.copy(spinQ.setFromAxisAngle(spinAxis, player.ballSpin));
        }
        const sc = pop >= 0 ? 0.2 + 0.8 * (1 - Math.pow(1 - pop / 0.3, 2)) : 1;
        t.ball.scale.setScalar(sc);
        t.ball.visible = flow.state !== 'idle';
        if (flow.state === 'prank' && prank) {                 // Phase 18: the ball swells and trembles, then it is gone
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
        t.syncBallShadow(bw, t.ball.visible);
        t.rimPivot.rotation.z = -wobble.tilt;                        // + tilt = front edge down (about the board-side axis)
        drawNet(t);
        t.ring.material.opacity = pulse >= 0 ? 0.9 * (1 - pulse / 0.8) : 0;
        t.ring.scale.setScalar(pulse >= 0 ? 1 + pulse * 0.8 : 1);
        t.dots.geometry.setDrawRange(0, 0);
        t.render();
        // overlays (screen positions from the same camera)
        const p = toScreen(bw, ballPx);
        const label = hooks.label(), idle = hooks.idleText ? hooks.idleText() : null;
        const txt = flow.state === 'idle' ? (idle || '') : (label && flow.state !== 'scored' ? label : '');
        t.label.textContent = txt; t.label.hidden = !txt;
        if (txt) { t.label.style.left = (flow.state === 'idle' ? W / 2 : p.x) + 'px'; t.label.style.top = (flow.state === 'idle' ? H / 2 : p.y - ballRadiusPx() - 6) + 'px'; }
        t.bannerEl.textContent = banner ? banner.text : ''; t.bannerEl.hidden = !banner;
        if (player && (meter.info.shown || meter.info.feedbackShown)) {      // the meter beside the player
            const c = player.boneWorld('hips', headScratch); c.y += 0.25;
            const q = toScreen(c, meterPx), d = Math.max(1, three.camera.position.distanceTo(c));
            if (!q.behind) meter.place(q.x + clamp(260 / d, 40, 140), q.y, W, H);
        }
        t.arc.hidden = true; t.arc.style.display = 'none';           // Phase 19: no Arc control (the timing decides)
        const out = t.ball.visible && (flow.state === 'fly' || flow.state === 'scored') && (p.behind || p.x < 0 || p.x > W || p.y < 0 || p.y > H);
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
        if (qualityPref !== 'auto' || autoLevel === 'low' || autoDowngraded || !(flow.state === 'fly' || flow.state === 'drag' || flow.state === 'scored')) return;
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
    function escapeCancel() { if (flow.attempt && !flow.attempt.fired) cancelShot('escape'); }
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
            if (e.pointerType === 'mouse' && e.button === 0) trace('left click: no shot (hold Space to shoot)');
        });
    }
    const MOVE_CODES = {
        KeyW: 'w', KeyA: 'a', KeyS: 's', KeyD: 'd',
        ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right'
    };
    // 21.1: each physical key is held on its own (W and ArrowUp both walk forward; letting go of one keeps the other)
    const keyHeld = (a, b) => moveKeys.has(a) || moveKeys.has(b);
    function clearKeys() { fadeKeys.clear(); moveKeys.clear(); if (fv) fv = stepCamera(fv, loco, { type: 'halt' }); }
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
        if (code === 'KeyN' || code === 'KeyM' || k === 'n' || k === 'm') fadeKeys.add(code || k);
    }
    function onKeyUp(e) {
        const code = e.code, k = (e.key || '').toLowerCase();
        if (code === 'Space' || e.key === ' ') { if (flow.attempt && !flow.attempt.ev) { e.preventDefault(); releaseShot(e.timeStamp); } return; }
        fadeKeys.delete(code || k);
        if (e.key === 'Shift') { moveKeys.delete('shift'); return; }
        const mk = MOVE_CODES[code] || (/^[wasd]$/.test(k) ? k : null);
        if (mk) { moveKeys.delete(mk); return; }
    }
    /** focus lost / page hidden: no key stays down; a shot not yet released is cancelled (never fired blind) */
    function focusLost(why) {
        clearKeys(); touch.reset();
        if (!flow.attempt) loco.halt();
        if (flow.attempt && !flow.attempt.fired && !flow.attempt.prank && !flow.attempt.auto) cancelShot(why);
    }
    function mount() {
        if (mounted) return;
        screen.mount();
        try { three = build(); }                           // throws when WebGL2 cannot start: the controller falls back
        catch (e) { screen.unmount(); throw e; }
        mounted = true; fatal = false; ac = new AbortController(); listeners = 0; canvasListeners = 0;
        if (canvas2d) canvas2d.style.display = 'none';
        flow.mountPlayer();
        fv = stepCamera(null, loco, { type: 'reset', preset: cameraPreset, aspect: W && H ? W / H : 0 });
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
        listen(document, 'keyup', onKeyUp, { capture: true });
        listen(document, 'focusin', e => {
            // A chat field or dialog can take focus without blurring the window.
            if (moveKeys.size || fadeKeys.size) {
                if (typing(e) || !gameActive() || dialogOpen()) {
                    clearKeys();
                    if (!flow.attempt) loco.halt();
                }
            }
        });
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
        occluders.clear(); occlScene = occlModel = null; occlT = 0;
        if (player) t.scene.remove(player.group);   // the rig outlives a quality rebuild
        t.dispose();
        for (const el of [t.canvas, t.arc, t.chip, t.label, t.bannerEl, t.offEl]) if (el.parentNode) el.parentNode.removeChild(el);
    }
    function dispose() {
        if (!mounted) return;
        mounted = false; stopLoop();
        clearKeys();
        endAttempt(); meter.hide(); meter.clearFeedback(); touch.setShown(false);
        lc.resolveNow('cancelled'); flow.invalidateRelease();     // nothing of this court can report after it is gone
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
        detachedMode = fv.mode; fv = null;
        screen.setLoading(null);
        screen.unmount();                                   // exits only a fullscreen it entered; page controls go back
        stage.classList.remove('court-3d', 'dragging');
        if (canvas2d) canvas2d.style.display = '';
    }

    /* ---------- test hook helpers (canvas px of the 3D canvas) ---------- */
    function testLayout() {
        const a = anchor();
        return { W, H, R: ballRadiusPx(), S: a, K: NaN, maxPull: 0, positionId: flow.pos.id, difficultyId: flow.difficultyId, renderer: '3d', arcDeg: NaN, solvedArcDeg: solution().angleDeg };
    }
    /** a whole shot from the current place with a given timing (tests): press, advance, let go offsetMs from ideal */
    function debugShot(o = {}) {
        const ok = pressShot(0, { from: 'debug', auto: o.auto === true, fade: o.style ? o.style === 'fadeaway' : undefined });
        if (!ok || !flow.attempt) return null;
        const at = flow.attempt, plan = at.plan, step = o.dt || 1 / 60;
        const tUp = o.overcharge ? Infinity : plan.tIdeal + (Number(o.offsetMs) || 0) / 1000;
        if (!at.auto && !at.prank) {
            let guard = 0;
            while (flow.attempt === at && !at.ev && guard++ < 2000) {
                if (at.clock.t + step >= tUp) { update(Math.max(0, tUp - at.clock.t)); if (flow.attempt === at && !at.ev) applyRelease(at, tUp, 'debug'); break; }
                update(step);
            }
        }
        if (o.untilRelease !== false) { let guard = 0; while (flow.attempt === at && !at.fired && guard++ < 2000) update(step); }
        draw();
        return attemptInfo(at);
    }
    function attemptInfo(at) {
        if (!at) return null;
        return { id: at.id, anim: at.plan.anim, category: at.zone.category, zoneId: at.zone.zoneId, distance: at.zone.distance, gait: at.plan.gait,
                 windowMs: at.plan.windowMs, tIdeal: at.plan.tIdeal, tFill: at.plan.tFill, fade: at.plan.fade, face: at.plan.face, turn: at.plan.turn,
                 ev: at.ev ? { ...at.ev } : null, fired: at.fired, firedAt: at.clock.firedAt, a: at.clock.a, t: at.clock.t, auto: at.auto,
                 drive: at.plan.drive, contact: at.contact, releaseId: at.releaseId, point: at.point, takeoff: at.takeoff, spot: at.spot, error: at.error, style: at.style, prank: at.prank };
    }
    let lastAttempt = null;
    const trackAttempt = () => { if (flow.attempt) lastAttempt = flow.attempt; };

    return {
        renderer: '3d', threeRevision: THREE.REVISION,
        mount, dispose, reset, autoThrow, layout,
        get state() { return flow.state; },
        get mounted() { return mounted; },
        get looping() { return raf !== 0; },
        get frames() { return frameCount; },
        get listeners() { return listeners; },
        get releaseId() { return flow.currentRelease; },
        get position() { return flow.pos; },
        get shotPosition() { return flow.shotPos; },
        get difficulty() { return flow.difficultyId; },
        get aimCorrection() { return flow.aimCorrection; },
        aimBar: null,
        aimNow() { return null; },
        get canvas() { return three ? three.canvas : null; },
        get arc() { return NaN; }, setArc() {},
        lifecycle: lc, preview,
        setPosition: flow.setPosition, setDifficulty: flow.setDifficulty, setAimCorrection: flow.setAimCorrection,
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
                          credit: !!screen.creditsEl, category: flow.shotPos.category,
                          style: { chosen: flow.shotStyle, locked: flow.lockedStyle, offered: styleOffered() } };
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
                     state: flow.attempt ? (player ? player.state : shotState(flow.attempt.plan, flow.attempt.clock.a)) : (player ? player.state : loco.state),
                     keys: [...moveKeys], hasBall: flow.attempt ? !flow.attempt.fired : holds(), rig: !!player,
                     ballReturning: !!flow.ret, ready: flow.state === 'aim' && !flow.ret && !flow.attempt && !prank && !hooks.ballInNet() };
        },
        placePlayer(x, z, h) {
            loco.place({ x, z }, h);
            if (fv) fv = stepCamera(fv, loco, { type: 'place' });
            draw(); startLoop();
            return { x: loco.x, z: loco.z };
        },
        /** tests: hold movement keys / the stick as if pressed ({x, y} or a Set-like list) */
        setMoveKeys(list) { moveKeys.clear(); for (const k of list || []) moveKeys.add(k); startLoop(); },
        get attempt() { trackAttempt(); return attemptInfo(flow.attempt); },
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
        get moving() { return flow.moving !== null; },
        hoopInfo() {
            const o = flow.moving ? flow.moving.offsetAt(hoopNow(), { x: 0, z: 0 }) : { x: 0, z: 0 };
            const rim = world.colliders.find(c => c.id === 'rim'), board = world.colliders.find(c => c.id === 'backboard');
            return { moving: !!flow.moving, time: hoopNow(), offset: o, flying: !!flow.flightTrack, drawnOffset: three ? { x: three.hoop.position.x, z: three.hoop.position.z } : null,
                     rimCentre: { x: rim.centre.x, z: rim.centre.z }, rimVelocity: { x: rim.velocity.x, z: rim.velocity.z },
                     boardMinX: board.min.x, netCentre: { x: net3d.centre.x, z: net3d.centre.z } };
        },
        movingSolutions() {
            const here = positionHere('normal');              // what shootVelocity would shoot from right now
            const fixed = solveFrom(here.point, here.position).velocity, fixedArrival = rimPlaneTime(here.point, fixed, world.params, releaseSpin);
            if (!flow.moving) return { fixed, fixedArrival, moving: null, t0: flow.hoopTime };
            const m = solveMovingShot(here.point, here.position, hoopTrack(flow.moving, flow.hoopTime), world.params, releaseSpin);
            return { fixed, fixedArrival, moving: m ? m.velocity : null, offset: m ? m.offset : null, t0: flow.hoopTime, period: flow.moving.period, amplitude: flow.moving.amplitude };
        },
        shootVelocity: flow.shootVelocity,
        get banner() { return banner ? banner.text : null; },
        pop() { pop = 0; startLoop(); },
        redraw: draw,
        ball: ballPx,
        anchor: () => { if (three && W) { draw(); } return flow.state === 'aim' || flow.state === 'idle' || flow.state === 'drag' || flow.state === 'windup' ? anchor() : { x: ballPx.x, y: ballPx.y }; },
        auto: () => { const here = positionHere('normal'); const v = makeFrom(here.point, here.position); return { vx: v.x, vy: v.y, vz: v.z }; },
        testLayout,
        trial() { return false; },
        perfectPull: () => ({ x: 0, y: 0 }),
        get contacts() { return contacts.slice(); },
        debug: {
            hold(on) { held = on === true; if (!held) startLoop(); },
            /** Phase 21.1: the see-through poles (names of the candidates, and the ones faded now) */
            seeThrough(on) { occlOn = on !== false; draw(); return occlOn; },
            occluders(probe) {
                const out = { candidates: occluders.candidates, faded: occluders.faded };
                if (probe && three) {                                    // every mesh on the camera -> head line
                    const e = three.camera.position, hd = player ? player.boneWorld('head', new THREE.Vector3()) : new THREE.Vector3(loco.x, 1.7, loco.z);
                    const d = hd.clone().sub(e), len = d.length(), rc = new THREE.Raycaster(e.clone(), d.normalize(), 0, len);
                    out.eye = { x: +e.x.toFixed(2), y: +e.y.toFixed(2), z: +e.z.toFixed(2) };
                    rc.camera = three.camera;                            // sprites need it
                    if (Array.isArray(probe)) {                          // [[ndcX, ndcY], ...]: what each screen point sees
                        out.screen = probe.map(([nx, ny]) => { const r2 = new THREE.Raycaster(); r2.camera = three.camera; r2.setFromCamera(new THREE.Vector2(nx, ny), three.camera);
                            const h = r2.intersectObject(three.scene, true).filter(q => q.object.visible)[0];
                            if (!h) return null; const bb = new THREE.Box3().setFromObject(h.object), sz = bb.getSize(new THREE.Vector3());
                            return { at: [nx, ny], name: h.object.name || h.object.type, parent: h.object.parent && h.object.parent.name, dist: +h.distance.toFixed(2),
                                     size: sz.toArray().map(v => +v.toFixed(2)), min: bb.min.toArray().map(v => +v.toFixed(1)) }; });
                    }
                    out.hits = rc.intersectObject(three.scene, true).filter(h => h.object.visible).slice(0, 8)
                        .map(h => ({ name: h.object.name || h.object.type, dist: +h.distance.toFixed(2), skinned: !!h.object.isSkinnedMesh }));
                }
                return out;
            },
            advance(dt) { let left = dt; while (left > 1e-9) { const h = Math.min(left, 1 / 60); update(h); left -= h; } draw(); return lc.state ? { t: lc.state.t, p: { ...lc.state.p } } : null; },
            drawnBall() { const b = ballWorld(); return { x: b.x, y: b.y, z: b.z }; },
            /** Phase 19: a whole timed shot ({ offsetMs, style, auto, overcharge, untilRelease }) */
            shot(o) { const r = debugShot(o); trackAttempt(); return r; },
            autoSample(ms, n) { const s = flow.state; for (let i = 0; i < (n || 1); i++) { if (s === 'fly' || s === 'drag' || s === 'scored') sampleFrame(ms); } if (pendingRebuild && !inFrame) { pendingRebuild = false; rebuildScene(); } return { autoLevel, autoDowngraded }; }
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
        get cameraPreset() { return cameraPreset; },
        setCameraPreset(preset) { return setCameraPreset(preset); },
        get shotStyle() { return { chosen: flow.shotStyle, locked: flow.lockedStyle, offered: styleOffered() }; },
        get prank() { return prank ? { id: prank.id, t: prank.t, from: prank.from, phase: prankPhase(prank.t, prank.rooFor).phase, burst: prank.burst,
                                        roo: roo.visible, audio: prank.audio, rooFor: prank.rooFor } : null; },
        get prankStats() { return { count: pranks, fxActive: !!(prankFx && prankFx.active), rooVisible: roo.visible, bubble: roo.bubble.textContent }; },
        get cameraMode() { return { fullscreen: !!screen.fullscreen, moving: !!(fv && fv.moving), touch: touchy(), mode: fv ? fv.mode : detachedMode, preset: cameraPreset }; },
        get cancels() { return flow.cancels; },
        cancelShot(why) { return cancelShot(why || 'api'); },
        get windup() { const at = flow.attempt; return at ? { id: at.id, t: at.clock.t, fired: at.fired, releaseTime: at.plan.release, tFire: at.clock.firedAt, releaseId: at.releaseId, point: at.point } : null; },
        refreshHint() { paintHint(); paintDebug(); },
        get inputLog() { return inputLog.slice(); },
        view: () => (fv ? { eye: { ...fv.eye }, target: { ...fv.target }, fovDeg: fv.fovDeg } : null),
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
                     viewEye: fv ? { ...fv.eye } : null, cameraPreset, player: { x: loco.x, z: loco.z },
                     W, H };
        }
    };
}
