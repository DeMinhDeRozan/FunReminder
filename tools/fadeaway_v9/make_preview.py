"""Write design/basketball/fadeaway_v9_preview.html: one self-contained page (opens from disk, no server) that plays the
built Fadeaway V9 clip (and the V8 source for comparison) with front / side / rear / overhead / pivot cameras, speed
0.125x..1x, frame stepping, a timeline with the phase markers, the ball in the hands up to Release and the shoe
heights per frame. Uses the project's vendored three.js (embedded). Not served by the game (outside web/).

  python tools/fadeaway_v9/make_preview.py
"""
import base64
import json
import os
import re

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
VEN = os.path.join(ROOT, 'web', 'js', 'vendor', 'three', '0.187.0')
OUT = os.path.join(ROOT, 'design', 'basketball', 'fadeaway_v9_preview.html')
V9 = os.path.join(ROOT, 'web', 'assets', 'models', 'basketball', 'shooter.glb')
V8 = os.path.join(ROOT, 'design', 'basketball', 'shooter_v8.glb')
REPORT = os.path.join(ROOT, 'tools', 'basketball', 'fixtures', 'fadeaway_v9_report.json')


def mod(path, subs):
    s = open(os.path.join(VEN, path), encoding='utf8').read()
    for a, b in subs: s = s.replace(a, b)
    return 'data:text/javascript;base64,' + base64.b64encode(s.encode('utf8')).decode()


def main():
    imports = {
        'three': mod('three.module.js', [("from './three.core.js'", "from 'threeCore'")]),
        'threeCore': mod('three.core.js', []),
        'buf': mod('examples/jsm/utils/BufferGeometryUtils.js', [("from '../../../three.module.js'", "from 'three'")]),
        'skel': mod('examples/jsm/utils/SkeletonUtils.js', [("from '../../../three.module.js'", "from 'three'")]),
        'loader': mod('examples/jsm/loaders/GLTFLoader.js', [("from '../../../three.module.js'", "from 'three'"),
                                                             ("from '../utils/BufferGeometryUtils.js'", "from 'buf'"),
                                                             ("from '../utils/SkeletonUtils.js'", "from 'skel'")]),
    }
    rep = json.load(open(REPORT))
    rows = [{'f': r['f'], 'L': round(r['soleL'], 4), 'R': round(r['soleR'], 4), 'hip': round(r['hipRate']), 'head': round(r['headRate'])} for r in rep['rows']]
    page = TEMPLATE.replace('__IMPORTS__', json.dumps({'imports': imports})) \
        .replace('__V9__', base64.b64encode(open(V9, 'rb').read()).decode()) \
        .replace('__V8__', base64.b64encode(open(V8, 'rb').read()).decode()) \
        .replace('__ROWS__', json.dumps(rows)) \
        .replace('__SUMMARY__', json.dumps({k: rep[k] for k in ('frames', 'releaseFrame', 'takeoffFrame', 'landingFrame', 'v8', 'v9')}))
    open(OUT, 'w', encoding='utf8', newline='\n').write(page)
    print('wrote %s %d B' % (OUT, os.path.getsize(OUT)))


TEMPLATE = r'''<!doctype html>
<html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Fadeaway V9 · xem trước</title>
<style>
:root{color-scheme:dark}body{margin:0;background:#0d1520;color:#e8eef5;font:14px/1.4 system-ui,Segoe UI,sans-serif;display:grid;grid-template-rows:auto 1fr auto;height:100vh}
header{display:flex;gap:10px;align-items:center;padding:8px 12px;flex-wrap:wrap;background:#121e2c}
header b{font-size:15px;margin-right:8px}button,select{background:#1d2e42;color:#e8eef5;border:1px solid #33506f;border-radius:6px;padding:5px 10px;font:inherit;cursor:pointer}
button[aria-pressed=true]{background:#f08a3c;border-color:#f08a3c;color:#1a0d05}#stage{position:relative;min-height:0}#stage canvas{display:block;width:100%;height:100%}
#hud{position:absolute;left:12px;top:10px;background:#000a;padding:8px 10px;border-radius:8px;font:13px/1.5 ui-monospace,Consolas,monospace;white-space:pre}
footer{padding:8px 12px 12px;background:#121e2c}#tl{position:relative;height:34px}#seek{width:100%;margin:0}
#marks{position:relative;height:18px;font-size:11px;color:#9db3c9}#marks span{position:absolute;transform:translateX(-50%);white-space:nowrap}#marks span.rel{color:#f6b04a;font-weight:600}
.row{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:6px}
</style>
<script type="importmap">__IMPORTS__</script></head>
<body>
<header><b>Fadeaway V9</b>
<span>Góc:</span><span id="views"></span>
<span>Bản:</span><button id="v9" aria-pressed="true">V9</button><button id="v8" aria-pressed="false">V8 gốc</button>
</header>
<div id="stage"><div id="hud"></div></div>
<footer>
<div id="tl"><input id="seek" type="range" min="1" max="137" step="1" value="1"><div id="marks"></div></div>
<div class="row"><button id="prev">◀ frame</button><button id="play">Phát ▶</button><button id="next">frame ▶</button>
<span>Tốc độ</span><select id="speed"><option value="0.125">0.125×</option><option value="0.25" selected>0.25×</option><option value="0.5">0.5×</option><option value="1">1×</option></select>
<label><input type="checkbox" id="loop" checked> Lặp</label><label><input type="checkbox" id="ball" checked> Bóng (tới Release)</label>
<span style="color:#9db3c9">Phím: ← → từng frame, Space phát/dừng</span></div>
</footer>
<script type="module">
import * as T from 'three'; import { GLTFLoader } from 'loader';
const $ = id => document.getElementById(id), b64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0)).buffer;
const ROWS = __ROWS__, SUM = __SUMMARY__;
const stage = $('stage'), gpu = new T.WebGLRenderer({ antialias: true }); gpu.setPixelRatio(Math.min(devicePixelRatio, 2)); gpu.outputColorSpace = T.SRGBColorSpace;
gpu.shadowMap.enabled = true; stage.prepend(gpu.domElement);
const scene = new T.Scene(); scene.background = new T.Color(0x0d1b2b); const cam = new T.PerspectiveCamera(34, 1, 0.05, 80);
scene.add(new T.HemisphereLight(0xe1efff, 0x3a2a1e, 1.7)); const key = new T.DirectionalLight(0xffefe0, 2.3); key.position.set(3, 6, 4); key.castShadow = true;
Object.assign(key.shadow.camera, { left: -4, right: 4, top: 4, bottom: -4 }); key.shadow.mapSize.set(1024, 1024); scene.add(key); const fill = new T.DirectionalLight(0x9adfff, 1.4); fill.position.set(-4, 3, -4); scene.add(fill);
const floor = new T.Mesh(new T.PlaneGeometry(40, 40), new T.MeshStandardMaterial({ color: 0x1b3148, roughness: .95 })); floor.rotation.x = -Math.PI / 2; floor.receiveShadow = true; scene.add(floor);
const grid = new T.GridHelper(20, 40, 0x46708a, 0x2b4a60); grid.position.y = 0.001; scene.add(grid);
// the basket is along +z (the clip faces it at F1 and at Release)
const hoop = new T.Group(); hoop.position.set(0, 0, 5.5); scene.add(hoop);
const pole = new T.Mesh(new T.CylinderGeometry(.05, .05, 3.3), new T.MeshStandardMaterial({ color: 0x777777 })); pole.position.set(0, 1.65, 1.2); hoop.add(pole);
const board = new T.Mesh(new T.BoxGeometry(1.8, 1.05, .04), new T.MeshStandardMaterial({ color: 0xeeeeee })); board.position.set(0, 3.3, 1.2); hoop.add(board);
const rim = new T.Mesh(new T.TorusGeometry(.23, .012, 8, 40), new T.MeshStandardMaterial({ color: 0xff6a1a })); rim.rotation.x = Math.PI / 2; rim.position.set(0, 3.05, .95); hoop.add(rim);
const ball = new T.Mesh(new T.SphereGeometry(.12, 32, 18), new T.MeshStandardMaterial({ color: 0xe8621e, roughness: .7 })); ball.castShadow = true; scene.add(ball);
const models = {};
for (const [k, data] of [['v9', '__V9__'], ['v8', '__V8__']]) {
  const gl = await new GLTFLoader().parseAsync(b64(data), ''), root = gl.scene;
  root.traverse(o => { if (o.isMesh) { o.frustumCulled = false; o.castShadow = true; const m = o.material; if (['T_shirt', 'Classic_Shorts', 'Boots'].includes(m.name)) { m.transparent = false; m.opacity = 1; } } });
  const clip = gl.animations.find(a => a.name === 'Turnaround_TwoHand'), mix = new T.AnimationMixer(root), act = mix.clipAction(clip);
  act.play(); act.paused = true;
  models[k] = { root, mix, act, meta: gl.parser.json.scenes[0].extras.shooter.clips.Turnaround_TwoHand };
  root.visible = false; scene.add(root);
}
let cur = 'v9', frame = 1, play = false, last = 0;
const V = [['Trước (từ rổ)', 0, .12, 5.2], ['Bên', Math.PI / 2, .1, 5.2], ['Sau', Math.PI, .14, 5.2], ['Từ trên', 0, Math.PI / 2 - .001, 6.5], ['Chân trụ', Math.PI - .5, .35, 3.6], ['3/4', .75, .2, 5.4]];
let view = 0; const vbox = $('views');
V.forEach(([n], i) => { const b = document.createElement('button'); b.textContent = n; b.setAttribute('aria-pressed', i === view); b.onclick = () => { view = i; [...vbox.children].forEach((c, j) => c.setAttribute('aria-pressed', j === i)); draw(); }; vbox.append(b); });
function marks() {
  const m = models[cur].meta, N = m.frames, el = $('marks'); el.innerHTML = '';
  const list = cur === 'v9' ? [[1, 'F1 bước trái'], [12, 'trụ trái'], [27, 'xoay 120° xong'], [47, 'hết giữ'], [SUM.takeoffFrame, 'rời đất'], [SUM.releaseFrame, 'F' + SUM.releaseFrame + ' nhả bóng'], [SUM.landingFrame, 'tiếp đất'], [N, 'F' + N]]
                            : [[1, 'F1'], [47, 'hết giữ'], [62, 'rời đất'], [m.releaseFrame, 'F' + m.releaseFrame + ' nhả'], [82, 'tiếp đất'], [N, 'F' + N]];
  for (const [f, t] of list) { const s = document.createElement('span'); s.textContent = t; s.style.left = ((f - 1) / (N - 1) * 100) + '%'; if (/nhả/.test(t)) s.className = 'rel'; el.append(s); }
  $('seek').max = N;
}
function draw() {
  const M = models[cur], m = M.meta, N = m.frames; frame = Math.min(Math.max(frame, 1), N);
  for (const k in models) models[k].root.visible = k === cur;
  M.act.time = (frame - 1) / m.fps; M.mix.update(0); M.root.updateMatrixWorld(true);
  const f = Math.floor(frame), k = frame - f, A = m.ballAnchor;
  ball.visible = $('ball').checked && frame <= m.releaseFrame;
  if (ball.visible) { const a = A[Math.min(A.length - 1, f - 1)], b = A[Math.min(A.length - 1, f)]; ball.position.set(a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k); }
  const hips = M.root.getObjectByName('CC_Base_Hip_02').getWorldPosition(new T.Vector3());
  const [, az, el, d] = V[view], tgt = new T.Vector3(hips.x, view === 3 ? 0 : 1.05, hips.z - (view === 3 ? 0.3 : 0.4));
  cam.position.set(tgt.x + Math.sin(az) * Math.cos(el) * d, tgt.y + Math.sin(el) * d, tgt.z + Math.cos(az) * Math.cos(el) * d); cam.lookAt(tgt);
  const w = stage.clientWidth, h = stage.clientHeight; if (gpu.domElement.width !== Math.round(w * gpu.getPixelRatio())) gpu.setSize(w, h, false); cam.aspect = w / h; cam.updateProjectionMatrix();
  gpu.render(scene, cam);
  const r = cur === 'v9' ? ROWS[Math.round(frame) - 1] : null;
  $('hud').textContent = (cur === 'v9' ? 'V9' : 'V8 gốc') + '  F' + Math.round(frame) + ' / ' + N + '   ' + ((frame - 1) / m.fps).toFixed(3) + ' s\n' +
    'Release F' + m.releaseFrame + ' (' + m.releaseTime.toFixed(3) + ' s)' + (frame > m.releaseFrame ? '  · bóng đã rời tay' : frame === m.releaseFrame ? '  · nhả bóng' : '  · bóng trong tay') + '\n' +
    (r ? 'đế giày trái ' + (100 * r.L).toFixed(1) + ' cm  phải ' + (100 * r.R).toFixed(1) + ' cm\nhông ' + Math.abs(r.hip) + '°/s  đầu ' + Math.abs(r.head) + '°/s' : 'V8: hông tối đa ' + Math.round(SUM.v8.hipRateMax) + '°/s, đầu ' + Math.round(SUM.v8.headRateMax) + '°/s, giày thấp nhất ' + (100 * SUM.v8.worstSole).toFixed(1) + ' cm');
  $('seek').value = Math.round(frame);
}
function setPlay(v) { play = v; last = performance.now(); $('play').textContent = v ? 'Dừng Ⅱ' : 'Phát ▶'; }
function tick(t) {
  if (play) { const M = models[cur]; frame += Math.min((t - last) / 1000, .1) * M.meta.fps * Number($('speed').value); last = t;
    if (frame > M.meta.frames) { if ($('loop').checked) frame = 1; else { frame = M.meta.frames; setPlay(false); } } draw(); }
  requestAnimationFrame(tick);
}
$('seek').oninput = e => { setPlay(false); frame = +e.target.value; draw(); };
$('prev').onclick = () => { setPlay(false); frame = Math.round(frame) - 1; draw(); }; $('next').onclick = () => { setPlay(false); frame = Math.round(frame) + 1; draw(); };
$('play').onclick = () => { if (frame >= models[cur].meta.frames) frame = 1; setPlay(!play); }; $('ball').onchange = draw;
for (const k of ['v9', 'v8']) $(k).onclick = () => { cur = k; $('v9').setAttribute('aria-pressed', k === 'v9'); $('v8').setAttribute('aria-pressed', k === 'v8'); frame = 1; marks(); draw(); };
addEventListener('keydown', e => { if (e.key === 'ArrowLeft') $('prev').click(); else if (e.key === 'ArrowRight') $('next').click(); else if (e.key === ' ') { e.preventDefault(); $('play').click(); } });
addEventListener('resize', draw);
window.previewSeek = (f, v, k) => { setPlay(false); if (k) { cur = k; marks(); } if (v != null) { view = v; [...vbox.children].forEach((c, j) => c.setAttribute('aria-pressed', j === v)); } frame = f; draw(); return true; };
marks(); draw(); requestAnimationFrame(tick); window.previewReady = true;
</script></body></html>
'''

if __name__ == '__main__':
    main()
