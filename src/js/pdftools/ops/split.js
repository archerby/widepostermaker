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

/** Longest runs that save to ≤ limitBytes; a page above the limit is its own part (oversize: true). */
export async function splitBySize(src, limitBytes, { onProgress, signal } = {}) {
  const saved = new Map();
  const measure = async (start, end) => {
    checkAbort(signal);
    const key = `${start}-${end}`;
    if (!saved.has(key)) {
      saved.set(key, await savePdf(await copyIntoNew(src, rangesToIndices([{ start, end }]))));
      await yieldToUi();
    }
    return saved.get(key).length;
  };
  const parts = await planBySize(src.getPageCount(), limitBytes, measure, { onProgress });
  return parts.map((p) => ({ ...p, bytes: saved.get(`${p.start}-${p.end}`) }));
}
