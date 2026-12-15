"""FunReminder Basketball audio: measure the real files and write the audio manifest.

Run from the repo root (needs Python Playwright and an installed Chrome, as the other browser suites):

    python tools/analyze_audio.py            # measure, then write the manifest + the JS fallback table
    python tools/analyze_audio.py --check    # measure and compare with the files on disk (exit 1 on a difference)

What it does
  1. Lists web/assets/audio/sfx/*.mp3 and web/assets/audio/commentary/*.wav (the copies served by the app).
  2. Decodes each file with Chrome's own decodeAudioData (the same decoder the app uses) and computes an energy
     envelope: RMS over a 10 ms window every 2.5 ms, mono mix.
  3. Onsets: a frame is a transient when its energy rises at least ONSET_RISE_DB above the quietest frame of the
     previous 40 ms and it reaches ONSET_MIN_FRAC of the file's peak energy. The onset time is the first frame of
     that rise that reaches half of the local peak (so leading silence is skipped: the first anchor is the first
     real transient, not 0). Peaks closer than ONSET_MIN_GAP_S merge (the stronger one wins).
  4. For the three combined clips the strongest N onsets (N = number of contacts in the clip) are kept and put in
     time order: hit_board_and_net_then_bounce -> board/net/floor, hit_board_and_rim -> board/rim,
     hit_rim_and_net -> rim/net. A clip where fewer onsets are found gets anchors: null (the runtime then never
     commits that clip and plays single sounds; rate stays 1).
  5. The commentary table (triggers, categories, links) comes from the manifest already on disk when it has one
     (tools/resource_importer writes it); the built-in COMMENTARY_LINES below is only the first-time default.
  6. Writes web/assets/audio/audio-manifest.json and web/js/basketball/audio/manifestFallback.js (the same data as
     an ES module, used when fetch() of the JSON is blocked, e.g. file://). tools/basketball/audioManifest.test.mjs
     checks that both are identical and that every file exists.
The measured anchors are the algorithm's numbers; nobody listened to confirm them.
"""
import base64
import json
import os
import sys

from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
AUDIO = os.path.join(ROOT, 'web', 'assets', 'audio')
MANIFEST = os.path.join(AUDIO, 'audio-manifest.json')
FALLBACK = os.path.join(ROOT, 'web', 'js', 'basketball', 'audio', 'manifestFallback.js')

HOP_S = 0.0025
WIN_S = 0.010
ONSET_RISE_DB = 9.0
ONSET_LOOKBACK_S = 0.040
ONSET_MIN_FRAC = 0.04
ONSET_MIN_GAP_S = 0.060
# second pass, only for a combined clip whose contacts were not all found by the main pass (a net swish that grows
# out of a ringing rim has no sharp attack): a smaller rise over a shorter look-back, louder than a quarter of peak
SECONDARY_RISE_DB = 5.0
SECONDARY_LOOKBACK_S = 0.024
SECONDARY_MIN_FRAC = 0.25
SECONDARY_AFTER_S = 0.080
# single effects: play from just before the first transient, and stop before a second strong transient
# (bounce.mp3 holds several bounces; one real bounce must sound once)
PRE_ROLL_S = 0.008
SECOND_HIT_LEVEL = 0.5
SECOND_HIT_DB = 30.0

COMBINED = {
    'hit_board_and_net_then_bounce': ['board', 'net', 'floor'],
    'hit_board_and_rim': ['board', 'rim'],
    'hit_rim_and_net': ['rim', 'net'],
}
SFX = ['ball_swish', 'bounce', 'hit_board_and_net_then_bounce', 'hit_board_and_rim', 'hit_rim_and_net',
       'hitting_rim', 'ball_hit_backboard', 'dunk_sound']    # dunk_sound: DeMinh's slam at the rim contact (20B-2)
COMMENTARY_SINGLE = ['2_point', '3_point', 'three_throw', 'logo', 'fullcourt', 'air_ball']
FAILED_POOL = ['failed_shot', 'failed_shot_CJ', 'failed_shot_big_smoke', 'failed_shot__big_smoke_2',
               'failed_shot_joke_1', 'failed_shot_joke_2']

# Commentary table (explicit; the runtime never parses names). id = the file name on disk without '.wav', kept
# byte for byte (case, spaces, the number of '_', spelling such as 'fulcourt'). trigger: release (the ball leaves the
# hand), score (core shot:result made), air_ball / miss (core shot:result miss). categories: the release categories the
# line may describe (core positions: free_throw, two, three, logo, full_court; logo and full_court are their own
# categories even though they score 3). delay: 'now' = at the moment itself, 'late' = 150-250 ms after it.
# group / version: audit only (several takes of one situation share a group; a trailing number after a complete
# description is a take number, a number inside '3_or_2' is a shot type). Every member of a group has the same
# trigger and categories.
ALL = ['free_throw', 'two', 'three', 'logo', 'full_court']
COMMENTARY_LINES = [
    # RELEASE
    ('any_point',                              'release', ALL,                               'now',  'any_point', None),
    ('when_throw_any',                         'release', ALL,                               'now',  'when_throw_any', None),
    ('when_throw_three_1',                     'release', ['three'],                         'now',  'when_throw_three', 1),
    ('when throw_three_2',                     'release', ['three'],                         'now',  'when_throw_three', 2),
    ('when_throw_three_or_logo',               'release', ['three', 'logo'],                 'now',  'when_throw_three_or_logo', None),
    ('when_throw_logo',                        'release', ['logo'],                          'now',  'when_throw_logo', None),
    ('when_full_court',                        'release', ['full_court'],                    'now',  'when_full_court', None),
    # SCORE (core made only)
    ('go_after_a_3_or_2',                      'score',   ['three', 'two'],                  'now',  'go_after_a_3_or_2', None),
    ('go_after_a_3_or_logo_or_full_court',     'score',   ['three', 'logo', 'full_court'],   'now',  'go_after_a_3_or_logo_or_full_court', None),
    ('go_after_any_point_if_score',            'score',   ALL,                               'now',  'go_after_any_point_if_score', None),
    ('go_after_logo_or_fulcourt',              'score',   ['logo', 'full_court'],            'now',  'go_after_logo_or_fulcourt', None),
    ('three_throw',                            'score',   ['free_throw'],                    'late', 'three_throw', None),
    ('2_point',                                'score',   ['two'],                           'late', '2_point', None),
    ('3_point',                                'score',   ['three'],                         'late', '3_point', None),
    ('logo',                                   'score',   ['logo'],                          'late', 'logo', None),
    ('fullcourt',                              'score',   ['full_court'],                    'late', 'fullcourt', None),
    # MISS
    ('air_ball',                               'air_ball', ALL,                              'late', 'air_ball', None),
    ('failed_shot',                            'miss',    ALL,                               'late', 'failed_shot', None),
    ('failed_shot_CJ',                         'miss',    ALL,                               'late', 'failed_shot_CJ', None),
    ('failed_shot_big_smoke',                  'miss',    ALL,                               'late', 'failed_shot_big_smoke', 1),
    ('failed_shot__big_smoke_2',               'miss',    ALL,                               'late', 'failed_shot_big_smoke', 2),
    ('failed_shot_joke_1',                     'miss',    ALL,                               'late', 'failed_shot_joke', 1),
    ('failed_shot_joke_2',                     'miss',    ALL,                               'late', 'failed_shot_joke', 2),
]
# who may cut whom on the commentary bus: a result line takes the priority of the shot it talks about (shared files
# such as go_after_any_point_if_score too); release lines are below every result. Higher cuts lower (80 ms fade);
# equal or lower is dropped, never queued.
COMMENTARY_PRIORITY = {'dunk': 4, 'layup': 2, 'takeoff': -1, 'full_court': 4, 'logo': 4, 'three': 3, 'free_throw': 2, 'two': 2, 'air_ball': 1, 'miss': 0, 'release': -1}
COMMENTARY_IDS = [l[0] for l in COMMENTARY_LINES]

JS_ENVELOPE = """
async ({ b64, hop, win }) => {
  const bin = atob(b64), buf = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
  const ctx = new OfflineAudioContext(1, 1, 44100);
  const ab = await ctx.decodeAudioData(buf.buffer);
  const sr = ab.sampleRate, n = ab.length, ch = ab.numberOfChannels;
  const mono = new Float32Array(n);
  for (let c = 0; c < ch; c++) { const d = ab.getChannelData(c); for (let i = 0; i < n; i++) mono[i] += d[i] / ch; }
  const H = Math.max(1, Math.round(hop * sr)), Wn = Math.max(H, Math.round(win * sr));
  const env = [];
  for (let s = 0; s + 1 < n; s += H) {
    let e = 0, m = 0;
    for (let i = s; i < Math.min(n, s + Wn); i++) { e += mono[i] * mono[i]; m++; }
    env.push(Math.sqrt(e / Math.max(1, m)));
  }
  return { sampleRate: sr, duration: ab.duration, channels: ch, env, hop: H / sr };
}
"""


def onsets(env, hop):
    import math
    peak = max(env) or 1e-9
    db = [20 * math.log10(max(e, 1e-7)) for e in env]
    look = max(1, int(round(ONSET_LOOKBACK_S / hop)))
    found = []
    i = 0
    while i < len(env):
        lo = min(db[max(0, i - look):i] or [db[i]])
        if env[i] >= ONSET_MIN_FRAC * peak and db[i] - lo >= ONSET_RISE_DB:
            # climb to the local peak of this rise
            j = i
            while j + 1 < len(env) and env[j + 1] >= env[j]:
                j += 1
            local = env[j]
            k = max(0, i - look)
            start = i
            for q in range(k, j + 1):
                if env[q] >= 0.5 * local:
                    start = q
                    break
            strength = 20 * math.log10(max(local, 1e-7)) - lo
            found.append({'t': round(start * hop, 4), 'strength': round(strength, 2), 'level': round(local / peak, 3)})
            i = j + 1
            continue
        i += 1
    merged = []
    for o in found:
        if merged and o['t'] - merged[-1]['t'] < ONSET_MIN_GAP_S:
            if o['strength'] * o['level'] > merged[-1]['strength'] * merged[-1]['level']:
                merged[-1] = o
        else:
            merged.append(o)
    return merged


def secondary_onsets(env, hop, after):
    import math
    peak = max(env) or 1e-9
    db = [20 * math.log10(max(e, 1e-7)) for e in env]
    look = max(1, int(round(SECONDARY_LOOKBACK_S / hop)))
    best = []
    i0 = int(after / hop)
    i = i0
    while i < len(env):
        lo = min(db[max(i0, i - look):i] or [db[i]])
        if env[i] >= SECONDARY_MIN_FRAC * peak and db[i] - lo >= SECONDARY_RISE_DB:
            j = i
            while j + 1 < len(env) and env[j + 1] >= env[j]:
                j += 1
            best.append({'t': round(i * hop, 4), 'strength': round(db[j] - lo, 2), 'level': round(env[j] / peak, 3), 'method': 'secondary'})
            i = j + 1
            continue
        i += 1
    return best


def measure():
    out = {}
    with sync_playwright() as p:
        b = p.chromium.launch(channel='chrome', headless=True)
        page = b.new_page()
        page.set_content('<html><body>analyze</body></html>')
        for bus, ext in (('sfx', '.mp3'), ('commentary', '.wav')):
            d = os.path.join(AUDIO, bus)
            for f in sorted(os.listdir(d)):
                if not f.endswith(ext):
                    continue
                with open(os.path.join(d, f), 'rb') as fh:
                    data = fh.read()
                r = page.evaluate(JS_ENVELOPE, {'b64': base64.b64encode(data).decode('ascii'), 'hop': HOP_S, 'win': WIN_S})
                ons = onsets(r['env'], r['hop'])
                fid = f[:-len(ext)]
                sec = secondary_onsets(r['env'], r['hop'], ons[0]['t'] + SECONDARY_AFTER_S) if (fid in COMBINED and ons) else []
                out[fid] = {'bus': bus, 'file': bus + '/' + f, 'bytes': len(data), 'duration': round(r['duration'], 4),
                            'sampleRate': r['sampleRate'], 'channels': r['channels'], 'onsets': ons, 'secondary': sec}
        b.close()
    return out


def current_lines():
    """the commentary table to write: the one already in audio-manifest.json when it has one (tools/resource_importer
    edits it: added / removed / renamed lines, links in 'next'), else the built-in COMMENTARY_LINES above. A re-run of
    this script therefore re-measures the files and keeps the table the importer wrote."""
    try:
        old = json.load(open(MANIFEST, encoding='utf8'))
        lines = old['commentary']['lines']
        assert isinstance(lines, list) and lines
        out = []
        for l in lines:
            out.append((l['id'], l['trigger'], list(l['categories']), l.get('delay', 'late'), l.get('group') or l['id'],
                        l.get('version'), list(l.get('next') or [])))
        return out
    except Exception:
        return [t + ([],) for t in COMMENTARY_LINES]


DRIVES = ['dunk', 'layup']


def add_drive_lines(table, meas):
    """Discover only real drive WAVs. Preserve existing importer settings and links.
    dunk_takeoff_1.wav = plant, dunk_miss_1.wav = miss, dunk_score_1.wav or
    dunk.wav / dunk_1.wav = made. Same convention for layup. No placeholder URLs."""
    known = {row[0] for row in table}
    for fid in sorted(meas):
        category, sep, suffix = fid.partition('_')
        if category not in DRIVES or (sep and not suffix) or fid in known or meas[fid]['bus'] != 'commentary':
            continue
        tag = suffix.split('_')[0]
        trigger = tag if tag in ('takeoff', 'miss') else 'score'
        group, _, version = fid.rpartition('_')
        if not version.isdecimal():
            group, version = fid, None
        else:
            version = int(version)
        table.append((fid, trigger, [category], 'now', group, version, []))


def build(meas):
    files = []
    missing = []
    table = current_lines()
    add_drive_lines(table, meas)
    commentary_ids = [l[0] for l in table]
    def add(fid, bus, enabled=True, note=None):
        m = meas.get(fid)
        if not m or m['bus'] != bus:
            missing.append(bus + '/' + fid)
            return
        e = {'id': fid, 'file': m['file'], 'bus': bus, 'enabled': enabled, 'duration': m['duration'], 'bytes': m['bytes']}
        if fid in COMBINED:
            names = COMBINED[fid]
            ons = m['onsets']
            first = ons[0]['t'] if ons else None
            strongest = sorted(ons, key=lambda o: -(o['strength'] * o['level']))[:len(names)]
            strongest.sort(key=lambda o: o['t'])
            if len(strongest) == len(names) and first is not None and strongest[0]['t'] == first:
                e['anchors'] = {k: o['t'] for k, o in zip(names, strongest)}
            elif len(strongest) == len(names):
                # the strongest onsets do not start with the first transient: keep the first one as the opening contact
                rest = sorted([o for o in ons if o['t'] > first], key=lambda o: -(o['strength'] * o['level']))[:len(names) - 1]
                rest.sort(key=lambda o: o['t'])
                e['anchors'] = {k: o['t'] for k, o in zip(names, [ons[0]] + rest)} if len(rest) == len(names) - 1 else None
            else:
                e['anchors'] = None
            if e['anchors'] is None and ons and m['secondary']:
                # main pass found too few contacts: fill the missing later contacts from the second pass, strongest
                # first, in time order. Recorded as 'anchorMethod': 'secondary' so a reviewer can re-check by ear.
                need = len(names) - 1
                cand = sorted(m['secondary'], key=lambda o: -(o['strength'] * o['level']))[:need]
                cand.sort(key=lambda o: o['t'])
                if len(cand) == need:
                    e['anchors'] = {k: o['t'] for k, o in zip(names, [ons[0]] + cand)}
                    e['anchorMethod'] = 'secondary'
                    e['secondaryOnsets'] = m['secondary']
            if e['anchors'] is None:
                e['anchorsMissing'] = names[1:] if ons else names
            e['onsets'] = ons
        if bus == 'sfx' and m['onsets']:
            ons = m['onsets']
            e['start'] = round(max(0.0, ons[0]['t'] - PRE_ROLL_S), 4)      # skip the leading silence
            if fid not in COMBINED:
                later = [o for o in ons[1:] if o['level'] >= SECOND_HIT_LEVEL and o['strength'] >= SECOND_HIT_DB]
                e['end'] = round(later[0]['t'] - 0.02, 4) if later else None
        if note:
            e['note'] = note
        files.append(e)
    for fid in SFX:
        add(fid, 'sfx')
    for fid in commentary_ids:
        add(fid, 'commentary')
    # keep an earlier manifest's enabled flags (a file switched off by hand stays off after a re-run)
    try:
        old = {f['id']: f.get('enabled', True) for f in json.load(open(MANIFEST, encoding='utf8'))['files']}
    except Exception:
        old = {}
    for f in files:
        if f['id'] in old:
            f['enabled'] = bool(old[f['id']])
    extra = sorted(set(meas) - set(SFX) - set(commentary_ids))
    groups = {}
    for fid, trig, cats, delay, group, ver, nxt in table:
        if fid in meas:
            groups.setdefault(group, []).append(fid)
    present = {l[0] for l in table if l[0] in meas}
    lines = [{'id': fid, 'trigger': trig, 'categories': cats, 'delay': delay, 'group': group, **({'version': ver} if ver else {}),
              **({'next': [n for n in nxt if n in present]} if [n for n in nxt if n in present] else {})}
             for fid, trig, cats, delay, group, ver, nxt in table if fid in meas]
    manifest = {
        'version': 1,
        'generatedBy': 'tools/analyze_audio.py',
        'analysis': {'hop_s': HOP_S, 'window_s': WIN_S, 'rise_db': ONSET_RISE_DB, 'lookback_s': ONSET_LOOKBACK_S,
                     'min_frac': ONSET_MIN_FRAC, 'min_gap_s': ONSET_MIN_GAP_S},
        'files': files,
        'pools': {'failed_shot': [l['id'] for l in lines if l['trigger'] == 'miss']},
        'commentary': {'categories': ALL + DRIVES, 'priority': COMMENTARY_PRIORITY, 'lines': lines,
                       'versions': {g: m for g, m in groups.items() if len(m) > 1}},
        'combined': {k: v for k, v in COMBINED.items()},
    }
    return manifest, missing, extra


def fallback_js(manifest):
    return ('/* GENERATED by tools/analyze_audio.py from web/assets/audio/audio-manifest.json. Do not edit by hand.\n'
            ' * The same manifest as an ES module, for when fetch() of the JSON is blocked (file://, offline without a cached copy).\n'
            ' * tools/basketball/audioManifest.test.mjs checks that both are identical. */\n'
            'export const AUDIO_MANIFEST = Object.freeze(' + json.dumps(manifest, indent=1, ensure_ascii=False) + ');\n')


def main():
    meas = measure()
    manifest, missing, extra = build(meas)
    js = fallback_js(manifest)
    text = json.dumps(manifest, indent=1, ensure_ascii=False) + '\n'
    for fid, m in sorted(meas.items()):
        print(f"{m['file']:<45} {m['bytes']:>8} B {m['duration']:7.3f} s  onsets: " +
              ', '.join(f"{o['t']:.3f}({o['strength']:.0f}dB,{o['level']:.2f})" for o in m['onsets'][:8]))
    for f in manifest['files']:
        if 'anchors' in f:
            print('anchors', f['id'], f['anchors'])
    if missing:
        print('MISSING (expected but not found):', missing)
    if extra:
        print('EXTRA (found, not registered):', extra)
    if '--check' in sys.argv:
        same = open(MANIFEST, encoding='utf8').read() == text and open(FALLBACK, encoding='utf8').read() == js
        print('manifest up to date' if same else 'manifest DIFFERS from the measured files')
        sys.exit(0 if same else 1)
    with open(MANIFEST, 'w', encoding='utf8', newline='\n') as fh:
        fh.write(text)
    os.makedirs(os.path.dirname(FALLBACK), exist_ok=True)
    with open(FALLBACK, 'w', encoding='utf8', newline='\n') as fh:
        fh.write(js)
    print('wrote', os.path.relpath(MANIFEST, ROOT), 'and', os.path.relpath(FALLBACK, ROOT))
    if missing:
        sys.exit(2)


if __name__ == '__main__':
    main()
