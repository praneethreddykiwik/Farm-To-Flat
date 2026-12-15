"""Contact sheet of photos, to check labels by eye. Usage: sheet.py out.jpg kept|dropped|test cls [cls ...]"""
import glob
import json
import sys

from PIL import Image, ImageDraw

out, kind, classes = sys.argv[1], sys.argv[2], sys.argv[3:]
idx = json.load(open("data/index_india.json"))
kept = {i["file"]: i for i in idx}
rows, S, N = [], 110, 14
for c in classes:
    fs = sorted(glob.glob(f"data/web_india/{c}/*.jpg"))
    if kind == "dropped":
        fs = [f for f in fs if f not in kept]
    else:
        fs = [f for f in fs if f in kept and (kind == "kept" or kept[f]["split"] == "test")]
    step = max(1, len(fs) / N)
    rows.append((c, len(fs), [fs[int(k * step)] for k in range(min(N, len(fs)))]))
im = Image.new("RGB", (S * N, (S + 12) * len(rows)), "white")
d = ImageDraw.Draw(im)
for r, (c, n, fs) in enumerate(rows):
    d.text((2, r * (S + 12)), f"{c} ({n})", fill="black")
    for k, f in enumerate(fs):
        t = Image.open(f).convert("RGB").resize((S - 2, S - 2))
        im.paste(t, (k * S, r * (S + 12) + 12))
im.save(out, quality=80)
