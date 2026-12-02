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

test('mergeItems refuses an empty list', async () => {
  await assert.rejects(mergeItems([]), (err) => err instanceof PdfToolError && err.code === 'noPages');
});
