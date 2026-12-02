/** Delete / reorder / rotate pages of a loaded PDF. */
import { getPdfLib } from '../../vendor-loaders.js';
import { PdfToolError, copyIntoNew, savePdf } from '../core/pdf-io.js';

/** Nearest quarter turn in [0, 360): -90 → 270, 450 → 90, 44 → 0, 46 → 90; anything non-numeric → 0. */
export function quarterTurns(deg) {
  const x = Number(deg);
  if (deg === null || deg === undefined || !Number.isFinite(x)) return 0;
  return (((Math.round(x / 90) * 90) % 360) + 360) % 360;
}

/**
 * @param src   pdf-lib PDFDocument
 * @param pages [{ index: 0-based source page, rotate: extra degrees (rounded to a quarter turn) }] in output order
 * @returns {Promise<Uint8Array>}
 * Throws PdfToolError('noPages') for an empty list or an index that is not a page of `src`.
 */
export async function organizePages(src, pages) {
  if (!pages.length) throw new PdfToolError('noPages');
  const count = src.getPageCount();
  for (const { index } of pages) {
    if (!Number.isInteger(index) || index < 0 || index >= count) {
      throw new PdfToolError('noPages', `page index ${index} is not in 0..${count - 1}`);
    }
  }
  const { degrees } = await getPdfLib();
  const out = await copyIntoNew(src, pages.map((p) => p.index));
  out.getPages().forEach((page, i) => {
    const current = page.getRotation().angle;
    const total = quarterTurns(quarterTurns(current) + quarterTurns(pages[i].rotate));
    if (total !== current) page.setRotation(degrees(total));
  });
  return savePdf(out);
}
