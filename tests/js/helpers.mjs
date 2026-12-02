/** Fixtures built in Node: PDFs with distinct page widths (page order marker) and tiny PNGs. */
import { deflateSync } from 'node:zlib';
import { getPdfLib } from '../../src/js/vendor-loaders.js';
import { crc32 } from '../../src/js/pdftools/core/zip.js';

export async function makePdf(widths, { height = 400, content = false } = {}) {
  const { PDFDocument, rgb } = await getPdfLib();
  const doc = await PDFDocument.create();
  widths.forEach((w, i) => {
    const page = doc.addPage([w, height]);
    if (content) {
      for (let k = 0; k < 40; k += 1) {
        page.drawRectangle({ x: (k * 7 + i) % w, y: (k * 11) % height, width: 5, height: 5, color: rgb((k % 10) / 10, (i % 10) / 10, 0.5) });
      }
    }
  });
  return doc.save();
}

export async function pageWidths(bytes) {
  const { PDFDocument } = await getPdfLib();
  const doc = await PDFDocument.load(bytes);
  return doc.getPages().map((p) => Math.round(p.getWidth() * 100) / 100);
}

export async function pageRotations(bytes) {
  const { PDFDocument } = await getPdfLib();
  const doc = await PDFDocument.load(bytes);
  return doc.getPages().map((p) => p.getRotation().angle);
}

/** Number of /Type /Page objects in the file, including orphans no page tree points to. */
export async function pageObjectCount(bytes) {
  const { PDFDocument, PDFDict, PDFName } = await getPdfLib();
  const doc = await PDFDocument.load(bytes);
  let n = 0;
  for (const [, obj] of doc.context.enumerateIndirectObjects()) {
    if (obj instanceof PDFDict && obj.get(PDFName.of('Type')) === PDFName.of('Page')) n += 1;
  }
  return n;
}

/**
 * A deck of `n` pages, each with its own incompressible image (~`imgPx`² × 3 bytes) and a
 * "next page" Link (explicit /Dest on even pages, /A /GoTo on odd ones), like slide decks have.
 * Page 1 also carries a URI link and a link to a named destination; its /Annots is an indirect array.
 */
export async function makeLinkedDeck(n, { imgPx = 80 } = {}) {
  const { PDFDocument, PDFString } = await getPdfLib();
  const doc = await PDFDocument.create();
  const pages = [];
  for (let i = 0; i < n; i += 1) {
    const page = doc.addPage([300 + i, 400]);
    const img = await doc.embedPng(makeNoisePng(imgPx, imgPx, i + 1));
    page.drawImage(img, { x: 10, y: 10, width: 200, height: 200 });
    pages.push(page);
  }
  const ctx = doc.context;
  pages.forEach((page, i) => {
    const annots = [];
    if (i + 1 < n) {
      const target = [pages[i + 1].ref, 'Fit'];
      const link = i % 2 === 0
        ? { Type: 'Annot', Subtype: 'Link', Rect: [250, 350, 290, 390], Dest: target }
        : { Type: 'Annot', Subtype: 'Link', Rect: [250, 350, 290, 390], A: { S: 'GoTo', D: target } };
      annots.push(ctx.register(ctx.obj(link)));
    }
    if (i === 0) {
      annots.push(ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Link', Rect: [10, 350, 50, 390], A: { S: 'URI', URI: PDFString.of('https://example.com/') } })));
      annots.push(ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Link', Rect: [60, 350, 90, 390], Dest: PDFString.of('chapter2') })));
      page.node.set(ctx.obj('Annots'), ctx.register(ctx.obj(annots)));
    } else if (annots.length) {
      page.node.set(ctx.obj('Annots'), ctx.obj(annots));
    }
  });
  return doc.save();
}

/**
 * `n` pages with one noise image each. With `form`, an Acrobat-style form spans all pages: one text
 * field with a widget (/P set) on every page, a radio group with one option per page, and on page 1 a
 * push-button widget whose /A jumps to the last page.
 */
export async function makeFormDeck(n, { form = true, imgPx = 80 } = {}) {
  const { PDFDocument, PDFString } = await getPdfLib();
  const doc = await PDFDocument.create();
  const pages = [];
  for (let i = 0; i < n; i += 1) {
    const page = doc.addPage([300 + i, 400]);
    page.drawImage(await doc.embedPng(makeNoisePng(imgPx, imgPx, i + 1)), { x: 10, y: 10, width: 200, height: 200 });
    pages.push(page);
  }
  if (form) {
    const f = doc.getForm();
    const text = f.createTextField('applicant');
    text.setText('Jan');
    const radio = f.createRadioGroup('choice');
    pages.forEach((page, i) => {
      text.addToPage(page, { x: 220, y: 20, width: 70, height: 20 });
      radio.addOptionToPage(`o${i}`, page, { x: 220, y: 60, width: 15, height: 15 });
    });
    const ctx = doc.context;
    const button = ctx.register(ctx.obj({
      Type: 'Annot', Subtype: 'Widget', FT: 'Btn', Ff: 65536, T: PDFString.of('jump'), Rect: [220, 100, 260, 120],
      P: pages[0].ref, A: { S: 'GoTo', D: [pages[n - 1].ref, 'Fit'] },
    }));
    pages[0].node.addAnnot(button);
  }
  return doc.save();
}

/** Every non-stream dictionary of `doc` as "ref dict" text, to check a document was left untouched. */
export async function dictSnapshot(doc) {
  const { PDFDict } = await getPdfLib();
  const out = [];
  for (const [ref, obj] of doc.context.enumerateIndirectObjects()) {
    if (obj instanceof PDFDict) out.push(`${ref} ${obj}`);
  }
  return out.sort().join('\n');
}

/** Annotation summaries of every page: [[{ subtype: '/Link', action: '/URI'|null, dest: 'array'|'string'|'name'|null }...], ...]. */
export async function pageAnnots(bytes) {
  const { PDFDocument, PDFName, PDFArray, PDFDict, PDFString, PDFHexString } = await getPdfLib();
  const doc = await PDFDocument.load(bytes);
  const ctx = doc.context;
  const kind = (o) => {
    if (o === undefined) return null;
    if (o instanceof PDFArray) return 'array';
    if (o instanceof PDFString || o instanceof PDFHexString) return 'string';
    if (o instanceof PDFName) return 'name';
    return 'other';
  };
  return doc.getPages().map((page) => {
    const arr = ctx.lookup(page.node.get(PDFName.of('Annots')));
    if (!(arr instanceof PDFArray)) return [];
    return arr.asArray().map((entry) => {
      const a = ctx.lookup(entry);
      const act = ctx.lookup(a.get(PDFName.of('A')));
      return {
        subtype: String(ctx.lookup(a.get(PDFName.of('Subtype')))),
        action: act instanceof PDFDict ? String(ctx.lookup(act.get(PDFName.of('S')))) : null,
        dest: kind(ctx.lookup(a.get(PDFName.of('Dest')))),
      };
    });
  });
}

/** RGB PNG of pseudo-random noise (does not compress), seeded so fixtures are stable. */
export function makeNoisePng(w, h, seed = 1) {
  let x = seed * 2654435761 >>> 0 || 1;
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const stride = w * 3 + 1;
  const raw = Buffer.alloc(stride * h);
  for (let y = 0; y < h; y += 1) {
    for (let i = 1; i < stride; i += 1) {
      x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0;
      raw[y * stride + i] = x & 0xff;
    }
  }
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return new Uint8Array(Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', deflateSync(raw)), pngChunk('IEND', Buffer.alloc(0))]));
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const typed = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(new Uint8Array(typed)));
  return Buffer.concat([len, typed, crc]);
}

export function makePng(w, h) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const stride = w * 3 + 1;
  const raw = Buffer.alloc(stride * h);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) raw.set([200, 30, 30], y * stride + 1 + x * 3);
  }
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return new Uint8Array(Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', deflateSync(raw)), pngChunk('IEND', Buffer.alloc(0))]));
}
