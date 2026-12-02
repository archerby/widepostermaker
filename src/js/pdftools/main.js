/** PDF tools entry: mounts the controller named by data-tool and preloads the libraries (offline use). */
import { getPdfLib, getPdfJs } from '../vendor-loaders.js';
import { createShell } from './ui/shell.js';
import { mountMerge } from './ui/merge-ui.js';
import { mountSplit } from './ui/split-ui.js';
import { mountOrganize } from './ui/organize-ui.js';

const MOUNTS = { merge: mountMerge, split: mountSplit, organize: mountOrganize };

function readStrings() {
  const node = document.getElementById('pdftools-i18n');
  return node ? JSON.parse(node.textContent) : {};
}

const root = document.getElementById('pdftool-app');
const mount = root && MOUNTS[root.dataset.tool];
if (mount) {
  mount(createShell(root, readStrings()), root.dataset.preset || '');
  getPdfLib();
  if (root.dataset.tool === 'organize') getPdfJs();
}
