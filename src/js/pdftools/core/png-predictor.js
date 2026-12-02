/**
 * Undo PNG row filters, as used by PDF /FlateDecode /DecodeParms /Predictor 10–15: every row is one
 * filter-type byte (0 None, 1 Sub, 2 Up, 3 Average, 4 Paeth) followed by rowBytes filtered bytes.
 * bpp = bytes per pixel (left neighbour distance). Throws on short data or an unknown type.
 *
 * Works IN PLACE and OVERWRITES `data` (also when it throws part-way): the result is
 * data.subarray(0, rowBytes * rows). A 36-megapixel image would otherwise need a second buffer of
 * ~100 MB next to the inflated one. This is safe because writes never overtake reads: row y is
 * written to [y·rowBytes, (y+1)·rowBytes), while its input starts at y·(rowBytes+1)+1, past both
 * the output position of every byte still to be read and the filter-type byte, which is read first;
 * the rows above, which Up/Average/Paeth read, lie below and are no longer written to.
 */
export function unpredictPng(data, { rowBytes, bpp, rows }) {
  const stride = rowBytes + 1;
  if (data.length < stride * rows) throw new Error(`PNG predictor: short data (${data.length} < ${stride * rows})`);
  const out = data; // same memory: see above
  for (let y = 0; y < rows; y += 1) {
    const type = data[y * stride];
    const src = y * stride + 1;
    const dst = y * rowBytes;
    const up = dst - rowBytes;
    if (type > 4) throw new Error(`PNG predictor: filter type ${type} in row ${y}`);
    for (let i = 0; i < rowBytes; i += 1) {
      const raw = data[src + i];
      const a = i >= bpp ? out[dst + i - bpp] : 0;
      const b = y > 0 ? out[up + i] : 0;
      let v;
      if (type === 0) v = raw;
      else if (type === 1) v = raw + a;
      else if (type === 2) v = raw + b;
      else if (type === 3) v = raw + ((a + b) >> 1);
      else {
        const c = y > 0 && i >= bpp ? out[up + i - bpp] : 0;
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        v = raw + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
      }
      out[dst + i] = v & 0xff;
    }
  }
  return data.subarray(0, rowBytes * rows);
}
