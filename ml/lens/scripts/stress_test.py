"""Stress-test the shipped lens model on the photos real customers take.

The usual test photos are mostly decent pictures. Here the same held-out photos (never trained on, never used
to set the gate) are spoiled the way cheap phone cameras and real kitchens spoil them, and then sent through
exactly what the app does (JPEG quality 55) before the model sees them. New real-world sets (rotten, damaged,
market and kitchen photos from Indian datasets) are scored the same way: see data/eval/<set>/index.json,
written by scripts/make_eval_sets.py.

Reports, per condition: top-1 / top-3 accuracy, how often the model answers alone (the gate), how often those
answers are right, and how often it wrongly answers a photo of something we do not sell.

Usage: PYTHONPATH=scripts python scripts/stress_test.py [--sets] [--out runs/stress.json]
"""
import argparse
import hashlib
import io
import json
import os
import random

import numpy as np
import onnxruntime as ort
from PIL import Image, ImageEnhance, ImageFilter
from torch.utils.data import DataLoader, Dataset

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
# The shipped model by default; LENS_MODEL_DIR points at a candidate (e.g. runs/robust/E) to test it the same way.
API_MODEL = os.environ.get("LENS_MODEL_DIR") or os.path.join(ROOT, "..", "..", "apps", "api", "models", "lens")
APP_JPEG_QUALITY = 55
gate = json.load(open(os.path.join(API_MODEL, "gate.json")))
KEYS, OTHER = gate["keys"], gate["keys"].index("other")
ALLOW = np.array([gate["keys"].index(k) for k in gate["allow"]])
THR = gate["threshold"]
# Stricter per-product thresholds (lens-model.js modelAnswer honours the same field).
PTHR = np.array([max(THR, gate.get("productThreshold", {}).get(k, THR)) for k in gate["keys"]])
MEAN, STD = np.array(gate["mean"], np.float32), np.array(gate["std"], np.float32)


def jpeg(im, q):
    buf = io.BytesIO()
    im.save(buf, "JPEG", quality=q)
    buf.seek(0)
    return Image.open(buf).convert("RGB")


def noise(im, sigma, seed):
    a = np.asarray(im, np.float32)
    a = a + np.random.default_rng(seed).normal(0, sigma, a.shape)
    return Image.fromarray(np.clip(a, 0, 255).astype(np.uint8))


def low_res(im, side):
    w, h = im.size
    s = side / max(w, h)
    return im.resize((max(1, int(w * s)), max(1, int(h * s))), Image.BILINEAR)


def motion(im, k):
    """Sideways smear of k pixels, like a hand moving while the shutter is open."""
    a = np.asarray(im, np.float32)
    out = sum(np.roll(a, i - k // 2, axis=1) for i in range(k)) / k
    return Image.fromarray(np.clip(out, 0, 255).astype(np.uint8))


def cast(im, r, g, b):
    a = np.asarray(im, np.float32) * np.array([r, g, b], np.float32)
    return Image.fromarray(np.clip(a, 0, 255).astype(np.uint8))


def far(im, seed):
    """The item small in the frame, off-centre, on a plain counter-coloured background."""
    rnd = random.Random(seed)
    w, h = im.size
    s = rnd.uniform(0.45, 0.6)
    small = im.resize((int(w * s), int(h * s)), Image.BILINEAR)
    bg = Image.new("RGB", (w, h), tuple(rnd.randint(90, 170) for _ in range(3)))
    bg = noise(bg, 12, seed)
    bg.paste(small, (rnd.randint(0, w - small.width), rnd.randint(0, h - small.height)))
    return bg


# Each condition copies something a real customer's photo does. Parameters are fixed so runs are comparable.
CONDITIONS = {
    "clean (as the app sends it)": lambda im, s: im,
    "budget camera, 480 px": lambda im, s: low_res(im, 480),
    "very low resolution, 240 px": lambda im, s: low_res(im, 240),
    "slightly out of focus": lambda im, s: im.filter(ImageFilter.GaussianBlur(1.5)),
    "badly out of focus": lambda im, s: im.filter(ImageFilter.GaussianBlur(3)),
    "shaky hand (motion blur)": lambda im, s: motion(im, 11),
    "dim kitchen, grainy": lambda im, s: noise(ImageEnhance.Brightness(im).enhance(0.4), 14, s),
    "harsh light, washed out": lambda im, s: ImageEnhance.Contrast(ImageEnhance.Brightness(im).enhance(1.6)).enhance(0.7),
    "yellow tube light": lambda im, s: cast(im, 1.12, 1.0, 0.68),
    "WhatsApp-forwarded (JPEG q20)": lambda im, s: jpeg(low_res(im, 800), 20),
    "tilted 25 degrees": lambda im, s: im.rotate(25, resample=Image.BILINEAR, expand=False, fillcolor=(128, 120, 110)),
    "small in the frame": lambda im, s: far(im, s),
    "worst case: dim + grainy + blurry + 320 px": lambda im, s: jpeg(
        noise(ImageEnhance.Brightness(low_res(im, 320).filter(ImageFilter.GaussianBlur(1.2))).enhance(0.5), 12, s), 35),
}


def model_input(im):
    """The API's preprocessing (apps/api/src/lib/lens-model.js): short side to 248 (bicubic), centre 224."""
    w, h = im.size
    s = gate["resize"] / min(w, h)
    im = im.resize((max(gate["resize"], round(w * s)), max(gate["resize"], round(h * s))), Image.BICUBIC)
    w, h = im.size
    l, t = (w - gate["size"]) // 2, (h - gate["size"]) // 2
    im = im.crop((l, t, l + gate["size"], t + gate["size"]))
    a = (np.asarray(im, np.float32) / 255.0 - MEAN) / STD
    return a.transpose(2, 0, 1)


class DS(Dataset):
    def __init__(self, items, cond):
        self.items, self.cond = items, cond

    def __len__(self):
        return len(self.items)

    def __getitem__(self, i):
        it = self.items[i]
        try:
            im = Image.open(it["file"]).convert("RGB")
        except Exception:
            im = Image.new("RGB", (256, 256))
        seed = int(hashlib.sha1(it["file"].encode()).hexdigest()[:8], 16)
        im = jpeg(self.cond(im, seed), APP_JPEG_QUALITY)
        return model_input(im), KEYS.index(it["cls"])


_sess = None


def run(items, cond):
    global _sess
    if _sess is None:
        _sess = ort.InferenceSession(os.path.join(API_MODEL, "lens.onnx"), providers=["CPUExecutionProvider"])
    sess = _sess
    P, Y = [], []
    for x, y in DataLoader(DS(items, cond), batch_size=64, num_workers=0):
        z = sess.run(None, {sess.get_inputs()[0].name: x.numpy()})[0]
        z = np.exp(z - z.max(1, keepdims=True))
        P.append(z / z.sum(1, keepdims=True))
        Y.append(y.numpy())
    return np.concatenate(P), np.concatenate(Y)


def score(P, Y):
    c, p = P.max(1), P.argmax(1)
    top3 = np.argsort(-P, 1)[:, :3]
    prod = Y != OTHER
    ans = (c >= PTHR[p]) & np.isin(p, ALLOW)
    out = {"n": int(prod.sum()), "n_other": int((~prod).sum())}
    if prod.any():
        out.update(top1=float((p[prod] == Y[prod]).mean()), top3=float((top3[prod] == Y[prod, None]).any(1).mean()),
                   answered=int((ans & prod).sum()), answered_right=int((ans & prod & (p == Y)).sum()))
        out["answer_rate"] = out["answered"] / out["n"]
        out["answer_acc"] = out["answered_right"] / max(1, out["answered"])
        wrong = ans & prod & (p != Y)
        out["wrong_examples"] = [[KEYS[Y[i]], KEYS[p[i]], round(float(c[i]), 2)] for i in np.where(wrong)[0][:8]]
    if (~prod).any():
        out["other_wrongly_answered"] = int((ans & ~prod).sum())
    return out


def held_out():
    idx = json.load(open(os.path.join(ROOT, "data", "index.json")))
    te = [dict(i, file=os.path.join(ROOT, i["file"])) for i in idx if i["split"] == "test"]
    B = [i for i in te if int(hashlib.sha1(i["group"].encode()).hexdigest(), 16) % 2 == 1]
    cat_dir = os.path.join(ROOT, "data", "catalogue_test")
    cat = [{"file": os.path.join(cat_dir, k, f), "cls": k} for k in sorted(os.listdir(cat_dir))
           for f in sorted(os.listdir(os.path.join(cat_dir, k)))]
    return B, cat


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--sets", action="store_true", help="also score data/eval/*/index.json")
    ap.add_argument("--only-sets", action="store_true")
    ap.add_argument("--out", default=os.path.join(ROOT, "runs", "stress.json"))
    a = ap.parse_args()
    res = {"threshold": THR, "allow": gate["allow"], "conditions": {}, "sets": {}}
    if not a.only_sets:
        B, cat = held_out()
        for name, fn in CONDITIONS.items():
            r = {"held-out web photos": score(*run(B, fn)), "catalogue phone-like": score(*run(cat, fn))}
            res["conditions"][name] = r
            h, c = r["held-out web photos"], r["catalogue phone-like"]
            print(f"{name:45s} top1 {100*h['top1']:5.1f}%  answers {100*h['answer_rate']:5.1f}% @ "
                  f"{100*h['answer_acc']:5.1f}% right  not-ours wrongly {h['other_wrongly_answered']:3d}/{h['n_other']} | "
                  f"catalogue top1 {100*c['top1']:5.1f}% answers {c['answered']}/{c['n']} @ {100*c['answer_acc']:.0f}%",
                  flush=True)
    if a.sets or a.only_sets:
        ev = os.path.join(ROOT, "data", "eval")
        for name in sorted(os.listdir(ev)) if os.path.isdir(ev) else []:
            f = os.path.join(ev, name, "index.json")
            if not os.path.exists(f):
                continue
            items = json.load(open(f))
            groups = {}
            for it in items:
                groups.setdefault(it.get("subset", "all"), []).append(it)
            res["sets"][name] = {}
            for sub, its in sorted(groups.items()):
                r = score(*run(its, CONDITIONS["clean (as the app sends it)"]))
                res["sets"][name][sub] = r
                line = f"{name}/{sub}: n {r['n']}"
                if r["n"]:
                    line += (f" top1 {100*r['top1']:.1f}% top3 {100*r['top3']:.1f}% answers {100*r['answer_rate']:.1f}%"
                             f" @ {100*r['answer_acc']:.1f}% right")
                if r["n_other"]:
                    line += f" | not-ours {r['n_other']}, wrongly answered {r['other_wrongly_answered']}"
                print(line, flush=True)
    json.dump(res, open(a.out, "w"), indent=1)


if __name__ == "__main__":
    main()
