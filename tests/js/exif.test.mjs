import test from 'node:test';
import assert from 'node:assert/strict';
import { readJpegExifOrientation, withoutExifOrientation } from '../../src/js/exif.js';

/** SOI + APP1 Exif (IFD0 with one Orientation entry) + a fake APP0 + SOS + EOI. */
function jpegWithOrientation(value, little = true) {
  const tiff = new Uint8Array(8 + 2 + 12 + 4);
  const v = new DataView(tiff.buffer);
  tiff.set(little ? [0x49, 0x49] : [0x4d, 0x4d], 0);
  v.setUint16(2, 0x2a, little);
  v.setUint32(4, 8, little);
  v.setUint16(8, 1, little); // one entry
  v.setUint16(10, 0x0112, little); // Orientation
  v.setUint16(12, 3, little); // SHORT
  v.setUint32(14, 1, little); // count
  v.setUint16(18, value, little);
  const app1Body = new Uint8Array([0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff]);
  const len = app1Body.length + 2;
  return new Uint8Array([
    0xff, 0xd8,
    0xff, 0xe1, len >> 8, len & 0xff, ...app1Body,
    0xff, 0xe0, 0x00, 0x04, 0x12, 0x34,
    0xff, 0xda, 0x00, 0x02, 0xaa, 0xbb,
    0xff, 0xd9,
  ]);
}

test('withoutExifOrientation resets orientation 6 to 1 in a copy (little and big endian)', () => {
  for (const little of [true, false]) {
    const src = jpegWithOrientation(6, little);
    const before = src.slice();
    const out = withoutExifOrientation(src);
    assert.equal(readJpegExifOrientation(src), 6);
    assert.equal(readJpegExifOrientation(out), 1);
    assert.notEqual(out, src);
    assert.deepEqual(src, before, 'input untouched');
    assert.equal(out.length, src.length);
    const changed = [...out].map((b, i) => (b === src[i] ? -1 : i)).filter((i) => i >= 0);
    assert.ok(changed.length >= 1 && changed.length <= 2, `only the tag value changes: ${changed}`);
  }
});

test('withoutExifOrientation returns the same bytes when there is nothing to change', () => {
  const upright = jpegWithOrientation(1);
  assert.equal(withoutExifOrientation(upright), upright);
  const noExif = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 1, 2, 0xff, 0xda, 0x00, 0x02, 0xff, 0xd9]);
  assert.equal(withoutExifOrientation(noExif), noExif);
  const notJpeg = new Uint8Array(64).fill(9);
  assert.equal(withoutExifOrientation(notJpeg), notJpeg);
});

test('withoutExifOrientation works on a subarray view (byteOffset ≠ 0)', () => {
  const src = jpegWithOrientation(8);
  const padded = new Uint8Array(src.length + 10);
  padded.set(src, 10);
  const view = padded.subarray(10);
  const out = withoutExifOrientation(view);
  assert.equal(readJpegExifOrientation(out), 1);
  assert.equal(readJpegExifOrientation(view), 8);
});
