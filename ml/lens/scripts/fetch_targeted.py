"""Targeted photos for the gaps the stress test found (14 Dec 2026):

  - old, rotten and bruised tomatoes (the model gets 17-26% of them right),
  - whole pomegranates (whole red fruit was answered as tomato with 93-97% confidence),
  - bell peppers / capsicum, which we do not sell (answered as green chilli),
  - rotten bananas and grapes, guavas as sold in India, limes.

Same licence rules as fetch_web.py (CC0, public domain, CC BY, CC BY-SA only), one manifest line per kept photo.
Each photo is checked with the large CLIP model: it is kept only if the photo matches its class prompts better than
the lookalikes and junk (so a "capsicum" search result that is really a green chilli is dropped). Any photo within
perceptual-hash distance 5 of ANY test photo (held-out web photos, catalogue set, every real-world set in data/eval)
is dropped, so nothing here can leak into the tests.

Writes data/web_extra/<cls>/*.jpg, data/web_extra/manifest.jsonl and data/index_extra.json (all split "train").
Usage: python scripts/fetch_targeted.py [--round2]   (round 2 writes data/index_extra2.json, manifest2.jsonl)
"""
import glob
import json
import os
from concurrent.futures import ThreadPoolExecutor

import imagehash
import torch
from PIL import Image
from transformers import CLIPModel, CLIPProcessor

import fetch_web as fw

fw.OUT = os.path.join("data", "web_extra")
MANIFEST = os.path.join(fw.OUT, "manifest.jsonl")
fw.OV_PER_CLASS = 160

PLAN = [
    {"key": "tomato", "q": ["rotten tomatoes", "overripe tomatoes", "bruised tomato", "spoiled tomatoes",
                            "tomatoes in a basket", "tomato vendor india"], "taxon": [],
     "good": ["a photo of tomatoes", "a photo of rotten tomatoes", "a photo of overripe tomatoes"],
     "trap": ["a photo of a pomegranate", "a photo of a red bell pepper", "a photo of red apples", "a bowl of tomato soup"]},
    {"key": "pomegranate", "q": ["whole pomegranates", "pomegranates market", "pomegranate fruit on table",
                                 "red pomegranates", "pomegranate tree fruit"], "taxon": ["Punica granatum"],
     "good": ["a photo of a whole pomegranate fruit", "a photo of pomegranates", "a photo of a pomegranate on a tree"],
     "trap": ["a photo of tomatoes", "a photo of red apples", "a photo of a red bell pepper", "a pomegranate flower"]},
    {"key": "other", "q": ["bell pepper", "capsicum vegetable", "green bell pepper", "red bell peppers",
                           "yellow bell pepper", "stuffed capsicum raw"], "taxon": [],
     "good": ["a photo of a bell pepper", "a photo of capsicum", "a photo of sweet peppers"],
     "trap": ["a photo of green chillies", "a photo of thin hot chili peppers", "a photo of tomatoes"]},
    {"key": "banana", "q": ["overripe bananas", "rotten bananas", "black bananas"], "taxon": [],
     "good": ["a photo of bananas", "a photo of overripe bananas"],
     "trap": ["banana bread", "a photo of plantain chips"]},
    {"key": "grapes", "q": ["rotten grapes", "grapes bunch market"], "taxon": [],
     "good": ["a photo of grapes"], "trap": ["a glass of wine", "a photo of olives"]},
    {"key": "guava", "q": ["guava india", "guavas market", "ripe guava cut"], "taxon": [],
     "good": ["a photo of guava fruit", "a photo of guavas"],
     "trap": ["a photo of a green apple", "a photo of a pear", "a photo of limes"]},
    {"key": "lemon", "q": ["limes market", "nimbu lime india", "green limes"], "taxon": [],
     "good": ["a photo of limes", "a photo of lemons"],
     "trap": ["a photo of guava", "a photo of green apples", "a glass of lemonade"]},
]
# Round 2 (same day): fruit we do not sell that round 1's model mistook for ours on the real-world sets
# (oranges and ber -> lemon, apples -> pomegranate, rotten ber -> tomato). All go to "other".
PLAN2 = [
    {"key": "other", "q": ["oranges fruit", "orange fruit market", "mosambi sweet lime", "rotten orange"],
     "taxon": [], "good": ["a photo of oranges", "a photo of sweet lime fruit", "a photo of a rotten orange"],
     "trap": ["a photo of lemons", "a photo of limes", "a photo of tomatoes"]},
    {"key": "other", "q": ["red apples", "apples market", "rotten apple", "green apples"], "taxon": [],
     "good": ["a photo of apples", "a photo of a rotten apple"],
     "trap": ["a photo of a pomegranate", "a photo of tomatoes", "a photo of guava"]},
    {"key": "other", "q": ["ber fruit", "jujube fruit", "indian jujube"], "taxon": ["Ziziphus mauritiana"],
     "good": ["a photo of jujube fruit", "a photo of ber fruit"],
     "trap": ["a photo of lemons", "a photo of tomatoes", "a photo of guava", "a photo of grapes"]},
    {"key": "other", "q": ["plums fruit", "red plums"], "taxon": [],
     "good": ["a photo of plums"], "trap": ["a photo of tomatoes", "a photo of a pomegranate", "a photo of grapes"]},
]
JUNK = ["a photo of a person", "a screenshot with text", "a logo or an icon", "a painting or a drawing",
        "a cooked dish on a plate", "a packaged product with a label"]


def test_hashes():
    files = [i["file"] for i in json.load(open("data/index.json")) if i["split"] == "test"]
    files += glob.glob("data/catalogue_test/*/*.jpg") + glob.glob("data/eval/*/*/*.jpg")
    hs = []
    for f in files:
        try:
            hs.append(imagehash.phash(Image.open(f).convert("RGB")))
        except Exception:
            pass
    print("test photos hashed:", len(hs), flush=True)
    return hs


def main():
    import sys
    round2 = "--round2" in sys.argv
    plan = PLAN2 if round2 else PLAN
    index_out = "data/index_extra2.json" if round2 else "data/index_extra.json"
    global MANIFEST
    if round2:
        MANIFEST = os.path.join(fw.OUT, "manifest2.jsonl")
    os.makedirs(fw.OUT, exist_ok=True)
    dev = "mps" if torch.backends.mps.is_available() else "cpu"
    name = "openai/clip-vit-large-patch14"
    model = CLIPModel.from_pretrained(name).to(dev).eval()
    proc = CLIPProcessor.from_pretrained(name)
    emb = lambda o: o if torch.is_tensor(o) else o.pooler_output

    def text(prompts):
        t = proc(text=prompts, return_tensors="pt", padding=True).to(dev)
        return torch.nn.functional.normalize(emb(model.get_text_features(**t)), dim=-1)

    th = test_hashes()
    out, man_rows = [], {}
    for cls in plan:
        os.makedirs(os.path.join(fw.OUT, cls["key"]), exist_ok=True)
        items = fw.openverse_items(cls) + fw.inat_items(cls)
        for it in items:  # keep the extra photos apart from the original web set
            it["file"] = it["file"].replace(os.path.join("data", "web", ""), os.path.join(fw.OUT, ""))
        items = list({i["file"]: i for i in items}.values())  # one entry per file
        with ThreadPoolExecutor(12) as pool:
            got = [i for i in pool.map(fw.download, items) if i]
        g_e, t_e = text(cls["good"]), text(cls["trap"] + JUNK)
        kept = dup = drop = 0
        with torch.no_grad():
            for b in range(0, len(got), 64):
                batch = got[b:b + 64]
                ims = [Image.open(i["file"]).convert("RGB") for i in batch]
                ie = torch.nn.functional.normalize(emb(model.get_image_features(**proc(images=ims, return_tensors="pt").to(dev))), dim=-1)
                p = (100 * ie @ torch.cat([g_e, t_e]).T).softmax(-1)[:, :len(cls["good"])].sum(-1).tolist()
                for it, im, pg in zip(batch, ims, p):
                    if pg < 0.6:
                        drop += 1
                        if os.path.exists(it["file"]):
                            os.remove(it["file"])
                        continue
                    h = imagehash.phash(im)
                    if any(h - t <= 5 for t in th):
                        dup += 1
                        if os.path.exists(it["file"]):
                            os.remove(it["file"])
                        continue
                    kept += 1
                    grp = it.get("group") or f"ov_{it['source']}_{it.get('creator')}"
                    out.append({"file": it["file"], "cls": cls["key"], "source": it["source"], "group": grp,
                                "split": "train", "extra": cls["key"]})
                    man_rows[it["file"]] = {k: v for k, v in it.items() if k != "urls"}
        print(f"{cls['key']}: found {len(items)}, downloaded {len(got)}, kept {kept}, "
              f"dropped {drop} (not a clear match), {dup} (too close to a test photo)", flush=True)
    json.dump(out, open(index_out, "w"), indent=0)
    with open(MANIFEST, "w") as fh:
        for r in man_rows.values():
            fh.write(json.dumps(r) + "\n")
    print("extra training photos:", len(out))


if __name__ == "__main__":
    main()
