/**
 * Level 4 "Maximum" (spec §3.7): render every page with pdf.js at 100 dpi (longest side ≤ 4096 px),
 * encode JPEG 0.6 and build a new PDF with one full-page image per page at the original page size
 * (rotation applied). Text becomes an image. Browser main thread only (pdf.js renders into a document
 * canvas; it parses in its own worker).
 */
import { getPdfJs, getPdfWorker } from '../../vendor-loaders.js';
import { newPdf, savePdf, checkAbort, yieldToUi } from '../core/pdf-io.js';

export const RASTER = { dpi: 100, quality: 0.6, maxSide: 4096 };

/** pdf.js viewport scale for a page of wPt × hPt points (already rotated). */
export function rasterScale(wPt, hPt) {
  return Math.min(RASTER.dpi / 72, RASTER.maxSide / Math.max(wPt, hPt));
}

function canvasToJpeg(canvas, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? blob.arrayBuffer().then((b) => resolve(new Uint8Array(b)), reject) : reject(new Error('JPEG encoding failed'))), 'image/jpeg', quality);
  });
}

export async function rasterizePdf(bytes, { signal, onProgress } = {}) {
  const pdfjs = await getPdfJs();
  const worker = await getPdfWorker();
  const task = pdfjs.getDocument({ worker, data: bytes.slice(), isEvalSupported: false, enableXfa: false, useSystemFonts: true });
  const src = await task.promise;
  try {
    const out = await newPdf();
    for (let n = 1; n <= src.numPages; n += 1) {
      checkAbort(signal);
      const page = await src.getPage(n);
      const base = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: rasterScale(base.width, base.height) });
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(viewport.width));
      canvas.height = Math.max(1, Math.round(viewport.height));
      const ctx = canvas.getContext('2d', { alpha: false });
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport }).promise;
      const jpeg = await out.embedJpg(await canvasToJpeg(canvas, RASTER.quality));
      out.addPage([base.width, base.height]).drawImage(jpeg, { x: 0, y: 0, width: base.width, height: base.height });
      page.cleanup();
      canvas.width = 0;
      canvas.height = 0;
      onProgress?.(n, src.numPages);
      await yieldToUi();
    }
    checkAbort(signal);
    return await savePdf(out);
  } finally {
    await task.destroy(); // pdf.js 6: the document proxy has no destroy(); the loading task owns it
  }
}
