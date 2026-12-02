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
  if (hint) wrap.append(el('p', 'field-hint', hint));
  const error = el('p', 'field-error');
  error.id = `${id}-error`;
  error.hidden = true;
  wrap.append(error);
  return { wrap, input, error };
}
