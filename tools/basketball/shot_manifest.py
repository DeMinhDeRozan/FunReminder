"""The shot manifest: tools/basketball/shots.json, the one place that says which shooter clips exist.

    python tools/basketball/shot_manifest.py            validate shots.json and say whether the generated code is in sync
    python tools/basketball/shot_manifest.py --check    the same, exit 1 if anything is wrong (tests and CI)
    python tools/basketball/shot_manifest.py --write    validate, then rewrite the generated blocks:
        web/js/basketball/immersive/shooterMotion.js  SHOT_MANIFEST (clips, styles, categories, timing)
        web/js/basketball/immersive/shooter3d.js      SHOOTER_ASSET_VERSION, SHOOTER_URL (?v=), SHOOTER_CREDIT

The builders read the same file: tools/build_shooter_glb.py (--from-blend), tools/blender/export_shooter_v5.py (inside
Blender) and tools/build_fadeaway_v9.py (default build). The web code keeps no clip list of its own: the generated
block is plain data written into the modules (no extra module, no extra request, the service worker is unchanged).
Standard library only. How to add or replace a shot: tools/basketball/SHOTS.md
"""
import json
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
MANIFEST = os.path.join(ROOT, 'tools', 'basketball', 'shots.json')
MOTION_JS = os.path.join(ROOT, 'web', 'js', 'basketball', 'immersive', 'shooterMotion.js')
SHOOTER_JS = os.path.join(ROOT, 'web', 'js', 'basketball', 'immersive', 'shooter3d.js')
BEGIN = '// <shot-manifest>'
END = '// </shot-manifest>'
TIMINGS = ('clip', 'windup')     # clip: catch-up to the clip's Release (normal shots); windup: the court waits for Release
STYLE_RE = re.compile(r'^[a-z][a-z0-9_]{1,23}$')
CLIP_RE = re.compile(r'^[A-Za-z][A-Za-z0-9_]{1,47}$')


def path(rel):
    """repo-relative path (forward slashes in the manifest) -> absolute path"""
    return os.path.join(ROOT, *rel.split('/'))


def load(file=MANIFEST):
    with open(file, encoding='utf-8') as f:
        m = json.load(f)
    errors = validate(m)
    if errors:
        raise ValueError('shots.json: ' + '; '.join(errors))
    return m


def validate(m):
    e = []
    a = m.get('asset') or {}
    if not isinstance(a.get('urlVersion'), int) or a['urlVersion'] < 1: e.append('asset.urlVersion must be a positive int')
    if not isinstance(a.get('budgetBytes'), int) or a['budgetBytes'] <= 0: e.append('asset.budgetBytes must be a positive int')
    for k in ('glb', 'creditChanges', 'buildChanges'):
        if not isinstance(a.get(k), str) or not a[k]: e.append('asset.%s missing' % k)
    for k in ('title', 'author', 'license', 'licenseUrl', 'source'):
        if not (a.get('credit') or {}).get(k): e.append('asset.credit.%s missing' % k)
    if not (m.get('rig') or {}).get('blend'): e.append('rig.blend missing')
    shots = m.get('shots')
    if not isinstance(shots, list) or not shots: return e + ['shots must be a non-empty list']
    seen, normal_cat, styles = set(), {}, {}
    for i, s in enumerate(shots):
        tag = 'shots[%d]' % i
        clip, style = s.get('clip'), s.get('style')
        if not isinstance(clip, str) or not CLIP_RE.match(clip): e.append(tag + ': bad clip name %r' % clip); continue
        if clip in seen: e.append(tag + ': clip %s listed twice' % clip)
        seen.add(clip)
        if not isinstance(style, str) or not (style == 'normal' or STYLE_RE.match(style)): e.append(tag + ': bad style %r' % style)
        cats = s.get('categories')
        if not isinstance(cats, list) or not cats or len(set(cats)) != len(cats) or not all(isinstance(c, str) and c for c in cats):
            e.append(tag + ': categories must be a non-empty list of distinct names')
            cats = []
        timing = s.get('timing', 'clip' if style == 'normal' else None)
        if timing not in TIMINGS: e.append(tag + ': timing must be one of %s' % (TIMINGS,))
        ex = s.get('expect') or {}
        if not (isinstance(ex.get('frames'), int) and isinstance(ex.get('releaseFrame'), int) and 2 <= ex['releaseFrame'] < ex['frames']):
            e.append(tag + ': expect.frames / expect.releaseFrame (Release inside the clip, counted from 1)')
        if style == 'normal':
            if s.get('label'): e.append(tag + ': a normal shot has no label (its button is the spot)')
            for c in cats:
                if c in normal_cat: e.append(tag + ': category %s already plays %s' % (c, normal_cat[c]))
                normal_cat[c] = clip
        elif isinstance(style, str):
            if style in styles: e.append(tag + ': style %s already plays %s (one clip per style)' % (style, styles[style]))
            styles[style] = clip
            if not isinstance(s.get('label'), str) or not s['label'].strip(): e.append(tag + ': a style needs a label (its button text)')
            if not (s.get('glb') or s.get('blend')): e.append(tag + ': a style needs a source: glb and/or blend')
    for i, s in enumerate(shots):
        if s.get('style') not in (None, 'normal'):
            for c in s.get('categories') or []:
                if c not in normal_cat: e.append('shots[%d]: style category %s has no normal clip to fall back to' % (i, c))
    return e


# --- views the builders use -----------------------------------------------------------------------------------------
def normal_clips(m):
    return [s['clip'] for s in m['shots'] if s['style'] == 'normal']


def category_clip(m):
    return {c: s['clip'] for s in m['shots'] if s['style'] == 'normal' for c in s['categories']}


def style_shots(m):
    """{style: shot} for every shooting style other than normal"""
    return {s['style']: s for s in m['shots'] if s['style'] != 'normal'}


def style_shot(m, style):
    return style_shots(m)[style]


def variants(m):
    """the GLB's extras.shooter.variants table: {style: {clip, categories}}"""
    return {st: {'clip': s['clip'], 'categories': list(s['categories'])} for st, s in style_shots(m).items()}


def credit(m, changes=None):
    return dict(m['asset']['credit'], changes=m['asset']['buildChanges'] if changes is None else changes)


# --- the generated blocks -----------------------------------------------------------------------------------------
def _js(v):
    return json.dumps(v, ensure_ascii=False)


def motion_block(m):
    rows = []
    for s in m['shots']:
        timing = s.get('timing', 'clip')
        rows.append('    Object.freeze({ clip: %s, style: %s, label: %s, timing: %s, categories: Object.freeze(%s) })'
                    % (_js(s['clip']), _js(s['style']), _js(s.get('label', '')), _js(timing), _js(s['categories'])))
    return '\n'.join([
        BEGIN + ' generated by tools/basketball/shot_manifest.py from tools/basketball/shots.json (do not edit by hand)',
        'export const SHOT_MANIFEST = Object.freeze([',
        ',\n'.join(rows),
        ']);',
        END])


def shooter_block(m):
    a = m['asset']; c = a['credit']
    text = '“%s” by %s, %s (%s)' % (c['title'], c['author'], c['license'], a['creditChanges'])
    rel = os.path.relpath(path(a['glb']), os.path.dirname(SHOOTER_JS)).replace(os.sep, '/')
    return '\n'.join([
        BEGIN + ' generated by tools/basketball/shot_manifest.py from tools/basketball/shots.json (do not edit by hand)',
        '// bump asset.urlVersion in shots.json whenever the served shooter.glb changes (browsers keep the old file in',
        '// their HTTP cache otherwise); an older file still loads: a missing style clip only hides that style',
        'export const SHOOTER_ASSET_VERSION = %d;' % a['urlVersion'],
        "export const SHOOTER_URL = new URL('%s?v=%d', import.meta.url).href;" % (rel, a['urlVersion']),
        'export const SHOOTER_CREDIT = Object.freeze({',
        '    title: %s, author: %s, changes: %s,' % (_js(c['title']), _js(c['author']), _js(a['creditChanges'])),
        '    text: %s,' % _js(text),
        '    source: %s,' % _js(c['source']),
        '    license: %s' % _js(c['licenseUrl']),
        '});',
        END])


TARGETS = ((MOTION_JS, motion_block), (SHOOTER_JS, shooter_block))


def _splice(src, block, file):
    i, j = src.find(BEGIN), src.find(END)
    if i < 0 or j < i or src.count(BEGIN) != 1 or src.count(END) != 1:
        raise ValueError('%s: needs exactly one %s ... %s block' % (os.path.relpath(file, ROOT), BEGIN, END))
    return src[:i] + block + src[j + len(END):]


def _read(file):
    with open(file, encoding='utf-8', newline='') as f:
        return f.read()


def out_of_sync(m):
    stale = []
    for file, make in TARGETS:
        src = _read(file)
        if _splice(src, make(m), file) != src: stale.append(os.path.relpath(file, ROOT))
    return stale


def write(m):
    changed = []
    for file, make in TARGETS:
        src = _read(file)
        new = _splice(src, make(m), file)
        if new != src:
            with open(file, 'w', encoding='utf-8', newline='') as f:
                f.write(new)
            changed.append(os.path.relpath(file, ROOT))
    return changed


def main(argv):
    try:
        m = load()
    except ValueError as exc:
        print(exc); return 1
    if '--write' in argv:
        changed = write(m)
        print('shots.json ok; rewrote: %s' % (', '.join(changed) if changed else 'nothing (already in sync)'))
        return 0
    stale = out_of_sync(m)
    print('shots.json ok (%d clips: %s; styles: %s)' % (len(m['shots']), ', '.join(normal_clips(m)),
                                                        ', '.join('%s=%s' % (k, v['clip']) for k, v in style_shots(m).items()) or 'none'))
    if stale:
        print('out of sync, run: python tools/basketball/shot_manifest.py --write  ->', ', '.join(stale))
        return 1 if '--check' in argv else 0
    print('generated blocks in sync')
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
