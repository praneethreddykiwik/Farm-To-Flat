"""Gather openly licensed photos for classes_india.json, remembering which VIEW each source says it shows
(inside / fruit / leaf / flower / plant), so coverage of the whole life of a vegetable can be counted.

Sources, one per run so they can go side by side:
  commons    Wikimedia Commons categories (two levels of sub-categories: fruit, leaves, cross sections, seedlings...)
  inat       iNaturalist observations marked as fruiting (all observations when the leaves are what is sold)
  openverse  Openverse search (Flickr and others; 1,000 requests a day)
Only CC0, public domain, CC BY and CC BY-SA. One manifest line per photo with author, licence and page.

Usage: PYTHONPATH=scripts python scripts/fetch_india.py commons|inat|openverse [key ...]     (re-runnable)
"""
import json
import os
import re
import sys
import time
from concurrent.futures import ThreadPoolExecutor

import fetch_web as fw

OUT = os.path.join("data", "web_india")
SKIP = re.compile(r"illustrat|herbari|animals|in art|art\b|paint|drawing|stamp|logo|people|map|diagram|museum|dish|"
                  r"cuisine|soup|salad|juice|curry|cooked|fried|bread|cake|pie|jam\b|wine|beer|product|packag|machine|"
                  r"equipment|sculpt|statue|costume|festival|coat|heraldry|book|text|video|sound|audio|model|3d|"
                  r"insect|bird|pest|disease|monument|building|ship|history|research|genom|molec|chemi|microscop|"
                  r"pollen|named after|halloween|jack-o|wood\b|timber|bark|\boil|powder|candy|ice cream|chips", re.I)
ALLOW = re.compile(r"curry lea|curry patta", re.I)
VIEW = [("inside", r"cross.?section|\bcut\b|sliced|slice|halved|half|opened|inside|peeled|pulp|aril|segment"),
        ("flower", r"flower|inflorescence|blossom"), ("seedling", r"seedling|sprout|germinat|sapling"),
        ("seed", r"\bseeds?\b"), ("spoiled", r"rotten|rotting|spoil|overripe|mould|mold"),
        ("unripe", r"unripe|immature|young|\braw\b|green mango"), ("leaf", r"lea(f|ves)"),
        ("plant", r"plant|tree|field|farm|garden|cultivat|vine"), ("market", r"market|vendor|bazaar|shop|stall"),
        ("fruit", r"fruit|pod|root|rhizome|tuber|corm|bulb|legume|vegetable")]


def skip(t):
    return bool(SKIP.search(t or "")) and not ALLOW.search(t or "")


def view_of(*texts):
    for t in texts:
        for v, rx in VIEW:
            if re.search(rx, t or "", re.I):
                return v
    return ""


def commons(cls, cap=140):
    items, seen, files = [], set(), set()
    queue = [(c, 0) for c in cls["commons"]]
    while queue and len(items) < cap and len(seen) < 25:
        cat, depth = queue.pop(0)
        if cat in seen:
            continue
        seen.add(cat)
        cont = {}
        here = 0
        while True:
            d = fw.get_json("https://commons.wikimedia.org/w/api.php", {
                "action": "query", "format": "json", "generator": "categorymembers", "gcmtitle": f"Category:{cat}",
                "gcmtype": "file|subcat", "gcmlimit": 50, "prop": "imageinfo", "iiprop": "url|extmetadata|mime",
                "iiurlwidth": 500, "iiextmetadatafilter": "LicenseShortName|Artist", **cont}, pause=0.5)
            for p in ((d or {}).get("query") or {}).get("pages", {}).values():
                t = p["title"].split(":", 1)[1]
                if p["ns"] == 14:
                    if depth < 2 and not skip(t):
                        # fruit / inside / ripeness first; everything else after
                        if view_of(t) in ("inside", "fruit", "unripe", "spoiled"):
                            queue.insert(0, (t, depth + 1))
                        else:
                            queue.append((t, depth + 1))
                    continue
                ii = (p.get("imageinfo") or [{}])[0]
                meta = ii.get("extmetadata") or {}
                lic = (meta.get("LicenseShortName") or {}).get("value", "")
                ok = re.match(r"(cc0|public domain|cc by(-sa)? \d)", lic, re.I)
                if ii.get("mime") != "image/jpeg" or not ok or skip(t) or p["pageid"] in files:
                    continue
                files.add(p["pageid"])
                here += 1
                artist = re.sub(r"<[^>]+>", "", (meta.get("Artist") or {}).get("value", "")).strip()[:80]
                items.append({"cls": cls["key"], "source": "commons", "id": str(p["pageid"]), "license": lic,
                              "creator": artist, "title": t[:120], "landing": ii.get("descriptionurl"),
                              "query": cat, "view": view_of(t, cat), "urls": [ii.get("thumburl")],
                              "file": os.path.join(OUT, cls["key"], f"wm_{p['pageid']}.jpg")})
            cont = (d or {}).get("continue") or {}
            if not cont or here >= 120:
                break
    return items[:cap]


def inat(cls, cap=160):
    items = []
    for taxon in cls["taxon"]:
        every = taxon.startswith("+")
        taxon = taxon.lstrip("+")
        for page in (1, 2):
            q = {"taxon_name": taxon, "photo_license": fw.INAT_LICENCES, "quality_grade": "research,needs_id",
                 "per_page": 100, "page": page, "order_by": "votes"}
            if not every:
                q.update(term_id=12, term_value_id=14)
            d = fw.get_json("https://api.inaturalist.org/v1/observations", q, pause=1.1)
            for o in (d or {}).get("results", []):
                for ph in (o.get("photos") or [])[:3]:
                    if ph.get("license_code") not in ("cc0", "cc-by", "cc-by-sa"):
                        continue
                    items.append({"cls": cls["key"], "source": "inaturalist", "id": f"{o['id']}_{ph['id']}",
                                  "group": f"inat_{o['id']}", "license": ph["license_code"],
                                  "creator": (o.get("user") or {}).get("login"), "title": taxon, "landing": o.get("uri"),
                                  "query": taxon, "view": "leaf" if every else "plant",
                                  "urls": [(ph.get("url") or "").replace("square", "medium")],
                                  "file": os.path.join(OUT, cls["key"], f"inat_{o['id']}_{ph['id']}.jpg")})
            if not d or page * 100 >= d.get("total_results", 0):
                break
    return items[:cap]


def openverse(cls):
    items, seen = [], set()
    for q in cls["q"]:
        for page in (1, 2, 3):
            d = fw.get_json("https://api.openverse.org/v1/images/",
                            {"q": q, "license": fw.OV_LICENCES, "page_size": 20, "page": page, "mature": "false",
                             "excluded_source": "wikimedia"})
            for r in (d or {}).get("results", []):
                if r["id"] in seen or skip(r.get("title")):
                    continue
                seen.add(r["id"])
                items.append({"cls": cls["key"], "source": f"openverse:{r.get('source')}", "id": r["id"],
                              "license": f"{r.get('license')} {r.get('license_version') or ''}".strip(),
                              "creator": r.get("creator"), "title": (r.get("title") or "")[:120],
                              "landing": r.get("foreign_landing_url"), "query": q, "view": view_of(r.get("title"), q),
                              "urls": [f"https://api.openverse.org/v1/images/{r['id']}/thumb/", r.get("url")],
                              "file": os.path.join(OUT, cls["key"], f"ov_{r['id']}.jpg")})
            if not d or page >= d.get("page_count", 1):
                break
    return items


def polite(item):
    """Wikimedia asks for few requests at once: small thumbnails only, and wait when told to."""
    for wait in (0, 10, 30):
        time.sleep(wait)
        if got := fw.download(item):
            return got
    return None


def main():
    src, only = sys.argv[1], set(sys.argv[2:])
    man = os.path.join(OUT, f"manifest_{src}.jsonl")
    os.makedirs(OUT, exist_ok=True)
    done = {json.loads(x)["file"] for x in open(man)} if os.path.exists(man) else set()
    had = {f.split(os.sep)[-2] for f in done}
    for cls in json.load(open("classes_india.json")):
        if (only and cls["key"] not in only) or (not only and cls["key"] in had):
            continue
        os.makedirs(os.path.join(OUT, cls["key"]), exist_ok=True)
        items = {"commons": commons, "inat": inat, "openverse": openverse}[src](cls)
        with ThreadPoolExecutor(4 if src == "commons" else 10) as pool:
            kept = [i for i in pool.map(polite if src == "commons" else fw.download, items) if i]
        with open(man, "a") as fh:
            for i in kept:
                if i["file"] not in done:
                    done.add(i["file"])
                    fh.write(json.dumps({k: v for k, v in i.items() if k != "urls"}) + "\n")
        print(f"{src} {cls['key']}: found {len(items)}, kept {len(kept)}", flush=True)
        if fw.OV_DEAD:
            print("STOPPED: openverse allowance used up", flush=True)
            break
    print("DONE", src, time.strftime("%H:%M"), flush=True)


if __name__ == "__main__":
    main()
