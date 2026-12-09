"""Playwright suite for web/status.html (the /fr/status page).

python3 tools/test_status.py      (serves web/ itself; status/status.json is fulfilled per test,
                                    every off-site request gets an empty 200 so nothing real is called)
"""
import json, os, sys, threading, http.server, functools, socketserver
from datetime import datetime, timedelta, timezone
from playwright.sync_api import sync_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
WEB = next(p for p in (os.path.join(HERE, '..', 'web'), os.path.join(HERE, 'web')) if os.path.isdir(p))
PORT = 8791
BASE = f'http://127.0.0.1:{PORT}'
CHROME = os.environ.get('CHROME', '/usr/bin/google-chrome')

results = []


def check(name, ok, detail=''):
    results.append((name, bool(ok)))
    print(('PASS ' if ok else 'FAIL ') + name + (('  -> ' + str(detail)) if not ok and detail != '' else ''))


def iso(dt):
    return dt.strftime('%Y-%m-%dT%H:%M:%SZ')


def doc(**over):
    now = datetime.now(timezone.utc)
    days = []
    for i in range(29, -1, -1):
        d = (now - timedelta(days=i)).date().isoformat()
        req = 0 if i == 5 else 50 + i
        e5 = 1 if i == 10 else (3 if i == 2 else 0)
        days.append({'date': d, 'requests': req, 'errors_5xx': e5, 'errors_4xx': 1, 'availability': None if not req else round((req - e5) / req, 5)})
    month = now.strftime('%Y-%m')
    cd = [{'date': (now.replace(day=1) + timedelta(days=i)).date().isoformat(), 'amount': 0.1 * (i + 1)} for i in range(now.day)]
    base = {
        'schema': 1, 'generated_at': iso(now - timedelta(minutes=20)), 'timezone': 'Australia/Melbourne', 'region': 'ap-southeast-2',
        'overall': {'state': 'operational', 'reasons': []}, 'sections_failed': [],
        'api': {'name': 'Reminder API',
                'window_24h': {'requests': 120, 'errors_5xx': 0, 'errors_4xx': 4, 'availability': 1.0, 'latency_p50_ms': 410, 'latency_p95_ms': 2950},
                'window_7d': {'requests': 800, 'errors_5xx': 2, 'errors_4xx': 30, 'availability': 0.9975, 'latency_p50_ms': 400, 'latency_p95_ms': 3100},
                'daily': days},
        'functions': [{'name': 'deminh17', 'role': 'Reads your reminder', 'invocations_7d': 700, 'errors_7d': 0, 'throttles_7d': 0, 'duration_p95_ms_7d': 2810, 'errors_24h': 0},
                      {'name': 'PendingSweeper', 'role': 'Sweeps', 'invocations_7d': 10080, 'errors_7d': 2, 'throttles_7d': 0, 'duration_p95_ms_7d': None, 'errors_24h': 0}],
        'alarms': {'window_days': 7, 'rung': 40, 'lateness_p50_s': 22, 'lateness_p95_s': 51, 'within_60s': 0.975, 'expired': 1, 'caught_by_sweeper': 6, 'emails_sent': 2},
        'cost': {'updated_at': iso(now - timedelta(hours=5)), 'scope': 'account', 'basis': 'usage', 'currency': 'USD', 'month': month,
                 'month_to_date': round(sum(x['amount'] for x in cd), 2), 'last_month': {'month': '2026-11', 'total': 6.42}, 'daily': cd,
                 'services': [{'name': 'Amazon Bedrock', 'amount': 1.2}, {'name': 'Amazon CloudFront', 'amount': 0.4}]},
    }
    base.update(over)
    return base


class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass


def serve():
    socketserver.TCPServer.allow_reuse_address = True
    httpd = socketserver.ThreadingTCPServer(('127.0.0.1', PORT), functools.partial(Quiet, directory=WEB))
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd


def open_page(browser, payload, query='', size=(1280, 900), status=200, motion='reduce'):
    # most checks read final values, so they run with reduced motion (no count-up); (l) checks the motion itself
    ctx = browser.new_context(viewport={'width': size[0], 'height': size[1]}, service_workers='block', reduced_motion=motion)
    page = ctx.new_page()
    errors, missing = [], []
    page.on('console', lambda m: errors.append(m.text) if m.type == 'error' else None)
    page.on('pageerror', lambda e: errors.append('pageerror ' + str(e)))
    page.on('response', lambda r: missing.append(r.url) if r.url.startswith(BASE) and r.status == 404 and 'status.json' not in r.url else None)

    def route(r):
        u = r.request.url
        if u.startswith(BASE + '/status/status.json'):
            if status != 200:
                return r.fulfill(status=status, body='nope')
            return r.fulfill(status=200, content_type='application/json', body=json.dumps(payload))
        if u.startswith(BASE):
            return r.continue_()
        return r.fulfill(status=200, body='')
    page.route('**/*', route)
    page.goto(BASE + '/status.html' + query)
    page.wait_for_timeout(500)
    return ctx, page, errors, missing


def overflow(page):
    return page.evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth')


def main():
    httpd = serve()
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=CHROME, args=['--no-sandbox'])

        # (a) normal live data
        ctx, page, errors, missing = open_page(b, doc())
        T = lambda sel: page.locator(sel).inner_text()
        check('badge says operational', page.locator('#state').get_attribute('class') == 'badge operational')
        check('badge is a word, not only a colour', T('#state') == '[OPERATIONAL]', T('#state'))
        check('findings: 4 cells from the 24h window', page.locator('#findings > div').count() == 4 and '120' in T('#findings') and '410 ms' in T('#findings') and '3.0 s' in T('#findings'), T('#findings'))
        check('headline', T('#stateText') == "Roo's awake.", T('#stateText'))
        up = T('#updated')
        check('metadata strip', 'Last checked: 20 min ago' in up and 'Next check: ~' in up and 'Window: 24h / 7d / 30d' in up, up)
        check('stale note hidden', page.locator('#staleNote').is_hidden())
        sm = T('#summary')
        check('summary in plain words', '120 requests' in sm and 'none of them failed' in sm and '410 ms' in sm and '3.0 s' in sm, sm)
        check('dial has 30 days', page.locator('#dial g.day').count() == 30)
        cls = page.eval_on_selector_all('#dial g.day', 'els => els.map(e => e.getAttribute("class").replace("day ", ""))')
        check('no-traffic day is quiet', cls[24] == 'none', cls)
        check('1 error in 60 is red (<99%)', cls[19] == 'bad', cls[19])
        check('3 errors in 52 is red', cls[27] == 'bad', cls[27])
        check('clean days are green', cls[0] == 'ok' and cls[29] == 'ok')
        check('bad days get a shape, not only colour', page.locator('#dial g.day.bad .mark.bad').count() == 2)
        lens = page.eval_on_selector_all('#dial g.day line.tick', 'els => els.map(e => Math.hypot(e.x2.baseVal.value - e.x1.baseVal.value, e.y2.baseVal.value - e.y1.baseVal.value))')
        check('mark length follows requests (79 > 51)', lens[0] > lens[28], (lens[0], lens[28]))
        x_today = page.evaluate('[...document.querySelectorAll("#dial g.day line.tick")].pop().x1.baseVal.value')
        check("today sits at twelve o'clock", abs(x_today - 220) < 0.01, x_today)
        check('date labels on the dial', page.locator('#dial text.num').count() == 5 and page.locator('#dial text.now').text_content() == 'TODAY')
        ro = lambda: ' | '.join(page.locator('#dial text.ro%d' % k).text_content() for k in (1, 2, 3))
        check('ring readout starts on the whole window', ro().startswith('30 DAYS |') and 'REQ' in ro(), ro())
        page.locator('#dial g.day').nth(19).hover()
        page.wait_for_timeout(150)
        check('pointing at a day reads it out in the middle', 'ERR' in ro() and '%' in ro() and ro() != '', ro())
        check('the needle swings to that day', 'rotate(-120deg)' in (page.locator('#dial .hand').get_attribute('style') or ''), page.locator('#dial .hand').get_attribute('style'))
        check('other days dim while one is picked', page.locator('#dial.has-sel').count() == 1 and page.locator('#dial g.day.sel').count() == 1)
        page.mouse.move(5, 5)
        page.wait_for_timeout(100)
        check('leaving the ring goes back to the window', ro().startswith('30 DAYS'))
        page.locator('#dial g.day').nth(3).focus()
        check('keyboard focus reads a day too', 'REQ' in ro() and not ro().startswith('30 DAYS'))
        page.keyboard.press('ArrowRight')
        check('arrow keys move round the ring', page.evaluate('document.activeElement === document.querySelectorAll("#dial g.day")[4]'))
        page.keyboard.press('Enter')
        check('Enter pins a day', page.locator('#dial g.day.pin').count() == 1)
        page.keyboard.press('Escape')
        check('Escape unpins', page.locator('#dial g.day.pin').count() == 0)
        check('only one day is in the tab order', page.locator('#dial g.day[tabindex="0"]').count() == 1)
        check('days have aria labels', 'requests' in (page.locator('#dial g.day').first.get_attribute('aria-label') or ''))
        check('week ledger rows', page.locator('#weekLedger > div').count() == 4 and '800' in T('#weekLedger'))
        check('server errors this week are flagged', page.locator('#weekLedger dd.flag').count() == 1)
        check('day table has 31 rows', page.locator('#dayTable tr').count() == 31)
        check('alarm ruler pins', page.locator('#late .pin').count() == 2 and 'half by 22 s' in T('#late'))
        lt = T('#lateText')
        check('alarm sentence', '97.5%' in lt and '22 s' in lt and '51 s' in lt, lt)
        check('alarm ledger rows', page.locator('#alarmLedger > div').count() == 4)
        check('function table rows', page.locator('#fnTable tr').count() == 3)
        check('function errors flagged with words, not just colour', page.locator('#fnTable td.warn').inner_text() == '2 errors')
        check('missing duration shows a dash', '–' in page.locator('#fnTable tr').nth(2).inner_text())
        d0 = doc()
        check('cost headline', T('#costBig') == 'US$%.2f' % d0['cost']['month_to_date'], T('#costBig'))
        check('last month in words', 'came to US$6.42' in T('#costLine'), T('#costLine'))
        check('cost bars = days so far', page.locator('#costChart rect.bar').count() == datetime.now(timezone.utc).day and page.locator('#costChart rect.bar.now').count() == 1)
        check('services ledger', 'Bedrock' in T('#svc') and 'US$1.20' in T('#svc'))
        check('scope: whole account, before credits', 'whole AWS account' in T('#costScope') and 'before credits' in T('#costScope'))
        check('no middle dots in the page copy', '·' not in page.locator('body').inner_text())
        check('footer credit', page.locator('footer span').first.inner_text() == 'by DeMinh DeRozan')
        check('footer carries the last-updated time', 'Last updated' in T('#schemaNote') and 'Data format v1' in T('#schemaNote'), T('#schemaNote'))
        check('tables have header cells with scope', page.locator('#fnTable thead th[scope=col]').count() == 6 and page.locator('#fnTable tbody th[scope=row]').count() == 2)
        check('functions: inline bars for runs', page.locator('#fnTable .ib').count() == 2)
        check('services: table with inline bars', page.locator('#svc tbody tr').count() == 2 and page.locator('#svc .ib').count() == 2)
        check('no horizontal overflow at 1280', overflow(page) <= 0, overflow(page))
        check('no console errors (a)', not errors, errors)
        check('no 404s (a)', not missing, missing)
        ctx.close()

        # (b) phone width: answer first, no overflow
        ctx, page, errors, missing = open_page(b, doc(), size=(360, 740))
        check('no horizontal overflow at 360', overflow(page) <= 0, overflow(page))
        y_answer = page.locator('#stateText').bounding_box()['y']
        y_dial = page.locator('#dial').bounding_box()['y']
        check('on a phone the answer comes before the dial', y_answer < y_dial, (y_answer, y_dial))
        ctx.close()

        # (c) stale data -> unknown + note
        ctx, page, errors, missing = open_page(b, doc(generated_at=iso(datetime.now(timezone.utc) - timedelta(hours=7))))
        check('stale -> unknown badge', page.locator('#state').get_attribute('class') == 'badge unknown' and page.locator('#state').inner_text() == '[UNKNOWN]')
        check('stale headline', page.locator('#stateText').inner_text() == 'Roo might be asleep.')
        sn = page.locator('#staleNote').inner_text()
        check('stale note shown as a [STALE] box with a timestamp', page.locator('#staleNote').is_visible() and '7 hours' in sn and '[STALE]' in sn and 'Last check:' in sn, sn)
        check('stale: next check says overdue', 'Next check: overdue' in page.locator('#updated').inner_text())
        ctx.close()

        # (d) degraded
        ctx, page, errors, missing = open_page(b, doc(overall={'state': 'degraded', 'reasons': ['api_errors']}))
        check('degraded', page.locator('#state').get_attribute('class') == 'badge degraded' and page.locator('#state').inner_text() == '[DEGRADED]' and page.locator('#stateText').inner_text() == "Roo's groggy.")
        ctx.close()

        # (e) failed sections keep the rest
        ctx, page, errors, missing = open_page(b, doc(api={'error': 'unavailable'}, cost={'error': 'unavailable'}, sections_failed=['api', 'cost']))
        check('api failure -> no dial, plain message', page.locator('#dial g.day').count() == 0 and "didn't come through" in page.locator('#weekLedger').inner_text())
        check('api failure -> summary says so', "didn't come through" in page.locator('#summary').inner_text())
        wl = page.locator('#weekLedger').inner_text()
        check('missing data is a [NO DATA] box with the check time', '[NO DATA]' in wl and 'Last check:' in wl and page.locator('#weekLedger .notice').is_visible(), wl)
        check('api failure hides the ring and findings', page.locator('#uptime').is_hidden() and page.locator('#findings').is_hidden())
        check('alarms still render', page.locator('#alarmLedger > div').count() == 4)
        check('cost failure message', page.locator('#costBig').inner_text() == '–' and "didn't come through" in page.locator('#svc').inner_text())
        check('footer names what the last check missed', 'api, cost' in page.locator('#schemaNote').inner_text())
        check('no console errors (e)', not errors, errors)
        ctx.close()

        # (f) no file yet
        ctx, page, errors, missing = open_page(b, None, status=404)
        check('missing file -> clear state', page.locator('#stateText').inner_text() == 'No readings yet.' and page.locator('#state').inner_text() == '[NO DATA]')
        check('missing file -> notices say no check on record', 'none on record' in page.locator('#alarmLedger').inner_text())
        check('missing file -> function notice sits in a caption', page.locator('#fnTable caption .notice').count() == 1)
        ctx.close()

        # (g) data is rendered as text, never as markup
        evil = doc(functions=[{'name': '<img src=x onerror=window.__pwned=1>', 'role': '<b>x</b>', 'invocations_7d': 1, 'errors_7d': 0, 'throttles_7d': 0, 'duration_p95_ms_7d': 1}])
        ctx, page, errors, missing = open_page(b, evil)
        check('names are text, not HTML', page.locator('#fnTable img').count() == 0 and '<img' in page.locator('#fnTable').inner_text())
        check('no script ran', page.evaluate('window.__pwned') is None)
        ctx.close()

        # (h) ?sample works with no file and says so
        ctx, page, errors, missing = open_page(b, None, query='?sample', status=404)
        check('sample label visible', page.locator('#sampleTag').is_visible())
        check('sample renders 30 days', page.locator('#dial g.day').count() == 30)
        check('no console errors (h)', not errors, errors)
        ctx.close()

        # (i) zero traffic + no alarms
        z = doc()
        z['alarms'] = {'window_days': 7, 'rung': 0, 'lateness_p50_s': None, 'lateness_p95_s': None, 'within_60s': None, 'expired': 0, 'caught_by_sweeper': 0, 'emails_sent': 0}
        z['api']['window_24h'].update(requests=0, availability=None, latency_p50_ms=None, latency_p95_ms=None)
        ctx, page, errors, missing = open_page(b, z)
        check('idle day said plainly', 'Nobody set a reminder' in page.locator('#summary').inner_text())
        check('no alarms text', 'No alarm rang' in page.locator('#lateText').inner_text())
        check('no console errors (i)', not errors, errors)
        ctx.close()

        # (j) alarms log missing on its own
        ctx, page, errors, missing = open_page(b, doc(alarms={'error': 'unavailable'}, sections_failed=['alarms']))
        al = page.locator('#alarmLedger').inner_text()
        check('alarm log missing -> [NO DATA] box, not a stray line', '[NO DATA]' in al and 'The alarm log' in al and 'Last check:' in al, al)
        check('alarm log missing -> no ruler, no sentence', page.locator('#late').is_hidden() and page.locator('#lateText').inner_text() == '')
        check('everything else still renders', page.locator('#dial g.day').count() == 30 and page.locator('#fnTable tbody tr').count() == 2)
        ctx.close()

        # (k) light theme + reduced motion
        ctx = b.new_context(viewport={'width': 1280, 'height': 900}, service_workers='block', color_scheme='light', reduced_motion='reduce')
        page = ctx.new_page()
        page.route('**/*', lambda r: r.fulfill(status=200, content_type='application/json', body=json.dumps(doc())) if 'status.json' in r.request.url else (r.continue_() if r.request.url.startswith(BASE) else r.fulfill(status=200, body='')))
        page.goto(BASE + '/status.html'); page.wait_for_timeout(400)
        check('light theme: white paper', page.evaluate('getComputedStyle(document.body).backgroundColor') == 'rgb(255, 255, 255)')
        check('light theme: same report', page.locator('#dial g.day').count() == 30 and page.locator('#state').inner_text() == '[OPERATIONAL]')
        check('reduced motion: tooltip has no transition', page.evaluate("getComputedStyle(document.getElementById('tip')).transitionDuration") == '0s')
        ctx.close()

        # (l) the lively bits, with motion on
        ctx, page, errors, missing = open_page(b, doc(), motion='no-preference')
        v0 = page.locator('#findings dd.v').first.inner_text()
        page.wait_for_timeout(1300)
        check('figures count up and land on the exact value', page.locator('#findings dd.v').first.inner_text() == '120', (v0, page.locator('#findings dd.v').first.inner_text()))
        check('the ring is swept in on load', page.locator('#dial.scan').count() == 1)
        m1 = page.locator('#updated').inner_text()
        page.wait_for_timeout(1100)
        m2 = page.locator('#updated').inner_text()
        check('next-check countdown ticks', '(in ' in m1 and m1 != m2, (m1, m2))
        l1 = page.locator('#rooLine').inner_text()
        page.click('#rooBtn'); page.wait_for_timeout(300)
        check('poking Roo gives another line', page.locator('#rooLine').inner_text() != l1)
        page.locator('#s5').scroll_into_view_if_needed(); page.wait_for_timeout(900)
        check('cost bars grow in when seen', page.locator('#costChart svg.grown').count() == 1)
        page.locator('#costChart rect.hit').nth(2).hover(); page.wait_for_timeout(150)
        check('cost crosshair shows the value on the axis', page.locator('#costChart .xh.on').count() == 1 and page.locator('#costChart .xh text').text_content() == 'US$0.30', page.locator('#costChart .xh text').text_content())
        check('section index follows the scroll', page.locator('#toc a.on').get_attribute('href') == '#s5', page.locator('#toc a.on').get_attribute('href'))
        page.locator('ol.flow li').nth(3).hover(); page.wait_for_timeout(150)
        check('a method step lights its part of the pipeline', page.locator('#pipeline.focus').count() == 1 and page.locator('#pipeline [data-s="4"].lit').count() == 3 and page.locator('#pipeline [data-s="2"].lit').count() == 0)
        check('no console errors (l)', not errors, errors)
        ctx.close()

        b.close()
    httpd.shutdown()
    failed = [n for n, ok in results if not ok]
    print(f'\n{len(results) - len(failed)}/{len(results)} passed')
    sys.exit(1 if failed else 0)


if __name__ == '__main__':
    main()
