# PDF tools — Stage 1 (merge, JPG→PDF, split, organize, hub) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add client-side PDF tools to widepostermaker.com — merge PDFs and images, JPG→PDF, split (ranges / every N / by size), delete-rotate-reorder pages, and a `/pdf-tools/` hub — as 25 new pages (5 pages × 5 locales).

**Architecture:** Pure, DOM-free modules (`src/js/pdftools/core/*`, `src/js/pdftools/ops/*`) do all PDF work with the already-vendored pdf-lib and are unit-tested with `node --test`; thin DOM modules (`src/js/pdftools/ui/*`) wire the page. The static site generator (`scripts/build.py`) gets two templates (`pdftool`, `hub`), a new script entry and sub-directory cache-busting. A headless-Chrome e2e test drives the real pages and checks the outputs with pypdf/PyMuPDF.

**Tech Stack:** Python 3.11 stdlib SSG, vanilla ES modules, pdf-lib 1.17.1 (MIT) and pdf.js 6.5.438 (Apache-2.0) from `src/vendor/`, Node 20 `node --test`, pytest + pypdf + PyMuPDF + Pillow, headless Chrome.

**Spec:** `docs/superpowers/specs/2026-12-02-pdf-tools-design.md`. Stage 2 (compress) gets its own plan after this stage is merged.

> **Execution note (2026-12-02):** Tasks 1–8 are implemented and were hardened after review (internal-link annotations dropped before `copyPages`, truncated PDFs rejected, split-by-size keeps one probe per part, `makeZipParts`, input validation, clearer `errEncrypted`/`oversize` strings). For Tasks 2–8 **the repository is authoritative** — do not re-transcribe those code blocks. Later tasks use the hardened APIs (see Task 14 shell: ZIP built from `makeZipParts`).

**Deviations from the spec (decided while planning, keep them):**
- The hub uses a new `hub` template, not `guide`: `templates/guide.html` hard-codes the poster-assembly SVG diagrams.
- `core/download.js` is split into `core/names.js` (file names) + download links rendered by `ui/shell.js`; `core/thumbs.js` lives in `ui/thumbs.js` (it needs the DOM).
- Reorder uses native HTML5 drag-and-drop plus ↑/↓ (←/→) buttons for touch and keyboard, not custom pointer events.
- `main.js` preloads pdf-lib (and pdf.js on the organize page) on page load, so the "works offline once loaded" claim is true.

---

## File map

Created:

| path | responsibility |
| --- | --- |
| `package.json` | `{"type": "module"}` so Node treats `src/js/**/*.js` as ES modules |
| `src/js/vendor-loaders.js` | lazy `getPdfLib()` / `getPdfJs()` shared by tiler and PDF tools |
| `src/js/pdftools/core/ranges.js` | parse `"1-3, 5, 8-"`; ranges → indices |
| `src/js/pdftools/core/split-plan.js` | `planEveryN`, `planBySize` (measure-injected search) |
| `src/js/pdftools/core/zip.js` | `crc32`, store-only `makeZip` |
| `src/js/pdftools/core/sniff.js` | file kind by magic bytes |
| `src/js/pdftools/core/names.js` | output file names |
| `src/js/pdftools/core/format.js` | `formatBytes`, `fill` (string templates) |
| `src/js/pdftools/core/pdf-io.js` | `PdfToolError`, open/new/save/copy, abort + yield helpers |
| `src/js/pdftools/ops/merge.js` | `imagePlacement`, `mergeItems` |
| `src/js/pdftools/ops/split.js` | `splitByParts`, `extractToOne`, `splitBySize` |
| `src/js/pdftools/ops/organize.js` | `organizePages` |
| `src/js/pdftools/ui/dom.js` | tiny element/field builders |
| `src/js/pdftools/ui/shell.js` | intake, run/cancel, progress, status, results, ZIP download |
| `src/js/pdftools/ui/image-prep.js` | EXIF rotation / non-JPEG-PNG → JPEG via canvas |
| `src/js/pdftools/ui/thumbs.js` | lazy page thumbnails via `pdf-reader.js` |
| `src/js/pdftools/ui/merge-ui.js`, `split-ui.js`, `organize-ui.js` | per-tool controllers |
| `src/js/pdftools/main.js` | entry: picks the controller from `data-tool` |
| `templates/pdftool.html`, `templates/hub.html` | page templates |
| `content/pages/<loc>/{pdf-tools,merge-pdf,jpg-to-pdf,split-pdf,delete-pdf-pages}.json` | 25 content pages |
| `tests/js/helpers.mjs`, `tests/js/*.test.mjs`, `tests/js/write_zip_fixture.mjs` | Node unit tests |
| `tests/test_js_units.py` | runs the Node tests from pytest + ZIP interop with Python `zipfile` |
| `tests/e2e_support.py`, `tests/test_e2e_pdftools.py` | headless-Chrome e2e for the PDF tools |

Modified: `src/js/pdf-exporter.js`, `src/js/pdf-reader.js` (use `vendor-loaders.js`), `scripts/build.py`, `scripts/check_content.py`, `content/i18n/*.json` (nav + `pdftools`), `content/pages/*/index.json` and `pdf-poster-splitter.json` (related + navLabel), `src/css/style.css`, `tests/test_build_and_seo.py`, `.github/workflows/pages.yml`.

Commands used throughout (run from `E:\pasha\repos\widepostermaker`, Bash tool):
- build: `python scripts/build.py`
- SEO/build tests: `python -m pytest -q tests/test_build_and_seo.py`
- Node tests: `node --test tests/js/*.test.mjs`
- all fast tests: `python -m pytest -q tests/test_build_and_seo.py tests/test_js_units.py`
- e2e (local only, needs Chrome at `C:\Program Files\Google\Chrome\Application\chrome.exe`): `python -m pytest -q tests/test_e2e_browser.py tests/test_e2e_pdftools.py`

Every commit message ends with the line `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

---

### Task 0: Baseline

- [ ] **Step 1: Confirm branch and green baseline**

Run:
```bash
cd /e/pasha/repos/widepostermaker && git switch pdf-tools && git status -sb | head -1
python scripts/build.py && python -m pytest -q tests/test_build_and_seo.py tests/test_e2e_browser.py
node --version
```
Expected: `## pdf-tools`, all tests pass, Node ≥ 20.19.

---

### Task 1: Node test harness + shared vendor loaders

**Files:**
- Create: `package.json`, `src/js/vendor-loaders.js`, `tests/js/helpers.mjs`, `tests/js/vendor.test.mjs`, `tests/test_js_units.py`
- Modify: `src/js/pdf-exporter.js:7-14`, `src/js/pdf-reader.js:7-20`

- [ ] **Step 1: Create `package.json`**

```json
{
  "private": true,
  "type": "module",
  "description": "Not a Node package: marks src/js and tests/js as ES modules for node --test.",
  "scripts": {
    "test:js": "node --test tests/js/"
  }
}
```

- [ ] **Step 2: Write the failing Node test** — `tests/js/vendor.test.mjs`

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { getPdfLib } from '../../src/js/vendor-loaders.js';

test('getPdfLib loads the vendored pdf-lib once', async () => {
  const a = await getPdfLib();
  const b = await getPdfLib();
  assert.equal(a, b);
  assert.equal(typeof a.PDFDocument.create, 'function');
  assert.equal(typeof a.degrees, 'function');
});
```

- [ ] **Step 3: Write the pytest wrapper** — `tests/test_js_units.py`

```python
"""Run the Node unit tests (tests/js/*.test.mjs) and check ZIP interop with Python's zipfile."""

from __future__ import annotations

import pathlib
import shutil
import subprocess
import zipfile

import pytest

ROOT = pathlib.Path(__file__).resolve().parent.parent
NODE = shutil.which("node")
pytestmark = pytest.mark.skipif(NODE is None, reason="node is not installed")


def test_node_unit_tests_pass() -> None:
    files = sorted(str(p.relative_to(ROOT)) for p in (ROOT / "tests" / "js").glob("*.test.mjs"))
    assert files, "no tests/js/*.test.mjs found"
    proc = subprocess.run(
        [NODE, "--test", *files], cwd=ROOT, capture_output=True, text=True, encoding="utf-8", errors="replace"
    )
    assert proc.returncode == 0, proc.stdout[-6000:] + proc.stderr[-3000:]
```

- [ ] **Step 4: Run to see it fail**

Run: `node --test tests/js/vendor.test.mjs`
Expected: FAIL — `Cannot find module .../src/js/vendor-loaders.js`.

- [ ] **Step 5: Create `src/js/vendor-loaders.js`**

```js
/**
 * Lazy loaders for the self-hosted vendor libraries: pdf-lib (MIT) and pdf.js (Apache-2.0).
 * Shared by the poster tiler and the PDF tools so each library is fetched once per page.
 */

let pdfLibPromise = null;
let pdfJsPromise = null;

export function getPdfLib() {
  if (!pdfLibPromise) {
    pdfLibPromise = import('../vendor/pdf-lib/pdf-lib.esm.min.js');
  }
  return pdfLibPromise;
}

export function getPdfJs() {
  if (!pdfJsPromise) {
    pdfJsPromise = import('../vendor/pdfjs/pdf.min.mjs').then((mod) => {
      mod.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdfjs/pdf.worker.min.mjs', import.meta.url).href;
      return mod;
    });
  }
  return pdfJsPromise;
}
```

- [ ] **Step 6: Point the tiler at it**

In `src/js/pdf-exporter.js` replace lines 7–14 (the `let pdfLibPromise` + `async function getPdfLib()` block) with nothing, and add to the imports at the top:
```js
import { getPdfLib } from './vendor-loaders.js';
```
In `src/js/pdf-reader.js` replace lines 7–20 (the `let pdfjsPromise` + `async function getPdfJs()` block) with nothing, and add after the existing import:
```js
import { getPdfJs } from './vendor-loaders.js';
```
Both files keep calling `await getPdfLib()` / `await getPdfJs()` unchanged.

- [ ] **Step 7: Run Node + existing tests**

Run:
```bash
node --test tests/js/vendor.test.mjs && python scripts/build.py && python -m pytest -q tests/test_js_units.py tests/test_build_and_seo.py tests/test_e2e_browser.py
```
Expected: all pass (the tiler e2e proves the refactor did not change behaviour). If `test_build_script_runs_and_emits_required_files` complains, add `"js/vendor-loaders.js"` to its `required` list.

- [ ] **Step 8: Commit**

```bash
git add package.json src/js/vendor-loaders.js src/js/pdf-exporter.js src/js/pdf-reader.js tests/js/vendor.test.mjs tests/test_js_units.py tests/test_build_and_seo.py
git commit -m "refactor: shared vendor-loaders.js; node --test harness for pure JS modules"
```

---

### Task 2: Page-range parser

**Files:**
- Create: `src/js/pdftools/core/ranges.js`, `tests/js/ranges.test.mjs`

- [ ] **Step 1: Write the failing test** — `tests/js/ranges.test.mjs`

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseRanges, rangesToIndices } from '../../src/js/pdftools/core/ranges.js';

test('parses pages, ranges and open ends', () => {
  assert.deepEqual(parseRanges('1-3, 5, 8-', 10), {
    ok: true,
    ranges: [{ start: 1, end: 3 }, { start: 5, end: 5 }, { start: 8, end: 10 }],
  });
});

test('accepts en/em dashes and extra spaces', () => {
  assert.deepEqual(parseRanges(' 2 – 4 ,6—6', 9).ranges, [{ start: 2, end: 4 }, { start: 6, end: 6 }]);
});

test('reports the offending token', () => {
  assert.deepEqual(parseRanges('', 5), { ok: false, code: 'empty', token: '' });
  assert.deepEqual(parseRanges(' , ', 5), { ok: false, code: 'empty', token: '' });
  assert.deepEqual(parseRanges('1, a', 5), { ok: false, code: 'syntax', token: 'a' });
  assert.deepEqual(parseRanges('1-2-3', 5), { ok: false, code: 'syntax', token: '1-2-3' });
  assert.deepEqual(parseRanges('-4', 5), { ok: false, code: 'syntax', token: '-4' });
  assert.deepEqual(parseRanges('0-3', 5), { ok: false, code: 'zero', token: '0-3' });
  assert.deepEqual(parseRanges('5-2', 5), { ok: false, code: 'reversed', token: '5-2' });
  assert.deepEqual(parseRanges('12', 10), { ok: false, code: 'outOfRange', token: '12' });
  assert.deepEqual(parseRanges('8-', 5), { ok: false, code: 'outOfRange', token: '8-' });
  assert.deepEqual(parseRanges('3-9', 5), { ok: false, code: 'outOfRange', token: '3-9' });
});

test('rangesToIndices expands to 0-based indices in order, keeping duplicates', () => {
  assert.deepEqual(rangesToIndices([{ start: 3, end: 4 }, { start: 1, end: 1 }, { start: 3, end: 3 }]), [2, 3, 0, 2]);
});
```

- [ ] **Step 2: Run to see it fail**

Run: `node --test tests/js/ranges.test.mjs`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement** — `src/js/pdftools/core/ranges.js`

```js
/**
 * Page-range parsing for the split tool. Pages are 1-based and inclusive.
 * parseRanges("1-3, 5, 8-", 10) -> { ok: true, ranges: [{start:1,end:3},{start:5,end:5},{start:8,end:10}] }
 * On error: { ok: false, code, token } with code in
 * 'empty' | 'syntax' | 'zero' | 'reversed' | 'outOfRange'.
 */

const TOKEN_RE = /^(\d+)(?:\s*(-)\s*(\d*))?$/;

export function parseRanges(text, pageCount) {
  const tokens = String(text ?? '')
    .replace(/[\u2013\u2014]/g, '-')
    .split(',')
    .map((t) => t.trim())
    .filter((t) => t.length > 0);
  if (tokens.length === 0) return { ok: false, code: 'empty', token: '' };

  const ranges = [];
  for (const token of tokens) {
    const m = TOKEN_RE.exec(token);
    if (!m) return { ok: false, code: 'syntax', token };
    const start = Number(m[1]);
    const end = m[2] ? (m[3] === '' ? pageCount : Number(m[3])) : start;
    if (start === 0 || end === 0) return { ok: false, code: 'zero', token };
    if (start > pageCount) return { ok: false, code: 'outOfRange', token };
    if (end < start) return { ok: false, code: 'reversed', token };
    if (end > pageCount) return { ok: false, code: 'outOfRange', token };
    ranges.push({ start, end });
  }
  return { ok: true, ranges };
}

export function rangesToIndices(ranges) {
  const out = [];
  for (const { start, end } of ranges) {
    for (let p = start; p <= end; p += 1) out.push(p - 1);
  }
  return out;
}
```

- [ ] **Step 4: Run to see it pass**

Run: `node --test tests/js/ranges.test.mjs`
Expected: 4 tests pass. (`8-` with 5 pages → `start > pageCount` → `outOfRange` before the reversed check.)

- [ ] **Step 5: Commit**

```bash
git add src/js/pdftools/core/ranges.js tests/js/ranges.test.mjs
git commit -m "feat(pdftools): page-range parser"
```

---

### Task 3: ZIP writer

**Files:**
- Create: `src/js/pdftools/core/zip.js`, `tests/js/zip.test.mjs`, `tests/js/write_zip_fixture.mjs`
- Modify: `tests/test_js_units.py`

- [ ] **Step 1: Write the failing tests**

`tests/js/zip.test.mjs`:
```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { crc32, makeZip } from '../../src/js/pdftools/core/zip.js';

test('crc32 matches the standard check value', () => {
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
  assert.equal(crc32(new Uint8Array(0)), 0);
});

test('makeZip writes local headers, central directory and end record', () => {
  const zip = makeZip([{ name: 'a.pdf', bytes: new Uint8Array([1, 2, 3]) }], new Date(2026, 11, 2, 10, 30, 0));
  const dv = new DataView(zip.buffer);
  assert.equal(dv.getUint32(0, true), 0x04034b50);
  const eocd = zip.length - 22;
  assert.equal(dv.getUint32(eocd, true), 0x06054b50);
  assert.equal(dv.getUint16(eocd + 10, true), 1);
  const cdOffset = dv.getUint32(eocd + 16, true);
  assert.equal(dv.getUint32(cdOffset, true), 0x02014b50);
  assert.equal(zip.length, 30 + 5 + 3 + 46 + 5 + 22);
});

test('makeZip rejects duplicate names', () => {
  assert.throws(() => makeZip([{ name: 'x', bytes: new Uint8Array(1) }, { name: 'x', bytes: new Uint8Array(1) }]), /duplicate/);
});
```

`tests/js/write_zip_fixture.mjs` (CLI used by pytest):
```js
import { writeFileSync } from 'node:fs';
import { makeZip } from '../../src/js/pdftools/core/zip.js';

const big = new Uint8Array(1024);
for (let i = 0; i < big.length; i += 1) big[i] = i % 256;
const zip = makeZip([
  { name: 'a.pdf', bytes: new TextEncoder().encode('%PDF-1.7 hello') },
  { name: 'пример_p1-3.pdf', bytes: big },
  { name: 'empty.txt', bytes: new Uint8Array(0) },
]);
writeFileSync(process.argv[2], zip);
```

Append to `tests/test_js_units.py`:
```python
def test_zip_writer_interop_with_python(tmp_path: pathlib.Path) -> None:
    out = tmp_path / "t.zip"
    proc = subprocess.run(
        [NODE, "tests/js/write_zip_fixture.mjs", str(out)], cwd=ROOT, capture_output=True, text=True, encoding="utf-8", errors="replace"
    )
    assert proc.returncode == 0, proc.stderr
    with zipfile.ZipFile(out) as zf:
        assert zf.testzip() is None
        assert zf.namelist() == ["a.pdf", "пример_p1-3.pdf", "empty.txt"]
        assert zf.read("a.pdf") == b"%PDF-1.7 hello"
        assert zf.read("пример_p1-3.pdf") == bytes(i % 256 for i in range(1024))
        assert zf.read("empty.txt") == b""
```

- [ ] **Step 2: Run to see it fail**

Run: `node --test tests/js/zip.test.mjs`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement** — `src/js/pdftools/core/zip.js`

```js
/**
 * Minimal store-only ZIP writer (no compression): PDFs are already compressed,
 * so a stored archive is almost as small and needs no extra dependency.
 * Names are UTF-8 (general purpose flag bit 11).
 */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function dosDateTime(date) {
  const year = Math.min(2107, Math.max(1980, date.getFullYear()));
  return {
    time: (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2),
    day: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
  };
}

/**
 * @param {{ name: string, bytes: Uint8Array }[]} entries  names must be unique
 * @param {Date} [date]
 * @returns {Uint8Array}
 */
export function makeZip(entries, date = new Date()) {
  if (entries.length > 0xffff) throw new Error('zip: too many entries');
  const seen = new Set();
  const enc = new TextEncoder();
  const { time, day } = dosDateTime(date);
  const parts = [];
  const centrals = [];
  let offset = 0;

  for (const { name, bytes } of entries) {
    if (seen.has(name)) throw new Error(`zip: duplicate name ${name}`);
    seen.add(name);
    const nameBytes = enc.encode(name);
    const crc = crc32(bytes);

    const local = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true);
    lv.setUint16(8, 0, true);
    lv.setUint16(10, time, true);
    lv.setUint16(12, day, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, bytes.length, true);
    lv.setUint32(22, bytes.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    local.set(nameBytes, 30);

    const central = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, time, true);
    cv.setUint16(14, day, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, bytes.length, true);
    cv.setUint32(24, bytes.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    central.set(nameBytes, 46);

    parts.push(local, bytes);
    centrals.push(central);
    offset += local.length + bytes.length;
    if (offset > 0xffffffff) throw new Error('zip: archive larger than 4 GB');
  }

  const centralSize = centrals.reduce((n, c) => n + c.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);

  const out = new Uint8Array(offset + centralSize + end.length);
  let pos = 0;
  for (const part of [...parts, ...centrals, end]) {
    out.set(part, pos);
    pos += part.length;
  }
  return out;
}
```

- [ ] **Step 4: Run to see it pass**

Run: `node --test tests/js/zip.test.mjs && python -m pytest -q tests/test_js_units.py`
Expected: all pass, including `test_zip_writer_interop_with_python`.

- [ ] **Step 5: Commit**

```bash
git add src/js/pdftools/core/zip.js tests/js/zip.test.mjs tests/js/write_zip_fixture.mjs tests/test_js_units.py
git commit -m "feat(pdftools): store-only ZIP writer with Python interop test"
```

---

### Task 4: Split planners

**Files:**
- Create: `src/js/pdftools/core/split-plan.js`, `tests/js/split-plan.test.mjs`

- [ ] **Step 1: Write the failing test** — `tests/js/split-plan.test.mjs`

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { planEveryN, planBySize } from '../../src/js/pdftools/core/split-plan.js';

test('planEveryN covers all pages, last part shorter', () => {
  assert.deepEqual(planEveryN(7, 3), [{ start: 1, end: 3 }, { start: 4, end: 6 }, { start: 7, end: 7 }]);
  assert.deepEqual(planEveryN(2, 1), [{ start: 1, end: 1 }, { start: 2, end: 2 }]);
  assert.deepEqual(planEveryN(3, 0), [{ start: 1, end: 1 }, { start: 2, end: 2 }, { start: 3, end: 3 }]);
});

function fakeMeasure(pageSizes, overhead = 100) {
  const calls = { n: 0 };
  const measure = async (s, e) => {
    calls.n += 1;
    let size = overhead;
    for (let p = s; p <= e; p += 1) size += pageSizes[p - 1];
    return size;
  };
  return { measure, calls };
}

test('planBySize packs the longest fitting runs', async () => {
  const { measure } = fakeMeasure(Array(12).fill(10));
  assert.deepEqual(await planBySize(12, 150, measure), [
    { start: 1, end: 5, oversize: false },
    { start: 6, end: 10, oversize: false },
    { start: 11, end: 12, oversize: false },
  ]);
});

test('planBySize isolates a page larger than the limit', async () => {
  const { measure } = fakeMeasure([10, 10, 1000, 10, 10]);
  assert.deepEqual(await planBySize(5, 150, measure), [
    { start: 1, end: 2, oversize: false },
    { start: 3, end: 3, oversize: true },
    { start: 4, end: 5, oversize: false },
  ]);
});

test('planBySize returns one part when everything fits, with few measurements', async () => {
  const { measure, calls } = fakeMeasure(Array(1000).fill(1));
  assert.deepEqual(await planBySize(1000, 1e9, measure), [{ start: 1, end: 1000, oversize: false }]);
  assert.ok(calls.n <= 13, `too many measurements: ${calls.n}`);
});

test('planBySize measurement count is logarithmic per part', async () => {
  const { measure, calls } = fakeMeasure(Array(1000).fill(10));
  const parts = await planBySize(1000, 100 + 10 * 100, measure);
  assert.equal(parts.length, 10);
  assert.ok(parts.every((p) => p.end - p.start + 1 === 100));
  assert.ok(calls.n <= 200, `too many measurements: ${calls.n}`);
});

test('planBySize reports progress per part', async () => {
  const { measure } = fakeMeasure(Array(6).fill(10));
  const seen = [];
  await planBySize(6, 130, measure, { onProgress: (done, total) => seen.push([done, total]) });
  assert.deepEqual(seen, [[3, 6], [6, 6]]);
});
```

- [ ] **Step 2: Run to see it fail**

Run: `node --test tests/js/split-plan.test.mjs`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement** — `src/js/pdftools/core/split-plan.js`

```js
/**
 * Split planners. Parts are { start, end } with 1-based inclusive page numbers.
 */

export function planEveryN(pageCount, n) {
  const size = Math.max(1, Math.floor(Number(n) || 1));
  const parts = [];
  for (let s = 1; s <= pageCount; s += size) parts.push({ start: s, end: Math.min(pageCount, s + size - 1) });
  return parts;
}

/**
 * Longest runs whose saved size stays within `limit` bytes.
 * `measure(start, end)` resolves to the byte size of a PDF with those pages; it must grow with `end`.
 * Shared resources (fonts, images) are copied into every part, so sizes cannot be summed per page:
 * for each part we double the run until it no longer fits, then binary-search the boundary.
 * A single page larger than the limit becomes its own part with oversize: true.
 */
export async function planBySize(pageCount, limit, measure, { onProgress } = {}) {
  const parts = [];
  let s = 1;
  while (s <= pageCount) {
    if ((await measure(s, s)) > limit) {
      parts.push({ start: s, end: s, oversize: true });
      s += 1;
      onProgress?.(s - 1, pageCount);
      continue;
    }
    let good = s;
    let bad = null;
    let len = 1;
    while (bad === null) {
      const next = Math.min(pageCount, s + len * 2 - 1);
      if (next === good) break;
      if ((await measure(s, next)) <= limit) {
        good = next;
        len *= 2;
      } else {
        bad = next;
      }
    }
    if (bad !== null) {
      while (bad - good > 1) {
        const mid = Math.floor((good + bad) / 2);
        if ((await measure(s, mid)) <= limit) good = mid;
        else bad = mid;
      }
    }
    parts.push({ start: s, end: good, oversize: false });
    s = good + 1;
    onProgress?.(good, pageCount);
  }
  return parts;
}
```

- [ ] **Step 4: Run to see it pass**

Run: `node --test tests/js/split-plan.test.mjs`
Expected: 6 tests pass. (Progress test: limit 130 = 100 + 3 pages → parts 1–3, 4–6.)

- [ ] **Step 5: Commit**

```bash
git add src/js/pdftools/core/split-plan.js tests/js/split-plan.test.mjs
git commit -m "feat(pdftools): every-N and by-size split planners"
```

---

### Task 5: Small pure helpers — sniff, names, format

**Files:**
- Create: `src/js/pdftools/core/sniff.js`, `src/js/pdftools/core/names.js`, `src/js/pdftools/core/format.js`, `tests/js/helpers-pure.test.mjs`

- [ ] **Step 1: Write the failing test** — `tests/js/helpers-pure.test.mjs`

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { sniffKind } from '../../src/js/pdftools/core/sniff.js';
import { baseName, outName, uniqueNames } from '../../src/js/pdftools/core/names.js';
import { formatBytes, fill } from '../../src/js/pdftools/core/format.js';

const u8 = (...xs) => new Uint8Array(xs);
const ascii = (s) => new TextEncoder().encode(s);

test('sniffKind by magic bytes, falling back to image MIME', () => {
  assert.equal(sniffKind(ascii('%PDF-1.7\n...'), ''), 'pdf');
  assert.equal(sniffKind(new Uint8Array([...ascii('\n\n junk '), ...ascii('%PDF-1.4')]), ''), 'pdf');
  assert.equal(sniffKind(u8(0xff, 0xd8, 0xff, 0xe0), ''), 'jpg');
  assert.equal(sniffKind(u8(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a), ''), 'png');
  assert.equal(sniffKind(ascii('RIFF0000WEBPVP8 '), ''), 'image');
  assert.equal(sniffKind(ascii('GIF89a'), 'image/gif'), 'image');
  assert.equal(sniffKind(ascii('hello'), 'text/plain'), null);
  assert.equal(sniffKind(ascii('hello'), ''), null);
});

test('file names', () => {
  assert.equal(baseName('Report 2026.PDF'), 'Report 2026');
  assert.equal(baseName('a/b:c*?.pdf'), 'a_b_c__');
  assert.equal(baseName(''), 'document');
  assert.equal(baseName('план.pdf'), 'план');
  assert.equal(outName('doc', 'p1-3'), 'doc_p1-3.pdf');
  assert.deepEqual(uniqueNames(['a.pdf', 'b.pdf', 'a.pdf', 'a.pdf']), ['a.pdf', 'b.pdf', 'a(2).pdf', 'a(3).pdf']);
});

test('formatBytes and fill', () => {
  assert.equal(formatBytes(512, 'en'), '512 B');
  assert.equal(formatBytes(1536, 'en'), '1.5 KB');
  assert.equal(formatBytes(5 * 1024 * 1024, 'en'), '5 MB');
  assert.equal(formatBytes(1536, 'de'), '1,5 KB');
  assert.equal(fill('Pages {start}–{end}', { start: 1, end: 3 }), 'Pages 1–3');
  assert.equal(fill('{missing} stays', {}), '{missing} stays');
});
```

- [ ] **Step 2: Run to see it fail**

Run: `node --test tests/js/helpers-pure.test.mjs`
Expected: FAIL — modules not found.

- [ ] **Step 3: Implement the three modules**

`src/js/pdftools/core/sniff.js`:
```js
/** File kind by magic bytes: 'pdf' | 'jpg' | 'png' | 'image' (other browser-decodable image) | null. */
export function sniffKind(bytes, mime = '') {
  const b = bytes;
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg';
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'png';
  if (
    b.length >= 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 &&
    b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50
  ) return 'image';
  const head = Math.min(b.length - 4, 1024);
  for (let i = 0; i < head; i += 1) {
    if (b[i] === 0x25 && b[i + 1] === 0x50 && b[i + 2] === 0x44 && b[i + 3] === 0x46 && b[i + 4] === 0x2d) return 'pdf';
  }
  return String(mime).startsWith('image/') ? 'image' : null;
}
```

`src/js/pdftools/core/names.js`:
```js
/** Output file names. */
const BAD_CHARS = /[\\/:*?"<>|\u0000-\u001f]/g;

export function baseName(fileName) {
  const stem = String(fileName || '').replace(/\.[a-z0-9]{1,5}$/i, '');
  const clean = stem.replace(BAD_CHARS, '_').trim();
  return clean || 'document';
}

export function outName(base, suffix) {
  return `${base}_${suffix}.pdf`;
}

export function uniqueNames(names) {
  const seen = new Map();
  return names.map((name) => {
    const count = (seen.get(name) || 0) + 1;
    seen.set(name, count);
    return count === 1 ? name : name.replace(/(\.[a-z0-9]+)?$/i, `(${count})$1`);
  });
}
```

`src/js/pdftools/core/format.js`:
```js
/** Human-readable sizes and {placeholder} templates. */
export function formatBytes(n, lang = 'en') {
  const nf = new Intl.NumberFormat(lang, { maximumFractionDigits: 1 });
  if (n < 1024) return `${nf.format(n)} B`;
  if (n < 1024 * 1024) return `${nf.format(n / 1024)} KB`;
  return `${nf.format(n / (1024 * 1024))} MB`;
}

export function fill(template, vars = {}) {
  return String(template).replace(/\{(\w+)\}/g, (m, key) => (key in vars ? String(vars[key]) : m));
}
```

- [ ] **Step 4: Run to see it pass**

Run: `node --test tests/js/helpers-pure.test.mjs`
Expected: 3 tests pass.

- [ ] **Step 5: Commit**

```bash
git add src/js/pdftools/core/sniff.js src/js/pdftools/core/names.js src/js/pdftools/core/format.js tests/js/helpers-pure.test.mjs
git commit -m "feat(pdftools): file sniffing, output names, byte formatting"
```

---

### Task 6: PDF I/O + merge operation

**Files:**
- Create: `src/js/pdftools/core/pdf-io.js`, `src/js/pdftools/ops/merge.js`, `tests/js/helpers.mjs`, `tests/js/merge.test.mjs`

- [ ] **Step 1: Write test helpers** — `tests/js/helpers.mjs`

```js
/** Fixtures built in Node: PDFs with distinct page widths (page order marker) and tiny PNGs. */
import { deflateSync } from 'node:zlib';
import { getPdfLib } from '../../src/js/vendor-loaders.js';
import { crc32 } from '../../src/js/pdftools/core/zip.js';

export async function makePdf(widths, { height = 400, content = false } = {}) {
  const { PDFDocument, rgb } = await getPdfLib();
  const doc = await PDFDocument.create();
  widths.forEach((w, i) => {
    const page = doc.addPage([w, height]);
    if (content) {
      for (let k = 0; k < 40; k += 1) {
        page.drawRectangle({ x: (k * 7 + i) % w, y: (k * 11) % height, width: 5, height: 5, color: rgb((k % 10) / 10, (i % 10) / 10, 0.5) });
      }
    }
  });
  return doc.save();
}

export async function pageWidths(bytes) {
  const { PDFDocument } = await getPdfLib();
  const doc = await PDFDocument.load(bytes);
  return doc.getPages().map((p) => Math.round(p.getWidth() * 100) / 100);
}

export async function pageRotations(bytes) {
  const { PDFDocument } = await getPdfLib();
  const doc = await PDFDocument.load(bytes);
  return doc.getPages().map((p) => p.getRotation().angle);
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const typed = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(new Uint8Array(typed)));
  return Buffer.concat([len, typed, crc]);
}

export function makePng(w, h) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const stride = w * 3 + 1;
  const raw = Buffer.alloc(stride * h);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) raw.set([200, 30, 30], y * stride + 1 + x * 3);
  }
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return new Uint8Array(Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', deflateSync(raw)), pngChunk('IEND', Buffer.alloc(0))]));
}
```

- [ ] **Step 2: Write the failing test** — `tests/js/merge.test.mjs`

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { makePdf, makePng, pageWidths } from './helpers.mjs';
import { openPdf, PdfToolError } from '../../src/js/pdftools/core/pdf-io.js';
import { imagePlacement, mergeItems } from '../../src/js/pdftools/ops/merge.js';

test('openPdf rejects garbage as corrupt', async () => {
  await assert.rejects(openPdf(new TextEncoder().encode('%PDF-1.7 not really')), (err) => err instanceof PdfToolError && err.code === 'corrupt');
});

test('imagePlacement: fit-to-image is 96 dpi plus margins', () => {
  const pl = imagePlacement(1200, 800, { pageSize: 'fit', marginMm: 0 });
  assert.deepEqual([pl.pageW, pl.pageH, pl.x, pl.y, pl.w, pl.h], [900, 600, 0, 0, 900, 600]);
  const m = imagePlacement(100, 100, { pageSize: 'fit', marginMm: 10 });
  assert.ok(Math.abs(m.pageW - (75 + 2 * 28.3465)) < 0.01 && Math.abs(m.x - 28.3465) < 0.01);
});

test('imagePlacement: A4 auto orientation fits and centers', () => {
  const pl = imagePlacement(3000, 2000, { pageSize: 'a4', orientation: 'auto', marginMm: 0 });
  assert.deepEqual([pl.pageW, pl.pageH], [841.89, 595.28]);
  assert.ok(Math.abs(pl.w - 841.89) < 0.01 && pl.h <= 595.28 && Math.abs(pl.y - (595.28 - pl.h) / 2) < 0.01);
  const p = imagePlacement(3000, 2000, { pageSize: 'letter', orientation: 'portrait', marginMm: 10 });
  assert.deepEqual([p.pageW, p.pageH], [612, 792]);
  assert.ok(p.w <= 612 - 2 * 28.3465 + 0.01);
});

test('mergeItems keeps list order across PDFs and images', async () => {
  const a = await makePdf([201, 202, 203]);
  const b = await makePdf([301, 302]);
  const progress = [];
  const out = await mergeItems(
    [
      { kind: 'pdf', bytes: a, name: 'a.pdf' },
      { kind: 'png', bytes: makePng(4, 2), name: 'x.png' },
      { kind: 'pdf', bytes: b, name: 'b.pdf' },
    ],
    { pageSize: 'fit', onProgress: (d, t) => progress.push([d, t]) },
  );
  assert.deepEqual(await pageWidths(out), [201, 202, 203, 3, 301, 302]);
  assert.deepEqual(progress, [[1, 3], [2, 3], [3, 3]]);
});

test('mergeItems tags errors with the file name', async () => {
  await assert.rejects(
    mergeItems([{ kind: 'pdf', bytes: new TextEncoder().encode('%PDF-1.7 broken'), name: 'bad.pdf' }]),
    (err) => err.code === 'corrupt' && err.fileName === 'bad.pdf',
  );
  await assert.rejects(
    mergeItems([{ kind: 'png', bytes: new Uint8Array([1, 2, 3]), name: 'bad.png' }]),
    (err) => err.code === 'badImage' && err.fileName === 'bad.png',
  );
});

test('mergeItems stops when aborted', async () => {
  const ctrl = new AbortController();
  ctrl.abort();
  await assert.rejects(mergeItems([{ kind: 'pdf', bytes: await makePdf([100]), name: 'a.pdf' }], { signal: ctrl.signal }), (err) => err.code === 'aborted');
});
```

- [ ] **Step 3: Run to see it fail**

Run: `node --test tests/js/merge.test.mjs`
Expected: FAIL — modules not found.

- [ ] **Step 4: Implement** `src/js/pdftools/core/pdf-io.js`

```js
/** pdf-lib wrappers shared by the PDF tools. DOM-free: runs in the page, a worker or Node. */
import { getPdfLib } from '../../vendor-loaders.js';

export class PdfToolError extends Error {
  constructor(code, detail = '') {
    super(detail ? `${code}: ${detail}` : code);
    this.name = 'PdfToolError';
    this.code = code; // 'encrypted' | 'corrupt' | 'unsupported' | 'badImage' | 'aborted' | 'noPages'
    this.fileName = '';
  }
}

export async function openPdf(bytes) {
  const { PDFDocument } = await getPdfLib();
  let doc;
  try {
    doc = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
  } catch (err) {
    throw new PdfToolError('corrupt', err?.message || String(err));
  }
  if (doc.isEncrypted) throw new PdfToolError('encrypted');
  let count = 0;
  try {
    count = doc.getPageCount(); // pdf-lib parses leniently; a missing catalog throws here
  } catch (err) {
    throw new PdfToolError('corrupt', err?.message || String(err));
  }
  if (count === 0) throw new PdfToolError('corrupt', 'no pages');
  return doc;
}

export async function newPdf() {
  const { PDFDocument } = await getPdfLib();
  const doc = await PDFDocument.create();
  doc.setProducer('WidePosterMaker (widepostermaker.com)');
  doc.setCreator('WidePosterMaker');
  return doc;
}

export function savePdf(doc) {
  return doc.save({ useObjectStreams: true });
}

export async function copyIntoNew(src, indices) {
  const out = await newPdf();
  const pages = await out.copyPages(src, indices);
  for (const page of pages) out.addPage(page);
  return out;
}

export function yieldToUi() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

export function checkAbort(signal) {
  if (signal?.aborted) throw new PdfToolError('aborted');
}
```

- [ ] **Step 5: Implement** `src/js/pdftools/ops/merge.js`

```js
/** Merge PDFs and images (JPEG/PNG bytes) into one PDF, in list order. */
import { PdfToolError, openPdf, newPdf, savePdf, yieldToUi, checkAbort } from '../core/pdf-io.js';

const PT_PER_MM = 72 / 25.4;
const PAGE_SIZES = { a4: [595.28, 841.89], letter: [612, 792] };
export const PX_TO_PT = 0.75; // 96 dpi

/** Page box and image rectangle (PDF points) for one image of imgW×imgH pixels. */
export function imagePlacement(imgW, imgH, { pageSize = 'fit', orientation = 'auto', marginMm = 0 } = {}) {
  const m = marginMm * PT_PER_MM;
  if (pageSize === 'fit') {
    const w = imgW * PX_TO_PT;
    const h = imgH * PX_TO_PT;
    return { pageW: w + 2 * m, pageH: h + 2 * m, x: m, y: m, w, h };
  }
  let [pw, ph] = PAGE_SIZES[pageSize] || PAGE_SIZES.a4;
  const landscape = orientation === 'landscape' || (orientation === 'auto' && imgW > imgH);
  if (landscape) [pw, ph] = [ph, pw];
  const scale = Math.min((pw - 2 * m) / imgW, (ph - 2 * m) / imgH);
  const w = imgW * scale;
  const h = imgH * scale;
  return { pageW: pw, pageH: ph, x: (pw - w) / 2, y: (ph - h) / 2, w, h };
}

/**
 * @param {{ kind: 'pdf'|'jpg'|'png', bytes: Uint8Array, name?: string }[]} items
 * @param {{ pageSize?: string, orientation?: string, marginMm?: number, title?: string,
 *           onProgress?: (done: number, total: number) => void, signal?: AbortSignal }} opts
 * @returns {Promise<Uint8Array>}
 */
export async function mergeItems(items, opts = {}) {
  const out = await newPdf();
  if (opts.title) out.setTitle(opts.title);
  for (let i = 0; i < items.length; i += 1) {
    checkAbort(opts.signal);
    const item = items[i];
    try {
      if (item.kind === 'pdf') {
        const src = await openPdf(item.bytes);
        const pages = await out.copyPages(src, src.getPageIndices());
        for (const page of pages) out.addPage(page);
      } else {
        let img;
        try {
          img = item.kind === 'png' ? await out.embedPng(item.bytes) : await out.embedJpg(item.bytes);
        } catch (err) {
          throw new PdfToolError('badImage', err?.message || String(err));
        }
        const pl = imagePlacement(img.width, img.height, opts);
        const page = out.addPage([pl.pageW, pl.pageH]);
        page.drawImage(img, { x: pl.x, y: pl.y, width: pl.w, height: pl.h });
      }
    } catch (err) {
      if (err instanceof PdfToolError) err.fileName = item.name || '';
      throw err;
    }
    opts.onProgress?.(i + 1, items.length);
    await yieldToUi();
  }
  return savePdf(out);
}
```

- [ ] **Step 6: Run to see it pass**

Run: `node --test tests/js/merge.test.mjs`
Expected: 6 tests pass. (The 4×2 px PNG at 96 dpi → 3 × 1.5 pt page; `pageWidths` rounds to 3.)

- [ ] **Step 7: Commit**

```bash
git add src/js/pdftools/core/pdf-io.js src/js/pdftools/ops/merge.js tests/js/helpers.mjs tests/js/merge.test.mjs
git commit -m "feat(pdftools): pdf-io helpers and merge operation"
```

---

### Task 7: Split and organize operations

**Files:**
- Create: `src/js/pdftools/ops/split.js`, `src/js/pdftools/ops/organize.js`, `tests/js/split-organize.test.mjs`

- [ ] **Step 1: Write the failing test** — `tests/js/split-organize.test.mjs`

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { makePdf, pageWidths, pageRotations } from './helpers.mjs';
import { openPdf } from '../../src/js/pdftools/core/pdf-io.js';
import { splitByParts, extractToOne, splitBySize } from '../../src/js/pdftools/ops/split.js';
import { organizePages } from '../../src/js/pdftools/ops/organize.js';
import { getPdfLib } from '../../src/js/vendor-loaders.js';

const widths = (n, base = 100) => Array.from({ length: n }, (_, i) => base + i + 1);

test('splitByParts makes one PDF per part', async () => {
  const src = await openPdf(await makePdf(widths(10)));
  const outs = await splitByParts(src, [{ start: 1, end: 3 }, { start: 5, end: 5 }, { start: 8, end: 10 }]);
  assert.deepEqual(outs.map((o) => [o.start, o.end]), [[1, 3], [5, 5], [8, 10]]);
  assert.deepEqual(await pageWidths(outs[0].bytes), [101, 102, 103]);
  assert.deepEqual(await pageWidths(outs[1].bytes), [105]);
  assert.deepEqual(await pageWidths(outs[2].bytes), [108, 109, 110]);
});

test('extractToOne keeps typed order and duplicates', async () => {
  const src = await openPdf(await makePdf(widths(5)));
  const out = await extractToOne(src, [{ start: 4, end: 5 }, { start: 1, end: 1 }, { start: 4, end: 4 }]);
  assert.deepEqual(await pageWidths(out), [104, 105, 101, 104]);
});

test('splitBySize keeps every part within the limit and covers all pages', async () => {
  const bytes = await makePdf(widths(20, 200), { content: true });
  const src = await openPdf(bytes);
  const four = await splitByParts(src, [{ start: 1, end: 4 }]);
  const limit = four[0].bytes.length + 1;
  const parts = await splitBySize(src, limit);
  assert.ok(parts.length >= 3, `expected several parts, got ${parts.length}`);
  let next = 1;
  for (const p of parts) {
    assert.equal(p.start, next);
    next = p.end + 1;
    assert.equal(p.oversize, false);
    assert.ok(p.bytes.length <= limit, `part ${p.start}-${p.end} is ${p.bytes.length} > ${limit}`);
    assert.equal((await pageWidths(p.bytes)).length, p.end - p.start + 1);
  }
  assert.equal(next, 21);
});

test('splitBySize flags pages larger than the limit', async () => {
  const src = await openPdf(await makePdf(widths(3), { content: true }));
  const parts = await splitBySize(src, 10);
  assert.deepEqual(parts.map((p) => [p.start, p.end, p.oversize]), [[1, 1, true], [2, 2, true], [3, 3, true]]);
});

test('organizePages reorders, deletes and adds rotation to the existing one', async () => {
  const { PDFDocument, degrees } = await getPdfLib();
  const doc = await PDFDocument.load(await makePdf(widths(4)));
  doc.getPage(2).setRotation(degrees(90));
  const src = await openPdf(await doc.save());
  const out = await organizePages(src, [
    { index: 3, rotate: 0 },
    { index: 0, rotate: 90 },
    { index: 2, rotate: 270 },
  ]);
  assert.deepEqual(await pageWidths(out), [104, 101, 103]);
  assert.deepEqual(await pageRotations(out), [0, 90, 0]);
});

test('organizePages refuses an empty result', async () => {
  const src = await openPdf(await makePdf(widths(2)));
  await assert.rejects(organizePages(src, []), (err) => err.code === 'noPages');
});
```

- [ ] **Step 2: Run to see it fail**

Run: `node --test tests/js/split-organize.test.mjs`
Expected: FAIL — modules not found.

- [ ] **Step 3: Implement** `src/js/pdftools/ops/split.js`

```js
/** Split a loaded PDF (pdf-lib PDFDocument) into parts. */
import { copyIntoNew, savePdf, yieldToUi, checkAbort } from '../core/pdf-io.js';
import { rangesToIndices } from '../core/ranges.js';
import { planBySize } from '../core/split-plan.js';

/** One PDF per part. parts: [{ start, end, ... }] → [{ ...part, bytes }] */
export async function splitByParts(src, parts, { onProgress, signal } = {}) {
  const outputs = [];
  for (let i = 0; i < parts.length; i += 1) {
    checkAbort(signal);
    const part = parts[i];
    const doc = await copyIntoNew(src, rangesToIndices([part]));
    outputs.push({ ...part, bytes: await savePdf(doc) });
    onProgress?.(i + 1, parts.length);
    await yieldToUi();
  }
  return outputs;
}

/** All pages of `ranges`, in typed order (duplicates kept), as one PDF. */
export async function extractToOne(src, ranges) {
  return savePdf(await copyIntoNew(src, rangesToIndices(ranges)));
}

/** Longest runs that save to ≤ limitBytes; a page above the limit is its own part (oversize: true). */
export async function splitBySize(src, limitBytes, { onProgress, signal } = {}) {
  const saved = new Map();
  const measure = async (start, end) => {
    checkAbort(signal);
    const key = `${start}-${end}`;
    if (!saved.has(key)) {
      saved.set(key, await savePdf(await copyIntoNew(src, rangesToIndices([{ start, end }]))));
      await yieldToUi();
    }
    return saved.get(key).length;
  };
  const parts = await planBySize(src.getPageCount(), limitBytes, measure, { onProgress });
  return parts.map((p) => ({ ...p, bytes: saved.get(`${p.start}-${p.end}`) }));
}
```

- [ ] **Step 4: Implement** `src/js/pdftools/ops/organize.js`

```js
/** Delete / reorder / rotate pages of a loaded PDF. */
import { getPdfLib } from '../../vendor-loaders.js';
import { PdfToolError, copyIntoNew, savePdf } from '../core/pdf-io.js';

/**
 * @param src   pdf-lib PDFDocument
 * @param pages [{ index: 0-based source page, rotate: extra degrees, multiple of 90 }] in output order
 * @returns {Promise<Uint8Array>}
 */
export async function organizePages(src, pages) {
  if (!pages.length) throw new PdfToolError('noPages');
  const { degrees } = await getPdfLib();
  const out = await copyIntoNew(src, pages.map((p) => p.index));
  out.getPages().forEach((page, i) => {
    const extra = (((pages[i].rotate || 0) % 360) + 360) % 360;
    if (extra) page.setRotation(degrees((page.getRotation().angle + extra) % 360));
  });
  return savePdf(out);
}
```

- [ ] **Step 5: Run to see it pass**

Run: `node --test tests/js/*.test.mjs`
Expected: all Node tests pass. (Organize: source page 3 had 90°, +270° → 0.)

- [ ] **Step 6: Commit**

```bash
git add src/js/pdftools/ops/split.js src/js/pdftools/ops/organize.js tests/js/split-organize.test.mjs
git commit -m "feat(pdftools): split (parts, extract, by size) and organize operations"
```

---

### Task 8: Run the Node tests in CI

**Files:**
- Modify: `.github/workflows/pages.yml` (job `verify`, last step)

- [ ] **Step 1: Change the verify step**

Replace
```yaml
      - name: Run build, SEO, and vendor SHA-256 verification tests
        run: pytest -v tests/test_build_and_seo.py
```
with
```yaml
      - name: Show Node version (runs tests/js through pytest)
        run: node --version

      - name: Run build, SEO, vendor SHA-256 and JS unit tests
        run: pytest -v tests/test_build_and_seo.py tests/test_js_units.py
```

- [ ] **Step 2: Verify locally**

Run: `python -m pytest -q tests/test_build_and_seo.py tests/test_js_units.py`
Expected: pass. (The runner image ships Node ≥ 20.19; if `node --version` in CI prints < 20.19, add `actions/setup-node` pinned by commit SHA with `node-version: 22` before this step.)

- [ ] **Step 3: Commit**

```bash
git add .github/workflows/pages.yml
git commit -m "ci: run node unit tests in the verify job"
```

---

### Task 9: UI strings, navigation and navLabels (all 5 locales)

**Files:**
- Modify: `content/i18n/{en,ru,de,es,pl}.json`, `content/pages/{en,ru,de,es,pl}/pdf-poster-splitter.json` (`navLabel`), `content/pages/{en,ru,de,es,pl}/index.json` (`related`)
- Modify: `tests/test_build_and_seo.py` (new i18n completeness test)

- [ ] **Step 1: Write the failing test** — append to `tests/test_build_and_seo.py`

```python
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
```

- [ ] **Step 2: Run to see it fail**

Run: `python -m pytest -q tests/test_build_and_seo.py -k pdftools_i18n`
Expected: FAIL — `KeyError: 'pdftools'`.

- [ ] **Step 3: Add EN strings** — in `content/i18n/en.json` replace the `"nav"` array with
```json
  "nav": [
    { "label": "Poster Maker", "href": "/", "slug": "" },
    { "label": "PDF Tools", "href": "/pdf-tools/", "slug": "pdf-tools" }
  ],
```
and add a top-level `"pdftools"` object (after `"guide"`):
```json
  "pdftools": {
    "static": {
      "workspaceAria": "PDF tool workspace",
      "chooseFiles": "Choose files",
      "chooseFile": "Choose a PDF",
      "dropTitleMany": "Drop PDFs or images here",
      "dropTitleImages": "Drop images here",
      "dropTitleOne": "Drop a PDF here",
      "dropTitleTouch": "Tap to choose files",
      "dropSub": {
        "merge": "PDF, JPG, PNG, WebP — as many as you like. Nothing is uploaded.",
        "images": "JPG, PNG, WebP or PDF, in any order. Nothing is uploaded.",
        "split": "One PDF at a time. Nothing is uploaded.",
        "organize": "One PDF at a time. Nothing is uploaded."
      },
      "run": {
        "merge": "Merge PDF",
        "images": "Create PDF",
        "split": "Split PDF",
        "organize": "Save PDF"
      },
      "startOver": "Start over",
      "trustAria": "Privacy and cost",
      "trust": [
        { "title": "Nothing Leaves Your Device", "body": "Your browser reads and writes the files. There is no upload, no server copy and no account." },
        { "title": "Works Offline", "body": "Once this page has loaded you can disconnect from the internet and keep working." },
        { "title": "Free, No Watermark", "body": "No sign-up, no watermark on the result, no artificial file limits. Open source under the MIT license." }
      ],
      "hubOpen": "Open"
    },
    "js": {
      "addMore": "Add more files",
      "remove": "Remove",
      "moveUp": "Move up",
      "moveDown": "Move down",
      "moveLeft": "Move left",
      "moveRight": "Move right",
      "pages": "{n} pages",
      "onePage": "1 page",
      "image": "Image {w} × {h} px",
      "cancel": "Cancel",
      "working": "Working… {done} of {total}",
      "doneIn": "Done in {s} s.",
      "download": "Download",
      "downloadZip": "Download all as ZIP",
      "sizeChange": "{before} → {after}",
      "printAsPoster": "Print this as a poster",
      "errEncrypted": "{name} is password-protected. Remove the password and try again.",
      "errCorrupt": "{name} could not be read as a PDF.",
      "errUnsupported": "{name} is not a PDF or an image this browser can open.",
      "errImage": "{name} could not be decoded as an image.",
      "errGeneric": "Something went wrong: {msg}",
      "warnLarge": "These files total {size}. Very large files can make the browser run out of memory, especially on a phone.",
      "onePdfOnly": "This tool works on one PDF at a time; using {name}.",
      "imgPageSize": "Page size for images",
      "sizeFit": "Same as image",
      "sizeA4": "A4",
      "sizeLetter": "US Letter",
      "imgOrientation": "Orientation",
      "oriAuto": "Follow the image",
      "oriPortrait": "Portrait",
      "oriLandscape": "Landscape",
      "imgMargin": "Margin",
      "marginNone": "None",
      "margin10": "10 mm",
      "splitMode": "Split by",
      "modeRanges": "Page ranges",
      "modeEveryN": "Every N pages",
      "modeSize": "File size",
      "rangesLabel": "Pages",
      "rangesHint": "For example 1-3, 5, 8- (8- means page 8 to the end)",
      "rangesOutput": "Result",
      "outPerRange": "One file per range",
      "outOne": "All selected pages in one file",
      "everyNLabel": "Pages per file",
      "sizeLabel": "Maximum size per file (MB)",
      "rangesEmpty": "Type the pages you need, for example 1-3, 5.",
      "rangesSyntax": "“{token}” is not a page or a range.",
      "rangesZero": "Pages start at 1 (“{token}”).",
      "rangesReversed": "“{token}”: the first page is after the last one.",
      "rangesOutOfRange": "“{token}”: this file has {n} pages.",
      "partPages": "Pages {start}–{end}",
      "partPage": "Page {start}",
      "selectedPages": "Selected pages",
      "oversize": "Page {start} alone is {size}, more than the limit. Compress the PDF first.",
      "rotate": "Rotate 90°",
      "delete": "Delete",
      "restore": "Restore",
      "resetAll": "Reset all",
      "keptOf": "{kept} of {total} pages will be saved.",
      "noPagesLeft": "All pages are deleted. Keep at least one.",
      "readingPages": "Reading pages…"
    }
  },
```

- [ ] **Step 4: Rename the poster-splitter navLabel (EN)**

`content/pages/en/pdf-poster-splitter.json`: `"navLabel": "PDF Poster"`. (Related links to the new pages are added in Tasks 10–11, once those pages exist.)

- [ ] **Step 5: Translate for ru, de, es, pl**

Dispatch one translation sub-agent per locale (model: sonnet) with this brief, or do it yourself:

> Translate the `pdftools` object of `content/i18n/en.json` into `<locale>` and write it into `content/i18n/<locale>.json` at the same position. Natural UI language a native speaker would expect in a file tool (RU «Объединить PDF», DE «PDF zusammenfügen», ES «Unir PDF», PL «Połącz PDF»). Keep every key and every `{placeholder}` exactly; keep “A4”, “US Letter”, “PDF”, “ZIP”, “JPG”, “PNG”, “WebP”, “MB”. Use the locale's typographic quotes in `rangesSyntax` etc. (RU/PL „…“ or «…», DE „…“, ES «…»). Replace that file's `nav` with `[{home label as it is now, homeHref, slug ""}, {"label": "<PDF Tools in locale>", "href": "/<locale>/pdf-tools/", "slug": "pdf-tools"}]` — labels: ru «PDF-инструменты», de „PDF-Werkzeuge“, es «Herramientas PDF», pl «Narzędzia PDF». Do not touch any other key. Then in `content/pages/<locale>/pdf-poster-splitter.json` set `navLabel` to ru «PDF-постер», de „PDF-Poster“, es «Póster desde PDF», pl «Plakat z PDF». Run `python -m pytest -q tests/test_build_and_seo.py -k pdftools_i18n` until it passes for your locale.

(Agents must not run `scripts/build.py` in parallel — it deletes the shared `dist/`.)

- [ ] **Step 6: Run the test**

Run: `python -m pytest -q tests/test_build_and_seo.py -k pdftools_i18n`
Expected: PASS. (The full build still works; the SEO link test fails until Tasks 10–12 because the header now links to `/pdf-tools/`. That is expected on this branch.)

- [ ] **Step 7: Commit**

```bash
git add content/i18n tests/test_build_and_seo.py content/pages/*/pdf-poster-splitter.json
git commit -m "i18n: PDF tools strings in 5 locales; header nav = Poster Maker + PDF Tools; rename PDF Splitter -> PDF Poster"
```

---

### Task 10: EN content for the 5 pages

**Files:**
- Create: `content/pages/en/{pdf-tools,merge-pdf,jpg-to-pdf,split-pdf,delete-pdf-pages}.json`
- Modify: `content/pages/en/pdf-poster-splitter.json` (one sentence + related)
- Modify: `scripts/check_content.py`

- [ ] **Step 1: Teach the content checker the new templates**

In `scripts/check_content.py`:
- replace `REQUIRED = [...]` with
```python
REQUIRED = ["slug", "route", "template", "breadcrumbTitle", "title", "description", "h1", "lead", "sections", "faqs"]
REQUIRED_BY_TEMPLATE = {"tool": ["presets"], "guide": ["presets"], "pdftool": ["pdftool", "related"], "hub": ["hubCards"]}
PDFTOOL_KINDS = {"merge", "split", "organize"}
PDF_SLUGS = {"merge-pdf", "jpg-to-pdf", "split-pdf", "delete-pdf-pages"}
MIN_WORDS_PDF = 400
MIN_WORDS_HUB = 250
```
- in `check()`, right after the `for key in REQUIRED` loop add:
```python
        for key in REQUIRED_BY_TEMPLATE.get(p.get("template"), []):
            if key not in p:
                errs.append(f"{tag}: missing key {key} for template {p.get('template')}")
        if p.get("template") == "pdftool" and p.get("pdftool", {}).get("tool") not in PDFTOOL_KINDS:
            errs.append(f"{tag}: pdftool.tool must be one of {sorted(PDFTOOL_KINDS)}")
        for card in p.get("hubCards", []):
            if card not in slugs:
                errs.append(f"{tag}: hub card slug {card!r} does not exist in {loc}")
```
- replace the `need = ...` line with
```python
        if p["slug"] in PDF_SLUGS:
            need = MIN_WORDS_PDF
        elif p.get("template") == "hub":
            need = MIN_WORDS_HUB
        else:
            need = MIN_WORDS_NEW if p["slug"] in NEW_SLUGS else MIN_WORDS_ANY
```

- [ ] **Step 2: Write the EN pages from this brief**

Page JSON shape (same keys as existing pages; `pdftool` pages have no `presets`/`chips`):
```json
{
  "slug": "merge-pdf",
  "route": "/merge-pdf/",
  "template": "pdftool",
  "pdftool": { "tool": "merge", "preset": "" },
  "navLabel": "Merge PDF",
  "breadcrumbTitle": "Merge PDF",
  "title": "…",
  "description": "…",
  "h1": "…",
  "lead": "…",
  "sections": [ { "heading": "…", "paragraphs": ["…"], "list": ["…"], "listType": "ol" } ],
  "faqs": [ { "q": "…", "a": "…" } ],
  "related": ["…"]
}
```

| slug | template / pdftool | title (≤ 65) | h1 | related |
| --- | --- | --- | --- | --- |
| `pdf-tools` | `hub`, `"hubCards": ["merge-pdf", "jpg-to-pdf", "split-pdf", "delete-pdf-pages", ""]` | Free PDF Tools That Never Upload Your Files | Free PDF tools that work in your browser | — |
| `merge-pdf` | `merge`, preset `""` | Merge PDF Files Offline — Free, No Upload | Merge PDF files without uploading them | `jpg-to-pdf`, `split-pdf`, `delete-pdf-pages` |
| `jpg-to-pdf` | `merge`, preset `"images"` | JPG to PDF — Combine Images into One PDF, No Upload | JPG to PDF: combine photos and scans into one PDF | `merge-pdf`, `delete-pdf-pages`, `print-large-image-on-multiple-pages` |
| `split-pdf` | `split`, preset `""` | Split PDF by Pages or File Size — Free, No Upload | Split a PDF into separate files | `delete-pdf-pages`, `merge-pdf`, `pdf-poster-splitter` |
| `delete-pdf-pages` | `organize`, preset `""` | Delete, Rotate and Reorder PDF Pages — Free, No Upload | Delete, rotate and reorder PDF pages | `split-pdf`, `merge-pdf`, `jpg-to-pdf` |

Descriptions 120–155 chars, each different, each says "in your browser"/"no upload" and one concrete capability.

Content per tool page: 400–600 words in `lead` + `sections` + `faqs` (checked by `check_content.py`), plain factual English, no hype words ("best", "ultimate", "powerful"). Required sections:
1. "How to …" — an ordered `list` (`"listType": "ol"`) of the real UI steps (drop files → options → button → download).
2. "What happens to your files" — processing is local in the browser tab; nothing is uploaded; you can check the browser's Network tab; files are gone when you close the tab.
3. One tool-specific section:
   - merge-pdf: "Mixing PDFs and images" — images become pages; JPEG/PNG are embedded without recompression; other formats (WebP, GIF, AVIF) are converted to JPEG; EXIF rotation is applied; page size options (same as image at 96 dpi / A4 / US Letter, margin none or 10 mm).
   - jpg-to-pdf: "Page size, orientation and margins" — what each option does, with this worked example: a 4000 × 3000 px photo on A4 with "Follow the image" becomes a landscape A4 page (297 × 210 mm) with the photo scaled to fit; with "Same as image" the page is 4000 × 3000 px at 96 dpi = 3000 × 2250 pt ≈ 1058 × 794 mm. Use exactly these numbers.
   - split-pdf: "Three ways to split" — ranges syntax (`1-3, 5, 8-`, one file per range or all selected in one file), every N pages (N = 1 → one file per page, last file may be shorter), by file size (parts up to the limit; why parts can be smaller than expected: fonts and images shared by many pages are copied into every part; a single page larger than the limit gets its own file). Results with several files can be downloaded one by one or as one ZIP. One sentence + link context to the poster splitter: "To print one big page across several sheets, use the PDF poster splitter" (the `related` card provides the link).
   - delete-pdf-pages: "Delete, rotate, reorder" — thumbnails, × deletes (restorable until you save), ↻ adds 90° to the page's current rotation, drag or ←/→ to move; "Reset all".
4. "Limits" — password-protected PDFs are not supported (remove the password first); merge does not carry over bookmarks or fillable form fields; very large files (hundreds of MB) can exhaust browser memory, especially on phones; nothing else is limited by us.

FAQ (4–6 per page), must include: "Are my files uploaded?" (no), "Is it free?" (yes, no sign-up, no watermark), "Does it work offline?" (yes, once the page has loaded), plus 1–3 tool-specific questions (merge: order / bookmarks; split: page ranges syntax / ZIP; delete: does rotating change quality — no, it only changes the page's rotation flag).

Facts the copy must not contradict: tools run entirely client-side with pdf-lib; there is **no compression tool yet** (do not mention one); the site is open source (MIT, GitHub link is in the footer); outputs are new files, inputs are never changed; "Print this as a poster" link appears after merging/editing. Do not claim OCR, password removal, PDF→Word, cloud storage, or speed numbers.

Hub page (`pdf-tools`): lead (what the tools are and the privacy point), 2–3 short sections ("Why no upload matters", "Which tool do I need?" as a `list` mapping a task to a tool, "Printing large pages" pointing to the poster maker), 3–4 FAQs; 250–400 words.

Also edit `content/pages/en/pdf-poster-splitter.json`: add one paragraph to its first section: "Need separate files instead — pages 1–3 in one PDF, page 4 in another? Use Split PDF." and add `"split-pdf"` to its `related`. In `content/pages/en/index.json` append `"merge-pdf"` and `"split-pdf"` to `"related"` (keep the existing three first).

- [ ] **Step 3: Check the content**

Run: `python scripts/check_content.py en`
Expected: exit 0, the 5 new pages listed with word counts ≥ 400 (hub ≥ 250), titles ≤ 65 chars.

- [ ] **Step 4: Commit**

```bash
git add scripts/check_content.py content/pages/en
git commit -m "content(en): PDF tools hub and 4 tool pages; checker knows pdftool/hub templates"
```

---

### Task 11: RU, DE, ES, PL content

**Files:**
- Create: `content/pages/{ru,de,es,pl}/{pdf-tools,merge-pdf,jpg-to-pdf,split-pdf,delete-pdf-pages}.json`
- Modify: `content/pages/{ru,de,es,pl}/pdf-poster-splitter.json`

- [ ] **Step 1: Dispatch 4 native-writer agents (one per locale), sequentially or in parallel — but none of them runs `scripts/build.py`**

Brief per agent (fill `<locale>`):

> Write `content/pages/<locale>/` versions of `pdf-tools`, `merge-pdf`, `jpg-to-pdf`, `split-pdf`, `delete-pdf-pages` from the EN files in `content/pages/en/`. Same JSON keys, `slug`, `template`, `pdftool`, `hubCards`, `related`; `route` = `/<locale>/<slug>/`. Write natively, not sentence-by-sentence: use the phrases people actually search in `<locale>` in `title`, `h1`, the first sentence of `lead` and one section heading —
> ru: «объединить PDF без загрузки», «JPG в PDF», «разделить PDF на страницы / по размеру», «удалить страницы из PDF»;
> de: „PDF zusammenfügen offline“, „JPG in PDF umwandeln“, „PDF aufteilen / teilen nach Seiten“, „PDF Seiten löschen“;
> es: «unir PDF sin subir archivos», «JPG a PDF», «dividir PDF por páginas o tamaño», «eliminar páginas de un PDF»;
> pl: „połącz PDF bez wysyłania“, „JPG do PDF“, „podziel PDF na strony / według rozmiaru“, „usuń strony z PDF“.
> Titles ≤ 65 characters (≤ 72 is a hard error), descriptions ≤ 155, every title and description unique. Keep all facts of the EN pages and nothing more (no compression tool, no OCR, no password removal). Worked example numbers must stay identical (4000 × 3000 px → 1058 × 794 mm). Use the UI labels from the `pdftools` object of `content/i18n/<locale>.json` when you name buttons and options. Also add the one-sentence "need separate files? use Split PDF" paragraph and `"split-pdf"` in `related` to `content/pages/<locale>/pdf-poster-splitter.json`, and append `"merge-pdf"` and `"split-pdf"` to `related` in `content/pages/<locale>/index.json`. Run `python scripts/check_content.py <locale>` until it exits 0.

- [ ] **Step 2: Editor pass**

One editor agent (strong model) per two locales reads EN + locale side by side and fixes: factual drift from EN, UI label mismatches with `content/i18n/<locale>.json`, unnatural phrasing, duplicated titles. Then:

Run: `python scripts/check_content.py`
Expected: exit 0 for all 5 locales.

- [ ] **Step 3: Commit**

```bash
git add content/pages
git commit -m "content(ru,de,es,pl): PDF tools hub and tool pages"
```

---

### Task 12: Build — templates, script entry, JSON-LD, footer, sub-directory cache-busting

**Files:**
- Create: `templates/pdftool.html`, `templates/hub.html`
- Modify: `scripts/build.py`, `tests/test_build_and_seo.py`

- [ ] **Step 1: Write the failing tests** — in `tests/test_build_and_seo.py`

Below `NEW_SLUGS = SLUGS[-4:]` add:
```python
PDF_TOOL_SLUGS = ("merge-pdf", "jpg-to-pdf", "split-pdf", "delete-pdf-pages")
PDF_SLUGS = ("pdf-tools",) + PDF_TOOL_SLUGS
ALL_SLUGS = SLUGS + PDF_SLUGS
PDF_TOOL_KIND = {"merge-pdf": "merge", "jpg-to-pdf": "merge", "split-pdf": "split", "delete-pdf-pages": "organize"}
```
Replace `for slug in SLUGS` with `for slug in ALL_SLUGS` in: `test_build_script_runs_and_emits_required_files`, `test_all_30_pages_seo_hreflang_csp_and_links`, `test_sitemap_30_urls_and_og_image` (both the count and `expected_locs`), `test_mobile_menus_mirror_desktop_nav`, `test_main_content_word_counts`, `test_new_pages_are_linked_and_related_resolves` (the `pages` dict), and `test_indexnow_key_file_and_payload` (`len(LOCALES) * len(ALL_SLUGS)`). Leave `test_tool_pages_have_mobile_workspace_structure` on `SLUGS` (tiler pages only).

In `test_build_script_runs_and_emits_required_files` add to `required`:
```python
        "js/vendor-loaders.js",
        "js/pdftools/main.js",
        "js/pdftools/core/pdf-io.js",
        "js/pdftools/ops/merge.js",
        "js/pdftools/ui/shell.js",
```
In `test_main_content_word_counts` replace the `need = ...` line with:
```python
            need = 450 if slug in PDF_TOOL_SLUGS else 300 if slug == "pdf-tools" else 500 if slug in NEW_SLUGS else 400
```
Replace `test_assets_are_cache_busted_consistently` with:
```python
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
```
Append new tests:
```python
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
            assert (" multiple" in input_tag) == (PDF_TOOL_KIND[slug] == "merge"), (loc, slug, input_tag)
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
```

- [ ] **Step 2: Run to see them fail**

Run: `python scripts/build.py; python -m pytest -q tests/test_build_and_seo.py`
Expected: build fails with `KeyError: 'presets'` (or template errors) — the new pages have no template support yet.

- [ ] **Step 3: Create `templates/pdftool.html`**

```html
<section class="hero">
  <div class="breadcrumbs"><a href="{{HUB_HREF}}">{{HUB_LABEL}}</a> / <span>{{BREADCRUMB_TITLE}}</span></div>
  <div class="eyebrow">{{EYEBROW}}</div>
  <h1>{{H1}}</h1>
  <p class="hero-lead">{{LEAD}}</p>
</section>

<section id="pdftool-app" class="tool-card pdftool" aria-label="{{PT_WORKSPACE_ARIA}}" data-tool="{{PDFTOOL}}" data-preset="{{PDFTOOL_PRESET}}">
  <div id="pt-dropzone" class="dropzone">
    <p class="dropzone-title"><span class="drop-title-mouse">{{PT_DROP_TITLE}}</span><span class="drop-title-touch">{{PT_DROP_TITLE_TOUCH}}</span></p>
    <p class="dropzone-sub">{{PT_DROP_SUB}}</p>
    <div class="dropzone-actions">
      <label class="btn btn-primary" for="pt-file-input">{{PT_CHOOSE}}</label>
      <input id="pt-file-input" class="file-input-hidden" type="file" accept="{{PT_ACCEPT}}"{{PT_MULTIPLE}}>
    </div>
  </div>

  <div id="pt-workspace" class="pt-workspace" hidden>
    <div id="pt-files" class="pt-files"></div>
    <div id="pt-options" class="pt-options"></div>
    <div class="pt-actions">
      <button id="pt-run" class="btn btn-primary" type="button" disabled>{{PT_RUN}}</button>
      <button id="pt-reset" class="btn btn-secondary" type="button">{{PT_START_OVER}}</button>
    </div>
    <progress id="pt-progress" class="pt-progress" max="1" value="0" hidden></progress>
    <p id="pt-status" class="export-status" role="status" aria-live="polite"></p>
    <div id="pt-results" class="pt-results" hidden></div>
  </div>
</section>

<section class="trust-strip" aria-label="{{PT_TRUST_ARIA}}">
{{PT_TRUST_CARDS}}
</section>

{{BODY_SECTIONS}}

{{RELATED}}

<section class="content-section">
  <h2>{{UI_FAQ_HEADING}}</h2>
  <div class="faq-list">
{{FAQ_ITEMS}}
  </div>
</section>
```

- [ ] **Step 4: Create `templates/hub.html`**

```html
<section class="hero">
  <div class="breadcrumbs"><a href="{{HOME_HREF}}">WidePosterMaker</a> / <span>{{BREADCRUMB_TITLE}}</span></div>
  <div class="eyebrow">{{EYEBROW}}</div>
  <h1>{{H1}}</h1>
  <p class="hero-lead">{{LEAD}}</p>
</section>

<nav class="related hub-cards" aria-label="{{BREADCRUMB_TITLE}}">
  <div class="related-grid">
{{HUB_CARDS}}
  </div>
</nav>

<section class="trust-strip" aria-label="{{PT_TRUST_ARIA}}">
{{PT_TRUST_CARDS}}
</section>

{{BODY_SECTIONS}}

<section class="content-section">
  <h2>{{UI_FAQ_HEADING}}</h2>
  <div class="faq-list">
{{FAQ_ITEMS}}
  </div>
</section>
```

- [ ] **Step 5: Change `scripts/build.py`**

5a. Below `CF_CONNECT_ORIGIN = ...` add:
```python
DEFAULT_PRESETS = {"paper": "auto", "units": "auto", "mode": "sheets-width", "value": 3, "map": True}
PDFTOOL_KINDS = {"merge", "split", "organize"}
HUB_SLUG = "pdf-tools"
```

5b. Replace `render_related` with a card renderer + wrapper (DRY with the hub):
```python
def render_cards(slugs: list[str], loc_pages: dict[str, dict], i18n: dict) -> str:
    cards: list[str] = []
    for slug in slugs:
        if slug not in loc_pages:
            raise ValueError(f"Unknown related slug {slug!r} for locale {i18n['lang']}")
        target = loc_pages[slug]
        cards.append(
            f'    <a class="related-card" href="{esc(target["route"])}">'
            f'<strong>{esc(target["h1"])}</strong><span>{esc(target["description"])}</span></a>'
        )
    return "\n".join(cards)


def render_related(slugs: list[str], loc_pages: dict[str, dict], i18n: dict) -> str:
    if not slugs:
        return ""
    heading = esc(i18n["relatedHeading"])
    return (
        f'<nav class="related" aria-label="{heading}">\n  <h2>{heading}</h2>\n  <div class="related-grid">\n'
        + render_cards(slugs, loc_pages, i18n)
        + "\n  </div>\n</nav>"
    )
```

5c. Replace `ASSET_IMPORT_RE` and `cache_bust` with:
```python
ASSET_IMPORT_RE = re.compile(r"""(from\s*|import\s*\(\s*)(['"])((?:\./|(?:\.\./)+)(?:[a-z0-9-]+/)*[a-z0-9-]+\.js)\2""")
ENTRY_SCRIPTS = ("/js/app.js", "/js/pdftools/main.js")


def cache_bust(dist: pathlib.Path) -> str:
    """Version CSS/JS URLs by content hash so a deploy never mixes old assets with new HTML."""
    digest = hashlib.sha256()
    assets = sorted([*dist.glob("css/*.css"), *dist.glob("js/**/*.js")])
    for asset in assets:
        digest.update(asset.relative_to(dist).as_posix().encode())
        digest.update(asset.read_bytes())
    ver = digest.hexdigest()[:10]

    def version_import(m: re.Match) -> str:
        if "/vendor/" in m.group(3):
            return m.group(0)
        return f"{m.group(1)}{m.group(2)}{m.group(3)}?v={ver}{m.group(2)}"

    for js in dist.glob("js/**/*.js"):
        src = js.read_text(encoding="utf-8")
        js.write_text(ASSET_IMPORT_RE.sub(version_import, src), encoding="utf-8", newline="\n")
    for page in dist.rglob("*.html"):
        html_text = page.read_text(encoding="utf-8")
        html_text = html_text.replace('href="/css/style.css"', f'href="/css/style.css?v={ver}"')
        for entry in ENTRY_SCRIPTS:
            html_text = html_text.replace(f'src="{entry}"', f'src="{entry}?v={ver}"')
        page.write_text(html_text, encoding="utf-8", newline="\n")
    return ver
```
(`vendor-loaders.js` imports `../vendor/...` — left unversioned on purpose; vendor files are pinned by SHA-256 in `VENDOR.md`.)

5d. In `build_json_ld`, change `if page["template"] == "tool":` to `if page["template"] in ("tool", "pdftool"):` and insert before its `else:`:
```python
    elif page["template"] == "hub":
        schemas.append(
            {
                "@context": "https://schema.org",
                "@type": "CollectionPage",
                "name": page["h1"],
                "url": canonical,
                "inLanguage": lang,
                "description": page["description"],
            }
        )
```

5e. Add a token function above `def main()`:
```python
def pdftool_tokens(page: dict, i18n: dict, loc_pages: dict[str, dict]) -> dict[str, str]:
    s = i18n["pdftools"]["static"]
    tokens = {
        "PT_TRUST_ARIA": esc(s["trustAria"]),
        "PT_TRUST_CARDS": render_trust_cards(s["trust"]),
        "HUB_CARDS": render_cards(page.get("hubCards", []), loc_pages, i18n) if page["template"] == "hub" else "",
    }
    if page["template"] != "pdftool":
        return tokens
    tool = page["pdftool"]["tool"]
    preset = page["pdftool"].get("preset", "")
    if tool not in PDFTOOL_KINDS:
        raise ValueError(f"Unknown pdftool {tool!r} in {page['route']}")
    variant = "images" if preset == "images" else tool
    many = tool == "merge"
    hub = loc_pages[HUB_SLUG]
    tokens.update(
        {
            "PDFTOOL": esc(tool),
            "PDFTOOL_PRESET": esc(preset),
            "HUB_HREF": esc(hub["route"]),
            "HUB_LABEL": esc(hub.get("navLabel") or hub["breadcrumbTitle"]),
            "PT_WORKSPACE_ARIA": esc(s["workspaceAria"]),
            "PT_DROP_TITLE": esc(s["dropTitleImages"] if preset == "images" else s["dropTitleMany"] if many else s["dropTitleOne"]),
            "PT_DROP_TITLE_TOUCH": esc(s["dropTitleTouch"]),
            "PT_DROP_SUB": esc(s["dropSub"][variant]),
            "PT_CHOOSE": esc(s["chooseFiles"] if many else s["chooseFile"]),
            "PT_ACCEPT": "image/*,application/pdf,.pdf" if many else "application/pdf,.pdf",
            "PT_MULTIPLE": " multiple" if many else "",
            "PT_RUN": esc(s["run"][variant]),
            "PT_START_OVER": esc(s["startOver"]),
        }
    )
    return tokens
```

5f. In `main()`:
- after `guide_tpl = ...` add
```python
    pdftool_tpl = (TEMPLATES / "pdftool.html").read_text(encoding="utf-8")
    hub_tpl = (TEMPLATES / "hub.html").read_text(encoding="utf-8")
    templates = {"tool": tool_tpl, "guide": guide_tpl, "pdftool": pdftool_tpl, "hub": hub_tpl}
```
- replace `tpl = tool_tpl if page["template"] == "tool" else guide_tpl` with `tpl = templates[page["template"]]`
- replace `presets = page["presets"]` with `presets = page.get("presets") or DEFAULT_PRESETS`
- replace the `tool_footer_links = [...]` block with
```python
        tool_footer_links = [
            {"label": p.get("navLabel") or p["breadcrumbTitle"], "href": p["route"]}
            for p in pages_by_loc[loc].values()
            if p["template"] in ("tool", "hub")
        ]
```
- inside the `apply_tokens(tpl, {...})` mapping add as the last entry `**pdftool_tokens(page, i18n, pages_by_loc[loc]),`
- after the `if page["template"] == "tool":` extra-scripts block add
```python
        elif page["template"] == "pdftool":
            pt_js = {**i18n["pdftools"]["js"], "lang": i18n["lang"], "homeHref": i18n["homeHref"]}
            extra_scripts = (
                f'  <script id="pdftools-i18n" type="application/json">\n{safe_json_for_script(pt_js)}\n  </script>\n'
                '  <script type="module" src="/js/pdftools/main.js"></script>'
            )
```

- [ ] **Step 6: Add a placeholder entry so the page script exists** — `src/js/pdftools/main.js` (replaced in Task 14)

```js
/** PDF tools entry point (wired in Task 14). */
export {};
```
Also create empty-export stubs so the required-file test passes now: `src/js/pdftools/ui/shell.js` with `export {};`.

- [ ] **Step 7: Run the build and tests**

Run: `python scripts/build.py && python -m pytest -q tests/test_build_and_seo.py tests/test_js_units.py`
Expected: all pass. Typical failures and fixes: a title > 65 chars → shorten it in the page JSON; word count < 450 on a tool page → add a real paragraph to that page (Task 10/11 brief); `Unknown related slug` → a typo in `related`.

- [ ] **Step 8: Commit**

```bash
git add templates/pdftool.html templates/hub.html scripts/build.py tests/test_build_and_seo.py src/js/pdftools/main.js src/js/pdftools/ui/shell.js
git commit -m "build: pdftool and hub templates, pdftools entry script, CollectionPage JSON-LD, nested-module cache busting"
```

---

### Task 13: Styles

**Files:**
- Modify: `src/css/style.css` (append at the end)

- [ ] **Step 1: Append the PDF-tools styles**

```css
/* ---------- PDF tools ---------- */
.pdftool .pt-workspace { display: grid; gap: 16px; }
.pt-file-list { list-style: none; margin: 0 0 12px; padding: 0; display: grid; gap: 8px; }
.pt-file {
  display: grid; grid-template-columns: 1fr auto auto; align-items: center; gap: 12px;
  padding: 10px 12px; background: var(--surface-alt); border: 1px solid var(--border); border-radius: var(--radius);
}
.pt-file[draggable="true"] { cursor: grab; }
.pt-file.is-dragging { opacity: 0.5; }
.pt-file.is-error { background: var(--danger-soft); border-color: var(--danger); }
.pt-file-name { font-weight: 600; overflow-wrap: anywhere; }
.pt-file-info { color: var(--muted); font-size: 0.9rem; }
.pt-file-actions, .pt-page-actions { display: flex; gap: 4px; }
.pt-icon-btn {
  min-width: 36px; min-height: 36px; padding: 0 8px; border: 1px solid var(--border-strong); border-radius: 8px;
  background: var(--surface); color: var(--ink); font: inherit; cursor: pointer;
}
.pt-icon-btn:disabled { opacity: 0.35; cursor: default; }
.pt-icon-btn:hover:not(:disabled) { border-color: var(--accent); color: var(--accent); }
.pt-options { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 12px 16px; }
.pt-options .field-error { color: var(--danger); font-size: 0.9rem; margin: 4px 0 0; }
.pt-options .field-hint { color: var(--muted); font-size: 0.85rem; margin: 4px 0 0; }
.pt-radio { border: 0; padding: 0; margin: 0; }
.pt-radio legend { font-weight: 600; margin-bottom: 6px; }
.pt-radio-option { display: flex; align-items: center; gap: 8px; min-height: 36px; }
.pt-actions { display: flex; flex-wrap: wrap; gap: 8px; }
.pt-progress { width: 100%; height: 8px; }
.export-status.status-warn { color: var(--warn); }
.export-status.status-ok { color: var(--ok); }
.pt-results { border-top: 1px solid var(--border); padding-top: 12px; display: grid; gap: 10px; }
.pt-result-list { list-style: none; margin: 0; padding: 0; display: grid; gap: 8px; }
.pt-result {
  display: flex; justify-content: space-between; align-items: center; gap: 12px;
  padding: 10px 12px; background: var(--ok-soft); border: 1px solid var(--border); border-radius: var(--radius);
}
.pt-result.has-note { background: var(--warn-soft); }
.pt-result-info { display: grid; gap: 2px; }
.pt-result-size { color: var(--muted); font-size: 0.9rem; }
.pt-result-note { margin: 0; color: var(--warn); font-size: 0.9rem; }
.pt-results-actions { display: flex; flex-wrap: wrap; gap: 12px; align-items: center; }
.pt-pages { display: grid; grid-template-columns: repeat(auto-fill, minmax(140px, 1fr)); gap: 12px; margin-bottom: 12px; }
.pt-page {
  margin: 0; padding: 8px; background: var(--surface-alt); border: 1px solid var(--border); border-radius: var(--radius);
  display: grid; gap: 6px; justify-items: center; cursor: grab;
}
.pt-page.is-deleted { opacity: 0.4; border-style: dashed; }
.pt-page.is-dragging { opacity: 0.5; }
.pt-thumb { width: 120px; height: 160px; display: grid; place-items: center; overflow: hidden; background: var(--surface); }
.pt-thumb canvas { max-width: 100%; max-height: 100%; box-shadow: var(--shadow); transition: transform 0.15s ease; }
.pt-rot-90 canvas { transform: rotate(90deg); }
.pt-rot-180 canvas { transform: rotate(180deg); }
.pt-rot-270 canvas { transform: rotate(270deg); }
.pt-page-num { font-family: var(--font-mono); font-size: 0.85rem; color: var(--muted); }
@media (max-width: 520px) {
  .pt-file { grid-template-columns: 1fr; }
  .pt-result { flex-direction: column; align-items: stretch; }
  .pt-pages { grid-template-columns: repeat(2, 1fr); }
  .pt-actions .btn { flex: 1 1 auto; }
}
```

- [ ] **Step 2: Build and run tests**

Run: `python scripts/build.py && python -m pytest -q tests/test_build_and_seo.py`
Expected: pass.

- [ ] **Step 3: Commit**

```bash
git add src/css/style.css
git commit -m "style: PDF tools workspace, file list, page grid, results"
```

---

### Task 14: UI — DOM helpers, shell, image prep, thumbnails, entry

**Files:**
- Create: `src/js/pdftools/ui/dom.js`, `src/js/pdftools/ui/image-prep.js`, `src/js/pdftools/ui/thumbs.js`
- Replace: `src/js/pdftools/ui/shell.js`, `src/js/pdftools/main.js`

These modules are DOM glue; they are verified by the e2e test in Task 17.

- [ ] **Step 1: `src/js/pdftools/ui/dom.js`**

```js
/** Tiny DOM builders for the PDF tools (no innerHTML: all text goes through textContent). */

export function el(tag, className = '', text = '') {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

export function button(label, className, onClick, { title = '', disabled = false, action = '' } = {}) {
  const b = el('button', className, label);
  b.type = 'button';
  if (title) {
    b.title = title;
    b.setAttribute('aria-label', title);
  }
  if (action) b.dataset.action = action;
  b.disabled = disabled;
  b.addEventListener('click', onClick);
  return b;
}

export function iconButton(symbol, title, disabled, onClick, action = '') {
  return button(symbol, 'pt-icon-btn', onClick, { title, disabled, action });
}

export function selectField(id, label, options, value, onChange) {
  const wrap = el('div', 'field');
  const lab = el('label', '', label);
  lab.htmlFor = id;
  const sel = document.createElement('select');
  sel.id = id;
  for (const [v, text] of options) {
    const o = el('option', '', text);
    o.value = v;
    o.selected = v === value;
    sel.append(o);
  }
  sel.addEventListener('change', () => onChange(sel.value));
  wrap.append(lab, sel);
  return wrap;
}

export function radioGroup(name, legend, options, value, onChange) {
  const fs = el('fieldset', 'field pt-radio');
  fs.append(el('legend', '', legend));
  for (const [v, text] of options) {
    const lab = el('label', 'pt-radio-option');
    const r = document.createElement('input');
    r.type = 'radio';
    r.name = name;
    r.value = v;
    r.id = `${name}-${v}`;
    r.checked = v === value;
    r.addEventListener('change', () => {
      if (r.checked) onChange(v);
    });
    lab.append(r, document.createTextNode(text));
    fs.append(lab);
  }
  return fs;
}

export function inputField(id, label, { type = 'text', value = '', placeholder = '', min = '', step = '', hint = '' }, onInput) {
  const wrap = el('div', 'field');
  const lab = el('label', '', label);
  lab.htmlFor = id;
  const input = document.createElement('input');
  input.id = id;
  input.type = type;
  input.value = String(value);
  if (type === 'number') input.inputMode = 'decimal';
  if (placeholder) input.placeholder = placeholder;
  if (min !== '') input.min = String(min);
  if (step !== '') input.step = String(step);
  input.addEventListener('input', () => onInput(input.value));
  wrap.append(lab, input);
  if (hint) wrap.append(el('p', 'field-hint', hint));
  const error = el('p', 'field-error');
  error.id = `${id}-error`;
  error.hidden = true;
  wrap.append(error);
  return { wrap, input, error };
}
```

- [ ] **Step 2: `src/js/pdftools/ui/shell.js`**

```js
/**
 * Shared page shell for every PDF tool: file intake (picker, drop zone, drop anywhere),
 * run/cancel, progress, status line, result list with download links and a ZIP button.
 */
import { fill, formatBytes } from '../core/format.js';
import { makeZipParts } from '../core/zip.js';
import { el, button } from './dom.js';

export const LARGE_BYTES = 300 * 1024 * 1024;

export function createShell(root, strings) {
  const $ = (id) => root.querySelector(`#${id}`);
  const els = {
    dropzone: $('pt-dropzone'),
    input: $('pt-file-input'),
    workspace: $('pt-workspace'),
    files: $('pt-files'),
    options: $('pt-options'),
    run: $('pt-run'),
    reset: $('pt-reset'),
    progress: $('pt-progress'),
    status: $('pt-status'),
    results: $('pt-results'),
  };
  const lang = strings.lang || 'en';
  const runLabel = els.run.textContent;
  const t = (key, vars = {}) => fill(strings[key] ?? key, vars);
  let filesCb = async () => {};
  let resetCb = async () => {};
  let runHandler = null;
  let controller = null;
  let urls = [];

  function setStatus(message, kind = '') {
    els.status.textContent = message || '';
    els.status.className = `export-status${kind ? ` status-${kind}` : ''}`;
  }

  function describeError(err, name = '') {
    const fileName = err?.fileName || name;
    switch (err?.code) {
      case 'encrypted': return t('errEncrypted', { name: fileName });
      case 'corrupt': return t('errCorrupt', { name: fileName });
      case 'unsupported': return t('errUnsupported', { name: fileName });
      case 'badImage': return t('errImage', { name: fileName });
      case 'noPages': return t('noPagesLeft');
      default: return t('errGeneric', { msg: err?.message || String(err) });
    }
  }

  async function accept(fileList) {
    const list = [...(fileList || [])];
    if (!list.length) return;
    const files = await Promise.all(
      list.map(async (file) => ({ name: file.name, mime: file.type, bytes: new Uint8Array(await file.arrayBuffer()) })),
    );
    els.dropzone.hidden = true;
    els.workspace.hidden = false;
    clearResults();
    const total = files.reduce((n, f) => n + f.bytes.length, 0);
    setStatus(total > LARGE_BYTES ? t('warnLarge', { size: formatBytes(total, lang) }) : '', total > LARGE_BYTES ? 'warn' : '');
    await filesCb(files);
  }

  function setProgress(done, total) {
    els.progress.max = Math.max(1, total);
    els.progress.value = done;
    setStatus(t('working', { done, total }));
  }

  function urlFor(bytesOrParts, type) {
    const parts = Array.isArray(bytesOrParts) ? bytesOrParts : [bytesOrParts];
    const url = URL.createObjectURL(new Blob(parts, { type }));
    urls.push(url);
    return url;
  }

  function clearResults() {
    urls.forEach((u) => URL.revokeObjectURL(u));
    urls = [];
    els.results.replaceChildren();
    els.results.hidden = true;
  }

  function showResults({ outputs, zipName }) {
    clearResults();
    const list = el('ul', 'pt-result-list');
    for (const out of outputs) {
      const li = el('li', `pt-result${out.note ? ' has-note' : ''}`);
      const info = el('div', 'pt-result-info');
      info.append(el('strong', '', out.label || out.name));
      const size = out.before
        ? t('sizeChange', { before: formatBytes(out.before, lang), after: formatBytes(out.bytes.length, lang) })
        : formatBytes(out.bytes.length, lang);
      info.append(el('span', 'pt-result-size', size));
      if (out.note) info.append(el('p', 'pt-result-note', out.note));
      const a = el('a', 'btn btn-primary btn-sm', t('download'));
      a.href = urlFor(out.bytes, 'application/pdf');
      a.download = out.name;
      a.dataset.output = out.name;
      li.append(info, a);
      list.append(li);
    }
    const actions = el('div', 'pt-results-actions');
    if (outputs.length > 1) {
      actions.append(
        button(t('downloadZip'), 'btn btn-secondary', () => {
          const parts = makeZipParts(outputs.map((o) => ({ name: o.name, bytes: o.bytes })));
          const a = document.createElement('a');
          a.href = urlFor(parts, 'application/zip');
          a.download = zipName || 'pdf-files.zip';
          a.click();
        }, { action: 'zip' }),
      );
    } else {
      const poster = el('a', 'pt-poster-link', t('printAsPoster'));
      poster.href = strings.homeHref || '/';
      actions.append(poster);
    }
    els.results.append(list, actions);
    els.results.hidden = false;
  }

  els.input.addEventListener('change', async () => {
    const files = els.input.files;
    await accept(files);
    els.input.value = '';
  });
  for (const ev of ['dragenter', 'dragover']) {
    els.dropzone.addEventListener(ev, (e) => {
      e.preventDefault();
      els.dropzone.classList.add('is-dragover');
    });
  }
  els.dropzone.addEventListener('dragleave', () => els.dropzone.classList.remove('is-dragover'));
  // Files dropped anywhere on the page are taken (and never open as a new tab).
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    els.dropzone.classList.remove('is-dragover');
    if (e.dataTransfer?.files?.length) accept(e.dataTransfer.files);
  });

  els.run.addEventListener('click', async () => {
    if (controller) {
      controller.abort();
      return;
    }
    if (!runHandler) return;
    controller = new AbortController();
    els.run.textContent = t('cancel');
    els.reset.disabled = true;
    clearResults();
    els.progress.hidden = false;
    els.progress.value = 0;
    const started = performance.now();
    try {
      const result = await runHandler({ signal: controller.signal, progress: setProgress });
      showResults(result);
      setStatus(t('doneIn', { s: ((performance.now() - started) / 1000).toFixed(1) }), 'ok');
    } catch (err) {
      setStatus(err?.code === 'aborted' ? '' : describeError(err), err?.code === 'aborted' ? '' : 'error');
    } finally {
      controller = null;
      els.run.textContent = runLabel;
      els.reset.disabled = false;
      els.progress.hidden = true;
    }
  });

  els.reset.addEventListener('click', async () => {
    clearResults();
    setStatus('');
    els.files.replaceChildren();
    els.options.replaceChildren();
    els.run.disabled = true;
    els.workspace.hidden = true;
    els.dropzone.hidden = false;
    await resetCb();
  });

  return {
    t,
    lang,
    els,
    setStatus,
    describeError,
    onFiles(cb) { filesCb = cb; },
    onReset(cb) { resetCb = cb; },
    setRunHandler(fn) { runHandler = fn; },
    setRunEnabled(on) { els.run.disabled = !on; },
    openPicker() { els.input.click(); },
  };
}
```

- [ ] **Step 3: `src/js/pdftools/ui/image-prep.js`**

```js
/**
 * Make an image embeddable by pdf-lib: JPEG (EXIF orientation 1) and PNG pass through untouched;
 * rotated JPEGs and other formats (WebP, GIF, AVIF, BMP) are drawn to a canvas and re-encoded as JPEG 0.92.
 */
import { readJpegExifOrientation } from '../../exif.js';
import { PdfToolError } from '../core/pdf-io.js';

async function decode(bytes, type, orientation) {
  try {
    return await createImageBitmap(new Blob([bytes], { type }), { imageOrientation: orientation });
  } catch (err) {
    throw new PdfToolError('badImage', err?.message || String(err));
  }
}

export async function toEmbeddable(bytes, kind, mime = '') {
  const type = kind === 'png' ? 'image/png' : kind === 'jpg' ? 'image/jpeg' : mime || 'application/octet-stream';
  if (kind === 'png' || (kind === 'jpg' && readJpegExifOrientation(bytes) === 1)) {
    const bmp = await decode(bytes, type, 'none');
    const size = { width: bmp.width, height: bmp.height };
    bmp.close();
    return { kind, bytes, ...size };
  }
  const bmp = await decode(bytes, type, 'from-image');
  const canvas = document.createElement('canvas');
  canvas.width = bmp.width;
  canvas.height = bmp.height;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bmp, 0, 0);
  bmp.close();
  const blob = await new Promise((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new PdfToolError('badImage', 'encode failed'))), 'image/jpeg', 0.92);
  });
  return { kind: 'jpg', bytes: new Uint8Array(await blob.arrayBuffer()), width: canvas.width, height: canvas.height };
}
```

- [ ] **Step 4: `src/js/pdftools/ui/thumbs.js`**

```js
/** Lazy page thumbnails: pages render only when their holder scrolls near the viewport; canvases are cached. */
import { loadPdfDocument } from '../../pdf-reader.js';

export async function createThumbnailer(bytes, maxSide = 220) {
  const reader = await loadPdfDocument(bytes);
  const cache = new Map();
  const queue = [];
  let busy = false;
  let alive = true;

  async function pump() {
    if (busy) return;
    busy = true;
    while (queue.length && alive) {
      const holder = queue.shift();
      const page = Number(holder.dataset.page);
      try {
        if (!cache.has(page)) cache.set(page, (await reader.renderPreview(page, maxSide)).canvas);
        if (holder.isConnected) holder.replaceChildren(cache.get(page));
      } catch {
        holder.classList.add('pt-thumb-failed');
      }
    }
    busy = false;
  }

  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        observer.unobserve(entry.target);
        queue.push(entry.target);
      }
      pump();
    },
    { rootMargin: '300px' },
  );

  return {
    observe(holder) {
      const page = Number(holder.dataset.page);
      if (cache.has(page)) holder.replaceChildren(cache.get(page));
      else observer.observe(holder);
    },
    async destroy() {
      alive = false;
      observer.disconnect();
      queue.length = 0;
      cache.clear();
      await reader.destroy();
    },
  };
}
```

- [ ] **Step 5: `src/js/pdftools/main.js`**

```js
/** PDF tools entry: mounts the controller named by data-tool and preloads the libraries (offline use). */
import { getPdfLib, getPdfJs } from '../vendor-loaders.js';
import { createShell } from './ui/shell.js';
import { mountMerge } from './ui/merge-ui.js';
import { mountSplit } from './ui/split-ui.js';
import { mountOrganize } from './ui/organize-ui.js';

const MOUNTS = { merge: mountMerge, split: mountSplit, organize: mountOrganize };

function readStrings() {
  const node = document.getElementById('pdftools-i18n');
  return node ? JSON.parse(node.textContent) : {};
}

const root = document.getElementById('pdftool-app');
const mount = root && MOUNTS[root.dataset.tool];
if (mount) {
  mount(createShell(root, readStrings()), root.dataset.preset || '');
  getPdfLib();
  if (root.dataset.tool === 'organize') getPdfJs();
}
```

- [ ] **Step 6: Commit** (the three controllers follow in Tasks 15–16; the page errors on import until then, so commit together after Task 16 if you prefer a green build at every commit — do not deploy in between)

```bash
git add src/js/pdftools/ui/dom.js src/js/pdftools/ui/shell.js src/js/pdftools/ui/image-prep.js src/js/pdftools/ui/thumbs.js src/js/pdftools/main.js
git commit -m "feat(pdftools): UI shell, DOM helpers, image prep, lazy thumbnails, entry"
```

---

### Task 15: UI — merge (and JPG→PDF)

**Files:**
- Create: `src/js/pdftools/ui/merge-ui.js`

- [ ] **Step 1: Implement**

```js
/** Merge PDFs and images; the "images" preset is the JPG→PDF landing (same tool, page-size options first). */
import { sniffKind } from '../core/sniff.js';
import { openPdf, PdfToolError } from '../core/pdf-io.js';
import { baseName } from '../core/names.js';
import { mergeItems } from '../ops/merge.js';
import { toEmbeddable } from './image-prep.js';
import { el, button, iconButton, selectField } from './dom.js';

export function mountMerge(shell, preset) {
  const { t, els } = shell;
  let items = [];
  let nextId = 1;
  const opts = { pageSize: preset === 'images' ? 'fit' : 'a4', orientation: 'auto', marginMm: 0 };

  shell.onFiles(async (files) => {
    for (const f of files) items.push(await prepare(f));
    renderOptions();
    renderList();
  });
  shell.onReset(async () => {
    items = [];
  });
  shell.setRunHandler(async ({ signal, progress }) => {
    const ok = items.filter((i) => !i.error);
    const base = baseName(ok[0].name);
    const bytes = await mergeItems(
      ok.map(({ kind, bytes, name }) => ({ kind, bytes, name })),
      { ...opts, title: base, signal, onProgress: progress },
    );
    return {
      outputs: [{ name: `${base}_merged.pdf`, bytes, before: ok.reduce((n, i) => n + i.origSize, 0) }],
    };
  });

  async function prepare(f) {
    const id = nextId++;
    const kind = sniffKind(f.bytes, f.mime);
    try {
      if (kind === 'pdf') {
        const doc = await openPdf(f.bytes);
        const n = doc.getPageCount();
        return { id, name: f.name, kind: 'pdf', bytes: f.bytes, origSize: f.bytes.length, info: n === 1 ? t('onePage') : t('pages', { n }) };
      }
      if (kind) {
        const img = await toEmbeddable(f.bytes, kind, f.mime);
        return { id, name: f.name, kind: img.kind, bytes: img.bytes, origSize: f.bytes.length, info: t('image', { w: img.width, h: img.height }) };
      }
      throw new PdfToolError('unsupported');
    } catch (err) {
      return { id, name: f.name, error: shell.describeError(err, f.name) };
    }
  }

  function move(from, to) {
    if (to < 0 || to >= items.length || from === to) return;
    const [item] = items.splice(from, 1);
    items.splice(to, 0, item);
    renderList();
  }

  function renderList() {
    const ul = el('ul', 'pt-file-list');
    items.forEach((item, i) => {
      const li = el('li', `pt-file${item.error ? ' is-error' : ''}`);
      li.dataset.id = String(item.id);
      li.draggable = true;
      const actions = el('span', 'pt-file-actions');
      actions.append(
        iconButton('↑', t('moveUp'), i === 0, () => move(i, i - 1), 'up'),
        iconButton('↓', t('moveDown'), i === items.length - 1, () => move(i, i + 1), 'down'),
        iconButton('×', t('remove'), false, () => {
          items.splice(i, 1);
          renderList();
        }, 'remove'),
      );
      li.append(el('span', 'pt-file-name', item.name), el('span', 'pt-file-info', item.error || item.info), actions);
      li.addEventListener('dragstart', (e) => {
        e.dataTransfer.setData('text/x-pt-item', String(item.id));
        li.classList.add('is-dragging');
      });
      li.addEventListener('dragend', () => li.classList.remove('is-dragging'));
      li.addEventListener('drop', (e) => {
        const id = e.dataTransfer.getData('text/x-pt-item');
        if (!id) return;
        e.stopPropagation();
        e.preventDefault();
        move(items.findIndex((x) => String(x.id) === id), i);
      });
      ul.append(li);
    });
    els.files.replaceChildren(ul, button(t('addMore'), 'btn btn-secondary btn-sm', () => shell.openPicker(), { action: 'add' }));
    shell.setRunEnabled(items.some((x) => !x.error));
  }

  function renderOptions() {
    if (els.options.childElementCount) return;
    els.options.append(
      selectField('pt-img-size', t('imgPageSize'), [['fit', t('sizeFit')], ['a4', t('sizeA4')], ['letter', t('sizeLetter')]], opts.pageSize, (v) => { opts.pageSize = v; }),
      selectField('pt-img-ori', t('imgOrientation'), [['auto', t('oriAuto')], ['portrait', t('oriPortrait')], ['landscape', t('oriLandscape')]], opts.orientation, (v) => { opts.orientation = v; }),
      selectField('pt-img-margin', t('imgMargin'), [['0', t('marginNone')], ['10', t('margin10')]], String(opts.marginMm), (v) => { opts.marginMm = Number(v); }),
    );
  }
}
```

Note: the drop handler on a list row calls `stopPropagation()` only for internal reorders, so files dragged in from the desktop still reach the shell's window `drop` handler and are appended.

- [ ] **Step 2: Smoke-check in the browser**

Run: `python scripts/build.py`, then start the preview (`preview_start` name `wpm-dist`, port 8091) and open `http://localhost:8091/merge-pdf/`. `read_console_messages` must show no errors; the drop zone is visible. (The full flow is asserted in Task 17.)

- [ ] **Step 3: Commit**

```bash
git add src/js/pdftools/ui/merge-ui.js
git commit -m "feat(pdftools): merge / JPG-to-PDF page controller"
```

---

### Task 16: UI — split and organize

**Files:**
- Create: `src/js/pdftools/ui/split-ui.js`, `src/js/pdftools/ui/organize-ui.js`

- [ ] **Step 1: `src/js/pdftools/ui/split-ui.js`**

```js
/** Split one PDF by ranges, every N pages, or file size. */
import { sniffKind } from '../core/sniff.js';
import { openPdf, PdfToolError } from '../core/pdf-io.js';
import { parseRanges } from '../core/ranges.js';
import { planEveryN } from '../core/split-plan.js';
import { baseName, outName, uniqueNames } from '../core/names.js';
import { formatBytes } from '../core/format.js';
import { splitByParts, extractToOne, splitBySize } from '../ops/split.js';
import { el, radioGroup, inputField } from './dom.js';

const RANGE_MESSAGES = { empty: 'rangesEmpty', syntax: 'rangesSyntax', zero: 'rangesZero', reversed: 'rangesReversed', outOfRange: 'rangesOutOfRange' };

export function mountSplit(shell) {
  const { t, els } = shell;
  let src = null;
  let srcName = '';
  let pageCount = 0;
  const state = { mode: 'ranges', ranges: '', out: 'perRange', n: 1, mb: 10 };
  let rangesUi = null;

  shell.onFiles(async (files) => {
    const f = files[0];
    if (files.length > 1) shell.setStatus(t('onePdfOnly', { name: f.name }), 'warn');
    try {
      if (sniffKind(f.bytes, f.mime) !== 'pdf') throw new PdfToolError('unsupported');
      src = await openPdf(f.bytes);
      srcName = f.name;
      pageCount = src.getPageCount();
      const info = pageCount === 1 ? t('onePage') : t('pages', { n: pageCount });
      const row = el('div', 'pt-file');
      row.append(el('span', 'pt-file-name', f.name), el('span', 'pt-file-info', `${info} · ${formatBytes(f.bytes.length, shell.lang)}`));
      els.files.replaceChildren(row);
      state.ranges = pageCount > 1 ? `1-${Math.ceil(pageCount / 2)}, ${Math.ceil(pageCount / 2) + 1}-` : '1';
      renderOptions();
    } catch (err) {
      src = null;
      els.files.replaceChildren();
      els.options.replaceChildren();
      shell.setStatus(shell.describeError(err, f.name), 'error');
      shell.setRunEnabled(false);
    }
  });
  shell.onReset(async () => {
    src = null;
  });

  shell.setRunHandler(async ({ signal, progress }) => {
    const base = baseName(srcName);
    if (state.mode === 'ranges') {
      const parsed = parseRanges(state.ranges, pageCount);
      if (state.out === 'one') {
        return { outputs: [{ name: outName(base, 'selected'), label: t('selectedPages'), bytes: await extractToOne(src, parsed.ranges) }] };
      }
      return finish(base, await splitByParts(src, parsed.ranges, { signal, onProgress: progress }));
    }
    if (state.mode === 'everyN') {
      return finish(base, await splitByParts(src, planEveryN(pageCount, state.n), { signal, onProgress: progress }));
    }
    const limit = Math.floor(state.mb * 1024 * 1024 * 0.98);
    return finish(base, await splitBySize(src, limit, { signal, onProgress: progress }));
  });

  function finish(base, parts) {
    const names = uniqueNames(parts.map((p) => outName(base, p.start === p.end ? `p${p.start}` : `p${p.start}-${p.end}`)));
    return {
      zipName: `${base}_split.zip`,
      outputs: parts.map((p, i) => ({
        name: names[i],
        bytes: p.bytes,
        label: p.start === p.end ? t('partPage', { start: p.start }) : t('partPages', { start: p.start, end: p.end }),
        note: p.oversize ? t('oversize', { start: p.start, size: formatBytes(p.bytes.length, shell.lang) }) : '',
      })),
    };
  }

  function validate() {
    let ok = Boolean(src);
    if (rangesUi) {
      rangesUi.error.hidden = true;
      if (state.mode === 'ranges') {
        const parsed = parseRanges(state.ranges, pageCount);
        if (!parsed.ok) {
          rangesUi.error.textContent = t(RANGE_MESSAGES[parsed.code], { token: parsed.token, n: pageCount });
          rangesUi.error.hidden = false;
          ok = false;
        }
      }
    }
    if (state.mode === 'everyN' && !(state.n >= 1)) ok = false;
    if (state.mode === 'size' && !(state.mb >= 0.5)) ok = false;
    shell.setRunEnabled(ok);
  }

  function renderOptions() {
    const mode = radioGroup('pt-mode', t('splitMode'), [['ranges', t('modeRanges')], ['everyN', t('modeEveryN')], ['size', t('modeSize')]], state.mode, (v) => {
      state.mode = v;
      renderOptions();
    });
    const parts = [mode];
    rangesUi = null;
    if (state.mode === 'ranges') {
      rangesUi = inputField('pt-ranges', t('rangesLabel'), { value: state.ranges, placeholder: '1-3, 5, 8-', hint: t('rangesHint') }, (v) => {
        state.ranges = v;
        validate();
      });
      parts.push(
        rangesUi.wrap,
        radioGroup('pt-out', t('rangesOutput'), [['perRange', t('outPerRange')], ['one', t('outOne')]], state.out, (v) => { state.out = v; }),
      );
    } else if (state.mode === 'everyN') {
      parts.push(inputField('pt-every-n', t('everyNLabel'), { type: 'number', value: state.n, min: 1, step: 1 }, (v) => {
        state.n = Math.floor(Number(v));
        validate();
      }).wrap);
    } else {
      parts.push(inputField('pt-size-mb', t('sizeLabel'), { type: 'number', value: state.mb, min: 0.5, step: 0.5 }, (v) => {
        state.mb = Number(v);
        validate();
      }).wrap);
    }
    els.options.replaceChildren(...parts);
    validate();
  }
}
```

- [ ] **Step 2: `src/js/pdftools/ui/organize-ui.js`**

```js
/** Delete, rotate and reorder the pages of one PDF. */
import { sniffKind } from '../core/sniff.js';
import { openPdf, PdfToolError, checkAbort } from '../core/pdf-io.js';
import { baseName, outName } from '../core/names.js';
import { organizePages } from '../ops/organize.js';
import { createThumbnailer } from './thumbs.js';
import { el, button, iconButton } from './dom.js';

export function mountOrganize(shell) {
  const { t, els } = shell;
  let src = null;
  let srcName = '';
  let srcSize = 0;
  let pages = [];
  let thumbs = null;

  const fresh = () => src.getPageIndices().map((index) => ({ index, rotate: 0, deleted: false }));

  shell.onFiles(async (files) => {
    const f = files[0];
    if (files.length > 1) shell.setStatus(t('onePdfOnly', { name: f.name }), 'warn');
    await thumbs?.destroy();
    thumbs = null;
    try {
      if (sniffKind(f.bytes, f.mime) !== 'pdf') throw new PdfToolError('unsupported');
      src = await openPdf(f.bytes);
      srcName = f.name;
      srcSize = f.bytes.length;
      els.files.replaceChildren(el('p', 'pt-file-info', t('readingPages')));
      thumbs = await createThumbnailer(f.bytes);
      pages = fresh();
      render();
    } catch (err) {
      src = null;
      els.files.replaceChildren();
      shell.setStatus(shell.describeError(err, f.name), 'error');
      shell.setRunEnabled(false);
    }
  });
  shell.onReset(async () => {
    await thumbs?.destroy();
    thumbs = null;
    src = null;
    pages = [];
  });
  shell.setRunHandler(async ({ signal }) => {
    checkAbort(signal);
    const bytes = await organizePages(src, pages.filter((p) => !p.deleted));
    return { outputs: [{ name: outName(baseName(srcName), 'edited'), bytes, before: srcSize }] };
  });

  function move(from, to) {
    if (to < 0 || to >= pages.length || from === to) return;
    const [p] = pages.splice(from, 1);
    pages.splice(to, 0, p);
    render();
  }

  function render() {
    const grid = el('div', 'pt-pages');
    pages.forEach((p, i) => {
      const fig = el('figure', `pt-page${p.deleted ? ' is-deleted' : ''}`);
      fig.dataset.index = String(p.index);
      fig.draggable = true;
      const holder = el('div', `pt-thumb pt-rot-${p.rotate}`);
      holder.dataset.page = String(p.index + 1);
      const bar = el('div', 'pt-page-actions');
      bar.append(
        iconButton('←', t('moveLeft'), i === 0, () => move(i, i - 1), 'left'),
        iconButton('↻', t('rotate'), false, () => {
          p.rotate = (p.rotate + 90) % 360;
          render();
        }, 'rotate'),
        iconButton(p.deleted ? '↺' : '×', p.deleted ? t('restore') : t('delete'), false, () => {
          p.deleted = !p.deleted;
          render();
        }, 'delete'),
        iconButton('→', t('moveRight'), i === pages.length - 1, () => move(i, i + 1), 'right'),
      );
      fig.append(holder, el('figcaption', 'pt-page-num', String(p.index + 1)), bar);
      fig.addEventListener('dragstart', (e) => {
        e.dataTransfer.setData('text/x-pt-page', String(i));
        fig.classList.add('is-dragging');
      });
      fig.addEventListener('dragend', () => fig.classList.remove('is-dragging'));
      fig.addEventListener('drop', (e) => {
        const from = e.dataTransfer.getData('text/x-pt-page');
        if (from === '') return;
        e.stopPropagation();
        e.preventDefault();
        move(Number(from), i);
      });
      grid.append(fig);
      thumbs.observe(holder);
    });
    els.files.replaceChildren(grid, button(t('resetAll'), 'btn btn-secondary btn-sm', () => {
      pages = fresh();
      render();
    }, { action: 'reset-pages' }));
    const kept = pages.filter((p) => !p.deleted).length;
    shell.setStatus(kept ? t('keptOf', { kept, total: pages.length }) : t('noPagesLeft'), kept ? '' : 'error');
    shell.setRunEnabled(kept > 0);
  }
}
```

- [ ] **Step 3: Build, run fast tests, smoke-check the three pages**

Run: `python scripts/build.py && python -m pytest -q tests/test_build_and_seo.py tests/test_js_units.py`
Expected: pass. Then in the preview (`wpm-dist`), open `/merge-pdf/`, `/split-pdf/`, `/delete-pdf-pages/`, `/ru/split-pdf/`; `read_console_messages` → no errors on any of them. After a rebuild the pane may keep old JS: reload with `location.reload()` and, if needed, `fetch(url, {cache: 'reload'})` for the changed modules.

- [ ] **Step 4: Commit**

```bash
git add src/js/pdftools/ui/split-ui.js src/js/pdftools/ui/organize-ui.js
git commit -m "feat(pdftools): split and organize page controllers"
```

---

### Task 17: End-to-end test in headless Chrome

**Files:**
- Create: `tests/e2e_support.py`, `tests/test_e2e_pdftools.py`

- [ ] **Step 1: `tests/e2e_support.py`** — reusable server + Chrome runner

```python
"""Serve dist/ plus a test harness to headless Chrome and collect the JSON report it POSTs back."""

from __future__ import annotations

import http.server
import json
import pathlib
import re
import socketserver
import subprocess
import tempfile
import threading

CHROME_PATH = pathlib.Path(r"C:\Program Files\Google\Chrome\Application\chrome.exe")
BEACON_RE = re.compile(r'\s*<script defer src="https://static\.cloudflareinsights\.com/[^>]*></script>')
CONTENT_TYPES = {".pdf": "application/pdf", ".jpg": "image/jpeg", ".png": "image/png", ".webp": "image/webp"}


def site_csp(dist: pathlib.Path) -> str:
    html = (dist / "index.html").read_text(encoding="utf-8")
    return re.search(r'<meta http-equiv="Content-Security-Policy" content="([^"]+)">', html).group(1)


def run_harness(dist: pathlib.Path, fixtures: pathlib.Path, runner_js: str, timeout: float = 90) -> dict:
    harness = (
        '<!doctype html><html lang="en"><head><meta charset="utf-8">'
        f'<meta http-equiv="Content-Security-Policy" content="{site_csp(dist)}">'
        '<title>E2E</title></head><body><div id="status">Running</div>'
        '<script type="module" src="/__test__/runner.js"></script></body></html>'
    )
    report: dict = {}
    done = threading.Event()

    class Handler(http.server.SimpleHTTPRequestHandler):
        def __init__(self, *args, **kwargs):
            super().__init__(*args, directory=str(dist), **kwargs)

        def log_message(self, *args):
            pass

        def _send(self, body: bytes, ctype: str) -> None:
            self.send_response(200)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self):
            route = self.path.split("?", 1)[0]
            if route == "/__test__/harness.html":
                return self._send(harness.encode(), "text/html; charset=utf-8")
            if route == "/__test__/runner.js":
                return self._send(runner_js.encode(), "application/javascript; charset=utf-8")
            if route.startswith("/__test__/fixtures/"):
                path = fixtures / pathlib.Path(route).name
                if path.is_file():
                    return self._send(path.read_bytes(), CONTENT_TYPES.get(path.suffix, "application/octet-stream"))
            page = dist / route.lstrip("/")
            if route.endswith("/"):
                page = page / "index.html"
            if page.suffix == ".html" and page.is_file():
                return self._send(BEACON_RE.sub("", page.read_text(encoding="utf-8")).encode(), "text/html; charset=utf-8")
            return super().do_GET()

        def do_POST(self):
            if self.path == "/__test__/report":
                raw = self.rfile.read(int(self.headers.get("Content-Length", "0")))
                report.update(json.loads(raw.decode("utf-8")))
                self._send(b'{"ok":true}', "application/json")
                done.set()
                return
            self.send_response(404)
            self.end_headers()

    class Server(socketserver.ThreadingMixIn, http.server.HTTPServer):
        daemon_threads = True

    server = Server(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as profile:
        chrome = subprocess.Popen(
            [
                str(CHROME_PATH), "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
                "--window-size=1280,900", f"--user-data-dir={profile}",
                f"http://127.0.0.1:{server.server_address[1]}/__test__/harness.html",
            ],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        try:
            assert done.wait(timeout=timeout), "Timed out waiting for the browser report"
        finally:
            chrome.terminate()
            try:
                chrome.wait(timeout=5)
            except subprocess.TimeoutExpired:
                chrome.kill()
            server.shutdown()
            server.server_close()
    return report
```

- [ ] **Step 2: `tests/test_e2e_pdftools.py`**

```python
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
```

Notes for the implementer:
- `tests/` has no `__init__.py`; pytest's rootdir import mode puts `tests/` on `sys.path`, so `from e2e_support import ...` works. If it does not, add `sys.path.insert(0, str(pathlib.Path(__file__).parent))` at the top.
- The organize steps click "←" three times on the element with `data-index="3"`; the element is re-created on every render, so the selector is re-evaluated each time (that is why it is inside the loop).
- If the size split yields only one part (fixture too small), raise the noise image to 450×450; if every part is a single oversize page, lower it to 200×200. Never set the limit below 0.5 MB (the UI minimum).

- [ ] **Step 3: Run the e2e tests**

Run: `python scripts/build.py && python -m pytest -q tests/test_e2e_pdftools.py tests/test_e2e_browser.py`
Expected: both pass. On failure read `rep["failure"]` in the assertion message — it carries the JS stack.

- [ ] **Step 4: Commit**

```bash
git add tests/e2e_support.py tests/test_e2e_pdftools.py
git commit -m "test: headless-Chrome e2e for merge, split (ranges, size) and organize pages"
```

---

### Task 18: Final verification

- [ ] **Step 1: Full test suite**

Run:
```bash
python scripts/build.py && python scripts/check_content.py && python -m pytest -q tests/
```
Expected: everything passes.

- [ ] **Step 2: Visual check in the preview (`wpm-dist`)**

For `/pdf-tools/`, `/merge-pdf/`, `/jpg-to-pdf/`, `/split-pdf/`, `/delete-pdf-pages/` and `/de/merge-pdf/`: no console errors; header shows exactly "Poster Maker" + "PDF Tools"; drop a fixture and run once on each tool; take one desktop screenshot of the split results and one 375×812 screenshot of the organize grid (`resize_window` preset mobile, then back to desktop).

- [ ] **Step 3: Report**

Summarise for Pavel: pages added (25), what each tool does, test counts, the two screenshots, and that nothing is merged/deployed — merging `pdf-tools` into `main` deploys it (GitHub Pages) and IndexNow pings the 25 new URLs automatically. Stage 2 (compress) plan comes next.

---

## Self-review notes (filled in while writing)

- Spec §1 pages: 5 of 6 here (compress is Stage 2, spec §4). Nav change, navLabel rename and cross-links: Task 9, Task 10 (poster splitter ↔ split-pdf), shell "Print this as a poster" link (Task 14).
- Spec §2: template + build (Task 12), modules (Tasks 1–7, 14–16), vendor-loaders refactor (Task 1), main-thread with yields (`yieldToUi` in ops). Worker is Stage 2 only.
- Spec §3.1–3.5: ranges (Tasks 2, 16), every N (Tasks 4, 16), by size (Tasks 4, 7, 16), merge + images (Tasks 6, 14, 15), organize (Tasks 7, 16). §3.8 errors/limits: `PdfToolError` codes + `describeError`, 300 MB warning, cancel via `AbortController`, before→after sizes, ZIP.
- Spec §5 tests: Node units (Tasks 2–7), build/SEO (Tasks 9, 12), e2e incl. phone width (Task 17). Compress tests are Stage 2.
- Names are consistent across tasks: `parseRanges`/`rangesToIndices`, `planEveryN`/`planBySize`, `makeZip`/`crc32`, `sniffKind`, `baseName`/`outName`/`uniqueNames`, `formatBytes`/`fill`, `PdfToolError`/`openPdf`/`newPdf`/`savePdf`/`copyIntoNew`/`yieldToUi`/`checkAbort`, `imagePlacement`/`mergeItems`, `splitByParts`/`extractToOne`/`splitBySize`, `organizePages`, shell API (`t`, `lang`, `els`, `setStatus`, `describeError`, `onFiles`, `onReset`, `setRunHandler`, `setRunEnabled`, `openPicker`), run handler returns `{ outputs, zipName? }`.
