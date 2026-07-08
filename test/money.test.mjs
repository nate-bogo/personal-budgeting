import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCents, formatDollars } from '../core/money.mjs';

test('parseCents: integer passthrough', () => {
  assert.equal(parseCents(1299), 1299);
  assert.equal(parseCents(-875), -875);
  assert.equal(parseCents(0), 0);
});

test('parseCents: rejects non-integer number', () => {
  assert.throws(() => parseCents(1.23));
});

test('parseCents: dollar string', () => {
  assert.equal(parseCents('$1.23'), 123);
  assert.equal(parseCents('$1,234.56'), 123456);
  assert.equal(parseCents('-$8.75'), -875);
  assert.equal(parseCents('100'), 10000);
});

test('parseCents: rejects garbage', () => {
  assert.throws(() => parseCents('abc'));
});

test('formatDollars: positive', () => {
  assert.equal(formatDollars(1299), '$12.99');
  assert.equal(formatDollars(0), '$0.00');
  assert.equal(formatDollars(240000), '$2,400.00');
});

test('formatDollars: negative', () => {
  assert.equal(formatDollars(-875), '-$8.75');
  assert.equal(formatDollars(-120000), '-$1,200.00');
});

test('formatDollars: rejects float', () => {
  assert.throws(() => formatDollars(1.5));
});
