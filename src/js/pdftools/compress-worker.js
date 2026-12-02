/**
 * Module worker for compress-pdf levels 1–3. Posts { type: 'ready', supported } once its imports have
 * loaded; then answers { id, bytes, level } with progress, done or error messages.
 */
import { compressPdf } from './ops/compress.js';
import { canvasCodec } from './ops/image-codec.js';

const supported =
  typeof OffscreenCanvas !== 'undefined' &&
  typeof OffscreenCanvas.prototype.convertToBlob === 'function' &&
  typeof createImageBitmap === 'function' &&
  typeof DecompressionStream === 'function';

self.addEventListener('message', async (event) => {
  const { id, bytes, level } = event.data || {};
  try {
    const result = await compressPdf(bytes, {
      level,
      codec: canvasCodec(),
      onProgress: (done, total) => self.postMessage({ type: 'progress', id, done, total }),
    });
    self.postMessage({ type: 'done', id, ...result }, [result.bytes.buffer]);
  } catch (err) {
    self.postMessage({ type: 'error', id, code: err?.code || '', message: err?.message || String(err) });
  }
});

self.postMessage({ type: 'ready', supported });
