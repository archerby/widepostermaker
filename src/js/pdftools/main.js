/** PDF tools entry: mounts the controller named by data-tool and preloads the libraries (offline use). */
import { getPdfLib, getPdfWorker, warmPdfJsDecoders } from '../vendor-loaders.js';
import { createShell } from './ui/shell.js';
import { mountMerge } from './ui/merge-ui.js';
import { mountSplit } from './ui/split-ui.js';
import { mountOrganize } from './ui/organize-ui.js';
import { mountCompress } from './ui/compress-ui.js';

const MOUNTS = { merge: mountMerge, split: mountSplit, organize: mountOrganize, compress: mountCompress };

function readStrings() {
  const node = document.getElementById('pdftools-i18n');
  return node ? JSON.parse(node.textContent) : {};
}

const root = document.getElementById('pdftool-app');
const mount = root && MOUNTS[root.dataset.tool];
if (mount) {
  mount(createShell(root, readStrings()), root.dataset.preset || '');
  getPdfLib().catch(() => {});
  // organize renders thumbnails and compress level 4 renders pages with pdf.js: start its worker and
  // fetch its scan / JPEG 2000 image decoders now, so both are at hand if the page later goes offline
  if (root.dataset.tool === 'organize' || root.dataset.tool === 'compress') {
    getPdfWorker().catch(() => {});
    warmPdfJsDecoders().catch(() => {});
  }
}
