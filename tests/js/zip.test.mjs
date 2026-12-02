import test from 'node:test';
import assert from 'node:assert/strict';
import { crc32, makeZip, makeZipParts } from '../../src/js/pdftools/core/zip.js';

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

test('makeZipParts are the chunks makeZip concatenates', () => {
  const entries = [
    { name: 'a.pdf', bytes: new Uint8Array([1, 2, 3]) },
    { name: 'пример.pdf', bytes: new Uint8Array(1000).map((_, i) => i % 251) },
    { name: 'empty', bytes: new Uint8Array(0) },
  ];
  const date = new Date(2026, 11, 2, 10, 30, 0);
  const parts = makeZipParts(entries, date);
  assert.ok(Array.isArray(parts) && parts.every((p) => p instanceof Uint8Array));
  assert.equal(parts[1], entries[0].bytes, 'file data is passed through, not copied');
  const joined = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let pos = 0;
  for (const p of parts) {
    joined.set(p, pos);
    pos += p.length;
  }
  assert.deepEqual(joined, makeZip(entries, date));
});
