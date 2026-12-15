#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""FunReminder Basketball V2 · Phase 09: the service worker with the basketball modules.

Real Chrome via Playwright, the service worker switched on with ?sw (pwa.js skips it on 127.0.0.1 otherwise).
Own server on port 8741 (HTTP/1.1, listen backlog 128) whose web root can be swapped, so one origin can go
from an older build to this one. The reminder API and /check are stubbed: no real request ever leaves.

  1. fresh install: this version's caches hold the whole Classic graph; nothing 3D is requested or cached
  2. warm controlled reloads: the court loads on the FIRST attempt every time, no console errors, no retry
  3. offline after install: Classic opens and plays; a Reminder make says nothing was saved (0 POSTs)
  4. upgrade from the committed worker (fr-v2.9.0) with prefs + stats: one new cache set, data kept
  5. mixed versions: while a newer worker waits, the open page still gets ITS version of a basketball module
"""
import os, sys, json, shutil, subprocess, tarfile, io, threading, functools, http.server, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import test_ban_hoop as T
from playwright.sync_api import sync_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
WEB = os.path.join(REPO, 'web')
PORT = 8741
ORIGIN = 'http://127.0.0.1:%d/' % PORT
URL = ORIGIN + 'index.html?sw'
WORK = os.path.join(HERE, '_sw09_tmp')
ck = T.ck
ROOT = {'dir': WEB}
CLASSIC = ['js/basketball/classic/hoopMode.js', 'js/basketball/classic/court2d.js', 'js/basketball/classic/aim.js',
           'js/basketball/classic/view2d.js', 'js/basketball/classic/powerMeter.js', 'js/basketball/adapters/reminderSubmit.js',
           'js/basketball/core/assist.js', 'js/basketball/core/colliders.js', 'js/basketball/core/courtSpec.js',
           'js/basketball/core/difficulty.js', 'js/basketball/core/movingHoop.js', 'js/basketball/core/physics.js',
           'js/basketball/core/positions.js', 'js/basketball/core/scoring.js', 'js/basketball/core/shotLifecycle.js',
           'js/basketball/core/themes.js', 'js/basketball/core/units.js',
           'js/basketball/core/rules/challenge.js', 'js/basketball/core/rules/stats.js']


class H(T.Quiet):
    protocol_version = 'HTTP/1.1'

    def __init__(self, *a, **kw):
        super().__init__(*a, directory=ROOT['dir'], **kw)

    def translate_path(self, path):
        self.directory = ROOT['dir']          # per REQUEST: a kept-alive connection must see a swapped root
        return super().translate_path(path)

    def end_headers(self):
        self.send_header('Cache-Control', 'no-cache')
        super().end_headers()


class Srv(http.server.ThreadingHTTPServer):
    request_queue_size = 128
    daemon_threads = True


def serve():
    srv = Srv(('127.0.0.1', PORT), H)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv


def export_head_web(dest):
    """the committed web/ (fr-v2.9.0 worker) as an older deployment"""
    data = subprocess.run(['git', '-C', REPO, 'archive', 'HEAD', 'web'], capture_output=True, check=True).stdout
    with tarfile.open(fileobj=io.BytesIO(data)) as t:
        t.extractall(dest, filter='data')
    return os.path.join(dest, 'web')


def newer_copy(dest):
    """this build with the worker bumped to fr-v2.14.0 and a marker in one basketball module"""
    shutil.copytree(WEB, dest, ignore=shutil.ignore_patterns('*.mp4', '*.webm', '*.gif'))
    sw = os.path.join(dest, 'sw.js')
    s = open(sw, encoding='utf-8').read().replace("'fr-v2.13.0'", "'fr-v2.14.0'")
    open(sw, 'w', encoding='utf-8', newline='\n').write(s)
    th = os.path.join(dest, 'js', 'basketball', 'core', 'themes.js')
    open(th, 'a', encoding='utf-8', newline='\n').write('\n// sw09-newer-marker\n')
    return dest


def page_for(ctx, stub=None, **kw):
    stub = stub or T.Stub()
    p = T.new_page(ctx, stub, **kw)
    p.stub = stub
    reqs = []
    p.on('request', lambda r: reqs.append(r.url))
    p.reqs = reqs
    return p


def poll(p, expr, ms=30000, step=100):
    """evaluate (which awaits promises) until truthy: wait_for_function would take a pending Promise as truthy"""
    end = time.time() + ms / 1000.0
    while True:
        try:
            v = p.evaluate(expr)
        except Exception as e:                  # the committed pwa.js reloads once when the first worker claims
            if 'context was destroyed' not in str(e) and 'navigat' not in str(e):
                raise
            v = None
        if v:
            return v
        if time.time() > end:
            raise TimeoutError('poll timed out: ' + expr[:80])
        p.wait_for_timeout(step)


def controlled(p, ms=20000):
    p.wait_for_function('navigator.serviceWorker && !!navigator.serviceWorker.controller', timeout=ms)


def first_ready(p, ms=20000):
    """the court module must load on the first attempt: no retry, no reload"""
    p.wait_for_function('window.__hoopLoad && window.__hoopLoad() !== "loading"', timeout=ms)
    return p.evaluate('window.__hoopLoad()')


def caches_info(p):
    return p.evaluate("""async () => {
        const out = {};
        for (const k of await caches.keys()) {
            const c = await caches.open(k);
            out[k] = (await c.keys()).map(r => new URL(r.url).pathname.replace(/^\\//, ''));
        }
        return out;
    }""")


def errs(p):
    return [e for e in p.errs if not T.IGNORABLE.search(e)]


# ------------------------------------------------------------------ 1 + 2: fresh install, warm reloads
def s_install_and_reloads(br):
    print('\n(1) fresh install, (2) warm controlled reloads')
    ROOT['dir'] = WEB
    ctx = br.new_context(viewport={'width': 1280, 'height': 900})
    p = page_for(ctx)
    p.goto(URL, wait_until='load')
    controlled(p)
    ck('fresh: the court loads first time', first_ready(p) == 'ready')
    poll(p, "caches.keys().then(k => k.includes('fr-v2.13.0-shell'))", ms=20000)
    p.wait_for_timeout(500)
    info = caches_info(p)
    shell = info.get('fr-v2.13.0-shell', [])
    ck('fresh: only this version\'s caches exist', set(k for k in info if k.startswith('fr-')) <= {'fr-v2.13.0-runtime', 'fr-v2.13.0-shell'}, sorted(info))
    ck('fresh: every Classic/shared module is precached', [u for u in CLASSIC if u not in shell] == [], [u for u in CLASSIC if u not in shell])
    ck('fresh: the page shell is precached for offline', 'index.html' in shell and '' in shell, [u for u in shell if u.endswith('html') or u == ''])
    ck('fresh: nothing 3D precached', [u for u in shell if 'immersive' in u or 'vendor' in u] == [])
    ck('fresh: nothing 3D requested before Immersive', [u for u in p.reqs if 'immersive' in u or '/vendor/' in u] == [])
    ck('fresh: no console errors', errs(p) == [], errs(p))

    bad, sw_served, total = [], 0, 0
    for i in range(12):
        p.reqs.clear(); e0 = len(p.errs)
        resp = []
        h = lambda r: resp.append(r)
        p.on('response', h)
        p.reload(wait_until='load')
        st = first_ready(p)
        p.remove_listener('response', h)
        mods = [r for r in resp if '/js/basketball/' in r.url]
        sw_served += sum(1 for r in mods if r.from_service_worker)
        total += len(mods)
        new_errs = [e for e in p.errs[e0:] if not T.IGNORABLE.search(e)]
        if st != 'ready' or new_errs:
            bad.append((i, st, new_errs[:2]))
    ck('reloads: 12/12 controlled reloads load the court first time, no errors', bad == [], bad)
    ck('reloads: basketball modules come from the worker', total > 0 and sw_served == total, (sw_served, total))
    p.evaluate("window.__hoop && window.__hoop.setPosition && 0")
    # Immersive later: the 3D modules arrive at runtime and are cached there, never in the shell
    p.select_option('#hoopView', '3d')
    p.wait_for_function("() => !window.__hoop.loading3d && (window.__hoop.renderer === '3d' || window.__hoop.lastFallback)", timeout=30000)
    p.wait_for_timeout(600)
    info = caches_info(p)
    ck('3D: Immersive loads under the worker', p.evaluate('window.__hoop.renderer') == '3d')
    ck('3D: its modules are runtime-cached, not in the shell',
       any('immersive' in u for u in info.get('fr-v2.13.0-runtime', [])) and not any('immersive' in u for u in info.get('fr-v2.13.0-shell', [])))
    ctx.close()


# ------------------------------------------------------------------ 3: offline after install
def s_offline(br):
    print('\n(3) offline after installation')
    ROOT['dir'] = WEB
    ctx = br.new_context(viewport={'width': 1280, 'height': 900})
    p = page_for(ctx)
    p.goto(URL, wait_until='load')
    controlled(p); first_ready(p)
    poll(p, "caches.keys().then(k => k.includes('fr-v2.13.0-shell'))", ms=20000)
    p.wait_for_timeout(800)
    ctx.set_offline(True)
    e0 = len(p.errs)
    p.reload(wait_until='load')
    ck('offline: the page opens from the cache', p.evaluate('document.title') != '' and p.evaluate("!!document.getElementById('hoopCourt')"))
    ck('offline: the Classic court loads first time', first_ready(p) == 'ready')
    ck('offline: the renderer is Classic', p.evaluate('window.__hoop.renderer') == 'classic')
    import test_hoop_v2 as V
    V.pick_mode(p, 'free')
    rel = p.evaluate('window.__hoop.releaseId') or 0
    V.perfect(p)
    p.wait_for_function('(r) => window.__hoop.lastResult && window.__hoop.releaseId > r', arg=rel, timeout=9000)
    ck('offline: Free Play shoots and scores', bool(p.evaluate('window.__hoop.lastResult.made')))
    p.wait_for_timeout(1500)
    V.pick_mode(p, 'reminder')
    V.arm(p, 'buy milk offline')
    ck('offline: the reminder is on the ball', p.evaluate('window.__hoop.armed') is True)
    V.perfect(p)
    p.wait_for_timeout(4200)
    status = p.inner_text('#hoopStatus')
    ck('offline: a make says nothing was saved', 'offline' in status.lower() and 'nothing was saved' in status.lower(), status)
    ck('offline: the reminder stays armed for later', p.evaluate('window.__hoop.armed') is True)
    ck('offline: zero reminder POSTs', len(p.stub.prompts) == 0, p.stub.prompts)
    p.click('#hoopSkip')
    p.wait_for_timeout(300)
    ck('offline: "Just save it" also refuses and keeps it', p.evaluate('window.__hoop.armed') is True and len(p.stub.prompts) == 0)
    # Immersive cannot load offline (never cached here): the existing fallback keeps Classic
    p.select_option('#hoopView', '3d')
    p.wait_for_function("() => !window.__hoop.loading3d && (window.__hoop.renderer === '3d' || window.__hoop.lastFallback)", timeout=30000)
    ck('offline: Immersive falls back to Classic', p.evaluate('window.__hoop.renderer') == 'classic' and bool(p.evaluate('window.__hoop.lastFallback')))
    # back online: the same reminder goes through exactly once
    ctx.set_offline(False)
    p.wait_for_timeout(300)
    p.select_option('#hoopView', 'classic'); p.wait_for_timeout(300)
    p.click('#hoopSkip')
    p.wait_for_timeout(1500)
    ck('online again: exactly one reminder POST', len(p.stub.prompts) == 1 and p.stub.prompts[0].get('task_input') == 'buy milk offline', p.stub.prompts)
    ck('offline run: no unexpected console errors', [e for e in p.errs[e0:] if not T.IGNORABLE.search(e) and 'Failed to fetch dynamically imported module' not in e and 'three' not in e.lower() and 'Immersive' not in e] == [],
       [e for e in p.errs[e0:] if not T.IGNORABLE.search(e)])
    ctx.close()

    # plain chat offline: the page itself says nothing was saved
    ctx = br.new_context(viewport={'width': 1280, 'height': 900})
    p = page_for(ctx, hoop='off')
    p.goto(URL, wait_until='load'); controlled(p)
    poll(p, "caches.keys().then(k => k.includes('fr-v2.13.0-shell'))", ms=20000)
    p.wait_for_timeout(800)
    p.unroute(T.API)                     # a real offline POST must fail, not reach the stub
    ctx.set_offline(True)
    p.fill('#userInput', 'call mum'); p.click('#sendBtn')
    p.wait_for_timeout(2500)
    bots = p.eval_on_selector_all('.row.bot .msg', 'ns => ns.map(n => n.innerText)')
    ck('offline chat: the reply says nothing got saved', any('offline' in b and 'nothing got saved' in b for b in bots), bots[-2:])
    ctx.close()


# ------------------------------------------------------------------ 4 + 5: upgrade and mixed versions
def wait_waiting(p, ms=30000):
    p.evaluate("navigator.serviceWorker.getRegistration().then(r => r && r.update())")
    poll(p, "navigator.serviceWorker.getRegistration().then(r => !!(r && r.waiting))", ms=ms)


def activate_waiting(p):
    with p.expect_navigation(timeout=30000):     # pwa.js reloads on controllerchange
        p.evaluate("navigator.serviceWorker.getRegistration().then(r => r.waiting.postMessage({ type: 'SKIP_WAITING' }))")
    p.wait_for_load_state('load')


def s_upgrade(br, old_web, newer_web):
    print('\n(4) upgrade from fr-v2.9.0 with prefs + stats, (5) mixed versions')
    ROOT['dir'] = old_web
    ctx = br.new_context(viewport={'width': 1280, 'height': 900})
    p = page_for(ctx)
    p.goto(URL, wait_until='load')
    controlled(p)
    poll(p, "caches.keys().then(k => k.some(x => x.startsWith('fr-v2.9.0')))", ms=20000)
    p.wait_for_timeout(1500)                   # the old pwa.js reloads the page once on its first claim
    p.wait_for_load_state('load')
    controlled(p)
    prefs = {'v': 1, 'theme': 'night', 'quality': 'low'}
    p.evaluate("""(pr) => {
        localStorage.setItem('fr_state_hoopPrefs', JSON.stringify(pr));
        localStorage.setItem('sw09_marker', 'kept');
    }""", prefs)
    stats_before = p.evaluate("localStorage.getItem('fr_state_hoopStats')")
    old_main = p.evaluate("fetch('js/main.js').then(r => r.text())")

    ROOT['dir'] = WEB                      # deploy this build on the same origin
    wait_waiting(p)
    # while v2.11 waits, the old page keeps its old files
    ck('upgrade: the waiting worker leaves the old page on its own files', p.evaluate("fetch('js/main.js').then(r => r.text())") == old_main)
    keys = p.evaluate('caches.keys()')
    ck('upgrade: both versions\' caches exist while the new worker waits', any(k.startswith('fr-v2.9.0') for k in keys) and 'fr-v2.13.0-shell' in keys, keys)
    activate_waiting(p)
    controlled(p)
    st = first_ready(p)
    ck('upgrade: after Reload the court loads first time', st == 'ready', st)
    keys = p.evaluate('caches.keys()')
    ck('upgrade: old caches removed, only v2.13 left', all(k.startswith('fr-v2.13.0') for k in keys if k.startswith('fr-')), keys)
    ck('upgrade: prefs kept and applied', json.loads(p.evaluate("localStorage.getItem('fr_state_hoopPrefs')") or 'null') == prefs
       and p.evaluate('window.__hoop.prefs.theme') == 'night', p.evaluate('window.__hoop.prefs'))
    ck('upgrade: other local data kept', p.evaluate("localStorage.getItem('sw09_marker')") == 'kept' and p.evaluate("localStorage.getItem('fr_state_hoopStats')") == stats_before)
    # play one Free Play make so there are real stats to carry across the next update
    import test_hoop_v2 as V
    V.pick_mode(p, 'free')
    rel = p.evaluate('window.__hoop.releaseId') or 0
    V.perfect(p)
    p.wait_for_function('(r) => window.__hoop.lastResult && window.__hoop.releaseId > r', arg=rel, timeout=9000)
    p.wait_for_timeout(1200)
    stats_v11 = p.evaluate("localStorage.getItem('fr_state_hoopStats')")
    ck('upgrade: stats recorded under v2.11', bool(stats_v11))
    mod_v11 = p.evaluate("fetch('js/basketball/core/themes.js').then(r => r.text())")

    # (5) a newer build appears: v2.11's page must keep v2.11's modules until the user reloads
    ROOT['dir'] = newer_web
    wait_waiting(p)
    mod_while = p.evaluate("fetch('js/basketball/core/themes.js').then(r => r.text())")
    ck('mixed: while v2.12 waits, the v2.11 page gets its own module', mod_while == mod_v11 and 'sw09-newer-marker' not in mod_while)
    p.reload(wait_until='load')            # a plain reload keeps the active (v2.11) worker
    ck('mixed: a plain reload still runs one consistent version', first_ready(p) == 'ready'
       and 'sw09-newer-marker' not in p.evaluate("fetch('js/basketball/core/themes.js').then(r => r.text())"))
    activate_waiting(p)
    controlled(p)
    ck('mixed: after Reload the newer build loads first time', first_ready(p) == 'ready')
    ck('mixed: the newer module is served now', 'sw09-newer-marker' in p.evaluate("fetch('js/basketball/core/themes.js').then(r => r.text())"))
    keys = p.evaluate('caches.keys()')
    ck('mixed: v2.12 caches cleaned up', all(k.startswith('fr-v2.14.0') for k in keys if k.startswith('fr-')), keys)
    ck('mixed: stats and prefs survive both updates', p.evaluate("localStorage.getItem('fr_state_hoopStats')") == stats_v11
       and p.evaluate('window.__hoop.prefs.theme') == 'night')
    ck('upgrade: no unexpected console errors', errs(p) == [], errs(p))
    ck('upgrade: zero reminder POSTs from game play', len(p.stub.prompts) == 0)
    ctx.close()


def main():
    shutil.rmtree(WORK, ignore_errors=True)
    os.makedirs(WORK)
    try:
        old_web = export_head_web(os.path.join(WORK, 'old'))
        newer_web = newer_copy(os.path.join(WORK, 'newer'))
        srv = serve()
        with sync_playwright() as pw:
            br = pw.chromium.launch(channel='chrome')
            for fn in (lambda: s_install_and_reloads(br), lambda: s_offline(br), lambda: s_upgrade(br, old_web, newer_web)):
                try:
                    fn()
                except Exception as e:
                    ck('scenario crashed', False, repr(e)[:300])
            br.close()
        srv.shutdown()
    finally:
        shutil.rmtree(WORK, ignore_errors=True)
    print('\n================ %d passed, %d failed ================' % (len(T.PASS), len(T.FAIL)))
    for f in T.FAIL:
        print('  FAILED: ' + f)
    sys.exit(1 if T.FAIL else 0)


if __name__ == '__main__':
    main()
