/** Output file names. */
const BAD_CHARS = /[\\/:*?"<>|\u0000-\u001f]/g;
const KNOWN_EXT = /\.(pdf|jpe?g|png|webp|gif|heic|heif|avif|bmp|tiff?)$/i;
const MAX_BASE = 120; // code points

/** "Report v1.2.pdf" → "Report v1.2"; only file-type extensions are stripped; at most 120 characters. */
export function baseName(fileName) {
  const stem = String(fileName || '').replace(KNOWN_EXT, '');
  const clean = Array.from(stem.replace(BAD_CHARS, '_').trim()).slice(0, MAX_BASE).join('').trim();
  return clean || 'document';
}

export function outName(base, suffix) {
  return `${base}_${suffix}.pdf`;
}

/** Repeated names get "(2)", "(3)"… before the extension, skipping every name already in the list. */
export function uniqueNames(names) {
  const reserved = new Set(names);
  const used = new Set();
  return names.map((name) => {
    if (!used.has(name)) {
      used.add(name);
      return name;
    }
    const [, stem, ext = ''] = /^(.*?)(\.[a-z0-9]+)?$/is.exec(name);
    for (let n = 2; ; n += 1) {
      const candidate = `${stem}(${n})${ext}`;
      if (!used.has(candidate) && !reserved.has(candidate)) {
        used.add(candidate);
        return candidate;
      }
    }
  });
}
