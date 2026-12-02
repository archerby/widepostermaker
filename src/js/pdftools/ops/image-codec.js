/**
 * JPEG re-encoder for recompressImages, built on createImageBitmap + canvas. Browser only: runs in the
 * compress worker (OffscreenCanvas) or on the page (OffscreenCanvas if present, else a <canvas>).
 * EXIF orientation inside a JPEG stream is ignored, as PDF viewers ignore it: the tag is reset to 1
 * before decoding, because Chrome applies it even with imageOrientation 'none' (kept for old browsers).
 */
import { withoutExifOrientation } from '../../exif.js';

function toImageData(pixels, comps, width, height) {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let i = 0, j = 0, o = 0; i < width * height; i += 1, j += comps, o += 4) {
    if (comps === 3) {
      rgba[o] = pixels[j];
      rgba[o + 1] = pixels[j + 1];
      rgba[o + 2] = pixels[j + 2];
    } else {
      rgba[o] = pixels[j];
      rgba[o + 1] = pixels[j];
      rgba[o + 2] = pixels[j];
    }
    rgba[o + 3] = 255;
  }
  return new ImageData(rgba, width, height);
}

function makeCanvas(width, height, offscreen) {
  if (offscreen && typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(width, height);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

async function encodeJpeg(canvas, quality) {
  const blob = canvas.convertToBlob
    ? await canvas.convertToBlob({ type: 'image/jpeg', quality })
    : await new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('JPEG encoding failed'))), 'image/jpeg', quality));
  return new Uint8Array(await blob.arrayBuffer());
}

export function canvasCodec({ offscreen = true } = {}) {
  return {
    async encode({ kind, bytes, pixels, comps, width, height, targetWidth, targetHeight, quality }) {
      const source = kind === 'jpeg' ? new Blob([withoutExifOrientation(bytes)], { type: 'image/jpeg' }) : toImageData(pixels, comps, width, height);
      const bitmap = await createImageBitmap(source, {
        imageOrientation: 'none',
        premultiplyAlpha: 'none',
        resizeWidth: targetWidth,
        resizeHeight: targetHeight,
        resizeQuality: 'high',
      });
      try {
        const canvas = makeCanvas(targetWidth, targetHeight, offscreen);
        const ctx = canvas.getContext('2d', { alpha: false });
        ctx.drawImage(bitmap, 0, 0);
        const jpeg = await encodeJpeg(canvas, quality);
        if (!offscreen || typeof OffscreenCanvas === 'undefined') {
          canvas.width = 0;
          canvas.height = 0;
        }
        return jpeg;
      } finally {
        bitmap.close();
      }
    },
  };
}
