/**
 * Runs compressPdf (levels 1–3) in a module worker when the browser has one with OffscreenCanvas;
 * otherwise on this thread. The worker is started at once, so its scripts are fetched while the page
 * is online. Cancel terminates the worker and starts a fresh one (offline that one fails → main thread).
 */
import { PdfToolError } from '../core/pdf-io.js';
import { compressPdf } from '../ops/compress.js';
import { canvasCodec } from '../ops/image-codec.js';

export function createCompressRunner({ useWorker = true } = {}) {
  let ready = null;
  let seq = 0;

  function start() {
    ready = new Promise((resolve) => {
      if (!useWorker || typeof Worker === 'undefined') {
        resolve(null);
        return;
      }
      let worker;
      try {
        worker = new Worker(new URL('../compress-worker.js', import.meta.url), { type: 'module' });
      } catch {
        resolve(null);
        return;
      }
      const finish = (value) => {
        worker.removeEventListener('message', onMessage);
        worker.removeEventListener('error', onError);
        resolve(value);
      };
      const onMessage = (e) => {
        if (e.data?.type !== 'ready') return;
        if (e.data.supported) finish(worker);
        else {
          worker.terminate();
          finish(null);
        }
      };
      const onError = (e) => {
        e.preventDefault();
        worker.terminate();
        finish(null);
      };
      worker.addEventListener('message', onMessage);
      worker.addEventListener('error', onError);
    });
  }

  function inWorker(worker, bytes, level, { signal, onProgress }) {
    const id = ++seq;
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        worker.removeEventListener('message', onMessage);
        worker.removeEventListener('error', onError);
        signal?.removeEventListener('abort', onAbort);
      };
      const restart = () => {
        worker.terminate();
        start();
      };
      const onAbort = () => {
        cleanup();
        restart();
        reject(new PdfToolError('aborted'));
      };
      const onError = (e) => {
        e.preventDefault();
        cleanup();
        restart(); // e.g. out of memory: the next run gets a fresh worker
        reject(new Error(e.message || 'the compression worker stopped'));
      };
      const onMessage = (e) => {
        const m = e.data;
        if (!m || m.id !== id) return;
        if (m.type === 'progress') onProgress?.(m.done, m.total);
        else if (m.type === 'done') {
          cleanup();
          resolve({ bytes: m.bytes, images: m.images, replaced: m.replaced });
        } else if (m.type === 'error') {
          cleanup();
          reject(m.code ? new PdfToolError(m.code) : new Error(m.message));
        }
      };
      if (signal?.aborted) {
        reject(new PdfToolError('aborted'));
        return;
      }
      worker.addEventListener('message', onMessage);
      worker.addEventListener('error', onError);
      signal?.addEventListener('abort', onAbort, { once: true });
      try {
        worker.postMessage({ id, bytes, level }); // copied: the input stays usable for another level
      } catch (err) {
        cleanup(); // e.g. DataCloneError or out of memory while copying: nothing was sent
        reject(err);
      }
    });
  }

  /** The started worker (or null), but a Cancel meanwhile rejects at once; the worker keeps starting. */
  function workerUnlessAborted(signal) {
    const starting = ready;
    if (!signal) return starting;
    if (signal.aborted) return Promise.reject(new PdfToolError('aborted'));
    return new Promise((resolve, reject) => {
      const onAbort = () => reject(new PdfToolError('aborted'));
      signal.addEventListener('abort', onAbort, { once: true });
      starting.then((worker) => {
        signal.removeEventListener('abort', onAbort);
        resolve(worker);
      });
    });
  }

  start();
  return {
    /** 'worker' or 'main', once the worker has started or failed to. */
    async engine() {
      return (await ready) ? 'worker' : 'main';
    },
    async compress(bytes, level, opts = {}) {
      const worker = await workerUnlessAborted(opts.signal);
      if (worker) return inWorker(worker, bytes, level, opts);
      return compressPdf(bytes, { level, codec: canvasCodec(), signal: opts.signal, onProgress: opts.onProgress });
    },
  };
}
