"""Fine-tune a small pretrained image model on data/index.json.

Usage: python scripts/train.py --arch mobilenetv4_conv_medium.e250_r384_in12k_ft_in1k --epochs 30 --out runs/mnv4
Writes runs/<name>/best.pt (best validation macro-accuracy) and runs/<name>/log.json.
"""
import argparse
import json
import math
import os
import random
import time
from collections import Counter

import numpy as np
import timm
import torch
import torch.nn as nn
from PIL import Image, ImageFile
from torch.utils.data import DataLoader, Dataset, WeightedRandomSampler
from torchvision import transforms as T

ImageFile.LOAD_TRUNCATED_IMAGES = True
KEYS = [c["key"] for c in json.load(open("classes.json"))["classes"]]
MEAN, STD = (0.485, 0.456, 0.406), (0.229, 0.224, 0.225)


class JpegNoise:
    """Re-encode at a low quality now and then: customer photos are compressed by the app."""

    def __init__(self, p=0.4):
        self.p = p

    def __call__(self, im):
        if random.random() > self.p:
            return im
        import io

        buf = io.BytesIO()
        im.save(buf, "JPEG", quality=random.randint(30, 80))
        buf.seek(0)
        return Image.open(buf).convert("RGB")


def train_tf(size):
    return T.Compose(
        [
            T.RandomResizedCrop(size, scale=(0.3, 1.0), ratio=(0.7, 1.4)),
            T.RandomHorizontalFlip(),
            T.RandomVerticalFlip(0.2),
            T.RandomApply([T.RandomRotation(30)], p=0.4),
            T.RandomApply([T.ColorJitter(0.4, 0.4, 0.3, 0.04)], p=0.8),
            T.RandomGrayscale(0.03),
            T.RandomApply([T.GaussianBlur(5, (0.1, 2.0))], p=0.25),
            JpegNoise(0.4),
            T.ToTensor(),
            T.Normalize(MEAN, STD),
            T.RandomErasing(0.2, scale=(0.02, 0.15)),
        ]
    )


def eval_tf(size):
    return T.Compose([T.Resize(int(size * 1.14)), T.CenterCrop(size), T.ToTensor(), T.Normalize(MEAN, STD)])


class Images(Dataset):
    def __init__(self, items, tf):
        self.items, self.tf = items, tf

    def __len__(self):
        return len(self.items)

    def __getitem__(self, i):
        it = self.items[i]
        try:
            im = Image.open(it["file"]).convert("RGB")
        except Exception:
            im = Image.new("RGB", (256, 256))
        return self.tf(im), KEYS.index(it["cls"])


@torch.no_grad()
def evaluate(model, loader, dev):
    model.eval()
    logits, ys = [], []
    for x, y in loader:
        logits.append(model(x.to(dev)).float().cpu())
        ys.append(y)
    L, Y = torch.cat(logits), torch.cat(ys)
    pred = L.argmax(1)
    per = [((pred == Y) & (Y == k)).sum().item() / max(1, (Y == k).sum().item()) for k in range(len(KEYS)) if (Y == k).any()]
    top3 = (L.topk(3, 1).indices == Y[:, None]).any(1).float().mean().item()
    return {"acc": (pred == Y).float().mean().item(), "macro": float(np.mean(per)), "top3": top3}, L, Y


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--arch", default="mobilenetv4_conv_medium.e250_r384_in12k_ft_in1k")
    ap.add_argument("--size", type=int, default=256)
    ap.add_argument("--epochs", type=int, default=30)
    ap.add_argument("--bs", type=int, default=64)
    ap.add_argument("--lr", type=float, default=6e-4)
    ap.add_argument("--wd", type=float, default=0.05)
    ap.add_argument("--smooth", type=float, default=0.1)
    ap.add_argument("--out", default="runs/mnv4")
    ap.add_argument("--workers", type=int, default=8)
    ap.add_argument("--seed", type=int, default=7)
    a = ap.parse_args()
    random.seed(a.seed)
    torch.manual_seed(a.seed)
    os.makedirs(a.out, exist_ok=True)
    dev = "mps" if torch.backends.mps.is_available() else "cpu"

    idx = json.load(open("data/index.json"))
    tr = [i for i in idx if i["split"] == "train"]
    va = [i for i in idx if i["split"] == "val"]
    cnt = Counter(i["cls"] for i in tr)
    # Balance gently: a class with 4x fewer photos is drawn 2x more often (inverse square root).
    w = [1.0 / math.sqrt(cnt[i["cls"]]) for i in tr]
    sampler = WeightedRandomSampler(w, num_samples=len(tr), replacement=True)
    dl_tr = DataLoader(Images(tr, train_tf(a.size)), batch_size=a.bs, sampler=sampler, num_workers=a.workers, drop_last=True, persistent_workers=True)
    dl_va = DataLoader(Images(va, eval_tf(a.size)), batch_size=128, num_workers=a.workers)

    model = timm.create_model(a.arch, pretrained=True, num_classes=len(KEYS), drop_rate=0.2, drop_path_rate=0.1).to(dev)
    # Start the new output layer at zero, so the first steps cannot shake the pretrained layers.
    clf = model.get_classifier()
    nn.init.zeros_(clf.weight)
    nn.init.zeros_(clf.bias)
    head = [p for n, p in model.named_parameters() if "classifier" in n or "head" in n]
    body = [p for n, p in model.named_parameters() if not ("classifier" in n or "head" in n)]
    opt = torch.optim.AdamW([{"params": body, "lr": a.lr}, {"params": head, "lr": a.lr * 3}], weight_decay=a.wd)
    steps = a.epochs * len(dl_tr)
    warm = len(dl_tr)
    sched = torch.optim.lr_scheduler.LambdaLR(
        opt, lambda s: min(1, (s + 1) / warm) * 0.5 * (1 + math.cos(math.pi * min(1, s / steps)))
    )
    crit = nn.CrossEntropyLoss(label_smoothing=a.smooth)
    best, log = -1, []
    print(f"train {len(tr)} val {len(va)} classes {len(KEYS)} device {dev}", flush=True)
    for ep in range(a.epochs):
        model.train()
        t0, tot, n = time.time(), 0.0, 0
        for x, y in dl_tr:
            x, y = x.to(dev), y.to(dev)
            loss = crit(model(x), y)
            opt.zero_grad(set_to_none=True)
            loss.backward()
            nn.utils.clip_grad_norm_(model.parameters(), 2.0)
            opt.step()
            sched.step()
            tot += loss.item() * len(y)
            n += len(y)
        m, _, _ = evaluate(model, dl_va, dev)
        rec = {"epoch": ep + 1, "loss": tot / n, **m, "sec": round(time.time() - t0)}
        log.append(rec)
        print(json.dumps(rec), flush=True)
        if m["macro"] > best:
            best = m["macro"]
            torch.save({"arch": a.arch, "size": a.size, "keys": KEYS, "state": model.state_dict()}, os.path.join(a.out, "best.pt"))
        json.dump(log, open(os.path.join(a.out, "log.json"), "w"), indent=1)
    print("best val macro", best)


if __name__ == "__main__":
    main()
