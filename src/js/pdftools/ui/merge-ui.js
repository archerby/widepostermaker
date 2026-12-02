/** Merge PDFs and images; the "images" preset is the JPG→PDF landing (same tool, page-size options first). */
import { sniffKind } from '../core/sniff.js';
import { openPdf, PdfToolError } from '../core/pdf-io.js';
import { baseName } from '../core/names.js';
import { mergeItems } from '../ops/merge.js';
import { toEmbeddable } from './image-prep.js';
import { el, button, iconButton, selectField, focusedAction, restoreFocus } from './dom.js';

export function mountMerge(shell, preset) {
  const { t, els } = shell;
  let items = [];
  let nextId = 1;
  const opts = { pageSize: preset === 'images' ? 'fit' : 'a4', orientation: 'auto', marginMm: 0 };

  shell.onFiles(async (files) => {
    for (const f of files) items.push(await prepare(f));
    renderOptions();
    renderList();
  });
  shell.onReset(async () => {
    items = [];
  });
  shell.setQueuedBytes(() => items.reduce((n, i) => n + i.origSize, 0));
  shell.setRunHandler(async ({ signal, progress }) => {
    const ok = items.filter((i) => !i.error);
    const base = baseName(ok[0].name);
    const bytes = await mergeItems(
      ok.map(({ kind, bytes, name }) => ({ kind, bytes, name })),
      { ...opts, title: base, signal, onProgress: progress },
    );
    return {
      outputs: [{ name: `${base}_merged.pdf`, bytes, before: ok.reduce((n, i) => n + i.origSize, 0) }],
    };
  });

  async function prepare(f) {
    const id = nextId++;
    const kind = sniffKind(f.bytes, f.mime);
    try {
      if (kind === 'pdf') {
        const doc = await openPdf(f.bytes);
        const n = doc.getPageCount();
        return { id, name: f.name, kind: 'pdf', bytes: f.bytes, origSize: f.bytes.length, info: n === 1 ? t('onePage') : t('pages', { n }) };
      }
      if (kind) {
        const img = await toEmbeddable(f.bytes, kind, f.mime);
        return { id, name: f.name, kind: img.kind, bytes: img.bytes, origSize: f.bytes.length, info: t('image', { w: img.width, h: img.height }) };
      }
      throw new PdfToolError('unsupported');
    } catch (err) {
      return { id, name: f.name, origSize: 0, error: shell.describeError(err, f.name) };
    }
  }

  function move(from, to) {
    if (to < 0 || to >= items.length || from === to) return;
    const [item] = items.splice(from, 1);
    items.splice(to, 0, item);
    renderList();
  }

  function renderList() {
    const focus = focusedAction(els.files, 'id');
    const ul = el('ul', 'pt-file-list');
    items.forEach((item, i) => {
      const li = el('li', `pt-file${item.error ? ' is-error' : ''}`);
      li.dataset.id = String(item.id);
      li.draggable = true;
      const actions = el('span', 'pt-file-actions');
      actions.append(
        iconButton('↑', t('moveUp', { name: item.name }), i === 0, () => move(i, i - 1), 'up'),
        iconButton('↓', t('moveDown', { name: item.name }), i === items.length - 1, () => move(i, i + 1), 'down'),
        iconButton('×', t('remove', { name: item.name }), false, () => {
          items.splice(i, 1);
          renderList();
        }, 'remove'),
      );
      li.append(el('span', 'pt-file-name', item.name), el('span', 'pt-file-info', item.error || item.info), actions);
      li.addEventListener('dragstart', (e) => {
        e.dataTransfer.setData('text/x-pt-item', String(item.id));
        li.classList.add('is-dragging');
      });
      li.addEventListener('dragend', () => li.classList.remove('is-dragging'));
      li.addEventListener('drop', (e) => {
        const id = e.dataTransfer.getData('text/x-pt-item');
        if (!id) return;
        e.stopPropagation();
        e.preventDefault();
        move(items.findIndex((x) => String(x.id) === id), i);
      });
      ul.append(li);
    });
    const addMore = button(t('addMore'), 'btn btn-secondary btn-sm', () => shell.openPicker(), { action: 'add', disabled: shell.isRunning() });
    els.files.replaceChildren(ul, addMore);
    restoreFocus(els.files, focus, 'id');
    shell.setRunEnabled(items.some((x) => !x.error));
  }

  function renderOptions() {
    if (els.options.childElementCount) return;
    els.options.append(
      selectField('pt-img-size', t('imgPageSize'), [['fit', t('sizeFit')], ['a4', t('sizeA4')], ['letter', t('sizeLetter')]], opts.pageSize, (v) => { opts.pageSize = v; }),
      selectField('pt-img-ori', t('imgOrientation'), [['auto', t('oriAuto')], ['portrait', t('oriPortrait')], ['landscape', t('oriLandscape')]], opts.orientation, (v) => { opts.orientation = v; }),
      selectField('pt-img-margin', t('imgMargin'), [['0', t('marginNone')], ['10', t('margin10')]], String(opts.marginMm), (v) => { opts.marginMm = Number(v); }),
    );
  }
}
