"""Train and compare heads that also know the Indian vegetables and fruits we do not sell (classes_india.json).

Same frozen CLIP encoder as the shipped model, so every photo is turned into 768 numbers once (cached in
runs/robust and runs/india) and a new head trains in about a minute. Compared, one change at a time:

  now       the recipe that ships today (52 classes)
  india     + the new classes and the new photos of the products we sell
  no-plant  india, without flower / seedling / seed / leaf / whole-plant photos of things sold as fruit or pods
  colour    the better of those + a 24-colour summary of the photo (how much of it is near each colour)
  text      the better of those, started from what CLIP's own text side says each name looks like

Measured on photos never trained on. "ours" = the products we sell.
Usage: HF_HUB_OFFLINE=1 PYTHONPATH=scripts python scripts/india_head.py
"""
import glob
import hashlib
import json
import os
import re

import numpy as np
import torch
from PIL import Image
from torch.utils.data import DataLoader, Dataset

# The 51 things we sell come from the first Drishti's gate, kept in base/gate.json: the shipped model's own
# list now also holds what we do not sell, and must never be mistaken for it.
os.environ["LENS_MODEL_DIR"] = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "base")
import robust_head as rh
import stress_test as st
from prepare_india import LEAFY

ROOT = rh.ROOT
OUT = os.path.join(ROOT, "runs", "india")
os.makedirs(OUT, exist_ok=True)
IND = json.load(open(os.path.join(ROOT, "classes_india.json")))
OLD = st.KEYS  # the shipped 52, "other" last
KEYS = [k for k in OLD if k != "other"] + [c["key"] for c in IND if c["new"] and c["key"] not in OLD] + ["other"]
OTHER = KEYS.index("other")
OURS = np.array([KEYS.index(k) for k in OLD if k != "other"])
CLEAN = "clean (as the app sends it)"
DEV = rh.DEV

# Photos that were "other" until now but say what they are in their folder name or search words.
FOLDER = {"ash gourd": "ashgourd", "broccoli": "broccoli", "capsicum": "capsicum", "pepper": "capsicum",
          "coconut": "coconut", "elephant foot yam": "yam", "gooseberry": "amla", "kohlrabi": "kohlrabi",
          "plantain": "plantain", "pointed gourd": "pointedgourd", "taro": "taroroot", "yardlong bean": "yardlong",
          "zucchini": "zucchini", "apple": "apple", "kiwi": "kiwi", "mango": "mango", "watermelon": "watermelon",
          "cantaloupe": "muskmelon", "galia-melon": "muskmelon", "honeydew-melon": "muskmelon", "nectarine": "peach",
          "orange": "orange", "satsumas": "orange", "passion-fruit": "passionfruit", "peach": "peach", "pear": "pear",
          "pineapple": "pineapple", "plum": "plum", "asparagus": "asparagus", "mushroom": "mushroom"}
QUERY = [(r"pepper|capsicum", "capsicum"), (r"apple", "apple"), (r"mosambi|sweet lime", "mosambi"),
         (r"orange", "orange"), (r"ber fruit|jujube|ziziphus", "ber"), (r"plum", "plum"), (r"mang", "mango")]
SUBSET = [(r"^apple", "apple"), (r"^jujube", "ber"), (r"^orange", "orange"), (r"^strawberry", "strawberry"),
          (r"^capsicum", "capsicum"), (r"^chilli dried", "dryredchilli")]


def relabel(i, queries):
    if i["cls"] != "other":
        return i["cls"]
    if "subset" in i:
        return next((k for rx, k in SUBSET if re.search(rx, i["subset"])), "other")
    q = queries.get(os.path.relpath(i["file"], ROOT))
    if q:
        return next((k for rx, k in QUERY if re.search(rx, q, re.I)), "other")
    parts = [p.lower() for p in i["file"].split(os.sep)[:-1]]
    if "packages" in parts:
        return "other"
    return next((FOLDER[p] for p in reversed(parts) if p in FOLDER), "other")


PALETTE = torch.tensor([
    [200, 30, 35], [140, 20, 30], [235, 90, 70], [240, 130, 30], [250, 170, 60], [250, 210, 50], [245, 235, 130],
    [200, 215, 90], [140, 180, 60], [90, 140, 45], [50, 95, 35], [25, 55, 25], [150, 185, 140], [95, 30, 80],
    [50, 20, 50], [215, 130, 170], [130, 85, 50], [85, 55, 35], [190, 150, 105], [235, 220, 195], [250, 250, 248],
    [160, 160, 160], [95, 95, 95], [25, 25, 25]], dtype=torch.float32) / 255


def colour(x01):
    """How much of the photo is near each of 24 colours. Written with plain maths so it fits inside the ONNX file."""
    d = ((x01[:, None] - PALETTE.to(x01.device)[None, :, :, None, None]) ** 2).sum(2)
    return torch.softmax(-d * 120, dim=1).mean((2, 3))


class DS(Dataset):
    def __init__(self, items, cond):
        self.d = rh.FDS([dict(i, cls="other") for i in items], cond)

    def __len__(self):
        return len(self.d)

    def __getitem__(self, k):
        return self.d[k][0]


CLIP = "vit_base_patch16_clip_224.openai"  # the first Drishti's encoder: its features are the files straight in OUT
ENC = os.environ.get("LENS_ENC", CLIP)  # a timm image encoder; each has its own cache folder
SHIPPED_ENC = ENC == CLIP
_enc = None


@torch.no_grad()
def feats(tag, items, cond, clip_cache=None):
    """(image features, colour features). Cached per photo, so adding photos only costs the new ones.
    clip_cache: an existing runs/robust file holding the same photos through the shipped encoder."""
    global _enc
    d = OUT if SHIPPED_ENC else os.path.join(OUT, ENC)
    os.makedirs(d, exist_ok=True)
    f = os.path.join(d, tag + ".npz")
    files = [os.path.relpath(i["file"], ROOT) for i in items]
    have = {}
    if os.path.exists(f):
        z = np.load(f)
        if "f" in z:
            have = {n: k for k, n in enumerate(z["f"].tolist())}
        elif len(z["X"]) == len(items):
            have = {n: k for k, n in enumerate(files)}
        oX, oC = z["X"], z["C"]
    todo = [k for k, n in enumerate(files) if n not in have]
    if not todo:
        o = [have[n] for n in files]
        return oX[o], oC[o]
    old = np.load(clip_cache)["X"] if clip_cache and SHIPPED_ENC else None
    assert old is None or len(old) == len(items), (tag, len(old), len(items))
    if old is None and _enc is None:
        import timm
        m = timm.create_model(ENC, pretrained=True, num_classes=0).eval().to(DEV)
        _enc = (m, *[torch.tensor(m.pretrained_cfg[k], device=DEV)[None, :, None, None] for k in ("mean", "std")])
    mean, std = torch.tensor(st.MEAN)[None, :, None, None], torch.tensor(st.STD)[None, :, None, None]
    X, C = [], []
    for x in DataLoader(DS([items[k] for k in todo], cond), batch_size=128, num_workers=8):
        px = (x * std + mean).to(DEV)
        C.append(colour(px).cpu().numpy())
        if old is None:
            X.append(torch.nn.functional.normalize(_enc[0]((px - _enc[1]) / _enc[2]).float(), dim=-1).cpu().numpy())
    X, C = (old[todo] if old is not None else np.concatenate(X)), np.concatenate(C)
    aX, aC = np.zeros((len(items), X.shape[1]), np.float32), np.zeros((len(items), C.shape[1]), np.float32)
    aX[todo], aC[todo] = X, C
    for k, n in enumerate(files):
        if n in have:
            aX[k], aC[k] = oX[have[n]], oC[have[n]]
    np.savez(f, X=aX, C=aC, f=np.array(files))
    print("  features", tag, len(todo), "new of", len(items), flush=True)
    return aX, aC


def fit(X, y, n, C=8.0, W0=None, steps=400):
    """Multinomial logistic regression, classes balanced, same objective as scikit-learn's, on the graphics chip.
    W0: start from (and stay near) these weights instead of zero."""
    Xt, yt = torch.tensor(X, device=DEV), torch.tensor(y, device=DEV)
    cnt = torch.bincount(yt, minlength=n).clamp(min=1).float()
    w = (len(y) / (n * cnt))[yt]
    P = torch.zeros(X.shape[1], n, device=DEV) if W0 is None else torch.tensor(W0, device=DEV, dtype=torch.float32)
    W, b = P.clone().requires_grad_(True), torch.zeros(n, device=DEV, requires_grad=True)
    opt = torch.optim.LBFGS([W, b], lr=1, max_iter=steps, history_size=12, line_search_fn="strong_wolfe",
                            tolerance_grad=1e-7, tolerance_change=1e-10)

    def loss():
        opt.zero_grad()
        ce = torch.nn.functional.cross_entropy(Xt @ W + b, yt, reduction="none")
        v = (ce * w).sum() / len(y) + ((W - P) ** 2).sum() / (2 * C * len(y))
        v.backward()
        return v

    opt.step(loss)
    return W.detach().cpu().numpy(), b.detach().cpu().numpy()


def prob(X, W, b):
    z = X @ W + b
    z = np.exp(z - z.max(1, keepdims=True))
    return z / z.sum(1, keepdims=True)


def load():
    """Every photo set: name -> (items with their new class, clip, colour)."""
    q = {}
    for n in ("", "2", "3"):
        for line in open(os.path.join(ROOT, f"data/web_extra/manifest{n}.jsonl")):
            r = json.loads(line)
            q[r["file"]] = r.get("query") or ""
    R = os.path.join(ROOT, "runs", "robust")

    def rooted(its):
        return [dict(i, file=i["file"] if os.path.isabs(i["file"]) else os.path.join(ROOT, i["file"])) for i in its]

    def lab(its):
        return [dict(i, cls=relabel(i, q)) for i in its]

    idx = rooted(json.load(open(os.path.join(ROOT, "data/index.json"))))
    tr, te = [i for i in idx if i["split"] != "test"], [i for i in idx if i["split"] == "test"]
    vd = os.path.join(ROOT, "data/raw/vegrec_train")
    vr = [{"file": os.path.join(vd, v, f), "cls": v.lower()} for v in sorted(os.listdir(vd))
          for f in sorted(os.listdir(os.path.join(vd, v))) if f.lower().endswith(".jpg")]
    S = {"train": {}, "test": {}}

    def add(kind, name, items, cond, cache=None):
        S[kind][name] = (lab(items), *feats(name, items, cond, os.path.join(R, cache + ".npz") if cache else None))

    add("train", "base", tr, CLEAN, "train_clean")
    add("train", "base_bad", tr, "random", "train_bad1")
    add("train", "vegrec", vr, CLEAN, "vegrec_train")
    add("train", "vegrec_bad", vr, "random", "vegrec_train_bad")
    for n in ("", "2", "3"):
        x = rooted(json.load(open(os.path.join(ROOT, f"data/index_extra{n}.json"))))
        x = [i for i in x if i.get("split", "train") == "train"]
        add("train", f"extra{n}", x, CLEAN)
        add("train", f"extra{n}_bad", x, "random")
    ind = rooted(json.load(open(os.path.join(ROOT, "data/index_india.json"))))
    ind = [i for i in ind if i["cls"] in KEYS]
    itr, ite = [i for i in ind if i["split"] != "test"], [i for i in ind if i["split"] == "test"]
    add("train", "india", itr, CLEAN)
    add("train", "india_bad", itr, "random")
    half = lambda i: int(hashlib.sha1(i["group"].encode()).hexdigest(), 16) % 2
    S["half"] = np.array([half(i) for i in te])
    S["iplant"] = np.array([i["view"] in PLANT and i["cls"] not in LEAFY for i in ite])
    S["ihalf"] = np.array([half(i) for i in ite])
    for n, c in enumerate(st.CONDITIONS):
        if os.environ.get("QUICK") and n not in (0, 11, 12):
            continue
        add("test", f"test_{n:02d}", te, c, f"test_{n:02d}")
        add("test", f"india_test_{n:02d}", ite, c)
    cat = [{"file": f, "cls": os.path.basename(f)[:-4]} for f in sorted(glob.glob(os.path.join(ROOT, "data/catalogue/*.jpg")))]
    add("test", "catalogue", cat, CLEAN)
    _, phone = st.held_out()
    add("test", "catalogue_phone", phone, CLEAN, "cat_00")
    for name in ("vegrec", "vegnet", "fruitnet", "freshrotten"):
        its = json.load(open(os.path.join(ROOT, f"data/eval/{name}/index.json")))
        its = [dict(i, cls="dryredchilli") if i["subset"] == "chilli dried" else i for i in its]
        add("test", f"eval_{name}", its, CLEAN, f"eval_{name}")
    return S


def acc(P, y, m=None):
    m = np.ones(len(y), bool) if m is None else m
    if not m.any():
        return None
    o = np.argsort(-P[m], 1)[:, :3]
    return round(100 * float((o[:, 0] == y[m]).mean()), 1), round(100 * float((o == y[m, None]).any(1).mean()), 1), int(m.sum())


def labels(items, keys=KEYS):
    return np.array([keys.index(i["cls"]) if i["cls"] in keys else keys.index("other") for i in items])


def report(name, f):
    """f(clip, colour) -> probabilities over KEYS."""
    r = {"name": name}
    for c, n in (("clean", 0), ("small", 11), ("worst", 12)):
        its, X, C = S["test"][f"test_{n:02d}"]
        y = labels(its)
        P, B = f(X, C), S["half"] == 1
        ours = np.isin(y, OURS)
        r[f"old test, ours ({c})"] = acc(P, y, B & ours)
        its, X, C = S["test"][f"india_test_{n:02d}"]
        y = labels(its)
        P, B = f(X, C), S["ihalf"] == 1
        ours = np.isin(y, OURS)
        r[f"new test, ours ({c})"] = acc(P, y, B & ours)
        r[f"new test, not sold ({c})"] = acc(P, y, B & ~ours)
    for s in ("catalogue", "catalogue_phone", "eval_vegrec", "eval_vegnet", "eval_fruitnet", "eval_freshrotten"):
        its, X, C = S["test"][s]
        y = labels(its)
        P, ours = f(X, C), np.isin(y, OURS)
        r[s + ", ours"] = acc(P, y, ours)
        if (~ours).any():
            r[s + ", not sold"] = acc(P, y, ~ours)
    print(f"\n=== {name}", flush=True)
    for k, v in r.items():
        if k != "name" and v:
            print(f"  {k:38s} top1 {v[0]:5.1f}  top3 {v[1]:5.1f}  n {v[2]}", flush=True)
    return r


def stack(keep=lambda i: True, skip=()):
    X, C, y = [], [], []
    for n, (its, x, c) in S["train"].items():
        if n in skip:
            continue
        m = np.array([keep(i) for i in its])
        X.append(x[m]); C.append(c[m]); y.append(labels(its)[m])
    return np.concatenate(X), np.concatenate(C), np.concatenate(y)


PLANT = {"on the plant", "leaves", "flower", "seedling", "seeds"}


def no_plant(i):
    return i.get("view") not in PLANT or i["cls"] in LEAFY


def text_weights():
    """CLIP ViT-B/16's own text side, averaged over a few ways of saying each name."""
    from transformers import CLIPModel, CLIPTokenizer
    from prepare import NAMES
    word = {**NAMES, **{c["key"]: c["word"] for c in IND}}
    n = "openai/clip-vit-base-patch16"
    m, t = CLIPModel.from_pretrained(n).eval(), CLIPTokenizer.from_pretrained(n)
    W = []
    with torch.no_grad():
        for k in KEYS:
            ps = ([p.format(word[k]) for p in ("a photo of {}", "fresh {} at a vegetable market", "{} cut open",
                                               "{} on a kitchen table")]
                  if k != "other" else ["a photo of a person", "a packet of food", "a room", "a document", "an animal"])
            o = m.get_text_features(**t(ps, return_tensors="pt", padding=True))
            o = o if torch.is_tensor(o) else o.pooler_output
            W.append(torch.nn.functional.normalize(torch.nn.functional.normalize(o, dim=-1).mean(0), dim=-1).numpy())
    W = np.stack(W, 1)
    return W


if __name__ == "__main__":
    print("encoder", ENC, flush=True)
    S = load()
    res = []
    # today's recipe: old classes only, without the new photos
    X, C, _ = stack(skip=("india", "india_bad", "extra3", "extra3_bad"))
    yo = np.concatenate([labels(its, OLD) for n, (its, *_x) in S["train"].items()
                         if n not in ("india", "india_bad", "extra3", "extra3_bad")])
    W, b = fit(X, yo, len(OLD))
    back = np.array([KEYS.index(k) for k in OLD])

    def now(X, C):
        P = np.zeros((len(X), len(KEYS)))
        P[:, back] = prob(X, W, b)
        return P
    res.append(report("now (today's recipe)", now))

    X, C, y = stack()
    print("training photos, copies included:", len(y), "classes", len(KEYS))
    W1, b1 = fit(X, y, len(KEYS))
    res.append(report("india", lambda X, C: prob(X, W1, b1)))
    if os.environ.get("QUICK"):
        raise SystemExit
    Xn, Cn, yn = stack(no_plant)
    print("without plant views:", len(yn))
    W2, b2 = fit(Xn, yn, len(KEYS))
    res.append(report("no-plant", lambda X, C: prob(X, W2, b2)))
    for s in (0.5, 2.0):
        W3, b3 = fit(np.concatenate([X, s * C], 1).astype(np.float32), y, len(KEYS))
        res.append(report(f"colour x{s}", lambda X, C: prob(np.concatenate([X, s * C], 1), W3, b3)))
    print("colour alone:")
    W4, b4 = fit(C.astype(np.float32), y, len(KEYS), C=1000)
    res.append(report("colour alone", lambda X, C: prob(C, W4, b4)))
    json.dump(res, open(os.path.join(OUT, "compare.json"), "w"), indent=1)
