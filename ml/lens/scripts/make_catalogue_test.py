"""Phone-like test photos from our own catalogue pictures (same recipe as the 21 Nov CLIP test, set B).

For each product photo (white studio background): flood-fill the white background away, crop
off-centre (60-85%), rotate +-25 deg, paste at 45-80% size onto a generated wood / noise / cluttered
counter texture, vary brightness 0.6-1.4, blur sigma 0.4-2.2, save as JPEG quality 35. Six per product.
These photos are NEVER used for training.
"""
import io
import os
import random

import numpy as np
from PIL import Image, ImageDraw, ImageEnhance, ImageFilter

random.seed(20261121)
np.random.seed(20261121)
SRC, OUT, N = "data/catalogue", "data/catalogue_test", 6
os.makedirs(OUT, exist_ok=True)


def cutout(im):
    a = np.asarray(im.convert("RGB")).astype(np.int16)
    h, w, _ = a.shape
    white = (a.min(axis=2) > 232) & (np.ptp(a, axis=2) < 18)
    mask = np.zeros((h, w), bool)
    stack = [(0, x) for x in range(w)] + [(h - 1, x) for x in range(w)] + [(y, 0) for y in range(h)] + [(y, w - 1) for y in range(h)]
    while stack:
        y, x = stack.pop()
        if 0 <= y < h and 0 <= x < w and white[y, x] and not mask[y, x]:
            mask[y, x] = True
            stack += [(y + 1, x), (y - 1, x), (y, x + 1), (y, x - 1)]
    rgba = im.convert("RGBA")
    alpha = Image.fromarray(np.where(mask, 0, 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(1))
    rgba.putalpha(alpha)
    return rgba


def texture(kind, s=448):
    if kind == "wood":
        base = np.zeros((s, s, 3))
        tone = np.array([random.randint(120, 170), random.randint(80, 110), random.randint(40, 70)])
        for y in range(s):
            base[y] = tone * (0.85 + 0.15 * np.sin(y / random.uniform(4, 9) + np.random.rand(s) * 0.6))[:, None]
        return Image.fromarray(np.clip(base, 0, 255).astype(np.uint8))
    if kind == "noise":
        c = np.random.randint(60, 200, 3)
        arr = np.clip(c + np.random.randn(s, s, 3) * 25, 0, 255).astype(np.uint8)
        return Image.fromarray(arr).filter(ImageFilter.GaussianBlur(1.5))
    img = Image.new("RGB", (s, s), tuple(np.random.randint(150, 230, 3).tolist()))
    d = ImageDraw.Draw(img)
    for _ in range(25):
        x, y = random.randint(-50, s), random.randint(-50, s)
        d.rectangle([x, y, x + random.randint(20, 160), y + random.randint(20, 160)], fill=tuple(np.random.randint(0, 255, 3).tolist()))
    return img.filter(ImageFilter.GaussianBlur(2))


n = 0
for f in sorted(os.listdir(SRC)):
    key = f.rsplit(".", 1)[0]
    cut = cutout(Image.open(os.path.join(SRC, f)))
    for k in range(N):
        w, h = cut.size
        frac = random.uniform(0.6, 0.85)
        cw, ch = int(w * frac), int(h * frac)
        x0, y0 = random.randint(0, w - cw), random.randint(0, h - ch)
        piece = cut.crop((x0, y0, x0 + cw, y0 + ch)).rotate(random.uniform(-25, 25), expand=True)
        bg = texture(random.choice(["wood", "noise", "clutter"]))
        scale = random.uniform(0.45, 0.8) * 448 / max(piece.size)
        piece = piece.resize((max(1, int(piece.size[0] * scale)), max(1, int(piece.size[1] * scale))))
        bg.paste(piece, (random.randint(0, 448 - piece.size[0]), random.randint(0, 448 - piece.size[1])), piece)
        bg = ImageEnhance.Brightness(bg).enhance(random.uniform(0.6, 1.4)).filter(ImageFilter.GaussianBlur(random.uniform(0.4, 2.2)))
        buf = io.BytesIO()
        bg.save(buf, "JPEG", quality=35)
        os.makedirs(os.path.join(OUT, key), exist_ok=True)
        open(os.path.join(OUT, key, f"{k}.jpg"), "wb").write(buf.getvalue())
        n += 1
print("made", n)
