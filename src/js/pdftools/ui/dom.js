/** Tiny DOM builders for the PDF tools (no innerHTML: all text goes through textContent). */

export function el(tag, className = '', text = '') {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

export function button(label, className, onClick, { title = '', disabled = false, action = '' } = {}) {
  const b = el('button', className, label);
  b.type = 'button';
  if (title) {
    b.title = title;
    b.setAttribute('aria-label', title);
  }
  if (action) b.dataset.action = action;
  b.disabled = disabled;
  b.addEventListener('click', onClick);
  return b;
}

export function iconButton(symbol, title, disabled, onClick, action = '') {
  return button(symbol, 'pt-icon-btn', onClick, { title, disabled, action });
}

const OPPOSITE = { up: 'down', down: 'up', left: 'right', right: 'left' };

/**
 * Remember which action button inside `container` has focus, and in which row (rows carry data-<keyAttr>),
 * so restoreFocus() can put the focus back after the list is rebuilt.
 */
export function focusedAction(container, keyAttr) {
  const active = container.ownerDocument.activeElement;
  if (!active?.dataset?.action || !container.contains(active)) return null;
  const rows = [...container.querySelectorAll(`[data-${keyAttr}]`)];
  const row = active.closest(`[data-${keyAttr}]`);
  return { action: active.dataset.action, key: row ? row.dataset[keyAttr] : null, pos: rows.indexOf(row) };
}

/**
 * Focus the same action on the same row; if that button is now disabled (the row reached an end) use the
 * opposite arrow; if the row is gone (removed) use the row now at its position, then "Add more".
 */
export function restoreFocus(container, saved, keyAttr) {
  if (!saved) return;
  const pick = (scope, action) => scope?.querySelector(`[data-action="${action}"]:not(:disabled)`);
  if (saved.key === null) {
    pick(container, saved.action)?.focus();
    return;
  }
  const rows = [...container.querySelectorAll(`[data-${keyAttr}]`)];
  const row = rows.find((r) => r.dataset[keyAttr] === saved.key) || rows[Math.min(saved.pos, rows.length - 1)];
  const target = pick(row, saved.action) || pick(row, OPPOSITE[saved.action]) || pick(container, 'add');
  target?.focus();
}

export function selectField(id, label, options, value, onChange) {
  const wrap = el('div', 'field');
  const lab = el('label', '', label);
  lab.htmlFor = id;
  const sel = document.createElement('select');
  sel.id = id;
  for (const [v, text] of options) {
    const o = el('option', '', text);
    o.value = v;
    o.selected = v === value;
    sel.append(o);
  }
  sel.addEventListener('change', () => onChange(sel.value));
  wrap.append(lab, sel);
  return wrap;
}

export function radioGroup(name, legend, options, value, onChange) {
  const fs = el('fieldset', 'field pt-radio');
  fs.append(el('legend', '', legend));
  for (const [v, text] of options) {
    const lab = el('label', 'pt-radio-option');
    const r = document.createElement('input');
    r.type = 'radio';
    r.name = name;
    r.value = v;
    r.id = `${name}-${v}`;
    r.checked = v === value;
    r.addEventListener('change', () => {
      if (r.checked) onChange(v);
    });
    lab.append(r, document.createTextNode(text));
    fs.append(lab);
  }
  return fs;
}

export function inputField(id, label, { type = 'text', value = '', placeholder = '', min = '', step = '', hint = '' }, onInput) {
  const wrap = el('div', 'field');
  const lab = el('label', '', label);
  lab.htmlFor = id;
  const input = document.createElement('input');
  input.id = id;
  input.type = type;
  input.value = String(value);
  if (type === 'number') input.inputMode = 'decimal';
  if (placeholder) input.placeholder = placeholder;
  if (min !== '') input.min = String(min);
  if (step !== '') input.step = String(step);
  input.addEventListener('input', () => onInput(input.value));
  wrap.append(lab, input);
  const hintId = hint ? `${id}-hint` : '';
  if (hint) {
    const p = el('p', 'field-hint', hint);
    p.id = hintId;
    wrap.append(p);
  }
  const error = el('p', 'field-error');
  error.id = `${id}-error`;
  wrap.append(error);
  /** Show (or with '' clear) the field's error; the input is marked invalid and described by it. */
  function setError(message) {
    error.textContent = message || '';
    error.hidden = !message;
    if (message) input.setAttribute('aria-invalid', 'true');
    else input.removeAttribute('aria-invalid');
    const describedBy = [hintId, message ? error.id : ''].filter(Boolean).join(' ');
    if (describedBy) input.setAttribute('aria-describedby', describedBy);
    else input.removeAttribute('aria-describedby');
  }
  setError('');
  return { wrap, input, error, setError };
}
