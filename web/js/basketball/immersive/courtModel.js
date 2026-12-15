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
 * A placed copy of the model for one scene (shares the parsed geometry, materials and textures).
 * @param {Object} gltf  the parsed model (loadCourtModel)
 * @param {{ shadows?: boolean, anisotropy?: number }} [o]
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
        n.castShadow = false; n.receiveShadow = !!o.shadows && /Court_Floor|Object_4/.test(n.parent ? n.parent.name : '');
        const ms = Array.isArray(n.material) ? n.material : [n.material];
        for (const m of ms) for (const k of ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap', 'aoMap']) {
            if (m[k] && o.anisotropy) m[k].anisotropy = o.anisotropy;
        }
    });
    group.updateMatrixWorld(true);
    return { group, info: { scale: s, farScale, hidden, meshes, triangles: Math.round(triangles), rimModel: rimModel ? { x: rimModel.x, y: rimModel.y, z: rimModel.z } : null } };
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
