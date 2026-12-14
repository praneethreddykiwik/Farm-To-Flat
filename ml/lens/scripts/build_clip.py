"""The lens model that ships: OpenAI CLIP ViT-B/16 image encoder (frozen, MIT licence) + a logistic-regression
head trained on our photos. Chosen on 14 Dec 2026 over a fine-tuned MobileNetV4 because it holds up far better on
photos unlike its training set (catalogue phone-like set: 55% vs 35% top-1).

  1. Features: runs/feats_<model>.npz from probe.py (train+val photos, test photos, catalogue set).
  2. Head: logistic regression on train+val.
  3. Gate, chosen on half the test photos (split by photographer/observation group) and REPORTED on the other
     half and on the catalogue set, so the numbers are not graded on the photos that set them:
       threshold = lowest confidence where answered produce photos are >= 97% right;
       allow     = products whose answered photos are >= 95% right with >= 5 answered.
  4. Export: CLIP image encoder + L2-normalise + head as one ONNX graph, then int8 (dynamic, weights only).
     Both are checked against PyTorch on real photos.

Usage: python scripts/build_clip.py   ->  runs/clip/{lens.onnx, gate.json, report.txt}
"""
import hashlib
import json
import os

import numpy as np
import onnxruntime as ort
import timm
import torch
from sklearn.linear_model import LogisticRegression
from torch.utils.data import DataLoader

from probe import DS

NAME = "vit_base_patch16_clip_224.openai"
OUT = "runs/clip"
CLASSES = json.load(open("classes.json"))["classes"]
KEYS = [c["key"] for c in CLASSES]
OTHER = KEYS.index("other")
os.makedirs(OUT, exist_ok=True)
log = open(os.path.join(OUT, "report.txt"), "w")


def say(*a):
    s = " ".join(str(x) for x in a)
    print(s, flush=True)
    log.write(s + "\n")


z = np.load(f"runs/feats_{NAME}.npz")
Xtr, ytr, Xte, yte, Xc, yc = (z[k] for k in ("Xtr", "ytr", "Xte", "yte", "Xc", "yc"))
idx = json.load(open("data/index.json"))
te_items = [i for i in idx if i["split"] == "test"]
assert len(te_items) == len(yte)
half = np.array([int(hashlib.sha1(i["group"].encode()).hexdigest(), 16) % 2 for i in te_items])
A, B = half == 0, half == 1

clf = LogisticRegression(C=8, max_iter=4000, class_weight="balanced").fit(Xtr, ytr)
assert list(clf.classes_) == list(range(len(KEYS))), "every class needs training photos"


def probs(X):
    return clf.predict_proba(X)


PT, PC = probs(Xte), probs(Xc)
cT, pT = PT.max(1), PT.argmax(1)
cC, pC = PC.max(1), PC.argmax(1)

thr = None
for t in np.arange(0.30, 0.99, 0.01):
    m = A & (cT >= t) & (pT != OTHER)
    if m.sum() > 50 and (pT[m] == yte[m]).mean() >= 0.97:
        thr = float(round(t, 2))
        break
assert thr is not None
allow = []
for k in range(len(KEYS)):
    if k == OTHER:
        continue
    m = A & (cT >= thr) & (pT == k)
    if m.sum() >= 5 and (yte[m] == k).mean() >= 0.95:
        allow.append(KEYS[k])
allow_i = [KEYS.index(k) for k in allow]


def gate(c, p, y, mask):
    g = mask & (c >= thr) & np.isin(p, allow_i)
    right = (p[g] == y[g]).mean() if g.any() else float("nan")
    return g.sum(), mask.sum(), right


say(f"model {NAME} + logistic head; threshold {thr}; {len(allow)} products allowed")
say(f"top-1 / top-3  test {100*(pT==yte).mean():.1f}% / {100*(np.argsort(-PT,1)[:,:3]==yte[:,None]).any(1).mean():.1f}%"
    f"   catalogue {100*(pC==yc).mean():.1f}% / {100*(np.argsort(-PC,1)[:,:3]==yc[:,None]).any(1).mean():.1f}%"
    f"   (21 Nov CLIP baseline on catalogue: 54.7% / 70.2%)")
for label, (c, p, y, m) in {
    "test half B, produce photos": (cT, pT, yte, B & (yte != OTHER)),
    "test half B, NOT our produce ('other')": (cT, pT, yte, B & (yte == OTHER)),
    "catalogue phone-like": (cC, pC, yc, np.ones(len(yc), bool)),
}.items():
    n, tot, right = gate(c, p, y, m)
    if "NOT" in label:
        say(f"GATE {label}: model wrongly answers {n} of {tot} ({100*n/max(1,tot):.2f}%)")
    else:
        say(f"GATE {label}: model answers {n} of {tot} ({100*n/tot:.1f}%), {100*right:.1f}% of those right; rest -> Groq")
say("allowed:", " ".join(allow))
say("\nper product (half B):  photos  answered  right   catalogue answered/right")
for k in allow_i:
    m = B & (yte == k)
    g = B & (cT >= thr) & (pT == k)
    gc = (cC >= thr) & (pC == k)
    say(f"  {KEYS[k]:12} {m.sum():5} {g.sum():8} {100*(yte[g]==k).mean() if g.any() else float('nan'):6.0f}%"
        f"   {gc.sum():3} / {100*(yc[gc]==k).mean() if gc.any() else float('nan'):.0f}%")


# ---- export ----
class Lens(torch.nn.Module):
    def __init__(self):
        super().__init__()
        self.enc = timm.create_model(NAME, pretrained=True, num_classes=0)
        self.head = torch.nn.Linear(Xtr.shape[1], len(KEYS))
        self.head.weight.data = torch.tensor(clf.coef_, dtype=torch.float32)
        self.head.bias.data = torch.tensor(clf.intercept_, dtype=torch.float32)

    def forward(self, x):
        return self.head(torch.nn.functional.normalize(self.enc(x), dim=-1))


net = Lens().eval()
cfg = timm.data.resolve_data_config({}, model=net.enc)
tf = timm.data.create_transform(**cfg)
size = cfg["input_size"][1]
fp32 = os.path.join(OUT, "lens.fp32.onnx")
torch.onnx.export(net, torch.randn(1, 3, size, size), fp32, input_names=["image"], output_names=["logits"],
                  opset_version=17, dynamo=False, dynamic_axes={"image": {0: "n"}, "logits": {0: "n"}})
from onnxruntime.quantization import QuantType, quantize_dynamic  # noqa: E402

q8 = os.path.join(OUT, "lens.onnx")
quantize_dynamic(fp32, q8, weight_type=QuantType.QInt8)

cat_items = [{"file": os.path.join("data/catalogue_test", k, f), "cls": k}
             for k in sorted(os.listdir("data/catalogue_test")) for f in os.listdir(os.path.join("data/catalogue_test", k))]
check = te_items[::4] + cat_items
s32 = ort.InferenceSession(fp32, providers=["CPUExecutionProvider"])
s8 = ort.InferenceSession(q8, providers=["CPUExecutionProvider"])
torch_p, p32, p8, ys = [], [], [], []
with torch.no_grad():
    for x, y in DataLoader(DS(check, tf), batch_size=64, num_workers=0):
        torch_p.append(net(x).softmax(1).numpy())
        p32.append(torch.tensor(s32.run(None, {"image": x.numpy()})[0]).softmax(1).numpy())
        p8.append(torch.tensor(s8.run(None, {"image": x.numpy()})[0]).softmax(1).numpy())
        ys.append(y.numpy())
torch_p, p32, p8, ys = map(np.concatenate, (torch_p, p32, p8, ys))
sk = np.concatenate([probs(Xte[::4]), probs(Xc)])
say(f"\nexport check on {len(ys)} photos: torch vs sklearn max prob diff {np.abs(torch_p-sk).max():.4f}; "
    f"onnx fp32 same answer {100*(p32.argmax(1)==torch_p.argmax(1)).mean():.2f}%; "
    f"int8 same answer {100*(p8.argmax(1)==torch_p.argmax(1)).mean():.2f}%")
for nm, P in (("fp32", p32), ("int8", p8)):
    c, p = P.max(1), P.argmax(1)
    g = (c >= thr) & np.isin(p, allow_i)
    say(f"  {nm}: {os.path.getsize(fp32 if nm=='fp32' else q8)/1e6:.0f} MB, top-1 {100*(p==ys).mean():.1f}%, "
        f"gate answers {g.sum()} right {100*(p[g]==ys[g]).mean():.1f}%")

gate_json = {
    "arch": NAME, "size": size, "resize": int(size / cfg["crop_pct"]), "interp": "cubic",
    "mean": list(cfg["mean"]), "std": list(cfg["std"]),
    "keys": KEYS, "productIds": {c["key"]: c["productId"] for c in CLASSES},
    "temperature": 1, "threshold": thr, "allow": allow,
}
json.dump(gate_json, open(os.path.join(OUT, "gate.json"), "w"), indent=1)
say("wrote", OUT)
