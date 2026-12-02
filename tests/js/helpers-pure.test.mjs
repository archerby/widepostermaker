import test from 'node:test';
import assert from 'node:assert/strict';
import { sniffKind } from '../../src/js/pdftools/core/sniff.js';
import { baseName, outName, uniqueNames } from '../../src/js/pdftools/core/names.js';
import { formatBytes, fill } from '../../src/js/pdftools/core/format.js';

const u8 = (...xs) => new Uint8Array(xs);
const ascii = (s) => new TextEncoder().encode(s);

test('sniffKind by magic bytes, falling back to image MIME', () => {
  assert.equal(sniffKind(ascii('%PDF-1.7\n...'), ''), 'pdf');
  assert.equal(sniffKind(new Uint8Array([...ascii('\n\n junk '), ...ascii('%PDF-1.4')]), ''), 'pdf');
  assert.equal(sniffKind(u8(0xff, 0xd8, 0xff, 0xe0), ''), 'jpg');
  assert.equal(sniffKind(u8(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a), ''), 'png');
  assert.equal(sniffKind(ascii('RIFF0000WEBPVP8 '), ''), 'image');
  assert.equal(sniffKind(ascii('GIF89a'), 'image/gif'), 'image');
  assert.equal(sniffKind(ascii('hello'), 'text/plain'), null);
  assert.equal(sniffKind(ascii('hello'), ''), null);
});

test('file names', () => {
  assert.equal(baseName('Report 2026.PDF'), 'Report 2026');
  assert.equal(baseName('a/b:c*?.pdf'), 'a_b_c__');
  assert.equal(baseName(''), 'document');
  assert.equal(baseName('план.pdf'), 'план');
  assert.equal(outName('doc', 'p1-3'), 'doc_p1-3.pdf');
  assert.deepEqual(uniqueNames(['a.pdf', 'b.pdf', 'a.pdf', 'a.pdf']), ['a.pdf', 'b.pdf', 'a(2).pdf', 'a(3).pdf']);
});

test('formatBytes and fill', () => {
  assert.equal(formatBytes(512, 'en'), '512 B');
  assert.equal(formatBytes(1536, 'en'), '1.5 KB');
  assert.equal(formatBytes(5 * 1024 * 1024, 'en'), '5 MB');
  assert.equal(formatBytes(1536, 'de'), '1,5 KB');
  assert.equal(fill('Pages {start}–{end}', { start: 1, end: 3 }), 'Pages 1–3');
  assert.equal(fill('{missing} stays', {}), '{missing} stays');
});

test('uniqueNames never emits a name twice, even against names already in the list', () => {
  assert.deepEqual(uniqueNames(['x.pdf', 'x(2).pdf', 'x.pdf']), ['x.pdf', 'x(2).pdf', 'x(3).pdf']);
  assert.deepEqual(uniqueNames(['a.pdf', 'a.pdf', 'a(2).pdf']), ['a.pdf', 'a(3).pdf', 'a(2).pdf']);
  assert.deepEqual(uniqueNames(['doc', 'doc', 'doc(2)']), ['doc', 'doc(3)', 'doc(2)']);
  const many = uniqueNames(['p.pdf', 'p(2).pdf', 'p(3).pdf', 'p.pdf', 'p.pdf', 'p(2).pdf']);
  assert.equal(new Set(many).size, many.length, many.join(' '));
});

test('baseName strips only file-type extensions and caps the length', () => {
  assert.equal(baseName('Report v1.2'), 'Report v1.2');
  assert.equal(baseName('Report v1.2.pdf'), 'Report v1.2');
  assert.equal(baseName('scan.JPEG'), 'scan');
  assert.equal(baseName('photo.heic'), 'photo');
  assert.equal(baseName('map.tif'), 'map');
  assert.equal(baseName('notes.final'), 'notes.final');
  assert.equal(baseName('x'.repeat(300) + '.pdf'), 'x'.repeat(120));
  assert.equal(baseName('😀'.repeat(130) + '.pdf'), '😀'.repeat(120));
});

test('formatBytes picks the unit after rounding and survives bad input', () => {
  assert.equal(formatBytes(1048575, 'en'), '1 MB');
  assert.equal(formatBytes(1023, 'en'), '1,023 B');
  assert.equal(formatBytes(1024 * 1024 - 52, 'en'), '1,023.9 KB');
  assert.equal(formatBytes(2048, ''), '2 KB');
  assert.equal(formatBytes(2048, undefined), '2 KB');
  assert.equal(formatBytes(NaN, 'en'), '—');
  assert.equal(formatBytes(Infinity, 'en'), '—');
  assert.equal(formatBytes(undefined, 'en'), '—');
});

test('fill only uses own properties', () => {
  assert.equal(fill('{constructor} {toString} {n}', { n: 1 }), '{constructor} {toString} 1');
  assert.equal(fill('{n}', null), '{n}');
  assert.equal(fill('{n}', { n: 0 }), '0');
});

test('fill works without Object.hasOwn (Safari before 15.4)', () => {
  const saved = Object.hasOwn;
  delete Object.hasOwn;
  try {
    assert.equal(fill('{a} {constructor}', { a: 1 }), '1 {constructor}');
  } finally {
    Object.hasOwn = saved;
  }
});
