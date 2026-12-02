import test from 'node:test';
import assert from 'node:assert/strict';
import { crc32, makeZip } from '../../src/js/pdftools/core/zip.js';

test('crc32 matches the standard check value', () => {
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
  assert.equal(crc32(new Uint8Array(0)), 0);
});

test('makeZip writes local headers, central directory and end record', () => {
  const zip = makeZip([{ name: 'a.pdf', bytes: new Uint8Array([1, 2, 3]) }], new Date(2026, 11, 2, 10, 30, 0));
  const dv = new DataView(zip.buffer);
  assert.equal(dv.getUint32(0, true), 0x04034b50);
  const eocd = zip.length - 22;
  assert.equal(dv.getUint32(eocd, true), 0x06054b50);
  assert.equal(dv.getUint16(eocd + 10, true), 1);
  const cdOffset = dv.getUint32(eocd + 16, true);
  assert.equal(dv.getUint32(cdOffset, true), 0x02014b50);
  assert.equal(zip.length, 30 + 5 + 3 + 46 + 5 + 22);
});

test('makeZip rejects duplicate names', () => {
  assert.throws(() => makeZip([{ name: 'x', bytes: new Uint8Array(1) }, { name: 'x', bytes: new Uint8Array(1) }]), /duplicate/);
});
