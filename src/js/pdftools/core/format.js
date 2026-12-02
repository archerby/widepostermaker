/** Human-readable sizes and {placeholder} templates. */
const UNITS = ['B', 'KB', 'MB'];

/** 1536 → "1.5 KB"; the unit is chosen after rounding (1048575 → "1 MB"); non-finite → "—". */
export function formatBytes(n, lang) {
  if (typeof n !== 'number' || !Number.isFinite(n)) return '—';
  const nf = new Intl.NumberFormat(lang || 'en', { maximumFractionDigits: 1 });
  let value = n;
  let unit = 0;
  while (unit < UNITS.length - 1 && Math.round(Math.abs(value) * 10) / 10 >= 1024) {
    value /= 1024;
    unit += 1;
  }
  return `${nf.format(value)} ${UNITS[unit]}`;
}

export function fill(template, vars) {
  const own = vars ?? {};
  return String(template).replace(/\{(\w+)\}/g, (m, key) => (Object.prototype.hasOwnProperty.call(own, key) ? String(own[key]) : m));
}
