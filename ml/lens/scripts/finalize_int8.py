"""Set the gate on the model that actually ships (int8, per-channel), not on the fp32 original.

Runs runs/clip/lens.pc.onnx over every test photo and the catalogue set, chooses the threshold and allowlist on
half A of the test photos (split by photographer/observation group), and reports on half B and the catalogue set.
Writes runs/clip/gate.json (overwriting build_clip.py's fp32 gate) and appends to runs/clip/report.txt.
Usage: PYTHONPATH=scripts python scripts/finalize_int8.py
"""
import hashlib
import json
import os

import numpy as np
import onnxruntime as ort
import timm
from torch.utils.data import DataLoader

from probe import DS

MODEL = "runs/clip/lens.pc.onnx"
# The app sends photos as JPEG quality 0.55 (apps/customer/src/lib/photoPicker.js), so the gate is set and
# checked on photos put through the same compression, not on the clean originals.
APP_JPEG_QUALITY = 55
gate = json.load(open("runs/clip/gate.json"))
KEYS = gate["keys"]
OTHER = KEYS.index("other")
idx = json.load(open("data/index.json"))
te = [i for i in idx if i["split"] == "test"]
cat = [{"file": os.path.join("data/catalogue_test", k, f), "cls": k}
       for k in sorted(os.listdir("data/catalogue_test")) for f in os.listdir(os.path.join("data/catalogue_test", k))]
enc = timm.create_model(gate["arch"], pretrained=False, num_classes=0)
_tf = timm.data.create_transform(**timm.data.resolve_data_config({}, model=enc))


def tf(im):
    import io

    from PIL import Image

    buf = io.BytesIO()
    im.convert("RGB").save(buf, "JPEG", quality=APP_JPEG_QUALITY)
    buf.seek(0)
    return _tf(Image.open(buf).convert("RGB"))
sess = ort.InferenceSession(MODEL, providers=["CPUExecutionProvider"])


def run(items):
    P, Y = [], []
    for x, y in DataLoader(DS(items, tf), batch_size=64):
        z = sess.run(None, {"image": x.numpy()})[0]
        z = np.exp(z - z.max(1, keepdims=True))
        P.append(z / z.sum(1, keepdims=True))
        Y.append(y.numpy())
    return np.concatenate(P), np.concatenate(Y)


PT, yte = run(te)
PC, yc = run(cat)
half = np.array([int(hashlib.sha1(i["group"].encode()).hexdigest(), 16) % 2 for i in te])
A, B = half == 0, half == 1
cT, pT, cC, pC = PT.max(1), PT.argmax(1), PC.max(1), PC.argmax(1)

thr = next(float(round(t, 2)) for t in np.arange(0.30, 0.99, 0.01)
           if ((m := A & (cT >= t) & (pT != OTHER)).sum() > 50 and (pT[m] == yte[m]).mean() >= 0.97))
allow = [KEYS[k] for k in range(len(KEYS)) if k != OTHER
         and (m := A & (cT >= thr) & (pT == k)).sum() >= 5 and (yte[m] == k).mean() >= 0.95]
ai = [KEYS.index(k) for k in allow]

lines = [f"\n== shipped model {MODEL} ({os.path.getsize(MODEL)/1e6:.0f} MB, int8 per-channel), photos as the app sends them (JPEG q{APP_JPEG_QUALITY}) ==",
         f"threshold {thr}; {len(allow)} products allowed: {' '.join(allow)}",
         f"top-1 test {100*(pT==yte).mean():.1f}%  catalogue {100*(pC==yc).mean():.1f}%"]
for label, c, p, y, m in (("test half B, produce", cT, pT, yte, B & (yte != OTHER)),
                          ("catalogue phone-like", cC, pC, yc, np.ones(len(yc), bool))):
    g = m & (c >= thr) & np.isin(p, ai)
    lines.append(f"GATE {label}: answers {g.sum()} of {m.sum()} ({100*g.sum()/m.sum():.1f}%), "
                 f"{100*(p[g]==y[g]).mean():.1f}% right; rest -> Groq")
o = B & (yte == OTHER)
lines.append(f"GATE test half B, not our produce: wrongly answers {(o & (cT>=thr) & np.isin(pT, ai)).sum()} of {o.sum()}")
print("\n".join(lines))
open("runs/clip/report.txt", "a").write("\n".join(lines) + "\n")
gate.update({"threshold": thr, "allow": allow, "calibratedOn": f"JPEG q{APP_JPEG_QUALITY}"})
json.dump(gate, open("runs/clip/gate.json", "w"), indent=1)
