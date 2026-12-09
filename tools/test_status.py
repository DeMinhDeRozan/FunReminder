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


def open_page(browser, payload, query='', size=(1280, 900), status=200):
    ctx = browser.new_context(viewport={'width': size[0], 'height': size[1]}, service_workers='block')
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
        check('state operational', page.locator('#state').get_attribute('class') == 'state operational')
        check('state has an icon AND words', page.locator('#state .ic').inner_text() == '✓' and 'awake' in page.locator('#stateText').inner_text())
        check('updated line', 'Updated 20 min ago' in page.locator('#updated').inner_text(), page.locator('#updated').inner_text())
        check('stale note hidden', page.locator('#staleNote').is_hidden())
        check('5 headline tiles', page.locator('#tiles .tile').count() == 5, page.locator('#tiles .tile').count())
        check('24h availability 100%', page.locator('#tiles .tile').nth(0).locator('.v').inner_text() == '100%')
        check('7d availability 99.75%', page.locator('#tiles .tile').nth(1).locator('.v').inner_text() == '99.75%', page.locator('#tiles .tile').nth(1).locator('.v').inner_text())
        check('latency formatted', '410 ms' in page.locator('#tiles .tile').nth(2).inner_text() and '3.0 s' in page.locator('#tiles .tile').nth(2).inner_text())
        check('alarms on time 97.5%', page.locator('#tiles .tile').nth(3).locator('.v').inner_text().startswith('97.5%'))
        check('30 day cells', page.locator('#strip .cell').count() == 30)
        cls = page.eval_on_selector_all('#strip .cell', 'els => els.map(e => e.className.replace("cell ", ""))')
        check('no-traffic day is grey', cls[24] == 'none', cls)
        check('day with 1 error in 60 is red (<99%)', cls[19] == 'bad', cls[19])
        check('day with 3 errors in 52 is red', cls[27] == 'bad', cls[27])
        check('clean days are green', cls[0] == 'ok' and cls[29] == 'ok')
        page.locator('#strip .cell').nth(19).hover()
        page.wait_for_timeout(200)
        tip = page.locator('#tip')
        check('cell tooltip shows numbers', 'on' in (tip.get_attribute('class') or '') and 'server errors' in tip.inner_text(), tip.inner_text())
        page.locator('#strip .cell').nth(3).focus()
        check('tooltip on keyboard focus too', 'requests' in tip.inner_text())
        check('cells have aria labels', 'requests' in (page.locator('#strip .cell').first.get_attribute('aria-label') or ''))
        check('requests chart has 30 bars', page.locator('#reqChart path.bar').count() == 30)
        check('day table has 31 rows', page.locator('#dayTable tr').count() == 31)
        check('lateness markers', page.locator('#late .mk').count() == 2 and 'median 22 s' in page.locator('#late').inner_text())
        check('lateness sentence', '22 s' in page.locator('#lateText').inner_text() and '51 s' in page.locator('#lateText').inner_text())
        check('4 alarm tiles', page.locator('#alarmTiles .tile').count() == 4)
        check('function table rows', page.locator('#fnTable tr').count() == 3)
        check('function errors flagged with a sign, not just colour', '! 2' in page.locator('#fnTable').inner_text())
        check('missing duration shows a dash', '–' in page.locator('#fnTable tr').nth(2).inner_text())
        check('cost tiles', page.locator('#costTiles .tile').count() == 2 and 'US$6.42' in page.locator('#costTiles').inner_text())
        check('cost chart bars = days so far', page.locator('#costChart path.bar').count() == datetime.now(timezone.utc).day)
        check('service bars labelled with amounts', 'Bedrock' in page.locator('#svc').inner_text() and 'US$1.20' in page.locator('#svc').inner_text())
        check('scope says whole account + before credits', 'whole AWS account' in page.locator('#costScope').inner_text() and 'before credits' in page.locator('#costScope').inner_text())
        check('no horizontal overflow at 1280', overflow(page) <= 0, overflow(page))
        check('no console errors (a)', not errors, errors)
        check('no 404s (a)', not missing, missing)
        ctx.close()

        # (b) phone width
        ctx, page, errors, missing = open_page(b, doc(), size=(360, 740))
        check('no horizontal overflow at 360', overflow(page) <= 0, overflow(page))
        ctx.close()

        # (c) stale data -> unknown + note
        ctx, page, errors, missing = open_page(b, doc(generated_at=iso(datetime.now(timezone.utc) - timedelta(hours=7))))
        check('stale -> unknown', page.locator('#state').get_attribute('class') == 'state unknown')
        check('stale note shown', page.locator('#staleNote').is_visible() and '7 h' in page.locator('#staleNote').inner_text(), page.locator('#staleNote').inner_text())
        ctx.close()

        # (d) degraded
        ctx, page, errors, missing = open_page(b, doc(overall={'state': 'degraded', 'reasons': ['api_errors']}))
        check('degraded state', page.locator('#state').get_attribute('class') == 'state degraded' and page.locator('#state .ic').inner_text() == '!')
        ctx.close()

        # (e) failed sections keep the rest
        ctx, page, errors, missing = open_page(b, doc(api={'error': 'unavailable'}, cost={'error': 'unavailable'}, sections_failed=['api', 'cost']))
        check('api failure -> 30 cells absent, message shown', page.locator('#strip .cell').count() == 0 and "Couldn't read" in page.locator('#reqChart').inner_text())
        check('alarms still render', page.locator('#alarmTiles .tile').count() == 4)
        check('cost failure message', "Couldn't read" in page.locator('#costTiles').inner_text())
        check('footer names the missed sources', 'api, cost' in page.locator('#schemaNote').inner_text())
        check('no console errors (e)', not errors, errors)
        ctx.close()

        # (f) no file yet
        ctx, page, errors, missing = open_page(b, None, status=404)
        check('missing file -> friendly state', 'No status data yet' in page.locator('#stateText').inner_text())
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
        check('sample renders 30 cells', page.locator('#strip .cell').count() == 30)
        check('no console errors (h)', not errors, errors)
        ctx.close()

        # (i) zero traffic day + no alarms
        z = doc()
        z['alarms'] = {'window_days': 7, 'rung': 0, 'lateness_p50_s': None, 'lateness_p95_s': None, 'within_60s': None, 'expired': 0, 'caught_by_sweeper': 0, 'emails_sent': 0}
        z['api']['window_24h'].update(requests=0, availability=None, latency_p50_ms=None, latency_p95_ms=None)
        ctx, page, errors, missing = open_page(b, z)
        check('idle API says idle', page.locator('#tiles .tile').nth(0).locator('.v').inner_text() == 'idle')
        check('no alarms text', 'No alarm rang' in page.locator('#lateText').inner_text())
        check('no console errors (i)', not errors, errors)
        ctx.close()

        b.close()
    httpd.shutdown()
    failed = [n for n, ok in results if not ok]
    print(f'\n{len(results) - len(failed)}/{len(results)} passed')
    sys.exit(1 if failed else 0)


if __name__ == '__main__':
    main()
