import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeMerchant, normalizeName } from '../core/merchant.mjs';

test('normalizeMerchant: strips known processor prefixes', () => {
  assert.equal(normalizeMerchant('SQ *BLUE BOTTLE COFFEE'), 'BLUE BOTTLE COFFEE');
  assert.equal(normalizeMerchant('TST* LOCAVORE BISTRO'), 'LOCAVORE BISTRO');
});

test('normalizeMerchant: AMZN prefix only strips when the asterisk directly follows AMZN', () => {
  // Pins actual behavior: /^AMZN\s*\*/i requires the * right after AMZN (+ optional
  // whitespace) — "AMZN Mktp US*1234" has other text in between, so it does NOT strip here.
  assert.equal(normalizeMerchant('AMZN*WHOLEFOODS'), 'WHOLEFOODS');
  assert.equal(normalizeMerchant('AMZN Mktp US*1234'), 'AMZN MKTP US*1234');
});

test('normalizeMerchant: strips entity suffixes (LLC/INC/CORP/CO/LTD)', () => {
  assert.equal(normalizeMerchant('ACME LLC'), 'ACME');
  assert.equal(normalizeMerchant('ACME CORP'), 'ACME');
  assert.equal(normalizeMerchant('ACME CO.'), 'ACME');
  assert.equal(normalizeMerchant('ACME LTD'), 'ACME');
});

test('normalizeMerchant: entity-suffix stripping only reaches the suffix, not other trailing punctuation', () => {
  // The comma isn't a target of any NOISE pattern, so it survives even though INC. is stripped —
  // pinning this rather than asserting it's ideal.
  assert.equal(normalizeMerchant('ACME, INC.'), 'ACME,');
});

test('normalizeMerchant: strips a trailing store number', () => {
  assert.equal(normalizeMerchant('WALMART #4521'), 'WALMART');
});

test('normalizeMerchant: strips a trailing zip code, with or without +4', () => {
  assert.equal(normalizeMerchant('SOME STORE 10001'), 'SOME STORE');
  assert.equal(normalizeMerchant('SOME STORE 10001-1234'), 'SOME STORE');
});

test('normalizeMerchant: strips a trailing two-letter state code', () => {
  assert.equal(normalizeMerchant('TARGET TX'), 'TARGET');
  assert.equal(normalizeMerchant('STARBUCKS NY'), 'STARBUCKS');
});

test('normalizeMerchant: does NOT mangle a real merchant name that happens to end in a short word', () => {
  // TECH_DEBT.md flagged /\s+[A-Z]{2}$/ as a risk of stripping the last two letters off a
  // merchant ending in a two-capital word. "BEST BUY" is safe: "BUY" is three letters, so the
  // exactly-two-letters suffix pattern doesn't match it.
  assert.equal(normalizeMerchant('BEST BUY'), 'BEST BUY');
  assert.equal(normalizeMerchant('CVS PHARMACY'), 'CVS PHARMACY');
});

test('normalizeMerchant: the two-letter suffix pattern DOES apply to a genuine two-letter trailing word', () => {
  // This is the actual failure mode the tech-debt note was warning about: any real merchant
  // name that legitimately ends in a two-letter word (not just a state code) loses it too.
  assert.equal(normalizeMerchant('TACO GO'), 'TACO');
});

test('normalizeMerchant: NOISE_SUFFIX patterns each apply once, in array order, not repeated to a fixed point', () => {
  // "WHOLE FOODS MKT #10471 WASHINGTON DC" — the #-number pattern only matches when it is at
  // the true end of the string; by the time it's checked, "WASHINGTON DC" is still there, so it
  // doesn't match. Only the two-letter pattern (checked last, against the original end "DC")
  // fires. The #10471 in the middle is left alone. Pinning this order-dependent, single-pass
  // behavior since it's non-obvious from reading the pattern list alone.
  assert.equal(
    normalizeMerchant('WHOLE FOODS MKT #10471 WASHINGTON DC'),
    'WHOLE FOODS MKT #10471 WASHINGTON'
  );
  assert.equal(normalizeMerchant('STARBUCKS #1234 NY'), 'STARBUCKS #1234');
});

test('normalizeMerchant: collapses internal whitespace and uppercases', () => {
  assert.equal(normalizeMerchant('  blue   bottle  coffee  '), 'BLUE BOTTLE COFFEE');
});

test('normalizeMerchant: handles null/undefined/empty', () => {
  assert.equal(normalizeMerchant(null), '');
  assert.equal(normalizeMerchant(undefined), '');
  assert.equal(normalizeMerchant(''), '');
});

test('normalizeName: lowercases and strips all punctuation to spaces', () => {
  assert.equal(normalizeName('Car Registration'), 'car registration');
  assert.equal(normalizeName("McDonald's"), 'mcdonald s');
  assert.equal(normalizeName('Auto-Insurance!!'), 'auto insurance');
});

test('normalizeName: collapses runs of whitespace/punctuation-turned-spaces and trims', () => {
  assert.equal(normalizeName('  multi   space  '), 'multi space');
  assert.equal(normalizeName('A...B'), 'a b');
});

test('normalizeName: handles null/undefined/empty', () => {
  assert.equal(normalizeName(null), '');
  assert.equal(normalizeName(undefined), '');
  assert.equal(normalizeName(''), '');
});
