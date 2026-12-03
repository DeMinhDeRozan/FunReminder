#!/usr/bin/env python3
"""FunReminder: the live HTML backgrounds (Paris, Dubai, Sydney) in web/ASCII/.

Serve a copy of web/ under /1/ and point BASE at it, e.g. from a folder holding web/ as 1/:
    python3 -m http.server 8765        (then)   python3 tools/test_frames.py
Three.js is served from a local copy (npm i three@0.170.0, set THREE below) instead of the CDN;
every other off-site request is aborted, so the app's own GET /check poll logs "Failed to fetch"
(expected). 30 checks.
"""
import time, json, sys
from playwright.sync_api import sync_playwright
BASE='http://localhost:8765/1/'
CDN='https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.js'
THREE='/home/claude/three/node_modules/three/build/three.module.js'
IDS={'bg-frame-paris':'ParisNight','bg-frame-dubai':'DubaiNight','bg-frame-sydney':'SydneyOpera'}
results=[]
def ok(name,cond,info=''):
    results.append((bool(cond),name,info)); print(('PASS' if cond else 'FAIL'),name,info)

def ctx_new(b, cdn=True, w=1280, h=800):
    c=b.new_context(viewport={'width':w,'height':h}, service_workers='block')
    reqs=[]; errs=[]
    def route_ext(r):
        u=r.request.url
        if u==CDN and cdn: return r.fulfill(path=THREE, content_type='text/javascript', headers={'Access-Control-Allow-Origin':'*'})
        return r.abort()
    c.route(lambda u: not u.startswith('http://localhost:8765'), route_ext)
    c.on('request', lambda r: reqs.append(r.url))
    pg=c.new_page()
    pg.on('console', lambda m: errs.append(m.text) if m.type=='error' else None)
    pg.on('pageerror', lambda e: errs.append('PAGEERROR '+str(e)))
    return c,pg,reqs,errs

def boot(pg):
    pg.goto(BASE, wait_until='domcontentloaded'); pg.wait_for_selector('body.fr-ready', timeout=30000); time.sleep(0.5)

with sync_playwright() as p:
    b=p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--use-angle=swiftshader','--enable-unsafe-swiftshader','--ignore-gpu-blocklist'])
    c,pg,reqs,errs=ctx_new(b); boot(pg)
    # --- picker
    n0=len(reqs)
    pg.evaluate("FR.openPanel('settings')"); time.sleep(1.5)
    cards={i: pg.evaluate(f"(()=>{{const t=document.querySelector('.fr-scene-thumb-{i}');if(!t)return null;const img=t.querySelector('img');return {{img:img&&img.getAttribute('src'),lazy:img&&img.loading,iframe:!!t.querySelector('iframe'),name:t.parentElement.textContent}}}})()") for i in IDS}
    for i,v in cards.items(): ok(f'picker card {i}', v and v['img'] and v['img'].startswith('ASCII/thumbs/') and v['lazy']=='lazy' and not v['iframe'], json.dumps(v))
    total=pg.evaluate("document.querySelectorAll('.fr-scene-thumb').length"); ok('picker card count', total>=36, str(total))
    after=reqs[n0:]
    ok('opening picker loads no html page / three.js', not any(u.endswith('.html') or 'ASCII/' in u and '.html' in u for u in after) and not any('three' in u for u in after))
    pg.evaluate("FR.closePanel()")
    # --- apply each
    for sid,api in IDS.items():
        n0=len(reqs)
        pg.evaluate(f"FR.store.setPreference('scene','{sid}')")
        pg.wait_for_selector('.fr-scene-art.in iframe.fr-frame', timeout=5000)
        pg.wait_for_function(f"(()=>{{const f=document.querySelector('.fr-scene-art.in iframe.fr-frame');try{{return f&&f.contentWindow.{api}}}catch(e){{return false}}}})()", timeout=60000)
        time.sleep(2.5)
        info=pg.evaluate("""(()=>{const f=document.querySelector('.fr-scene-art.in iframe.fr-frame');const r=f.getBoundingClientRect();const cs=getComputedStyle(f);
          const inp=document.querySelector('#userInput, textarea, input[type=text]');const ir=inp&&inp.getBoundingClientRect();
          const top=inp&&document.elementFromPoint(ir.x+ir.width/2, ir.y+ir.height/2);
          const mid=document.elementFromPoint(innerWidth/2, innerHeight/2);
          return {w:r.width,h:r.height,x:r.x,y:r.y,vw:innerWidth,vh:innerHeight,pe:cs.pointerEvents,border:cs.borderTopWidth,src:f.getAttribute('src'),
            frames:document.querySelectorAll('iframe.fr-frame').length, topIsInput: !!(top && (top===inp||inp.contains(top))), midIsFrame: mid && mid.tagName==='IFRAME',
            sx:document.documentElement.scrollWidth>innerWidth, hasScene:document.body.classList.contains('fr-has-scene')}})()""")
        ok(f'{sid} iframe fills viewport', info['w']==info['vw'] and info['h']==info['vh'] and info['x']==0 and info['y']==0, json.dumps(info))
        ok(f'{sid} takes no pointer input', info['pe']=='none' and not info['midIsFrame'] and info['topIsInput'])
        ok(f'{sid} no horizontal scroll, fr-has-scene', not info['sx'] and info['hasScene'])
        html=[u for u in reqs[n0:] if '.html' in u]
        ok(f'{sid} fetched exactly its one page', len(html)==1, str(html))
        pg.screenshot(path=f'/home/claude/test/{sid}.png')
    # only one frame stays after the cross-fade
    time.sleep(1.2); ok('one frame in DOM after cross-fade', pg.evaluate("document.querySelectorAll('iframe.fr-frame').length")==1)
    # typing into the chat still works with a frame behind it
    inp=pg.query_selector('#userInput') or pg.query_selector('textarea') or pg.query_selector('input[type=text]')
    inp.click(); pg.keyboard.type('hello'); ok('chat input still takes clicks + typing', inp.input_value()=='hello')
    inp.fill('')
    # --- sydney sky follows the clock
    m=pg.evaluate("""(async()=>{const mod=await import('./js/features/scenes.js');const s=mod.sceneById('bg-frame-sydney');const art=document.querySelector('.fr-scene-art.in');
       const api=()=>art.querySelector('iframe').contentWindow.SydneyOpera;
       s.tick(art,new Date(2026,0,1,9,0)); const a=api().inspect().mode;
       s.tick(art,new Date(2026,0,1,22,0)); const b=api().inspect().mode;
       return {a,b, ls: art.querySelector('iframe').contentWindow.localStorage.getItem('sydney-ascii-mode'), controlsHidden: art.querySelector('iframe').contentDocument.getElementById('sydney-controls').hidden}})()""")
    ok('sydney switches morning/night in place', m['a']=='morning' and m['b']=='night', json.dumps(m))
    ok('sydney embedded: controls hidden, no mode written', m['controlsHidden'] and m['ls'] is None)
    # --- clock mode pauses, close resumes
    for sid,api in [('bg-frame-paris','ParisNight')]:
        pg.evaluate(f"FR.store.setPreference('scene','{sid}')")
        pg.wait_for_function(f"(()=>{{const f=document.querySelector('.fr-scene-art.in iframe.fr-frame');try{{return f&&f.contentWindow.{api}}}catch(e){{return false}}}})()", timeout=60000)
        time.sleep(1)
        r=pg.evaluate(f"""(async()=>{{const w=document.querySelector('.fr-scene-art.in iframe.fr-frame').contentWindow, a=w.{api}; const log=[];
            const p=a.pause, q=a.resume; a.pause=()=>{{log.push('pause');p()}}; a.resume=()=>{{log.push('resume');q()}};
            FR.openClockMode(); await new Promise(r=>setTimeout(r,400)); FR.closeClockMode(); await new Promise(r=>setTimeout(r,400)); return log}})()""")
        ok('clock mode pauses, closing resumes', r[:1]==['pause'] and r[-1]=='resume', str(r))
    # hide mode keeps it
    pg.evaluate("FR.openHideMode('all')"); time.sleep(0.5)
    ok('hide mode keeps the frame on screen', pg.evaluate("getComputedStyle(document.querySelector('iframe.fr-frame')).visibility")=='visible')
    pg.screenshot(path='/home/claude/test/hide-paris.png'); pg.evaluate("FR.closeHideMode()")
    # --- persists across reload
    n0=len(reqs); boot(pg)
    pg.wait_for_selector('iframe.fr-frame', timeout=5000)
    ok('choice survives a reload', 'eiffel.html' in pg.get_attribute('iframe.fr-frame','src'))
    # --- reduced motion: still, no page
    n0=len(reqs)
    pg.evaluate("FR.store.setPreference('motion','reduced')"); time.sleep(1.5)
    st=pg.evaluate("({frames:document.querySelectorAll('iframe.fr-frame').length, img:(document.querySelector('.fr-scene-art.in img.fr-photo')||{}).getAttribute?.('src')})")
    ok('reduced motion shows the still, no frame', st['frames']==0 and st['img']=='ASCII/thumbs/eiffel.png', json.dumps(st))
    pg.evaluate("FR.store.setPreference('scene','bg-frame-dubai')"); time.sleep(1.2)
    ok('reduced motion: switching loads no page', not any('.html' in u for u in reqs[n0:]), str([u for u in reqs[n0:] if '.html' in u]))
    pg.evaluate("FR.store.setPreference('motion','full')"); time.sleep(0.3)
    pg.evaluate("FR.store.setPreference('scene','original')"); time.sleep(1.2)
    ok('back to Original removes the frame', pg.evaluate("document.querySelectorAll('iframe.fr-frame').length")==0)
    errs_main=[e for e in errs if 'ERR_FAILED' not in e and 'net::' not in e and 'Failed to load resource' not in e]
    ok('no console errors (network blocks aside)', not errs_main, '\n'.join(errs_main[:8]))
    c.close()
    # --- mobile size
    c,pg,reqs,errs=ctx_new(b, w=390, h=844); boot(pg)
    pg.evaluate("FR.store.setPreference('scene','bg-frame-sydney')")
    pg.wait_for_function("(()=>{const f=document.querySelector('iframe.fr-frame');try{return f&&f.contentWindow.SydneyOpera}catch(e){return false}})()", timeout=30000); time.sleep(2)
    d=pg.evaluate("(()=>{const r=document.querySelector('iframe.fr-frame').getBoundingClientRect();return {w:r.width,h:r.height,sx:document.documentElement.scrollWidth>innerWidth}})()")
    ok('390x844: frame fills, no overflow', d['w']==390 and d['h']==844 and not d['sx'], json.dumps(d))
    pg.screenshot(path='/home/claude/test/mobile-sydney.png'); c.close()
    # --- CDN blocked: falls back to the still
    c,pg,reqs,errs=ctx_new(b, cdn=False); boot(pg)
    pg.evaluate("FR.store.setPreference('scene','bg-frame-dubai')")
    try:
        pg.wait_for_selector('.fr-scene-art.in img.fr-photo', timeout=20000); fb=True
    except Exception: fb=False
    ok('Three.js blocked -> still replaces the frame', fb and pg.evaluate("document.querySelectorAll('iframe.fr-frame').length")==0)
    c.close(); b.close()
print(f"\n{sum(r[0] for r in results)}/{len(results)} passed")
