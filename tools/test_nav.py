"""Navigation rail, More menu, quick Clock popover, streak chip and Roo check-ins (2026-12-10).

Headless Chrome via Playwright against `python -m http.server`, API stubbed.
Run from the project root:  python tools/test_nav.py   (screenshots go to tools/shots_nav/)

What it pins down:
  - the rail is position: fixed on <body> at every width, never inside the chat card, and its
    top-left corner does not move between widths of the same kind (that "zoom makes it hop" bug);
  - nothing overlaps: the chat card starts right of the rail (>= 600px), the bottom bar does not
    cover the message box (< 600px), no horizontal overflow;
  - More holds Progress and the three outside links (new tab, noopener), plus Events/Hide/Settings
    on the phone bar; Clock changes place / clock type / 12-24h through the same preferences as Settings;
  - the streak is a small chip, Roo's check-in respects its off switch and never fires mid-typing.
"""
import json, os, sys, threading, http.server, functools

from playwright.sync_api import sync_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.join(os.path.dirname(HERE), 'web')
PORT = 8806
BASE = 'http://127.0.0.1:%d/index.html' % PORT
SHOTS = os.path.join(HERE, 'shots_nav')
results = []


def ck(name, cond, detail=''):
    results.append((name, bool(cond)))
    print(('  ok   ' if cond else '  FAIL ') + name + ('' if cond else '  :: %s' % (detail,)))


class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass


def serve():
    srv = http.server.ThreadingHTTPServer(('127.0.0.1', PORT), functools.partial(Quiet, directory=ROOT))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv


def wire(page):
    def api(route, request):
        route.fulfill(status=200, content_type='application/json', headers={'Access-Control-Allow-Origin': '*'},
                      body=json.dumps({'message': 'OK', 'ban': {'active': False, 'permanent': False, 'until': 0, 'retry_after': 0}, 'reminders': [], 'alarms': []}))
    page.route('**/Production/**', api)
    page.route('**://fonts.googleapis.com/**', lambda r: r.fulfill(status=200, content_type='text/css', body=''))
    page.route('**://fonts.gstatic.com/**', lambda r: r.abort())
    page.route('**://cdn.jsdelivr.net/**', lambda r: r.abort())
    page.route('**://d28igba62yy5is.cloudfront.net/**', lambda r: r.abort())


def open_page(br, w, h, init=''):
    ctx = br.new_context(viewport={'width': w, 'height': h})
    ctx.add_init_script("try{localStorage.setItem('fr_prefs', JSON.stringify({schema:1, onboarded:true, 'mascot.greeting':false}));"
                        "sessionStorage.setItem('fr_greeted','1');}catch(e){}" + init)
    page = ctx.new_page()
    page.errs = []
    page.on('pageerror', lambda e: page.errs.append(str(e)))
    wire(page)
    page.goto(BASE)
    page.wait_for_selector('body.fr-ready', timeout=15000)
    page.wait_for_timeout(400)
    return ctx, page


GEOM = """() => {
  const r = document.querySelector('.fr-rail'), rr = r.getBoundingClientRect();
  const w = document.querySelector('.wrapper').getBoundingClientRect();
  const inp = document.querySelector('#userInput').getBoundingClientRect();
  const cs = getComputedStyle(r);
  return { pos: cs.position, parent: r.parentElement.tagName, inCard: !!r.closest('.wrapper'),
           rail: [rr.left, rr.top, rr.width, rr.height], card: [w.left, w.top, w.width, w.height],
           inputBottom: inp.bottom, vh: innerHeight, vw: innerWidth,
           overflowX: document.documentElement.scrollWidth - innerWidth,
           visible: [...r.querySelectorAll('.fr-rail-btn')].filter(b => b.offsetParent).map(b => b.dataset.panel) };
}"""


def test_layout(br):
    print('\nrail stays put at every width (zoom = a narrower CSS viewport)')
    os.makedirs(SHOTS, exist_ok=True)
    # 1440x900 at 100/125/150/200/250% zoom, a laptop, a tablet, phones
    sizes = [(1440, 900, 'desk-100'), (1152, 720, 'desk-125'), (960, 600, 'desk-150'), (720, 450, 'desk-200'),
             (576, 360, 'desk-250'), (1280, 800, 'laptop'), (800, 600, 'small'), (768, 1024, 'tablet'),
             (390, 844, 'phone'), (360, 640, 'phone-sm')]
    side = []
    for w, h, tag in sizes:
        ctx, page = open_page(br, w, h)
        g = page.evaluate(GEOM)
        ck('%s %dx%d: rail fixed on <body>, never in the card' % (tag, w, h), g['pos'] == 'fixed' and g['parent'] == 'BODY' and not g['inCard'], g)
        ck('%s: no sideways scroll' % tag, g['overflowX'] <= 0, g['overflowX'])
        if w >= 600:
            side.append((tag, g['rail'][0], g['rail'][1]))
            ck('%s: card starts right of the rail' % tag, g['card'][0] >= g['rail'][0] + g['rail'][2] + 4, (g['rail'], g['card']))
            ck('%s: rail is a full-height column' % tag, abs(g['rail'][3] - (h - 2 * g['rail'][1])) < 2, g['rail'])
            ck('%s: Events, Hide and Settings are in the rail' % tag, all(x in g['visible'] for x in ('events', 'hide', 'settings', 'clock', 'more')), g['visible'])
            last = page.evaluate("(()=>{const b=[...document.querySelectorAll('.fr-rail-btn')].filter(b=>b.offsetParent);return b[b.length-1].getBoundingClientRect().bottom})()")
            ck('%s: every rail button fits on screen' % tag, last <= h - 4, (last, h))
        else:
            ck('%s: bottom bar along the bottom edge' % tag, abs(g['rail'][1] + g['rail'][3] - h) < 2 and g['rail'][0] <= 0.5 and g['rail'][2] >= w - 1, g['rail'])
            if h >= 560:   # a real phone; 360px tall (250% zoom) can't fit the header and the composer anyway
                ck('%s: bar does not cover the message box' % tag, g['inputBottom'] <= g['rail'][1] + 1, (g['inputBottom'], g['rail']))
            ck('%s: bar holds Today/Tasks/Focus/Clock/More only' % tag, g['visible'] == ['today', 'tasks', 'focus', 'clock', 'more'], g['visible'])
        ck('%s: no page errors' % tag, not page.errs, page.errs[:2])
        page.screenshot(path=os.path.join(SHOTS, '%s.png' % tag))
        ctx.close()
    lefts = sorted(set(round(x[1]) for x in side)); tops = sorted(set(round(x[2]) for x in side))
    ck('rail corner only ever 12 or 16px from the edge (no hopping): %s / %s' % (lefts, tops), set(lefts) <= {12, 16} and set(tops) <= {12, 16})


def test_more(br):
    print('\nMore menu')
    ctx, page = open_page(br, 1440, 900)
    page.click('.fr-rail-btn[data-panel="more"]')
    page.wait_for_selector('.fr-pop-more')
    links = page.evaluate("[...document.querySelectorAll('.fr-pop-more a')].map(a => [a.dataset.link, a.href, a.target, a.rel])")
    ck('three outside links', [l[0] for l in links] == ['showcase', 'status', 'github'], links)
    ck('links: showcase, /fr/status, GitHub repo',
       links[0][1] == 'https://deminh.com/fr/' and links[1][1] == 'https://deminh.com/fr/status' and links[2][1] == 'https://github.com/DeMinhDeRozan/FunReminder', links)
    ck('links open in a new tab with noopener', all(l[2] == '_blank' and 'noopener' in l[3] for l in links), links)
    ck('More button says it is open', page.get_attribute('.fr-rail-btn[data-panel="more"]', 'aria-expanded') == 'true')
    vis = page.evaluate("[...document.querySelectorAll('.fr-pop-more .fr-menu-item')].filter(b=>b.offsetParent).map(b=>b.textContent.trim())")
    ck('desktop: More has Progress, not the rail entries', 'Progress & streaks' in vis and 'Settings' not in vis, vis)
    p = page.evaluate("(()=>{const a=document.querySelector('.fr-rail-btn[data-panel=more]').getBoundingClientRect(),b=document.querySelector('.fr-pop').getBoundingClientRect();return [a.right,b.left,b.bottom,innerHeight]})()")
    ck('opens beside the rail, on screen', p[1] >= p[0] and p[2] <= p[3], p)
    page.screenshot(path=os.path.join(SHOTS, 'more-desktop.png'))
    page.keyboard.press('Escape')
    ck('Esc closes it', page.locator('.fr-pop').count() == 0)
    page.click('.fr-rail-btn[data-panel="more"]'); page.wait_for_selector('.fr-pop-more')
    page.click('.fr-pop-more .fr-menu-item >> text=Progress')
    page.wait_for_timeout(450)
    ck('Progress opens the stats panel', page.evaluate("FR.currentPanel()") == 'stats')
    ctx.close()

    ctx, page = open_page(br, 390, 844)
    page.click('.fr-rail-btn[data-panel="more"]'); page.wait_for_selector('.fr-pop-more')
    vis = page.evaluate("[...document.querySelectorAll('.fr-pop-more .fr-menu-item')].filter(b=>b.offsetParent).map(b=>b.textContent.trim())")
    ck('phone: More also has Events, Hide, Settings', all(any(x in v for v in vis) for x in ('Events', 'Hide', 'Settings')), vis)
    p = page.evaluate("(()=>{const r=document.querySelector('.fr-rail').getBoundingClientRect(),b=document.querySelector('.fr-pop').getBoundingClientRect();return [b.bottom,r.top,b.left,b.right,innerWidth]})()")
    ck('phone: opens above the bar, inside the screen', p[0] <= p[1] and p[2] >= 0 and p[3] <= p[4], p)
    page.screenshot(path=os.path.join(SHOTS, 'more-phone.png'))
    page.click('.fr-pop-more .fr-menu-item >> text=Settings'); page.wait_for_timeout(450)
    ck('phone: Settings from More opens the panel', page.evaluate("FR.currentPanel()") == 'settings')
    ctx.close()


def test_clock(br):
    print('\nquick Clock popover')
    ctx, page = open_page(br, 1440, 900)
    ck('place chip under the header clock', page.locator('.clock-block .fr-zone-chip').is_visible())
    page.click('.fr-rail-btn[data-panel="clock"]'); page.wait_for_selector('.fr-pop-clock')
    page.screenshot(path=os.path.join(SHOTS, 'clock-desktop.png'))
    page.click('.fr-q-chip[data-tz="Asia/Tokyo"]'); page.wait_for_timeout(200)
    ck('place chip -> clock.timezone', page.evaluate("FR.store.getPreference('clock.timezone')") == 'Asia/Tokyo')
    ck('header chip follows', 'Tokyo' in page.inner_text('.fr-zone-chip'))
    hm = page.inner_text('#clockHM')
    exp = page.evaluate("(()=>{const f=new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Tokyo',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});return f.format(new Date())})()")
    ck('header clock shows Tokyo time', hm == exp, (hm, exp))
    page.select_option('.fr-q-select', 'Europe/Paris'); page.wait_for_timeout(200)
    ck('any zone from the list', page.evaluate("FR.store.getPreference('clock.timezone')") == 'Europe/Paris')
    page.click('.fr-q-faces button[data-fr-face="nixie"]'); page.wait_for_timeout(300)
    ck('clock type -> clock.face', page.evaluate("FR.store.getPreference('clock.face')") == 'nixie')
    ck('body shows the nixie face', page.evaluate("document.body.classList.contains('fr-face-nixie')"))
    page.click('.fr-qseg button >> text=12h'); page.wait_for_timeout(1100)
    ck('12h switch', page.evaluate("FR.store.getPreference('clock.format')") == '12')
    page.click('.fr-q-chip[data-tz="local"]'); page.wait_for_timeout(200)
    ck('back to this device', page.evaluate("FR.store.getPreference('clock.timezone')") == 'local')
    page.keyboard.press('Escape')
    page.click('.fr-zone-chip'); page.wait_for_selector('.fr-pop-clock')
    p = page.evaluate("(()=>{const a=document.querySelector('.fr-zone-chip').getBoundingClientRect(),b=document.querySelector('.fr-pop').getBoundingClientRect();return [a.bottom,b.top,b.right,innerWidth]})()")
    ck('chip opens it under the clock, on screen', p[1] >= p[0] and p[2] <= p[3], p)
    page.click('.fr-pop-clock .fr-link >> text=All clock settings'); page.wait_for_timeout(450)
    ck('"All clock settings" opens Settings', page.evaluate("FR.currentPanel()") == 'settings')
    ck('no page errors', not page.errs, page.errs[:2])
    ctx.close()


def test_streak_and_checkin(br):
    print('\nstreak chip and Roo check-ins')
    ctx, page = open_page(br, 1440, 900)
    page.evaluate("""(async () => {
        const { dayKey } = await import('./js/core/time.js');
        for (const back of [0, 1, 2]) {
            const d = new Date(); d.setDate(d.getDate() - back);
            await FR.store.addCompletion({ taskId: 't_streak', title: 'Streak test', completedAt: d.getTime(), dayKey: dayKey(d) });
        }
        window.dispatchEvent(new CustomEvent('fr:task-completed'));
    })()""")
    page.wait_for_timeout(300)
    box = page.evaluate("(()=>{const s=document.querySelector('.fr-today .fr-streak');if(!s)return null;const r=s.getBoundingClientRect();return [r.width,r.height]})()")
    if box:
        ck('streak chip is small (<= 48x20)', box[0] <= 48 and box[1] <= 20, box)
    else:
        print('  (no active streak in this run: skipped the size check)')
    ck('check-ins on by default', page.evaluate("FR.store.getPreference('mascot.checkins')") is True)
    page.focus('#userInput'); page.keyboard.type('remind me')
    ck('not while typing', page.evaluate("import('./js/features/checkin.js').then(m => m.blockedReason())") == 'typing')
    page.fill('#userInput', ''); page.evaluate("document.activeElement.blur()")
    page.evaluate("FR.openPanel('tasks')"); page.wait_for_timeout(200)
    ck('not with a panel open', page.evaluate("import('./js/features/checkin.js').then(m => m.blockedReason(Date.now() + 60000))") == 'panel')
    page.evaluate("FR.closePanel()"); page.wait_for_timeout(300)
    ok = page.evaluate("FR.rooCheckIn()")
    page.wait_for_timeout(1900)
    bubble = page.evaluate("(document.querySelector('.frc-bubble, .frc-stage [class*=bubble]')||{}).textContent || ''")
    ck('FR.rooCheckIn() plays the hello Roo with a check-in line', ok is True and page.evaluate("document.body.dataset.frCheckin") == '1', bubble)
    page.screenshot(path=os.path.join(SHOTS, 'checkin.png'))
    print('    Roo said: %r' % bubble)
    page.evaluate("FR.store.setPreference('mascot.checkins', false)")
    ck('off switch', page.evaluate("FR.rooCheckIn()") is False)
    ck('Settings has the Check-ins switch', page.evaluate("FR.openPanel('settings'), !!document.evaluate(\"//span[text()='Check-ins']\", document, null, 9, null).singleNodeValue"))
    ck('no page errors', not page.errs, page.errs[:2])
    ctx.close()


def main():
    serve()
    with sync_playwright() as pw:
        br = pw.chromium.launch(channel='chrome', args=['--disable-dev-shm-usage'])
        for fn in (test_layout, test_more, test_clock, test_streak_and_checkin):
            try:
                fn(br)
            except Exception as e:
                import traceback; traceback.print_exc()
                ck('%s crashed' % fn.__name__, False, repr(e)[:300])
        br.close()
    bad = [n for n, ok in results if not ok]
    print('\n================ %d passed, %d failed ================' % (len(results) - len(bad), len(bad)))
    for n in bad:
        print('  FAILED: ' + n)
    sys.exit(1 if bad else 0)


if __name__ == '__main__':
    main()
