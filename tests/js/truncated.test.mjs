import test from 'node:test';
import assert from 'node:assert/strict';
import { getPdfLib } from '../../src/js/vendor-loaders.js';
import { openPdf, PdfToolError } from '../../src/js/pdftools/core/pdf-io.js';
import { makeNoisePng } from './helpers.mjs';

async function fivePages(useObjectStreams) {
  const { PDFDocument } = await getPdfLib();
  const doc = await PDFDocument.create();
  for (let i = 0; i < 5; i += 1) {
    const page = doc.addPage([300 + i, 400]);
    page.drawText(`Page ${i + 1}`, { x: 20, y: 300, size: 24 });
    page.drawRectangle({ x: 20 + i * 10, y: 100, width: 50, height: 50 });
  }
  return doc.save({ useObjectStreams });
}

async function withImages() {
  const { PDFDocument } = await getPdfLib();
  const doc = await PDFDocument.create();
  for (let i = 0; i < 5; i += 1) {
    const page = doc.addPage([300 + i, 400]);
    page.drawText(`Page ${i + 1}`, { x: 20, y: 300, size: 24 });
    page.drawImage(await doc.embedPng(makeNoisePng(24, 24, i + 3)), { x: 20, y: 20, width: 100, height: 100 });
  }
  return doc.save();
}

const ascii = (s) => new TextEncoder().encode(s);
const join = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let pos = 0;
  for (const p of parts) {
    out.set(p, pos);
    pos += p.length;
  }
  return out;
};
function eofEnd(bytes) {
  const text = new TextDecoder('latin1').decode(bytes);
  return text.lastIndexOf('%%EOF') + 5;
}

// pdf-lib logs "Trying to parse invalid object" while recovering a cut file; that noise is expected.
const fixtures = {
  'text, plain objects': () => fivePages(false),
  'text, object streams': () => fivePages(true),
  'images': withImages,
};
for (const [name, make] of Object.entries(fixtures)) {
  test(`a truncated PDF is corrupt unless the whole file up to %%EOF is there (${name})`, async () => {
    const full = await make();
    assert.equal((await openPdf(full)).getPageCount(), 5);
    const end = eofEnd(full);
    const cuts = new Set();
    for (let pct = 1; pct < 100; pct += 1) cuts.add(Math.floor(full.length * pct / 100));
    for (let k = 1; k <= 40; k += 1) cuts.add(full.length - k);
    for (const len of [...cuts].sort((a, b) => a - b)) {
      const cut = full.slice(0, len);
      let doc = null;
      try {
        doc = await openPdf(cut);
      } catch (err) {
        assert.ok(err instanceof PdfToolError && err.code === 'corrupt', `cut at ${len}: ${err}`);
        continue;
      }
      assert.ok(len >= end, `cut at ${len} of ${full.length} (%%EOF ends at ${end}) opened with ${doc.getPageCount()} pages`);
      assert.equal(doc.getPageCount(), 5);
    }
  });
}

test('trailing whitespace after %%EOF is fine; an unfinished update after it is not', async () => {
  const full = await fivePages(false);
  assert.equal((await openPdf(join(full, ascii('\r\n\n   \n\t\n')))).getPageCount(), 5);
  assert.equal((await openPdf(join(full, ascii(' '.repeat(900))))).getPageCount(), 5);
  // An incremental update cut before its own %%EOF: the file would open as the older revision.
  const update = ascii(`\n99 0 obj\n<< /Filler (${'x'.repeat(1200)}) >>\nendobj\n`);
  await assert.rejects(openPdf(join(full, update)), (err) => err instanceof PdfToolError && err.code === 'corrupt');
  assert.equal((await openPdf(full.buffer.slice(full.byteOffset, full.byteOffset + full.length))).getPageCount(), 5);
});

test('openPdf rejects a page tree that declares more pages than it has, nothing else', async () => {
  const { PDFDocument, PDFName, PDFNumber } = await getPdfLib();
  const doc = await PDFDocument.create();
  doc.addPage([100, 100]);
  doc.addPage([100, 100]);
  doc.catalog.Pages().set(PDFName.of('Count'), PDFNumber.of(3));
  await assert.rejects(openPdf(await doc.save()), (err) => err instanceof PdfToolError && err.code === 'corrupt');
  // pdf.js opens these too: a /Count that is missing or too small cannot come from truncation.
  doc.catalog.Pages().set(PDFName.of('Count'), PDFNumber.of(1));
  assert.equal((await openPdf(await doc.save())).getPageCount(), 2);
  doc.catalog.Pages().delete(PDFName.of('Count'));
  assert.equal((await openPdf(await doc.save())).getPageCount(), 2);
});
