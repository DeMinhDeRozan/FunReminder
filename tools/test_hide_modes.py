#!/usr/bin/env python3
"""Hide mode's two variants, across all nine clock faces.

Run from the repo root:  python3 tools/test_hide_modes.py
Serves web/ itself and fulfils every off-site request with {}, so no real API is called.

What it is really guarding: `.clock-face .fr-cf.on { visibility: visible }` is later in
app.css and more specific than `.fr-hide-on .clock-face { visibility: hidden }`, so seven
of the nine faces used to come back in hide mode - faintly with the chat open
(--clock-base .2) and at full strength with it closed (.88). A test that only reads
`.clock-face` cannot see that, so every check here reads the ACTIVE LAYER too.
"""
import functools, http.server, json, os, re, socketserver, sys, threading

HERE = os.path.dirname(os.path.abspath(__file__))
WEB = next((p for p in (os.path.join(HERE, 'web'), os.path.join(HERE, '..', 'web')) if os.path.isdir(p)), None)
if not WEB:
    sys.exit('cannot find web/ next to or above tools/')
WEB = os.path.abspath(WEB)

FACES = ['original', 'roman', 'digital', 'nixie', 'rings', 'bands', 'words', 'arcs', 'sundial']
WIDTHS = [(320, 568), (360, 640), (390, 844), (414, 896), (1280, 800)]
FURNITURE = ['.wrapper', '.fr-rail', '.fr-today', '.fr-edge', '.profile-widget', '.frc-stage']

ok = fail = 0
def check(cond, label):
    global ok, fail
    if cond:
        ok += 1
    else:
        fail += 1
        print('  FAIL  ' + label)

class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a): pass

def serve():
    h = functools.partial(Quiet, directory=WEB)
    srv = socketserver.ThreadingTCPServer(('127.0.0.1', 0), h)
    srv.daemon_threads = True
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv, 'http://127.0.0.1:%d/index.html' % srv.server_address[1]

# how the page actually renders the clock right now: the parent AND the layer that is on
SNAP = """() => {
    const cf = document.querySelector('.clock-face');
    if (!cf) return null;
    const layer = cf.querySelector('.fr-cf.on') || cf.querySelector('.clock-svg');
    const cs = getComputedStyle(cf), ls = getComputedStyle(layer);
    const r = layer.getBoundingClientRect();
    return {
        faceDisplay: cs.display, faceVis: cs.visibility, faceOpacity: parseFloat(cs.opacity),
        layerVis: ls.visibility, layerOpacity: parseFloat(ls.opacity),
        layerTag: layer.tagName.toLowerCase(), layerClass: layer.getAttribute('class') || '',
        w: Math.round(r.width), h: Math.round(r.height)
    };
}"""

def clock_shown(s):
    """True when a human would see the clock.

    Deliberately NOT testing the parent's visibility: `visibility` is inherited but a child
    can ask for `visibility: visible` and be painted over a hidden parent, which is exactly
    how the bug worked - .clock-face read `hidden` while the face layer inside it was on
    screen. So the layer's own visibility decides, and the opacity chain (which a child
    cannot escape) is checked on both."""
    return bool(s) and s['faceDisplay'] != 'none' and s['layerVis'] == 'visible' \
        and s['faceOpacity'] > 0.01 and s['layerOpacity'] > 0.01 \
        and s['w'] > 10 and s['h'] > 10

def main():
    from playwright.sync_api import sync_playwright
    srv, url = serve()
    errors = []
    with sync_playwright() as pw:
        br = pw.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--autoplay-policy=no-user-gesture-required'])

        def fresh(w=1280, h=800, prefs=None):
            ctx = br.new_context(viewport={'width': w, 'height': h})
            ctx.route(re.compile(r'^https?://(?!127\.0\.0\.1|localhost)'),
                      lambda r: r.fulfill(status=200, content_type='application/json', body='{}'))
            page = ctx.new_page()
            page.on('console', lambda m: errors.append(m.text) if m.type == 'error' else None)
            if prefs:
                page.add_init_script('localStorage.setItem("fr_prefs", %s);' %
                                     json.dumps(json.dumps({'schema': 1, 'values': prefs})))
            page.goto(url, wait_until='load')
            page.wait_for_selector('body.fr-ready', timeout=20000)
            page.wait_for_timeout(900)          # .clock-face fades in on boot (.6s transition)
            return ctx, page

        # ---------------------------------------------------------------- (a) nine faces, both variants
        print('(a) all nine clock faces, chat open')
        for face in FACES:
            ctx, page = fresh(prefs={'clock.face': face, 'scene': 'beach'})
            before = page.evaluate(SNAP)
            check(clock_shown(before), '%s: the clock is visible before hide mode' % face)

            page.evaluate("() => FR.openHideMode('all')")
            page.wait_for_timeout(120)
            s = page.evaluate(SNAP)
            check(not clock_shown(s), "%s: hidden in mode 'all' (%s)" % (face, s))
            check(page.evaluate("() => document.body.classList.contains('fr-hide-on')"), '%s: body.fr-hide-on' % face)
            check(not page.evaluate("() => document.body.classList.contains('fr-hide-clock')"),
                  "%s: no fr-hide-clock in mode 'all'" % face)

            page.evaluate("() => FR.setHideMode('clock')")
            page.wait_for_timeout(750)          # .clock-face has a .6s opacity transition
            s = page.evaluate(SNAP)
            check(clock_shown(s), "%s: visible in mode 'clock' (%s)" % (face, s))
            check(s['faceOpacity'] >= 0.3, "%s: mode 'clock' is at full strength (%.2f)" % (face, s['faceOpacity']))
            check(page.evaluate("() => FR.hideMode()") == 'clock', '%s: FR.hideMode() says clock' % face)
            # the furniture is gone in BOTH variants, and the background stays
            for sel in FURNITURE:
                check(page.evaluate("s => { const e = document.querySelector(s);"
                                    " return !e || getComputedStyle(e).visibility === 'hidden'; }", sel),
                      "%s: %s hidden with the clock kept" % (face, sel))
            check(page.evaluate("() => { const e = document.querySelector('.fr-scene');"
                                " return !!e && getComputedStyle(e).visibility === 'visible'; }"),
                  '%s: the background is still on screen' % face)

            page.keyboard.press('Escape')
            page.wait_for_timeout(800)
            after = page.evaluate(SNAP)
            check(not page.evaluate("() => document.body.className.includes('fr-hide')"),
                  '%s: both body classes cleared on exit' % face)
            check(clock_shown(after) and abs(after['faceOpacity'] - before['faceOpacity']) < 0.02,
                  '%s: the clock comes back exactly as it was' % face)
            ctx.close()

        # ---------------------------------------------------------------- (b) the second symptom: chat closed
        print('(b) all nine faces with the chat already closed')
        for face in FACES:
            ctx, page = fresh(prefs={'clock.face': face, 'scene': 'beach', 'ui.chat': False})
            check(page.evaluate("() => document.body.classList.contains('fr-chat-closed')"),
                  '%s: the chat really is closed' % face)
            page.evaluate("() => FR.openHideMode('all')")
            page.wait_for_timeout(120)
            s = page.evaluate(SNAP)
            check(not clock_shown(s), "%s: hidden in mode 'all' with the chat closed (%s)" % (face, s))
            page.evaluate("() => FR.setHideMode('clock')")
            page.wait_for_timeout(750)
            check(clock_shown(page.evaluate(SNAP)), "%s: back in mode 'clock' with the chat closed" % face)
            ctx.close()

        # ---------------------------------------------------------------- (c) the in-overlay Clock button
        print('(c) the Clock button switches variants in place')
        ctx, page = fresh(prefs={'clock.face': 'nixie', 'scene': 'beach'})
        page.evaluate("() => FR.openHideMode('all')")
        page.wait_for_timeout(120)
        btn = page.locator('.fr-hide-clockbtn')
        check(btn.count() == 1, 'the overlay carries one Clock button')
        check(btn.get_attribute('aria-pressed') == 'false', "aria-pressed is false in mode 'all'")
        btn.click()
        page.wait_for_timeout(750)
        check(page.locator('.fr-hide').count() == 1, 'pressing Clock does NOT close hide mode')
        check(page.evaluate("() => document.body.classList.contains('fr-hide-clock')"), 'the clock variant is on')
        check(clock_shown(page.evaluate(SNAP)), 'the clock is on screen after pressing Clock')
        check(btn.get_attribute('aria-pressed') == 'true', 'aria-pressed flipped to true')
        check(page.evaluate("() => FR.store.getPreference('ui.hideClock')") is True, 'the choice is remembered')
        btn.click()
        page.wait_for_timeout(750)
        check(page.locator('.fr-hide').count() == 1, 'pressing it again still does not close the mode')
        check(not clock_shown(page.evaluate(SNAP)), 'the clock goes again')
        check(page.evaluate("() => FR.store.getPreference('ui.hideClock')") is False, 'and that is remembered too')
        # a tap on the background still leaves
        page.mouse.click(640, 300)
        page.wait_for_timeout(420)
        check(page.locator('.fr-hide').count() == 0, 'a tap on the background still exits')
        ctx.close()

        # ---------------------------------------------------------------- (d) the rail repeats the last choice
        print('(d) the rail Hide button repeats the remembered variant')
        ctx, page = fresh(prefs={'clock.face': 'words', 'scene': 'beach', 'ui.hideClock': True})
        rail = page.locator(".fr-rail [aria-label='Hide']")
        check(rail.count() == 1, 'the rail has one Hide entry')
        rail.click()
        page.wait_for_timeout(750)
        check(page.evaluate("() => FR.hideMode()") == 'clock', 'the rail opened the clock variant')
        check(clock_shown(page.evaluate(SNAP)), 'and the clock is on screen')
        page.keyboard.press('Escape')
        page.wait_for_timeout(400)
        ctx.close()
        ctx, page = fresh(prefs={'clock.face': 'words', 'scene': 'beach', 'ui.hideClock': False})
        page.locator(".fr-rail [aria-label='Hide']").click()
        page.wait_for_timeout(750)
        check(page.evaluate("() => FR.hideMode()") == 'all', 'with the preference off the rail hides everything')
        check(not clock_shown(page.evaluate(SNAP)), 'and the clock is gone')
        ctx.close()

        # ---------------------------------------------------------------- (e) Background clock = Hidden
        print("(e) Background clock = Hidden, then ask to keep the clock")
        ctx, page = fresh(prefs={'clock.face': 'digital', 'scene': 'beach', 'clock.dial': 'off'})
        check(page.evaluate("() => getComputedStyle(document.querySelector('.clock-face')).display") == 'none',
              'the dial really is set to Hidden')
        page.evaluate("() => FR.openHideMode('clock')")
        page.wait_for_timeout(750)
        check(clock_shown(page.evaluate(SNAP)), 'asking for the clock overrides Hidden while the mode is up')
        page.keyboard.press('Escape')
        page.wait_for_timeout(400)
        check(page.evaluate("() => getComputedStyle(document.querySelector('.clock-face')).display") == 'none',
              'and Hidden is back after leaving')
        ctx.close()

        # ---------------------------------------------------------------- (f) Settings offers both
        print('(f) Settings > Layout has both buttons')
        ctx, page = fresh(prefs={'scene': 'beach'})
        page.locator(".fr-rail [aria-label='Settings']").click()
        page.wait_for_timeout(400)
        txt = page.locator('.fr-sheet-body').inner_text()
        check('Hide everything' in txt, 'Hide everything is there')
        check('Hide, keep the clock' in txt, 'Hide, keep the clock is there')
        page.get_by_role('button', name='Hide, keep the clock').click()
        page.wait_for_timeout(750)
        check(page.evaluate("() => FR.hideMode()") == 'clock', 'the Settings button opens the clock variant')
        check(page.evaluate("() => getComputedStyle(document.querySelector('.fr-sheet')).visibility === 'hidden'"),
              'and the Settings sheet is out of the way')
        ctx.close()

        # ---------------------------------------------------------------- (g) five widths, both variants
        print('(g) no overflow at five widths, both variants')
        for w, hh in WIDTHS:
            for m in ('all', 'clock'):
                ctx, page = fresh(w, hh, prefs={'clock.face': 'bands', 'scene': 'beach'})
                page.evaluate("m => FR.openHideMode(m)", m)
                page.wait_for_timeout(750)
                over = page.evaluate("() => [document.documentElement.scrollWidth - window.innerWidth,"
                                     " document.documentElement.scrollHeight - window.innerHeight]")
                check(over[0] <= 0, '%dx%d %s: no horizontal overflow (%d)' % (w, hh, m, over[0]))
                check(over[1] <= 0, '%dx%d %s: no vertical overflow (%d)' % (w, hh, m, over[1]))
                box = page.evaluate("() => { const b = document.querySelector('.fr-hide-exit');"
                                    " const r = b.getBoundingClientRect();"
                                    " return [r.left, r.right, r.bottom]; }")
                check(box[0] >= 0 and box[1] <= w and box[2] <= hh,
                      '%dx%d %s: the Show button is fully on screen' % (w, hh, m))
                if m == 'clock':
                    check(clock_shown(page.evaluate(SNAP)), '%dx%d: the kept clock renders' % (w, hh))
                ctx.close()

        # ---------------------------------------------------------------- (h) reduced motion
        print('(h) reduced motion')
        ctx, page = fresh(prefs={'clock.face': 'sundial', 'scene': 'beach', 'motion': 'reduced'})
        page.evaluate("() => FR.openHideMode('clock')")
        page.wait_for_timeout(400)
        check(page.locator('.fr-hide.still').count() == 1, 'the overlay carries .still')
        check(clock_shown(page.evaluate(SNAP)), 'the kept clock still shows')
        page.evaluate("() => FR.setHideMode('all')")
        page.wait_for_timeout(150)
        check(not clock_shown(page.evaluate(SNAP)), 'and still hides')
        page.keyboard.press('Escape')
        page.wait_for_timeout(500)              # the overlay is removed 320ms after the class drops
        check(page.locator('.fr-hide').count() == 0, 'Esc still works')
        ctx.close()

        br.close()
    srv.shutdown()

    real = [e for e in errors if 'fonts.googleapis' not in e and 'kangaroo' not in e
            and 'Failed to load resource' not in e]
    check(not real, 'no console errors: %s' % real[:3])
    print('\n%d checks, %d failed' % (ok + fail, fail))
    return 1 if fail else 0

if __name__ == '__main__':
    sys.exit(main())
