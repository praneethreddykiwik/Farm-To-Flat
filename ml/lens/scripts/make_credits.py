"""Write photo-credits.csv: who took every web photo used to train the lens model, its licence and
where it came from. Datasets are credited in README.md. Run after prepare.py."""
import csv
import json
import os

used = {i["file"] for i in json.load(open("data/index.json"))}
# Training extras of 14 Dec 2026 (fetch_targeted.py rounds 1-2, round 1 hand-curated): scripts/build_robust.py.
for extra in ("data/index_extra.json", "data/index_extra2.json"):
    if os.path.exists(extra):
        used |= {i["file"] for i in json.load(open(extra))}
# All-India coverage, 15 Dec 2026: scripts/fetch_india.py, cleaned by scripts/prepare_india.py.
if os.path.exists("data/index_india.json"):
    used |= {i["file"] for i in json.load(open("data/index_india.json"))}
rows = []
lines = []
for m in ("data/web/manifest.jsonl", "data/web_extra/manifest.jsonl", "data/web_extra/manifest2.jsonl",
          "data/web_india/manifest_commons.jsonl", "data/web_india/manifest_openverse.jsonl",
          "data/web_india/manifest_inat.jsonl"):
    if os.path.exists(m):
        lines += open(m).read().splitlines()
seen = set()
for line in lines:
    if not line.strip() or json.loads(line)["file"] in seen:
        continue
    seen.add(json.loads(line)["file"])
    r = json.loads(line)
    if r["file"] in used:
        rows.append([r["cls"], r["source"], r["license"], r.get("creator") or "", r.get("title") or "", r.get("landing") or ""])
rows.sort()
with open("photo-credits.csv", "w", newline="") as fh:
    w = csv.writer(fh)
    w.writerow(["class", "source", "licence", "creator", "title", "page"])
    w.writerows(rows)
print("credited", len(rows))
