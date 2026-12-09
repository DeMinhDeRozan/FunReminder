"""Draws web/status-card.png (1200x630), the link preview for /fr/status.

Same look as the page: black paper, hairlines, IBM Plex Mono for labels, Plex Sans for the one headline.
The card is static, so the ring is drawn in neutral grey with today's tick in white: it never claims a state.

python3 design/make_status_card.py [out.png]
Needs IBM Plex Sans 600 and IBM Plex Mono 400/500/600 as .ttf in FONT_DIR (fontsource woff2 -> ttf with fontTools).
"""
import math, os, sys
from PIL import Image, ImageDraw, ImageFont

FONT_DIR = os.environ.get('FONT_DIR', '/tmp')
OUT = sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(__file__), '..', 'web', 'status-card.png')
SS = 2                                   # draw at 2x, downsample for clean hairlines
W, H = 1200 * SS, 630 * SS
BG, FG, FG2, MUTE, LINE, LINE2, DIM, OK = '#0B0B0B', '#E8E8E8', '#C4C4C4', '#8A8A8A', '#222222', '#333333', '#4A4A4A', '#3FB950'


def font(name, size):
    return ImageFont.truetype(os.path.join(FONT_DIR, name + '.ttf'), size * SS)


sans = font('ibm-plex-sans-latin-600-normal', 92)
mono = font('ibm-plex-mono-latin-400-normal', 21)
mono_m = font('ibm-plex-mono-latin-500-normal', 21)
mono_s = font('ibm-plex-mono-latin-500-normal', 15)
mono_b = font('ibm-plex-mono-latin-600-normal', 15)

im = Image.new('RGB', (W, H), BG)
d = ImageDraw.Draw(im)
M = 72 * SS


def text(xy, s, f, fill, anchor='la', spacing=0):
    if not spacing:
        d.text(xy, s, font=f, fill=fill, anchor=anchor)
        return
    x, y = xy                                                   # tracked-out caps, letter by letter
    for ch in s:
        d.text((x, y), ch, font=f, fill=fill, anchor=anchor)
        x += d.textlength(ch, font=f) + spacing * SS


# header bar: brand left, address right, hairline under it
text((M, 62 * SS), 'FunReminder', mono_m, FG, 'ls')
x = M + d.textlength('FunReminder', font=mono_m)
text((x + 12 * SS, 62 * SS), '/', mono_m, MUTE, 'ls')
text((x + 12 * SS + d.textlength('/ ', font=mono_m) + 4 * SS, 62 * SS), 'status', mono_m, FG, 'ls')
text((W - M, 62 * SS), 'deminh.com/fr/status', mono, MUTE, 'rs')
d.line([(0, 92 * SS), (W, 92 * SS)], fill=LINE, width=SS)

# left column: section id, the question, what the page reports
text((M, 168 * SS), '01', mono_b, FG, 'ls')
text((M + 34 * SS, 168 * SS), 'STATUS', mono_s, MUTE, 'ls', spacing=2.2)
text((M - 4 * SS, 270 * SS), 'Is Roo awake?', sans, FG, 'ls')
rows = [('Uptime', '30 days, one mark a day'), ('Alarms', 'how late they ring'), ('Cost', 'the real AWS bill')]
y0 = 338 * SS
d.line([(M, y0), (M + 560 * SS, y0)], fill=LINE, width=SS)
for i, (k, v) in enumerate(rows):
    y = y0 + (i + 1) * 46 * SS
    text((M, y - 16 * SS), k.upper(), mono_s, MUTE, 'ls', spacing=1.8)
    text((M + 150 * SS, y - 16 * SS), v, mono, FG2, 'ls')
    d.line([(M, y), (M + 560 * SS, y)], fill=LINE, width=SS)
text((M, 548 * SS), '[CHECKED EVERY HOUR]', mono_b, MUTE, 'ls', spacing=1.2)

# right: the ring, hairline line-art
C = (930 * SS, 330 * SS)
R0, RMAX = 118 * SS, 64 * SS


def polar(r, deg):
    a = math.radians(deg - 90)
    return C[0] + r * math.cos(a), C[1] + r * math.sin(a)


d.ellipse([C[0] - R0, C[1] - R0, C[0] + R0, C[1] + R0], outline=LINE2, width=SS)
for k in range(120):
    major = k % 4 == 0
    d.line([polar(R0 - 5 * SS, k * 3), polar(R0 - (13 if major else 9) * SS, k * 3)], fill=DIM if major else LINE2, width=SS)
for i in range(30):                                              # a gentle weekday rhythm, nothing that reads as data
    deg = (i - 29) * 12
    wk = (i + 3) % 7
    frac = 0.55 + 0.35 * math.sin(i * 0.9) ** 2 - (0.25 if wk in (5, 6) else 0)
    length = (16 + (RMAX / SS - 16) * frac) * SS
    d.line([polar(R0 + 4 * SS, deg), polar(R0 + 4 * SS + length, deg)], fill=FG if i == 29 else DIM, width=2 * SS)
d.line([C, polar(R0 - 20 * SS, 0)], fill=FG, width=SS)
d.ellipse([C[0] - 9 * SS, C[1] - 9 * SS, C[0] + 9 * SS, C[1] + 9 * SS], outline=LINE2, width=SS)
d.ellipse([C[0] - 3 * SS, C[1] - 3 * SS, C[0] + 3 * SS, C[1] + 3 * SS], fill=FG)
tx, ty = polar(R0 + RMAX + 26 * SS, 0)
text((tx, ty), 'TODAY', mono_b, FG, 'mm')
text((C[0], C[1] + 44 * SS), '30 DAYS', mono_s, MUTE, 'mm')

# footer line
d.line([(0, 586 * SS), (W, 586 * SS)], fill=LINE, width=SS)
text((M, 612 * SS), 'by DeMinh DeRozan', mono_s, MUTE, 'ls')
text((W - M, 612 * SS), '02 UPTIME   03 ALARMS   04 FUNCTIONS   05 COST', mono_s, DIM, 'rs')

im.resize((1200, 630), Image.LANCZOS).save(OUT, optimize=True)
print('wrote', os.path.abspath(OUT))
