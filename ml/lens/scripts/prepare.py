"""Build the training index: gather every photo, drop junk, split train / val / test.

Steps
  1. Collect photos from the web fetch (data/web), the datasets (data/raw/*) and map each to a class.
  2. Junk filter (web photos only): a large CLIP model scores each photo against "raw produce"
     prompts and against junk prompts (people, text, logos, cooked dishes, and per-class traps such
     as chicken drumsticks). A photo is dropped when junk wins.
  3. Split by GROUP, never by photo: an iNaturalist observation, an Openverse photographer, or a
     dataset file stem is one group, so near-identical shots never sit on both sides of the split.
     Grocery Store Dataset keeps its own test split.
  4. Near-duplicate removal: a perceptual hash; any train/val photo within distance 5 of a test
     photo is removed from train/val.

Writes data/index.json: [{file, cls, split, source, group}], and data/dropped.json for review.
"""
import hashlib
import json
import os
import sys
from collections import Counter, defaultdict

import imagehash
import torch
from PIL import Image
from transformers import CLIPModel, CLIPProcessor

CLASSES = json.load(open("classes.json"))["classes"]
KEYS = [c["key"] for c in CLASSES]
NAMES = {
    "menthi": "fenugreek leaves", "coriander": "coriander leaves", "curry": "curry leaves",
    "okra": "okra", "tomato": "tomatoes", "spring": "spring onions", "ginger": "ginger root",
    "garlic": "garlic", "chilli": "green chillies", "onion": "onions", "lemon": "lemons",
    "brinjal": "eggplant", "thota": "amaranth leaves", "carrot": "carrots", "beet": "beetroot",
    "cabbage": "cabbage", "mint": "mint leaves", "radish": "white radish", "cucumber": "cucumbers",
    "pumpkin": "pumpkin", "drumstick": "moringa drumstick pods", "gongura": "roselle leaves",
    "karela": "bitter gourd", "potato": "potatoes", "cauli": "cauliflower", "bottle": "bottle gourd",
    "snake": "snake gourd", "cluster": "cluster beans", "frenchbean": "green beans",
    "broadbean": "flat beans", "banana": "bananas", "papaya": "papaya", "guava": "guava",
    "grapes": "green grapes", "palak": "spinach leaves", "ponnaganti": "joyweed leaves",
    "ridge": "ridge gourd", "pomegranate": "pomegranate", "kale": "kale", "bathua": "lambsquarters leaves",
    "agathi": "agathi leaves", "colocasia": "taro leaves", "peas": "green peas",
    "moringaleaf": "moringa leaves", "purslane": "purslane", "dill": "dill", "sorrel": "sorrel leaves",
    "mustard": "mustard greens", "basella": "malabar spinach", "lettuce": "lettuce", "avocado": "avocado",
}
GOOD = [
    "a photo of fresh raw {n}",
    "a photo of {n} at a vegetable market",
    "a photo of a {n} plant",
    "a close-up photo of {n}",
]
BAD = [
    "a photo of a person", "a portrait of a man or woman", "a screenshot with text",
    "a page of a book or a document", "a map or a diagram", "a logo or an icon",
    "a painting or a drawing", "a photo of a building", "a photo of an animal",
    "a cooked dish on a plate", "a bowl of curry", "a packaged product with a label",
]
TRAPS = {
    "radish": ["red radishes"], "beet": ["red radishes"], "cucumber": ["zucchini"], "karela": ["a cucumber"],
    "frenchbean": ["a bowl of cooked green beans"], "peas": ["a bowl of cooked peas"], "papaya": ["a cantaloupe melon"],
    "guava": ["a green apple", "a pear"], "palak": ["a bowl of spinach soup"],
    "drumstick": ["fried chicken drumsticks", "a drum and drumsticks"],
    "mint": ["a coin", "mint candy"], "lemon": ["a glass of lemonade"], "potato": ["french fries", "potato chips"],
    "tomato": ["tomato soup", "ketchup", "red bell peppers"], "banana": ["banana bread"], "pumpkin": ["a carved halloween pumpkin"],
    "cucumber": ["a sea cucumber"], "curry": ["a bowl of curry"], "dill": ["pickles in a jar"],
    "chilli": ["a bowl of chili con carne", "red chili powder", "bell peppers", "capsicum", "cherry tomatoes"], "garlic": ["garlic bread"],
    "onion": ["onion rings", "a bulb of garlic"], "grapes": ["a glass of wine"], "avocado": ["guacamole"],
    "kale": ["kale chips", "a head of lettuce"], "cabbage": ["coleslaw"], "spring": ["a field of spring flowers"],
}


def collect():
    items = []
    seen = set()
    # web
    for line in open("data/web/manifest.jsonl"):
        r = json.loads(line)
        if r["file"] in seen or not os.path.exists(r["file"]):
            continue
        seen.add(r["file"])
        grp = r.get("group") or f"ov_{r['source']}_{r.get('creator') or r['id']}"
        items.append({"file": r["file"], "cls": r["cls"], "source": r["source"], "group": grp, "web": True})
    # datasets: any path component equal to a ds name maps to that class
    ds_map = {}
    for c in CLASSES:
        for n in c["ds"]:
            ds_map[n.lower()] = c["key"]
    for root_name in ("banglavegnet224", "banglavegnet", "grocerystore"):
        root = os.path.join("data", "raw", root_name)
        if not os.path.isdir(root):
            continue
        for dirpath, _, files in os.walk(root):
            parts = [p.lower() for p in dirpath.split(os.sep)]
            if "sweet-potato" in parts or "iconic-images-and-descriptions" in parts:
                continue
            cls = None
            for p in reversed(parts):
                if p in ds_map:
                    cls = ds_map[p]
                    break
            if not cls:
                continue
            for f in files:
                if not f.lower().endswith((".jpg", ".jpeg", ".png")):
                    continue
                fp = os.path.join(dirpath, f)
                stem = f.split("_aug")[0].rsplit(".", 1)[0]
                split = None
                if root_name == "grocerystore":
                    split = "test" if "/test/" in fp else ("val" if "/val/" in fp else "train")
                    grp = f"gs_{stem}"
                else:
                    grp = f"bv_{cls}_{stem}"
                items.append({"file": fp, "cls": cls, "source": root_name, "group": grp, "web": False, "fixed": split})
    return items


@torch.no_grad()
def junk_filter(items):
    dev = "mps" if torch.backends.mps.is_available() else "cpu"
    name = "openai/clip-vit-large-patch14"
    model = CLIPModel.from_pretrained(name).to(dev).eval()
    proc = CLIPProcessor.from_pretrained(name)

    def feats(out):
        # transformers 5 returns a model output; older versions return the tensor itself
        return out if torch.is_tensor(out) else out.pooler_output

    def text_emb(prompts):
        t = proc(text=prompts, return_tensors="pt", padding=True).to(dev)
        e = feats(model.get_text_features(**t))
        return torch.nn.functional.normalize(e, dim=-1)

    bad_e = text_emb(BAD)
    keep, dropped = [], []
    by_cls = defaultdict(list)
    for it in items:
        by_cls[it["cls"]].append(it)
    for cls, its in by_cls.items():
        web = [i for i in its if i["web"]]
        keep += [i for i in its if not i["web"]]
        if cls == "other" or not web:
            keep += web
            continue
        good_e = text_emb([g.format(n=NAMES[cls]) for g in GOOD])
        trap_e = text_emb(TRAPS.get(cls, [])) if cls in TRAPS else None
        for b in range(0, len(web), 64):
            batch = web[b : b + 64]
            ims = []
            for i in batch:
                try:
                    ims.append(Image.open(i["file"]).convert("RGB"))
                except Exception:
                    ims.append(Image.new("RGB", (224, 224)))
            px = proc(images=ims, return_tensors="pt").to(dev)
            ie = torch.nn.functional.normalize(feats(model.get_image_features(**px)), dim=-1)
            allt = torch.cat([good_e, bad_e] + ([trap_e] if trap_e is not None else []))
            logits = 100 * ie @ allt.T
            p = logits.softmax(-1)
            g = p[:, : len(GOOD)].sum(-1)
            for i, gi in zip(batch, g.tolist()):
                (keep if gi >= 0.5 else dropped).append({**i, "good": round(gi, 3)})
        print(f"filter {cls}: kept {sum(1 for k in keep if k['cls']==cls)} dropped {sum(1 for d in dropped if d['cls']==cls)}", flush=True)
    return keep, dropped


def split_of(group):
    h = int(hashlib.sha1(group.encode()).hexdigest(), 16) % 100
    return "test" if h < 15 else ("val" if h < 25 else "train")


def main():
    items = collect()
    print("collected", len(items), Counter(i["cls"] for i in items).most_common())
    if "--no-filter" in sys.argv:
        keep, dropped = items, []
    else:
        keep, dropped = junk_filter(items)
    for i in keep:
        i["split"] = i.pop("fixed", None) or split_of(i["group"])
    # near-duplicate removal across splits
    hashes = {}
    for i in keep:
        try:
            hashes[i["file"]] = imagehash.phash(Image.open(i["file"]).convert("RGB"))
        except Exception:
            hashes[i["file"]] = None
    test_h = [hashes[i["file"]] for i in keep if i["split"] == "test" and hashes[i["file"]] is not None]
    final, dup = [], 0
    for i in keep:
        h = hashes[i["file"]]
        if h is None:
            continue
        if i["split"] != "test" and any(h - t <= 5 for t in test_h):
            dup += 1
            continue
        final.append(i)
    # within-test exact duplicates
    seen_h, out = set(), []
    for i in final:
        k = (i["split"], str(hashes[i["file"]]))
        if i["split"] == "test" and k in seen_h:
            continue
        seen_h.add(k)
        out.append({k2: v for k2, v in i.items() if k2 in ("file", "cls", "split", "source", "group")})
    json.dump(out, open("data/index.json", "w"))
    json.dump(dropped, open("data/dropped.json", "w"))
    c = Counter((i["cls"], i["split"]) for i in out)
    print(f"removed {dup} near-duplicates of test photos")
    print(f"{'class':12} train  val test")
    for k in KEYS:
        print(f"{k:12} {c[(k,'train')]:5} {c[(k,'val')]:4} {c[(k,'test')]:4}")
    print("total", len(out))


if __name__ == "__main__":
    main()
