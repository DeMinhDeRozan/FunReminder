"""Playwright suite for Roo's hello on every visit (js/features/greeting.js + cameos/hello.js).

python3 tools/test_greeting.py   (serves web/ itself; POST /reminder and GET /check are stubbed,
                                   every other off-site request gets an empty 200, so no real API is called)
"""
import base64, json, os, sys, threading, http.server, functools, socketserver, time
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo
from playwright.sync_api import sync_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
WEB = next(p for p in (os.path.join(HERE, '..', 'web'), os.path.join(HERE, 'web')) if os.path.isdir(p))
PORT = 8794
BASE = f'http://127.0.0.1:{PORT}'
CHROME = os.environ.get('CHROME', '/usr/bin/google-chrome')
TZ = ZoneInfo('Australia/Melbourne')
SUB = '11111111-2222-3333-4444-555555555555'

results = []


def check(name, ok, detail=''):
    results.append((name, bool(ok)))
    print(('PASS ' if ok else 'FAIL ') + name + (('  -> ' + str(detail)) if not ok and detail != '' else ''))


def b64(d):
    return base64.urlsafe_b64encode(json.dumps(d).encode()).decode().rstrip('=')


def auth(email='jason.le+fr@example.com', **claims):
    payload = {'sub': SUB, 'email': email, 'given_name': 'Jason', 'exp': 4102444800, **claims}
    tok = b64({'alg': 'none'}) + '.' + b64(payload) + '.sig'
    return {'access': 'test-access', 'id': tok, 'refresh': 'r', 'exp': 4102444800000}


def melb(y, mo, d, h, mi=0):
    return datetime(y, mo, d, h, mi, tzinfo=TZ)


class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass


def serve():
    socketserver.TCPServer.allow_reuse_address = True
    httpd = socketserver.ThreadingTCPServer(('127.0.0.1', PORT), functools.partial(Quiet, directory=WEB))
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd


def visit(browser, *, at, user=None, prefs=None, banned=False, size=(1280, 800), reduced=False, wait=2900):
    ctx = browser.new_context(viewport={'width': size[0], 'height': size[1]}, timezone_id='Australia/Melbourne',
                              service_workers='block', reduced_motion='reduce' if reduced else 'no-preference')
    page = ctx.new_page()
    log = {'errors': [], 'missing': [], 'posts': []}
    page.on('console', lambda m: log['errors'].append(m.text) if m.type == 'error' else None)
    page.on('pageerror', lambda e: log['errors'].append('pageerror ' + str(e)))
    page.on('response', lambda r: log['missing'].append(r.url) if r.url.startswith(BASE) and r.status == 404 else None)

    def route(r):
        u, req = r.request.url, r.request
        if u.startswith(BASE):
            return r.continue_()
        if '/reminder' in u and req.method == 'POST':
            body = req.post_data or ''
            if 'ban_status' in body:
                ban = {'active': True, 'permanent': False, 'until': int(time.time()) + 600, 'retry_after': 600} if banned else {'active': False}
                return r.fulfill(status=200, content_type='application/json', body=json.dumps({'ban': ban}))
            if 'task_input' in body:              # a reminder being created (alarm_history etc. are the app's own sync)
                log['posts'].append(body)
            return r.fulfill(status=200, content_type='application/json', body='{"reply":"ok"}')
        if '/check' in u:
            return r.fulfill(status=200, content_type='application/json', body='{"reminders":[]}')
        return r.fulfill(status=200, body='')
    page.route('**/*', route)

    seed = {}
    if user:
        seed['mate_auth'] = json.dumps(user)
    if banned and user:
        seed['mate_ban_v3:' + SUB] = json.dumps({'permanent': False, 'until': 0, 'variant': 0, 'vline': 0})
    values = {'onboarded': True}
    values.update(prefs or {})
    seed['fr_prefs'] = json.dumps({'schema': 1, 'values': values})
    page.add_init_script('(s => { for (const k in s) localStorage.setItem(k, s[k]); })(' + json.dumps(seed) + ')'
                         + (';localStorage.setItem("mate_ban_v3:' + SUB + '", JSON.stringify({permanent:false, until: Date.now()+600000, variant:0, vline:0}))' if banned and user else ''))
    page.clock.set_fixed_time(at)
    page.goto(BASE + '/index.html')
    page.wait_for_timeout(wait)
    return ctx, page, log


def bubble(page):
    b = page.locator('.frc-stage .frc-bubble')
    return b.first.text_content() if b.count() else ''


def moment(page):
    return page.evaluate('document.body.dataset.frGreeting || null')


def main():
    httpd = serve()
    with sync_playwright() as p:
        br = p.chromium.launch(executable_path=CHROME, args=['--no-sandbox', '--autoplay-policy=no-user-gesture-required'])

        # (a) signed in, Tuesday 2pm: hello by the name in the email
        tue = melb(2026, 12, 8, 14, 5)
        ctx, page, log = visit(br, at=tue, user=auth(), prefs={'lastSeenAt': int((tue - timedelta(hours=5)).timestamp() * 1000)})
        check('a: greeting played', moment(page) == 'user', moment(page))
        check('a: one cameo stage', page.locator('.frc-stage').count() == 1)
        txt = bubble(page)
        check('a: says the email name', 'jason.le' in txt, txt)
        check('a: no "+tag", no domain', '+fr' not in txt and '@' not in txt and 'example' not in txt, txt)
        check('a: stage is click-through', page.evaluate('getComputedStyle(document.querySelector(".frc-stage")).pointerEvents') == 'none')
        check('a: chat input still usable', page.locator('#userInput').is_enabled())
        page.wait_for_timeout(5200)
        check('a: cameo cleans up', page.locator('.frc-stage').count() == 0)
        check('a: no reminder posted', not log['posts'], log['posts'])
        check('a: no console errors', not log['errors'], log['errors'])
        check('a: no 404s', not log['missing'], log['missing'])
        # (b) a reload in the same tab is the same visit: no second hello
        page.reload()
        page.wait_for_timeout(2900)
        check('b: reload in the same tab does not greet again', moment(page) is None and page.locator('.frc-stage').count() == 0)
        ctx.close()

        # (c) guest
        ctx, page, log = visit(br, at=tue)
        check('c: guest moment', moment(page) == 'guest', moment(page))
        txt = bubble(page)
        check('c: guest line has no placeholder left', txt and '{' not in txt, txt)
        ctx.close()

        # (d) late night, (e) away, (f) quick return, (g) first visit
        ctx, page, log = visit(br, at=melb(2026, 12, 9, 1, 30), user=auth())
        txt = bubble(page)
        check('d: late moment', moment(page) == 'late', moment(page))
        check('d: no leftover placeholders', '{' not in txt, txt)
        ctx.close()
        ctx, page, log = visit(br, at=tue, user=auth(), prefs={'lastSeenAt': int((tue - timedelta(days=5, hours=2)).timestamp() * 1000)})
        check('e: away moment with the day count', moment(page) == 'away' and '5 days' in bubble(page), (moment(page), bubble(page)))
        ctx.close()
        ctx, page, log = visit(br, at=tue, user=auth(), prefs={'lastSeenAt': int((tue - timedelta(minutes=10)).timestamp() * 1000)})
        check('f: quick return', moment(page) == 'quick', moment(page))
        ctx.close()
        ctx, page, log = visit(br, at=tue, user=auth(), prefs={'onboarded': False})
        check('g: first visit', moment(page) == 'first', moment(page))
        page.wait_for_timeout(3000)
        check('g: the old first-visit cheer does not stack on top', page.locator('.frc-stage').count() <= 1)
        ctx.close()

        # (h) greeting switched off: no hello; first visit falls back to the cheer
        ctx, page, log = visit(br, at=tue, user=auth(), prefs={'mascot.greeting': False})
        check('h: off -> no greeting', moment(page) is None and page.locator('.frc-stage').count() == 0)
        ctx.close()
        ctx, page, log = visit(br, at=tue, user=auth(), prefs={'mascot.greeting': False, 'onboarded': False}, wait=3400)
        check('h: off + first visit -> cheer hello instead', moment(page) is None and "G'day" in bubble(page), bubble(page))
        ctx.close()

        # (i) banned
        ctx, page, log = visit(br, at=tue, user=auth(), banned=True, wait=3200)
        check('i: banned account gets the sin-bin hello', moment(page) == 'banned', (moment(page), page.evaluate('document.body.className')))
        check('i: still no reminder posted', not log['posts'], log['posts'])
        ctx.close()

        # (j) the name is text, never markup; long names are trimmed
        ctx, page, log = visit(br, at=tue, user=auth(email='<img src=x onerror=window.__pwned=1>@x.com'))
        check('j: no markup in the bubble', page.locator('.frc-bubble img').count() == 0 and page.evaluate('window.__pwned') is None)
        ctx.close()
        ctx, page, log = visit(br, at=tue, user=auth(email='a.very.long.email.local.part.for.testing@x.com'))
        txt = bubble(page)
        check('j: long name trimmed to 24 chars with an ellipsis', 'a.very.long.email.local…' in txt, txt)
        ctx.close()

        # (k) the rude bit respects the Rude gesture switch (finger vs fist at 3.3 s)
        ctx, page, log = visit(br, at=tue, user=auth(), wait=600)
        state = page.evaluate('''async () => {
            await new Promise(r => setTimeout(r, 2600));
            while (FRCameos.isBusy()) await new Promise(r => setTimeout(r, 200));
            const out = {};
            for (const clean of [false, true]) {
                const ctx = await FRCameos.freeze('hello', 3350, { clean, line: 'x' });
                const g = ctx.roo_last.j;
                out[clean ? 'clean' : 'rude'] = { finger: getComputedStyle(g.fingerF).opacity, fist: getComputedStyle(g.fistF).opacity };
                ctx._destroy();
            }
            return out; }''')
        check('k: rude mode shows the finger', state['rude'] == {'finger': '1', 'fist': '0'}, state)
        check('k: clean mode keeps the fist', state['clean'] == {'finger': '0', 'fist': '1'}, state)
        ctx.close()

        # (l) reduced motion: a still card, still greeting by name
        ctx, page, log = visit(br, at=tue, user=auth(), reduced=True)
        check('l: reduced motion -> still card', page.locator('.frc-stage.still').count() == 1 and 'jason.le' in bubble(page), bubble(page))
        ctx.close()

        # (m) phone width: the bubble stays on screen
        ctx, page, log = visit(br, at=tue, user=auth(email='someone.with.a.longish.name@x.com'), size=(360, 740), wait=4600)
        box = page.locator('.frc-bubble').first.bounding_box()
        check('m: bubble inside the viewport at 360', box and box['x'] >= 0 and box['x'] + box['width'] <= 360 and box['y'] >= 0, box)
        check('m: no horizontal overflow', page.evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth') <= 0)
        ctx.close()

        # (n) the moment table itself, straight from the module
        ctx, page, log = visit(br, at=tue, user=auth(), wait=300)
        got = page.evaluate('''async () => {
            const g = await import('./js/features/greeting.js');
            const at = s => new Date(s);
            const m = (s, o = {}) => g.greetingMoment(Object.assign({ name: 'x', now: at(s), prevSeen: 0 }, o));
            return {
              mon9: m('2026-12-07T09:00:00'), mon12: m('2026-12-07T12:00:00'), fri16: m('2026-12-11T16:00:00'),
              fri14: m('2026-12-11T14:00:00'), wed7: m('2026-12-09T07:00:00'), wed23: m('2026-12-09T23:00:00'),
              wed4: m('2026-12-09T04:59:00'), wed5: m('2026-12-09T05:00:00'),
              guestBanned: m('2026-12-09T14:00:00', { name: null, banned: true }), guest: m('2026-12-09T14:00:00', { name: null }),
              lateBeatsAway: m('2026-12-09T23:30:00', { prevSeen: Date.parse('2026-12-01T10:00:00') }),
              names: [g.greetName({ email: 'a+b@c.d' }), g.greetName({ given_name: 'Minh' }), g.greetName({ name: 'Le De Minh' }), g.greetName({}), g.greetName(null)]
            }; }''')
        exp = {'mon9': 'monday', 'mon12': 'user', 'fri16': 'friday', 'fri14': 'user', 'wed7': 'morning', 'wed23': 'late',
               'wed4': 'late', 'wed5': 'morning', 'guestBanned': 'banned', 'guest': 'guest', 'lateBeatsAway': 'late',
               'names': ['a', 'Minh', 'Le', None, None]}
        for k, v in exp.items():
            check('n: ' + k, got[k] == v, got[k])
        ctx.close()

        br.close()
    httpd.shutdown()
    failed = [n for n, ok in results if not ok]
    print(f'\n{len(results) - len(failed)}/{len(results)} passed')
    sys.exit(1 if failed else 0)


if __name__ == '__main__':
    main()
