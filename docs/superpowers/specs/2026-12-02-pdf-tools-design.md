# WidePosterMaker — PDF tools (compress, split, merge, organize) — Design

Date: 2026-12-02
Author: Pavel Novikau
Status: Approved in brainstorming (sections 1–4); awaiting review of this document

## 0. Context and goal

- Goal: traffic. Search Console on 2026-12-02: 25 impressions, 0 clicks, 3 of 50 pages indexed (the sitemap had never been submitted; fixed the same day). The site needs more useful pages and more reasons to be linked.
- "compress / merge / split pdf" head terms are owned by iLovePDF, Smallpdf, Adobe, PDF24. A new domain will not rank for them soon. The realistic targets are the long tail and local languages ("compress pdf without uploading", «сжать pdf без загрузки», "PDF zusammenfügen offline", "unir pdf sin subir", "połącz pdf offline"), where our real difference holds: **files never leave the browser, works offline, free, no watermark, no sign-up**.
- Everything stays client-side, like the poster tiler. pdf-lib 1.17.1 and pdf.js 6.5.438 are already vendored in `src/vendor/`; no new runtime dependency and no new network origin.

## 1. Pages and SEO

| slug | tool (`data-pdftool`) | primary EN cluster | page angle |
| --- | --- | --- | --- |
| `pdf-tools` | hub (guide-like, no tool) | free pdf tools no upload | cards for the 5 tools + the poster tiler |
| `compress-pdf` | `compress` | compress pdf without uploading | 4 levels, "before → after" per file |
| `merge-pdf` | `merge` | merge pdf offline | PDFs and images into one file, drag to reorder |
| `jpg-to-pdf` | `merge`, preset `images` | jpg to pdf | own landing: page size + margins for photos/scans |
| `split-pdf` | `split` | split pdf | ranges / every N pages / by file size |
| `delete-pdf-pages` | `organize` | delete pages from pdf | thumbnails: delete, rotate, reorder |

- 6 pages × 5 locales (en, ru, de, es, pl) = **30 new URLs**, all in the sitemap with hreflang, canonical and x-default, exactly like the existing pages.
- Content process from wave 1: EN master → one native-language agent per locale (local query phrasing in title, H1, first paragraph and one H2) → editor agent → `scripts/check_content.py <loc>`. Main content 400–600 words per tool page (competitor tool pages are thin; no padding), 4–6 FAQs (FAQPage JSON-LD), a worked example, "Related tools".
- Title pattern: `<local query phrase> — free, no upload | WidePosterMaker`, ≤ 65 chars where the language allows; description ≤ 155 chars. Every title/H1 carries the "no upload / offline" difference.
- `split-pdf` must not cannibalise the existing `pdf-poster-splitter` (one big page → many printable sheets). `split-pdf` = "split a PDF into separate files"; both pages link to each other with one sentence explaining the difference. The header label of `pdf-poster-splitter` changes from "PDF Splitter" to "PDF Poster" (all 5 locales) so the two are not confused.
- Navigation: the header shows two primary entries, **Poster Maker** (`/`) and **PDF Tools** (`/pdf-tools/`), plus the language switch. The tiler presets (A4 Maker, US Letter, 100% Patterns, PDF Poster, Assembly Guide) move to the footer tool list (already there) and to the "Related tools" blocks. Mobile menu mirrors the header.
- Cross-links in both directions: after merge/compress the result panel offers "Print this as a poster" (link to `/` or the locale home); the tiler's related block gains links to `compress-pdf` and `merge-pdf`.

## 2. Architecture

### 2.1 Build

- New template `templates/pdftool.html`: drop zone, file list / thumbnail grid, options panel, action button, progress bar, results list, then the page content sections (same section/FAQ/related rendering as `tool`).
- `<body data-pdftool="merge|split|organize|compress" data-pdftool-preset="…">`. `jpg-to-pdf` uses `merge` with preset `images` (accept filter favours images, page-size options shown first).
- `scripts/build.py`: new branch `template == "pdftool"` (JSON-LD WebApplication like `tool`; `pdftool` pages get `<script type="module" src="/js/pdftools/main.js">` instead of `app.js`); the hub uses `guide` with a new `cards` block. Cache-busting (`?v=<sha10>`) extends to `pdftools/main.js` and its relative imports, as it already does for `app.js`.
- UI strings: `content/i18n/<loc>.json` → new `pdftools` object (buttons, mode names, level names, errors, warnings, result labels), emitted into the page as JSON like `i18n-data` today.

### 2.2 JavaScript modules (`src/js/pdftools/`)

| module | responsibility | depends on |
| --- | --- | --- |
| `main.js` | reads `data-pdftool`, mounts the matching tool, wires intake → tool → results | everything below |
| `core/intake.js` | drag-drop + file picker, type by magic bytes (`%PDF`, JPEG `FFD8`, PNG, WebP `RIFF…WEBP`), size warning | — |
| `core/pdf-io.js` | load/save via pdf-lib, encrypted/corrupt detection → typed errors | `vendor-loaders.js` |
| `core/thumbs.js` | page thumbnails via existing `pdf-reader.js`, rendered only when visible (IntersectionObserver) | `pdf-reader.js` |
| `core/ranges.js` | parse `"1-3, 5, 8-"` → validated ranges; pure | — |
| `core/zip.js` | store-only ZIP writer (local headers, central directory, CRC32); pure | — |
| `core/download.js` | Blob download, file naming (`name_1-3.pdf`, `name_part2.pdf`, `name_compressed.pdf`, `name_merged.pdf`) | — |
| `tools/merge.js` | PDF pages via `copyPages`; images embedded on pages | `pdf-io`, `../exif.js` |
| `tools/split.js` | ranges / every N / by size | `pdf-io`, `ranges`, `zip` |
| `tools/organize.js` | delete, rotate, reorder → one PDF | `pdf-io`, `thumbs` |
| `tools/compress.js` | level selection, runs the worker, falls back to main thread | worker below |
| `tools/compress-worker.js` | Web Worker entry: image recompression or rasterisation | `compress-images.js`, `compress-raster.js` |
| `tools/compress-images.js` | levels 1–3: recompress image XObjects (§3.6) | pdf-lib, `png-predictor.js` |
| `tools/png-predictor.js` | undo PNG predictors (Predictor ≥ 10) on inflated rows; pure | — |
| `tools/compress-raster.js` | level 4: render pages with pdf.js, rebuild PDF from JPEGs | pdf.js, pdf-lib |

Targeted improvement: the lazy pdf-lib loader that lives inside `src/js/pdf-exporter.js` moves to `src/js/vendor-loaders.js` (pdf-lib + pdf.js loaders), used by both the tiler and the PDF tools. Behaviour of the tiler does not change.

### 2.3 Threads

- merge, split, organize run on the main thread, yielding (`await` a macrotask) between pages and updating the progress bar.
- compress runs in a module Web Worker with `OffscreenCanvas` (`worker-src 'self' blob:` is already allowed by the CSP). If `OffscreenCanvas` or module workers are missing, the same code runs on the main thread with yields.
- No CSP change. No network request besides loading the site's own static files.

## 3. Behaviour

### 3.1 Split — by ranges
- Input syntax: comma-separated tokens `N`, `A-B`, `A-` (to the end), spaces ignored. `B < A`, `0`, non-numbers and pages beyond the document are errors, reported on the offending token ("12 — this file has 10 pages").
- Output mode (radio): **one file per range** (ZIP when more than one) or **all selected pages in one file** (order as typed, duplicates allowed).

### 3.2 Split — every N pages
- N ≥ 1 (N = 1 → one file per page). The last part may be shorter. Output: ZIP.

### 3.3 Split — by file size
- Input: limit in MB (default 10, min 0.5). Effective limit = 98% of the input.
- Shared resources (fonts, images reused across pages) are copied into every part, so per-page sizes cannot be summed. For each part starting at page `s`: grow the end `e` by doubling while `size(s..e) ≤ limit`, then binary-search the last fitting `e`. `size()` = byte length of a pdf-lib save of that page range. ≈ log₂(n) saves per part.
- A single page larger than the limit becomes its own part, flagged "larger than the limit — compress the PDF first" with a link to `compress-pdf`.
- The search takes a `measure(start, end) → Promise<bytes>` function so it can be unit-tested with a fake measure.

### 3.4 Merge (and jpg-to-pdf)
- A list of files; reorder by drag (pointer events) and by ↑/↓ buttons (phone + keyboard); remove with ×. Adding more files appends.
- PDF: all pages via `copyPages`, in list order.
- JPEG and PNG: embedded as-is (`embedJpg` / `embedPng`), no recompression. Other image types the browser can decode (WebP, GIF first frame, BMP, AVIF): drawn to a canvas and encoded JPEG 0.92. JPEG EXIF orientation applied with the existing `exif.js`.
- Image page options: **Page size** = fit to image (default on `jpg-to-pdf`: 1 px = 0.75 pt, i.e. 96 dpi) / A4 / US Letter; **Orientation** = follow image / portrait / landscape; **Margin** = none / 10 mm. The image is scaled to fit inside the margins and centered.
- Output metadata: Producer "WidePosterMaker", Title = first file's name without extension.
- Known limitation (stated in the FAQ): bookmarks and interactive form fields of the source PDFs are not carried over (pdf-lib `copyPages` limitation).

### 3.5 Organize (delete-pdf-pages)
- Thumbnail grid of all pages. Per page: delete toggle (page greyed, not removed from the grid until export), rotate ↻ 90° (adds to the page's existing `/Rotate`), drag to reorder, ←/→ buttons. "Reset" restores the original state.
- Output: one PDF with the kept pages in grid order and their rotations.

### 3.6 Compress — levels 1–3 (image recompression)
- Walk every indirect object; act on streams with `/Subtype /Image`.
- Eligible:
  - single filter `/DCTDecode`, ColorSpace DeviceRGB, DeviceGray or ICCBased with N = 1 or 3 (CMYK JPEGs are skipped: browsers decode them inconsistently);
  - single filter `/FlateDecode`, BitsPerComponent 8, ColorSpace DeviceRGB / DeviceGray / ICCBased N ∈ {1, 3}, optional `/DecodeParms` with Predictor 1 or ≥ 10 (PNG predictors, undone by `png-predictor.js`). Inflate with `DecompressionStream('deflate')`.
- Skipped as-is: JBIG2, JPX, CCITT, Indexed, Lab, Separation/DeviceN, 1/2/4/16-bit, any `/Decode` array, `/ImageMask true`, multi-filter chains.
- `/SMask` references are kept unchanged (PDF allows a soft mask of different dimensions than its base image).
- Target size: effective DPI is estimated conservatively as `imageWidthPx / (widestPageWidthPt / 72)` (as if the image spanned the widest page). If above the level's DPI, downscale proportionally; never upscale.

| level | name | target DPI | JPEG quality |
| --- | --- | --- | --- |
| 1 | Light | 150 | 0.80 |
| 2 | Recommended (default) | 110 | 0.70 |
| 3 | Strong | 72 | 0.60 |

- Re-encode with `OffscreenCanvas.convertToBlob({type: 'image/jpeg', quality})`. Replace the stream only if the new bytes are ≤ 90% of the old: new dict `/Filter /DCTDecode`, `/Width`, `/Height`, `/BitsPerComponent 8`, `/ColorSpace /DeviceRGB`, `/DecodeParms` removed, `/SMask` kept.
- Also remove page `/Thumb` entries. Save with `useObjectStreams: true`.
- If the output is not smaller than the input, report "This PDF is already optimized" and offer no download of a bigger file.

### 3.7 Compress — level 4 "Maximum" (rasterise)
- pdf.js renders every page at 100 dpi (longest side capped at 4096 px), JPEG 0.60; a new PDF gets one page per render with the original page size (rotation applied via the viewport).
- A visible warning before running: "Text becomes an image: it can no longer be selected or searched."

### 3.8 Errors, limits, progress
- Encrypted PDF → "This PDF is password-protected. Remove the password and try again." (no decryption).
- Not a PDF / corrupt → localized message with the file name; other files in the batch still process.
- Inputs over 300 MB → warning ("your browser may run out of memory, especially on a phone"), not a block.
- Progress per page (split/merge/organize) or per image (compress). "Cancel" terminates the compress worker; on the main thread cancel takes effect between pages.
- Results: one row per output with "before → after" size and a download button; a "Download all (ZIP)" button when there is more than one output. Inputs are never modified; everything lives in tab memory.

## 4. Delivery order (one spec, two stages)

1. **Stage 1:** `vendor-loaders.js` refactor, `pdftool` template + build branch, header/nav change, core modules, merge (+ jpg-to-pdf), split (all three modes), organize, hub page; content for these 5 pages × 5 locales. Can ship on its own.
2. **Stage 2:** compress (levels 1–4, worker), its fixture set, `compress-pdf` content × 5 locales, hub card switched on.

## 5. Testing

- **`node --test` (new `tests/js/`, run in CI `verify`)**: `ranges.js` (valid/invalid tokens, open end, out of range), `zip.js` (output opened by Python `zipfile` in the same job, CRCs match), split-by-size search with a fake `measure` (exact fits, single oversize page, limit smaller than every page), `png-predictor.js` (all 5 PNG filter types against known rows).
- **`tests/test_build_and_seo.py`**: the 30 new URLs in the sitemap with hreflang; titles ≤ 65 chars (EN) and descriptions ≤ 155; every `pdftools.*` key present in all 5 locales; header contains the `/pdf-tools/` link; `pdftool` pages load `pdftools/main.js` with a cache-busting hash and not `app.js`.
- **`tests/test_e2e_browser.py` (headless Chrome, local)**, outputs inspected with pypdf / PyMuPDF:
  - merge: 2 PDFs + 1 JPEG → page count and order by marker text; the JPEG page size for "fit to image".
  - split: ranges → ZIP entries and page counts; by size (limit set below the fixture size) → every part ≤ limit except a flagged oversize page.
  - organize: delete page 2, rotate page 1 → page count and `/Rotate`.
  - compress level 2: fixture with 3 large JPEGs + a text layer → ≥ 40% smaller, text still extractable, same page count.
  - compress level 4: no extractable text, smaller file.
  - already-optimized text-only PDF → "already optimized" message, no larger download.
  - phone 375×812: merge page has no horizontal scroll and the action button is reachable.

## 6. Out of scope

Password removal or encryption, OCR, PDF → Word/JPG, signing, watermarks, page numbers, keeping bookmarks/forms when merging, compression via Ghostscript/qpdf WASM (Ghostscript is AGPL and ~15 MB; qpdf gives structural gains only).
