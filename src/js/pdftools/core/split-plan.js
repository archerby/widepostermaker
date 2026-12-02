/**
 * Split planners. Parts are { start, end } with 1-based inclusive page numbers.
 */

export function planEveryN(pageCount, n) {
  const size = Math.max(1, Math.floor(Number(n) || 1));
  const parts = [];
  for (let s = 1; s <= pageCount; s += size) parts.push({ start: s, end: Math.min(pageCount, s + size - 1) });
  return parts;
}

/**
 * Longest runs whose saved size stays within `limit` bytes.
 * `measure(start, end)` resolves to the byte size of a PDF with those pages; it must grow with `end`.
 * Shared resources (fonts, images) are copied into every part, so sizes cannot be summed per page:
 * for each part we double the run until it no longer fits, then binary-search the boundary.
 * A single page larger than the limit becomes its own part with oversize: true.
 * The final `end` of every part is the largest `end` measured as fitting for that start
 * (or `start` itself for an oversize page). Throws RangeError unless `limit` is a finite number > 0.
 */
export async function planBySize(pageCount, limit, measure, { onProgress } = {}) {
  if (typeof limit !== 'number' || !Number.isFinite(limit) || limit <= 0) {
    throw new RangeError(`planBySize: limit must be a positive number of bytes, got ${limit}`);
  }
  const parts = [];
  let s = 1;
  while (s <= pageCount) {
    if ((await measure(s, s)) > limit) {
      parts.push({ start: s, end: s, oversize: true });
      s += 1;
      onProgress?.(s - 1, pageCount);
      continue;
    }
    let good = s;
    let bad = null;
    let len = 1;
    while (bad === null) {
      const next = Math.min(pageCount, s + len * 2 - 1);
      if (next === good) break;
      if ((await measure(s, next)) <= limit) {
        good = next;
        len *= 2;
      } else {
        bad = next;
      }
    }
    if (bad !== null) {
      while (bad - good > 1) {
        const mid = Math.floor((good + bad) / 2);
        if ((await measure(s, mid)) <= limit) good = mid;
        else bad = mid;
      }
    }
    parts.push({ start: s, end: good, oversize: false });
    s = good + 1;
    onProgress?.(good, pageCount);
  }
  return parts;
}
