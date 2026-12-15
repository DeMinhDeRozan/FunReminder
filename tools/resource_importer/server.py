"""FunReminder resource importer: a small local web app (Python standard library only).

    python tools/resource_importer/server.py            open the editor in the browser (http://127.0.0.1:8765)
    python tools/resource_importer/server.py --auto     import resource-inbox/ with guessed settings, no browser
    python tools/resource_importer/server.py --check    only check that the game's files are consistent
    options: --port N, --no-browser, --root PATH (the FunReminder folder; default: two levels above this file)

On Windows just double-click ImportResources.bat in the project folder.
The server listens on 127.0.0.1 only, and every write needs the page's own key (other sites cannot call it).
"""
import argparse
import json
import mimetypes
import os
import secrets
import subprocess
import sys
import threading
import urllib.parse
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import project as P  # noqa: E402

UI = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'ui')
MAX_UPLOAD = 80 * 1024 * 1024
mimetypes.add_type('audio/wav', '.wav')
mimetypes.add_type('text/javascript', '.js')
mimetypes.add_type('text/javascript', '.mjs')


def make_handler(paths, staging, key, state):
    class H(BaseHTTPRequestHandler):
        server_version = 'FRImporter/1'

        def log_message(self, fmt, *args):       # quiet console: only errors
            if args and str(args[1] if len(args) > 1 else '').startswith(('4', '5')):
                sys.stderr.write('  ' + (fmt % args) + '\n')

        # ---------------- helpers
        def send(self, code, body, ctype='application/json; charset=utf-8', extra=None):
            if isinstance(body, (dict, list)):
                body = json.dumps(body, ensure_ascii=False).encode('utf-8')
            elif isinstance(body, str):
                body = body.encode('utf-8')
            self.send_response(code)
            self.send_header('Content-Type', ctype)
            self.send_header('Content-Length', str(len(body)))
            self.send_header('Cache-Control', 'no-store')
            self.send_header('X-Content-Type-Options', 'nosniff')
            for k, v in (extra or {}).items():
                self.send_header(k, v)
            self.end_headers()
            if self.command != 'HEAD':
                self.wfile.write(body)

        def fail(self, code, msg):
            self.send(code, {'ok': False, 'error': msg})

        def host_ok(self):
            h = (self.headers.get('Host') or '').split(':')[0]
            return h in ('127.0.0.1', 'localhost')

        def file(self, path, base):
            real = os.path.realpath(path)
            if not (real == os.path.realpath(base) or real.startswith(os.path.realpath(base) + os.sep)) or not os.path.isfile(real):
                return self.fail(404, 'not found')
            ctype = mimetypes.guess_type(real)[0] or 'application/octet-stream'
            with open(real, 'rb') as fh:
                data = fh.read()
            self.send(200, data, ctype)

        def body(self):
            n = int(self.headers.get('Content-Length') or 0)
            if n > MAX_UPLOAD:
                raise P.ImportError_('File quá lớn (tối đa 80 MB).')
            return self.rfile.read(n) if n else b''

        # ---------------- GET
        def do_GET(self):
            if not self.host_ok():
                return self.fail(403, 'bad host')
            u = urllib.parse.urlsplit(self.path)
            path = urllib.parse.unquote(u.path)
            q = urllib.parse.parse_qs(u.query)
            try:
                if path in ('/', '/index.html'):
                    html = P.read_text(os.path.join(UI, 'index.html')).replace('__KEY__', key)
                    return self.send(200, html, 'text/html; charset=utf-8')
                if path.startswith('/ui/'):
                    return self.file(os.path.join(UI, *path[4:].split('/')), UI)
                if path.startswith('/web/'):
                    return self.file(os.path.join(paths.web, *path[5:].split('/')), paths.web)
                if path.startswith('/staged/'):
                    return self.file(staging.path(path[8:]), staging.dir)
                if path == '/api/state':
                    return self.send(200, api_state(paths, staging, state))
                if path == '/api/check':
                    return self.send(200, {'ok': True, 'checks': P.check_all(paths)})
                if path == '/api/guess':
                    return self.send(200, P.guess_line((q.get('name') or [''])[0]))
                return self.fail(404, 'not found')
            except P.ImportError_ as e:
                return self.fail(400, str(e))
            except Exception as e:                   # noqa: BLE001
                return self.fail(500, '%s: %s' % (type(e).__name__, e))

        do_HEAD = do_GET

        # ---------------- POST
        def do_POST(self):
            if not self.host_ok() or self.headers.get('X-Key') != key:
                return self.fail(403, 'Trang này không có quyền ghi (hãy mở lại từ cửa sổ dòng lệnh của tool).')
            u = urllib.parse.urlsplit(self.path)
            q = urllib.parse.parse_qs(u.query)
            try:
                if u.path == '/api/upload':
                    kind = (q.get('kind') or [''])[0]
                    name = os.path.basename((q.get('name') or ['file'])[0])
                    data = self.body()
                    info = {'name': name, 'kind': kind, 'bytes': len(data)}
                    if kind == 'wav':
                        info.update(P.wav_info(data))
                        info['guess'] = P.guess_line(name)
                        info['id'] = P.clean_id(name)
                    elif kind == 'gif':
                        w, h = P.gif_size(data)
                        info.update({'width': w, 'height': h, 'stem': P.clean_gif_stem(name),
                                     'name': P.pretty_name(P.clean_gif_stem(name)), 'ambient': P.guess_ambient(P.clean_gif_stem(name))})
                    elif kind == 'thumb':
                        if data[:8] != b'\x89PNG\r\n\x1a\n':
                            raise P.ImportError_('Ảnh tĩnh phải là PNG.')
                    else:
                        raise P.ImportError_('Loại file không hỗ trợ: ' + kind)
                    info['token'] = staging.put(data, kind, name)
                    info['ok'] = True
                    return self.send(200, info)
                if u.path == '/api/save':
                    payload = json.loads(self.body().decode('utf-8'))
                    with state['lock']:
                        res = P.save_all(paths, staging, payload)
                    res['ok'] = True
                    return self.send(200, res)
                if u.path == '/api/test':
                    return self.send(200, run_tests(paths))
                if u.path == '/api/inbox':
                    with state['lock']:
                        items = P.stage_inbox(paths, staging)
                    return self.send(200, {'ok': True, 'items': items})
                return self.fail(404, 'not found')
            except P.ImportError_ as e:
                return self.fail(400, str(e))
            except Exception as e:                   # noqa: BLE001
                return self.fail(500, '%s: %s' % (type(e).__name__, e))
    return H


def api_state(paths, staging, state):
    layout = {}
    if os.path.exists(paths.layout):
        try:
            layout = json.loads(P.read_text(paths.layout))
        except Exception:
            layout = {}
    with state['lock']:
        inbox = P.stage_inbox(paths, staging)        # files dropped in resource-inbox/ show up as new items
    return {'ok': True, 'root': paths.root, 'commentary': P.commentary_state(paths), 'gifs': P.gif_state(paths),
            'layout': layout, 'inbox': inbox, 'pillow': P.has_pillow(), 'node': bool(node_bin()),
            'checks': P.check_all(paths)}


def node_bin():
    from shutil import which
    return which('node')


def run_tests(paths):
    node = node_bin()
    if not node:
        return {'ok': False, 'output': 'Không tìm thấy Node.js (lệnh node). Cài Node 22+ để chạy test.'}
    files = [os.path.join('tools', 'basketball', f) for f in ('audio.director.test.mjs', 'commentaryLinks.test.mjs')
             if os.path.exists(os.path.join(paths.root, 'tools', 'basketball', f))]
    try:
        r = subprocess.run([node, '--test'] + files, cwd=paths.root, capture_output=True, text=True, timeout=180,
                           encoding='utf-8', errors='replace')
    except Exception as e:                           # noqa: BLE001
        return {'ok': False, 'output': str(e)}
    out = r.stdout + r.stderr
    summary = [l for l in out.splitlines() if l.startswith(('# tests', '# pass', '# fail'))]
    fails = [l for l in out.splitlines() if l.startswith('not ok')]
    return {'ok': r.returncode == 0, 'summary': summary, 'fails': fails, 'output': out[-20000:]}


def main():
    ap = argparse.ArgumentParser(description='FunReminder resource importer')
    ap.add_argument('--root', default=None)
    ap.add_argument('--port', type=int, default=8765)
    ap.add_argument('--no-browser', action='store_true')
    ap.add_argument('--auto', action='store_true', help='import resource-inbox/ without the editor')
    ap.add_argument('--check', action='store_true', help='only check the files the game reads')
    a = ap.parse_args()
    try:
        if hasattr(sys.stdout, 'reconfigure'):
            sys.stdout.reconfigure(encoding='utf-8', errors='replace')
            sys.stderr.reconfigure(encoding='utf-8', errors='replace')
    except Exception:
        pass
    paths = P.Paths(a.root)
    try:
        paths.check()
    except P.ImportError_ as e:
        print('LỖI:', e)
        return 2
    added = P.ensure_gitignore(paths)
    if added:
        print('Đã thêm vào .gitignore:', ', '.join(added))
    P.ensure_inbox(paths)
    staging = P.Staging(paths)
    if a.check:
        checks = P.check_all(paths)
        print('\n'.join(checks) if checks else 'OK: mọi file game cần đều đúng chỗ.')
        return 1 if checks else 0
    if a.auto:
        try:
            res = P.auto_import(paths, staging)
        except P.ImportError_ as e:
            print('LỖI:', e)
            return 2
        report(res)
        return 0
    state = {'lock': threading.Lock()}
    key = secrets.token_hex(16)
    srv = None
    for port in range(a.port, a.port + 20):
        try:
            srv = ThreadingHTTPServer(('127.0.0.1', port), make_handler(paths, staging, key, state))
            break
        except OSError:
            continue
    if not srv:
        print('LỖI: không mở được cổng nào từ %d đến %d.' % (a.port, a.port + 19))
        return 2
    url = 'http://127.0.0.1:%d/' % srv.server_address[1]
    print('FunReminder Resource Importer đang chạy: ' + url)
    print('Project: ' + paths.root)
    print('Nhấn Ctrl+C trong cửa sổ này để tắt.')
    if not a.no_browser:
        threading.Timer(0.6, lambda: webbrowser.open(url)).start()
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print('\nĐã tắt.')
    finally:
        srv.server_close()
    return 0


def report(res):
    if res.get('changed'):
        print('\nCác file đã thay đổi (git add -A, commit rồi push là xong):')
        for p in res['changed']:
            print('  ' + p)
    if res.get('trashed'):
        print('File cũ đã chuyển vào ' + (res.get('trashDir') or '.resource-trash') + ':')
        for p in res['trashed']:
            print('  ' + p)
    checks = res.get('checks') or []
    print('\nKiểm tra: ' + ('OK, mọi thứ đã vào đúng chỗ.' if not checks else '%d vấn đề:' % len(checks)))
    for c in checks:
        print('  - ' + c)


if __name__ == '__main__':
    sys.exit(main() or 0)
