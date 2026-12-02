"""Drive the real /merge-pdf/, /split-pdf/ and /delete-pdf-pages/ pages in headless Chrome and inspect the PDFs."""

from __future__ import annotations

import base64
import io
import json
import pathlib

import fitz
import pypdf
import pytest
from PIL import Image

from e2e_support import CHROME_PATH, run_harness

ROOT = pathlib.Path(__file__).resolve().parent.parent
DIST = ROOT / "dist"

HELPERS_JS = r"""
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
const fixtureCache = new Map();
async function fixtureBytes(name) {
  if (!fixtureCache.has(name)) {
    fixtureCache.set(name, new Uint8Array(await (await fetch(`/__test__/fixtures/${name}`)).arrayBuffer()));
  }
  return fixtureCache.get(name);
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
// Synchronous intake (fixtures must be cached first), so tests can drop files at an exact moment.
function setFilesNow(page, names) {
  const dt = new page.win.DataTransfer();
  for (const [name, type] of names) dt.items.add(new page.win.File([fixtureCache.get(name) || new Uint8Array()], name, { type }));
  const input = page.doc.getElementById('pt-file-input');
  input.files = dt.files;
  input.dispatchEvent(new page.win.Event('change', { bubbles: true }));
}
async function setFiles(page, names) {
  for (const [name] of names) await fixtureBytes(name);
  setFilesNow(page, names);
}
const runButton = (page) => page.doc.getElementById('pt-run');
const resultLinks = (page) => page.doc.querySelectorAll('#pt-results a[data-output]').length;
async function idle(page) {
  await waitFor(() => page.doc.getElementById('pt-progress').hidden, 'run finished', 60000);
  await sleep(300);
}
async function outputs(page) {
  const out = [];
  for (const a of page.doc.querySelectorAll('#pt-results a[data-output]')) {
    out.push({ name: a.download, b64: b64(new Uint8Array(await (await page.win.fetch(a.href)).arrayBuffer())) });
  }
  return out;
}
function report(main) {
  main()
    .then((rep) => ({ ...rep, errors, csp, ok: true }))
    .catch((err) => ({ ok: false, failure: String(err?.stack || err), errors, csp }))
    .then((rep) => fetch('/__test__/report', { method: 'POST', body: JSON.stringify(rep) }));
}
async function runAndCollect(page, expectedCount) {
  const run = await waitFor(() => { const b = page.doc.getElementById('pt-run'); return b && !b.disabled && b; }, 'run enabled');
  run.click();
  const links = await waitFor(() => {
    const l = [...page.doc.querySelectorAll('#pt-results a[data-output]')];
    return l.length === expectedCount && l;
  }, `${expectedCount} result links`, 60000);
  return outputs(page);
}
"""

RUNNER_JS = HELPERS_JS + r"""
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

  return rep;
}

report(main);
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


needs_chrome = pytest.mark.skipif(not CHROME_PATH.exists(), reason="Chrome not installed")


@pytest.fixture(scope="module")
def fx(tmp_path_factory: pytest.TempPathFactory) -> pathlib.Path:
    assert (DIST / "merge-pdf" / "index.html").exists(), "run scripts/build.py first"
    fx = tmp_path_factory.mktemp("fx")
    _pdf_with_markers(fx / "a.pdf", ["A1", "A2"])
    _pdf_with_markers(fx / "b.pdf", ["B1"])
    _pdf_with_markers(fx / "ten.pdf", [f"T{i}" for i in range(1, 11)])
    _pdf_with_markers(fx / "four.pdf", ["F1", "F2", "F3", "F4"])
    _pdf_with_markers(fx / "six.pdf", [f"S{i}" for i in range(1, 7)])
    land = fitz.open()
    land.new_page(width=842, height=595).insert_text((72, 120), "L1", fontsize=48)
    land.save(fx / "land.pdf")
    land.close()
    _jpeg(fx / "photo.jpg", 1200, 800)
    _jpeg(fx / "rot6.jpg", 800, 1200, exif_orientation=6)
    writer = pypdf.PdfWriter(clone_from=str(fx / "b.pdf"))
    writer.encrypt("secret")
    with open(fx / "encrypted.pdf", "wb") as fh:
        writer.write(fh)
    return fx


def _clean(rep: dict) -> dict:
    print(json.dumps({k: v for k, v in rep.items() if len(json.dumps(v)) < 2000}, ensure_ascii=False, indent=1))
    assert rep.get("ok"), rep.get("failure")
    assert not rep["errors"], rep["errors"]
    assert not rep["csp"], rep["csp"]
    return rep


@needs_chrome
def test_pdf_tools_end_to_end(fx: pathlib.Path) -> None:
    rep = _clean(run_harness(DIST, fx, RUNNER_JS))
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


OFFLINE_JS = HELPERS_JS + r"""
async function main() {
  const rep = {};
  for (const name of ['four.pdf', 'a.pdf', 'photo.jpg']) await fixtureBytes(name);
  const org = await openPage('/delete-pdf-pages/');
  // the page preloads everything organize needs, the pdf.js worker included; give it a moment to arrive
  const requested = async () => (await (await fetch('/__test__/requested')).json());
  const want = ['/vendor/pdf-lib/pdf-lib.esm.min.js', '/vendor/pdfjs/pdf.min.mjs', '/vendor/pdfjs/pdf.worker.min.mjs'];
  const end = Date.now() + 5000;
  let seen = [];
  while (Date.now() < end) {
    seen = await requested();
    if (want.every((w) => seen.includes(w))) break;
    await sleep(100);
  }
  rep.preloaded = want.filter((w) => seen.includes(w));
  await sleep(500);
  await fetch('/__test__/go-offline', { method: 'POST' });
  rep.offlineProbe = (await fetch('/js/pdftools/main.js', { cache: 'no-store' })).status;

  await setFiles(org, [['four.pdf', 'application/pdf']]);
  await waitFor(() => org.doc.querySelectorAll('.pt-page').length === 4 || /wrong/.test(org.doc.getElementById('pt-status').textContent), 'grid or error');
  rep.organizeStatus = org.doc.getElementById('pt-status').textContent;
  await waitFor(() => org.doc.querySelector('.pt-page canvas'), 'first thumbnail offline');
  org.doc.querySelector('.pt-page[data-index="1"] [data-action="delete"]').click();
  rep.organize = await runAndCollect(org, 1);
  return rep;
}
report(main);
"""


KEYBOARD_JS = HELPERS_JS + r"""
const focusInfo = (doc) => {
  const a = doc.activeElement;
  return {
    action: a?.dataset?.action || a?.tagName || null,
    id: a?.closest('.pt-file')?.dataset.id ?? null,
    index: a?.closest('.pt-page')?.dataset.index ?? null,
  };
};
function press(page, btn) {
  btn.focus();
  btn.click();
  return focusInfo(page.doc);
}
const labels = (node) => [...node.querySelectorAll('button')].map((b) => b.getAttribute('aria-label'));

async function main() {
  const rep = {};
  // merge list: up/down/remove keep focus on the same action of the same file
  const merge = await openPage('/merge-pdf/');
  await setFiles(merge, [['a.pdf', 'application/pdf'], ['b.pdf', 'application/pdf'], ['photo.jpg', 'image/jpeg']]);
  await waitFor(() => merge.doc.querySelectorAll('.pt-file').length === 3, 'merge rows');
  const row = (i) => merge.doc.querySelectorAll('.pt-file')[i];
  rep.mergeLabels = labels(row(1));
  const idB = row(1).dataset.id;
  rep.idB = idB;
  rep.mergeDown = press(merge, row(1).querySelector('[data-action="down"]')); // b.pdf becomes last: down disabled
  rep.mergeUp = press(merge, row(2).querySelector('[data-action="up"]'));
  rep.nextAfterRemove = row(1).dataset.id;
  rep.mergeRemove = press(merge, row(0).querySelector('[data-action="remove"]'));
  merge.frame.remove();

  // organize grid: left/rotate/delete/right keep focus on the same action of the same page
  const org = await openPage('/delete-pdf-pages/');
  await setFiles(org, [['four.pdf', 'application/pdf']]);
  await waitFor(() => org.doc.querySelectorAll('.pt-page').length === 4, 'page grid');
  const pg = (i) => org.doc.querySelector(`.pt-page[data-index="${i}"]`);
  rep.orgLabels = labels(pg(2));
  rep.orgRotate = press(org, pg(2).querySelector('[data-action="rotate"]'));
  rep.orgDelete = press(org, pg(2).querySelector('[data-action="delete"]'));
  rep.orgRestoreLabel = pg(2).querySelector('[data-action="delete"]').getAttribute('aria-label');
  rep.orgRight = press(org, pg(2).querySelector('[data-action="right"]')); // page 3 becomes last: right disabled
  rep.orgLeft = press(org, pg(1).querySelector('[data-action="left"]')); // page 2 becomes first: left disabled
  org.frame.remove();

  // split: the range error is tied to the input; text can be dropped into it
  const split = await openPage('/split-pdf/');
  await setFiles(split, [['ten.pdf', 'application/pdf']]);
  const ranges = await waitFor(() => split.doc.getElementById('pt-ranges'), 'ranges input');
  rep.progressLabel = split.doc.getElementById('pt-progress').getAttribute('aria-label');
  ranges.value = '12';
  ranges.dispatchEvent(new split.win.Event('input'));
  rep.badRange = { invalid: ranges.getAttribute('aria-invalid'), describedby: ranges.getAttribute('aria-describedby') };
  ranges.value = '1-3';
  ranges.dispatchEvent(new split.win.Event('input'));
  rep.goodRange = { invalid: ranges.getAttribute('aria-invalid'), describedby: ranges.getAttribute('aria-describedby') };
  const textDt = new split.win.DataTransfer();
  textDt.setData('text/plain', '4-6');
  const over = new split.win.DragEvent('dragover', { dataTransfer: textDt, bubbles: true, cancelable: true });
  ranges.dispatchEvent(over);
  const drop = new split.win.DragEvent('drop', { dataTransfer: textDt, bubbles: true, cancelable: true });
  ranges.dispatchEvent(drop);
  rep.textDrop = { dragoverPrevented: over.defaultPrevented, dropPrevented: drop.defaultPrevented };
  const fileDt = new split.win.DataTransfer();
  fileDt.items.add(new split.win.File([await fixtureBytes('ten.pdf')], 'ten.pdf', { type: 'application/pdf' }));
  const fileOver = new split.win.DragEvent('dragover', { dataTransfer: fileDt, bubbles: true, cancelable: true });
  split.doc.body.dispatchEvent(fileOver);
  rep.fileDragoverPrevented = fileOver.defaultPrevented;
  return rep;
}
report(main);
"""


GUARDS_JS = HELPERS_JS + r"""
const rows = (page) => page.doc.querySelectorAll('.pt-file').length;

async function main() {
  const rep = {};
  for (const name of ['a.pdf', 'b.pdf', 'four.pdf', 'six.pdf', 'ten.pdf']) await fixtureBytes(name);

  // a double-click on Run starts one run instead of starting and cancelling it
  const merge = await openPage('/merge-pdf/');
  setFilesNow(merge, [['a.pdf', 'application/pdf'], ['b.pdf', 'application/pdf']]);
  await waitFor(() => rows(merge) === 2 && !runButton(merge).disabled, 'merge rows');
  runButton(merge).click();
  runButton(merge).click();
  await idle(merge);
  rep.doubleClick = { links: resultLinks(merge), status: merge.doc.getElementById('pt-status').textContent };

  // files offered during a run are ignored; Add more and Start over are disabled while it runs
  runButton(merge).click();
  rep.duringRun = {
    addMoreDisabled: merge.doc.querySelector('[data-action="add"]').disabled,
    resetDisabled: merge.doc.getElementById('pt-reset').disabled,
  };
  setFilesNow(merge, [['four.pdf', 'application/pdf']]);
  await idle(merge);
  await sleep(500);
  rep.afterRun = {
    rows: rows(merge),
    links: resultLinks(merge),
    addMoreDisabled: merge.doc.querySelector('[data-action="add"]').disabled,
    resetDisabled: merge.doc.getElementById('pt-reset').disabled,
  };

  // a file the browser cannot read (a dropped folder) is reported; the other files are kept
  const read = merge.win.Blob.prototype.arrayBuffer;
  merge.win.File.prototype.arrayBuffer = function arrayBuffer() {
    return this.name === 'folder'
      ? Promise.reject(new merge.win.DOMException('A requested file or directory could not be found.', 'NotFoundError'))
      : read.call(this);
  };
  setFilesNow(merge, [['folder', ''], ['b.pdf', 'application/pdf']]);
  await waitFor(() => rows(merge) === 3, 'readable file added', 10000).catch(() => null);
  await sleep(300);
  rep.unreadable = { rows: rows(merge), text: merge.doc.getElementById('pt-workspace').textContent };
  merge.frame.remove();

  // two quick drops on organize: the last one wins even when the first file is slower to read
  const org = await openPage('/delete-pdf-pages/');
  const orgRead = org.win.Blob.prototype.arrayBuffer;
  org.win.File.prototype.arrayBuffer = function arrayBuffer() {
    return this.name === 'six.pdf' ? sleep(600).then(() => orgRead.call(this)) : orgRead.call(this);
  };
  setFilesNow(org, [['six.pdf', 'application/pdf']]);
  setFilesNow(org, [['four.pdf', 'application/pdf']]);
  await waitFor(() => org.doc.querySelectorAll('.pt-page').length, 'grid');
  await sleep(2000);
  rep.quickDrops = org.doc.querySelectorAll('.pt-page').length;
  return rep;
}
report(main);
"""


LAYOUT_JS = HELPERS_JS + r"""
async function main() {
  const rep = {};
  const phone = await openPage('/delete-pdf-pages/', 375, 812);
  await setFiles(phone, [['six.pdf', 'application/pdf'], ['four.pdf', 'application/pdf']]);
  await waitFor(() => phone.doc.querySelectorAll('.pt-page').length === 6, 'six pages');
  await waitFor(() => phone.doc.querySelector('.pt-page[data-index="0"] canvas'), 'first thumbnail');
  rep.phone = { scrollW: phone.doc.documentElement.scrollWidth, clientW: phone.doc.documentElement.clientWidth };
  const sizes = [...phone.doc.querySelectorAll('.pt-page-actions button')].map((b) => b.getBoundingClientRect());
  rep.minButton = Math.min(...sizes.map((r) => Math.min(r.width, r.height)));
  // the "one PDF at a time" notice survives the page grid's own status line
  rep.workspaceText = phone.doc.getElementById('pt-workspace').textContent;

  // a rotated thumbnail fits its box
  phone.doc.querySelector('.pt-page[data-index="0"] [data-action="rotate"]').click();
  await sleep(400);
  const holder = phone.doc.querySelector('.pt-page[data-index="0"] .pt-thumb');
  const canvas = await waitFor(() => holder.querySelector('canvas'), 'rotated thumbnail');
  const box = (node) => { const r = node.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom]; };
  rep.rotated = { holder: box(holder), canvas: box(canvas) };
  phone.frame.remove();

  // a landscape page turned a quarter: the right size and centred in the box
  const wide = await openPage('/delete-pdf-pages/');
  await setFiles(wide, [['land.pdf', 'application/pdf']]);
  await waitFor(() => wide.doc.querySelector('.pt-page[data-index="0"] canvas'), 'landscape thumbnail');
  wide.doc.querySelector('.pt-page[data-index="0"] [data-action="rotate"]').click();
  await sleep(400);
  rep.rotatedLandscape = {
    holder: box(wide.doc.querySelector('.pt-page[data-index="0"] .pt-thumb')),
    canvas: box(wide.doc.querySelector('.pt-page[data-index="0"] canvas')),
  };
  return rep;
}
report(main);
"""


@needs_chrome
def test_organize_works_offline_after_load(fx: pathlib.Path) -> None:
    rep = _clean(run_harness(DIST, fx, OFFLINE_JS))
    assert rep["offlineProbe"] == 503
    assert len(rep["preloaded"]) == 3, rep["preloaded"]
    (edited,) = rep["organize"]
    assert _texts(base64.b64decode(edited["b64"])) == ["F1", "F3", "F4"]


@needs_chrome
def test_keyboard_focus_labels_and_field_errors(fx: pathlib.Path) -> None:
    rep = _clean(run_harness(DIST, fx, KEYBOARD_JS))
    id_b = rep["idB"]
    assert rep["mergeLabels"] == ["Move up: b.pdf", "Move down: b.pdf", "Remove: b.pdf"]
    assert rep["mergeDown"] == {"action": "up", "id": id_b, "index": None}  # down is disabled at the end -> up
    assert rep["mergeUp"] == {"action": "up", "id": id_b, "index": None}
    assert rep["mergeRemove"] == {"action": "remove", "id": rep["nextAfterRemove"], "index": None}
    assert rep["orgLabels"] == ["Move page 3 left", "Rotate page 3 by 90°", "Delete page 3", "Move page 3 right"]
    assert rep["orgRotate"] == {"action": "rotate", "id": None, "index": "2"}
    assert rep["orgDelete"] == {"action": "delete", "id": None, "index": "2"}
    assert rep["orgRestoreLabel"] == "Restore page 3"
    assert rep["orgRight"] == {"action": "left", "id": None, "index": "2"}
    assert rep["orgLeft"] == {"action": "right", "id": None, "index": "1"}
    assert rep["progressLabel"]
    assert rep["badRange"]["invalid"] == "true"
    assert "pt-ranges-error" in (rep["badRange"]["describedby"] or "").split()
    assert rep["goodRange"]["invalid"] in (None, "false")
    assert "pt-ranges-error" not in (rep["goodRange"]["describedby"] or "").split()
    assert rep["textDrop"] == {"dragoverPrevented": False, "dropPrevented": False}
    assert rep["fileDragoverPrevented"] is True


@needs_chrome
def test_run_and_intake_guards(fx: pathlib.Path) -> None:
    rep = _clean(run_harness(DIST, fx, GUARDS_JS))
    assert rep["doubleClick"]["links"] == 1, rep["doubleClick"]
    assert rep["duringRun"] == {"addMoreDisabled": True, "resetDisabled": True}
    assert rep["afterRun"] == {"rows": 2, "links": 1, "addMoreDisabled": False, "resetDisabled": False}
    assert rep["unreadable"]["rows"] == 3, rep["unreadable"]
    assert "folder" in rep["unreadable"]["text"]
    assert rep["quickDrops"] == 4


@needs_chrome
def test_phone_layout_notices_and_rotated_thumbnails(fx: pathlib.Path) -> None:
    rep = _clean(run_harness(DIST, fx, LAYOUT_JS))
    assert rep["phone"]["scrollW"] <= rep["phone"]["clientW"], rep["phone"]
    assert rep["minButton"] >= 32, rep["minButton"]
    assert "one PDF at a time" in rep["workspaceText"]
    for key in ("rotated", "rotatedLandscape"):
        hl, ht, hr, hb = rep[key]["holder"]
        cl, ct, cr, cb = rep[key]["canvas"]
        assert cl >= hl - 1 and ct >= ht - 1 and cr <= hr + 1 and cb <= hb + 1, (key, rep[key])
