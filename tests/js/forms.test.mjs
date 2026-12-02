import test from 'node:test';
import assert from 'node:assert/strict';
import { getPdfLib } from '../../src/js/vendor-loaders.js';
import { dictSnapshot, makeFormDeck, pageAnnots, pageObjectCount, pageWidths } from './helpers.mjs';
import { copyIntoNew, copyPagesWithoutInternalLinks, openPdf, PdfToolError } from '../../src/js/pdftools/core/pdf-io.js';
import { extractToOne, splitBySize } from '../../src/js/pdftools/ops/split.js';
import { organizePages } from '../../src/js/pdftools/ops/organize.js';
import { mergeItems } from '../../src/js/pdftools/ops/merge.js';

const N = 20;

// A form field spanning pages reaches every page: widget /Parent -> field /Kids -> other widgets -> /P.
// Without care, "keep 2 of 20" writes all 20 pages (deleted ones included) as orphan objects.
test('a form spanning all pages does not drag the other pages into the output', async () => {
  const withForm = await openPdf(await makeFormDeck(N));
  const plain = await openPdf(await makeFormDeck(N, { form: false }));
  const keep = [{ index: 4 }, { index: 9 }];
  const org = await organizePages(withForm, keep);
  const orgPlain = await organizePages(plain, keep);
  assert.equal(await pageObjectCount(org), 2);
  assert.deepEqual(await pageWidths(org), [304, 309]);
  assert.ok(org.length < orgPlain.length * 1.1, `keep-2 with form ${org.length} vs ${orgPlain.length} without`);
  // The kept pages still show their widgets (text field and radio button).
  assert.deepEqual((await pageAnnots(org)).map((a) => a.map((x) => x.subtype)), [['/Widget', '/Widget'], ['/Widget', '/Widget']]);
  const one = await extractToOne(withForm, [{ start: 1, end: 1 }]);
  assert.equal(await pageObjectCount(one), 1);
  assert.ok(one.length < orgPlain.length, `1-page extract is ${one.length} bytes`);
  const merged = await mergeItems([{ kind: 'pdf', bytes: await withForm.save() }]);
  assert.equal(await pageObjectCount(merged), N);
});

test('split by size is not fooled by a form spanning all pages', async () => {
  const src = await openPdf(await makeFormDeck(N));
  const parts = await splitBySize(src, 200000);
  assert.ok(parts.every((p) => !p.oversize), parts.map((p) => `${p.start}-${p.end}${p.oversize ? '!' : ''}`).join(' '));
  assert.ok(parts.length < N);
});

test('the source document is left exactly as it was, also when the copy throws', async () => {
  const src = await openPdf(await makeFormDeck(6));
  const before = await dictSnapshot(src);
  await extractToOne(src, [{ start: 2, end: 3 }, { start: 1, end: 1 }]);
  await Promise.all([extractToOne(src, [{ start: 1, end: 1 }]), organizePages(src, [{ index: 5 }, { index: 2 }])]);
  assert.equal(await dictSnapshot(src), before);

  const { PDFName } = await getPdfLib();
  let pDuringCopy = null;
  const failing = {
    copyPages: async () => {
      pDuringCopy = src.getPages().map((page) => page.node.get(PDFName.of('Annots')))
        .flatMap((raw) => src.context.lookup(raw)?.asArray?.() ?? [])
        .filter((entry) => src.context.lookup(entry).get(PDFName.of('P')) !== undefined).length;
      throw new Error('boom');
    },
  };
  await assert.rejects(copyPagesWithoutInternalLinks(failing, src, [0, 1]), /boom/);
  assert.equal(pDuringCopy, 0, 'annotations still pointed at their pages during the copy');
  assert.equal(await dictSnapshot(src), before);
});

test('page indices are checked before copying', async () => {
  const src = await openPdf(await makeFormDeck(3, { form: false }));
  for (const bad of [[3], [-1], [0, 1.5], [NaN], [undefined], ['1']]) {
    await assert.rejects(copyIntoNew(src, bad), (err) => err instanceof PdfToolError && err.code === 'noPages', `indices ${bad}`);
  }
  assert.deepEqual(await pageWidths(await (await copyIntoNew(src, [2, 0, 2])).save()), [302, 300, 302]);
});
