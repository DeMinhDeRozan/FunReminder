/**
 * Phase 19.5 · One shot flow per court. The shell owns the loop and lifecycle listeners.
 * stepShot(dt) advances the hoop, flight and player. stepReturn(fx) follows hoop and prank
 * effects in the same frame. The rig and scene can arrive or disappear between calls.
 */
import { getPosition, DEFAULT_POSITION_ID, dynamicPosition } from '../core/positions.js';
import { DEFAULT_DIFFICULTY, getDifficulty } from '../core/difficulty.js';
import { BALL, RELEASE_HEIGHTS } from '../core/courtSpec.js';
import { releaseSpin, solveMovingShot } from '../core/assist.js';
import { createMovingHoop, hoopTrack, restoreHoopWorld, MOVING_HOOP } from '../core/movingHoop.js';
import { shotPlane } from '../classic/view2d.js';
import { PICKUP } from '../classic/court2d.js';
import { clipForCategory } from './shooterMotion.js';
import { createLocomotion, headingToRim } from './playerMotion.js';
import { planDrive, planShot, createShotClock, evaluateRelease, chooseTurn, launchError } from './shotTiming.js';
import { classifyShot, faceAtPress } from './shotZone.js';
import { shotVelocity } from './shotError.js';
import { DRIVE, MOVE, FORM_F } from './shotTuning.js';

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

export function createShotFlow(deps) {
    const { world, lc, solveFrom, rigBall, hooks, screen, meter, trace, paintHint, startLoop, draw,
            moveInput, isHeld, placePlayer, placeMarks, ballWorld, rollPrank, startPrank, abortPrank } = deps;
    /* pos: the SELECTED spot (where the player is put by a spot change, a new mode, a mount). shotPos: where the
       current / last shot really came from (Phase 19: a position made at the takeoff, core/positions.js
       dynamicPosition, whose id is the registered spot of its zone for the stats). release: its hand point. */
    let pos = getPosition(DEFAULT_POSITION_ID), difficultyId = DEFAULT_DIFFICULTY, aimCorrection = false;
    let shotPos = pos, release = pos.release;
    let state = 'idle';
    let currentRelease = 0, autoShot = false, missT = -1, alpha = 0;
    // A mode-local run across spots, independent of the stored per-spot stats.
    let makeStreak = 0;
    lc.on('shot:result', p => {
        if (p.releaseId !== currentRelease || p.reason === 'cancelled' || p.reason === 'superseded') return;
        makeStreak = p.made ? makeStreak + 1 : 0;
    });
    let ret = null, lastFloorSpot = null;
    let moving = null, hoopTime = 0, hoopAcc = 0, flightTrack = null;
    const loco = createLocomotion({ x: pos.spot.x, z: pos.spot.z });
    let spotDirty = true;                          // the next reset() puts the player on the selected spot
    let attempt = null, attemptSeq = 0;            // the shot in progress (press -> release -> follow-through)
    const setState = s => { if (s !== state) { state = s; try { hooks.stateChange && hooks.stateChange(s); } catch (e) {} paintHint(); } };

    const solution = () => solveFrom(release, shotPos);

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
        makeStreak = 0;  // the controller calls this on every mode change
        lc.resolveNow('cancelled'); currentRelease = -1; flightTrack = null;
        if (on) { hoopTime = 0; hoopAcc = 0; makeHoop(); }
        else { moving = null; hoopTime = 0; restoreHoopWorld(world); }
        reset();
    }
    function makeFrom(point, p, search) {
        p = p || shotPos;
        if (moving) { const m = solveMovingShot(point, p, hoopTrack(moving, hoopTime), world.params, releaseSpin, search); if (m) return m.velocity; }
        return solveFrom(point, p).velocity;
    }
    function autoVelocity() { return makeFrom(release, shotPos); }

    /* ---------- Phase 19: the player's place, the ball in the hands ---------- */
    const holdScratch = { x: 0, y: 0, z: 0 };
    /** where the ball is held now: the rig's hands (dribble, shot), or a plain hold point when there is no rig */
    function holdPoint() {
        if (deps.player) { const b = deps.player.ballWorld(rigBall); holdScratch.x = b.x; holdScratch.y = b.y; holdScratch.z = b.z; return holdScratch; }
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
    const holds = () => state === 'aim' && !hooks.ballInNet() && !ret;

    // Held modifiers are sampled once. A key change in flight cannot change the plan.
    let lockedStyle = null;
    function styleOffered() { return !!deps.player && !hooks.reduced(); }
    function fadeHeld() { return !!deps.fadeHeld?.(); }
    function fadeawayNow() { return lockedStyle === 'fadeaway'; }

    /** which motion a category plays: Form F for every normal shot, the approved clips for Logo / Full Court, the
     *  procedural turnaround for a fadeaway (two, three; a fadeaway from the logo or beyond plays the long clip) */
    function animFor(category, style) {
        if (category === 'logo' || category === 'full_court') {
            const clip = clipForCategory(category);
            const m = deps.player && deps.player.meta && deps.player.meta.clips ? deps.player.meta.clips[clip] : null;
            if (deps.player && deps.player.clips[clip] && m) return { anim: 'clip', clip, release: m.releaseTime, duration: m.duration };
            return { anim: 'formF' };
        }
        return { anim: style === 'fadeaway' && deps.player ? 'fadeaway' : 'formF' };
    }
    /**
     * Space down (or the touch button, Enter / Shoot for me with auto): plan the shot from where the player is and
     * what the body is doing, start the motion. Returns true when an attempt started.
     */
    function pressShot(stamp, o = {}) {
        const auto = o.auto === true;
        if (attempt || deps.prank) return false;
        if (hooks.reduced() && !auto) { trace('press refused (reduced motion)'); try { hooks.refused && hooks.refused('reduced'); } catch (e) {} paintHint(); return false; }
        if (!hooks.canAim()) { trace('press refused (not live)'); try { hooks.refused && hooks.refused('not-live'); } catch (e) {} paintHint(); return false; }
        if (state !== 'aim' || ret) {
            trace('press refused (' + (ret ? 'the ball is coming back' : state) + ')');
            return false;
        }
        if (hooks.ballInNet()) return false;
        const spot = { x: loco.x, z: loco.z };
        const rim = moving ? moving.offsetAt(hoopTime) : { x: 0, z: 0 };
        const toB = Math.atan2(rim.x - spot.x, rim.z - spot.z);
        const eye = styleOffered() && deps.player.boneWorld('head');
        const combo = styleOffered() && (o.fade ?? fadeHeld());
        const face = eye && !combo ? faceAtPress(spot, eye, loco.heading, rim, loco.area) : null;
        const requested = combo ? 'fadeaway' : face ? 'faceaway' : 'normal';
        const zone = classifyShot(spot, { speed: loco.speed, style: requested });
        const a = requested === 'faceaway' ? { anim: 'faceaway' } : animFor(zone.category, requested);
        const style = a.anim === 'faceaway' || a.anim === 'fadeaway' ? a.anim : 'normal';
        const turn = a.anim === 'fadeaway' ? chooseTurn(loco.heading, toB, spot.z) : null;
        const assist = aimCorrection && difficultyId !== 'realistic';
        const options = { anim: a.anim, manual: !auto, speed: loco.speed, distance: zone.distance, category: zone.category, turn, face,
                          clipRelease: a.release, clipDuration: a.duration, difficultyId, assist };
        const drive = styleOffered() && planDrive(options, { ...spot, heading: loco.heading, speed: loco.speed },
            deps.player.measureDrive, moving && hoopTrack(moving, hoopTime));
        const plan = drive || planShot(options);
        const plain = assist && plan.anim !== 'dunk'
            ? planShot({ ...options, anim: plan.anim, distance: plan.distance, drive: plan.drive, assist: false }) : plan;
        lockedStyle = style;
        attempt = { id: ++attemptSeq, plan, plain, clock: createShotClock(plan), stamp: Number.isFinite(stamp) ? stamp : performance.now(),
                    wall: o.from !== 'debug',              // the meter follows the wall clock (event timestamps), not frame dt
                    zone, toB, spot, carrier: loco.velocity, takeoff: null, ev: null, fired: false, auto, from: o.from || 'key', anim: drive ? { anim: plan.anim } : a, prank: false,
                    releaseId: null, point: null, error: null, style, gait: plan.gait, speed0: loco.speed, h0: loco.heading };
        if (deps.player) {
            // 20B-2 handover: only the rig sees the stand-in. The meter, release and result keep plan.face.
            let motion = plan;
            if (plan.face && !deps.player.supportsFaceaway) {
                motion = { ...plan, anim: 'fadeaway', turn: plan.face.turn, fade: plan.face.timeline };
                trace('faceaway stand-in: turnaround fadeaway, lean ' + plan.face.lean + ' (' + plan.face.leanBy + ')');
            }
            deps.player.beginShot(motion, { x: loco.x, z: loco.z, heading: loco.heading, speed: loco.speed, toBasket: toB, clipName: a.clip,
                                     releaseTime: a.release, category: zone.category, distance: zone.distance, rim,
                                     brake: plan.fade && plan.fade.brake > 0 ? 1 : 0 });
        }
        trace('press #' + attempt.id + ' ' + plan.anim + ' ' + zone.category + ' ' + zone.distance.toFixed(2) + ' m, ' + plan.gait +
              ', window ' + plan.windowMs.toFixed(0) + ' ms' + (auto ? ' (auto)' : ''));
        // Phase 18: one prank roll per manual attempt, before anything is released (Enter / Shoot for me never roll)
        if (!auto && rollPrank(makeStreak)) { attempt.prank = true; startPrank('press'); return true; }
        if (auto) {
            if (plan.anim === 'dunk') deps.player.setDriveOutcome?.('make');
            attempt.clock.releaseAuto();
            setState('windup');
        }
        else {
            meter.start(plan);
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
        if (at.plan.anim === 'dunk') {
            at.rimOut = !at.ev.excellent || at.ev.overcharged || why === 'overcharge';
            deps.player.setDriveOutcome?.(at.rimOut ? 'rimOut' : 'make');
        }
        at.clock.release(at.ev.t);
        meter.set(at.plan, at.ev.t); meter.result(at.ev);
        trace('up #' + at.id + ' ' + at.ev.label + ' (' + (at.ev.offsetMs >= 0 ? '+' : '') + at.ev.offsetMs.toFixed(0) + ' ms of ±' + (at.plan.windowMs / 2).toFixed(0) + ')' + (why ? ' [' + why + ']' : ''));
        setState('windup');
    }
    /** Release at the hand. Dunks carry the animated velocity, throws use the timed solver. */
    function fireAttempt() {
        const at = attempt;
        at.fired = true; meter.hide();
        let P;
        if (deps.player) { const b = deps.player.ballWorld(rigBall); P = { x: b.x, y: b.y, z: b.z }; deps.player.markReleased(); }
        else P = standingRelease(at.zone.category);
        const spot = at.takeoff || { x: loco.x, z: loco.z };
        const zone = classifyShot(spot, { speed: at.speed0, style: at.style });
        const posNow = dynamicPosition(spot, zone.category, P, zone.zoneId);
        shotPos = posNow; release = posNow.release; at.zone = zone; at.point = P;
        const drive = at.plan.drive && deps.player.shotInfo.drive;
        if (drive) at.contact = drive.contact;
        if (at.plan.anim === 'dunk') {
            // The hand supplies the release point. Aim down at the outer shoulder
            // of the tube, leaving the rebound entirely to the contact solver.
            let velocity = at.contact.velocity;
            if (at.rimOut) {
                const rim = at.plan.drive.rim;
                const target = drive.rimOutBall;
                const dx = target.x - rim.centre.x, dz = target.z - rim.centre.z;
                const scale = rim.majorRadius / Math.hypot(dx, dz);
                const time = (target.y - rim.centre.y) / DRIVE.rimOutSpeed;
                velocity = { x: (rim.centre.x + dx * scale - P.x) / time, y: -DRIVE.rimOutSpeed,
                             z: (rim.centre.z + dz * scale - P.z) / time };
            }
            at.releaseId = shoot(velocity, { auto: at.auto, assistUsed: at.auto, finish: at.rimOut ? 'rim_out' : 'dunk' }, P);
            return;
        }
        const layup = at.plan.anim === 'layup';
        const make = layup ? makeFrom(P, { ...posNow, ...DRIVE.layupLaunch }, DRIVE.movingLayup) : makeFrom(P, posNow);
        const n = at.auto ? 0 : at.ev.n;
        const carrier = at.plan.face ? at.carrier : loco.velocity;
        const err = launchError(n, { style: at.style, lean: at.plan.face?.lean, turnSign: at.plan.turn ? at.plan.turn.sign : 1 });
        const sv = shotVelocity({ make, point: P, error: err, carrier, params: world.params, spin: releaseSpin });
        // Easy / assist: the wider window counts as assistance only when it made the difference
        const plainN = at.auto ? 0 : (at.ev.t - at.plain.tIdeal) / at.plain.half;
        const assistUsed = at.auto || (at.plan !== at.plain && Math.abs(plainN) > 1 && Math.abs(n) <= 1);
        at.error = { n, w: err.w, along: err.along, angleDeg: err.angleDeg, lateral: err.lateral, momentum: err.momentum,
                     speedFactor: sv.speedFactor, yawDeg: sv.yawDeg, carrier };
        at.releaseId = shoot(sv.velocity, { auto: at.auto, assistUsed, finish: layup ? 'layup' : undefined }, P);
        trace('release #' + at.releaseId + ' ' + zone.category + ' (' + posNow.id + ') from (' + P.x.toFixed(2) + ', ' + P.y.toFixed(2) + ', ' + P.z.toFixed(2) + ') at ' +
              at.clock.firedAt.toFixed(3) + ' s · n ' + n.toFixed(2) + (assistUsed && !at.auto ? ' assisted' : ''));
    }
    function shoot(velocity, meta, point) {
        const dunk = meta.finish === 'dunk' || meta.finish === 'rim_out';
        const angularVelocity = dunk ? { x: 0, y: 0, z: 0 } : releaseSpin(velocity);
        const hoop = moving ? hoopTrack(moving, hoopTime) : undefined;
        const style = dunk ? 'dunk' : meta.finish || (attempt?.plan.face ? 'face' : attempt?.plan.fade ? 'fade' : 'jump');
        const id = lc.release({ position: shotPos, point: point || release, velocity, angularVelocity,
                                style, finish: meta.finish, assistUsed: meta.assistUsed === true, hoop });
        flightTrack = hoop || null; hoopAcc = 0; deps.clearBanner();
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
        if (attempt.prank) lockedStyle = null;
        if (attempt.plan.drive && attempt.takeoff && !attempt.fired) lc.cancelTakeoff(attempt.id);
        // 21.1: a shot that ends with no movement input leaves the player standing (no leftover glide of any kind)
        if (((attempt.plan.drive || attempt.plan.face) && !attempt.prank) || !(moveInput().dir)) loco.halt();
        attempt = null; meter.hide();
        if (deps.player && deps.player.inShot) deps.player.endShot();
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
        if (hooks.reduced()) { ret = null; deps.popBall(); setState(hooks.canAim() ? 'aim' : 'idle'); }
        else { startReturn(from); setState('return'); startLoop(); }
        try { hooks.onRest({ onRack: true, missed: true }); } catch (e) {}
    }
    function startReturn(from) {
        const h = holdPoint(), d = Math.hypot(h.x - from.x, h.y - from.y, h.z - from.z);
        ret = { from: { x: from.x, y: from.y, z: from.z }, t: 0, dur: clamp(0.4 + d * 0.07, 0.4, 1.3) };
    }
    function reset() {
        const afterShot = state === 'fly' || state === 'scored' || state === 'return';
        const from = afterShot && deps.hasScene ? { ...ballWorld() } : null;
        lc.resolveNow('cancelled');
        if (flightTrack) endFlightClock();
        currentRelease = -1; missT = -1;
        endAttempt();                                  // a shot in progress is dropped (nothing was released)
        abortPrank('reset');                           // Phase 18: so is a prank (Roo leaves, the effect stops)
        meter.hide(); lockedStyle = null;
        deps.clearCelebration(); ret = null;
        if (spotDirty) { spotDirty = false; shotPos = pos; release = pos.release; placePlayer(pos.spot); placeMarks(); }
        setState(hooks.canAim() ? 'aim' : 'idle');
        // the ball flies back to the hands from where it was (a made shot under the basket) unless motion is reduced
        if (from && !hooks.reduced() && state === 'aim' && !hooks.ballInNet()) startReturn(from);
        startLoop(); draw();
    }

    let cancels = 0;
    /* Phase 18 / 19: cancelling. Before the ball leaves the hands: Esc, a fullscreen exit, losing the focus, the page
       hidden. Nothing is released, counted, said or scored; the body blends back to the dribble with the ball. */
    function cancelShot(why) {
        const at = attempt;
        if (!at || at.fired || at.prank) return false;
        endAttempt(); lockedStyle = null;
        setState(hooks.canAim() ? 'aim' : 'idle');
        cancels++;
        trace('shot cancelled (' + why + ')');
        screen.toast('Shot cancelled');
        hooks.status('Shot cancelled. Take your time.');
        startLoop(); draw();
        return true;
    }

    function stepPlayer(dt) {
        const at = attempt;
        if (at) {
            const plan = at.plan;
            if (!at.prank) {
                // the time held, from the same clock as the key events (a slow frame cannot make the meter lag behind
                // what the release will be judged on); the debug / test path uses the game clock
                const heldT = at.wall && !isHeld() ? (performance.now() - at.stamp) / 1000 : at.clock.t;
                // overcharge: Space still down when the indicator reaches the top
                if (!at.ev && !at.auto && (heldT >= plan.tFill || (plan.anim === 'dunk' && at.clock.t + dt >= plan.release))) {
                    applyRelease(at, plan.tFill, 'overcharge');
                }
                const r = at.clock.step(dt), a = at.clock.a;
                if (!at.fired && !at.ev && !at.auto) meter.set(plan, heldT);
                const takeoffAt = plan.drive?.takeoff ?? plan.face?.timeline.takeoff ?? plan.fade?.takeoff ??
                    (plan.anim === 'clip' ? plan.tIdeal * 0.8 : FORM_F.takeoff);
                if (!at.takeoff && a >= takeoffAt) {
                    at.takeoff = plan.drive ? plan.drive.takeoffAt : { x: loco.x, z: loco.z };
                    if (plan.drive) lc.takeoff(at.id, plan.anim);
                    if (attempt !== at) return;
                }
                // the body: Form F keeps the momentum and turns to the basket; the fadeaway brakes (running) and the
                // rig moves it (pivot, drift back); a long clip carries its own root motion
                // 21.1 (DeMinh: "after the shot the player moves by himself"): the jump keeps its momentum in the air,
                // but once the feet are down (takeoff + the longest air time) the glide stops fast instead of sliding
                if (plan.anim === 'formF') loco.step(dt, null, { locked: true, bleed: a < FORM_F.takeoff + FORM_F.airTime.deep + FORM_F.moveAir ? MOVE.shotGlideRate : MOVE.landBleed, face: a < FORM_F.takeoff ? at.toB : undefined });
                else if (plan.anim === 'fadeaway') { if (!deps.player || !deps.player.shotInfo.pivot) loco.step(dt, null, { locked: true, bleed: a < plan.fade.brake ? 9 : 4 }); }
                else if (plan.anim === 'clip' && a < 0.6) loco.step(dt, null, { locked: true, bleed: 6, face: at.toB });
                if (r.released) {
                    if (deps.player) {
                        deps.player.shotFrame(plan.release, 0, { x: loco.x, z: loco.z, heading: loco.heading });
                        if (plan.anim !== 'formF') loco.sync(deps.player.group.position.x, deps.player.group.position.z, deps.player.group.rotation.y);
                    }
                    if (!at.takeoff) at.takeoff = { x: loco.x, z: loco.z };
                    fireAttempt();
                    if (attempt !== at) return;
                }
                if (deps.player) {
                    deps.player.shotFrame(at.clock.a, dt, { x: loco.x, z: loco.z, heading: loco.heading });
                    if (plan.anim !== 'formF') loco.sync(deps.player.group.position.x, deps.player.group.position.z, deps.player.group.rotation.y);
                }
                // Keep the airborne shot intact. At ground contact stop carrying the
                // approach velocity and let live input interrupt the follow-through.
                const landed = at.fired && (deps.player?.landed ?? (a >= plan.release + 0.55));
                if (landed && !at.landed) { at.landed = true; loco.halt(); }
                if (a >= plan.end - 0.02 || (landed && moveInput().dir)) endAttempt();
            } else {                                                   // Roo's prank: the player gathers the ball and holds it
                if (at.clock.a < 0.3) at.clock.step(dt);
                loco.step(dt, null, { locked: true, bleed: 9 });
                if (deps.player) deps.player.shotFrame(Math.min(at.clock.a, 0.3), dt, { x: loco.x, z: loco.z, heading: loco.heading });
            }
            if (attempt) return;
        }
        const inp = moveInput();
        loco.step(dt, inp.dir, { sprint: inp.sprint, analog: inp.analog });
        if (deps.player) deps.player.locomotion(dt, { x: loco.x, z: loco.z, heading: loco.heading, speed: loco.speed, hasBall: holds() });
    }

    function stepShot(dt) {
        const fx = Math.min(dt, 0.1);
        if (moving && !hooks.reduced() && !flightTrack) {
            // A dunk leaves the hand partway through the contact frame. The
            // moving collider must reach that same instant, even at low FPS.
            const dunk = attempt?.plan.anim === 'dunk' && !attempt.prank && !attempt.fired;
            hoopAcc += dunk ? Math.min(fx, attempt.plan.release - attempt.clock.a) : Math.min(dt, 0.25);
            const n = Math.floor(hoopAcc / lc.stepper.dt + 1e-9);
            if (n > 0) { hoopTime += n * lc.stepper.dt; hoopAcc -= n * lc.stepper.dt; moving.pose(world, hoopTime); }
        }
        deps.stepBanner(fx);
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
    }
    function stepReturn(fx) {
        if (ret) {
            ret.t += fx / ret.dur;
            if (ret.t >= 1) {
                ret = null;
                if (state === 'return') setState(hooks.canAim() ? 'aim' : 'idle');   // a missed ball back in the hands
                else draw();
            }
        }
    }

    return {
        loco, holds, holdPoint, hoopNow, solution, positionHere, makeFrom,
        pressShot, releaseShot, applyRelease, cancelShot, endAttempt, autoThrow, instantShot, reset,
        setMovingHoop, styleOffered, fadeawayNow, stepShot, stepReturn, setState,
        get state() { return state; },
        get attempt() { return attempt; },
        get cancels() { return cancels; },
        get shotStyle() { return fadeHeld() ? 'fadeaway' : 'normal'; },
        get lockedStyle() { return lockedStyle; },
        get ret() { return ret; },
        get alpha() { return alpha; },
        get pos() { return pos; },
        get shotPos() { return shotPos; },
        get difficultyId() { return difficultyId; },
        get aimCorrection() { return aimCorrection; },
        get moving() { return moving; },
        get hoopTime() { return hoopTime; },
        get flightTrack() { return flightTrack; },
        get currentRelease() { return currentRelease; },
        get autoShot() { return autoShot; },
        noteFloor(spot) { lastFloorSpot = Object.freeze(spot); },
        onMiss() { missT = 0; },
        invalidateRelease() { currentRelease = -1; },
        mountPlayer() { spotDirty = true; placePlayer(pos.spot); },
        setPosition(id) { const p = getPosition(id); if (!p || p === pos) return; pos = p; spotDirty = true; if (moving) makeHoop(); if (state === 'idle' || state === 'aim' || state === 'drag' || state === 'windup') reset(); else placeMarks(); },
        setDifficulty(id) { difficultyId = getDifficulty(id).id; draw(); },
        setAimCorrection(on) { aimCorrection = on === true; draw(); },
        /** tests: shoot this velocity from where the player stands (no motion) */
        shootVelocity(v) {
            if (state !== 'aim' || !hooks.canAim() || hooks.reduced() || attempt) return 0;
            const here = positionHere('normal'); shotPos = here.position; release = here.point;
            return shoot(v, { auto: false, assistUsed: false }, release);
        },
    };
}
