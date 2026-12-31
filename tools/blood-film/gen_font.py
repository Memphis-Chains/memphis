#!/usr/bin/env python3
"""Bake 8x16 bitmap glyphs (regular + bold) for the Blood film renderer."""
from PIL import Image, ImageFont, ImageDraw

EXTRA = [0x105,0x107,0x119,0x142,0x144,0xF3,0x15B,0x17A,0x17C,
         0x104,0x106,0x118,0x141,0x143,0xD3,0x15A,0x179,0x17B,
         0xB7,0xD7,0x2014,0x2192]
CODEPOINTS = list(range(32, 127)) + EXTRA
W, H = 8, 16

def bake(path, out):
    font = ImageFont.truetype(path, 13)
    data = bytearray()
    for cp in CODEPOINTS:
        img = Image.new('L', (W, H), 0)
        d = ImageDraw.Draw(img)
        d.text((0, 0), chr(cp), font=font, fill=255)
        for y in range(H):
            row = 0
            for x in range(W):
                if img.getpixel((x, y)) > 96:
                    row |= 1 << x
            data.append(row)
    open(out, 'wb').write(bytes(data))
    print(f"{out}: {len(data)} bytes, {len(CODEPOINTS)} glyphs ({len(EXTRA)} extras)")

bake('/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf', 'font_regular.fnt')
bake('/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf', 'font_bold.fnt')
