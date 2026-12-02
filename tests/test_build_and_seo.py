"""Verification suite for multilingual static build, SEO metadata, hreflang, strict CSP, and link integrity."""

from __future__ import annotations

import hashlib
import importlib.util
import json
import pathlib
import re
import subprocess
import sys
import xml.etree.ElementTree as ET
from html.parser import HTMLParser
from urllib.parse import urlparse

import pytest
from PIL import Image, ImageStat

ROOT = pathlib.Path(__file__).resolve().parent.parent
DIST = ROOT / "dist"
DOMAIN = "https://widepostermaker.com"
LOCALES = ("en", "ru", "de", "es", "pl")
SLUGS = (
    "",
    "pdf-poster-splitter",
    "a4-poster-maker",
    "letter-poster-maker",
    "sewing-pattern-tiler",
    "how-to-glue-a-tiled-poster",
    "print-large-image-on-multiple-pages",
    "split-image-into-pages",
    "a0-a1-a2-poster-on-a4",
    "print-pdf-on-multiple-pages",
)
NEW_SLUGS = SLUGS[-4:]
PDF_TOOL_SLUGS = ("compress-pdf", "merge-pdf", "jpg-to-pdf", "split-pdf", "delete-pdf-pages")
PDF_SLUGS = ("pdf-tools",) + PDF_TOOL_SLUGS
ALL_SLUGS = SLUGS + PDF_SLUGS
PDF_TOOL_KIND = {"compress-pdf": "compress", "merge-pdf": "merge", "jpg-to-pdf": "merge", "split-pdf": "split", "delete-pdf-pages": "organize"}
EXPECTED_CSP = (
    "default-src 'self'; script-src 'self'; style-src 'self'; "
    "img-src 'self' blob: data:; worker-src 'self' blob:; "
    "connect-src 'self' blob:; font-src 'self'; object-src 'none'; "
    "base-uri 'self'; form-action 'none'"
)


SITE_TOKEN = json.loads((ROOT / "content" / "site.json").read_text(encoding="utf-8")).get("cfBeaconToken", "")
SITE_CSP = (
    EXPECTED_CSP.replace("script-src 'self';", "script-src 'self' https://static.cloudflareinsights.com;")
    .replace("connect-src 'self' blob:;", "connect-src 'self' blob: https://cloudflareinsights.com;")
    if SITE_TOKEN
    else EXPECTED_CSP
)


def route_for(loc: str, slug: str) -> str:
    if loc == "en":
        return "/" if not slug else f"/{slug}/"
    return f"/{loc}/" if not slug else f"/{loc}/{slug}/"


def rel_file_for(route: str) -> str:
    clean = route.strip("/")
    return "index.html" if not clean else f"{clean}/index.html"


class PageInspector(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.html_lang: str = ""
        self.title: str = ""
        self._in_title = False
        self.h1s: list[str] = []
        self._in_h1 = False
        self._h1_buf: list[str] = []
        self.meta: list[dict[str, str]] = []
        self.links: list[dict[str, str]] = []
        self.anchors: list[str] = []
        self.imgs: list[str] = []
        self.scripts: list[tuple[dict[str, str], str]] = []
        self._in_script = False
        self._script_attrs: dict[str, str] = {}
        self._script_buf: list[str] = []
        self.inline_style_attrs: list[str] = []
        self.event_handler_attrs: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        attr_map = {k.lower(): (v or "") for k, v in attrs}
        for k in attr_map:
            if k == "style":
                self.inline_style_attrs.append(tag)
            if k.startswith("on"):
                self.event_handler_attrs.append(f"{tag}.{k}")

        if tag == "html":
            self.html_lang = attr_map.get("lang", "")
        elif tag == "title":
            self._in_title = True
        elif tag == "h1":
            self._in_h1 = True
            self._h1_buf = []
        elif tag == "meta":
            self.meta.append(attr_map)
        elif tag == "link":
            self.links.append(attr_map)
        elif tag == "a" and "href" in attr_map:
            self.anchors.append(attr_map["href"])
        elif tag == "img" and "src" in attr_map:
            self.imgs.append(attr_map["src"])
        elif tag == "script":
            self._in_script = True
            self._script_attrs = attr_map
            self._script_buf = []

    def handle_endtag(self, tag: str) -> None:
        if tag == "title":
            self._in_title = False
        elif tag == "h1" and self._in_h1:
            self._in_h1 = False
            self.h1s.append("".join(self._h1_buf).strip())
        elif tag == "script" and self._in_script:
            self._in_script = False
            self.scripts.append((self._script_attrs, "".join(self._script_buf)))

    def handle_data(self, data: str) -> None:
        if self._in_title:
            self.title += data
        if self._in_h1:
            self._h1_buf.append(data)
        if self._in_script:
            self._script_buf.append(data)


def resolve_dist_target(url_path: str) -> pathlib.Path | None:
    parsed = urlparse(url_path)
    if parsed.scheme in {"http", "https", "mailto", "tel", "blob", "data"}:
        return None
    clean = parsed.path
    if not clean or not clean.startswith("/"):
        return None
    rel = clean.lstrip("/")
    candidate = DIST / rel
    if candidate.is_file():
        return candidate
    if (candidate / "index.html").is_file():
        return candidate / "index.html"
    return candidate


def test_build_script_runs_and_emits_required_files() -> None:
    proc = subprocess.run([sys.executable, str(ROOT / "scripts/build.py")], capture_output=True, text=True, check=False)
    assert proc.returncode == 0, f"build.py failed:\n{proc.stdout}\n{proc.stderr}"

    required = [
        rel_file_for(route_for(loc, slug))
        for loc in LOCALES
        for slug in ALL_SLUGS
    ] + [
        "404.html",
        "sitemap.xml",
        "robots.txt",
        "llms.txt",
        "manifest.webmanifest",
        ".well-known/security.txt",
        "CNAME",
        ".nojekyll",
        "css/style.css",
        "js/app.js",
        "js/layout.js",
        "js/pdf-exporter.js",
        "js/pdf-reader.js",
        "js/preview.js",
        "js/exif.js",
        "js/vendor-loaders.js",
        "js/pdftools/main.js",
        "js/pdftools/core/pdf-io.js",
        "js/pdftools/ops/merge.js",
        "js/pdftools/ui/shell.js",
        "js/pdftools/ui/compress-ui.js",
        "js/pdftools/compress-worker.js",
        "js/sample.js",
        "assets/favicon.svg",
        "assets/og-image.png",
        "assets/icon-192.png",
        "assets/icon-512.png",
        "vendor/pdf-lib/pdf-lib.esm.min.js",
        "vendor/pdfjs/pdf.min.mjs",
        "vendor/pdfjs/pdf.worker.min.mjs",
        "vendor/pdfjs/wasm/jbig2.wasm",
        "vendor/pdfjs/wasm/jbig2_nowasm_fallback.js",
        "vendor/pdfjs/wasm/openjpeg.wasm",
        "vendor/pdfjs/wasm/openjpeg_nowasm_fallback.js",
    ]
    for rel in required:
        assert (DIST / rel).exists(), f"Missing built artifact: dist/{rel}"

    assert (DIST / "CNAME").read_text(encoding="utf-8") == "widepostermaker.com\n"


def test_all_30_pages_seo_hreflang_csp_and_links() -> None:
    titles: set[str] = set()
    descriptions: set[str] = set()

    entries = [
        (loc, slug, rel_file_for(route_for(loc, slug)), f"{DOMAIN}{route_for(loc, slug)}")
        for loc in LOCALES
        for slug in ALL_SLUGS
    ]

    for loc, slug, rel, expected_canonical in entries + [("en", "", "404.html", f"{DOMAIN}/")]:
        html_text = (DIST / rel).read_text(encoding="utf-8")
        assert "{{" not in html_text and "}}" not in html_text, f"Unreplaced template token in {rel}"

        parser = PageInspector()
        parser.feed(html_text)
        assert parser.html_lang == loc, f"Wrong html lang in {rel}: {parser.html_lang}"

        # CSP & Security hygiene
        csp_values = [m.get("content") for m in parser.meta if m.get("http-equiv", "").lower() == "content-security-policy"]
        assert csp_values == [SITE_CSP], f"Unexpected CSP in {rel}: {csp_values}"
        raw_html = (DIST / rel).read_text(encoding="utf-8")
        if SITE_TOKEN:
            assert raw_html.count("static.cloudflareinsights.com/beacon.min.js") == 1, f"Beacon missing in {rel}"
            assert f'"token": "{SITE_TOKEN}"' in raw_html
        else:
            assert "cloudflareinsights" not in raw_html, f"Unexpected beacon in {rel}"
        referrers = [m.get("content") for m in parser.meta if m.get("name", "").lower() == "referrer"]
        assert referrers == ["no-referrer"], f"Missing no-referrer meta in {rel}: {referrers}"
        assert not parser.inline_style_attrs, f"Disallowed inline style attrs in {rel}: {parser.inline_style_attrs}"
        assert not parser.event_handler_attrs, f"Disallowed inline on* attrs in {rel}: {parser.event_handler_attrs}"

        for attrs, body in parser.scripts:
            stype = attrs.get("type", "")
            if "src" in attrs:
                src = attrs["src"]
                if SITE_TOKEN and src == "https://static.cloudflareinsights.com/beacon.min.js":
                    assert "defer" in attrs and not body.strip(), f"Beacon must be deferred and empty in {rel}"
                    continue
                assert not src.startswith(("http://", "https://")), f"External script banned in {rel}: {src}"
                target = resolve_dist_target(src)
                assert target is not None and target.is_file(), f"Broken script src in {rel}: {src}"
            else:
                assert stype in {"application/ld+json", "application/json"}, f"Inline JS script banned in {rel}"
                parsed_json = json.loads(body)
                if stype == "application/ld+json":
                    assert parsed_json.get("@context") == "https://schema.org"
                    assert parsed_json.get("@type")
                    if parsed_json.get("@type") in {"WebApplication", "HowTo", "FAQPage"}:
                        assert parsed_json.get("inLanguage") == loc

        for link in parser.links:
            href = link.get("href", "")
            if link.get("rel") == "stylesheet":
                assert not href.startswith(("http://", "https://")), f"External CSS banned in {rel}: {href}"
            if href.startswith("/"):
                target = resolve_dist_target(href)
                assert target is not None and target.is_file(), f"Broken <link> in {rel}: {href}"

        for href in parser.anchors:
            assert href.startswith(("/", "https://")), f"Disallowed anchor scheme/path in {rel}: {href}"
            if href.startswith("/"):
                target = resolve_dist_target(href)
                assert target is not None and target.is_file(), f"Broken <a href> in {rel}: {href}"

        for src in parser.imgs:
            assert not src.startswith(("http://", "https://")), f"External <img> banned in {rel}: {src}"
            if src.startswith("/"):
                target = resolve_dist_target(src)
                assert target is not None and target.is_file(), f"Broken <img src> in {rel}: {src}"

        if rel != "404.html":
            title = parser.title.strip()
            assert 15 <= len(title) <= 65, f"Title length out of range ({len(title)}) in {rel}: {title}"
            assert title not in titles, f"Duplicate title: {title}"
            titles.add(title)

            descs = [m["content"].strip() for m in parser.meta if m.get("name", "").lower() == "description"]
            assert len(descs) == 1
            desc = descs[0]
            assert 70 <= len(desc) <= 165, f"Description length out of range ({len(desc)}) in {rel}: {desc}"
            assert desc not in descriptions, f"Duplicate description: {desc}"
            descriptions.add(desc)

            assert len(parser.h1s) == 1 and parser.h1s[0], f"Must have exactly 1 non-empty <h1> in {rel}"

            canonicals = [l["href"] for l in parser.links if l.get("rel") == "canonical"]
            assert canonicals == [expected_canonical], f"Wrong canonical in {rel}: {canonicals}"

            # Bidirectional hreflang checks
            alt_map = {
                l["hreflang"]: l["href"]
                for l in parser.links
                if l.get("rel") == "alternate" and "hreflang" in l
            }
            expected_alts = {l: f"{DOMAIN}{route_for(l, slug)}" for l in LOCALES}
            expected_alts["x-default"] = f"{DOMAIN}{route_for('en', slug)}"
            assert alt_map == expected_alts, f"Hreflang mismatch in {rel}: {alt_map}"


def test_sitemap_30_urls_and_og_image() -> None:
    tree = ET.parse(DIST / "sitemap.xml")
    root = tree.getroot()
    ns = {
        "sm": "http://www.sitemaps.org/schemas/sitemap/0.9",
        "xhtml": "http://www.w3.org/1999/xhtml",
    }
    url_nodes = root.findall("sm:url", ns)
    assert len(url_nodes) == len(LOCALES) * len(ALL_SLUGS)

    expected_locs = {f"{DOMAIN}{route_for(loc, slug)}" for loc in LOCALES for slug in ALL_SLUGS}
    found_locs = set()
    for node in url_nodes:
        loc_text = node.findtext("sm:loc", default="", namespaces=ns)
        found_locs.add(loc_text)
        links = node.findall("xhtml:link", ns)
        assert len(links) == len(LOCALES) + 1
    assert found_locs == expected_locs

    robots = (DIST / "robots.txt").read_text(encoding="utf-8")
    assert f"Sitemap: {DOMAIN}/sitemap.xml" in robots

    sec_txt = (DIST / ".well-known/security.txt").read_text(encoding="utf-8")
    assert "Contact: mailto:security@novikau.me" in sec_txt
    assert f"Canonical: {DOMAIN}/.well-known/security.txt" in sec_txt

    with Image.open(DIST / "assets/og-image.png") as im:
        assert im.size == (1200, 630)
        stat = ImageStat.Stat(im.convert("RGB"))
        assert sum(stat.stddev) > 30, "og-image.png looks blank or uniform"


def test_vendor_sha256_integrity() -> None:
    vmd = (ROOT / "VENDOR.md").read_text(encoding="utf-8")
    checked = 0
    for line in vmd.splitlines():
        if "src/vendor/" in line:
            cols = [c.strip().strip("`") for c in line.split("|")[1:-1]]
            rel_src, expected_sha = cols[3], cols[5]
            rel_dist = rel_src.replace("src/vendor/", "vendor/", 1)
            assert hashlib.sha256((ROOT / rel_src).read_bytes()).hexdigest() == expected_sha, f"Mismatch in {rel_src}"
            assert hashlib.sha256((DIST / rel_dist).read_bytes()).hexdigest() == expected_sha, f"Mismatch in dist/{rel_dist}"
            checked += 1
    assert checked == 13, f"Expected 13 vendored entries in VENDOR.md, checked {checked}"


def test_ssg_hardening_guards() -> None:
    sys.path.insert(0, str(ROOT / "scripts"))
    import build as ssg

    with pytest.raises(ValueError):
        ssg.route_for("en", "../escape")
    with pytest.raises(ValueError):
        ssg.out_path_for("/../../escape/")
    with pytest.raises(ValueError):
        ssg.validate_href("javascript:alert(1)")
    with pytest.raises(ValueError):
        ssg.validate_href("http://widepostermaker.com/")

    rendered = ssg.apply_tokens("A={{ONE}} B={{TWO}}", {"ONE": "{{TWO}}", "TWO": "safe"})
    assert rendered == "A={{TWO}} B=safe"


def _load_build():
    spec = importlib.util.spec_from_file_location("wpm_build", ROOT / "scripts" / "build.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def test_build_csp_without_token_is_unchanged() -> None:
    b = _load_build()
    assert b.build_csp("") == EXPECTED_CSP
    assert b.analytics_snippet("") == ""


def test_build_csp_with_token_adds_only_cloudflare_origins() -> None:
    b = _load_build()
    tok = "0123456789abcdef0123456789abcdef"
    csp = b.build_csp(tok)
    assert "script-src 'self' https://static.cloudflareinsights.com;" in csp
    assert "connect-src 'self' blob: https://cloudflareinsights.com;" in csp
    stripped = csp.replace(" https://static.cloudflareinsights.com", "").replace(" https://cloudflareinsights.com", "")
    assert stripped == EXPECTED_CSP
    snip = b.analytics_snippet(tok)
    assert 'src="https://static.cloudflareinsights.com/beacon.min.js"' in snip
    assert tok in snip and " defer " in snip


def test_build_csp_rejects_bad_token() -> None:
    b = _load_build()
    with pytest.raises(ValueError):
        b.build_csp('not-a-token"><script>')
    with pytest.raises(ValueError):
        b.analytics_snippet("ABCDEF0123456789ABCDEF0123456789")


def test_mobile_menus_mirror_desktop_nav() -> None:
    hrefs = lambda s: re.findall(r'href="([^"]+)"', s)  # noqa: E731
    for loc in LOCALES:
        for slug in ALL_SLUGS:
            text = (DIST / rel_file_for(route_for(loc, slug))).read_text(encoding="utf-8")
            assert text.count('<details class="nav-menu">') == 1, (loc, slug)
            assert text.count('<details class="lang-menu">') == 1, (loc, slug)
            desktop = re.search(r'<nav class="main-nav"[^>]*>(.*?)</nav>', text, re.S).group(1)
            mobile = re.search(r'<details class="nav-menu">(.*?)</details>', text, re.S).group(1)
            assert hrefs(desktop) == hrefs(mobile)
            pills = re.search(r'<nav class="lang-switch"[^>]*>(.*?)</nav>', text, re.S).group(1)
            lang_menu = re.search(r'<details class="lang-menu">(.*?)</details>', text, re.S).group(1)
            assert hrefs(pills) == hrefs(lang_menu)


def test_tool_pages_have_mobile_workspace_structure() -> None:
    for loc in LOCALES:
        for slug in SLUGS:
            if slug == "how-to-glue-a-tiled-poster":
                continue
            t = (DIST / rel_file_for(route_for(loc, slug))).read_text(encoding="utf-8")
            assert '<details id="advanced-settings" class="advanced">' in t, (loc, slug)
            assert 'class="action-bar"' in t and 'id="bar-summary"' in t
            assert re.search(r'id="btn-step-dec"[^>]*aria-label="[^"{]+"', t)
            assert re.search(r'id="btn-step-inc"[^>]*aria-label="[^"{]+"', t)
            assert 'class="drop-title-touch"' in t
            assert 'id="size-value" type="number" inputmode="decimal"' in t



def _main_words(html_text: str) -> int:
    main = re.search(r"<main.*?</main>", html_text, re.S).group(0)
    main = re.sub(r"<script.*?</script>|<svg.*?</svg>", " ", main, flags=re.S)
    return len(re.sub(r"<[^>]+>", " ", main).split())


def test_main_content_word_counts() -> None:
    for loc in LOCALES:
        for slug in ALL_SLUGS:
            text = (DIST / rel_file_for(route_for(loc, slug))).read_text(encoding="utf-8")
            n = _main_words(text)
            need = 450 if slug in PDF_TOOL_SLUGS else 300 if slug == "pdf-tools" else 500 if slug in NEW_SLUGS else 400
            assert n >= need, f"{loc}/{slug or 'home'}: {n} words < {need}"


def test_new_pages_are_linked_and_related_resolves() -> None:
    for loc in LOCALES:
        pages = {slug: (DIST / rel_file_for(route_for(loc, slug))).read_text(encoding="utf-8") for slug in ALL_SLUGS}
        for slug, text in pages.items():
            if slug in NEW_SLUGS:
                assert '<nav class="related"' in text, f"{loc}/{slug}: no related block"
            for href in re.findall(r'class="related-card" href="([^"]+)"', text):
                assert resolve_dist_target(href) is not None and resolve_dist_target(href).is_file(), href
        for slug in NEW_SLUGS:
            route = route_for(loc, slug)
            inbound = [s for s, text in pages.items() if s != slug and f'class="related-card" href="{route}"' in text]
            assert len(inbound) >= 2, f"{loc}/{slug}: only {len(inbound)} related links point here"


def test_assets_are_cache_busted_consistently() -> None:
    versions: set[str] = set()
    for page in DIST.rglob("*.html"):
        text = page.read_text(encoding="utf-8")
        assert 'href="/css/style.css"' not in text, f"Unversioned CSS in {page}"
        assert 'src="/js/app.js"' not in text and 'src="/js/pdftools/main.js"' not in text, f"Unversioned entry in {page}"
        versions.update(re.findall(r'/css/style\.css\?v=([0-9a-f]{10})"', text))
        versions.update(re.findall(r'/js/(?:app|pdftools/main)\.js\?v=([0-9a-f]{10})"', text))
    assert len(versions) == 1, f"Mixed asset versions: {versions}"
    ver = versions.pop()
    for js in (DIST / "js").rglob("*.js"):
        src = js.read_text(encoding="utf-8")
        for spec in re.findall(r"""(?:from\s*|import\s*\(\s*)['"](\.{1,2}/[^'"]+)['"]""", src):
            if "/vendor/" in spec:
                continue
            assert spec.endswith(f"?v={ver}"), f"{js.relative_to(DIST)}: unversioned import {spec}"
            assert (js.parent / spec.split("?")[0]).resolve().is_file(), f"{js.relative_to(DIST)}: missing {spec}"


def test_auto_tables_render_computed_counts() -> None:
    sys.path.insert(0, str(ROOT / "scripts"))
    import sheetcalc

    text = (DIST / rel_file_for(route_for("en", "a0-a1-a2-poster-on-a4"))).read_text(encoding="utf-8")
    cols, rows = sheetcalc.grid_for("a1", "a4")
    assert (cols, rows) == (4, 3)
    assert "<td>A1</td>" in text and f"<td>{cols} × {rows} = {cols * rows}</td>" in text
    for loc in LOCALES:
        for slug in ("", "a4-poster-maker", "letter-poster-maker", "a0-a1-a2-poster-on-a4"):
            page = (DIST / rel_file_for(route_for(loc, slug))).read_text(encoding="utf-8")
            assert 'class="auto-table"' in page, f"{loc}/{slug or 'home'}: size table is not computed"


def test_indexnow_key_file_and_payload() -> None:
    site = json.loads((ROOT / "content" / "site.json").read_text(encoding="utf-8"))
    key = site["indexNowKey"]
    assert re.fullmatch(r"[A-Za-z0-9-]{8,128}", key)
    assert (DIST / f"{key}.txt").read_text(encoding="utf-8") == key

    spec = importlib.util.spec_from_file_location("indexnow", ROOT / "scripts" / "indexnow.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    payload = mod.build_payload()
    assert payload["host"] == "widepostermaker.com"
    assert payload["keyLocation"] == f"{DOMAIN}/{key}.txt"
    assert len(payload["urlList"]) == len(LOCALES) * len(ALL_SLUGS)
    assert all(u.startswith(f"{DOMAIN}/") for u in payload["urlList"])


def _same_shape_and_placeholders(en, other, loc: str, path: str = "pdftools") -> None:
    """Same keys/list lengths as EN; every string non-empty with the same {placeholders}."""
    if isinstance(en, dict):
        assert isinstance(other, dict) and set(other) == set(en), f"{loc} {path}: keys {sorted(set(en) ^ set(other or {}))}"
        for key in en:
            _same_shape_and_placeholders(en[key], other[key], loc, f"{path}.{key}")
    elif isinstance(en, list):
        assert isinstance(other, list) and len(other) == len(en), f"{loc} {path}: list length"
        for i, (a, b) in enumerate(zip(en, other)):
            _same_shape_and_placeholders(a, b, loc, f"{path}[{i}]")
    else:
        assert isinstance(other, str) and other.strip(), f"{loc} {path}: empty"
        assert sorted(re.findall(r"\{\w+\}", en)) == sorted(re.findall(r"\{\w+\}", other)), f"{loc} {path}: placeholders differ"


def test_pdftools_i18n_complete_in_every_locale() -> None:
    en = json.loads((ROOT / "content/i18n/en.json").read_text(encoding="utf-8"))["pdftools"]
    for loc in LOCALES:
        data = json.loads((ROOT / f"content/i18n/{loc}.json").read_text(encoding="utf-8"))
        _same_shape_and_placeholders(en, data["pdftools"], loc)
        assert [n["slug"] for n in data["nav"]] == ["", "pdf-tools"], f"{loc}: nav must be [home, pdf-tools]"


def test_pdftool_pages_wire_the_right_tool() -> None:
    for loc in LOCALES:
        for slug in PDF_TOOL_SLUGS:
            t = (DIST / rel_file_for(route_for(loc, slug))).read_text(encoding="utf-8")
            assert f'data-tool="{PDF_TOOL_KIND[slug]}"' in t, (loc, slug)
            assert re.search(r'<script type="module" src="/js/pdftools/main\.js\?v=[0-9a-f]{10}"></script>', t), (loc, slug)
            assert "/js/app.js" not in t, (loc, slug)
            data = json.loads(re.search(r'<script id="pdftools-i18n" type="application/json">(.*?)</script>', t, re.S).group(1))
            assert data["lang"] == loc and data["homeHref"] == route_for(loc, "") and data["download"], (loc, slug)
            input_tag = re.search(r'<input id="pt-file-input"[^>]*>', t).group(0)
            assert (" multiple" in input_tag) == (PDF_TOOL_KIND[slug] in ("merge", "compress")), (loc, slug, input_tag)
            ld = [json.loads(b) for b in re.findall(r'<script type="application/ld\+json">(.*?)</script>', t, re.S)]
            assert any(x.get("@type") == "WebApplication" for x in ld), (loc, slug)
        assert 'data-preset="images"' in (DIST / rel_file_for(route_for(loc, "jpg-to-pdf"))).read_text(encoding="utf-8")


def test_header_nav_is_poster_maker_and_pdf_tools() -> None:
    for loc in LOCALES:
        t = (DIST / rel_file_for(route_for(loc, "merge-pdf"))).read_text(encoding="utf-8")
        nav = re.search(r'<nav class="main-nav"[^>]*>(.*?)</nav>', t, re.S).group(1)
        assert re.findall(r'href="([^"]+)"', nav) == [route_for(loc, ""), route_for(loc, "pdf-tools")], loc
        assert f'href="{route_for(loc, "pdf-tools")}" aria-current="page"' not in nav  # not the hub page
        hub = (DIST / rel_file_for(route_for(loc, "pdf-tools"))).read_text(encoding="utf-8")
        hub_nav = re.search(r'<nav class="main-nav"[^>]*>(.*?)</nav>', hub, re.S).group(1)
        assert f'href="{route_for(loc, "pdf-tools")}" aria-current="page"' in hub_nav, loc


def test_hub_links_every_tool_and_the_poster_maker() -> None:
    for loc in LOCALES:
        hub = (DIST / rel_file_for(route_for(loc, "pdf-tools"))).read_text(encoding="utf-8")
        cards = re.findall(r'class="related-card" href="([^"]+)"', hub)
        assert cards == [route_for(loc, s) for s in PDF_TOOL_SLUGS] + [route_for(loc, "")], (loc, cards)
        ld = [json.loads(b) for b in re.findall(r'<script type="application/ld\+json">(.*?)</script>', hub, re.S)]
        assert any(x.get("@type") == "CollectionPage" and x.get("inLanguage") == loc for x in ld), loc
        footer = (DIST / rel_file_for(route_for(loc, ""))).read_text(encoding="utf-8").split('<footer', 1)[1]
        assert f'href="{route_for(loc, "pdf-tools")}"' in footer, loc


def _breadcrumb_ld(html_text: str) -> list[tuple[str, str]]:
    ld = [json.loads(b) for b in re.findall(r'<script type="application/ld\+json">(.*?)</script>', html_text, re.S)]
    (crumbs,) = [x for x in ld if x.get("@type") == "BreadcrumbList"]
    items = crumbs["itemListElement"]
    assert [i["position"] for i in items] == list(range(1, len(items) + 1))
    return [(i["name"], i["item"]) for i in items]


def test_pdf_breadcrumbs_home_hub_tool() -> None:
    for loc in LOCALES:
        hub_page = json.loads((ROOT / f"content/pages/{loc}/pdf-tools.json").read_text(encoding="utf-8"))
        home, hub = route_for(loc, ""), route_for(loc, "pdf-tools")
        hub_html = (DIST / rel_file_for(hub)).read_text(encoding="utf-8")
        assert _breadcrumb_ld(hub_html) == [("WidePosterMaker", f"{DOMAIN}{home}"), (hub_page["breadcrumbTitle"], f"{DOMAIN}{hub}")]
        for slug in PDF_TOOL_SLUGS:
            page = json.loads((ROOT / f"content/pages/{loc}/{slug}.json").read_text(encoding="utf-8"))
            t = (DIST / rel_file_for(route_for(loc, slug))).read_text(encoding="utf-8")
            assert _breadcrumb_ld(t) == [
                ("WidePosterMaker", f"{DOMAIN}{home}"),
                (hub_page["breadcrumbTitle"], f"{DOMAIN}{hub}"),
                (page["breadcrumbTitle"], f"{DOMAIN}{route_for(loc, slug)}"),
            ], (loc, slug)
            crumbs = re.search(r'<div class="breadcrumbs">(.*?)</div>', t, re.S).group(1)
            assert re.findall(r'<a href="([^"]+)">', crumbs) == [home, hub], (loc, slug, crumbs)
            assert re.sub(r"<[^>]+>", "", crumbs).split(" / ")[0] == "WidePosterMaker", (loc, slug, crumbs)


def test_pdftool_progress_has_accessible_name() -> None:
    for loc in LOCALES:
        for slug in PDF_TOOL_SLUGS:
            t = (DIST / rel_file_for(route_for(loc, slug))).read_text(encoding="utf-8")
            tag = re.search(r'<progress id="pt-progress"[^>]*>', t).group(0)
            assert re.search(r'aria-label="[^"]+"', tag), (loc, slug, tag)


def test_llms_txt_mentions_pdf_tools() -> None:
    text = (DIST / "llms.txt").read_text(encoding="utf-8")
    summary = next(line for line in text.splitlines() if line.startswith("> "))
    assert "merge" in summary and "split" in summary and "PDF" in summary, summary
    for slug in PDF_SLUGS:
        assert f"{DOMAIN}{route_for('en', slug)}" in text, slug


def test_compress_page_worker_url_versioned_and_links() -> None:
    runner = (DIST / "js/pdftools/ui/compress-runner.js").read_text(encoding="utf-8")
    assert re.search(r"new URL\('\.\./compress-worker\.js\?v=[0-9a-f]{10}'", runner), "worker URL is not cache-busted"
    for loc in LOCALES:
        page = (DIST / rel_file_for(route_for(loc, "compress-pdf"))).read_text(encoding="utf-8")
        assert 'accept="application/pdf,.pdf"' in page, loc
        for slug in ("merge-pdf", "split-pdf"):
            data = json.loads(re.search(
                r'<script id="pdftools-i18n" type="application/json">(.*?)</script>',
                (DIST / rel_file_for(route_for(loc, slug))).read_text(encoding="utf-8"), re.S).group(1))
            assert data["compressHref"] == route_for(loc, "compress-pdf"), (loc, slug)
        for slug in ("merge-pdf", "split-pdf", ""):
            html_text = (DIST / rel_file_for(route_for(loc, slug))).read_text(encoding="utf-8")
            assert f'class="related-card" href="{route_for(loc, "compress-pdf")}"' in html_text, (loc, slug)
    assert "compress" in (DIST / "llms.txt").read_text(encoding="utf-8").split("## Languages")[0].lower()
