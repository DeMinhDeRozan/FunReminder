#!/usr/bin/env python3
"""Make the picker stills for the VIDEO backgrounds.

    python3 tools/video_thumbs.py web/ASCII web/ASCII/thumbs

The twin of gif_thumbs.py: one small PNG per video, from its first frame, same
width and same quantisation, so a video card in the picker weighs the same as a
GIF card. The picker shows these instead of the videos, so opening it downloads
no video at all, and the still stands in for the video under reduced motion.

Needs ffmpeg on PATH (frame extraction) and Pillow (resize + quantise):
    pip install pillow
"""
import os
import subprocess
import sys
import tempfile

from PIL import Image

WIDTH = 400          # the cards are ~190 px wide, so this covers 2x screens
EXTS = ('.mp4', '.webm', '.mov', '.m4v')


def first_frame(path, out_png):
    """ffmpeg is the only thing here that can read a video container."""
    subprocess.run(
        ['ffmpeg', '-v', 'error', '-y', '-i', path, '-frames:v', '1', '-f', 'image2', out_png],
        check=True)


def main(src, dst):
    os.makedirs(dst, exist_ok=True)
    total = 0
    for name in sorted(os.listdir(src)):
        if not name.lower().endswith(EXTS):
            continue
        stem = os.path.splitext(name)[0].replace(' ', '-').replace('(', '').replace(')', '')
        out = os.path.join(dst, stem + '.png')
        with tempfile.TemporaryDirectory() as tmp:
            raw = os.path.join(tmp, 'frame.png')
            first_frame(os.path.join(src, name), raw)
            with Image.open(raw) as im:
                rgb = im.convert('RGB')
                rgb = rgb.resize((WIDTH, round(im.height * WIDTH / im.width)), Image.BOX)
                rgb.quantize(colors=96, method=Image.MEDIANCUT).save(out, optimize=True)
        total += os.path.getsize(out)
        print(f'{out}  {os.path.getsize(out) / 1024:.1f} KB')
    print(f'{total / 1024:.0f} KB total')


if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2])
