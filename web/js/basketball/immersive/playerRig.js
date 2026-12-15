/* FunReminder Basketball V2 · immersive/playerRig.js (Phase 19). The playable basketball player of Immersive 3D.
 *
 * The SAME rigged character as the shooter (assets/models/basketball/shooter.glb, "Man Player" by RiverofCreative,
 * CC BY 4.0, 191 joints), driven procedurally on its real skeleton, after the reference page Dan_bong_ro_3D_v2.html
 * (its drive / pose / ik / hand / blend / formShot / clip root motion, ported onto the game's court coordinates):
 *   - locomotion: idle, walking and running dribble with alternating footsteps from a gait phase (stance + swing,
 *     two-bone leg IK, heel-to-toe pitch), hip drop / sway, forward lean when running, shoulder counter-rotation,
 *     natural arm swing, a dribble cycle whose height and rate follow the speed (faster when sprinting), the ball on
 *     its own height curve that touches the floor and comes back to the hand, crossovers (hand changes) on sharp
 *     turns and now and then; the free arm never cuts through the thigh;
 *   - Form F ("Form chuẩn (F)"): gather to the lower torso, knees bend, the ball rises to the right forehead with
 *     the shooting hand under it and the guide hand on the side, legs and arm extend, release at 0.88 s, wrist snap,
 *     relaxed follow-through, landing compression, arms down. Used for every normal shot except Logo and Full Court;
 *   - Logo / Full Court: the approved clips (mixer), root motion carried by the player (no reset after landing);
 *   - the turnaround fadeaway: ONE continuous motion (gather while turning on a planted pivot foot, the jump starts
 *     before the turn is complete, back away from the basket in the air, release facing the basket, land, recover);
 *     a running fadeaway brakes first (the braking step is the locomotion pose with the brake lean);
 *   - pose blending (snapshot + slerp) between every state, so nothing snaps.
 * Time is given by the court (the shot's animation clock, immersive/shotTiming.js), never kept here.
 *
 * Actor space: the model faces +z, +x is its LEFT, y up; the actor sits on the floor at the player's position with
 * rotation.y = heading (facing (sin h, cos h)).
 */
import * as THREE from '../../vendor/three/0.187.0/three.module.js';
import { FORM_F, FADE } from './shotTuning.js';

const T = THREE;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const lerp = (a, b, k) => a + (b - a) * k;
const sm = u => { u = clamp(u, 0, 1); return u * u * (3 - 2 * u); };
const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
const R_ = 0.12;                                   // ball radius (core/courtSpec.js BALL.radius)
const UP = new T.Vector3(0, 1, 0);

/** bones by the reference page's short names (CC_Base_L_Hand_055 -> LHand) */
const BONE_RE = /^CC_Base_(?:([LR])_)?([A-Za-z]+?\d?(?:\d)?)_0*\d+$/;

/* Hermite segment (the reference's dribble height curve) */
const H = (p0, m0, p1, m1, u, d) => { const a = u * u, b = a * u; return (2 * b - 3 * a + 1) * p0 + (b - 2 * a + u) * m0 * d + (3 * a - 2 * b) * p1 + (b - a) * m1 * d; };
// p: 0 = top, .18 the ball leaves the hand, .38 floor, .6 the hand meets it again, .6 -> 1 carried up
const ballH = p => {
    if (p >= 0.18 && p < 0.38) { const u = (p - 0.18) / 0.2; return 0.68 * (1 - 0.6 * u - 0.4 * u * u); }
    if (p >= 0.38 && p < 0.6) { const u = (p - 0.38) / 0.22; return 0.62 * u * (1.35 - 0.35 * u); }
    if (p >= 0.6 && p < 0.95) return H(0.62, 1.83, 1, 0, (p - 0.6) / 0.35, 0.35);
    return H(1, 0, 0.68, -2.04, (p < 0.5 ? p + 0.05 : p - 0.95) / 0.23, 0.23);
};
const handH = p => (p <= 0.18 || p >= 0.6 ? ballH(p) : p < 0.34 ? H(0.68, -2.04, 0.48, 0, (p - 0.18) / 0.16, 0.16) : H(0.48, 0, 0.62, 1.83, (p - 0.34) / 0.26, 0.26));
const key = (p, K) => { let i = 1; while (i < K.length - 1 && p > K[i][0]) i++; const [a, x] = K[i - 1], [b, y] = K[i]; return lerp(x, y, sm((p - a) / (b - a))); };
const PITCH = [[0, 0.05], [0.18, -0.7], [0.32, -1.15], [0.5, -0.35], [0.6, 0], [0.85, 0.3], [1, 0.05]];
const CURL = [[0, 0.13], [0.3, 0.02], [0.6, 0.1], [1, 0.13]];

/**
 * @param {object} gltf parsed shooter.glb (immersive/shooter3d.js loadShooter)
 * @param {{ shadows?: boolean, seed?: number }} [o]
 */
export function createPlayerRig(gltf, o = {}) {
    /* ---------- scratch vectors / quaternions (reused every frame: no per-frame garbage in the hot path) ---------- */
    const pv = [], pq = []; let pvi = 0, pqi = 0;
    const V = (x = 0, y = 0, z = 0) => { const v = pv[pvi] || (pv[pvi] = new T.Vector3()); pvi++; return v.set(x, y, z); };
    const C = v => V().copy(v);
    const Q = () => { const q = pq[pqi] || (pq[pqi] = new T.Quaternion()); pqi++; return q.identity(); };
    const M4 = new T.Matrix4();
    const frame0 = () => { pvi = 0; pqi = 0; };

    const actor = new T.Group(); actor.name = 'player';
    const holder = new T.Group(); actor.add(holder);
    const model = gltf.scene; holder.add(model);
    const B = {}, meshes = [];
    model.traverse(x => {
        if (x.isSkinnedMesh || x.isMesh) { x.frustumCulled = false; meshes.push(x); }
        const r = x.name && x.name.match(BONE_RE);
        if (r) B[(r[1] || '') + r[2]] = x;
    });
    B.Spine02 = B.Spine02 || B.Spine01; B.Neck = B.NeckTwist01 || B.Neck;
    for (const n of ['Hip', 'Waist', 'Spine02', 'Neck', 'Head', 'LThigh', 'LCalf', 'LFoot', 'LToeBase', 'RThigh', 'RCalf', 'RFoot', 'RToeBase',
                     'LUpperarm', 'LForearm', 'LHand', 'RUpperarm', 'RForearm', 'RHand', 'LMid1', 'LIndex1', 'LPinky1', 'RMid1', 'RIndex1', 'RPinky1'])
        if (!B[n]) throw new Error('player-rig: bone ' + n);
    const mixer = new T.AnimationMixer(model);
    const clips = {};
    for (const c of gltf.animations || []) clips[c.name] = c;
    const meta = (gltf.parser && gltf.parser.json && gltf.parser.json.scenes && gltf.parser.json.scenes[0].extras && gltf.parser.json.scenes[0].extras.shooter) || null;

    const wp = (b, out) => b.getWorldPosition(out || V());
    function turn(b, d) { const p = b.parent.getWorldQuaternion(Q()); b.quaternion.premultiply(p).premultiply(d).premultiply(p.invert()); b.updateWorldMatrix(false, true); }
    const aim = (b, c, t) => { const oo = wp(b); turn(b, Q().setFromUnitVectors(wp(c).sub(oo).normalize(), C(t).sub(oo).normalize())); };
    function ik(u, l, e, t, pole) {
        const oo = wp(u), a = oo.distanceTo(wp(l)), b = wp(l).distanceTo(wp(e)), dir = C(t).sub(oo), d = clamp(dir.length(), Math.abs(a - b) + 0.01, a + b - 0.003);
        dir.normalize();
        const p = C(pole).addScaledVector(dir, -pole.dot(dir)).normalize(), c = clamp((a * a + d * d - b * b) / (2 * a * d), -1, 1);
        aim(u, l, C(oo).addScaledVector(dir, a * c).addScaledVector(p, a * Math.sqrt(1 - c * c)));
        aim(l, e, C(oo).addScaledVector(dir, d));
    }
    const local = v => v.applyQuaternion(actor.quaternion);           // actor direction -> world (in place)
    const world = v => actor.localToWorld(v);                          // actor point -> world (in place)
    function basis(f, n) { f = C(f).normalize(); n = C(n).addScaledVector(f, -n.dot(f)).normalize(); return Q().setFromRotationMatrix(M4.makeBasis(f, n, C(f).cross(n))); }
    function hand(k, f, n, curl) {
        const h = B[k + 'Hand'], e = B[k + 'Forearm'];
        f = C(f).normalize(); n = C(n).addScaledVector(f, -n.dot(f)).normalize();
        const cur = () => { const f0 = wp(B[k + 'Mid1']).sub(wp(h)).normalize(), a = wp(B[k + 'Index1']).sub(wp(B[k + 'Pinky1']));
                            return { f0, n0: (k === 'L' ? C(f0).cross(a) : C(a).cross(f0)).normalize(), a }; };
        // turn the forearm part of the way so the wrist is not wrung
        const ax = wp(h).sub(wp(e)).normalize(), flat = v => C(v).addScaledVector(ax, -v.dot(ax)), c = flat(cur().n0), d = flat(n);
        turn(e, Q().setFromAxisAngle(ax, 0.65 * Math.atan2(ax.dot(C(c).cross(d)), c.dot(d))));
        const { f0, n0 } = cur(); turn(h, basis(f, n).multiply(basis(f0, n0).invert()));
        const bend = C(f).cross(n).normalize(), fan = C(f).cross(cur().a.normalize()).normalize();
        for (const [g, sp] of [['Index', 0.1], ['Mid', 0], ['Ring', -0.07], ['Pinky', -0.15]]) {
            if (!B[k + g + 1]) continue;
            turn(B[k + g + 1], Q().setFromAxisAngle(fan, sp));
            for (let i = 1; i < 4; i++) if (B[k + g + i]) turn(B[k + g + i], Q().setFromAxisAngle(bend, curl * (0.6 + i * 0.25)));
        }
    }

    /* ---------- placement on the floor (the reference: toes forward, head 1.55 m above the ankle) ---------- */
    actor.updateMatrixWorld(true);
    const fw0 = wp(B.LToeBase, new T.Vector3()).sub(wp(B.LFoot, new T.Vector3()));
    holder.rotation.y = -Math.atan2(fw0.x, fw0.z); actor.updateMatrixWorld(true);
    const nativeHeight = wp(B.Head, new T.Vector3()).y - wp(B.LFoot, new T.Vector3()).y;
    holder.scale.setScalar(1.55 / nativeHeight); actor.updateMatrixWorld(true);
    { const h = wp(B.Hip, new T.Vector3()), f = wp(B.LFoot, new T.Vector3()); holder.position.set(-h.x, 0.09 - f.y, -h.z); actor.updateMatrixWorld(true); }
    const footQ = { L: B.LFoot.getWorldQuaternion(new T.Quaternion()), R: B.RFoot.getWorldQuaternion(new T.Quaternion()) };
    const rest = [];
    model.traverse(x => rest.push([x, x.position.clone(), x.quaternion.clone(), x.scale.clone()]));
    const reset = () => { for (const [x, p, q, s] of rest) { x.position.copy(p); x.quaternion.copy(q); x.scale.copy(s); } actor.updateMatrixWorld(true); };
    const snap = () => rest.map(([x]) => [x.quaternion.clone(), x.position.clone()]);
    function setShadows(on) { for (const m of meshes) { m.castShadow = !!on; m.receiveShadow = false; } }
    setShadows(o.shadows);

    /* ---------- state ---------- */
    let rnd = (o.seed >>> 0) || 0x9e3779b9;
    const random = () => { rnd = (rnd * 1664525 + 1013904223) >>> 0; return rnd / 4294967296; };
    let phase = 0, bp = 0, side = -1, from = -1, want = false, time = 0, dual = false, next = 4;
    let cross = false, nx = false, sway = 0, burst = 0, turnAcc = 0, lastHeading = null;
    const hs = { L: new T.Vector3(0.35, 1, 0.2), R: new T.Vector3(-0.35, 1, 0.2) };
    const hf = { L: new T.Vector3(0, -1, 0), R: new T.Vector3(0, -1, 0) }, hn = { L: new T.Vector3(-1, 0, 0), R: new T.Vector3(1, 0, 0) };
    let vy = 0, lastY = 1, fade = null, raw = null, shot = null, label = 'IDLE_DRIBBLE';
    const ballLocal = new T.Vector3(0, 1, 0.3), ballOut = new T.Vector3(), relOut = new T.Vector3();
    let hasBallNow = true, ballSpin = 0;

    /** pose blending: after a state change the new pose starts from a snapshot of the old one (smooth, no snap) */
    function startFade(d) { fade = { t: 0, d, q: snap() }; }
    function blend(dt) {
        if (!fade) return;
        fade.t += dt; const u = clamp(fade.t / fade.d, 0, 1), a = 1 - (1 - u) * (1 - u); raw = snap();
        rest.forEach(([x], i) => { x.quaternion.slerp(fade.q[i][0], 1 - a); x.position.lerp(fade.q[i][1], 1 - a); });
        actor.updateMatrixWorld(true); if (u >= 1) fade = null;
    }
    function restoreRaw() { if (raw) { rest.forEach(([x], i) => { x.quaternion.copy(raw[i][0]); x.position.copy(raw[i][1]); }); raw = null; } }

    /* ---------- locomotion (the reference's pose(), the court's speed and heading) ---------- */
    /**
     * @param {number} dt
     * @param {{ speed: number, brake?: number, hasBall?: boolean }} st
     */
    function pose(dt, st) {
        reset();
        const v = Math.max(0, st.speed), bk = clamp(st.brake || 0, 0, 1), hasBall = st.hasBall !== false;
        const k = clamp((v - 1.6) / 2.6, 0, 1), m = clamp(v / 0.9, 0, 1), cyc = lerp(1.2, 3.1, k), D = lerp(0.6, 0.29, k), L = cyc * D, lift = lerp(0.09, 0.42, k);
        phase = (phase + dt * v / cyc) % 1;
        // natural hand changes: now and then, and after a sharp change of direction
        const hd = actor.rotation.y;
        if (lastHeading !== null) turnAcc = turnAcc * Math.exp(-dt / 0.6) + Math.abs(wrap(hd - lastHeading));
        lastHeading = hd;
        if (turnAcc > 1.1 && hasBall) { want = true; turnAcc = 0; }
        if (time > next) { if (random() < 0.55) want = true; else burst = 3 + (random() * 4 | 0); next = time + 5 + random() * 6; }
        const old = bp;
        bp = (bp + dt * lerp(cross ? 1.45 : 1.3, lerp(clamp(v / cyc, 1.15, 1.9), cross ? 1.4 : 1.05, k), m)) % 1;
        if (bp < old) { from = side; cross = nx; if (cross) side = -side; nx = dual || want || burst > 0; if (burst > 0) burst--; want = false; }
        // the ball's path
        const high = c => lerp(c ? 0.72 : 0.96, lerp(0.95, 1.18, k) * (c ? 0.88 : 1), m), late = sm((bp - 0.6) / 0.35), top = lerp(high(cross), high(nx), late);
        const Y = hh => R_ + hh * (top - R_), wide = c => (c ? 0.52 : 0.44), xr = cross ? 0.4 : 0.43, zb = lerp(0.32, lerp(0.34, 0.56, k), m);
        let bx;
        if (bp < 0.18) { const u = bp / 0.18; bx = from * lerp(wide(cross), xr, u * u); }
        else if (bp < 0.6) bx = cross ? lerp(from * xr, side * xr, (bp - 0.18) / 0.42) : side * xr;
        else { const u = 1 - clamp((bp - 0.6) / 0.35, 0, 1); bx = side * lerp(xr, wide(nx), 1 - u * u); }
        const bl = V(bx, Y(ballH(bp)), zb + 0.1 * (1 - ballH(bp)) + (cross ? 0.1 * Math.sin(Math.PI * clamp((bp - 0.18) / 0.42, 0, 1)) : 0) + k * 0.38 * Math.sin(Math.PI * clamp((bp - 0.12) / 0.48, 0, 1)));
        sway += ((hasBall ? bx : 0) - sway) * (1 - Math.exp(-dt * 5));
        // legs and body
        const c = Math.cos(4 * Math.PI * (phase - D / 2)), dip = hasBall ? 0.03 * Math.max(0, Math.sin(6.283 * (bp + 0.05))) : 0;
        const th = wp(B.LThigh), kn = wp(B.LCalf), straight = th.y - 0.09 - 0.995 * (th.distanceTo(kn) + kn.distanceTo(wp(B.LFoot)));
        const h = wp(B.Hip); h.add(local(V((1 - m) * sway * 0.14, 0, 0)));
        h.y -= lerp((hasBall ? 0.25 : 0.12) + dip, straight + lerp(0.005 + 0.035 * (1 - c), 0.1 + 0.035 * c, k), m) + bk * 0.14;
        B.Hip.position.copy(B.Hip.parent.worldToLocal(h)); B.Hip.updateWorldMatrix(false, true);
        const X = local(V(1, 0, 0)), lean = lerp(hasBall ? 0.44 : 0.12, lerp(0.08, 0.32, k), m) - bk * 0.55, hipLean = 0.32 * k * m * (1 - bk);
        const tw = m * 0.14 * Math.sin(phase * 6.283) + sway * 0.3 * (1 - m * 0.6), roll = -sway * 0.2 * (1 - m * 0.7);
        turn(B.Hip, Q().setFromAxisAngle(X, hipLean)); turn(B.Waist, Q().setFromAxisAngle(X, lean));
        turn(B.Waist, Q().setFromAxisAngle(local(V(0, 0, 1)), roll)); turn(B.Spine02, Q().setFromAxisAngle(UP, tw));
        turn(B.Neck, Q().setFromAxisAngle(X, -(lean + hipLean) * 0.8)); turn(B.Neck, Q().setFromAxisAngle(UP, -tw * 0.8));
        for (const [s, n, off] of [[1, 'L', 0], [-1, 'R', 0.5]]) {
            const p = (phase + off) % 1; let fz, fy = 0, pitch = 0;
            if (p < D) { const q = p / D; fz = L * (0.5 - q); fy = k * 0.16 * sm((q - 0.55) / 0.45); pitch = Math.max(0, q - 0.7) * 1.6 - 0.25 * (1 - k) * Math.max(0, 1 - q / 0.15); }
            else { const u = (p - D) / (1 - D); fz = L * (sm(u) - 0.5); fy = k * 0.16 * (1 - u) + lift * Math.sin(Math.PI * Math.pow(u, lerp(1, 0.65, k))); pitch = lerp(0.48, 0, sm(u / 0.6)) + k * 0.7 * Math.sin(Math.PI * u) - 0.25 * (1 - k) * sm((u - 0.7) / 0.3); }
            fz -= 0.14 * k;
            ik(B[n + 'Thigh'], B[n + 'Calf'], B[n + 'Foot'], world(V(s * (lerp(0.45, 0.11, m) * (hasBall ? 1 : 0.55) + bk * 0.12), 0.09 + fy * m + Math.max(0, pitch) * m * 0.07, lerp(s * 0.09 + bk * (s > 0 ? 0.22 : -0.1), fz, m))), local(V(s * lerp(0.5, 0.1, m), 0, 1)));
            const f = B[n + 'Foot'], q = Q().setFromAxisAngle(X, pitch * m).multiply(actor.quaternion).multiply(Q().setFromAxisAngle(UP, s * 0.25 * (1 - m))).multiply(footQ[n]);
            f.quaternion.copy(f.parent.getWorldQuaternion(Q()).invert().multiply(q)); f.updateWorldMatrix(false, true);
        }
        vy = (bl.y - lastY) / Math.max(dt, 0.001); lastY = bl.y;
        ballLocal.copy(bl);
        for (const [s, n] of [[1, 'L'], [-1, 'R']]) {
            // the free hand: relaxed, or low and ready for the ball on a hand change
            const u = B[n + 'Upperarm'], e = B[n + 'Forearm'], len = wp(u).distanceTo(wp(e)) + wp(e).distanceTo(wp(B[n + 'Hand'])), sh = actor.worldToLocal(wp(u)), sw = -s * Math.cos(phase * 6.283) * m;
            let oo, of, on, curl = 0.24;
            if (hasBall && (dual || (cross && nx)) && m < 0.5) { oo = V(s * 0.27, 0.68, 0.4); of = V(-s * 0.2, -0.8, 0.6); on = V(-s, 0, 0.3); curl = 0.16; }
            else { oo = C(sh).add(V(s * 0.1, -len * lerp(0.97, 0.68, k * m) + Math.max(0, sw) * 0.1 + k * m * sw * 0.14, 0.05 + k * m * 0.08 + sw * lerp(0.2, 0.4, k) + 0.008 * Math.sin(time * 1.7))); of = V(-s * 0.05, -1 + k * m * 0.65, 0.15 + k * m * 0.85); on = V(-s, 0, 0); }
            const r = 1 - Math.exp(-dt * 10); hs[n].lerp(oo, r); hf[n].lerp(of, r); hn[n].lerp(on, r);
            // the dribbling hand
            const w = !hasBall ? 0 : !cross ? (s === side ? 1 : 0) : s === from ? 1 - sm((bp - 0.32) / 0.25) : sm((bp - 0.3) / 0.3);
            const t = C(hs[n]), f = C(hf[n]), nm = C(hn[n]); const pole = V(s * lerp(1.1, 0.9, w), -0.2 + w * 0.3, -1 + w * 0.3);
            if (w > 0) {
                const wait = cross && s === side && bp < 0.6, q = wait ? 0.6 : bp, pt = key(q, PITCH), lat = lerp(cross ? 0.9 : 0.15, nx ? 0.9 : 0.15, late);
                const cc = wait ? V(side * xr, Y(0.62), zb + 0.04) : V(bl.x, Y(handH(bp)), bl.z);
                if (!wait && bp > 0.18 && bp < 0.6) { cc.x = cross ? from * 0.4 * (1 - 0.4 * sm((bp - 0.18) / 0.2)) : side * xr; cc.z = zb + 0.035 + k * 0.12 * (1 - sm((bp - 0.18) / 0.42)); }
                const df = V(-s * 0.12, Math.sin(pt), Math.cos(pt)), dn = V(-s * lat, -Math.cos(pt), Math.sin(pt)), nc = V(-s * lat, -1, 0).normalize();
                t.lerp(cc.addScaledVector(nc, -(R_ + 0.025)).addScaledVector(df, -0.07), w); f.lerp(df, w); nm.lerp(dn, w); curl = lerp(curl, key(q, CURL), w);
            }
            if (w < 1) {                                            // the free hand stays clear of the thigh
                const a = actor.worldToLocal(wp(B[n + 'Thigh'])), ab = actor.worldToLocal(wp(B[n + 'Calf'])).sub(a);
                for (const dd of [0, 0.14]) {
                    const tip = C(t).addScaledVector(C(f).normalize(), dd), p = C(a).addScaledVector(ab, clamp(C(tip).sub(a).dot(ab) / ab.lengthSq(), 0, 1)), need = (0.22 - tip.distanceTo(p)) * (1 - w);
                    if (need > 0) { t.x += s * need; t.z += need * 0.5; }
                }
            }
            ik(u, e, B[n + 'Hand'], world(C(t)), local(pole)); hand(n, local(f), local(nm), curl);
        }
        label = v < 0.3 ? 'IDLE_DRIBBLE' : v < 2.6 ? 'WALK_DRIBBLE' : 'RUN_DRIBBLE';
        if (bk > 0.05) label = 'BRAKING';
        if (!hasBall) label = v < 0.3 ? 'IDLE' : 'MOVING';
        hasBallNow = hasBall;
        ballSpin += dt * (4 + v * 3);
    }

    /* ---------- the shot's legs / arms, shared by Form F and the fadeaway ---------- */
    function shotLegs(X, jump, feet, footYaw, footPitch) {
        for (const [s, n] of [[1, 'L'], [-1, 'R']]) {
            const tgt = feet[n];
            ik(B[n + 'Thigh'], B[n + 'Calf'], B[n + 'Foot'], tgt, local(V(s * 0.12, 0, 1)));
            const f = B[n + 'Foot'], q = Q().setFromAxisAngle(X, footPitch).multiply(actor.quaternion).multiply(Q().setFromAxisAngle(UP, footYaw[n])).multiply(footQ[n]);
            f.quaternion.copy(f.parent.getWorldQuaternion(Q()).invert().multiply(q)); f.updateWorldMatrix(false, true);
        }
    }
    /** both arms around the ball b (actor local): gather -> set point (up) -> extension (ext) -> follow-through (out) -> down (end) */
    function shotArms(b, up, ext, out, end) {
        for (const [s, n] of [[1, 'L'], [-1, 'R']]) {
            const R = s < 0, u = B[n + 'Upperarm'], e = B[n + 'Forearm'], len = wp(u).distanceTo(wp(e)) + wp(e).distanceTo(wp(B[n + 'Hand'])), sh = actor.worldToLocal(wp(u));
            // [wrist relative to the ball, finger direction, palm direction]
            const g = [V(s * 0.15, -0.03, -0.06), V(-s * 0.1, 0.1, 1), V(-s, 0.2, 0.1)];
            const pt = R ? [V(0, -0.155, -0.02), V(0, 0.45, -0.9), V(0, 0.9, 0.45)] : [V(0.16, -0.07, -0.03), V(-0.2, 1, 0.1), V(-1, 0, 0)];
            const rl = R ? [V(0, -0.08, -0.15), V(0, 1, 0.1), V(0, -0.1, 1)] : pt;
            const mix = i => C(g[i]).lerp(pt[i], up).lerp(rl[i], ext), f = mix(1), nm = mix(2);
            const pos = C(b).add(mix(0));
            // follow-through: the shooting arm straight, the wrist snapped; the guide hand stays high
            pos.lerp(C(sh).addScaledVector(R ? V(0.02, 0.86, 0.5) : V(0.06, 0.82, 0.54), len * (R ? 0.98 : 0.9)), out);
            f.lerp(R ? V(0, -0.55, 0.83) : V(-0.15, 0.9, 0.4), out); nm.lerp(R ? V(0, -0.83, -0.55) : V(-0.9, -0.2, 0.35), out);
            pos.lerp(C(sh).add(V(s * 0.18, -len * 0.92, 0.14)), end); f.lerp(V(-s * 0.1, -0.85, 0.5), end); nm.lerp(V(-s, 0, 0), end);
            hs[n].copy(pos); hf[n].copy(f); hn[n].copy(nm);
            ik(u, e, B[n + 'Hand'], world(C(pos)), local(R ? V(-0.1, -1, 0.6) : V(0.8, -0.6, 0.2))); hand(n, local(f), local(nm), R ? lerp(0.1, 0.22, out) : 0.08);
        }
    }

    /* ---------- Form F (the reference's formShot, on the shot's animation clock) ---------- */
    function formShot(a) {
        const t = a, seg = (x, y) => sm(clamp((t - x) / (y - x), 0, 1)); reset();
        const J = shot.J, jd = shot.jd, t0 = FORM_F.takeoff, tl = t0 + jd;
        const jump = t > t0 && t < tl ? J * Math.sin(Math.PI * (t - t0) / jd) : 0, air = jump > 0 ? Math.sin(Math.PI * (t - t0) / jd) : 0;
        const kk = shot.k, crouch = shot.crouch;
        const drop = t < 0.45 ? lerp(0.2, 0.25, seg(0, 0.45)) * crouch : t < 0.82 ? lerp(0.25 * crouch, 0.01, seg(0.45, 0.82)) : t < tl - 0.04 ? 0.01
            : t < tl + 0.16 ? lerp(0.01, (0.13 + 0.1 * kk) * crouch, seg(tl - 0.04, tl + 0.16)) : lerp((0.13 + 0.1 * kk) * crouch, 0.07 * crouch, seg(tl + 0.16, tl + 0.66));
        const h = wp(B.Hip); h.y += jump - drop; B.Hip.position.copy(B.Hip.parent.worldToLocal(h)); B.Hip.updateWorldMatrix(false, true);
        const X = local(V(1, 0, 0)); turn(B.Waist, Q().setFromAxisAngle(X, drop * 0.9 + kk * 0.2 * air)); turn(B.Neck, Q().setFromAxisAngle(X, -drop * 0.7 - 0.1 * seg(0.4, 0.8)));
        const feet = { L: world(V(0.18, 0.09 + jump * 1.05, -0.08)), R: world(V(-0.18, 0.09 + jump * 1.05, 0.09)) };
        shotLegs(X, jump, feet, { L: 0.12, R: 0.12 }, jump * 3);
        // the ball: gathered at the waist, up to the set point by the right forehead, pushed up and out
        const G = V(-0.08, 1.04, 0.34), P = V(-0.17, 1.8, 0.24), E = V(-0.17, 2, 0.36);
        const b = t < 0.35 ? C(shot.p0).lerp(G, seg(0, 0.35)) : t < 0.68 ? C(G).lerp(P, seg(0.35, 0.68)) : C(P).lerp(E, Math.pow(clamp((t - 0.68) / 0.2, 0, 1), 2));
        b.y += jump; if (t < 0.35) { const q = t / 0.35; b.y += shot.vy * 0.35 * q * (1 - q) * (1 - q); }
        shotArms(b, seg(0.35, 0.68), seg(0.68, 0.88), seg(0.88, 1.04), seg(1.9, 2.4));
        ballLocal.copy(b);
        label = t < 0.35 ? 'GATHER' : t < t0 ? 'SHOOTING' : t < 0.86 ? 'TAKEOFF' : t < 0.92 ? 'RELEASE' : t < 1.04 ? 'FOLLOW_THROUGH' : t < tl + 0.3 ? 'LANDING' : 'RECOVERY';
    }

    /* ---------- the corrected turnaround fadeaway (one continuous motion) ---------- */
    function fadeShot(a) {
        const f = shot.plan.fade, t = a, seg = (x, y) => sm(clamp((t - x) / (y - x), 0, 1)); reset();
        const sign = shot.turn.sign, amount = shot.turn.amount;
        // the turn: eased, never stopping in between; the jump starts at FADE.takeoffAt of it
        const u = clamp((t - f.turnStart) / f.turnTime, 0, 1), ease = (1 - Math.cos(Math.PI * u)) / 2;
        const heading = shot.h0 + sign * amount * ease;
        const air = t > f.takeoff && t < f.land ? (t - f.takeoff) / (f.land - f.takeoff) : t >= f.land ? 1 : 0;
        const jump = t > f.takeoff && t < f.land ? FADE.jump * Math.sin(Math.PI * air) : 0;
        // the body: on the ground it turns on the planted pivot foot; in the air it travels back from the basket
        actor.rotation.y = heading;
        if (t < f.takeoff) {
            // keep the pivot foot where it was planted: the hips orbit it
            const pl = shot.pivotLocal, cs = Math.cos(heading), sn = Math.sin(heading);
            const wx = pl.x * cs + pl.z * sn, wz = -pl.x * sn + pl.z * cs;
            if (t >= f.turnStart) { actor.position.x = shot.pivotWorld.x - wx; actor.position.z = shot.pivotWorld.z - wz; }
            shot.rootTake.set(actor.position.x, 0, actor.position.z);
        } else {
            const back = FADE.backDistance * sm(Math.min(1, air * 1.1));
            actor.position.x = shot.rootTake.x - shot.awayDir.x * back; actor.position.z = shot.rootTake.z - shot.awayDir.z * back;
        }
        actor.updateMatrixWorld(true);
        // the hips: a deep gather while turning, up in the jump, a compression on landing
        const tl = f.land, crouch = t < f.takeoff ? lerp(0.08, 0.24, seg(f.gatherStart, f.takeoff - 0.05)) : t < tl - 0.03 ? lerp(0.24, 0.02, seg(f.takeoff, f.takeoff + 0.12))
            : t < tl + FADE.land ? lerp(0.02, 0.2, seg(tl - 0.03, tl + FADE.land)) : lerp(0.2, 0.06, seg(tl + FADE.land, tl + FADE.land + FADE.recover));
        const h = wp(B.Hip); h.y += jump - crouch - shot.brakeDrop * (1 - seg(f.gatherStart, f.turnStart + 0.12));
        B.Hip.position.copy(B.Hip.parent.worldToLocal(h)); B.Hip.updateWorldMatrix(false, true);
        const X = local(V(1, 0, 0)), lean = FADE.leanBackDeg * Math.PI / 180;
        // lean: forward in the gather, BACK during the turn and the air (away from the basket), upright on recovery
        const pitch = 0.28 * (1 - seg(f.gatherStart, f.turnStart + 0.15)) + crouch * 0.6 - lean * seg(f.turnStart + 0.1, f.takeoff + 0.1) * (1 - seg(tl, tl + 0.35));
        turn(B.Waist, Q().setFromAxisAngle(X, pitch));
        // shoulders lead the hips through the turn; the head finds the basket early
        const sep = sign * 0.42 * Math.sin(Math.PI * u) * (1 - air);
        turn(B.Spine02, Q().setFromAxisAngle(UP, sep));
        const look = clamp(wrap(shot.toBasket - heading), -1.1, 1.1) * seg(f.turnStart, f.turnStart + f.turnTime * 0.6);
        turn(B.Neck, Q().setFromAxisAngle(UP, look * 0.7 - sep * 0.5)); turn(B.Neck, Q().setFromAxisAngle(X, -pitch * 0.6));
        // feet: the pivot foot stays planted (turning on the ball of the foot), the other one steps round it; in the
        // air both tuck under the hips; they land apart
        const pivot = shot.pivotSide, freeSide = pivot === 'L' ? 'R' : 'L', ps = pivot === 'L' ? 1 : -1;
        const feet = {}, yaw = { L: 0.12, R: 0.12 };
        if (t < f.takeoff) {
            const stepU = seg(f.turnStart, f.takeoff), lift = 0.13 * Math.sin(Math.PI * stepU);
            feet[pivot] = shot.pivotWorld ? V(shot.pivotWorld.x, 0.09, shot.pivotWorld.z) : world(V(shot.pivotLocal.x, 0.09, shot.pivotLocal.z));
            const fx = -ps * lerp(0.2, 0.34, stepU), fz = lerp(0.12, -0.08, stepU);
            feet[freeSide] = world(V(fx, 0.09 + lift, fz));
            yaw[pivot] = -sign * amount * ease * 0.15;
        } else {
            const tuck = air < 1 ? 0.12 * Math.sin(Math.PI * air) : 0, spread = lerp(0.16, 0.2, seg(tl - 0.05, tl + 0.1));
            feet.L = world(V(spread, 0.09 + jump * 1.0 + tuck, -0.06)); feet.R = world(V(-spread, 0.09 + jump * 1.0 + tuck, 0.06));
        }
        shotLegs(X, jump, feet, yaw, t > f.takeoff && t < tl ? -0.35 * Math.sin(Math.PI * air) : 0);
        // the ball: protected at the chest through the turn, up to the set point as the jump starts, released facing the rim
        const G = V(-0.05, 1.18, 0.27), P = V(-0.17, 1.82, 0.22), E = V(-0.17, 2.0, 0.34);
        const r = f.release, raise = Math.max(f.turnStart + 0.12, f.takeoff - 0.1);
        const b = t < f.gatherEnd ? C(shot.p0).lerp(G, seg(f.gatherStart, f.gatherEnd)) : t < raise ? C(G) : t < r - 0.1 ? C(G).lerp(P, seg(raise, r - 0.1))
            : C(P).lerp(E, Math.pow(clamp((t - (r - 0.1)) / 0.1, 0, 1), 2));
        b.y += jump - crouch * 0.6 * (1 - seg(raise, r - 0.1));
        if (t < f.gatherEnd) { const q = (t - f.gatherStart) / Math.max(0.05, f.gatherEnd - f.gatherStart); if (q > 0) b.y += shot.vy * 0.25 * q * (1 - q) * (1 - q); }
        shotArms(b, seg(raise, r - 0.1), seg(r - 0.18, r), seg(r, r + 0.16), seg(tl + 0.3, tl + 0.8));
        ballLocal.copy(b);
        label = t < f.brake ? 'BRAKING' : t < f.turnStart ? 'GATHER' : t < f.takeoff ? 'TURNAROUND' : t < r - 0.02 ? 'TAKEOFF' : t < r + 0.04 ? 'RELEASE'
            : t < tl - 0.02 ? 'FOLLOW_THROUGH' : t < tl + 0.2 ? 'LANDING' : 'RECOVERY';
    }

    /* ---------- Logo / Full Court: the approved clips, root motion carried by the player ---------- */
    function clipShot(a) {
        const c = shot.clip, ac = shot.action;
        ac.time = Math.min(a, c.duration); mixer.update(0); actor.updateMatrixWorld(true);
        clipFix();
        const mid = wp(B.LHand).add(wp(B.RHand)).multiplyScalar(0.5);
        const bw = mid.add(local(V(0, 0.08, 0.08)));
        bw.lerp(world(C(shot.p0)), Math.pow(1 - clamp(a / 0.35, 0, 1), 2));
        ballLocal.copy(actor.worldToLocal(C(bw)));
        const r = shot.releaseTime;
        label = a < r * 0.45 ? 'GATHER' : a < r - 0.05 ? 'SHOOTING' : a < r + 0.06 ? 'RELEASE' : a < c.duration - 0.45 ? 'FOLLOW_THROUGH' : 'RECOVERY';
    }
    // the mocap clip's root is higher than the rest pose and travels: lower it to the floor, carry the travel on the actor
    function clipFix() {
        if (shot.out && B.Hip.position.distanceToSquared(shot.out) < 1e-14) return;      // the mixer did not rewrite the hips
        const hl = actor.worldToLocal(wp(B.Hip)), dx = hl.x - shot.h0.x, dz = hl.z - shot.h0.z;
        hl.x = shot.h0.x; hl.z = shot.h0.z; hl.y -= shot.y0;
        B.Hip.position.copy(B.Hip.parent.worldToLocal(world(hl))); B.Hip.updateWorldMatrix(false, true); shot.out = B.Hip.position.clone();
        const pd = shot.pd, w = local(V(dx - pd[0], 0, dz - pd[1])); pd[0] = dx; pd[1] = dz;
        shot.drift.x += w.x; shot.drift.z += w.z;
        actor.position.x += w.x; actor.position.z += w.z; actor.updateMatrixWorld(true);
    }

    /* ---------- public ---------- */
    /**
     * Start a shot from the current pose. Kinds: 'formF' | 'clip' | 'fadeaway'.
     * @param {object} plan immersive/shotTiming.js planShot
     * @param {{ x:number, z:number, heading:number, speed:number, toBasket:number, clipName?: string, releaseTime?: number,
     *           category: string, distance: number, brake?: number }} c
     */
    function beginShot(plan, c) {
        frame0(); restoreRaw();
        const p0 = new T.Vector3().copy(ballLocal);
        startFade(plan.anim === 'clip' ? 0.25 : 0.35);
        const k = clamp((c.speed - 1.5) / 2.8, 0, 1);
        shot = { plan, anim: plan.anim, t: 0, p0, vy, k, released: false, drift: { x: 0, z: 0 } };
        if (plan.anim === 'formF') {
            const cat = c.category === 'free_throw' ? 'free_throw' : c.category === 'two' ? 'two' : c.distance >= FORM_F.deepFrom ? 'deep' : 'three';
            shot.J = FORM_F.jump[cat] + FORM_F.moveJump * k; shot.jd = FORM_F.airTime[cat] + FORM_F.moveAir * k;
            shot.crouch = cat === 'free_throw' ? 0.75 : cat === 'deep' ? 1.15 : 1;
        } else if (plan.anim === 'fadeaway') {
            const f = plan.fade;
            shot.turn = plan.turn; shot.h0 = c.heading; shot.toBasket = c.toBasket;
            shot.pivotSide = plan.turn.sign < 0 ? 'R' : 'L';
            const ps = shot.pivotSide === 'L' ? 1 : -1;
            shot.pivotLocal = { x: ps * 0.17, z: 0.05 };
            shot.pivotWorld = null; shot.rootTake = new T.Vector3(c.x, 0, c.z);
            shot.awayDir = { x: Math.sin(c.toBasket), z: Math.cos(c.toBasket) };       // facing the basket at release
            shot.brakeDrop = clamp(c.brake || 0, 0, 1) * 0.12;
            shot.f = f;
        } else {
            const cl = clips[c.clipName];
            if (!cl) throw new Error('player-rig: no clip ' + c.clipName);
            mixer.stopAllAction(); mixer.uncacheClip(cl);                // fresh bindings: their originals are the rest pose
            reset();
            const ac = mixer.clipAction(cl); ac.setLoop(T.LoopOnce, 1); ac.clampWhenFinished = true; ac.reset().play(); ac.paused = true; ac.time = 0;
            mixer.update(0); actor.updateMatrixWorld(true);
            shot.clip = cl; shot.action = ac; shot.releaseTime = Number(c.releaseTime) || plan.tIdeal;
            shot.y0 = Math.min(wp(B.LFoot).y, wp(B.RFoot).y) - 0.09 - actor.position.y;
            shot.h0 = actor.worldToLocal(wp(B.Hip)).clone(); shot.pd = [0, 0]; shot.out = null;
        }
        label = plan.anim === 'fadeaway' && plan.fade.brake > 0 ? 'BRAKING' : 'GATHER';
    }

    /**
     * One shot frame at animation time a (s). The court moves the actor for Form F (momentum drift, facing); the
     * fadeaway and the clips move it themselves (pivot, travel, root motion): read back position / heading after.
     */
    function shotFrame(a, dt, st) {
        frame0(); restoreRaw();
        time += dt;
        if (st) { actor.position.set(st.x, 0, st.z); actor.rotation.y = st.heading; actor.updateMatrixWorld(true); }
        if (shot.anim === 'fadeaway' && !shot.pivotWorld && a >= shot.plan.fade.turnStart - 1e-6) {
            // plant the pivot foot where the hips' frame has it at the start of the turn
            const pl = shot.pivotLocal, hd = actor.rotation.y, cs = Math.cos(hd), sn = Math.sin(hd);
            shot.pivotWorld = { x: actor.position.x + pl.x * cs + pl.z * sn, z: actor.position.z - pl.x * sn + pl.z * cs };
            shot.h0 = hd;
        }
        if (shot.anim === 'fadeaway') { if (!shot.pivotWorld) { shot.rootTake.set(actor.position.x, 0, actor.position.z); } fadeShot(Math.max(a, 0)); }
        else if (shot.anim === 'clip') clipShot(a);
        else formShot(a);
        blend(dt);
        shot.t = a;
        ballSpin += dt * 2;
        return hasBall();
    }
    /** back to locomotion (with a blend from the last shot pose) */
    function endShot() {
        frame0(); restoreRaw();
        startFade(0.5);
        if (shot && shot.action) { shot.action.stop(); }
        shot = null; bp = 0; from = side; cross = nx = false;
    }
    /** a locomotion frame: the actor at (x, z, heading), the dribble (hasBall) or empty hands */
    let lastHas = null;
    function locomotion(dt, st) {
        frame0(); restoreRaw();
        time += dt;
        const hb = st.hasBall !== false;
        if (lastHas !== null && hb !== lastHas && !fade) startFade(0.28);       // the ball arrives / leaves: no snap
        lastHas = hb;
        actor.position.set(st.x, 0, st.z); actor.rotation.y = st.heading; actor.updateMatrixWorld(true);
        pose(dt, st);
        blend(dt);
    }
    function hasBall() { return !!shot ? !shot.released : hasBallNow; }
    /** the ball (world) as the hands / dribble have it now */
    function ballWorld(out = ballOut) { return actor.localToWorld(out.copy(ballLocal)); }
    function markReleased() { if (shot) shot.released = true; }
    function boneWorld(name, out = new T.Vector3()) {
        const map = { hips: 'Hip', head: 'Head', hand_R: 'RHand', hand_L: 'LHand', foot_R: 'RFoot', foot_L: 'LFoot', toe_R: 'RToeBase', toe_L: 'LToeBase' };
        const b = B[map[name] || name];
        return b ? b.getWorldPosition(out) : null;
    }
    function dispose() {
        mixer.stopAllAction(); mixer.uncacheRoot(model);
        const geos = new Set(), mats = new Set(), texs = new Set(), skels = new Set();
        for (const m of meshes) {
            geos.add(m.geometry); if (m.skeleton) skels.add(m.skeleton);
            for (const mt of Array.isArray(m.material) ? m.material : [m.material]) {
                if (!mt) continue; mats.add(mt);
                for (const k in mt) { const v = mt[k]; if (v && v.isTexture) texs.add(v); }
            }
        }
        geos.forEach(g => g.dispose()); texs.forEach(t => t.dispose()); mats.forEach(m => m.dispose()); skels.forEach(s => s.dispose());
        if (actor.parent) actor.parent.remove(actor);
    }

    return {
        group: actor, meshes, clips, meta, nativeHeight, scale: holder.scale.x,
        setShadows, locomotion, beginShot, shotFrame, endShot, ballWorld, markReleased, boneWorld, dispose,
        get hasBall() { return hasBall(); },
        get inShot() { return !!shot; },
        get blending() { return fade !== null; },
        get state() { return label; },
        get ballSpin() { return ballSpin; },
        get dribble() { return { phase: bp, side: side < 0 ? 'R' : 'L', cross, gait: phase }; },
        get shotInfo() { return shot ? { anim: shot.anim, t: shot.t, released: shot.released, drift: { ...shot.drift }, pivot: shot.pivotWorld ? { ...shot.pivotWorld } : null,
                                         pivotSide: shot.pivotSide || null, clip: shot.clip ? shot.clip.name : null } : null; }
    };
}
