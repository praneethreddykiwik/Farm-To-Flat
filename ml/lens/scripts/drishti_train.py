"""Train what Drishti knows (the small head file), set its rules, and examine it. Also how it learns from feedback.

  python scripts/drishti_train.py build <out dir>      first build, from every photo set
  python scripts/drishti_train.py learn <model dir>    add the lessons from the phone test page and, ONLY if the
                                                       exam is not worse, replace head.bin and gate.json there

Run with LENS_ENC=<timm encoder> PYTHONPATH=scripts HF_HUB_OFFLINE=1.

The exam: photos nobody trained on, split in two by photographer. Half A sets the rules (how sure is sure, when to
say "we do not sell that"); half B is only ever used to report and to accept or refuse a new version.
A third of the lessons are never taught either: they become exam questions, so the exam grows with real photos.
"""
import glob
import hashlib
import json
import os
import shutil
import sys
import time

import numpy as np

import india_head as ih
import stress_test as st

ROOT, KEYS, OTHER, OURS = ih.ROOT, ih.KEYS, ih.OTHER, ih.OURS
NAMES = {c["key"]: c["name"] for c in ih.IND if c["new"]}
CONDS = list(st.CONDITIONS)
PHONE = os.environ.get("PHONE_KEEP") or os.path.join(ROOT, "data", "phone")
BASE = st.gate  # ml/lens/base: the 51 things we sell, and their product ids
SOLD = np.isin(np.arange(len(KEYS)), OURS)
UNSOLD = ~SOLD & (np.arange(len(KEYS)) != OTHER)
GUARD = [("ours, as taken", "top1"), ("ours, small in the photo", "top1"), ("ours, worst camera", "top1"),
         ("our catalogue photos", "top1"), ("Indian, old and rotten produce", "top1"), ("not sold, named", "top1")]


def lessons():
    """Photos from the phone page whose real name is known: [{file, cls, group}]."""
    out = []
    for f in sorted(glob.glob(os.path.join(PHONE, "*.json"))):
        r = json.load(open(f))
        p = f[:-5] + ".jpg"
        if r.get("key") in KEYS and os.path.exists(p):
            out.append({"file": p, "cls": r["key"], "group": "phone_" + os.path.basename(p)})
    return out


def is_exam(i):
    return int(hashlib.sha1(i["group"].encode()).hexdigest(), 16) % 3 == 0


def training(S, clean=True, views="all"):
    """Every training photo, minus those the other photos say are mislabelled (see suspects).
    views="sold": leave out flowers, leaves, seeds and seedlings of things bought as fruit, pods or roots."""
    sets = list(S["train"].values())
    if views == "sold":
        off = ih.PLANT - {"on the plant"}
        sets = [([i for i, k in zip(s[0], m) if k], s[1][m], s[2][m]) for s in sets
                for m in [np.array([i.get("view") not in off or i["cls"] in ih.LEAFY for i in s[0]])]]
    X = np.concatenate([s[1] for s in sets])
    y = np.concatenate([ih.labels(s[0]) for s in sets])
    files = [i["file"] for s in sets for i in s[0]]
    web = np.array(["web_india" in f for f in files])
    if clean:
        bad = suspects(X, y, files, web)
        m = np.array([f not in bad for f in files])
        print(f"left out {len(bad)} of {len({f for f, w in zip(files, web) if w})} new photos as probably mislabelled")
        X, y = X[m], y[m]
    return X, y


def suspects(X, y, files, web, folds=4):
    """Wrongly labelled web photos: a model that never saw the photo is very sure it is something else."""
    key = hashlib.sha1(("".join(files) + ih.ENC).encode()).hexdigest()
    cache = os.path.join(ih.OUT, f"suspects_{key[:8]}.json")
    if os.path.exists(cache) and (c := json.load(open(cache)))["key"] == key:
        return set(c["files"])
    fold = np.array([int(hashlib.sha1(f.encode()).hexdigest(), 16) % folds for f in files])
    bad = set()
    for k in range(folds):
        W, b = ih.fit(X[fold != k], y[fold != k], len(KEYS), C=2, steps=150)
        m = np.where((fold == k) & web)[0]
        P = ih.prob(X[m], W, b)
        own, top = P[np.arange(len(m)), y[m]], P.max(1)
        bad |= {files[m[j]] for j in np.where((own < 0.02) & (top > 0.6))[0]}
    json.dump({"key": key, "files": sorted(bad)}, open(cache, "w"))
    return bad


def exam_sets(S, extra=None):
    """name -> (features, labels, half) for every exam."""
    E = {}
    for n, c in enumerate(CONDS):
        a, b = S["test"].get(f"test_{n:02d}"), S["test"].get(f"india_test_{n:02d}")
        if a is None:
            continue
        E[c] = (np.concatenate([a[1], b[1]]), np.concatenate([ih.labels(a[0]), ih.labels(b[0])]),
                np.concatenate([S["half"], S["ihalf"]]),
                np.concatenate([np.zeros(len(a[0]), bool), S["iplant"]]))
    for s in ("catalogue", "eval_vegrec", "eval_vegnet", "eval_fruitnet", "eval_freshrotten"):
        its, X, _ = S["test"][s]
        E[s] = (X, ih.labels(its), np.array([int(hashlib.sha1(i["file"].encode()).hexdigest(), 16) % 2 for i in its]),
                np.zeros(len(its), bool))
    if extra:
        E["phone"] = extra
    return E


def pick(P, T=1.0):
    """What the customer is told: (class index, how sure), following lens-model.js modelOnly.
    A class we do not sell is named only above the line T; otherwise the best of our products is offered."""
    Q = P.copy()
    Q[:, OTHER] = -1
    top = P.argmax(1)
    named = UNSOLD[top] & (P.max(1) >= T)
    Q[:, ~SOLD] = -1
    return np.where(named, top, Q.argmax(1))


def rules(W, b, E):
    """Set the rules on half A over every camera condition: lines for answering alone and for "not sold"."""
    Ps, Ys = [], []
    for c in CONDS:
        X, y, h, _ = E[c]
        Ps.append(ih.prob(X[h == 0], W, b)); Ys.append(y[h == 0])
    for c in ("eval_vegrec", "eval_vegnet", "eval_fruitnet", "eval_freshrotten"):
        X, y, h, _ = E[c]
        Ps.append(ih.prob(X[h == 0], W, b)); Ys.append(y[h == 0])
    P, y = np.concatenate(Ps), np.concatenate(Ys)
    c, p = P.max(1), P.argmax(1)
    # Naming something we do not sell: at most 2% of photos of OUR products may be turned away.
    sold = SOLD[y]
    T = next(round(float(t), 2) for t in np.arange(0.30, 1.0, 0.01)
             if ((UNSOLD[p] & (c >= t))[sold]).mean() <= 0.02)
    thr = next(round(float(t), 2) for t in np.arange(0.50, 1.0, 0.01)
               if (m := (c >= t) & SOLD[p]).sum() > 50 and (p[m] == y[m]).mean() >= 0.97)

    def wilson(k, n):
        z = 1.96
        q = k / n
        return (q + z * z / (2 * n) - z * np.sqrt(q * (1 - q) / n + z * z / (4 * n * n))) / (1 + z * z / n)

    allow, lines = [], {}
    for k in OURS:
        # Each product's own line: the lowest at which its answers stay at least 96% right even at the
        # cautious end of the estimate. No such line: it is always worded as a best guess.
        for t in np.arange(0.70, 0.995, 0.01):
            m = (p == k) & (c >= t)
            if m.sum() >= 20 and wilson((y[m] == k).sum(), m.sum()) >= 0.96:
                allow.append(KEYS[k]); lines[KEYS[k]] = round(float(t), 2)
                break
    return T, thr, allow, lines


def report(W, b, E, T, allow, lines, half=1):
    """The exam on half B."""
    R = {}

    def put(name, sets, which):
        Ps, Ys = [], []
        for s in sets:
            X, y, h, plant = E[s]
            m = (h == half) if s not in ("catalogue", "phone") else np.ones(len(y), bool)
            m = m & (plant if which == "plant" else ~plant)
            Ps.append(ih.prob(X[m], W, b)); Ys.append(y[m])
        P, y = np.concatenate(Ps), np.concatenate(Ys)
        m = SOLD[y] if which == "ours" else UNSOLD[y] if which in ("unsold", "plant") else y == OTHER if which == "other" \
            else y != OTHER
        P, y = P[m], y[m]
        if not len(y):
            return
        shown = pick(P, T)
        Q = P.copy()
        if which == "ours":
            Q[:, ~SOLD] = 0
        top3 = np.argsort(-Q, 1)[:, :3]
        c, p = P.max(1), P.argmax(1)
        sure = np.array([KEYS[k] in lines and c[i] >= lines[KEYS[k]] for i, k in enumerate(p)])
        R[name] = {"n": int(len(y)), "top1": round(100 * float((shown == y).mean()), 1),
                   "top3": round(100 * float((top3 == y[:, None]).any(1).mean()), 1),
                   "sure": round(100 * float(sure.mean()), 1),
                   "right when sure": round(100 * float((p[sure] == y[sure]).mean()), 1) if sure.any() else None,
                   "called not sold": round(100 * float(UNSOLD[shown].mean()), 1)}

    put("ours, as taken", [CONDS[0]], "ours")
    if CONDS[11] in E:
        put("ours, small in the photo", [CONDS[11]], "ours")
    put("ours, worst camera", [CONDS[12]], "ours")
    put("our catalogue photos", ["catalogue"], "ours")
    put("Indian, old and rotten produce", ["eval_vegrec", "eval_vegnet", "eval_fruitnet", "eval_freshrotten"], "ours")
    put("not sold, named", [CONDS[0]], "unsold")
    put("not sold, on a tree or in flower", [CONDS[0]], "plant")
    put("not produce at all", [CONDS[0]], "other")
    if "phone" in E:
        put("your phone photos", ["phone"], "any")
    return R


def by_product(W, b, E, T):
    """How many of each product's exam photos are named right: {key: (right, asked)}."""
    out = {}
    for c in (CONDS[0], CONDS[11], "eval_vegrec", "eval_vegnet", "eval_fruitnet", "eval_freshrotten", "catalogue"):
        X, y, h, _ = E[c]
        m = SOLD[y] & (h == 1)
        ok = pick(ih.prob(X[m], W, b), T) == y[m]
        for k in np.unique(y[m]):
            r, n = out.get(KEYS[k], (0, 0))
            out[KEYS[k]] = (r + int(ok[y[m] == k].sum()), n + int((y[m] == k).sum()))
    return out


def show(R, old=None):
    for k, v in R.items():
        o = f"   (before {old[k]['top1']})" if old and k in old else ""
        print(f"  {k:32s} n {v['n']:5d}  right {v['top1']:5.1f}  in top 3 {v['top3']:5.1f}  sure {v['sure']:5.1f} "
              f"@ {v['right when sure']}  called not sold {v['called not sold']:4.1f}{o}", flush=True)


def save(out, W, b, T, thr, allow, lines, R, note):
    os.makedirs(out, exist_ok=True)
    import timm
    cfg = timm.get_pretrained_cfg(ih.ENC)
    g = {"arch": ih.ENC, "size": 224, "resize": 248, "interp": "cubic", "mean": list(cfg.mean), "std": list(cfg.std),
         "head": "head.bin", "keys": KEYS,
         "productIds": {k: BASE["productIds"].get(k) for k in KEYS}, "names": NAMES, "temperature": 1,
         "threshold": thr, "unsoldThreshold": T, "allow": allow, "productThreshold": lines,
         "rules": "Set on half A of the held-out photos under 13 camera conditions plus Indian market, old and rotten "
                  "produce. productThreshold: the lowest line at which a product's lone answers stay at least 96% right "
                  "at the cautious end (Wilson 95%). unsoldThreshold: naming something we do not sell may turn away at "
                  "most 2% of photos of our own products.",
         "trainedOn": note, "exam": R}
    np.concatenate([W.T.astype("<f4").ravel(), b.astype("<f4")]).tofile(os.path.join(out, "head.bin.new"))
    json.dump(g, open(os.path.join(out, "gate.json.new"), "w"), indent=1, ensure_ascii=False)
    for f in ("head.bin", "gate.json"):
        os.replace(os.path.join(out, f + ".new"), os.path.join(out, f))


def read_head(d):
    g = json.load(open(os.path.join(d, "gate.json")))
    a = np.fromfile(os.path.join(d, "head.bin"), "<f4")
    n = len(g["keys"])
    return g, a[:-n].reshape(n, -1).T, a[-n:]


def tune(X, y, E):
    """How tightly to fit, and how much to lean towards what we sell: chosen on half A."""
    best = None
    for C in (2.0, 8.0, 30.0):
        W, b0 = ih.fit(X, y, len(KEYS), C=C)
        for lean in (0.0, 0.5, 1.0, 1.5):
            b = b0 - lean * UNSOLD
            T, *_ = rules(W, b, E)
            R = report(W, b, E, T, [], {}, half=0)
            ours = np.mean([R[k]["top1"] for k in ("ours, as taken", "ours, small in the photo", "ours, worst camera",
                                                   "Indian, old and rotten produce")])
            s = ours + 0.35 * R["not sold, named"]["top1"]
            print(f"  C {C:4.1f} lean {lean}: ours {ours:.1f}, not sold {R['not sold, named']['top1']:.1f}, line {T}", flush=True)
            if best is None or s > best[0]:
                best = (s, C, lean, W, b)
    return best


def build(out):
    S = ih.load()
    E = exam_sets(S)
    best = None
    for views in ("all", "sold"):
        X, y = training(S, views=views)
        print(f"views {views}: {len(y)} photos", flush=True)
        t = tune(X, y, E)
        if best is None or t[0] > best[0][0]:
            best = (t, X, y, views)
    (_, C, lean, W, b), X, y, views = best
    print("better with views:", views)
    T, thr, allow, lines = rules(W, b, E)
    R = report(W, b, E, T, allow, lines)
    print(f"chosen C {C}, lean {lean}; line for not sold {T}; {len(allow)} products may be answered as sure")
    show(R)
    np.savez(os.path.join(ih.OUT, "train_final.npz"), X=X, y=y, C=C, lean=lean)
    np.savez(os.path.join(ih.OUT, "exam_final.npz"), **{f"{k}|{n}": v for k, t in E.items() for n, v in enumerate(t)})
    save(out, W, b, T, thr, allow, lines, R, f"{len(y)} photos (a bad-camera copy of each included), "
         f"{len(KEYS) - 1} vegetables and fruits, {time.strftime('%d %b %Y')}")


def learn(d):
    """Teach the lessons from the phone page. Exit code 0 replaced, 3 refused, 4 nothing to learn."""
    L = lessons()
    done = os.path.join(d, "lessons.json")
    had = json.load(open(done)) if os.path.exists(done) else {}
    if not L or {i["group"]: i["cls"] for i in L} == had.get("photos"):
        print("nothing new to learn")
        sys.exit(4)
    teach, ask = [i for i in L if not is_exam(i)], [i for i in L if is_exam(i)]
    z = np.load(os.path.join(ih.OUT, "train_final.npz"))
    X, y, C, lean = z["X"], z["y"], float(z["C"]), float(z["lean"])
    extra = None
    if ask:
        extra = (ih.feats("phone_exam", ask, CONDS[0])[0], ih.labels(ask), np.ones(len(ask)), np.zeros(len(ask), bool))
    e = np.load(os.path.join(ih.OUT, "exam_final.npz"))
    E = {k: tuple(e[f"{k}|{n}"] for n in range(4)) for k in {f.split("|")[0] for f in e.files}}
    if extra:
        E["phone"] = extra
    Xs, ys = [X], [y]
    if teach:
        for name, c in (("phone_teach", CONDS[0]), ("phone_teach_bad", "random"), ("phone_teach_far", CONDS[11]),
                        ("phone_teach_tilt", CONDS[10])):
            Xs.append(ih.feats(name, teach, c)[0]); ys.append(ih.labels(teach))
    g, W0, b0 = read_head(d)
    W, b = ih.fit(np.concatenate(Xs), np.concatenate(ys), len(KEYS), C=C)
    b = b - lean * UNSOLD
    T, thr, allow, lines = rules(W, b, E)
    old = report(W0, b0, E, g["unsoldThreshold"], g["allow"], g["productThreshold"])
    new = report(W, b, E, T, allow, lines)
    show(new, old)
    worse = [k for k, m in GUARD if new[k][m] < old[k][m] - (0.5 if new[k]["n"] >= 500 else 100.0 / new[k]["n"] + 0.5)]
    if "your phone photos" in new and new["your phone photos"]["top1"] < old["your phone photos"]["top1"]:
        worse.append("your phone photos")
    s = [new[k]["right when sure"] for k in ("ours, as taken", "Indian, old and rotten produce")]
    if any(v is not None and v < 97 for v in s):
        worse.append("right when sure below 97%")
    # A wrong name taught again and again hurts one product while the averages hardly move.
    was, now = by_product(W0, b0, E, g["unsoldThreshold"]), by_product(W, b, E, T)
    for k, (r, n) in was.items():
        if r - now[k][0] >= max(3, 0.06 * n):
            worse.append(f"{k} ({r} -> {now[k][0]} of {n})")
    record = {"photos": {i["group"]: i["cls"] for i in L}, "taught": len(teach), "exam": len(ask),
              "at": time.strftime("%Y-%m-%d %H:%M"), "accepted": not worse, "worse": worse}
    if worse:
        json.dump(dict(record), open(done, "w"), indent=1)
        print("REFUSED, kept the old version. Worse on:", "; ".join(worse))
        sys.exit(3)
    back = os.path.join(d, "before", time.strftime("%Y%m%d-%H%M%S"))
    os.makedirs(back)
    for f in ("head.bin", "gate.json"):
        shutil.copy(os.path.join(d, f), back)
    save(d, W, b, T, thr, allow, lines, new, f"{g['trainedOn'].split(' + ')[0]} + {len(teach)} phone lessons")
    json.dump(record, open(done, "w"), indent=1)
    print(f"LEARNED {len(teach)} photos, {len(ask)} kept as exam questions")


if __name__ == "__main__":
    {"build": build, "learn": learn}[sys.argv[1]](sys.argv[2])
