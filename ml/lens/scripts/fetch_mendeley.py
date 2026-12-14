"""Download a public Mendeley Data dataset (folders of images) into data/raw/<name>/<folder>/.

Usage: python scripts/fetch_mendeley.py <dataset_id> <version> <out_name> [root_folder_name]

Only the folder named root_folder_name (default: everything) is downloaded. Files that already
exist are skipped, so the script can be re-run after an interruption.
"""
import os
import sys
import time
from concurrent.futures import ThreadPoolExecutor

import requests

from io import BytesIO

from PIL import Image, ImageOps

MAX_SIDE = 512


def save_small(data, dest):
    """Keep a 512 px copy: training runs at 224-288 px, and originals are ~4 MB each."""
    try:
        im = ImageOps.exif_transpose(Image.open(BytesIO(data))).convert("RGB")
        im.thumbnail((MAX_SIDE, MAX_SIDE))
        im.save(os.path.splitext(dest)[0] + ".jpg", "JPEG", quality=90)
    except Exception:
        pass


API = "https://data.mendeley.com/public-api/datasets"
S = requests.Session()
S.headers["User-Agent"] = "lens-dataset-fetch/1.0"


def get(url, **params):
    for attempt in range(5):
        try:
            r = S.get(url, params=params, timeout=90)
            if r.status_code == 200:
                return r.json()
        except requests.RequestException:
            pass
        time.sleep(2 + attempt * 3)
    return []


def main():
    ds, version, out_name = sys.argv[1], sys.argv[2], sys.argv[3]
    root_name = sys.argv[4] if len(sys.argv) > 4 else None
    folders = get(f"{API}/{ds}/folders/{version}")
    by_parent = {}
    for f in folders:
        by_parent.setdefault(f.get("parent_id"), []).append(f)
    names = {f["id"]: f["name"] for f in folders}
    parents = {f["id"]: f.get("parent_id") for f in folders}

    def path_of(fid):
        parts = []
        while fid in names:
            parts.append(names[fid])
            fid = parents[fid]
        return list(reversed(parts))

    out_root = os.path.join("data", "raw", out_name)
    total = 0
    for f in folders:
        p = path_of(f["id"])
        if root_name:
            if root_name not in p:
                continue
            p = p[p.index(root_name):]
        files = get(f"{API}/{ds}/files", folder_id=f["id"], version=version)
        if not files:
            continue
        d = os.path.join(out_root, *p[1:] if root_name else p)
        os.makedirs(d, exist_ok=True)
        def one(fl):
            dest = os.path.join(d, os.path.splitext(fl["filename"])[0] + ".jpg")
            url = (fl.get("content_details") or {}).get("download_url")
            if os.path.exists(dest) or not url:
                return 0
            for attempt in range(4):
                try:
                    r = S.get(url, timeout=120)
                    if r.status_code == 200:
                        save_small(r.content, dest)
                        return 1
                except requests.RequestException:
                    pass
                time.sleep(2 + attempt * 2)
            return 0

        with ThreadPoolExecutor(16) as pool:
            total += sum(pool.map(one, files))
        print(f"{'/'.join(p)}: {len(files)} files", flush=True)
    print("downloaded", total)


if __name__ == "__main__":
    main()
