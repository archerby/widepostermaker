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
