"""Fadeaway V9: rebuild the served shooter from the supplied V8 GLB (Phase 17), reproducibly.

  python tools/build_fadeaway_v9.py [--check]
  (python tools/build_shooter_glb.py runs this by default; its old Blender path is behind --from-blend)

Source (never modified): design/basketball/shooter_v8.glb, the V8 asset handed over with
design/basketball/ban_giao_fadeaway_v8.md (its .blend source is not available). It already holds the five approved
normal shots (identical to the v5 build, checked) and the V8 Turnaround_TwoHand: right-handed, facing the basket
(+z), left foot steps left and pivots, clockwise 120 deg, hold, clockwise 240 deg, push off the left foot, release
F71, land, 127 frames at 30 fps.

What changes, only in Turnaround_TwoHand (the motion is the V8 motion; nothing is re-created):
  1. Retime of the second rotation only: old F47..F62 (1.533 s .. takeoff 2.033 s) is played over 25 frames instead
     of 15, following a smooth curve of the hips' yaw: it starts from the hold at rest and rises steadily to exactly
     the V8 rotation speed at takeoff (so the jump, the airborne part and everything after it are the V8 frames,
     10 frames later: takeoff F72 = 2.367 s, release F81 = 2.667 s, landing ~F92, end F137 = 4.533 s).
  2. The head: a short Gaussian blend of the head / upper neck rotation around the spot (head 1193 deg/s in V8).
  3. The shoes: a two-bone leg IK lifts a shoe that the skinned mesh shows below the floor (V8: right -8.2 cm at
     F58, left -1.4 cm at F81). The ankle goes straight up (no slide), the foot keeps its world orientation, the body
     is not raised. Every frame is then checked on the deformed shoe mesh (limit 5 mm).
Done in headless Chrome with the project's own three.js (tools/fadeaway_v9/retime.html, measure.html: the same
loader, mixer and skinning as the game). This script writes the new clip into the GLB (rotation keys as normalised
shorts, like the other clips), updates scenes[0].extras.shooter (version 9, clip metadata from the result, ball
anchors F1..F81 from the V8 anchors on the new timeline), validates the written file and writes
tools/basketball/fixtures/fadeaway_v9_report.json (per-frame numbers for the tests and the report).
"""
import json
import math
import os
import struct
import sys
import threading
import http.server

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, 'tools'))
import build_shooter_glb as B   # noqa: E402  (GLB reading helpers)

# the clip, its source GLB, the retime settings and the output all come from tools/basketball/shots.json
_FADE = B.SM.style_shot(B.MANIFEST, 'fadeaway')
SRC_REL = _FADE['glb']
SRC = B.SM.path(SRC_REL)
OUT = B.OUT
REPORT = B.SM.path(_FADE['retime']['report'])
CLIP = _FADE['clip']
CONFIG = dict(_FADE['retime']['config'])
MAX_PENETRATION = 0.005


def serve(port):
    class H(http.server.SimpleHTTPRequestHandler):
        def translate_path(self, path):
            p = path.split('?')[0]
            if p.startswith('/tools/'): return os.path.join(ROOT, 'tools', p[len('/tools/'):].replace('/', os.sep))
            if p.startswith('/design/'): return os.path.join(ROOT, 'design', p[len('/design/'):].replace('/', os.sep))
            if p.startswith('/out/'): return os.path.join(os.path.dirname(OUT), p[len('/out/'):])
            return os.path.join(ROOT, 'web', p.lstrip('/').replace('/', os.sep))
        def log_message(self, *a): pass
        extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map, '.js': 'text/javascript', '.glb': 'model/gltf-binary'}
    srv = http.server.ThreadingHTTPServer(('127.0.0.1', port), H); srv.request_queue_size = 128
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv


def run_page(page_path, var, cfg, port=5651):
    from playwright.sync_api import sync_playwright
    srv = serve(port)
    try:
        with sync_playwright() as pw:
            b = pw.chromium.launch(channel='chrome')
            p = b.new_page(); errs = []
            p.on('pageerror', lambda e: errs.append(str(e)))
            p.add_init_script('window.%s = %s;' % (var, json.dumps(cfg)))
            p.goto('http://127.0.0.1:%d/%s' % (port, page_path))
            for _ in range(1200):
                if p.evaluate('window.V9_DONE === true') or errs: break
                p.wait_for_timeout(500)
            if errs: raise SystemExit('page error: ' + errs[0])
            r = p.evaluate('window.V9_RESULT')
            b.close()
            return r
    finally:
        srv.shutdown()


def write_glb(src_j, src_b, res, meta_patch):
    """the V8 GLB with its fadeaway clip replaced by res (unused buffer data dropped)"""
    j = json.loads(json.dumps(src_j))
    out = B.Out(); accs = []
    old_anim = [a for a in j['animations'] if a['name'] == CLIP][0]
    dead = {s['input'] for s in old_anim['samplers']} | {s['output'] for s in old_anim['samplers']}
    used_views = {}
    def copy_view(vi):
        if vi not in used_views:
            v = j['bufferViews'][vi]; data = src_b[v.get('byteOffset', 0):v.get('byteOffset', 0) + v['byteLength']]
            used_views[vi] = out.view(bytes(data), stride=v.get('byteStride'), target=v.get('target'))
        return used_views[vi]
    remap = {}
    for i, a in enumerate(j['accessors']):
        if i in dead: continue
        a2 = dict(a); a2['bufferView'] = copy_view(a['bufferView']); remap[i] = len(accs); accs.append(a2)
    def ref(i): return remap[i]
    for m in j['meshes']:
        for p in m['primitives']:
            p['attributes'] = {k: ref(v) for k, v in p['attributes'].items()}
            if 'indices' in p: p['indices'] = ref(p['indices'])
    for sk in j['skins']: sk['inverseBindMatrices'] = ref(sk['inverseBindMatrices'])
    for an in j['animations']:
        if an['name'] == CLIP: continue
        for s in an['samplers']: s['input'] = ref(s['input']); s['output'] = ref(s['output'])
    for im in j['images']: im['bufferView'] = copy_view(im['bufferView'])
    def add(rows, ctype, typ, normalized=False, bounds=False):
        n = B.NCOMP[typ]; raw = bytearray()
        for r in rows: raw += struct.pack('<' + B.COMP[ctype] * n, *r)
        a = {'bufferView': out.view(bytes(raw)), 'componentType': ctype, 'count': len(rows), 'type': typ}
        if normalized: a['normalized'] = True
        if bounds: mn, mx = B.minmax(rows); a['min'] = list(mn); a['max'] = list(mx)
        accs.append(a); return len(accs) - 1
    fps, n = res['fps'], res['newFrames']
    tin = add([((k) / fps,) for k in range(n)], 5126, 'SCALAR', bounds=True)
    names = {nd['name']: i for i, nd in enumerate(j['nodes'])}
    path = {'quaternion': 'rotation', 'position': 'translation', 'scale': 'scale'}
    chans, samps = [], []
    for tr in res['tracks']:
        if tr['prop'] == 'quaternion':
            vals = []; prev = None
            for q in tr['values']:                       # keep consecutive keys on the same hemisphere (no 360 flips)
                x, y, z, w = q
                if prev and x * prev[0] + y * prev[1] + z * prev[2] + w * prev[3] < 0: x, y, z, w = -x, -y, -z, -w
                prev = (x, y, z, w); vals.append(tuple(max(-32767, min(32767, round(c * 32767))) for c in (x, y, z, w)))
            o = add(vals, 5122, 'VEC4', normalized=True)
        else:
            o = add([tuple(v) for v in tr['values']], 5126, 'VEC3')
        samps.append({'input': tin, 'output': o, 'interpolation': 'LINEAR'})
        chans.append({'sampler': len(samps) - 1, 'target': {'node': names[tr['node']], 'path': path[tr['prop']]}})
    old_anim['channels'], old_anim['samplers'] = chans, samps
    j['accessors'] = accs; j['bufferViews'] = out.views; j['buffers'] = [{'byteLength': len(out.data)}]
    sh = j['scenes'][0]['extras']['shooter']
    sh.update(meta_patch['shooter']); sh['clips'][CLIP] = meta_patch['clip']
    j['asset']['extras']['changes'] = meta_patch['changes']; sh['credit'] = j['asset']['extras']
    js = json.dumps(j, separators=(',', ':')).encode(); js += b' ' * (-len(js) % 4)
    data = bytes(out.data) + b'\0' * (-len(out.data) % 4)
    return struct.pack('<III', 0x46546C67, 2, 12 + 8 + len(js) + 8 + len(data)) + struct.pack('<II', len(js), 0x4E4F534A) + js \
        + struct.pack('<II', len(data), 0x004E4942) + data


def main():
    if not os.path.exists(SRC): raise SystemExit('missing ' + SRC)
    j, b = B.read_glb(SRC)
    old = j['scenes'][0]['extras']['shooter']['clips'][CLIP]
    res = run_page('tools/fadeaway_v9/retime.html', 'V9_CONFIG', dict(CONFIG, source='/' + SRC_REL, clip=CLIP))
    fps, N = res['fps'], res['newFrames']
    rows, oldT = res['rows'], res['oldT']
    # new release frame: where the new timeline reaches the V8 release time
    old_rel_t = (old['releaseFrame'] - 1) / fps
    rel = next(i + 1 for i, t in enumerate(oldT) if t >= old_rel_t - 1e-6)
    assert abs(oldT[rel - 1] - old_rel_t) < 1e-6, ('release not on a frame', oldT[rel - 1], old_rel_t)
    def anchor_at(t):           # the V8 ball anchors (frame samples) at old time t
        A = old['ballAnchor']; f = min(len(A) - 1, max(0, t * fps)); i = int(math.floor(f)); k = f - i; i2 = min(len(A) - 1, i + 1)
        return [round(A[i][c] + (A[i2][c] - A[i][c]) * k, 5) for c in range(3)]
    anchors = [anchor_at(oldT[i]) for i in range(rel)]
    takeoff = next(r['f'] for r in rows if r['f'] > 40 and min(r['soleL'], r['soleR']) > 0.03)
    landing = next(r['f'] for r in rows if r['f'] > rel and max(r['soleL'], r['soleR']) < 0.003)
    t = lambda f: round((f - 1) / fps, 6)
    clip = dict(old)
    clip.update({'frames': N, 'releaseFrame': rel, 'releaseTime': t(rel), 'duration': t(N), 'ballAnchor': anchors,
                 'handR': [[round(x, 5) for x in rows[i]['handR']] for i in range(rel)],
                 'maxSoleHeight': round(max(min(r['soleL'], r['soleR']) for r in rows), 4),
                 'hipStart': [round(x, 5) for x in rows[0]['hips']], 'hipEnd': [round(x, 5) for x in rows[-1]['hips']],
                 'floorY': 0, 'releaseForward': [0, 0, 1], 'takeoffFrame': takeoff, 'landingFrame': landing,
                 'version': 9, 'source': SRC_REL + ' (V8) -> tools/build_fadeaway_v9.py',
                 'phases': {'stepLeft': [0, 0.35], 'pivot120': [0.35, 0.85], 'hold': [0.85, t(CONFIG['segment'][0])],
                            'spin240AndLoad': [t(CONFIG['segment'][0]), t(takeoff)], 'air': [t(takeoff), t(landing)],
                            'release': t(rel), 'recover': [t(landing), t(N)]},
                 'retime': {'fromV8Frames': CONFIG['segment'], 'toFrames': [CONFIG['segment'][0], CONFIG['segment'][1] + CONFIG['extraFrames']],
                            'after': '+%d frames' % CONFIG['extraFrames']}})
    patch = {'clip': clip, 'shooter': {'version': 9},
             'changes': j['asset']['extras']['changes'].split(' and a ')[0] + ' and a turnaround fadeaway (V8, retimed V9); preview ball removed, textures resized, data quantised; FunReminder tools/build_fadeaway_v9.py'}
    glb = write_glb(j, b, res, patch)
    open(OUT, 'wb').write(glb)
    # validate the file as written (quantised keys, the game's loader / mixer / skinning)
    m = run_page('tools/fadeaway_v9/measure.html', 'V9_MEASURE', {'model': '/out/shooter.glb?v=' + str(len(glb)), 'clip': CLIP}, port=5652)
    mr = m['rows']
    worst = min(min(r['soleL'], r['soleR']) for r in mr)
    v8 = run_page('tools/fadeaway_v9/measure.html', 'V9_MEASURE', {'model': '/' + SRC_REL, 'clip': CLIP}, port=5653)['rows']
    rep = {'built': os.path.relpath(OUT, ROOT), 'bytes': len(glb), 'frames': N, 'releaseFrame': rel, 'takeoffFrame': takeoff, 'landingFrame': landing,
           'slopeAtTakeoff': res['slopeEnd'], 'v8': {'hipRateMax': max(abs(r['hipRate']) for r in v8), 'headRateMax': max(abs(r['headRate']) for r in v8),
                                                     'worstSole': min(min(r['soleL'], r['soleR']) for r in v8)},
           'v9': {'hipRateMax': max(abs(r['hipRate']) for r in mr), 'headRateMax': max(abs(r['headRate']) for r in mr), 'worstSole': worst},
           'oldTime': oldT, 'rows': mr, 'v8rows': v8}
    os.makedirs(os.path.dirname(REPORT), exist_ok=True)
    json.dump(rep, open(REPORT, 'w'), separators=(',', ':'))
    print('wrote %s %d B: %s %d frames, release F%d (%.3f s), takeoff F%d, landing F%d, end %.3f s'
          % (OUT, len(glb), CLIP, N, rel, t(rel), takeoff, landing, t(N)))
    print('V8 -> V9: hip yaw rate max %.0f -> %.0f deg/s, head %.0f -> %.0f deg/s, worst shoe %.1f -> %.1f mm'
          % (rep['v8']['hipRateMax'], rep['v9']['hipRateMax'], rep['v8']['headRateMax'], rep['v9']['headRateMax'], 1000 * rep['v8']['worstSole'], 1000 * worst))
    if True:                                 # always: the build fails rather than ship a shoe in the floor
        assert worst >= -MAX_PENETRATION, 'shoe below the floor by %.1f mm' % (-1000 * worst)
        assert len(glb) <= B.BUDGET, 'over budget'
        print('check: shoes within %.0f mm of the floor at every frame; size within budget' % (1000 * MAX_PENETRATION))


if __name__ == '__main__':
    main()
