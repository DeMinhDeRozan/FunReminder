#!/usr/bin/env python3
"""Make the picker stills for the live HTML backgrounds (web/ASCII/*.html).

    python3 tools/frame_thumbs.py http://localhost:8000/ web/ASCII/thumbs [three.module.js]

Opens each page in headless Chrome at 1280x720, waits for it to draw, and saves a 400 px PNG
(the same size and palette treatment as tools/gif_thumbs.py). The two WebGL pages import
Three.js from cdn.jsdelivr.net; pass a local three.module.js (npm i three@0.170.0) to serve
it from disk instead of the network. Needs Playwright and Pillow.
"""
import sys, os, io, time
from PIL import Image
from playwright.sync_api import sync_playwright

WIDTH = 400
CDN = 'https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.js'
# page, its global (present once it is running), still name, query
PAGES = [
    ('eiffel.html', 'ParisNight', 'eiffel.png', ''),
    ('burj-khalifa-architectural-lighting.html', 'DubaiNight', 'burj-khalifa.png', ''),
    ('sydney-opera-ascii.html', 'SydneyOpera', 'sydney-opera.png', '?mode=night&controls=0'),
]

def main(base, dst, three=None):
    os.makedirs(dst, exist_ok=True)
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=os.environ.get('CHROME') or None,
                              args=['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'])
        for page_name, api, out, q in PAGES:
            pg = b.new_page(viewport={'width': 1280, 'height': 720})
            if three:
                pg.route(CDN, lambda r: r.fulfill(path=three, content_type='text/javascript',
                                                    headers={'Access-Control-Allow-Origin': '*'}))
            pg.goto(base.rstrip('/') + '/ASCII/' + page_name + q)
            pg.wait_for_function(f'!!window.{api}', timeout=60000)
            time.sleep(4)                      # let it draw a few frames (bloom, fade-ins)
            png = pg.screenshot()
            im = Image.open(io.BytesIO(png)).convert('RGB')
            im = im.resize((WIDTH, round(im.height * WIDTH / im.width)), Image.BOX)
            path = os.path.join(dst, out)
            im.quantize(colors=96, method=Image.MEDIANCUT).save(path, optimize=True)
            print(f'{path}  {os.path.getsize(path) / 1024:.1f} KB')
            pg.close()
        b.close()

if __name__ == '__main__':
    main(*sys.argv[1:4])
