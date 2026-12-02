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
