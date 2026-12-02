import test from 'node:test';
import assert from 'node:assert/strict';
import { planEveryN, planBySize } from '../../src/js/pdftools/core/split-plan.js';

test('planEveryN covers all pages, last part shorter', () => {
  assert.deepEqual(planEveryN(7, 3), [{ start: 1, end: 3 }, { start: 4, end: 6 }, { start: 7, end: 7 }]);
  assert.deepEqual(planEveryN(2, 1), [{ start: 1, end: 1 }, { start: 2, end: 2 }]);
  assert.deepEqual(planEveryN(3, 0), [{ start: 1, end: 1 }, { start: 2, end: 2 }, { start: 3, end: 3 }]);
});

function fakeMeasure(pageSizes, overhead = 100) {
  const calls = { n: 0 };
  const measure = async (s, e) => {
    calls.n += 1;
    let size = overhead;
    for (let p = s; p <= e; p += 1) size += pageSizes[p - 1];
    return size;
  };
  return { measure, calls };
}

test('planBySize packs the longest fitting runs', async () => {
  const { measure } = fakeMeasure(Array(12).fill(10));
  assert.deepEqual(await planBySize(12, 150, measure), [
    { start: 1, end: 5, oversize: false },
    { start: 6, end: 10, oversize: false },
    { start: 11, end: 12, oversize: false },
  ]);
});

test('planBySize isolates a page larger than the limit', async () => {
  const { measure } = fakeMeasure([10, 10, 1000, 10, 10]);
  assert.deepEqual(await planBySize(5, 150, measure), [
    { start: 1, end: 2, oversize: false },
    { start: 3, end: 3, oversize: true },
    { start: 4, end: 5, oversize: false },
  ]);
});

test('planBySize returns one part when everything fits, with few measurements', async () => {
  const { measure, calls } = fakeMeasure(Array(1000).fill(1));
  assert.deepEqual(await planBySize(1000, 1e9, measure), [{ start: 1, end: 1000, oversize: false }]);
  assert.ok(calls.n <= 13, `too many measurements: ${calls.n}`);
});

test('planBySize measurement count is logarithmic per part', async () => {
  const { measure, calls } = fakeMeasure(Array(1000).fill(10));
  const parts = await planBySize(1000, 100 + 10 * 100, measure);
  assert.equal(parts.length, 10);
  assert.ok(parts.every((p) => p.end - p.start + 1 === 100));
  assert.ok(calls.n <= 200, `too many measurements: ${calls.n}`);
});

test('planBySize reports progress per part', async () => {
  const { measure } = fakeMeasure(Array(6).fill(10));
  const seen = [];
  await planBySize(6, 130, measure, { onProgress: (done, total) => seen.push([done, total]) });
  assert.deepEqual(seen, [[3, 6], [6, 6]]);
});

test('planBySize rejects a limit that is not a positive finite number', async () => {
  const { measure } = fakeMeasure([10, 10]);
  for (const bad of [0, -1, NaN, Infinity, undefined, '100']) {
    await assert.rejects(planBySize(2, bad, measure), RangeError, `limit ${bad}`);
  }
});
