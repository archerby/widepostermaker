/** Compress one or more PDFs: levels 1–3 recompress images (worker), level 4 rasterises the pages. */
import { sniffKind } from '../core/sniff.js';
import { openPdf } from '../core/pdf-io.js';
import { baseName, outName, uniqueNames } from '../core/names.js';
import { formatBytes } from '../core/format.js';
import { worthKeeping } from '../ops/compress.js';
import { rasterizePdf } from '../ops/compress-raster.js';
import { createCompressRunner } from './compress-runner.js';
import { el, button, iconButton, radioGroup, focusedAction, restoreFocus } from './dom.js';

export const DEFAULT_LEVEL = 2;

export function mountCompress(shell) {
  const { t, els } = shell;
  const runner = createCompressRunner();
  runner.engine().then((engine) => { els.workspace.dataset.engine = engine; });
  let items = [];
  let nextId = 1;
  let level = DEFAULT_LEVEL;
  let warning = null;

  shell.onFiles(async (files) => {
    for (const f of files) {
      const id = nextId++;
      items.push(sniffKind(f.bytes, f.mime) === 'pdf'
        ? { id, name: f.name, bytes: f.bytes }
        : { id, name: f.name, error: t('errUnsupported', { name: f.name }) });
    }
    renderOptions();
    renderList();
  });
  shell.onReset(async () => {
    items = [];
  });
  shell.setQueuedBytes(() => items.reduce((n, i) => n + (i.bytes?.length || 0), 0));

  async function compressOne(bytes, runLevel, opts) {
    if (runLevel === 4) {
      await openPdf(bytes); // same refusals as levels 1–3: encrypted, restricted or cut-off files
      return rasterizePdf(bytes, opts);
    }
    return (await runner.compress(bytes, runLevel, opts)).bytes;
  }

  shell.setRunHandler(async ({ signal, progress }) => {
    const runLevel = level; // the radios stay live during a run: a change applies to the next run
    const ok = items.filter((i) => i.bytes);
    const names = uniqueNames(ok.map((i) => outName(baseName(i.name), 'compressed')));
    const outputs = [];
    for (let k = 0; k < ok.length; k += 1) {
      const item = ok[k];
      const before = item.bytes.length;
      if (ok.length > 1) progress(k, ok.length);
      try {
        const bytes = await compressOne(item.bytes, runLevel, { signal, onProgress: ok.length === 1 ? progress : undefined });
        outputs.push(worthKeeping(before, bytes.length)
          ? { name: names[k], label: item.name, bytes, before, note: t('savedPct', { pct: Math.round((1 - bytes.length / before) * 100) }), noteKind: 'ok' }
          : { name: names[k], label: item.name, bytes: null, before, note: t('alreadyOptimized') });
      } catch (err) {
        // the shell names no file when it reports a failed run: the error has to carry the name
        if (err && typeof err === 'object' && !err.fileName) err.fileName = item.name;
        if (err?.code === 'aborted' || ok.length === 1) throw err;
        outputs.push({ name: names[k], label: item.name, bytes: null, note: shell.describeError(err, item.name) });
      }
    }
    if (ok.length > 1) progress(ok.length, ok.length);
    return { outputs, zipName: 'compressed-pdfs.zip' };
  });

  function renderList() {
    const focus = focusedAction(els.files, 'id');
    const ul = el('ul', 'pt-file-list');
    items.forEach((item, i) => {
      const li = el('li', `pt-file${item.error ? ' is-error' : ''}`);
      li.dataset.id = String(item.id);
      const actions = el('span', 'pt-file-actions');
      actions.append(iconButton('×', t('remove', { name: item.name }), false, () => {
        items.splice(i, 1);
        renderList();
      }, 'remove'));
      li.append(el('span', 'pt-file-name', item.name), el('span', 'pt-file-info', item.error || formatBytes(item.bytes.length, shell.lang)), actions);
      ul.append(li);
    });
    const addMore = button(t('addMore'), 'btn btn-secondary btn-sm', () => shell.openPicker(), { action: 'add', disabled: shell.isRunning() });
    els.files.replaceChildren(ul, addMore);
    restoreFocus(els.files, focus, 'id');
    shell.setRunEnabled(items.some((x) => x.bytes));
  }

  function renderOptions() {
    if (els.options.childElementCount) return;
    const levels = radioGroup('pt-level', t('levelLabel'), [1, 2, 3, 4].map((n) => [String(n), t(`level${n}`)]), String(level), (v) => {
      level = Number(v);
      warning.hidden = level !== 4;
    });
    levels.classList.add('pt-levels');
    warning = el('p', 'export-status status-warn pt-raster-warning', t('rasterWarning'));
    warning.id = 'pt-raster-warning';
    warning.hidden = level !== 4;
    // read out with the level-4 option when it gets focus (the warning appears when that is picked)
    levels.querySelector('#pt-level-4').setAttribute('aria-describedby', warning.id);
    els.options.append(levels, warning);
  }
}
