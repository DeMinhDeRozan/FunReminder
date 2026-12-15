"""Build the served shooter for the Immersive 3D court.

  python tools/build_shooter_glb.py [--check]                    Phase 17 (default): the V9 fadeaway asset, made from
                                                                 design/basketball/shooter_v8.glb by tools/build_fadeaway_v9.py
  python tools/build_shooter_glb.py --from-blend [--blender D:\\blender.exe] [--check]
                                                                 the Phase 14/15 Blender path below (five shots + the
                                                                 two-hand turnaround); it would REPLACE the V9 fadeaway

The V8 fadeaway has no .blend source in the repo: its GLB is the source, and rebuilding from the .blend files alone
would lose it. So the default build is the V8 -> V9 conversion (the five normal shots in shooter_v8.glb are the v5
build's, byte for byte).

Source (never modified, the editable original): design/basketball/basketball_shots_v5.blend, armature Object_4 with
the five approved Actions on NLA track "Five shots" (FreeThrow, TwoPointer, ThreePointer, Logo, FullCourt), each with
a "Release" pose marker, and the preview ball (Basketball_Preview) on track "Five shots - ball".
Model: "Man Player" by RiverofCreative, CC BY 4.0 (https://sketchfab.com/3d-models/man-player-4c7133dbb06e4136891d59231372d818,
https://creativecommons.org/licenses/by/4.0/), re-posed, with five shot animations added for FunReminder.

Output: web/assets/models/basketball/shooter.glb, loaded only by immersive/shooter3d.js (Immersive 3D only).

Which clips, categories and styles, the source files, the output path, the size budget and the credit text all come
from the shot manifest tools/basketball/shots.json (tools/basketball/shot_manifest.py); nothing here lists clips.

Steps:
  1. Blender in the background (tools/blender/export_shooter_v5.py) works on the loaded file in memory and never saves:
     samples the ball centre of each clip from frame 1 to its Release frame (glTF space, the rig's root space), drops
     the preview ball / seams / camera / light / helper empties / every other Action, and exports the body meshes,
     materials, the full 191-joint skin (fingers and forearm twist bones included) and the five clips (each from 0 s).
  2. This script then makes the GLB small without touching the motion:
       - skin weights to normalised bytes (each vertex's four weights sum to exactly 255),
       - normals to normalised bytes and UVs to normalised shorts (KHR_mesh_quantization, read by the vendored loader),
       - rotation keys to normalised shorts (core glTF), animation channels that never move and equal the rest pose
         dropped (they change nothing), identical images stored once; materials whose base colour is solid drawn
         OPAQUE, the hair cards as MASK;
     positions and translation keys stay 32-bit floats (hip travel and the landing step are kept exactly).
  3. Writes asset.extras (title, author, licence, source, changes) and extras.shooter: per clip the Action name,
     frames, fps, release frame, release time = (releaseFrame - 1) / fps, duration, and the ball-centre anchor per
     frame up to Release (metres, the rig's root space: +z forward, +y up); the preview flight after Release is not
     stored. --check also asserts every clip lasts exactly (frames - 1) / fps.
"""
import json
import math
import os
import struct
import subprocess
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, 'tools', 'basketball'))
import shot_manifest as SM   # noqa: E402  (tools/basketball/shots.json)

MANIFEST = SM.load()
_FADE = SM.style_shot(MANIFEST, 'fadeaway')
BLEND = SM.path(MANIFEST['rig']['blend'])
EXPORTER = os.path.join(ROOT, 'tools', 'blender', 'export_shooter_v5.py')
# Phase 15: the approved two-hand turnaround fadeaway (same rig, same meshes), a sixth clip in the same GLB
TURNAROUND = SM.path(_FADE['blend'])
MEASURER = os.path.join(ROOT, 'tools', 'blender', 'measure_turnaround.py')
FIXTURE = SM.path(_FADE['fixture'])
FADEAWAY = _FADE['clip']
# Phase 15: the approved preview (design/basketball/turnaround-two-hand.html) was exported with the shoulder skin that
# showed through the shirt from behind pulled in under the shirt. The .blend mesh is left as it is; the builder takes
# exactly those corrected skin vertices from the preview's own model (same mesh, same vertex order) when it is there.
APPROVED_HTML = SM.path(_FADE['approvedPreview'])
SKIN_FIX_MATERIALS = ('Std_Skin_Arm', 'Std_Skin_Body')
VARIANTS = SM.variants(MANIFEST)
OUT = SM.path(MANIFEST['asset']['glb'])
BUDGET = MANIFEST['asset']['budgetBytes']
SHOTS = SM.normal_clips(MANIFEST)
CATEGORY_CLIP = SM.category_clip(MANIFEST)
CREDIT = SM.credit(MANIFEST)

COMP = {5120: 'b', 5121: 'B', 5122: 'h', 5123: 'H', 5125: 'I', 5126: 'f'}
CSIZE = {5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4}
NCOMP = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4, 'MAT4': 16}


def read_glb(path):
    b = open(path, 'rb').read()
    assert b[:4] == b'glTF'
    jl = struct.unpack_from('<I', b, 12)[0]
    j = json.loads(b[20:20 + jl])
    off = 20 + jl
    bl = struct.unpack_from('<I', b, off)[0]
    return j, b[off + 8:off + 8 + bl]


def read_acc(j, binb, ai):
    a = j['accessors'][ai]
    v = j['bufferViews'][a['bufferView']]
    n, c = NCOMP[a['type']], a['componentType']
    stride = v.get('byteStride') or n * CSIZE[c]
    base = v.get('byteOffset', 0) + a.get('byteOffset', 0)
    fmt = '<' + COMP[c] * n
    out = [struct.unpack_from(fmt, binb, base + i * stride) for i in range(a['count'])]
    if a.get('normalized'):
        k = {5120: 127.0, 5121: 255.0, 5122: 32767.0, 5123: 65535.0}[c]
        out = [tuple(max(-1.0, x / k) for x in t) for t in out]
    return out


class Out:
    """the new binary chunk: every view 4-byte aligned"""
    def __init__(self):
        self.data = bytearray(); self.views = []

    def view(self, raw, stride=None, target=None):
        while len(self.data) % 4: self.data.append(0)
        v = {'buffer': 0, 'byteOffset': len(self.data), 'byteLength': len(raw)}
        if stride: v['byteStride'] = stride
        if target: v['target'] = target
        self.data += raw; self.views.append(v)
        return len(self.views) - 1


def minmax(rows):
    n = len(rows[0])
    return [min(r[i] for r in rows) for i in range(n)], [max(r[i] for r in rows) for i in range(n)]


def approved_skin_fix():
    """{material: {vertex index: (position, normal)}} for the skin vertices the approved preview moved, or {}"""
    if not os.path.exists(APPROVED_HTML): return {}
    import base64, re, tempfile as tf
    s = open(APPROVED_HTML, encoding='utf8').read()
    m = re.search(r"atob\('([A-Za-z0-9+/=]+)'\)", s)
    if not m: return {}
    f = os.path.join(tf.mkdtemp(prefix='approved_'), 'preview.glb'); open(f, 'wb').write(base64.b64decode(m.group(1)))
    hj, hb = read_glb(f)
    out = {}
    for mesh in hj['meshes']:
        p = mesh['primitives'][0]; name = hj['materials'][p['material']]['name']
        if name in SKIN_FIX_MATERIALS:
            out[name] = (read_acc(hj, hb, p['attributes']['POSITION']), read_acc(hj, hb, p['attributes']['NORMAL']))
    return out


def quantise(raw_path, info, ta=None):
    j, binb = read_glb(raw_path)
    fix = approved_skin_fix()
    out = Out()
    accs = []

    def add_acc(rows, ctype, typ, normalized=False, stride=None, target=None, bounds=False, pad_to=None):
        n = NCOMP[typ]; fmt = COMP[ctype]
        raw = bytearray()
        for r in rows:
            raw += struct.pack('<' + fmt * n, *r)
            if pad_to: raw += b'\0' * (pad_to - n * CSIZE[ctype])
        a = {'bufferView': out.view(bytes(raw), stride=stride, target=target), 'componentType': ctype, 'count': len(rows), 'type': typ}
        if normalized: a['normalized'] = True
        if bounds:
            mn, mx = minmax(rows); a['min'] = list(mn); a['max'] = list(mx)
        accs.append(a)
        return len(accs) - 1

    def copy_acc(ai, target=None):
        a = j['accessors'][ai]
        assert a['componentType'] == 5126 or not a.get('normalized'), 'unexpected normalised accessor'
        return add_acc(read_acc(j, binb, ai), a['componentType'], a['type'], target=target, bounds='min' in a)

    stats = {'weightsMaxErr': 0.0, 'skinFix': {}}
    for m in j['meshes']:
        for p in m['primitives']:
            at = p['attributes']; na = {}
            mat = j['materials'][p['material']]['name'] if 'material' in p else None
            nr = read_acc(j, binb, at['NORMAL'])
            if mat in fix:
                pos = read_acc(j, binb, at['POSITION']); fp, fn = fix[mat]
                moved = [i for i in range(len(pos)) if max(abs(a - b) for a, b in zip(pos[i], fp[i])) > 1e-6] if len(fp) == len(pos) else None
                # only the same mesh with a few vertices pulled in (never a different model)
                if moved is not None and len(moved) < 0.3 * len(pos) and all(math.dist(pos[i], fp[i]) < 0.1 for i in moved):
                    for i in moved: pos[i] = fp[i]; nr[i] = fn[i]
                    stats['skinFix'][mat] = {'vertices': len(moved), 'maxMove': round(max(math.dist(pos[i], fp[i]) for i in moved) if moved else 0, 4)}
                    stats['skinFix'][mat]['maxMove'] = round(max((math.dist(read_acc(j, binb, at['POSITION'])[i], fp[i]) for i in moved), default=0), 4)
                else: stats['skinFix'][mat] = 'skipped: not the same mesh'
                na['POSITION'] = add_acc(pos, 5126, 'VEC3', target=34962, bounds=True)
            else:
                na['POSITION'] = copy_acc(at['POSITION'], 34962)
            na['NORMAL'] = add_acc([tuple(max(-127, min(127, round(c * 127))) for c in r) for r in nr], 5120, 'VEC3', True, 4, 34962, pad_to=4)
            uv = read_acc(j, binb, at['TEXCOORD_0'])
            if all(0 <= c <= 1 for r in uv for c in r):
                na['TEXCOORD_0'] = add_acc([tuple(round(c * 65535) for c in r) for r in uv], 5123, 'VEC2', True, None, 34962)
            else:
                na['TEXCOORD_0'] = add_acc(uv, 5126, 'VEC2', target=34962)
            jt = read_acc(j, binb, at['JOINTS_0'])
            na['JOINTS_0'] = add_acc(jt, 5121 if max(max(r) for r in jt) < 256 else 5123, 'VEC4', target=34962)
            w = read_acc(j, binb, at['WEIGHTS_0']); qw = []
            for r in w:
                s = sum(r) or 1.0
                q = [int(math.floor(c / s * 255)) for c in r]
                rest = [c / s * 255 - qi for c, qi in zip(r, q)]
                for i in sorted(range(4), key=lambda i: -rest[i])[:255 - sum(q)]: q[i] += 1
                stats['weightsMaxErr'] = max(stats['weightsMaxErr'], max(abs(qi / 255 - c / s) for qi, c in zip(q, r)))
                qw.append(tuple(q))
            na['WEIGHTS_0'] = add_acc(qw, 5121, 'VEC4', True, None, 34962)
            p['attributes'] = na
            idx = read_acc(j, binb, p['indices'])
            p['indices'] = add_acc(idx, 5123 if max(r[0] for r in idx) < 65536 else 5125, 'SCALAR', target=34963)
    for sk in j['skins']:
        sk['inverseBindMatrices'] = copy_acc(sk['inverseBindMatrices'])
    # animations: drop channels that never move and sit at the rest pose; rotations to normalised shorts
    nodes = j['nodes']
    rest = {'translation': lambda n: n.get('translation', [0, 0, 0]), 'rotation': lambda n: n.get('rotation', [0, 0, 0, 1]),
            'scale': lambda n: n.get('scale', [1, 1, 1])}
    tol = {'translation': 1e-4, 'rotation': 1e-5, 'scale': 1e-5}
    inputs = {}
    stats['channels'] = {'kept': 0, 'dropped': 0}
    for an in j['animations']:
        chans, samps = [], []
        for ch in an['channels']:
            s = an['samplers'][ch['sampler']]; path = ch['target']['path']
            vals = read_acc(j, binb, s['output'])
            r0 = rest[path](nodes[ch['target']['node']])
            if path == 'rotation':      # q and -q are the same turn
                still = all(min(max(abs(a - b) for a, b in zip(v, r0)), max(abs(a + b) for a, b in zip(v, r0))) < tol[path] for v in vals)
            else:
                still = all(max(abs(a - b) for a, b in zip(v, r0)) < tol[path] for v in vals)
            if still: stats['channels']['dropped'] += 1; continue
            stats['channels']['kept'] += 1
            key = s['input']
            if key not in inputs: inputs[key] = copy_acc(key)
            if path == 'rotation':
                o = add_acc([tuple(max(-32767, min(32767, round(c * 32767))) for c in v) for v in vals], 5122, 'VEC4', True)
            else:
                o = add_acc(vals, 5126, 'VEC3')
            samps.append({'input': inputs[key], 'output': o, 'interpolation': s.get('interpolation', 'LINEAR')})
            chans.append({'sampler': len(samps) - 1, 'target': ch['target']})
        an['channels'], an['samplers'] = chans, samps
    # images: identical bytes stored once
    seen, remap = {}, {}
    imgs = []
    for i, im in enumerate(j.get('images', [])):
        v = j['bufferViews'][im['bufferView']]
        data = binb[v.get('byteOffset', 0):v.get('byteOffset', 0) + v['byteLength']]
        if data in seen: remap[i] = seen[data]; continue
        seen[data] = len(imgs); remap[i] = len(imgs)
        imgs.append({'name': im.get('name', 'image%d' % i), 'mimeType': im['mimeType'], 'bufferView': out.view(bytes(data))})
    for t in j.get('textures', []):
        if 'source' in t: t['source'] = remap[t['source']]
        for e in t.get('extensions', {}).values():
            if 'source' in e: e['source'] = remap[e['source']]
    stats['images'] = {'before': len(j.get('images', [])), 'after': len(imgs)}
    j['images'] = imgs
    j['accessors'] = accs
    j['bufferViews'] = out.views
    j['buffers'] = [{'byteLength': len(out.data)}]
    j['extensionsUsed'] = sorted(set(j.get('extensionsUsed', [])) | {'KHR_mesh_quantization'})
    j['extensionsRequired'] = sorted(set(j.get('extensionsRequired', [])) | {'KHR_mesh_quantization'})
    # blending: cloth, boots and corneas carry an alpha channel that is all but solid -> OPAQUE (no sorting holes);
    # the hair cards cut out (MASK), the eyelashes keep their soft blend
    stats['alpha'] = {}
    for mt in j.get('materials', []):
        share = info.get('materialAlpha', {}).get(mt.get('name'), 0)
        if mt.get('alphaMode') == 'BLEND' and share < 0.01: mt.pop('alphaMode', None); stats['alpha'][mt['name']] = 'OPAQUE'
        elif mt.get('alphaMode') == 'BLEND' and 'hair' in mt.get('name', '').lower(): mt['alphaMode'] = 'MASK'; mt['alphaCutoff'] = 0.4; stats['alpha'][mt['name']] = 'MASK'
    # credit + clip metadata
    j['asset']['extras'] = dict(CREDIT)
    clips = {}
    for name in SHOTS:
        c = info['clips'][name]
        clips[name] = {'action': name, 'frames': c['frames'], 'fps': info['fps'], 'releaseFrame': c['releaseFrame'],
                       'releaseTime': c['releaseTime'], 'duration': c['duration'],
                       'ballAnchor': [[round(x, 4) for x in p] for p in c['ballAnchor']],
                       'handR': [[round(x, 4) for x in p] for p in c['rightHand']],   # right hand bone head, same frames (tests)
                       'maxSoleHeight': max(c['soleHeight']), 'hipStart': c['hip'][0], 'hipEnd': c['hip'][-1],
                       'floorY': 0, 'releaseForward': [0, 0, 1]}
    if ta:
        rel = ta['releaseFrame']
        clips[FADEAWAY] = {'action': FADEAWAY, 'frames': ta['frames'], 'fps': ta['fps'], 'releaseFrame': rel,
                           'releaseTime': ta['releaseTime'], 'duration': ta['duration'],
                           'ballAnchor': [[round(x, 4) for x in r['ball']] for r in ta['rows'][:rel]],
                           'handR': [[round(x, 4) for x in r['handR']] for r in ta['rows'][:rel]],
                           'maxSoleHeight': round(max(min(r['soleL'], r['soleR']) for r in ta['rows']) - ta['floorY'], 4),
                           'hipStart': ta['rows'][0]['hips'], 'hipEnd': ta['rows'][-1]['hips'],
                           # the clip's soles stand at floorY (not 0) and it throws along releaseForward (not +z):
                           # the game stands it on the court and turns it to the rim, the motion itself is untouched
                           'floorY': ta['floorY'], 'releaseForward': ta['releaseForward'], 'variant': 'fadeaway',
                           'categories': VARIANTS['fadeaway']['categories'], 'source': _FADE['blend']}
    j['scenes'][0]['extras'] = {'shooter': {'version': 5, 'source': MANIFEST['rig']['blend'],
                                            'categoryClip': CATEGORY_CLIP, 'ballRadius': info['ballRadius'],
                                            'variants': VARIANTS if ta else {},
                                            'skinFix': stats['skinFix'],
                                            'forward': [0, 0, 1], 'up': [0, 1, 0], 'units': 'm', 'clips': clips, 'credit': CREDIT}}
    js = json.dumps(j, separators=(',', ':')).encode()
    js += b' ' * (-len(js) % 4)
    data = bytes(out.data) + b'\0' * (-len(out.data) % 4)
    glb = struct.pack('<III', 0x46546C67, 2, 12 + 8 + len(js) + 8 + len(data)) + struct.pack('<II', len(js), 0x4E4F534A) + js \
        + struct.pack('<II', len(data), 0x004E4942) + data
    return glb, j, stats


def find_blender():
    for i, a in enumerate(sys.argv):
        if a == '--blender' and i + 1 < len(sys.argv): return sys.argv[i + 1]
    for p in (os.environ.get('BLENDER'), r'D:\blender.exe', r'C:\Program Files\Blender Foundation\Blender\blender.exe'):
        if p and os.path.exists(p): return p
    raise SystemExit('Blender not found: pass --blender <path> or set BLENDER')


def main():
    if '--from-blend' not in sys.argv:
        import build_fadeaway_v9
        return build_fadeaway_v9.main()
    blender = find_blender()
    tmp = tempfile.mkdtemp(prefix='shooter_v5_')
    raw, meta = os.path.join(tmp, 'raw.glb'), os.path.join(tmp, 'raw.json')
    tmeta = os.path.join(tmp, 'turnaround.json')
    r = subprocess.run([blender, '-b', TURNAROUND, '--python-exit-code', '1', '-P', MEASURER, '--', tmeta],
                       capture_output=True, text=True, encoding='utf-8', errors='replace')
    if r.returncode != 0 or not os.path.exists(tmeta):
        print(r.stdout[-3000:], r.stderr[-3000:]); raise SystemExit('Blender turnaround measurement failed')
    ta = json.load(open(tmeta))
    r = subprocess.run([blender, '-b', BLEND, '--python-exit-code', '1', '-P', EXPORTER, '--', raw, meta, TURNAROUND + '::' + FADEAWAY],
                       capture_output=True, text=True, encoding='utf-8', errors='replace')
    if r.returncode != 0 or not os.path.exists(raw):
        print(r.stdout[-3000:], r.stderr[-3000:]); raise SystemExit('Blender export failed')
    info = json.load(open(meta))
    assert info['exportedActions'] == sorted(SHOTS + [FADEAWAY]), info['exportedActions']
    # the sixth clip is only attached to the same rig: every bone, its parent and rest matrix identical
    same = ta['restBones'].keys() == info['restBones'].keys() and all(
        max(abs(a - b) for a, b in zip(ta['restBones'][n], info['restBones'][n])) < 1e-4 for n in ta['restBones'])
    assert same, 'turnaround rig differs from the v5 rig'
    glb, j, stats = quantise(raw, info, ta)
    os.makedirs(os.path.dirname(FIXTURE), exist_ok=True)
    json.dump({'source': _FADE['blend'], 'action': FADEAWAY, 'fps': ta['fps'],
               'floorY': ta['floorY'], 'releaseForward': ta['releaseForward'], 'releaseFrame': ta['releaseFrame'],
               'note': 'Blender evaluated scene, glTF space (Y up, m, rig root space), frames 1-54; written by tools/build_shooter_glb.py',
               'rows': ta['rows']}, open(FIXTURE, 'w'), separators=(',', ':'))
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    open(OUT, 'wb').write(glb)
    acc = j['accessors']
    tri = sum(acc[p['indices']]['count'] // 3 for m in j['meshes'] for p in m['primitives'])
    print('blender %s; raw export %d B' % (info['blender'], os.path.getsize(raw)))
    print('wrote %s %d B (budget %d B: %s)' % (OUT, len(glb), BUDGET, 'ok' if len(glb) <= BUDGET else 'OVER'))
    print('meshes %d, triangles %d, joints %s, animations %s' % (len(j['meshes']), tri, [len(s['joints']) for s in j['skins']],
          [(a['name'], len(a['channels'])) for a in j['animations']]))
    print('shoulder skin under the shirt (from the approved preview):', stats['skinFix'])
    print('channels kept %d / dropped %d (still and at rest); images %d -> %d; weight rounding max %.4f; alpha %s'
          % (stats['channels']['kept'], stats['channels']['dropped'], stats['images']['before'], stats['images']['after'], stats['weightsMaxErr'], stats['alpha']))
    print('  %-12s %3d frames  release frame %2d = %.3f s  duration %.3f s  floor %.3f m  forward %s  (variant fadeaway: two, three)'
          % (FADEAWAY, ta['frames'], ta['releaseFrame'], ta['releaseTime'], ta['duration'], ta['floorY'], ta['releaseForward']))
    for name in SHOTS:
        c = info['clips'][name]
        print('  %-12s %3d frames  release frame %2d = %.3f s  duration %.3f s  ball at release %s  max sole %.3f m  hip travel %+.3f m'
              % (name, c['frames'], c['releaseFrame'], c['releaseTime'], c['duration'], c['ballAnchor'][-1], max(c['soleHeight']),
                 c['hip'][-1][2] - c['hip'][0][2]))
    if '--check' in sys.argv:
        for a in j['animations']:
            mx = max(acc[s['input']]['max'][0] for s in a['samplers'])
            c = info['clips'][a['name']] if a['name'] in info['clips'] else ta
            assert abs(mx - c['duration']) < 1e-3, (a['name'], mx, c['duration'])
        assert len(j['scenes'][0]['extras']['shooter']['clips'][FADEAWAY]['ballAnchor']) == ta['releaseFrame']
        print('check: every clip lasts exactly (frames - 1) / fps')
    if len(glb) > BUDGET: raise SystemExit('over the %d B budget' % BUDGET)


if __name__ == '__main__':
    main()
