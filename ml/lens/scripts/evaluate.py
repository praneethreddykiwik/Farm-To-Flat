"""Test a trained model, choose when it may answer on its own, and export it for the server.

Usage: python scripts/evaluate.py runs/<name> [--export]

1. Temperature scaling on the validation photos (so "0.9 sure" means about 90% right).
2. Held-out test photos: top-1 / top-3, per product, per source.
3. Catalogue test (our own photos made phone-like, never trained on): the 21 Nov CLIP baseline
   was 54.7% top-1 / 70.2% top-3 on this kind of photo.
4. The gate. Our model answers by itself only when
     - its confidence is at least THRESHOLD (chosen on validation so that answered photos are
       >= 97% right), and
     - the product is on the ALLOWLIST: products whose answered test photos are >= 95% right
       with at least 8 answered.
   Everything else goes to Groq. Reports how many photos the model would take off Groq's hands
   and how many of those it gets right.
5. --export: ONNX (fp32) + a gate file (keys, productIds, threshold, temperature, allowlist,
   preprocessing), checked against PyTorch on real photos.
"""
import json
import os
import random
import sys
from collections import Counter, defaultdict

import numpy as np
import timm
import torch
from PIL import Image
from torch.utils.data import DataLoader

sys.path.insert(0, os.path.dirname(__file__))
from train import KEYS, Images, eval_tf  # noqa: E402

TARGET_PRECISION = 0.97
CLASS_PRECISION = 0.95
MIN_ANSWERED = 8


@torch.no_grad()
def logits_for(model, items, size, dev):
    dl = DataLoader(Images(items, eval_tf(size)), batch_size=128, num_workers=8)
    out = []
    for x, _ in dl:
        out.append(model(x.to(dev)).float().cpu())
    return torch.cat(out) if out else torch.zeros(0, len(KEYS))


def fit_temperature(L, Y):
    best_t, best_nll = 1.0, 1e9
    for t in np.linspace(0.5, 3.0, 51):
        nll = torch.nn.functional.cross_entropy(L / t, Y).item()
        if nll < best_nll:
            best_t, best_nll = float(t), nll
    return best_t


def summarise(name, P, Y):
    pred = P.argmax(1)
    top3 = (P.topk(3, 1).indices == Y[:, None]).any(1).float().mean().item()
    print(f"{name}: n={len(Y)} top1={100*(pred==Y).float().mean():.1f}% top3={100*top3:.1f}%")
    return pred


def main():
    run = sys.argv[1]
    ck = torch.load(os.path.join(run, "best.pt"), map_location="cpu")
    dev = "mps" if torch.backends.mps.is_available() else "cpu"
    model = timm.create_model(ck["arch"], pretrained=False, num_classes=len(KEYS))
    model.load_state_dict(ck["state"])
    model = model.to(dev).eval()
    size = ck["size"]
    idx = json.load(open("data/index.json"))
    va = [i for i in idx if i["split"] == "val"]
    te = [i for i in idx if i["split"] == "test"]
    cat = [
        {"file": os.path.join("data/catalogue_test", k, f), "cls": k}
        for k in sorted(os.listdir("data/catalogue_test"))
        for f in sorted(os.listdir(os.path.join("data/catalogue_test", k)))
    ]
    other = KEYS.index("other")

    Lv, Yv = logits_for(model, va, size, dev), torch.tensor([KEYS.index(i["cls"]) for i in va])
    T = fit_temperature(Lv, Yv)
    Pv = (Lv / T).softmax(1)
    # threshold: smallest confidence where answered validation photos (not 'other') are >= target
    conf, pred = Pv.max(1)
    thr = 0.99
    for t in np.arange(0.30, 0.995, 0.01):
        m = (conf >= t) & (pred != other)
        if m.sum() >= 50 and (pred[m] == Yv[m]).float().mean() >= TARGET_PRECISION:
            thr = float(round(t, 2))
            break
    print(f"temperature {T:.2f}  threshold {thr:.2f}")

    Lt, Yt = logits_for(model, te, size, dev), torch.tensor([KEYS.index(i["cls"]) for i in te])
    Pt = (Lt / T).softmax(1)
    pt = summarise("TEST (held-out photos)", Pt, Yt)
    by_src = defaultdict(list)
    for n, i in enumerate(te):
        by_src[i["source"].split(":")[0]].append(n)
    for s, ns in sorted(by_src.items()):
        ns = torch.tensor(ns)
        print(f"   {s:18} n={len(ns):4} top1={100*(pt[ns]==Yt[ns]).float().mean():.1f}%")

    Lc, Yc = logits_for(model, cat, size, dev), torch.tensor([KEYS.index(i["cls"]) for i in cat])
    Pc = (Lc / T).softmax(1)
    pc = summarise("CATALOGUE phone-like (CLIP baseline 54.7% / 70.2%)", Pc, Yc)

    # per-class gate on the test photos
    ct, pt_ = Pt.max(1)
    ans = (ct >= thr) & (pt_ != other)
    allow, rows = [], []
    for k, key in enumerate(KEYS):
        if key == "other":
            continue
        n_true = int((Yt == k).sum())
        a = ans & (pt_ == k)
        right = int((Yt[a] == k).sum())
        prec = right / max(1, int(a.sum()))
        rec_all = float((pt == Yt)[Yt == k].float().mean()) if n_true else float("nan")
        ok = int(a.sum()) >= MIN_ANSWERED and prec >= CLASS_PRECISION
        if ok:
            allow.append(key)
        cat_k = Yc == k
        cat_acc = float((pc[cat_k] == k).float().mean()) if cat_k.any() else float("nan")
        rows.append((key, n_true, rec_all, int(a.sum()), prec, cat_acc, ok))
    print(f"\n{'product':12} {'test':>5} {'top1':>6} {'answered':>8} {'right':>6} {'catalog':>7}  model-first?")
    for key, n, r, na, p, ca, ok in rows:
        print(f"{key:12} {n:5} {100*r:5.0f}% {na:8} {100*p:5.0f}% {100*ca:6.0f}%  {'YES' if ok else 'no -> Groq'}")

    def gate_report(name, P, Y):
        c, p = P.max(1)
        m = (c >= thr) & (p != other) & torch.tensor([KEYS[int(x)] in allow for x in p])
        right = (p[m] == Y[m]).float().mean().item() if m.any() else float("nan")
        print(f"GATE on {name}: model answers {100*m.float().mean():.1f}% of photos, {100*right:.1f}% of those right; rest -> Groq")

    print()
    gate_report("test", Pt, Yt)
    gate_report("catalogue", Pc, Yc)
    print(f"allowlist ({len(allow)}): {' '.join(allow)}")

    gate = {
        "arch": ck["arch"], "size": size, "resize": int(size * 1.14), "mean": [0.485, 0.456, 0.406], "std": [0.229, 0.224, 0.225],
        "keys": KEYS, "productIds": {c["key"]: c["productId"] for c in json.load(open("classes.json"))["classes"]},
        "temperature": T, "threshold": thr, "allow": allow,
        "metrics": {
            "test_top1": float((pt == Yt).float().mean()), "catalogue_top1": float((pc == Yc).float().mean()),
            "catalogue_top3": float((Pc.topk(3, 1).indices == Yc[:, None]).any(1).float().mean()),
        },
    }
    json.dump(gate, open(os.path.join(run, "gate.json"), "w"), indent=1)

    if "--export" in sys.argv:
        import onnxruntime as ort

        cpu = model.to("cpu").float().eval()
        x = torch.randn(1, 3, size, size)
        path = os.path.join(run, "lens.onnx")
        torch.onnx.export(cpu, x, path, input_names=["image"], output_names=["logits"], opset_version=17, dynamo=False,
                          dynamic_axes={"image": {0: "n"}, "logits": {0: "n"}})
        sess = ort.InferenceSession(path, providers=["CPUExecutionProvider"])
        dl = DataLoader(Images(te[:256], eval_tf(size)), batch_size=64)
        diff, agree = 0.0, 0
        for xb, _ in dl:
            a = cpu(xb).detach().numpy()
            b = sess.run(None, {"image": xb.numpy()})[0]
            diff = max(diff, float(np.abs(a - b).max()))
            agree += int((a.argmax(1) == b.argmax(1)).sum())
        print(f"ONNX export {os.path.getsize(path)/1e6:.1f} MB, max logit diff {diff:.4f}, same answer {agree}/256")

        # 8-bit version: calibrated on validation photos, kept only if it loses < 1 point on test
        # and on the catalogue set. Smaller download, less memory on the server.
        from onnxruntime.quantization import CalibrationDataReader, QuantFormat, QuantType, quantize_static
        from onnxruntime.quantization.shape_inference import quant_pre_process

        class Calib(CalibrationDataReader):
            def __init__(self):
                cal = random.Random(3).sample(va, min(300, len(va)))
                self.it = iter(DataLoader(Images(cal, eval_tf(size)), batch_size=1))

            def get_next(self):
                b = next(self.it, None)
                return None if b is None else {"image": b[0].numpy()}

        pre = os.path.join(run, "lens.pre.onnx")
        q8 = os.path.join(run, "lens.int8.onnx")
        quant_pre_process(path, pre)
        quantize_static(pre, q8, Calib(), quant_format=QuantFormat.QDQ, per_channel=True,
                        activation_type=QuantType.QUInt8, weight_type=QuantType.QInt8)
        s8 = ort.InferenceSession(q8, providers=["CPUExecutionProvider"])

        def acc(sess, items):
            right = 0
            for xb, yb in DataLoader(Images(items, eval_tf(size)), batch_size=64):
                right += int((sess.run(None, {"image": xb.numpy()})[0].argmax(1) == yb.numpy()).sum())
            return right / max(1, len(items))

        a32, a8 = acc(sess, te), acc(s8, te)
        c32, c8 = acc(sess, cat), acc(s8, cat)
        print(f"int8 {os.path.getsize(q8)/1e6:.1f} MB: test {100*a32:.1f}% -> {100*a8:.1f}%, catalogue {100*c32:.1f}% -> {100*c8:.1f}%")
        print("USE int8" if (a32 - a8) < 0.01 and (c32 - c8) < 0.01 else "KEEP fp32")


if __name__ == "__main__":
    main()
