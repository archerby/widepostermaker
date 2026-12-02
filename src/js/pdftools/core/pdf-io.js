/** pdf-lib wrappers shared by the PDF tools. DOM-free: runs in the page, a worker or Node. */
import { getPdfLib } from '../../vendor-loaders.js';

export class PdfToolError extends Error {
  constructor(code, detail = '') {
    super(detail ? `${code}: ${detail}` : code);
    this.name = 'PdfToolError';
    this.code = code; // 'encrypted' | 'corrupt' | 'unsupported' | 'badImage' | 'aborted' | 'noPages'
    this.fileName = '';
  }
}

export async function openPdf(bytes) {
  const { PDFDocument } = await getPdfLib();
  let doc;
  try {
    doc = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
  } catch (err) {
    throw new PdfToolError('corrupt', err?.message || String(err));
  }
  if (doc.isEncrypted) throw new PdfToolError('encrypted');
  let count = 0;
  try {
    count = doc.getPageCount(); // pdf-lib parses leniently; a missing catalog throws here
  } catch (err) {
    throw new PdfToolError('corrupt', err?.message || String(err));
  }
  if (count === 0) throw new PdfToolError('corrupt', 'no pages');
  return doc;
}

export async function newPdf() {
  const { PDFDocument } = await getPdfLib();
  const doc = await PDFDocument.create();
  doc.setProducer('WidePosterMaker (widepostermaker.com)');
  doc.setCreator('WidePosterMaker');
  return doc;
}

export function savePdf(doc) {
  return doc.save({ useObjectStreams: true });
}

export async function copyIntoNew(src, indices) {
  const out = await newPdf();
  const pages = await out.copyPages(src, indices);
  for (const page of pages) out.addPage(page);
  return out;
}

export function yieldToUi() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

export function checkAbort(signal) {
  if (signal?.aborted) throw new PdfToolError('aborted');
}
