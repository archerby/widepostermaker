"""Drive /compress-pdf/ in headless Chrome and inspect the compressed PDFs with PyMuPDF."""

from __future__ import annotations

import base64
import io
import json
import pathlib

import fitz
import pypdf
import pytest
from PIL import Image, ImageDraw, ImageFilter

from e2e_support import CHROME_PATH, run_harness
from test_e2e_pdftools import HELPERS_JS

ROOT = pathlib.Path(__file__).resolve().parent.parent
DIST = ROOT / "dist"
A4 = fitz.paper_rect("a4")


def _photo(w: int, h: int, seed: int) -> Image.Image:
    """Photo-like: smooth gradient plus blurred noise (compresses like a real photo, not like flat colour)."""
    noise = Image.effect_noise((w, h), 60 + seed).filter(ImageFilter.GaussianBlur(2))
    grad = Image.linear_gradient("L").resize((w, h))
    return Image.merge("RGB", (grad, noise, Image.eval(grad, lambda v: 255 - v)))


def _jpeg(img: Image.Image, quality: int = 92, **kw) -> bytes:
    buf = io.BytesIO()
    img.save(buf, "JPEG", quality=quality, **kw)
    return buf.getvalue()


def _photos_pdf(path: pathlib.Path, pages: int = 3) -> None:
    doc = fitz.open()
    for i in range(pages):
        page = doc.new_page(width=A4.width, height=A4.height)
        page.insert_image(fitz.Rect(40, 120, A4.width - 40, A4.height - 40), stream=_jpeg(_photo(2400, 3000, i)))
        page.insert_text((40, 80), f"Marker page {i + 1}", fontsize=20)
    doc.save(path, garbage=3, deflate=True)


def _text_pdf(path: pathlib.Path) -> None:
    doc = fitz.open()
    for i in range(3):
        page = doc.new_page(width=A4.width, height=A4.height)
        page.insert_textbox(fitz.Rect(40, 40, A4.width - 40, A4.height - 40), f"Text page {i + 1}. " + "Lorem ipsum dolor sit amet. " * 60)
    doc.save(path, garbage=4, deflate=True, use_objstms=1)


def _mixed_pdf(path: pathlib.Path) -> None:
    """CMYK JPEG, JPEG 2000, RGBA PNG (soft mask) and an EXIF-rotated JPEG, one per page."""
    doc = fitz.open()
    exif = Image.Exif()
    exif[0x0112] = 6
    rgba = _photo(1600, 1200, 3).convert("RGBA")
    rgba.putalpha(Image.linear_gradient("L").resize((1600, 1200)))
    png = io.BytesIO()
    rgba.save(png, "PNG")
    jp2 = io.BytesIO()
    _photo(1600, 1200, 4).save(jp2, "JPEG2000")
    streams = [
        _jpeg(_photo(2400, 1800, 5).convert("CMYK")),
        jp2.getvalue(),
        png.getvalue(),
        _jpeg(_photo(2400, 1500, 6), exif=exif.tobytes()),
    ]
    for data in streams:
        page = doc.new_page(width=A4.width, height=A4.height)
        page.insert_image(fitz.Rect(20, 20, A4.width - 20, A4.height - 20), stream=data, keep_proportion=False)
    doc.save(path, garbage=3, deflate=True)


def _png(img: Image.Image) -> bytes:
    buf = io.BytesIO()
    img.save(buf, "PNG")
    return buf.getvalue()


def _ccitt_g4(img: Image.Image) -> tuple[bytes, bool]:
    """Group 4 data of a 1-bit image (Pillow's TIFF strip) and whether 1 bits mean black."""
    buf = io.BytesIO()
    img.save(buf, "TIFF", compression="group4")
    tif = Image.open(io.BytesIO(buf.getvalue()))
    assert len(tif.tag_v2[273]) == 1, "expected a single strip"
    off, size = tif.tag_v2[273][0], tif.tag_v2[279][0]
    return buf.getvalue()[off : off + size], tif.tag_v2.get(262) == 1


def _decoders_pdf(path: pathlib.Path) -> None:
    """Images pdf.js decodes with its wasm (or no-wasm fallback) decoders, one kind per page:
    a 1-bit CCITT G4 image, a JPEG 2000 photo, and an RGB picture whose soft mask is CCITT."""
    doc = fitz.open()
    bw = Image.new("1", (800, 600), 1)
    draw = ImageDraw.Draw(bw)
    draw.rectangle((100, 100, 500, 400), fill=0)
    draw.ellipse((450, 200, 750, 550), fill=0)
    g4, black_is_1 = _ccitt_g4(bw)
    page = doc.new_page(width=A4.width, height=A4.height)
    xref = page.insert_image(fitz.Rect(40, 40, A4.width - 40, 480), stream=_png(Image.new("L", (8, 8), 128)))
    doc.update_object(xref, "<< /Type /XObject /Subtype /Image /Width 800 /Height 600 /BitsPerComponent 1 /ColorSpace /DeviceGray >>")
    doc.update_stream(xref, g4, compress=False)
    doc.xref_set_key(xref, "Filter", "/CCITTFaxDecode")
    doc.xref_set_key(xref, "DecodeParms", f"<< /K -1 /Columns 800 /Rows 600 /BlackIs1 {'true' if black_is_1 else 'false'} >>")
    page.insert_text((40, 540), "CCITT page", fontsize=20)

    jp2 = io.BytesIO()
    _photo(1200, 1600, 7).save(jp2, "JPEG2000")
    page = doc.new_page(width=A4.width, height=A4.height)
    page.insert_image(fitz.Rect(20, 20, A4.width - 20, A4.height - 20), stream=jp2.getvalue(), keep_proportion=False)

    rgba = _photo(1200, 900, 8).convert("RGBA")
    alpha = Image.new("L", rgba.size, 0)
    ImageDraw.Draw(alpha).ellipse((40, 40, 1160, 860), fill=255)
    rgba.putalpha(alpha)  # binary alpha: MuPDF stores the soft mask as CCITT G4
    page = doc.new_page(width=A4.width, height=A4.height)
    page.insert_image(fitz.Rect(20, 20, A4.width - 20, A4.height - 20), stream=_png(rgba), keep_proportion=False)
    doc.save(path, garbage=3, deflate=True)


@pytest.fixture(scope="module")
def fx(tmp_path_factory: pytest.TempPathFactory) -> pathlib.Path:
    if not CHROME_PATH.exists():
        pytest.skip("Chrome is not installed")
    if not (DIST / "compress-pdf" / "index.html").exists():
        pytest.skip("run scripts/build.py first")
    d = tmp_path_factory.mktemp("compress")
    _photos_pdf(d / "photos.pdf")
    _photos_pdf(d / "many.pdf", pages=12)  # long enough to cancel mid-run
    _text_pdf(d / "text.pdf")
    _mixed_pdf(d / "mixed.pdf")
    _decoders_pdf(d / "decoders.pdf")
    writer = pypdf.PdfWriter(clone_from=str(d / "text.pdf"))
    writer.encrypt("secret")
    with open(d / "encrypted.pdf", "wb") as fh:
        writer.write(fh)
    return d


def _image_xrefs(pdf: fitz.Document) -> dict[int, dict]:
    out = {}
    for page in pdf:
        for img in page.get_images(full=True):
            xref, smask, w, h, bpc, cs, _, _, filt, _ = img
            out[xref] = {"page": page.number, "smask": smask, "w": w, "h": h, "cs": cs, "filter": filt}
    return out


def _red_gradient(pdf: fitz.Document, xref: int) -> tuple[float, float, float, float]:
    """Mean red of the top, bottom, left and right tenth of a stored image (_photo's red runs top to bottom)."""
    pix = fitz.Pixmap(pdf, xref)
    if pix.n != 3:
        pix = fitz.Pixmap(fitz.csRGB, pix)
    w, h = pix.width, pix.height

    def mean(xs: range, ys: range) -> float:
        vals = [pix.pixel(x, y)[0] for x in xs for y in ys]
        return sum(vals) / len(vals)

    return (
        mean(range(0, w, 7), range(0, h // 10, 3)),
        mean(range(0, w, 7), range(h - h // 10, h, 3)),
        mean(range(0, w // 10, 3), range(0, h, 7)),
        mean(range(w - w // 10, w, 3), range(0, h, 7)),
    )


RUNNER_JS = HELPERS_JS + r"""
import { compressPdf } from '/js/pdftools/ops/compress.js';
import { canvasCodec } from '/js/pdftools/ops/image-codec.js';
import { inflate } from '/js/pdftools/ops/compress-images.js';

async function compressOn(page, names, level) {
  await setFiles(page, names.map((n) => [n, 'application/pdf']));
  await waitFor(() => page.doc.querySelectorAll('.pt-file').length === names.length, 'file rows');
  const radio = await waitFor(() => page.doc.getElementById(`pt-level-${level}`), 'level radio');
  radio.click();
  const run = await waitFor(() => { const b = runButton(page); return !b.disabled && b; }, 'run enabled');
  run.click();
  await waitFor(() => !page.doc.getElementById('pt-results').hidden, 'results', 120000);
  const rows = [...page.doc.querySelectorAll('.pt-result')].map((li) => ({
    label: li.querySelector('strong').textContent,
    note: li.querySelector('.pt-result-note')?.textContent || '',
    download: Boolean(li.querySelector('a[data-output]')),
  }));
  return { rows, files: await outputs(page), zip: Boolean(page.doc.querySelector('[data-action="zip"]')), poster: Boolean(page.doc.querySelector('.pt-poster-link')) };
}

async function main() {
  const rep = {};
  const page = await openPage('/compress-pdf/');
  rep.engine = await waitFor(() => page.doc.getElementById('pt-workspace').dataset.engine, 'engine');
  rep.warningHiddenByDefault = page.doc.getElementById('pt-raster-warning') === null; // options render after the first drop
  rep.level2 = await compressOn(page, ['photos.pdf'], 2);
  rep.warningAt2 = page.doc.getElementById('pt-raster-warning').hidden;
  page.doc.getElementById('pt-reset').click();
  rep.level4 = await compressOn(page, ['photos.pdf'], 4);
  rep.warningAt4 = page.doc.getElementById('pt-raster-warning').hidden;
  page.doc.getElementById('pt-reset').click();
  rep.batch = await compressOn(page, ['photos.pdf', 'text.pdf'], 2);
  page.doc.getElementById('pt-reset').click();
  rep.text = await compressOn(page, ['text.pdf'], 3);
  page.doc.getElementById('pt-reset').click();
  rep.mixed = await compressOn(page, ['mixed.pdf'], 3);
  page.doc.getElementById('pt-reset').click();

  // Cancel mid-run, then run again: the restarted worker still works
  await setFiles(page, [['many.pdf', 'application/pdf']]);
  const run = await waitFor(() => { const b = runButton(page); return !b.disabled && b; }, 'run enabled');
  run.click();
  await sleep(450); // past the 400 ms double-click grace
  await waitFor(() => page.doc.getElementById('pt-progress').value >= 1, 'first image done', 60000);
  run.click();
  await idle(page);
  rep.cancel = { status: page.doc.getElementById('pt-status').textContent, results: resultLinks(page) };
  rep.afterCancel = await compressOn(page, ['photos.pdf'], 2).then((r) => r.files.length);
  page.doc.getElementById('pt-reset').click();

  // Main-thread fallback path: the same ops with a <canvas> codec on this (harness) page
  const direct = await compressPdf(await fixtureBytes('photos.pdf'), { level: 2, codec: canvasCodec({ offscreen: false }) });
  rep.mainThread = { before: (await fixtureBytes('photos.pdf')).length, after: direct.bytes.length, replaced: direct.replaced };

  // Chrome's DecompressionStream: a zlib stream without its Adler-32 checksum still inflates to the
  // expected length; a stream cut in the middle does not
  let seed = 7;
  const sample = new Uint8Array(30000).map(() => (seed = (seed * 1103515245 + 12345) >>> 0) >>> 24);
  const z = new Uint8Array(await new Response(new Blob([sample]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer());
  const got = await inflate(z.subarray(0, z.length - 4), sample.length);
  rep.noChecksum = got.length === sample.length && got.every((v, i) => v === sample[i]);
  rep.cutRejects = await inflate(z.subarray(0, z.length >> 1), sample.length).then(() => false, () => true);

  // Offline after load: worker (levels 1–3) and pdf.js (level 4) were started while online
  await fetch('/__test__/go-offline', { method: 'POST' });
  rep.offline2 = (await compressOn(page, ['photos.pdf'], 2)).files.length;
  page.doc.getElementById('pt-reset').click();
  rep.offline4 = (await compressOn(page, ['photos.pdf'], 4)).files.length;
  page.doc.getElementById('pt-reset').click();

  // Offline, cancel a run, run again: the fresh worker can no longer fetch pdf-lib from the network;
  // the job must then run from the cache or on this thread, not fail
  await setFiles(page, [['many.pdf', 'application/pdf']]);
  (await waitFor(() => page.doc.getElementById('pt-level-2'), 'level radio')).click();
  const run2 = await waitFor(() => { const b = runButton(page); return !b.disabled && b; }, 'run enabled');
  run2.click();
  await sleep(450);
  await waitFor(() => page.doc.getElementById('pt-progress').value >= 1, 'first image done (offline)', 60000);
  run2.click();
  await idle(page);
  rep.offlineCancel = { status: page.doc.getElementById('pt-status').textContent, results: resultLinks(page) };
  const again = await compressOn(page, ['many.pdf'], 2);
  rep.offlineAfterCancel = { files: again.files.length, notes: again.rows.map((r) => r.note), status: page.doc.getElementById('pt-status').textContent };
  return rep;
}
report(main);
"""


def _pdf(b64: str) -> fitz.Document:
    return fitz.open(stream=base64.b64decode(b64), filetype="pdf")


def test_compress_end_to_end(fx: pathlib.Path) -> None:
    # pdf-lib uncached: a worker started offline cannot load it (a phone that evicted its cache)
    rep = run_harness(DIST, fx, RUNNER_JS, timeout=300, no_store=("/vendor/pdf-lib/",))
    assert rep.get("ok"), rep.get("failure")
    assert not rep["errors"] and not rep["csp"], (rep["errors"], rep["csp"])
    assert rep["engine"] == "worker"
    photos = (fx / "photos.pdf").read_bytes()

    # Level 2: ≥ 40 % smaller, same pages, text still extractable
    (out2,) = rep["level2"]["files"]
    assert out2["name"] == "photos_compressed.pdf"
    small = base64.b64decode(out2["b64"])
    assert len(small) <= 0.6 * len(photos), (len(small), len(photos))
    doc2 = _pdf(out2["b64"])
    assert doc2.page_count == 3
    assert [f"Marker page {i}" in doc2[i - 1].get_text() for i in (1, 2, 3)] == [True, True, True]
    assert rep["level2"]["rows"][0]["note"].endswith("% smaller")
    assert rep["level2"]["poster"] and not rep["level2"]["zip"]
    assert rep["warningAt2"] is True and rep["warningAt4"] is False

    # Level 4: no text, smaller, same page sizes
    (out4,) = rep["level4"]["files"]
    doc4 = _pdf(out4["b64"])
    assert doc4.page_count == 3 and len(base64.b64decode(out4["b64"])) < len(photos)
    assert all(not p.get_text().strip() for p in doc4)
    assert [tuple(round(v) for v in p.rect) for p in doc4] == [(0, 0, round(A4.width), round(A4.height))] * 3

    # Batch: photos compressed, text-only already optimized (row without download), no ZIP for one download
    assert [r["download"] for r in rep["batch"]["rows"]] == [True, False]
    assert "optimized" in rep["batch"]["rows"][1]["note"]
    assert len(rep["batch"]["files"]) == 1 and not rep["batch"]["zip"]

    # Text-only alone: no download at all
    assert rep["text"]["files"] == [] and "optimized" in rep["text"]["rows"][0]["note"]

    # Mixed: CMYK and JPX untouched, SMask kept, EXIF-rotated JPEG keeps its stored orientation
    src = fitz.open(fx / "mixed.pdf")
    (outm,) = rep["mixed"]["files"]
    dst = _pdf(outm["b64"])
    before, after = _image_xrefs(src), _image_xrefs(dst)
    by_page = lambda imgs: {v["page"]: (k, v) for k, v in imgs.items()}
    b, a = by_page(before), by_page(after)
    for p in (0, 1):  # CMYK JPEG, JPEG 2000
        assert src.xref_stream_raw(b[p][0]) == dst.xref_stream_raw(a[p][0]), p
    assert a[2][1]["smask"] != 0 and dst.xref_stream_raw(a[2][1]["smask"]) == src.xref_stream_raw(b[2][1]["smask"])
    assert a[3][1]["w"] > a[3][1]["h"], a[3][1]  # stored 2400×1500 landscape stays landscape
    # ...and its pixels are not turned: the target size is forced, so only the content shows a rotation
    assert a[3][0] != b[3][0] or dst.xref_stream_raw(a[3][0]) != src.xref_stream_raw(b[3][0]), "EXIF JPEG was not recompressed"
    top, bottom, left, right = _red_gradient(dst, a[3][0])
    assert bottom - top > 150 and abs(left - right) < 30, (top, bottom, left, right)
    assert dst.page_count == 4

    # Cancel leaves no error and no results; the next run works
    assert rep["cancel"]["results"] == 0 and "wrong" not in rep["cancel"]["status"].lower()
    assert rep["afterCancel"] == 1

    # Main-thread codec gives the same kind of saving
    assert rep["mainThread"]["replaced"] == 3 and rep["mainThread"]["after"] <= 0.6 * rep["mainThread"]["before"]

    # Flate data without the zlib checksum
    assert rep["noChecksum"] is True and rep["cutRejects"] is True

    # Offline after load
    assert rep["offline2"] == 1 and rep["offline4"] == 1
    assert rep["offlineCancel"]["results"] == 0 and "wrong" not in rep["offlineCancel"]["status"].lower()
    assert rep["offlineAfterCancel"]["files"] == 1, rep["offlineAfterCancel"]
    assert rep["offlineAfterCancel"]["notes"][0].endswith("% smaller"), rep["offlineAfterCancel"]


DECODERS_JS = HELPERS_JS + r"""
const DECODERS = ['/vendor/pdfjs/wasm/jbig2.wasm', '/vendor/pdfjs/wasm/openjpeg.wasm'];
const requested = async () => (await fetch('/__test__/requested')).json();

async function main() {
  const rep = {};
  const page = await openPage('/compress-pdf/');
  const org = await openPage('/delete-pdf-pages/');
  await fixtureBytes('decoders.pdf');
  // Both pages fetch the pdf.js image decoders while online (no-store: each fetch reaches the server)
  const end = Date.now() + 20000;
  let got = [];
  while (Date.now() < end) {
    got = await requested();
    if (DECODERS.every((f) => got.filter((p) => p === f).length >= 2)) break;
    await sleep(100);
  }
  rep.warmed = DECODERS.map((f) => got.filter((p) => p === f).length);
  await sleep(500);
  // ...then the network goes away before any decoder is needed
  await fetch('/__test__/go-offline', { method: 'POST' });

  await setFiles(page, [['decoders.pdf', 'application/pdf']]);
  await waitFor(() => page.doc.querySelectorAll('.pt-file').length === 1, 'file rows');
  (await waitFor(() => page.doc.getElementById('pt-level-4'), 'level radio')).click();
  (await waitFor(() => { const b = runButton(page); return !b.disabled && b; }, 'run enabled')).click();
  await waitFor(() => !page.doc.getElementById('pt-results').hidden, 'results', 120000);
  rep.level4 = { files: await outputs(page), status: page.doc.getElementById('pt-status').textContent };

  // Organize thumbnails of the same file come from the same pdf.js setup
  await setFiles(org, [['decoders.pdf', 'application/pdf']]);
  rep.thumbs = [];
  for (let i = 0; i < 3; i += 1) {
    const canvas = await waitFor(() => org.doc.querySelector(`.pt-page[data-index="${i}"] canvas`), `thumbnail ${i}`);
    const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
    let sum = 0;
    for (let p = 0; p < data.length; p += 4) sum += (data[p] * 299 + data[p + 1] * 587 + data[p + 2] * 114) / 1000;
    rep.thumbs.push(sum / (data.length / 4));
  }
  return rep;
}
report(main);
"""


def _gray(page: fitz.Page, dpi: int = 50) -> tuple[int, int, bytes]:
    pix = page.get_pixmap(dpi=dpi, colorspace=fitz.csGRAY, alpha=False)
    return pix.width, pix.height, pix.samples


def _mean(samples: bytes) -> float:
    return sum(samples) / len(samples)


def test_level4_and_thumbnails_decode_ccitt_and_jpx_offline(fx: pathlib.Path) -> None:
    """pdf.js needs its wasm image decoders for CCITT/JBIG2 and JPEG 2000; without them those images
    render blank. They are fetched while the page is online, so a later offline run still has them."""
    rep = run_harness(DIST, fx, DECODERS_JS, timeout=180, no_store=("/vendor/pdfjs/wasm/",))
    assert rep.get("ok"), rep.get("failure")
    assert not rep["errors"] and not rep["csp"], (rep["errors"], rep["csp"])
    assert rep["warmed"] == [2, 2], rep["warmed"]
    src = fitz.open(fx / "decoders.pdf")
    (out,) = rep["level4"]["files"]
    dst = _pdf(out["b64"])
    assert dst.page_count == src.page_count == 3
    for n in range(3):
        w, h, a = _gray(src[n])
        w2, h2, b = _gray(dst[n])
        assert (w, h) == (w2, h2), n
        mad = sum(abs(x - y) for x, y in zip(a, b)) / len(a)
        assert mad < 12, (n, mad)
        assert _mean(b) < _mean(a) + 10 and _mean(b) < 245, (n, _mean(a), _mean(b))  # not a white page
    for n, thumb in enumerate(rep["thumbs"]):
        orig = _mean(_gray(src[n])[2])
        assert abs(thumb - orig) < 15, (n, thumb, orig)


UI_JS = HELPERS_JS + r"""
const CHECKS = __CHECKS__;

async function startRun(page, names, level) {
  await setFiles(page, names.map((n) => [n, 'application/pdf']));
  await waitFor(() => page.doc.querySelectorAll('.pt-file').length === names.length, 'file rows');
  if (level) (await waitFor(() => page.doc.getElementById(`pt-level-${level}`), 'level radio')).click();
  const run = await waitFor(() => { const b = runButton(page); return !b.disabled && b; }, 'run enabled');
  run.click();
  return run;
}

async function main() {
  const rep = {};
  const page = await openPage('/compress-pdf/');
  if (CHECKS.includes('names')) {
    // a single file that fails: the message names it, on the worker path (2) and the pdf.js path (4)
    for (const level of [2, 4]) {
      await startRun(page, ['encrypted.pdf'], level);
      await idle(page);
      rep[`encrypted${level}`] = page.doc.getElementById('pt-status').textContent;
      page.doc.getElementById('pt-reset').click();
    }
  }
  if (CHECKS.includes('level')) {
    // the level picked when the run started applies to every file of the batch
    await startRun(page, ['many.pdf', 'photos.pdf'], 2);
    page.doc.getElementById('pt-level-4').click();
    await waitFor(() => !page.doc.getElementById('pt-results').hidden, 'results', 120000);
    rep.levelBatch = (await outputs(page)).map((o) => o.name + ':' + o.b64);
    page.doc.getElementById('pt-reset').click();
    await sleep(300);
  }
  if (CHECKS.includes('aria')) {
    await setFiles(page, [['photos.pdf', 'application/pdf']]);
    await waitFor(() => page.doc.getElementById('pt-level-4'), 'level radio');
    rep.describedBy = page.doc.getElementById('pt-level-4').getAttribute('aria-describedby');
    rep.warningId = page.doc.getElementById('pt-raster-warning')?.id || null;
    page.doc.getElementById('pt-reset').click();
    await sleep(300);
  }
  if (CHECKS.includes('remove')) {
    // removing every file during a run keeps Cancel usable; afterwards Run reflects the (empty) list
    for (const [path, names] of [['/compress-pdf/', ['many.pdf', 'photos.pdf']], ['/merge-pdf/', ['many.pdf', 'photos.pdf']]]) {
      const p = path === '/compress-pdf/' ? page : await openPage(path);
      const run = await startRun(p, names, path === '/compress-pdf/' ? 2 : 0);
      for (let b; (b = p.doc.querySelector('.pt-file [data-action="remove"]'));) b.click(); // the list re-renders per click
      const r = { rowsLeft: p.doc.querySelectorAll('.pt-file').length, cancelDisabled: run.disabled, label: run.textContent };
      await idle(p);
      r.runDisabledAfter = runButton(p).disabled;
      rep[`remove ${path}`] = r;
    }
  }
  return rep;
}
report(main);
"""


def _ui(fx: pathlib.Path, *checks: str) -> dict:
    rep = run_harness(DIST, fx, UI_JS.replace("__CHECKS__", json.dumps(list(checks))), timeout=240)
    assert rep.get("ok"), rep.get("failure")
    assert not rep["errors"] and not rep["csp"], (rep["errors"], rep["csp"])
    return rep


def test_single_file_error_names_the_file(fx: pathlib.Path) -> None:
    rep = _ui(fx, "names")
    for level in (2, 4):
        status = rep[f"encrypted{level}"]
        assert status.startswith("encrypted.pdf is encrypted"), (level, status)


def test_level_change_during_a_run_applies_to_the_next_run(fx: pathlib.Path) -> None:
    rep = _ui(fx, "level")
    outs = dict(item.split(":", 1) for item in rep["levelBatch"])
    assert sorted(outs) == ["many_compressed.pdf", "photos_compressed.pdf"]
    for name, b64 in outs.items():  # level 2 keeps the text; level 4 would have rasterised it
        assert "Marker page 1" in _pdf(b64)[0].get_text(), name


def test_raster_warning_describes_level_4(fx: pathlib.Path) -> None:
    rep = _ui(fx, "aria")
    assert rep["warningId"] == "pt-raster-warning"
    assert rep["describedBy"] == "pt-raster-warning"


def test_removing_files_during_a_run_keeps_cancel(fx: pathlib.Path) -> None:
    """Compress and merge: the list's "nothing to run" must not disable the Run button while it is Cancel."""
    rep = _ui(fx, "remove")
    for path in ("/compress-pdf/", "/merge-pdf/"):
        r = rep[f"remove {path}"]
        assert r["rowsLeft"] == 0, (path, r)
        assert r["cancelDisabled"] is False, (path, r)
        assert r["runDisabledAfter"] is True, (path, r)  # the list is empty now
