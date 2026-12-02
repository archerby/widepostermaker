/** Delete, rotate and reorder the pages of one PDF. */
import { sniffKind } from '../core/sniff.js';
import { openPdf, PdfToolError, checkAbort } from '../core/pdf-io.js';
import { baseName, outName } from '../core/names.js';
import { organizePages } from '../ops/organize.js';
import { createThumbnailer } from './thumbs.js';
import { el, button, iconButton, focusedAction, restoreFocus } from './dom.js';

export function mountOrganize(shell) {
  const { t, els } = shell;
  let src = null;
  let srcName = '';
  let srcSize = 0;
  let pages = [];
  let thumbs = null;
  let generation = 0;

  const fresh = () => src.getPageIndices().map((index) => ({ index, rotate: 0, deleted: false }));

  async function dropThumbs() {
    const old = thumbs;
    thumbs = null;
    await old?.destroy().catch(() => {});
  }

  shell.onFiles(async (files) => {
    // a newer file (or Start over) makes this one stale: it must neither render nor keep its thumbnailer
    const mine = ++generation;
    const f = files[0];
    if (files.length > 1) shell.addNotice(t('onePdfOnly', { name: f.name }));
    await dropThumbs();
    try {
      if (sniffKind(f.bytes, f.mime) !== 'pdf') throw new PdfToolError('unsupported');
      const doc = await openPdf(f.bytes);
      if (mine !== generation) return;
      els.files.replaceChildren(el('p', 'pt-file-info', t('readingPages')));
      const reader = await createThumbnailer(f.bytes);
      if (mine !== generation) {
        await reader.destroy().catch(() => {});
        return;
      }
      await dropThumbs();
      src = doc;
      srcName = f.name;
      srcSize = f.bytes.length;
      thumbs = reader;
      pages = fresh();
      render();
    } catch (err) {
      if (mine !== generation) return;
      src = null;
      els.files.replaceChildren();
      shell.setStatus(shell.describeError(err, f.name), 'error');
      shell.setRunEnabled(false);
    }
  });
  shell.onReset(async () => {
    generation += 1;
    await dropThumbs();
    src = null;
    pages = [];
  });
  shell.setRunHandler(async ({ signal }) => {
    checkAbort(signal);
    const bytes = await organizePages(src, pages.filter((p) => !p.deleted));
    return { outputs: [{ name: outName(baseName(srcName), 'edited'), bytes, before: srcSize }] };
  });

  function move(from, to) {
    if (to < 0 || to >= pages.length || from === to) return;
    const [p] = pages.splice(from, 1);
    pages.splice(to, 0, p);
    render();
  }

  function render() {
    // A new file is being opened (thumbnailer dropped): the old grid is stale, ignore its clicks.
    if (!thumbs) return;
    const focus = focusedAction(els.files, 'index');
    const grid = el('div', 'pt-pages');
    pages.forEach((p, i) => {
      const fig = el('figure', `pt-page${p.deleted ? ' is-deleted' : ''}`);
      fig.dataset.index = String(p.index);
      fig.draggable = true;
      const holder = el('div', `pt-thumb pt-rot-${p.rotate}`);
      holder.dataset.page = String(p.index + 1);
      const bar = el('div', 'pt-page-actions');
      const n = p.index + 1;
      bar.append(
        iconButton('←', t('moveLeft', { n }), i === 0, () => move(i, i - 1), 'left'),
        iconButton('↻', t('rotate', { n }), false, () => {
          p.rotate = (p.rotate + 90) % 360;
          render();
        }, 'rotate'),
        iconButton(p.deleted ? '↺' : '×', p.deleted ? t('restore', { n }) : t('delete', { n }), false, () => {
          p.deleted = !p.deleted;
          render();
        }, 'delete'),
        iconButton('→', t('moveRight', { n }), i === pages.length - 1, () => move(i, i + 1), 'right'),
      );
      fig.append(holder, el('figcaption', 'pt-page-num', String(p.index + 1)), bar);
      fig.addEventListener('dragstart', (e) => {
        e.dataTransfer.setData('text/x-pt-page', String(i));
        fig.classList.add('is-dragging');
      });
      fig.addEventListener('dragend', () => fig.classList.remove('is-dragging'));
      fig.addEventListener('drop', (e) => {
        const from = e.dataTransfer.getData('text/x-pt-page');
        if (from === '') return;
        e.stopPropagation();
        e.preventDefault();
        move(Number(from), i);
      });
      grid.append(fig);
      thumbs.observe(holder);
    });
    els.files.replaceChildren(grid, button(t('resetAll'), 'btn btn-secondary btn-sm', () => {
      pages = fresh();
      render();
    }, { action: 'reset-pages' }));
    restoreFocus(els.files, focus, 'index');
    const kept = pages.filter((p) => !p.deleted).length;
    shell.setStatus(kept ? t('keptOf', { kept, total: pages.length }) : t('noPagesLeft'), kept ? '' : 'error');
    shell.setRunEnabled(kept > 0);
  }
}
