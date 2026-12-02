/** compress-pdf levels 1–3 as one call: open, recompress images, drop thumbnails and unreachable objects, save. */
import { getPdfLib } from '../../vendor-loaders.js';
import { openPdf, savePdf, checkAbort, PdfToolError } from '../core/pdf-io.js';
import { LEVELS, recompressImages, removeThumbnails, pruneUnreachable } from './compress-images.js';

/**
 * @param {Uint8Array} input
 * @param {{ level: 1|2|3, codec: { encode: Function }, signal?: AbortSignal, onProgress?: (done, total) => void }} opts
 * @returns {Promise<{ bytes: Uint8Array, images: number, replaced: number }>}
 */
export async function compressPdf(input, { level, codec, signal, onProgress } = {}) {
  const settings = LEVELS[level];
  if (!settings) throw new PdfToolError('unsupported', `compression level ${level}`);
  const lib = await getPdfLib();
  const doc = await openPdf(input);
  const stats = await recompressImages(lib, doc, { ...settings, codec, signal, onProgress });
  removeThumbnails(lib, doc);
  pruneUnreachable(lib, doc);
  checkAbort(signal);
  return { bytes: await savePdf(doc), ...stats };
}

/** Offer a result only if it is at least 1 % smaller than the input (plan deviation 4). */
export function worthKeeping(before, after) {
  return after < before * 0.99;
}
