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
