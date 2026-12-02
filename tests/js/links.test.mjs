import test from 'node:test';
import assert from 'node:assert/strict';
import { makeLinkedDeck, pageAnnots, pageObjectCount, pageWidths } from './helpers.mjs';
import { openPdf } from '../../src/js/pdftools/core/pdf-io.js';
import { extractToOne, splitByParts } from '../../src/js/pdftools/ops/split.js';
import { mergeItems } from '../../src/js/pdftools/ops/merge.js';
import { organizePages } from '../../src/js/pdftools/ops/organize.js';

const N = 12;

test('fixture: every page links to the next one', async () => {
  const deck = await makeLinkedDeck(N);
  const annots = await pageAnnots(deck);
  assert.equal(annots.length, N);
  assert.deepEqual(annots[0].map((a) => a.action || a.dest), ['array', '/URI', 'string']);
  assert.deepEqual(annots[1], [{ subtype: '/Link', action: '/GoTo', dest: null }]);
  assert.deepEqual(annots[N - 1], []);
});

test('extracting one page does not drag the linked pages along', async () => {
  const deck = await makeLinkedDeck(N);
  const src = await openPdf(deck);
  const one = await extractToOne(src, [{ start: 1, end: 1 }]);
  assert.ok(one.length < deck.length * 0.4, `1-page extract is ${one.length} of ${deck.length} bytes`);
  assert.equal(await pageObjectCount(one), 1);
  assert.deepEqual(await pageWidths(one), [300]);
  // Internal navigation is dropped; the web link and the named-destination link stay.
  const [annots] = await pageAnnots(one);
  assert.deepEqual(annots.map((a) => a.action || a.dest), ['/URI', 'string']);
  const mid = await splitByParts(src, [{ start: 5, end: 6 }]);
  assert.equal(await pageObjectCount(mid[0].bytes), 2);
  const org = await organizePages(src, [{ index: 3, rotate: 0 }]);
  assert.equal(await pageObjectCount(org), 1);
});

test('the source document keeps its links after a copy', async () => {
  const src = await openPdf(await makeLinkedDeck(4));
  await extractToOne(src, [{ start: 1, end: 2 }, { start: 1, end: 1 }]);
  const again = await src.save();
  const annots = await pageAnnots(again);
  assert.deepEqual(annots.map((a) => a.length), [3, 1, 1, 0]);
});

test('merging a linked deck writes each page object once', async () => {
  const deck = await makeLinkedDeck(N);
  const out = await mergeItems([{ kind: 'pdf', bytes: deck, name: 'deck.pdf' }]);
  assert.equal(await pageObjectCount(out), N);
  assert.equal((await pageWidths(out)).length, N);
  assert.ok(out.length < deck.length * 1.1);
});
