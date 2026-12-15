"""Tests for the resource importer (standard library unittest; Pillow only for the GIF still test).

    python tools/resource_importer/test_project.py

Each test works on a throwaway copy of the files the importer touches, never on the real project.
"""
import io
import json
import os
import shutil
import struct
import subprocess
import sys
import tempfile
import unittest
import wave

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import project as P  # noqa: E402

REAL = P.Paths()


def sample_wav(seconds=0.25, rate=22050):
    buf = io.BytesIO()
    with wave.open(buf, 'wb') as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(b''.join(struct.pack('<h', (i * 37) % 2000 - 1000) for i in range(int(seconds * rate))))
    return buf.getvalue()


def sample_gif(size=(64, 36)):
    from PIL import Image
    frames = [Image.new('RGB', size, c) for c in ((200, 40, 40), (40, 200, 40))]
    buf = io.BytesIO()
    frames[0].save(buf, format='GIF', save_all=True, append_images=frames[1:], duration=100, loop=0)
    return buf.getvalue()


def tiny_gif():
    """a 1x1 GIF without Pillow"""
    return (b'GIF89a\x01\x00\x01\x00\x80\x00\x00\x00\x00\x00\xff\xff\xff!\xf9\x04\x00\x00\x00\x00\x00,'
            b'\x00\x00\x00\x00\x01\x00\x01\x00\x00\x02\x02D\x01\x00;')


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix='fr-import-')
        root = self.tmp
        shutil.copytree(REAL.audio, os.path.join(root, 'web', 'assets', 'audio'))
        for src in (REAL.fallback, REAL.scene_gifs):
            dst = os.path.join(root, os.path.relpath(src, REAL.root))
            os.makedirs(os.path.dirname(dst), exist_ok=True)
            shutil.copy2(src, dst)
        shutil.copytree(REAL.thumbs, os.path.join(root, 'web', 'ASCII', 'thumbs'))
        self.p = P.Paths(root)
        self.real_gifs = sorted(n for n in os.listdir(REAL.ascii) if n.lower().endswith('.gif'))
        for n in self.real_gifs:                    # tiny stand-ins: the importer only needs the names
            with open(os.path.join(self.p.ascii, n), 'wb') as fh:
                fh.write(tiny_gif())
        self.st = P.Staging(self.p)

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    # helpers
    def state(self):
        return P.commentary_state(self.p)['lines'], P.gif_state(self.p)['rows']

    def save(self, lines=None, rows=None):
        cl, gr = self.state()
        return P.save_all(self.p, self.st, {'commentary': {'lines': cl if lines is None else lines},
                                            'gifs': {'rows': gr if rows is None else rows}})

    def manifest(self):
        return P.load_manifest(self.p)

    def assertConsistent(self):
        m = self.manifest()
        self.assertEqual(P.read_text(self.p.fallback), P.fallback_text(m), 'fallback must equal the manifest')
        cl = m['commentary']['lines']
        files = {f['id']: f for f in m['files'] if f['bus'] == 'commentary'}
        self.assertEqual([l['id'] for l in cl], list(files))
        for l in cl:
            self.assertTrue(os.path.isfile(os.path.join(self.p.audio, files[l['id']]['file'])), l['id'])
            self.assertEqual(files[l['id']]['file'], 'commentary/' + l['id'] + '.wav')
        self.assertEqual(m['pools']['failed_shot'], [l['id'] for l in cl if l['trigger'] == 'miss'])
        P.parse_scene_gifs(P.read_text(self.p.scene_gifs))


class Commentary(Base):
    def test_round_trip_changes_nothing(self):
        before = [P.read_bytes(x) for x in (self.p.manifest, self.p.fallback, self.p.scene_gifs)]
        res = self.save()
        self.assertEqual(res['changed'], [])
        self.assertEqual(res['trashed'], [])
        after = [P.read_bytes(x) for x in (self.p.manifest, self.p.fallback, self.p.scene_gifs)]
        self.assertEqual(before, after)

    def test_import_new_wav(self):
        tok = self.st.put(sample_wav(0.5), 'wav', 'when_throw_two_9.wav')
        lines, _ = self.state()
        g = P.guess_line('when_throw_two_9.wav')
        self.assertEqual(g['trigger'], 'release')
        lines.append(dict(g, id='when_throw_two_9', next=[], enabled=True, src='staged:' + tok))
        res = self.save(lines)
        self.assertIn('web/assets/audio/commentary/when_throw_two_9.wav', res['changed'])
        self.assertIn('web/assets/audio/audio-manifest.json', res['changed'])
        self.assertIn('web/js/basketball/audio/manifestFallback.js', res['changed'])
        f = [x for x in self.manifest()['files'] if x['id'] == 'when_throw_two_9'][0]
        self.assertEqual(f['duration'], 0.5)
        self.assertConsistent()
        self.assertFalse(os.path.exists(os.path.join(self.p.staging, tok + '.bin')), 'staged copy is dropped after save')

    def test_rename_moves_file_and_links(self):
        lines, _ = self.state()
        rel = next(l for l in lines if l['id'] == 'when_throw_logo')
        score = next(l for l in lines if l['id'] == 'logo')
        rel['next'] = ['logo']
        self.save(lines)
        lines, _ = self.state()
        for l in lines:                            # what the editor does on rename: id changes, src keeps the old file
            if l['id'] == 'logo':
                l['id'] = 'logo_score'
                l['group'] = 'logo_score'
            l['next'] = ['logo_score' if n == 'logo' else n for n in l['next']]
        res = self.save(lines)
        self.assertTrue(os.path.isfile(os.path.join(self.p.commentary, 'logo_score.wav')))
        self.assertFalse(os.path.isfile(os.path.join(self.p.commentary, 'logo.wav')))
        self.assertIn('web/assets/audio/commentary/logo.wav', res['trashed'])
        m = self.manifest()
        self.assertEqual(next(l for l in m['commentary']['lines'] if l['id'] == 'when_throw_logo')['next'], ['logo_score'])
        self.assertConsistent()
        self.assertTrue(score)

    def test_copy_line(self):
        lines, _ = self.state()
        src = next(l for l in lines if l['id'] == 'air_ball')
        lines.append(dict(src, id='air_ball_copy', group='air_ball_copy', origId=None))
        self.save(lines)
        a = P.read_bytes(os.path.join(self.p.commentary, 'air_ball.wav'))
        b = P.read_bytes(os.path.join(self.p.commentary, 'air_ball_copy.wav'))
        self.assertEqual(a, b)
        self.assertConsistent()

    def test_delete_goes_to_trash(self):
        lines, _ = self.state()
        lines = [l for l in lines if l['id'] != 'failed_shot_joke_1']
        res = self.save(lines)
        self.assertFalse(os.path.exists(os.path.join(self.p.commentary, 'failed_shot_joke_1.wav')))
        self.assertTrue(os.path.isfile(os.path.join(self.p.root, res['trashDir'], 'web', 'assets', 'audio', 'commentary', 'failed_shot_joke_1.wav')))
        self.assertNotIn('failed_shot_joke_1', self.manifest()['pools']['failed_shot'])
        self.assertConsistent()

    def test_links_written_only_on_release_and_only_to_lines_that_exist(self):
        lines, _ = self.state()
        for l in lines:
            if l['id'] == 'when_full_court':
                l['next'] = ['fullcourt', 'failed_shot_CJ', 'nope', 'fullcourt']
            if l['id'] == 'fullcourt':
                l['next'] = ['air_ball']
        self.save(lines)
        cl = {l['id']: l for l in self.manifest()['commentary']['lines']}
        self.assertEqual(cl['when_full_court']['next'], ['fullcourt', 'failed_shot_CJ'])
        self.assertNotIn('next', cl['fullcourt'])
        self.assertConsistent()

    def test_crlf_checkout_keeps_crlf(self):
        for path in (self.p.manifest, self.p.fallback):
            data = P.read_bytes(path).replace(b'\r\n', b'\n').replace(b'\n', b'\r\n')
            with open(path, 'wb') as fh:
                fh.write(data)
        self.assertEqual(self.save()['changed'], [], 'a CRLF checkout is not rewritten')
        lines, _ = self.state()
        next(l for l in lines if l['id'] == 'logo')['enabled'] = False
        self.save(lines)
        raw = P.read_bytes(self.p.manifest)
        self.assertIn(b'\r\n', raw)
        self.assertNotIn(b'\n', raw.replace(b'\r\n', b''))
        self.assertConsistent()

    def test_disable_keeps_file(self):
        lines, _ = self.state()
        next(l for l in lines if l['id'] == 'logo')['enabled'] = False
        self.save(lines)
        f = next(x for x in self.manifest()['files'] if x['id'] == 'logo')
        self.assertIs(f['enabled'], False)
        self.assertTrue(os.path.isfile(os.path.join(self.p.commentary, 'logo.wav')))

    def test_rejects_bad_input(self):
        lines, _ = self.state()
        for bad in ({'id': 'a/b'}, {'id': 'x', 'categories': []}, {'id': 'x', 'trigger': 'boom'}):
            l = dict(lines[0], **bad)
            l['src'] = lines[0]['src']
            with self.assertRaises(P.ImportError_):
                self.save(lines + [l])
        with self.assertRaises(P.ImportError_):
            self.save(lines + [dict(lines[0], id=lines[0]['id'].upper())])
        self.assertConsistent()

    def test_register_unregistered_wav(self):
        with open(os.path.join(self.p.commentary, 'when_throw_two_5.wav'), 'wb') as fh:
            fh.write(sample_wav())
        cs = P.commentary_state(self.p)
        self.assertEqual(cs['unregistered'], ['when_throw_two_5.wav'])
        lines = cs['lines'] + [dict(P.guess_line('when_throw_two_5.wav'), id='when_throw_two_5', next=[], src='disk:when_throw_two_5.wav')]
        res = self.save(lines)
        self.assertNotIn('web/assets/audio/commentary/when_throw_two_5.wav', res['changed'], 'the file stays where it is')
        self.assertEqual(P.commentary_state(self.p)['unregistered'], [])
        self.assertConsistent()

    def test_wav_info(self):
        info = P.wav_info(sample_wav(1.0, 8000))
        self.assertEqual((info['duration'], info['sampleRate'], info['channels']), (1.0, 8000, 1))
        with self.assertRaises(P.ImportError_):
            P.wav_info(b'not a wav at all')

    def test_guess(self):
        self.assertEqual(P.guess_line('when_throw_three_7.wav')['trigger'], 'release')
        self.assertIn('three', P.guess_line('when_throw_three_7.wav')['categories'])
        self.assertEqual(P.guess_line('failed_shot_joke_9.wav')['trigger'], 'miss')
        self.assertEqual(P.guess_line('air_ball_2.wav')['trigger'], 'air_ball')

    def test_shot_versions_and_explicit_categories(self):
        for name, expected in (
            ('when throw three 2.wav', ['three']),
            ('when throw_three_2.wav', ['three']),
            ('when_throw_three_2.wav', ['three']),
            ('when_throw_logo_3.wav', ['logo']),
            ('when throw logo v_3.wav', ['logo']),
            ('when_throw_three_or_logo_2.wav', ['three', 'logo']),
            ('when_throw_2.wav', ['two']),
            ('when_throw_3.wav', ['three']),
            ('2_point_3.wav', ['two']),
            ('3_point_2.wav', ['three']),
            ('go_after_a_3_or_2.wav', ['two', 'three']),
        ):
            with self.subTest(name=name):
                self.assertEqual(P.guess_line(name)['categories'], expected)


class Gifs(Base):
    def test_import_gif_with_still(self):
        try:
            data = sample_gif()
        except ImportError:
            self.skipTest('Pillow not installed')
        tok = self.st.put(data, 'gif', 'My New Place.gif')
        _, rows = self.state()
        stem = P.clean_gif_stem('My New Place.gif')
        self.assertEqual(stem, 'my-new-place')
        rows.append({'id': 'bg-' + stem, 'name': 'My new place', 'blurb': 'Test', 'file': '', 'poster': '', 'ambient': 'rain',
                     'src': 'staged:' + tok, 'thumbSrc': 'auto'})
        res = self.save(rows=rows)
        self.assertIn('web/ASCII/my-new-place.gif', res['changed'])
        self.assertIn('web/ASCII/thumbs/my-new-place.png', res['changed'])
        self.assertIn('web/js/features/sceneGifs.js', res['changed'])
        _h, parsed, _t = P.parse_scene_gifs(P.read_text(self.p.scene_gifs))
        self.assertEqual(parsed[-1], {'id': 'bg-my-new-place', 'name': 'My new place', 'blurb': 'Test', 'file': 'my-new-place.gif',
                                      'poster': 'my-new-place.png', 'ambient': 'rain'})
        from PIL import Image
        with Image.open(os.path.join(self.p.thumbs, 'my-new-place.png')) as im:
            self.assertEqual(im.size[0], 400)

    def test_still_from_browser_when_no_pillow(self):
        tok = self.st.put(tiny_gif(), 'gif', 'x.gif')
        png = b'\x89PNG\r\n\x1a\n' + b'0' * 20
        ttok = self.st.put(png, 'thumb', 'x.png')
        _, rows = self.state()
        rows.append({'id': 'bg-x', 'name': 'X', 'blurb': 'X', 'ambient': 'brown', 'src': 'staged:' + tok, 'thumbSrc': 'staged:' + ttok})
        real = P.make_thumb_pillow
        P.make_thumb_pillow = lambda b: None
        try:
            self.save(rows=rows)
        finally:
            P.make_thumb_pillow = real
        self.assertEqual(P.read_bytes(os.path.join(self.p.thumbs, 'x.png')), png)

    def test_quotes_and_order_survive(self):
        _, rows = self.state()
        rows[0]['blurb'] = "It's \\ fine"
        rows.reverse()
        self.save(rows=rows)
        _, again = self.state()
        self.assertEqual(again[-1]['blurb'], "It's \\ fine")
        self.assertEqual([r['id'] for r in again], [r['id'] for r in rows])

    def test_existing_ids_are_kept(self):
        _, rows = self.state()
        rows[0]['id'] = 'bg-renamed'
        rows[0]['file'] = 'other.gif'
        self.save(rows=rows)
        _, again = self.state()
        self.assertEqual(again[0]['id'], rows[0]['origId'])

    def test_remove_gif_goes_to_trash(self):
        _, rows = self.state()
        gone = rows.pop(0)
        res = self.save(rows=rows)
        if gone['gifExists']:
            self.assertIn('web/ASCII/' + gone['file'], res['trashed'])
        self.assertIn('web/ASCII/thumbs/' + gone['poster'], res['trashed'])

    def test_register_gif_on_disk(self):
        _, rows = self.state()
        stray = P.gif_state(self.p)['unregistered']
        if not stray:
            with open(os.path.join(self.p.ascii, 'lonely place.gif'), 'wb') as fh:
                fh.write(tiny_gif())
            stray = ['lonely place.gif']
        name = stray[0]
        rows.append({'id': 'bg-' + P.clean_gif_stem(name), 'name': 'Stray', 'blurb': 'Stray', 'file': name, 'ambient': 'ocean',
                     'src': 'disk', 'thumbSrc': 'auto'})
        self.save(rows=rows)
        self.assertNotIn(name, P.gif_state(self.p)['unregistered'])
        row = P.gif_state(self.p)['rows'][-1]
        self.assertEqual(row['file'], name)
        if P.has_pillow():
            self.assertTrue(row['thumbExists'])

    def test_bad_gif_id(self):
        _, rows = self.state()
        rows.append({'id': 'Bad Id', 'name': 'x', 'blurb': 'x', 'ambient': 'brown', 'src': 'staged:' + self.st.put(tiny_gif(), 'gif', 'a.gif')})
        with self.assertRaises(P.ImportError_):
            self.save(rows=rows)


class Inbox(Base):
    def test_auto_import(self):
        P.ensure_inbox(self.p)
        with open(os.path.join(self.p.inbox, 'commentary', 'when throw logo 3.wav'), 'wb') as fh:
            fh.write(sample_wav())
        with open(os.path.join(self.p.inbox, 'ascii', 'Rainy Tokyo.gif'), 'wb') as fh:
            fh.write(tiny_gif())
        logs = []
        res = P.auto_import(self.p, self.st, log=logs.append)
        self.assertIn('web/assets/audio/commentary/when_throw_logo_3.wav', res['changed'])
        self.assertIn('web/ASCII/rainy-tokyo.gif', res['changed'])
        cl = {l['id']: l for l in self.manifest()['commentary']['lines']}
        self.assertEqual(cl['when_throw_logo_3']['trigger'], 'release')
        self.assertEqual(cl['when_throw_logo_3']['categories'], ['logo'])
        row = P.gif_state(self.p)['rows'][-1]
        self.assertEqual((row['id'], row['ambient']), ('bg-rainy-tokyo', 'rain'))
        self.assertEqual(P.inbox_files(self.p), {'ascii': [], 'commentary': []}, 'imported files leave the inbox')
        self.assertTrue(os.listdir(os.path.join(self.p.inbox, '_done')))
        self.assertConsistent()
        again = P.auto_import(self.p, P.Staging(self.p), log=logs.append)
        self.assertEqual(again['changed'], [])

    def test_gitignore(self):
        added = P.ensure_gitignore(self.p)
        self.assertEqual(set(added), {'.resource-trash/', 'resource-inbox/', 'tools/resource_importer/.staging/'})
        self.assertEqual(P.ensure_gitignore(self.p), [])


class NodeSuite(unittest.TestCase):
    """the game's own audio tests on the real project (they read the manifest the importer writes)"""
    def test_node_audio_tests(self):
        node = shutil.which('node')
        if not node:
            self.skipTest('node not installed')
        files = [os.path.join('tools', 'basketball', f) for f in ('audio.director.test.mjs', 'commentaryLinks.test.mjs')]
        r = subprocess.run([node, '--test'] + files, cwd=REAL.root, capture_output=True, text=True, timeout=300)
        self.assertEqual(r.returncode, 0, r.stdout[-3000:] + r.stderr[-2000:])

    def test_model_js(self):
        node = shutil.which('node')
        if not node:
            self.skipTest('node not installed')
        r = subprocess.run([node, '--test', os.path.join(HERE, 'model.test.mjs')], capture_output=True, text=True, timeout=120)
        self.assertEqual(r.returncode, 0, r.stdout[-3000:] + r.stderr[-2000:])


if __name__ == '__main__':
    unittest.main(verbosity=2)
