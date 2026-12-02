/**
 * Lazy loaders for the self-hosted vendor libraries: pdf-lib (MIT) and pdf.js (Apache-2.0).
 * Shared by the poster tiler and the PDF tools so each library is fetched once per page.
 */

let pdfLibPromise = null;
let pdfJsPromise = null;
let sharedWorker = null;

export function getPdfLib() {
  if (!pdfLibPromise) {
    pdfLibPromise = import('../vendor/pdf-lib/pdf-lib.esm.min.js');
  }
  return pdfLibPromise;
}

export function getPdfJs() {
  if (!pdfJsPromise) {
    pdfJsPromise = import('../vendor/pdfjs/pdf.min.mjs').then((mod) => {
      mod.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdfjs/pdf.worker.min.mjs', import.meta.url).href;
      return mod;
    });
  }
  return pdfJsPromise;
}

/**
 * pdf.js decodes JBIG2 / CCITT fax images (jbig2) and JPEG 2000 images (openjpeg) with wasm modules
 * it loads from the `wasmUrl` directory (falling back to the plain-JS `*_nowasm_fallback.js` modules
 * there when wasm cannot run). Without `wasmUrl` such images are silently left out of the render.
 */
export const PDFJS_WASM_URL = new URL('../vendor/pdfjs/wasm/', import.meta.url).href;
const DECODERS = ['jbig2.wasm', 'openjpeg.wasm'];
const decoderBytes = new Map(); // file name → Promise<Uint8Array>, kept for the life of the page

function fetchDecoder(filename) {
  if (!decoderBytes.has(filename)) {
    const bytes = fetch(PDFJS_WASM_URL + filename).then((res) => {
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${filename}`);
      return res.arrayBuffer().then((buf) => new Uint8Array(buf));
    });
    decoderBytes.set(filename, bytes);
    bytes.catch(() => decoderBytes.delete(filename)); // a failed fetch is retried next time
  }
  return decoderBytes.get(filename);
}

/**
 * pdf.js asks the page (not its worker) for the decoder wasm when `useWorkerFetch` is false; this
 * factory answers from the in-memory copies, so decoders fetched while online keep working offline.
 */
class DecoderDataFactory {
  async fetch({ kind, filename }) {
    if (kind !== 'wasmUrl' || !DECODERS.includes(filename)) throw new Error(`No pdf.js ${kind} data for ${filename}`);
    return (await fetchDecoder(filename)).slice();
  }
}

/** Fetch the decoder wasm now (≈ 325 KB, ≈ 110 KB gzipped), e.g. on pages that may later run offline. */
export function warmPdfJsDecoders() {
  return Promise.all(DECODERS.map(fetchDecoder));
}

/** getDocument() options every caller shares: image decoders, no eval, no XFA, system fonts. */
export function pdfJsDocumentOptions() {
  return {
    wasmUrl: PDFJS_WASM_URL,
    useWorkerFetch: false,
    BinaryDataFactory: DecoderDataFactory,
    isEvalSupported: false,
    enableXfa: false,
    useSystemFonts: true,
  };
}

/**
 * One long-lived pdf.js worker for documents opened with `loadPdfDocument(bytes, { worker })`.
 * Creating it starts the worker script download, so calling this early keeps pdf.js usable offline
 * after the page has loaded; destroying a document opened with it leaves the worker running.
 */
export async function getPdfWorker() {
  const pdfjs = await getPdfJs();
  if (!sharedWorker || sharedWorker.destroyed) sharedWorker = new pdfjs.PDFWorker();
  return sharedWorker;
}
