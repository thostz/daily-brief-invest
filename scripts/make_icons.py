#!/usr/bin/env python3
"""สร้างไอคอนแอป (PNG) — รันครั้งเดียว ต้องมี Pillow: pip install pillow"""
import os
from PIL import Image, ImageDraw

OUT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "site", "icons")
BG, STEEL, RED, GREEN, WHITE = "#16191c", "#d5dbe0", "#e8251a", "#18a957", "#ffffff"


def draw(size, pad_ratio):
    s = 1024
    im = Image.new("RGB", (s, s), BG)
    d = ImageDraw.Draw(im)
    pad = int(s * pad_ratio)
    w = s - 2 * pad
    # แถบข่าว (เส้นหัวข่าว)
    y0 = pad + int(w * 0.10)
    for i, ln in enumerate([0.62, 0.42]):
        y = y0 + i * int(w * 0.11)
        d.rounded_rectangle([pad + int(w * 0.08), y, pad + int(w * (0.08 + ln)), y + int(w * 0.055)],
                            radius=int(w * 0.03), fill=STEEL)
    d.ellipse([pad + int(w * 0.80), y0 - int(w * 0.01), pad + int(w * 0.92), y0 + int(w * 0.11)], fill=RED)
    # แท่งเทียน 4 แท่ง ขาขึ้น
    base = pad + int(w * 0.90)
    bars = [(0.12, 0.30, RED), (0.34, 0.42, GREEN), (0.56, 0.36, RED), (0.78, 0.58, GREEN)]
    bw = int(w * 0.13)
    for x, hgt, col in bars:
        cx = pad + int(w * x)
        top = base - int(w * hgt)
        d.rectangle([cx + bw // 2 - int(w * 0.012), top - int(w * 0.06), cx + bw // 2 + int(w * 0.012), base],
                    fill=WHITE)
        d.rounded_rectangle([cx, top, cx + bw, base - int(w * 0.05)], radius=int(w * 0.02), fill=col)
    return im.resize((size, size), Image.LANCZOS)


os.makedirs(OUT, exist_ok=True)
draw(192, 0.10).save(os.path.join(OUT, "icon-192.png"))
draw(512, 0.10).save(os.path.join(OUT, "icon-512.png"))
draw(512, 0.20).save(os.path.join(OUT, "maskable-512.png"))
draw(180, 0.12).save(os.path.join(OUT, "apple-touch-icon.png"))
print("icons ->", OUT)
