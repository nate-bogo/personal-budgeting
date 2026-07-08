export function parseCents(value) {
  if (typeof value === 'number') {
    if (!Number.isInteger(value)) throw new Error(`Money must be integer cents, got: ${value}`);
    return value;
  }
  const cleaned = String(value).replace(/[$,\s]/g, '');
  const match = cleaned.match(/^(-?)(\d+)(?:\.(\d{2}))?$/);
  if (!match) throw new Error(`Cannot parse money: "${value}"`);
  const [, sign, dollars, pennies = '00'] = match;
  return parseInt(sign + (parseInt(dollars, 10) * 100 + parseInt(pennies, 10)), 10);
}

export function formatDollars(cents) {
  if (!Number.isInteger(cents)) throw new Error(`formatDollars requires integer cents, got: ${cents}`);
  const negative = cents < 0;
  const abs      = Math.abs(cents);
  const dollars  = Math.floor(abs / 100);
  const pennies  = abs % 100;
  return (negative ? '-$' : '$') + dollars.toLocaleString('en-US') + '.' + String(pennies).padStart(2, '0');
}
