/**
 * Phase 21.1 (Opus, camera) · see-through occluders. Visual only: never moves or hides a collider.
 *
 * DeMinh: a pole in front of the follow camera must not hide the player ("cho nhìn xuyên qua cột"). Each frame the
 * court's tall static objects that are thin in one direction (light poles, posts, fence panels) and lie on the line
 * from the camera eye to the player, or stand right beside the eye, fade to OCCLUSION.opacity, and come back when they no longer block. The floor, the
 * court's shell, the hoop, the ball and the player are never candidates (too flat, too wide, moving or skinned).
 *
 * Merged meshes (the four light poles are one mesh) cannot fade one part, so every static surface also has a near
 * cut: what lies within OCCLUSION.nearCut of the camera dissolves (patchNearCut), whatever mesh it belongs to.
 *
 * The test is a segment against each candidate's world box (computed once per scene), so it costs a few ray-box tests
 * a frame. Each candidate gets its own material clones, so fading one pole never fades another one sharing a material.
 */
export const OCCLUSION = Object.freeze({
    opacity: 0.22,      // how much of a blocking object stays visible
    minHeight: 1.2,     // m: a candidate is at least this tall, ...
    maxThin: 0.6,       // m: ... at most this thick in one horizontal direction (a pole, a post, a fence panel) ...
    maxWidth: 6.0,      // m: ... and at most this wide in the other (the court's shell and stands are never candidates)
    near: 3.0,          // m: a candidate this close to the eye fades too (a post right beside the camera fills the screen)
    pad: 0.12,          // m: candidate boxes are grown a little, so a pole is faded before it touches the body
    rate: 10,           // 1/s: fade speed (instant under reduced motion)
    nearCut: 2.6,       // m: static scene surfaces this close to the camera are not drawn (merged meshes such as the four
    nearBand: 0.7       //    light poles in one mesh cannot fade one pole), with a dithered edge this wide
});

/* the near cut: lit materials skip fragments closer to the camera than nearCut (vViewPosition is the fragment's
   view-space position, so this needs no world matrix); a hash dither makes the edge dissolve instead of slicing */
const NEAR_CUT = { value: OCCLUSION.nearCut };
const LIT = new Set(['MeshStandardMaterial', 'MeshPhysicalMaterial', 'MeshLambertMaterial', 'MeshPhongMaterial', 'MeshToonMaterial']);
export function patchNearCut(material) {
    if (!material || material.userData.frNearCut || !LIT.has(material.type)) return false;
    material.userData.frNearCut = true;
    const prev = material.onBeforeCompile;
    material.onBeforeCompile = (shader, renderer) => {
        if (prev) prev.call(material, shader, renderer);
        shader.uniforms.frNearCut = NEAR_CUT;
        shader.fragmentShader = 'uniform float frNearCut;\n' + shader.fragmentShader.replace('#include <clipping_planes_fragment>',
            `#include <clipping_planes_fragment>
            {
                float frD = length(vViewPosition), frEdge = ${OCCLUSION.nearBand.toFixed(2)};
                if (frD < frNearCut) {
                    float frK = clamp((frD - (frNearCut - frEdge)) / frEdge, 0.0, 1.0);
                    if (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) > frK) discard;
                }
            }`);
    };
    const key = material.customProgramCacheKey ? material.customProgramCacheKey.bind(material) : null;
    material.customProgramCacheKey = () => (key ? key() : '') + '|frNearCut';
    material.needsUpdate = true;
    return true;
}

export function createOccluderFader(THREE) {
    const items = [];
    let source = null;
    const ray = new THREE.Ray(), dir = new THREE.Vector3(), hit = new THREE.Vector3(), size = new THREE.Vector3(), _eye = new THREE.Vector3();

    function clear() {
        for (const it of items) restore(it, true);
        items.length = 0; source = null;
    }
    function restore(it, dispose) {
        if (it.faded) { it.mesh.material = it.orig; it.faded = false; }
        if (dispose && it.clones) { for (const m of [].concat(it.clones)) m.dispose(); it.clones = null; }
    }
    /** (re)collect candidates under these roots; skinned meshes (the player) and the given objects are skipped.
     *  Every other static mesh also gets the near cut (patchNearCut). */
    let cut = 0;
    function collect(roots, skip = []) {
        clear(); cut = 0;
        const skipSet = new Set(skip.filter(Boolean));
        for (const root of roots) {
            if (!root) continue;
            root.updateMatrixWorld(true);
            root.traverse(o => {
                if (!o.isMesh || o.isSkinnedMesh || skipSet.has(o)) return;
                let p = o.parent; while (p) { if (skipSet.has(p)) return; p = p.parent; }
                for (const m of [].concat(o.material)) if (patchNearCut(m)) cut++;
                const box = new THREE.Box3().setFromObject(o);
                if (box.isEmpty()) return;
                box.getSize(size);
                if (size.y < OCCLUSION.minHeight || Math.min(size.x, size.z) > OCCLUSION.maxThin || Math.max(size.x, size.z) > OCCLUSION.maxWidth) return;
                box.expandByScalar(OCCLUSION.pad);
                items.push({ mesh: o, box, orig: o.material, clones: null, faded: false, a: 1 });
            });
        }
        source = roots;
        return items.length;
    }
    function fadeTo(it, a) {
        it.a = a;
        if (a >= 0.999) { restore(it, false); return; }
        if (!it.clones) {
            it.clones = Array.isArray(it.orig) ? it.orig.map(m => m.clone()) : it.orig.clone();
            for (const m of [].concat(it.clones)) { m.transparent = true; m.depthWrite = false; m.userData.baseOpacity = m.opacity; }
        }
        for (const m of [].concat(it.clones)) m.opacity = m.userData.baseOpacity * a;
        if (!it.faded) { it.mesh.material = it.clones; it.faded = true; }
    }
    /**
     * eye { x, y, z }; targets: points to keep visible (head, chest, ball); dt s; instant: reduced motion
     */
    function update(eye, targets, dt, instant) {
        if (!items.length) return 0;
        let n = 0;
        for (const it of items) {
            let blocked = targets.length > 0 && it.box.distanceToPoint(_eye.set(eye.x, eye.y, eye.z)) < OCCLUSION.near;
            for (const p of targets) {
                if (blocked) break;
                if (!p) continue;
                dir.set(p.x - eye.x, p.y - eye.y, p.z - eye.z);
                const len = dir.length(); if (len < 1e-6) continue;
                ray.origin.set(eye.x, eye.y, eye.z); ray.direction.copy(dir.multiplyScalar(1 / len));
                if (ray.intersectBox(it.box, hit) && hit.distanceTo(ray.origin) < len) { blocked = true; break; }
            }
            const goal = blocked ? OCCLUSION.opacity : 1;
            const a = instant || !(dt > 0) ? goal : goal + (it.a - goal) * Math.exp(-OCCLUSION.rate * Math.min(dt, 0.1));
            if (Math.abs(a - it.a) > 1e-4 || (goal === 1 && it.faded && a > 0.995)) fadeTo(it, Math.abs(a - goal) < 0.005 ? goal : a);
            if (it.faded) n++;
        }
        return n;
    }
    return {
        collect, update, clear,
        get source() { return source; },
        get nearCutMaterials() { return cut; },
        get candidates() { return items.map(it => it.mesh.name || it.mesh.uuid); },
        get faded() { return items.filter(it => it.faded).map(it => ({ name: it.mesh.name || it.mesh.uuid, opacity: +it.a.toFixed(3) })); },
        dispose: clear
    };
}
