import test from 'node:test';
import assert from 'node:assert/strict';
import { createProbeCache, packBySize } from '../../src/js/pdftools/ops/split.js';

/** Probe that "saves" pages start..end as overhead + sum of page sizes bytes and remembers every array it made. */
function fakeProbe(pageSizes, overhead = 100) {
  const made = new Map();
  const probe = async (s, e) => {
    let size = overhead;
    for (let p = s; p <= e; p += 1) size += pageSizes[p - 1];
    const bytes = new Uint8Array(size);
    made.set(`${s}-${e}`, bytes);
    return bytes;
  };
  return { probe, made };
}

function watchedCache(limit) {
  const cache = createProbeCache(limit);
  const offer = cache.offer.bind(cache);
  const stats = { peak: 0, peakBytes: 0, excess: 0 };
  let parts = 0;
  cache.offer = (s, e, bytes) => {
    offer(s, e, bytes);
    stats.peak = Math.max(stats.peak, cache.size);
    stats.peakBytes = Math.max(stats.peakBytes, cache.bytesHeld);
    stats.excess = Math.max(stats.excess, cache.size - parts);
  };
  return { cache, stats, onProgress: () => { parts += 1; } };
}

test('probe cache keeps one probe per part start', () => {
  const cache = createProbeCache(150);
  const a = new Uint8Array(120);
  const b = new Uint8Array(140);
  cache.offer(1, 1, new Uint8Array(110));
  cache.offer(1, 2, a);
  cache.offer(1, 4, new Uint8Array(200)); // does not fit: never stored
  cache.offer(1, 3, b);
  cache.offer(1, 2, new Uint8Array(120)); // smaller end than the best: ignored
  assert.equal(cache.size, 1);
  assert.equal(cache.bytesHeld, 140);
  const big = new Uint8Array(500);
  cache.offer(4, 4, big); // a single page above the limit becomes an oversize part
  assert.equal(cache.size, 2);
  assert.equal(cache.take(1, 3), b);
  assert.equal(cache.take(4, 4), big);
  assert.equal(cache.size, 0);
  assert.equal(cache.take(5, 5), undefined);
});

test('packBySize holds at most a few probes beyond the parts it has produced', async () => {
  const pages = Array.from({ length: 200 }, (_, i) => 10 + (i * 7) % 13);
  pages[57] = 5000; // oversize page
  const { probe, made } = fakeProbe(pages);
  const { cache, stats, onProgress } = watchedCache(400);
  const parts = await packBySize(pages.length, 400, probe, { cache, onProgress });
  assert.ok(parts.length > 10);
  assert.ok(stats.excess <= 3, `live probes exceeded parts by ${stats.excess}`);
  let next = 1;
  for (const p of parts) {
    assert.equal(p.start, next);
    next = p.end + 1;
    assert.equal(p.bytes, made.get(`${p.start}-${p.end}`), `part ${p.start}-${p.end} is not the probe's array`);
    assert.equal(p.oversize, p.bytes.length > 400);
  }
  assert.equal(next, 201);
  assert.equal(cache.size, 0);
  const total = parts.reduce((n, p) => n + p.bytes.length, 0);
  assert.ok(stats.peakBytes <= total + 400, `held ${stats.peakBytes} bytes for ${total} bytes of output`);
});
