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

test('organizePages normalises rotations to quarter turns', async () => {
  const src = await openPdf(await makePdf(widths(1)));
  const out = await organizePages(src, [
    { index: 0, rotate: -90 },
    { index: 0, rotate: 450 },
    { index: 0, rotate: 44 },
    { index: 0, rotate: 46 },
    { index: 0, rotate: 90.0000001 },
    { index: 0, rotate: NaN },
    { index: 0 },
    { index: 0, rotate: null },
    { index: 0, rotate: 720 },
  ]);
  assert.deepEqual(await pageRotations(out), [270, 90, 0, 90, 90, 0, 0, 0, 0]);
});

test('organizePages normalises a source /Rotate that is not a quarter turn', async () => {
  const { PDFDocument, PDFName, PDFNumber } = await getPdfLib();
  const doc = await PDFDocument.load(await makePdf(widths(3)));
  doc.getPage(0).node.set(PDFName.of('Rotate'), PDFNumber.of(45));
  doc.getPage(1).node.set(PDFName.of('Rotate'), PDFNumber.of(-90));
  doc.getPage(2).node.set(PDFName.of('Rotate'), PDFNumber.of(100));
  const src = await openPdf(await doc.save());
  const out = await organizePages(src, [
    { index: 0, rotate: 0 },
    { index: 0, rotate: 90 },
    { index: 1, rotate: 0 },
    { index: 2, rotate: 180 },
  ]);
  assert.deepEqual(await pageRotations(out), [90, 180, 270, 270]);
});

test('organizePages rejects page indices outside the document', async () => {
  const src = await openPdf(await makePdf(widths(3)));
  for (const index of [3, -1, 1.5, NaN, undefined, '1']) {
    await assert.rejects(organizePages(src, [{ index: 0 }, { index }]), (err) => err.code === 'noPages', `index ${index}`);
  }
});
