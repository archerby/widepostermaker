/**
 * Lazy loaders for the self-hosted vendor libraries: pdf-lib (MIT) and pdf.js (Apache-2.0).
 * Shared by the poster tiler and the PDF tools so each library is fetched once per page.
 */

let pdfLibPromise = null;
let pdfJsPromise = null;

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
