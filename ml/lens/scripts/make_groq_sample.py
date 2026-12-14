"""Pick the small, mixed set of photos that both our model and Groq are asked about (scripts/compare_groq.mjs).

Groq's free tier allows 100 photo requests a day, shared with the live app if the key is the same, so the
sample is small and spread over the cases that matter: clean phone-like photos, bad cameras, rotten/damaged
produce, Indian kitchen photos, and things we do not sell. Each photo is saved as the app would send it (JPEG q55).
Usage: PYTHONPATH=scripts python scripts/make_groq_sample.py <out_dir> [total=38]
"""
import hashlib
import json
import os
import random
import sys

from PIL import Image

import stress_test as st

out = sys.argv[1]
os.makedirs(out, exist_ok=True)
rnd = random.Random(11)
ROOT = st.ROOT
B, cat = st.held_out()


def ev(name):
    f = os.path.join(ROOT, "data", "eval", name, "index.json")
    return json.load(open(f)) if os.path.exists(f) else []


def pick(items, n, cond="clean (as the app sends it)", group=None, keep=lambda i: True):
    pool = [i for i in items if keep(i)]
    rnd.shuffle(pool)
    return [dict(i, cond=cond, group=group) for i in pool[:n]]


plan = []
plan += pick(cat, 6, group="clean phone-like photo")
plan += pick(cat, 5, "worst case: dim + grainy + blurry + 320 px", "worst camera")
plan += pick(cat, 3, "dim kitchen, grainy", "dim kitchen")
plan += pick(cat, 3, "badly out of focus", "out of focus")
plan += pick(ev("vegnet"), 4, group="rotten / damaged", keep=lambda i: i["cls"] != "other" and i["subset"].split()[-1] in ("damaged", "old"))
plan += pick(ev("freshrotten"), 3, group="rotten / damaged", keep=lambda i: i["cls"] != "other" and "rotten" in i["subset"])
plan += pick(ev("fruitnet"), 3, group="rotten / damaged", keep=lambda i: i["cls"] != "other" and " bad" in i["subset"])
plan += pick(ev("vegrec"), 6, group="Indian kitchen photo")
plan += pick(ev("vegnet") + ev("fruitnet"), 3, group="we don't sell it", keep=lambda i: i["cls"] == "other")
plan += pick([i for i in B if i["cls"] == "other"], 2, group="we don't sell it")

rows = []
for k, it in enumerate(plan):
    im = Image.open(it["file"]).convert("RGB")
    seed = int(hashlib.sha1(it["file"].encode()).hexdigest()[:8], 16)
    im = st.jpeg(st.CONDITIONS[it["cond"]](im, seed), st.APP_JPEG_QUALITY)
    dest = os.path.join(out, f"{k:03d}.jpg")
    im.save(dest, "JPEG", quality=95)
    pid = st.gate["productIds"].get(it["cls"])
    rows.append({"file": dest, "src": it["file"], "cls": it["cls"], "truth": pid, "group": it["group"],
                 "cond": it["cond"], "subset": it.get("subset")})
json.dump(rows, open(os.path.join(out, "sample.json"), "w"), indent=0)
print(len(rows), "photos;", {g: sum(r["group"] == g for r in rows) for g in dict.fromkeys(r["group"] for r in rows)})
