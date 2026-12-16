/**
 * Phase 20A · Remastered Scene (Neon)
 * buildScene(quality, { gltf, player, reduced = false, env }) -> {
 *   renderer, scene, camera, canvas, ball, shadow, hoop, board, net, knots, netSim, rimPivot, ring,
 *   rim, dots, spotMark, retryMark, chip, tex, arc, label, bannerEl, offEl, offArrow, level, q,
 *   netBall, floor, model, modelInfo, update, animating, setEnv, render, resize, syncBallShadow, dispose
 * }
 * quality is 'low' or 'high'. gltf and player are nullable and reused across quality changes.
 * The default evening court has clear weather and clear colour #040507. The opaque board matches
 * the backboard collider exactly. sceneInfo() reads tex.ball (CanvasTexture) and tex.ballBump
 * (CanvasTexture or null). Other implementation details may change between builds.
 * env is optional, reserved for visual presets and weather parameters from gameplay (§5.6):
 *   { timeOfDay?: 'night'|'dusk'|'day', weather?: 'clear'|'rain'|'breeze', surface?: 'asphalt'|'wood', wind?: { x, z } }
 * update(dt, { reduced, camera, env? }) advances visual-only atmosphere/weather and honours live reduced motion.
 * animating is false on Low clear weather and always false when reduced is true.
 * render() draws the scene. resize(w, h) sizes the renderer in CSS pixels. The court sets projection.
 * syncBallShadow(pos, visible) follows the drawn ball in world coordinates.
 * addModel(three, gltf) attaches the court, fills model and modelInfo, places floodlight FX and hides floor.
 * addPlayer(three, player) applies shadows, scene-consistent PBR material tuning and attaches player.group.
 * dispose() frees scene GPU resources and the renderer. The court detaches the reusable rig first
 * and owns the model loads, rig lifetime, canvas and DOM overlays.
 */
import * as THREE from '../../vendor/three/0.187.0/three.module.js';
import { SUPPORT_MODEL } from '../core/colliders.js';
import { BALL, BACKBOARD, COURT, LINES, RIM } from '../core/courtSpec.js';
import { QUALITY_LEVELS } from '../core/themes.js';
import { createNetSim, createHoopShake } from './netSim.js';
import { placeCourtModel, applyCourtEnv } from './courtModel.js';

const SCENE3D = Object.freeze({ bg: 0x040507, fogNear: 28, fogFar: 82, exposure: 1.08 });
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

const ENV_PRESETS = Object.freeze({
    night: Object.freeze({
        clearHex: 0x040507, fogHex: 0x090F1C, fogNear: 28, fogFar: 84, exposure: 1.08,
        zenith: [0.020, 0.038, 0.085], mid: [0.055, 0.098, 0.190], horizon: [0.125, 0.155, 0.235],
        glow: [0.28, 0.21, 0.16], ground: [0.020, 0.025, 0.040],
        sunDir: [-0.36, 0.34, 0.87], sunColor: [0.85, 0.91, 1.0], sunStrength: 0.45,
        hemiSky: 0x7698CE, hemiGround: 0x201A16, hemiHigh: 0.50, hemiLow: 0.90,
        dirColor: 0xFFEED2, dirHigh: 1.55, dirLow: 1.0, dirPos: [10, 18, -11],
        keyColor: 0xFFEBCC, keyInt: 120, backColor: 0x94BEFF, backInt: 74, floodInt: 95,
        starsOpacity: 0.82, floodFx: 1.0, skylineTint: 0x080D18
    }),
    dusk: Object.freeze({
        clearHex: 0x161426, fogHex: 0x2A2338, fogNear: 30, fogFar: 90, exposure: 1.06,
        zenith: [0.085, 0.115, 0.265], mid: [0.420, 0.220, 0.310], horizon: [0.890, 0.490, 0.280],
        glow: [1.0, 0.65, 0.32], ground: [0.06, 0.05, 0.07],
        sunDir: [-0.82, 0.14, 0.55], sunColor: [1.0, 0.72, 0.40], sunStrength: 1.15,
        hemiSky: 0xD99A82, hemiGround: 0x2B2226, hemiHigh: 0.85, hemiLow: 1.15,
        dirColor: 0xFFC48C, dirHigh: 1.55, dirLow: 1.25, dirPos: [-14, 10, 12],
        keyColor: 0xFFE2BA, keyInt: 85, backColor: 0xB89EE8, backInt: 45, floodInt: 70,
        starsOpacity: 0.28, floodFx: 0.65, skylineTint: 0x151120
    }),
    day: Object.freeze({
        clearHex: 0x4D82B8, fogHex: 0x9EC2DE, fogNear: 38, fogFar: 105, exposure: 1.0,
        zenith: [0.140, 0.380, 0.680], mid: [0.390, 0.640, 0.860], horizon: [0.780, 0.870, 0.940],
        glow: [0.95, 0.94, 0.88], ground: [0.18, 0.20, 0.22],
        sunDir: [0.42, 0.76, -0.49], sunColor: [1.0, 0.96, 0.86], sunStrength: 0.9,
        hemiSky: 0xCFE6FF, hemiGround: 0x585E64, hemiHigh: 1.15, hemiLow: 1.45,
        dirColor: 0xFFF5E2, dirHigh: 2.15, dirLow: 1.85, dirPos: [14, 22, -12],
        keyColor: 0xFFF3DC, keyInt: 18, backColor: 0xB8D6FF, backInt: 15, floodInt: 12,
        starsOpacity: 0.0, floodFx: 0.0, skylineTint: 0x2B3B4C
    })
});

const DEFAULT_FLOOD_POS = Object.freeze([
    Object.freeze({ x: 0.7, y: 6.55, z: -10.2 }),
    Object.freeze({ x: 0.7, y: 6.55, z: 10.75 }),
    Object.freeze({ x: 23.5, y: 6.55, z: -10.2 }),
    Object.freeze({ x: 23.5, y: 6.55, z: 10.75 })
]);

function normalizeEnv(raw) {
    const e = raw && typeof raw === 'object' ? raw : {};
    const timeOfDay = e.timeOfDay === 'dusk' || e.timeOfDay === 'day' ? e.timeOfDay : 'night';
    const weather = e.weather === 'rain' || e.weather === 'breeze' ? e.weather : 'clear';
    const surface = e.surface === 'wood' ? 'wood' : 'asphalt';
    const wx = e.wind && Number.isFinite(e.wind.x) ? clamp(e.wind.x, -12, 12) : (weather === 'rain' ? -1.4 : 0.6);
    const wz = e.wind && Number.isFinite(e.wind.z) ? clamp(e.wind.z, -12, 12) : (weather === 'rain' ? 0.9 : 0.35);
    return { timeOfDay, weather, surface, wind: { x: wx, z: wz } };
}

/* ---------- Procedural canvas textures (painted once per size, cached across quality rebuilds; zero network) ---------- */
const painted = new Map();
const paintOnce = (key, make) => { if (!painted.has(key)) painted.set(key, make()); return painted.get(key); };
const mkCanvas = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };
function seeded(seed) { let x = seed >>> 0; return () => { x = (x * 1664525 + 1013904223) >>> 0; return x / 4294967296; }; }

/** Rich 8-panel pebbled leather basketball: colour + height bump + (High) tangent-space normal & roughness maps. */
function paintBall(W, H, withBump, withNormal) {
    return paintOnce('ball20a_' + W + 'x' + H + (withBump ? 'b' : '') + (withNormal ? 'n' : ''), () => {
        const rnd = seeded(7), r = (a, b) => a + rnd() * (b - a);
        const cb = mkCanvas(W, H), gb = cb.getContext('2d');
        gb.fillStyle = '#787878'; gb.fillRect(0, 0, W, H);
        const k = W / 1024, pebbles = Math.round(92000 * (W * H) / (1024 * 512));
        for (let i = 0; i < pebbles; i++) {
            const x = rnd() * W, y = rnd() * H, lat = (0.5 - y / H) * Math.PI;
            const sx = Math.min(1 / Math.max(0.12, Math.cos(lat)), 8);
            const rr = r(0.65, 1.35) * Math.max(k, 0.5);
            gb.fillStyle = 'rgba(255,255,255,' + r(0.24, 0.52).toFixed(2) + ')';
            gb.beginPath(); gb.ellipse(x, y, rr * sx, rr, 0, 0, Math.PI * 2); gb.fill();
        }
        const bimg = gb.getImageData(0, 0, W, H), bd = bimg.data;
        const cm = mkCanvas(W, H), gm = cm.getContext('2d'), cimg = gm.createImageData(W, H), cd = cimg.data;
        const crCanvas = withNormal ? mkCanvas(W, H) : null;
        const gr = crCanvas ? crCanvas.getContext('2d') : null;
        const rimg = gr ? gr.createImageData(W, H) : null, rd = rimg ? rimg.data : null;
        const heightBuf = withNormal ? new Float32Array(W * H) : null;
        const SEAM = 0.0205 * Math.max(1, 512 / H);
        for (let y = 0; y < H; y++) {
            const th = Math.PI * (y + 0.5) / H, st = Math.sin(th), ct = Math.cos(th);
            for (let x = 0; x < W; x++) {
                const ph = 2 * Math.PI * (x + 0.5) / W, dx = -Math.cos(ph) * st, dy = ct, dz = Math.sin(ph) * st;
                const dA = Math.abs(Math.asin(clamp(dx, -1, 1))), dB = Math.abs(Math.asin(clamp(dy, -1, 1)));
                const ang = Math.acos(Math.min(1, Math.abs(dx))), psi = Math.atan2(dz, dy);
                const dC = Math.abs(ang - (0.86 + 0.3 * Math.cos(2 * psi))) * 0.9;
                const sd = Math.min(dA, dB, dC);
                const seam = 1 - Math.min(1, Math.max(0, (sd - SEAM * 0.52) / (SEAM * 0.55)));
                const edge = Math.max(0, 1 - sd / (SEAM * 2.5));
                const pIdx = y * W + x, i = pIdx * 4, peb = bd[i] / 255, n = 0.92 + 0.08 * rnd();
                // Deep game-leather orange-amber with subtle micro-pebble contrast and recessed dark rubber channels
                let cr = 204 * (0.76 + 0.34 * peb) * n, cg = 84 * (0.75 + 0.34 * peb) * n, cbl = 30 * (0.78 + 0.30 * peb) * n;
                cr *= 1 - 0.20 * edge; cg *= 1 - 0.20 * edge; cbl *= 1 - 0.20 * edge;
                cd[i] = cr + (20 - cr) * seam; cd[i + 1] = cg + (17 - cg) * seam; cd[i + 2] = cbl + (15 - cbl) * seam; cd[i + 3] = 255;
                const bv = bd[i] * (1 - 0.45 * edge) * (1 - 0.88 * seam);
                bd[i] = bd[i + 1] = bd[i + 2] = bv;
                if (heightBuf) heightBuf[pIdx] = bv / 255;
                if (rd) {
                    const rough = clamp(0.56 + 0.14 * (1 - peb) + 0.32 * seam, 0.45, 0.96);
                    const rv = Math.round(rough * 255);
                    rd[i] = rd[i + 1] = rd[i + 2] = rv; rd[i + 3] = 255;
                }
            }
        }
        gm.putImageData(cimg, 0, 0);
        if (withBump) gb.putImageData(bimg, 0, 0);
        if (gr && rimg) gr.putImageData(rimg, 0, 0);
        let cn = null;
        if (withNormal && heightBuf) {
            cn = mkCanvas(W, H);
            const gn = cn.getContext('2d'), nimg = gn.createImageData(W, H), nd = nimg.data;
            const strength = 2.6;
            for (let y = 0; y < H; y++) {
                const ym = Math.max(0, y - 1), yp = Math.min(H - 1, y + 1);
                for (let x = 0; x < W; x++) {
                    const xm = (x - 1 + W) % W, xp = (x + 1) % W;
                    const gx = (heightBuf[y * W + xp] - heightBuf[y * W + xm]) * strength;
                    const gy = (heightBuf[yp * W + x] - heightBuf[ym * W + x]) * strength;
                    let nx = -gx, ny = -gy, nz = 1.0;
                    const inv = 1 / Math.hypot(nx, ny, nz);
                    nx *= inv; ny *= inv; nz *= inv;
                    const i = (y * W + x) * 4;
                    nd[i] = Math.round((nx * 0.5 + 0.5) * 255);
                    nd[i + 1] = Math.round((ny * 0.5 + 0.5) * 255);
                    nd[i + 2] = Math.round((nz * 0.5 + 0.5) * 255);
                    nd[i + 3] = 255;
                }
            }
            gn.putImageData(nimg, 0, 0);
        }
        return { map: cm, bump: withBump ? cb : null, normal: cn, rough: crCanvas };
    });
}

function paintWood(S) {
    return paintOnce('wood20a_' + S, () => {
        const rnd = seeded(11), r = (a, b) => a + rnd() * (b - a), c = mkCanvas(S, S), g = c.getContext('2d'), plank = S / 16;
        for (let px = 0; px < S; px += plank) {
            let y = -rnd() * S;
            while (y < S) {
                const L = r(0.25, 0.6) * S, li = r(72, 86);
                g.fillStyle = 'hsl(30,26%,' + li + '%)'; g.fillRect(px, y, plank, L);
                for (let k = 0; k < 18; k++) {
                    g.strokeStyle = 'hsla(27,28%,' + (li - r(10, 22)) + '%,' + r(0.10, 0.26).toFixed(2) + ')';
                    g.lineWidth = r(0.5, 1.6) * S / 1024;
                    const gx = px + r(2, plank - 2), amp = r(0.5, 3) * S / 1024, fr = r(0.004, 0.02) * 1024 / S, phs = r(0, 6);
                    g.beginPath(); for (let yy = y; yy < y + L; yy += 6) g.lineTo(gx + Math.sin(yy * fr + phs) * amp, yy); g.stroke();
                }
                g.fillStyle = 'rgba(35,24,14,.45)'; g.fillRect(px, y + L - 1, plank, 2);
                y += L;
            }
            g.fillStyle = 'rgba(28,18,10,.48)'; g.fillRect(px, 0, Math.max(1, S / 700), S);
        }
        return c;
    });
}

function paintAsphalt(S) {
    return paintOnce('asphalt20a_' + S, () => {
        const rnd = seeded(13), c = mkCanvas(S, S), g = c.getContext('2d');
        g.fillStyle = '#c8ced6'; g.fillRect(0, 0, S, S);
        for (let i = 0; i < S * S / 5; i++) {
            const v = 135 + Math.floor(rnd() * 100);
            g.fillStyle = 'rgb(' + v + ',' + v + ',' + (v + 4) + ')';
            g.fillRect(rnd() * S, rnd() * S, 1 + rnd() * 1.6, 1 + rnd() * 1.6);
        }
        return c;
    });
}

/** Opaque pro acrylic/framed backboard painted inside the exact collider dimensions + optional roughness map. */
function paintBoard(S, withRough) {
    return paintOnce('board20a_' + S + (withRough ? 'r' : ''), () => {
        const W = S, Hh = Math.round(S * BACKBOARD.height / BACKBOARD.width);
        const c = mkCanvas(W, Hh), g = c.getContext('2d');
        // Subtle frosted acrylic sheen gradient
        const grd = g.createLinearGradient(0, 0, W * 0.4, Hh);
        grd.addColorStop(0, '#eef3f7'); grd.addColorStop(0.45, '#fbfcfe'); grd.addColorStop(1, '#dce3ea');
        g.fillStyle = grd; g.fillRect(0, 0, W, Hh);
        // Subtle diagonal glass highlight reflection
        const sheen = g.createLinearGradient(0, 0, W, Hh * 0.6);
        sheen.addColorStop(0, 'rgba(255,255,255,0)');
        sheen.addColorStop(0.44, 'rgba(255,255,255,0.22)');
        sheen.addColorStop(0.52, 'rgba(255,255,255,0.04)');
        sheen.addColorStop(1, 'rgba(255,255,255,0)');
        g.fillStyle = sheen; g.fillRect(0, 0, W, Hh);
        const px = W / BACKBOARD.width;
        const frame = 0.036 * px;
        // Dark anodized aluminum outer frame + inner metallic bevel
        g.strokeStyle = '#1e2329'; g.lineWidth = frame * 2; g.strokeRect(0, 0, W, Hh);
        g.strokeStyle = 'rgba(255,255,255,0.55)'; g.lineWidth = Math.max(1, 0.006 * px);
        g.strokeRect(frame * 1.05, frame * 1.05, W - frame * 2.1, Hh - frame * 2.1);
        // Regulation pro red-orange outer inner-border & official 0.59 m × 0.45 m shooter's square
        const lineW = Math.max(2, 0.046 * px);
        g.strokeStyle = '#d13a24'; g.lineWidth = lineW * 0.72;
        const pad = frame + lineW * 0.65;
        g.strokeRect(pad, pad, W - pad * 2, Hh - pad * 2);
        // Shooter's square: bottom at RIM.topHeight (3.05 m), height 0.45 m, width 0.59 m
        const sqW = 0.59 * px, sqH = 0.45 * px;
        const sqBottomFromBottom = (RIM.topHeight - BACKBOARD.min.y) * px;
        const sqX = (W - sqW) / 2, sqY = Hh - sqBottomFromBottom - sqH;
        g.strokeStyle = '#d13a24'; g.lineWidth = lineW * 0.8;
        g.strokeRect(sqX, sqY, sqW, sqH);
        // Subtle mounting plate shadow behind rim bracket + 4 corner rivets
        g.fillStyle = 'rgba(24,28,34,0.16)';
        g.fillRect(W / 2 - 0.075 * px, Hh - sqBottomFromBottom - 0.02 * px, 0.15 * px, 0.10 * px);
        g.fillStyle = '#3c434d';
        const rOff = frame * 0.55, rRad = Math.max(1.5, 0.008 * px);
        for (const [rx, ry] of [[rOff, rOff], [W - rOff, rOff], [rOff, Hh - rOff], [W - rOff, Hh - rOff]]) {
            g.beginPath(); g.arc(rx, ry, rRad, 0, Math.PI * 2); g.fill();
        }
        let rCan = null;
        if (withRough) {
            rCan = mkCanvas(W, Hh);
            const rg = rCan.getContext('2d');
            rg.fillStyle = '#323232'; rg.fillRect(0, 0, W, Hh);                    // glossy acrylic (~0.20)
            rg.strokeStyle = '#888888'; rg.lineWidth = frame * 2; rg.strokeRect(0, 0, W, Hh);  // satin metal frame (~0.53)
            rg.strokeStyle = '#666666'; rg.lineWidth = lineW * 0.8;
            rg.strokeRect(pad, pad, W - pad * 2, Hh - pad * 2);
            rg.strokeRect(sqX, sqY, sqW, sqH);
        }
        return { map: c, rough: rCan };
    });
}

function paintRope() {
    return paintOnce('rope20a', () => {
        const W = 64, Hh = 128, c = mkCanvas(W, Hh), g = c.getContext('2d');
        g.fillStyle = '#cdc9be'; g.fillRect(0, 0, W, Hh);
        for (let k = -Hh; k < Hh * 2; k += 12) {
            const grd = g.createLinearGradient(0, k, W, k + 22);
            grd.addColorStop(0, 'rgba(255,255,252,0.96)');
            grd.addColorStop(0.45, 'rgba(242,238,230,0.82)');
            grd.addColorStop(0.85, 'rgba(130,126,118,0.68)');
            grd.addColorStop(1, 'rgba(95,92,86,0.55)');
            g.strokeStyle = grd; g.lineWidth = 8;
            g.beginPath(); g.moveTo(0, k); g.lineTo(W, k + 22); g.stroke();
        }
        return c;
    });
}

function paintStanchion() {
    return paintOnce('stanchion20a', () => {
        const W = 128, H = 256, c = mkCanvas(W, H), g = c.getContext('2d');
        // Upper painted powder-coat steel + lower dark padded pole wrap with stitched panels
        g.fillStyle = '#252a32'; g.fillRect(0, 0, W, H);
        const padTop = Math.round(H * 0.42);
        const grd = g.createLinearGradient(0, padTop, W, padTop);
        grd.addColorStop(0, '#161a20'); grd.addColorStop(0.5, '#262c36'); grd.addColorStop(1, '#14181e');
        g.fillStyle = grd; g.fillRect(0, padTop, W, H - padTop);
        // Subtle accent stripe on pole padding
        g.fillStyle = '#d9561a'; g.fillRect(0, padTop + 10, W, 6);
        g.fillStyle = 'rgba(255,255,255,0.08)';
        for (let y = padTop + 28; y < H; y += 26) g.fillRect(0, y, W, 2);
        return c;
    });
}

function paintRadialGlow(inner, mid, outer) {
    return paintOnce('glow20a_' + inner + '_' + mid, () => {
        const S = 128, c = mkCanvas(S, S), g = c.getContext('2d');
        const r = g.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
        r.addColorStop(0, inner); r.addColorStop(0.28, mid); r.addColorStop(1, outer);
        g.fillStyle = r; g.fillRect(0, 0, S, S);
        return c;
    });
}

function paintSoftBlob() {
    return paintOnce('blob20a', () => {
        const S = 64, c = mkCanvas(S, S), g = c.getContext('2d');
        const r = g.createRadialGradient(S / 2, S / 2, 2, S / 2, S / 2, S / 2);
        r.addColorStop(0, 'rgba(0,0,0,0.85)');
        r.addColorStop(0.55, 'rgba(0,0,0,0.42)');
        r.addColorStop(1, 'rgba(0,0,0,0)');
        g.fillStyle = r; g.fillRect(0, 0, S, S);
        return c;
    });
}

/** Distant urban park treeline & city skyline ring (alpha silhouette + tiny warm distant windows). */
function paintSkyline(W, H) {
    return paintOnce('skyline20a_' + W + 'x' + H, () => {
        const rnd = seeded(204), c = mkCanvas(W, H), g = c.getContext('2d');
        const baseY = Math.round(H * 0.88);
        // Distant low city buildings
        g.fillStyle = 'rgba(14,20,34,0.82)';
        let x = 0;
        while (x < W) {
            const bw = Math.round((16 + rnd() * 44) * W / 1024);
            const bh = Math.round((18 + rnd() * 68) * H / 256);
            if (rnd() > 0.25) {
                g.fillRect(x, baseY - bh, bw, bh + (H - baseY));
                // Occasional subtle warm distant apartment windows
                g.fillStyle = 'rgba(255,214,148,0.42)';
                for (let wy = baseY - bh + 5; wy < baseY - 12; wy += 6) {
                    for (let wx = x + 3; wx < x + bw - 4; wx += 5) {
                        if (rnd() > 0.78) g.fillRect(wx, wy, 2, 2);
                    }
                }
                g.fillStyle = 'rgba(14,20,34,0.82)';
            }
            x += bw + Math.round(rnd() * 8 * W / 1024);
        }
        // Closer dark park treeline silhouette
        g.fillStyle = '#090e18';
        g.fillRect(0, baseY - 6, W, H - baseY + 6);
        for (let i = 0; i < 110; i++) {
            const tx = rnd() * W, rad = (10 + rnd() * 24) * W / 1024;
            const ty = baseY - (4 + rnd() * 22) * H / 256;
            g.beginPath(); g.arc(tx, ty, rad, 0, Math.PI * 2); g.fill();
        }
        return c;
    });
}

/** Scene GPU textures (shared cached canvases; GPU textures belong to this scene and are freed in dispose()). */
function textures(q) {
    const tex = [];
    const mk = (canvas, srgb, setup) => {
        const t = new THREE.CanvasTexture(canvas);
        if (srgb) t.colorSpace = THREE.SRGBColorSpace;
        if (setup) setup(t);
        tex.push(t);
        return t;
    };
    const bc = paintBall(q.ballTexture[0], q.ballTexture[1], q.ballBump, q.ballNormal);
    const ball = mk(bc.map, true);
    const ballBump = bc.bump ? mk(bc.bump, false) : null;
    const ballNormal = bc.normal ? mk(bc.normal, false) : null;
    const ballRough = bc.rough ? mk(bc.rough, false) : null;
    const rep = t => { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(14, 14); };
    const wood = mk(paintWood(q.floorTexture), true, rep);
    const asphalt = mk(paintAsphalt(q.floorTexture), true, rep);
    const bd = paintBoard(q.boardTexture, q.shadows);
    const board = mk(bd.map, true);
    const boardRough = bd.rough ? mk(bd.rough, false) : null;
    const rope = q.knots ? mk(paintRope(), true, t => { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(1, 14); }) : null;
    const stanchion = mk(paintStanchion(), true);
    const floodGlow = mk(paintRadialGlow('rgba(255,248,225,0.95)', 'rgba(255,205,125,0.42)', 'rgba(255,175,85,0)'), true);
    const moteGlow = q.ambientMotes > 0 ? mk(paintRadialGlow('rgba(255,242,208,0.9)', 'rgba(255,220,160,0.35)', 'rgba(255,200,120,0)'), true) : null;
    const blob = mk(paintSoftBlob(), false);
    const skyline = mk(paintSkyline(q.shadows ? 1024 : 512, q.shadows ? 256 : 128), true, t => { t.wrapS = THREE.RepeatWrapping; t.repeat.set(3, 1); });
    return { list: tex, ball, ballBump, ballNormal, ballRough, wood, asphalt, board, boardRough, rope, stanchion, floodGlow, moteGlow, blob, skyline };
}

/** Regulation 5 cm flat painted court lines (real lit triangle ribbon mesh instead of 1 px WebGL lines). */
function floorLines(segs, width, receiveShadow) {
    const pos = [], norm = [];
    const y = 0.0035, hw = (width || 0.05) * 0.5;
    const pushQuad = (ax, az, bx, bz) => {
        const dx = bx - ax, dz = bz - az, len = Math.hypot(dx, dz);
        if (len < 1e-5) return;
        const nx = -dz / len * hw, nz = dx / len * hw;
        const x0 = ax + nx, z0 = az + nz, x1 = ax - nx, z1 = az - nz;
        const x2 = bx + nx, z2 = bz + nz, x3 = bx - nx, z3 = bz - nz;
        pos.push(x0, y, z0, x2, y, z2, x1, y, z1, x1, y, z1, x2, y, z2, x3, y, z3);
        for (let k = 0; k < 6; k++) norm.push(0, 1, 0);
    };
    const pushArc = (cx, cz, r, a0, a1, n) => {
        const ri = r - hw, ro = r + hw;
        for (let i = 0; i < n; i++) {
            const t0 = a0 + (a1 - a0) * i / n, t1 = a0 + (a1 - a0) * (i + 1) / n;
            const c0 = Math.cos(t0), s0 = Math.sin(t0), c1 = Math.cos(t1), s1 = Math.sin(t1);
            pos.push(
                cx + ri * c0, y, cz + ri * s0,
                cx + ri * c1, y, cz + ri * s1,
                cx + ro * c0, y, cz + ro * s0,
                cx + ri * c1, y, cz + ri * s1,
                cx + ro * c1, y, cz + ro * s1,
                cx + ro * c0, y, cz + ro * s0
            );
            for (let k = 0; k < 6; k++) norm.push(0, 1, 0);
        }
    };
    const b = COURT.bounds;
    pushQuad(b.minX, b.minZ, b.maxX, b.minZ); pushQuad(b.maxX, b.minZ, b.maxX, b.maxZ);
    pushQuad(b.maxX, b.maxZ, b.minX, b.maxZ); pushQuad(b.minX, b.maxZ, b.minX, b.minZ);
    pushQuad(COURT.halfCourtX, b.minZ, COURT.halfCourtX, b.maxZ);
    pushArc(COURT.halfCourtX, 0, LINES.centreCircleRadius, 0, 2 * Math.PI, segs);
    const L = LINES.laneHalfWidth, ft = LINES.freeThrowX;
    pushQuad(b.minX, -L, ft, -L); pushQuad(ft, -L, ft, L); pushQuad(ft, L, b.minX, L);
    pushArc(ft, 0, LINES.centreCircleRadius, -Math.PI / 2, Math.PI / 2, Math.max(8, Math.round(segs / 2)));
    const cz = LINES.cornerThreeZ, ex = LINES.cornerThreeEndX, R = LINES.threePointRadius, a = Math.atan2(cz, ex);
    pushQuad(b.minX, cz, ex, cz); pushQuad(b.minX, -cz, ex, -cz);
    pushArc(0, 0, R, -a, a, segs);
    // Far-court key & three-point markings (symmetrical scenery around half court)
    const mirrorX = x => 2 * COURT.halfCourtX - x;
    pushQuad(b.maxX, -L, mirrorX(ft), -L); pushQuad(mirrorX(ft), -L, mirrorX(ft), L); pushQuad(mirrorX(ft), L, b.maxX, L);
    pushArc(mirrorX(ft), 0, LINES.centreCircleRadius, Math.PI / 2, 3 * Math.PI / 2, Math.max(8, Math.round(segs / 2)));
    pushQuad(b.maxX, cz, mirrorX(ex), cz); pushQuad(b.maxX, -cz, mirrorX(ex), -cz);
    pushArc(mirrorX(0), 0, R, Math.PI - a, Math.PI + a, segs);

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
    const mat = new THREE.MeshStandardMaterial({
        color: 0xF2EDE2, roughness: 0.72, metalness: 0.0, side: THREE.DoubleSide,
        polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.receiveShadow = !!receiveShadow;
    mesh.name = 'courtLines';
    return mesh;
}

/** Procedural PMREM IBL environment map (High only): twilight sky + 4 warm stadium light cards + ground bounce. */
function buildEnvMap(renderer, preset) {
    const pmrem = new THREE.PMREMGenerator(renderer);
    pmrem.compileEquirectangularShader();
    const envScene = new THREE.Scene();
    const skyGeo = new THREE.SphereGeometry(20, 20, 12);
    const skyMat = new THREE.ShaderMaterial({
        side: THREE.BackSide,
        uniforms: {
            uZenith: { value: new THREE.Color(...preset.zenith) },
            uHorizon: { value: new THREE.Color(...preset.horizon) },
            uGround: { value: new THREE.Color(...preset.ground) }
        },
        vertexShader: 'varying vec3 vDir; void main(){ vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
        fragmentShader: 'uniform vec3 uZenith, uHorizon, uGround; varying vec3 vDir; void main(){ float h = vDir.y; vec3 col = h >= 0.0 ? mix(uHorizon, uZenith, pow(clamp(h,0.0,1.0), 0.55)) : mix(uHorizon * 0.5, uGround, clamp(-h * 2.5, 0.0, 1.0)); gl_FragColor = vec4(col, 1.0); }'
    });
    envScene.add(new THREE.Mesh(skyGeo, skyMat));
    // Warm stadium floodlight emitter panels so metallic poles, rim, fences and wet asphalt get crisp specular highlights
    const cardGeo = new THREE.PlaneGeometry(5.5, 3.2);
    const cardIntensity = preset.floodFx > 0.1 ? 3.2 * preset.floodFx : 1.4;
    const cardMat = new THREE.MeshBasicMaterial({
        color: new THREE.Color(1.0 * cardIntensity, 0.88 * cardIntensity, 0.68 * cardIntensity),
        side: THREE.DoubleSide
    });
    const cardPos = [[-9, 8.5, -8], [-9, 8.5, 8], [9, 8.5, -8], [9, 8.5, 8]];
    for (const [cx, cy, cz] of cardPos) {
        const m = new THREE.Mesh(cardGeo, cardMat);
        m.position.set(cx, cy, cz);
        m.lookAt(0, 0, 0);
        envScene.add(m);
    }
    const rt = pmrem.fromScene(envScene, 0.035);
    skyGeo.dispose(); skyMat.dispose(); cardGeo.dispose(); cardMat.dispose();
    pmrem.dispose();
    return rt;
}

/** Procedural Sky Dome + subtle stars + distant park/city skyline ring. */
function createSkyRig(q, T, preset) {
    const group = new THREE.Group();
    group.name = 'skyRig';
    const skyUniforms = {
        uZenith: { value: new THREE.Color(...preset.zenith) },
        uMid: { value: new THREE.Color(...preset.mid) },
        uHorizon: { value: new THREE.Color(...preset.horizon) },
        uGlow: { value: new THREE.Color(...preset.glow) },
        uGround: { value: new THREE.Color(...preset.ground) },
        uSunDir: { value: new THREE.Vector3(...preset.sunDir).normalize() },
        uSunColor: { value: new THREE.Color(...preset.sunColor) },
        uSunStrength: { value: preset.sunStrength }
    };
    const skyMat = new THREE.ShaderMaterial({
        side: THREE.BackSide, depthWrite: false, fog: false,
        uniforms: skyUniforms,
        vertexShader: 'varying vec3 vDir; void main(){ vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
        fragmentShader: `
            uniform vec3 uZenith, uMid, uHorizon, uGlow, uGround, uSunDir, uSunColor;
            uniform float uSunStrength;
            varying vec3 vDir;
            void main(){
                vec3 d = normalize(vDir);
                float h = d.y;
                vec3 col;
                if (h >= 0.0) {
                    float t1 = smoothstep(0.0, 0.24, h);
                    float t2 = smoothstep(0.18, 0.82, h);
                    col = mix(uHorizon, uMid, t1);
                    col = mix(col, uZenith, t2);
                    float horizonBand = exp(-h * 9.0) * 0.45;
                    col += uGlow * horizonBand;
                    float sd = max(dot(d, uSunDir), 0.0);
                    col += uSunColor * (pow(sd, 12.0) * 0.22 + pow(sd, 240.0) * 0.95) * uSunStrength;
                } else {
                    col = mix(uHorizon * 0.45, uGround, smoothstep(0.0, -0.25, h));
                }
                gl_FragColor = vec4(col, 1.0);
            }`
    });
    const dome = new THREE.Mesh(new THREE.SphereGeometry(86, q.skySegments[0], q.skySegments[1]), skyMat);
    dome.position.set(COURT.halfCourtX, 0, 0);
    dome.renderOrder = -10;
    group.add(dome);

    // Distant park treeline & skyline ring
    const skyRingMat = new THREE.MeshBasicMaterial({
        map: T.skyline, color: 0xffffff, transparent: true, opacity: 0.92,
        side: THREE.BackSide, depthWrite: false, fog: false
    });
    const skyRing = new THREE.Mesh(new THREE.CylinderGeometry(58, 58, 22, q.shadows ? 40 : 24, 1, true), skyRingMat);
    skyRing.position.set(COURT.halfCourtX, 7.2, 0);
    skyRing.renderOrder = -8;
    group.add(skyRing);

    // Subtle twinkling stars on High
    let stars = null, starUniforms = null;
    if (q.skyStars > 0) {
        const rnd = seeded(91), n = q.skyStars;
        const pos = new Float32Array(n * 3), phase = new Float32Array(n), size = new Float32Array(n);
        for (let i = 0; i < n; i++) {
            const az = rnd() * Math.PI * 2;
            const el = 0.14 + Math.pow(rnd(), 0.72) * (Math.PI * 0.45 - 0.14);
            const r = 80;
            pos[i * 3] = COURT.halfCourtX + Math.cos(el) * Math.cos(az) * r;
            pos[i * 3 + 1] = Math.sin(el) * r;
            pos[i * 3 + 2] = Math.cos(el) * Math.sin(az) * r;
            phase[i] = rnd() * Math.PI * 2;
            size[i] = 1.3 + rnd() * 2.1;
        }
        const sGeo = new THREE.BufferGeometry();
        sGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
        sGeo.setAttribute('aPhase', new THREE.BufferAttribute(phase, 1));
        sGeo.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
        starUniforms = { uTime: { value: 0 }, uOpacity: { value: preset.starsOpacity } };
        const sMat = new THREE.ShaderMaterial({
            transparent: true, depthWrite: false, fog: false, blending: THREE.AdditiveBlending,
            uniforms: starUniforms,
            vertexShader: 'attribute float aPhase, aSize; uniform float uTime; varying float vTwinkle; void main(){ vTwinkle = 0.65 + 0.35 * sin(uTime * 1.4 + aPhase); vec4 mv = modelViewMatrix * vec4(position, 1.0); gl_PointSize = aSize; gl_Position = projectionMatrix * mv; }',
            fragmentShader: 'uniform float uOpacity; varying float vTwinkle; void main(){ float d = length(gl_PointCoord - vec2(0.5)); float a = smoothstep(0.5, 0.08, d) * vTwinkle * uOpacity; if (a < 0.01) discard; gl_FragColor = vec4(0.86, 0.92, 1.0, a); }'
        });
        stars = new THREE.Points(sGeo, sMat);
        stars.frustumCulled = false;
        stars.renderOrder = -9;
        group.add(stars);
    }

    function apply(p) {
        skyUniforms.uZenith.value.setRGB(...p.zenith);
        skyUniforms.uMid.value.setRGB(...p.mid);
        skyUniforms.uHorizon.value.setRGB(...p.horizon);
        skyUniforms.uGlow.value.setRGB(...p.glow);
        skyUniforms.uGround.value.setRGB(...p.ground);
        skyUniforms.uSunDir.value.set(...p.sunDir).normalize();
        skyUniforms.uSunColor.value.setRGB(...p.sunColor);
        skyUniforms.uSunStrength.value = p.sunStrength;
        if (starUniforms) starUniforms.uOpacity.value = p.starsOpacity;
        if (stars) stars.visible = p.starsOpacity > 0.01;
    }
    function tick(t) { if (starUniforms) starUniforms.uTime.value = t; }
    return { group, apply, tick };
}

/** Stadium floodlight halos (Low & High) + soft depth-faded volumetric light cones (High only). */
function createFloodlightFx(q, T) {
    const group = new THREE.Group();
    group.name = 'floodlightFx';
    const sprites = [], beams = [];
    const sprMat = new THREE.SpriteMaterial({
        map: T.floodGlow, color: 0xFFE0A2, transparent: true, opacity: 0.62,
        blending: THREE.AdditiveBlending, depthWrite: false, fog: false
    });
    const beamMat = q.floodBeams ? new THREE.ShaderMaterial({
        transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, fog: false,
        uniforms: { uColor: { value: new THREE.Color(0xFFE4B0) }, uOpacity: { value: 0.052 } },
        vertexShader: 'varying vec2 vUv; varying vec3 vNormalV; varying vec3 vViewPos; void main(){ vUv = uv; vNormalV = normalize(normalMatrix * normal); vec4 mv = modelViewMatrix * vec4(position, 1.0); vViewPos = -mv.xyz; gl_Position = projectionMatrix * mv; }',
        fragmentShader: 'uniform vec3 uColor; uniform float uOpacity; varying vec2 vUv; varying vec3 vNormalV; varying vec3 vViewPos; void main(){ float along = smoothstep(0.0, 0.85, vUv.y) * smoothstep(1.0, 0.86, vUv.y); float edge = pow(abs(dot(normalize(vNormalV), normalize(vViewPos))), 1.6); gl_FragColor = vec4(uColor, along * edge * uOpacity); }'
    }) : null;
    const beamGeo = q.floodBeams ? new THREE.ConeGeometry(3.8, 8.2, 18, 1, true) : null;
    if (beamGeo) beamGeo.translate(0, -4.1, 0);

    for (let i = 0; i < 4; i++) {
        if (q.floodGlow) {
            const sp = new THREE.Sprite(sprMat);
            sp.scale.set(1.85, 1.45, 1);
            group.add(sp);
            sprites.push(sp);
        }
        if (beamGeo && beamMat) {
            const bm = new THREE.Mesh(beamGeo, beamMat);
            bm.renderOrder = 2;
            group.add(bm);
            beams.push(bm);
        }
    }

    const up = new THREE.Vector3(0, -1, 0), dir = new THREE.Vector3();
    function place(positions) {
        const list = positions && positions.length ? positions : DEFAULT_FLOOD_POS;
        for (let i = 0; i < 4; i++) {
            const p = list[i % list.length];
            if (sprites[i]) sprites[i].position.set(p.x, p.y - 0.14, p.z);
            if (beams[i]) {
                beams[i].position.set(p.x, p.y - 0.1, p.z);
                const tx = p.x < COURT.halfCourtX ? p.x + 2.4 : p.x - 2.4;
                const tz = p.z > 0 ? p.z - 5.2 : p.z + 5.2;
                dir.set(tx - p.x, -p.y, tz - p.z).normalize();
                beams[i].quaternion.setFromUnitVectors(up, dir);
            }
        }
    }
    function setStrength(k) {
        group.visible = k > 0.02;
        sprMat.opacity = 0.62 * k;
        if (beamMat) beamMat.uniforms.uOpacity.value = 0.052 * k;
    }
    place(DEFAULT_FLOOD_POS);
    return { group, place, setStrength };
}

/** Visual-only atmosphere & weather: subtle floodlight dust motes (High clear), wind-slanted rain, or breeze. */
function createWeatherFx(q, T) {
    const group = new THREE.Group();
    group.name = 'weatherFx';
    const rnd = seeded(2026);
    const bounds = { minX: -4, maxX: 30, minZ: -11, maxZ: 11, maxY: 10.5 };

    // 1. Subtle stadium dust motes (High only, visible in clear/breeze when !reduced)
    let motes = null, mPos = null, mVel = null;
    if (q.ambientMotes > 0 && T.moteGlow) {
        const n = q.ambientMotes;
        mPos = new Float32Array(n * 3);
        mVel = new Float32Array(n * 3);
        for (let i = 0; i < n; i++) {
            mPos[i * 3] = bounds.minX + rnd() * (bounds.maxX - bounds.minX);
            mPos[i * 3 + 1] = 0.8 + rnd() * 6.8;
            mPos[i * 3 + 2] = bounds.minZ + rnd() * (bounds.maxZ - bounds.minZ);
            mVel[i * 3] = (rnd() - 0.5) * 0.22;
            mVel[i * 3 + 1] = (rnd() - 0.5) * 0.08;
            mVel[i * 3 + 2] = (rnd() - 0.5) * 0.22;
        }
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.BufferAttribute(mPos, 3).setUsage(THREE.DynamicDrawUsage));
        const mat = new THREE.PointsMaterial({
            map: T.moteGlow, color: 0xFFE8C0, size: 0.14, transparent: true, opacity: 0.22,
            depthWrite: false, blending: THREE.AdditiveBlending, sizeAttenuation: true
        });
        motes = new THREE.Points(geo, mat);
        motes.frustumCulled = false;
        group.add(motes);
    }

    // 2. Wind-slanted rain streaks (LineSegments, shown only when env.weather === 'rain')
    const rCount = q.rainDrops || 0;
    let rain = null, rPos = null, rHead = null, rSpeed = null;
    if (rCount > 0) {
        rPos = new Float32Array(rCount * 6);
        rHead = new Float32Array(rCount * 3);
        rSpeed = new Float32Array(rCount);
        for (let i = 0; i < rCount; i++) {
            rHead[i * 3] = bounds.minX + rnd() * (bounds.maxX - bounds.minX);
            rHead[i * 3 + 1] = rnd() * bounds.maxY;
            rHead[i * 3 + 2] = bounds.minZ + rnd() * (bounds.maxZ - bounds.minZ);
            rSpeed[i] = 10.5 + rnd() * 4.5;
        }
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.BufferAttribute(rPos, 3).setUsage(THREE.DynamicDrawUsage));
        const mat = new THREE.LineBasicMaterial({ color: 0xB8D4EE, transparent: true, opacity: 0.36, depthWrite: false });
        rain = new THREE.LineSegments(geo, mat);
        rain.frustumCulled = false;
        rain.visible = false;
        group.add(rain);
    }

    let mode = 'clear', wind = { x: 0.6, z: 0.35 };
    function syncRainGeom() {
        if (!rain || !rPos) return;
        const streakT = 0.032;
        for (let i = 0; i < rCount; i++) {
            const hx = rHead[i * 3], hy = rHead[i * 3 + 1], hz = rHead[i * 3 + 2], sp = rSpeed[i];
            const k = i * 6;
            rPos[k] = hx; rPos[k + 1] = hy; rPos[k + 2] = hz;
            rPos[k + 3] = hx - wind.x * streakT; rPos[k + 4] = hy + sp * streakT; rPos[k + 5] = hz - wind.z * streakT;
        }
        rain.geometry.attributes.position.needsUpdate = true;
    }
    syncRainGeom();

    function configure(env, reduced) {
        mode = env.weather;
        wind = env.wind;
        if (motes) motes.visible = !reduced && (mode === 'clear' || mode === 'breeze');
        if (rain) rain.visible = !reduced && mode === 'rain';
    }
    function isAnimating(reduced) {
        if (reduced) return false;
        if (mode === 'rain' && rain) return true;
        if ((mode === 'clear' || mode === 'breeze') && motes) return true;
        return false;
    }
    function step(dt, reduced) {
        if (reduced) {
            if (motes) motes.visible = false;
            if (rain) rain.visible = false;
            return;
        }
        if (motes && (mode === 'clear' || mode === 'breeze')) {
            motes.visible = true;
            const boost = mode === 'breeze' ? 2.4 : 1.0;
            const n = q.ambientMotes;
            for (let i = 0; i < n; i++) {
                const j = i * 3;
                mPos[j] += (mVel[j] + wind.x * 0.12 * boost) * dt;
                mPos[j + 1] += mVel[j + 1] * dt;
                mPos[j + 2] += (mVel[j + 2] + wind.z * 0.12 * boost) * dt;
                if (mPos[j] < bounds.minX) mPos[j] = bounds.maxX; else if (mPos[j] > bounds.maxX) mPos[j] = bounds.minX;
                if (mPos[j + 1] < 0.6) mPos[j + 1] = 7.4; else if (mPos[j + 1] > 7.6) mPos[j + 1] = 0.8;
                if (mPos[j + 2] < bounds.minZ) mPos[j + 2] = bounds.maxZ; else if (mPos[j + 2] > bounds.maxZ) mPos[j + 2] = bounds.minZ;
            }
            motes.geometry.attributes.position.needsUpdate = true;
        }
        if (rain && mode === 'rain') {
            rain.visible = true;
            for (let i = 0; i < rCount; i++) {
                const j = i * 3;
                rHead[j] += wind.x * dt;
                rHead[j + 1] -= rSpeed[i] * dt;
                rHead[j + 2] += wind.z * dt;
                if (rHead[j + 1] < 0) {
                    rHead[j + 1] += bounds.maxY;
                    rHead[j] = bounds.minX + ((rHead[j] - bounds.minX + 1000) % (bounds.maxX - bounds.minX));
                    rHead[j + 2] = bounds.minZ + ((rHead[j + 2] - bounds.minZ + 1000) % (bounds.maxZ - bounds.minZ));
                }
            }
            syncRainGeom();
        }
    }
    return { group, configure, isAnimating, step };
}

/** Tune shooter.glb materials for balanced PBR shading (strictly materials/shadows; never touches bones/rig/scale). */
function tunePlayerMaterials(group, q) {
    const envI = q.envIntensity || 0;
    const seen = new Set();
    group.traverse(o => {
        if (!o.isMesh) return;
        o.receiveShadow = !!q.shadows;
        const ms = Array.isArray(o.material) ? o.material : [o.material];
        for (const m of ms) {
            if (!m || seen.has(m)) continue;
            seen.add(m);
            const name = m.name || '';
            if (/^Std_Skin/.test(name)) {
                m.roughness = 0.72; m.metalness = 0.0; m.envMapIntensity = envI * 0.35;
            } else if (name === 'T_shirt') {
                m.roughness = 0.82; m.metalness = 0.0; m.envMapIntensity = envI * 0.42;
                // Tiny depth bias prevents grazing skin triangles from poking through the upper back while crouched
                m.polygonOffset = true; m.polygonOffsetFactor = -1; m.polygonOffsetUnits = -1;
            } else if (name === 'Classic_Shorts') {
                m.roughness = 0.84; m.metalness = 0.0; m.envMapIntensity = envI * 0.38;
            } else if (name === 'Boots') {
                m.roughness = 0.42; m.metalness = 0.06; m.envMapIntensity = envI * 0.88;
            } else if (name === 'embed_hair_male') {
                m.roughness = 0.88; m.metalness = 0.0; m.envMapIntensity = envI * 0.25;
            } else {
                m.envMapIntensity = envI * 0.45;
            }
            m.needsUpdate = true;
        }
    });
}

export function buildScene(level, { gltf, player, reduced = false, env }) {
    const q = QUALITY_LEVELS[level];
    let envState = normalizeEnv(env);
    let reducedNow = !!reduced;
    let preset = ENV_PRESETS[envState.timeOfDay];

    const canvas = document.createElement('canvas');
    canvas.id = 'hoopCanvas3d'; canvas.className = 'court-canvas3d';
    canvas.setAttribute('aria-hidden', 'true');
    canvas.style.cssText = 'display:block;width:100%;height:100%;touch-action:none;';
    let renderer;
    try { renderer = new THREE.WebGLRenderer({ canvas, antialias: q.antialias, alpha: false, powerPreference: 'low-power' }); }
    catch (e) { throw new Error('webgl2-unavailable'); }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, q.maxPixelRatio));
    renderer.setClearColor(preset.clearHex, 1);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = preset.exposure;
    renderer.shadowMap.enabled = q.shadows;
    if (q.shadows) renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    const T = textures(q);
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(preset.clearHex);
    scene.fog = new THREE.Fog(preset.fogHex, preset.fogNear, preset.fogFar);
    const camera = new THREE.PerspectiveCamera(55, 1, 0.05, 140);

    // Procedural PMREM environment map (High only) for realistic PBR metallic/acrylic/wet reflections
    let pmremTarget = q.ibl ? buildEnvMap(renderer, preset) : null;
    if (pmremTarget) scene.environment = pmremTarget.texture;

    // Sky dome + distant park treeline / city skyline + stars
    const skyRig = createSkyRig(q, T, preset);
    scene.add(skyRig.group);

    // Lighting rig: twilight hemisphere + full-court shadow-casting directional light (High) + warm key/floods + cool rim back light
    const hemi = new THREE.HemisphereLight(preset.hemiSky, preset.hemiGround, q.ibl ? preset.hemiHigh : preset.hemiLow);
    scene.add(hemi);
    const sun = new THREE.DirectionalLight(preset.dirColor, q.shadows ? preset.dirHigh : preset.dirLow);
    sun.position.set(...preset.dirPos);
    sun.target.position.set(11, 0, 0);
    scene.add(sun); scene.add(sun.target);
    if (q.shadows) {
        sun.castShadow = true;
        sun.shadow.mapSize.set(q.shadowMap, q.shadowMap);
        sun.shadow.bias = -0.0003;
        sun.shadow.normalBias = 0.024;
        sun.shadow.camera.left = -18; sun.shadow.camera.right = 18;
        sun.shadow.camera.top = 12; sun.shadow.camera.bottom = -12;
        sun.shadow.camera.near = 2; sun.shadow.camera.far = 44;
    }
    const key = new THREE.SpotLight(preset.keyColor, preset.keyInt, 32, 0.68, 0.65, 1.55);
    key.position.set(4.6, 8.8, 2.4); key.target.position.set(0.4, 1.5, 0);
    scene.add(key); scene.add(key.target);
    const back = new THREE.SpotLight(preset.backColor, preset.backInt, 28, 0.75, 0.65, 1.55);
    back.position.set(-4.8, 7.2, -3.6); back.target.position.set(0.6, 2.4, 0);
    scene.add(back); scene.add(back.target);
    const floodA = new THREE.SpotLight(0xFFE6C0, preset.floodInt, 42, 0.96, 0.82, 1.4);
    floodA.position.set(9, 13, -10.5); floodA.target.position.set(9, 0, 0);
    scene.add(floodA); scene.add(floodA.target);
    const floodB = new THREE.SpotLight(0xFFE6C0, preset.floodInt, 42, 0.96, 0.82, 1.4);
    floodB.position.set(21, 13, 10.5); floodB.target.position.set(21, 0, 0);
    scene.add(floodB); scene.add(floodB.target);

    const floodFx = createFloodlightFx(q, T);
    floodFx.setStrength(preset.floodFx);
    scene.add(floodFx.group);

    // Fallback plain floor (hidden once court.glb loads; supports asphalt/wood surface option)
    const b = COURT.bounds, cw = b.maxX - b.minX + 6, cd = b.maxZ - b.minZ + 6;
    const floorMat = new THREE.MeshStandardMaterial({
        color: envState.surface === 'wood' ? 0xC69A6B : 0x3A4E66,
        map: envState.surface === 'wood' ? T.wood : T.asphalt,
        roughness: envState.weather === 'rain' ? 0.25 : 0.76,
        metalness: 0.02, envMapIntensity: q.envIntensity * 0.75
    });
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(cw, cd), floorMat);
    floor.rotation.x = -Math.PI / 2; floor.position.set((b.minX + b.maxX) / 2, 0, 0); floor.receiveShadow = q.shadows;
    scene.add(floor);
    const paint = new THREE.Mesh(
        new THREE.PlaneGeometry(LINES.freeThrowX - b.minX, LINES.laneHalfWidth * 2),
        new THREE.MeshStandardMaterial({ color: 0x223854, roughness: 0.78, metalness: 0, transparent: true, opacity: 0.52, depthWrite: false })
    );
    paint.rotation.x = -Math.PI / 2; paint.position.set((LINES.freeThrowX + b.minX) / 2, 0.002, 0);
    paint.receiveShadow = q.shadows;
    scene.add(paint);

    // Regulation 5 cm flat painted court lines
    const lines = floorLines(q.lineCircleSegments, q.lineWidth, q.shadows);
    scene.add(lines);

    const spotMark = new THREE.Mesh(
        new THREE.RingGeometry(0.15, 0.21, 32),
        new THREE.MeshBasicMaterial({ color: 0xF0B84C, transparent: true, opacity: 0.75, side: THREE.DoubleSide })
    );
    spotMark.rotation.x = -Math.PI / 2; spotMark.position.y = 0.006; scene.add(spotMark);
    const retryMark = new THREE.Mesh(
        new THREE.RingGeometry(0.13, 0.19, 32),
        new THREE.MeshBasicMaterial({ color: 0x7FD1C7, transparent: true, opacity: 0.85, side: THREE.DoubleSide })
    );
    retryMark.rotation.x = -Math.PI / 2; retryMark.position.y = 0.007; retryMark.visible = false; scene.add(retryMark);

    // Target hoop support stanchion (behind baseline, pivoted at floor base y=0 so pole top can vibrate cleanly)
    const sx = COURT.baselineX - SUPPORT_MODEL.behindBaseline;
    const supportMat = new THREE.MeshStandardMaterial({
        color: 0xFFFFFF, map: T.stanchion, roughness: 0.56, metalness: 0.35, envMapIntensity: q.envIntensity * 0.9
    });
    const supportGeo = new THREE.BoxGeometry(SUPPORT_MODEL.depthX, SUPPORT_MODEL.height, SUPPORT_MODEL.halfWidthZ * 2);
    supportGeo.translate(0, SUPPORT_MODEL.height / 2, 0);
    const support = new THREE.Mesh(supportGeo, supportMat);
    support.position.set(sx, 0, 0);
    support.castShadow = q.shadows; support.receiveShadow = q.shadows;
    scene.add(support);

    const hoop = new THREE.Group(); scene.add(hoop);
    const bw = BACKBOARD.max.x - BACKBOARD.min.x, bh = BACKBOARD.max.y - BACKBOARD.min.y, bd = BACKBOARD.max.z - BACKBOARD.min.z;
    // OPAQUE board matching the exact backboard collider box (hard constraint: transparent=false, depthWrite=true)
    const boardMat = new THREE.MeshStandardMaterial({
        color: 0xFFFFFF, map: T.board, roughnessMap: T.boardRough,
        roughness: T.boardRough ? 1.0 : 0.28, metalness: 0.08, envMapIntensity: q.envIntensity * 1.1
    });
    const boardBase = { x: (BACKBOARD.min.x + BACKBOARD.max.x) / 2, y: (BACKBOARD.min.y + BACKBOARD.max.y) / 2, z: (BACKBOARD.min.z + BACKBOARD.max.z) / 2 };
    const board = new THREE.Mesh(new THREE.BoxGeometry(bw, bh, bd), boardMat);
    board.position.set(boardBase.x, boardBase.y, boardBase.z);
    board.castShadow = q.shadows; board.receiveShadow = q.shadows;
    hoop.add(board);

    const armMat = new THREE.MeshStandardMaterial({ color: 0x282E36, roughness: 0.42, metalness: 0.65, envMapIntensity: q.envIntensity * 1.1 });
    const armLen = Math.abs(BACKBOARD.min.x - sx);
    const armBase = { x: (BACKBOARD.min.x + sx) / 2, y: (BACKBOARD.min.y + BACKBOARD.max.y) / 2 };
    const boardToSupport = new THREE.Mesh(new THREE.BoxGeometry(armLen, 0.09, 0.09), armMat);
    boardToSupport.position.set(armBase.x, armBase.y, 0);
    boardToSupport.castShadow = q.shadows;
    hoop.add(boardToSupport);
    // Diagonal steel gusset under the arm (strictly behind BACKBOARD.min.x)
    const braceLen = Math.hypot(armLen * 0.85, 0.48);
    const braceBase = { x: armBase.x, y: armBase.y - 0.26, rotZ: Math.atan2(0.48, armLen * 0.85) };
    const brace = new THREE.Mesh(new THREE.BoxGeometry(braceLen, 0.055, 0.055), armMat);
    brace.position.set(braceBase.x, braceBase.y, 0);
    brace.rotation.z = braceBase.rotZ;
    hoop.add(brace);

    // Rim pivot, powder-coated breakaway orange rim, bracket + (High) 12 under-rim steel net hooks
    const rimPivot = new THREE.Group(); rimPivot.position.set(BACKBOARD.faceX, RIM.centre.y, RIM.centre.z); hoop.add(rimPivot);
    const rimMat = new THREE.MeshStandardMaterial({ color: 0xE35316, roughness: 0.28, metalness: 0.44, envMapIntensity: q.envIntensity * 1.15 });
    const rim = new THREE.Mesh(new THREE.TorusGeometry(RIM.majorRadius, Math.max(RIM.tubeRadius, 0.012), q.rimSegments[0], q.rimSegments[1]), rimMat);
    rim.rotation.x = Math.PI / 2; rim.position.set(RIM.centre.x - BACKBOARD.faceX, 0, 0); rim.castShadow = q.shadows;
    rimPivot.add(rim);
    const bracket = new THREE.Mesh(new THREE.BoxGeometry(Math.abs(BACKBOARD.max.x - (RIM.centre.x - RIM.majorRadius)), 0.036, 0.11), rimMat);
    bracket.position.set((BACKBOARD.max.x + RIM.centre.x - RIM.majorRadius) / 2 - BACKBOARD.faceX, 0, 0); bracket.castShadow = q.shadows;
    rimPivot.add(bracket);
    if (q.rimHooks) {
        const hookGeo = new THREE.TorusGeometry(0.010, 0.0024, 6, 10);
        const hooksMesh = new THREE.InstancedMesh(hookGeo, rimMat, q.netCols);
        const hm = new THREE.Matrix4(), hq = new THREE.Quaternion(), hp = new THREE.Vector3(), hs = new THREE.Vector3(1, 1, 1);
        const rx0 = RIM.centre.x - BACKBOARD.faceX;
        for (let i = 0; i < q.netCols; i++) {
            const ang = (i / q.netCols) * Math.PI * 2;
            hp.set(rx0 + Math.cos(ang) * RIM.majorRadius, -0.015, Math.sin(ang) * RIM.majorRadius);
            hq.setFromAxisAngle(new THREE.Vector3(0, 1, 0), -ang);
            hooksMesh.setMatrixAt(i, hm.compose(hp, hq, hs));
        }
        hooksMesh.instanceMatrix.needsUpdate = true;
        rimPivot.add(hooksMesh);
    }

    // Net (PBD rope lattice + knots) and Phase 20D backboard/stanchion vibration
    const netSim = createNetSim({ cols: q.netCols, rows: q.netRows, iters: q.netIters, step: q.netStep, maxSteps: q.netMaxSteps, whip: q.netWhip });
    const hoopShake = createHoopShake({ scale: q.hoopShake, pole: q.stanchionShake });
    const ropeMat = new THREE.MeshStandardMaterial({
        color: 0xF7F3EA, map: T.rope, bumpMap: T.rope, bumpScale: 0.75,
        roughness: 0.82, metalness: 0.0, envMapIntensity: q.envIntensity * 0.4
    });
    const net = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.0034, 0.0034, 1, q.ropeRadialSegments, 1, true), ropeMat, netSim.segA.length);
    net.instanceMatrix.setUsage(THREE.DynamicDrawUsage); net.frustumCulled = false; net.castShadow = q.shadows; scene.add(net);
    const knots = q.knots ? new THREE.InstancedMesh(new THREE.SphereGeometry(0.0058, 8, 6), ropeMat, netSim.nodes - netSim.cols) : null;
    if (knots) { knots.instanceMatrix.setUsage(THREE.DynamicDrawUsage); knots.frustumCulled = false; knots.castShadow = q.shadows; scene.add(knots); }
    const ring = new THREE.Mesh(
        new THREE.RingGeometry(RIM.majorRadius, RIM.majorRadius + 0.055, 48),
        new THREE.MeshBasicMaterial({ color: 0xFFD97D, transparent: true, opacity: 0, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false })
    );
    ring.rotation.x = -Math.PI / 2; ring.position.set(RIM.centre.x, RIM.centre.y + 0.01, RIM.centre.z); hoop.add(ring);

    // Basketball (true tangent-space normal + roughness map on High; clean 8-panel texture on Low)
    const ballMat = new THREE.MeshStandardMaterial({
        map: T.ball,
        normalMap: T.ballNormal,
        normalScale: T.ballNormal ? new THREE.Vector2(0.85, 0.85) : undefined,
        bumpMap: !T.ballNormal ? T.ballBump : null,
        bumpScale: !T.ballNormal && T.ballBump ? 1.1 : 0,
        roughnessMap: T.ballRough,
        roughness: T.ballRough ? 1.0 : 0.72,
        metalness: 0.02,
        envMapIntensity: q.envIntensity * 0.85
    });
    const ball = new THREE.Mesh(new THREE.SphereGeometry(BALL.radius, q.ballSegments[0], q.ballSegments[1]), ballMat);
    ball.castShadow = q.shadows; ball.receiveShadow = q.shadows;
    scene.add(ball);

    // Soft radial blob shadow (used on Low; High casts real shadows across the full 28 m court)
    const shadow = new THREE.Mesh(
        new THREE.PlaneGeometry(BALL.radius * 3.1, BALL.radius * 3.1),
        new THREE.MeshBasicMaterial({ map: T.blob, transparent: true, opacity: 0.42, depthWrite: false })
    );
    shadow.rotation.x = -Math.PI / 2; shadow.position.y = 0.005; scene.add(shadow);

    const dotsGeo = new THREE.BufferGeometry();
    dotsGeo.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(3 * 400), 3));
    dotsGeo.setDrawRange(0, 0);
    const dots = new THREE.Points(dotsGeo, new THREE.PointsMaterial({ color: 0xF4D48A, size: 0.06, transparent: true, opacity: 0.85 }));
    scene.add(dots);

    // Weather / ambient atmosphere
    const weatherFx = createWeatherFx(q, T);
    weatherFx.configure(envState, reducedNow);
    scene.add(weatherFx.group);

    // DOM overlays inside the stage (owned by court3d lifecycle)
    const arc = document.createElement('label');
    arc.className = 'court3d-arc';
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
    const offEl = document.createElement('div');
    offEl.className = 'court3d-offscreen'; offEl.hidden = true; offEl.setAttribute('aria-hidden', 'true');
    offEl.style.cssText = 'position:absolute;left:0;top:0;width:22px;height:22px;margin:-11px 0 0 -11px;border-radius:50%;pointer-events:none;z-index:2;' +
                          'background:rgba(232,116,59,.92);box-shadow:0 0 0 2px rgba(255,255,255,.75);';
    const offArrow = document.createElement('div');
    offArrow.style.cssText = 'position:absolute;left:50%;top:50%;width:0;height:0;margin:-6px 0 0 -5px;border-left:5px solid transparent;border-right:5px solid transparent;border-bottom:9px solid #fff;';
    offEl.appendChild(offArrow);

    netSim.reset(0, null);
    let clockT = 0;

    function syncBallShadow(pos, visible) {
        // High casts real full-court directional shadows; Low uses the soft radial blob shadow.
        shadow.visible = visible && !q.shadows;
        if (!shadow.visible) return;
        shadow.position.x = pos.x; shadow.position.z = pos.z;
        const h = clamp(pos.y / 5.5, 0, 1);
        shadow.scale.setScalar(1 + h * 0.75);
        shadow.material.opacity = 0.44 * (1 - h * 0.72);
    }

    function setEnv(nextEnv) {
        const prevTime = envState.timeOfDay;
        envState = normalizeEnv(nextEnv);
        preset = ENV_PRESETS[envState.timeOfDay];
        renderer.setClearColor(preset.clearHex, 1);
        renderer.toneMappingExposure = preset.exposure;
        scene.background.setHex(preset.clearHex);
        scene.fog.color.setHex(preset.fogHex);
        scene.fog.near = preset.fogNear; scene.fog.far = preset.fogFar;
        hemi.color.setHex(preset.hemiSky); hemi.groundColor.setHex(preset.hemiGround);
        hemi.intensity = q.ibl ? preset.hemiHigh : preset.hemiLow;
        sun.color.setHex(preset.dirColor);
        sun.intensity = q.shadows ? preset.dirHigh : preset.dirLow;
        sun.position.set(...preset.dirPos);
        key.color.setHex(preset.keyColor); key.intensity = preset.keyInt;
        back.color.setHex(preset.backColor); back.intensity = preset.backInt;
        floodA.intensity = preset.floodInt; floodB.intensity = preset.floodInt;
        skyRig.apply(preset);
        floodFx.setStrength(preset.floodFx);
        // Fallback floor surface + wet roughness
        const wet = envState.weather === 'rain';
        floorMat.map = envState.surface === 'wood' ? T.wood : T.asphalt;
        floorMat.color.setHex(envState.surface === 'wood' ? (wet ? 0xA88055 : 0xC69A6B) : (wet ? 0x2B3C50 : 0x3A4E66));
        floorMat.roughness = wet ? 0.24 : 0.76;
        floorMat.envMapIntensity = wet ? Math.max(q.envIntensity * 1.4, 0.8) : q.envIntensity * 0.75;
        floorMat.needsUpdate = true;
        if (q.ibl && prevTime !== envState.timeOfDay) {
            if (pmremTarget) pmremTarget.dispose();
            pmremTarget = buildEnvMap(renderer, preset);
            scene.environment = pmremTarget.texture;
        }
        if (t.model) {
            applyCourtEnv(t.model, { wet, timeOfDay: envState.timeOfDay, envIntensity: q.envIntensity, high: q.shadows });
        }
        weatherFx.configure(envState, reducedNow);
    }

    function applyHoopShake() {
        const bp = hoopShake.boardPitch, bx = hoopShake.boardX, by = hoopShake.boardY, pa = hoopShake.poleAngle;
        board.position.set(boardBase.x + bx, boardBase.y + by, boardBase.z);
        board.rotation.z = -bp;
        boardToSupport.position.set(armBase.x + bx * 0.5, armBase.y + by * 0.5, 0);
        boardToSupport.rotation.z = -bp * 0.5;
        brace.position.set(braceBase.x + bx * 0.4, braceBase.y + by * 0.4, 0);
        brace.rotation.z = braceBase.rotZ - bp * 0.4;
        support.rotation.z = -pa;
    }

    function update(dt, ctx) {
        if (ctx && typeof ctx.reduced === 'boolean') reducedNow = ctx.reduced;
        if (ctx && ctx.env) setEnv(ctx.env);
        if (reducedNow) {
            weatherFx.step(0, true);
            if (!hoopShake.resting) { hoopShake.reset(); applyHoopShake(); }
            return;
        }
        const stepDt = clamp(dt || 0, 0, 0.1);
        clockT += stepDt;
        skyRig.tick(clockT);
        weatherFx.step(stepDt, false);
        const rimTilt = Math.abs(netSim.tilt) > 1e-7 || Math.abs(rimPivot.rotation.z) < 1e-7 ? netSim.tilt : -rimPivot.rotation.z;
        const wasRest = hoopShake.resting;
        hoopShake.step(stepDt, rimTilt);
        if (!wasRest || !hoopShake.resting) applyHoopShake();
    }

    const TEX_SLOTS = ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'bumpMap', 'aoMap', 'emissiveMap', 'alphaMap', 'envMap'];
    function dispose() {
        scene.traverse(o => {
            if (o.geometry) o.geometry.dispose();
            const ms = o.material ? (Array.isArray(o.material) ? o.material : [o.material]) : [];
            for (const m of ms) {
                for (const k of TEX_SLOTS) if (m[k] && m[k].dispose) m[k].dispose();
                m.dispose();
            }
            if (o.isInstancedMesh) o.dispose();
        });
        for (const x of T.list) x.dispose();
        if (pmremTarget) { pmremTarget.dispose(); pmremTarget = null; }
        scene.environment = null;
        renderer.renderLists.dispose();
        renderer.dispose();
        try { renderer.forceContextLoss(); } catch (e) {}
    }

    const t = {
        renderer, scene, camera, canvas, ball, shadow, hoop, board, net, knots, netSim, rimPivot, ring,
        rim, dots, spotMark, retryMark, chip, tex: T, arc, label, bannerEl, offEl, offArrow, level, q,
        netBall: null, floor, model: null, modelInfo: null,
        _floodFx: floodFx, _envState: () => envState, hoopShake,
        update,
        get animating() { return weatherFx.isAnimating(reducedNow) || (!reducedNow && !hoopShake.resting); },
        setEnv,
        render() { renderer.render(scene, camera); },
        resize(w, h) { renderer.setSize(w, h, false); },
        syncBallShadow,
        dispose
    };
    if (gltf) addModel(t, gltf);
    if (player) addPlayer(t, player);
    return t;
}

/** Attach the same rig on the first load and on every quality rebuild (materials/shadows only, never rig/bones). */
export function addPlayer(three, player) {
    player.setShadows(three.q.shadows);
    tunePlayerMaterials(player.group, three.q);
    three.scene.add(player.group);
}

/* ---------- Phase 12 + 20A: the court model ---------- */
/** Put a placed copy of the parsed model in a scene (first load and every quality rebuild). */
export function addModel(t, gltf) {
    const env = t._envState ? t._envState() : { timeOfDay: 'night', weather: 'clear' };
    const placed = placeCourtModel(gltf, {
        shadows: t.q.shadows,
        anisotropy: Math.min(t.q.anisotropy || (t.q.antialias ? 8 : 2), t.renderer.capabilities.getMaxAnisotropy()),
        envIntensity: t.q.envIntensity,
        wet: env.weather === 'rain',
        timeOfDay: env.timeOfDay,
        high: t.q.shadows
    });
    t.model = placed.group; t.modelInfo = placed.info;
    t.scene.add(placed.group);
    t.floor.visible = false;
    if (t._floodFx && placed.info && placed.info.lights && placed.info.lights.length) {
        t._floodFx.place(placed.info.lights);
    }
}
