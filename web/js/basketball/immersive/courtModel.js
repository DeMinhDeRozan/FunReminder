/* FunReminder Basketball V2 · immersive/courtModel.js (Phase 12). The outdoor court model behind the 3D game.
 *
 * Source: "Basket Ball Court - Game Ready Asset" by 4M CgiWorks (Sketchfab, Sketchfab Standard license). The served
 * copy (assets/models/basketball/court.glb, ~3.4 MB) is built by tools/build_court_glb.py: shared geometry,
 * the hoop support split per end, 1024 px JPEG textures and the painted court lines erased.
 *
 * Loaded ONLY by immersive/court3d.js (itself loaded only when the player picks Immersive 3D), with the GLTFLoader
 * of the vendored Three.js r187. The URL is relative to this module, so it works under any base path (/1/ too).
 * Not precached by the service worker (sw.js leaves .glb to the browser's HTTP cache).
 *
 * Physics is the truth (core/courtSpec.js, core/colliders.js). The model is placed around it with ONE uniform scale
 * per part, never a stretch:
 *   - the court (floor, fences, benches, lights) is scaled so its painted baseline-to-baseline length becomes the
 *     game court's 28 m, its floor at y = 0, its long axis on +x, centre line on COURT.halfCourtX;
 *   - its own markings are not to scale (a 19.27 x 12.1 m court with a 2.74 m rim), so they are erased and the game
 *     draws its own lines from LINES;
 *   - the model's hoop does not fit the rim collider at any single scale (rim outer diameter 0.37 m at 2.74 m), so at
 *     the TARGET end its board, hoop and support are hidden and the game's hoop (the collider boxes, netSim) is used;
 *   - the FAR end keeps the model's board, hoop and support as scenery, scaled on its own so that its rim stands at
 *     regulation height, mirrored around the centre line (no collider, no sound).
 */
import * as THREE from '../../vendor/three/0.187.0/three.module.js';
import { GLTFLoader } from '../../vendor/three/0.187.0/examples/jsm/loaders/GLTFLoader.js';
import { COURT, RIM } from '../core/courtSpec.js';

export const COURT_MODEL_URL = new URL('../../../assets/models/basketball/court.glb', import.meta.url).href;

/** measured on the source model (BASKETBALL_V2_PROGRESS §28): model metres, after its two root rotations cancel */
export const COURT_MODEL = Object.freeze({
    /** painted baselines (UV map of the floor: u = 0.5 - z/19.81, lines at u = 0.0137 / 0.9863) around the floor centre */
    baselineHalf: 9.633,
    /** floor node translation: centre of the painted court in model x / z */
    centreX: 0.0201, centreZ: 0.0965,
    /** top of the playing surface (Court_Floor / Object_4) */
    floorY: -0.6296,
    /** the target end is the model's -z end (Hoop_Left), the far end its +z end (Hoop_Right) */
    target: 'Left', far: 'Right'
});
export const MODEL_SCALE = COURT.length / (2 * COURT_MODEL.baselineHalf);       // ≈ 1.453

/** fetch (abortable, with progress) and parse; resolves the glTF, rejects on network / HTTP / parse errors or abort */
export async function loadCourtModel(url = COURT_MODEL_URL, signal, onProgress) {
    const res = await fetch(url, { signal, credentials: 'same-origin' });
    if (!res.ok) throw new Error('court-model-http-' + res.status);
    const total = Number(res.headers.get('content-length')) || 0;
    let buf;
    if (res.body && res.body.getReader && onProgress) {
        const reader = res.body.getReader(), chunks = []; let loaded = 0;
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            chunks.push(value); loaded += value.length;
            try { onProgress({ loaded, total }); } catch (e) {}
        }
        const all = new Uint8Array(loaded); let o = 0;
        for (const c of chunks) { all.set(c, o); o += c.length; }
        buf = all.buffer;
    } else buf = await res.arrayBuffer();
    if (signal && signal.aborted) throw new Error('aborted');
    const gltf = await new GLTFLoader().parseAsync(buf, url.slice(0, url.lastIndexOf('/') + 1));
    if (signal && signal.aborted) throw new Error('aborted');
    gltf.byteLength = buf.byteLength;
    return gltf;
}

const sideOf = name => (/Left/.test(name) ? 'Left' : /Right/.test(name) ? 'Right' : null);
const isHoopPart = name => /^(Backboard|Hoop)_(Left|Right)|^Hoop_Support_(Left|Right)/.test(name);

/**
 * Phase 20A: tune court.glb PBR materials for lighting, IBL, time of day and wet weather (visual only).
 * Fixes Galvanized_steel's full-white emissive from the source export and balances metallic/roughness for night/dusk/day.
 */
export function applyCourtEnv(group, o = {}) {
    if (!group) return;
    const wet = !!o.wet;
    const day = o.timeOfDay === 'day';
    const dusk = o.timeOfDay === 'dusk';
    const envI = Number.isFinite(o.envIntensity) ? o.envIntensity : 0.85;
    const high = !!o.high;
    const seen = new Set();
    group.traverse(n => {
        if (!n.isMesh) return;
        const ms = Array.isArray(n.material) ? n.material : [n.material];
        for (const m of ms) {
            if (!m || seen.has(m)) continue;
            seen.add(m);
            const name = m.name || '';
            if (name === 'Galvanized_steel') {
                // Source GLB had emissiveFactor [1,1,1] which made all 26 chain-link fences glow white at night.
                if (m.emissive) m.emissive.setHex(0x000000);
                m.emissiveIntensity = 0;
                if (m.color) m.color.setHex(day ? 0xC6CFD8 : 0xA8B5C2);
                m.metalness = 0.72;
                m.roughness = wet ? 0.28 : 0.44;
                m.envMapIntensity = envI * 1.1;
            } else if (name === 'Material.001') {
                // Main court surface: richer colour contrast, floodlight specular response, glossy when wet.
                if (m.color) m.color.setHex(wet ? 0xB8C6D6 : (day ? 0xE6ECF2 : 0xD4DFEA));
                m.metalness = wet ? 0.08 : 0.04;
                m.roughness = wet ? 0.22 : 0.62;
                if (m.normalScale) m.normalScale.set(high ? 1.15 : 0.65, high ? 1.15 : 0.65);
                m.envMapIntensity = wet ? Math.max(envI * 1.75, 1.1) : envI * 0.8;
            } else if (name === 'Concrete__Outdoor') {
                if (m.color) m.color.setHex(wet ? 0x9CA4AC : (day ? 0xD4D8DC : 0xC2C8CE));
                m.metalness = 0.0;
                m.roughness = wet ? 0.36 : 0.84;
                m.envMapIntensity = wet ? Math.max(envI * 1.15, 0.7) : envI * 0.45;
            } else if (/^Old_Metal/.test(name)) {
                if (name === 'Old_Metal.003') {
                    // Far backboard rim/frame accent
                    m.metalness = 0.35;
                    m.roughness = wet ? 0.32 : 0.52;
                    m.envMapIntensity = envI * 0.9;
                } else {
                    // Fence posts, light poles, bench frames, far support: gunmetal steel catching IBL instead of pitch black.
                    if (m.color) m.color.setHex(0x636E7A);
                    m.metalness = 0.76;
                    m.roughness = wet ? 0.28 : 0.42;
                    m.envMapIntensity = envI * 1.25;
                }
            } else if (name === 'Light_Maple_Wood') {
                if (m.color) m.color.setHex(wet ? 0xC9AC86 : 0xE6CCA8);
                m.metalness = 0.02;
                m.roughness = wet ? 0.24 : 0.54;
                m.envMapIntensity = wet ? Math.max(envI * 1.35, 0.8) : envI * 0.6;
            } else if (name === 'Material.004') {
                // Floodlight lamp faces on LightPole_32
                if (m.color) m.color.setHex(day ? 0xD8DCE0 : 0xFFF6E0);
                if (m.emissive) m.emissive.setHex(day ? 0x22262A : (dusk ? 0xFFD99A : 0xFFE6B0));
                m.emissiveIntensity = day ? 0.15 : (dusk ? 1.8 : 2.8);
                m.roughness = 0.2;
                m.metalness = 0.05;
            } else if (name === 'Damaged_painted_metal') {
                m.metalness = 0.45;
                m.roughness = wet ? 0.22 : 0.32;
                m.envMapIntensity = envI * 1.1;
            } else if (name === 'Red_plastic') {
                m.metalness = 0.0;
                m.roughness = wet ? 0.2 : 0.38;
                m.envMapIntensity = envI * 0.95;
            } else {
                m.envMapIntensity = envI * 0.65;
            }
            m.needsUpdate = true;
        }
    });
}

/** Find the 4 world-space floodlight lamp centres from LightPole_32's emissive lamp mesh (Material.004). */
function findFloodlights(group) {
    const out = [];
    group.traverse(n => {
        if (!n.isMesh) return;
        const ms = Array.isArray(n.material) ? n.material : [n.material];
        if (!ms.some(m => m && m.name === 'Material.004')) return;
        const pos = n.geometry && n.geometry.attributes && n.geometry.attributes.position;
        if (!pos) return;
        const bb = new THREE.Box3().setFromObject(n);
        const mid = bb.getCenter(new THREE.Vector3());
        const buckets = [0, 1, 2, 3].map(() => ({ x: 0, y: 0, z: 0, n: 0 }));
        const v = new THREE.Vector3();
        for (let i = 0; i < pos.count; i++) {
            v.fromBufferAttribute(pos, i).applyMatrix4(n.matrixWorld);
            const bi = (v.x >= mid.x ? 1 : 0) + (v.z >= mid.z ? 2 : 0);
            buckets[bi].x += v.x; buckets[bi].y += v.y; buckets[bi].z += v.z; buckets[bi].n++;
        }
        for (const b of buckets) if (b.n > 0) out.push({ x: b.x / b.n, y: b.y / b.n, z: b.z / b.n });
    });
    return out;
}

/**
 * A placed copy of the model for one scene (shares the parsed geometry, materials and textures).
 * @param {Object} gltf  the parsed model (loadCourtModel)
 * @param {{ shadows?: boolean, anisotropy?: number, envIntensity?: number, wet?: boolean, timeOfDay?: string, high?: boolean }} [o]
 * @returns {{ group: THREE.Group, info: Object }}
 */
export function placeCourtModel(gltf, o = {}) {
    const src = gltf.scene;
    const root = src.clone(true);                         // nodes only: geometry, materials and textures are shared
    root.updateMatrixWorld(true);
    const group = new THREE.Group(); group.name = 'courtModel';
    const s = MODEL_SCALE;
    // model (x, y, z) -> game (s*(z - cz) + halfCourtX, s*(y - floorY), -s*(x - cx)): a +90° turn about y, uniform s
    const court = new THREE.Group(); court.name = 'court';
    court.rotation.y = Math.PI / 2; court.scale.setScalar(s);
    court.position.set(COURT.halfCourtX - s * COURT_MODEL.centreZ, -s * COURT_MODEL.floorY, s * COURT_MODEL.centreX);
    group.add(court);

    // collect the hoop parts by end (names are sanitised by GLTFLoader: "Hoop Support_Left" -> "Hoop_Support_Left")
    const parts = { Left: [], Right: [] };
    root.traverse(n => { if (n !== root && isHoopPart(n.name)) { const sd = sideOf(n.name); if (sd && !parts[sd].some(p => isAncestor(p, n))) parts[sd].push(n); } });
    const hidden = [];
    for (const n of parts[COURT_MODEL.target]) { n.visible = false; hidden.push(n.name); }

    // the far hoop: measured in model space, re-placed with its own uniform scale at regulation rim height
    const far = new THREE.Group(); far.name = 'farHoop';
    const farModel = new THREE.Group();                   // model space (identity), keeps the nodes' world transforms
    far.add(farModel);
    let rimModel = null, farScale = s;
    const rimMesh = findRim(parts[COURT_MODEL.far]);
    if (rimMesh) {
        const bb = new THREE.Box3().setFromObject(rimMesh);
        rimModel = bb.getCenter(new THREE.Vector3());
        farScale = RIM.centre.y / (rimModel.y - COURT_MODEL.floorY);           // ≈ 1.115: rim at 3.05 m
        for (const n of parts[COURT_MODEL.far]) farModel.attach(n);
        far.rotation.y = Math.PI / 2; far.scale.setScalar(farScale);
        // the far rim centre goes to the mirror of the game rim about the centre line, on the court axis
        const want = new THREE.Vector3(2 * COURT.halfCourtX - RIM.centre.x, RIM.centre.y, RIM.centre.z);
        const turned = new THREE.Vector3(rimModel.z, rimModel.y, -rimModel.x).multiplyScalar(farScale);
        far.position.copy(want.sub(turned));
        group.add(far);
    }
    court.add(root);

    let meshes = 0, triangles = 0;
    group.traverse(n => {
        if (!n.isMesh) return;
        meshes++;
        const g = n.geometry; triangles += g.index ? g.index.count / 3 : g.attributes.position.count / 3;
        const pName = n.parent ? n.parent.name : '';
        const isFloor = /Court_Floor|Object_4|Object_5/.test(pName) || /Object_4|Object_5/.test(n.name);
        n.castShadow = !!o.shadows && !isFloor && /Bench|LightPole|Dustbin/.test(pName);
        n.receiveShadow = !!o.shadows && isFloor;
        const ms = Array.isArray(n.material) ? n.material : [n.material];
        for (const m of ms) for (const k of ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap', 'aoMap']) {
            if (m[k] && o.anisotropy) m[k].anisotropy = o.anisotropy;
        }
    });
    group.updateMatrixWorld(true);
    applyCourtEnv(group, o);
    const lights = findFloodlights(group);
    return { group, info: { scale: s, farScale, hidden, meshes, triangles: Math.round(triangles), rimModel: rimModel ? { x: rimModel.x, y: rimModel.y, z: rimModel.z } : null, lights } };
}
function isAncestor(a, n) { for (let p = n.parent; p; p = p.parent) if (p === a) return true; return false; }
/** the rim: the flattest mesh of the far Hoop_* node (the other one is the net) */
function findRim(nodes) {
    let best = null, bestH = Infinity;
    for (const top of nodes) {
        if (!/^Hoop_(Left|Right)/.test(top.name)) continue;
        top.traverse(n => {
            if (!n.isMesh) return;
            const bb = new THREE.Box3().setFromObject(n), h = bb.max.y - bb.min.y;
            if (h < bestH) { bestH = h; best = n; }
        });
    }
    return best;
}

/** world-space measurements of a placed model (for the report and the tests) */
export function measureCourtModel(group) {
    group.updateMatrixWorld(true);
    const out = {};
    group.traverse(n => {
        if (n.name === 'farHoop') {
            const rim = findRim(n.children[0] ? n.children[0].children : []);
            if (rim) {
                const bb = new THREE.Box3().setFromObject(rim), c = bb.getCenter(new THREE.Vector3());
                out.farRim = { centre: { x: c.x, y: c.y, z: c.z }, outerDiameter: Math.max(bb.max.x - bb.min.x, bb.max.z - bb.min.z) };
            }
            const board = n.getObjectByProperty('name', n.children[0].children.find(c => /^Backboard/.test(c.name))?.name);
            if (board) { const bb = new THREE.Box3().setFromObject(board); out.farBoard = { minX: bb.min.x, maxX: bb.max.x, width: bb.max.z - bb.min.z, bottom: bb.min.y, top: bb.max.y }; }
        }
        if (n.isMesh && n.parent && /^Court_Floor/.test(n.parent.name)) {
            const bb = new THREE.Box3().setFromObject(n);
            if (!out.floor || bb.max.y < out.floor.top) out.floor = { top: bb.max.y, minX: bb.min.x, maxX: bb.max.x, minZ: bb.min.z, maxZ: bb.max.z };
        }
    });
    return out;
}
