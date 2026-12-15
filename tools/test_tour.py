"""First-look coach marks, one control at a time (features/tour.js, 2026-12-10).

Headless Chrome via Playwright against `python -m http.server`, API stubbed.
Run from the project root:  python tools/test_tour.py   (screenshots go to tools/shots_tour/)

The marks never show by themselves under an automated browser (so the other suites aren't covered),
so these tests open the page with ?tour=1 to get the first-visit behaviour.
"""
import json, os, re, sys, threading, http.server, functools

from playwright.sync_api import sync_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.join(os.path.dirname(HERE), 'web')
PORT = 8807
BASE = 'http://127.0.0.1:%d/index.html' % PORT
SHOTS = os.path.join(HERE, 'shots_tour')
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


def wire(page):
    def api(route, request):
        route.fulfill(status=200, content_type='application/json', headers={'Access-Control-Allow-Origin': '*'},
                      body=json.dumps({'message': 'OK', 'ban': {'active': False, 'permanent': False, 'until': 0, 'retry_after': 0}, 'reminders': [], 'alarms': []}))
    page.route('**/Production/**', api)
    page.route('**://fonts.googleapis.com/**', lambda r: r.fulfill(status=200, content_type='text/css', body=''))
    page.route('**://fonts.gstatic.com/**', lambda r: r.abort())
    page.route('**://cdn.jsdelivr.net/**', lambda r: r.abort())
    page.route('**://d28igba62yy5is.cloudfront.net/**', lambda r: r.abort())


def open_page(br, w, h, query='?tour=1', reduced=False):
    ctx = br.new_context(viewport={'width': w, 'height': h}, reduced_motion='reduce' if reduced else 'no-preference')
    ctx.add_init_script("try{sessionStorage.setItem('fr_greeted','1')}catch(e){}")
    page = ctx.new_page()
    page.errs = []
    page.on('pageerror', lambda e: page.errs.append(str(e)))
    wire(page)
    page.goto(BASE + query)
    page.wait_for_selector('body.fr-ready', timeout=15000)
    return ctx, page


GEOM = """() => {
  const R = e => { const r = e.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom]; };
  const note = document.querySelector('.fr-coach-note'), path = document.querySelector('.fr-coach-arrow');
  if (!note) return null;
  const n = path.getTotalLength(), a = path.getPointAtLength(0), b = path.getPointAtLength(n);
  return { id: note.dataset.mark, text: note.querySelector('.fr-coach-label').textContent, count: note.querySelector('.fr-coach-count').textContent,
           note: R(note), ring: R(document.querySelector('.fr-coach-ring')), pools: document.querySelectorAll('.fr-coach-pool').length,
           rings: document.querySelectorAll('.fr-coach-ring').length, start: [a.x, a.y], end: [b.x, b.y], len: n,
           next: note.querySelector('.fr-coach-next').textContent, skip: !!note.querySelector('.fr-coach-skip'),
           focus: document.activeElement && document.activeElement.className, vw: innerWidth, vh: innerHeight };
}"""
ON = "document.body.classList.contains('fr-tour-on')"


def overlap(a, b):
    return not (a[2] <= b[0] or b[2] <= a[0] or a[3] <= b[1] or b[3] <= a[1])


def dist_to_box(p, b):
    dx = max(b[0] - p[0], 0, p[0] - b[2]); dy = max(b[1] - p[1], 0, p[1] - b[3])
    return (dx * dx + dy * dy) ** .5


def walk(page, tag, shoot=True):
    """Next through every step, checking each one."""
    seen = []
    for _ in range(12):
        page.wait_for_timeout(700)
        if not page.evaluate(ON):
            break
        g = page.evaluate(GEOM)
        seen.append(g['id'])
        t = '%s/%s' % (tag, g['id'])
        ck(t + ': one control lit at a time', g['rings'] == 1 and g['pools'] == 1, (g['rings'], g['pools']))
        ck(t + ': short line (<= 6 words)', len(g['text'].split()) <= 6, g['text'])
        n = g['note']
        ck(t + ': note on screen', n[0] >= 0 and n[1] >= 0 and n[2] <= g['vw'] and n[3] <= g['vh'], n)
        ck(t + ': note does not cover the control', not overlap(n, g['ring']), (n, g['ring']))
        ck(t + ': arrow starts at the note', dist_to_box(g['start'], n) <= 16, (g['start'], n))
        ck(t + ': arrow lands on the control (<= 10px)', dist_to_box(g['end'], g['ring']) <= 10, (g['end'], g['ring']))
        ck(t + ': arrow is a real curve', g['len'] >= 24, g['len'])
        ck(t + ': Next has focus', 'fr-coach-next' in (g['focus'] or ''), g['focus'])
        if shoot:
            page.screenshot(path=os.path.join(SHOTS, '%s-%d-%s.png' % (tag, len(seen), g['id'])))
        last = g['count'].split('/')[0] == g['count'].split('/')[1]
        ck(t + ': ' + ('last: "Got it", no Skip' if last else 'Next + Skip'), (g['next'] == 'Got it' and not g['skip']) if last else (g['next'] == 'Next' and g['skip']), g)
        page.click('.fr-coach-next')
    return seen


def test_first_look(br):
    print('\nfirst visit, 1440x900: one control at a time')
    ctx, page = open_page(br, 1440, 900)
    page.wait_for_selector('.fr-coach', timeout=5000)
    ck('shows by itself on a first visit', page.evaluate(ON))
    ck('page dimmed', page.evaluate("getComputedStyle(document.querySelector('.fr-coach-dim')).fill").startswith('rgba(3, 10, 11'))
    seen = walk(page, 'desk')
    print('    steps: ' + ' > '.join(seen))
    ck('desktop steps in order', seen == ['input', 'hoop', 'clock', 'more', 'login', 'help'], seen)
    page.wait_for_timeout(300)
    ck('"Got it" closes it', page.locator('.fr-coach').count() == 0 and not page.evaluate(ON))
    ck('remembered', page.evaluate("FR.store.getPreference('tour.seen')") is True)
    page.goto(BASE); page.wait_for_selector('body.fr-ready'); page.wait_for_timeout(1500)
    ck('reload: not again', page.locator('.fr-coach').count() == 0)
    page.click('.fr-rail-btn[data-panel="help"]'); page.wait_for_selector('.fr-coach-note')
    ck('Guide (i) brings it back from step 1', page.evaluate("document.querySelector('.fr-coach-note').dataset.mark") == 'input')
    page.keyboard.press('ArrowRight'); page.wait_for_timeout(300)
    ck('Right arrow = next', page.evaluate("document.querySelector('.fr-coach-note').dataset.mark") == 'hoop')
    page.keyboard.press('ArrowLeft'); page.wait_for_timeout(300)
    ck('Left arrow = back', page.evaluate("document.querySelector('.fr-coach-note').dataset.mark") == 'input')
    page.mouse.click(720, 380); page.wait_for_timeout(300)
    ck('a tap on the dark = next', page.evaluate("document.querySelector('.fr-coach-note').dataset.mark") == 'hoop')
    page.keyboard.press('Tab'); page.keyboard.press('Tab'); page.keyboard.press('Tab')
    ck('Tab stays on the note', page.evaluate("!!document.activeElement.closest('.fr-coach-note')"))
    page.click('.fr-coach-skip'); page.wait_for_timeout(300)
    ck('Skip ends it', not page.evaluate(ON) and page.evaluate("document.body.dataset.frTour") == 'skip')
    page.keyboard.press('?'); page.wait_for_timeout(300)
    ck('"?" brings it back', page.evaluate(ON))
    page.keyboard.press('Escape'); page.wait_for_timeout(300)
    ck('Esc ends it', not page.evaluate(ON))
    page.focus('#userInput'); page.keyboard.type('really?')
    ck('"?" while typing just types', not page.evaluate(ON) and page.input_value('#userInput') == 'really?')
    page.fill('#userInput', '')
    hoop_before = page.evaluate("document.body.classList.contains('hoop-on')")
    page.evaluate("FR.startTour()"); page.wait_for_timeout(300)
    page.keyboard.press('ArrowRight'); page.wait_for_timeout(400)
    r = page.evaluate("(()=>{const b=document.getElementById('hoopBtn').getBoundingClientRect();return [b.left+b.width/2,b.top+b.height/2]})()")
    page.mouse.click(r[0], r[1]); page.wait_for_timeout(500)
    ck('clicking the lit Basketball ends the tour and toggles basketball mode',
       not page.evaluate(ON) and page.evaluate("document.body.classList.contains('hoop-on')") != hoop_before)
    ck('no page errors', not page.errs, page.errs[:3])
    ctx.close()


def test_sizes(br):
    print('\nother sizes')
    for w, h in [(1280, 800), (1024, 700), (800, 600), (390, 844), (360, 640)]:
        ctx, page = open_page(br, w, h)
        page.wait_for_selector('.fr-coach-note')
        seen = walk(page, '%dx%d' % (w, h), shoot=(w in (800, 390)))
        print('    %dx%d: %s' % (w, h, ' > '.join(seen)))
        ck('%dx%d: at least 4 steps' % (w, h), len(seen) >= 4, seen)
        if w < 600:
            ck('%dx%d: no Guide step on the phone bar' % (w, h), 'help' not in seen, seen)
            page.wait_for_timeout(300)
            page.click('.fr-rail-btn[data-panel="more"]'); page.wait_for_selector('.fr-pop-more')
            page.click('.fr-pop-more .fr-menu-item >> text=Guide'); page.wait_for_timeout(400)
            ck('%dx%d: More > Guide brings it back' % (w, h), page.evaluate(ON))
        ck('%dx%d: no page errors' % (w, h), not page.errs, page.errs[:3])
        ctx.close()
    ctx, page = open_page(br, 1440, 900)
    page.wait_for_selector('.fr-coach-note')
    page.keyboard.press('ArrowRight'); page.keyboard.press('ArrowRight')
    page.set_viewport_size({'width': 900, 'height': 640}); page.wait_for_timeout(800)
    g = page.evaluate(GEOM)
    ck('after a resize the note and arrow follow the control', dist_to_box(g['end'], g['ring']) <= 10 and not overlap(g['note'], g['ring']), g)
    ctx.close()


def test_reduced_and_auto(br):
    print('\nreduced motion; never by itself under automation')
    ctx, page = open_page(br, 1280, 800, reduced=True)
    page.wait_for_selector('.fr-coach'); page.wait_for_timeout(200)
    ck('reduced motion: note and arrow show at once',
       page.evaluate("[...document.querySelectorAll('.fr-coach-note,.fr-coach-arrow')].every(e => getComputedStyle(e).opacity === '1')"))
    ctx.close()
    ctx, page = open_page(br, 1280, 800, query='')
    page.wait_for_timeout(1800)
    ck('no ?tour=1 under automation: nothing pops up', page.locator('.fr-coach').count() == 0)
    ctx.close()


def main():
    os.makedirs(SHOTS, exist_ok=True)
    serve()
    with sync_playwright() as pw:
        br = pw.chromium.launch(channel='chrome', args=['--disable-dev-shm-usage'])
        for fn in (test_first_look, test_sizes, test_reduced_and_auto):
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
