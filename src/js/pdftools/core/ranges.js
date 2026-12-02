/**
 * Page-range parsing for the split tool. Pages are 1-based and inclusive.
 * parseRanges("1-3, 5, 8-", 10) -> { ok: true, ranges: [{start:1,end:3},{start:5,end:5},{start:8,end:10}] }
 * On error: { ok: false, code, token } with code in
 * 'empty' | 'syntax' | 'zero' | 'reversed' | 'outOfRange'.
 */

const TOKEN_RE = /^(\d+)(?:\s*(-)\s*(\d*))?$/;

export function parseRanges(text, pageCount) {
  const tokens = String(text ?? '')
    .replace(/[‐-―−]/g, '-')
    .split(',')
    .map((t) => t.trim())
    .filter((t) => t.length > 0);
  if (!Number.isInteger(pageCount) || pageCount < 1) return { ok: false, code: 'outOfRange', token: tokens[0] ?? '' };
  if (tokens.length === 0) return { ok: false, code: 'empty', token: '' };

  const ranges = [];
  for (const token of tokens) {
    const m = TOKEN_RE.exec(token);
    if (!m) return { ok: false, code: 'syntax', token };
    const start = Number(m[1]);
    const end = m[2] ? (m[3] === '' ? pageCount : Number(m[3])) : start;
    if (start === 0 || end === 0) return { ok: false, code: 'zero', token };
    if (start > pageCount) return { ok: false, code: 'outOfRange', token };
    if (end < start) return { ok: false, code: 'reversed', token };
    if (end > pageCount) return { ok: false, code: 'outOfRange', token };
    ranges.push({ start, end });
  }
  return { ok: true, ranges };
}

export function rangesToIndices(ranges) {
  const out = [];
  for (const { start, end } of ranges) {
    for (let p = start; p <= end; p += 1) out.push(p - 1);
  }
  return out;
}
