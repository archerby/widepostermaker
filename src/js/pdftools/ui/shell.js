/**
 * Shared page shell for every PDF tool: file intake (picker, drop zone, drop anywhere),
 * run/cancel, progress, status line, result list with download links and a ZIP button.
 */
import { fill, formatBytes } from '../core/format.js';
import { makeZipParts } from '../core/zip.js';
import { el, button } from './dom.js';

export const LARGE_BYTES = 300 * 1024 * 1024;
/** Clicks on Run this soon after it started are the second half of a double-click, not a cancel. */
const CANCEL_GRACE_MS = 400;
/** The status line is a polite live region: say "Working… n of m" at most this often (or per 10 %). */
const PROGRESS_STATUS_MS = 500;

export function createShell(root, strings) {
  const $ = (id) => root.querySelector(`#${id}`);
  const els = {
    dropzone: $('pt-dropzone'),
    input: $('pt-file-input'),
    workspace: $('pt-workspace'),
    files: $('pt-files'),
    options: $('pt-options'),
    run: $('pt-run'),
    reset: $('pt-reset'),
    progress: $('pt-progress'),
    notice: $('pt-notice'),
    status: $('pt-status'),
    results: $('pt-results'),
  };
  const lang = strings.lang || 'en';
  const runLabel = els.run.textContent;
  const t = (key, vars = {}) => fill(strings[key] ?? key, vars);
  let filesCb = async () => {};
  let resetCb = async () => {};
  let runHandler = null;
  let runWanted = false; // what the tool last asked for; Run (Cancel while running) shows it when idle
  let controller = null;
  let runStartedAt = 0;
  let queuedBytes = () => 0;
  let intake = 0;
  let lastProgress = { at: 0, share: 0 };
  let notices = [];
  let urls = [];

  // Notices (large files, "one PDF at a time", unreadable files) stay up until the next intake or Start over;
  // the status line below them is free for the tools' own messages.
  function addNotice(message) {
    notices.push(message);
    els.notice.textContent = notices.join(' ');
  }

  function clearNotices() {
    notices = [];
    els.notice.textContent = '';
  }

  function setStatus(message, kind = '') {
    els.status.textContent = message || '';
    els.status.className = `export-status${kind ? ` status-${kind}` : ''}`;
  }

  function describeError(err, name = '') {
    const fileName = err?.fileName || name;
    switch (err?.code) {
      case 'encrypted': return t('errEncrypted', { name: fileName });
      case 'corrupt': return t('errCorrupt', { name: fileName });
      case 'unsupported': return t('errUnsupported', { name: fileName });
      case 'badImage': return t('errImage', { name: fileName });
      case 'noPages': return t('noPagesLeft');
      default: return t('errGeneric', { msg: err?.message || String(err) });
    }
  }

  async function readFile(file) {
    try {
      return { name: file.name, mime: file.type, bytes: new Uint8Array(await file.arrayBuffer()) };
    } catch {
      return { name: file.name, unreadable: true }; // e.g. a dropped folder
    }
  }

  async function accept(fileList) {
    const list = [...(fileList || [])];
    // files offered while a run is in progress are ignored (the run works on what was loaded)
    if (!list.length || controller) return;
    const ticket = ++intake;
    const read = await Promise.all(list.map(readFile));
    // a newer intake (two quick drops) or a run that started meanwhile wins over this one
    if (ticket !== intake || controller) return;
    els.dropzone.hidden = true;
    els.workspace.hidden = false;
    clearResults();
    clearNotices();
    setStatus('');
    for (const f of read) if (f.unreadable) addNotice(t('errUnsupported', { name: f.name }));
    const files = read.filter((f) => !f.unreadable);
    if (!files.length) return;
    // merge keeps adding to its queue, so the warning is about everything that will be processed together
    const total = queuedBytes() + files.reduce((n, f) => n + f.bytes.length, 0);
    if (total > LARGE_BYTES) addNotice(t('warnLarge', { size: formatBytes(total, lang) }));
    try {
      await filesCb(files);
    } catch (err) {
      setStatus(describeError(err, files[0].name), 'error');
    }
  }

  function setProgress(done, total) {
    els.progress.max = Math.max(1, total);
    els.progress.value = done;
    const now = performance.now();
    const share = done / Math.max(1, total);
    if (done >= total || now - lastProgress.at >= PROGRESS_STATUS_MS || share - lastProgress.share >= 0.1) {
      lastProgress = { at: now, share };
      setStatus(t('working', { done, total }));
    }
  }

  function urlFor(bytesOrParts, type) {
    const parts = Array.isArray(bytesOrParts) ? bytesOrParts : [bytesOrParts];
    const url = URL.createObjectURL(new Blob(parts, { type }));
    urls.push(url);
    return url;
  }

  function clearResults() {
    urls.forEach((u) => URL.revokeObjectURL(u));
    urls = [];
    els.results.replaceChildren();
    els.results.hidden = true;
  }

  function showResults({ outputs, zipName }) {
    clearResults();
    const list = el('ul', 'pt-result-list');
    const downloadable = outputs.filter((o) => o.bytes);
    for (const out of outputs) {
      // a note is a warning (yellow row) unless the tool marks it as good news (noteKind 'ok')
      const li = el('li', `pt-result${out.note && out.noteKind !== 'ok' ? ' has-note' : ''}${out.bytes ? '' : ' no-download'}`);
      const info = el('div', 'pt-result-info');
      info.append(el('strong', '', out.label || out.name));
      let size = '';
      if (out.bytes) {
        size = out.before
          ? t('sizeChange', { before: formatBytes(out.before, lang), after: formatBytes(out.bytes.length, lang) })
          : formatBytes(out.bytes.length, lang);
      } else if (out.before) {
        size = formatBytes(out.before, lang);
      }
      if (size) info.append(el('span', 'pt-result-size', size));
      if (out.note) {
        const note = el('p', `pt-result-note${out.noteKind ? ` is-${out.noteKind}` : ''}`, out.note);
        if (out.noteLink?.href) {
          const link = el('a', '', out.noteLink.text);
          link.href = out.noteLink.href;
          note.append(' ', link);
        }
        info.append(note);
      }
      li.append(info);
      if (out.bytes) {
        const a = el('a', 'btn btn-primary btn-sm', t('download'));
        a.href = urlFor(out.bytes, 'application/pdf');
        a.download = out.name;
        a.dataset.output = out.name;
        li.append(a);
      }
      list.append(li);
    }
    const actions = el('div', 'pt-results-actions');
    if (downloadable.length > 1) {
      actions.append(
        button(t('downloadZip'), 'btn btn-secondary', () => {
          const parts = makeZipParts(downloadable.map((o) => ({ name: o.name, bytes: o.bytes })));
          const a = document.createElement('a');
          a.href = urlFor(parts, 'application/zip');
          a.download = zipName || 'pdf-files.zip';
          a.click();
        }, { action: 'zip' }),
      );
    } else if (downloadable.length === 1) {
      const poster = el('a', 'pt-poster-link', t('printAsPoster'));
      poster.href = strings.homeHref || '/';
      actions.append(poster);
    }
    els.results.append(list, actions);
    els.results.hidden = false;
  }

  els.input.addEventListener('change', () => {
    const files = [...els.input.files];
    els.input.value = '';
    accept(files);
  });
  for (const ev of ['dragenter', 'dragover']) {
    els.dropzone.addEventListener(ev, (e) => {
      e.preventDefault();
      els.dropzone.classList.add('is-dragover');
    });
  }
  els.dropzone.addEventListener('dragleave', () => els.dropzone.classList.remove('is-dragover'));
  // Files dropped anywhere on the page are taken (and never open as a new tab). Other drags keep their
  // default, so text can still be dropped into a field; list reordering (text/x-pt-*) stays droppable.
  const dragTypes = (e) => [...(e.dataTransfer?.types || [])];
  const carriesFiles = (e) => dragTypes(e).includes('Files');
  const isReorder = (e) => dragTypes(e).some((type) => type.startsWith('text/x-pt-'));
  window.addEventListener('dragover', (e) => {
    if (carriesFiles(e) || isReorder(e)) e.preventDefault();
  });
  window.addEventListener('drop', (e) => {
    els.dropzone.classList.remove('is-dragover');
    if (!carriesFiles(e)) {
      if (isReorder(e)) e.preventDefault();
      return;
    }
    e.preventDefault();
    accept(e.dataTransfer.files);
  });

  // Start over and "Add more files" are unavailable while a run is in progress.
  function setBusy(on) {
    els.reset.disabled = on;
    for (const b of els.files.querySelectorAll('[data-action="add"]')) b.disabled = on;
  }

  els.run.addEventListener('click', async () => {
    if (controller) {
      if (performance.now() - runStartedAt >= CANCEL_GRACE_MS) controller.abort();
      return;
    }
    if (!runHandler) return;
    controller = new AbortController();
    runStartedAt = performance.now();
    els.run.textContent = t('cancel');
    setBusy(true);
    clearResults();
    els.progress.hidden = false;
    els.progress.value = 0;
    lastProgress = { at: 0, share: 0 };
    const started = runStartedAt;
    try {
      const result = await runHandler({ signal: controller.signal, progress: setProgress });
      showResults(result);
      setStatus(t('doneIn', { s: ((performance.now() - started) / 1000).toFixed(1) }), 'ok');
    } catch (err) {
      setStatus(err?.code === 'aborted' ? '' : describeError(err), err?.code === 'aborted' ? '' : 'error');
    } finally {
      controller = null;
      els.run.textContent = runLabel;
      els.run.disabled = !runWanted; // the list may have changed during the run
      setBusy(false);
      els.progress.hidden = true;
    }
  });

  els.reset.addEventListener('click', async () => {
    intake += 1; // files still being read are dropped
    clearResults();
    clearNotices();
    setStatus('');
    els.files.replaceChildren();
    els.options.replaceChildren();
    runWanted = false;
    els.run.disabled = true;
    els.workspace.hidden = true;
    els.dropzone.hidden = false;
    await resetCb();
  });

  return {
    t,
    lang,
    els,
    hrefs: { home: strings.homeHref || '/', compress: strings.compressHref || '' },
    setStatus,
    addNotice,
    describeError,
    onFiles(cb) { filesCb = cb; },
    onReset(cb) { resetCb = cb; },
    /** Bytes already queued by the tool, added to each new batch for the large-file warning. */
    setQueuedBytes(fn) { queuedBytes = fn; },
    setRunHandler(fn) { runHandler = fn; },
    /** Enable Run for the current list. Ignored for the button while a run is going: it is Cancel then. */
    setRunEnabled(on) {
      runWanted = Boolean(on);
      if (!controller) els.run.disabled = !runWanted;
    },
    isRunning() { return Boolean(controller); },
    openPicker() { els.input.click(); },
  };
}
