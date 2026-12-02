/**
 * Module worker for compress-pdf levels 1–3. Posts { type: 'ready', supported } once its imports have
 * loaded; then answers { id, bytes, level } with progress, done or error messages.
 */
import { getPdfLib } from '../vendor-loaders.js';
import { compressPdf } from './ops/compress.js';
import { canvasCodec } from './ops/image-codec.js';

const canEncode =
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

/**
 * pdf-lib is loaded before 'ready', not on the first job: a worker started after a cancel may be
 * offline by then, with pdf-lib not in the HTTP cache. It then reports itself unsupported and the
 * runner uses the main thread, which already has pdf-lib, instead of failing the job.
 */
async function loadsPdfLib() {
  try {
    await getPdfLib();
    return true;
  } catch {
    return false;
  }
}

(canEncode ? loadsPdfLib() : Promise.resolve(false)).then((supported) => self.postMessage({ type: 'ready', supported }));
