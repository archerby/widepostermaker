#!/usr/bin/env python3
"""Submit every URL from dist/sitemap.xml to IndexNow (Bing, Yandex, Seznam, Naver).

Run after the site is deployed, so the key file is already live at
https://<host>/<key>.txt. Python stdlib only.

    python scripts/indexnow.py            # submit
    python scripts/indexnow.py --dry-run  # print the payload, send nothing
"""

from __future__ import annotations

import json
import pathlib
import sys
import urllib.error
import urllib.request
import xml.etree.ElementTree as ET
from urllib.parse import urlparse

ROOT = pathlib.Path(__file__).resolve().parent.parent
DIST = ROOT / "dist"
ENDPOINT = "https://api.indexnow.org/indexnow"
SM_NS = {"sm": "http://www.sitemaps.org/schemas/sitemap/0.9"}


def build_payload() -> dict:
    site = json.loads((ROOT / "content" / "site.json").read_text(encoding="utf-8"))
    key = site.get("indexNowKey") or ""
    if not key:
        raise SystemExit("indexNowKey is not set in content/site.json")
    if not (DIST / f"{key}.txt").exists():
        raise SystemExit("dist has no key file; run scripts/build.py first")

    root = ET.parse(DIST / "sitemap.xml").getroot()
    urls = [n.text.strip() for n in root.findall("sm:url/sm:loc", SM_NS) if n.text]
    if not urls:
        raise SystemExit("sitemap.xml has no URLs")
    host = urlparse(urls[0]).netloc
    if any(urlparse(u).netloc != host for u in urls):
        raise SystemExit("sitemap mixes hosts; IndexNow takes one host per request")
    return {
        "host": host,
        "key": key,
        "keyLocation": f"https://{host}/{key}.txt",
        "urlList": urls,
    }


def main() -> int:
    payload = build_payload()
    if "--dry-run" in sys.argv:
        print(json.dumps(payload, indent=2))
        return 0
    req = urllib.request.Request(
        ENDPOINT,
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json; charset=utf-8"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            print(f"IndexNow: HTTP {resp.status}, {len(payload['urlList'])} URLs submitted")
            return 0
    except urllib.error.HTTPError as exc:
        # 200/202 = accepted; 403 = key file not reachable yet; 422 = URL/host mismatch; 429 = too often
        print(f"IndexNow: HTTP {exc.code} {exc.reason}: {exc.read()[:300]!r}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
