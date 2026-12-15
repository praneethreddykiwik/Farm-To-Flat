"""Clean the photos of fetch_india.py, work out which VIEW each one shows, split them, and write data/index_india.json.

1. The large CLIP model scores each photo against every vegetable and fruit name plus junk (people, text, cooked
   dishes...). A photo is dropped when junk wins, or when its own name is not among the likeliest RANK names.
   (It does not know spine gourd from bitter gourd well, hence a rank and not "must win".)
2. The same model names the view: whole, inside (cut), peeled, unripe, spoiled, heap in a market, growing on the
   plant, leaves, flower, seedling, seeds. That is how coverage of the whole life of a vegetable is counted.
3. Split by photographer / observation with the SAME hash as prepare.py, so nobody is on both sides.
4. Photos within perceptual-hash distance 5 of any test photo (old or new) are removed from training.

Usage: HF_HUB_OFFLINE=1 PYTHONPATH=scripts python scripts/prepare_india.py
"""
import glob
import json
import os
import re
from collections import Counter, defaultdict

import imagehash
import numpy as np
import torch
from PIL import Image
from transformers import CLIPModel, CLIPProcessor

from prepare import NAMES, split_of

RANK = 12
IND = json.load(open("classes_india.json"))
WORD = {**NAMES, **{c["key"]: c["word"] for c in IND}}
KEYS = list(WORD)
LEAFY = {"menthi", "coriander", "curry", "spring", "thota", "mint", "gongura", "palak", "ponnaganti", "kale", "bathua",
         "agathi", "colocasia", "moringaleaf", "purslane", "dill", "sorrel", "mustard", "basella", "lettuce", "cabbage",
         "waterspinach", "betelleaf", "tulsi", "parsley", "lemongrass", "neem", "brahmi", "celery", "leek",
         "asparagus", "bananaflower"}
JUNK = ["a photo of a person", "a portrait of a man or woman", "a page of text or a document", "a map or a diagram",
        "a botanical drawing or painting", "a logo or an icon", "a building", "an animal", "an insect on a leaf",
        "a cooked dish on a plate", "a bowl of curry or soup", "a packaged product with a label", "a dessert or cake",
        "a glass of juice", "a landscape with trees", "tree bark", "a dried museum specimen on paper",
        "a clay pot or vase", "an old black and white photo", "a whole tree seen from far away", "the trunk of a tree",
        "a bird on a branch", "the night sky", "a field or a hill", "bare ground with dry leaves", "a fence or a wall",
        "a vehicle on a road", "a musical instrument", "a bottle or a jar", "a wooden toy or ornament", "a greenhouse"]
# Same search words, different plant (gac is not spine gourd) or not a photo of the thing itself.
WRONG = re.compile(r"cochinchinensis|\bgac\b|herbarium|\bpot(tery)?\b|\bvase\b|\bbowl\b|\bukiyo|engraving", re.I)
VIEWS = {
    "whole": ["a photo of whole fresh {n}", "{n} on a table"],
    "inside": ["{n} cut in half showing the inside", "a cross section of {n}", "slices of {n}"],
    "peeled": ["peeled {n}"],
    "unripe": ["unripe green young {n}"],
    "spoiled": ["rotten spoiled mouldy {n}", "old wrinkled {n}"],
    "market": ["a big heap of {n} at a market stall"],
    "on the plant": ["{n} growing on the plant"],
    "leaves": ["leaves of the {n} plant"],
    "flower": ["a flower of the {n} plant"],
    "seedling": ["a small seedling of {n} in soil"],
    "seeds": ["dry seeds of {n}"],
}


@torch.no_grad()
def main():
    items, seen = [], set()
    for man in sorted(glob.glob("data/web_india/manifest_*.jsonl")):
        for line in open(man):
            r = json.loads(line)
            if r["cls"] not in KEYS:
                continue  # a class since removed (tinda: its photos were melons)
            if r["file"] in seen or not os.path.exists(r["file"]):
                continue
            seen.add(r["file"])
            if WRONG.search(f"{r.get('title')} {r.get('query')}"):
                continue
            g = r.get("group") or (f"wm_{r.get('creator') or r['id']}" if r["source"] == "commons"
                                   else f"ov_{r['source']}_{r.get('creator') or r['id']}")
            items.append({"file": r["file"], "cls": r["cls"], "source": r["source"], "group": g, "said": r["view"]})
    print("photos collected:", len(items), flush=True)

    dev = "mps" if torch.backends.mps.is_available() else "cpu"
    name = "openai/clip-vit-large-patch14"
    model = CLIPModel.from_pretrained(name).to(dev).eval()
    proc = CLIPProcessor.from_pretrained(name)
    emb = lambda o: o if torch.is_tensor(o) else o.pooler_output

    def text(p):
        t = proc(text=p, return_tensors="pt", padding=True).to(dev)
        return torch.nn.functional.normalize(emb(model.get_text_features(**t)), dim=-1).cpu().numpy()

    cls_e = np.stack([text([f"a photo of {WORD[k]}", f"a close-up photo of {WORD[k]}", f"{WORD[k]} at a market",
                            f"{WORD[k]} cut open", f"{WORD[k]} growing on a plant"]).mean(0) for k in KEYS])
    cls_e /= np.linalg.norm(cls_e, axis=1, keepdims=True)
    junk_e = text(JUNK)
    view_e = {k: [(v, text([p.format(n=WORD[k]) for p in ps])) for v, ps in VIEWS.items()] for k in KEYS}

    cache = "data/web_india/clip_l.npz"
    old = dict(zip(*[np.load(cache, allow_pickle=True)[k] for k in ("f", "x")])) if os.path.exists(cache) else {}
    todo = [i["file"] for i in items if i["file"] not in old]
    for b in range(0, len(todo), 64):
        fs, ims = todo[b:b + 64], []
        for f in fs:
            try:
                ims.append(Image.open(f).convert("RGB"))
            except Exception:
                ims.append(Image.new("RGB", (224, 224)))
        e = emb(model.get_image_features(**proc(images=ims, return_tensors="pt").to(dev)))
        for f, v in zip(fs, torch.nn.functional.normalize(e, dim=-1).cpu().numpy()):
            old[f] = v
        if b % 3200 == 0:
            print("  scored", b, "of", len(todo), flush=True)
    np.savez(cache, f=np.array(list(old), dtype=object), x=np.stack(list(old.values())))

    keep, why = [], Counter()
    for it in items:
        x = old[it["file"]]
        s = cls_e @ x
        mine = KEYS.index(it["cls"])
        it["rank"] = int((s > s[mine]).sum())
        if (junk_e @ x).max() > s.max() - 0.005:
            why["junk"] += 1
            continue
        if it["rank"] >= RANK:
            why["does not look like its name"] += 1
            continue
        it["view"] = max(view_e[it["cls"]], key=lambda ve: float((ve[1] @ x).max()))[0]
        if it["said"] in ("inside", "flower", "seedling", "spoiled", "unripe"):  # the photographer's own words win
            it["view"] = it["said"]
        keep.append(it)

    h = {}
    for i in keep:
        h[i["file"]] = imagehash.phash(Image.open(i["file"]).convert("RGB"))
        i["split"] = split_of(i["group"])
    bits = lambda hs: np.array([x.hash.flatten() for x in hs], bool)
    old_test = [i["file"] for i in json.load(open("data/index.json")) if i["split"] == "test"]
    old_test += glob.glob("data/catalogue_test/*/*.jpg") + glob.glob("data/eval/*/*/*.jpg")
    old_h = []
    for f in old_test:
        try:
            old_h.append(imagehash.phash(Image.open(f).convert("RGB")))
        except Exception:
            pass
    old_all = [i["file"] for i in json.load(open("data/index.json")) if i["split"] != "test"]
    tr_h = bits([imagehash.phash(Image.open(f).convert("RGB")) for f in old_all if os.path.exists(f)])
    T_old = bits(old_h)
    new_test = [i for i in keep if i["split"] == "test"]
    T = np.concatenate([T_old, bits([h[i["file"]] for i in new_test])])
    out, seen_h = [], set()
    for i in keep:
        b = h[i["file"]].hash.flatten()
        if i["split"] == "test":
            # A new test photo must not copy an old training photo or repeat another test photo.
            if ((tr_h != b).sum(1) <= 5).any() or ((T_old != b).sum(1) <= 5).any() or str(h[i["file"]]) in seen_h:
                why["copy"] += 1
                continue
        elif ((T != b).sum(1) <= 5).any() or (i["cls"], str(h[i["file"]])) in seen_h:
            why["copy"] += 1
            continue
        seen_h.add(str(h[i["file"]]) if i["split"] == "test" else (i["cls"], str(h[i["file"]])))
        out.append(i)
    json.dump(out, open("data/index_india.json", "w"))
    print("kept", len(out), "dropped", dict(why))
    by = defaultdict(Counter)
    for i in out:
        by[i["cls"]][i["view"]] += 1
        by[i["cls"]]["TRAIN" if i["split"] != "test" else "TEST"] += 1
    for k in KEYS:
        print(f"{k:14}", dict(by[k]))


if __name__ == "__main__":
    main()
