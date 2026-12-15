#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""FunReminder: Hide mode + black full-screen Clock mode + the video background.

Same harness as tools/test_ban_hoop.py: headless Chrome via Playwright against
`python -m http.server`, with POST /reminder and GET /check stubbed so no real API is
ever called. Every POST /reminder is counted, because neither of these modes may send one.

    python3 tools/test_hide_clock_video.py
"""
import functools
import http.server
import json
import os
import sys
import threading
import time

from playwright.sync_api import sync_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
# run it from the repo root (tools/../web) or from a staged copy (tools/web)
ROOT = os.path.join(HERE, 'web')
if not os.path.isdir(ROOT):
    ROOT = os.path.join(os.path.dirname(HERE), 'web')
PORT = 8742
BASE = 'http://127.0.0.1:%d/index.html' % PORT
API = '**/Production/reminder'
CHECK = '**/Production/check*'

VIDEO_ID = 'bg-neon-city-rain'
VIDEO_FILE = 'neon-city-rain.mp4'
VIDEO_STILL = 'ASCII/thumbs/neon-city-rain.png'
FACES = ['original', 'roman', 'digital', 'nixie', 'rings', 'bands', 'words', 'arcs', 'sundial']
WIDTHS = [(320, 568), (360, 640), (390, 844), (414, 896), (1280, 800)]

PASS, FAIL = [], []
NOTES = []


def ck(name, cond, extra=''):
    (PASS if cond else FAIL).append(name + (' :: ' + str(extra) if extra else ''))
    print(('  ok   ' if cond else '  FAIL ') + name + (('  [' + str(extra) + ']') if extra else ''))


def note(msg):
    NOTES.append(msg)
    print('  note  ' + msg)


# ---------------------------------------------------------------- local server
class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass


def serve():
    h = functools.partial(Quiet, directory=ROOT)
    # Chrome opens dozens of module requests at once; the stdlib default listen backlog (5) makes Windows
    # refuse some of them (ERR_CONNECTION_REFUSED), main.js never runs and boot() times out on body.fr-ready.
    http.server.ThreadingHTTPServer.request_queue_size = 128
    srv = http.server.ThreadingHTTPServer(('127.0.0.1', PORT), h)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv


# ---------------------------------------------------------------- stubs
class Stub:
    """Counts what the page sent. The whole point: these modes send nothing."""

    def __init__(self):
        self.prompts = []
        self.check_calls = 0

    def wire(self, page):
        def on_api(route, request):
            try:
                body = json.loads(request.post_data or '{}')
            except Exception:
                body = {}
            action = str(body.get('action', '')).lower()
            if action in ('ban_status', 'push_subscribe', 'push_unsubscribe', 'alarm_history'):
                return route.fulfill(status=200, content_type='application/json',
                                     headers={'Access-Control-Allow-Origin': '*'},
                                     body=json.dumps({'message': 'OK', 'alarms': []}))
            self.prompts.append(body)
            return route.fulfill(status=200, content_type='application/json',
                                 headers={'Access-Control-Allow-Origin': '*'},
                                 body=json.dumps({'message': 'Righto, locked in!'}))

        def on_check(route, request):
            self.check_calls += 1
            return route.fulfill(status=200, content_type='application/json',
                                 headers={'Access-Control-Allow-Origin': '*'},
                                 body=json.dumps({'reminders': []}))

        page.route(API, on_api)
        page.route(CHECK, on_check)
        page.route('**://fonts.googleapis.com/**', lambda r: r.fulfill(status=200, content_type='text/css', body=''))
        page.route('**://fonts.gstatic.com/**', lambda r: r.abort())
        page.route('**://d28igba62yy5is.cloudfront.net/**', lambda r: r.abort())


BLOCKED = ('net::ERR_FAILED', 'Failed to fetch', 'ERR_BLOCKED', 'fonts.g', 'cloudfront',
           'net::ERR_ABORTED', 'Load failed')


def fresh(browser, size=(1280, 800), reduced=False, prefs=None):
    """A clean context + page, prefs seeded before the modules run."""
    ctx = browser.new_context(viewport={'width': size[0], 'height': size[1]},
                              reduced_motion='reduce' if reduced else 'no-preference')
    page = ctx.new_page()
    stub = Stub()
    stub.wire(page)
    errors, media, missing = [], [], []
    page.on('console', lambda m: errors.append(m.text) if m.type == 'error' else None)
    page.on('pageerror', lambda e: errors.append('pageerror: ' + str(e)))
    page.on('request', lambda r: media.append(r.url) if '.mp4' in r.url or '.gif' in r.url else None)
    page.on('response', lambda r: missing.append(r.url) if r.status == 404 else None)
    if prefs:
        # only seed on the FIRST load, so a reload tests what the page actually remembered
        page.add_init_script('if (!localStorage.getItem("fr_prefs")) localStorage.setItem("fr_prefs", %s)'
                             % json.dumps(json.dumps({'schema': 1, 'values': prefs})))
    return ctx, page, stub, errors, media, missing


def boot(page):
    page.goto(BASE, wait_until='domcontentloaded')
    page.wait_for_selector('body.fr-ready', timeout=20000)
    page.wait_for_timeout(350)


def visible(page, sel):
    return page.evaluate("""s => {
        const el = document.querySelector(s);
        if (!el) return false;
        if (el.hidden) return false;
        const cs = getComputedStyle(el);
        if (cs.visibility === 'hidden' || cs.display === 'none' || +cs.opacity === 0) return false;
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
    }""", sel)


def wait_not_visible(page, sel, ms=4000):
    """The chat column fades out with a transition, and `visibility` only flips when it
    finishes, so "is it gone yet" has to be polled rather than read once."""
    end = time.time() + ms / 1000.0
    while time.time() < end:
        if not visible(page, sel):
            return True
        page.wait_for_timeout(100)
    return False


def overflow(page):
    return page.evaluate(
        "() => Math.max(0, document.documentElement.scrollWidth - document.documentElement.clientWidth)")


def real_errors(errors):
    return [e for e in errors if not any(b in e for b in BLOCKED)]


def err_ck(errors, missing, label='no console errors'):
    """A 404 shows up as a console error, so name the file: in a staged copy some of the
    26 GIF stills are deliberately absent, and that is not a code failure."""
    bad = real_errors(errors)
    if bad and missing:
        ck(label, False, 'console: %s / 404: %s' % (bad[:2], sorted(set(missing))[:4]))
    else:
        ck(label, not bad, bad[:3])


# the things that must disappear. '.fr-dock' / '.fr-edge' are only visible in some states,
# so they are checked as "was visible before -> must not be visible after".
ON_TOP = ['.wrapper', '.clock-face', '.fr-rail', '.fr-today', '.fr-dock', '.fr-edge',
          '.profile-widget', '.frc-stage']
MUST_BE_UP = ['.wrapper', '.clock-face', '.fr-rail']


def snapshot(page, sels):
    return {s: visible(page, s) for s in sels}


# ================================================================ (a) Hide mode
def group_hide(browser):
    print('\n(a) Hide mode: only the background')
    ctx, page, stub, errors, media, missing = fresh(browser, prefs={'scene': 'bg-ascii-rest-tokyo-rain'})
    boot(page)

    rail = page.eval_on_selector_all('.fr-rail .fr-rail-btn',
                                     "els => els.map(e => [e.dataset.panel, e.innerText.trim(), e.getAttribute('aria-label')])")
    labels = [r[1] for r in rail]
    ck('rail has a Hide entry', 'Hide' in labels, labels)
    # 2026-12-10: "Clock" is back in the rail, but as the quick place/clock-type switcher, not clock mode
    clock_btn = [r for r in rail if r[0] == 'clock']
    ck('the rail Clock entry is the quick switcher (not clock mode)', bool(clock_btn) and clock_btn[0][2] == 'Clock and place', clock_btn)
    hide_btn = [r for r in rail if r[0] == 'hide']
    ck('the Hide entry has an aria-label', bool(hide_btn) and hide_btn[0][2] == 'Hide',
       hide_btn[0] if hide_btn else None)

    before = snapshot(page, ON_TOP)
    for s in MUST_BE_UP:
        ck('visible before entering: ' + s, before[s])
    ck('.fr-scene is visible before entering', visible(page, '.fr-scene'))

    page.click('.fr-rail-btn[data-panel="hide"]')
    page.wait_for_timeout(500)

    ck('body carries fr-hide-on', page.evaluate("() => document.body.classList.contains('fr-hide-on')"))
    ck('the overlay is in the DOM', page.locator('.fr-hide').count() == 1)
    ck('the overlay faded in', page.evaluate("() => document.querySelector('.fr-hide').classList.contains('in')"))
    after = snapshot(page, ON_TOP)
    gone = [s for s in ON_TOP if before[s] and not after[s]]
    still_up = [s for s in ON_TOP if before[s] and after[s]]
    ck('everything that was on top of the background is gone', not still_up, still_up)
    note('hidden in hide mode: ' + ', '.join(gone))
    ck('.fr-scene is still visible', visible(page, '.fr-scene'))
    ck('the readability scrim is off', page.evaluate(
        "() => +getComputedStyle(document.querySelector('.fr-scene'), '::after').opacity === 0"))
    ck('the chosen background is still the one on screen',
       page.locator('.fr-scene img.fr-photo').count() == 1)
    ck('no horizontal overflow', overflow(page) == 0, overflow(page))

    # a11y
    ck('the overlay is a dialog', page.get_attribute('.fr-hide', 'role') == 'dialog')
    ck('the overlay is modal', page.get_attribute('.fr-hide', 'aria-modal') == 'true')
    ck('the exit control has an aria-label',
       page.get_attribute('.fr-hide-exit', 'aria-label') == 'Show the app again')
    ck('focus is on the exit control',
       page.evaluate("() => document.activeElement && document.activeElement.classList.contains('fr-hide-exit')"))

    # the control fades after a few seconds of no input, and comes back on move
    page.wait_for_timeout(3600)
    ck('the control fades out when nothing happens',
       page.evaluate("() => document.querySelector('.fr-hide-ctl').classList.contains('idle')"))
    page.mouse.move(640, 300)
    page.wait_for_timeout(120)
    ck('a mouse move brings the control back',
       not page.evaluate("() => document.querySelector('.fr-hide-ctl').classList.contains('idle')"))
    page.evaluate("() => document.querySelector('.fr-hide-ctl').classList.add('idle')")
    page.dispatch_event('.fr-hide', 'touchstart')
    page.wait_for_timeout(120)
    ck('a touch brings the control back',
       not page.evaluate("() => document.querySelector('.fr-hide-ctl').classList.contains('idle')"))

    # nothing was posted, and the alarm poll is still running
    posts_in = len(stub.prompts)
    checks_in = stub.check_calls
    page.wait_for_timeout(16500)                      # POLL_MS is 15 s
    ck('GET /check keeps polling while hidden', stub.check_calls > checks_in,
       '%d -> %d' % (checks_in, stub.check_calls))
    ck('0 POST /reminder caused by hide mode', len(stub.prompts) == posts_in, stub.prompts[posts_in:])

    # a fired alarm must still reach the user
    page.evaluate("""() => {
        const row = document.createElement('div');
        row.className = 'row remind-alert';
        row.innerHTML = '<span class="alarm-task">drink water</span>';
        document.getElementById('chatBox').appendChild(row);
    }""")
    page.wait_for_timeout(300)
    txt = page.eval_on_selector_all('.fr-toast', "els => els.map(e => e.innerText).join(' | ')")
    ck('a fired alarm raises a toast', 'drink water' in txt, txt)
    ck('a fired alarm brings the control back',
       not page.evaluate("() => document.querySelector('.fr-hide-ctl').classList.contains('idle')"))
    ck('a toast is visible over the overlay', visible(page, '.fr-toast'))
    ck('hide mode is still up after the alarm', page.locator('.fr-hide').count() == 1)

    # the ban state must still reach the user
    page.evaluate("() => document.dispatchEvent(new CustomEvent('fr-ban', { detail: { active: true, ban: null } }))")
    page.wait_for_timeout(250)
    txt = page.eval_on_selector_all('.fr-toast', "els => els.map(e => e.innerText).join(' | ')")
    ck('a ban raises a toast', 'sin bin' in txt.lower(), txt)

    # Esc comes back, and the layout is exactly as it was
    page.keyboard.press('Escape')
    page.wait_for_timeout(500)
    ck('Esc leaves hide mode', not page.evaluate("() => document.body.classList.contains('fr-hide-on')"))
    ck('the overlay is removed', page.locator('.fr-hide').count() == 0)
    restored = snapshot(page, MUST_BE_UP)
    ck('the layout is back', all(restored.values()), restored)
    ck('the scrim is back', page.evaluate(
        "() => +getComputedStyle(document.querySelector('.fr-scene'), '::after').opacity > 0"))
    ck('no POST at any point in this group', len(stub.prompts) == 0, stub.prompts)

    # the other two ways out
    page.click('.fr-rail-btn[data-panel="hide"]')
    page.wait_for_timeout(350)
    page.mouse.click(640, 400)
    page.wait_for_timeout(450)
    ck('a click on the background leaves hide mode',
       not page.evaluate("() => document.body.classList.contains('fr-hide-on')"))

    page.click('.fr-rail-btn[data-panel="hide"]')
    page.wait_for_timeout(350)
    page.click('.fr-hide-exit')
    page.wait_for_timeout(450)
    ck('the Show button leaves hide mode',
       not page.evaluate("() => document.body.classList.contains('fr-hide-on')"))

    # a drag is not a tap
    page.click('.fr-rail-btn[data-panel="hide"]')
    page.wait_for_timeout(350)
    page.mouse.move(400, 300)
    page.mouse.down()
    page.mouse.move(700, 520, steps=8)
    page.mouse.up()
    page.wait_for_timeout(350)
    ck('a drag does NOT leave hide mode',
       page.evaluate("() => document.body.classList.contains('fr-hide-on')"))
    page.keyboard.press('Escape')
    page.wait_for_timeout(300)

    # every one of the nine faces is hidden by it
    bad = []
    for f in FACES:
        page.evaluate("f => window.FR.store.setPreference('clock.face', f)", f)
        page.wait_for_timeout(120)
        if not visible(page, '.clock-face'):
            bad.append(f + ' (not visible before)')
            continue
        page.evaluate("() => window.FR.openHideMode()")
        page.wait_for_timeout(200)
        if visible(page, '.clock-face'):
            bad.append(f)
        page.evaluate("() => window.FR.closeHideMode()")
        page.wait_for_timeout(200)
    ck('all nine clock faces are hidden by hide mode', not bad, bad)

    err_ck(errors, missing)
    ctx.close()


# ---------------------------------------------------------------- reduced motion
def group_hide_reduced(browser):
    print('\n(a2) Hide mode under reduced motion')
    ctx, page, stub, errors, media, missing = fresh(browser, reduced=True, prefs={'scene': 'bg-ascii-rest-tokyo-rain'})
    boot(page)
    page.evaluate("() => window.FR.openHideMode()")
    page.wait_for_timeout(300)
    ck('the overlay is marked still',
       page.evaluate("() => document.querySelector('.fr-hide').classList.contains('still')"))
    ck('nothing on the overlay transitions', page.evaluate("""() => {
        const a = getComputedStyle(document.querySelector('.fr-hide')).transitionDuration;
        const b = getComputedStyle(document.querySelector('.fr-hide-ctl')).transitionDuration;
        const z = s => s.split(',').every(v => parseFloat(v) <= 0.001);   // the page's global reduced-motion rule leaves .01ms
        return z(a) && z(b);
    }"""))
    ck('it still hides everything', not visible(page, '.wrapper') and not visible(page, '.clock-face'))
    ck('the exit control is reachable', visible(page, '.fr-hide-exit'))
    page.keyboard.press('Escape')
    page.wait_for_timeout(250)
    ck('Esc still works', not page.evaluate("() => document.body.classList.contains('fr-hide-on')"))
    err_ck(errors, missing)
    ctx.close()


# ================================================================ (b) Clock mode
def group_clock(browser):
    print('\n(b) Clock mode: the whole screen, black, only the clock')
    ctx, page, stub, errors, media, missing = fresh(browser, prefs={'scene': 'bg-ascii-rest-tokyo-rain',
                                                           'clock.seconds': True, 'clock.format': '24'})
    boot(page)
    scene_class = page.evaluate("() => [...document.body.classList].filter(c => c.startsWith('fr-scene-'))")
    before = snapshot(page, ON_TOP)
    ck('a background is on before entering', visible(page, '.fr-scene'))

    page.evaluate("() => window.FR.openClockMode()")
    page.wait_for_timeout(600)

    ck('body carries fr-cm-on', page.evaluate("() => document.body.classList.contains('fr-cm-on')"))
    ck('the overlay is in the DOM', page.locator('.fr-cm').count() == 1)
    bg = page.evaluate("() => getComputedStyle(document.querySelector('.fr-cm')).backgroundColor")
    img = page.evaluate("() => getComputedStyle(document.querySelector('.fr-cm')).backgroundImage")
    ck('the backdrop is pure black', bg.replace(' ', '') == 'rgb(0,0,0)', bg)
    ck('no gradient behind the clock', img == 'none', img)
    ck('the background scene is NOT shown', not visible(page, '.fr-scene'))
    after = snapshot(page, ON_TOP)
    still_up = [s for s in ON_TOP if before[s] and after[s]]
    ck('no sections of any kind are left', not still_up, still_up)
    ck('the overlay fills the viewport', page.evaluate("""() => {
        const r = document.querySelector('.fr-cm').getBoundingClientRect();
        return Math.round(r.width) >= innerWidth && Math.round(r.height) >= innerHeight
            && Math.round(r.left) === 0 && Math.round(r.top) === 0;
    }"""))
    ck('no horizontal overflow', overflow(page) == 0, overflow(page))

    # what already worked must keep working
    ck('the digits are shown', visible(page, '.fr-cm-time'))
    ck('the date line is filled', len(page.inner_text('.fr-cm-date').strip()) > 3,
       page.inner_text('.fr-cm-date'))
    ck('seconds follow the preference', visible(page, '.fr-cm-secs'))
    ck('24-hour mode shows no AM/PM', page.inner_text('.fr-cm-ampm').strip() == '')
    page.evaluate("() => window.FR.store.setPreference('clock.seconds', false)")
    page.wait_for_timeout(200)
    ck('turning seconds off hides them', not visible(page, '.fr-cm-secs'))
    page.evaluate("() => window.FR.store.setPreference('clock.format', '12')")
    page.wait_for_timeout(400)
    ck('12-hour mode shows AM/PM', page.inner_text('.fr-cm-ampm').strip() in ('AM', 'PM'),
       page.inner_text('.fr-cm-ampm'))
    ck('the hour column blanks a leading zero when it should', page.evaluate("""() => {
        const h = new Date().getHours() % 12 || 12;
        const blank = document.querySelectorAll('.fr-cm-col')[0].classList.contains('blank');
        return (h < 10) === blank;
    }"""))

    # fullscreen: requested on the way in; the overlay alone is the fallback
    fs = page.evaluate("() => !!(document.fullscreenElement && document.fullscreenElement.classList.contains('fr-cm'))")
    if fs:
        ck('native fullscreen was granted', True)
        ck('the Full screen retry button is out of the way once fullscreen is on',
           not visible(page, '.fr-cm-top .fr-icon-btn[aria-label="Full screen"]'))
    else:
        note('native fullscreen was NOT granted in this headless build; the overlay fallback was used '
             '(it still fills the viewport, asserted above)')
        ck('the Full screen retry button is offered when fullscreen was refused',
           visible(page, '.fr-cm-top .fr-icon-btn[aria-label="Full screen"]'))

    # the chosen face takes over when the readout is off
    page.evaluate("() => window.FR.store.setPreference('clock.modeDigits', false)")
    page.wait_for_timeout(300)
    ck('digits off: the readout goes', not visible(page, '.fr-cm-time'))
    ck('digits off: the chosen clock face shows', visible(page, '.clock-face'))
    ck('digits off: the backdrop is still pure black', page.evaluate(
        "() => getComputedStyle(document.querySelector('.fr-cm')).backgroundColor").replace(' ', '') == 'rgb(0,0,0)')
    ck('digits off: the scene is still not shown', not visible(page, '.fr-scene'))
    page.evaluate("() => window.FR.store.setPreference('clock.modeDigits', true)")
    page.wait_for_timeout(200)

    posts = len(stub.prompts)
    checks_in = stub.check_calls
    page.wait_for_timeout(16500)
    ck('GET /check keeps polling in clock mode', stub.check_calls > checks_in,
       '%d -> %d' % (checks_in, stub.check_calls))
    ck('0 POST /reminder caused by clock mode', len(stub.prompts) == posts)

    # leaving puts everything back exactly as it was
    page.evaluate("() => window.FR.closeClockMode()")
    page.wait_for_timeout(600)
    ck('the body classes are cleared', page.evaluate(
        "() => !document.body.classList.contains('fr-cm-on') && !document.body.classList.contains('fr-cm-bare')"))
    ck('the scene is back', visible(page, '.fr-scene'))
    ck('the same scene as before', page.evaluate(
        "() => [...document.body.classList].filter(c => c.startsWith('fr-scene-'))") == scene_class, scene_class)
    restored = snapshot(page, MUST_BE_UP)
    ck('the layout is back', all(restored.values()), restored)
    ck('no fullscreen element is left', page.evaluate("() => !document.fullscreenElement"))

    # Esc closes it when fullscreen was refused or already left
    page.evaluate("() => window.FR.openClockMode()")
    page.wait_for_timeout(500)
    if page.evaluate("() => !!document.fullscreenElement"):
        page.evaluate("() => document.exitFullscreen()")
        page.wait_for_timeout(500)
        ck('leaving fullscreen leaves clock mode',
           not page.evaluate("() => document.body.classList.contains('fr-cm-on')"))
    else:
        page.keyboard.press('Escape')
        page.wait_for_timeout(500)
        ck('Esc leaves clock mode', not page.evaluate("() => document.body.classList.contains('fr-cm-on')"))

    # the Exit button
    page.evaluate("() => window.FR.openClockMode()")
    page.wait_for_timeout(500)
    page.click('.fr-cm .fr-btn')
    page.wait_for_timeout(500)
    ck('the Exit button leaves clock mode',
       not page.evaluate("() => document.body.classList.contains('fr-cm-on')"))

    # the wake lock is asked for (not grantable headless, but the call must not throw)
    err_ck(errors, missing)

    # Settings still offers it, with the new wording
    page.evaluate("() => window.FR.openPanel('settings')")
    page.wait_for_timeout(400)
    body = page.inner_text('.fr-sheet-body')
    ck('Settings still has "Open clock mode"', 'Open clock mode' in body)
    ck('Settings says clock mode is black with no background',
       'pure black' in body and 'no background' in body)
    ck('Settings has the new "Hide everything" control', 'Hide everything' in body)
    ctx.close()


# ================================================================ (c) the video
def group_video(browser):
    print('\n(c) The video background')
    ctx, page, stub, errors, media, missing = fresh(browser, prefs={'scene': 'original'})
    boot(page)

    page.evaluate("() => window.FR.openPanel('settings')")
    page.wait_for_selector('.fr-scenes .fr-scene-opt', timeout=10000)
    page.wait_for_timeout(600)
    opts = page.eval_on_selector_all('.fr-scenes .fr-scene-opt',
                                     "els => els.map(e => [e.dataset.scene, e.innerText.replace(/\\n/g,' | ')])")
    ids = [o[0] for o in opts]
    ck('the picker has a card for the video', VIDEO_ID in ids, len(ids))
    card = [o for o in opts if o[0] == VIDEO_ID]
    ck('the card has a name and a blurb',
       bool(card) and 'Neon city rain' in card[0][1] and 'Rain on a neon street' in card[0][1],
       card[0][1] if card else None)
    ck('it is an ordinary card, same shape as the rest',
       page.evaluate("""id => {
           const a = document.querySelector('.fr-scene-opt[data-scene="' + id + '"]');
           const b = document.querySelector('.fr-scene-opt[data-scene="bg-ascii-rest-tokyo-rain"]');
           const ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect();
           return a.className === b.className && Math.abs(ra.width - rb.width) < 1;
       }""", VIDEO_ID))
    ck('the card uses a lazy still, not the video', page.evaluate("""id => {
        const t = document.querySelector('.fr-scene-opt[data-scene="' + id + '"] .fr-scene-thumb');
        const im = t && t.querySelector('img.fr-photo');
        return !!im && im.getAttribute('loading') === 'lazy' && /thumbs\\//.test(im.getAttribute('src'))
            && !t.querySelector('video');
    }""", VIDEO_ID))
    ck('opening the picker fetched NO video', not [u for u in media if '.mp4' in u], media)

    # choose it
    page.click('.fr-scene-opt[data-scene="%s"]' % VIDEO_ID)
    page.wait_for_timeout(1800)
    ck('it applied with no reload', page.evaluate(
        "() => document.body.classList.contains('fr-scene-%s')" % VIDEO_ID))
    vids = [u for u in media if '.mp4' in u]
    ck('exactly one video was fetched', len(vids) == 1, vids)
    ck('and it is the right file', bool(vids) and VIDEO_FILE in vids[0], vids)
    ck('no GIF was fetched', not [u for u in media if '.gif' in u])
    ck('the background is a <video>', page.locator('.fr-scene video.fr-photo').count() == 1)
    attrs = page.evaluate("""() => {
        const v = document.querySelector('.fr-scene video.fr-photo');
        const cs = getComputedStyle(v);
        return { muted: v.muted, loop: v.loop, inline: v.hasAttribute('playsinline'),
                 autoplay: v.hasAttribute('autoplay'), fit: cs.objectFit, pos: cs.position,
                 rend: cs.imageRendering, poster: v.getAttribute('poster') };
    }""")
    ck('muted', attrs['muted'] is True, attrs)
    ck('loop', attrs['loop'] is True)
    ck('playsinline', attrs['inline'] is True)
    ck('autoplay', attrs['autoplay'] is True)
    ck('object-fit: cover', attrs['fit'] == 'cover', attrs['fit'])
    ck('not pixelated like the ASCII GIFs', attrs['rend'] in ('auto', 'optimizequality'), attrs['rend'])
    ck('the still is its poster', VIDEO_STILL in (attrs['poster'] or ''), attrs['poster'])
    ck('it fills the viewport exactly, like .fr-photo does', page.evaluate("""() => {
        const r = document.querySelector('.fr-scene video.fr-photo').getBoundingClientRect();
        return Math.round(r.width) === innerWidth && Math.round(r.height) === innerHeight;
    }"""))
    ck('no scrollbar', overflow(page) == 0 and page.evaluate(
        "() => document.documentElement.scrollHeight <= document.documentElement.clientHeight + 1"))
    ck('it sits behind the chat', page.evaluate("""() => {
        const sc = +getComputedStyle(document.querySelector('.fr-scene')).zIndex || 0;
        const w = document.querySelector('.wrapper');
        return sc === 0 && document.querySelector('.fr-scene').compareDocumentPosition(w) & 4;
    }"""))

    playing = page.evaluate("""async () => {
        const v = document.querySelector('.fr-scene video.fr-photo');
        return { paused: v.paused, ready: v.readyState, err: v.error && v.error.code, t: v.currentTime };
    }""")
    if playing['err'] or playing['ready'] == 0:
        note('this Chromium build cannot DECODE H.264 (readyState %s, error %s), so playback itself '
             'was not verified here; the element, its attributes, the single fetch and the layout were'
             % (playing['ready'], playing['err']))
    else:
        page.wait_for_timeout(900)
        ck('it is actually playing', page.evaluate(
            "() => { const v = document.querySelector('.fr-scene video.fr-photo'); return !v.paused && v.currentTime > 0; }"),
           playing)

    # paused while the tab is hidden (document.hidden is overridden: the handler is what is under test)
    page.evaluate("""() => {
        Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
        document.dispatchEvent(new Event('visibilitychange'));
    }""")
    page.wait_for_timeout(250)
    ck('paused while the tab is hidden',
       page.evaluate("() => document.querySelector('.fr-scene video.fr-photo').paused"))
    page.evaluate("""() => {
        Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
        document.dispatchEvent(new Event('visibilitychange'));
    }""")
    page.wait_for_timeout(250)

    # paused behind clock mode, playing again after
    page.evaluate("() => window.FR.openClockMode()")
    page.wait_for_timeout(500)
    ck('paused behind clock mode',
       page.evaluate("() => document.querySelector('.fr-scene video.fr-photo').paused"))
    ck('still exactly one video fetch', len([u for u in media if '.mp4' in u]) == 1)
    page.evaluate("() => window.FR.closeClockMode()")
    page.wait_for_timeout(600)
    ck('the video element survived clock mode', page.locator('.fr-scene video.fr-photo').count() == 1)
    ck('no extra fetch after clock mode', len([u for u in media if '.mp4' in u]) == 1,
       [u for u in media if '.mp4' in u])

    # hide mode: the video is the whole point, so it keeps running
    page.evaluate("() => window.FR.openHideMode()")
    page.wait_for_timeout(400)
    ck('hide mode keeps the video on screen', visible(page, '.fr-scene') and
       page.locator('.fr-scene video.fr-photo').count() == 1)
    ck('hide mode does not pause it',
       not page.evaluate("() => document.querySelector('.fr-scene video.fr-photo').paused") or
       bool(playing['err']))
    page.evaluate("() => window.FR.closeHideMode()")
    page.wait_for_timeout(300)

    ck('nothing was posted', not stub.prompts, stub.prompts)
    err_ck(errors, missing)

    # the choice survives a reload, and still fetches exactly one video
    media.clear()
    page.reload(wait_until='domcontentloaded')
    page.wait_for_selector('body.fr-ready', timeout=20000)
    page.wait_for_timeout(1500)
    ck('the choice survives a reload', page.evaluate(
        "() => document.body.classList.contains('fr-scene-%s')" % VIDEO_ID))
    ck('one video fetch after the reload too', len([u for u in media if '.mp4' in u]) == 1,
       [u for u in media if '.mp4' in u])
    ctx.close()


def group_video_reduced(browser):
    print('\n(c2) The video under reduced motion')
    ctx, page, stub, errors, media, missing = fresh(browser, reduced=True, prefs={'scene': VIDEO_ID})
    boot(page)
    page.wait_for_timeout(1200)
    ck('reduced motion shows the still, not a video',
       page.locator('.fr-scene img.fr-photo').count() == 1 and
       page.locator('.fr-scene video').count() == 0)
    ck('the still is the first frame from ASCII/thumbs/',
       VIDEO_STILL in page.get_attribute('.fr-scene img.fr-photo', 'src'))
    ck('NO video was fetched at all', not [u for u in media if '.mp4' in u], media)
    ck('it still covers the viewport', page.evaluate("""() => {
        const r = document.querySelector('.fr-scene img.fr-photo').getBoundingClientRect();
        return Math.round(r.width) === innerWidth && Math.round(r.height) === innerHeight;
    }"""))
    # and turning the app's own motion setting back fetches the video, once
    page.evaluate("() => window.FR.store.setPreference('motion', 'system')")
    page.wait_for_timeout(300)
    note('the app-level motion preference cannot ask for MORE motion than the device, so the still '
         'correctly stays with reduced_motion=reduce at the browser level')
    ck('still no video fetched (the device setting wins)', not [u for u in media if '.mp4' in u], media)
    err_ck(errors, missing)
    ctx.close()


# ================================================================ (d) sw.js
def group_sw():
    print('\n(d) Service worker rules (source assertions)')
    src = open(os.path.join(ROOT, 'sw.js'), encoding='utf-8').read()
    ck('no video is in PRECACHE', '.mp4' not in src.split('self.addEventListener')[0])
    ck('sceneVideos.js IS precached', 'js/features/sceneVideos.js' in src)
    ck('hidemode.js IS precached', 'js/features/hidemode.js' in src)
    ck('range requests return early', "req.headers.has('range')" in src)
    ck('the video extensions return early', 'mp4|webm' in src)
    ck('the video early-return comes before the static-file cache', src.index('mp4|webm') < src.index(
        r'\.(js|css|png|webp|svg|jpg|jpeg|mp3|webmanifest|json|woff2?)$'))
    import re as _re
    _v = _re.search(r"fr-v(\d+)\.(\d+)", src)
    ck('the cache version was bumped (>= 2.6)', bool(_v) and (int(_v.group(1)), int(_v.group(2))) >= (2, 6), _v and _v.group(0))


# ================================================================ (e) widths
def group_widths(browser):
    print('\n(e) No overflow at five widths, in both modes')
    for w, hgt in WIDTHS:
        ctx, page, stub, errors, media, missing = fresh(browser, size=(w, hgt),
                                               prefs={'scene': 'bg-ascii-rest-tokyo-rain'})
        boot(page)
        page.evaluate("() => window.FR.openHideMode()")
        page.wait_for_timeout(350)
        oh = overflow(page)
        vh = page.evaluate("() => Math.max(0, document.documentElement.scrollHeight - document.documentElement.clientHeight)")
        ck('%dx%d hide mode: no horizontal overflow' % (w, hgt), oh == 0, oh)
        ck('%dx%d hide mode: exit control on screen' % (w, hgt), page.evaluate("""() => {
            const r = document.querySelector('.fr-hide-exit').getBoundingClientRect();
            return r.top >= 0 && r.left >= 0 && r.bottom <= innerHeight + 1 && r.right <= innerWidth + 1;
        }"""))
        ck('%dx%d hide mode: nothing on top of the background' % (w, hgt),
           not visible(page, '.wrapper') and not visible(page, '.clock-face')
           and not visible(page, '.fr-rail'))
        page.evaluate("() => window.FR.closeHideMode()")
        page.wait_for_timeout(300)
        page.evaluate("() => window.FR.openClockMode()")
        page.wait_for_timeout(400)
        ck('%dx%d clock mode: no horizontal overflow' % (w, hgt), overflow(page) == 0, overflow(page))
        ck('%dx%d clock mode: black and clock only' % (w, hgt),
           page.evaluate("() => getComputedStyle(document.querySelector('.fr-cm')).backgroundColor")
           .replace(' ', '') == 'rgb(0,0,0)' and not visible(page, '.fr-scene')
           and not visible(page, '.wrapper'))
        ck('%dx%d clock mode: the digits fit on screen' % (w, hgt), page.evaluate("""() => {
            const r = document.querySelector('.fr-cm-time').getBoundingClientRect();
            return r.left >= -1 && r.right <= innerWidth + 1;
        }"""), w)
        err_ck(errors, missing, '%dx%d no console errors' % (w, hgt))
        note('%dx%d vertical overflow in hide mode: %d px' % (w, hgt, vh))
        ctx.close()


# ================================================================ (f) reaching it, and the permanent version
def group_reach(browser):
    print('\n(f) Getting into hide mode with the chat already closed, and the permanent background-only app')
    # a phone with the chat closed: the rail goes with the column it lives in, so the dock
    # has to carry the way in. This is the state the rail alone could not serve.
    ctx, page, stub, errors, media, missing = fresh(browser, size=(390, 844),
                                                    prefs={'scene': 'bg-ascii-rest-tokyo-rain', 'ui.chat': False})
    boot(page)
    # 2026-12-10: the rail is a fixed bottom bar on phones now, so it stays reachable with the chat closed
    ck('phone + chat closed: the rail (bottom bar) is still reachable', visible(page, '.fr-rail'))
    ck('phone + chat closed: the dock is', visible(page, '.fr-dock'))
    pills = page.eval_on_selector_all('.fr-dock .fr-dock-pill',
                                      "els => els.map(e => [e.innerText.trim(), e.getAttribute('aria-label')])")
    ck('the dock has a Hide pill', any(p[0] == 'Hide' for p in pills), pills)
    ck('the Hide pill has an aria-label',
       any(p[0] == 'Hide' and p[1] == 'Hide the app and keep the background' for p in pills), pills)
    # the wording changed 2026-11-25: the pill may now leave the clock on screen (row 25b)
    ck('the clock is on screen before', visible(page, '.clock-face'))
    page.click('.fr-dock .fr-dock-pill:last-child')
    page.wait_for_timeout(450)
    ck('the dock pill gets into hide mode', page.evaluate("() => document.body.classList.contains('fr-hide-on')"))
    ck('and the clock goes with everything else', not visible(page, '.clock-face'))
    ck('and the dock itself goes', not visible(page, '.fr-dock'))
    ck('the background is still there', visible(page, '.fr-scene'))
    page.keyboard.press('Escape')
    page.wait_for_timeout(350)
    ck('Esc brings the dock back', visible(page, '.fr-dock'))
    ck('nothing was posted', not stub.prompts, stub.prompts)
    ctx.close()

    # the permanent version: two switches in Settings > Layout, no new storage key
    ctx, page, stub, errors, media, missing = fresh(browser, prefs={'scene': 'bg-ascii-rest-tokyo-rain'})
    boot(page)
    page.evaluate("() => window.FR.openPanel('settings')")
    page.wait_for_timeout(500)
    body = page.inner_text('.fr-sheet-body')
    ck('Layout offers "Show the clock"', 'Show the clock' in body)
    ck('Clock calls its old "Its strength" select "Background clock"',
       'Background clock' in body and 'Its strength' not in body)
    labels = page.eval_on_selector_all('.fr-sheet-body .fr-toggle .fr-toggle-text > span:first-child',
                                       "els => els.map(e => e.innerText.trim())")
    ck('the three Layout switches sit together',
       'Show the chat' in labels and 'Show the clock' in labels and 'Show the Today column' in labels, labels)

    page.evaluate("""() => {
        const t = [...document.querySelectorAll('.fr-sheet-body .fr-toggle')]
            .find(el => el.innerText.trim().startsWith('Show the clock'));
        t.querySelector('input').click();
    }""")
    page.wait_for_timeout(450)
    ck('turning the clock off hides it', not visible(page, '.clock-face'))
    ck('it wrote the EXISTING clock.dial preference, no new key',
       page.evaluate("() => window.FR.store.getPreference('clock.dial')") == 'off')
    ck('the prefs blob gained no new key', page.evaluate("""() => {
        const v = JSON.parse(localStorage.getItem('fr_prefs')).values;
        return !('ui.clock' in v) && !('ui.hide' in v);
    }"""))
    ck('the Background clock select is in sync, not stale', page.evaluate("""() => {
        const s = [...document.querySelectorAll('.fr-sheet-body select')]
            .find(el => el.value === 'off' || [...el.options].some(o => o.text === 'Hidden'));
        return s && s.value === 'off';
    }"""))
    page.evaluate("() => window.FR.store.setPreference('ui.chat', false)")
    page.wait_for_timeout(450)
    ck('chat off + clock off = only the background, with no mode running',
       wait_not_visible(page, '.wrapper') and not visible(page, '.clock-face')
       and visible(page, '.fr-scene')
       and not page.evaluate("() => document.body.classList.contains('fr-hide-on')"))
    ck('the dock is still there to get back', visible(page, '.fr-dock'))

    page.reload(wait_until='domcontentloaded')
    page.wait_for_selector('body.fr-ready', timeout=20000)
    page.wait_for_timeout(700)
    ck('it survives a reload (this is the permanent one)',
       not visible(page, '.wrapper') and not visible(page, '.clock-face') and visible(page, '.fr-scene'))
    ck('and the dock survives it too', visible(page, '.fr-dock'))
    page.evaluate("() => { window.FR.store.setPreference('clock.dial', 'subtle'); window.FR.store.setPreference('ui.chat', true); }")
    page.wait_for_timeout(500)
    ck('both switches back on restores everything',
       visible(page, '.wrapper') and visible(page, '.clock-face') and visible(page, '.fr-rail'))
    ck('nothing was posted', not stub.prompts, stub.prompts)
    err_ck(errors, missing)
    ctx.close()


def main():
    srv = serve()
    print('serving %s on %d' % (ROOT, PORT))
    t0 = time.time()
    with sync_playwright() as p:
        browser = p.chromium.launch(args=['--no-sandbox', '--autoplay-policy=no-user-gesture-required'])
        try:
            group_hide(browser)
            group_hide_reduced(browser)
            group_clock(browser)
            group_video(browser)
            group_video_reduced(browser)
            group_sw()
            group_reach(browser)
            group_widths(browser)
        finally:
            browser.close()
    srv.shutdown()
    print('\n%d checks in %.0fs: %d passed, %d failed' % (len(PASS) + len(FAIL), time.time() - t0,
                                                          len(PASS), len(FAIL)))
    if NOTES:
        print('\nnotes:')
        for n in NOTES:
            print('  - ' + n)
    if FAIL:
        print('\nFAILURES:')
        for f in FAIL:
            print('  - ' + f)
        sys.exit(1)


if __name__ == '__main__':
    main()
