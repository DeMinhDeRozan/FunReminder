/* FunReminder Basketball V2 · immersive/prankFx.js (Phase 18). The overinflated ball's burst: a short cartoon pop.
 *
 * Golden sparks and small orange / yellow bits (two additive point clouds), a few pieces of rubber (one instanced mesh)
 * that tumble and bounce on the floor, a radial shockwave ring facing the camera, a bright flash and a puff of smoke
 * that rises and fades. Everything is made once per scene and reused (object pool); nothing touches the court, the
 * physics or the player. Reduced motion: fewer, dimmer particles, no flash. The court drives it from its own frame:
 * burst(pos, camera), update(dt) -> still running?, clear(), dispose().
 */
export function createPrankFx(THREE, scene, opts = {}) {
    const reduced = () => !!(opts.reduced && opts.reduced());
    const G = 9.81;
    const tex = (draw) => { const c = document.createElement('canvas'); c.width = c.height = 64; draw(c.getContext('2d')); const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t; };
    const dotTex = tex(g => { const r = g.createRadialGradient(32, 32, 0, 32, 32, 32); r.addColorStop(0, 'rgba(255,255,255,1)'); r.addColorStop(0.35, 'rgba(255,240,180,0.9)'); r.addColorStop(1, 'rgba(255,200,60,0)'); g.fillStyle = r; g.fillRect(0, 0, 64, 64); });
    const smokeTex = tex(g => { const r = g.createRadialGradient(32, 32, 2, 32, 32, 32); r.addColorStop(0, 'rgba(225,225,225,0.9)'); r.addColorStop(0.6, 'rgba(200,200,200,0.35)'); r.addColorStop(1, 'rgba(180,180,180,0)'); g.fillStyle = r; g.fillRect(0, 0, 64, 64); });
    const group = new THREE.Group(); group.name = 'prankFx'; group.visible = false; scene.add(group);

    function cloud(n, size, colorFn) {
        const pos = new Float32Array(n * 3), col = new Float32Array(n * 3), vel = new Float32Array(n * 3), life = new Float32Array(n), base = new Float32Array(n * 3);
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage));
        geo.setAttribute('color', new THREE.BufferAttribute(col, 3).setUsage(THREE.DynamicDrawUsage));
        const mat = new THREE.PointsMaterial({ size, map: dotTex, vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, sizeAttenuation: true });
        const pts = new THREE.Points(geo, mat); pts.frustumCulled = false; group.add(pts);
        return { n, pos, col, vel, life, base, geo, mat, pts, colorFn, used: n };
    }
    const sparks = cloud(140, 0.035, i => (i % 3 ? [1.0, 0.82, 0.25] : [1.0, 0.95, 0.6]));       // golden-yellow
    const bits = cloud(70, 0.05, i => (i % 2 ? [1.0, 0.5, 0.12] : [1.0, 0.75, 0.15]));          // orange / yellow
    const RUB = 14;
    const rubber = new THREE.InstancedMesh(new THREE.BoxGeometry(0.05, 0.012, 0.035), new THREE.MeshStandardMaterial({ color: 0xc2551a, roughness: 0.8 }), RUB);
    rubber.instanceMatrix.setUsage(THREE.DynamicDrawUsage); rubber.frustumCulled = false; group.add(rubber);
    const rp = Array.from({ length: RUB }, () => ({ p: new THREE.Vector3(), v: new THREE.Vector3(), r: new THREE.Euler(), w: new THREE.Vector3(), life: 0 }));
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.85, 1, 48), new THREE.MeshBasicMaterial({ color: 0xffe27a, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide }));
    group.add(ring);
    const flash = new THREE.Sprite(new THREE.SpriteMaterial({ map: dotTex, color: 0xfff3b0, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending }));
    group.add(flash);
    const PUFF = 7;
    const puffs = Array.from({ length: PUFF }, () => { const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: smokeTex, color: 0xd8d4cc, transparent: true, opacity: 0, depthWrite: false })); group.add(s); return { s, v: new THREE.Vector3(), life: 0, size: 0.3 }; });
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), one = new THREE.Vector3(1, 1, 1), zero = new THREE.Vector3(0, 0, 0);
    let t = -1, origin = new THREE.Vector3(), cam = null, active = false;
    const rnd = (a, b) => a + Math.random() * (b - a);      // the look only; never the game's outcome

    function seed(c, speedMin, speedMax, upBias, lifeMin, lifeMax) {
        c.used = reduced() ? Math.round(c.n * 0.4) : c.n;
        for (let i = 0; i < c.n; i++) {
            const th = Math.random() * Math.PI * 2, ph = Math.acos(rnd(-1, 1)), sp = rnd(speedMin, speedMax);
            c.vel[i * 3] = Math.sin(ph) * Math.cos(th) * sp; c.vel[i * 3 + 1] = Math.cos(ph) * sp + upBias; c.vel[i * 3 + 2] = Math.sin(ph) * Math.sin(th) * sp;
            c.pos[i * 3] = origin.x; c.pos[i * 3 + 1] = origin.y; c.pos[i * 3 + 2] = origin.z;
            c.life[i] = i < c.used ? rnd(lifeMin, lifeMax) : 0;
            const k = c.colorFn(i); c.base[i * 3] = k[0]; c.base[i * 3 + 1] = k[1]; c.base[i * 3 + 2] = k[2];
        }
    }
    function stepCloud(c, dt, drag, gravity) {
        for (let i = 0; i < c.n; i++) {
            const j = i * 3;
            if (c.life[i] <= 0) { c.col[j] = c.col[j + 1] = c.col[j + 2] = 0; continue; }
            c.life[i] -= dt;
            const f = Math.exp(-drag * dt);
            c.vel[j] *= f; c.vel[j + 2] *= f; c.vel[j + 1] = c.vel[j + 1] * f - gravity * dt;
            c.pos[j] += c.vel[j] * dt; c.pos[j + 1] = Math.max(0.01, c.pos[j + 1] + c.vel[j + 1] * dt); c.pos[j + 2] += c.vel[j + 2] * dt;
            const a = Math.max(0, Math.min(1, c.life[i] / 0.35)) * (reduced() ? 0.55 : 1);
            c.col[j] = c.base[j] * a; c.col[j + 1] = c.base[j + 1] * a; c.col[j + 2] = c.base[j + 2] * a;
        }
        c.geo.attributes.position.needsUpdate = true; c.geo.attributes.color.needsUpdate = true;
    }

    return {
        group,
        get active() { return active; },
        /** the pop, at the ball's centre; camera: to face the ring */
        burst(pos, camera) {
            origin.set(pos.x, pos.y, pos.z); cam = camera || null; t = 0; active = true; group.visible = true;
            seed(sparks, 2.2, 5.5, 0.8, 0.35, 0.65);
            seed(bits, 1.0, 3.0, 1.2, 0.5, 0.9);
            for (let i = 0; i < RUB; i++) {
                const r = rp[i], th = Math.random() * Math.PI * 2;
                r.p.copy(origin); r.v.set(Math.cos(th) * rnd(1, 2.6), rnd(1.5, 3.2), Math.sin(th) * rnd(1, 2.6));
                r.r.set(rnd(0, 6), rnd(0, 6), rnd(0, 6)); r.w.set(rnd(-14, 14), rnd(-14, 14), rnd(-14, 14)); r.life = reduced() && i % 2 ? 0 : rnd(0.9, 1.4);
            }
            for (let i = 0; i < PUFF; i++) {
                const p = puffs[i], th = (i / PUFF) * Math.PI * 2;
                p.s.position.copy(origin); p.v.set(Math.cos(th) * 0.35, rnd(0.25, 0.55), Math.sin(th) * 0.35); p.life = reduced() && i % 2 ? 0 : rnd(0.9, 1.3); p.size = rnd(0.22, 0.34);
            }
            ring.position.copy(origin); flash.position.copy(origin);
        },
        /** one court frame; false once everything has faded */
        update(dt) {
            if (!active) return false;
            dt = Math.min(dt, 0.05); t += dt;
            stepCloud(sparks, dt, 2.5, 3.0); stepCloud(bits, dt, 1.6, G * 0.6);
            for (let i = 0; i < RUB; i++) {
                const r = rp[i];
                if (r.life > 0) {
                    r.life -= dt; r.v.y -= G * dt; r.p.addScaledVector(r.v, dt);
                    if (r.p.y < 0.01) { r.p.y = 0.01; r.v.y *= -0.35; r.v.x *= 0.6; r.v.z *= 0.6; r.w.multiplyScalar(0.6); }
                    r.r.x += r.w.x * dt; r.r.y += r.w.y * dt; r.r.z += r.w.z * dt;
                    const s = Math.min(1, r.life / 0.25);
                    m4.compose(r.p, q.setFromEuler(r.r), one.clone().multiplyScalar(s));
                } else m4.compose(zero, q.identity(), zero);
                rubber.setMatrixAt(i, m4);
            }
            rubber.instanceMatrix.needsUpdate = true;
            const k = Math.min(1, t / 0.35);
            ring.scale.setScalar(0.15 + 1.9 * (1 - Math.pow(1 - k, 3))); ring.material.opacity = (1 - k) * (reduced() ? 0.35 : 0.8);
            if (cam) ring.quaternion.copy(cam.quaternion);
            const fk = Math.min(1, t / 0.12); flash.material.opacity = reduced() ? 0 : (1 - fk) * 0.95; flash.scale.setScalar(0.4 + 0.9 * fk);
            for (const p of puffs) {
                if (p.life <= 0) { p.s.material.opacity = 0; continue; }
                p.life -= dt; p.v.multiplyScalar(Math.exp(-1.5 * dt)); p.s.position.addScaledVector(p.v, dt);
                const age = 1.25 - p.life; p.s.scale.setScalar(p.size * (1 + age * 1.6));
                p.s.material.opacity = Math.max(0, Math.min(0.5, p.life * 0.55)) * (reduced() ? 0.6 : 1);
            }
            if (t > 1.6) { active = false; group.visible = false; }
            return active;
        },
        clear() { active = false; group.visible = false; t = -1; },
        dispose() {
            active = false; if (group.parent) group.parent.remove(group);
            for (const c of [sparks, bits]) { c.geo.dispose(); c.mat.dispose(); }
            rubber.geometry.dispose(); rubber.material.dispose(); rubber.dispose();
            ring.geometry.dispose(); ring.material.dispose(); flash.material.dispose();
            for (const p of puffs) p.s.material.dispose();
            dotTex.dispose(); smokeTex.dispose();
        }
    };
}
