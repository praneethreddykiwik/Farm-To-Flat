"""Experiment: does training the head on bad-camera copies (and Indian kitchen photos) help on real customers' photos?

Everything is compared in one place, with the same frozen CLIP encoder (fp32), on the same photos:
  A. the shipped head (trained on clean photos only)
  B. head trained on clean + bad-camera copies of the training photos
  C. B + the Vegetable Recognition Dataset's own "Train data" folder (Indian kitchen/market photos)
For each head the gate is chosen exactly as for the shipped model (threshold where answered produce photos on
test half A are >= 97% right; products >= 95% right with >= 5 answers), on half A under clean AND degraded
conditions, then reported on half B, the catalogue set, and the real-world sets in data/eval (never trained on,
except vegrec/Test in C, which shares photographer and setting with vegrec/Train: that number is flagged).

Features are cached in runs/robust/ so re-runs only refit heads.
Usage: PYTHONPATH=scripts python scripts/robust_head.py
"""
import hashlib
import json
import os
import random

import numpy as np
import timm
import torch
from PIL import Image
from sklearn.linear_model import LogisticRegression
from torch.utils.data import DataLoader, Dataset

import stress_test as st

ROOT = st.ROOT
OUT = os.path.join(ROOT, "runs", "robust")
os.makedirs(OUT, exist_ok=True)
KEYS, OTHER = st.KEYS, st.OTHER
DEV = "mps" if torch.backends.mps.is_available() else "cpu"
BAD = [k for k in st.CONDITIONS if not k.startswith("clean")]


class FDS(Dataset):
    """Photo -> condition -> app JPEG -> model input. cond is a name, or 'random' (one bad condition per photo)."""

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
        seed = int(hashlib.sha1((it["file"] + str(self.cond)).encode()).hexdigest()[:8], 16)
        name = random.Random(seed).choice(BAD) if self.cond == "random" else self.cond
        im = st.jpeg(st.CONDITIONS[name](im, seed), st.APP_JPEG_QUALITY)
        return torch.from_numpy(st.model_input(im)), KEYS.index(it["cls"])


_enc = None


@torch.no_grad()
def feats(tag, items, cond):
    global _enc
    f = os.path.join(OUT, f"{tag}.npz")
    if os.path.exists(f):
        z = np.load(f)
        return z["X"], z["y"]
    if _enc is None:
        _enc = timm.create_model(st.gate["arch"], pretrained=True, num_classes=0).eval().to(DEV)
    X, Y = [], []
    for x, y in DataLoader(FDS(items, cond), batch_size=128, num_workers=6, persistent_workers=False):
        z = _enc(x.to(DEV)).float()
        X.append(torch.nn.functional.normalize(z, dim=-1).cpu().numpy())
        Y.append(y.numpy())
    X, Y = np.concatenate(X), np.concatenate(Y)
    np.savez(f, X=X, y=Y)
    print(f"  features {tag}: {len(Y)}", flush=True)
    return X, Y


def main():
    idx = json.load(open(os.path.join(ROOT, "data", "index.json")))
    for i in idx:
        i["file"] = os.path.join(ROOT, i["file"])
    tr = [i for i in idx if i["split"] != "test"]
    te = [i for i in idx if i["split"] == "test"]
    half = np.array([int(hashlib.sha1(i["group"].encode()).hexdigest(), 16) % 2 for i in te])
    _, cat = st.held_out()

    Xtr, ytr = feats("train_clean", tr, "clean (as the app sends it)")
    Xtr2, ytr2 = feats("train_bad1", tr, "random")
    vr_dir = os.path.join(ROOT, "data", "raw", "vegrec_train")
    vr = [{"file": os.path.join(vr_dir, v, f), "cls": v.lower()} for v in sorted(os.listdir(vr_dir))
          for f in sorted(os.listdir(os.path.join(vr_dir, v))) if f.lower().endswith(".jpg")] if os.path.isdir(vr_dir) else []
    Xvr, yvr = feats("vegrec_train", vr, "clean (as the app sends it)") if vr else (np.zeros((0, Xtr.shape[1])), np.zeros(0, int))
    Xvr2, yvr2 = feats("vegrec_train_bad", vr, "random") if vr else (Xvr, yvr)

    conds = list(st.CONDITIONS)
    TE = {c: feats(f"test_{i:02d}", te, c) for i, c in enumerate(conds)}
    CAT = {c: feats(f"cat_{i:02d}", cat, c) for i, c in enumerate(conds)}
    SETS = {}
    ev = os.path.join(ROOT, "data", "eval")
    for name in sorted(os.listdir(ev)) if os.path.isdir(ev) else []:
        f = os.path.join(ev, name, "index.json")
        if os.path.exists(f):
            items = json.load(open(f))
            X, y = feats(f"eval_{name}", items, "clean (as the app sends it)")
            SETS[name] = (X, y, np.array([i["subset"] for i in items]))
    # The same real-world photos, but as a worse camera would take them.
    for name in ("vegnet", "fruitnet", "freshrotten", "vegrec"):
        if name in SETS:
            f = os.path.join(ev, name, "index.json")
            X, y = feats(f"eval_{name}_worst", json.load(open(f)), conds[-1])
            SETS[name + " (worst camera)"] = (X, y, SETS[name][2])

    heads = {
        "A shipped (clean photos)": (Xtr, ytr),
        "B + bad-camera copies": (np.concatenate([Xtr, Xtr2]), np.concatenate([ytr, ytr2])),
        "C + bad-camera + Indian kitchen photos": (np.concatenate([Xtr, Xtr2, Xvr, Xvr2]),
                                                   np.concatenate([ytr, ytr2, yvr, yvr2])),
    }
    # D: C + the targeted photos from fetch_targeted.py (rotten tomatoes, whole pomegranates, capsicum as
    # "not ours", rotten bananas/grapes, Indian guavas and limes), clean and with a bad-camera copy each.
    xf = os.path.join(ROOT, "data", "index_extra.json")
    if os.path.exists(xf):
        ex = [dict(i, file=os.path.join(ROOT, i["file"])) for i in json.load(open(xf))]
        Xex, yex = feats(f"extra_{len(ex)}", ex, "clean (as the app sends it)")
        Xex2, yex2 = feats(f"extra_bad_{len(ex)}", ex, "random")
        heads["D + targeted lookalike photos"] = (np.concatenate([Xtr, Xtr2, Xvr, Xvr2, Xex, Xex2]),
                                                  np.concatenate([ytr, ytr2, yvr, yvr2, yex, yex2]))
        # E: D + round 2, fruit we do not sell that D mistook for ours (oranges, apples, ber, plums -> "other").
        xf2 = os.path.join(ROOT, "data", "index_extra2.json")
        if os.path.exists(xf2):
            e2 = [dict(i, file=os.path.join(ROOT, i["file"])) for i in json.load(open(xf2))]
            Xe2, ye2 = feats(f"extra2_{len(e2)}", e2, "clean (as the app sends it)")
            Xe2b, ye2b = feats(f"extra2_bad_{len(e2)}", e2, "random")
            heads["E + not-ours lookalikes (oranges, apples, ber, plums)"] = (
                np.concatenate([Xtr, Xtr2, Xvr, Xvr2, Xex, Xex2, Xe2, Xe2b]),
                np.concatenate([ytr, ytr2, yvr, yvr2, yex, yex2, ye2, ye2b]))
    A = half == 0
    B = half == 1
    report = {}
    for hname, (X, y) in heads.items():
        clf = LogisticRegression(C=8, max_iter=4000, class_weight="balanced").fit(X, y)
        P = {c: clf.predict_proba(TE[c][0]) for c in conds}
        # Gate on half A pooled over every condition, so it is set for the photos customers really take.
        cA = np.concatenate([P[c][A].max(1) for c in conds])
        pA = np.concatenate([P[c][A].argmax(1) for c in conds])
        yA = np.concatenate([TE[c][1][A] for c in conds])
        thr = next(float(round(t, 2)) for t in np.arange(0.30, 0.99, 0.01)
                   if ((m := (cA >= t) & (pA != OTHER)).sum() > 50 and (pA[m] == yA[m]).mean() >= 0.97))
        allow = [k for k in range(len(KEYS)) if k != OTHER and (m := (cA >= thr) & (pA == k)).sum() >= 5
                 and (yA[m] == k).mean() >= 0.95]

        def sc(Pm, ym):
            c, p = Pm.max(1), Pm.argmax(1)
            prod = ym != OTHER
            ans = (c >= thr) & np.isin(p, allow)
            return {"n": int(prod.sum()), "top1": float((p[prod] == ym[prod]).mean()) if prod.any() else None,
                    "top3": float((np.argsort(-Pm, 1)[:, :3][prod] == ym[prod, None]).any(1).mean()) if prod.any() else None,
                    "answered": int((ans & prod).sum()), "right": int((ans & prod & (p == ym)).sum()),
                    "n_other": int((~prod).sum()), "other_wrong": int((ans & ~prod).sum())}

        r = {"threshold": thr, "allow": [KEYS[k] for k in allow], "held-out": {}, "catalogue": {}, "sets": {}}
        for c in conds:
            r["held-out"][c] = sc(P[c][B], TE[c][1][B])
            r["catalogue"][c] = sc(clf.predict_proba(CAT[c][0]), CAT[c][1])
        for name, (X2, y2, subs) in SETS.items():
            P2 = clf.predict_proba(X2)
            r["sets"][name] = {"all": sc(P2, y2)}
            for s in sorted(set(subs)):
                m = subs == s
                r["sets"][name][s] = sc(P2[m], y2[m])
        report[hname] = r
        print(f"\n=== {hname}: threshold {thr}, {len(allow)} products allowed", flush=True)
        for c in conds:
            h, k = r["held-out"][c], r["catalogue"][c]
            print(f"  {c:45s} top1 {100*h['top1']:5.1f}%  answers {100*h['answered']/h['n']:5.1f}% @ "
                  f"{100*h['right']/max(1,h['answered']):5.1f}%  not-ours wrong {h['other_wrong']:3d} | catalogue top1 "
                  f"{100*k['top1']:5.1f}% answers {k['answered']}/{k['n']} @ {100*k['right']/max(1,k['answered']):.0f}%")
        for name, d in r["sets"].items():
            a = d["all"]
            line = f"  SET {name:28s} top1 {100*(a['top1'] or 0):5.1f}% top3 {100*(a['top3'] or 0):5.1f}%  answers {a['answered']}/{a['n']} @ {100*a['right']/max(1,a['answered']):.1f}%"
            if a["n_other"]:
                line += f"  not-ours wrong {a['other_wrong']}/{a['n_other']}"
            print(line, flush=True)
    json.dump(report, open(os.path.join(OUT, "report.json"), "w"), indent=1)


if __name__ == "__main__":
    main()
