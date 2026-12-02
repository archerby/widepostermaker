/** Output file names. */
const BAD_CHARS = /[\\/:*?"<>|\u0000-\u001f]/g;

export function baseName(fileName) {
  const stem = String(fileName || '').replace(/\.[a-z0-9]{1,5}$/i, '');
  const clean = stem.replace(BAD_CHARS, '_').trim();
  return clean || 'document';
}

export function outName(base, suffix) {
  return `${base}_${suffix}.pdf`;
}

export function uniqueNames(names) {
  const seen = new Map();
  return names.map((name) => {
    const count = (seen.get(name) || 0) + 1;
    seen.set(name, count);
    return count === 1 ? name : name.replace(/(\.[a-z0-9]+)?$/i, `(${count})$1`);
  });
}
