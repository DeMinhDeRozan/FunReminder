"""Phase 20B (Opus) checks in headless Chrome on the lab page tools/basketball/preview/player.html (the game's own
playerRig / camera3d / physics modules; the layup / dunk plans come from the lab's preview/drivePlan.js because the
game's plan is 20C's). Run from the FunReminder folder:  python tools/test_phase20b.py  [chrome path]
Serves the folder itself on a free local port. Screenshots go to tools/basketball/preview/phase20b-shots/.
"""
import base64, http.server, json, math, os, socket, sys, threading
from functools import partial
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, 'tools', 'basketball', 'preview', 'phase20b-shots')
FAILS, PASSES = [], []



def launch_browser(p, chrome, args):
    """QA F3 (20B-2): an explicit Chrome path wins; else the installed Chrome (channel 'chrome', as test_phase19 does),
    then the usual Windows / Linux / macOS paths, then Playwright's own chromium."""
    if chrome:
        return p.chromium.launch(executable_path=chrome, args=args)
    try:
        return p.chromium.launch(channel='chrome', args=args)
    except Exception:
        pass
    import os
    for c in [os.path.expandvars(r'%ProgramFiles%\Google\Chrome\Application\chrome.exe'),
              os.path.expandvars(r'%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe'),
              os.path.expandvars(r'%LocalAppData%\Google\Chrome\Application\chrome.exe'),
              '/usr/bin/google-chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']:
        if c and '%' not in c and os.path.isfile(c):
            return p.chromium.launch(executable_path=c, args=args)
    return p.chromium.launch(args=args)

def ck(name, ok, info=None):
    (PASSES if ok else FAILS).append(name)
    print(('  PASS ' if ok else '  FAIL ') + name + ('' if ok or info is None else '  -> ' + json.dumps(info, default=str)[:400]))


def serve():
    s = socket.socket(); s.bind(('127.0.0.1', 0)); port = s.getsockname()[1]; s.close()
    class Quiet(http.server.SimpleHTTPRequestHandler):
        def log_message(self, *a): pass
    srv = http.server.ThreadingHTTPServer(('127.0.0.1', port), partial(Quiet, directory=ROOT))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return port


SNAP = "n => { window.lab.render(); (window.__shots = window.__shots || []).push({ name: n, data: document.querySelector('canvas').toDataURL('image/jpeg', 0.85) }); }"

DRIVE = """async ([kind, opts, from, gameCam]) => {
  const lab = window.lab; const snap = %s; lab.gameCam = !!gameCam; lab.fv = null; lab.camFixed = false;
  lab.place(from[0], from[1]); lab.input = { x: 0, y: 1, sprint: true }; lab.step(1/60, 36); lab.input = { x: 0, y: 0 };
  const n0 = lab.log.length, plan = lab.drive(kind, opts);
  const states = [], feet = [], cams = [];
  for (let i = 0; i < Math.round(plan.end * 60) + 160; i++) {
    lab.step(1/60);
    const s = lab.state; if (states[states.length - 1] !== s) states.push(s);
    const t = (i + 1) / 60;
    if (Math.abs(t - (plan.drive.takeoff - 0.05)) < 0.009) feet.push(Math.min(lab.bone('foot_L').y, lab.bone('foot_R').y));
    if (gameCam && lab.fv) cams.push(lab.fv.mode);
    if (i === Math.round(plan.drive.contact * 60)) snap(kind + (opts.hand ? '_' + opts.hand : '') + (gameCam ? '_cam' : '') + '_contact');
  }
  const log = lab.log.slice(n0);
  return { plan: { drive: plan.drive, measured: plan.measured }, states, feet, cams: [...new Set(cams)], log,
           release: log.find(e => e.release), result: (log.find(e => e.result) || {}).result || null, endCam: lab.fv ? lab.fv.mode : null };
}""" % SNAP


def main():
    port = serve()
    os.makedirs(OUT, exist_ok=True)
    chrome = sys.argv[1] if len(sys.argv) > 1 else None
    with sync_playwright() as p:
        args = ['--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist']
        b = launch_browser(p, chrome, args)
        pg = b.new_page(viewport={'width': 960, 'height': 600})
        errs = []
        pg.on('console', lambda m: errs.append(m.text) if m.type == 'error' and 'favicon' not in m.text and '404' not in m.text else None)
        pg.on('pageerror', lambda e: errs.append('PAGEERROR ' + str(e)))
        pg.goto('http://127.0.0.1:%d/tools/basketball/preview/player.html?manual=1' % port)
        pg.wait_for_function('() => window.lab && window.lab.ready && window.lab.physics', timeout=90000)
        body = pg.evaluate('() => window.lab.rig.body')
        print('body (m):', json.dumps({k: round(v, 3) for k, v in body.items()}))

        print('\n(P20B-1) one-hand and two-hand dunks: the ball centre above the rim, inside its cylinder, moving down, at the contact; physics decides')
        for opts in ({}, {'hand': 'both'}):
            r = pg.evaluate(DRIVE, ['dunk', opts, [5.2, 0.8], False])
            c = r['release']['contact'] if r['release'] else None
            ck('%s dunk: contact %.3f s, ball %.3f m above the rim top, %.3f m from its axis, v_y %.2f m/s, arm margin %.3f m' % (opts.get('hand', 'R'), c['time'], c['aboveRim'], c['fromRimAxis'], c['velocity']['y'], c['reachMargin']),
               c and c['reached'] and c['aboveRim'] > 0.12 and c['insideCylinder'] and c['movingDown'], c)
            rp = r['release']['point']
            ck('the court would release the animated ball centre (lab: point == contact ball)', all(abs(rp[k] - c['ball'][k]) < 1e-9 for k in 'xyz'), [rp, c['ball']])
            ck('physics result: %s (%s)' % (r['result'] and r['result']['made'], r['result'] and r['result']['kind']), bool(r['result'] and r['result']['made']), r['result'])
            want = ['GATHER', 'GATHER_STEP', 'TAKEOFF', 'RISE', 'DUNK', 'HANG', 'DESCENT', 'LANDING', 'RECOVERY']
            st = [s for s in r['states'] if s in want]
            ck('state order %s' % ' > '.join(st), st == want, r['states'])
            ck('the takeoff foot is on the floor just before the takeoff (%.3f m)' % (r['feet'][0] if r['feet'] else -1), bool(r['feet']) and r['feet'][0] < 0.2, r['feet'])

        print('\n(P20B-2) layups (right hand from the right, left hand from the left): the release is the animated ball')
        for opts, frm in (({}, [5.2, 0.8]), ({'hand': 'L'}, [4.2, 3.6])):
            r = pg.evaluate(DRIVE, ['layup', opts, frm, False])
            c = r['release']['contact']
            ck('%s layup: released at %.2f m, %.2f m from the rim axis, arm margin %.3f m; physics: %s' % (opts.get('hand', 'R'), c['ball']['y'], c['fromRimAxis'], c['reachMargin'], r['result'] and r['result']['kind']),
               c['reached'] and r['result'] is not None and 'LAYUP' in r['states'], [c, r['result'], r['states']])

        print('\n(P20B-3) a dunk that is too short is a physical miss, never a snap into the rim')
        r = pg.evaluate(DRIVE, ['dunk', {'jump': 0.45}, [5.2, 0.8], False])
        c = r['release']['contact']; rp = r['release']['point']
        ck('jump 0.45 m: short by %.2f m, ball %.2f m below the rim top, released from the animated ball; result %s' % (c['shortBy'], -c['aboveRim'], r['result'] and r['result']['kind']),
           not c['reached'] and c['aboveRim'] < 0 and all(abs(rp[k] - c['ball'][k]) < 1e-9 for k in 'xyz') and not (r['result'] and r['result']['made']), [c, r['result']])

        print('\n(P20B-4) measureDrive (for 20C\'s checks before the takeoff) changes nothing')
        m = pg.evaluate("""() => { const lab = window.lab, r = lab.rig; lab.place(4.5, 1); lab.step(1/60, 20);
            const b0 = r.ballWorld().clone(), h0 = r.boneWorld('hand_R'), p0 = r.group.position.clone(), st = r.state;
            const ctx = { x: lab.loco.x, z: lab.loco.z, heading: lab.loco.heading, speed: lab.loco.speed };
            const m = r.measureDrive(window.__dp ? window.__dp : { anim: 'dunk', end: 3, drive: { takeoff: .5, contact: 1, land: 1.4, end: 2.2, jump: 1.1, target: { x: .04, y: 3.18, z: 0 }, rim: { centre: { x: 0, y: 3.041, z: 0 }, majorRadius: .235, innerRadius: .225, tubeRadius: .01 } } }, ctx);
            const b1 = r.ballWorld().clone(), h1 = r.boneWorld('hand_R'), p1 = r.group.position.clone();
            return { same: b0.distanceTo(b1) < 1e-12 && h0.distanceTo(h1) < 1e-12 && p0.distanceTo(p1) < 1e-12 && st === r.state && !r.inShot, contact: m.contact }; }""")
        ck('pose, ball, position and state unchanged; a contact report came back (reached %s)' % m['contact']['reached'], m['same'], m)

        print('\n(P20B-5) camera3d framing on the lab (fed as court3d would): shot mode during the dunk, home after')
        r = pg.evaluate(DRIVE, ['dunk', {}, [5.6, 2.2], True])
        ck('camera modes %s, back to follow at the end' % r['cams'], 'shot' in r['cams'] and r['endCam'] == 'follow', r['cams'])
        inv = pg.evaluate("""() => { const lab = window.lab; return lab.fv ? { mode: lab.fv.mode, fov: lab.fv.fovDeg, blend: lab.fv.blend } : null; }""")
        ck('fov back to 56 and no blend left', inv and abs(inv['fov'] - 56) < 1e-9 and inv['blend'] is None, inv)

        print('\n(P20B-6) cloth (High): identical when off, moving in a dunk, cheap')
        cl = pg.evaluate("""() => { const lab = window.lab, r = lab.rig; lab.gameCam = false; lab.place(6, 0); lab.step(1/60, 20);
            lab.cam({ x: 6.0, y: 1.0, z: 1.4 }, { x: 6.0, y: 0.8, z: 0 }); const a = document.querySelector('canvas').toDataURL('image/png');
            r.setCloth(true); r.setCloth(false); lab.render(); const b = document.querySelector('canvas').toDataURL('image/png'); lab.camFixed = false;
            const tm = on => { r.setCloth(on); const t0 = performance.now(); for (let i = 0; i < 300; i++) r.locomotion(1 / 60, { x: 7, z: 0, heading: 1, speed: 4.5, hasBall: true }); return (performance.now() - t0) / 300; };
            tm(true); const off = tm(false), on = tm(true);
            return { identical: a === b, info: r.clothInfo, off, on }; }""")
        ck('cloth built (%d twin bones, %d vertices) and pixel-identical while off' % (cl['info']['bones'], cl['info']['vertices']), cl['identical'], cl['info'])
        ck('CPU per locomotion frame: %.2f ms off, %.2f ms on (+%.2f)' % (cl['off'], cl['on'], cl['on'] - cl['off']), cl['on'] - cl['off'] < 0.5 and cl['on'] < 4, cl)
        mx = pg.evaluate("""async () => { const lab = window.lab, r = lab.rig; r.setCloth(true); lab.place(5.2, 0.8); lab.input = { x: 0, y: 1, sprint: true }; lab.step(1/60, 36); lab.input = { x: 0, y: 0 };
            const plan = lab.drive('dunk', {}); let mx = 0; for (let i = 0; i < Math.round(plan.end * 60); i++) { lab.step(1/60); mx = Math.max(mx, r.clothInfo.maxOffset); }
            lab.step(1/60, 60); r.setCloth(false); return mx; }""")
        ck('the hem moves in a dunk (max %.1f cm, limit 6 cm)' % (mx * 100), 0.01 < mx <= 0.0601, mx)

        print('\n(P20B-7) dribble (Phase 19 limits kept): floor to hand height, the ball in a hand near the top')
        d = pg.evaluate("""() => { const lab = window.lab; for (let i = 0; i < 900 && !lab.idle(); i++) lab.step(1/60);
            lab.place(8, 0); lab.input = { x: 0, y: 1 }; lab.step(1/60, 60);
            let mn = 9, mx = 0, gap = 0; for (let k = 0; k < 960; k++) { lab.step(1/240); const b = lab.ball(), hr = lab.bone('hand_R'), hl = lab.bone('hand_L');
              mn = Math.min(mn, b.y); mx = Math.max(mx, b.y); const dh = Math.min(Math.hypot(hr.x-b.x, hr.y-b.y, hr.z-b.z), Math.hypot(hl.x-b.x, hl.y-b.y, hl.z-b.z)); if (b.y > 0.85) gap = Math.max(gap, dh); }
            lab.input = null; return { mn, mx, gap }; }""")
        ck('walking: min %.3f m, max %.2f m, max wrist-to-ball near the top %.2f m' % (d['mn'], d['mx'], d['gap']), d['mn'] < 0.135 and d['mx'] > 0.85 and d['gap'] < 0.33, d)

        print('\n(P20B2) faceaway by distance zone (lab, the game rules at the press), straight fadeaway, two-hand hold')
        fa = pg.evaluate("""async () => { const lab = window.lab, r = lab.rig, res = [];
            const wait = () => { for (let i = 0; i < 900 && !lab.idle(); i++) lab.step(1/60); };
            for (const [x, z, off] of [[4, 1.5, 2.6], [7.6, 1.5, -2.4], [9.6, 1.0, 2.2]]) {
              wait(); lab.place(x, z, Math.atan2(-x, -z) + off); lab.input = { x: 0, y: 0 }; lab.step(1/60, 70);
              lab.press(); const sh = lab.log[lab.log.length - 1].plan; lab.auto(); let maxRoll = 0;
              for (let i = 0; i < 160; i++) { lab.step(1/60); }
              const L = lab.log.filter(e => e.result).pop();
              res.push({ anim: sh.anim, level: sh.face ? sh.face.level : null, lean: sh.face ? sh.face.lean : null, result: L ? L.result.kind : null }); }
            wait(); const x = 5.5, z = 1; lab.place(x, z, Math.atan2(-x, -z)); lab.step(1/60, 40); const h0 = r.group.rotation.y;
            lab.fade(true); lab.press(); const fs = lab.log[lab.log.length - 1].plan; lab.auto(); let dh = 0;
            for (let i = 0; i < 90; i++) { lab.step(1/60); dh = Math.max(dh, Math.abs(Math.atan2(Math.sin(r.group.rotation.y - h0), Math.cos(r.group.rotation.y - h0)))); }
            lab.fade(false); lab.step(1/60, 90);
            wait(); lab.place(5.2, 0.8); lab.input = { x: 0, y: 1, sprint: true }; lab.step(1/60, 40); lab.input = { x: 0, y: 0 };
            const plan = lab.drive('dunk', { hand: 'both' }); let hang = 0, hands = 0, apart = 9;
            for (let i = 0; i < Math.round(plan.end * 60); i++) { lab.step(1/60); const L = r.rimLoad;
              if (L && L.phase === 'hang') { hang += 1/60; hands = L.hands; const a = lab.bone('hand_L'), b = lab.bone('hand_R'); apart = Math.min(apart, Math.hypot(a.x - b.x, a.z - b.z)); } }
            lab.step(1/60, 60);
            return { res, fade: { anim: fs.anim, dh }, hang, hands, apart, after: r.rimLoad }; }""")
        lv = [e['level'] for e in fa['res']]
        ck('faceaway in all three zones, the level rising with distance %s' % [round(v, 2) for v in lv if v is not None],
           all(e['anim'] == 'faceaway' for e in fa['res']) and lv[0] < lv[1] < lv[2], fa['res'])
        ck('faceaway shots finish (results %s)' % [e['result'] for e in fa['res']], all(e['result'] for e in fa['res']), fa['res'])
        ck('straight fadeaway (N/M at <= 90 deg) keeps the heading (max turn %.3f rad)' % fa['fade']['dh'],
           fa['fade']['anim'] == 'fadeaway' and fa['fade']['dh'] < 0.05, fa['fade'])
        ck('two-hand dunk holds the rim briefly (%.2f s, no hanging), %d hands %.2f m apart, no load after' % (fa['hang'], fa['hands'], fa['apart']),
           0.08 < fa['hang'] < 0.25 and fa['hands'] == 2 and fa['apart'] > 0.2 and fa['after'] is None, fa)

        shots = pg.evaluate('() => window.__shots || []')
        for i, s in enumerate(shots):
            open(os.path.join(OUT, 'p20b_%02d_%s.jpg' % (i, s['name'])), 'wb').write(base64.b64decode(s['data'].split(',')[1]))
        ck('no console errors', not errs, errs[:3])
        b.close()
    print('\nPhase 20B: %d/%d passed' % (len(PASSES), len(PASSES) + len(FAILS)))
    sys.exit(1 if FAILS else 0)


if __name__ == '__main__':
    main()
