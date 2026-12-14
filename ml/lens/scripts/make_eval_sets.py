"""Build the real-world test sets: rotten, damaged and old produce, and Indian kitchen/market phone photos.

None of these photos was used to train the model or to set its gate. All are CC BY 4.0:
  vegnet       VegNet (Suryawanshi, Patil, Chumchu 2022, Mendeley 10.17632/6nxnjbn9w6) via the Project-AgML mirror
               on Hugging Face: tomato and chillies, phone photos, ripe / unripe / old / dried / damaged.
  fruitnet     FruitNet (Meshram, Patil 2022, Mendeley 10.17632/b6fftwbr2v) via Project-AgML: Indian fruit,
               good / bad / mixed quality, phone photos.
  freshrotten  Fresh and rotten fruits (Sultana et al. 2022, Data in Brief) via Project-AgML: fresh vs rotten.
  vegrec       Vegetable Recognition Dataset (Mendeley 10.17632/chv7dmvtfm, its "Test data" folder): 8 Indian
               vegetables on plain, cluttered and natural backgrounds, bright and low light.
Writes data/eval/<set>/<subset>/*.jpg (longest side 512, like the training copies) and data/eval/<set>/index.json.
Usage: python scripts/make_eval_sets.py [per_subset=120]
"""
import glob
import io
import json
import os
import random
import sys

import pyarrow.parquet as pq
from PIL import Image, ImageOps

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RAW = os.path.join(ROOT, "data", "eval_raw")
OUT = os.path.join(ROOT, "data", "eval")
PER = int(sys.argv[1]) if len(sys.argv) > 1 else 120
random.seed(7)


def save(img_bytes_or_path, dest):
    im = Image.open(io.BytesIO(img_bytes_or_path) if isinstance(img_bytes_or_path, bytes) else img_bytes_or_path)
    im = ImageOps.exif_transpose(im).convert("RGB")
    im.thumbnail((512, 512))
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    im.save(dest, "JPEG", quality=92)


def from_parquet(name, files, crop_col, quality_names, crop_names_or_none, mapping, subset_of):
    """Stream a parquet mirror, keep up to PER images per subset, chosen at random."""
    rows = {}
    for f in sorted(files):
        t = pq.read_table(f)
        cols = t.column_names
        img = t.column("image").to_pylist()
        lab = t.column("label").to_pylist()
        crop = t.column(crop_col).to_pylist()
        for i in range(len(img)):
            c = crop[i] if crop_names_or_none is None else crop_names_or_none[crop[i]]
            q = quality_names[lab[i]]
            cls = mapping.get(c.lower().strip())
            if cls is None:
                continue
            sub = subset_of(c, q, cls)
            rows.setdefault(sub, []).append((img[i]["bytes"], cls))
        del t, img, lab, crop
    items = []
    for sub, lst in sorted(rows.items()):
        random.shuffle(lst)
        for j, (b, cls) in enumerate(lst[:PER]):
            dest = os.path.join(OUT, name, sub.replace(" ", "_").replace("/", "-"), f"{j:04d}.jpg")
            try:
                save(b, dest)
            except Exception:
                continue
            items.append({"file": dest, "cls": cls, "subset": sub, "source": name})
        print(f"{name}/{sub}: {min(PER, len(lst))} of {len(lst)}", flush=True)
    os.makedirs(os.path.join(OUT, name), exist_ok=True)
    json.dump(items, open(os.path.join(OUT, name, "index.json"), "w"), indent=0)


def quality_word(q):
    return {"Damaged": "damaged", "Dried": "dried", "Old": "old", "Ripe": "fresh", "Unripe": "unripe",
            "Bad": "bad", "Good": "good", "Mixed": "mixed", "fresh": "fresh", "rotten": "rotten"}[q]


def main():
    hf = os.path.join(RAW, "hf")
    vn = glob.glob(os.path.join(hf, "vegnet", "*.parquet"))
    if vn:
        from_parquet("vegnet", vn, "crop_type", ["Damaged", "Dried", "Old", "Ripe", "Unripe"],
                     ["Bell Pepper", "Chile Pepper", "New Mexico Green Chile", "Tomato"],
                     {"bell pepper": "other", "chile pepper": "chilli", "new mexico green chile": "chilli",
                      "tomato": "tomato"},
                     lambda c, q, cls: ("capsicum (we don't sell)" if cls == "other" else f"{cls} {quality_word(q)}"))
    fn = glob.glob(os.path.join(hf, "fruitnet", "*.parquet"))
    if fn:
        from_parquet("fruitnet", fn, "crop", ["Bad", "Good", "Mixed"],
                     ["Apple", "Banana", "Guava", "Lemon", "Lime", "Orange", "Pomegranate"],
                     {"apple": "other", "banana": "banana", "guava": "guava", "lemon": "lemon", "lime": "lemon",
                      "orange": "other", "pomegranate": "pomegranate"},
                     lambda c, q, cls: (f"{c.lower()} (we don't sell)" if cls == "other"
                                        else f"{c.lower()} {quality_word(q)}"))
    fr = glob.glob(os.path.join(hf, "freshrotten", "*.parquet"))
    if fr:
        names = {}
        from_parquet("freshrotten", fr, "fruit_type", ["fresh", "rotten"], None,
                     {"banana": "banana", "guava": "guava", "pomegranate": "pomegranate", "grape": "grapes",
                      "grapes": "grapes", "apple": "other", "orange": "other", "jujube": "other",
                      "strawberry": "other"},
                     lambda c, q, cls: (f"{c.lower()} {quality_word(q)} (we don't sell)" if cls == "other"
                                        else f"{c.lower()} {quality_word(q)}"))
    vr = os.path.join(ROOT, "data", "raw", "vegrec_test")
    if os.path.isdir(vr):
        items = []
        for veg in sorted(os.listdir(vr)):
            fs = sorted(glob.glob(os.path.join(vr, veg, "*.jpg")))
            random.shuffle(fs)
            for j, f in enumerate(fs[:PER]):
                dest = os.path.join(OUT, "vegrec", veg.lower(), f"{j:04d}.jpg")
                save(f, dest)
                items.append({"file": dest, "cls": veg.lower(), "subset": veg.lower(), "source": "vegrec"})
            print(f"vegrec/{veg}: {min(PER, len(fs))}", flush=True)
        json.dump(items, open(os.path.join(OUT, "vegrec", "index.json"), "w"), indent=0)


if __name__ == "__main__":
    main()
