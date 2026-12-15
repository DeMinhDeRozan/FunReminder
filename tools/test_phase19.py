#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""FunReminder Basketball V2 Phase 19: free movement, real dribbling, Space timing shots (Immersive 3D).

Same harness as tools/test_hoop_v2.py (local http.server over web/, POST /reminder and GET /check stubbed and
counted, headless Chrome through Playwright). No real API is ever called.
Run: python tools/test_phase19.py [scenario names]   ·   screenshots: tools/basketball/preview/phase19-shots/ (git-ignored)
"""
import json, math, os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import test_ban_hoop as T
import test_hoop_v2 as V
from playwright.sync_api import sync_playwright

ck, Stub, goto = T.ck, T.Stub, T.goto
SHOTS = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'basketball', 'preview', 'phase19-shots')
os.makedirs(SHOTS, exist_ok=True)


def into_3d(ctx, mode='free', **kw):
    stub = Stub(); page = V.new_page(ctx, stub, **kw); goto(page)
    V.pick_mode(page, mode)
    V.pick_view(page, '3d')
    page.wait_for_function("() => window.__hoop.court3d.shooterInfo().state === 'ready'", timeout=30000)
    page.wait_for_timeout(200)
    return stub, page


def hold(page, on=True):
    page.evaluate('(on) => window.__hoop.court3d.debug.hold(on)', on)


def adv(page, s):
    return page.evaluate('(s) => window.__hoop.court3d.debug.advance(s)', s)


def info(page):
    return page.evaluate('window.__hoop.court3d.playerInfo()')


def shot(page, **o):
    r = page.evaluate('(o) => window.__hoop.court3d.debug.shot(o)', o)
    if r is None: print('   [debug] no shot: state', page.evaluate('window.__hoop.state'), page.evaluate('window.__hoop.court3d.inputLog')[-3:])
    return r


def place(page, x, z, h=None):
    return page.evaluate('([x, z, h]) => window.__hoop.court3d.placePlayer(x, z, h === null ? undefined : h)', [x, z, h])


def until_aim(page, s=8.0):
    """advance the held loop until the ball is back in the hands (aim) or s seconds of game time; a made shot waits for
    the controller's celebration (a real-time timer) to reset the court"""
    t, waited = 0.0, 0
    while t < s and waited < 120:
        st = page.evaluate('[window.__hoop.state, window.__hoop.court3d.playerInfo().ready]')
        if st[1]: return True
        if st[0] == 'scored': page.wait_for_timeout(100); waited += 1; adv(page, 0.02); continue
        adv(page, 0.1); t += 0.1
    return False


def snap(page, name):
    page.evaluate('window.__hoop.court3d.redraw()')
    page.screenshot(path=os.path.join(SHOTS, name + '.png'))


def s_movement(ctx):
    print('\n(P19-1) movement: WASD camera-relative, diagonals normalised, Shift sprint, inertia, court bounds, real keys')
    stub, page = into_3d(ctx)
    c = 'window.__hoop.court3d'
    i0 = info(page)
    ck('the player stands on the selected spot (Free Throw) with the ball, dribbling', abs(i0['x'] - 4.224) < 1e-6 and abs(i0['z']) < 1e-6 and i0['hasBall']
       and i0['state'] == 'IDLE_DRIBBLE', i0)
    hold(page)
    page.evaluate(c + ".setMoveKeys(['w'])"); adv(page, 1.5); a = info(page)
    ck('W walks away from the camera (toward the basket here), ~1.6 m/s', a['x'] < i0['x'] - 1.2 and 1.4 < a['speed'] < 1.7 and a['state'] == 'WALK_DRIBBLE', a)
    place(page, 16, 0)
    page.evaluate(c + ".setMoveKeys(['w','shift'])"); adv(page, 0.2); b0 = info(page); adv(page, 1.2); b = info(page)
    ck('Shift sprints (speed rises smoothly to ~5 m/s, RUN_DRIBBLE)', b0['speed'] < b['speed'] and b['speed'] > 4.0 and b['state'] == 'RUN_DRIBBLE', [b0['speed'], b['speed'], b['state']])
    place(page, 8, 0)
    page.evaluate(c + ".setMoveKeys(['w','d'])"); adv(page, 2.0); d = info(page)
    ck('diagonal W+D: no speed advantage (walk speed)', d['speed'] < 1.65, d['speed'])
    page.evaluate(c + ".setMoveKeys([])"); adv(page, 0.15); e = info(page); adv(page, 1.5); f = info(page)
    ck('keys up: the body slows with inertia, then stands (IDLE_DRIBBLE)', 0 < e['speed'] < d['speed'] and f['speed'] == 0 and f['state'] == 'IDLE_DRIBBLE', [e['speed'], f['speed'], f['state']])
    place(page, 25.5, 7.0)
    page.evaluate(c + ".setMoveKeys(['s','shift'])"); adv(page, 2.0); g = info(page)
    ck('the court lines bound the feet (no running out of the court)', g['x'] <= 26.424 - 0.35 + 1e-6 and abs(g['z']) <= 7.5 - 0.35 + 1e-6, g)
    page.evaluate(c + ".setMoveKeys([])"); adv(page, 1.0)
    # real keyboard: keys reach the game only while it is active; the page never scrolls
    hold(page, False)
    place(page, 6, 0)
    page.click('#hoopCanvas3d', position={'x': 50, 'y': 50})
    y0 = page.evaluate('window.scrollY')
    page.keyboard.down('KeyW'); page.wait_for_timeout(600); h = info(page); page.keyboard.up('KeyW')
    page.keyboard.press('ArrowDown')
    ck('real W key moves the player while the game view is active', h['x'] < 5.85 and 'w' in h['keys'], h)
    page.wait_for_timeout(500)
    ck('arrows / W never scroll the page', page.evaluate('window.scrollY') == y0)
    # Let the previous real W press coast to a stop before testing chat input.
    page.wait_for_function("() => window.__hoop.court3d.playerInfo().speed === 0", timeout=5000)
    page.focus('#userInput')
    held_keys = []
    for key in ('KeyW', 'KeyA'):
        page.keyboard.down(key)
        held_keys.extend(info(page)['keys'])
        page.keyboard.up(key)
    ck('typing in the chat box: the keys stay text, the player does not move',
       page.input_value('#userInput').endswith('wa') and info(page)['speed'] < 0.05 and not held_keys, held_keys)
    page.fill('#userInput', '')
    ck('no unexpected console errors (P19-1)', not V.errors(page), V.errors(page)[:3])
    page.close()


def s_dribble(ctx):
    print('\n(P19-2) dribbling on the real rig: the ball touches the floor and comes back to the hand, hand changes, no clipping')
    stub, page = into_3d(ctx)
    c = 'window.__hoop.court3d'
    hold(page); place(page, 7, 0)
    ys, hands, minY, maxY, gap = [], set(), 9, 0, 0
    page.evaluate(c + ".setMoveKeys(['w'])")
    for k in range(240):
        # At 60 Hz the turn at floor contact can fall between samples. Subdivide
        # only near the floor, keeping the same four seconds and height limits.
        steps = 4 if ys and ys[-1] < 0.30 else 1
        for _ in range(steps):
            adv(page, 1 / (60 * steps))
            si = page.evaluate(c + '.shooterInfo()')
            minY = min(minY, si['ball']['y'])
        y = si['ball']['y']; ys.append(y); maxY = max(maxY, y)
        hands.add(si['dribble']['side'])
        hr, hl, b = si['handR'], si['handL'], si['ball']
        dh = min(math.dist([hr['x'], hr['y'], hr['z']], [b['x'], b['y'], b['z']]), math.dist([hl['x'], hl['y'], hl['z']], [b['x'], b['y'], b['z']]))
        if y > 0.85: gap = max(gap, dh)
        if k == 60: snap(page, 'p19_walk_dribble')
    ck('the ball reaches the floor (%.3f m) and the hand height (%.2f m)' % (minY, maxY), minY < 0.135 and maxY > 0.85)
    ck('near the top of the bounce the ball is in a hand (max %.2f m wrist-to-centre; the palm on top of the ball adds ~0.15 m)' % gap, gap < 0.33, gap)
    page.evaluate(c + ".setMoveKeys(['w','shift'])"); adv(page, 1.0); snap(page, 'p19_run_dribble')
    # sharp turns: a crossover (hand change)
    for k in range(10):
        page.evaluate(c + ".setMoveKeys(['a','shift'])" if k % 2 == 0 else c + ".setMoveKeys(['d','shift'])"); adv(page, 0.6)
        hands.add(page.evaluate(c + '.shooterInfo()')['dribble']['side'])
    ck('hand changes happen (both hands dribbled): %s' % sorted(hands), hands == {'L', 'R'})
    page.evaluate(c + ".setMoveKeys([])"); adv(page, 1.5); snap(page, 'p19_idle_dribble')
    ck('no unexpected console errors (P19-2)', not V.errors(page), V.errors(page)[:3])
    page.close()


def s_camera(ctx):
    print('\n(P19-3) camera: follows the player; free camera only in fullscreen (arrows, Q/E, R); never moves the player')
    stub, page = into_3d(ctx)
    c = 'window.__hoop.court3d'
    hold(page)
    e0 = page.evaluate(c + '.freeView.eye'); i0 = info(page)
    page.evaluate(c + ".setMoveKeys(['w'])"); adv(page, 1.0); page.evaluate(c + ".setMoveKeys([])"); adv(page, 1.2)
    e1 = page.evaluate(c + '.freeView.eye'); i1 = info(page)
    ck('follow camera: the eye moved by the player\'s displacement', abs((e1['x'] - e0['x']) - (i1['x'] - i0['x'])) < 0.02 and abs((e1['z'] - e0['z']) - (i1['z'] - i0['z'])) < 0.02,
       [e0, e1, i0['x'], i1['x']])
    hold(page, False)
    page.click('#hoopCanvas3d', position={'x': 50, 'y': 50})
    page.keyboard.down('ArrowLeft'); page.wait_for_timeout(300); page.keyboard.up('ArrowLeft'); page.wait_for_timeout(300)
    ck('not fullscreen: the arrows do not move the camera', page.evaluate(c + '.cameraMode')['mode'] == 'follow')
    page.click('#hoopFullscreen'); page.wait_for_timeout(500)
    cm = page.evaluate(c + '.cameraMode')
    ck('fullscreen: free camera controls on (desktop)', cm['fullscreen'] and cm['freeView'], cm)
    ip = info(page); f0 = page.evaluate(c + '.freeView.eye')
    page.keyboard.down('ArrowLeft'); page.wait_for_timeout(400); page.keyboard.up('ArrowLeft'); page.wait_for_timeout(400)
    f1 = page.evaluate(c + '.freeView'); ip2 = info(page)
    ck('arrows translate the camera (free mode) and never move the player', math.dist([f0['x'], f0['z']], [f1['eye']['x'], f1['eye']['z']]) > 0.5 and f1['mode'] == 'free'
       and abs(ip2['x'] - ip['x']) < 1e-6 and abs(ip2['z'] - ip['z']) < 1e-6, [f0, f1])
    page.keyboard.down('KeyE'); page.wait_for_timeout(300); page.keyboard.up('KeyE'); page.wait_for_timeout(300)
    ck('E climbs', page.evaluate(c + '.freeView.eye')['y'] > f1['eye']['y'] + 0.2)
    page.keyboard.press('KeyR'); page.wait_for_timeout(100)
    ck('R resets: behind the player, following again', page.evaluate(c + '.cameraMode')['mode'] == 'follow')
    snap(page, 'p19_fullscreen_follow')
    page.click('#hoopFullscreen'); page.wait_for_timeout(400)
    ck('fullscreen exit: free controls off', not page.evaluate(c + '.cameraMode')['fullscreen'])
    ck('no unexpected console errors (P19-3)', not V.errors(page), V.errors(page)[:3])
    page.close()


def s_shoot_anywhere(ctx):
    print('\n(P19-4) shooting from anywhere: zones from the takeoff, Form F / clips, real hand release, ball back to the player')
    stub, page = into_3d(ctx)
    c = 'window.__hoop.court3d'
    hold(page)
    cases = [('ft', 4.224, 0.0, 'free_throw', 'formF'), ('paint', 1.6, 1.2, 'two', 'formF'), ('elbow', 4.2, -2.4, 'two', 'formF'),
             ('wing3', 5.0, 5.2, 'three', 'formF'), ('corner3', 0.2, -6.9, 'three', 'formF'), ('deep3', 8.6, 0.6, 'three', 'formF'),
             ('logo', 12.4, 0.0, 'logo', 'clip'), ('far', 20.0, 1.0, 'full_court', 'clip')]
    for name, x, z, cat, anim in cases:
        until_aim(page)
        place(page, x, z); adv(page, 0.4)
        prev = V.last_rel(page)
        a = shot(page, offsetMs=0)
        ok = a is not None
        if not ok: print('   [debug] state', page.evaluate('window.__hoop.state'), page.evaluate('window.__hoop.court3d.inputLog')[-4:])
        ck('%s (%.1f, %.1f): %s, %s, released from the hand (%.2f m up)' % (name, x, z, a and a['category'], a and a['anim'], a and a['point'] and a['point']['y'] or 0),
           ok and a['category'] == cat and a['anim'] == anim and a['fired'] and a['point']['y'] > 1.6, a and {k: a[k] for k in ('category', 'anim', 'point', 'zoneId', 'windowMs')})
        if name in ('ft', 'wing3', 'logo'): snap(page, 'p19_release_' + name)
        for k in range(120):
            r = page.evaluate('window.__hoop.lastResult')
            if r and r['releaseId'] != prev: break
            adv(page, 0.1)
        r = page.evaluate('window.__hoop.lastResult')
        if name in ('ft', 'paint', 'elbow', 'wing3', 'corner3'):
            ck('%s: a perfect release is a make (%s)' % (name, r and r['kind']), r and r['made'], r)
        if name == 'ft':
            ck('free throw counts on the Free Throw stats row (zone id ft)', r and r['positionId'] == 'ft', r and r['positionId'])
        if name == 'wing3':
            ck('wing three: 3 points, zone id %s' % (r and r['positionId']), r and r['points'] == 3 and r['positionId'] == 'three_wing_left', r)
        pi = info(page)
        until_aim(page)
        pj = info(page)
        ck('%s: the ball came back to the player where he is (no teleport to the spot)' % name, math.dist([pi['x'], pi['z']], [pj['x'], pj['z']]) < 0.5
           and not (abs(pj['x'] - 4.224) < 1e-3 and abs(pj['z']) < 1e-3 and name != 'ft'), [pi, pj])
    ck('no unexpected console errors (P19-4)', not V.errors(page), V.errors(page)[:3])
    page.close()


def s_timing(ctx):
    print('\n(P19-5) timing meter: feedback, window by distance, errors become misses, overcharge, the meter setting')
    stub, page = into_3d(ctx)
    c = 'window.__hoop.court3d'
    hold(page)
    res = {}
    for off in (0, -400, 400, -120, 120):
        until_aim(page); place(page, 4.224, 0); adv(page, 0.4)
        prev = V.last_rel(page)
        a = shot(page, offsetMs=off)
        for k in range(120):
            r = page.evaluate('window.__hoop.lastResult')
            if r and r['releaseId'] != prev: break
            adv(page, 0.1)
        res[off] = (a['ev']['id'], page.evaluate('window.__hoop.lastResult')['made'], a['error'])
    ck('feedback: 0 ms Excellent, -400 Very Early, +400 Very Late, ±120 slightly / early-late', res[0][0] == 'excellent' and res[-400][0] == 'very_early' and res[400][0] == 'very_late'
       and res[-120][0] in ('slightly_early', 'early') and res[120][0] in ('slightly_late', 'late'), {k: v[0] for k, v in res.items()})
    ck('physics decides: perfect made, very early / very late missed', res[0][1] and not res[-400][1] and not res[400][1], {k: v[1] for k, v in res.items()})
    ck('early = flatter / shorter, late = higher / longer (continuous error)', res[-400][2]['angleDeg'] < 0 < res[400][2]['angleDeg'] and res[-400][2]['along'] < 0 < res[400][2]['along'])
    # window shrinks with distance
    wins = []
    for x, z in ((1.6, 0), (4.224, 0), (5.2, 2.0), (6.9, 1.0), (9.0, 0), (12.4, 0)):
        until_aim(page); place(page, x, z); adv(page, 0.3)
        page.evaluate(c + '.pressShot(0)'); a = page.evaluate(c + '.attempt'); wins.append(round(a['windowMs'], 1)); page.evaluate(c + ".cancelShot('t')")
    ck('the green window narrows with distance: %s ms' % wins, all(wins[i] > wins[i + 1] for i in range(len(wins) - 1)), wins)
    # overcharge
    until_aim(page); place(page, 4.224, 0); adv(page, 0.3)
    a = shot(page, overcharge=True)
    ck('holding past the top: overcharged, released late', a['ev']['overcharged'] and a['ev']['id'] == 'very_late', a['ev'])
    until_aim(page)
    # the meter on screen
    hold(page, False); page.click('#hoopCanvas3d', position={'x': 50, 'y': 50})
    page.keyboard.down('Space'); page.wait_for_timeout(300)
    m = page.evaluate(c + '.meter'); st = page.evaluate('window.__hoop.state')
    snap(page, 'p19_meter_rising')
    page.wait_for_timeout(420); page.keyboard.up('Space'); page.wait_for_timeout(60)
    m2 = page.evaluate(c + '.meter')
    if not m2['feedback']: print('   [debug] after Space up:', page.evaluate(c + '.inputLog')[-4:], page.evaluate('window.__hoop.state'))
    ck('real Space: the meter rises while held (state drag), the feedback shows on release', st == 'drag' and m['visible'] and 0.05 < m['fill'] < 0.7 and m2['feedback'], [st, m, m2])
    page.wait_for_timeout(4000)
    hold(page)
    until_aim(page)
    page.evaluate(c + '.setPowerMeter(false)')
    page.evaluate(c + '.pressShot(0)'); adv(page, 0.3)
    m3 = page.evaluate(c + '.meter')
    ck('"Show Shot Power Meter" off: no bar, same timing', not m3['visible'] and m3['enabled'] is False and m3['shown'], m3)
    page.evaluate(c + ".cancelShot('t')"); page.evaluate(c + '.setPowerMeter(true)')
    # Esc cancels before the release
    until_aim(page); page.evaluate(c + '.pressShot(0)'); adv(page, 0.3)
    n0 = page.evaluate('window.__hoop.court3d.cancels'); rel0 = page.evaluate(c + '.releaseId')
    hold(page, False); page.keyboard.press('Escape'); page.wait_for_timeout(100)
    ck('Esc before the release cancels: nothing released, the ball stays in the hands', page.evaluate('window.__hoop.court3d.cancels') == n0 + 1
       and page.evaluate(c + '.releaseId') == rel0 and page.evaluate('window.__hoop.state') == 'aim')
    ck('no unexpected console errors (P19-5)', not V.errors(page), V.errors(page)[:3])
    page.close()


def s_fadeaway(ctx):
    print('\n(P19-6) the fadeaway: no pause; brake only when running; jump before the turn ends; release facing the rim; drifts back')
    stub, page = into_3d(ctx)
    c = 'window.__hoop.court3d'
    hold(page)
    page.focus('#hoopStage')
    page.keyboard.press('g')
    assert page.evaluate(c + '.shotStyle.chosen') == 'normal'
    out = {}
    for gait, keys, start in (('standing', [], (4.6, 2.4, math.atan2(4.6, 2.4))), ('walking', ['s'], (6.5, 2.4, None)), ('running', ['s', 'shift'], (2.6, 1.6, None))):
        until_aim(page); place(page, *start)
        page.evaluate(c + '.setMoveKeys(%s)' % json.dumps(keys)); adv(page, 1.0); page.evaluate(c + '.setMoveKeys([])')
        sp = info(page)['speed']
        page.keyboard.down('n')
        page.evaluate(c + '.pressShot(0)')
        page.keyboard.up('n')
        a0 = page.evaluate(c + '.attempt')
        if a0 is None: print('   [debug] no press:', page.evaluate('window.__hoop.state'), info(page), page.evaluate(c + '.inputLog')[-3:])
        heads, ys, states, poss = [], [], [], []
        for k in range(150):
            adv(page, 1 / 60)
            at = page.evaluate(c + '.attempt')
            if at and not at['ev'] and at['t'] >= at['tIdeal']: page.evaluate(c + '.releaseShot()') if False else None
            if at and not at['ev'] and abs(at['t'] - at['tIdeal']) < 0.009: page.evaluate('() => {}')
            pi = info(page); si = page.evaluate(c + '.shooterInfo()')
            heads.append(si['group']['heading']); ys.append(si['hips']['y']); states.append(pi['state']); poss.append((pi['x'], pi['z']))
            if gait == 'standing' and k in (8, 20, 30, 40, 50): snap(page, 'p19_fade_%s_%02d' % (gait, k))
            if gait == 'running' and k in (6, 14, 24, 34, 46, 56): snap(page, 'p19_fade_%s_%02d' % (gait, k))
        f = a0['fade']
        out[gait] = (sp, f, heads, ys, states)
        # the turn never stops between its start and its end (no hold), and the jump starts before the turn ends
        dh = [abs(math.atan2(math.sin(heads[i + 1] - heads[i]), math.cos(heads[i + 1] - heads[i]))) for i in range(len(heads) - 1)]
        i0, i1 = int(f['turnStart'] * 60) + 2, int(f['turnEnd'] * 60) - 3
        stall = min(dh[i0:i1]) if i1 > i0 else 0
        ck('%s (%.1f m/s): brake %.0f ms, the turn never pauses (min %.2f deg/frame), takeoff %.2f s < turn end %.2f s' % (gait, sp, f['brake'] * 1000, math.degrees(stall), f['takeoff'], f['turnEnd']),
           stall > math.radians(0.4) and f['takeoff'] < f['turnEnd'] and ((gait == 'running') == (f['brake'] > 0)) and (gait != 'running' or 0.1 <= f['brake'] <= 0.25),
           [gait, f])
        st = [s for i, s in enumerate(states) if i == 0 or states[i - 1] != s]
        ck('%s: state order %s' % (gait, ' > '.join(st[:8])), 'TURNAROUND' in st and 'TAKEOFF' in st and st.index('TURNAROUND') < st.index('TAKEOFF'), st)
        page.evaluate(c + ".cancelShot('t')"); adv(page, 0.5)
    # a timed fadeaway: released facing the basket, travels back, and the physics decides
    until_aim(page); place(page, 4.8, 2.6); adv(page, 0.3)
    page.keyboard.down('m')
    a = shot(page, offsetMs=0)
    page.keyboard.up('m')
    assert a['anim'] == 'fadeaway' and a['turn']['amount'] == 0
    p0 = info(page)
    gh = page.evaluate(c + '.shooterInfo()')['group']['heading']; toB = math.atan2(-p0['x'], -p0['z'])
    face = abs(math.degrees(math.atan2(math.sin(gh - toB), math.cos(gh - toB))))
    ck('fadeaway release facing the basket (%.0f deg off), from the hand (%.2f m)' % (face, a['point']['y']), face < 25 and a['point']['y'] > 1.9, a)
    ck('the body moved back from the basket between takeoff and release', math.hypot(a['point']['x'], a['point']['z']) > math.hypot(a['takeoff']['x'], a['takeoff']['z']) - 0.4, [a['takeoff'], a['point']])
    ck('no unexpected console errors (P19-6)', not V.errors(page), V.errors(page)[:3])
    page.close()


def s_modes(ctx):
    print('\n(P19-7) modes and regressions: Reminder make posts once, Challenge 10, Moving Hoop, reduced motion, prank, Classic')
    stub, page = into_3d(ctx, mode='reminder')
    c = 'window.__hoop.court3d'
    V.arm(page)
    hold(page)
    prev = V.last_rel(page)
    a = shot(page, offsetMs=0)
    for k in range(150):
        r = page.evaluate('window.__hoop.lastResult')
        if r and r['releaseId'] != prev: break
        adv(page, 0.1)
    hold(page, False); page.wait_for_timeout(3800)
    r = page.evaluate('window.__hoop.lastResult')
    ck('Reminder mode: a timed make sends exactly 1 POST with the armed text', r['made'] and len(stub.prompts) == 1 and stub.prompts[0].get('task_input') == V.TEXT, [r['kind'], len(stub.prompts)])
    V.pick_mode(page, 'challenge'); page.wait_for_timeout(200)
    hold(page)
    n = 0
    for k in range(3):
        until_aim(page); prev = V.last_rel(page); shot(page, offsetMs=0)
        for j in range(120):
            rr = page.evaluate('window.__hoop.lastResult')
            if rr and rr['releaseId'] != prev: n += 1; break
            adv(page, 0.1)
    hold(page, False)
    ck('Challenge 10: three timed attempts counted', page.evaluate('window.__hoop.round') and page.evaluate('window.__hoop.round.attempts') >= 3 if page.evaluate('!!window.__hoop.round') else n == 3,
       page.evaluate('window.__hoop.round'))
    V.pick_mode(page, 'moving'); page.wait_for_timeout(300)
    hold(page); until_aim(page); prev = V.last_rel(page); a = shot(page, offsetMs=0)
    for j in range(120):
        rr = page.evaluate('window.__hoop.lastResult')
        if rr and rr['releaseId'] != prev: break
        adv(page, 0.1)
    ck('Moving Hoop: a perfect timed shot leads the moving basket and goes in', page.evaluate('window.__hoop.lastResult')['made'], page.evaluate('window.__hoop.lastResult'))
    hold(page, False)
    V.pick_mode(page, 'free'); page.wait_for_timeout(300)
    hold(page); until_aim(page); hold(page, False)
    prev = V.last_rel(page); page.click('#hoopShoot'); r = V.wait_result(page, prev, 15000)
    ck('Shoot for me (auto, perfect timing): made, assisted', r['made'] and page.evaluate('window.__hoop.lastAssisted') is not False, r)
    page.wait_for_timeout(2500)
    # left click does not shoot
    rel = page.evaluate(c + '.releaseId'); page.mouse.click(640, 450); page.wait_for_timeout(500)
    ck('left mouse button no longer shoots', page.evaluate(c + '.releaseId') == rel and page.evaluate('window.__hoop.state') in ('aim', 'return'))
    V.pick_view(page, 'classic')
    prev = V.last_rel(page); V.perfect(page); r = V.wait_result(page, prev)
    ck('Classic 2D still plays (pull shot) after Phase 19 3D', r['made'])
    ck('no unexpected console errors (P19-7)', not V.errors(page), V.errors(page)[:3])
    page.close()


def s_reduced_touch(ctx):
    print('\n(P19-8) reduced motion and touch screens')
    stub, page = into_3d(ctx, reduced=True)
    c = 'window.__hoop.court3d'
    rel = page.evaluate(c + '.releaseId')
    page.click('#hoopCanvas3d', position={'x': 50, 'y': 50}); page.keyboard.press('Space'); page.wait_for_timeout(200)
    ck('reduced motion: Space does not start a shot, the status says why', page.evaluate(c + '.releaseId') == rel and page.evaluate(c + '.attempt') is None
       and 'reduced' in page.inner_text('#hoopStatus').lower(), page.inner_text('#hoopStatus'))
    page.close()
    ctx2 = ctx.browser.new_context(viewport={'width': 412, 'height': 860}, has_touch=True, is_mobile=True, device_scale_factor=2)
    try:
        stub = Stub(); page = V.new_page(ctx2, stub); goto(page)
        V.pick_mode(page, 'free'); V.pick_view(page, '3d')
        page.wait_for_function("() => window.__hoop.court3d.shooterInfo().state === 'ready'", timeout=30000)
        page.wait_for_timeout(300)
        tc = page.evaluate(c + '.touchControls')
        ck('touch: stick and Shoot button shown', tc['shown'], tc)
        snap(page, 'p19_touch')
        box = page.locator('#hoopShootBtn').bounding_box()
        rel = page.evaluate(c + '.releaseId')
        page.dispatch_event('#hoopShootBtn', 'pointerdown', {'pointerId': 7, 'pointerType': 'touch', 'isPrimary': True, 'clientX': box['x'] + 20, 'clientY': box['y'] + 20})
        page.wait_for_timeout(250)
        st = page.evaluate('window.__hoop.state')
        page.wait_for_timeout(330)
        page.dispatch_event('#hoopShootBtn', 'pointerup', {'pointerId': 7, 'pointerType': 'touch', 'isPrimary': True, 'clientX': box['x'] + 20, 'clientY': box['y'] + 20})
        page.wait_for_timeout(1500)
        ck('touch Shoot: hold = the meter rises, let go = the shot goes', st == 'drag' and page.evaluate(c + '.releaseId') != rel, [st])
        ck('no unexpected console errors (P19-8 touch)', not V.errors(page), V.errors(page)[:3])
        page.close()
    finally:
        ctx2.close()


def s_perf(ctx):
    print('\n(P19-9) performance: one loop, frame times while dribbling and shooting')
    stub, page = into_3d(ctx)
    c = 'window.__hoop.court3d'
    page.evaluate(c + '.resetFrameStats()')
    page.evaluate(c + ".setMoveKeys(['w','shift'])"); page.wait_for_timeout(1500); page.evaluate(c + ".setMoveKeys(['d'])"); page.wait_for_timeout(1500)
    page.evaluate(c + ".setMoveKeys([])")
    p = page.evaluate(c + '.perf()')
    ck('one animation loop while moving (looping, %d frames counted, median %.1f ms: headless software GL, not a real GPU)' % (p['frames'], p['medianMs']), page.evaluate(c + '.looping') and p['frames'] >= 10, p)
    t = page.evaluate('''() => { const r = window.__hoop.court3d.playerRig, t0 = performance.now();
        for (let i = 0; i < 120; i++) r.locomotion(1 / 60, { x: 7, z: 0, heading: 1, speed: 3, hasBall: true });
        return (performance.now() - t0) / 120; }''')
    ck('the procedural rig costs %.2f ms of CPU per frame (dribble + IK)' % t, t < 4, t)
    page.close()


ALL = [s_movement, s_dribble, s_camera, s_shoot_anywhere, s_timing, s_fadeaway, s_modes, s_reduced_touch, s_perf]


def main():
    only = set(sys.argv[1:])
    srv = T.serve()
    with sync_playwright() as pw:
        br = pw.chromium.launch(channel='chrome', args=['--disable-dev-shm-usage'])
        for fn in ALL:
            if only and fn.__name__ not in only:
                continue
            ctx = br.new_context(viewport={'width': 1280, 'height': 900})
            try:
                fn(ctx)
            except Exception as e:
                import traceback
                traceback.print_exc()
                ck('%s crashed' % fn.__name__, False, repr(e)[:300])
            ctx.close()
        br.close()
    srv.shutdown()
    print('\n================ %d passed, %d failed ================' % (len(T.PASS), len(T.FAIL)))
    for f in T.FAIL:
        print('  FAILED: ' + f)
    sys.exit(1 if T.FAIL else 0)


if __name__ == '__main__':
    main()
