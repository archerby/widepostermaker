/** Delete / reorder / rotate pages of a loaded PDF. */
import { getPdfLib } from '../../vendor-loaders.js';
import { PdfToolError, copyIntoNew, savePdf } from '../core/pdf-io.js';

/**
 * @param src   pdf-lib PDFDocument
 * @param pages [{ index: 0-based source page, rotate: extra degrees, multiple of 90 }] in output order
 * @returns {Promise<Uint8Array>}
 */
export async function organizePages(src, pages) {
  if (!pages.length) throw new PdfToolError('noPages');
  const { degrees } = await getPdfLib();
  const out = await copyIntoNew(src, pages.map((p) => p.index));
  out.getPages().forEach((page, i) => {
    const extra = (((pages[i].rotate || 0) % 360) + 360) % 360;
    if (extra) page.setRotation(degrees((page.getRotation().angle + extra) % 360));
  });
  return savePdf(out);
}
