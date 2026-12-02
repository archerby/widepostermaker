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
