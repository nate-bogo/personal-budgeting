const NOISE_PREFIX = [
  /^SQ\s*\*/i,
  /^TST\s*\*/i,
  /^AMZN\s*\*/i,
];

const NOISE_SUFFIX = [
  /\s+(LLC|INC|CORP|CO\.?|LTD)\.?$/i,
  /\s+#\d+$/,
  /\s+\d{5}(-\d{4})?$/,
  /\s+[A-Z]{2}$/,
];

export function normalizeMerchant(raw) {
  let s = (raw ?? '').trim().toUpperCase();
  for (const re of NOISE_PREFIX) s = s.replace(re, '').trim();
  for (const re of NOISE_SUFFIX) s = s.replace(re, '').trim();
  return s.replace(/\s+/g, ' ');
}

// A looser normalization than normalizeMerchant() above — lowercases and strips all punctuation
// rather than targeting specific processor prefixes/entity suffixes. Used to compare an
// obligation's user-typed name against a recurring item's or transaction's merchant name
// (core/forecast.mjs's obligation-merchant suppression, core/reconcile.mjs's fuzzy matching),
// where the two strings come from different sources and won't share normalizeMerchant()'s
// upper-case/noise-stripping conventions. Previously duplicated identically in both files —
// nothing enforced that they stayed in sync for obligation dedup.
export function normalizeName(s) {
  return (s ?? '').toLowerCase().replace(/[^a-z0-9]/g, ' ').replace(/\s+/g, ' ').trim();
}
