"""Social card for /fr/status, drawn from the Nocturnal Horology philosophy.
Supersampled 3x and downsampled for clean antialiasing."""
import math
from PIL import Image, ImageDraw, ImageFont, ImageFilter

FONTS = '/root/.claude/skills/synced/a0660748-3d9a-4c52-b79f-6122a6f8d26c_0b5635ff-278a-4811-9880-da39023e8675/canvas-design/canvas-fonts/'
S = 3
W, H = 1200, 630
NIGHT = (14, 34, 38)
LAMP = (238, 231, 210)
DUST = (157, 176, 171)
BRASS = (217, 164, 65)
EUC = (88, 184, 132)


def rgba(c, a):
    return c + (int(round(a * 255)),)


img = Image.new('RGBA', (W * S, H * S), NIGHT + (255,))

# a lamp glow, very low, off to the dial's upper left
glow = Image.new('L', (W * S, H * S), 0)
gd = ImageDraw.Draw(glow)
cx, cy = 352 * S, 315 * S
gd.ellipse([cx - 330 * S, cy - 330 * S, cx + 330 * S, cy + 330 * S], fill=34)
glow = glow.filter(ImageFilter.GaussianBlur(140 * S))
img = Image.composite(Image.new('RGBA', img.size, (30, 62, 66, 255)), img, glow)
d = ImageDraw.Draw(img, 'RGBA')

# bezel: one hairline circle
R_OUT = 246 * S
ring = Image.new('L', img.size, 0)
ImageDraw.Draw(ring).ellipse([cx - R_OUT, cy - R_OUT, cx + R_OUT, cy + R_OUT], outline=255, width=2 * S)
ring = ring.point(lambda v: int(v * .16))
img = Image.composite(Image.new('RGBA', img.size, LAMP + (255,)), img, ring)
d = ImageDraw.Draw(img, 'RGBA')

# fine graduation: 180 points, six per day
R_DOT = 122 * S
for k in range(180):
    a = math.radians(-90 + k * 2)
    r = (1.9 if k % 6 == 0 else 1.1) * S
    x, y = cx + R_DOT * math.cos(a), cy + R_DOT * math.sin(a)
    d.ellipse([x - r, y - r, x + r, y + r], fill=rgba(LAMP, .55 if k % 6 == 0 else .22))

# thirty day ticks. Lengths follow a working week (long weekdays, short weekends):
# a rhythm, not data. The latest sits at twelve o'clock.
R_IN = 148 * S
for i in range(30):
    a = math.radians(-90 + (i + 1) * 12)
    weekday = (i + 2) % 7            # day 30 = today
    length = (44 if weekday < 5 else 22) + (6 if weekday in (1, 3) else 0)
    length *= S
    x0, y0 = cx + R_IN * math.cos(a), cy + R_IN * math.sin(a)
    x1, y1 = cx + (R_IN + length) * math.cos(a), cy + (R_IN + length) * math.sin(a)
    col = rgba(EUC, .95) if i == 29 else rgba(LAMP, .86)
    w = 7 * S
    d.line([x0, y0, x1, y1], fill=col, width=w)
    for (px, py) in ((x0, y0), (x1, y1)):     # round caps
        d.ellipse([px - w / 2, py - w / 2, px + w / 2, py + w / 2], fill=col)

# five-day numerals, small and thin, outside the ticks
f_num = ImageFont.truetype(FONTS + 'InstrumentSans-Regular.ttf', 15 * S)
R_NUM = 222 * S
for i in (4, 9, 14, 19, 24):
    a = math.radians(-90 + (i + 1) * 12)
    x, y = cx + R_NUM * math.cos(a), cy + R_NUM * math.sin(a)
    t = str(i + 1)
    bb = d.textbbox((0, 0), t, font=f_num)
    d.text((x - (bb[2] - bb[0]) / 2, y - (bb[3] - bb[1]) / 2 - bb[1]), t, font=f_num, fill=rgba(DUST, .75))

# the needle: cream, pointing at today, with a short counterweight and a brass pin
L_NEEDLE = 136 * S   # stops short of today's tick and points at it
d.line([cx, cy + 34 * S, cx, cy - L_NEEDLE], fill=rgba(LAMP, .96), width=3 * S)
d.polygon([(cx - 4 * S, cy - L_NEEDLE + 10 * S), (cx + 4 * S, cy - L_NEEDLE + 10 * S), (cx, cy - L_NEEDLE - 4 * S)], fill=rgba(LAMP, .96))
d.polygon([(cx - 5 * S, cy + 28 * S), (cx + 5 * S, cy + 28 * S), (cx + 3 * S, cy + 46 * S), (cx - 3 * S, cy + 46 * S)], fill=rgba(LAMP, .96))
d.ellipse([cx - 11 * S, cy - 11 * S, cx + 11 * S, cy + 11 * S], fill=BRASS + (255,))
d.ellipse([cx - 3.5 * S, cy - 3.5 * S, cx + 3.5 * S, cy + 3.5 * S], fill=NIGHT + (255,))

# words: one question, one plain sentence, one address
f_head = ImageFont.truetype(FONTS + 'BigShoulders-Bold.ttf', 118 * S)
f_body = ImageFont.truetype(FONTS + 'InstrumentSans-Regular.ttf', 25 * S)
f_small = ImageFont.truetype(FONTS + 'InstrumentSans-Regular.ttf', 17 * S)
X = 668 * S
d.text((X, 196 * S), 'Is Roo', font=f_head, fill=LAMP + (255,))
d.text((X, 300 * S), 'awake?', font=f_head, fill=LAMP + (255,))
d.text((X + 4 * S, 438 * S), 'Uptime, alarm timing and the real AWS bill', font=f_body, fill=rgba(LAMP, .78))
d.text((X + 4 * S, 472 * S), 'for FunReminder, checked every hour.', font=f_body, fill=rgba(LAMP, .78))
d.text((X + 4 * S, 548 * S), 'deminh.com/fr/status', font=f_small, fill=rgba(DUST, .9))
# a short brass rule that anchors the address, the only other brass on the card
d.line([X + 4 * S, 536 * S, X + 40 * S, 536 * S], fill=BRASS + (255,), width=2 * S)

out = img.resize((W, H), Image.LANCZOS).convert('RGB')
out.save('/home/claude/roo/status-card.png', optimize=True)
print('ok')
