/** Merge PDFs and images (JPEG/PNG bytes) into one PDF, in list order. */
import { PdfToolError, openPdf, newPdf, savePdf, yieldToUi, checkAbort, copyPagesWithoutInternalLinks } from '../core/pdf-io.js';

const PT_PER_MM = 72 / 25.4;
const PAGE_SIZES = { a4: [595.28, 841.89], letter: [612, 792] };
export const PX_TO_PT = 0.75; // 96 dpi

/** Page box and image rectangle (PDF points) for one image of imgW×imgH pixels. */
export function imagePlacement(imgW, imgH, { pageSize = 'fit', orientation = 'auto', marginMm = 0 } = {}) {
  const m = marginMm * PT_PER_MM;
  if (pageSize === 'fit') {
    const w = imgW * PX_TO_PT;
    const h = imgH * PX_TO_PT;
    return { pageW: w + 2 * m, pageH: h + 2 * m, x: m, y: m, w, h };
  }
  let [pw, ph] = PAGE_SIZES[pageSize] || PAGE_SIZES.a4;
  const landscape = orientation === 'landscape' || (orientation === 'auto' && imgW > imgH);
  if (landscape) [pw, ph] = [ph, pw];
  const scale = Math.min((pw - 2 * m) / imgW, (ph - 2 * m) / imgH);
  const w = imgW * scale;
  const h = imgH * scale;
  return { pageW: pw, pageH: ph, x: (pw - w) / 2, y: (ph - h) / 2, w, h };
}

/**
 * @param {{ kind: 'pdf'|'jpg'|'png', bytes: Uint8Array, name?: string }[]} items
 * @param {{ pageSize?: string, orientation?: string, marginMm?: number, title?: string,
 *           onProgress?: (done: number, total: number) => void, signal?: AbortSignal }} opts
 * @returns {Promise<Uint8Array>}
 */
export async function mergeItems(items, opts = {}) {
  if (!items?.length) throw new PdfToolError('noPages');
  const out = await newPdf();
  if (opts.title) out.setTitle(opts.title);
  for (let i = 0; i < items.length; i += 1) {
    checkAbort(opts.signal);
    const item = items[i];
    try {
      if (item.kind === 'pdf') {
        const src = await openPdf(item.bytes);
        const pages = await copyPagesWithoutInternalLinks(out, src, src.getPageIndices());
        for (const page of pages) out.addPage(page);
      } else {
        let img;
        try {
          img = item.kind === 'png' ? await out.embedPng(item.bytes) : await out.embedJpg(item.bytes);
        } catch (err) {
          throw new PdfToolError('badImage', err?.message || String(err));
        }
        const pl = imagePlacement(img.width, img.height, opts);
        const page = out.addPage([pl.pageW, pl.pageH]);
        page.drawImage(img, { x: pl.x, y: pl.y, width: pl.w, height: pl.h });
      }
    } catch (err) {
      if (err instanceof PdfToolError) err.fileName = item.name || '';
      throw err;
    }
    opts.onProgress?.(i + 1, items.length);
    await yieldToUi();
  }
  return savePdf(out);
}
