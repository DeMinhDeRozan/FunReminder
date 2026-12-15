"""Build the served copy of the basketball court model for the Immersive 3D court (Phase 12).

  python tools/build_court_glb.py [source.glb]

Source (never modified): ../basket_ball_court__game_ready_asset.glb (Sketchfab "Basket Ball Court - Game Ready Asset",
4M CgiWorks, Sketchfab Standard license; 52,239,440 B, 127 nodes, 82 meshes). Output:
web/assets/models/basketball/court.glb, loaded only when the player picks Immersive 3D.

What it does (plain Python + the installed Chrome through Playwright for image work, like tools/analyze_audio.py;
no npm package):
  1. Geometry: rewrites every accessor tightly packed, de-duplicates identical vertex/index data (the 26 fence
     panels and 8 benches are the same mesh placed by their nodes), drops TEXCOORD_1 where no material samples it.
     Positions, normals and UVs are copied bit for bit (no quantisation, no simplification).
  2. Splits the single "Hoop Support" mesh (both ends) into a left half and a right half by triangle centre, so the
     game can hide the support at the target end and keep the opposite one as scenery.
  3. Textures: each image is decoded by Chrome, scaled to at most 1024 px on its longer side and re-encoded as JPEG
     (q 0.86; the court base colour keeps its 1024 x 512 size). The painted lines of the court base colour are erased
     (white low-saturation pixels filled with nearby court grain): the game draws its own lines from core/courtSpec.js,
     because the model's markings are not to scale (its three-point arc is an ellipse, see BASKETBALL_V2_PROGRESS §28).
  4. Writes the GLB and prints the before/after sizes. `--check` only prints the source measurements.
"""
import base64
import hashlib
import json
import os
import struct
import sys

from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(os.path.dirname(ROOT), 'basket_ball_court__game_ready_asset.glb')
OUT = os.path.join(ROOT, 'web', 'assets', 'models', 'basketball', 'court.glb')
MAX_SIDE = 1024
JPEG_Q = 0.86
COMP = {5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4}
NCOMP = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4, 'MAT4': 16}

JS_IMAGE = """
async ({ b64, mime, maxSide, q, erase }) => {
  const blob = await (await fetch('data:' + mime + ';base64,' + b64)).blob();
  const bmp = await createImageBitmap(blob);
  const k = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
  const W = Math.max(1, Math.round(bmp.width * k)), H = Math.max(1, Math.round(bmp.height * k));
  const c = new OffscreenCanvas(W, H), g = c.getContext('2d');
  g.drawImage(bmp, 0, 0, W, H);
  let erased = 0;
  if (erase) {
    const im = g.getImageData(0, 0, W, H), d = im.data, n = W * H, mask = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      const r = d[i * 4], gg = d[i * 4 + 1], b = d[i * 4 + 2], mx = Math.max(r, gg, b), mn = Math.min(r, gg, b);
      if ((r + gg + b) / 3 > erase.lum && mx - mn < erase.sat) mask[i] = 1;
    }
    for (let pass = 0; pass < erase.grow; pass++) {                 // anti-aliased line edges
      const m2 = mask.slice();
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const i = y * W + x; if (mask[i]) continue;
        if ((x > 0 && mask[i - 1]) || (x < W - 1 && mask[i + 1]) || (y > 0 && mask[i - W]) || (y < H - 1 && mask[i + W])) m2[i] = 2;
      }
      mask.set(m2);
    }
    const offs = [];
    for (let r = 4; r <= 40; r += 3) for (const [a, b] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]]) offs.push([a * r, b * r]);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const i = y * W + x; if (!mask[i]) continue;
      for (const [dx, dy] of offs) {                                // copy court grain from a clean pixel nearby
        const X = x + dx, Y = y + dy;
        if (X < 0 || Y < 0 || X >= W || Y >= H) continue;
        const j = Y * W + X; if (mask[j]) continue;
        d[i * 4] = d[j * 4]; d[i * 4 + 1] = d[j * 4 + 1]; d[i * 4 + 2] = d[j * 4 + 2]; erased++; break;
      }
    }
    g.putImageData(im, 0, 0);
  }
  const out = await c.convertToBlob({ type: 'image/jpeg', quality: q });
  const buf = new Uint8Array(await out.arrayBuffer());
  let s = ''; for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
  return { b64: btoa(s), w: W, h: H, srcW: bmp.width, srcH: bmp.height, erased };
}
"""


def read_glb(path):
    data = open(path, 'rb').read()
    magic, ver, total = struct.unpack_from('<III', data, 0)
    assert magic == 0x46546C67 and ver == 2, 'not a GLB 2.0'
    jl, jt = struct.unpack_from('<II', data, 12)
    j = json.loads(data[20:20 + jl])
    bl, bt = struct.unpack_from('<II', data, 20 + jl)
    return data, j, data[28 + jl:28 + jl + bl]


def accessor_bytes(j, b, ai):
    a = j['accessors'][ai]
    bv = j['bufferViews'][a['bufferView']]
    size = COMP[a['componentType']] * NCOMP[a['type']]
    stride = bv.get('byteStride') or size
    start = bv.get('byteOffset', 0) + a.get('byteOffset', 0)
    if stride == size:
        return b[start:start + size * a['count']]
    return b''.join(b[start + i * stride:start + i * stride + size] for i in range(a['count']))


def main():
    src = next((a for a in sys.argv[1:] if not a.startswith('--')), SRC)
    raw, j, b = read_glb(src)
    print('source', src, len(raw), 'B; nodes', len(j['nodes']), 'meshes', len(j['meshes']), 'images', len(j['images']))
    img_bytes = sum(j['bufferViews'][im['bufferView']]['byteLength'] for im in j['images'])
    print('source images %d B, other (geometry) %d B' % (img_bytes, len(b) - img_bytes))
    if '--check' in sys.argv:
        return

    out_bin = bytearray()
    views, accessors = [], []
    seen = {}

    def add_view(data, target=None, align=4):
        while len(out_bin) % align:
            out_bin.append(0)
        v = {'buffer': 0, 'byteOffset': len(out_bin), 'byteLength': len(data)}
        if target:
            v['target'] = target
        out_bin.extend(data)
        views.append(v)
        return len(views) - 1

    def add_accessor(ai, data=None, count=None, ctype=None):
        a = dict(j['accessors'][ai])
        if ctype:
            a['componentType'] = ctype
        data = accessor_bytes(j, b, ai) if data is None else data
        key = hashlib.sha1(data + json.dumps([a['componentType'], a['type'], a.get('normalized', False)]).encode()).hexdigest()
        if key in seen:
            return seen[key]
        target = 34963 if a['type'] == 'SCALAR' and a['componentType'] in (5121, 5123, 5125) else 34962
        a['bufferView'] = add_view(data, target)
        a.pop('byteOffset', None)
        if count is not None:
            a['count'] = count
            a.pop('min', None); a.pop('max', None)
        accessors.append(a)
        seen[key] = len(accessors) - 1
        return seen[key]

    uses_uv1 = set()
    for mi, m in enumerate(j['materials']):
        if '"texCoord": 1' in json.dumps(m) or '"texCoord":1' in json.dumps(m):
            uses_uv1.add(mi)

    def prim_out(p, indices_data=None, icount=None, ictype=None):
        q = {'attributes': {}, 'material': p.get('material'), 'mode': p.get('mode', 4)}
        for k, ai in p['attributes'].items():
            if k == 'TEXCOORD_1' and p.get('material') not in uses_uv1:
                continue
            q['attributes'][k] = add_accessor(ai)
        if 'indices' in p:
            q['indices'] = add_accessor(p['indices'], indices_data, icount, ictype)
        if q['material'] is None:
            del q['material']
        return q

    meshes, mesh_key = [], {}
    new_mesh_of = {}

    def add_mesh(name, prims):
        key = json.dumps(prims, sort_keys=True)
        if key in mesh_key:
            return mesh_key[key]
        meshes.append({'name': name, 'primitives': prims})
        mesh_key[key] = len(meshes) - 1
        return mesh_key[key]

    nodes = [dict(n) for n in j['nodes']]
    for ni, n in enumerate(j['nodes']):
        if 'mesh' not in n:
            continue
        m = j['meshes'][n['mesh']]
        parent = next((p for p in j['nodes'] if ni in p.get('children', [])), {})
        if parent.get('name', '').startswith('Hoop Support'):
            # split by triangle centre z (model axis): left half (z < 0) and right half (z > 0)
            p = m['primitives'][0]
            pos = accessor_bytes(j, b, p['attributes']['POSITION'])
            ia = j['accessors'][p['indices']]
            idx = accessor_bytes(j, b, p['indices'])
            fmt = {5121: 'B', 5123: 'H', 5125: 'I'}[ia['componentType']]
            ind = struct.unpack('<%d%s' % (ia['count'], fmt), idx)
            zs = [struct.unpack_from('<f', pos, i * 12 + 8)[0] for i in range(len(pos) // 12)]
            halves = {'Left': [], 'Right': []}
            for t in range(0, len(ind), 3):
                tri = ind[t:t + 3]
                halves['Left' if sum(zs[v] for v in tri) / 3 < 0 else 'Right'].extend(tri)
            kids = []
            for side, tri in halves.items():
                data = struct.pack('<%dI' % len(tri), *tri)
                q = prim_out(p, data, len(tri), 5125)
                mesh = add_mesh('Hoop Support ' + side, [q])
                nodes.append({'name': 'Hoop Support_' + side, 'mesh': mesh})
                kids.append(len(nodes) - 1)
            nodes[ni] = {k: v for k, v in n.items() if k != 'mesh'}
            nodes[ni]['children'] = kids
            continue
        new_mesh_of[ni] = add_mesh(m.get('name', ''), [prim_out(p) for p in m['primitives']])
        nodes[ni] = dict(n)
        nodes[ni]['mesh'] = new_mesh_of[ni]

    # images
    textures = j['textures']
    floor_tex = j['materials'][0]['pbrMetallicRoughness']['baseColorTexture']['index']
    floor_img = textures[floor_tex]['source']
    images = []
    with sync_playwright() as pw:
        br = pw.chromium.launch(channel='chrome', headless=True)
        page = br.new_page()
        page.set_content('<html><body>court</body></html>')
        for ii, im in enumerate(j['images']):
            bv = j['bufferViews'][im['bufferView']]
            data = b[bv.get('byteOffset', 0):bv.get('byteOffset', 0) + bv['byteLength']]
            erase = {'lum': 178, 'sat': 60, 'grow': 4} if ii == floor_img else None
            r = page.evaluate(JS_IMAGE, {'b64': base64.b64encode(data).decode('ascii'), 'mime': im['mimeType'],
                                         'maxSide': MAX_SIDE, 'q': JPEG_Q, 'erase': erase})
            jpg = base64.b64decode(r['b64'])
            print('image %2d %s %dx%d %8d B -> %dx%d jpeg %7d B%s' % (ii, im['mimeType'], r['srcW'], r['srcH'], len(data),
                                                                 r['w'], r['h'], len(jpg), ' (lines erased: %d px)' % r['erased'] if erase else ''))
            images.append({'mimeType': 'image/jpeg', 'bufferView': add_view(jpg, None)})
        br.close()

    out = dict(j)
    out['nodes'] = nodes
    out['meshes'] = meshes
    out['accessors'] = accessors
    out['bufferViews'] = views
    out['images'] = images
    out['buffers'] = [{'byteLength': len(out_bin)}]
    out['asset'] = dict(j['asset'])
    out['asset']['extras'] = dict(j['asset'].get('extras', {}))
    out['asset']['extras']['funreminder'] = ('served copy built by tools/build_court_glb.py: deduplicated geometry, '
                                             'split hoop support, 1024 px JPEG textures, court lines erased')
    text = json.dumps(out, separators=(',', ':')).encode('utf8')
    text += b' ' * ((4 - len(text) % 4) % 4)
    while len(out_bin) % 4:
        out_bin.append(0)
    total = 12 + 8 + len(text) + 8 + len(out_bin)
    glb = struct.pack('<III', 0x46546C67, 2, total) + struct.pack('<II', len(text), 0x4E4F534A) + text + \
        struct.pack('<II', len(out_bin), 0x004E4942) + bytes(out_bin)
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, 'wb') as fh:
        fh.write(glb)
    geo = len(out_bin) - sum(views[im['bufferView']]['byteLength'] for im in images)
    print('wrote %s: %d B (geometry %d B, images %d B), meshes %d -> %d, accessors %d -> %d' % (
        os.path.relpath(OUT, ROOT), len(glb), geo, len(out_bin) - geo, len(j['meshes']), len(meshes), len(j['accessors']), len(accessors)))


if __name__ == '__main__':
    main()
