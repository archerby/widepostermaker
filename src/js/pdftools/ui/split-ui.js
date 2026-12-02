/** Split one PDF by ranges, every N pages, or file size. */
import { sniffKind } from '../core/sniff.js';
import { openPdf, PdfToolError } from '../core/pdf-io.js';
import { parseRanges } from '../core/ranges.js';
import { planEveryN } from '../core/split-plan.js';
import { baseName, outName, uniqueNames } from '../core/names.js';
import { formatBytes } from '../core/format.js';
import { splitByParts, extractToOne, splitBySize } from '../ops/split.js';
import { el, radioGroup, inputField } from './dom.js';

const RANGE_MESSAGES = { empty: 'rangesEmpty', syntax: 'rangesSyntax', zero: 'rangesZero', reversed: 'rangesReversed', outOfRange: 'rangesOutOfRange' };

export function mountSplit(shell) {
  const { t, els } = shell;
  let src = null;
  let srcName = '';
  let pageCount = 0;
  const state = { mode: 'ranges', ranges: '', out: 'perRange', n: 1, mb: 10 };
  let rangesUi = null;
  let generation = 0;

  shell.onFiles(async (files) => {
    const mine = ++generation; // a newer file or Start over wins over this one
    const f = files[0];
    if (files.length > 1) shell.addNotice(t('onePdfOnly', { name: f.name }));
    try {
      if (sniffKind(f.bytes, f.mime) !== 'pdf') throw new PdfToolError('unsupported');
      const doc = await openPdf(f.bytes);
      if (mine !== generation) return;
      src = doc;
      srcName = f.name;
      pageCount = src.getPageCount();
      const info = pageCount === 1 ? t('onePage') : t('pages', { n: pageCount });
      const row = el('div', 'pt-file');
      row.append(el('span', 'pt-file-name', f.name), el('span', 'pt-file-info', `${info} · ${formatBytes(f.bytes.length, shell.lang)}`));
      els.files.replaceChildren(row);
      state.ranges = pageCount > 1 ? `1-${Math.ceil(pageCount / 2)}, ${Math.ceil(pageCount / 2) + 1}-` : '1';
      renderOptions();
    } catch (err) {
      if (mine !== generation) return;
      src = null;
      els.files.replaceChildren();
      els.options.replaceChildren();
      shell.setStatus(shell.describeError(err, f.name), 'error');
      shell.setRunEnabled(false);
    }
  });
  shell.onReset(async () => {
    generation += 1;
    src = null;
  });

  shell.setRunHandler(async ({ signal, progress }) => {
    const base = baseName(srcName);
    if (state.mode === 'ranges') {
      const parsed = parseRanges(state.ranges, pageCount);
      if (state.out === 'one') {
        return { outputs: [{ name: outName(base, 'selected'), label: t('selectedPages'), bytes: await extractToOne(src, parsed.ranges) }] };
      }
      return finish(base, await splitByParts(src, parsed.ranges, { signal, onProgress: progress }));
    }
    if (state.mode === 'everyN') {
      return finish(base, await splitByParts(src, planEveryN(pageCount, state.n), { signal, onProgress: progress }));
    }
    const limit = Math.floor(state.mb * 1024 * 1024 * 0.98);
    return finish(base, await splitBySize(src, limit, { signal, onProgress: progress }));
  });

  function finish(base, parts) {
    const names = uniqueNames(parts.map((p) => outName(base, p.start === p.end ? `p${p.start}` : `p${p.start}-${p.end}`)));
    return {
      zipName: `${base}_split.zip`,
      outputs: parts.map((p, i) => ({
        name: names[i],
        bytes: p.bytes,
        label: p.start === p.end ? t('partPage', { start: p.start }) : t('partPages', { start: p.start, end: p.end }),
        note: p.oversize ? t('oversize', { start: p.start, size: formatBytes(p.bytes.length, shell.lang) }) : '',
        noteLink: p.oversize && shell.hrefs.compress ? { href: shell.hrefs.compress, text: t('compressFirst') } : null,
      })),
    };
  }

  function validate() {
    let ok = Boolean(src);
    if (rangesUi) {
      rangesUi.setError('');
      if (state.mode === 'ranges') {
        const parsed = parseRanges(state.ranges, pageCount);
        if (!parsed.ok) {
          rangesUi.setError(t(RANGE_MESSAGES[parsed.code], { token: parsed.token, n: pageCount }));
          ok = false;
        }
      }
    }
    if (state.mode === 'everyN' && !(state.n >= 1)) ok = false;
    if (state.mode === 'size' && !(state.mb >= 0.5)) ok = false;
    shell.setRunEnabled(ok);
  }

  function renderOptions() {
    const mode = radioGroup('pt-mode', t('splitMode'), [['ranges', t('modeRanges')], ['everyN', t('modeEveryN')], ['size', t('modeSize')]], state.mode, (v) => {
      state.mode = v;
      renderOptions();
    });
    const parts = [mode];
    rangesUi = null;
    if (state.mode === 'ranges') {
      rangesUi = inputField('pt-ranges', t('rangesLabel'), { value: state.ranges, placeholder: '1-3, 5, 8-', hint: t('rangesHint') }, (v) => {
        state.ranges = v;
        validate();
      });
      parts.push(
        rangesUi.wrap,
        radioGroup('pt-out', t('rangesOutput'), [['perRange', t('outPerRange')], ['one', t('outOne')]], state.out, (v) => { state.out = v; }),
      );
    } else if (state.mode === 'everyN') {
      parts.push(inputField('pt-every-n', t('everyNLabel'), { type: 'number', value: state.n, min: 1, step: 1 }, (v) => {
        state.n = Math.floor(Number(v));
        validate();
      }).wrap);
    } else {
      parts.push(inputField('pt-size-mb', t('sizeLabel'), { type: 'number', value: state.mb, min: 0.5, step: 0.5 }, (v) => {
        state.mb = Number(v);
        validate();
      }).wrap);
    }
    els.options.replaceChildren(...parts);
    validate();
  }
}
