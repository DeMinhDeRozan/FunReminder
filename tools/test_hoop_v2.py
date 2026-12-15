#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""FunReminder Basketball V2 Phase 03: Classic 2D court on the shared core, through the normal browser entry.

Same harness as test_ban_hoop.py (local http.server over web/, POST /reminder and GET /check stubbed and
counted, headless Chrome via Playwright channel='chrome'). No real API is ever called.
Run: python tools/test_hoop_v2.py
"""
import json, math, re, sys, os
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import test_ban_hoop as T
# the shooter's ?v= is the shot manifest's asset.urlVersion (tools/basketball/shots.json)
SHOOTER_URL_VERSION = json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'basketball', 'shots.json'), encoding='utf-8'))['asset']['urlVersion']
from playwright.sync_api import sync_playwright

ck, Stub, goto = T.ck, T.Stub, T.goto
UNFOLD = "(s) => { const e = document.querySelector(s), p = e && e.closest('.h3-panel.collapsed'); if (p) p.querySelector('.h3-row-top button:nth-child(3)').click(); return !!p; }"
REFOLD = "() => { const p = document.querySelector('#hoop3dScreen .h3-panel'); if (p && !p.classList.contains('collapsed')) p.querySelector('.h3-row-top button:nth-child(3)').click(); }"


def new_page(ctx, stub, **kw):
    # Phase 12: on small screens the 3D panel starts folded; a player opens "Controls" before picking, so do the tests
    page = T.new_page(ctx, stub, **kw)
    sel = page.select_option
    def select_option(selector, *a, **k):
        try: opened = page.evaluate(UNFOLD, selector)
        except Exception: opened = False
        out = sel(selector, *a, **k)
        if opened:                                    # fold it again, as a player would, so it does not cover the ball
            try: page.evaluate(REFOLD)
            except Exception: pass
        return out
    page.select_option = select_option
    return page
TEXT = 'remind me in 10 mins to drink water'
CLASSIC_IDS = ['ft', 'mid_range', 'three_top', 'logo', 'full_court']


def screen_of(page, pt):
    return page.evaluate("""([x, y]) => { const l = window.__hoop.layout(), r = (window.__hoop.canvas || document.getElementById('hoopCanvas')).getBoundingClientRect();
        return { x: r.left + x * (r.width / l.W), y: r.top + y * (r.height / l.H) }; }""", [pt['x'], pt['y']])


def drag(page, pull, steps=6, release=True):
    """press on the ball where it lies, pull by `pull` (canvas px), let go"""
    a = screen_of(page, page.evaluate('window.__hoop.anchor()'))
    page.mouse.move(a['x'], a['y'])
    page.mouse.down()
    for k in range(1, steps + 1):
        page.mouse.move(a['x'] + pull['x'] * k / steps, a['y'] + pull['y'] * k / steps)
        page.wait_for_timeout(12)
    if release:
        page.mouse.up()


def is3d(page):
    return page.evaluate("window.__hoop.renderer") == '3d'


# Phase 19: Immersive 3D shoots with Space (hold, let go in the green), not with a pull. A timed shot from the page
# with the court's own press / release stamps (deterministic: the timing is measured from the stamps, the motion
# runs on the real loop); offset_ms from the ideal release
TIMED_3D = """(off) => new Promise(res => { const c = window.__hoop.court3d, t0 = performance.now();
    if (!c.pressShot(t0, { from: 'debug' })) return res(false);     // (debug: the overcharge follows the game clock, so a slow
                                                                      //  headless frame cannot overcharge a press the test lets go on time)
    const a = c.attempt; if (!a || a.prank) return res(!!a);
    const tUp = a.tIdeal * 1000 + off;
    setTimeout(() => { c.releaseShot(t0 + tUp); res(true); }, Math.max(0, tUp - 40)); })"""


def timed3d(page, offset_ms=0):
    try: page.wait_for_function("window.__hoop.court3d && window.__hoop.court3d.playerInfo().ready", timeout=15000)
    except Exception: pass
    ok = page.evaluate(TIMED_3D, offset_ms)
    if not ok: print('   [debug] timed3d refused:', page.evaluate('window.__hoop.state'), page.evaluate('window.__hoop.court3d.inputLog.slice(-3)'))
    return ok


def perfect(page):
    if is3d(page): return timed3d(page, 0)
    drag(page, page.evaluate('window.__hoop.perfectPull()'))


def weak(page):
    if is3d(page): return timed3d(page, -450)      # Phase 19: far too early = a short, flat miss
    # a short, soft pull: ~27% of the full pull, whatever the stage size (the say row above the stage made it shorter)
    k = page.evaluate('window.__hoop.layout().maxPull') / 144.0
    drag(page, {'x': 30 * k, 'y': 26 * k}, steps=4)


def wait_posts(page, stub, n, ms=15000):
    """Phase 19: wait (up to ms) until the stub has seen n POSTs (a timed 3D shot + the celebration take longer in
    headless software GL than the old instant pull)"""
    t = 0
    while len(stub.prompts) < n and t < ms:
        page.wait_for_timeout(200); t += 200
    page.wait_for_timeout(400)


def wait_state(page, states, ms=6000):
    page.wait_for_function('(s) => s.includes(window.__hoop.state)', arg=states, timeout=ms)


def arm(page, text=TEXT):
    page.fill('#userInput', text)
    page.click('#sendBtn')
    page.wait_for_timeout(150)


def errors(page):
    return [e for e in page.errs if not T.IGNORABLE.search(e)]


def track_requests(page):
    urls = []
    page.on('request', lambda r: urls.append(r.url))
    return urls


# ------------------------------------------------------------------ scenarios
def s_miss_retry_make(ctx):
    print('\n(1) miss -> back on the selected spot (Phase 16) -> make: exactly 1 POST, keyed to one arm')
    stub = Stub(); page = new_page(ctx, stub); urls = track_requests(page); goto(page)
    # Phase 11: the Classic graph has 24 modules now; on the single-threaded test server the mount can land after goto's 450 ms
    ok_mount = True
    try:
        page.wait_for_function('window.__hoop && window.__hoop.mounted === true', timeout=5000)
    except Exception:
        ok_mount = False
    ck('court mounted on load, Classic core loaded', ok_mount and page.evaluate('window.__hoop.mounted') is True)
    arm(page)
    a0 = page.evaluate('window.__hoop.armId')
    ck('armed, nothing posted', page.evaluate('window.__hoop.armed') is True and len(stub.prompts) == 0)
    weak(page)
    wait_state(page, ['aim'])
    rack = page.evaluate("""() => { const l = window.__hoop.layout(), a = window.__hoop.anchor(); return Math.hypot(a.x - l.S.x, a.y - l.S.y); }""")
    ck('the miss posted nothing and kept the same arm (%d)' % a0, len(stub.prompts) == 0 and page.evaluate('window.__hoop.armId') == a0
       and page.evaluate('window.__hoop.armed') is True)
    ck('Phase 16: after the miss the ball is back on the selected spot (%.1f px), not where it stopped' % rack, rack < 0.5, rack)
    ck('... and the line says so', 'Back on your spot' in page.inner_text('#hoopStatus') if page.locator('#hoopStatus').count() else True)
    perfect(page)                                     # from the selected spot
    page.wait_for_timeout(3600)
    ck('retry from the spot scored and sent exactly 1 POST', len(stub.prompts) == 1, len(stub.prompts))
    if stub.prompts:
        ck('task_input is the armed text', stub.prompts[0].get('task_input') == TEXT, stub.prompts[0])
    ck('submissions counter = 1, disarmed', page.evaluate('window.__hoop.submissions') == 1 and page.evaluate('window.__hoop.armed') is False)
    bad = [u for u in urls if T.re.search(r'three\.(module|core)|render3d|/vendor/|\.wasm', u, T.re.I)]   # Phase 11: not three_throw.wav
    ck('Classic loaded no Three.js / 3D asset (%d requests seen)' % len(urls), not bad, bad[:3])
    ck('no unexpected console errors (1)', not errors(page), errors(page)[:3])
    page.close()


def s_make_then_save(ctx):
    print('\n(2) make followed immediately by "Just save it" (and double clicks, Enter): 1 POST')
    stub = Stub(); page = new_page(ctx, stub); goto(page)
    arm(page)
    page.click('#hoopShoot')
    page.wait_for_function('window.__hoop.celebrationPending === true', timeout=5000)
    page.click('#hoopSkip', force=True); page.click('#hoopSkip', force=True)
    page.wait_for_timeout(100)
    page.keyboard.press('Enter')
    page.wait_for_timeout(1800)                       # past the celebration delay
    ck('make + immediate Just save it + repeats: exactly 1 POST', len(stub.prompts) == 1, len(stub.prompts))
    ck('celebration callback found the arm gone (no second send)', page.evaluate('window.__hoop.submissions') == 1)
    # repeated OK while armed sends nothing
    arm(page, 'tomorrow 9am team meeting')
    page.fill('#userInput', 'second text'); page.click('#sendBtn'); page.click('#sendBtn')
    ck('repeated OK while armed: still 1 POST, still armed', len(stub.prompts) == 1 and page.evaluate('window.__hoop.armed') is True)
    page.click('#hoopSkip'); page.click('#hoopSkip', force=True)
    page.wait_for_timeout(300)
    ck('Just save it twice: exactly 1 more POST (2)', len(stub.prompts) == 2, len(stub.prompts))
    page.close()


def s_ban_or_mode_during_celebration(ctx):
    print('\n(3) ban / mode switch / edit during the celebration delay: 0 POST, text preserved')
    for what in ('ban', 'mode', 'edit'):
        stub = Stub(); page = new_page(ctx, stub); goto(page)
        arm(page)
        page.click('#hoopShoot')
        page.wait_for_function('window.__hoop.celebrationPending === true', timeout=5000)
        if what == 'ban':
            stub.set_temp(600)
            page.evaluate("window.__ban.apply({ active: true, permanent: false, until: 0, retry_after: 600 })")
        elif what == 'mode':
            page.click('#hoopBtn')
        else:
            page.click('#hoopEdit')
        page.wait_for_timeout(1800)
        ck('%s during the celebration: 0 POST' % what, len(stub.prompts) == 0, len(stub.prompts))
        ck('%s: the text is back in the box' % what, page.input_value('#userInput') == TEXT, page.input_value('#userInput'))
        ck('%s: disarmed, no callback pending' % what, page.evaluate('window.__hoop.armed') is False
           and page.evaluate('window.__hoop.celebrationPending') is False)
        if what == 'ban':
            ck('ban: free play now', page.evaluate('window.__hoop.free') is True)
        if what == 'mode':
            ck('mode off: court disposed, 0 listeners, loop stopped', page.evaluate('window.__hoop.mounted') is False
               and page.evaluate('window.__hoop.listeners') == 0 and page.evaluate('window.__hoop.looping') is False)
        page.close()


def s_banned_free_play(ctx):
    print('\n(4) banned free play: makes, misses, Shoot for me, Space: 0 POST')
    stub = Stub(); stub.set_temp(1800); page = new_page(ctx, stub); goto(page)
    ck('free play', page.evaluate('window.__hoop.free') is True)
    perfect(page); page.wait_for_timeout(2300)
    for _ in range(3):
        weak(page); wait_state(page, ['aim'])
    page.click('#hoopShoot'); page.wait_for_timeout(2600)
    page.focus('#hoopStage'); page.keyboard.press('Space'); page.wait_for_timeout(2600)
    ck('free play: 0 POST, 0 submissions', len(stub.prompts) == 0 and page.evaluate('window.__hoop.submissions') == 0, len(stub.prompts))
    ck('no unexpected console errors (4)', not errors(page), errors(page)[:3])
    page.close()


def s_reduced(ctx):
    print('\n(5) reduced motion: Confirm and save (repeated) = 1 POST, nothing to drag')
    stub = Stub(); page = new_page(ctx, stub, reduced=True); goto(page)
    arm(page)
    ck('Confirm and save offered', page.inner_text('#hoopSkip') == 'Confirm and save')
    ck('Shoot for me hidden, pickers hidden', not page.locator('#hoopShoot').is_visible() and not page.locator('#hoopOpts').is_visible())
    page.click('#hoopSkip'); page.click('#hoopSkip', force=True); page.keyboard.press('Enter')
    page.wait_for_timeout(400)
    ck('reduced confirmation: exactly 1 POST', len(stub.prompts) == 1, len(stub.prompts))
    page.close()


def s_pointercancel(ctx):
    print('\n(6) pointercancel mid-drag: ball back on its anchor, next drag fine')
    stub = Stub(); page = new_page(ctx, stub); goto(page)
    arm(page)
    weak(page); wait_state(page, ['aim'])             # anchor is now the rest point, not the spot
    a0 = page.evaluate('window.__hoop.anchor()')
    drag(page, {'x': -60, 'y': 50}, release=False)
    ck('dragging', page.evaluate('window.__hoop.state') == 'drag')
    page.evaluate("""() => { const c = document.getElementById('hoopCanvas');
        c.dispatchEvent(new PointerEvent('pointercancel', { pointerId: 1, bubbles: true })); }""")
    page.wait_for_timeout(60)
    a1 = page.evaluate('window.__hoop.anchor()'); b = page.evaluate('({x: window.__hoop.ball.x, y: window.__hoop.ball.y})')
    ck('state aim, anchor unchanged, ball drawn on the anchor', page.evaluate('window.__hoop.state') == 'aim'
       and abs(a1['x'] - a0['x']) < 0.5 and abs(b['x'] - a0['x']) < 0.5 and abs(b['y'] - a0['y']) < 0.5, (a0, a1, b))
    page.mouse.up()
    ck('cancel posted nothing', len(stub.prompts) == 0)
    perfect(page); page.wait_for_timeout(3600)
    ck('next drag still scores: 1 POST', len(stub.prompts) == 1, len(stub.prompts))
    page.close()


def s_open_close(ctx):
    print('\n(7) repeated court open/close: listeners cleaned up, loop stopped, chat still works')
    stub = Stub(); page = new_page(ctx, stub); goto(page)
    n_open = page.evaluate('window.__hoop.listeners')
    counts = []
    for _ in range(8):
        page.click('#hoopBtn'); page.wait_for_timeout(30)
        counts.append((page.evaluate('window.__hoop.listeners'), page.evaluate('window.__hoop.mounted')))
        page.click('#hoopBtn'); page.wait_for_timeout(30)
        counts.append((page.evaluate('window.__hoop.listeners'), page.evaluate('window.__hoop.mounted')))
    ck('closed = 0 listeners, open = %d every time' % n_open,
       all(c == ((0, False) if i % 2 == 0 else (n_open, True)) for i, c in enumerate(counts)) and n_open > 0, counts[:4])
    arm(page); perfect(page); page.wait_for_timeout(3600)
    ck('after 8 reopen cycles a make sends exactly 1 POST', len(stub.prompts) == 1, len(stub.prompts))
    page.click('#hoopBtn'); page.wait_for_timeout(100)
    ck('court off: loop stopped', page.evaluate('window.__hoop.looping') is False and page.evaluate('window.__hoop.on') is False)
    page.fill('#userInput', 'plain chat after the court')
    page.click('#sendBtn'); page.wait_for_timeout(500)
    ck('ordinary chat still sends (2nd POST, plain text)', len(stub.prompts) == 2
       and stub.prompts[-1].get('task_input') == 'plain chat after the court', [p.get('task_input') for p in stub.prompts])
    ck('no unexpected console errors (7)', not errors(page), errors(page)[:3])
    page.close()


def s_resize_hidden(ctx):
    print('\n(8) resize and a hidden tab during the flight keep the same shot')
    stub = Stub(); page = new_page(ctx, stub); goto(page)
    arm(page)
    page.click('#hoopShoot'); page.wait_for_timeout(350)
    rid = page.evaluate('window.__hoop.releaseId')
    page.set_viewport_size({'width': 390, 'height': 844}); page.wait_for_timeout(150)
    page.set_viewport_size({'width': 1100, 'height': 700})
    page.wait_for_timeout(2600)
    ck('resized twice mid-flight: same release, still a make, 1 POST', page.evaluate('window.__hoop.releaseId') in (rid, -1)
       and len(stub.prompts) == 1, [len(stub.prompts)])
    arm(page, 'second'); page.click('#hoopShoot'); page.wait_for_timeout(200)
    page.evaluate("""() => { Object.defineProperty(document, 'hidden', { get: () => true, configurable: true });
        document.dispatchEvent(new Event('visibilitychange')); }""")
    page.wait_for_timeout(80)
    ck('hidden: loop stopped', page.evaluate('window.__hoop.looping') is False)
    page.wait_for_timeout(2500)
    ck('hidden: the shot did not advance (no POST yet)', len(stub.prompts) == 1)
    page.evaluate("""() => { Object.defineProperty(document, 'hidden', { get: () => false, configurable: true });
        document.dispatchEvent(new Event('visibilitychange')); }""")
    page.wait_for_timeout(120)
    ck('visible again: loop resumed mid-flight (state %s)' % page.evaluate('window.__hoop.state'),
       page.evaluate('window.__hoop.state') == 'fly' and page.evaluate('window.__hoop.looping') is True)
    page.wait_for_timeout(3000)
    ck('resumed flight completed: 2 POST', len(stub.prompts) == 2, len(stub.prompts))
    page.close()


def s_positions_levels_touch(ctx):
    print('\n(9) positions, levels, aim correction (Phase 13: Easy/Normal/Hard, never Realistic), keyboard, touch drag')
    stub = Stub(); page = new_page(ctx, stub); goto(page)
    opts = page.evaluate("[...document.querySelectorAll('#hoopPos option')].map(o => o.value)")
    names = page.evaluate("[...document.querySelectorAll('#hoopPos option')].map(o => o.textContent)")
    ck('Classic offers exactly five spots, in order', opts == CLASSIC_IDS and names == ['Free Throw', 'Two-Pointer', 'Three-Pointer', 'Logo', 'Full Court'], [opts, names])
    ck('Normal is the default level, aim correction offered, unchecked by default', page.input_value('#hoopLevel') == 'normal'
       and page.locator('#hoopAssist').is_visible() and not page.is_checked('#hoopAssist'))
    page.select_option('#hoopLevel', 'easy')
    ck('Easy shows aim correction, unchecked by default', page.locator('#hoopAssist').is_visible() and not page.is_checked('#hoopAssist'))
    page.select_option('#hoopLevel', 'realistic')
    ck('Realistic hides it again', not page.locator('#hoopAssist').is_visible())
    arm(page)
    before = page.evaluate('window.__hoop.previewStats.computed')
    drag(page, page.evaluate('window.__hoop.perfectPull()'), release=False); page.wait_for_timeout(80)
    ck('Realistic: no preview is computed while dragging', page.evaluate('window.__hoop.previewStats.computed') == before)
    page.mouse.up(); page.wait_for_timeout(3600)
    ck('Realistic perfect pull still scores: 1 POST', len(stub.prompts) == 1, len(stub.prompts))
    page.select_option('#hoopLevel', 'normal')
    for pid in ('mid_range', 'logo', 'full_court'):
        page.select_option('#hoopPos', pid); page.wait_for_timeout(60)
        arm(page, 'shot from ' + pid)
        drag(page, page.evaluate('window.__hoop.perfectPull()'), release=False)
        page.wait_for_timeout(80)
        st = page.evaluate('window.__hoop.previewStats')
        page.wait_for_timeout(80)
        st2 = page.evaluate('window.__hoop.previewStats')
        page.mouse.up()
        page.wait_for_timeout(5200 if pid == 'full_court' else 4200)
        ck('%s: perfect pull scores and sends (%d POST); preview cached while still (%d hits)' % (pid, len(stub.prompts), st2['hits'] - st['hits']),
           stub.prompts and stub.prompts[-1].get('task_input') == 'shot from ' + pid and st2['hits'] > st['hits'], len(stub.prompts))
    page.select_option('#hoopPos', 'ft')
    arm(page, 'keyboard shot'); page.focus('#hoopStage'); page.keyboard.press('Space'); page.wait_for_timeout(3200)
    ck('Space = Shoot for me: 1 more POST', stub.prompts[-1].get('task_input') == 'keyboard shot', len(stub.prompts))
    n = len(stub.prompts)
    page.close()
    # touch: a CDP touch drag produces pointer events of type touch
    tctx = ctx.browser.new_context(viewport={'width': 390, 'height': 844}, has_touch=True, is_mobile=True)
    stub2 = Stub(); p2 = new_page(tctx, stub2); goto(p2)
    arm(p2)
    a = screen_of(p2, p2.evaluate('window.__hoop.anchor()')); pull = p2.evaluate('window.__hoop.perfectPull()')
    cdp = tctx.new_cdp_session(p2)
    cdp.send('Input.dispatchTouchEvent', {'type': 'touchStart', 'touchPoints': [{'x': a['x'], 'y': a['y']}]})
    for k in range(1, 7):
        cdp.send('Input.dispatchTouchEvent', {'type': 'touchMove', 'touchPoints': [{'x': a['x'] + pull['x'] * k / 6, 'y': a['y'] + pull['y'] * k / 6}]})
    cdp.send('Input.dispatchTouchEvent', {'type': 'touchEnd', 'touchPoints': []})
    p2.wait_for_timeout(3600)
    ck('touch drag (390x844) scores and sends 1 POST', len(stub2.prompts) == 1, len(stub2.prompts))
    ck('no unexpected console errors (9)', not errors(p2), errors(p2)[:3])
    p2.close(); tctx.close()



# ------------------------------------------------------------------ Phase 03 follow-up regressions
MODULE = '**/js/basketball/classic/hoopMode.js'
RAF_PROBE = """(() => { const req = window.requestAnimationFrame.bind(window), can = window.cancelAnimationFrame.bind(window);
  const live = new Map(); window.__raf = { calls: [], pending: () => [...live.values()].filter(n => n === 'frame').length };
  window.requestAnimationFrame = fn => { const id = req(ts => { live.delete(id); if (fn.name === 'frame') window.__raf.calls.push(ts); fn(ts); }); live.set(id, fn.name); return id; };
  window.cancelAnimationFrame = id => { live.delete(id); can(id); }; })();"""


def s_module_failure(ctx):
    print('\n(10) hoopMode.js request aborted: chat comes back, typed text kept, nothing auto-sent')
    # a) the request is held while the user types and presses OK, then aborted
    stub = Stub(); page = new_page(ctx, stub)
    held = []
    page.route(MODULE, lambda r: held.append(r))
    page.goto(T.BASE, wait_until='domcontentloaded')
    page.wait_for_function("typeof window.__hoopLoad === 'function'")
    page.wait_for_timeout(300)
    ck('module request pending, bridge says loading', len(held) == 1 and page.evaluate('window.__hoopLoad()') == 'loading')
    page.fill('#userInput', 'typed while loading'); page.click('#sendBtn', force=True); page.keyboard.press('Enter')
    page.evaluate('window.toggleHoopMode()')
    page.wait_for_timeout(200)
    ck('while loading: OK/Enter/toggle send nothing, text kept', len(stub.prompts) == 0 and page.input_value('#userInput') == 'typed while loading')
    held[0].abort()
    page.wait_for_function("window.__hoopLoad() === 'failed'")
    page.wait_for_timeout(500)
    ck('failure: 0 prompt POSTs, nothing replayed', len(stub.prompts) == 0, len(stub.prompts))
    ck('failure: text still in the box', page.input_value('#userInput') == 'typed while loading')
    ck('failure: chat log visible, court hidden, pill says unavailable',
       page.locator('#chatBox').is_visible() and not page.locator('#hoopCourt').is_visible()
       and 'unavailable' in page.inner_text('#hoopBtn'), page.inner_text('#hoopBtn'))
    ck('failure: Roo explains in the chat', "couldn't load" in page.inner_text('#chatBox'))
    page.click('#hoopBtn'); page.wait_for_timeout(200)
    ck('toggle after failure sends nothing', len(stub.prompts) == 0)
    page.click('#sendBtn'); page.wait_for_timeout(600)
    ck('next deliberate send: exactly 1 POST with the kept text', len(stub.prompts) == 1
       and stub.prompts[0].get('task_input') == 'typed while loading', [p.get('task_input') for p in stub.prompts])
    page.close()
    # b) banned + failed module: the page's own ban path, 0 POST
    stub2 = Stub(); stub2.set_temp(600); p2 = new_page(ctx, stub2)
    p2.route(MODULE, lambda r: r.abort()); goto(p2)
    p2.wait_for_function("window.__hoopLoad() === 'failed'")
    p2.fill('#userInput', 'let me out'); p2.click('#sendBtn'); p2.keyboard.press('Enter'); p2.wait_for_timeout(600)
    ck('banned + failed module: 0 prompt POSTs', len(stub2.prompts) == 0 and p2.evaluate('window.__ban.active') is True, len(stub2.prompts))
    p2.close()


def s_single_frame_owner(ctx):
    print('\n(11) one animation-frame owner: weak miss (back on the rack, Phase 16), then Shoot for me')
    stub = Stub(); page = new_page(ctx, stub); page.add_init_script(RAF_PROBE); goto(page)
    arm(page); weak(page); wait_state(page, ['aim'])
    off = page.evaluate("(() => { const l = window.__hoop.layout(), a = window.__hoop.anchor(); return Math.hypot(a.x - l.S.x, a.y - l.S.y); })()")
    ck('Phase 16: the weak miss is back on the rack (%.1f px)' % off, off < 0.5)
    rel0 = page.evaluate('window.__hoop.shots')
    page.evaluate('window.__raf.calls.length = 0')
    page.click('#hoopShoot')
    pend = []
    for _ in range(12):
        page.wait_for_timeout(120); pend.append(page.evaluate('window.__raf.pending()'))
    page.wait_for_timeout(1600)
    calls = page.evaluate('window.__raf.calls')
    dup = len(calls) - len(set(calls))
    ck('%d court callbacks, %d duplicate display timestamps' % (len(calls), dup), len(calls) > 30 and dup == 0, dup)
    ck('never more than 1 pending court frame (max %d)' % max(pend), max(pend) <= 1, pend)
    rel1 = page.evaluate('window.__hoop.shots')
    ck('exactly one shot from Shoot for me (lifecycle releases %d -> %d) and 1 POST' % (rel0, rel1),
       rel1 == rel0 + 1 and len(stub.prompts) == 1, len(stub.prompts))
    page.click('#hoopBtn'); page.wait_for_timeout(200)
    n = len(page.evaluate('window.__raf.calls')); page.wait_for_timeout(500)
    ck('after close: 0 pending court frames, no callback ran', page.evaluate('window.__raf.pending()') == 0
       and len(page.evaluate('window.__raf.calls')) == n)
    page.close()


def s_reduced_live(ctx):
    print('\n(12) reduced motion switched while the court is open (OS setting and Settings > Motion)')
    stub = Stub(); page = new_page(ctx, stub); goto(page)
    arm(page); a0 = page.evaluate('window.__hoop.armId')
    ck('motion watcher active while open', page.evaluate('window.__hoop.motionWatching') is True)
    # a) mid-flight
    page.click('#hoopShoot'); page.wait_for_timeout(300)
    ck('in flight', page.evaluate('window.__hoop.state') == 'fly')
    page.emulate_media(reduced_motion='reduce'); page.wait_for_timeout(2400)
    ck('reduce mid-flight: 0 POST, flight stopped, same arm, Confirm and save offered',
       len(stub.prompts) == 0 and page.evaluate('window.__hoop.state') == 'aim' and page.evaluate('window.__hoop.armId') == a0
       and page.evaluate('window.__hoop.armed') is True and page.inner_text('#hoopSkip') == 'Confirm and save'
       and page.evaluate("document.body.classList.contains('hoop-reduced')"), [len(stub.prompts), page.evaluate('window.__hoop.state')])
    # b) back on, then a pending celebration when reduction turns on
    page.emulate_media(reduced_motion='no-preference'); page.wait_for_timeout(150)
    ck('reduction off again without reopening: Just save it, Shoot for me back',
       page.inner_text('#hoopSkip') == 'Just save it' and page.locator('#hoopShoot').is_visible()
       and page.evaluate('window.__hoop.reduced') is False)
    page.click('#hoopShoot')
    page.wait_for_function('window.__hoop.celebrationPending === true', timeout=5000)
    page.emulate_media(reduced_motion='reduce'); page.wait_for_timeout(2000)
    ck('reduce during the celebration: timer cancelled, 0 POST, still armed (%d)' % a0,
       len(stub.prompts) == 0 and page.evaluate('window.__hoop.celebrationPending') is False
       and page.evaluate('window.__hoop.armId') == a0 and page.evaluate('window.__hoop.armed') is True)
    page.click('#hoopSkip'); page.click('#hoopSkip', force=True); page.keyboard.press('Enter'); page.wait_for_timeout(500)
    ck('explicit confirmation x2 + Enter: exactly 1 POST with the text', len(stub.prompts) == 1
       and stub.prompts[0].get('task_input') == TEXT, len(stub.prompts))
    # c) mid-drag, via the in-app Settings preference (OS = no preference)
    page.emulate_media(reduced_motion='no-preference'); page.wait_for_timeout(150)
    arm(page, 'drag then settings'); a1 = page.evaluate('window.__hoop.armId')
    drag(page, page.evaluate('window.__hoop.perfectPull()'), release=False)
    ck('dragging', page.evaluate('window.__hoop.state') == 'drag')
    page.evaluate("FR.store.setPreference('motion', 'reduced')"); page.wait_for_timeout(150)
    page.mouse.up(); page.wait_for_timeout(1800)
    ck('Settings > Motion = reduced mid-drag: drag dropped, no shot, 0 new POST, same arm',
       page.evaluate('window.__hoop.reduced') is True and page.evaluate('window.__hoop.state') == 'aim'
       and len(stub.prompts) == 1 and page.evaluate('window.__hoop.armId') == a1 and page.inner_text('#hoopSkip') == 'Confirm and save')
    page.evaluate("FR.store.setPreference('motion', 'system')"); page.wait_for_timeout(150)
    ck('Settings back to system: motion again', page.evaluate('window.__hoop.reduced') is False and page.inner_text('#hoopSkip') == 'Just save it')
    page.click('#hoopSkip'); page.wait_for_timeout(400)
    ck('then Just save it: 1 more POST (2)', len(stub.prompts) == 2, len(stub.prompts))
    page.click('#hoopBtn'); page.wait_for_timeout(100)
    ck('closing the court removes the motion watcher', page.evaluate('window.__hoop.motionWatching') is False)
    page.emulate_media(reduced_motion='reduce'); page.wait_for_timeout(100)
    ck('a change while closed does nothing', page.evaluate('window.__hoop.on') is False and len(stub.prompts) == 2)
    page.close()
    # d) banned free play: toggling reduction keeps 0 submissions
    stub2 = Stub(); stub2.set_temp(1800); p2 = new_page(ctx, stub2); goto(p2)
    p2.click('#hoopShoot'); p2.wait_for_timeout(300)
    p2.emulate_media(reduced_motion='reduce'); p2.wait_for_timeout(200)
    ck('free play + reduce: Have a go', p2.inner_text('#hoopShoot') == 'Have a go')
    for _ in range(4):
        p2.click('#hoopShoot'); p2.wait_for_timeout(60)
    p2.emulate_media(reduced_motion='no-preference'); p2.wait_for_timeout(200)
    ck('free play + motion back: Shoot for me', p2.inner_text('#hoopShoot') == 'Shoot for me')
    p2.click('#hoopShoot'); p2.wait_for_timeout(2600)
    ck('free play through both transitions: 0 POST, 0 submissions', len(stub2.prompts) == 0
       and p2.evaluate('window.__hoop.submissions') == 0, len(stub2.prompts))
    ck('no unexpected console errors (12)', not errors(p2), errors(p2)[:3])
    p2.close()

# ------------------------------------------------------------------ Phase 05: game modes (through the real picker)
def mode_of(page):
    return page.evaluate('window.__hoop.mode')


def pick_mode(page, m):
    page.select_option('#hoopMode', m)
    page.wait_for_timeout(120)


def wait_result(page, prev_release, ms=20000):     # Phase 19: headless software GL is slow with the player on screen
    """wait for the result of a release newer than prev_release, then return it"""
    # a newer result: release ids grow within one court; a different court (Phase 07) has its own id range
    page.wait_for_function('(r) => { const x = window.__hoop.lastResult; return !!x && x.releaseId !== r; }', arg=prev_release, timeout=ms)
    return page.evaluate('window.__hoop.lastResult')


def last_rel(page):
    r = page.evaluate('window.__hoop.lastResult')
    return r['releaseId'] if r else 0


def deliberate_reminder_make(page, stub, label):
    """switch back to Reminder through the picker, arm, make it: exactly one more POST"""
    before = len(stub.prompts)
    if mode_of(page) != 'reminder':
        pick_mode(page, 'reminder')
    arm(page, 'water the plants at 6pm')
    page.click('#hoopShoot')
    page.wait_for_timeout(3800)
    ck('%s: back in Reminder, a deliberate make sends exactly 1 POST' % label, len(stub.prompts) == before + 1, len(stub.prompts) - before)
    if len(stub.prompts) > before:
        ck('%s: that POST carries the armed text' % label, stub.prompts[-1].get('task_input') == 'water the plants at 6pm', stub.prompts[-1])


def s_modes_picker_free(ctx):
    print('\n(13) mode picker: default Reminder; Free Play has no text and unlimited attempts; 0 POST')
    stub = Stub(); page = new_page(ctx, stub); goto(page)
    opts = page.evaluate("[...document.querySelectorAll('#hoopMode option')].map(o => o.value)")
    ck('picker lists Reminder, Free Play, Challenge, Moving Hoop', opts == ['reminder', 'free', 'challenge', 'moving'], opts)
    ck('default Reminder, picker labelled and enabled', page.input_value('#hoopMode') == 'reminder' and mode_of(page) == 'reminder'
       and page.get_attribute('#hoopMode', 'aria-label') == 'Game mode' and page.is_enabled('#hoopMode'))
    page.focus('#hoopMode'); page.keyboard.press('ArrowDown'); page.wait_for_timeout(150)
    ck('keyboard reaches the picker (ArrowDown -> Free Play)', mode_of(page) == 'free', mode_of(page))
    ck('Free Play: ball live without any text, nothing armed', page.evaluate('window.__hoop.state') == 'aim'
       and page.evaluate('window.__hoop.armed') is False and page.input_value('#userInput') == '')
    ck('Free Play: Shoot for me enabled, Just save it / Edit hidden', page.is_enabled('#hoopShoot')
       and not page.locator('#hoopSkip').is_visible() and not page.locator('#hoopEdit').is_visible())
    shots0 = page.evaluate('window.__hoop.shots')
    for i in range(3):
        weak(page); wait_state(page, ['aim'], 9000)
    for i in range(3):
        page.click('#hoopShoot'); page.wait_for_timeout(200); wait_state(page, ['aim'], 9000)
    n = page.evaluate('window.__hoop.shots') - shots0
    ck('Free Play: 6 attempts in a row, no limit (%d)' % n, n == 6, n)
    page.fill('#userInput', 'this should stay here'); page.click('#sendBtn'); page.wait_for_timeout(200)
    ck('OK in Free Play keeps the words in the box and sends nothing', page.input_value('#userInput') == 'this should stay here'
       and len(stub.prompts) == 0 and page.evaluate('window.__hoop.armed') is False)
    ck('Free Play: 0 POST, 0 submissions', len(stub.prompts) == 0 and page.evaluate('window.__hoop.submissions') == 0, len(stub.prompts))
    page.fill('#userInput', '')
    deliberate_reminder_make(page, stub, 'free')
    ck('no unexpected console errors (13)', not errors(page), errors(page)[:3])
    page.close()


def s_modes_challenge(ctx):
    print('\n(14) Challenge: ten completed releases, points, cancelled shot ignored, final result, restart')
    stub = Stub(); page = new_page(ctx, stub); goto(page)
    pick_mode(page, 'challenge')
    ck('HUD shows shot 1 of 10, 0 pts; Restart visible', page.inner_text('#hoopHud') == 'Shot 1 of 10 · 0 pts'
       and page.locator('#hoopRestart').is_visible(), page.inner_text('#hoopHud'))
    page.click('#hoopShoot'); wait_result(page, 0); wait_state(page, ['aim'], 9000)
    weak(page); wait_state(page, ['aim'], 9000)
    r = page.evaluate('window.__hoop.round')
    ck('two completed releases counted (%d attempts, %d pts)' % (r['attempts'], r['score']), r['attempts'] == 2 and r['score'] >= 1, r)
    # a shot cancelled mid-flight by Restart round is never counted
    page.click('#hoopShoot'); wait_state(page, ['fly'])           # (a missed ball is fetched back to the spot first)
    ck('in flight', page.evaluate('window.__hoop.state') == 'fly')
    page.click('#hoopRestart'); page.wait_for_timeout(2500)
    r = page.evaluate('window.__hoop.round')
    ck('Restart mid-flight: fresh round, the cancelled shot counted nowhere', r['attempts'] == 0 and r['score'] == 0, r)
    kinds = []
    for i in range(10):
        prev = last_rel(page)
        if i % 3 == 2:
            weak(page)
        else:
            page.click('#hoopShoot')
        res = wait_result(page, prev)
        kinds.append((res['made'], res['points'], res['reason'], res.get('perfectSwish')))
        wait_state(page, ['aim', 'idle'], 9000)
        page.wait_for_timeout(80)
    r = page.evaluate('window.__hoop.round'); log = page.evaluate('window.__hoop.roundLog')
    expect = sum(p for m, p, _, _ in kinds if m)
    ck('10 attempts exactly, one per completed release (%s)' % [k[0] for k in kinds], r['attempts'] == 10 and len(log) == 10
       and len({x['releaseId'] for x in log}) == 10, r)
    ck('score = the position points of the makes (%d)' % r['score'], r['score'] == expect and r['makes'] == sum(1 for k in kinds if k[0]), [r, expect])
    ck('round over: HUD final, Shoot disabled, ball off the court', r['done'] is True
       and page.inner_text('#hoopHud') == 'Final: %d %s · %d/10 made' % (r['score'], 'pt' if r['score'] == 1 else 'pts', r['makes'])
       and not page.is_enabled('#hoopShoot') and page.evaluate('window.__hoop.state') == 'idle', page.inner_text('#hoopHud'))
    ck('final result announced, Play again offered', 'Round over' in page.inner_text('#hoopStatus')
       and page.inner_text('#hoopRestart') == 'Play again', page.inner_text('#hoopStatus'))
    page.focus('#hoopStage'); page.keyboard.press('Space'); page.wait_for_timeout(300)
    ck('Space after the round does nothing', page.evaluate('window.__hoop.round')['attempts'] == 10 and page.evaluate('window.__hoop.state') == 'idle')
    page.click('#hoopRestart'); page.wait_for_timeout(200)
    r2 = page.evaluate('window.__hoop.round')
    ck('Play again: new round, ball back, best kept in memory', r2['attempts'] == 0 and r2['best'] == r['score']
       and page.evaluate('window.__hoop.state') == 'aim' and page.inner_text('#hoopHud') == 'Shot 1 of 10 · 0 pts', r2)
    ck('Challenge: 0 POST', len(stub.prompts) == 0, len(stub.prompts))
    ck('round state itself is memory only; the only basketball key is the Phase 06 aggregate', page.evaluate(
        "Object.keys(localStorage).concat(Object.keys(sessionStorage)).filter(k => /challenge|round|hoop_mode_sel|hoopStats/i.test(k))") == ['fr_state_hoopStats'])
    deliberate_reminder_make(page, stub, 'challenge')
    ck('no unexpected console errors (14)', not errors(page), errors(page)[:3])
    page.close()


WAIT_PHASE = """async ([target, tol]) => {
    const h = window.__hoop;
    for (let i = 0; i < 600; i++) {
        const s = h.movingSolutions(), ph = ((s.t0 + s.fixedArrival) % s.period + s.period) % s.period;
        if (Math.abs(ph - target) < tol) return { id: h.shootVelocity(s.fixed), t0: s.t0, arrival: s.fixedArrival };
        await new Promise(r => requestAnimationFrame(r));
    }
    return null; }"""


def s_modes_moving(ctx):
    print('\n(15) Moving Hoop: visible motion, colliders follow, make at the displaced hoop, miss at the old spot, auto-shots')
    stub = Stub(); page = new_page(ctx, stub); goto(page)
    pick_mode(page, 'moving')
    a = page.evaluate('window.__hoop.hoopInfo()'); page.wait_for_timeout(500); b = page.evaluate('window.__hoop.hoopInfo()')
    ck('the hoop moves in Classic (rim drawn at %.0f -> %.0f px)' % (a['rimX'], b['rimX']), a['moving'] and b['time'] > a['time']
       and abs(a['rimX'] - b['rimX']) > 2 and page.evaluate('window.__hoop.looping') is True, [a['time'], b['time']])
    ok = all(abs(b['rimCentre'][k] - (a['rimCentre'][k] - a['offset'][k] + b['offset'][k])) < 1e-9 for k in ('x', 'z'))
    ck('rim, net and board colliders follow the drawn offset', ok and abs(b['netCentre']['x'] - b['rimCentre']['x']) < 1e-9
       and abs((b['boardMinX'] - a['boardMinX']) - (b['offset']['x'] - a['offset']['x'])) < 1e-9, [a['offset'], b['offset']])
    # make at the displaced hoop (solved against its future poses), from the real court
    res = None
    for _ in range(3):
        sol = page.evaluate("""() => { const h = window.__hoop, s = h.movingSolutions(); return s.moving ? { id: h.shootVelocity(s.moving), off: s.offset } : null; }""")
        res = wait_result(page, sol['id'] - 1) if sol else None
        if res and abs(sol['off']['x']) + abs(sol['off']['z']) > 0.2:
            break
        wait_state(page, ['aim'], 9000)
    ck('make at the displaced hoop (%.2f m from home)' % (abs(sol['off']['x']) + abs(sol['off']['z'])), res and res['made'] is True, res)
    wait_state(page, ['aim'], 9000)
    # the fixed-hoop make, released so that it arrives when the hoop is 0.5 m away from the shooter: a miss
    prev = last_rel(page)
    shot = page.evaluate(WAIT_PHASE, [3.75, 0.05])
    res = wait_result(page, prev) if shot else None
    ck('the old aim misses the moved hoop (arrival phase 3.75 s, hoop at -0.5 m)', bool(shot) and res and res['made'] is False, res)
    wait_state(page, ['aim'], 9000)
    made = 0
    for i in range(3):
        prev = last_rel(page)
        page.click('#hoopShoot'); res = wait_result(page, prev); made += 1 if res['made'] else 0
        wait_state(page, ['aim'], 9000); page.wait_for_timeout(300 + 400 * i)
    ck('Shoot for me replays the future poses: %d/3 made' % made, made == 3, made)
    # preview follows the hoop: recomputed while the hoop moves under a held drag
    c0 = page.evaluate('window.__hoop.previewStats.computed')
    drag(page, page.evaluate('window.__hoop.perfectPull()'), release=False); page.wait_for_timeout(400)
    c1 = page.evaluate('window.__hoop.previewStats.computed')
    page.mouse.up(); wait_result(page, last_rel(page)); wait_state(page, ['aim'], 9000)
    ck('preview recomputed against the moving hoop during a held drag (%d paths)' % (c1 - c0), c1 - c0 >= 5, c1 - c0)
    ck('Moving Hoop: 0 POST', len(stub.prompts) == 0, len(stub.prompts))
    pick_mode(page, 'free')
    i2 = page.evaluate('window.__hoop.hoopInfo()')
    ck('leaving Moving Hoop puts the basket home, at rest', i2['moving'] is False and abs(i2['offset']['x']) < 1e-12
       and i2['rimVelocity']['x'] == 0 and i2['rimVelocity']['z'] == 0, i2)
    deliberate_reminder_make(page, stub, 'moving')
    ck('no unexpected console errors (15)', not errors(page), errors(page)[:3])
    page.close()


def s_modes_switches(ctx):
    print('\n(16) mode switches mid-flight, mid-drag and during the celebration: 0 POST, text back, pointer released')
    stub = Stub(); page = new_page(ctx, stub); goto(page)
    # a) reminder armed, mid-flight -> Free Play
    arm(page); shots = page.evaluate('window.__hoop.shots')
    page.click('#hoopShoot'); page.wait_for_timeout(250)
    ck('armed reminder in flight', page.evaluate('window.__hoop.state') == 'fly')
    pick_mode(page, 'free'); page.wait_for_timeout(2200)
    ck('mid-flight switch: 0 POST, text back in the box for editing, nothing armed', len(stub.prompts) == 0
       and page.input_value('#userInput') == TEXT and page.evaluate('window.__hoop.armed') is False, page.input_value('#userInput'))
    ck('the cancelled flight produced no result for the new mode', page.evaluate('window.__hoop.lastResult') is None
       and page.evaluate('window.__hoop.state') == 'aim')
    # b) celebration pending -> Challenge
    pick_mode(page, 'reminder'); arm(page)
    page.click('#hoopShoot')
    page.wait_for_function('window.__hoop.celebrationPending === true', timeout=6000)
    pick_mode(page, 'challenge'); page.wait_for_timeout(1800)
    ck('switch during the celebration: callback cancelled, 0 POST, text back', len(stub.prompts) == 0
       and page.evaluate('window.__hoop.celebrationPending') is False and page.input_value('#userInput') == TEXT)
    ck('the reminder make is not a Challenge attempt', page.evaluate('window.__hoop.round')['attempts'] == 0)
    # c) Challenge mid-flight -> Moving Hoop -> back: nothing counted
    page.fill('#userInput', '')
    page.click('#hoopShoot'); page.wait_for_timeout(250)
    pick_mode(page, 'moving'); page.wait_for_timeout(300)
    pick_mode(page, 'challenge'); page.wait_for_timeout(300)
    ck('Challenge shot cancelled by a switch is not counted', page.evaluate('window.__hoop.round')['attempts'] == 0)
    # d) mid-drag: pointer capture released, no shot on mouse up
    shots = page.evaluate('window.__hoop.shots')
    drag(page, page.evaluate('window.__hoop.perfectPull()'), release=False)
    ck('dragging with pointer capture', page.evaluate('window.__hoop.state') == 'drag'
       and page.evaluate("document.getElementById('hoopCanvas').hasPointerCapture(1)") is True)
    page.evaluate("() => { const s = document.getElementById('hoopMode'); s.value = 'free'; s.dispatchEvent(new Event('change')); }")
    page.wait_for_timeout(100)
    cap = page.evaluate("document.getElementById('hoopCanvas').hasPointerCapture(1)")
    page.mouse.up(); page.wait_for_timeout(600)
    ck('switch mid-drag: capture released, drag dropped, no shot on release', cap is False and page.evaluate('window.__hoop.state') == 'aim'
       and page.evaluate('window.__hoop.shots') == shots, [cap, page.evaluate('window.__hoop.state')])
    ck('all switches: 0 POST', len(stub.prompts) == 0, len(stub.prompts))
    page.fill('#userInput', '')
    deliberate_reminder_make(page, stub, 'switches')
    ck('no unexpected console errors (16)', not errors(page), errors(page)[:3])
    page.close()


def s_modes_ban(ctx):
    print('\n(17) a ban overrides the picked mode; free play stays under the host guards')
    stub = Stub(); page = new_page(ctx, stub); goto(page)
    pick_mode(page, 'moving'); page.click('#hoopShoot'); page.wait_for_timeout(250)
    stub.set_temp(600)
    page.evaluate("window.__ban.apply({ active: true, permanent: false, until: 0, retry_after: 600 })"); page.wait_for_timeout(300)
    info = page.evaluate('window.__hoop.hoopInfo()')
    ck('ban: free play, mode back to Reminder, picker disabled, hoop home', page.evaluate('window.__hoop.free') is True
       and mode_of(page) == 'reminder' and not page.is_enabled('#hoopMode') and info['moving'] is False, [mode_of(page), info['moving']])
    page.evaluate("() => { const s = document.getElementById('hoopMode'); s.value = 'challenge'; s.dispatchEvent(new Event('change')); }")
    page.wait_for_timeout(100)
    ck('a forced change event during the ban is refused', mode_of(page) == 'reminder' and page.input_value('#hoopMode') == 'reminder'
       and not page.locator('#hoopHud').is_visible())
    page.click('#hoopShoot'); page.wait_for_timeout(2600)
    ck('ban free play: 0 POST', len(stub.prompts) == 0, len(stub.prompts))
    stub.clear()
    page.evaluate("window.__ban.apply({ active: false })"); page.wait_for_timeout(300)
    ck('ban over: picker enabled, Reminder', page.is_enabled('#hoopMode') and mode_of(page) == 'reminder' and page.evaluate('window.__hoop.free') is False)
    deliberate_reminder_make(page, stub, 'ban')
    # Challenge in progress, then a ban: the round stops counting
    pick_mode(page, 'challenge'); page.click('#hoopShoot'); page.wait_for_timeout(250)
    stub.set_temp(600)
    page.evaluate("window.__ban.apply({ active: true, permanent: false, until: 0, retry_after: 600 })"); page.wait_for_timeout(2400)
    ck('ban mid Challenge flight: nothing counted, HUD hidden, 1 POST total', page.evaluate('window.__hoop.round')['attempts'] == 0
       and not page.locator('#hoopHud').is_visible() and len(stub.prompts) == 1, page.evaluate('window.__hoop.round'))
    ck('no unexpected console errors (17)', not errors(page), errors(page)[:3])
    page.close()


def reduced_run(ctx, mode, n):
    stub = Stub(); page = new_page(ctx, stub, reduced=True); goto(page)
    pick_mode(page, mode)
    out = []
    for i in range(n):
        prev = last_rel(page)
        page.click('#hoopShoot'); page.wait_for_timeout(60)
        r = page.evaluate('window.__hoop.lastResult')
        out.append((r['made'], r['kind'], r['points']) if r and r['releaseId'] > prev else None)
    return stub, page, out


def s_modes_reduced(ctx):
    print('\n(18) reduced motion in the game modes: deterministic attempts, no continuous motion, 0 POST')
    for mode, n in (('free', 6), ('challenge', 10), ('moving', 6)):
        stub, page, a = reduced_run(ctx, mode, n)
        ck('%s reduced: picker visible, Have a go offered, nothing to drag' % mode, page.locator('#hoopMode').is_visible()
           and page.inner_text('#hoopShoot') == 'Have a go' and page.evaluate('window.__hoop.reduced') is True)
        ck('%s reduced: every press is one resolved attempt (%s)' % (mode, [x and x[1] for x in a]), all(a) and len(a) == n)
        if mode == 'challenge':
            r = page.evaluate('window.__hoop.round')
            ck('challenge reduced: round of 10 completes, final result shown', r['done'] is True and r['attempts'] == 10
               and page.inner_text('#hoopHud').startswith('Final:') and not page.is_enabled('#hoopShoot'), r)
        if mode == 'moving':
            h1 = page.evaluate('window.__hoop.hoopInfo()'); page.wait_for_timeout(500); h2 = page.evaluate('window.__hoop.hoopInfo()')
            ck('moving reduced: the hoop does not animate between attempts, no loop running', h1['time'] == h2['time']
               and h1['rimX'] == h2['rimX'] and page.evaluate('window.__hoop.looping') is False, [h1['time'], h2['time']])
            ck('moving reduced: it stepped to a new phase per attempt (t = %.3f)' % h1['time'], abs(h1['time'] - 6 * 5 * 0.37) < 1e-6, h1['time'])
        page.wait_for_timeout(400)
        ck('%s reduced: no confetti / pulse left running' % mode, page.evaluate('window.__hoop.looping') is False)
        ck('%s reduced: 0 POST' % mode, len(stub.prompts) == 0, len(stub.prompts))
        page.close()
        stub2, page2, b = reduced_run(ctx, mode, n)
        ck('%s reduced: a fresh page gives the same attempt sequence (deterministic)' % mode, a == b, [a, b])
        if mode == 'free':
            pick_mode(page2, 'reminder'); arm(page2)
            page2.click('#hoopSkip'); page2.click('#hoopSkip', force=True); page2.wait_for_timeout(400)
            ck('reduced, back in Reminder: Confirm and save = exactly 1 POST', len(stub2.prompts) == 1, len(stub2.prompts))
        ck('no unexpected console errors (18 %s)' % mode, not errors(page2), errors(page2)[:3])
        page2.close()


LONG_SAY = ("Oi mate, this is a deliberately long line from Roo so that the commentary row has to wrap onto a second "
            "and maybe a third line on a small phone, and it still must not cover the backboard, the rim or the ball.")
LAYOUT = """() => { const r = id => document.getElementById(id).getBoundingClientRect();
    const say = r('hoopSay'), st = r('hoopStage'), cv = r('hoopCanvas'), l = window.__hoop.layout(), k = cv.height / l.H;
    return { sayTop: say.top, sayBottom: say.bottom, sayH: say.height, stageTop: st.top, stageH: st.height, canvasTop: cv.top,
             rimY: cv.top + l.rimY * k, ballY: cv.top + window.__hoop.anchor().y * k, boardTopY: cv.top + l.boardTop * k,
             scrollH: document.getElementById('hoopSay').scrollHeight, shown: document.getElementById('hoopSay').classList.contains('show') }; }"""


def s_layout_five_spots(ctx):
    print('\n(19) commentary row above the stage (desktop + small phone), wrapped text clear of board/rim/ball; five spots in every mode')
    for vp in ({'width': 1280, 'height': 900}, {'width': 375, 'height': 667}, {'width': 360, 'height': 640}):
        stub = Stub(); page = new_page(ctx, stub, viewport=vp); goto(page)
        tag = '%dx%d' % (vp['width'], vp['height'])
        ck('%s: hoopSay is outside the stage, before it' % tag, page.evaluate(
            "(() => { const s = document.getElementById('hoopSay'), st = document.getElementById('hoopStage'); return !st.contains(s) && s.parentElement === st.parentElement && !!(s.compareDocumentPosition(st) & Node.DOCUMENT_POSITION_FOLLOWING); })()"))
        before = page.evaluate(LAYOUT)
        page.evaluate("(t) => appendMessage(t, 'bot', null, false)", LONG_SAY); page.wait_for_timeout(400)
        L = page.evaluate(LAYOUT)
        ck('%s: the long line is shown and wraps (%d px of text in a %d px row)' % (tag, L['scrollH'], L['sayH']), L['shown'] and L['scrollH'] > 30)
        ck('%s: the row sits above the stage; rim, board top and ball are below it' % tag, L['sayBottom'] <= L['stageTop'] + 0.5
           and L['rimY'] > L['sayBottom'] and L['ballY'] > L['sayBottom'] and L['boardTopY'] > L['sayBottom'] and L['boardTopY'] >= L['canvasTop'] - 0.5,
           {k: round(v) if isinstance(v, (int, float)) and not isinstance(v, bool) else v for k, v in L.items()})
        ck('%s: a message appearing does not resize the stage' % tag, abs(L['stageH'] - before['stageH']) < 0.5 and abs(L['sayH'] - before['sayH']) < 0.5, [before['stageH'], L['stageH']])
        ck('%s: stage keeps room to drag (%d px tall)' % (tag, L['stageH']), L['stageH'] >= 150, L['stageH'])
        # resize, then a drag/release from the real pointer still lands on the ball and scores
        page.set_viewport_size({'width': vp['width'] - 40, 'height': vp['height'] - 60}); page.wait_for_timeout(300)
        arm(page)
        hit = page.evaluate("""() => { const a = window.__hoop.anchor(), r = document.getElementById('hoopCanvas').getBoundingClientRect(), l = window.__hoop.layout();
            const e = document.elementFromPoint(r.left + a.x * r.width / l.W, r.top + a.y * r.height / l.H); return e && e.id; }""")
        ck('%s: the loaded ball is in view and on top (hit: %s)' % (tag, hit), hit == 'hoopCanvas', hit)
        perfect(page); page.wait_for_timeout(3800)
        ck('%s: after a resize, drag + release scores (1 POST)' % tag, len(stub.prompts) == 1, len(stub.prompts))
        for m in ('reminder', 'free', 'challenge', 'moving'):
            pick_mode(page, m)
            opts = page.evaluate("[...document.querySelectorAll('#hoopPos option')].map(o => o.value)")
            ck('%s %s: exactly the five Classic spots' % (tag, m), opts == CLASSIC_IDS, opts)
        page.evaluate("window.__hoop.setPosition('three_corner_left')")
        ck('%s: an unsupported spot falls back to the free throw' % tag, page.input_value('#hoopPos') == 'ft')
        ck('no unexpected console errors (19 %s)' % tag, not errors(page), errors(page)[:3])
        page.close()


STORAGE = "(() => { const o = {}; for (const k of Object.keys(localStorage)) o[k] = localStorage.getItem(k); return o; })()"
RESULT_SOUNDS = ('swish', 'achievement')      # host sfx() names; Phase 11: the make's net sound comes from the shared audio module


def result_sounds(log):
    return [n for n in log if n in RESULT_SOUNDS]


def audio_played(page, since=0):
    """Phase 11: files started by the shared basketball audio module (window.__hoop.audio.played) since an index"""
    return [x for x in page.evaluate('window.__hoop.audio.played')[since:] if x.get('id')]


def audio_mark(page):
    return len(page.evaluate('window.__hoop.audio.played'))


def s_stats_records(ctx):
    print('\n(20) Phase 06 records: counted once, assisted apart, cancelled/ban/save not counted, reload, storage diff, sound, alarm priority')
    stub = Stub(); page = new_page(ctx, stub); goto(page)
    page.wait_for_timeout(300)
    store0 = page.evaluate(STORAGE)
    ck('no records yet: zero attempts handled', page.evaluate('window.__hoop.stats.total') == {'attempts': 0, 'makes': 0, 'pct': None})
    page.click('#hoopStatsBtn'); page.wait_for_timeout(100)
    ck('stats view opens outside the stage, five spots, "No shots yet"', page.locator('#hoopStats').is_visible()
       and page.evaluate("!document.getElementById('hoopStage').contains(document.getElementById('hoopStats'))")
       and page.locator('#hoopStats tbody tr').count() == 5 and 'No shots yet' in page.inner_text('#hoopStats'), page.inner_text('#hoopStats')[:80])
    pick_mode(page, 'free')
    # manual make, manual miss, assisted make; one result sound per result
    log0 = len(page.evaluate('window.__hoop.sfxLog')); a0 = audio_mark(page)
    prev = last_rel(page); perfect(page); r1 = wait_result(page, prev); wait_state(page, ['aim'], 9000)
    # Phase 11: the make's sound is the net sound of the real contacts (shared audio module), no host 'swish' any more
    snd1 = [x['id'] for x in audio_played(page, a0) if x['ballId'] == r1['releaseId'] and x['id'] in ('ball_swish', 'hit_rim_and_net', 'hit_board_and_net_then_bounce')] \
        + result_sounds(page.evaluate('window.__hoop.sfxLog')[log0:])
    prev = last_rel(page); weak(page); wait_result(page, prev); wait_state(page, ['aim'], 9000)
    # a shot cancelled by a mode switch, then the assisted make
    page.click('#hoopShoot'); wait_state(page, ['fly']); pick_mode(page, 'challenge'); pick_mode(page, 'free')
    prev = last_rel(page); page.click('#hoopShoot'); wait_result(page, prev); wait_state(page, ['aim'], 9000)
    row = page.evaluate('window.__hoop.stats.rows[0]')
    ck('manual make: exactly one result sound (%s)' % snd1, r1['made'] and len(snd1) == 1, snd1)
    ck('ft manual 1/2, assisted 1/1; the cancelled shot counted nowhere', [row['manual']['attempts'], row['manual']['makes'], row['assisted']['attempts'], row['assisted']['makes']] == [2, 1, 1, 1], row)
    ck('stats view updates live (50%)', '50%' in page.inner_text('#hoopStats'))
    # spot changed after release cannot reclassify the flight
    prev = last_rel(page); page.click('#hoopShoot'); wait_state(page, ['fly'])
    tagged = page.evaluate("window.__hoop.lastCount")
    page.evaluate("window.__hoop.setDifficulty('easy')")
    wait_result(page, prev); wait_state(page, ['aim'], 9000)
    ck('a result is counted against the spot bound at release', page.evaluate('window.__hoop.lastCount.tag.positionId') == 'ft'
       and page.evaluate('window.__hoop.lastCount.tag.assisted') is True)
    # muted: no sound requested at all
    page.evaluate("FR.store.setPreference('sound.enabled', false)")
    n = len(page.evaluate('window.__hoop.sfxLog')); a0 = audio_mark(page)
    prev = last_rel(page); page.click('#hoopShoot'); wait_result(page, prev); wait_state(page, ['aim'], 9000)
    ck('sound off in Settings: no sound requested for a make (host sfx and the audio module)', len(page.evaluate('window.__hoop.sfxLog')) == n
       and audio_played(page, a0) == [], audio_played(page, a0))
    page.evaluate("FR.store.setPreference('sound.enabled', true)")
    # streak milestone: assisted makes in a row -> one milestone line and one achievement for that result
    c = None
    for _ in range(10):
        n = len(page.evaluate('window.__hoop.sfxLog'))
        prev = last_rel(page); page.click('#hoopShoot'); wait_result(page, prev)
        c = page.evaluate('window.__hoop.lastCount')
        sounds = result_sounds(page.evaluate('window.__hoop.sfxLog')[n:])
        if c.get('milestone'):
            break
        wait_state(page, ['aim'], 9000)
    ck('streak milestone %d: Roo says it, the achievement plays once for it' % c['milestone'], c['milestone'] in (3, 5, 10)
       and ('in a row' in page.inner_text('#hoopSay') or 'straight' in page.inner_text('#hoopSay') or 'trot' in page.inner_text('#hoopSay') or "Streak's" in page.inner_text('#hoopSay'))
       and sounds == ['achievement'], [c, sounds, page.inner_text('#hoopSay')])
    wait_state(page, ['aim'], 9000)
    # a fired alarm keeps the say row
    page.evaluate("""() => { const d = document.createElement('div'); d.className = 'remind-alert'; const t = document.createElement('span'); t.className = 'alarm-task'; t.textContent = 'Drink water'; d.appendChild(t); document.getElementById('chatBox').appendChild(d); }""")
    page.wait_for_timeout(100)
    prev = last_rel(page); page.click('#hoopShoot'); wait_result(page, prev); page.wait_for_timeout(200)
    ck('alarm messages keep priority over gameplay commentary', page.inner_text('#hoopSay').startswith('Alarm: Drink water'), page.inner_text('#hoopSay'))
    wait_state(page, ['aim'], 9000)
    before = page.evaluate('window.__hoop.stats.total')
    store1 = page.evaluate(STORAGE)
    changed = sorted(k for k in set(store0) | set(store1) if store0.get(k) != store1.get(k))
    ck('game-mode play changed only the intended basketball key in localStorage (%s)' % changed, changed == ['fr_state_hoopStats'], changed)
    ck('stored aggregate is versioned and compact (%d bytes)' % len(store1['fr_state_hoopStats']), json.loads(store1['fr_state_hoopStats'])['v'] == 1
       and len(store1['fr_state_hoopStats']) < 600)
    # direct save: not a shot
    pick_mode(page, 'reminder'); arm(page); page.click('#hoopSkip'); page.wait_for_timeout(400)
    ck('Just save it: 1 POST and no record', len(stub.prompts) == 1 and page.evaluate('window.__hoop.stats.total') == before, len(stub.prompts))
    # deliberate Reminder make: counted (mode reminder) and exactly one more POST
    deliberate_reminder_make(page, stub, 'stats')
    ck('the Reminder make is a record too', page.evaluate('window.__hoop.stats.total.attempts') == before['attempts'] + 1
       and page.evaluate('window.__hoop.statsRaw.mode.reminder') == [1, 1])
    total = page.evaluate('window.__hoop.stats.total'); raw = page.evaluate('window.__hoop.statsRaw')
    page.reload(wait_until='load'); page.wait_for_timeout(600)
    ck('after reload: the same records', page.evaluate('window.__hoop.stats.total') == total and page.evaluate('window.__hoop.statsRaw') == raw,
       [page.evaluate('window.__hoop.stats.total'), total])
    page.click('#hoopStatsBtn'); page.wait_for_timeout(100)
    ck('after reload: the stats view shows them', ('%d/%d made' % (total['makes'], total['attempts'])) in page.inner_text('#hoopStats'), page.inner_text('#hoopStats')[:90])
    # ban free play: not recorded
    stub.set_temp(600)
    page.evaluate("window.__ban.apply({ active: true, permanent: false, until: 0, retry_after: 600 })"); page.wait_for_timeout(300)
    page.click('#hoopShoot'); page.wait_for_timeout(2600)
    ck('ban free play shots are not recorded', page.evaluate('window.__hoop.stats.total') == total and page.evaluate('window.__hoop.lastCount.status') == 'ineligible')
    ck('game modes + ban: still exactly 2 POSTs (the save + the deliberate make)', len(stub.prompts) == 2, len(stub.prompts))
    ck('no unexpected console errors (20)', not errors(page), errors(page)[:3])
    page.close()


def s_stats_challenge_reduced(ctx):
    print('\n(21) Phase 06: best completed Challenge stored; restart does not count; reduced motion; storage unavailable')
    stub = Stub(); page = new_page(ctx, stub, reduced=True); goto(page)
    pick_mode(page, 'challenge')
    for _ in range(4):
        page.click('#hoopShoot'); page.wait_for_timeout(60)
    page.click('#hoopRestart'); page.wait_for_timeout(100)
    ck('an abandoned round leaves no Challenge best', page.evaluate('window.__hoop.stats.challengeRounds') == 0)
    for _ in range(10):
        page.click('#hoopShoot'); page.wait_for_timeout(60)
    r = page.evaluate('window.__hoop.round'); v = page.evaluate('window.__hoop.stats')
    ck('completed round stored as the best (%d)' % r['score'], r['done'] and v['challengeBest'] == r['score'] and v['challengeRounds'] == 1, v)
    ck('reduced "Have a go" attempts are recorded as assisted', v['rows'][0]['assisted']['attempts'] == 14 and v['rows'][0]['manual']['attempts'] == 0, v['rows'][0])
    ck('a new best was announced', 'personal best' in page.inner_text('#hoopStatus').lower(), page.inner_text('#hoopStatus'))
    page.click('#hoopRestart'); page.wait_for_timeout(100)
    ck('Play again keeps the stored best', page.evaluate('window.__hoop.stats.challengeBest') == r['score'])
    page.reload(wait_until='load'); page.wait_for_timeout(600)
    ck('best Challenge score survives a reload', page.evaluate('window.__hoop.stats.challengeBest') == r['score'])
    ck('reduced challenge: 0 POST', len(stub.prompts) == 0)
    page.close()
    # storage unavailable: play goes on, records live in memory
    c2 = ctx.browser.new_context(viewport={'width': 1280, 'height': 900})      # own cookies: the app falls back to them
    stub2 = Stub(); p2 = new_page(c2, stub2)
    p2.add_init_script("(() => { const S = Storage.prototype; S.setItem = function () { throw new DOMException('blocked', 'SecurityError'); }; })()")
    goto(p2); pick_mode(p2, 'free')
    prev = last_rel(p2); p2.click('#hoopShoot'); wait_result(p2, prev)
    ck('storage unavailable: the shot is still recorded in memory', p2.evaluate('window.__hoop.stats.total.attempts') == 1)
    ck('no unexpected console errors (21)', not errors(p2), errors(p2)[:3])
    p2.close(); c2.close()
    # guest play
    c3 = ctx.browser.new_context(viewport={'width': 1280, 'height': 900})
    stub3 = Stub(); p3 = new_page(c3, stub3, signed_in=False); goto(p3)
    if p3.evaluate('!!window.__hoop'):
        if not p3.evaluate('window.__hoop.on'):
            p3.click('#hoopBtn'); p3.wait_for_timeout(200)
        pick_mode(p3, 'free'); prev = last_rel(p3); p3.click('#hoopShoot'); wait_result(p3, prev); p3.wait_for_timeout(200)
        got = [p3.evaluate('window.__hoop.stats.total.attempts'), p3.evaluate("localStorage.getItem('fr_state_hoopStats')")]
        ck('guest play records too', got[0] == 1 and json.loads(got[1] or '{}').get('v') == 1, got)
    else:
        ck('guest page has the court', False)
    p3.close(); c3.close()


LATE_STORE = """(() => { const fr = window.FR = window.FR || {}; let real = null;
  Object.defineProperty(fr, 'store', { configurable: true, set(v) { real = v; }, get() { return window.__storeUp ? real : undefined; } }); })()"""


def s_stats_late_store(ctx):
    print('\n(22) Phase 07 opening fix: store comes up late with saved history, a shot in flight, failing write, reload')
    c = ctx.browser.new_context(viewport={'width': 1280, 'height': 900})
    stub = Stub(); page = new_page(c, stub)
    saved = {'v': 1, 'pos': {'ft': {'m': [10, 8, 3, 5, 6], 'a': [4, 4, 2, 4, 4]}, 'logo': {'m': [2, 1, 0, 1, 1], 'a': [0, 0, 0, 0, 0]}},
             'mode': {'free': [16, 13]}, 'challenge': {'best': 9, 'rounds': 2}}
    page.add_init_script("try { if (!sessionStorage.getItem('fr_late_seeded')) { sessionStorage.setItem('fr_late_seeded', '1'); localStorage.setItem('fr_state_hoopStats', %s); } } catch (e) {}"
                         % json.dumps(json.dumps(saved)))
    page.add_init_script(LATE_STORE)
    goto(page); pick_mode(page, 'free')
    ck('store not up yet: memory only', page.evaluate('window.__hoop.statsPersistent') is False)
    for _ in range(2):
        prev = last_rel(page); perfect(page); wait_result(page, prev); wait_state(page, ['aim'], 9000)
    ck('saved history untouched while the store is down', json.loads(page.evaluate("localStorage.getItem('fr_state_hoopStats')")) == saved)
    mem = page.evaluate('window.__hoop.statsRaw.pos.ft.m')
    prev = last_rel(page); perfect(page); wait_state(page, ['fly'])
    page.evaluate('window.__storeUp = true')                    # comes up with a shot in flight
    wait_result(page, prev); page.wait_for_timeout(200)
    disk = json.loads(page.evaluate("localStorage.getItem('fr_state_hoopStats')"))
    m = page.evaluate('window.__hoop.statsRaw.pos.ft.m')
    ck('adopted: saved 10/8 + session shots merged (%s, memory had %s)' % (m, mem), m[0] == 10 + mem[0] + 1 and disk['pos']['ft']['m'] == m, [m, disk['pos']['ft']['m']])
    ck('untouched buckets keep stored streaks', disk['pos']['ft']['a'] == [4, 4, 2, 4, 4] and disk['pos']['logo']['m'] == [2, 1, 0, 1, 1])
    ck('Challenge best and modes kept', disk['challenge'] == {'best': 9, 'rounds': 2} and disk['mode']['free'][0] == 16 + mem[0] + 1)
    wait_state(page, ['aim'], 9000)
    # failing write: kept in memory, retried next time
    page.evaluate("(() => { const s = FR.store, orig = s.setState.bind(s); window.__failWrites = true; s.setState = (k, v) => { if (window.__failWrites && k === 'hoopStats') throw new Error('quota'); return orig(k, v); }; })()")
    prev = last_rel(page); perfect(page); wait_result(page, prev); page.wait_for_timeout(150)
    after_fail = page.evaluate('window.__hoop.statsRaw.pos.ft.m')
    ck('failing write: records kept in memory, flagged', page.evaluate('window.__hoop.statsWriteFailed') is True and after_fail[0] == m[0] + 1
       and json.loads(page.evaluate("localStorage.getItem('fr_state_hoopStats')"))['pos']['ft']['m'] == m)
    wait_state(page, ['aim'], 9000)
    page.evaluate('window.__failWrites = false')
    prev = last_rel(page); perfect(page); wait_result(page, prev); page.wait_for_timeout(150)
    final = page.evaluate('window.__hoop.statsRaw')
    ck('next write carries everything', json.loads(page.evaluate("localStorage.getItem('fr_state_hoopStats')")) == final and final['pos']['ft']['m'][0] == m[0] + 2)
    page.reload(wait_until='load'); page.evaluate('window.__storeUp = true'); page.wait_for_timeout(500)
    ck('reload: same history', page.evaluate('window.__hoop.statsRaw') == final)
    ck('0 POST', len(stub.prompts) == 0)
    ck('no unexpected console errors (22)', not errors(page), errors(page)[:3])
    page.close(); c.close()


ASSET_3D = re.compile(r'three\.(module|core)\.js|/immersive/|court3d')
NO_WEBGL2 = """(() => { const g = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (t, o) { return t === 'webgl2' ? null : g.call(this, t, o); }; })()"""


def pick_view(page, v, ms=20000):
    page.select_option('#hoopView', v)
    page.wait_for_function("(v) => !window.__hoop.loading3d && (window.__hoop.renderer === v || window.__hoop.lastFallback)", arg=v, timeout=ms)
    page.wait_for_timeout(150)


def assets3d(urls):
    return [u for u in urls if ASSET_3D.search(u)]


def s_3d_court(ctx):
    print('\n(23) Phase 07 Immersive 3D: lazy load, manual make, armed text kept, 11 spots, side spot, Moving Hoop, stats, POSTs, back to Classic')
    stub = Stub(); page = new_page(ctx, stub); urls = track_requests(page); goto(page)
    pick_mode(page, 'free'); prev = last_rel(page); perfect(page); wait_result(page, prev); wait_state(page, ['aim'], 9000)
    pick_mode(page, 'reminder')
    ck('chat + Classic play: zero 3D requests', assets3d(urls) == [] and page.evaluate('window.__hoop.renderer') == 'classic', assets3d(urls))
    ck('Classic is the initial view, with the 3D choice offered', page.evaluate("[...document.querySelectorAll('#hoopView option')].map(o => o.textContent)") == ['Classic 2D', 'Immersive 3D']
       and page.input_value('#hoopView') == 'classic')
    arm(page); arm_id = page.evaluate('window.__hoop.armId')
    pick_view(page, '3d')
    got = assets3d(urls)
    ck('3D picked: the 3D court and the pinned three.js load once (%d files)' % len(got), page.evaluate('window.__hoop.renderer') == '3d'
       and sum('court3d' in u for u in got) == 1 and sum('three.module.js' in u for u in got) == 1 and sum('three.core.js' in u for u in got) == 1
       and all('/vendor/three/0.187.0/' in u for u in got if 'three.' in u), got)
    ck('one court mounted: Classic disposed, its canvas hidden', page.evaluate('window.__hoop.classicMounted') is False and page.evaluate('window.__hoop.mounted')
       and page.evaluate("getComputedStyle(document.getElementById('hoopCanvas')).display") == 'none' and page.locator('#hoopCanvas3d').count() == 1)
    ck('armed text kept across the switch (same arm, label on the ball)', page.evaluate('window.__hoop.armed') and page.evaluate('window.__hoop.armId') == arm_id
       and TEXT in page.inner_text('#hoopStage'))
    info = page.evaluate('window.__hoop.court3d.sceneInfo()')
    ck('scene renders (draw calls %d, WebGL2)' % info['calls'], info['calls'] > 5 and page.evaluate("!!document.getElementById('hoopCanvas3d').getContext('webgl2')"))
    ck('3D offers all 11 positions', page.evaluate('window.__hoop.spots') == ['ft', 'elbow_left', 'elbow_right', 'mid_range', 'three_top', 'three_wing_left',
       'three_wing_right', 'three_corner_left', 'three_corner_right', 'logo', 'full_court'], page.evaluate('window.__hoop.spots'))
    # Phase 19: a timed Space shot in 3D (the left mouse button no longer shoots; there is no pull and no preview)
    a = screen_of(page, page.evaluate('window.__hoop.anchor()'))
    ck('the ball is on the 3D canvas where it is drawn', page.evaluate("(([x, y]) => document.elementFromPoint(x, y).id)", [a['x'], a['y']]) == 'hoopCanvas3d')
    rel0 = page.evaluate('window.__hoop.court3d.releaseId'); page.mouse.click(a['x'], a['y']); page.wait_for_timeout(300)
    ck('Phase 19: a left click on the ball does not shoot', page.evaluate('window.__hoop.court3d.releaseId') == rel0 and page.evaluate('window.__hoop.state') == 'aim')
    prev = last_rel(page)
    page.evaluate("window.__hoop.court3d.pressShot(performance.now())"); page.wait_for_timeout(200)
    ck('holding Space shows the timing meter (state drag)', page.evaluate('window.__hoop.state') == 'drag' and page.evaluate('window.__hoop.court3d.meter.visible'))
    page.evaluate("window.__hoop.court3d.cancelShot('test')"); page.wait_for_timeout(300)
    perfect(page)
    r = wait_result(page, prev)
    page.wait_for_timeout(3600)
    ck('3D timed make: scored, exactly 1 POST with the armed text', r['made'] and len(stub.prompts) == 1 and stub.prompts[0].get('task_input') == TEXT, [r['kind'], len(stub.prompts)])
    ck('release ids never repeat across courts (3D ids from 1000001)', r['releaseId'] > 1000000, r['releaseId'])
    q = page.evaluate('window.__hoop.court3d.sceneInfo().quaternion')
    ck('the ball rotated in flight (from the shared orientation)', abs(q['w']) < 0.9999, q)
    # side spot: left wing, camera behind the shooter on the left, Shoot for me goes in
    pick_mode(page, 'free'); page.select_option('#hoopPos', 'three_wing_left'); page.wait_for_timeout(150)
    cam = page.evaluate('window.__hoop.court3d.sceneInfo().camera')
    ck('left wing: the shooter stands at z > 0 and the camera is behind them', cam['z'] > 4.9 and cam['x'] > 4.9, cam)
    prev = last_rel(page); page.click('#hoopShoot'); r = wait_result(page, prev); wait_state(page, ['aim'], 9000)
    ck('left wing Shoot for me: made, assisted record for that spot', r['made'] and r['positionId'] == 'three_wing_left'
       and any(x['positionId'] == 'three_wing_left' and x['assisted']['makes'] == 1 for x in page.evaluate('window.__hoop.stats.rows')), r)
    page.click('#hoopStatsBtn'); page.wait_for_timeout(100)
    ck('stats view lists the 3D-only spot', 'Left Wing Three' in page.inner_text('#hoopStats'))
    page.click('#hoopStatsBtn')
    # Phase 19: a release far too late misses (the timing error is a physical launch error); no Arc control in 3D
    page.select_option('#hoopPos', 'ft'); page.wait_for_timeout(150)
    prev = last_rel(page); timed3d(page, 450); r = wait_result(page, prev); wait_state(page, ['aim'], 9000)
    ck('a very late release misses (physics, no magnet)', not r['made'], r['kind'])
    y0 = page.evaluate('window.scrollY'); page.focus('#hoopStage'); page.keyboard.press('ArrowUp'); page.keyboard.press('ArrowUp')
    ck('Phase 19: no Arc control in 3D; ArrowUp neither aims nor scrolls the page', page.locator('#hoopArc').is_hidden() and page.evaluate('window.scrollY') == y0)
    # Moving Hoop in 3D
    pick_mode(page, 'moving'); page.wait_for_timeout(700)
    h1 = page.evaluate('window.__hoop.hoopInfo()'); page.wait_for_timeout(500); h2 = page.evaluate('window.__hoop.hoopInfo()')
    ck('Moving Hoop: the drawn basket follows the shared track', h1['moving'] and abs(h1['drawnOffset']['x'] - h1['offset']['x']) < 1e-6
       and abs(h2['offset']['x'] - h1['offset']['x']) > 1e-3, [h1['offset'], h2['offset']])
    prev = last_rel(page); page.click('#hoopShoot'); r = wait_result(page, prev)
    ck('Moving Hoop Shoot for me: made', r['made'], r['kind'])
    wait_state(page, ['aim'], 9000)
    ck('game modes in 3D: still 1 POST', len(stub.prompts) == 1, len(stub.prompts))
    # back to Classic: side spot maps to ft, five spots, 3D freed
    page.select_option('#hoopPos', 'three_corner_right'); page.wait_for_timeout(100)
    pick_view(page, 'classic')
    ck('back in Classic: the side spot became Free Throw, five spots again', page.input_value('#hoopPos') == 'ft' and page.evaluate('window.__hoop.spots') == CLASSIC_IDS)
    ck('3D canvas and overlays removed, Classic canvas back', page.locator('#hoopCanvas3d').count() == 0 and page.locator('#hoopArc').count() == 0
       and page.evaluate("getComputedStyle(document.getElementById('hoopCanvas')).display") != 'none' and page.evaluate('window.__hoop.classicMounted'))
    ck('Moving Hoop carried over to Classic', page.evaluate('window.__hoop.hoopInfo().moving'))
    pick_mode(page, 'free'); prev = last_rel(page); perfect(page); r = wait_result(page, prev)
    ck('Classic still plays after 3D', r['made'])
    wait_state(page, ['aim'], 9000)
    deliberate_reminder_make(page, stub, '3d->classic')
    ck('no unexpected console errors (23)', not errors(page), errors(page)[:3])
    page.close()


def s_3d_fallbacks(ctx):
    print('\n(24) Phase 07 fallbacks: no WebGL2, failed load, lost context; words kept, Classic playable')
    c = ctx.browser.new_context(viewport={'width': 1280, 'height': 900})
    stub = Stub(); page = new_page(c, stub); page.add_init_script(NO_WEBGL2); urls = track_requests(page); goto(page)
    arm(page); pick_view(page, '3d')
    ck('no WebGL2: stays Classic, says so, zero 3D requests', page.evaluate('window.__hoop.renderer') == 'classic' and page.evaluate('window.__hoop.lastFallback') == 'no-webgl2'
       and assets3d(urls) == [] and 'WebGL2' in page.inner_text('#hoopStatus') and page.input_value('#hoopView') == 'classic')
    ck('no WebGL2: armed words kept, Classic playable', page.evaluate('window.__hoop.armed') and page.evaluate('window.__hoop.state') == 'aim')
    page.close(); c.close()
    # failed import
    stub = Stub(); page = new_page(ctx, stub); page.route(re.compile(r'three\.module\.js'), lambda r: r.abort()); goto(page)
    arm(page); pick_view(page, '3d')
    ck('failed load: back on Classic with the words kept', page.evaluate('window.__hoop.renderer') == 'classic' and page.evaluate('window.__hoop.lastFallback') == 'load-failed'
       and page.evaluate('window.__hoop.armed') and page.evaluate('window.__hoop.classicMounted') and page.locator('#hoopCanvas3d').count() == 0)
    perfect(page); page.wait_for_timeout(3600)
    ck('failed load: Classic make sends exactly 1 POST', len(stub.prompts) == 1, len(stub.prompts))
    page.close()
    # lost context mid-arm
    stub = Stub(); page = new_page(ctx, stub); goto(page)
    pick_view(page, '3d'); arm(page)
    page.evaluate("document.getElementById('hoopCanvas3d').getContext('webgl2').getExtension('WEBGL_lose_context').loseContext()")
    page.wait_for_function("window.__hoop.renderer === 'classic'", timeout=5000); page.wait_for_timeout(200)
    ck('context lost: Classic restored, words kept, 3D freed', page.evaluate('window.__hoop.lastFallback') == 'context-lost' and page.evaluate('window.__hoop.armed')
       and page.evaluate('window.__hoop.classicMounted') and page.locator('#hoopCanvas3d').count() == 0 and page.input_value('#hoopView') == 'classic')
    ck('context lost: nothing sent', len(stub.prompts) == 0)
    ck('no unexpected console errors (24)', not errors(page), errors(page)[:3])
    page.close()


def s_3d_switches(ctx):
    print('\n(25) Phase 07: rapid switches, pending celebration, reduced motion, hidden tab, resize, ban')
    stub = Stub(); page = new_page(ctx, stub); urls = track_requests(page); goto(page)
    for v in ['3d', 'classic', '3d', 'classic', '3d', 'classic']:
        page.select_option('#hoopView', v)
    page.wait_for_function("!window.__hoop.loading3d", timeout=20000); page.wait_for_timeout(400)
    ck('rapid switches end where the last choice says (Classic), one court', page.evaluate('window.__hoop.renderer') == 'classic' and page.evaluate('window.__hoop.classicMounted')
       and page.locator('#hoopCanvas3d').count() == 0)
    for i in range(3):
        pick_view(page, '3d'); pick_view(page, 'classic')
    pick_view(page, '3d')
    ck('repeated switches: one 3D canvas, the module loaded once', page.locator('#hoopCanvas3d').count() == 1 and sum('court3d' in u for u in assets3d(urls)) == 1)
    l3 = page.evaluate('window.__hoop.listeners')
    # pending celebration cancelled by a switch: nothing sent, words kept
    arm(page); perfect(page); r = wait_result(page, 0)
    ck('3D make: celebration pending', r['made'] and page.evaluate('window.__hoop.celebrationPending'))
    pick_view(page, 'classic'); page.wait_for_timeout(3600)
    ck('switching during the celebration: nothing sent, the words stay on the ball', len(stub.prompts) == 0 and page.evaluate('window.__hoop.armed') and not page.evaluate('window.__hoop.celebrationPending'))
    pick_view(page, '3d')
    ck('listeners do not pile up across switches (%d)' % l3, page.evaluate('window.__hoop.listeners') == l3)
    # hidden tab: the loop stops
    pick_mode(page, 'moving'); page.wait_for_timeout(300)
    page.evaluate("Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }); document.dispatchEvent(new Event('visibilitychange'))")
    f0 = page.evaluate('window.__hoop.frames'); page.wait_for_timeout(400)
    ck('hidden tab: no frames', page.evaluate('window.__hoop.frames') == f0 and not page.evaluate('window.__hoop.looping'))
    page.evaluate("Object.defineProperty(document, 'hidden', { configurable: true, get: () => false }); document.dispatchEvent(new Event('visibilitychange'))")
    page.wait_for_timeout(300)
    ck('visible again: the loop resumes', page.evaluate('window.__hoop.frames') > f0)
    # resize
    w0 = page.evaluate('window.__hoop.layout().W'); page.set_viewport_size({'width': 900, 'height': 760}); page.wait_for_timeout(400)
    ck('resize: the 3D view follows the stage', page.evaluate('window.__hoop.layout().W') != w0 and page.evaluate('window.__hoop.layout().W') == page.evaluate("document.getElementById('hoopStage').clientWidth"))
    pick_mode(page, 'free'); a = screen_of(page, page.evaluate('window.__hoop.anchor()'))
    ck('resize: the ball is still hit-testable on the 3D canvas', page.evaluate("(([x, y]) => document.elementFromPoint(x, y).id)", [a['x'], a['y']]) == 'hoopCanvas3d')
    prev = last_rel(page); perfect(page); r = wait_result(page, prev)
    ck('resize: a drag still scores', r['made'])
    wait_state(page, ['aim'], 9000)
    # ban: free play in 3D, not recorded, nothing sent
    before = page.evaluate('window.__hoop.stats.total')
    stub.set_temp(600); page.evaluate("window.__ban.apply({ active: true, permanent: false, until: 0, retry_after: 600 })"); page.wait_for_timeout(300)
    ck('ban: 3D stays, free play', page.evaluate('window.__hoop.free') and page.evaluate('window.__hoop.renderer') == '3d')
    page.click('#hoopShoot'); page.wait_for_timeout(2600)
    ck('ban free play in 3D: not recorded, 0 POST', page.evaluate('window.__hoop.stats.total') == before and len(stub.prompts) == 0)
    ck('no unexpected console errors (25)', not errors(page), errors(page)[:3])
    page.close()
    # reduced motion in 3D: Challenge "Have a go"
    stub = Stub(); page = new_page(ctx, stub, reduced=True); goto(page)
    pick_view(page, '3d'); pick_mode(page, 'challenge')
    for _ in range(10):
        page.click('#hoopShoot'); page.wait_for_timeout(60)
    rd = page.evaluate('window.__hoop.round')
    ck('reduced motion in 3D: a full Challenge round with Have a go, 0 POST', rd['done'] and rd['attempts'] == 10 and len(stub.prompts) == 0, rd)
    ck('no unexpected console errors (25b)', not errors(page), errors(page)[:3])
    page.close()


EVIDENCE = os.environ.get('HOOP_EVIDENCE')         # optional folder: impact-sequence screenshots for review
FIND_BOARD_HITS = """(kind) => { const c = window.__hoop.court3d, mp = window.__hoop.layout().maxPull, hits = new Map();
  const cls = r => { if (!r) return null; const b = r.contacts.find(x => x.surface === 'backboard'); if (!b || r.contacts[0].surface !== 'backboard') return null;
      if (b.normal.x > 0.97 && Math.abs(b.point.z) < 0.7 && b.point.y < 3.85) return 'face';
      if (Math.abs(b.normal.x) < 0.9) return 'edge'; return null; };
  // Phase 10: the grid was tuned on the 210-px stage (maxPull 75); scaled with maxPull so it covers the same yaw/power range
  const k = mp / 75, sx = 4 * k, sy = 3 * k, key = (i, j) => i + ',' + j, at = new Map();
  for (let i = -20; i <= 20; i++) for (let j = 0; 50 * k + j * sy <= mp; j++) { const px = i * sx, py = 50 * k + j * sy; at.set(key(i, j), { px, py }); hits.set(key(i, j), cls(c.probePull(px, py))); }
  const ok = (i, j) => hits.get(key(i, j)) === kind;
  const good = [];
  for (const [kk, v] of hits) { if (v !== kind) continue; const [i, j] = kk.split(',').map(Number);
      if (ok(i, j - 1) && ok(i, j + 1) && (kind === 'edge' || (ok(i - 1, j) && ok(i + 1, j)))) good.push(at.get(kk)); }
  return good[Math.floor(good.length / 2)] || null; }"""
BOX_GAP = """() => { const c = window.__hoop.court3d, i = c.sceneInfo(), b = i.boardCollider, d = c.debug.drawnBall();
  const q = { x: Math.max(b.min.x, Math.min(d.x, b.max.x)), y: Math.max(b.min.y, Math.min(d.y, b.max.y)), z: Math.max(b.min.z, Math.min(d.z, b.max.z)) };
  return Math.hypot(d.x - q.x, d.y - q.y, d.z - q.z); }"""


FIND_BOARD_VELOCITY = """(kind) => { const c = window.__hoop.court3d, base = window.__hoop.movingSolutions().fixed;
  const rot = (v, a) => ({ x: v.x * Math.cos(a) - v.z * Math.sin(a), y: v.y, z: v.x * Math.sin(a) + v.z * Math.cos(a) });
  // Phase 19: no pull; the same search over launch velocities from where the player stands (speed x k, yaw a)
  for (const a of kind === 'edge' ? [0.16, -0.16, 0.2, -0.2, 0.24, -0.24, 0.12, -0.12] : [0]) for (let k = 1.0; k <= 1.2; k += 0.005) {
    const v = rot({ x: base.x * k, y: base.y * k, z: base.z * k }, a), r = window.__hoop.court3d.probeLaunch(v);
    const b = r.contacts.find(x => x.surface === 'backboard'); if (!b || r.contacts[0].surface !== 'backboard') continue;
    if (kind === 'face' && b.normal.x > 0.97 && Math.abs(b.point.z) < 0.7 && b.point.y < 3.85) return { v, t: b.t };
    if (kind === 'edge' && Math.abs(b.normal.x) < 0.9) return { v, t: b.t };
  }
  return null; }"""


def board_shot(page, kind, label):
    """a launch from where the player stands that hits the board (face or edge); the loop is held and stepped through
    the impact (Phase 19: velocities instead of pointer pulls, the same impact checks)"""
    found = page.evaluate(FIND_BOARD_VELOCITY, kind)
    ck('%s: a launch from the player produces a board %s hit' % (label, kind), found is not None)
    if found is None:
        return None
    c = 'window.__hoop.court3d'
    t_probe = found['t']
    page.evaluate(c + '.debug.hold(true)')
    n0 = len(page.evaluate(c + '.contacts'))
    page.evaluate("(v) => window.__hoop.shootVelocity(v)", found['v'])
    page.wait_for_timeout(50)
    ck('%s: released (state fly, nothing simulated yet)' % label, page.evaluate('window.__hoop.state') == 'fly')
    # step 1/240 s at a time to the first board contact, checking the DRAWN ball never enters the board volume
    min_gap, frames, frames_shot = 9.0, [], []
    hit = None
    for _ in range(240 * 4):
        st = page.evaluate(c + '.debug.advance(1/240)')
        gap = page.evaluate(BOX_GAP); min_gap = min(min_gap, gap)
        cs = page.evaluate(c + '.contacts')[n0:]
        b = next((x for x in cs if x['surface'] == 'backboard'), None)
        frames.append((st['t'], gap))
        if EVIDENCE and not frames_shot and st['t'] >= t_probe - 0.06:
            frames_shot.append(st['t'])
            page.locator('#hoopStage').screenshot(path=os.path.join(EVIDENCE, '%s_before.png' % label.replace(' ', '_')))
        if b and hit is None:
            hit = b
            break
    ck('%s: the board contact happened (t=%.3f s)' % (label, hit['t'] if hit else -1), hit is not None)
    if hit is None:
        return None
    shots = {}
    if EVIDENCE:
        page.locator('#hoopStage').screenshot(path=os.path.join(EVIDENCE, '%s_impact.png' % label.replace(' ', '_')))
    at = page.evaluate(c + '.sceneInfo()')
    for _ in range(24):                              # 0.1 s after the impact: the rebound
        page.evaluate(c + '.debug.advance(1/240)'); min_gap = min(min_gap, page.evaluate(BOX_GAP))
    after = page.evaluate(c + '.debug.drawnBall()')
    if EVIDENCE:
        page.locator('#hoopStage').screenshot(path=os.path.join(EVIDENCE, '%s_rebound.png' % label.replace(' ', '_')))
    n = hit['normal']
    print('     %s: t=%.4f s point=(%.3f, %.3f, %.3f) normal=(%.3f, %.3f, %.3f) vn in %.2f m/s out %.2f m/s, ball at impact (%.3f, %.3f, %.3f), after 0.1 s (%.3f, %.3f, %.3f), min drawn gap %.4f m'
          % (label, hit['t'], hit['point']['x'], hit['point']['y'], hit['point']['z'], n['x'], n['y'], n['z'], hit['vnIn'], hit['vnOut'],
             hit['p']['x'], hit['p']['y'], hit['p']['z'], after['x'], after['y'], after['z'], min_gap))
    ck('%s: a genuine rebound (incoming normal speed < 0, outgoing > 0 and smaller)' % label, hit['vnIn'] < -0.5 and 0 < hit['vnOut'] < -hit['vnIn'], [hit['vnIn'], hit['vnOut']])
    ck('%s: the drawn ball never enters the board volume (min gap %.4f m >= radius - 2 mm)' % (label, min_gap), min_gap >= 0.12 - 0.002, min_gap)
    away = (after['x'] - hit['p']['x']) * n['x'] + (after['y'] - hit['p']['y']) * n['y'] + (after['z'] - hit['p']['z']) * n['z']
    ck('%s: 0.1 s later the ball has moved away along the normal (%.3f m)' % (label, away), away > 0.02, away)
    page.evaluate(c + '.debug.hold(false)')
    return hit


def s_3d_camera_board(ctx):
    print('\n(26) Phase 07 follow-up: player camera at every spot (desktop + phone), selected spot vs retry origin, board face/edge hits through real 3D drags')
    for vp, tag in [({'width': 1280, 'height': 900}, 'desktop'), ({'width': 375, 'height': 667}, 'phone')]:
        c2 = ctx.browser.new_context(viewport=vp)
        stub = Stub(); page = new_page(c2, stub); goto(page); pick_view(page, '3d'); pick_mode(page, 'free')
        bad = []
        for sid in ['ft', 'three_wing_right', 'three_wing_left', 'three_corner_right', 'three_corner_left', 'logo', 'full_court']:
            page.select_option('#hoopPos', sid); page.wait_for_timeout(150)
            i = page.evaluate('window.__hoop.court3d.sceneInfo()'); v = page.evaluate('window.__hoop.court3d.view()')
            pos = page.evaluate("() => window.__hoop.court3d.playerInfo()")
            cam = i['camera']; W, H = i['W'], i['H']
            behind = math.hypot(cam['x'] - pos['x'], cam['z'] - pos['z'])
            # Phase 19: the follow camera, behind the player on the line away from the basket, the rim in the frame
            ok = (abs(cam['y'] - 2.3) < 1e-6 and 3.3 < behind < 3.9 and 0 < i['rimOnScreen']['x'] < W and 0 < i['rimOnScreen']['y'] < H
                  and math.hypot(cam['x'], cam['z']) > math.hypot(pos['x'], pos['z']))
            ok = ok and (abs(pos['z']) < 0.01 or (cam['z'] > 0) == (pos['z'] > 0))
            if EVIDENCE:
                page.locator('#hoopStage').screenshot(path=os.path.join(EVIDENCE, 'cam_%s_%s.png' % (tag, sid)))
            print('     %s %-18s eye (%.2f, %.2f, %.2f) %.2f m behind the player, fov %.1f, rim (%.0f, %.0f) of %dx%d'
                  % (tag, sid, cam['x'], cam['y'], cam['z'], behind, cam['fov'], i['rimOnScreen']['x'], i['rimOnScreen']['y'], W, H))
            if not ok:
                bad.append(sid)
        ck('%s: Phase 19 follow camera at every spot: 2.3 m high, ~3.6 m behind the player, rim in the frame, correct side' % tag, bad == [], bad)
        ck('no unexpected console errors (26 %s)' % tag, not errors(page), errors(page)[:3])
        page.close(); c2.close()
    # selected spot vs retry-from-rest origin
    stub = Stub(); page = new_page(ctx, stub); goto(page); pick_view(page, '3d'); pick_mode(page, 'free')
    page.select_option('#hoopPos', 'three_wing_right'); page.wait_for_timeout(150)
    ck('on the spot: no retry marker or chip', page.evaluate('window.__hoop.court3d.sceneInfo().retryMark') is None and page.evaluate('window.__hoop.court3d.sceneInfo().chip') == '')
    # Phase 19 (supersedes Phase 16): after a miss the ball comes back to the player wherever he is
    p0 = page.evaluate('window.__hoop.court3d.playerInfo()')
    prev = last_rel(page); weak(page); r = wait_result(page, prev); wait_state(page, ['aim'], 12000)
    p1 = page.evaluate('window.__hoop.court3d.playerInfo()'); i = page.evaluate('window.__hoop.court3d.sceneInfo()')
    ck('Phase 19: a miss, then the ball back in the hands where the player stands (no retry marker, no chip)', not r['made'] and math.hypot(p1['x'] - p0['x'], p1['z'] - p0['z']) < 0.3
       and i['retryMark'] is None and i['chip'] == '' and abs(i['spotMark']['x'] - 4.879) < 0.01, [r['kind'], p0, p1])
    if EVIDENCE:
        page.locator('#hoopStage').screenshot(path=os.path.join(EVIDENCE, 'retry_origin.png'))
    # board: visual box == collider box, opaque, also with the moving hoop
    i = page.evaluate('window.__hoop.court3d.sceneInfo()')
    same = all(abs(i['boardBox'][k][a] - i['boardCollider'][k][a]) < 1e-6 for k in ('min', 'max') for a in 'xyz')
    ck('the drawn board is exactly the collider box', same, [i['boardBox'], i['boardCollider']])
    ck('the board is opaque and depth-written (no transparent sorting)', i['boardMaterial'] == {'transparent': False, 'opacity': 1, 'depthWrite': True, 'depthTest': True}, i['boardMaterial'])
    # face and edge hits from the right wing through real drags
    board_shot(page, 'face', 'right wing face hit')
    wait_state(page, ['aim'], 9000)
    page.select_option('#hoopPos', 'three_wing_left'); page.wait_for_timeout(100); page.select_option('#hoopPos', 'three_wing_right'); page.wait_for_timeout(200)
    board_shot(page, 'edge', 'right wing edge hit')
    wait_state(page, ['aim'], 9000)
    pick_mode(page, 'moving'); page.wait_for_timeout(900)
    i = page.evaluate('window.__hoop.court3d.sceneInfo()')
    same = all(abs(i['boardBox'][k][a] - i['boardCollider'][k][a]) < 1e-6 for k in ('min', 'max') for a in 'xyz')
    moved = abs(i['boardCollider']['min']['x'] + 0.406) > 1e-3 or abs(i['boardCollider']['min']['z'] + 0.9) > 1e-3
    ck('Moving Hoop: the board has moved and the drawn board follows the posed collider exactly', same and moved, [i['boardBox']['min'], i['boardCollider']['min']])
    ck('board shots: 0 POST', len(stub.prompts) == 0)
    ck('no unexpected console errors (26)', not errors(page), errors(page)[:3])
    page.close()


# ------------------------------------------------------------------ Phase 08
def ready(page, ms=15000):
    """the court module must load on the FIRST attempt: no reload, no retry (Phase 09)"""
    try:
        page.wait_for_function('!!window.__hoop', timeout=ms)
    except Exception:
        raise AssertionError('court module not ready after %d ms (load status %s); errors %s' % (
            ms, page.evaluate('window.__hoopLoad && window.__hoopLoad()'), page.errs[-4:]))


def res_of(page):
    r = page.evaluate('window.__hoop.lastResult')
    return {k: r.get(k) for k in ('made', 'kind', 'perfectSwish')} if r else None


def shot_trace(page, mid=None, ms=30000, k=1.0):
    """one deterministic shot (the solved velocity, fixed steps): its result and the contact sequence; `mid` runs mid-flight"""
    page.evaluate("window.__hoop.court3d && window.__hoop.court3d.reset()")     # from the selected spot (not a retry origin)
    page.wait_for_timeout(50)
    prev = last_rel(page)
    rid = page.evaluate("(k) => { const v = window.__hoop.movingSolutions().fixed; return window.__hoop.shootVelocity({ x: v.x * k, y: v.y * k, z: v.z * k }); }", k)
    if not rid: print('   [debug] shot_trace refused:', page.evaluate('window.__hoop.state'), page.evaluate('window.__hoop.court3d && window.__hoop.court3d.inputLog.slice(-4)'))
    if mid:
        page.wait_for_timeout(250); mid()
    wait_result(page, prev, ms)
    c3 = page.evaluate('window.__hoop.court3d ? window.__hoop.court3d.contacts : []')
    seq = [(c['surface'], round(c['t'], 4)) for c in c3 if c['releaseId'] == rid]
    wait_state(page, ['aim'], ms)
    return res_of(page), seq


def s_themes_quality(ctx):
    print('\n(27) Phase 08: court themes (both views), 3D graphics quality, mid-shot switches, persistence, blocked storage, no stray 3D requests')
    stub = Stub(); page = new_page(ctx, stub); urls = track_requests(page); goto(page); ready(page)
    ck('a profile without saved prefs: default theme, Auto quality', page.evaluate('window.__hoop.prefs') == {'v': 1, 'theme': 'default', 'quality': 'auto', 'aim': False, 'meter': True, 'pranks': True}
       and page.input_value('#hoopTheme') == 'default' and not page.locator('#hoopQuality').is_visible())
    opts = page.evaluate("[...document.querySelectorAll('#hoopTheme option')].map(o => o.value)")
    ck('three themes offered', opts == ['default', 'outdoor', 'night'], opts)
    pick_mode(page, 'free')
    page.select_option('#hoopTheme', 'outdoor'); page.wait_for_timeout(100)
    page.wait_for_function("() => !!localStorage.getItem('fr_state_hoopPrefs')", timeout=10000)   # saved once the store is up
    ck('Classic takes the theme (court colours + stage background), saved through FR.store', page.evaluate('window.__hoop.classicTheme') == 'outdoor'
       and '#467CA8'.lower() in page.evaluate("getComputedStyle(document.getElementById('hoopStage')).backgroundImage").lower().replace('rgb(70, 124, 168)', '#467ca8')
       and json.loads(page.evaluate("localStorage.getItem('fr_state_hoopPrefs')")) == {'v': 1, 'theme': 'outdoor', 'quality': 'auto', 'aim': False, 'meter': True, 'pranks': True})
    # Classic: a theme change mid-shot leaves the shot alone
    base = shot_trace(page)
    swapped = shot_trace(page, mid=lambda: page.select_option('#hoopTheme', 'night'))
    ck('Classic: same shot, theme changed mid-flight -> same result (%s)' % base[0], base[0] == swapped[0] and base[0] is not None, [base[0], swapped[0]])
    ck('no Immersive request while only Classic was used (theme changes included)', assets3d(urls) == [], assets3d(urls))
    # 3D
    stored_before = page.evaluate("Object.fromEntries(Object.keys(localStorage).filter(k => k !== 'fr_state_hoopPrefs').map(k => [k, localStorage.getItem(k)]))")
    pick_view(page, '3d')
    # Phase 12: Immersive has no court themes (one evening scene); the saved Classic theme never reaches it
    ck('3D ignores the Classic theme (evening scene, theme picker hidden); quality picker shown (3D only)', page.evaluate('window.__hoop.court3d.sceneInfo().theme') is None
       and page.locator('#hoopQuality').is_visible() and not page.locator('#hoopTheme').is_visible() and page.evaluate('window.__hoop.court3d.sceneInfo().clear') == '#040507')
    page.select_option('#hoopPos', 'three_wing_right'); page.wait_for_timeout(150)
    base3 = shot_trace(page, k=1.06)                 # a little long: rim / board contacts to compare
    def flip():
        page.evaluate("window.__hoop.setTheme('outdoor')"); page.select_option('#hoopQuality', 'low'); page.wait_for_timeout(60)
        page.select_option('#hoopQuality', 'high'); page.evaluate("window.__hoop.setTheme('default')"); page.select_option('#hoopQuality', 'low')
    sw3 = shot_trace(page, mid=flip, k=1.06)
    ck('3D: same shot with theme AND quality switched mid-flight -> identical result and contact sequence (%d contacts)' % len(base3[1]),
       base3 == sw3 and base3[0] is not None and len(base3[1]) > 0, [base3, sw3])
    info = page.evaluate('window.__hoop.court3d.sceneInfo()')
    ck('after the switches: Low level, still no 3D theme (#040507), board still opaque = collider', info['level'] == 'low' and info['theme'] is None and info['clear'] == '#040507'
       and info['boardMaterial']['transparent'] is False
       and all(abs(info['boardBox'][k][a] - info['boardCollider'][k][a]) < 1e-6 for k in ('min', 'max') for a in 'xyz'))
    # resources: repeated switches dispose what they replace
    def switches():
        for k in range(6):
            page.select_option('#hoopQuality', 'low' if k % 2 == 0 else 'high'); page.evaluate("(t) => window.__hoop.setTheme(t)", ['outdoor', 'night', 'default'][k % 3]); page.wait_for_timeout(60)
        page.evaluate('window.__hoop.court3d.reset()'); page.wait_for_timeout(200)
        return page.evaluate('window.__hoop.court3d.perf()')
    r0 = switches(); l0 = page.evaluate('window.__hoop.listeners')
    r1 = switches()
    r1 = switches()
    ck('36 switches: one 3D canvas, same listeners, same GPU geometries/textures at the same level (%d/%d)' % (r1['geometries'], r1['textures']),
       page.locator('canvas#hoopCanvas3d').count() == 1 and page.evaluate('window.__hoop.listeners') == l0
       and (r1['geometries'], r1['textures'], r1['programs'], r1['level']) == (r0['geometries'], r0['textures'], r0['programs'], r0['level']), [r0, r1])
    # Phase 19: the player dribbles while he holds the ball, so the loop runs while the court is on screen; a hidden
    # tab stops it (see s_3d_switches / visibility)
    ck('at rest the loop keeps the dribble going (Phase 19: one loop, the same court)', page.evaluate('window.__hoop.looping') is True)
    lo = page.evaluate("(() => { window.__hoop.setQuality('low'); return window.__hoop.court3d.perf(); })()")
    hi = page.evaluate("(() => { window.__hoop.setQuality('high'); window.__hoop.court3d.redraw(); return window.__hoop.court3d.perf(); })()")
    lo = page.evaluate("(() => { window.__hoop.setQuality('low'); window.__hoop.court3d.redraw(); return window.__hoop.court3d.perf(); })()")
    ck('Low draws fewer triangles, no antialias, pixel ratio <= 1 (%d vs %d triangles)' % (lo['triangles'], hi['triangles']),
       lo['triangles'] < hi['triangles'] and lo['antialias'] is False and hi['antialias'] is True and lo['pixelRatio'] <= 1)
    # Auto steps down once when frames are slow, mid-shot, without touching the shot
    page.select_option('#hoopQuality', 'auto'); page.wait_for_timeout(100)
    lvl = page.evaluate('window.__hoop.court3d.qualityLevel')
    def slow():
        page.evaluate('window.__hoop.court3d.debug.autoSample(45, 90)')
    sa = shot_trace(page, mid=slow, k=1.06)
    pf = page.evaluate('window.__hoop.court3d.perf()')
    ck('Auto (%s on this PC) steps down to Low after a slow window, mid-flight; same result; the choice stays "Auto"' % lvl,
       pf['autoDowngraded'] is True and pf['level'] == 'low' and sa == base3 and page.evaluate('window.__hoop.prefs.quality') == 'auto', [pf, sa])
    # nothing else of the player's data moved
    after = page.evaluate("Object.fromEntries(Object.keys(localStorage).filter(k => k !== 'fr_state_hoopPrefs').map(k => [k, localStorage.getItem(k)]))")
    # (fr_prefs.lastSeenAt is the app's own "last visit" clock, written by features/tasks.js on its own timer: not a court change)
    def _norm(d):
        out = {k: v for k, v in d.items() if k != 'fr_state_hoopStats'}
        if 'fr_prefs' in out:
            try: j = json.loads(out['fr_prefs']); j.get('values', {}).pop('lastSeenAt', None); out['fr_prefs'] = json.dumps(j, sort_keys=True)
            except Exception: pass
        return out
    stats_same = _norm(after) == _norm(stored_before)
    diff = sorted(k for k in set(_norm(after)) | set(_norm(stored_before)) if _norm(after).get(k) != _norm(stored_before).get(k))
    if diff: print('   [debug]', [(k, stored_before.get(k), after.get(k)) for k in diff])
    ck('theme / quality / view switches change no other stored data (stats grow only by the shots taken)', stats_same, diff)
    # armed reminder text survives switches, and a 3D make sends exactly once
    page.select_option('#hoopQuality', 'low'); page.evaluate("window.__hoop.setTheme('night')")
    pick_mode(page, 'reminder'); page.select_option('#hoopPos', 'ft'); page.wait_for_timeout(100)
    arm(page, 'theme proof reminder')
    page.evaluate("window.__hoop.setTheme('outdoor')"); page.select_option('#hoopQuality', 'high'); page.wait_for_timeout(100)
    ck('armed text kept across theme/quality switches', page.evaluate('window.__hoop.armed') is True and len(stub.prompts) == 0)
    perfect(page); wait_posts(page, stub, 1)
    ck('3D (Outdoor, High) make: exactly 1 POST with the armed text', len(stub.prompts) == 1 and stub.prompts[0].get('task_input') == 'theme proof reminder', len(stub.prompts))
    # persistence
    page.reload(wait_until='load'); page.wait_for_timeout(500); ready(page)
    ck('reload: theme and quality remembered, Classic comes up themed, still no 3D request before View', page.input_value('#hoopTheme') == 'outdoor'
       and page.evaluate('window.__hoop.prefs.quality') == 'high' and page.evaluate('window.__hoop.classicTheme') == 'outdoor'
       and page.evaluate('window.__hoop.renderer') == 'classic')
    ck('no unexpected console errors (27)', not errors(page), errors(page)[:3])
    page.close()
    # foreign stored value and blocked storage
    c2 = ctx.browser.new_context(viewport={'width': 1280, 'height': 900})
    s2 = Stub(); p2 = new_page(c2, s2)
    p2.add_init_script("try { localStorage.setItem('fr_state_hoopPrefs', JSON.stringify({ v: 9, theme: 'disco', quality: 'ultra' })); } catch (e) {}")
    goto(p2); ready(p2)
    ck('a foreign / future prefs value falls back to the defaults', p2.evaluate('window.__hoop.prefs') == {'v': 1, 'theme': 'default', 'quality': 'auto', 'aim': False, 'meter': True, 'pranks': True})
    p2.close(); c2.close()
    c3 = ctx.browser.new_context(viewport={'width': 1280, 'height': 900})
    s3 = Stub(); p3 = new_page(c3, s3)
    p3.add_init_script("(() => { const S = Storage.prototype; S.setItem = function () { throw new DOMException('blocked', 'SecurityError'); }; })()")
    goto(p3); ready(p3); pick_mode(p3, 'free')
    p3.select_option('#hoopTheme', 'night'); p3.wait_for_timeout(100)
    pick_view(p3, '3d')
    ck('blocked storage: the theme still applies to Classic for this visit; 3D stays theme-free', p3.evaluate('window.__hoop.classicTheme') == 'night'
       and p3.evaluate('window.__hoop.court3d.sceneInfo().theme') is None)
    prev = last_rel(p3); p3.click('#hoopShoot'); wait_result(p3, prev)
    ck('blocked storage: play goes on, 0 POST', len(s3.prompts) == 0)
    ck('no unexpected console errors (27 blocked)', not errors(p3), errors(p3)[:3])
    p3.close(); c3.close()


def s_long_shots(ctx):
    print('\n(28) Phase 08: logo / full-court flights stay trackable (bounded follow + edge marker), ready view kept, smooth return, reduced motion stable')
    stub = Stub(); page = new_page(ctx, stub); goto(page); ready(page); pick_mode(page, 'free'); pick_view(page, '3d')
    for sid in ('logo', 'full_court'):
        page.select_option('#hoopPos', sid); page.wait_for_timeout(150)
        cam0 = page.evaluate('window.__hoop.court3d.sceneInfo().camera'); pl0 = page.evaluate('window.__hoop.court3d.playerInfo()')
        prev = last_rel(page); page.click('#hoopShoot')
        mx, marks, inside, seen = 0.0, 0, True, 0
        for _ in range(140):
            page.wait_for_timeout(40)
            i = page.evaluate('window.__hoop.court3d.sceneInfo()')
            mx = max(mx, abs(i['follow']['pitchDeg']), abs(i['follow']['yawDeg']))
            b = i['ballOnScreen']
            if page.evaluate('window.__hoop.state') in ('fly', 'scored'):
                if 0 <= b['x'] <= i['W'] and 0 <= b['y'] <= i['H'] and not b['behind']:
                    seen += 1
                elif i['offscreen']:
                    marks += 1; o = i['offscreen']; inside = inside and 0 <= o['x'] <= i['W'] and 0 <= o['y'] <= i['H']
                else:
                    inside = False
            if page.evaluate('window.__hoop.lastResult && window.__hoop.lastResult.releaseId') != prev and page.evaluate('window.__hoop.court3d.playerInfo().ready'):
                break
        back = page.evaluate('window.__hoop.court3d.sceneInfo().camera'); pl1 = page.evaluate('window.__hoop.court3d.playerInfo()')
        # Phase 19: the follow camera never turns by itself (it moves only with the player: the clip's root motion)
        same = all(abs((back[k] - cam0[k]) - (pl1[k] - pl0[k])) < 1e-6 for k in ('x', 'z')) and abs(back['y'] - cam0['y']) < 1e-6
        print('     %s: follow %.1f deg, ball in frame %d samples, edge marker %d samples' % (sid, mx, seen, marks))
        ck('%s: every out-of-frame moment shows the edge marker inside the stage; the camera never turns on its own' % sid,
           mx == 0 and inside, [mx, marks, inside])
        ck('%s: afterwards the camera is where the player\'s move put it (same offset behind him)' % sid, same, [cam0, back, pl0, pl1])
    # Phase 19: a short miss from the logo: the ball comes back to the player where he is, the camera stays behind him
    page.select_option('#hoopPos', 'three_top'); page.wait_for_timeout(100); page.select_option('#hoopPos', 'logo'); page.wait_for_timeout(150)
    p0 = page.evaluate('window.__hoop.court3d.playerInfo()'); states = []
    prev = last_rel(page); weak(page); r = wait_result(page, prev, 15000)
    for _ in range(60):
        states.append(page.evaluate('window.__hoop.state')); page.wait_for_timeout(60)
        if page.evaluate('window.__hoop.court3d.playerInfo().ready'): break
    p1 = page.evaluate('window.__hoop.court3d.playerInfo()'); i = page.evaluate('window.__hoop.court3d.sceneInfo()')
    ck('a short logo miss (%s): the ball comes back (%s) to the player (%.2f m from where he shot)' % (r['kind'], 'return' in states, math.hypot(p1['x'] - p0['x'], p1['z'] - p0['z'])),
       not r['made'] and 'return' in states and i['retryMark'] is None and math.hypot(p1['x'] - p0['x'], p1['z'] - p0['z']) < 1.0, [r['kind'], states[-5:], p0, p1])
    ck('long shots: 0 POST', len(stub.prompts) == 0)
    ck('no unexpected console errors (28)', not errors(page), errors(page)[:3])
    page.close()
    # reduced motion: no follow, no glide, the view never moves
    sr = Stub(); pr = new_page(ctx, sr, reduced=True); goto(pr); ready(pr); pick_mode(pr, 'free'); pick_view(pr, '3d')
    pr.evaluate("window.__hoop.setPosition('full_court')"); pr.wait_for_timeout(150)     # the pickers are hidden under reduced motion
    c0 = pr.evaluate('window.__hoop.court3d.sceneInfo().camera')
    pr.click('#hoopShoot'); pr.wait_for_timeout(300)
    i = pr.evaluate('window.__hoop.court3d.sceneInfo()')
    ck('reduced motion: stable view (no follow turn, no glide)', i['camera'] == c0 and i['follow'] == {'pitchDeg': 0, 'yawDeg': 0} and i['camTween'] is False, [c0, i['camera']])
    ck('no unexpected console errors (28 reduced)', not errors(pr), errors(pr)[:3])
    pr.close()


MEASURE = """() => { const box = e => { const b = e.getBoundingClientRect(); return { l: b.left, t: b.top, r: b.right, b: b.bottom, w: b.width, h: b.height }; };
  const c = document.getElementById('hoopCourt'), st = document.getElementById('hoopStage'), h = window.__hoop, L = h.layout(), sb = box(st), cb = box(c);
  const ctl = ['hoopMode', 'hoopView', 'hoopTheme', 'hoopQuality', 'hoopStatsBtn', 'hoopPos', 'hoopLevel', 'hoopShoot']
    .map(id => document.getElementById(id)).filter(e => e && e.offsetParent).map(e => ({ id: e.id, ...box(e) }));
  const out = { vw: innerWidth, vh: innerHeight, scrollY, docH: document.documentElement.scrollHeight, court: cb, stage: sb, ctl,
    ball: { x: sb.l + L.S.x, y: sb.t + L.S.y }, say: box(document.getElementById('hoopSay')) };
  const a = document.querySelector('.court3d-arc'); if (a && a.style.display !== 'none') out.arc = box(a);
  if (h.court3d) { const i = h.court3d.sceneInfo(); out.rim = { x: sb.l + i.rimOnScreen.x, y: sb.t + i.rimOnScreen.y }; out.boardTop = sb.t + i.boardTopOnScreen.y; }
  return out; }"""


def touch_drag(cdp, a, pull, end='touchEnd', steps=6, between=None):
    cdp.send('Input.dispatchTouchEvent', {'type': 'touchStart', 'touchPoints': [{'x': a['x'], 'y': a['y']}]})
    for k in range(1, steps + 1):
        cdp.send('Input.dispatchTouchEvent', {'type': 'touchMove', 'touchPoints': [{'x': a['x'] + pull['x'] * k / steps, 'y': a['y'] + pull['y'] * k / steps}]})
        if between and k == steps // 2:
            between()
    cdp.send('Input.dispatchTouchEvent', {'type': end, 'touchPoints': []})


def s_mobile_layout(ctx):
    print('\n(29) Phase 08: phones and landscape (both views): no page scroll, controls reachable, Arc clear of the hoop, board + ball in view; touch, cancel, rotation, renderer switch')
    for w, hgt in [(320, 568), (360, 640), (375, 667), (414, 896), (667, 375), (896, 414)]:
        c = ctx.browser.new_context(viewport={'width': w, 'height': hgt}, has_touch=True, is_mobile=True, device_scale_factor=2)
        stub = Stub(); page = new_page(c, stub); goto(page); ready(page); pick_mode(page, 'free')
        bad = []
        for view in ('classic', '3d'):
            if view == '3d':
                pick_view(page, '3d')
            for sid in ('ft', 'full_court') if view == 'classic' else ('ft', 'three_wing_left', 'full_court'):
                page.select_option('#hoopPos', sid); page.wait_for_timeout(200)
                m = page.evaluate(MEASURE); cb = m['court']; tag = '%s %s' % (view, sid)
                if m['scrollY'] != 0 or m['docH'] > m['vh'] + 1:
                    bad.append(tag + ' page scrolls')
                if not (cb['t'] - 1 <= m['ball']['y'] and m['ball']['y'] + (28 if view == 'classic' else 0) <= cb['b'] + 1):
                    bad.append(tag + ' ball not in view (%.0f in %.0f..%.0f)' % (m['ball']['y'], cb['t'], cb['b']))
                if view == '3d':
                    if not (cb['t'] - 1 <= m['boardTop'] and m['rim']['y'] <= cb['b']):
                        bad.append(tag + ' board/rim not in view with the ball')
                    # Phase 19: no Arc control; the touch stick and SHOOT button sit inside the stage, clear of the rim
                    tc = page.evaluate("""() => ['hoopStick', 'hoopShootBtn'].map(id => { const e = document.getElementById(id); if (!e || e.hidden) return null;
                        const b = e.getBoundingClientRect(); return { l: b.left, t: b.top, r: b.right, b: b.bottom }; })""")
                    st = m['stage']
                    for box in tc:
                        if not box or box['l'] < st['l'] - 1 or box['r'] > st['l'] + st['w'] + 1 or box['b'] > st['t'] + st['h'] + 1 or _hit(box, m['rim']['x'], m['rim']['y'], 6):
                            bad.append(tag + ' touch controls outside the stage / over the rim %s' % box)
                if view == 'classic' and m['say']['b'] > m['stage']['t'] + 1:   # P12: in 3D the line sits in the screen's HUD
                    bad.append(tag + ' commentary row overlaps the stage')
            # every control reachable (in the court's own scroll box) and big enough to touch
            for ctl in page.evaluate(MEASURE)['ctl']:
                page.evaluate("(id) => document.getElementById(id).scrollIntoView({ block: 'nearest' })", ctl['id'])
                b = page.evaluate("(id) => { const r = document.getElementById(id).getBoundingClientRect(); const c = document.getElementById('hoopCourt').getBoundingClientRect(); return [r.top, r.bottom, r.height, r.width, c.top, c.bottom, scrollY]; }", ctl['id'])
                if not (b[0] >= b[4] - 1 and b[1] <= b[5] + 1 and b[6] == 0):
                    bad.append('%s %s not reachable %s' % (view, ctl['id'], b))
                if b[2] < 30 or b[3] < 44:
                    bad.append('%s %s small target %.0fx%.0f' % (view, ctl['id'], b[3], b[2]))
            page.evaluate("document.getElementById('hoopCourt').scrollTop = 0"); page.select_option('#hoopPos', 'ft'); page.wait_for_timeout(250)
        ck('%dx%d: layout ok in both views' % (w, hgt), bad == [], bad)
        if (w, hgt) == (320, 568):
            # Phase 19: the touch SHOOT button on the smallest phone (press = the meter, let go = the shot)
            def tap(kind, pid=11):
                bb = page.locator('#hoopShootBtn').bounding_box()
                page.dispatch_event('#hoopShootBtn', kind, {'pointerId': pid, 'pointerType': 'touch', 'isPrimary': True, 'clientX': bb['x'] + 20, 'clientY': bb['y'] + 20})
            prev = last_rel(page); tap('pointerdown'); page.wait_for_timeout(500); tap('pointerup'); wait_result(page, prev, 15000)
            ck('320x568 3D: the touch SHOOT button shoots (no page scroll: %d)' % page.evaluate('scrollY'), page.evaluate('scrollY') == 0)
            for _ in range(80):
                if page.evaluate('window.__hoop.court3d.playerInfo().ready'): break
                page.wait_for_timeout(100)
            n = last_rel(page)
            tap('pointerdown'); page.wait_for_timeout(200); tap('pointercancel'); page.wait_for_timeout(200)
            ck('touch cancelled mid-press: back to aim, nothing shot', page.evaluate('window.__hoop.state') == 'aim' and last_rel(page) == n)
            # rotation mid-shot
            tap('pointerdown'); page.wait_for_timeout(150)
            page.set_viewport_size({'width': 568, 'height': 320}); page.wait_for_timeout(150); tap('pointerup'); page.wait_for_timeout(300)
            st = page.evaluate('window.__hoop.state')
            ck('rotated mid-shot: a clean outcome (%s), canvas resized, no errors' % st, st in ('aim', 'windup', 'fly', 'scored', 'return')
               and page.evaluate('window.__hoop.layout().W') > 500 and not errors(page), errors(page)[:2])
            for _ in range(120):
                if page.evaluate('window.__hoop.court3d.playerInfo().ready'): break
                page.wait_for_timeout(100)
            page.set_viewport_size({'width': 320, 'height': 568}); page.wait_for_timeout(300)
            m = page.evaluate(MEASURE)
            ck('rotated back: rim and ball in view again', m['court']['t'] - 1 <= m['rim']['y'] and m['ball']['y'] <= m['court']['b'] + 1,
               [m['court']['t'], m['court']['b'], m.get('boardTop'), m['ball'], m['stage']['t']])
            # renderer switch while the SHOOT button is held
            n = last_rel(page); tap('pointerdown'); page.wait_for_timeout(120)
            ck('holding SHOOT in 3D (state drag)', page.evaluate('window.__hoop.state') == 'drag')
            pick_view(page, 'classic')
            ck('switched to Classic mid-shot: the shot is dropped, Classic ready, nothing shot', page.evaluate('window.__hoop.renderer') == 'classic'
               and page.evaluate('window.__hoop.state') == 'aim' and page.locator('canvas#hoopCanvas3d').count() == 0 and last_rel(page) == n)
            ck('phones: 0 POST', len(stub.prompts) == 0)
        ck('no unexpected console errors (29 %dx%d)' % (w, hgt), not errors(page), errors(page)[:3])
        page.close(); c.close()


# ------------------------------------------------------------------ Phase 10
METER = """() => { const v = [...document.querySelectorAll('.hoop-power')], e = v.find(x => !x.hidden);
  if (!e) return { visible: false, count: v.length };
  const b = e.getBoundingClientRect(), t = e.querySelector('.hoop-power-tick');
  return { visible: true, count: v.length, n: +e.getAttribute('aria-valuenow'), text: e.querySelector('.hoop-power-pct').textContent,
    tick: t.hidden ? null : parseFloat(e.classList.contains('hoop-power-h') ? t.style.left : t.style.bottom), box: { l: b.left, t: b.top, r: b.right, b: b.bottom } }; }"""
GEOM = """() => { const h = window.__hoop, L = h.layout(), st = document.getElementById('hoopStage').getBoundingClientRect();
  const o = { stage: { l: st.left, t: st.top, w: st.width, h: st.height }, R: L.R, maxPull: L.maxPull, H: L.H, ball: { x: st.left + L.S.x, y: st.top + L.S.y } };
  if (h.court3d) { const i = h.court3d.sceneInfo(); o.rim = { x: st.left + i.rimOnScreen.x, y: st.top + i.rimOnScreen.y }; }
  else o.rim = { x: st.left + (L.RL.x + L.RR.x) / 2, y: st.top + L.rimY };
  const a = document.querySelector('.court3d-arc'); if (a && a.style.display !== 'none') { const b = a.getBoundingClientRect(); o.arc = { l: b.left, t: b.top, r: b.right, b: b.bottom }; }
  return o; }"""


def _hit(box, x, y, pad):
    return box['l'] - pad <= x <= box['r'] + pad and box['t'] - pad <= y <= box['b'] + pad


class Puller:
    """one pull, by mouse (desktop) or CDP touch (phone), read the meter at every step"""
    def __init__(self, page, touch):
        self.page, self.touch = page, touch
        self.cdp = page.context.new_cdp_session(page) if touch else None

    def down(self, a):
        self.a = a
        if self.touch:
            self.cdp.send('Input.dispatchTouchEvent', {'type': 'touchStart', 'touchPoints': [{'x': a['x'], 'y': a['y']}]})
        else:
            self.page.mouse.move(a['x'], a['y']); self.page.mouse.down()

    def to(self, dx, dy):
        x, y = self.a['x'] + dx, self.a['y'] + dy
        if self.touch:
            self.cdp.send('Input.dispatchTouchEvent', {'type': 'touchMove', 'touchPoints': [{'x': x, 'y': y}]})
        else:
            self.page.mouse.move(x, y)
        self.page.wait_for_timeout(60)
        return self.page.evaluate(METER)

    def up(self):
        if self.touch:
            self.cdp.send('Input.dispatchTouchEvent', {'type': 'touchEnd', 'touchPoints': []})
        else:
            self.page.mouse.up()

    def cancel(self):
        if self.touch:
            self.cdp.send('Input.dispatchTouchEvent', {'type': 'touchCancel', 'touchPoints': []})
        else:
            self.page.evaluate("(window.__hoop.canvas || document.getElementById('hoopCanvas')).dispatchEvent(new PointerEvent('pointercancel', { pointerId: 1, bubbles: true }))")
            self.page.mouse.up()


def s_power_meter(ctx):
    print('\n(30) Phase 10: taller stage + live power meter in both views, desktop and phone (progression, perfect, cancel, switches, Realistic, Moving Hoop)')
    for (w, hgt, touch) in [(1280, 900, False), (375, 667, True)]:
        c = ctx.browser.new_context(viewport={'width': w, 'height': hgt}, has_touch=touch, is_mobile=touch, device_scale_factor=2 if touch else 1)
        stub = Stub(); page = new_page(c, stub); goto(page); ready(page); pick_mode(page, 'free')
        tag0 = '%dx%d' % (w, hgt)
        if not touch:
            ck(tag0 + ': the desktop stage is at least 360 px tall', page.evaluate("document.getElementById('hoopStage').getBoundingClientRect().height") >= 360,
               page.evaluate("document.getElementById('hoopStage').getBoundingClientRect().height"))
        for view in ('classic', '3d'):
            if view == '3d':
                pick_view(page, '3d')
                timing_meter_3d(page, '%s 3d' % tag0, touch)
                continue
            tag = '%s %s' % (tag0, view)
            page.select_option('#hoopLevel', 'normal'); page.select_option('#hoopPos', 'three_top' if view == 'classic' else 'ft'); page.wait_for_timeout(250)
            page.evaluate("document.getElementById('hoopCourt').scrollTop = 0"); page.wait_for_timeout(120)
            g = page.evaluate(GEOM)
            ck(tag + ': no meter before a pull', not page.evaluate(METER)['visible'])
            pp = page.evaluate('window.__hoop.perfectPull()'); ln = (pp['x'] ** 2 + pp['y'] ** 2) ** 0.5
            ux, uy = pp['x'] / ln, pp['y'] / ln
            a = screen_of(page, page.evaluate('window.__hoop.anchor()'))
            P = Puller(page, touch); P.down(a)
            reads = [P.to(ux * g['maxPull'] * k / 5 * 1.1, uy * g['maxPull'] * k / 5 * 1.1) for k in range(1, 6)]
            ns = [r.get('n') for r in reads]
            ck(tag + ': the meter shows during the pull and rises with it %s' % ns,
               all(r['visible'] for r in reads) and all(ns[i] <= ns[i + 1] for i in range(4)) and ns[0] < 35 and ns[-1] >= 95, ns)
            # 110 % of the max pull may take the pointer past the stage edge: capture keeps the pull, the page stays put
            ck(tag + ': a full pull keeps the drag (pointer capture) without scrolling the page',
               page.evaluate('window.__hoop.state') == 'drag' and page.evaluate('scrollY') == 0)
            last = reads[-1]; ball_now = page.evaluate(GEOM)
            pointer = (a['x'] + ux * g['maxPull'] * 1.1, a['y'] + uy * g['maxPull'] * 1.1)
            clash = []
            if _hit(last['box'], ball_now['ball']['x'], ball_now['ball']['y'], g['R'] + 2): clash.append('ball')
            if _hit(last['box'], g['rim']['x'], g['rim']['y'], 14): clash.append('rim')
            for k in range(0, 11):        # the pull path, from the ball to the pointer
                if _hit(last['box'], a['x'] + (pointer[0] - a['x']) * k / 10, a['y'] + (pointer[1] - a['y']) * k / 10, 6): clash.append('pull path'); break
            if 'arc' in ball_now and not (last['box']['r'] < ball_now['arc']['l'] or last['box']['l'] > ball_now['arc']['r']): clash.append('arc')
            ck(tag + ': the meter is clear of ball, rim, pull path and Arc', clash == [], [clash, last['box'], g['rim'], a])
            per = P.to(pp['x'], pp['y'])
            ck(tag + ': the perfect pull sits on the make tick (Normal) %s vs %s' % (per.get('n'), per.get('tick')),
               per['visible'] and per['tick'] is not None and abs(per['n'] - per['tick']) <= 3, per)
            small = P.to(ux * 3, uy * 3)
            ck(tag + ': back under the cancel threshold the meter goes', not small['visible'] and page.evaluate('window.__hoop.state') == 'drag')
            n0 = last_rel(page); P.up(); page.wait_for_timeout(200)
            ck(tag + ': released under the threshold: nothing shot, no meter', last_rel(page) == n0 and not page.evaluate(METER)['visible'])
            wait_state(page, ['aim'], 9000)
            # a real shot: the meter disappears with the release
            a = screen_of(page, page.evaluate('window.__hoop.anchor()')); P.down(a); P.to(pp['x'] / 2, pp['y'] / 2); P.to(pp['x'], pp['y'])
            n0 = last_rel(page); P.up(); page.wait_for_timeout(40)
            ck(tag + ': released: the meter is gone at once', not page.evaluate(METER)['visible'])
            wait_result(page, n0); wait_state(page, ['aim'], 12000)
            # pointercancel / touchcancel mid-pull
            a = screen_of(page, page.evaluate('window.__hoop.anchor()')); P.down(a); r = P.to(pp['x'], pp['y'])
            P.cancel(); page.wait_for_timeout(120)
            ck(tag + ': cancelled mid-pull: the meter goes, nothing shot', r['visible'] and not page.evaluate(METER)['visible'] and page.evaluate('window.__hoop.state') == 'aim')
            # Realistic: shown, no make tick (the preview rule stays: none)
            page.select_option('#hoopLevel', 'realistic'); page.wait_for_timeout(150)
            a = screen_of(page, page.evaluate('window.__hoop.anchor()')); P.down(a); r = P.to(pp['x'], pp['y'])
            ck(tag + ': Realistic shows power without a make tick', r['visible'] and r['tick'] is None and r['n'] > 0, r)
            P.cancel(); page.wait_for_timeout(120)
            page.select_option('#hoopLevel', 'easy'); page.wait_for_timeout(150)
            a = screen_of(page, page.evaluate('window.__hoop.anchor()')); P.down(a); r = P.to(pp['x'], pp['y'])
            ck(tag + ': Easy reads "% of make" (100 % at the perfect pull)', r['visible'] and r['text'].endswith('of make') and abs(int(r['text'].split('%')[0]) - 100) <= 2, r)
            P.cancel(); page.wait_for_timeout(120)
            page.select_option('#hoopLevel', 'normal')
            # Moving Hoop: power yes, make tick no
            pick_mode(page, 'moving'); page.wait_for_timeout(300)
            a = screen_of(page, page.evaluate('window.__hoop.anchor()')); P.down(a); r = P.to(pp['x'], pp['y'])
            ck(tag + ': Moving Hoop shows power without a make tick', r['visible'] and r['tick'] is None, r)
            # a mode switch mid-pull clears it
            pick_mode(page, 'free'); page.wait_for_timeout(200); P.up(); page.wait_for_timeout(150)
            ck(tag + ': mode switched mid-pull: no meter left', not page.evaluate(METER)['visible'])
            wait_state(page, ['aim'], 12000)
        # Phase 19: renderer switch with the 3D timing meter up (3D -> Classic), then closing the court mid-pull (Classic)
        page.evaluate("window.__hoop.court3d.pressShot(performance.now())"); page.wait_for_timeout(150)
        up3 = page.evaluate('window.__hoop.court3d.meter.visible')
        pick_view(page, 'classic'); page.wait_for_timeout(200)
        m = page.evaluate(METER)
        ck(tag0 + ': view switched with the 3D meter up: no meter left, nothing released, at most one meter element', up3 and not m['visible'] and m['count'] <= 1
           and page.locator('#hoopShotMeter').count() == 0, [up3, m])
        wait_state(page, ['aim'], 9000)
        a = screen_of(page, page.evaluate('window.__hoop.anchor()')); P.down(a); r = P.to(0, 60)
        page.evaluate("document.getElementById('hoopBtn').click()"); page.wait_for_timeout(200); P.up(); page.wait_for_timeout(150)
        ck(tag0 + ': court closed mid-pull: no meter on the page', r['visible'] and not page.evaluate(METER)['visible'])
        ck(tag0 + ': free play / moving hoop: 0 POST', len(stub.prompts) == 0, stub.prompts)
        ck('no unexpected console errors (30 %s)' % tag0, not errors(page), errors(page)[:3])
        page.close(); c.close()



def timing_meter_3d(page, tag, touch):
    """Phase 19: the 3D meter is the timing meter (Space / the touch SHOOT button): it rises while held, shows the green
    window and the ideal tick, gives the feedback on release, hides with "Show Shot Power Meter" off (same timing)"""
    c = 'window.__hoop.court3d'
    page.select_option('#hoopLevel', 'normal'); page.select_option('#hoopPos', 'ft'); page.wait_for_timeout(250)
    ck(tag + ': no meter before a shot', not page.evaluate(c + '.meter.visible'))
    def press():
        if touch:
            b = page.locator('#hoopShootBtn').bounding_box()
            page.dispatch_event('#hoopShootBtn', 'pointerdown', {'pointerId': 9, 'pointerType': 'touch', 'isPrimary': True, 'clientX': b['x'] + 20, 'clientY': b['y'] + 20})
        else:
            page.click('#hoopCanvas3d', position={'x': 30, 'y': 30}); page.keyboard.down('Space')
    def release():
        if touch:
            b = page.locator('#hoopShootBtn').bounding_box()
            page.dispatch_event('#hoopShootBtn', 'pointerup', {'pointerId': 9, 'pointerType': 'touch', 'isPrimary': True, 'clientX': b['x'] + 20, 'clientY': b['y'] + 20})
        else:
            page.keyboard.up('Space')
    press(); fills = []; page.wait_for_timeout(100); m = page.evaluate(c + '.meter')
    for k in range(3):
        page.wait_for_timeout(120); fills.append(page.evaluate(c + '.meter.fill'))
    ck(tag + ': held: the meter shows, rises %s, green window around the ideal point %s' % ([round(f, 2) for f in fills], m['window']),
       m['visible'] and all(fills[i] <= fills[i + 1] for i in range(2)) and fills[-1] > fills[0] and m['window']['from'] < m['window']['ideal'] < m['window']['to'], [fills, m])
    if touch: page.evaluate("document.activeElement && document.activeElement.blur()")
    ck(tag + ': the page did not scroll while held', page.evaluate('scrollY') == 0)
    n0 = last_rel(page); release(); page.wait_for_timeout(80)
    m = page.evaluate(c + '.meter')
    ck(tag + ': released: feedback "%s"' % m['feedback'], m['feedback'] in ('Very Early', 'Early', 'Slightly Early', 'Excellent', 'Slightly Late', 'Late', 'Very Late'), m)
    wait_result(page, n0, 15000)
    for _ in range(80):
        if page.evaluate(c + '.playerInfo().ready'): break
        page.wait_for_timeout(100)
    # Esc / cancel before the release
    page.evaluate(c + '.pressShot(performance.now())'); page.wait_for_timeout(150)
    page.evaluate(c + ".cancelShot('test')"); page.wait_for_timeout(100)
    ck(tag + ': cancelled before the release: the meter goes, nothing shot', not page.evaluate(c + '.meter.visible') and last_rel(page) != 0 and page.evaluate('window.__hoop.state') == 'aim')
    # Realistic: a narrower window; Moving Hoop: the meter too
    w_normal = page.evaluate("(() => { const c = window.__hoop.court3d; c.pressShot(performance.now()); const w = c.attempt.windowMs; c.cancelShot('t'); return w; })()")
    page.select_option('#hoopLevel', 'realistic'); page.wait_for_timeout(150)
    w_real = page.evaluate("(() => { const c = window.__hoop.court3d; c.pressShot(performance.now()); const w = c.attempt.windowMs; c.cancelShot('t'); return w; })()")
    ck(tag + ': Realistic: a narrower green window (%.0f -> %.0f ms)' % (w_normal, w_real), w_real < w_normal)
    page.select_option('#hoopLevel', 'normal'); page.wait_for_timeout(100)
    page.evaluate('window.__hoop.setPowerMeter ? window.__hoop.setPowerMeter(false) : window.__hoop.court3d.setPowerMeter(false)')
    page.evaluate(c + '.pressShot(performance.now())'); page.wait_for_timeout(150)
    m = page.evaluate(c + '.meter'); page.evaluate(c + ".cancelShot('t')")
    ck(tag + ': "Show Shot Power Meter" off: no bar, the same timed shot', not m['visible'] and m['shown'] and not m['enabled'], m)
    page.evaluate('window.__hoop.setPowerMeter ? window.__hoop.setPowerMeter(true) : window.__hoop.court3d.setPowerMeter(true)')
    pick_mode(page, 'moving'); page.wait_for_timeout(300)
    page.evaluate(c + '.pressShot(performance.now())'); page.wait_for_timeout(150)
    ck(tag + ': Moving Hoop shows the timing meter', page.evaluate(c + '.meter.visible'))
    pick_mode(page, 'free'); page.wait_for_timeout(250)
    ck(tag + ': mode switched mid-shot: no meter left, the shot dropped', not page.evaluate(c + '.meter.visible') and page.evaluate(c + '.attempt') is None)
    for _ in range(80):
        if page.evaluate(c + '.playerInfo().ready'): break
        page.wait_for_timeout(100)


NET_SOUNDS = ('ball_swish', 'hit_rim_and_net', 'hit_board_and_net_then_bounce')
LINES = ('2_point', '3_point', 'three_throw', 'logo', 'fullcourt', 'air_ball', 'failed_shot', 'failed_shot_CJ', 'failed_shot_big_smoke',
         'failed_shot__big_smoke_2', 'failed_shot_joke_1', 'failed_shot_joke_2',
         # Phase 12: the "go after" result lines (played at the score)
         'go_after_a_3_or_2', 'go_after_a_3_or_logo_or_full_court', 'go_after_any_point_if_score', 'go_after_logo_or_fulcourt')
# Phase 12: one line at the release, by the shot's category (audio-manifest.json "commentary")
RELEASE_LINES = ('any_point', 'when_throw_any', 'when_throw_three_1', 'when throw_three_2', 'when_throw_three_or_logo', 'when_throw_logo', 'when_full_court')
FT_SCORE = ('three_throw', 'go_after_any_point_if_score')
FT_RELEASE = ('any_point', 'when_throw_any')


def sfx_only(ids):
    return [i for i in ids if i not in LINES and i not in RELEASE_LINES]


def solved_shot(page, k):
    """the solved velocity of the selected spot scaled by k (deterministic contacts): result and the audio files of that ball"""
    page.evaluate("window.__hoop.court3d && window.__hoop.court3d.reset()"); page.wait_for_timeout(60)
    a0 = audio_mark(page); prev = last_rel(page)
    page.evaluate("(k) => { const v = window.__hoop.movingSolutions().fixed; return window.__hoop.shootVelocity({ x: v.x * k, y: v.y * k, z: v.z * k }); }", k)
    r = wait_result(page, prev); page.wait_for_timeout(1600)
    got = [x for x in audio_played(page, a0) if x['ballId'] == r['releaseId']]
    info = page.evaluate('(id) => window.__hoop.audio.info(id)', r['releaseId'])
    wait_state(page, ['aim'], 9000)
    return r, got, info


def one_per_ball(got):
    ids = [x['id'] for x in got]
    lines = [i for i in ids if i in LINES]
    rel = [i for i in ids if i in RELEASE_LINES]
    nets = [i for i in ids if i in NET_SOUNDS]
    same = any(a['id'] == b['id'] and abs(a['at'] - b['at']) < 0.06 for i, a in enumerate(got) for b in got[i + 1:])
    return len(lines) <= 1 and len(rel) <= 1 and len(nets) <= 1 and not same


def s_audio(ctx):
    print('\n(31) Phase 11 audio: real contacts -> files in Classic and 3D, one line per ball, gates (sound off, commentary off, alarm, hidden), court switches, missing file, debug overlay')
    stub = Stub(); page = new_page(ctx, stub)
    missing = []
    page.route('**/assets/audio/sfx/hitting_rim.mp3', lambda route: (missing.append(1), route.fulfill(status=404, body='')))
    warns = []
    page.on('console', lambda m: warns.append(m.text) if m.type == 'warning' else None)
    page.goto(T.BASE + '?hoopdebug=1', wait_until='load'); page.wait_for_timeout(450); ready(page)
    pick_mode(page, 'free')
    page.mouse.click(5, 5)                                         # a gesture: the page may make sound
    au = page.evaluate('({ a: window.__hoop.audio.attached, src: window.__hoop.audio.manifestSource, t: window.__hoop.audio.timers })')
    ck('Classic: audio attached, manifest from audio-manifest.json, one timer', au['a'] is True and au['src'] == 'json' and au['t'] == 1, au)
    page.wait_for_function('window.__hoop.audio.output.loaded.length >= 18', timeout=15000)
    # Classic swish (solved velocity): net sound at N + free-throw line + bounce, once each
    r, got, info = solved_shot(page, 0.995)
    ids = [x['id'] for x in got]
    ck('Classic swish: release line, ball_swish, a free-throw score line, bounce (%s, seq %s)' % (ids, info['seq']), r['made'] and sfx_only(ids)[:1] == ['ball_swish']
       and any(i in FT_SCORE for i in ids) and any(i in FT_RELEASE for i in ids) and 'bounce' in ids and one_per_ball(got), [ids, info])
    # the missing file: skipped with one warning, the rest goes on
    r, got, info = solved_shot(page, 0.9575)
    ids = [x['id'] for x in got]
    w = [x for x in warns if 'hitting_rim' in x]
    ck('a file that fails to load (hitting_rim 404) is skipped with exactly one console.warn; the bounce and the line still play (%s)' % ids,
       len(w) == 1 and 'hitting_rim' not in ids and 'bounce' in ids and not r['made'], [ids, w, info['seq']])
    # overlay: present, no pointer events, not over the ball
    ov = page.evaluate("""(() => { const o = document.getElementById('hoopAudioDebug'); if (!o) return null; const a = window.__hoop.anchor();
        const c = document.getElementById('hoopCanvas').getBoundingClientRect(); return { pe: getComputedStyle(o).pointerEvents, text: o.textContent,
        over: document.elementFromPoint(c.left + a.x * c.width / document.getElementById('hoopCanvas').width, c.top + a.y * c.height / document.getElementById('hoopCanvas').height) === o }; })()""")
    ck('?hoopdebug=1 overlay: ball id, sequence, played files; pointer-events none, not over the ball', ov is not None and ov['pe'] == 'none'
       and ov['text'].startswith('ball ') and 'pred' in ov['text'] and 'played' in ov['text'] and ov['over'] is False, ov)
    # commentary off keeps the SFX
    page.evaluate("FR.store.setPreference('sound.commentary', false)")
    r, got, info = solved_shot(page, 0.995)
    ids = [x['id'] for x in got]
    ck('Commentary off: ball sounds stay, no line (%s)' % ids, 'ball_swish' in ids and not any(i in LINES or i in RELEASE_LINES for i in ids), ids)
    page.evaluate("FR.store.setPreference('sound.commentary', true)")
    # alarm / TTS mid-flight: stop at once, nothing replayed after it ends
    page.evaluate("window.__hoop.court3d && window.__hoop.court3d.reset()")
    a0 = audio_mark(page); prev = last_rel(page)
    page.evaluate("(k) => { const v = window.__hoop.movingSolutions().fixed; return window.__hoop.shootVelocity({ x: v.x * k, y: v.y * k, z: v.z * k }); }", 0.995)
    page.wait_for_timeout(250); page.evaluate('_alarmAudio(true)'); page.wait_for_timeout(50)
    m = page.evaluate('window.__hoop.audio.muted.slice(-1)[0]')
    r = wait_result(page, prev); page.wait_for_timeout(500); page.evaluate('_alarmAudio(false)'); page.wait_for_timeout(1500)
    ids = [x['id'] for x in audio_played(page, a0) if x.get('ballId') == r['releaseId']]
    ck('alarm/TTS starts mid-shot: the court goes silent at once (%s), the net sound and the result line are dropped, not caught up after (%s)' % (m and m['why'], ids),
       m is not None and m['why'] == 'alarm' and len(ids) <= 1 and all(i in RELEASE_LINES for i in ids), [m, ids])   # P12: the release line played before the alarm
    wait_state(page, ['aim'], 9000)
    # hidden tab
    page.evaluate("Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' }); document.dispatchEvent(new Event('visibilitychange'))")
    r, got, info = solved_shot(page, 0.995)
    page.evaluate("delete document.visibilityState; document.dispatchEvent(new Event('visibilitychange'))")
    ck('tab hidden: no file starts (%s)' % [x['id'] for x in got], got == [], got)
    # 3D: same director, real 3D contacts
    l2 = page.evaluate('window.__hoop.listeners')
    pick_view(page, '3d')
    ck('3D: audio re-attached to the 3D court, one timer', page.evaluate('window.__hoop.audio.attached') is True and page.evaluate('window.__hoop.audio.timers') == 1)
    page.select_option('#hoopQuality', 'low'); page.wait_for_timeout(150)
    r, got, info = solved_shot(page, 0.995)
    ids = [x['id'] for x in got]
    ck('3D swish: release line, ball_swish, a free-throw score line, once each (%s, seq %s)' % (ids, info['seq']), r['made'] and sfx_only(ids)[:1] == ['ball_swish']
       and any(i in FT_SCORE for i in ids) and one_per_ball(got), [ids, info])
    r, got, info = solved_shot(page, 1.0525)
    ids = [x['id'] for x in got]
    ck('3D bank (seq %s): board sound first, net sound, line (%s)' % (info['seq'], ids), r['made'] and info['seq'].startswith('B')
       and sfx_only(ids)[0] in ('ball_hit_backboard', 'hit_board_and_net_then_bounce') and one_per_ball(got), [ids, info])
    r, got, info = solved_shot(page, 0.90)
    ids = [x['id'] for x in got]
    ck('3D air ball: only the release line, bounce + air_ball (%s)' % ids, not r['made'] and info['seq'] == 'F' and set(ids) <= {'bounce', 'air_ball', *FT_RELEASE} and 'air_ball' in ids, [ids, info])
    # back and forth: no leftover listener or timer
    for v in ('classic', '3d', 'classic'):
        pick_view(page, v)
    ck('court switches: one audio timer, listeners as before (%d)' % page.evaluate('window.__hoop.listeners'),
       page.evaluate('window.__hoop.audio.timers') == 1 and page.evaluate('window.__hoop.listeners') == l2 and page.evaluate('window.__hoop.audio.attached') is True)
    # sound off
    page.evaluate("FR.store.setPreference('sound.enabled', false)")
    r, got, info = solved_shot(page, 0.995)
    page.evaluate("FR.store.setPreference('sound.enabled', true)")
    ck('sound off: nothing from the court (%s)' % [x['id'] for x in got], got == [])
    # closing the game detaches everything
    page.evaluate('window.__hoop.close && window.__hoop.close()'); page.wait_for_timeout(200)
    ck('no unexpected console errors (31)', not errors(page), errors(page)[:3])
    page.close()



# ------------------------------------------------------------------ Phase 12
GLB_PATH = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'web', 'assets', 'models', 'basketball', 'court.glb')
SHOTS_DIR = os.environ.get('HOOP_SHOTS_DIR')        # optional: where to save the Phase 12 screenshots


def glb_requests(urls):
    """court model requests (Phase 13: the shooter's own shooter.glb is counted by scenario 39)"""
    return [u for u in urls if u.endswith('.glb') and not u.endswith('/shooter.glb')]


def wait_model(page, ms=30000):
    page.wait_for_function("(() => { const c = window.__hoop.court3d; return !!c && ['ready', 'error'].includes(c.modelInfo().state); })()", timeout=ms)
    return page.evaluate('window.__hoop.court3d.modelInfo()')


def shot(page, name):
    if SHOTS_DIR:
        os.makedirs(SHOTS_DIR, exist_ok=True)
        page.screenshot(path=os.path.join(SHOTS_DIR, name + '.png'))


def inside_screen(page, sel):
    return page.evaluate("(s) => { const e = document.querySelector(s), r = document.getElementById('hoop3dScreen'); return !!(e && r && r.contains(e)); }", sel)


COURT_ORDER = "[...document.getElementById('hoopCourt').children].map(e => e.id || e.className)"


def s_3d_screen(ctx):
    print('\n(32) Phase 12 Immersive screen: own container, court model (lazy, once), alignment, no themes, HUD pass-through, fullscreen (+ mid-flight), no reminder from fullscreen, Back to Classic')
    stub = Stub(); page = new_page(ctx, stub); page.add_init_script("sessionStorage.setItem('fr_greeted', '1')")
    urls = track_requests(page); goto(page); ready(page)
    page.wait_for_function('window.__hoop.mounted === true', timeout=8000)
    order0 = page.evaluate(COURT_ORDER)
    pick_mode(page, 'free'); prev = last_rel(page); perfect(page); wait_result(page, prev); wait_state(page, ['aim'], 9000)
    page.select_option('#hoopTheme', 'night'); page.wait_for_timeout(100)
    ck('Classic (and a Classic theme change) never requests the court model', glb_requests(urls) == [] and page.evaluate('window.__hoop.classicTheme') == 'night')
    pick_view(page, '3d')
    info = wait_model(page)
    size = os.path.getsize(GLB_PATH)
    ck('3D: the court model loads once from assets/models/basketball/court.glb (%d B served = %d B on disk, %d ms)' % (info['bytes'], size, info['loadMs']),
       info['state'] == 'ready' and len(glb_requests(urls)) == 1 and glb_requests(urls)[0].endswith('/assets/models/basketball/court.glb') and info['bytes'] == size, [info, glb_requests(urls)])
    m = info['measured']; pl = info['placed']
    ck('aligned to the physics: floor top at y = 0 (%.4f), one uniform scale %.4f, the target-end board/hoop/support hidden %s' % (m['floor']['top'], info['scale'], pl['hidden']),
       abs(m['floor']['top']) < 0.002 and sorted(pl['hidden']) == ['Backboard_Left_1', 'Hoop_Left_2', 'Hoop_Support_Left'] and info['plainFloor'] is False and info['inScene'])
    ck('the court model covers the 28 m game court (x %.2f..%.2f, z %.2f..%.2f)' % (m['floor']['minX'], m['floor']['maxX'], m['floor']['minZ'], m['floor']['maxZ']),
       m['floor']['minX'] < -1.576 and m['floor']['maxX'] > 26.424 and m['floor']['minZ'] < -7.5 and m['floor']['maxZ'] > 7.5)
    fr = m['farRim']
    ck('far end scenery: its rim at regulation height %.3f m, mirrored (x %.3f), scale %.4f' % (fr['centre']['y'], fr['centre']['x'], pl['farScale']),
       abs(fr['centre']['y'] - 3.041) < 0.01 and abs(fr['centre']['x'] - 24.848) < 0.01 and abs(fr['centre']['z']) < 0.01)
    si = page.evaluate('window.__hoop.court3d.sceneInfo()')
    ck('no theme in 3D (a saved Classic theme does not come back): evening scene #040507, theme picker hidden, quality picker shown',
       si['theme'] is None and si['clear'] == '#040507' and not page.locator('#hoopTheme').is_visible() and page.locator('#hoopQuality').is_visible(), [si['theme'], si['clear']])
    ck('the game hoop is the target: board = collider box, opaque', si['boardMaterial']['transparent'] is False
       and all(abs(si['boardBox'][k][a] - si['boardCollider'][k][a]) < 1e-6 for k in ('min', 'max') for a in 'xyz'))
    ck('its own screen in the stage: canvas, HUD and panel; the page controls moved in', page.locator('#hoop3dScreen').count() == 1
       and inside_screen(page, '#hoopCanvas3d') and inside_screen(page, '#hoopPos') and inside_screen(page, '#hoopMode') and inside_screen(page, '#hoopStatus')
       and inside_screen(page, '#hoopShoot') and inside_screen(page, '#hoopStats') and inside_screen(page, '#hoopFullscreen') and inside_screen(page, '#hoopBackClassic'))
    hud = page.evaluate("""(() => { const s = document.querySelector('#hoop3dScreen .h3-stats'), r = s.getBoundingClientRect();
        return { pe: getComputedStyle(s).pointerEvents, hud: getComputedStyle(document.querySelector('#hoop3dScreen .h3-hud')).pointerEvents,
                 hit: document.elementFromPoint(r.left + 5, r.top + r.height / 2).id }; })()""")
    ck('decorative HUD lets the pointer through to the canvas', hud['pe'] == 'none' and hud['hud'] == 'none' and hud['hit'] == 'hoopCanvas3d', hud)
    btn = page.evaluate("(() => { const b = document.getElementById('hoopFullscreen').getBoundingClientRect(); return document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2).id; })()")
    ck('panel buttons capture inside their own area', btn == 'hoopFullscreen', btn)
    a = screen_of(page, page.evaluate('window.__hoop.anchor()'))
    ck('the held ball is not under the panel', page.evaluate("(([x, y]) => document.elementFromPoint(x, y).id)", [a['x'], a['y']]) == 'hoopCanvas3d')
    shot(page, 'p12_free_throw')
    prev = last_rel(page); perfect(page); r = wait_result(page, prev); wait_state(page, ['aim'], 9000)
    ck('a drag shot in the new screen: made, HUD counts it', r['made'] and page.evaluate('window.__hoop.court3d.session').get('made', 0) >= 1, r['kind'])
    for spot, name in (('three_wing_right', 'p12_right_wing_three'), ('logo', 'p12_logo'), ('full_court', 'p12_full_court')):
        page.select_option('#hoopPos', spot); page.wait_for_timeout(250)
        cam = page.evaluate('window.__hoop.court3d.sceneInfo()')
        ok = cam['rimOnScreen']['x'] > 0 and cam['rimOnScreen']['x'] < cam['W'] and cam['rimOnScreen']['y'] > 0 and cam['rimOnScreen']['y'] < cam['H']
        ck('%s: per-spot camera keeps the rim in the frame' % spot, ok, cam['rimOnScreen'])
        shot(page, name)
    page.select_option('#hoopPos', 'ft'); page.wait_for_timeout(200)
    # fullscreen from the button (a real click = a user gesture)
    W0 = page.evaluate('window.__hoop.layout().W')
    page.click('#hoopFullscreen'); page.wait_for_timeout(500)
    fs = page.evaluate('window.__hoop.court3d.fullscreen')
    lay = page.evaluate('window.__hoop.layout()')
    ck('Fullscreen: the screen goes fullscreen (%s), camera / render size / pull scale follow (W %d -> %d)' % (fs, W0, lay['W']),
       fs in ('api', 'css') and page.evaluate('window.__hoop.fullscreen') is True and lay['W'] > W0 and page.evaluate("document.body.classList.contains('hoop-fs')"), [fs, W0, lay])
    ck('fullscreen: the real Fullscreen API on the container', fs == 'api' and page.evaluate("document.fullscreenElement && document.fullscreenElement.id") == 'hoop3dScreen', fs)
    a = screen_of(page, page.evaluate('window.__hoop.anchor()'))
    ck('fullscreen: hit testing uses the new size (the ball is where it is drawn)', page.evaluate("(([x, y]) => document.elementFromPoint(x, y).id)", [a['x'], a['y']]) == 'hoopCanvas3d')
    prev = last_rel(page); perfect(page); r = wait_result(page, prev); wait_state(page, ['aim'], 9000)
    ck('fullscreen: a drag shot plays (made)', r['made'], r['kind'])
    page.select_option('#hoopQuality', 'low'); page.wait_for_timeout(150); page.select_option('#hoopQuality', 'high'); page.wait_for_timeout(150)
    ck('quality changes in fullscreen rebuild the scene, never re-download the model', len(glb_requests(urls)) == 1 and page.evaluate('window.__hoop.court3d.modelInfo().inScene')
       and page.evaluate('window.__hoop.court3d.fullscreen') == fs)
    shot(page, 'p12_fullscreen_free_throw')
    page.evaluate('document.exitFullscreen()'); page.wait_for_timeout(500)       # what the browser does on Esc
    ck('Esc / leaving fullscreen: state synced from fullscreenchange, layout back (W %d)' % page.evaluate('window.__hoop.layout().W'),
       page.evaluate('window.__hoop.court3d.fullscreen') is None and page.evaluate('window.__hoop.fullscreen') is False
       and page.evaluate('window.__hoop.layout().W') == W0 and not page.evaluate("document.body.classList.contains('hoop-fs')"))
    # mid-flight fullscreen: same shot, same contacts, one release, one release line
    page.select_option('#hoopPos', 'three_wing_right'); page.wait_for_timeout(150)
    base = shot_trace(page, k=1.06)
    def toggle():
        page.click('#hoopFullscreen'); page.wait_for_timeout(120); page.evaluate('document.exitFullscreen().catch(() => {})')
    a0 = audio_mark(page)
    sw = shot_trace(page, mid=toggle, k=1.06)
    page.wait_for_timeout(1200)
    rel = page.evaluate('window.__hoop.lastResult.releaseId')
    got = [x for x in audio_played(page, a0) if x.get('ballId') == rel]
    ids = [x['id'] for x in got]
    rl = [i for i in ids if i in RELEASE_LINES]; res = [i for i in ids if i in LINES]
    ck('fullscreen toggled mid-flight: same result and contact sequence, one result (%d contacts)' % len(base[1]), base == sw and base[0] is not None, [base, sw])
    ck('... and at most one release line and one result line for that ball (%s)' % ids, len(rl) <= 1 and len(res) <= 1 and one_per_ball(got), ids)
    page.select_option('#hoopPos', 'ft'); page.wait_for_timeout(150)
    # reminder: armed text, fullscreen make sends nothing, after leaving one deliberate make sends once
    pick_mode(page, 'reminder'); arm(page, 'fullscreen proof reminder')
    page.click('#hoopFullscreen'); page.wait_for_timeout(400)
    ck('fullscreen with a reminder on the ball: told nothing sends from here', 'nothing gets sent' in page.inner_text('#hoopStatus').lower() and page.evaluate('window.__hoop.armed'))
    prev = last_rel(page); perfect(page); r = wait_result(page, prev); page.wait_for_timeout(4200)
    ck('fullscreen make: 0 POST, reminder still on the ball, ball racked again', r['made'] and len(stub.prompts) == 0 and page.evaluate('window.__hoop.armed')
       and page.evaluate('window.__hoop.state') == 'aim', [len(stub.prompts), page.evaluate('window.__hoop.state')])
    page.evaluate("window.__hoop.court3d.screen.root.querySelector('.h3-exit').click()")
    try: page.wait_for_function("window.__hoop.fullscreen === false && !document.fullscreenElement", timeout=6000)
    except Exception: pass
    ck('Exit fullscreen button: back in the page', page.evaluate('window.__hoop.fullscreen') is False and page.evaluate('document.fullscreenElement') is None)
    perfect(page); wait_posts(page, stub, 1)
    ck('out of fullscreen: one deliberate make sends exactly 1 POST with the armed text', len(stub.prompts) == 1 and stub.prompts[0].get('task_input') == 'fullscreen proof reminder', len(stub.prompts))
    # Back to Classic from the panel, during fullscreen: exits fullscreen, restores the page
    pick_mode(page, 'free')
    page.click('#hoopFullscreen'); page.wait_for_timeout(400)
    page.click('#hoopBackClassic')
    page.wait_for_function("window.__hoop.renderer === 'classic'", timeout=5000); page.wait_for_timeout(400)
    ck('Back to Classic (from fullscreen): Classic court, fullscreen ended, screen removed', page.evaluate('window.__hoop.classicMounted')
       and page.evaluate('document.fullscreenElement') is None and page.locator('#hoop3dScreen').count() == 0 and page.evaluate('window.__hoop.fullscreen') is False)
    ck('the page controls are back where they were', page.evaluate(COURT_ORDER) == order0 and not page.locator('#hoop3dScreen').count()
       and page.evaluate("document.getElementById('hoopPos').closest('#hoopOpts') !== null"), [page.evaluate(COURT_ORDER), order0])
    ck('Classic keeps its own theme', page.evaluate('window.__hoop.classicTheme') == 'night')
    pick_view(page, '3d'); info2 = wait_model(page)
    ck('3D again: the model comes back (%s)' % info2['state'], info2['state'] == 'ready')
    ck('no unexpected console errors (32)', not errors(page), errors(page)[:3])
    page.close()


def s_3d_screen_edges(ctx):
    print('\n(33) Phase 12 edges: leave while the model loads, model error, no Fullscreen API (CSS fallback), no WebGL, narrow phone')
    # leave while the model is still loading
    stub = Stub(); page = new_page(ctx, stub); page.add_init_script("sessionStorage.setItem('fr_greeted', '1')")
    urls = track_requests(page)
    held = []
    page.route('**/court.glb', lambda route: held.append(route))     # held: the model is still on its way
    goto(page); ready(page); pick_mode(page, 'free')
    pick_view(page, '3d')
    st = page.evaluate('window.__hoop.court3d.modelInfo().state')
    load_vis = page.evaluate("!document.querySelector('#hoop3dScreen .h3-load').hidden")
    page.click('#hoopBackClassic'); page.wait_for_function("window.__hoop.renderer === 'classic'", timeout=5000)
    for r_ in held:
        try: r_.continue_()                                           # the response arrives after the player left
        except Exception: pass
    page.wait_for_timeout(1500)
    ck('leaving while the model loads (%s, loading box shown %s): Classic, no late model, no error' % (st, load_vis), st == 'loading' and load_vis
       and page.evaluate('window.__hoop.renderer') == 'classic' and page.locator('#hoop3dScreen').count() == 0 and not errors(page), errors(page)[:3])
    prev = last_rel(page); perfect(page); r = wait_result(page, prev)
    ck('Classic plays after it', r is not None)
    page.unroute('**/court.glb')
    page.close()
    # model error: playable plain court, Keep playing / Back to Classic
    stub = Stub(); page = new_page(ctx, stub); page.add_init_script("sessionStorage.setItem('fr_greeted', '1')")
    page.route('**/court.glb', lambda route: route.fulfill(status=404, body=''))
    goto(page); ready(page); pick_mode(page, 'free'); pick_view(page, '3d')
    info = wait_model(page)
    box = page.evaluate("(() => { const b = document.querySelector('#hoop3dScreen .h3-load'); return { shown: !b.hidden, text: b.textContent }; })()")
    ck('model 404: error box with Keep playing / Back to Classic, plain floor kept (no black screen)', info['state'] == 'error' and box['shown']
       and 'Keep playing' in box['text'] and 'Back to Classic' in box['text'] and info['plainFloor'] is True, [info['state'], box])
    page.click('text=Keep playing'); page.wait_for_timeout(100)
    prev = last_rel(page); perfect(page); r = wait_result(page, prev)
    ck('model 404: the 3D court still plays (made)', r['made'], r['kind'])
    shot(page, 'p12_model_error_plain_court')
    ck('no unexpected console errors (33 model error)', not errors(page), errors(page)[:3])
    page.close()
    # no Fullscreen API: CSS fallback over the viewport with an exit button, restored after
    stub = Stub(); page = new_page(ctx, stub); page.add_init_script("sessionStorage.setItem('fr_greeted', '1')")
    page.add_init_script("Element.prototype.requestFullscreen = undefined; Element.prototype.webkitRequestFullscreen = undefined; Object.defineProperty(document, 'fullscreenEnabled', { get: () => false });")
    goto(page); ready(page); pick_mode(page, 'free'); pick_view(page, '3d'); wait_model(page)
    page.evaluate('window.scrollTo(0, 0)')
    page.click('#hoopFullscreen'); page.wait_for_timeout(300)
    r0 = page.evaluate("(() => { const r = document.getElementById('hoop3dScreen').getBoundingClientRect(); return [r.left, r.top, r.width, r.height, innerWidth, innerHeight]; })()")
    ck('no Fullscreen API: CSS fallback fills the viewport (%s)' % r0, page.evaluate('window.__hoop.court3d.fullscreen') == 'css'
       and r0[0] == 0 and r0[1] == 0 and r0[2] == r0[4] and r0[3] == r0[5] and page.locator('#hoop3dScreen .h3-exit').is_visible(), r0)
    lay = page.evaluate('window.__hoop.layout()')
    ck('CSS fallback: the canvas and pull scale follow the viewport', lay['W'] >= r0[4] - 2 and lay['H'] >= r0[5] - 2, lay)
    shot(page, 'p12_fullscreen_css_fallback')
    prev = last_rel(page); perfect(page); r = wait_result(page, prev); wait_state(page, ['aim'], 9000)
    ck('CSS fallback: a drag shot plays', r['made'], r['kind'])
    page.focus('#hoopStage'); page.keyboard.press('Escape'); page.wait_for_timeout(300)
    ck('Esc leaves the CSS fallback; the stage is back in the page', page.evaluate('window.__hoop.court3d.fullscreen') is None
       and page.evaluate("document.getElementById('hoop3dScreen').getBoundingClientRect().width") < r0[4])
    ck('no unexpected console errors (33 css fallback)', not errors(page), errors(page)[:3])
    page.close()
    # narrow phone: the panel starts folded, the ball stays free, the controls open on demand
    c2 = ctx.browser.new_context(viewport={'width': 390, 'height': 760}, device_scale_factor=1, is_mobile=True, has_touch=True)
    stub = Stub(); page = new_page(c2, stub); page.add_init_script("sessionStorage.setItem('fr_greeted', '1')")
    goto(page); ready(page); pick_mode(page, 'free'); pick_view(page, '3d'); wait_model(page)
    folded = page.evaluate("document.querySelector('#hoop3dScreen .h3-panel').classList.contains('collapsed')")
    a = screen_of(page, page.evaluate('window.__hoop.anchor()'))
    ck('phone: the panel starts folded, the ball is free to grab', folded and page.evaluate("(([x, y]) => document.elementFromPoint(x, y).id)", [a['x'], a['y']]) == 'hoopCanvas3d')
    page.click('#hoop3dScreen .h3-row-top button:nth-child(3)'); page.wait_for_timeout(100)
    ck('phone: Controls opens the spot / mode / level pickers', page.locator('#hoopPos').is_visible() and page.locator('#hoopMode').is_visible())
    shot(page, 'p12_phone_controls')
    ck('no unexpected console errors (33 phone)', not errors(page), errors(page)[:3])
    page.close(); c2.close()


def s_3d_renders(ctx):
    print('\n(34) Phase 12 renders: swish, bank and rim-out drawn at their contacts on the court model (contact log)')
    stub = Stub(); page = new_page(ctx, stub); page.add_init_script("sessionStorage.setItem('fr_greeted', '1')")
    goto(page); ready(page); pick_mode(page, 'free'); pick_view(page, '3d'); wait_model(page)
    page.select_option('#hoopQuality', 'high'); page.wait_for_timeout(200)
    want = {}
    for k in [0.995 + i * 0.0005 for i in range(-40, 160)]:
        rr = page.evaluate("(k) => window.__hoop.court3d.probeVelocity(k)", k)
        if not rr: continue
        surf = [c['surface'] for c in rr['contacts'] if c['surface'] != 'floor']
        if rr['made'] and rr['kind'] == 'swish' and 'swish' not in want: want['swish'] = (k, rr)
        if rr['made'] and rr['kind'] == 'bank' and 'bank' not in want: want['bank'] = (k, rr)
        if not rr['made'] and 'rim' in surf and 'rim_out' not in want: want['rim_out'] = (k, rr)
        if len(want) == 3: break
    ck('the 3 kinds exist from the free-throw spot (%s)' % sorted(want), len(want) == 3, sorted(want))
    for kind, (k, rr) in sorted(want.items()):
        first = next((c for c in rr['contacts'] if c['surface'] != 'floor' and c['surface'] != 'net'), None) or next((c for c in rr['contacts'] if c['surface'] == 'net'), None)
        page.evaluate("window.__hoop.court3d.reset()"); page.wait_for_timeout(80)
        page.evaluate('window.__hoop.court3d.debug.hold(true)')
        rid = page.evaluate("(k) => { const v = window.__hoop.movingSolutions().fixed; return window.__hoop.shootVelocity({ x: v.x * k, y: v.y * k, z: v.z * k }); }", k)
        t = first['t'] if first else 1.0
        page.evaluate('(t) => window.__hoop.court3d.debug.advance(t)', t); page.wait_for_timeout(120)
        drawn = page.evaluate('window.__hoop.court3d.debug.drawnBall()')
        log = [c for c in page.evaluate('window.__hoop.court3d.contacts') if c['releaseId'] == rid]
        shot(page, 'p12_render_%s' % kind)
        page.evaluate('window.__hoop.court3d.debug.hold(false)')
        page.wait_for_timeout(2500)
        res = page.evaluate('window.__hoop.lastResult')
        real = [c['surface'] for c in page.evaluate('window.__hoop.court3d.contacts') if c['releaseId'] == rid]
        dry = [c['surface'] for c in rr['contacts']]
        ck('%s render: frame drawn at the first contact (%s, t %.3f s), ball at (%.2f, %.2f, %.2f); real contact log %s = dry run %s; result %s' % (
            kind, first and first['surface'], t, drawn['x'], drawn['y'], drawn['z'], real[:4], dry[:4], res and res['kind']),
            res and res['releaseId'] == rid and real[:len(dry)] == dry[:len(real)] and len(real) > 0 and (res['kind'] == rr['kind']), [real, dry, res and res['kind']])
        wait_state(page, ['aim'], 9000)
    ck('no unexpected console errors (34)', not errors(page), errors(page)[:3])
    page.close()



def s_audio_late_manifest(ctx):
    print('\n(35) Phase 12 review: audio-manifest.json held until the first ball is in flight; that ball keeps its release line and gets one score line')
    stub = Stub(); page = new_page(ctx, stub); page.add_init_script("sessionStorage.setItem('fr_greeted', '1')")
    held = []
    page.route('**/assets/audio/audio-manifest.json', lambda route: held.append(route))
    goto(page); ready(page); pick_mode(page, 'free')
    page.mouse.click(5, 5)                                         # a gesture: the page may make sound
    page.wait_for_function('window.__hoop.audio.output.loaded.length >= 18', timeout=15000)   # the built-in table's files
    ck('manifest still on its way when the ball is thrown (source %s, %d held)' % (page.evaluate('window.__hoop.audio.manifestSource'), len(held)),
       page.evaluate('window.__hoop.audio.manifestSource') == 'fallback' and len(held) == 1)
    director0 = page.evaluate('window.__hoop.audio.director === window.__hoop.audio.director')
    a0 = audio_mark(page); prev = last_rel(page)
    page.evaluate("(k) => { window.__p12dir = window.__hoop.audio.director; const v = window.__hoop.movingSolutions().fixed; return window.__hoop.shootVelocity({ x: v.x * k, y: v.y * k, z: v.z * k }); }", 0.995)
    page.wait_for_timeout(150)
    flying = page.evaluate('window.__hoop.state')
    for r_ in held:
        r_.continue_()                                             # the manifest arrives mid-flight
    page.wait_for_function("window.__hoop.audio.manifestSource === 'json'", timeout=8000)
    r = wait_result(page, prev); page.wait_for_timeout(1600)
    got = [x for x in audio_played(page, a0) if x.get('ballId') == r['releaseId']]
    ids = [x['id'] for x in got]
    same = page.evaluate('window.__p12dir === window.__hoop.audio.director')
    info = page.evaluate('(id) => window.__hoop.audio.info(id)', r['releaseId'])
    ck('mid-flight manifest (%s): same director kept, category free_throw kept' % flying, director0 and same and info and info['category'] == 'free_throw', [same, info and info['category']])
    ck('first ball: exactly one release line, one free-throw score line, swish + bounce (%s)' % ids, r['made']
       and len([i for i in ids if i in RELEASE_LINES]) == 1 and len([i for i in ids if i in LINES]) == 1 and any(i in FT_SCORE for i in ids)
       and 'ball_swish' in ids and 'bounce' in ids and one_per_ball(got), ids)
    wait_state(page, ['aim'], 9000)
    page.evaluate("FR.store.setPreference('sound.commentary', false)")
    r2, got2, _ = solved_shot(page, 0.995)
    ids2 = [x['id'] for x in got2]
    ck('after the swap the gates still hold: commentary off -> no line, ball sounds stay (%s)' % ids2, 'ball_swish' in ids2 and not any(i in LINES or i in RELEASE_LINES for i in ids2), ids2)
    page.evaluate("FR.store.setPreference('sound.commentary', true)")
    ck('no unexpected console errors (35)', not errors(page), errors(page)[:3])
    page.close()



def hud3d(page):
    return page.evaluate("(() => { const c = window.__hoop.court3d; return { shots: c.session.shots, made: c.session.made, text: document.querySelector('#hoop3dScreen .h3-stats').textContent }; })()")


def ft_total(page):
    v = page.evaluate('window.__hoop.stats')
    r = next(x for x in v['rows'] if x['positionId'] == 'ft')
    return r['manual']['attempts'], r['manual']['makes'], r['assisted']['attempts']


def s_stats_real_input(ctx):
    print('\n(36) Phase 13/19 "Shots 0": real Space shots count in the HUD, the stats box and after reload; a refused grab says why (reduced motion, no reminder on the ball); ?hoopdebug=1 trace')
    stub = Stub(); page = new_page(ctx, stub); page.add_init_script("sessionStorage.setItem('fr_greeted', '1')")
    page.goto(T.BASE + '?hoopdebug=1', wait_until='load'); page.wait_for_timeout(450); ready(page)
    pick_mode(page, 'free'); pick_view(page, '3d'); wait_model(page)
    page.select_option('#hoopPos', 'ft'); page.wait_for_timeout(250); wait_shooter(page)
    shot(page, 'p13_before_shots')
    ready3d(page); prev = last_rel(page); space_shot(page, 880); r1 = wait_result(page, prev); wait_state(page, ['aim'], 9000)
    h = hud3d(page)
    ck('real Space shot (made %s): HUD Shots 1 Made %d' % (r1['made'], h['made']), h['shots'] == 1 and h['made'] == (1 if r1['made'] else 0) and 'Shots 1' in h['text'], h)
    ready3d(page); prev = last_rel(page); space_shot(page, 90); r2 = wait_result(page, prev); wait_state(page, ['aim'], 9000)
    h = hud3d(page)
    ck('a far too early real Space shot (miss) adds a shot, not a make', not r2['made'] and h['shots'] == 2 and h['made'] == (1 if r1['made'] else 0), h)
    ready3d(page); n0 = last_rel(page)
    cv = page.locator('#hoopCanvas3d').bounding_box(); page.mouse.click(cv['x'] + cv['width'] / 2, cv['y'] + cv['height'] * 0.55); page.wait_for_timeout(300)
    ck('a left click is not a shot (and the trace says so)', last_rel(page) == n0 and hud3d(page)['shots'] == 2
       and any('no shot' in l for l in page.evaluate('window.__hoop.court3d.inputLog')), page.evaluate('window.__hoop.court3d.inputLog')[-2:])
    page.click('#hoopShoot'); prev = n0; r3 = wait_result(page, prev); wait_state(page, ['aim'], 9000)
    ck('Shoot for me counts (assisted)', hud3d(page)['shots'] == 3 and ft_total(page)[2] == 1, [hud3d(page), ft_total(page)])
    page.click('#hoopStatsBtn' if page.locator('#hoopStatsBtn').count() else '#hoop3dScreen >> text=Stats'); page.wait_for_timeout(200)
    hp = page.evaluate("(() => { const cv = document.getElementById('hoopCanvas3d').getBoundingClientRect(); return { x: cv.left + cv.width / 2, y: cv.top + cv.height * 0.55 }; })()")
    ck('stats box open: the player\'s part of the court is still the canvas under the pointer', page.evaluate("(([x, y]) => document.elementFromPoint(x, y).id)", [hp['x'], hp['y']]) == 'hoopCanvas3d')
    ready3d(page); prev = last_rel(page); space_shot(page, 880); wait_result(page, prev); wait_state(page, ['aim'], 9000)
    m, mk, asst = ft_total(page)
    ck('stats box open: the Space shot counts; records: %d manual (%d made) + %d assisted' % (m, mk, asst), hud3d(page)['shots'] == 4 and m == 3 and asst == 1)
    box = page.inner_text('#hoopStats')
    ck('the stats box shows them (no "No shots yet")', 'No shots yet' not in box and ('%d/%d made' % (mk + (1 if r3['made'] else 0), 4)) in box, box[:120])
    dbg = page.evaluate("document.querySelector('#hoop3dScreen .h3-debug').textContent")
    ck('?hoopdebug=1: trace of input -> release -> result -> storage', 'press #' in dbg and 'release #' in dbg and 'result #' in dbg and 'store saved' in dbg, dbg[-300:])
    shot(page, 'p13_after_shots_debug')
    page.reload(wait_until='load'); page.wait_for_timeout(600); ready(page)
    ck('after reload (same origin): the records stay', ft_total(page) == (m, mk, asst), ft_total(page))
    # Reminder mode with nothing loaded: the grab says why instead of nothing
    pick_mode(page, 'reminder'); pick_view(page, '3d'); page.wait_for_timeout(300)
    space_shot(page, 120); page.wait_for_timeout(200)
    ck('Reminder mode, no reminder loaded: a Space press explains it, hint too', 'No reminder on the ball yet' in page.inner_text('#hoopStatus')
       and 'Reminder mode' in page.evaluate("document.querySelector('#hoop3dScreen .h3-hint').textContent"), page.inner_text('#hoopStatus'))
    ck('no unexpected console errors (36)', not errors(page), errors(page)[:3])
    page.close()
    # reduced motion (device or Settings > Motion): drag is off by design; say so; Have a go counts
    stub = Stub(); page = new_page(ctx, stub, reduced=True); page.add_init_script("sessionStorage.setItem('fr_greeted', '1')")
    goto(page); ready(page); pick_mode(page, 'free'); pick_view(page, '3d'); page.wait_for_timeout(300)
    n0 = last_rel(page)
    perfect(page); page.wait_for_timeout(300)
    ck('reduced motion: a Space shot is refused with the reason and the way back (status + hint)', last_rel(page) == n0 and 'Motion is set to reduced' in page.inner_text('#hoopStatus')
       and 'Reduced motion' in page.evaluate("document.querySelector('#hoop3dScreen .h3-hint').textContent"), page.inner_text('#hoopStatus'))
    shot(page, 'p13_reduced_refused')
    page.click('#hoopShoot'); r = wait_result(page, n0)
    ck('reduced motion: Have a go counts in the HUD', page.evaluate('window.__hoop.court3d.session.shots') == 1, page.evaluate('window.__hoop.court3d.session'))
    pick_view(page, 'classic'); page.wait_for_timeout(300)
    page.evaluate("document.getElementById('hoopStatus').textContent = ''")
    perfect(page); page.wait_for_timeout(300)
    ck('reduced motion, Classic: the same explanation', 'Motion is set to reduced' in page.inner_text('#hoopStatus'), page.inner_text('#hoopStatus'))
    ck('no unexpected console errors (36 reduced)', not errors(page), errors(page)[:3])
    page.close()



def cam_of(page):
    return page.evaluate('window.__hoop.court3d.sceneInfo()')


def bg_point(page):
    """a canvas point well away from the held ball (upper middle of the court)"""
    return page.evaluate("""(() => { const r = document.getElementById('hoopCanvas3d').getBoundingClientRect(); return { x: r.left + r.width * 0.5, y: r.top + r.height * 0.32 }; })()""")


def s_free_view(ctx):
    print('\n(37) Phase 18 free camera: desktop = fullscreen only (WASD / Q E / right-drag / wheel / Shift+wheel / R, with inertia), never shoots, never moves the shot; phone keeps Free View')
    stub = Stub(); page = new_page(ctx, stub); page.add_init_script("sessionStorage.setItem('fr_greeted', '1')")
    goto(page); ready(page); pick_mode(page, 'free'); pick_view(page, '3d'); wait_model(page)
    page.select_option('#hoopPos', 'ft'); page.wait_for_timeout(250)
    cm = lambda: page.evaluate('window.__hoop.court3d.cameraMode')
    fvp = lambda: page.evaluate('window.__hoop.court3d.freeView')
    hint = lambda: page.evaluate("document.querySelector('#hoop3dScreen .h3-hint').textContent")
    b = bg_point(page); n0 = last_rel(page); a0 = audio_mark(page); posts0 = len(stub.prompts)
    # outside fullscreen: the camera of before (no Free View button, no WASD, no right-drag)
    base = cam_of(page)
    ck('desktop, not fullscreen: no Free View button, the camera is the spot view', not page.locator('#hoopFreeView').is_visible() and fvp() is None and not cm()['fullscreen'])
    page.focus('#hoopStage'); page.keyboard.down('w'); page.wait_for_timeout(300); page.keyboard.up('w')
    page.mouse.move(b['x'], b['y']); page.mouse.down(button='right')
    for k in range(1, 6): page.mouse.move(b['x'] + 20 * k, b['y']); page.wait_for_timeout(10)
    page.mouse.up(button='right'); page.wait_for_timeout(200)
    c = cam_of(page)
    ck('not fullscreen: W and right-drag move nothing', fvp() is None and all(abs(c['camera'][k] - base['camera'][k]) < 1e-6 for k in 'xyz') and cm()['keys'] == [], [c['camera'], base['camera']])
    # fullscreen: the free camera
    sy0 = page.evaluate('window.scrollY')
    page.click('#hoopFullscreen'); page.wait_for_timeout(400)
    m = cm()
    ck('fullscreen: the free camera is on (by fullscreen), the reset button reads R, the hint lists the controls', m['fullscreen'] and m['freeView'] and m['by'] == 'fs'
       and page.locator('#hoopToShooter').is_visible() and 'R' in page.inner_text('#hoopToShooter') and 'WASD' in hint() and 'Right-drag' in hint(), [m, hint()])
    b = bg_point(page); fv0 = fvp()
    page.mouse.move(b['x'], b['y']); page.mouse.down(button='right')
    for k in range(1, 11): page.mouse.move(b['x'] + 14.3 * k, b['y']); page.wait_for_timeout(10)
    page.mouse.up(button='right'); page.wait_for_timeout(200)
    fv1 = fvp(); turn = (fv1['yaw'] - fv0['yaw']) * 180 / 3.14159265
    ck('right-drag: the look turns (%.0f deg), the eye stays, no throw' % turn, 40 < turn < 50 and fv1['eye'] == fv0['eye'] and last_rel(page) == n0 and page.evaluate('window.__hoop.state') == 'aim', [turn, fv1])
    page.mouse.move(b['x'], b['y']); page.mouse.down()
    for k in range(1, 8): page.mouse.move(b['x'] + 15 * k, b['y'] + 6 * k); page.wait_for_timeout(10)
    page.mouse.up(); page.wait_for_timeout(200)
    ck('left-drag off the ball: neither turns the camera nor throws', fvp()['yaw'] == fv1['yaw'] and fvp()['eye'] == fv1['eye'] and last_rel(page) == n0)
    page.mouse.move(b['x'], b['y']); page.keyboard.down('Shift'); page.mouse.wheel(0, -100); page.keyboard.up('Shift'); page.wait_for_timeout(500)
    fv1s = fvp()
    ck('Shift+wheel: only the height changes (+%.2f m)' % (fv1s['eye']['y'] - fv1['eye']['y']), 0.25 < fv1s['eye']['y'] - fv1['eye']['y'] < 0.45
       and abs(fv1s['eye']['x'] - fv1['eye']['x']) < 0.02 and abs(fv1s['eye']['z'] - fv1['eye']['z']) < 0.02, [fv1['eye'], fv1s['eye']])
    page.mouse.move(b['x'], b['y']); page.mouse.wheel(0, 100); page.wait_for_timeout(30)        # (back: forward runs into the shooter's head clearance)
    mid = fvp()['eye']
    for _ in range(30):
        page.wait_for_timeout(50)
        if not cm()['moving']: break
    fv2 = fvp()
    dz = math.dist([fv2['eye'][k] for k in 'xyz'], [fv1s['eye'][k] for k in 'xyz']); dm = math.dist([mid[k] for k in 'xyz'], [fv1s['eye'][k] for k in 'xyz'])
    ck('wheel: zooms along the look, eased in (%.2f m after 30 ms, %.2f m in all), the arc stays' % (dm, dz), 0.6 < dz < 1.2 and dm < dz - 0.05
       and page.evaluate('window.__hoop.layout().arcDeg') == base.get('arcDeg', page.evaluate('window.__hoop.layout().arcDeg')), [dm, dz])
    fv3 = fv2
    ck('the page never scrolled during camera control', page.evaluate('window.scrollY') == sy0)
    page.keyboard.down('w'); page.wait_for_timeout(350); page.keyboard.up('w'); page.wait_for_timeout(30)
    gl = fvp()['eye']; glide = cm()['moving']; page.wait_for_timeout(900)
    fv4 = fvp(); d = math.dist([fv4['eye']['x'], fv4['eye']['z']], [fv3['eye']['x'], fv3['eye']['z']])
    ck('W walks forward (%.2f m) with inertia: still gliding just after key up, then at rest' % d, d > 0.8 and glide and fv4['eye'] != gl and not cm()['moving'], [d, glide])
    page.keyboard.down('e'); page.wait_for_timeout(250); page.keyboard.up('e'); page.wait_for_timeout(600)
    ck('E climbs', fvp()['eye']['y'] > fv4['eye']['y'] + 0.3)
    page.keyboard.down('q'); page.wait_for_timeout(3000); page.keyboard.up('q'); page.wait_for_timeout(600)
    ck('Q down to the floor and no further (eye y %.2f)' % fvp()['eye']['y'], fvp()['eye']['y'] >= 0.35 - 1e-6)
    page.keyboard.down('d'); page.wait_for_timeout(100); page.evaluate("window.dispatchEvent(new Event('blur'))"); page.wait_for_timeout(50)
    ck('blur: held keys dropped, the camera stops', cm()['keys'] == [] and not cm()['moving'])
    typed = page.evaluate("""(() => { const i = document.createElement('input'); document.getElementById('hoop3dScreen').appendChild(i); i.focus();
        i.dispatchEvent(new KeyboardEvent('keydown', { key: 'w', bubbles: true })); const k = window.__hoop.court3d.cameraMode.keys.slice();
        i.dispatchEvent(new KeyboardEvent('keyup', { key: 'w', bubbles: true })); i.remove(); return k; })()""")
    ck('typing in a field never moves the camera', typed == [], typed)
    ck('camera controls: no release, no sound line, no POST', last_rel(page) == n0 and len(stub.prompts) == posts0
       and not [x for x in audio_played(page, a0) if x.get('id') in LINES or x.get('id') in RELEASE_LINES])
    page.focus('#hoopStage'); page.keyboard.press('r'); page.wait_for_timeout(150)
    c = cam_of(page)
    ck('R: the camera is back at the shooter (still free)', all(abs(c['camera'][k] - c['viewEye'][k]) < 1e-6 for k in 'xyz') and c['freeView'], [c['camera'], c['viewEye']])
    # a throw from a moved camera (stepped back, up and turned): same shooter frame as the default view
    page.mouse.move(b['x'], b['y'])
    for _ in range(3): page.mouse.wheel(0, 100); page.wait_for_timeout(60)
    page.keyboard.down('e'); page.wait_for_timeout(200); page.keyboard.up('e')
    page.mouse.move(b['x'], b['y']); page.mouse.down(button='right')
    for k in range(1, 6): page.mouse.move(b['x'] - 8 * k, b['y'] + 3 * k); page.wait_for_timeout(10)
    page.mouse.up(button='right'); page.wait_for_timeout(900)
    moved = fvp()
    ck('camera moved off the shooter view (eye %s, yaw %.1f deg)' % ({k: round(v, 2) for k, v in moved['eye'].items()}, moved['yaw'] * 57.2958),
       moved['eye'] != page.evaluate('window.__hoop.court3d.sceneInfo().viewEye'))
    a = screen_of(page, page.evaluate('window.__hoop.anchor()'))
    vis = page.evaluate("(([x, y]) => { const e = document.elementFromPoint(x, y); return e && e.id; })", [a['x'], a['y']])
    shot(page, 'p18_fullscreen_camera_turned')
    prev = last_rel(page); perfect(page); r = wait_result(page, prev); wait_state(page, ['aim'], 9000)
    ck('left-drag on the ball from the moved camera (hit-tested at %s): a perfect pull still scores (%s)' % (vis, r['kind']), vis == 'hoopCanvas3d' and r['made'], [vis, r['kind']])
    # looking around during the flight; fullscreen exit mid-flight: one result, the camera back at the spot
    prev = last_rel(page); perfect(page); page.wait_for_timeout(120)
    page.mouse.move(b['x'], b['y']); page.mouse.down(button='right')
    for k in range(1, 6): page.mouse.move(b['x'] - 12 * k, b['y'] + 4 * k); page.wait_for_timeout(10)
    page.mouse.up(button='right')
    page.focus('#hoopStage'); page.keyboard.down('a'); page.wait_for_timeout(120)
    page.click('#hoopFullscreen'); page.wait_for_timeout(300); page.keyboard.up('a')
    m = cm()
    ck('fullscreen exit: the free camera ends, keys dropped', not m['fullscreen'] and not m['freeView'] and m['keys'] == [] and not page.locator('#hoopToShooter').is_visible(), m)
    r2 = wait_result(page, prev); wait_state(page, ['aim'], 9000); page.wait_for_timeout(900)
    c = cam_of(page)
    ck('... one result for that throw (%s), the camera glides back to the spot view' % r2['kind'], r2['releaseId'] > prev
       and all(abs(c['camera'][k] - c['viewEye'][k]) < 1e-6 for k in 'xyz'), [c['camera'], c['viewEye']])
    page.focus('#hoopStage'); page.keyboard.down('w'); page.wait_for_timeout(250); page.keyboard.up('w'); page.wait_for_timeout(100)
    c2 = cam_of(page)
    ck('after leaving fullscreen W does nothing again', fvp() is None and all(abs(c2['camera'][k] - c['camera'][k]) < 1e-6 for k in 'xyz'))
    # the API Free View (tests, the phone's mode) still works out of fullscreen; a renderer switch ends it
    page.evaluate('window.__hoop.court3d.setFreeView(true)'); page.wait_for_timeout(100)
    pick_view(page, 'classic'); page.wait_for_timeout(200); pick_view(page, '3d'); page.wait_for_timeout(300)
    ck('a renderer switch ends Free View', page.evaluate('window.__hoop.court3d.freeView') is None and page.get_attribute('#hoopFreeView', 'aria-pressed') == 'false')
    ck('no unexpected console errors (37)', not errors(page), errors(page)[:3])
    page.close()
    # phone: the button is in the folded column; one finger looks, two fingers pan / pinch
    c2 = ctx.browser.new_context(viewport={'width': 390, 'height': 760}, device_scale_factor=1, is_mobile=True, has_touch=True)
    stub = Stub(); page = new_page(c2, stub); page.add_init_script("sessionStorage.setItem('fr_greeted', '1')")
    goto(page); ready(page); pick_mode(page, 'free'); pick_view(page, '3d'); wait_model(page)
    ck('phone: Free View reachable in the folded panel', page.locator('#hoopFreeView').is_visible())
    page.tap('#hoopFreeView'); page.wait_for_timeout(100)
    cdp = page.context.new_cdp_session(page); b = bg_point(page); n0 = last_rel(page)
    f0 = page.evaluate('window.__hoop.court3d.freeView')
    cdp.send('Input.dispatchTouchEvent', {'type': 'touchStart', 'touchPoints': [{'x': b['x'], 'y': b['y']}]})
    for k in range(1, 8): cdp.send('Input.dispatchTouchEvent', {'type': 'touchMove', 'touchPoints': [{'x': b['x'] + 12 * k, 'y': b['y']}]}); page.wait_for_timeout(15)
    cdp.send('Input.dispatchTouchEvent', {'type': 'touchEnd', 'touchPoints': []}); page.wait_for_timeout(100)
    f1 = page.evaluate('window.__hoop.court3d.freeView')
    ck('phone: one finger on the court looks around, no throw', f1['yaw'] != f0['yaw'] and f1['eye'] == f0['eye'] and last_rel(page) == n0)
    p1, p2 = {'x': b['x'] - 40, 'y': b['y']}, {'x': b['x'] + 40, 'y': b['y']}
    cdp.send('Input.dispatchTouchEvent', {'type': 'touchStart', 'touchPoints': [dict(p1, id=1), dict(p2, id=2)]})
    for k in range(1, 8):
        cdp.send('Input.dispatchTouchEvent', {'type': 'touchMove', 'touchPoints': [{'x': p1['x'] - 8 * k, 'y': p1['y'], 'id': 1}, {'x': p2['x'] + 8 * k, 'y': p2['y'], 'id': 2}]}); page.wait_for_timeout(15)
    cdp.send('Input.dispatchTouchEvent', {'type': 'touchEnd', 'touchPoints': []}); page.wait_for_timeout(100)
    f2 = page.evaluate('window.__hoop.court3d.freeView')
    ck('phone: two fingers pinch moves the eye, no throw', f2['eye'] != f1['eye'] and last_rel(page) == n0, [f1['eye'], f2['eye']])
    shot(page, 'p13_free_view_phone')
    ck('no unexpected console errors (37 phone)', not errors(page), errors(page)[:3])
    page.close(); c2.close()



def shooter_of(page):
    return page.evaluate('window.__hoop.court3d.shooterInfo()')


def wait_shooter(page, ms=30000):
    page.wait_for_function("() => { const c = window.__hoop.court3d; return !!c && ['ready', 'error'].includes(c.shooterInfo().state); }", timeout=ms)


SHOT_END = {'FreeThrow': 57 / 30, 'TwoPointer': 47 / 30, 'ThreePointer': 53 / 30, 'Logo': 63 / 30, 'FullCourt': 71 / 30}
SHOT_TABLE = {'ft': ('FreeThrow', 58, 25), 'mid_range': ('TwoPointer', 48, 16), 'three_top': ('ThreePointer', 54, 17),
              'logo': ('Logo', 64, 20), 'full_court': ('FullCourt', 72, 22)}


def shooter_cam(page, kind='side', dist=3.6):
    """Free View camera beside (side) or in front-right of (3/4) the shooter, from the shooter's own placement"""
    si = shooter_of(page); pl = si['info']['place'] if si.get('info') else {'x': si['group']['x'], 'z': si['group']['z'], 'yaw': si['group']['heading']}
    fx, fz = math.sin(pl['yaw']), math.cos(pl['yaw']); rx, rz = -fz, fx
    cx, cz = pl['x'] + fx * 0.5, pl['z'] + fz * 0.5
    if kind == 'side': eye = {'x': cx + rx * dist, 'y': 1.45, 'z': cz + rz * dist}
    else: eye = {'x': cx + (rx * 0.75 + fx * 0.66) * dist, 'y': 1.7, 'z': cz + (rz * 0.75 + fz * 0.66) * dist}
    page.evaluate("([e, t]) => window.__hoop.court3d.setFreeViewPose(e, t)", [eye, {'x': cx, 'y': 1.25, 'z': cz}]); page.wait_for_timeout(200)


def traced_shot(page, how='drag', settle=2600, mid=None):
    """one shot with the per-frame shooter trace on; returns (result, trace)"""
    wait_state(page, ['aim'], 12000); page.wait_for_timeout(150)
    page.evaluate('window.__hoop.court3d.shooterTrace(true)')
    prev = last_rel(page)
    if how == 'drag': drag(page, page.evaluate('window.__hoop.perfectPull()'), steps=12, release=False); page.wait_for_timeout(450); page.mouse.up()
    elif how == 'fast': drag(page, page.evaluate('window.__hoop.perfectPull()'), steps=1)
    elif how == 'space': page.focus('#hoopStage'); page.keyboard.press('Space')
    elif how == 'weak': weak(page)
    elif how == 'lock':           # Phase 15: the style is switched back mid-pull; this attempt keeps the style it started with
        drag(page, page.evaluate('window.__hoop.perfectPull()'), steps=12, release=False); page.wait_for_timeout(200)
        page.evaluate("window.__hoop.court3d.setShotStyle('normal')"); page.wait_for_timeout(250)
        page.mouse.up()
    if mid: page.wait_for_timeout(mid[0]); mid[1]()
    r = wait_result(page, prev, 12000); page.wait_for_timeout(settle)
    return r, page.evaluate('window.__hoop.court3d.shooterTrace(false)')


def shot_stats(tr):
    vis = [x for x in tr if x['visible']]
    shot = [x for x in tr if x['mode'] == 'shot']
    rel = sorted({x['releaseId'] for x in shot if x['state'] in ('fly', 'scored') and x['releaseId'] not in (None, -1)})   # Phase 17: not during a windup
    hold_err = [x['err'] for x in vis if x['mode'] == 'hold' and x['err'] is not None and x['mix'] >= 1]
    pre = [x['err'] for x in vis if x['mode'] == 'shot' and not x['handoff'] and x['err'] is not None and x['mix'] >= 1]
    ho = next((i for i, x in enumerate(tr) if x['mode'] == 'shot' and x['handoff']), None)
    step = None
    if ho:
        a, b = tr[ho - 1]['ball'], tr[ho]['ball']; step = math.dist([a['x'], a['y'], a['z']], [b['x'], b['y'], b['z']])
    toes = [min(x['toeR']['y'], x['toeL']['y']) for x in vis if x['toeR'] and x['mode'] == 'shot']
    toe0 = [min(x['toeR']['y'], x['toeL']['y']) for x in vis if x['toeR'] and x['mode'] == 'hold']
    hips = [x['hips'] for x in vis if x['hips'] and x['mode'] == 'shot']
    pl = shot[0]['place'] if shot else None
    fwd = None
    if hips and pl:
        fx, fz = math.sin(pl['yaw']), math.cos(pl['yaw'])
        along = [(h['x'] - pl['x']) * fx + (h['z'] - pl['z']) * fz for h in hips]; fwd = along[-1] - along[0]
    times = [x['time'] for x in shot]
    return {'clips': sorted({x['shotClip'] for x in shot}), 'releases': rel, 'monotonic': all(b >= a - 1e-9 for a, b in zip(times, times[1:])),
            'done': any(x['done'] for x in tr) or (bool(shot) and shot[-1]['time'] > 0.9 * max(x['time'] for x in shot) and any(x['mode'] != 'shot' for x in tr[tr.index(shot[-1]):])
                                                    and shot[-1]['time'] >= SHOT_END.get(shot[-1]['shotClip'], 99) - 0.05), 'hold': max(hold_err) if hold_err else None, 'pre': max(pre) if pre else None,
            'handoffTime': tr[ho]['time'] if ho else None, 'handoffSim': tr[ho]['simT'] if ho else None, 'step': step,
            'lift': (max(toes) - min(toe0)) if toes and toe0 else None, 'forward': fwd, 'n': len(tr)}


def s_shooter(ctx):
    print('\n(39) Phase 14 the approved v5 shooter: five clips by category, hands on the one ball, hand-off to the core, no drift, Space / fast pull / Free View mid-flight, reduced motion, one fetch, credit')
    stub = Stub(); page = new_page(ctx, stub); page.add_init_script("sessionStorage.setItem('fr_greeted', '1')")
    gets = []
    page.on('request', lambda r: gets.append(r.url) if 'shooter.glb' in r.url else None)
    goto(page); ready(page); pick_mode(page, 'free')
    page.wait_for_timeout(600)
    ck('Classic never asks for the shooter model', gets == [], gets)
    pick_view(page, '3d'); wait_model(page); wait_shooter(page)
    si = shooter_of(page); inf = si['info']
    ck('3D: the v5 shooter loads once (%d B, %s), in the scene, hidden at the shooter\'s own eyes, no credit yet' % (si['bytes'], si['url'].split('/')[-1]),
       si['state'] == 'ready' and si['loads'] == 1 and len(gets) == 1 and gets[0].endswith('shooter.glb?v=%d' % SHOOTER_URL_VERSION) and si['inScene'] and not si['visible'] and not si['credit'], si)
    clips = {c['name']: c for c in inf['clips']}
    ck('rig: 17 skinned meshes, 191 joints, ~44.6k triangles, the five clips with their release times (+ the Phase 15 fadeaway)',
       inf['meshes'] == 17 and inf['joints'] == 191 and 40000 < inf['triangles'] < 50000 and sorted(clips) == sorted([v[0] for v in SHOT_TABLE.values()] + [FADE])
       and all(abs(clips[n]['duration'] - (f - 1) / 30) < 1e-3 and abs(clips[n]['releaseTime'] - (r - 1) / 30) < 1e-6 for n, f, r in SHOT_TABLE.values()), inf['clips'])
    page.evaluate('window.__hoop.court3d.setFreeView(true)'); page.wait_for_timeout(250)
    ck('Free View at the eyes: the body stays hidden', not shooter_of(page)['visible'])
    page.evaluate(REFOLD)
    page.select_option('#hoopPos', 'ft'); page.wait_for_timeout(300); page.evaluate(REFOLD)
    shooter_cam(page, 'side'); page.wait_for_timeout(200)
    si = shooter_of(page); cr = page.inner_text('#hoop3dScreen .h3-credit')
    ck('camera moved away: the shooter and its credit are shown (%s)' % cr, si['visible'] and si['credit'] and 'Man Player' in cr and 'RiverofCreative' in cr
       and 'CC BY 4.0' in cr and 'five shot animations' in cr, cr)
    links = page.evaluate("[...document.querySelectorAll('#hoop3dScreen .h3-credit a')].map(a => [a.href, a.target, a.rel])")
    ck('credit links: the Man Player page and the licence, new tab, noopener', len(links) == 2 and 'sketchfab.com/3d-models/man-player-4c7133dbb06e4136891d59231372d818' in links[0][0]
       and links[1][0].startswith('https://creativecommons.org/licenses/by/4.0') and all(l[1] == '_blank' and 'noopener' in l[2] for l in links), links)
    ck('hold: the drawn ball is the clip\'s ball anchor (%.2f cm), both hands on it' % (100 * (si['ballToAnchor'] or 0)),
       si['info']['mode'] == 'hold' and si['ballToAnchor'] is not None and si['ballToAnchor'] < 0.005 and si['ballMix'] == 1, si)
    shot(page, 'p14_shooter_hold')
    worst = {'hold': 0, 'pre': 0}
    lifts, fwds = {}, {}
    for sid, (clip, frames, relf) in SHOT_TABLE.items():
        page.select_option('#hoopPos', sid); page.wait_for_timeout(350); page.evaluate(REFOLD)
        wait_state(page, ['aim'], 12000); shooter_cam(page, 'side', 4.4 if sid in ('logo', 'full_court') else 3.6)
        n0 = page.evaluate('window.__hoop.court3d.session.shots')
        r, tr = traced_shot(page)
        st = shot_stats(tr)
        lifts[clip], fwds[clip] = st['lift'], st['forward']
        worst['hold'] = max(worst['hold'], st['hold'] or 0); worst['pre'] = max(worst['pre'], st['pre'] or 0)
        n1 = page.evaluate('window.__hoop.court3d.session.shots')
        ck('%s (%s): plays %s once (release #%s, no restart), hand-off at the clip Release %.3f s (sim %.3f s), clip runs to its end; %s, Shots +%d'
           % (sid, shooter_of(page)['category'], st['clips'], st['releases'], st['handoffTime'] or -1, st['handoffSim'] or -1, r['kind'], n1 - n0),
           st['clips'] == [clip] and len(st['releases']) == 1 and st['monotonic'] and st['done'] and abs(st['handoffTime'] - (relf - 1) / 30) < 0.02
           and st['handoffSim'] <= 0.21 and n1 - n0 == 1, st)
        ck('%s: ball on the clip\'s anchor relative to the hand: hold %.2f cm, before Release %.2f cm; hand-off step %.1f cm/frame'
           % (sid, 100 * (st['hold'] or 0), 100 * (st['pre'] or 0), 100 * (st['step'] or 0)),
           st['hold'] is not None and st['hold'] < 0.005 and st['pre'] is not None and st['pre'] < 0.02 and st['step'] is not None and st['step'] < 0.12, st)
    shot(page, 'p14_shooter_after')
    ck('feet: free throw toes stay down (%.1f cm), two %.1f < three %.1f < logo %.1f < full court %.1f cm' % tuple(100 * lifts[c] for c in ('FreeThrow', 'TwoPointer', 'ThreePointer', 'Logo', 'FullCourt')),
       lifts['FreeThrow'] < 0.02 and 0.05 < lifts['TwoPointer'] < lifts['ThreePointer'] < lifts['Logo'] < lifts['FullCourt'] and 0.35 < lifts['FullCourt'] < 0.5, lifts)
    ck('hips travel forward on logo (%.2f m) and full court (%.2f m), the free throw stays put (%.2f m)' % (fwds['Logo'], fwds['FullCourt'], fwds['FreeThrow']),
       fwds['Logo'] > 0.3 and fwds['FullCourt'] > fwds['Logo'] and abs(fwds['FreeThrow']) < 0.06, fwds)
    # two shots in a row: the body comes back to the same spot (no drift build-up)
    page.select_option('#hoopPos', 'full_court'); page.wait_for_timeout(350); page.evaluate(REFOLD)
    wait_state(page, ['aim'], 12000); page.wait_for_timeout(600)
    h0 = shooter_of(page)['hips']; p0 = shooter_of(page)['info']['place']
    traced_shot(page); traced_shot(page); page.wait_for_timeout(700)
    h2 = shooter_of(page)['hips']; p2 = shooter_of(page)['info']['place']
    ck('two full-court shots in a row: placement and hips back where they started (%.1f cm)' % (100 * math.dist([h0['x'], h0['z']], [h2['x'], h2['z']])),
       math.dist([h0['x'], h0['z']], [h2['x'], h2['z']]) < 0.01 and abs(p0['x'] - p2['x']) < 1e-6 and abs(p0['z'] - p2['z']) < 1e-6, [h0, h2])
    # a wing: turned to the rim; Space; a very fast pull
    page.select_option('#hoopPos', 'three_wing_left'); page.wait_for_timeout(350); page.evaluate(REFOLD)
    wait_state(page, ['aim'], 12000); shooter_cam(page, 'q')
    pl = shooter_of(page)['info']['place']; fx, fz = math.sin(pl['yaw']), math.cos(pl['yaw'])
    rx, rz = 0 - pl['x'], 0 - pl['z']; dd = math.hypot(rx, rz)
    ck('left wing: the body faces the rim (cos %.4f)' % ((fx * rx + fz * rz) / dd), (fx * rx + fz * rz) / dd > 0.995, pl)
    for how in ('space', 'fast'):
        r, tr = traced_shot(page, how)
        st = shot_stats(tr)
        ck('left wing, %s: ThreePointer, bounded hand-off (sim %.3f s), ball on the anchor before Release (%.2f cm), %s' % (how, st['handoffSim'] or -1, 100 * (st['pre'] or 0), r['kind']),
           st['clips'] == ['ThreePointer'] and len(st['releases']) == 1 and st['handoffSim'] is not None and 0.11 <= st['handoffSim'] <= 0.21
           and (st['pre'] or 0) < 0.02 and st['done'], st)
    shot(page, 'p14_shooter_wing')
    # Free View turned on mid-flight: the clip already running, at the right time, never restarted
    page.select_option('#hoopPos', 'three_top'); page.wait_for_timeout(350); page.evaluate(REFOLD)
    wait_state(page, ['aim'], 12000)
    page.evaluate('window.__hoop.court3d.setFreeView(false)'); page.wait_for_timeout(500)
    r, tr = traced_shot(page, 'drag', mid=(350, lambda: (page.evaluate('window.__hoop.court3d.setFreeView(true)'), shooter_cam(page, 'side'))))
    first = next((x for x in tr if x['visible']), None)
    st = shot_stats(tr)
    ck('Free View on mid-flight: the body appears mid-clip (%.3f s into ThreePointer), one release, the clip runs on to its end' % (first['time'] if first else -1),
       first is not None and first['mode'] == 'shot' and first['time'] > 0.3 and len(st['releases']) == 1 and st['monotonic'] and st['done'], st)
    # a spot change while the ball flies does not swap the clip
    wait_state(page, ['aim'], 12000)
    page.evaluate('window.__hoop.court3d.shooterTrace(true)')
    prev = last_rel(page); drag(page, page.evaluate('window.__hoop.perfectPull()'), steps=6)
    page.wait_for_timeout(150); page.evaluate("window.__hoop.setPosition('ft')"); wait_result(page, prev, 12000); page.wait_for_timeout(2400)
    st = shot_stats(page.evaluate('window.__hoop.court3d.shooterTrace(false)'))
    ck('spot changed mid-flight: the shot keeps the clip it started with (%s)' % st['clips'], st['clips'] == ['ThreePointer'], st)
    # fullscreen, Free View off/on, two quality rebuilds: no new fetch
    page.click('#hoopFullscreen'); page.wait_for_timeout(300); page.evaluate('document.exitFullscreen().catch(() => {})'); page.wait_for_timeout(300)
    page.evaluate('window.__hoop.court3d.setFreeView(false)'); page.wait_for_timeout(200)
    si = shooter_of(page)
    ck('Free View off: the shooter and its credit are hidden', not si['visible'] and not si['credit'], si)
    page.evaluate("window.__hoop.court3d.setQuality('low')"); page.wait_for_timeout(500)
    page.evaluate("window.__hoop.court3d.setQuality('high')"); page.wait_for_timeout(500)
    page.evaluate('window.__hoop.court3d.setFreeView(true)'); page.wait_for_timeout(300); shooter_cam(page, 'side')
    si = shooter_of(page)
    ck('fullscreen + Free View off/on + two quality rebuilds: still 1 fetch, the same shooter back in the new scene', si['loads'] == 1 and len(gets) == 1 and si['inScene'] and si['visible'], [si['loads'], gets])
    # reduced motion: static poses, no lift, the ball still in the hands
    page.emulate_media(reduced_motion='reduce'); page.wait_for_timeout(300); wait_state(page, ['aim'], 9000)
    unfold = page.evaluate(UNFOLD, '#hoopShoot')
    page.evaluate('window.__hoop.court3d.shooterTrace(true)')
    prev = last_rel(page); page.click('#hoopShoot')
    try: wait_result(page, prev, 12000)
    except Exception: pass
    page.wait_for_timeout(1500)
    tr = page.evaluate('window.__hoop.court3d.shooterTrace(false)')
    if unfold: page.evaluate(REFOLD)
    vis = [x for x in tr if x['visible'] and x['hips']]
    hy = [x['hips']['y'] for x in vis]; tt = {round(x['time'], 4) for x in tr}
    errs = [x['err'] for x in vis if x['mode'] == 'hold' and x['err'] is not None]
    ck('reduced motion: only the hold and release poses (%s), no jump (hips %.3f..%.3f m), the ball on the anchor in the hold (%.2f cm)' % (sorted(tt), min(hy), max(hy), 100 * max(errs or [0])),
       tt <= {0.0, round(clips['ThreePointer']['releaseTime'], 4)} and max(hy) - min(hy) < 0.12 and max(errs or [1]) < 0.005, sorted(tt))
    page.emulate_media(reduced_motion='no-preference'); page.wait_for_timeout(150)
    pick_view(page, 'classic'); page.wait_for_timeout(200)
    ck('Classic again: no shooter', page.evaluate('window.__hoop.court3d') is None or shooter_of(page)['state'] in ('idle', 'error'))
    ck('no unexpected console errors (39)', not errors(page), errors(page)[:3])
    page.close()
    # a model that is not the v5 shooter (e.g. an old cached file): refused, the game plays exactly as before
    stub = Stub(); page = new_page(ctx, stub); page.add_init_script("sessionStorage.setItem('fr_greeted', '1')")
    court = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'web', 'assets', 'models', 'basketball', 'court.glb'), 'rb').read()
    page.route('**/shooter.glb*', lambda route: route.fulfill(status=200, body=court, headers={'content-type': 'model/gltf-binary'}))
    goto(page); ready(page); pick_mode(page, 'free'); pick_view(page, '3d'); wait_model(page); wait_shooter(page)
    si = shooter_of(page)
    n0 = page.evaluate('window.__hoop.court3d.session.shots'); prev = last_rel(page); perfect(page); r = wait_result(page, prev)
    ck('a model without the v5 clips is refused (%s); the shot still plays and counts' % si['error'],
       si['state'] == 'error' and 'shooter-model' in (si['error'] or '') and page.evaluate('window.__hoop.court3d.session.shots') == n0 + 1, si)
    page.close()


FADE = 'Turnaround_TwoHand'


def five_clip_glb():
    """the served GLB with the fadeaway removed (what an older five-clip shooter.glb looks like)"""
    import struct
    b = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'web', 'assets', 'models', 'basketball', 'shooter.glb'), 'rb').read()
    jl = struct.unpack_from('<I', b, 12)[0]; j = json.loads(b[20:20 + jl]); rest = b[20 + jl:]
    j['animations'] = [a for a in j['animations'] if a['name'] != FADE]
    sh = j['scenes'][0]['extras']['shooter']; sh['clips'].pop(FADE, None); sh['variants'] = {}
    js = json.dumps(j, separators=(',', ':')).encode(); js += b' ' * (-len(js) % 4)
    return struct.pack('<III', 0x46546C67, 2, 12 + 8 + len(js) + len(rest)) + struct.pack('<II', len(js), 0x4E4F534A) + js + rest


def fade_checks(page, tr, label):
    """one V9 fadeaway shot from its trace: facing the rim (the clip throws along +z), the core released from the ball in
    the hands (drawn = core at the hand-off), the drawn ball on the core after it, the landing about a metre back"""
    st = shot_stats(tr); si = shooter_of(page)
    shot_tr = [x for x in tr if x['mode'] == 'shot']
    pl = shot_tr[0]['place'] if shot_tr else None
    face = None
    if pl:
        e = page.evaluate('window.__hoop.court3d.sceneInfo().viewEye')
        hx, hz = 0 - e['x'], 0 - e['z']; n = math.hypot(hx, hz)
        face = (math.sin(pl['yaw']) * hx + math.cos(pl['yaw']) * hz) / n
    ho = next((x for x in tr if x['mode'] == 'shot' and x['handoff'] and x['core']), None)
    gap = math.dist([ho['ball'][k] for k in 'xyz'], [ho['core'][k] for k in 'xyz']) if ho else None
    after = [math.dist([y['ball'][k] for k in 'xyz'], [y['core'][k] for k in 'xyz']) for y in tr if y['core'] and y['mode'] == 'shot' and y['handoff']]
    return st, {'face': face, 'gap': gap, 'after': max(after) if after else None}


def fade_shot(page, how='drag', settle=3400, during=None):
    """a V9 fadeaway attempt with the per-frame trace and a watch on the windup: when the core really released, what was
    counted / heard before that, and whether anything during the windup (`during`) made a second release"""
    wait_state(page, ['aim'], 12000); page.wait_for_timeout(150)
    for _ in range(80):                                # the last clip's recovery done (a real player waits for the body)
        i = shooter_of(page)['info']
        if not i or i['mode'] in ('hold', 'none') and not i['fading']: break
        page.wait_for_timeout(60)
    page.evaluate('window.__hoop.court3d.shooterTrace(true)')
    prev = last_rel(page); n0 = page.evaluate('window.__hoop.court3d.session.shots'); a0 = audio_mark(page)
    if how == 'drag': drag(page, page.evaluate('window.__hoop.perfectPull()'), steps=12, release=False); page.wait_for_timeout(300); page.mouse.up()
    elif how == 'fast': drag(page, page.evaluate('window.__hoop.perfectPull()'), steps=1)
    elif how == 'space': page.focus('#hoopStage'); page.keyboard.press('Space')
    elif how == 'weak': weak(page)
    watch = []
    for k in range(60):
        w = page.evaluate('window.__hoop.court3d.windup'); stt = page.evaluate('window.__hoop.state')
        watch.append({'state': stt, 'w': w, 'shots': page.evaluate('window.__hoop.court3d.session.shots') - n0,
                      'heard': [x['id'] for x in audio_played(page, a0)]})
        if during and k == 8: during()
        if stt not in ('windup',) and w and w['fired']: break
        page.wait_for_timeout(60)
    r = wait_result(page, prev, 12000); page.wait_for_timeout(settle)
    tr = page.evaluate('window.__hoop.court3d.shooterTrace(false)')
    pre = [x for x in watch if x['state'] == 'windup']
    info = {'windupSeen': len(pre), 'shotsBefore': max([x['shots'] for x in pre], default=0), 'heardBefore': sorted({h for x in pre for h in x['heard']}),
            'fired': next((x['w'] for x in watch if x['w'] and x['w']['fired']), None)}
    return r, tr, info


def s_fadeaway(ctx):
    print('\n(40) Phase 17 Fadeaway V9 (2PT / 3PT, Free View): input locked -> clip from F1 -> core released once at the clip Release (F81), from the ball in the hands; nothing counted or heard before; all eight spots; Normal unchanged')
    stub = Stub(); page = new_page(ctx, stub); page.add_init_script("sessionStorage.setItem('fr_greeted', '1')")
    goto(page); ready(page); pick_mode(page, 'free'); pick_view(page, '3d'); wait_model(page); wait_shooter(page)
    btn = lambda: page.evaluate("(() => { const b = document.getElementById('hoopFadeaway'); return b ? { hidden: b.hidden, pressed: b.getAttribute('aria-pressed'), text: b.textContent } : null; })()")
    clips = {c['name']: c for c in shooter_of(page)['info']['clips']}
    ck('the V9 clip: Turnaround_TwoHand 137 frames (4.533 s), Release 2.667 s', abs(clips[FADE]['duration'] - 136 / 30) < 1e-3 and abs(clips[FADE]['releaseTime'] - 80 / 30) < 1e-4, clips[FADE])
    page.select_option('#hoopPos', 'three_top'); page.wait_for_timeout(250)
    ck('outside Free View the style button is hidden', btn()['hidden'] is True, btn())
    page.evaluate('window.__hoop.court3d.setFreeView(true)'); page.wait_for_timeout(200); page.evaluate(REFOLD)
    offered = {}
    for sid in ('ft', 'elbow_left', 'mid_range', 'three_corner_right', 'three_top', 'logo', 'full_court'):
        page.select_option('#hoopPos', sid); page.wait_for_timeout(150); page.evaluate(REFOLD); offered[sid] = not btn()['hidden']
    ck('Free View: offered on two / three spots only %s' % offered,
       offered == {'ft': False, 'elbow_left': True, 'mid_range': True, 'three_corner_right': True, 'three_top': True, 'logo': False, 'full_court': False}, offered)
    page.select_option('#hoopPos', 'three_top'); page.wait_for_timeout(250); page.evaluate(REFOLD)
    ck('Normal is the default', btn()['pressed'] == 'false' and shooter_of(page)['style']['chosen'] == 'normal', btn())
    unf = page.evaluate(UNFOLD, '#hoopFadeaway'); page.click('#hoopFadeaway'); page.wait_for_timeout(200)
    if unf: page.evaluate(REFOLD)
    si = shooter_of(page)
    ck('Fadeaway on: the shooter waits in F1', btn()['pressed'] == 'true' and si['info']['clip'] == FADE and si['info']['time'] == 0, si['info']['clip'])
    shooter_cam(page, 'side', 4.6); page.wait_for_timeout(200); shot(page, 'p17_fadeaway_hold')
    # pulling never winds the clip; a cancel throws nothing
    page.evaluate('window.__hoop.court3d.shooterTrace(true)')
    a = screen_of(page, page.evaluate('window.__hoop.anchor()')); pp = page.evaluate('window.__hoop.perfectPull()')
    page.mouse.move(a['x'], a['y']); page.mouse.down()
    for k in [2, 4, 6, 8, 10, 7, 4, 9, 12]: page.mouse.move(a['x'] + pp['x'] * k / 12, a['y'] + pp['y'] * k / 12); page.wait_for_timeout(60)
    n0 = page.evaluate('window.__hoop.court3d.session.shots'); r0 = last_rel(page)
    page.evaluate("(window.__hoop.canvas || document.getElementById('hoopCanvas3d')).dispatchEvent(new PointerEvent('pointercancel', { pointerId: 1, bubbles: true }))")
    page.mouse.up(); page.wait_for_timeout(500)
    tr = page.evaluate('window.__hoop.court3d.shooterTrace(false)')
    lt = sorted({round(x['time'], 5) for x in tr if x['mode'] == 'load'})
    ck('pull: the body stays in F1 whatever the power (%s); a cancel: no windup, no release' % lt,
       lt == [0.0] and last_rel(page) == r0 and page.evaluate('window.__hoop.court3d.session.shots') == n0 and page.evaluate('window.__hoop.court3d.windup') is None, lt)
    # all eight two / three spots: left, centre, right, corners
    for sid in ('elbow_left', 'mid_range', 'elbow_right', 'three_corner_left', 'three_wing_left', 'three_top', 'three_wing_right', 'three_corner_right'):
        page.select_option('#hoopPos', sid); page.wait_for_timeout(300); page.evaluate(REFOLD)
        wait_state(page, ['aim'], 12000); shooter_cam(page, 'side', 4.6)
        n0 = page.evaluate('window.__hoop.court3d.session.shots')
        r, tr, info = fade_shot(page)
        st, x = fade_checks(page, tr, sid)
        n1 = page.evaluate('window.__hoop.court3d.session.shots'); fw = info['fired'] or {}
        ck('%s: windup %d frames, core released once at %.3f s (Release 2.667 s), nothing counted (%d) or heard %s before; %s, Shots +%d' % (
           sid, info['windupSeen'], fw.get('tFire', -1), info['shotsBefore'], [h for h in info['heardBefore'] if h in RELEASE_LINES + LINES], r['kind'], n1 - n0),
           info['windupSeen'] > 20 and abs(fw.get('tFire', 0) - 80 / 30) < 0.04 and info['shotsBefore'] == 0
           and not [h for h in info['heardBefore'] if h in RELEASE_LINES or h in LINES or h in RESULT_SOUNDS] and len(st['releases']) == 1 and n1 - n0 == 1 and st['clips'] == [FADE], [info, st])
        ck('%s: faces the rim (cos %.4f); ball on the anchor before Release (%.2f cm); physics starts in the hands (gap %.2f cm) and the drawn ball is the core after it (%.2f cm); lands %.2f m back' % (
           sid, x['face'] or 0, 100 * (st['pre'] or 0), 100 * (x['gap'] if x['gap'] is not None else 9), 100 * (x['after'] if x['after'] is not None else 9), -(st['forward'] or 0)),
           (x['face'] or 0) > 0.995 and (st['pre'] or 1) < 0.02 and x['gap'] is not None and x['gap'] < 0.01 and x['after'] is not None and x['after'] < 0.01
           and (st['forward'] or 0) < -0.8 and st['monotonic'] and st['done'], [st, x])
        if sid == 'three_wing_left': shot(page, 'p17_fadeaway_wing_after')
    # the recovery glides back (no snap): hips move at most a few cm per drawn frame on the way back to the spot
    page.select_option('#hoopPos', 'three_top'); page.wait_for_timeout(300); page.evaluate(REFOLD); shooter_cam(page, 'side', 4.6)
    r, tr, info = fade_shot(page, settle=4200)
    steps = [math.dist([a['hips'][k] for k in 'xyz'], [b['hips'][k] for k in 'xyz']) for a, b in zip(tr, tr[1:]) if a['hips'] and b['hips']]
    back = [x for x in tr if x['mode'] == 'hold' and x['hips']]
    ck('recovery: the body never jumps (largest hips step %.1f cm per drawn frame) and ends back in the hold on the spot' % (100 * max(steps)),
       max(steps) < 0.08 and back and back[-1]['mode'] == 'hold', max(steps))
    # input during the windup is ignored (no second release), a spot change cancels the windup (nothing released)
    def poke():
        drag(page, page.evaluate('window.__hoop.perfectPull()'), steps=3); page.focus('#hoopStage'); page.keyboard.press('Space')
    r, tr, info = fade_shot(page, during=poke)
    st = shot_stats(tr)
    ck('a drag and Space during the windup: still one release (%s), one result (%s)' % (st['releases'], r['kind']), len(st['releases']) == 1 and st['clips'] == [FADE], st)
    wait_state(page, ['aim'], 12000); page.wait_for_timeout(300)
    n0 = page.evaluate('window.__hoop.court3d.session.shots'); r0 = last_rel(page)
    drag(page, page.evaluate('window.__hoop.perfectPull()'), steps=8); page.wait_for_timeout(600)
    mid = page.evaluate('window.__hoop.state'); locked = page.evaluate("document.getElementById('hoopPos').disabled")
    page.evaluate("window.__hoop.setPosition('mid_range')"); page.wait_for_timeout(3200)
    ck('mid-windup (%s): the spot picker is locked like during a flight (%s); a spot change through the API drops the windup: no release, nothing counted, back in the hold' % (mid, locked),
       mid == 'windup' and last_rel(page) == r0 and page.evaluate('window.__hoop.court3d.session.shots') == n0 and page.evaluate('window.__hoop.state') == 'aim'
       and page.evaluate('window.__hoop.court3d.windup') is None, [mid, locked])
    # Normal at the same spots: the normal clips, released at once as before
    page.evaluate("window.__hoop.court3d.setShotStyle('normal')")
    for sid, clip in (('mid_range', 'TwoPointer'), ('three_top', 'ThreePointer')):
        page.select_option('#hoopPos', sid); page.wait_for_timeout(300); page.evaluate(REFOLD)
        wait_state(page, ['aim'], 12000); shooter_cam(page, 'side', 4.4)
        r, tr = traced_shot(page)
        st = shot_stats(tr)
        ck('%s Normal: %s, released at once (hand-off sim %.3f s), no windup' % (sid, st['clips'], st['handoffSim'] or -1),
           st['clips'] == [clip] and (st['handoffSim'] or 1) <= 0.21 and not any(x['mode'] == 'shot' and x['releaseId'] == -1 for x in tr), st)
    page.evaluate("window.__hoop.court3d.setShotStyle('fadeaway')"); page.wait_for_timeout(150); page.evaluate(REFOLD)
    # locked per attempt; Space, a very fast pull, a miss (then back on the spot)
    r, tr = traced_shot(page, 'lock', settle=3600)
    st = shot_stats(tr)
    ck('switched to Normal mid-pull: this attempt stays Fadeaway (%s)' % st['clips'], st['clips'] == [FADE], st)
    r, tr = traced_shot(page)
    st = shot_stats(tr)
    ck('... the next attempt is Normal (%s)' % st['clips'], st['clips'] == ['ThreePointer'], st)
    page.evaluate("window.__hoop.court3d.setShotStyle('fadeaway')"); page.wait_for_timeout(150); page.evaluate(REFOLD)
    for how in ('space', 'fast', 'weak'):
        r, tr, info = fade_shot(page, how)
        st, x = fade_checks(page, tr, how)
        fw = info['fired'] or {}
        ck('fadeaway, %s: released once at %.3f s, %s, physics from the hands (gap %.2f cm)%s' % (how, fw.get('tFire', -1), r['kind'], 100 * (x['gap'] if x['gap'] is not None else 9), ', then back on the spot' if how == 'weak' else ''),
           len(st['releases']) == 1 and abs(fw.get('tFire', 0) - 80 / 30) < 0.04 and x['gap'] is not None and x['gap'] < 0.01 and info['shotsBefore'] == 0
           and (how != 'weak' or (not r['made'] and page.evaluate('window.__hoop.court3d.sceneInfo().retryMark') is None)), [info, st, x])
    # the camera moved around during the windup / flight: never restarts the clip
    def wander():
        for k in range(4): shooter_cam(page, 'q' if k % 2 else 'side', 3.6 + k * 0.4); page.wait_for_timeout(90)
    r, tr, info = fade_shot(page, during=wander)
    st = shot_stats(tr)
    ck('camera moved four times mid-shot: one clip run, never restarted', st['clips'] == [FADE] and st['monotonic'] and len(st['releases']) == 1 and st['done'], st)
    # Free View turned on mid-windup
    page.evaluate('window.__hoop.court3d.setFreeView(false)'); page.wait_for_timeout(400)
    r, tr, info = fade_shot(page, during=lambda: (page.evaluate('window.__hoop.court3d.setFreeView(true)'), shooter_cam(page, 'side', 4.6)))
    first = next((x for x in tr if x['visible']), None); st = shot_stats(tr)
    ck('Free View off at the input: no fadeaway (it is offered in Free View only), a normal shot (%s)' % st['clips'], st['clips'] == ['ThreePointer'], st)
    page.evaluate("window.__hoop.court3d.setShotStyle('fadeaway')"); shooter_cam(page, 'side', 4.6)
    r, tr, info = fade_shot(page, during=lambda: (page.evaluate('window.__hoop.court3d.setFreeView(false)'), page.wait_for_timeout(300), page.evaluate('window.__hoop.court3d.setFreeView(true)'), shooter_cam(page, 'side', 4.6)))
    st = shot_stats(tr); first = next((x for x in tr if x['visible'] and x['mode'] == 'shot' and x['time'] > 0.5), None)
    ck('Free View off and on again mid-windup: the clip carries on at the right time (%.3f s), one release' % (first['time'] if first else -1), first is not None and len(st['releases']) == 1 and st['monotonic'], st)
    # reduced motion: no windup, the static poses, released at once
    page.emulate_media(reduced_motion='reduce'); page.wait_for_timeout(300); wait_state(page, ['aim'], 9000)
    unfold = page.evaluate(UNFOLD, '#hoopShoot')
    page.evaluate('window.__hoop.court3d.shooterTrace(true)'); prev = last_rel(page); page.click('#hoopShoot')
    page.wait_for_timeout(200); wsee = page.evaluate('window.__hoop.court3d.windup')
    try: wait_result(page, prev, 12000)
    except Exception: pass
    page.wait_for_timeout(1500); tr = page.evaluate('window.__hoop.court3d.shooterTrace(false)')
    if unfold: page.evaluate(REFOLD)
    ck('reduced motion: no windup (released at once), static poses only', wsee is None and last_rel(page) != prev)
    page.emulate_media(reduced_motion='no-preference'); page.wait_for_timeout(150)
    ck('no unexpected console errors (40)', not errors(page), errors(page)[:3])
    page.close()
    # phone viewport
    c2 = ctx.browser.new_context(viewport={'width': 390, 'height': 760}, device_scale_factor=1, is_mobile=True, has_touch=True)
    stub = Stub(); page = new_page(c2, stub); page.add_init_script("sessionStorage.setItem('fr_greeted', '1')")
    goto(page); ready(page); pick_mode(page, 'free'); pick_view(page, '3d'); wait_model(page); wait_shooter(page)
    page.select_option('#hoopPos', 'three_top'); page.wait_for_timeout(250)
    page.tap('#hoopFreeView'); page.wait_for_timeout(150)
    ck('phone: the Fadeaway button is reachable', page.locator('#hoopFadeaway').is_visible())
    page.tap('#hoopFadeaway'); page.wait_for_timeout(150); shooter_cam(page, 'side', 4.8)
    unfold = page.evaluate(UNFOLD, '#hoopShoot')
    page.evaluate('window.__hoop.court3d.shooterTrace(true)'); prev = last_rel(page); page.tap('#hoopShoot')
    page.wait_for_timeout(500); w = page.evaluate('window.__hoop.court3d.windup')
    r = wait_result(page, prev, 12000); page.wait_for_timeout(2600)
    st = shot_stats(page.evaluate('window.__hoop.court3d.shooterTrace(false)'))
    shot(page, 'p17_fadeaway_phone')
    ck('phone: Have a go plays the fadeaway (windup seen), one release, %s' % r['kind'], w is not None and st['clips'] == [FADE] and len(st['releases']) == 1, st)
    ck('no unexpected console errors (40 phone)', not [e for e in errors(page) if 'AudioContext' not in e], errors(page)[:3])
    page.close(); c2.close()
    # a five-clip shooter.glb: no Fadeaway, the normal shot
    stub = Stub(); page = new_page(ctx, stub); page.add_init_script("sessionStorage.setItem('fr_greeted', '1')")
    body = five_clip_glb()
    page.route('**/shooter.glb*', lambda route: route.fulfill(status=200, body=body, headers={'content-type': 'model/gltf-binary'}))
    goto(page); ready(page); pick_mode(page, 'free'); pick_view(page, '3d'); wait_model(page); wait_shooter(page)
    page.select_option('#hoopPos', 'three_top'); page.wait_for_timeout(250)
    page.evaluate('window.__hoop.court3d.setFreeView(true)'); page.wait_for_timeout(200); page.evaluate(REFOLD)
    page.evaluate("window.__hoop.court3d.setShotStyle('fadeaway')"); page.wait_for_timeout(150); page.evaluate(REFOLD)
    si = shooter_of(page); shooter_cam(page, 'side', 4.4)
    r, tr = traced_shot(page)
    st = shot_stats(tr)
    ck('five-clip model: no Fadeaway offered, the normal ThreePointer (%s), %s' % (st['clips'], r['kind']),
       si['state'] == 'ready' and not si['info']['hasFadeaway'] and btn()['hidden'] and st['clips'] == ['ThreePointer'], [si['info']['hasFadeaway'], st])
    ck('no unexpected console errors (40 fallback)', not errors(page), errors(page)[:3])
    page.close()


def s_miss_back_to_spot(ctx):
    print('\n(41) Phase 16: after every miss the next attempt is from the SELECTED spot (Classic and 3D, several spots, Challenge, Moving Hoop, Free View shooter, reduced motion)')
    stub = Stub(); page = new_page(ctx, stub); page.add_init_script("sessionStorage.setItem('fr_greeted', '1')")
    goto(page); ready(page); pick_mode(page, 'free')
    off2d = lambda: page.evaluate("(() => { const l = window.__hoop.layout(), a = window.__hoop.anchor(); return Math.hypot(a.x - l.S.x, a.y - l.S.y); })()")
    for sid in ('ft', 'three_top', 'logo'):
        page.select_option('#hoopPos', sid); page.wait_for_timeout(200)
        n0 = page.evaluate('window.__hoop.stats.total')['attempts']
        prev = last_rel(page); weak(page); r = wait_result(page, prev, 12000)
        seen = []
        for _ in range(60):
            seen.append(page.evaluate('window.__hoop.state'))
            if seen[-1] == 'aim': break
            page.wait_for_timeout(60)
        st = page.inner_text('#hoopStatus')
        ck('Classic %s: a weak miss (%s) rolls back (%s) and the ball is on the spot again (%.1f px), "%s"' % (sid, r['kind'], 'return' in seen, off2d(), st),
           not r['made'] and 'return' in seen and off2d() < 0.5 and 'Back on your spot' in st, [r['kind'], seen[-4:], off2d()])
        prev = last_rel(page); perfect(page); r2 = wait_result(page, prev, 12000); wait_state(page, ['aim'], 9000)
        n1 = page.evaluate('window.__hoop.stats.total')['attempts']
        ck('Classic %s: the next perfect pull from the spot makes it (%s); both attempts counted on this spot (+%d)' % (sid, r2['kind'], n1 - n0), r2['made'] and n1 - n0 == 2, [r2['kind'], n0, n1])
    # 3D (Phase 19 supersedes Phase 16 there): after a miss the ball comes back to the player where he is
    pick_view(page, '3d'); wait_model(page); wait_shooter(page)
    for sid in ('three_wing_right', 'mid_range', 'full_court'):
        page.select_option('#hoopPos', sid); page.wait_for_timeout(250); ready3d(page)
        p0 = page.evaluate('window.__hoop.court3d.playerInfo()')
        prev = last_rel(page); weak(page); r = wait_result(page, prev, 12000)
        ready3d(page, 15000)
        p1 = page.evaluate('window.__hoop.court3d.playerInfo()'); i = page.evaluate('window.__hoop.court3d.sceneInfo()')
        ck('3D %s: a short miss (%s), the ball back in the player\'s hands where he stands (%.2f m away), no retry marker' % (sid, r['kind'], math.hypot(p1['x'] - p0['x'], p1['z'] - p0['z'])),
           not r['made'] and i['retryMark'] is None and math.hypot(p1['x'] - p0['x'], p1['z'] - p0['z']) < 1.0 and p1['hasBall'], [r['kind'], p0, p1])
    # Challenge and Moving Hoop keep the rule
    for m in ('challenge', 'moving'):
        pick_mode(page, m); page.wait_for_timeout(300); ready3d(page)
        p0 = page.evaluate('window.__hoop.court3d.playerInfo()')
        prev = last_rel(page); weak(page); r = wait_result(page, prev, 12000)
        ready3d(page, 15000); p1 = page.evaluate('window.__hoop.court3d.playerInfo()')
        ck('%s: a miss (%s), the ball back with the player' % (m, r['kind']), not r['made'] and math.hypot(p1['x'] - p0['x'], p1['z'] - p0['z']) < 1.0, [p0, p1])
    ck('no unexpected console errors (41)', not errors(page), errors(page)[:3])
    page.close()


def aim_pull(page, deg):
    """the perfect pull turned `deg` degrees sideways (3D: yaw = -x / maxPull * 12 deg)"""
    p = page.evaluate('window.__hoop.perfectPull()'); m = page.evaluate('window.__hoop.layout().maxPull')
    return {'x': p['x'] - m * deg / 12.0, 'y': p['y']}


def to_spot(page):
    """a missed ball rests where it stopped: put it back in the shooter's hands at the spot"""
    sp = page.evaluate('window.__hoop.spot')
    page.evaluate("(s) => { window.__hoop.setPosition(s === 'ft' ? 'mid_range' : 'ft'); window.__hoop.setPosition(s); }", sp)
    page.wait_for_timeout(250); wait_state(page, ['aim'], 6000)


def rect_of(page, sel):
    return page.evaluate("(s) => { const e = document.querySelector(s); if (!e || e.hidden) return null; const r = e.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom }; }", sel)


def s_aim_correction(ctx):
    print('\n(38) Phase 13 aim correction on Easy/Normal/Hard + the aim bar (both renderers): Realistic 0 (even mid-drag), saved choice, assistUsed only when it changed the shot')
    stub = Stub(); page = new_page(ctx, stub); page.add_init_script("sessionStorage.setItem('fr_greeted', '1')")
    goto(page); ready(page); pick_mode(page, 'free')
    vis = {}
    for lv in ['easy', 'normal', 'hard', 'realistic']:
        page.select_option('#hoopLevel', lv); page.wait_for_timeout(60); vis[lv] = page.locator('#hoopAssist').is_visible()
    ck('the switch is offered on Easy, Normal, Hard and hidden on Realistic', vis == {'easy': True, 'normal': True, 'hard': True, 'realistic': False}, vis)
    ck('its label no longer says Easy only, and it explains itself', 'Easy only' not in page.locator('#hoopAssistWrap').inner_text()
       and 'never Realistic' in (page.get_attribute('#hoopAssistWrap', 'title') or ''))
    page.select_option('#hoopLevel', 'normal'); page.check('#hoopAssist'); page.wait_for_timeout(60)
    a = page.evaluate('window.__hoop.aim')
    ck('Normal + checked: the court corrects, the choice is saved', a['on'] is True and a['saved'] is True, a)
    page.select_option('#hoopLevel', 'realistic'); page.wait_for_timeout(60)
    a = page.evaluate('window.__hoop.aim')
    ck('Realistic: forced off, the saved choice is kept', a['on'] is False and a['saved'] is True and not page.locator('#hoopAssist').is_visible(), a)
    page.select_option('#hoopLevel', 'hard'); page.wait_for_timeout(60)
    a = page.evaluate('window.__hoop.aim')
    ck('leaving Realistic (Hard) restores the saved choice', a['on'] is True and page.is_checked('#hoopAssist'), a)
    page.select_option('#hoopLevel', 'normal')
    # Phase 19 3D: aim correction = a wider green window (x1.25), counted as assistance only when it made the difference;
    # never on Realistic; no aim bar in 3D (no pull)
    pick_view(page, '3d'); wait_model(page); wait_shooter(page); page.select_option('#hoopPos', 'ft'); page.wait_for_timeout(250); ready3d(page)
    W = "(() => { const c = window.__hoop.court3d; c.pressShot(performance.now()); const w = c.attempt.windowMs; c.cancelShot('t'); return w; })()"
    w_on = page.evaluate(W); page.uncheck('#hoopAssist'); page.wait_for_timeout(60); w_off = page.evaluate(W); page.check('#hoopAssist'); page.wait_for_timeout(60)
    ck('3D: aim correction widens the green window (%.0f -> %.0f ms)' % (w_off, w_on), abs(w_on / w_off - 1.25) < 0.01, [w_off, w_on])
    # a release just outside the plain window but inside the assisted one: made and assisted
    off = (w_off / 2 + (w_on - w_off) / 4)
    ready3d(page); prev = last_rel(page); timed3d(page, off); r = wait_result(page, prev); wait_state(page, ['aim'], 9000)
    m = page.evaluate('window.__hoop.lastReleaseMeta')
    ck('3D: %+.0f ms (inside only the assisted window): assistUsed true (%s)' % (off, r['kind']), m['assistUsed'] is True, [m, r['kind']])
    ready3d(page, 15000); prev = last_rel(page); timed3d(page, 0); r = wait_result(page, prev); wait_state(page, ['aim'], 9000)
    ck('3D: a perfect release is not "assisted" (the window did not matter)', page.evaluate('window.__hoop.lastReleaseMeta')['assistUsed'] is False and r['made'])
    page.evaluate("window.__hoop.setDifficulty('realistic')"); page.wait_for_timeout(80); ready3d(page, 15000)
    w_real = page.evaluate(W)
    ck('Realistic: no assist (the window is Realistic\'s own, %.0f ms)' % w_real, w_real < w_off)
    page.evaluate("window.__hoop.setDifficulty('normal')"); page.wait_for_timeout(60)
    ck('back to Normal: the saved choice comes back', page.evaluate('window.__hoop.aim')['on'] is True)
    # Classic: flatter / steeper
    pick_view(page, 'classic'); page.wait_for_timeout(300)
    ck('renderer switch keeps the choice', page.evaluate('window.__hoop.aim')['on'] is True)
    p = page.evaluate('window.__hoop.perfectPull()')
    drag(page, {'x': p['x'] * 1.0, 'y': p['y'] * 0.8}, release=False); page.wait_for_timeout(100)
    a = page.evaluate('window.__hoop.aim')
    bar, meter = rect_of(page, '#hoopStage > .hoop-aim'), rect_of(page, '#hoopStage > .hoop-power')
    ck('Classic drag: the bar says flatter / steeper (%s)' % a['text'].strip(), a['bar'] and ('flatter' in a['text'] or 'steeper' in a['text'] or 'on line' in a['text'])
       and bar and meter and (bar['b'] <= meter['t'] or bar['t'] >= meter['b']), [a, bar, meter])
    shot(page, 'p13_aim_bar_classic')
    prev = last_rel(page); page.mouse.up(); wait_result(page, prev); wait_state(page, ['aim'], 9000)
    # saved across a reload
    page.wait_for_function("() => (JSON.parse(localStorage.getItem('fr_state_hoopPrefs') || '{}') || {}).aim === true", timeout=10000)
    page.reload(wait_until='load'); page.wait_for_timeout(500); ready(page)
    a = page.evaluate('window.__hoop.aim')
    ck('reload: the choice is remembered (Normal, on)', a['on'] is True and page.is_checked('#hoopAssist'), a)
    ck('no unexpected console errors (38)', not errors(page), errors(page)[:3])
    page.close()


def hold_pull(page, pull, steps=8):
    """press on the ball and pull, without letting go; returns the screen point of the ball"""
    a = screen_of(page, page.evaluate('window.__hoop.anchor()'))
    vh = page.evaluate('innerHeight')
    if a['y'] > vh - 200 or a['y'] < 40:                 # the held ball in view first (a page, not the fullscreen court)
        page.evaluate('(d) => window.scrollBy(0, d)', a['y'] - vh * 0.45); page.wait_for_timeout(150)
        a = screen_of(page, page.evaluate('window.__hoop.anchor()'))
    page.mouse.move(a['x'], a['y']); page.mouse.down()
    for k in range(1, steps + 1): page.mouse.move(a['x'] + pull['x'] * k / steps, a['y'] + pull['y'] * k / steps); page.wait_for_timeout(12)
    return a


def toast(page):
    return page.evaluate("(() => { const t = document.querySelector('#hoop3dScreen .h3-toast'); return t && t.classList.contains('on') ? t.textContent : ''; })()")


def counted(page):
    return {'rel': last_rel(page), 'shots': page.evaluate('window.__hoop.court3d.session.shots'), 'stats': page.evaluate('JSON.stringify(window.__hoop.statsRaw)')}


def wait_idle_shooter(page):
    for _ in range(80):
        i = shooter_of(page)['info']
        if not i or i['mode'] in ('hold', 'none') and not i['fading']: break
        page.wait_for_timeout(60)


def s_cancel_meter(ctx):
    print('\n(42) Phase 18/19 cancel (Esc, focus loss, fullscreen exit; a left click never shoots) and "Show Shot Power Meter" (both views, saved, live)')
    stub = Stub(); page = new_page(ctx, stub); page.add_init_script("sessionStorage.setItem('fr_greeted', '1')")
    goto(page); ready(page); pick_mode(page, 'free'); pick_view(page, '3d'); wait_model(page); wait_shooter(page)
    page.select_option('#hoopPos', 'ft'); page.wait_for_timeout(250); ready3d(page)
    c0 = counted(page); a0 = audio_mark(page); k0 = page.evaluate('window.__hoop.court3d.cancels')
    page.evaluate("document.getElementById('hoopStage').focus({ preventScroll: true })")
    page.keyboard.down('Space'); page.wait_for_timeout(250)
    ck('Space held: the timing meter shows (state drag)', page.evaluate('window.__hoop.court3d.meter.visible') and page.evaluate('window.__hoop.state') == 'drag')
    shot(page, 'p19_cancel_meter_up')
    page.keyboard.press('Escape'); page.wait_for_timeout(80); page.keyboard.up('Space'); page.wait_for_timeout(250)
    c1 = counted(page)
    ck('Esc while Space is held: "Shot cancelled", back to aim; letting go of Space afterwards throws nothing; nothing counted or heard', 'cancelled' in toast(page)
       and page.evaluate('window.__hoop.state') == 'aim' and c1 == c0 and page.evaluate('window.__hoop.court3d.cancels') == k0 + 1
       and not page.evaluate('window.__hoop.court3d.meter.visible') and audio_played(page, a0) == [], [toast(page), c1 == c0])
    a = screen_of(page, page.evaluate('window.__hoop.anchor()')); page.mouse.click(a['x'], a['y']); page.wait_for_timeout(200)
    ck('a left click on the ball neither shoots nor cancels anything', page.evaluate('window.__hoop.court3d.cancels') == k0 + 1 and counted(page) == c0)
    # let go of Space, then Esc before the release (the motion still running): cancelled, the ball stays
    ready3d(page); page.evaluate("document.getElementById('hoopStage').focus({ preventScroll: true })")
    page.keyboard.down('Space'); page.wait_for_timeout(120); page.keyboard.up('Space')
    st = page.evaluate('window.__hoop.state'); page.keyboard.press('Escape'); page.wait_for_timeout(250)
    ck('released early, then Esc before the ball left the hands (%s): cancelled, nothing counted' % st, st == 'windup' and counted(page) == c0
       and page.evaluate('window.__hoop.court3d.cancels') == k0 + 2)
    # the fadeaway: Esc during the turn cancels; after the release nothing cancels
    ready3d(page); page.select_option('#hoopPos', 'mid_range'); page.wait_for_timeout(200); page.evaluate(REFOLD)
    page.focus('#hoopStage')
    page.evaluate("window.__hoop.court3d.placePlayer(4.9, 0, Math.PI / 2)")
    page.keyboard.down('n')
    ready3d(page); c0 = counted(page); a0 = audio_mark(page)
    page.evaluate("document.getElementById('hoopStage').focus({ preventScroll: true })")
    page.keyboard.down('Space'); page.wait_for_timeout(250); hint_w = page.evaluate("document.querySelector('#hoop3dScreen .h3-hint').textContent")
    rig = page.evaluate('window.__hoop.court3d.playerInfo().state')
    assert page.evaluate("window.__hoop.court3d.attempt.anim === 'fadeaway' && window.__hoop.court3d.attempt.turn.amount > 0")
    page.keyboard.press('Escape'); page.keyboard.up('Space'); page.wait_for_timeout(700)
    ck('Fadeaway cancelled by Esc mid-turn (%s, hint "%s"): back to aim, the body back to the dribble, nothing released / counted / heard' % (rig, hint_w[:30]),
       'Esc' in hint_w and page.evaluate('window.__hoop.state') == 'aim' and page.evaluate('window.__hoop.court3d.attempt') is None
       and counted(page) == c0 and audio_played(page, a0) == [], [rig, counted(page) == c0])
    ready3d(page); prev = last_rel(page); n1 = page.evaluate('window.__hoop.court3d.session.shots')
    perfect(page)
    page.keyboard.up('n')
    page.wait_for_function('window.__hoop.court3d.attempt && window.__hoop.court3d.attempt.fired', timeout=6000)
    page.keyboard.press('Escape')
    r = wait_result(page, prev, 12000)
    page.wait_for_timeout(300)
    ck('after the release nothing cancels: the fadeaway lands (%s), counted once' % r['kind'], r['style'] == 'fade' and r['releaseId'] > prev and page.evaluate('window.__hoop.court3d.session.shots') == n1 + 1)
    wait_state(page, ['aim'], 9000)
    page.select_option('#hoopPos', 'ft'); page.wait_for_timeout(600); ready3d(page)
    # Show Shot Power Meter
    ck('the setting is there, on by default', page.locator('#hoopMeter').is_checked() and page.evaluate('window.__hoop.prefs.meter') is True)
    page.evaluate(UNFOLD, '#hoopMeter'); page.click('#hoopMeter'); page.wait_for_timeout(100)
    prev = last_rel(page); page.evaluate("window.__hoop.court3d.pressShot(performance.now())"); page.wait_for_timeout(200)
    m = page.evaluate('window.__hoop.court3d.meter'); page.evaluate("window.__hoop.court3d.cancelShot('t')"); ready3d(page)
    perfect(page); r = wait_result(page, prev); wait_state(page, ['aim'], 9000)
    ck('3D, meter off: no bar while Space is held; the same perfect timing still scores (%s)' % r['kind'], not m['visible'] and m['shown'] and r['made'], m)
    pick_view(page, 'classic'); page.wait_for_timeout(200)
    hold_pull(page, page.evaluate('window.__hoop.perfectPull()')); m = page.evaluate(METER)
    prev = last_rel(page); page.mouse.up(); r = wait_result(page, prev); wait_state(page, ['aim'], 9000)
    ck('Classic, meter off: nothing shown, the shot is the same (%s)' % r['kind'], not m['visible'] and m['count'] == 0 and r['made'], m)
    page.reload(wait_until='load'); page.wait_for_timeout(450); ready(page); pick_mode(page, 'free'); page.wait_for_timeout(300)
    ck('after a reload: still off (saved in the court prefs)', not page.locator('#hoopMeter').is_checked() and page.evaluate('window.__hoop.prefs.meter') is False)
    page.evaluate(UNFOLD, '#hoopMeter'); page.click('#hoopMeter'); page.wait_for_timeout(100)
    hold_pull(page, page.evaluate('window.__hoop.perfectPull()')); m = page.evaluate(METER); page.mouse.up(); page.wait_for_timeout(200)
    ck('switched back on, live: the meter shows again (%s %%)' % m.get('n'), m['visible'] and page.evaluate('window.__hoop.prefs.meter') is True)
    ck('no unexpected console errors (42)', not errors(page), errors(page)[:3])
    page.close()


def space_shot(page, hold_ms=300):
    """Phase 19: a real Space press on the 3D court (focus on the game first), held hold_ms, then let go"""
    page.evaluate("document.getElementById('hoopStage').focus({ preventScroll: true })")
    page.keyboard.down('Space'); page.wait_for_timeout(hold_ms); page.keyboard.up('Space')


def ready3d(page, ms=12000):
    """Phase 19: the ball back in the player's hands (dribbling, nothing in progress)"""
    page.wait_for_function("window.__hoop.court3d && window.__hoop.court3d.playerInfo().ready", timeout=ms)


def prank_run(page, until=('aim',), ms=9000):
    """a pull that turns into Roo's prank: what the court said frame by frame"""
    seen = []
    space_shot(page)
    t = 0
    while t < ms:
        p = page.evaluate('window.__hoop.court3d.prank'); s_ = page.evaluate('window.__hoop.state')
        seen.append({'state': s_, 'p': p, 'roo': page.evaluate('window.__hoop.court3d.prankStats.rooVisible')})
        if s_ in until and len(seen) > 3 and p is None: break
        page.wait_for_timeout(100); t += 100
    return seen


def s_prank(ctx):
    print("\n(43) Phase 18 Roo's prank (forced): the ball swells, bursts in gold, Roo peeks with ~Have funnnn~ and troll.wav once, a fresh ball; never counted, heard twice or stuck")
    stub = Stub(); page = new_page(ctx, stub); page.add_init_script("sessionStorage.setItem('fr_greeted', '1')")
    goto(page); ready(page); pick_mode(page, 'free'); pick_view(page, '3d'); wait_model(page); wait_shooter(page)
    page.mouse.click(5, 5)
    page.select_option('#hoopPos', 'ft'); page.wait_for_timeout(250)
    page.wait_for_function("window.__hoop.audio.output.loaded.includes('roo_troll')", timeout=15000)
    ck('the setting is there, on by default; Free Play 3D is eligible; the dice: none in the first 10 attempts', page.locator('#hoopPranks').is_checked()
       and page.evaluate('window.__hoop.prankEligible') is True and page.evaluate('window.__hoop.prankDice.config.warmup') == 10)
    c0 = counted(page); a0 = audio_mark(page); log0 = len(page.evaluate('window.__hoop.prankLog'))
    page.evaluate('window.__hoop.forcePrank()')
    space_shot(page, 30)
    page.wait_for_timeout(40); p1 = page.evaluate('window.__hoop.court3d.prank'); sc = page.evaluate('window.__hoop.court3d.sceneInfo && window.__hoop.court3d.sceneInfo().ballScale')
    shot(page, 'p18_prank_inflate')
    page.wait_for_timeout(200); fx = page.evaluate('window.__hoop.court3d.prankStats'); shot(page, 'p18_prank_burst')
    page.wait_for_timeout(500); p2 = page.evaluate('window.__hoop.court3d.prank'); st2 = page.evaluate('window.__hoop.court3d.prankStats')
    shot(page, 'p18_prank_roo')
    roo_box = page.evaluate("(() => { const r = document.querySelector('.roo-peek').getBoundingClientRect(), s = document.getElementById('hoop3dScreen').getBoundingClientRect(); return { right: s.right - r.right, bottom: s.bottom - r.bottom, w: r.width }; })()")
    ck('Phase 19: the Space press became the prank (inflating, nothing released)', p1 and p1['phase'] in ('inflate', 'burst') and p1['from'] == 'press' and last_rel(page) == c0['rel'], p1)
    ck('burst: the gold particles run, the ball is gone', fx['fxActive'], fx)
    ck('Roo peeks in at the bottom right with exactly "~Have funnnn~" (%s)' % roo_box, p2 and p2['phase'] == 'roo' and st2['rooVisible'] and st2['bubble'] == '~Have funnnn~'
       and roo_box['right'] < 60 and roo_box['bottom'] < 30, [p2, st2])
    heard = [x['id'] for x in audio_played(page, a0)]
    ck('troll.wav once through the court audio (%s), its length sets Roo\'s stay (%.2f s)' % (heard, p2['rooFor']), heard == ['roo_troll'] and abs(p2['rooFor'] - 3.12) < 0.01 and p2['audio']['started'], heard)
    dup = page.evaluate('window.__hoop.audio.playPrank()')
    ck('a second play while it sounds is refused (no overlap)', dup['started'] is False and [x['id'] for x in audio_played(page, a0)] == ['roo_troll'])
    page.wait_for_function("window.__hoop.state === 'aim' && !window.__hoop.court3d.prank", timeout=9000)
    page.wait_for_timeout(1700); ready3d(page)
    c1 = counted(page)
    ck('a fresh ball, back to aim: not a shot, not a miss, no stats, no commentary, no POST', c1 == c0 and len(stub.prompts) == 0
       and not [x for x in audio_played(page, a0) if x.get('id') in LINES or x.get('id') in RELEASE_LINES]
       and not page.evaluate('window.__hoop.court3d.prankStats.rooVisible') and not page.evaluate('window.__hoop.court3d.prankStats.fxActive'), [c1 == c0])
    ck('the prank log: start, burst, roo, done', page.evaluate('window.__hoop.prankLog')[log0:] == ['start', 'burst', 'roo', 'done'], page.evaluate('window.__hoop.prankLog'))
    n1 = page.evaluate('window.__hoop.court3d.session.shots')
    prev = last_rel(page); perfect(page); r = wait_result(page, prev); wait_state(page, ['aim'], 9000)
    ck('the next Space shot is a normal shot and scores (%s, release %s after %s)' % (r['kind'], r['releaseId'], prev), r['made'] and r['releaseId'] > prev
       and page.evaluate('window.__hoop.court3d.session.shots') == n1 + 1)
    # sound off: the prank goes on silently (Roo keeps his usual beat)
    ready3d(page); page.evaluate("FR.store.setPreference('sound.enabled', false)"); a0 = audio_mark(page); c0 = counted(page)
    page.evaluate('window.__hoop.forcePrank()'); seen = prank_run(page)
    skipped = [x for x in page.evaluate('window.__hoop.audio.played')[a0:] if x.get('op') == 'prank-skipped']
    ck('sound off: the prank plays without audio (skipped: %s), Roo shown, back to aim' % (skipped[0]['why'] if skipped else None),
       any(x['roo'] for x in seen) and [x for x in audio_played(page, a0)] == [] and skipped and skipped[0]['why'] == 'closed' and page.evaluate('window.__hoop.state') == 'aim' and counted(page) == c0)
    page.evaluate("FR.store.setPreference('sound.enabled', true)")
    # Phase 19: with the fadeaway on, the press turns into the prank before anything moves or is released
    ready3d(page)
    page.select_option('#hoopPos', 'mid_range'); page.wait_for_timeout(200); page.evaluate(REFOLD)
    page.focus('#hoopStage')
    page.evaluate("window.__hoop.court3d.placePlayer(4.9, 0, Math.PI / 2)")
    page.keyboard.down('n')
    ready3d(page); c0 = counted(page)
    page.evaluate('window.__hoop.forcePrank()'); seen = []
    space_shot(page, 150)
    for _ in range(40):
        seen.append(page.evaluate('window.__hoop.state'))
        if seen[-1] == 'prank': break
        page.wait_for_timeout(60)
    page.wait_for_timeout(700); shot(page, 'p18_prank_fadeaway')
    page.wait_for_function("window.__hoop.state === 'aim' && !window.__hoop.court3d.prank", timeout=9000); page.wait_for_timeout(1500)
    ck('Fadeaway: the press turns into the prank (%s), no release, the style and spot kept' % '>'.join(dict.fromkeys(seen)),
       seen[-1] == 'prank' and counted(page) == c0 and page.evaluate('window.__hoop.spot') == 'mid_range'
       and page.evaluate("window.__hoop.court3d.shotStyle.chosen") == 'fadeaway')
    page.keyboard.up('n')
    assert page.evaluate("window.__hoop.court3d.shotStyle.chosen") == 'normal'
    page.select_option('#hoopPos', 'ft'); page.wait_for_timeout(600); ready3d(page)
    # a mode switch in the middle: Roo leaves, the sound stops, nothing stuck
    a0 = audio_mark(page); page.evaluate('window.__hoop.forcePrank()')
    space_shot(page, 120); page.wait_for_timeout(900)
    mid = page.evaluate('window.__hoop.court3d.prank')
    pick_mode(page, 'challenge'); page.wait_for_timeout(300)
    stops = [x for x in page.evaluate('window.__hoop.audio.played')[a0:] if x.get('op') == 'stop' and x.get('key') == 'prank']
    ck('mode switch during the prank: dropped (Roo gone, the troll sound stopped), the court ready', mid and mid['phase'] == 'roo' and page.evaluate('window.__hoop.court3d.prank') is None
       and not page.evaluate('window.__hoop.court3d.prankStats.rooVisible') and stops and page.evaluate('window.__hoop.state') == 'aim', [mid, stops])
    ck('Challenge: never eligible (a forced one waits)', page.evaluate('window.__hoop.forcePrank()') is False)
    ready3d(page); prev = last_rel(page); perfect(page); r = wait_result(page, prev); wait_state(page, ['aim'], 9000)
    ck('... and the Challenge shot is a real shot', r['releaseId'] == prev + 1 and page.evaluate('window.__hoop.court3d.prank') is None)
    pick_mode(page, 'free'); page.wait_for_timeout(300); ready3d(page)
    # fullscreen exit during the prank: it simply finishes
    page.click('#hoopFullscreen'); page.wait_for_timeout(400); c0 = counted(page)
    space_shot(page, 120); page.wait_for_timeout(800)   # (the forced one from the Challenge)
    in_fs = page.evaluate('window.__hoop.court3d.prank'); shot(page, 'p18_prank_fullscreen')
    page.click('#hoopFullscreen'); page.wait_for_timeout(300)
    page.wait_for_function("window.__hoop.state === 'aim' && !window.__hoop.court3d.prank", timeout=9000)
    ck('fullscreen exit during the prank: it finishes, back to aim, nothing counted', in_fs is not None and counted(page) == c0 and not page.evaluate('window.__hoop.court3d.cameraMode.fullscreen'))
    # the setting: off = never (saved); Classic and Reminder never
    page.evaluate(UNFOLD, '#hoopPranks'); page.click('#hoopPranks'); page.wait_for_timeout(100)
    ck('"Roo\'s Random Pranks" off: not eligible, even forced', page.evaluate('window.__hoop.forcePrank()') is False and page.evaluate('window.__hoop.prefs.pranks') is False)
    ready3d(page); prev = last_rel(page); perfect(page); r = wait_result(page, prev); wait_state(page, ['aim'], 9000)
    ck('... a Space shot is a normal shot', r['releaseId'] == prev + 1)
    page.reload(wait_until='load'); page.wait_for_timeout(450); ready(page); pick_mode(page, 'free'); page.wait_for_timeout(200)
    ck('after a reload: still off', not page.locator('#hoopPranks').is_checked() and page.evaluate('window.__hoop.prefs.pranks') is False)
    page.evaluate(UNFOLD, '#hoopPranks'); page.click('#hoopPranks'); page.wait_for_timeout(100)
    ck('Classic is never eligible', page.evaluate('window.__hoop.renderer') == 'classic' and page.evaluate('window.__hoop.prankEligible') is False)
    pick_mode(page, 'reminder'); page.wait_for_timeout(200)
    ck('Reminder mode is never eligible', page.evaluate('window.__hoop.prankEligible') is False)
    ck('no unexpected console errors (43)', not errors(page), errors(page)[:3])
    page.close()
    # dev force by URL + phone touch still shoots
    stub = Stub(); page = new_page(ctx, stub); page.add_init_script("sessionStorage.setItem('fr_greeted', '1')")
    page.goto(T.BASE + '?hoopprank=1', wait_until='load'); page.wait_for_timeout(450); ready(page); pick_mode(page, 'free'); pick_view(page, '3d'); wait_model(page)
    page.wait_for_function("() => window.__hoop.court3d.shooterInfo().state === 'ready'", timeout=30000); ready3d(page)
    seen = prank_run(page)
    ck('?hoopprank=1: the first Space shot in Free Play 3D is the prank', any(x['state'] == 'prank' for x in seen) and page.evaluate('window.__hoop.state') == 'aim')
    ck('no unexpected console errors (43 url)', not errors(page), errors(page)[:3])
    page.close()


def main():
    only = set(sys.argv[1:])
    srv = T.serve()
    with sync_playwright() as pw:
        br = pw.chromium.launch(channel='chrome', args=['--disable-dev-shm-usage'])
        for fn in (s_miss_retry_make, s_make_then_save, s_ban_or_mode_during_celebration, s_banned_free_play,
                   s_reduced, s_pointercancel, s_open_close, s_resize_hidden, s_positions_levels_touch,
                   s_module_failure, s_single_frame_owner, s_reduced_live,
                   s_modes_picker_free, s_modes_challenge, s_modes_moving, s_modes_switches, s_modes_ban, s_modes_reduced,
                   s_layout_five_spots, s_stats_records, s_stats_challenge_reduced, s_stats_late_store,
                   s_3d_court, s_3d_fallbacks, s_3d_switches, s_3d_camera_board,
                   s_themes_quality, s_long_shots, s_mobile_layout, s_power_meter, s_audio,
                   s_3d_screen, s_3d_screen_edges, s_3d_renders, s_audio_late_manifest,
                   # Phase 19: s_free_view (Phase 18 desktop camera), s_shooter (Phase 14 clips on the eye view) and s_fadeaway
                   # (Phase 17 V9 windup) tested an input model that is gone; their replacements are tools/test_phase19.py
                   # (s_camera, s_dribble, s_shoot_anywhere, s_fadeaway). The functions stay for reference.
                   s_stats_real_input, s_aim_correction, s_miss_back_to_spot, s_cancel_meter, s_prank):
            if only and fn.__name__ not in only:
                continue
            ctx = br.new_context(viewport={'width': 1280, 'height': 900})
            try:
                fn(ctx)
            except Exception as e:
                import traceback
                traceback.print_exc()
                ck('%s crashed' % fn.__name__, False, repr(e)[:300])
            ctx.close()
        br.close()
    srv.shutdown()
    print('\n================ %d passed, %d failed ================' % (len(T.PASS), len(T.FAIL)))
    for f in T.FAIL:
        print('  FAILED: ' + f)
    sys.exit(1 if T.FAIL else 0)


if __name__ == '__main__':
    main()
