/* FunReminder Basketball V2 · immersive/shotTiming.js (Phase 19). Pure: no DOM, no Three.js, no clock of its own.
 *
 * ONE timing model shared by the shot meter, the shooting animation and the physics:
 *
 *   planShot()     at the Space press: which motion, its natural release time tIdeal (seconds after the press at
 *                  normal speed), the green window (ms, from distance, style, speed, difficulty), when the meter is
 *                  full (tFill: holding that long is an overcharged, Very Late release) and the earliest believable
 *                  release (tMin). Running fadeaways include their braking step; walking / standing ones do not.
 *   createShotClock(plan)  the animation's own clock (s of motion). It runs at 1x; while Space is still held close to
 *                  the release pose it eases down (never frozen, never reaching the release); when Space comes up it
 *                  plays the rest at a bounded rate so the ball leaves the hands within ~0.03–0.14 s (late) or by
 *                  tMin (very early). The ball is released exactly once, when the clock reaches the release pose.
 *   evaluateRelease(plan, tRelease)  n = (tRelease − tIdeal) / (window / 2) from the input's timestamps (never frame
 *                  counts): |n| ≤ 1 is Excellent; the label; overcharged.
 *   launchError(n, ctx)  the continuous physical error of that release (miss along the aim at the rim plane, angle,
 *                  uncompensated body momentum, a fadeaway's lateral drift). The court turns it into a velocity with
 *                  the production solver from the real release point; the physics decides the result.
 */
import { RIM, BALL, BACKBOARD, PHYSICS_DEFAULTS } from '../core/courtSpec.js';
import { DRIVE, MOVE, FORM_F, FADE, FACE, METER, WINDOW_MS, MOVE_WINDOW, FADE_WINDOW, DIFFICULTY_WINDOW, ASSIST_WINDOW, MIN_WINDOW_MS,
         FEEDBACK, ERROR } from './shotTuning.js';

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const lerp = (a, b, k) => a + (b - a) * k;
const smooth = k => { k = clamp(k, 0, 1); return k * k * (3 - 2 * k); };
const TAU = Math.PI * 2;

/** linear interpolation in a table of [x, y] (sorted by x), clamped at both ends */
export function interp(table, x) {
    if (!(x > table[0][0])) return table[0][1];
    for (let i = 1; i < table.length; i++) {
        if (x <= table[i][0]) { const [x0, y0] = table[i - 1], [x1, y1] = table[i]; return y0 + (y1 - y0) * (x - x0) / (x1 - x0); }
    }
    return table[table.length - 1][1];
}

function movementTable(standing, walking, running) {
    return [[0, standing], [MOVE.idleBelow, standing], [MOVE.walkSpeed, walking],
            [MOVE_WINDOW.runSpeed, running], [MOVE.sprintSpeed, running]];
}
const MOVE_TABLE = movementTable(1, MOVE_WINDOW.walk, MOVE_WINDOW.run);
const FACE_TABLE = movementTable(FACE.windows.standing, FACE.windows.walking, FACE.windows.running);
const FADE_TABLE = movementTable(FADE_WINDOW.standing, FADE_WINDOW.walking, FADE_WINDOW.running);

/**
 * Green-window width (ms).
 * @param {{ distance: number, style?: string, speed?: number, difficultyId?: string, assist?: boolean }} o
 */
export function windowMs(o) {
    const base = interp(WINDOW_MS, Math.max(0, Number(o.distance) || 0));
    const speed = Math.max(0, Number(o.speed) || 0);
    const table = o.style === 'faceaway' ? FACE_TABLE : o.style === 'fadeaway' ? FADE_TABLE : MOVE_TABLE;
    const move = interp(table, speed);
    const diff = Object.hasOwn(DIFFICULTY_WINDOW, o.difficultyId || '') ? DIFFICULTY_WINDOW[o.difficultyId] : DIFFICULTY_WINDOW.normal;
    return Math.max(MIN_WINDOW_MS, base * move * diff * (o.assist === true ? ASSIST_WINDOW : 1));
}

/** movement label at the gather */
export function gaitOf(speed) { return speed < MOVE.idleBelow ? 'standing' : speed > MOVE.runAbove ? 'running' : 'walking'; }

/**
 * The turn of a turnaround fadeaway: which way and how far (rad) from the body's heading to facing the basket.
 * heading convention: facing (sin h, cos h) on the floor (Three.js rotation.y = h, + is counter-clockwise from above).
 * A shooter on the left side (z > 0) turns clockwise (h decreasing), on the right side counter-clockwise, as the
 * approved turnaround does; outside FADE.minTurnDeg..maxTurnDeg the other way round is tried, else a full spin.
 * @returns {{ sign: -1|1, amount: number }}
 */
export function chooseTurn(heading, toBasket, spotZ) {
    const want = spotZ < -0.5 ? 1 : -1;
    const mod = a => ((a % TAU) + TAU) % TAU;
    const amt = s => (s < 0 ? mod(heading - toBasket) : mod(toBasket - heading));
    const lo = FADE.minTurnDeg * Math.PI / 180, hi = FADE.maxTurnDeg * Math.PI / 180;
    const a0 = amt(want), a1 = amt(-want);
    if (a0 >= lo && a0 <= hi) return { sign: want, amount: a0 };
    if (a1 >= lo && a1 <= hi) return { sign: -want, amount: a1 };
    return { sign: want, amount: a0 < lo ? a0 + TAU : a0 };      // facing the basket already: a spin
}

/**
 * The fadeaway's timeline (s from the Space press). Running: a short braking step first; walking / standing: the
 * gather and the turn start at once. The jump starts before the turn is complete (no idle pose between them).
 */
export function fadeTimeline(speed, turnAmount) {
    const gait = gaitOf(speed);
    const brake = gait === 'running' ? lerp(FADE.brakeMin, FADE.brakeMax, clamp((speed - MOVE.runAbove) / (MOVE.sprintSpeed - MOVE.runAbove), 0, 1)) : 0;
    const turnTime = clamp(FADE.turnTime * turnAmount / Math.PI, FADE.turnTimeMin, FADE.turnTimeMax);
    const turnStart = brake + FADE.turnStart, turnEnd = turnStart + turnTime;
    const takeoff = turnStart + FADE.takeoffAt * turnTime;
    const release = turnEnd + FADE.releaseAfterTurn;
    const land = takeoff + FADE.airTime;
    return { gait, brake, gatherStart: brake, gatherEnd: brake + FADE.gather, turnStart, turnEnd, turnTime, takeoff, release, land,
             recoverEnd: land + FADE.land + FADE.recover, end: land + FADE.land + FADE.recover };
}

/** Faceaway has no braking step, even at a sprint. The pose and meter share this timeline. */
export function faceTimeline(level, turnAmount, speed) {
    const turnTime = lerp(FACE.turnMin, FACE.turnMax, clamp(turnAmount / (Math.PI / 2) - 1, 0, 1));
    const takeoff = turnTime * FACE.takeoffAt;
    const release = turnTime + FACE.releaseAfterTurn + FACE.releasePerLevel * level;
    const land = takeoff + FACE.airTime + FACE.airPerLevel * level;
    const end = land + FACE.land + FACE.recover + FACE.deepRecover * Math.max(0, level - 1);
    return Object.freeze({ gait: gaitOf(speed), brake: 0, turnStart: 0, turnTime, turnEnd: turnTime,
                           gatherStart: 0, gatherEnd: Math.min(takeoff, FADE.gather), takeoff, release, land, end });
}

/**
 * Resolve a normal gather before takeoff. Test cheap approach limits before sampling
 * the rig. The hoop prediction is frozen at the press, even if the player releases late.
 * measure(plan, ctx) samples the same contact pose the rig will play, without starting it.
 */
export function planDrive(o, ctx, measure, track) {
    if (o.anim !== 'formF' || o.category !== 'two' || !(ctx.speed >= DRIVE.layup.speed)) return null;
    for (const anim of ['dunk', 'layup']) {
        const rule = DRIVE[anim], dunk = anim === 'dunk';
        if (ctx.speed < rule.speed) continue;
        const takeoff = DRIVE.gather + DRIVE.extraPerM * Math.max(0, o.distance - DRIVE.extraAfter);
        const oneHand = dunk && ctx.speed >= DRIVE.oneHandSpeed;
        const jump = rule.jump + (oneHand ? DRIVE.oneHandRise : 0);
        const air = 2 * Math.sqrt(2 * jump / PHYSICS_DEFAULTS.gravity);
        const contact = takeoff + air * rule.contact;
        // 20B-2 (DeMinh): a one-hand dunk only slaps the rim and flies on along its arc (the higher jump falls longer);
        // a two-hand dunk holds the rim for hangTwo, then drops from rest: a free fall from the hip height it held
        const hang = dunk && !oneHand ? DRIVE.hangTwo : 0;
        const held = jump * 4 * rule.contact * (1 - rule.contact);
        const land = hang > 0 ? contact + hang + Math.sqrt(2 * held / PHYSICS_DEFAULTS.gravity) : takeoff + air;
        const off = track ? track.offsetAt(contact) : { x: 0, z: 0 };
        const centre = Object.freeze({ x: RIM.centre.x + off.x, y: RIM.centre.y, z: RIM.centre.z + off.z });
        const boardX = BACKBOARD.faceX + off.x, dx = ctx.x - centre.x, dz = ctx.z - centre.z;
        const distance = Math.hypot(dx, dz);
        const alignment = -(dx * Math.sin(ctx.heading) + dz * Math.cos(ctx.heading)) / distance;
        if (!(distance >= rule.near && distance <= rule.far && dx > 0 && alignment >= rule.alignment)) continue;
        const rim = Object.freeze({ ...RIM, centre });
        const hand = dunk && !oneHand ? 'both' : dz > RIM.innerRadius ? 'L' : 'R';
        const target = Object.freeze({ x: centre.x + dx / distance * rule.offset,
            y: dunk ? RIM.topHeight + BALL.radius + DRIVE.above : DRIVE.layupHeight,
            z: centre.z + dz / distance * rule.offset });
        const drive = { hand, rim, boardX, target, jump, takeoff, contact, land, hang, air, end: land + DRIVE.recovery };
        const plan = planShot({ ...o, anim, drive, distance });
        const m = measure(plan, ctx), c = m.contact;
        if (!c.reached || !(c.reachMargin >= DRIVE.margin)) continue;
        if (dunk && !(c.aboveRim > 0 && c.insideCylinder && c.movingDown)) continue;
        if (![ctx, m.takeoffAt, m.contactAt, m.landAt].every(p => p.x >= boardX + DRIVE.boardClear)) continue;
        return Object.freeze({ ...plan, drive: Object.freeze({ ...drive, takeoffAt: Object.freeze({ ...m.takeoffAt }) }) });
    }
    return null;
}

/**
 * @param {{ anim: 'formF'|'clip'|'fadeaway'|'faceaway'|'layup'|'dunk', face?: object, drive?: object, style?: string, speed?: number, distance: number, category: string,
 *           clipRelease?: number, clipDuration?: number, turn?: {sign:number, amount:number}, difficultyId?: string,
 *           assist?: boolean }} o
 */
export function planShot(o) {
    const speed = Math.max(0, Number(o.speed) || 0);
    const style = o.anim === 'fadeaway' || o.anim === 'faceaway' ? o.anim : 'normal';
    let tIdeal, tMin, end, fade = null, face = null;
    if (o.anim === 'faceaway') {
        const timeline = faceTimeline(o.face.level, o.face.turn.amount, speed);
        face = Object.freeze({ ...o.face, timeline });
        tIdeal = timeline.release; tMin = timeline.takeoff; end = timeline.end;
    } else if (o.anim === 'layup' || o.anim === 'dunk') {
        tMin = tIdeal = o.drive.contact; end = o.drive.end;
    } else if (o.anim === 'fadeaway') {
        fade = fadeTimeline(speed, o.turn ? o.turn.amount : Math.PI);
        tIdeal = fade.release; end = fade.end;
        tMin = Math.max(fade.brake + 0.3, tIdeal * 0.55);
    } else if (o.anim === 'clip') {
        tIdeal = Number(o.clipRelease) || 0.65; end = Number(o.clipDuration) || tIdeal + 1.5;
        tMin = Math.max(0.3, tIdeal * 0.6);
    } else {
        tIdeal = FORM_F.release; end = FORM_F.end; tMin = FORM_F.minRelease;
    }
    const win = windowMs({ distance: o.distance, style, speed, difficultyId: o.difficultyId, assist: o.assist });
    const tFill = tIdeal / METER.idealFrac;
    return Object.freeze({ ...(face && { face }), ...(o.drive && { drive: Object.freeze(o.drive) }), anim: o.anim, style, category: o.category, speed, gait: gaitOf(speed), distance: o.distance,
                           tIdeal, tMin, tFill, end, windowMs: win, half: win / 2000, idealFrac: METER.idealFrac,
                           release: tIdeal, fade: fade && Object.freeze(fade), turn: o.turn ? Object.freeze({ ...o.turn }) : null });
}

/** the meter's fill (0..1) t seconds after the press */
export function meterFill(plan, t) { return clamp(t / plan.tFill, 0, 1); }
/** the green window on the bar: [from, to] (0..1) and the ideal point */
export function meterWindow(plan) {
    const c = plan.idealFrac, h = plan.half / plan.tFill;
    return { from: clamp(c - h, 0, 1), to: clamp(c + h, 0, 1), ideal: c };
}

/** feedback for n */
export function feedbackFor(n) {
    for (const f of FEEDBACK) if (n < f.below) return f;
    return FEEDBACK[FEEDBACK.length - 1];
}

/**
 * @param {object} plan from planShot @param {number} tRelease s after the press (from event timestamps)
 * @returns {{ t: number, n: number, offsetMs: number, id: string, label: string, excellent: boolean, overcharged: boolean }}
 */
export function evaluateRelease(plan, tRelease) {
    const overcharged = !(tRelease < plan.tFill);
    const t = overcharged ? plan.tFill : Math.max(0, tRelease);
    const n = (t - plan.tIdeal) / plan.half;
    const f = overcharged ? FEEDBACK[FEEDBACK.length - 1] : feedbackFor(n);
    return Object.freeze({ t, n, offsetMs: (t - plan.tIdeal) * 1000, id: f.id, label: f.label, excellent: f.id === 'excellent', overcharged });
}

/** w(n): 0 at the centre, smooth inside the window, linear outside (continuous) */
export function errorWeight(n) {
    const a = Math.abs(n);
    return Math.min(ERROR.maxW, a <= 1 ? ERROR.inside * a * a : ERROR.inside + ERROR.outside * (a - 1));
}

/**
 * @param {number} n @param {{ style?: string, turnSign?: number, lean?: 'L'|'R' }} [ctx]
 * @returns {{ w: number, along: number, angleDeg: number, momentum: number, lateral: number }}
 */
export function launchError(n, ctx = {}) {
    const fade = ctx.style === 'fadeaway', sens = fade ? ERROR.fadeSensitivity : 1;
    const w = errorWeight(n), s = n < 0 ? -1 : n > 0 ? 1 : 0;
    return Object.freeze({
        w, along: s * ERROR.alongPerW * w * sens, angleDeg: s * ERROR.anglePerW * w * sens,
        momentum: Math.min(ERROR.momentumMax, ERROR.momentumPerW * w * sens),
        lateral: ctx.style === 'faceaway' ? (ctx.lean === 'L' ? -1 : 1) * FACE.lateralPerW * w :
                 fade ? (ctx.turnSign < 0 ? -1 : 1) * ERROR.fadeLateralPerW * w : 0
    });
}

/**
 * The animation clock of one shot (seconds of motion). Pure: the caller advances it with frame dt and tells it when
 * Space came up (s after the press, from the event timestamp).
 *   step(dt) -> { a, released: boolean (the frame in which the ball leaves the hands), at: s after the press }
 */
export function createShotClock(plan) {
    const A = plan.release, Ah = A - METER.holdLead, As = Ah - 0.08;
    let a = 0, t = 0, up = null, rate = 1, fired = false, firedAt = null;
    function heldRate() {
        if (a < As) return 1;
        const slow = METER.holdRate * Math.max(0, A - a) / METER.holdLead;
        return lerp(1, Math.min(1, slow), smooth((a - As) / (A - As)));
    }
    return {
        get a() { return a; }, get t() { return t; }, get fired() { return fired; }, get firedAt() { return firedAt; },
        get upAt() { return up; },
        /** Space came up (or the overcharge deadline): s after the press */
        release(tUp) {
            if (up !== null) return;
            up = Math.max(0, tUp);
            const left = Math.max(0, A - a);
            let tp;
            if (up < plan.tIdeal) tp = Math.max(up + Math.max(METER.catchUpMin, left / METER.earlyRate), plan.tMin);
            else tp = up + clamp(left / METER.catchUp, METER.catchUpMin, METER.catchUpMax);
            rate = left > 0 ? left / Math.max(1e-3, tp - Math.max(t, up)) : 1;
        },
        /** a perfect release by the game itself (Enter / Shoot for me / Have a go): the motion runs at 1x and the
         *  ball leaves the hands exactly at the release pose */
        releaseAuto() { if (up !== null) return; up = plan.tIdeal; rate = 1; },
        /** advance the motion by dt (s of wall time) */
        step(dt) {
            dt = Math.max(0, dt);
            const t0 = t; t += dt;
            if (fired) { a += dt; return { a, released: false, at: null }; }
            if (up === null) {                                  // held: 1x, easing down near the release pose
                let left = dt, k = 0;
                while (left > 1e-9 && k++ < 64) { const h = Math.min(left, 1 / 240); a = Math.min(A - 1e-4, a + heldRate() * h); left -= h; }
                return { a, released: false, at: null };
            }
            const r = rate, next = a + r * dt;
            if (next >= A) {                                    // the ball leaves the hands inside this frame
                const into = r > 0 ? (A - a) / r : 0;
                fired = true; firedAt = t0 + into; a = A + (dt - into);
                return { a, released: true, at: firedAt };
            }
            a = next;
            return { a, released: false, at: null };
        }
    };
}
