"""Gather openly licensed photos for every class in classes.json.

Sources (both are free to use commercially when the licence allows it):
  - Openverse (api.openverse.org): Flickr, Wikimedia Commons and other CC collections.
  - iNaturalist: research-grade observations of the plant species we sell as leaves/pods.

Only CC0, public-domain, CC BY and CC BY-SA photos are kept (no NC = non-commercial, no ND =
no-derivatives). Every kept photo gets a line in data/web/manifest.jsonl with its source, licence,
author and landing page, so we can credit it.

Usage: python scripts/fetch_web.py [only_class_key ...]
Re-runnable: photos already on disk are skipped.
"""
import json
import os
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from io import BytesIO

import requests
from PIL import Image, ImageOps

OUT = os.path.join("data", "web")
MANIFEST = os.path.join(OUT, "manifest.jsonl")
OV_PER_CLASS = 300
INAT_PER_TAXON = 250
MAX_SIDE = 512
OV_LICENCES = "cc0,pdm,by,by-sa"
INAT_LICENCES = "cc0,cc-by,cc-by-sa"

S = requests.Session()
S.headers["User-Agent"] = "fooducia-lens-dataset/1.0 (training a produce classifier)"


def save_small(data, dest):
    try:
        im = ImageOps.exif_transpose(Image.open(BytesIO(data))).convert("RGB")
        if min(im.size) < 96:
            return False
        im.thumbnail((MAX_SIDE, MAX_SIDE))
        im.save(dest, "JPEG", quality=90)
        return True
    except Exception:
        return False


OV_DEAD = False


def get_json(url, params, pause=0.7):
    global OV_DEAD
    if OV_DEAD and "openverse" in url:
        return None
    for attempt in range(6):
        try:
            r = S.get(url, params=params, timeout=60)
            if r.status_code == 200:
                time.sleep(pause)
                return r.json()
            if r.status_code == 429:
                if r.headers.get("x-ratelimit-available-anon_sustained") == "0":
                    OV_DEAD = True  # today's allowance is used up; carry on with iNaturalist
                    print("openverse: daily allowance used up", flush=True)
                    return None
                time.sleep(30 + attempt * 30)
                continue
            if r.status_code in (400, 401, 404):
                return None
        except requests.RequestException:
            pass
        time.sleep(3 + attempt * 3)
    return None


def download(item):
    dest = item["file"]
    if os.path.exists(dest):
        return item
    for url in item["urls"]:
        if not url:
            continue
        try:
            r = S.get(url, timeout=60)
            if r.status_code == 200 and save_small(r.content, dest):
                return item
        except requests.RequestException:
            pass
    return None


def openverse_items(cls):
    seen, items = set(), []
    per_q = max(60, OV_PER_CLASS // max(1, len(cls["q"])))
    if cls["key"] == "other":
        per_q = 40
    for q in cls["q"]:
        got = 0
        for page in range(1, 30):
            d = get_json(
                "https://api.openverse.org/v1/images/",
                {"q": q, "license": OV_LICENCES, "page_size": 20, "page": page, "mature": "false"},
            )
            if not d or not d.get("results"):
                break
            for r in d["results"]:
                if r["id"] in seen:
                    continue
                seen.add(r["id"])
                items.append(
                    {
                        "cls": cls["key"],
                        "source": f"openverse:{r.get('source')}",
                        "id": r["id"],
                        "license": f"{r.get('license')} {r.get('license_version') or ''}".strip(),
                        "creator": r.get("creator"),
                        "title": (r.get("title") or "")[:120],
                        "landing": r.get("foreign_landing_url"),
                        "query": q,
                        "urls": [f"https://api.openverse.org/v1/images/{r['id']}/thumb/", r.get("url")],
                        "file": os.path.join(OUT, cls["key"], f"ov_{r['id']}.jpg"),
                    }
                )
                got += 1
            if got >= per_q or page >= d.get("page_count", 1):
                break
    return items


def inat_items(cls):
    items = []
    for taxon in cls["taxon"]:
        got, page = 0, 1
        while got < INAT_PER_TAXON:
            d = get_json(
                "https://api.inaturalist.org/v1/observations",
                {
                    "taxon_name": taxon,
                    "photo_license": INAT_LICENCES,
                    "quality_grade": "research,needs_id",
                    "photos": "true",
                    "per_page": 100,
                    "page": page,
                    "order_by": "votes",
                },
                pause=1.1,
            )
            if not d or not d.get("results"):
                break
            for o in d["results"]:
                for ph in (o.get("photos") or [])[:2]:
                    lic = ph.get("license_code") or ""
                    if lic not in ("cc0", "cc-by", "cc-by-sa"):
                        continue
                    url = (ph.get("url") or "").replace("square", "medium")
                    items.append(
                        {
                            "cls": cls["key"],
                            "source": "inaturalist",
                            "id": f"{o['id']}_{ph['id']}",
                            "group": f"inat_{o['id']}",
                            "license": lic,
                            "creator": (o.get("user") or {}).get("login"),
                            "title": taxon,
                            "landing": o.get("uri"),
                            "query": taxon,
                            "urls": [url],
                            "file": os.path.join(OUT, cls["key"], f"inat_{o['id']}_{ph['id']}.jpg"),
                        }
                    )
                    got += 1
            if page * 100 >= d.get("total_results", 0):
                break
            page += 1
    return items


def main():
    only = set(sys.argv[1:])
    classes = json.load(open("classes.json"))["classes"]
    os.makedirs(OUT, exist_ok=True)
    done = set()
    if os.path.exists(MANIFEST):
        for line in open(MANIFEST):
            done.add(json.loads(line)["file"])
    for cls in classes:
        if only and cls["key"] not in only:
            continue
        os.makedirs(os.path.join(OUT, cls["key"]), exist_ok=True)
        items = openverse_items(cls) + inat_items(cls)
        with ThreadPoolExecutor(12) as pool:
            kept = [i for i in pool.map(download, items) if i]
        with open(MANIFEST, "a") as fh:
            for i in kept:
                if i["file"] in done:
                    continue
                rec = {k: v for k, v in i.items() if k != "urls"}
                fh.write(json.dumps(rec) + "\n")
                done.add(i["file"])
        print(f"{cls['key']}: found {len(items)}, kept {len(kept)}", flush=True)


if __name__ == "__main__":
    main()
