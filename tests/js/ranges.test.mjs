import test from 'node:test';
import assert from 'node:assert/strict';
import { parseRanges, rangesToIndices } from '../../src/js/pdftools/core/ranges.js';

test('parses pages, ranges and open ends', () => {
  assert.deepEqual(parseRanges('1-3, 5, 8-', 10), {
    ok: true,
    ranges: [{ start: 1, end: 3 }, { start: 5, end: 5 }, { start: 8, end: 10 }],
  });
});

test('accepts en/em dashes and extra spaces', () => {
  assert.deepEqual(parseRanges(' 2 – 4 ,6—6', 9).ranges, [{ start: 2, end: 4 }, { start: 6, end: 6 }]);
});

test('reports the offending token', () => {
  assert.deepEqual(parseRanges('', 5), { ok: false, code: 'empty', token: '' });
  assert.deepEqual(parseRanges(' , ', 5), { ok: false, code: 'empty', token: '' });
  assert.deepEqual(parseRanges('1, a', 5), { ok: false, code: 'syntax', token: 'a' });
  assert.deepEqual(parseRanges('1-2-3', 5), { ok: false, code: 'syntax', token: '1-2-3' });
  assert.deepEqual(parseRanges('-4', 5), { ok: false, code: 'syntax', token: '-4' });
  assert.deepEqual(parseRanges('0-3', 5), { ok: false, code: 'zero', token: '0-3' });
  assert.deepEqual(parseRanges('5-2', 5), { ok: false, code: 'reversed', token: '5-2' });
  assert.deepEqual(parseRanges('12', 10), { ok: false, code: 'outOfRange', token: '12' });
  assert.deepEqual(parseRanges('8-', 5), { ok: false, code: 'outOfRange', token: '8-' });
  assert.deepEqual(parseRanges('3-9', 5), { ok: false, code: 'outOfRange', token: '3-9' });
});

test('rangesToIndices expands to 0-based indices in order, keeping duplicates', () => {
  assert.deepEqual(rangesToIndices([{ start: 3, end: 4 }, { start: 1, end: 1 }, { start: 3, end: 3 }]), [2, 3, 0, 2]);
});

test('a page count that is not a positive integer is out of range', () => {
  assert.deepEqual(parseRanges('1-2, 4', 0), { ok: false, code: 'outOfRange', token: '1-2' });
  assert.deepEqual(parseRanges('3', NaN), { ok: false, code: 'outOfRange', token: '3' });
  assert.deepEqual(parseRanges('3', 2.5), { ok: false, code: 'outOfRange', token: '3' });
  assert.deepEqual(parseRanges('', undefined), { ok: false, code: 'outOfRange', token: '' });
  assert.deepEqual(parseRanges('1-', -1), { ok: false, code: 'outOfRange', token: '1-' });
});

test('accepts every Unicode dash and the minus sign', () => {
  for (const dash of ['‐', '‑', '‒', '–', '—', '―', '−']) {
    assert.deepEqual(parseRanges(`2${dash}4`, 9).ranges, [{ start: 2, end: 4 }], `U+${dash.codePointAt(0).toString(16)}`);
  }
});
