"""Write photo-credits.csv: who took every web photo used to train the lens model, its licence and
where it came from. Datasets are credited in README.md. Run after prepare.py."""
import csv
import json

used = {i["file"] for i in json.load(open("data/index.json"))}
rows = []
for line in open("data/web/manifest.jsonl"):
    r = json.loads(line)
    if r["file"] in used:
        rows.append([r["cls"], r["source"], r["license"], r.get("creator") or "", r.get("title") or "", r.get("landing") or ""])
rows.sort()
with open("photo-credits.csv", "w", newline="") as fh:
    w = csv.writer(fh)
    w.writerow(["class", "source", "licence", "creator", "title", "page"])
    w.writerows(rows)
print("credited", len(rows))
