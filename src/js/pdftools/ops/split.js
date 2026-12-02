/** Split a loaded PDF (pdf-lib PDFDocument) into parts. */
import { copyIntoNew, savePdf, yieldToUi, checkAbort } from '../core/pdf-io.js';
import { rangesToIndices } from '../core/ranges.js';
import { planBySize } from '../core/split-plan.js';

/** One PDF per part. parts: [{ start, end, ... }] → [{ ...part, bytes }] */
export async function splitByParts(src, parts, { onProgress, signal } = {}) {
  const outputs = [];
  for (let i = 0; i < parts.length; i += 1) {
    checkAbort(signal);
    const part = parts[i];
    const doc = await copyIntoNew(src, rangesToIndices([part]));
    outputs.push({ ...part, bytes: await savePdf(doc) });
    onProgress?.(i + 1, parts.length);
    await yieldToUi();
  }
  return outputs;
}

/** All pages of `ranges`, in typed order (duplicates kept), as one PDF. */
export async function extractToOne(src, ranges) {
  return savePdf(await copyIntoNew(src, rangesToIndices(ranges)));
}

/**
 * Saved probes kept while planning by size: per part start, only the longest run that fits
 * (or the single page, which becomes an oversize part). Failed and superseded probes are
 * dropped at once, so memory stays near the size of the output instead of every probe made.
 */
export function createProbeCache(limit) {
  const best = new Map(); // start -> { end, bytes }
  let bytesHeld = 0;
  return {
    offer(start, end, bytes) {
      if (bytes.length > limit && end !== start) return;
      const cur = best.get(start);
      if (cur && cur.end >= end) return;
      if (cur) bytesHeld -= cur.bytes.length;
      best.set(start, { end, bytes });
      bytesHeld += bytes.length;
    },
    /** The probe bytes of part start..end, removed from the cache; undefined if not kept. */
    take(start, end) {
      const cur = best.get(start);
      if (!cur || cur.end !== end) return undefined;
      best.delete(start);
      bytesHeld -= cur.bytes.length;
      return cur.bytes;
    },
    get size() {
      return best.size;
    },
    get bytesHeld() {
      return bytesHeld;
    },
  };
}

/**
 * planBySize with a probe that returns the saved bytes; each part comes back with the bytes of its
 * own probe. probe(start, end) → Promise<Uint8Array>.
 */
export async function packBySize(pageCount, limitBytes, probe, { onProgress, cache = createProbeCache(limitBytes) } = {}) {
  const measure = async (start, end) => {
    const bytes = await probe(start, end);
    cache.offer(start, end, bytes);
    return bytes.length;
  };
  const parts = await planBySize(pageCount, limitBytes, measure, { onProgress });
  const out = [];
  for (const p of parts) {
    out.push({ ...p, bytes: cache.take(p.start, p.end) ?? (await probe(p.start, p.end)) });
  }
  return out;
}

/** Longest runs that save to ≤ limitBytes; a page above the limit is its own part (oversize: true). */
export async function splitBySize(src, limitBytes, { onProgress, signal } = {}) {
  const probe = async (start, end) => {
    checkAbort(signal);
    const bytes = await savePdf(await copyIntoNew(src, rangesToIndices([{ start, end }])));
    await yieldToUi();
    return bytes;
  };
  return packBySize(src.getPageCount(), limitBytes, probe, { onProgress });
}
