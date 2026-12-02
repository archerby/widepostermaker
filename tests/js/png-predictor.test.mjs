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

test('unpredictPng works in place: the result is the start of the input buffer, which it overwrites', () => {
  const w = 50;
  const h = 40;
  const raw = gradient(w, h, 3, 2);
  const filtered = pngFilterRows(raw, w * 3, 3, [4, 3, 2, 1, 0]);
  const out = unpredictPng(filtered, { rowBytes: w * 3, bpp: 3, rows: h });
  assert.equal(out.buffer, filtered.buffer);
  assert.equal(out.byteOffset, filtered.byteOffset);
  assert.equal(out.length, w * 3 * h);
  assert.deepEqual(out, raw);
});
