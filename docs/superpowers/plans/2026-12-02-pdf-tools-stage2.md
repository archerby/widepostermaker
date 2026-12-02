# PDF tools — Stage 2 (compress-pdf) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add `/compress-pdf/` (× 5 locales) to widepostermaker.com: four compression levels that run entirely in the browser — levels 1–3 recompress the images inside the PDF in a Web Worker, level 4 "Maximum" rasterises every page — and switch it on across the hub, related blocks and the split tool's "too big" notice.

**Architecture:** A DOM-free core (`core/png-predictor.js`, `ops/compress-images.js`, `ops/compress.js`) walks the PDF with pdf-lib, picks eligible image XObjects, undoes PNG predictors and asks an injected *codec* to re-encode them as JPEG; Node unit tests drive it with a fake codec. The browser codec (`ops/image-codec.js`) uses `createImageBitmap` + `OffscreenCanvas` and runs inside a module worker (`compress-worker.js`) started by `ui/compress-runner.js`, which falls back to the main thread when the worker or `OffscreenCanvas` is unavailable. Level 4 (`ops/compress-raster.js`) renders pages with the already-vendored pdf.js on the main thread and rebuilds the PDF from JPEGs. The page reuses stage 1's shell, template and build branch.

**Tech Stack:** pdf-lib 1.17.1, pdf.js 6.5.438 (both vendored), `DecompressionStream`, `createImageBitmap`, `OffscreenCanvas`, module Web Worker; Python-stdlib SSG; Node 20 `node --test`; pytest + PyMuPDF + pypdf + Pillow; headless Chrome.

**Spec:** `docs/superpowers/specs/2026-12-02-pdf-tools-design.md` §1, §2.2, §2.3, §3.6, §3.7, §3.8, §5. Stage 1 plan (conventions, commands): `docs/superpowers/plans/2026-12-02-pdf-tools-stage1.md`.

**Branch / checkout:** worktree `E:\pasha\repos\widepostermaker-compress`, branch `pdf-compress` (from `main` 2852aba). Never merge or push `main` — merging deploys. Run every command from the worktree root with the Bash tool.

> **Execution note (2026-12-02):** All tasks done on branch `pdf-compress` (34 commits over main 2852aba; not merged, not pushed). Reviews changed the code after the blocks below were written — **the repository is authoritative** for every file in this plan. Main post-plan changes: level 4 destroys the pdf.js *loading task* (the 6.5 document has no `destroy`); the codec strips JPEG EXIF orientation itself (`exif.js withoutExifOrientation`) because Chrome applies it despite `imageOrientation: 'none'`; `openPdf` recovers `/Encrypt` along the `/Prev` chain and `/Info`/`/ID` from the last-startxref section (linearized files with xref streams lost them in pdf-lib); `longestPageSide(lib, doc)` reads the inherited MediaBox × `/UserUnit`; `compressPdf` prunes and drops thumbnails *before* recompressing (and prunes again after); unfiltered images are eligible (`inflate: false`); `inflate(bytes, expectedLength)` tolerates a missing Adler-32; `unpredictPng` works in place; the worker preloads pdf-lib before `ready`; pdf.js JBIG2/OpenJPEG decoders (wasm + JS fallbacks) are vendored in `src/vendor/pdfjs/wasm/` and passed via `pdfJsDocumentOptions()` in `vendor-loaders.js` (fixes blank JBIG2/CCITT/JPX in level 4, organize thumbnails and the tiler); runner races `ready` against abort; `runLevel` snapshot; shell `setRunEnabled` is deferred while a run is in progress; radios no longer inherit `.field input` sizing (split page too). Measured: photo PDF −89 % (L2) / −95 % (L4); real scans −46…−77 % at L2, text/links/forms/bookmarks identical on 26 real-file outputs.

**Deviations from the spec (decided while planning, keep them):**
1. File layout follows stage 1, not spec §2.2's `tools/` folder: pure code in `core/` and `ops/`, DOM code in `ui/`. `tools/compress.js` → `ops/compress.js` (pure orchestration) + `ui/compress-runner.js` (worker/main-thread choice) + `ui/compress-ui.js` (page controller). The worker entry is `src/js/pdftools/compress-worker.js`. `ops/image-codec.js` holds the canvas JPEG encoder (browser-only, page or worker).
2. **Level 4 runs on the main thread**, not in the worker: pdf.js rendering needs a document (fonts, canvas factory), and pdf.js already parses in its own worker; the page stays responsive because rendering and `toBlob` are asynchronous and we yield between pages. Levels 1–3 run in the worker as specified.
3. **DPI estimate uses longest sides**: `effectiveDpi = max(imgW, imgH) / (longestPageSidePt / 72)`, where `longestPageSidePt` is the largest MediaBox side over all pages. For a page-filling image this equals the spec's width rule; for a landscape image on a rotated/portrait page or a wide banner it estimates *lower* DPI, so it downscales less — strictly more conservative, which is the spec's intent.
4. **"Already optimized" threshold**: the output is offered only if it is at least 1 % smaller (`after < before × 0.99`). pdf-lib's re-save alone can shave a few bytes off a text PDF; a download that saves nothing is not useful.
5. Extra safety rules found while planning (all "skip as-is", spec §3.6 spirit): images that are themselves another image's `/SMask` or `/Mask`; colour-key masks (`/Mask` array); a base image whose `/SMask` has `/Matte`; DCT with `/DecodeParms /ColorTransform`; Flate predictor params that disagree with the image (Colors/Columns/BitsPerComponent); TIFF predictor 2; images above 36 megapixels; Flate data that does not inflate cleanly.
6. Extra structural clean-up on levels 1–3: objects unreachable from the trailer (`/Root`, `/Info`) are deleted before saving (old incremental-update revisions, orphaned thumbnails, dead fonts). Cheap, often a big win on edited scans, and good for privacy.
7. Compress accepts several PDFs at once; each gets its own result row ("before → after", "N % smaller", or "already optimized" with no download). With one file, errors go to the status line like the other tools.
8. `/Thumb` streams are deleted from the file, not only unlinked (pdf-lib writes orphans).

---

## File map

Created:

| path | responsibility |
| --- | --- |
| `src/js/pdftools/core/png-predictor.js` | `unpredictPng(data, { rowBytes, bpp, rows })` — undo PNG filter types 0–4 |
| `src/js/pdftools/ops/compress-images.js` | `LEVELS`, `MAX_PIXELS`, `REPLACE_RATIO`, `classifyImage`, `findImages`, `longestPageSide`, `targetSize`, `inflate`, `recompressImages`, `removeThumbnails`, `pruneUnreachable` |
| `src/js/pdftools/ops/compress.js` | `compressPdf(bytes, { level, codec, signal, onProgress })`, `worthKeeping(before, after)` |
| `src/js/pdftools/ops/image-codec.js` | `canvasCodec({ offscreen })` — JPEG re-encoder (browser only) |
| `src/js/pdftools/ops/compress-raster.js` | `RASTER`, `rasterScale(wPt, hPt)`, `rasterizePdf(bytes, { signal, onProgress })` (browser main thread) |
| `src/js/pdftools/compress-worker.js` | module worker entry for levels 1–3 |
| `src/js/pdftools/ui/compress-runner.js` | `createCompressRunner()` — worker with main-thread fallback, cancel = terminate + restart |
| `src/js/pdftools/ui/compress-ui.js` | `mountCompress(shell)` — file list, level radios, raster warning, run handler |
| `tests/js/image-fixtures.mjs` | `pngFilterRows`, `gradient`, `makeImagePdf`, `imageInfo`, `fakeCodec` |
| `tests/js/png-predictor.test.mjs`, `tests/js/compress-classify.test.mjs`, `tests/js/compress.test.mjs` | Node unit tests |
| `tests/test_e2e_compress.py` | headless-Chrome e2e for `/compress-pdf/` |
| `content/pages/<loc>/compress-pdf.json` | 5 content pages |

Modified: `src/js/pdftools/main.js`, `src/js/pdftools/ui/shell.js` (rows without a download, note links, `hrefs`), `src/js/pdftools/ui/split-ui.js` (oversize note links to compression), `scripts/build.py` (`PDFTOOL_KINDS`, tokens, `compressHref`, worker URL cache-busting, llms.txt sentence), `scripts/check_content.py`, `content/i18n/*.json`, `content/pages/*/{pdf-tools,merge-pdf,split-pdf,index}.json`, `src/css/style.css`, `tests/test_build_and_seo.py`.

Commands (from the worktree root):
- Node tests: `node --test tests/js/*.test.mjs`
- build: `python scripts/build.py`
- content check: `python scripts/check_content.py`
- fast tests: `python -m pytest -q tests/test_build_and_seo.py tests/test_js_units.py`
- e2e (local; Chrome at `C:\Program Files\Google\Chrome\Application\chrome.exe`): `python -m pytest -q tests/test_e2e_compress.py tests/test_e2e_pdftools.py tests/test_e2e_browser.py`

Every commit message ends with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

pdf-lib facts used below (verified in a spike on 2026-12-02): loaded streams are `PDFRawStream` (`.dict`, `.contents`); `PDFName.of(x)` and `PDFRef.of(n, g)` are interned (compare with `===`); `PDFNull` is an instance and `PDFBool.True` a singleton; `ctx.obj({...})` turns JS strings into names; `PDFDict.fromMapWithContext(map, ctx)` + `PDFRawStream.of(dict, bytes)` build a stream and its `/Length` is rewritten on save; `ctx.assign(ref, obj)` replaces, `ctx.delete(ref)` removes; `ctx.trailerInfo` has `Root`, `Info`, `Encrypt`, `ID`; pdf-lib saves every object in the context, including orphans. Constructor names are minified — always use `instanceof`.

---

### Task 0: Baseline

- [ ] **Step 1:** In the worktree run `node --test tests/js/*.test.mjs` and `python scripts/build.py && python scripts/check_content.py && python -m pytest -q tests/test_build_and_seo.py tests/test_js_units.py`. Expected: all pass (stage 1 state). Record the counts.

---

### Task 1: PNG predictor

**Files:** Create `src/js/pdftools/core/png-predictor.js`, `tests/js/image-fixtures.mjs` (first part), `tests/js/png-predictor.test.mjs`.

- [ ] **Step 1: Fixture helpers (independent PNG filter encoder)**

`tests/js/image-fixtures.mjs`:

```js
/** Fixtures for the compress tests: PNG row filters, image PDFs built object by object, a fake codec. */
import { getPdfLib } from '../../src/js/vendor-loaders.js';

/** Encode raw rows with PNG filters (types cycle per row): rows × (1 + rowBytes). Written independently of the decoder. */
export function pngFilterRows(raw, rowBytes, bpp, types) {
  const rows = raw.length / rowBytes;
  const out = new Uint8Array(rows * (rowBytes + 1));
  for (let y = 0; y < rows; y += 1) {
    const type = types[y % types.length];
    out[y * (rowBytes + 1)] = type;
    for (let i = 0; i < rowBytes; i += 1) {
      const x = raw[y * rowBytes + i];
      const a = i >= bpp ? raw[y * rowBytes + i - bpp] : 0;
      const b = y > 0 ? raw[(y - 1) * rowBytes + i] : 0;
      const c = y > 0 && i >= bpp ? raw[(y - 1) * rowBytes + i - bpp] : 0;
      let pred = 0;
      if (type === 1) pred = a;
      else if (type === 2) pred = b;
      else if (type === 3) pred = (a + b) >> 1;
      else if (type === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        pred = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      out[y * (rowBytes + 1) + 1 + i] = (x - pred) & 0xff;
    }
  }
  return out;
}

/** w × h × comps bytes with a smooth, seeded pattern (not constant, so every filter type matters). */
export function gradient(w, h, comps, seed = 1) {
  const out = new Uint8Array(w * h * comps);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      for (let c = 0; c < comps; c += 1) out[(y * w + x) * comps + c] = (x * 7 + y * 3 + c * 50 + seed * 13 + ((x * y) % 17)) & 0xff;
    }
  }
  return out;
}
```

- [ ] **Step 2: Failing test** — `tests/js/png-predictor.test.mjs`:

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { unpredictPng } from '../../src/js/pdftools/core/png-predictor.js';
import { pngFilterRows, gradient } from './image-fixtures.mjs';

for (const [label, types] of [['None', [0]], ['Sub', [1]], ['Up', [2]], ['Average', [3]], ['Paeth', [4]], ['mixed', [0, 1, 2, 3, 4]]]) {
  for (const comps of [1, 3]) {
    test(`unpredictPng undoes ${label} rows (${comps} component${comps > 1 ? 's' : ''})`, () => {
      const w = 13;
      const h = 7;
      const raw = gradient(w, h, comps, comps);
      const filtered = pngFilterRows(raw, w * comps, comps, types);
      assert.deepEqual(unpredictPng(filtered, { rowBytes: w * comps, bpp: comps, rows: h }), raw);
    });
  }
}

test('unpredictPng ignores trailing bytes after the last row', () => {
  const raw = gradient(4, 3, 3);
  const filtered = pngFilterRows(raw, 12, 3, [4]);
  const padded = new Uint8Array(filtered.length + 5);
  padded.set(filtered);
  assert.deepEqual(unpredictPng(padded, { rowBytes: 12, bpp: 3, rows: 3 }), raw);
});

test('unpredictPng rejects short data and unknown filter types', () => {
  const filtered = pngFilterRows(gradient(4, 3, 1), 4, 1, [1]);
  assert.throws(() => unpredictPng(filtered.subarray(0, filtered.length - 1), { rowBytes: 4, bpp: 1, rows: 3 }), /short/);
  const bad = filtered.slice();
  bad[5] = 7; // row 2 filter byte
  assert.throws(() => unpredictPng(bad, { rowBytes: 4, bpp: 1, rows: 3 }), /filter type 7/);
});
```

- [ ] **Step 3:** `node --test tests/js/png-predictor.test.mjs` → FAIL (module not found).

- [ ] **Step 4: Implement** `src/js/pdftools/core/png-predictor.js`:

```js
/**
 * Undo PNG row filters, as used by PDF /FlateDecode /DecodeParms /Predictor 10–15: every row is one
 * filter-type byte (0 None, 1 Sub, 2 Up, 3 Average, 4 Paeth) followed by rowBytes filtered bytes.
 * bpp = bytes per pixel (left neighbour distance). Pure; throws on short data or an unknown type.
 */
export function unpredictPng(data, { rowBytes, bpp, rows }) {
  const stride = rowBytes + 1;
  if (data.length < stride * rows) throw new Error(`PNG predictor: short data (${data.length} < ${stride * rows})`);
  const out = new Uint8Array(rowBytes * rows);
  for (let y = 0; y < rows; y += 1) {
    const type = data[y * stride];
    const src = y * stride + 1;
    const dst = y * rowBytes;
    const up = dst - rowBytes;
    if (type > 4) throw new Error(`PNG predictor: filter type ${type} in row ${y}`);
    for (let i = 0; i < rowBytes; i += 1) {
      const raw = data[src + i];
      const a = i >= bpp ? out[dst + i - bpp] : 0;
      const b = y > 0 ? out[up + i] : 0;
      let v;
      if (type === 0) v = raw;
      else if (type === 1) v = raw + a;
      else if (type === 2) v = raw + b;
      else if (type === 3) v = raw + ((a + b) >> 1);
      else {
        const c = y > 0 && i >= bpp ? out[up + i - bpp] : 0;
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        v = raw + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
      }
      out[dst + i] = v & 0xff;
    }
  }
  return out;
}
```

- [ ] **Step 5:** `node --test tests/js/png-predictor.test.mjs` → PASS (14 tests).
- [ ] **Step 6: Commit** `git add src/js/pdftools/core/png-predictor.js tests/js/image-fixtures.mjs tests/js/png-predictor.test.mjs && git commit -m "feat(compress): PNG predictor decoder"`.

---

### Task 2: Image classification, DPI target, image PDFs for tests

**Files:** Create `src/js/pdftools/ops/compress-images.js` (first part), append to `tests/js/image-fixtures.mjs`, create `tests/js/compress-classify.test.mjs`.

- [ ] **Step 1: Fixture builder** — append to `tests/js/image-fixtures.mjs`:

```js
const COLOR_SPACES = {
  DeviceRGB: () => 'DeviceRGB',
  DeviceGray: () => 'DeviceGray',
  DeviceCMYK: () => 'DeviceCMYK',
  ICC1: (ctx) => ['ICCBased', ctx.register(ctx.stream(new Uint8Array(16), { N: 1 }))],
  ICC3: (ctx) => ['ICCBased', ctx.register(ctx.stream(new Uint8Array(16), { N: 3 }))],
  ICC4: (ctx) => ['ICCBased', ctx.register(ctx.stream(new Uint8Array(16), { N: 4 }))],
  Indexed: (ctx, lib) => ['Indexed', 'DeviceRGB', 1, lib.PDFHexString.of('ff000000ff00')],
  CalRGB: () => ['CalRGB', { WhitePoint: [0.9505, 1, 1.089] }],
};

/**
 * A PDF with one page (pageW × pageH pt) per image spec; each page draws its image full-page.
 * spec: { w, h, data (stored stream bytes), filter ('DCTDecode' | 'FlateDecode' | [..] | undefined),
 *         cs (key of COLOR_SPACES), bpc = 8, parms (DecodeParms object), extra (more dict entries),
 *         smask (spec of a DeviceGray image used as /SMask), thumb (true: page gets a /Thumb stream) }
 * Returns { bytes, nums: [image object numbers], smaskNums: [their /SMask object numbers or null], thumbNums }.
 */
export async function makeImagePdf(specs, { pageW = 720, pageH = 540 } = {}) {
  const lib = await getPdfLib();
  const { PDFDocument, pushGraphicsState, popGraphicsState, concatTransformationMatrix, drawObject, PDFName } = lib;
  const doc = await PDFDocument.create();
  const ctx = doc.context;
  const nums = [];
  const smaskNums = [];
  const thumbNums = [];
  const imageStream = (s, extra = {}) => {
    const dict = { Type: 'XObject', Subtype: 'Image', Width: s.w, Height: s.h, BitsPerComponent: s.bpc ?? 8, ...extra };
    if (s.cs) dict.ColorSpace = COLOR_SPACES[s.cs](ctx, lib);
    if (s.filter) dict.Filter = s.filter;
    if (s.parms) dict.DecodeParms = s.parms;
    Object.assign(dict, s.extra || {});
    return ctx.register(ctx.stream(s.data, dict));
  };
  for (const s of specs) {
    const smaskRef = s.smask ? imageStream({ cs: 'DeviceGray', ...s.smask }) : null;
    const ref = imageStream(s, smaskRef ? { SMask: smaskRef } : {});
    const page = doc.addPage([pageW, pageH]);
    const name = page.node.newXObject('Im', ref);
    page.pushOperators(pushGraphicsState(), concatTransformationMatrix(pageW, 0, 0, pageH, 0, 0), drawObject(name), popGraphicsState());
    if (s.thumb) {
      const thumb = ctx.register(ctx.stream(new Uint8Array(300), { Width: 10, Height: 10, ColorSpace: 'DeviceRGB', BitsPerComponent: 8 }));
      page.node.set(PDFName.of('Thumb'), thumb);
      thumbNums.push(thumb.objectNumber);
    }
    nums.push(ref.objectNumber);
    smaskNums.push(smaskRef ? smaskRef.objectNumber : null);
  }
  return { bytes: await doc.save(), nums, smaskNums, thumbNums };
}

/** Image dict summary of object `num` in a saved PDF (null when the object is gone). */
export async function imageInfo(bytes, num) {
  const { PDFDocument, PDFRef, PDFName, PDFNumber } = await getPdfLib();
  const doc = await PDFDocument.load(bytes);
  const obj = doc.context.lookup(PDFRef.of(num, 0));
  if (!obj) return null;
  const get = (k) => doc.context.lookup(obj.dict.get(PDFName.of(k)));
  const n = (k) => (get(k) instanceof PDFNumber ? get(k).asNumber() : undefined);
  return {
    filter: String(get('Filter')),
    colorSpace: String(get('ColorSpace')),
    width: n('Width'),
    height: n('Height'),
    bpc: n('BitsPerComponent'),
    smask: obj.dict.get(PDFName.of('SMask'))?.objectNumber ?? null,
    hasDecodeParms: obj.dict.get(PDFName.of('DecodeParms')) !== undefined,
    contents: obj.contents,
  };
}

/**
 * Codec stand-in: records every call and returns `size(call)` bytes (default: 100) starting with a JPEG SOI.
 * With `fail: true` every encode rejects.
 */
export function fakeCodec({ size = () => 100, fail = false } = {}) {
  const calls = [];
  return {
    calls,
    async encode(input) {
      calls.push(input);
      if (fail) throw new Error('decode failed');
      const out = new Uint8Array(size(input));
      out[0] = 0xff;
      out[1] = 0xd8;
      return out;
    },
  };
}
```

- [ ] **Step 2: Failing tests** — `tests/js/compress-classify.test.mjs`:

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';
import { getPdfLib } from '../../src/js/vendor-loaders.js';
import { classifyImage, findImages, targetSize, longestPageSide, LEVELS, MAX_PIXELS } from '../../src/js/pdftools/ops/compress-images.js';
import { makeImagePdf, gradient } from './image-fixtures.mjs';

const jpegish = new Uint8Array(4000).fill(7); // contents are not parsed by classification
const flate = (w, h, comps) => new Uint8Array(deflateSync(gradient(w, h, comps)));

async function classify(spec) {
  const lib = await getPdfLib();
  const { bytes, nums } = await makeImagePdf([spec]);
  const doc = await lib.PDFDocument.load(bytes);
  return classifyImage(lib, doc.context, doc.context.lookup(lib.PDFRef.of(nums[0], 0)).dict);
}

test('levels follow the spec table', () => {
  assert.deepEqual(LEVELS, { 1: { dpi: 150, quality: 0.8 }, 2: { dpi: 110, quality: 0.7 }, 3: { dpi: 72, quality: 0.6 } });
});

test('eligible: DCT RGB/Gray/ICC1/ICC3 and 8-bit Flate RGB/Gray with or without PNG predictor', async () => {
  for (const cs of ['DeviceRGB', 'DeviceGray', 'ICC1', 'ICC3']) {
    const r = await classify({ w: 40, h: 30, data: jpegish, filter: 'DCTDecode', cs });
    assert.equal(r.kind, 'jpeg', cs);
    assert.equal(r.comps, cs.endsWith('1') || cs === 'DeviceGray' ? 1 : 3, cs);
  }
  assert.deepEqual(await classify({ w: 40, h: 30, data: flate(40, 30, 3), filter: 'FlateDecode', cs: 'DeviceRGB' }), { kind: 'raw', width: 40, height: 30, comps: 3, predictor: false });
  assert.deepEqual(
    await classify({ w: 40, h: 30, data: flate(40, 30, 1), filter: ['FlateDecode'], cs: 'DeviceGray', parms: { Predictor: 15, Colors: 1, Columns: 40, BitsPerComponent: 8 } }),
    { kind: 'raw', width: 40, height: 30, comps: 1, predictor: true },
  );
});

test('skipped: CMYK, Indexed, CalRGB, ICC4, 16-bit, 1-bit, JBIG2, JPX, CCITT, chains, Decode, ImageMask, colour-key Mask', async () => {
  const cases = [
    [{ cs: 'DeviceCMYK', filter: 'DCTDecode' }, 'colorSpace'],
    [{ cs: 'Indexed', filter: 'FlateDecode' }, 'colorSpace'],
    [{ cs: 'CalRGB', filter: 'FlateDecode' }, 'colorSpace'],
    [{ cs: 'ICC4', filter: 'DCTDecode' }, 'colorSpace'],
    [{ cs: 'DeviceRGB', filter: 'FlateDecode', bpc: 16 }, 'bits'],
    [{ cs: 'DeviceGray', filter: 'FlateDecode', bpc: 1 }, 'bits'],
    [{ cs: 'DeviceGray', filter: 'JBIG2Decode', bpc: 1 }, 'bits'],
    [{ cs: 'DeviceRGB', filter: 'JPXDecode' }, 'filter'],
    [{ cs: 'DeviceGray', filter: 'CCITTFaxDecode' }, 'filter'],
    [{ cs: 'DeviceRGB', filter: ['FlateDecode', 'DCTDecode'] }, 'filter'],
    [{ cs: 'DeviceRGB', filter: 'DCTDecode', extra: { Decode: [1, 0, 1, 0, 1, 0] } }, 'decode'],
    [{ filter: 'FlateDecode', bpc: 1, extra: { ImageMask: true } }, 'imageMask'],
    [{ cs: 'DeviceRGB', filter: 'DCTDecode', extra: { Mask: [0, 10, 0, 10, 0, 10] } }, 'colorKeyMask'],
    [{ cs: 'DeviceRGB', filter: 'DCTDecode', parms: { ColorTransform: 0 } }, 'colorTransform'],
    [{ cs: 'DeviceRGB', filter: 'FlateDecode', parms: { Predictor: 2, Colors: 3, Columns: 40 } }, 'predictor'],
    [{ cs: 'DeviceRGB', filter: 'FlateDecode', parms: { Predictor: 12, Colors: 1, Columns: 40 } }, 'predictor'],
    [{ cs: 'DeviceRGB', filter: 'FlateDecode', parms: { Predictor: 12, Colors: 3, Columns: 39 } }, 'predictor'],
  ];
  for (const [spec, reason] of cases) {
    const r = await classify({ w: 40, h: 30, data: jpegish, ...spec });
    assert.equal(r.skip, reason, JSON.stringify(spec));
  }
});

test('skipped: an image whose SMask has /Matte, and images over MAX_PIXELS', async () => {
  const matte = await classify({ w: 40, h: 30, data: jpegish, filter: 'DCTDecode', cs: 'DeviceRGB', smask: { w: 40, h: 30, data: flate(40, 30, 1), filter: 'FlateDecode', extra: { Matte: [0, 0, 0] } } });
  assert.equal(matte.skip, 'matte');
  const side = Math.ceil(Math.sqrt(MAX_PIXELS)) + 1;
  const big = await classify({ w: side, h: side, data: jpegish, filter: 'DCTDecode', cs: 'DeviceRGB' });
  assert.equal(big.skip, 'tooLarge');
});

test('findImages: soft masks are never candidates, their base images are', async () => {
  const lib = await getPdfLib();
  const { bytes, nums, smaskNums } = await makeImagePdf([
    { w: 40, h: 30, data: jpegish, filter: 'DCTDecode', cs: 'DeviceRGB', smask: { w: 40, h: 30, data: flate(40, 30, 1), filter: 'FlateDecode' } },
    { w: 40, h: 30, data: jpegish, filter: 'DCTDecode', cs: 'DeviceCMYK' },
  ]);
  const doc = await lib.PDFDocument.load(bytes);
  const { eligible, skipped } = findImages(lib, doc);
  assert.deepEqual(eligible.map((e) => e.ref.objectNumber), [nums[0]]);
  assert.deepEqual(skipped.map((s) => [s.ref.objectNumber, s.info.skip]).sort(), [[nums[1], 'colorSpace'], [smaskNums[0], 'mask']].sort());
});

test('targetSize: longest image side over the longest page side, never upscales', () => {
  // 3000 px across a 720 pt (10 in) page = 300 dpi
  assert.deepEqual(targetSize(3000, 2000, 720, 150), { width: 1500, height: 1000 });
  assert.deepEqual(targetSize(3000, 2000, 720, 110), { width: 1100, height: 733 });
  assert.deepEqual(targetSize(2000, 3000, 720, 72), { width: 480, height: 720 });
  assert.deepEqual(targetSize(600, 400, 720, 72), { width: 600, height: 400 }); // 60 dpi: unchanged
  assert.deepEqual(targetSize(4, 1, 720, 72), { width: 4, height: 1 });
  assert.deepEqual(targetSize(100000, 1, 720, 72), { width: 720, height: 1 }); // never 0
});

test('longestPageSide: the largest MediaBox side of any page', async () => {
  const lib = await getPdfLib();
  const doc = await lib.PDFDocument.create();
  doc.addPage([595, 842]);
  doc.addPage([1191, 400]);
  assert.equal(longestPageSide(doc), 1191);
});
```

- [ ] **Step 3:** `node --test tests/js/compress-classify.test.mjs` → FAIL (module not found).

- [ ] **Step 4: Implement** the first part of `src/js/pdftools/ops/compress-images.js`:

```js
/**
 * Levels 1–3 of compress-pdf (spec §3.6): find the image XObjects a browser can re-encode safely and
 * replace them by smaller JPEGs. DOM-free: the JPEG encoder is injected as `codec`
 * (ops/image-codec.js in the browser, a fake in the Node tests).
 */
import { unpredictPng } from '../core/png-predictor.js';
import { checkAbort, yieldToUi } from '../core/pdf-io.js';

export const LEVELS = { 1: { dpi: 150, quality: 0.8 }, 2: { dpi: 110, quality: 0.7 }, 3: { dpi: 72, quality: 0.6 } };
/** A re-encoded image replaces the original only if it is at most this share of the original's bytes. */
export const REPLACE_RATIO = 0.9;
/** Larger images are left alone: decoding them would need hundreds of MB (RGBA) on a phone. */
export const MAX_PIXELS = 36_000_000;

const skip = (reason) => ({ skip: reason });

/** Number of colour components for DeviceRGB/DeviceGray/ICCBased N∈{1,3}; 0 for anything else. */
function colorComponents(lib, ctx, cs) {
  const { PDFName, PDFArray, PDFNumber, PDFRawStream } = lib;
  if (cs === PDFName.of('DeviceRGB')) return 3;
  if (cs === PDFName.of('DeviceGray')) return 1;
  if (cs instanceof PDFArray && cs.size() === 2 && ctx.lookup(cs.get(0)) === PDFName.of('ICCBased')) {
    const profile = ctx.lookup(cs.get(1));
    const n = profile instanceof PDFRawStream ? ctx.lookup(profile.dict.get(PDFName.of('N'))) : undefined;
    const value = n instanceof PDFNumber ? n.asNumber() : 0;
    return value === 1 || value === 3 ? value : 0;
  }
  return 0;
}

/** A one-element array stands for its element; longer arrays return 'chain'. */
function single(lib, ctx, value) {
  if (!(value instanceof lib.PDFArray)) return value;
  return value.size() === 1 ? ctx.lookup(value.get(0)) : 'chain';
}

/**
 * What to do with an image XObject dictionary:
 * { kind: 'jpeg', width, height, comps } | { kind: 'raw', width, height, comps, predictor } | { skip: reason }.
 */
export function classifyImage(lib, ctx, dict) {
  const { PDFName, PDFArray, PDFNumber, PDFBool, PDFDict, PDFRawStream, PDFNull } = lib;
  const get = (key) => ctx.lookup(dict.get(PDFName.of(key)));
  const num = (key) => {
    const v = get(key);
    return v instanceof PDFNumber ? v.asNumber() : undefined;
  };
  const width = num('Width');
  const height = num('Height');
  if (!(Number.isInteger(width) && Number.isInteger(height) && width >= 1 && height >= 1)) return skip('size');
  if (get('ImageMask') === PDFBool.True) return skip('imageMask');
  if (get('Decode') !== undefined) return skip('decode');
  if (get('Mask') instanceof PDFArray) return skip('colorKeyMask');
  const smask = get('SMask');
  if (smask instanceof PDFRawStream && smask.dict.get(PDFName.of('Matte')) !== undefined) return skip('matte');
  if (num('BitsPerComponent') !== 8) return skip('bits');
  const filter = single(lib, ctx, get('Filter'));
  const isDct = filter === PDFName.of('DCTDecode');
  const isFlate = filter === PDFName.of('FlateDecode');
  if (!isDct && !isFlate) return skip('filter');
  const comps = colorComponents(lib, ctx, get('ColorSpace'));
  if (!comps) return skip('colorSpace');
  if (width * height > MAX_PIXELS) return skip('tooLarge');
  let parms = single(lib, ctx, get('DecodeParms'));
  if (parms === PDFNull) parms = undefined;
  if (parms !== undefined && !(parms instanceof PDFDict)) return skip('decodeParms');
  if (isDct) {
    if (parms?.get(PDFName.of('ColorTransform')) !== undefined) return skip('colorTransform');
    return { kind: 'jpeg', width, height, comps };
  }
  const p = (key, fallback) => {
    const v = parms ? ctx.lookup(parms.get(PDFName.of(key))) : undefined;
    return v instanceof PDFNumber ? v.asNumber() : fallback;
  };
  const predictor = p('Predictor', 1);
  if (predictor !== 1) {
    if (predictor < 10) return skip('predictor');
    if (p('Colors', 1) !== comps || p('BitsPerComponent', 8) !== 8 || p('Columns', 1) !== width) return skip('predictor');
  }
  return { kind: 'raw', width, height, comps, predictor: predictor !== 1 };
}

/**
 * Every image XObject of `doc`: { eligible: [{ ref, stream, info }], skipped: [{ ref, stream, info }] }.
 * An image used as another image's /SMask or /Mask is always skipped ('mask'): it must stay a DeviceGray
 * (or 1-bit) image of its own, and it usually compresses well already.
 */
export function findImages(lib, doc) {
  const { PDFName, PDFRawStream, PDFRef } = lib;
  const ctx = doc.context;
  const images = [];
  const masks = new Set();
  for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFRawStream)) continue;
    if (ctx.lookup(obj.dict.get(PDFName.of('Subtype'))) !== PDFName.of('Image')) continue;
    images.push({ ref, stream: obj });
    for (const key of ['SMask', 'Mask']) {
      const v = obj.dict.get(PDFName.of(key));
      if (v instanceof PDFRef) masks.add(v);
    }
  }
  const eligible = [];
  const skipped = [];
  for (const { ref, stream } of images) {
    const info = masks.has(ref) ? skip('mask') : classifyImage(lib, ctx, stream.dict);
    (info.skip ? skipped : eligible).push({ ref, stream, info });
  }
  return { eligible, skipped };
}

/** The largest MediaBox side, in points, over all pages. */
export function longestPageSide(doc) {
  let longest = 0;
  for (const page of doc.getPages()) {
    const { width, height } = page.getSize();
    longest = Math.max(longest, width, height);
  }
  return longest;
}

/**
 * Pixel size to re-encode at. The effective DPI is estimated as if the image's longest side spanned
 * the document's longest page side (spec §3.6, made more conservative: see plan deviation 3).
 * Never upscales; never returns 0.
 */
export function targetSize(width, height, longestSidePt, dpi) {
  const effective = Math.max(width, height) / (longestSidePt / 72);
  if (!(effective > dpi)) return { width, height };
  const scale = dpi / effective;
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}
```

- [ ] **Step 5:** `node --test tests/js/compress-classify.test.mjs` → PASS. If a case fails, check the classification order first (it decides which `skip` reason wins) before changing the test.
- [ ] **Step 6: Commit** `git add src/js/pdftools/ops/compress-images.js tests/js/image-fixtures.mjs tests/js/compress-classify.test.mjs && git commit -m "feat(compress): classify image XObjects and pick the target size"`.

---

### Task 3: Recompression, thumbnails, pruning, `compressPdf`

**Files:** Modify `src/js/pdftools/ops/compress-images.js` (second part); create `src/js/pdftools/ops/compress.js`, `tests/js/compress.test.mjs`.

- [ ] **Step 1: Failing tests** — `tests/js/compress.test.mjs`:

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';
import { getPdfLib } from '../../src/js/vendor-loaders.js';
import { compressPdf, worthKeeping } from '../../src/js/pdftools/ops/compress.js';
import { pruneUnreachable } from '../../src/js/pdftools/ops/compress-images.js';
import { makeImagePdf, imageInfo, fakeCodec, gradient, pngFilterRows } from './image-fixtures.mjs';

const BIG_JPEG = new Uint8Array(200_000).fill(9);

test('level 2 replaces a 300-dpi JPEG by a 110-dpi JPEG and keeps everything else of the dict', async () => {
  // 3000 × 2250 px on a 720 × 540 pt page = 300 dpi
  const { bytes, nums } = await makeImagePdf([{ w: 3000, h: 2250, data: BIG_JPEG, filter: 'DCTDecode', cs: 'ICC3', extra: { Interpolate: true } }]);
  const codec = fakeCodec();
  const result = await compressPdf(bytes, { level: 2, codec });
  assert.equal(codec.calls.length, 1);
  const call = codec.calls[0];
  assert.deepEqual([call.kind, call.width, call.height, call.targetWidth, call.targetHeight, call.quality], ['jpeg', 3000, 2250, 1100, 825, 0.7]);
  assert.equal(call.bytes.length, BIG_JPEG.length);
  assert.deepEqual([result.images, result.replaced], [1, 1]);
  const info = await imageInfo(result.bytes, nums[0]);
  assert.deepEqual([info.filter, info.colorSpace, info.width, info.height, info.bpc, info.contents.length], ['/DCTDecode', '/DeviceRGB', 1100, 825, 8, 100]);
  const { PDFDocument, PDFName, PDFRef } = await getPdfLib();
  const out = await PDFDocument.load(result.bytes);
  assert.equal(String(out.context.lookup(PDFRef.of(nums[0], 0)).dict.get(PDFName.of('Interpolate'))), 'true');
  assert.ok(result.bytes.length < bytes.length / 10);
});

test('an image is kept when the new JPEG is not at most 90 % of the old bytes', async () => {
  const { bytes, nums } = await makeImagePdf([{ w: 3000, h: 2250, data: BIG_JPEG, filter: 'DCTDecode', cs: 'DeviceRGB' }]);
  const result = await compressPdf(bytes, { level: 1, codec: fakeCodec({ size: () => Math.floor(BIG_JPEG.length * 0.9) + 1 }) });
  assert.equal(result.replaced, 0);
  assert.deepEqual((await imageInfo(result.bytes, nums[0])).contents, BIG_JPEG);
});

test('Flate images are inflated and un-predicted before the codec sees them; gray is passed as 1 component', async () => {
  const w = 600;
  const h = 450;
  const raw = gradient(w, h, 1, 5);
  const data = new Uint8Array(deflateSync(pngFilterRows(raw, w, 1, [0, 1, 2, 3, 4])));
  const { bytes } = await makeImagePdf([{ w, h, data, filter: 'FlateDecode', cs: 'DeviceGray', parms: { Predictor: 15, Colors: 1, Columns: w, BitsPerComponent: 8 } }]);
  const codec = fakeCodec();
  await compressPdf(bytes, { level: 1, codec });
  const call = codec.calls[0];
  assert.equal(call.kind, 'raw');
  assert.equal(call.comps, 1);
  assert.deepEqual(call.pixels, raw);
  // 600 px over 720 pt = 60 dpi: below every level, so the size is unchanged
  assert.deepEqual([call.targetWidth, call.targetHeight], [600, 450]);
});

test('a Flate image that does not inflate is skipped without failing the document', async () => {
  const { bytes, nums } = await makeImagePdf([
    { w: 300, h: 200, data: new Uint8Array([1, 2, 3, 4, 5]), filter: 'FlateDecode', cs: 'DeviceRGB' },
    { w: 3000, h: 2250, data: BIG_JPEG, filter: 'DCTDecode', cs: 'DeviceRGB' },
  ]);
  const result = await compressPdf(bytes, { level: 2, codec: fakeCodec() });
  assert.deepEqual([result.images, result.replaced], [2, 1]);
  assert.deepEqual((await imageInfo(result.bytes, nums[0])).contents, new Uint8Array([1, 2, 3, 4, 5]));
});

test('a codec failure skips that image only', async () => {
  const { bytes, nums } = await makeImagePdf([{ w: 3000, h: 2250, data: BIG_JPEG, filter: 'DCTDecode', cs: 'DeviceRGB' }]);
  const result = await compressPdf(bytes, { level: 2, codec: fakeCodec({ fail: true }) });
  assert.equal(result.replaced, 0);
  assert.deepEqual((await imageInfo(result.bytes, nums[0])).contents, BIG_JPEG);
});

test('/SMask stays attached to the replaced image and the mask itself is untouched; CMYK is untouched', async () => {
  const mask = new Uint8Array(deflateSync(gradient(3000, 2250, 1)));
  const { bytes, nums, smaskNums } = await makeImagePdf([
    { w: 3000, h: 2250, data: BIG_JPEG, filter: 'DCTDecode', cs: 'DeviceRGB', smask: { w: 3000, h: 2250, data: mask, filter: 'FlateDecode' } },
    { w: 3000, h: 2250, data: BIG_JPEG, filter: 'DCTDecode', cs: 'DeviceCMYK' },
  ]);
  const codec = fakeCodec();
  const result = await compressPdf(bytes, { level: 3, codec });
  assert.equal(codec.calls.length, 1);
  const base = await imageInfo(result.bytes, nums[0]);
  assert.equal(base.smask, smaskNums[0]);
  const sm = await imageInfo(result.bytes, smaskNums[0]);
  assert.deepEqual([sm.filter, sm.colorSpace, sm.width], ['/FlateDecode', '/DeviceGray', 3000]);
  assert.deepEqual(sm.contents, mask);
  assert.deepEqual((await imageInfo(result.bytes, nums[1])).contents, BIG_JPEG);
});

test('page thumbnails are removed from the pages and from the file', async () => {
  const { bytes, thumbNums } = await makeImagePdf([{ w: 10, h: 10, data: BIG_JPEG.subarray(0, 50), filter: 'DCTDecode', cs: 'DeviceRGB', thumb: true }]);
  const result = await compressPdf(bytes, { level: 2, codec: fakeCodec() });
  const { PDFDocument, PDFName, PDFRef } = await getPdfLib();
  const out = await PDFDocument.load(result.bytes);
  assert.equal(out.getPage(0).node.get(PDFName.of('Thumb')), undefined);
  assert.equal(out.context.lookup(PDFRef.of(thumbNums[0], 0)), undefined);
});

test('pruneUnreachable deletes objects no trailer entry reaches and keeps the rest', async () => {
  const lib = await getPdfLib();
  const doc = await lib.PDFDocument.create();
  doc.setTitle('kept');
  doc.addPage([100, 100]);
  const orphan = doc.context.register(doc.context.obj({ Secret: 'old revision' }));
  const before = doc.context.enumerateIndirectObjects().length;
  assert.equal(pruneUnreachable(lib, doc), 1);
  assert.equal(doc.context.lookup(orphan), undefined);
  assert.equal(doc.context.enumerateIndirectObjects().length, before - 1);
  const reloaded = await lib.PDFDocument.load(await doc.save());
  assert.equal(reloaded.getPageCount(), 1);
  assert.equal(reloaded.getTitle(), 'kept');
});

test('progress is reported per eligible image and abort stops the run', async () => {
  const spec = { w: 3000, h: 2250, data: BIG_JPEG, filter: 'DCTDecode', cs: 'DeviceRGB' };
  const { bytes } = await makeImagePdf([spec, spec, spec]);
  const seen = [];
  await compressPdf(bytes, { level: 2, codec: fakeCodec(), onProgress: (d, t) => seen.push(`${d}/${t}`) });
  assert.deepEqual(seen, ['1/3', '2/3', '3/3']);
  const ac = new AbortController();
  const codec = fakeCodec({ size: () => { ac.abort(); return 100; } });
  await assert.rejects(compressPdf(bytes, { level: 2, codec, signal: ac.signal }), (err) => err.code === 'aborted');
  assert.equal(codec.calls.length, 1);
});

test('compressPdf refuses unknown levels and passes on pdf-io errors', async () => {
  const { bytes } = await makeImagePdf([{ w: 10, h: 10, data: BIG_JPEG.subarray(0, 50), filter: 'DCTDecode', cs: 'DeviceRGB' }]);
  await assert.rejects(compressPdf(bytes, { level: 4, codec: fakeCodec() }), (err) => err.code === 'unsupported');
  await assert.rejects(compressPdf(bytes.subarray(0, bytes.length - 40), { level: 2, codec: fakeCodec() }), (err) => err.code === 'corrupt');
});

test('worthKeeping: only results at least 1 % smaller', () => {
  assert.equal(worthKeeping(1000, 989), true);
  assert.equal(worthKeeping(1000, 990), false);
  assert.equal(worthKeeping(1000, 1200), false);
});
```

- [ ] **Step 2:** `node --test tests/js/compress.test.mjs` → FAIL.

- [ ] **Step 3: Implement** — append to `src/js/pdftools/ops/compress-images.js`:

```js
/** zlib-inflate with the platform's DecompressionStream (browser, worker and Node ≥ 18). */
export async function inflate(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Everything the codec needs for one image: { kind:'jpeg', bytes } or { kind:'raw', pixels, comps }. */
async function codecInput(stream, info) {
  if (info.kind === 'jpeg') return { kind: 'jpeg', bytes: stream.contents, comps: info.comps };
  const rowBytes = info.width * info.comps;
  const inflated = await inflate(stream.contents);
  const pixels = info.predictor ? unpredictPng(inflated, { rowBytes, bpp: info.comps, rows: info.height }) : inflated;
  if (pixels.length < rowBytes * info.height) throw new Error('image data too short');
  return { kind: 'raw', pixels: pixels.subarray(0, rowBytes * info.height), comps: info.comps };
}

/** Keys of the old image dict that describe the old encoding; every other key (SMask, Intent, Metadata, OC…) is kept. */
const ENCODING_KEYS = ['Filter', 'DecodeParms', 'Length', 'Width', 'Height', 'BitsPerComponent', 'ColorSpace', 'DL'];

function jpegImageStream(lib, ctx, oldDict, jpeg, width, height) {
  const { PDFDict, PDFName, PDFNumber, PDFRawStream } = lib;
  const drop = new Set(ENCODING_KEYS.map((k) => PDFName.of(k)));
  const map = new Map();
  for (const [key, value] of oldDict.entries()) if (!drop.has(key)) map.set(key, value);
  map.set(PDFName.of('Width'), PDFNumber.of(width));
  map.set(PDFName.of('Height'), PDFNumber.of(height));
  map.set(PDFName.of('BitsPerComponent'), PDFNumber.of(8));
  map.set(PDFName.of('ColorSpace'), PDFName.of('DeviceRGB'));
  map.set(PDFName.of('Filter'), PDFName.of('DCTDecode'));
  return PDFRawStream.of(PDFDict.fromMapWithContext(map, ctx), jpeg);
}

/**
 * Re-encode every eligible image at the level's DPI and quality; replace it only when the JPEG is
 * ≤ REPLACE_RATIO of the old bytes. An image that fails to inflate or decode is left as it was.
 * codec.encode({ kind, bytes | pixels, comps, width, height, targetWidth, targetHeight, quality }) → Promise<Uint8Array>.
 * Returns { images: eligible count, replaced }.
 */
export async function recompressImages(lib, doc, { dpi, quality, codec, signal, onProgress }) {
  const { eligible } = findImages(lib, doc);
  const longest = longestPageSide(doc);
  let replaced = 0;
  for (let i = 0; i < eligible.length; i += 1) {
    checkAbort(signal);
    const { ref, stream, info } = eligible[i];
    const target = targetSize(info.width, info.height, longest, dpi);
    let jpeg = null;
    try {
      const input = await codecInput(stream, info);
      jpeg = await codec.encode({ ...input, width: info.width, height: info.height, targetWidth: target.width, targetHeight: target.height, quality });
    } catch {
      jpeg = null; // undecodable or unsupported in this browser: keep the original
    }
    checkAbort(signal);
    if (jpeg && jpeg.length <= stream.contents.length * REPLACE_RATIO) {
      doc.context.assign(ref, jpegImageStream(lib, doc.context, stream.dict, jpeg, target.width, target.height));
      replaced += 1;
    }
    onProgress?.(i + 1, eligible.length);
    await yieldToUi();
  }
  return { images: eligible.length, replaced };
}

/** Remove /Thumb from every page and delete the thumbnail streams (pdf-lib would still write orphans). */
export function removeThumbnails(lib, doc) {
  const { PDFName, PDFRef } = lib;
  const key = PDFName.of('Thumb');
  for (const page of doc.getPages()) {
    const thumb = page.node.get(key);
    if (thumb === undefined) continue;
    page.node.delete(key);
    if (thumb instanceof PDFRef) doc.context.delete(thumb);
  }
}

/**
 * Delete every indirect object that /Root and /Info do not reach (old revisions of incremental
 * updates, orphaned thumbnails, unused fonts). Returns the number of objects deleted.
 */
export function pruneUnreachable(lib, doc) {
  const { PDFRef, PDFDict, PDFArray, PDFStream } = lib;
  const ctx = doc.context;
  const seen = new Set();
  const stack = [ctx.trailerInfo.Root, ctx.trailerInfo.Info].filter((v) => v !== undefined);
  while (stack.length) {
    const value = stack.pop();
    if (value instanceof PDFRef) {
      if (seen.has(value)) continue;
      seen.add(value);
      const target = ctx.lookup(value);
      if (target !== undefined) stack.push(target);
    } else if (value instanceof PDFDict) {
      for (const [, v] of value.entries()) stack.push(v);
    } else if (value instanceof PDFArray) {
      for (const v of value.asArray()) stack.push(v);
    } else if (value instanceof PDFStream) {
      stack.push(value.dict);
    }
  }
  let removed = 0;
  for (const [ref] of ctx.enumerateIndirectObjects()) {
    if (!seen.has(ref)) {
      ctx.delete(ref);
      removed += 1;
    }
  }
  return removed;
}
```

Create `src/js/pdftools/ops/compress.js`:

```js
/** compress-pdf levels 1–3 as one call: open, recompress images, drop thumbnails and unreachable objects, save. */
import { getPdfLib } from '../../vendor-loaders.js';
import { openPdf, savePdf, checkAbort, PdfToolError } from '../core/pdf-io.js';
import { LEVELS, recompressImages, removeThumbnails, pruneUnreachable } from './compress-images.js';

/**
 * @param {Uint8Array} input
 * @param {{ level: 1|2|3, codec: { encode: Function }, signal?: AbortSignal, onProgress?: (done, total) => void }} opts
 * @returns {Promise<{ bytes: Uint8Array, images: number, replaced: number }>}
 */
export async function compressPdf(input, { level, codec, signal, onProgress } = {}) {
  const settings = LEVELS[level];
  if (!settings) throw new PdfToolError('unsupported', `compression level ${level}`);
  const lib = await getPdfLib();
  const doc = await openPdf(input);
  const stats = await recompressImages(lib, doc, { ...settings, codec, signal, onProgress });
  removeThumbnails(lib, doc);
  pruneUnreachable(lib, doc);
  checkAbort(signal);
  return { bytes: await savePdf(doc), ...stats };
}

/** Offer a result only if it is at least 1 % smaller than the input (plan deviation 4). */
export function worthKeeping(before, after) {
  return after < before * 0.99;
}
```

- [ ] **Step 4:** `node --test tests/js/compress.test.mjs` → PASS; then `node --test tests/js/*.test.mjs` → all PASS.
- [ ] **Step 5: Commit** `git add src/js/pdftools/ops tests/js/compress.test.mjs && git commit -m "feat(compress): recompress images, drop thumbnails and unreachable objects"`.

---

### Task 4: Browser codec, worker, raster level, runner

**Files:** Create `src/js/pdftools/ops/image-codec.js`, `src/js/pdftools/compress-worker.js`, `src/js/pdftools/ops/compress-raster.js`, `src/js/pdftools/ui/compress-runner.js`; add a `rasterScale` test to `tests/js/compress.test.mjs`. The browser paths are proven by the e2e in Task 11.

- [ ] **Step 1: Failing test** — append to `tests/js/compress.test.mjs`:

```js
import { rasterScale, RASTER } from '../../src/js/pdftools/ops/compress-raster.js';

test('rasterScale: 100 dpi, longest side capped at 4096 px', () => {
  assert.deepEqual(RASTER, { dpi: 100, quality: 0.6, maxSide: 4096 });
  assert.equal(rasterScale(595, 842), 100 / 72);
  const a0 = rasterScale(2384, 3370); // A0 at 100 dpi would be 4681 px tall
  assert.ok(Math.abs(3370 * a0 - 4096) < 1e-9);
});
```

(Move the `import` line to the top of the file with the other imports.) Run → FAIL.

- [ ] **Step 2: `src/js/pdftools/ops/compress-raster.js`**:

```js
/**
 * Level 4 "Maximum" (spec §3.7): render every page with pdf.js at 100 dpi (longest side ≤ 4096 px),
 * encode JPEG 0.6 and build a new PDF with one full-page image per page at the original page size
 * (rotation applied). Text becomes an image. Browser main thread only (pdf.js renders into a document
 * canvas; it parses in its own worker).
 */
import { getPdfJs, getPdfWorker } from '../../vendor-loaders.js';
import { newPdf, savePdf, checkAbort, yieldToUi } from '../core/pdf-io.js';

export const RASTER = { dpi: 100, quality: 0.6, maxSide: 4096 };

/** pdf.js viewport scale for a page of wPt × hPt points (already rotated). */
export function rasterScale(wPt, hPt) {
  return Math.min(RASTER.dpi / 72, RASTER.maxSide / Math.max(wPt, hPt));
}

function canvasToJpeg(canvas, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? blob.arrayBuffer().then((b) => resolve(new Uint8Array(b)), reject) : reject(new Error('JPEG encoding failed'))), 'image/jpeg', quality);
  });
}

export async function rasterizePdf(bytes, { signal, onProgress } = {}) {
  const pdfjs = await getPdfJs();
  const worker = await getPdfWorker();
  const task = pdfjs.getDocument({ worker, data: bytes.slice(), isEvalSupported: false, enableXfa: false, useSystemFonts: true });
  const src = await task.promise;
  try {
    const out = await newPdf();
    for (let n = 1; n <= src.numPages; n += 1) {
      checkAbort(signal);
      const page = await src.getPage(n);
      const base = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: rasterScale(base.width, base.height) });
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(viewport.width));
      canvas.height = Math.max(1, Math.round(viewport.height));
      const ctx = canvas.getContext('2d', { alpha: false });
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport }).promise;
      const jpeg = await out.embedJpg(await canvasToJpeg(canvas, RASTER.quality));
      out.addPage([base.width, base.height]).drawImage(jpeg, { x: 0, y: 0, width: base.width, height: base.height });
      page.cleanup();
      canvas.width = 0;
      canvas.height = 0;
      onProgress?.(n, src.numPages);
      await yieldToUi();
    }
    checkAbort(signal);
    return await savePdf(out);
  } finally {
    await src.destroy();
  }
}
```

Run `node --test tests/js/compress.test.mjs` → PASS (the module loads in Node; only `rasterScale` is exercised).

- [ ] **Step 3: `src/js/pdftools/ops/image-codec.js`**:

```js
/**
 * JPEG re-encoder for recompressImages, built on createImageBitmap + canvas. Browser only: runs in the
 * compress worker (OffscreenCanvas) or on the page (OffscreenCanvas if present, else a <canvas>).
 * EXIF orientation inside a JPEG stream is ignored, as PDF viewers ignore it.
 */
function toImageData(pixels, comps, width, height) {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let i = 0, j = 0, o = 0; i < width * height; i += 1, j += comps, o += 4) {
    if (comps === 3) {
      rgba[o] = pixels[j];
      rgba[o + 1] = pixels[j + 1];
      rgba[o + 2] = pixels[j + 2];
    } else {
      rgba[o] = pixels[j];
      rgba[o + 1] = pixels[j];
      rgba[o + 2] = pixels[j];
    }
    rgba[o + 3] = 255;
  }
  return new ImageData(rgba, width, height);
}

function makeCanvas(width, height, offscreen) {
  if (offscreen && typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(width, height);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

async function encodeJpeg(canvas, quality) {
  const blob = canvas.convertToBlob
    ? await canvas.convertToBlob({ type: 'image/jpeg', quality })
    : await new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('JPEG encoding failed'))), 'image/jpeg', quality));
  return new Uint8Array(await blob.arrayBuffer());
}

export function canvasCodec({ offscreen = true } = {}) {
  return {
    async encode({ kind, bytes, pixels, comps, width, height, targetWidth, targetHeight, quality }) {
      const source = kind === 'jpeg' ? new Blob([bytes], { type: 'image/jpeg' }) : toImageData(pixels, comps, width, height);
      const bitmap = await createImageBitmap(source, {
        imageOrientation: 'none',
        premultiplyAlpha: 'none',
        resizeWidth: targetWidth,
        resizeHeight: targetHeight,
        resizeQuality: 'high',
      });
      try {
        const canvas = makeCanvas(targetWidth, targetHeight, offscreen);
        const ctx = canvas.getContext('2d', { alpha: false });
        ctx.drawImage(bitmap, 0, 0);
        const jpeg = await encodeJpeg(canvas, quality);
        if (!offscreen || typeof OffscreenCanvas === 'undefined') {
          canvas.width = 0;
          canvas.height = 0;
        }
        return jpeg;
      } finally {
        bitmap.close();
      }
    },
  };
}
```

- [ ] **Step 4: `src/js/pdftools/compress-worker.js`**:

```js
/**
 * Module worker for compress-pdf levels 1–3. Posts { type: 'ready', supported } once its imports have
 * loaded; then answers { id, bytes, level } with progress, done or error messages.
 */
import { compressPdf } from './ops/compress.js';
import { canvasCodec } from './ops/image-codec.js';

const supported =
  typeof OffscreenCanvas !== 'undefined' &&
  typeof OffscreenCanvas.prototype.convertToBlob === 'function' &&
  typeof createImageBitmap === 'function' &&
  typeof DecompressionStream === 'function';

self.addEventListener('message', async (event) => {
  const { id, bytes, level } = event.data || {};
  try {
    const result = await compressPdf(bytes, {
      level,
      codec: canvasCodec(),
      onProgress: (done, total) => self.postMessage({ type: 'progress', id, done, total }),
    });
    self.postMessage({ type: 'done', id, ...result }, [result.bytes.buffer]);
  } catch (err) {
    self.postMessage({ type: 'error', id, code: err?.code || '', message: err?.message || String(err) });
  }
});

self.postMessage({ type: 'ready', supported });
```

- [ ] **Step 5: `src/js/pdftools/ui/compress-runner.js`**:

```js
/**
 * Runs compressPdf (levels 1–3) in a module worker when the browser has one with OffscreenCanvas;
 * otherwise on this thread. The worker is started at once, so its scripts are fetched while the page
 * is online. Cancel terminates the worker and starts a fresh one (offline that one fails → main thread).
 */
import { PdfToolError } from '../core/pdf-io.js';
import { compressPdf } from '../ops/compress.js';
import { canvasCodec } from '../ops/image-codec.js';

export function createCompressRunner({ useWorker = true } = {}) {
  let ready = null;
  let seq = 0;

  function start() {
    ready = new Promise((resolve) => {
      if (!useWorker || typeof Worker === 'undefined') {
        resolve(null);
        return;
      }
      let worker;
      try {
        worker = new Worker(new URL('../compress-worker.js', import.meta.url), { type: 'module' });
      } catch {
        resolve(null);
        return;
      }
      const finish = (value) => {
        worker.removeEventListener('message', onMessage);
        worker.removeEventListener('error', onError);
        resolve(value);
      };
      const onMessage = (e) => {
        if (e.data?.type !== 'ready') return;
        if (e.data.supported) finish(worker);
        else {
          worker.terminate();
          finish(null);
        }
      };
      const onError = (e) => {
        e.preventDefault();
        worker.terminate();
        finish(null);
      };
      worker.addEventListener('message', onMessage);
      worker.addEventListener('error', onError);
    });
  }

  function inWorker(worker, bytes, level, { signal, onProgress }) {
    const id = ++seq;
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        worker.removeEventListener('message', onMessage);
        worker.removeEventListener('error', onError);
        signal?.removeEventListener('abort', onAbort);
      };
      const restart = () => {
        worker.terminate();
        start();
      };
      const onAbort = () => {
        cleanup();
        restart();
        reject(new PdfToolError('aborted'));
      };
      const onError = (e) => {
        e.preventDefault();
        cleanup();
        restart(); // e.g. out of memory: the next run gets a fresh worker
        reject(new Error(e.message || 'the compression worker stopped'));
      };
      const onMessage = (e) => {
        const m = e.data;
        if (!m || m.id !== id) return;
        if (m.type === 'progress') onProgress?.(m.done, m.total);
        else if (m.type === 'done') {
          cleanup();
          resolve({ bytes: m.bytes, images: m.images, replaced: m.replaced });
        } else if (m.type === 'error') {
          cleanup();
          reject(m.code ? new PdfToolError(m.code) : new Error(m.message));
        }
      };
      if (signal?.aborted) {
        reject(new PdfToolError('aborted'));
        return;
      }
      worker.addEventListener('message', onMessage);
      worker.addEventListener('error', onError);
      signal?.addEventListener('abort', onAbort, { once: true });
      worker.postMessage({ id, bytes, level }); // copied: the input stays usable for another level
    });
  }

  start();
  return {
    /** 'worker' or 'main', once the worker has started or failed to. */
    async engine() {
      return (await ready) ? 'worker' : 'main';
    },
    async compress(bytes, level, opts = {}) {
      const worker = await ready;
      if (worker) return inWorker(worker, bytes, level, opts);
      return compressPdf(bytes, { level, codec: canvasCodec(), signal: opts.signal, onProgress: opts.onProgress });
    },
  };
}
```

- [ ] **Step 6:** `node --test tests/js/*.test.mjs` → all PASS (image-codec, worker and runner are not imported by Node tests; make sure nothing in `ops/compress.js` imports them).
- [ ] **Step 7: Commit** `git add src/js/pdftools && git commit -m "feat(compress): canvas codec, module worker with main-thread fallback, raster level"`.

---

### Task 5: UI strings (5 locales)

**Files:** `content/i18n/{en,ru,de,es,pl}.json` (`pdftools.static` and `pdftools.js`).

`tests/test_build_and_seo.py::test_pdftools_i18n_complete_in_every_locale` already demands the same keys and placeholders in every locale.

- [ ] **Step 1: Add keys.** In every locale add to `pdftools.static`: `dropTitlePdfs`, `dropSub.compress`, `run.compress`; to `pdftools.js`: `levelLabel`, `level1`, `level2`, `level3`, `level4`, `rasterWarning`, `alreadyOptimized`, `savedPct`, `compressFirst`; and change `oversize`. Values (the native writers in Task 8 may polish wording, not meaning or placeholders):

| key | en | ru | de | es | pl |
| --- | --- | --- | --- | --- | --- |
| static.dropTitlePdfs | Drop PDFs here | Перетащите PDF сюда | PDFs hier ablegen | Suelta aquí los PDF | Upuść tutaj pliki PDF |
| static.dropSub.compress | One or more PDFs. Nothing is uploaded. | Один или несколько PDF. Ничего не загружается на сервер. | Eine oder mehrere PDFs. Nichts wird hochgeladen. | Uno o varios PDF. No se sube nada. | Jeden lub kilka plików PDF. Nic nie jest wysyłane. |
| static.run.compress | Compress PDF | Сжать PDF | PDF komprimieren | Comprimir PDF | Kompresuj PDF |
| js.levelLabel | Compression level | Степень сжатия | Komprimierungsstufe | Nivel de compresión | Poziom kompresji |
| js.level1 | Light — images at 150 dpi, best quality | Слабое — изображения 150 dpi, лучшее качество | Leicht — Bilder mit 150 dpi, beste Qualität | Ligera — imágenes a 150 ppp, máxima calidad | Lekka — obrazy 150 dpi, najlepsza jakość |
| js.level2 | Recommended — images at 110 dpi, fine on screen and paper | Рекомендуемое — изображения 110 dpi, хорошо на экране и на бумаге | Empfohlen — Bilder mit 110 dpi, gut für Bildschirm und Druck | Recomendada — imágenes a 110 ppp, bien en pantalla y en papel | Zalecana — obrazy 110 dpi, dobrze na ekranie i na papierze |
| js.level3 | Strong — images at 72 dpi, smallest file with selectable text | Сильное — изображения 72 dpi, самый маленький файл с выделяемым текстом | Stark — Bilder mit 72 dpi, kleinste Datei mit markierbarem Text | Fuerte — imágenes a 72 ppp, el archivo más pequeño con texto seleccionable | Mocna — obrazy 72 dpi, najmniejszy plik z zaznaczalnym tekstem |
| js.level4 | Maximum — every page becomes a 100 dpi image | Максимальное — каждая страница становится изображением 100 dpi | Maximal — jede Seite wird ein Bild mit 100 dpi | Máxima — cada página se convierte en una imagen de 100 ppp | Maksymalna — każda strona staje się obrazem 100 dpi |
| js.rasterWarning | Text becomes an image: it can no longer be selected or searched, and links and form fields are lost. | Текст станет изображением: его нельзя будет выделить или найти поиском, ссылки и поля форм пропадут. | Text wird zum Bild: Er lässt sich nicht mehr markieren oder durchsuchen, Links und Formularfelder gehen verloren. | El texto se convierte en imagen: ya no se podrá seleccionar ni buscar, y se pierden los enlaces y los campos de formulario. | Tekst stanie się obrazem: nie da się go zaznaczyć ani przeszukać, a linki i pola formularzy znikną. |
| js.alreadyOptimized | Already optimized: compressing it would not make it smaller, so there is nothing to download. | Уже оптимизирован: сжатие не уменьшит файл, поэтому скачивать нечего. | Bereits optimiert: Komprimieren macht die Datei nicht kleiner, daher gibt es nichts herunterzuladen. | Ya está optimizado: comprimirlo no lo haría más pequeño, así que no hay nada que descargar. | Już zoptymalizowany: kompresja nie zmniejszy pliku, więc nie ma czego pobrać. |
| js.savedPct | {pct}% smaller | меньше на {pct}% | {pct} % kleiner | {pct} % más pequeño | mniejszy o {pct}% |
| js.compressFirst | Compress the PDF first | Сначала сожмите PDF | PDF zuerst komprimieren | Comprime primero el PDF | Najpierw skompresuj PDF |
| js.oversize | Page {start} alone is {size}, more than the limit, so it was saved as its own file. | Одна страница {start} занимает {size} — больше лимита, поэтому она сохранена отдельным файлом. | Seite {start} allein ist {size} groß und damit über dem Limit, daher wurde sie als eigene Datei gespeichert. | La página {start} por sí sola pesa {size}, más que el límite, así que se ha guardado como un archivo aparte. | Sama strona {start} waży {size}, czyli więcej niż limit, więc zapisano ją jako osobny plik. |

(`oversize` keeps its text; the shell appends the `compressFirst` link after it — see Task 6.) Edit the JSON with a short Python script that loads, sets keys and dumps with `ensure_ascii=False, indent=2` plus a trailing newline, so existing formatting is preserved; check `git diff` shows only the intended keys.

- [ ] **Step 2:** `python -m pytest -q tests/test_build_and_seo.py -k i18n` → PASS.
- [ ] **Step 3: Commit** `git commit -am "feat(compress): UI strings in 5 locales"`.

---

### Task 6: Shell changes, compress page controller, entry, split notice link

**Files:** Modify `src/js/pdftools/ui/shell.js`, `src/js/pdftools/ui/split-ui.js`, `src/js/pdftools/main.js`; create `src/js/pdftools/ui/compress-ui.js`.

- [ ] **Step 1: Shell — rows without a download, note links, hrefs.** In `showResults` replace the loop and the actions block with:

```js
  function showResults({ outputs, zipName }) {
    clearResults();
    const list = el('ul', 'pt-result-list');
    const downloadable = outputs.filter((o) => o.bytes);
    for (const out of outputs) {
      const li = el('li', `pt-result${out.note ? ' has-note' : ''}${out.bytes ? '' : ' no-download'}`);
      const info = el('div', 'pt-result-info');
      info.append(el('strong', '', out.label || out.name));
      let size = '';
      if (out.bytes) {
        size = out.before
          ? t('sizeChange', { before: formatBytes(out.before, lang), after: formatBytes(out.bytes.length, lang) })
          : formatBytes(out.bytes.length, lang);
      } else if (out.before) {
        size = formatBytes(out.before, lang);
      }
      if (size) info.append(el('span', 'pt-result-size', size));
      if (out.note) {
        const note = el('p', 'pt-result-note', out.note);
        if (out.noteLink?.href) {
          const link = el('a', '', out.noteLink.text);
          link.href = out.noteLink.href;
          note.append(' ', link);
        }
        info.append(note);
      }
      li.append(info);
      if (out.bytes) {
        const a = el('a', 'btn btn-primary btn-sm', t('download'));
        a.href = urlFor(out.bytes, 'application/pdf');
        a.download = out.name;
        a.dataset.output = out.name;
        li.append(a);
      }
      list.append(li);
    }
    const actions = el('div', 'pt-results-actions');
    if (downloadable.length > 1) {
      actions.append(
        button(t('downloadZip'), 'btn btn-secondary', () => {
          const parts = makeZipParts(downloadable.map((o) => ({ name: o.name, bytes: o.bytes })));
          const a = document.createElement('a');
          a.href = urlFor(parts, 'application/zip');
          a.download = zipName || 'pdf-files.zip';
          a.click();
        }, { action: 'zip' }),
      );
    } else if (downloadable.length === 1) {
      const poster = el('a', 'pt-poster-link', t('printAsPoster'));
      poster.href = strings.homeHref || '/';
      actions.append(poster);
    }
    els.results.append(list, actions);
    els.results.hidden = false;
  }
```

and add to the returned API object: `hrefs: { home: strings.homeHref || '/', compress: strings.compressHref || '' },`.

- [ ] **Step 2: Split notice link.** In `split-ui.js` `finish()`, give oversize parts a link:

```js
        note: p.oversize ? t('oversize', { start: p.start, size: formatBytes(p.bytes.length, shell.lang) }) : '',
        noteLink: p.oversize && shell.hrefs.compress ? { href: shell.hrefs.compress, text: t('compressFirst') } : null,
```

- [ ] **Step 3: `src/js/pdftools/ui/compress-ui.js`**:

```js
/** Compress one or more PDFs: levels 1–3 recompress images (worker), level 4 rasterises the pages. */
import { sniffKind } from '../core/sniff.js';
import { openPdf } from '../core/pdf-io.js';
import { baseName, outName, uniqueNames } from '../core/names.js';
import { formatBytes } from '../core/format.js';
import { worthKeeping } from '../ops/compress.js';
import { rasterizePdf } from '../ops/compress-raster.js';
import { createCompressRunner } from './compress-runner.js';
import { el, button, iconButton, radioGroup, focusedAction, restoreFocus } from './dom.js';

export const DEFAULT_LEVEL = 2;

export function mountCompress(shell) {
  const { t, els } = shell;
  const runner = createCompressRunner();
  runner.engine().then((engine) => { els.workspace.dataset.engine = engine; });
  let items = [];
  let nextId = 1;
  let level = DEFAULT_LEVEL;
  let warning = null;

  shell.onFiles(async (files) => {
    for (const f of files) {
      const id = nextId++;
      items.push(sniffKind(f.bytes, f.mime) === 'pdf'
        ? { id, name: f.name, bytes: f.bytes }
        : { id, name: f.name, error: t('errUnsupported', { name: f.name }) });
    }
    renderOptions();
    renderList();
  });
  shell.onReset(async () => {
    items = [];
  });
  shell.setQueuedBytes(() => items.reduce((n, i) => n + (i.bytes?.length || 0), 0));

  async function compressOne(bytes, opts) {
    if (level === 4) {
      await openPdf(bytes); // same refusals as levels 1–3: encrypted, restricted or cut-off files
      return rasterizePdf(bytes, opts);
    }
    return (await runner.compress(bytes, level, opts)).bytes;
  }

  shell.setRunHandler(async ({ signal, progress }) => {
    const ok = items.filter((i) => i.bytes);
    const names = uniqueNames(ok.map((i) => outName(baseName(i.name), 'compressed')));
    const outputs = [];
    for (let k = 0; k < ok.length; k += 1) {
      const item = ok[k];
      const before = item.bytes.length;
      if (ok.length > 1) progress(k, ok.length);
      try {
        const bytes = await compressOne(item.bytes, { signal, onProgress: ok.length === 1 ? progress : undefined });
        outputs.push(worthKeeping(before, bytes.length)
          ? { name: names[k], label: item.name, bytes, before, note: t('savedPct', { pct: Math.round((1 - bytes.length / before) * 100) }) }
          : { name: names[k], label: item.name, bytes: null, before, note: t('alreadyOptimized') });
      } catch (err) {
        if (err?.code === 'aborted' || ok.length === 1) throw err;
        outputs.push({ name: names[k], label: item.name, bytes: null, note: shell.describeError(err, item.name) });
      }
    }
    if (ok.length > 1) progress(ok.length, ok.length);
    return { outputs, zipName: 'compressed-pdfs.zip' };
  });

  function renderList() {
    const focus = focusedAction(els.files, 'id');
    const ul = el('ul', 'pt-file-list');
    items.forEach((item, i) => {
      const li = el('li', `pt-file${item.error ? ' is-error' : ''}`);
      li.dataset.id = String(item.id);
      const actions = el('span', 'pt-file-actions');
      actions.append(iconButton('×', t('remove', { name: item.name }), false, () => {
        items.splice(i, 1);
        renderList();
      }, 'remove'));
      li.append(el('span', 'pt-file-name', item.name), el('span', 'pt-file-info', item.error || formatBytes(item.bytes.length, shell.lang)), actions);
      ul.append(li);
    });
    const addMore = button(t('addMore'), 'btn btn-secondary btn-sm', () => shell.openPicker(), { action: 'add', disabled: shell.isRunning() });
    els.files.replaceChildren(ul, addMore);
    restoreFocus(els.files, focus, 'id');
    shell.setRunEnabled(items.some((x) => x.bytes));
  }

  function renderOptions() {
    if (els.options.childElementCount) return;
    const levels = radioGroup('pt-level', t('levelLabel'), [1, 2, 3, 4].map((n) => [String(n), t(`level${n}`)]), String(level), (v) => {
      level = Number(v);
      warning.hidden = level !== 4;
    });
    levels.classList.add('pt-levels');
    warning = el('p', 'export-status status-warn pt-raster-warning', t('rasterWarning'));
    warning.id = 'pt-raster-warning';
    warning.hidden = level !== 4;
    els.options.append(levels, warning);
  }
}
```

- [ ] **Step 4: Entry.** In `src/js/pdftools/main.js` import `mountCompress` from `./ui/compress-ui.js`, add `compress: mountCompress` to `MOUNTS`, and preload the pdf.js worker for compress too (level 4 renders with pdf.js):

```js
  // organize renders thumbnails and compress level 4 renders pages with pdf.js: start its worker now,
  // so the worker script is fetched while online
  if (root.dataset.tool === 'organize' || root.dataset.tool === 'compress') getPdfWorker().catch(() => {});
```

- [ ] **Step 5:** `node --test tests/js/*.test.mjs` → PASS (no Node test imports the UI). Quick syntax check of the browser modules: `node --check src/js/pdftools/ui/compress-ui.js src/js/pdftools/ui/compress-runner.js src/js/pdftools/compress-worker.js src/js/pdftools/ops/image-codec.js` (run one file per `node --check` call if your Node rejects several).
- [ ] **Step 6: Commit** `git commit -am "feat(compress): page controller, shell rows without download, oversize links to compression"` (add the new file first).

---

### Task 7: EN content, hub card, related blocks

**Files:** Create `content/pages/en/compress-pdf.json`; modify `content/pages/en/{pdf-tools,merge-pdf,split-pdf,index}.json`.

- [ ] **Step 1: `content/pages/en/compress-pdf.json`** (EN master; ≥ 400 words counted by `check_content.py`; title ≤ 65, description ≤ 155). Every factual claim below matches the code — keep it that way when editing:

```json
{
  "slug": "compress-pdf",
  "route": "/compress-pdf/",
  "template": "pdftool",
  "pdftool": {
    "tool": "compress",
    "preset": ""
  },
  "navLabel": "Compress PDF",
  "breadcrumbTitle": "Compress PDF",
  "title": "Compress PDF Without Uploading — Free, Works Offline",
  "description": "Make a PDF smaller right in your browser: images are recompressed on your device and nothing is uploaded. Four levels, before → after size.",
  "h1": "Compress a PDF without uploading it",
  "lead": "Make scanned documents and photo-heavy PDFs small enough to email or upload to a portal. The PDF is compressed inside your browser tab: nothing is uploaded, there is no sign-up and no watermark, and the text stays selectable on every level except Maximum.",
  "sections": [
    {
      "heading": "How to compress a PDF",
      "listType": "ol",
      "list": [
        "Drop one or more PDFs onto the page, or click Choose files.",
        "Pick a compression level. Recommended suits most files.",
        "Click Compress PDF.",
        "Check the before → after size of each file and download the smaller copy. With several files you can also download them all as one ZIP."
      ]
    },
    {
      "heading": "The four levels",
      "paragraphs": [
        "Most of the weight of a PDF is usually in its pictures: scanned pages, photos, screenshots. Levels 1 to 3 re-encode those pictures as JPEG at a lower resolution and leave everything else — text, fonts, vector drawings, links, bookmarks and form fields — exactly as it was. Level 4 turns each whole page into one picture."
      ],
      "table": {
        "headers": ["Level", "Pictures", "Text", "Good for"],
        "rows": [
          ["Light", "150 dpi, high JPEG quality", "Selectable", "Documents you will print"],
          ["Recommended", "110 dpi, good JPEG quality", "Selectable", "Email, upload portals, reading on screen"],
          ["Strong", "72 dpi, lower JPEG quality", "Selectable", "The smallest file that keeps its text"],
          ["Maximum", "Whole page as a 100 dpi image", "Becomes part of the image", "Files that must get under a hard size limit"]
        ]
      }
    },
    {
      "heading": "What gets smaller, and what does not",
      "paragraphs": [
        "Scans and photo PDFs shrink the most. A page scanned at 300 dpi and saved at Recommended keeps about (110 ÷ 300)² ≈ 13 % of its pixels, so a 20 MB scan often ends up at a few megabytes. Pictures that are already at or below the target resolution are only re-encoded, and a picture is replaced only when the new version is at least 10 % smaller.",
        "Text-only PDFs — reports, invoices, e-books exported from a word processor — contain little to compress. If the result would not be at least 1 % smaller, the tool says the file is already optimized and offers no download, so you never get a bigger file.",
        "Some kinds of pictures are left untouched on purpose: black-and-white scans stored as JBIG2 or CCITT (already very small), JPEG 2000, CMYK and other print colour spaces, 16-bit images, and masks that define transparency. Page thumbnails embedded by some scanners and leftovers of earlier edits are removed."
      ]
    },
    {
      "heading": "What happens to your files",
      "paragraphs": [
        "Compression runs in this tab: levels 1 to 3 in a background thread with pdf-lib, an open-source PDF library, and the browser's own image encoder; Maximum renders the pages with pdf.js. Nothing is uploaded — the browser's Network tab shows no request carrying your file — and once the page has loaded you can disconnect and keep working. Your original PDF is not changed."
      ]
    },
    {
      "heading": "Limits",
      "paragraphs": [
        "Encrypted or restricted PDFs are refused, including files that open without a password but block editing. Open such a file in a PDF viewer, choose Print → Save as PDF, and compress the saved copy. Very large files — hundreds of megabytes — can exhaust the browser's memory, especially on a phone.",
        "If one file still has to fit under a size limit after compression, Split PDF can cut it into parts that each stay below a given number of megabytes."
      ]
    }
  ],
  "faqs": [
    {
      "q": "Is my PDF uploaded anywhere?",
      "a": "No. The PDF is read and compressed inside your browser tab and never sent to a server. When you close the tab it is gone from memory."
    },
    {
      "q": "Is it free?",
      "a": "Yes. No sign-up, no watermark and no limit on files or pages from our side."
    },
    {
      "q": "Will the text still be searchable?",
      "a": "Yes on Light, Recommended and Strong: only the pictures change. On Maximum every page becomes an image, so text can no longer be selected or searched, and links and form fields are lost."
    },
    {
      "q": "Why did my PDF not get smaller?",
      "a": "Its size is probably in text, fonts or vector drawings rather than pictures, or its pictures are already compressed or of a kind the tool leaves alone, such as black-and-white JBIG2 scans. Try Strong, or Maximum if you can do without selectable text."
    },
    {
      "q": "Does it work offline?",
      "a": "Yes. Open the page while online; after it has loaded you can disconnect and keep compressing PDFs in the same tab."
    }
  ],
  "related": [
    "split-pdf",
    "merge-pdf",
    "pdf-poster-splitter"
  ]
}
```

Check the table renderer supports a section with both `paragraphs` and `table` (`render_sections` in `scripts/build.py` does: paragraphs, then list, then table).

- [ ] **Step 2: Hub.** In `content/pages/en/pdf-tools.json`: `hubCards` becomes `["compress-pdf", "merge-pdf", "jpg-to-pdf", "split-pdf", "delete-pdf-pages", ""]`; description → "Compress, merge and split PDFs, convert JPG to PDF, delete or rotate pages — in your browser. No upload, no sign-up, works offline." (≤ 155); lead's first sentence gains "Compress PDFs," at the start; the "Which tool do I need?" list gets a first item "Make a PDF smaller for email or an upload portal: Compress PDF.".
- [ ] **Step 3: Related.** Add `"compress-pdf"` to `related` of `merge-pdf.json` and `split-pdf.json` (first position) and of `index.json` (next to `merge-pdf`). In `split-pdf.json`, section "Three ways to split", append to the File size paragraph (after "…and is marked in the results."): " Compress the PDF first if you need it smaller."
- [ ] **Step 4:** `python scripts/check_content.py en` will still fail on `pdftool.tool` until Task 9 adds `compress` to `PDFTOOL_KINDS` in `check_content.py`; do that one-line change now (`PDFTOOL_KINDS = {"merge", "split", "organize", "compress"}`, `PDF_SLUGS` gains `"compress-pdf"`), then `python scripts/check_content.py en` → passes, compress-pdf ≥ 400 words.
- [ ] **Step 5: Commit** `git add content scripts/check_content.py && git commit -m "content(compress): EN page, hub card, related links"`.

---

### Task 8: RU, DE, ES, PL content (native writers + editor)

Same process as stage 1 Task 11 / SEO wave 1: one native-language writer agent per locale (parallel is fine — they only write `content/pages/<loc>/…`; **they must not run `scripts/build.py`**, which writes the shared `dist/`), then one editor agent per pair of locales.

- [ ] **Step 1: Writer brief** (one per locale `<loc>`): read `content/pages/en/compress-pdf.json` and the already-translated `content/pages/<loc>/split-pdf.json` (tone, terminology, how "PDF", "dpi", "Upload" are written in this locale). Write `content/pages/<loc>/compress-pdf.json` with the same keys, `route` `/<loc>/compress-pdf/`, natively phrased — not a calque — using the local search phrasing in `title`, `h1`, the first sentence of `lead` and one H2: ru «сжать pdf без загрузки» / «уменьшить размер pdf», de «PDF verkleinern» / «PDF komprimieren ohne Upload», es «comprimir PDF sin subir» / «reducir tamaño PDF», pl «zmniejszyć PDF» / «kompresja PDF bez wysyłania». Title ≤ 65 chars where the language allows (hard limit 72), description ≤ 155 (hard limit 165), ≥ 400 words (`python scripts/check_content.py <loc>`). The table keeps 4 rows; level names must match the UI strings in `content/i18n/<loc>.json` (`pdftools.js.level1…4`, first word before the dash) and the button label `pdftools.static.run.compress`. Facts must not change (dpi, 10 %, 1 %, which images are skipped, Maximum loses text/links/forms). Also apply Task 7 Steps 2–3 to the locale's `pdf-tools.json`, `merge-pdf.json`, `split-pdf.json`, `index.json`. Review the locale's new UI strings from Task 5 and fix anything unnatural (same placeholders). Report the `check_content.py <loc>` output.
- [ ] **Step 2: Editor brief** (ru+pl, de+es): check each new page against the EN master for factual drift, against the locale's other PDF pages for terminology, title/description lengths, natural phrasing; fix in place; run `python scripts/check_content.py <loc>`.
- [ ] **Step 3:** `python scripts/check_content.py` → passes for all locales.
- [ ] **Step 4: Commit** `git add content && git commit -m "content(compress): RU, DE, ES, PL pages"`.

---

### Task 9: Build wiring and build/SEO tests

**Files:** Modify `scripts/build.py`, `tests/test_build_and_seo.py`.

- [ ] **Step 1: Failing tests.** In `tests/test_build_and_seo.py`:
  - `PDF_TOOL_SLUGS = ("compress-pdf", "merge-pdf", "jpg-to-pdf", "split-pdf", "delete-pdf-pages")`; `PDF_TOOL_KIND` gains `"compress-pdf": "compress"`.
  - In `test_pdftool_pages_wire_the_right_tool` the multiple-files assertion becomes `assert (" multiple" in input_tag) == (PDF_TOOL_KIND[slug] in ("merge", "compress")), (loc, slug, input_tag)`.
  - Required dist files gain `"js/pdftools/compress-worker.js"` and `"js/pdftools/ui/compress-ui.js"`.
  - New test:

```python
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
```

  Run `python scripts/build.py` → FAIL ("Unknown pdftool 'compress'").

- [ ] **Step 2: Implement in `scripts/build.py`:**
  - `PDFTOOL_KINDS = {"merge", "split", "organize", "compress"}`.
  - `ASSET_IMPORT_RE` also versions worker URLs: change the first group to `(from\s*|import\s*\(\s*|new URL\(\s*)`.
  - In `pdftool_tokens`: `many = tool in ("merge", "compress")`; `PT_DROP_TITLE` = `dropTitleImages` if preset images, `dropTitleMany` if merge, `dropTitlePdfs` if compress, else `dropTitleOne`; `PT_ACCEPT` = `"image/*,application/pdf,.pdf"` only for merge, else `"application/pdf,.pdf"`.
  - `pt_js` gains `"compressHref": pages_by_loc[loc].get("compress-pdf", {}).get("route", "")`.
  - llms.txt intro: "…It also has in-browser PDF tools to compress PDFs, merge PDFs, convert JPG and other images to PDF, split a PDF, and delete, rotate or reorder pages; files never leave the device."

- [ ] **Step 3:** `python scripts/build.py && python scripts/check_content.py && python -m pytest -q tests/test_build_and_seo.py tests/test_js_units.py` → PASS. Spot-check `dist/compress-pdf/index.html`: `data-tool="compress"`, multiple file input, run button "Compress PDF", hreflang to all 5 locales, `dist/sitemap.xml` lists the 5 new URLs.
- [ ] **Step 4: Commit** `git commit -am "build(compress): compress-pdf pages, versioned worker URL, compressHref"`.

---

### Task 10: Styles

**Files:** `src/css/style.css` (near the `.pt-*` rules, ~line 1234).

- [ ] **Step 1:** The level radios carry long labels; give the group the full row and keep the warning under it:

```css
.pt-options .pt-levels { grid-column: 1 / -1; }
.pt-levels .pt-radio-option { align-items: flex-start; padding: 6px 0; }
.pt-levels .pt-radio-option input { margin-top: 3px; }
.pt-options .pt-raster-warning { grid-column: 1 / -1; margin: 0; }
.pt-result.no-download .pt-result-note { color: var(--muted); }
.pt-result-note a { white-space: nowrap; }
```

- [ ] **Step 2:** Build, open `/compress-pdf/` in the preview (`wpm-dist` serves the main checkout's `dist`; for this worktree add a launch config `wpm-compress` on port 8092 serving `E:\pasha\repos\widepostermaker-compress\dist` with `python -m http.server 8092 -d dist`), drop a PDF, check desktop and 375×812: no horizontal scroll, radios readable, the warning shows only on Maximum. Reload with `fetch(..., {cache: 'reload'})` after rebuilding.
- [ ] **Step 3: Commit** `git commit -am "style(compress): level radios and result rows without download"`.

---

### Task 11: End-to-end test in headless Chrome

**Files:** Create `tests/test_e2e_compress.py`.

Fixtures are generated with Pillow + PyMuPDF in a module-scoped fixture. Reuse `HELPERS_JS` and `_texts` from `tests/test_e2e_pdftools.py` (`from test_e2e_pdftools import HELPERS_JS, _texts`) and `run_harness` from `tests/e2e_support.py`.

- [ ] **Step 1: Write the test**:

```python
"""Drive /compress-pdf/ in headless Chrome and inspect the compressed PDFs with PyMuPDF."""

from __future__ import annotations

import base64
import io
import pathlib

import fitz
import pytest
from PIL import Image, ImageFilter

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
    return d


def _image_xrefs(pdf: fitz.Document) -> dict[int, dict]:
    out = {}
    for page in pdf:
        for img in page.get_images(full=True):
            xref, smask, w, h, bpc, cs, _, _, filt, _ = img
            out[xref] = {"page": page.number, "smask": smask, "w": w, "h": h, "cs": cs, "filter": filt}
    return out


RUNNER_JS = HELPERS_JS + r"""
import { compressPdf } from '/js/pdftools/ops/compress.js';
import { canvasCodec } from '/js/pdftools/ops/image-codec.js';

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

  // Offline after load: worker (levels 1–3) and pdf.js (level 4) were started while online
  await fetch('/__test__/go-offline', { method: 'POST' });
  rep.offline2 = (await compressOn(page, ['photos.pdf'], 2)).files.length;
  page.doc.getElementById('pt-reset').click();
  rep.offline4 = (await compressOn(page, ['photos.pdf'], 4)).files.length;
  return rep;
}
report(main);
"""


def _pdf(b64: str) -> fitz.Document:
    return fitz.open(stream=base64.b64decode(b64), filetype="pdf")


def test_compress_end_to_end(fx: pathlib.Path) -> None:
    rep = run_harness(DIST, fx, RUNNER_JS, timeout=300)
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
    assert dst.page_count == 4

    # Cancel leaves no error and no results; the next run works
    assert rep["cancel"]["results"] == 0 and "wrong" not in rep["cancel"]["status"].lower()
    assert rep["afterCancel"] == 1

    # Main-thread codec gives the same kind of saving
    assert rep["mainThread"]["replaced"] == 3 and rep["mainThread"]["after"] <= 0.6 * rep["mainThread"]["before"]

    # Offline after load
    assert rep["offline2"] == 1 and rep["offline4"] == 1
```

Notes for the implementer:
- `rep.warningHiddenByDefault` is informational; the real assertions are `warningAt2`/`warningAt4`.
- If PyMuPDF re-encodes the CMYK JPEG or the JPEG 2000 instead of storing it as-is, check with `fitz.open(path).xref_get_key(xref, "Filter")` and adjust the fixture (e.g. `doc.insert_image(..., stream=...)` on raw JPEG bytes keeps DCT); do not weaken the "untouched" assertion.
- The EXIF assertion relies on `imageOrientation: 'none'`. If it fails, the codec is rotating images — fix the codec, not the test.

- [ ] **Step 2:** `python scripts/build.py && python -m pytest -q tests/test_e2e_compress.py` → PASS. Then the whole e2e set: `python -m pytest -q tests/test_e2e_compress.py tests/test_e2e_pdftools.py tests/test_e2e_browser.py` → PASS (stage-1 e2e proves the shell change did not break merge/split/organize; the split oversize test should now show a link in the note).
- [ ] **Step 3: Commit** `git add tests/test_e2e_compress.py && git commit -m "test(compress): headless-Chrome e2e"`.

---

### Task 12: Empirical review with real files

Not a code task: two independent reviewer subagents, each given the branch and nothing of our conclusions.

- [ ] **Step 1: Correctness/robustness reviewer.** Builds a corpus in a scratch directory (never inside the repo): real PDFs found on this machine that are safe to process locally (public-domain book scans and article PDFs under `E:\pasha\RESEARCH` or similar — not personal documents), plus generated ones: grayscale 300-dpi scan, colour photo album, text-only report, CMYK print file, 16-bit image, Indexed PNG, PNG-predictor Flate image (PyMuPDF-generated or hand-built), SMask images, JBIG2 and JPX images, a PDF with incremental updates, a PDF with page thumbnails, a rotated page, a form, links and bookmarks. Drives `compressPdf` through headless Chrome (reuse `tests/e2e_support.run_harness`, a runner that fetches each fixture, calls the worker path and the main-thread path, posts back sizes and bytes) at levels 1–4. Checks per file: output opens in PyMuPDF and pypdf without warnings, page count and page sizes equal, extracted text equal (levels 1–3), bookmarks/links/form fields still present (levels 1–3), skipped images byte-identical, no output ever larger than input, visual difference (render at 50 dpi, mean absolute difference) small for levels 1–3, time and peak memory reasonable. Reports concrete failures with the file and level.
- [ ] **Step 2: Code reviewer.** Reads the diff `main..pdf-compress` against spec §3.6–§3.8 and this plan: correctness of classification, dictionary rewriting, worker protocol (races, cancel, errors, memory transfer), cache-busting of the worker URL, i18n completeness, accessibility of the level radios and the warning, content claims vs code.
- [ ] **Step 3:** Fix every confirmed finding with a regression test (Node unit or e2e), re-run the affected reviewer on the fix (review-loop rigor: re-review the fix itself, check data findings against the real files). Commit each fix separately.

---

### Task 13: Final verification and hand-over

- [ ] **Step 1:** `node --test tests/js/*.test.mjs`, `python scripts/build.py && python scripts/check_content.py && python -m pytest -q tests/` → all pass. Record counts.
- [ ] **Step 2:** Preview `/compress-pdf/`, `/ru/compress-pdf/`, `/pdf-tools/`: no console errors, hub shows the compress card first; one desktop screenshot of a result list (one compressed + one already optimized), one 375×812 screenshot of the options.
- [ ] **Step 3:** Update the execution note at the top of this plan, update project memory, leave a hand-over note in the shared notes folder. Report to Pavel: branch `pdf-compress` (not pushed, not merged — merging to `main` deploys and IndexNow pings the 5 new URLs), what the tool does, measured reductions on the corpus, test counts, screenshots.

---

## Self-review notes (filled in while writing)

- Spec §1: page × 5 locales (Tasks 7–9), hub card switched on and listed first (Task 7), related blocks on merge/split/tiler home (Task 7), cross-link "Print this as a poster" already in the shell (kept for one downloadable result), oversize notice links to compression (Tasks 5, 6).
- Spec §2.2: modules mapped in the file map (deviation 1). §2.3: worker with OffscreenCanvas + main-thread fallback (Task 4), no CSP change (`worker-src 'self' blob:` already allows a same-origin module worker), worker URL cache-busted (Task 9).
- Spec §3.6: eligibility and skips (Task 2, deviation 5), DCT + Flate with PNG predictors (Tasks 1–3), DPI rule (deviation 3), levels table (Task 2 test), `convertToBlob` (Task 4), ≤ 90 % rule, dict rewrite with SMask kept, `/Thumb` removed (deviation 8), object streams on save (`savePdf`), never bigger (deviation 4).
- Spec §3.7: 100 dpi, 4096 cap, JPEG 0.6, page size with rotation applied (Task 4), visible warning (Tasks 5, 6), main thread (deviation 2).
- Spec §3.8: encrypted/corrupt via `openPdf` codes (also before level 4), per-file errors in a batch (deviation 7), large-file warning (shell), per-image progress, cancel terminates the worker.
- Spec §5: Node units for the predictor (all 5 filter types) and the compress core; build/SEO tests; e2e: level 2 ≥ 40 % with text, level 4 no text, already-optimized, plus mixed/skip, cancel, fallback and offline.
- Names used consistently: `unpredictPng`; `LEVELS`, `MAX_PIXELS`, `REPLACE_RATIO`, `classifyImage`, `findImages`, `longestPageSide`, `targetSize`, `inflate`, `recompressImages`, `removeThumbnails`, `pruneUnreachable`; `compressPdf`, `worthKeeping`; `canvasCodec`; `RASTER`, `rasterScale`, `rasterizePdf`; `createCompressRunner` (`engine`, `compress`); `mountCompress`; shell `hrefs`, output `noteLink`, outputs with `bytes: null`.
