"""The shot manifest (tools/basketball/shots.json) and everything that reads it.

    python -B -m unittest tools.basketball.test_shot_manifest -v        (from the repo root)
    python -B tools/basketball/test_shot_manifest.py -v

Standard library only; no Blender, no browser. Pins down:
  - the manifest is valid and the generated blocks in shooterMotion.js / shooter3d.js are in sync with it;
  - the builders take every clip / path / budget / credit value from it, equal to the Phase 17 values they had
    hard-coded before the manifest (so the next GLB build is byte-for-byte the same recipe);
  - the served shooter.glb agrees with it (clips, category table, style variants, frames, Release frames);
  - the validator refuses the mistakes that would break the game (duplicate clip, a category played twice, a style
    without a fallback, a style without a label or a source, Release outside the clip).
"""
import copy
import os
import sys
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(ROOT, 'tools'))
import shot_manifest as SM          # noqa: E402
import build_shooter_glb as B       # noqa: E402
import build_fadeaway_v9 as V9      # noqa: E402


class Manifest(unittest.TestCase):
    def setUp(self):
        self.m = SM.load()

    def test_valid_and_generated_code_in_sync(self):
        self.assertEqual(SM.validate(self.m), [])
        self.assertEqual(SM.out_of_sync(self.m), [], 'run: python tools/basketball/shot_manifest.py --write')

    def test_builders_read_it_with_the_phase17_values(self):
        self.assertEqual(B.SHOTS, ['FreeThrow', 'TwoPointer', 'ThreePointer', 'Logo', 'FullCourt'])
        self.assertEqual(B.CATEGORY_CLIP, {'free_throw': 'FreeThrow', 'two': 'TwoPointer', 'three': 'ThreePointer',
                                           'logo': 'Logo', 'full_court': 'FullCourt'})
        self.assertEqual(B.FADEAWAY, 'Turnaround_TwoHand')
        self.assertEqual(B.VARIANTS, {'fadeaway': {'clip': 'Turnaround_TwoHand', 'categories': ['two', 'three']}})
        self.assertEqual(B.BUDGET, int(2.5 * 1024 * 1024))
        rel = lambda p: os.path.relpath(p, ROOT).replace(os.sep, '/')
        self.assertEqual(rel(B.BLEND), 'design/basketball/basketball_shots_v5.blend')
        self.assertEqual(rel(B.TURNAROUND), 'design/basketball/turnaround_two_hand.blend')
        self.assertEqual(rel(B.APPROVED_HTML), 'design/basketball/turnaround-two-hand.html')
        self.assertEqual(rel(B.FIXTURE), 'tools/basketball/fixtures/turnaround_reference.json')
        self.assertEqual(rel(B.OUT), 'web/assets/models/basketball/shooter.glb')
        self.assertEqual(B.CREDIT, {
            'title': 'Man Player', 'author': 'RiverofCreative', 'license': 'CC BY 4.0',
            'licenseUrl': 'https://creativecommons.org/licenses/by/4.0/',
            'source': 'https://sketchfab.com/3d-models/man-player-4c7133dbb06e4136891d59231372d818',
            'changes': 're-posed, five basketball shot animations added (FreeThrow, TwoPointer, ThreePointer, Logo, FullCourt) '
                       'and a two-hand turnaround fadeaway (Turnaround_TwoHand); '
                       'preview ball removed, textures resized, data quantised; FunReminder tools/build_shooter_glb.py'})
        self.assertEqual(V9.CLIP, 'Turnaround_TwoHand')
        self.assertEqual(V9.SRC_REL, 'design/basketball/shooter_v8.glb')
        self.assertEqual(rel(V9.OUT), 'web/assets/models/basketball/shooter.glb')
        self.assertEqual(rel(V9.REPORT), 'tools/basketball/fixtures/fadeaway_v9_report.json')
        self.assertEqual(V9.CONFIG, {'segment': [47, 62], 'extraFrames': 10,
                                     'headBones': ['CC_Base_Head_038', 'CC_Base_NeckTwist01_036'], 'headWindow': [56, 86],
                                     'headRadius': 6, 'headSigma': 2.5, 'headTaper': 5, 'headPasses': 2,
                                     'footTarget': 0.0, 'liftRadius': 3, 'liftSigma': 1.2})

    def test_blender_exporter_reads_the_manifest(self):
        src = open(os.path.join(ROOT, 'tools', 'blender', 'export_shooter_v5.py'), encoding='utf-8').read()
        self.assertIn("'shots.json'", src)
        self.assertNotIn("SHOTS = ['FreeThrow'", src)

    def test_served_glb_matches_the_manifest(self):
        j, _ = B.read_glb(B.OUT)
        sh = j['scenes'][0]['extras']['shooter']
        self.assertEqual(sorted(a['name'] for a in j['animations']), sorted(s['clip'] for s in self.m['shots']))
        self.assertEqual(sh['categoryClip'], SM.category_clip(self.m))
        self.assertEqual(sh['variants'], SM.variants(self.m))
        for s in self.m['shots']:
            c = sh['clips'][s['clip']]
            self.assertEqual((c['frames'], c['releaseFrame']), (s['expect']['frames'], s['expect']['releaseFrame']), s['clip'])
            if s['style'] != 'normal':
                self.assertEqual((c['variant'], c['categories']), (s['style'], s['categories']), s['clip'])
        self.assertLessEqual(os.path.getsize(B.OUT), self.m['asset']['budgetBytes'])

    def test_default_build_source_is_present(self):
        # the default (current) build only needs each style clip's committed 'glb' source; the legacy --from-blend
        # inputs (rig.blend, a style's blend / approvedPreview) are local only (.gitignore) and not required here
        for s in self.m['shots']:
            if s.get('glb'):
                self.assertTrue(os.path.exists(SM.path(s['glb'])), '%s.glb: %s' % (s['clip'], s['glb']))

    def test_validator_refuses_what_would_break_the_game(self):
        def errs(change):
            m = copy.deepcopy(self.m); change(m); return SM.validate(m)
        self.assertTrue(errs(lambda m: m['shots'].append(copy.deepcopy(m['shots'][0]))))                 # clip twice
        self.assertTrue(errs(lambda m: m['shots'][1]['categories'].append('free_throw')))               # category twice
        self.assertTrue(errs(lambda m: m['shots'][5]['categories'].append('dunk')))                     # no fallback
        self.assertTrue(errs(lambda m: m['shots'][5].pop('label')))                                     # no button text
        self.assertTrue(errs(lambda m: (m['shots'][5].pop('glb'), m['shots'][5].pop('blend'))))         # no source
        self.assertTrue(errs(lambda m: m['shots'][0]['expect'].update(releaseFrame=99)))                # Release outside
        self.assertTrue(errs(lambda m: m['shots'][5].update(timing='later')))                           # unknown timing
        self.assertTrue(errs(lambda m: m['asset'].update(urlVersion='7')))
        # a new style that does fit (a second optional style on the same categories) is accepted as data
        def add_style(m):
            m['shots'].append({'clip': 'Leaner_OneHand', 'style': 'leaner', 'label': 'Leaner', 'timing': 'windup',
                               'categories': ['two'], 'glb': 'design/basketball/leaner.glb',
                               'expect': {'frames': 90, 'releaseFrame': 40}})
        self.assertEqual(errs(add_style), [])


if __name__ == '__main__':
    unittest.main()
