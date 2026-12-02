import test from 'node:test';
import assert from 'node:assert/strict';
import { getPdfLib } from '../../src/js/vendor-loaders.js';
import { openPdf, savePdf, PdfToolError } from '../../src/js/pdftools/core/pdf-io.js';
import { makePdf, makeLinkedDeck } from './helpers.mjs';

const ascii = (s) => new TextEncoder().encode(s);
const ID = '000102030405060708090A0B0C0D0E0F';

/**
 * A linearized-style file with two cross-reference streams: the first-page one at the start carries
 * /Root /Info /ID (and /Encrypt), the main one at the end only /Size, like Acrobat writes them.
 * With `encrypt` the file has an /Encrypt dictionary (the content is not really encrypted: openPdf
 * must refuse it before looking at the content). `contentText` is the page's content stream.
 */
function linearizedXrefStreams({ encrypt = false, contentText = 'BT /F1 14 Tf 50 700 Td (Lin text) Tj ET' } = {}) {
  const objs = {
    1: '<< /Type /Catalog /Pages 2 0 R >>',
    2: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    3: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 6 0 R >> >> >>',
    4: `<< /Length ${contentText.length} >>\nstream\n${contentText}\nendstream`,
    5: '<< /Title (Lin title) /Author (Lin author) >>',
    6: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  };
  if (encrypt) objs[7] = `<< /Filter /Standard /V 1 /R 2 /O <${'11'.repeat(32)}> /U <${'22'.repeat(32)}> /P -44 >>`;
  const firstTrailer = `/Root 1 0 R /Info 5 0 R /ID [<${ID}> <${ID}>]${encrypt ? ' /Encrypt 7 0 R' : ''}`;
  // W [1 4 2]: type, offset, generation; written uncompressed so the offsets can be filled in directly.
  const xrefData = (offs) => {
    const out = new Uint8Array(12 * 7);
    for (let n = 0; n < 12; n += 1) {
      const row = new DataView(out.buffer, n * 7, 7);
      if (offs[n] !== undefined) {
        row.setUint8(0, 1);
        row.setUint32(1, offs[n]);
      } else {
        row.setUint16(5, 65535);
      }
    }
    return out;
  };
  let prev = 0;
  let offs = {};
  let parts = [];
  for (let pass = 0; pass < 2; pass += 1) {
    const prevOffs = offs;
    offs = {};
    parts = [];
    let pos = 0;
    const add = (chunk) => {
      const bytes = typeof chunk === 'string' ? ascii(chunk) : chunk;
      parts.push(bytes);
      pos += bytes.length;
    };
    add('%PDF-1.7\n%\xe2\xe3\xcf\xd3\n');
    offs[10] = pos;
    add(`10 0 obj\n<< /Type /XRef /Size 12 /W [1 4 2] /Index [0 12] ${firstTrailer} /Prev ${String(prev).padStart(10, '0')} /Length 84 >>\nstream\n`);
    add(xrefData(prevOffs));
    add('\nendstream\nendobj\n');
    for (const n of Object.keys(objs).map(Number)) {
      offs[n] = pos;
      add(`${n} 0 obj\n${objs[n]}\nendobj\n`);
    }
    prev = pos;
    offs[11] = pos;
    add('11 0 obj\n<< /Type /XRef /Size 12 /W [1 4 2] /Index [0 12] /Length 84 >>\nstream\n');
    add(xrefData(offs));
    add(`\nendstream\nendobj\nstartxref\n${offs[10]}\n%%EOF\n`);
  }
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

test('an /Encrypt only in the first-page cross-reference stream of a linearized file is still refused', async () => {
  await assert.rejects(openPdf(linearizedXrefStreams({ encrypt: true })), (err) => err instanceof PdfToolError && err.code === 'encrypted');
});

test('/Info and /ID only in the first-page cross-reference stream survive open and save', async () => {
  const doc = await openPdf(linearizedXrefStreams());
  assert.equal(doc.getTitle(), 'Lin title');
  assert.equal(doc.getAuthor(), 'Lin author');
  const { PDFDocument, PDFArray } = await getPdfLib();
  assert.ok(doc.context.trailerInfo.ID instanceof PDFArray);
  const saved = await PDFDocument.load(await savePdf(doc), { updateMetadata: false });
  assert.equal(saved.getTitle(), 'Lin title');
  assert.equal(saved.getAuthor(), 'Lin author');
});

test('trailer-like text in a content stream is not taken for a trailer', async () => {
  const fake = 'BT (trailer << /Encrypt 7 0 R /Info 3 0 R >>) Tj ET 9 0 obj << /Type /XRef /Encrypt 7 0 R >> stream';
  const doc = await openPdf(linearizedXrefStreams({ contentText: fake }));
  assert.equal(doc.getTitle(), 'Lin title');
});

test('ordinary files open with the trailer pdf-lib read: no /Info appears, none is lost', async () => {
  const { PDFDocument } = await getPdfLib();
  for (const useObjectStreams of [false, true]) {
    const plain = await PDFDocument.create({ updateMetadata: false });
    plain.addPage([100, 100]);
    const bytes = await plain.save({ useObjectStreams });
    const doc = await openPdf(bytes);
    assert.equal(doc.context.trailerInfo.Info, undefined, `object streams: ${useObjectStreams}`);
    assert.equal(doc.context.trailerInfo.Encrypt, undefined);
    const titled = await PDFDocument.load(await makePdf([200, 300]));
    titled.setTitle('Plain title');
    const reopened = await openPdf(await titled.save({ useObjectStreams }));
    assert.equal(reopened.getTitle(), 'Plain title');
    assert.equal(reopened.context.trailerInfo.Info, titled.context.trailerInfo.Info);
  }
});

test('openPdf reads the same trailer as pdf-lib for files pdf-lib reads right', async () => {
  const { PDFDocument } = await getPdfLib();
  const deck = await PDFDocument.load(await makeLinkedDeck(3));
  deck.setTitle('Deck');
  const files = {
    'plain': await makePdf([200, 300, 400]),
    'deck, object streams': await deck.save({ useObjectStreams: true }),
    'deck, classic': await deck.save({ useObjectStreams: false }),
  };
  for (const [name, bytes] of Object.entries(files)) {
    const expected = (await PDFDocument.load(bytes, { updateMetadata: false })).context.trailerInfo;
    const actual = (await openPdf(bytes)).context.trailerInfo;
    for (const key of ['Root', 'Info', 'ID', 'Encrypt']) assert.equal(String(actual[key]), String(expected[key]), `${name}: ${key}`);
  }
});

/** `bytes` plus an incremental update whose cross-reference stream has /Root (and /ID) but no /Info. */
async function appendUpdateWithoutInfo(bytes) {
  const { PDFDocument } = await getPdfLib();
  const doc = await PDFDocument.load(bytes, { updateMetadata: false, ignoreEncryption: true });
  const { Root, ID } = doc.context.trailerInfo;
  const tail = new TextDecoder('latin1').decode(bytes.subarray(bytes.length - 64));
  const prev = Number(/startxref\s+(\d+)/.exec(tail)[1]);
  const n = doc.context.largestObjectNumber + 1;
  const at = bytes.length + 1;
  const row = new Uint8Array(7);
  new DataView(row.buffer).setUint8(0, 1);
  new DataView(row.buffer).setUint32(1, at);
  const head = ascii(`\n${n} 0 obj\n<< /Type /XRef /Size ${n + 1} /W [1 4 2] /Index [${n} 1] /Root ${Root}${ID ? ` /ID ${ID}` : ''} /Prev ${prev} /Length 7 >>\nstream\n`);
  const foot = ascii(`\nendstream\nendobj\nstartxref\n${at}\n%%EOF\n`);
  const out = new Uint8Array(bytes.length + head.length + row.length + foot.length);
  out.set(bytes, 0);
  out.set(head, bytes.length);
  out.set(row, bytes.length + head.length);
  out.set(foot, bytes.length + head.length + row.length);
  return out;
}

test('an /Info the newest update dropped stays dropped (readers use only the newest trailer)', async () => {
  const { PDFDocument } = await getPdfLib();
  const titled = await PDFDocument.load(await makePdf([200, 300]));
  titled.setTitle('Old title');
  const base = await titled.save({ useObjectStreams: true }); // the trailer is a cross-reference stream
  assert.equal((await openPdf(base)).getTitle(), 'Old title');
  const updated = await appendUpdateWithoutInfo(base);
  const doc = await openPdf(updated);
  assert.equal(doc.context.trailerInfo.Info, undefined);
  assert.equal(doc.getTitle(), undefined);
  // ...while an /Encrypt in an older section is still found (refusing is the safe direction)
  const encrypted = await appendUpdateWithoutInfo(linearizedXrefStreams({ encrypt: true }));
  await assert.rejects(openPdf(encrypted), (err) => err instanceof PdfToolError && err.code === 'encrypted');
});
