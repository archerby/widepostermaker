"""Drive the real /merge-pdf/, /split-pdf/ and /delete-pdf-pages/ pages in headless Chrome and inspect the PDFs."""

from __future__ import annotations

import base64
import io
import pathlib

import fitz
import pypdf
import pytest
from PIL import Image

from e2e_support import CHROME_PATH, run_harness

ROOT = pathlib.Path(__file__).resolve().parent.parent
DIST = ROOT / "dist"

RUNNER_JS = r"""
import { openPdf } from '/js/pdftools/core/pdf-io.js';

const errors = [];
const csp = [];
window.addEventListener('error', (e) => errors.push(`error: ${e.message}`));
window.addEventListener('unhandledrejection', (e) => errors.push(`rejection: ${e.reason?.message || e.reason}`));
document.addEventListener('securitypolicyviolation', (e) => csp.push(`${e.violatedDirective}: ${e.blockedURI}`));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, what, ms = 20000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = fn();
    if (v) return v;
    await sleep(50);
  }
  throw new Error(`timeout: ${what}`);
}
function b64(u8) {
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000));
  return btoa(s);
}
async function fixtureBytes(name) {
  return new Uint8Array(await (await fetch(`/__test__/fixtures/${name}`)).arrayBuffer());
}
async function openPage(path, width = 1100, height = 900) {
  const frame = document.createElement('iframe');
  frame.width = String(width);
  frame.height = String(height);
  // keep every frame inside the top-level viewport: IntersectionObserver (lazy thumbnails) only fires for visible frames
  frame.style.cssText = 'position:fixed;top:0;left:0;border:0;background:#fff';
  frame.src = path;
  document.body.append(frame);
  await new Promise((r) => frame.addEventListener('load', r, { once: true }));
  const win = frame.contentWindow;
  win.addEventListener('error', (e) => errors.push(`${path} error: ${e.message}`));
  win.addEventListener('unhandledrejection', (e) => errors.push(`${path} rejection: ${e.reason?.message || e.reason}`));
  win.document.addEventListener('securitypolicyviolation', (e) => csp.push(`${path} ${e.violatedDirective}: ${e.blockedURI}`));
  await waitFor(() => win.document.getElementById('pt-file-input'), `${path} input`);
  return { frame, win, doc: win.document };
}
async function setFiles(page, names) {
  const dt = new page.win.DataTransfer();
  for (const [name, type] of names) dt.items.add(new page.win.File([await fixtureBytes(name)], name, { type }));
  const input = page.doc.getElementById('pt-file-input');
  input.files = dt.files;
  input.dispatchEvent(new page.win.Event('change', { bubbles: true }));
}
async function runAndCollect(page, expectedCount) {
  const run = await waitFor(() => { const b = page.doc.getElementById('pt-run'); return b && !b.disabled && b; }, 'run enabled');
  run.click();
  const links = await waitFor(() => {
    const l = [...page.doc.querySelectorAll('#pt-results a[data-output]')];
    return l.length === expectedCount && l;
  }, `${expectedCount} result links`, 60000);
  const out = [];
  for (const a of links) {
    out.push({ name: a.download, b64: b64(new Uint8Array(await (await page.win.fetch(a.href)).arrayBuffer())) });
  }
  return out;
}

async function main() {
  const rep = {};
  // Ops-level: encrypted PDFs are refused with a clear code
  try {
    await openPdf(await fixtureBytes('encrypted.pdf'));
    rep.encrypted = 'opened';
  } catch (err) {
    rep.encrypted = err.code;
  }

  // Merge: 2 PDFs + plain JPEG + EXIF-rotated JPEG, "Same as image" page size
  const merge = await openPage('/merge-pdf/');
  await setFiles(merge, [['a.pdf', 'application/pdf'], ['b.pdf', 'application/pdf'], ['photo.jpg', 'image/jpeg'], ['rot6.jpg', 'image/jpeg']]);
  await waitFor(() => merge.doc.querySelectorAll('.pt-file').length === 4, 'merge list');
  const size = merge.doc.getElementById('pt-img-size');
  size.value = 'fit';
  size.dispatchEvent(new merge.win.Event('change'));
  // move b.pdf (row 2) above a.pdf with the ↑ button
  merge.doc.querySelectorAll('.pt-file')[1].querySelector('[data-action="up"]').click();
  rep.merge = await runAndCollect(merge, 1);

  // Split by ranges into separate files
  const split = await openPage('/split-pdf/');
  await setFiles(split, [['ten.pdf', 'application/pdf']]);
  const ranges = await waitFor(() => split.doc.getElementById('pt-ranges'), 'ranges input');
  ranges.value = '1-3, 5, 8-';
  ranges.dispatchEvent(new split.win.Event('input'));
  rep.splitRanges = await runAndCollect(split, 3);
  // bad range disables the button and shows the message
  ranges.value = '12';
  ranges.dispatchEvent(new split.win.Event('input'));
  rep.splitBadRange = {
    disabled: split.doc.getElementById('pt-run').disabled,
    message: split.doc.getElementById('pt-ranges-error').textContent,
  };

  // Split by size: limit below the whole file
  split.doc.getElementById('pt-mode-size').click();
  const mb = await waitFor(() => split.doc.getElementById('pt-size-mb'), 'size input');
  mb.value = '0.5';
  mb.dispatchEvent(new split.win.Event('input'));
  split.doc.getElementById('pt-run').click();
  await waitFor(() => split.doc.querySelectorAll('#pt-results a[data-output]').length > 1, 'size parts', 60000);
  rep.splitSize = [];
  for (const a of split.doc.querySelectorAll('#pt-results a[data-output]')) {
    rep.splitSize.push(b64(new Uint8Array(await (await split.win.fetch(a.href)).arrayBuffer())));
  }

  // Organize: delete page 2, rotate page 1, move page 4 to the front
  const org = await openPage('/delete-pdf-pages/');
  await setFiles(org, [['four.pdf', 'application/pdf']]);
  await waitFor(() => org.doc.querySelectorAll('.pt-page').length === 4, 'page grid');
  await waitFor(() => org.doc.querySelector('.pt-page canvas'), 'first thumbnail');
  org.doc.querySelector('.pt-page[data-index="1"] [data-action="delete"]').click();
  org.doc.querySelector('.pt-page[data-index="0"] [data-action="rotate"]').click();
  for (let k = 0; k < 3; k += 1) org.doc.querySelector('.pt-page[data-index="3"] [data-action="left"]').click();
  rep.organize = await runAndCollect(org, 1);

  // Phone width: no horizontal scroll on the merge page
  const phone = await openPage('/merge-pdf/', 375, 812);
  rep.phone = { scrollW: phone.doc.documentElement.scrollWidth, clientW: phone.doc.documentElement.clientWidth };

  rep.errors = errors;
  rep.csp = csp;
  rep.ok = true;
  return rep;
}

main()
  .catch((err) => ({ ok: false, failure: String(err?.stack || err), errors, csp }))
  .then((rep) => fetch('/__test__/report', { method: 'POST', body: JSON.stringify(rep) }));
"""


def _pdf_with_markers(path: pathlib.Path, labels: list[str]) -> None:
    doc = fitz.open()
    for label in labels:
        page = doc.new_page(width=595, height=842)
        page.insert_text((72, 120), label, fontsize=48)
        # noisy image so size-based splitting has something to measure
        img = Image.effect_noise((300, 300), 80).convert("RGB")  # ~100 KB per page -> several pages per 0.5 MB part
        buf = io.BytesIO()
        img.save(buf, format="JPEG", quality=92)
        page.insert_image(fitz.Rect(72, 200, 523, 651), stream=buf.getvalue())
    doc.save(path)
    doc.close()


def _jpeg(path: pathlib.Path, w: int, h: int, exif_orientation: int | None = None) -> None:
    img = Image.new("RGB", (w, h), (30, 90, 200))
    kwargs = {}
    if exif_orientation:
        exif = Image.Exif()
        exif[0x0112] = exif_orientation
        kwargs["exif"] = exif.tobytes()
    img.save(path, format="JPEG", quality=90, **kwargs)


def _texts(pdf_bytes: bytes) -> list[str]:
    doc = fitz.open(stream=pdf_bytes, filetype="pdf")
    try:
        return [p.get_text().strip() for p in doc]
    finally:
        doc.close()


@pytest.mark.skipif(not CHROME_PATH.exists(), reason="Chrome not installed")
def test_pdf_tools_end_to_end(tmp_path: pathlib.Path) -> None:
    assert (DIST / "merge-pdf" / "index.html").exists(), "run scripts/build.py first"
    fx = tmp_path / "fx"
    fx.mkdir()
    _pdf_with_markers(fx / "a.pdf", ["A1", "A2"])
    _pdf_with_markers(fx / "b.pdf", ["B1"])
    _pdf_with_markers(fx / "ten.pdf", [f"T{i}" for i in range(1, 11)])
    _pdf_with_markers(fx / "four.pdf", ["F1", "F2", "F3", "F4"])
    _jpeg(fx / "photo.jpg", 1200, 800)
    _jpeg(fx / "rot6.jpg", 800, 1200, exif_orientation=6)
    writer = pypdf.PdfWriter(clone_from=str(fx / "b.pdf"))
    writer.encrypt("secret")
    with open(fx / "encrypted.pdf", "wb") as fh:
        writer.write(fh)

    rep = run_harness(DIST, fx, RUNNER_JS)
    assert rep.get("ok"), rep.get("failure")
    assert not rep["errors"], rep["errors"]
    assert not rep["csp"], rep["csp"]
    assert rep["encrypted"] == "encrypted"

    # merge: b.pdf moved first; images at 96 dpi; EXIF 6 portrait 800x1200 stored -> displayed 1200x800
    (merged,) = rep["merge"]
    assert merged["name"] == "b_merged.pdf"
    mbytes = base64.b64decode(merged["b64"])
    assert _texts(mbytes)[:3] == ["B1", "A1", "A2"]
    reader = pypdf.PdfReader(io.BytesIO(mbytes))
    assert len(reader.pages) == 5
    sizes = [(round(float(p.mediabox.width)), round(float(p.mediabox.height))) for p in reader.pages[3:]]
    assert sizes == [(900, 600), (900, 600)], sizes

    # split by ranges
    names = [o["name"] for o in rep["splitRanges"]]
    assert names == ["ten_p1-3.pdf", "ten_p5.pdf", "ten_p8-10.pdf"]
    parts = [_texts(base64.b64decode(o["b64"])) for o in rep["splitRanges"]]
    assert parts == [["T1", "T2", "T3"], ["T5"], ["T8", "T9", "T10"]]
    assert rep["splitBadRange"]["disabled"] is True
    assert "12" in rep["splitBadRange"]["message"] and "10" in rep["splitBadRange"]["message"]

    # split by size: contiguous, every part within 0.5 MB * 0.98 unless it is a single page
    limit = int(0.5 * 1024 * 1024 * 0.98)
    seen: list[str] = []
    for b64 in rep["splitSize"]:
        data = base64.b64decode(b64)
        texts = _texts(data)
        assert len(data) <= limit or len(texts) == 1, (len(data), texts)
        seen += texts
    assert seen == [f"T{i}" for i in range(1, 11)]

    # organize: [F4, F1(rotated 90), F3]
    (edited,) = rep["organize"]
    ebytes = base64.b64decode(edited["b64"])
    assert _texts(ebytes) == ["F4", "F1", "F3"]
    rotations = [p.rotation for p in pypdf.PdfReader(io.BytesIO(ebytes)).pages]
    assert rotations == [0, 90, 0]

    assert rep["phone"]["scrollW"] <= rep["phone"]["clientW"], rep["phone"]
