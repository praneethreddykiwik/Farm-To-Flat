"""Quick check of a frozen backbone: extract features once, fit a logistic-regression head, and score the
held-out test and the catalogue phone-like set. Tells us which pretrained model transfers best before a
long fine-tune.  Usage: python scripts/probe.py <timm model name> [size]
"""
import json
import os
import sys

import numpy as np
import timm
import torch
from PIL import Image, ImageFile
from sklearn.linear_model import LogisticRegression
from torch.utils.data import DataLoader, Dataset

ImageFile.LOAD_TRUNCATED_IMAGES = True
KEYS = [c["key"] for c in json.load(open("classes.json"))["classes"]]


class DS(Dataset):
    def __init__(self, items, tf):
        self.items, self.tf = items, tf

    def __len__(self):
        return len(self.items)

    def __getitem__(self, i):
        try:
            im = Image.open(self.items[i]["file"]).convert("RGB")
        except Exception:
            im = Image.new("RGB", (256, 256))
        return self.tf(im), KEYS.index(self.items[i]["cls"])


@torch.no_grad()
def feats(model, items, tf, dev):
    out, ys = [], []
    for x, y in DataLoader(DS(items, tf), batch_size=128, num_workers=8):
        f = model(x.to(dev)).float()
        out.append(torch.nn.functional.normalize(f, dim=-1).cpu())
        ys.append(y)
    return torch.cat(out).numpy(), torch.cat(ys).numpy()


def main():
    name = sys.argv[1]
    dev = "mps"
    model = timm.create_model(name, pretrained=True, num_classes=0).to(dev).eval()
    cfg = timm.data.resolve_data_config({}, model=model)
    tf = timm.data.create_transform(**cfg)
    idx = json.load(open("data/index.json"))
    tr = [i for i in idx if i["split"] in ("train", "val")]
    te = [i for i in idx if i["split"] == "test"]
    cat = [{"file": os.path.join("data/catalogue_test", k, f), "cls": k}
           for k in sorted(os.listdir("data/catalogue_test")) for f in os.listdir(os.path.join("data/catalogue_test", k))]
    cache = f"runs/feats_{name.replace('/', '_')}.npz"
    if os.path.exists(cache):
        z = np.load(cache)
        Xtr, ytr, Xte, yte, Xc, yc = (z[k] for k in ("Xtr", "ytr", "Xte", "yte", "Xc", "yc"))
    else:
        Xtr, ytr = feats(model, tr, tf, dev)
        Xte, yte = feats(model, te, tf, dev)
        Xc, yc = feats(model, cat, tf, dev)
        os.makedirs("runs", exist_ok=True)
        np.savez(cache, Xtr=Xtr, ytr=ytr, Xte=Xte, yte=yte, Xc=Xc, yc=yc)
    for C in (2.0, 8.0):
        clf = LogisticRegression(C=C, max_iter=3000, class_weight="balanced")
        clf.fit(Xtr, ytr)
        def score(X, y):
            p = clf.predict_proba(X)
            cls = clf.classes_
            top = cls[p.argsort(1)[:, ::-1][:, :3]]
            return 100 * (top[:, 0] == y).mean(), 100 * (top == y[:, None]).any(1).mean()
        t1, t3 = score(Xte, yte)
        c1, c3 = score(Xc, yc)
        params = sum(p.numel() for p in model.parameters()) / 1e6
        print(f"{name} ({params:.0f}M) C={C}: test {t1:.1f}/{t3:.1f}  catalogue {c1:.1f}/{c3:.1f}", flush=True)


if __name__ == "__main__":
    main()
