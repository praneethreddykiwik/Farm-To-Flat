"""Build candidate E from scripts/robust_head.py as the server would run it, so it can be tested like the shipped one.

Head E = logistic regression on: the training photos (clean + one bad-camera copy each), the Vegetable
Recognition Dataset's Train folder (Indian kitchen photos; near-copies of test photos removed), and the targeted
photos of fetch_targeted.py rounds 1 and 2 (rotten tomatoes, whole pomegranates, capsicum / oranges / apples / ber
/ plums as "not ours"), each clean + one bad-camera copy. Same frozen CLIP ViT-B/16 encoder as the shipped model.

Export exactly as the shipped model: one ONNX graph, dynamic int8 per-channel with the head Gemm left in fp32.
The gate is then chosen ON THE INT8 MODEL'S OWN OUTPUTS, on test half A pooled over every bad-camera condition
(the shipped gate was chosen on clean photos only), and written to runs/robust/E/gate.json.

Nothing here touches apps/api: to test, run stress_test.py with LENS_MODEL_DIR=runs/robust/E.
Usage: HF_HUB_OFFLINE=1 PYTHONPATH=scripts python scripts/build_robust.py
"""
import hashlib
import json
import os

import numpy as np
import timm
import torch
from onnxruntime.quantization import QuantType, quantize_dynamic
from sklearn.linear_model import LogisticRegression

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
R = os.path.join(ROOT, "runs", "robust")
OUT = os.path.join(R, "E")
os.makedirs(OUT, exist_ok=True)
base = json.load(open(os.path.join(ROOT, "..", "..", "apps", "api", "models", "lens", "gate.json")))
KEYS, OTHER = base["keys"], base["keys"].index("other")


def load(n):
    z = np.load(os.path.join(R, f"{n}.npz"))
    return z["X"], z["y"]


n1 = len(json.load(open(os.path.join(ROOT, "data", "index_extra.json"))))
n2 = len(json.load(open(os.path.join(ROOT, "data", "index_extra2.json"))))
parts = ["train_clean", "train_bad1", "vegrec_train", "vegrec_train_bad",
         f"extra_{n1}", f"extra_bad_{n1}", f"extra2_{n2}", f"extra2_bad_{n2}"]
X = np.concatenate([load(p)[0] for p in parts])
y = np.concatenate([load(p)[1] for p in parts])
clf = LogisticRegression(C=8, max_iter=4000, class_weight="balanced").fit(X, y)
print("head trained on", len(y), "photos (incl. bad-camera copies)", flush=True)


class Lens(torch.nn.Module):
    def __init__(self):
        super().__init__()
        self.enc = timm.create_model(base["arch"], pretrained=True, num_classes=0)
        self.head = torch.nn.Linear(X.shape[1], len(KEYS))
        self.head.weight.data = torch.tensor(clf.coef_, dtype=torch.float32)
        self.head.bias.data = torch.tensor(clf.intercept_, dtype=torch.float32)

    def forward(self, x):
        return self.head(torch.nn.functional.normalize(self.enc(x), dim=-1))


net = Lens().eval()
fp32 = os.path.join(OUT, "lens.fp32.onnx")
torch.onnx.export(net, torch.randn(1, 3, base["size"], base["size"]), fp32, input_names=["image"],
                  output_names=["logits"], opset_version=17, dynamo=False,
                  dynamic_axes={"image": {0: "n"}, "logits": {0: "n"}})
q8 = os.path.join(OUT, "lens.onnx")
quantize_dynamic(fp32, q8, weight_type=QuantType.QInt8, per_channel=True, nodes_to_exclude=["/head/Gemm"])
os.remove(fp32)
print("int8 model", round(os.path.getsize(q8) / 1e6), "MB", flush=True)

# Gate on the int8 model, half A of the held-out photos, pooled over every condition.
os.environ["LENS_MODEL_DIR"] = OUT
json.dump(dict(base, threshold=0.99, allow=[]), open(os.path.join(OUT, "gate.json"), "w"))
import stress_test as st  # noqa: E402  (reads LENS_MODEL_DIR)

idx = json.load(open(os.path.join(ROOT, "data", "index.json")))
te = [dict(i, file=os.path.join(ROOT, i["file"])) for i in idx if i["split"] == "test"]
A = [i for i in te if int(hashlib.sha1(i["group"].encode()).hexdigest(), 16) % 2 == 0]
P, Y = [], []
for name, fn in st.CONDITIONS.items():
    p, yy = st.run(A, fn)
    P.append(p)
    Y.append(yy)
P, Y = np.concatenate(P), np.concatenate(Y)
c, p = P.max(1), P.argmax(1)
thr = next(float(round(t, 2)) for t in np.arange(0.30, 0.99, 0.01)
           if ((m := (c >= t) & (p != OTHER)).sum() > 50 and (p[m] == Y[m]).mean() >= 0.97))
allow = [KEYS[k] for k in range(len(KEYS)) if k != OTHER and (m := (c >= thr) & (p == k)).sum() >= 5
         and (Y[m] == k).mean() >= 0.95]
gate = dict(base, threshold=thr, allow=allow, calibratedOn="JPEG q55, half A pooled over 13 camera conditions",
            trainedOn="clean + bad-camera copies + Indian kitchen photos + targeted lookalikes (14 Dec 2026)")
json.dump(gate, open(os.path.join(OUT, "gate.json"), "w"), indent=1)
print(f"gate on int8: threshold {thr}, {len(allow)} products allowed: {' '.join(allow)}")
