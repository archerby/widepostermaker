/**
 * Make an image embeddable by pdf-lib: JPEG (EXIF orientation 1) and PNG pass through untouched;
 * rotated JPEGs and other formats (WebP, GIF, AVIF, BMP) are drawn to a canvas and re-encoded as JPEG 0.92.
 */
import { readJpegExifOrientation } from '../../exif.js';
import { PdfToolError } from '../core/pdf-io.js';

async function decode(bytes, type, orientation) {
  try {
    return await createImageBitmap(new Blob([bytes], { type }), { imageOrientation: orientation });
  } catch (err) {
    throw new PdfToolError('badImage', err?.message || String(err));
  }
}

export async function toEmbeddable(bytes, kind, mime = '') {
  const type = kind === 'png' ? 'image/png' : kind === 'jpg' ? 'image/jpeg' : mime || 'application/octet-stream';
  if (kind === 'png' || (kind === 'jpg' && readJpegExifOrientation(bytes) === 1)) {
    const bmp = await decode(bytes, type, 'none');
    const size = { width: bmp.width, height: bmp.height };
    bmp.close();
    return { kind, bytes, ...size };
  }
  const bmp = await decode(bytes, type, 'from-image');
  const canvas = document.createElement('canvas');
  canvas.width = bmp.width;
  canvas.height = bmp.height;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bmp, 0, 0);
  bmp.close();
  const blob = await new Promise((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new PdfToolError('badImage', 'encode failed'))), 'image/jpeg', 0.92);
  });
  return { kind: 'jpg', bytes: new Uint8Array(await blob.arrayBuffer()), width: canvas.width, height: canvas.height };
}
