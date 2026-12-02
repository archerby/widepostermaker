import test from 'node:test';
import assert from 'node:assert/strict';
import { getPdfLib } from '../../src/js/vendor-loaders.js';
import { openPdf, PdfToolError } from '../../src/js/pdftools/core/pdf-io.js';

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

// pdf-lib logs "Trying to parse invalid object" while recovering a cut file; that noise is expected.
for (const useObjectStreams of [false, true]) {
  test(`a truncated PDF is corrupt, never silently shorter (object streams: ${useObjectStreams})`, async () => {
    const full = await fivePages(useObjectStreams);
    assert.equal((await openPdf(full)).getPageCount(), 5);
    const outcomes = [];
    // Text-only pages: pdf-lib recovers from many cut points (with images most cuts fail to parse).
    // Without the /Count check, the plain file cut at 65 % opened with 4 of 5 pages.
    for (let pct = 5; pct < 100; pct += 5) {
      const frac = pct / 100;
      const cut = full.slice(0, Math.floor(full.length * frac));
      try {
        const doc = await openPdf(cut);
        outcomes.push(`${frac}:${doc.getPageCount()}`);
        assert.equal(doc.getPageCount(), 5, `cut at ${frac} opened with ${doc.getPageCount()} pages`);
      } catch (err) {
        if (err instanceof assert.AssertionError) throw err;
        assert.ok(err instanceof PdfToolError && err.code === 'corrupt', `cut at ${frac}: ${err}`);
        outcomes.push(`${frac}:corrupt`);
      }
    }
    assert.ok(outcomes.some((o) => o.endsWith('corrupt')), outcomes.join(' '));
  });
}

test('openPdf rejects a page tree whose /Count disagrees with its pages', async () => {
  const { PDFDocument, PDFName, PDFNumber } = await getPdfLib();
  const doc = await PDFDocument.create();
  doc.addPage([100, 100]);
  doc.addPage([100, 100]);
  doc.catalog.Pages().set(PDFName.of('Count'), PDFNumber.of(3));
  await assert.rejects(openPdf(await doc.save()), (err) => err instanceof PdfToolError && err.code === 'corrupt');
  doc.catalog.Pages().delete(PDFName.of('Count'));
  await assert.rejects(openPdf(await doc.save()), (err) => err instanceof PdfToolError && err.code === 'corrupt');
});
