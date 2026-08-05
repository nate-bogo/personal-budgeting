// Builds a partial UPDATE's SET clause + params from only the keys actually present in
// req.body, so an omitted field is left untouched and an explicit `null` clears it.
//
// better-sqlite3 binds `undefined` as SQL NULL without throwing (verified) — so a route that
// does `col = ?` with `body.col` silently NULLs out any column the client didn't send. Plain
// COALESCE(?, col) isn't the right fix everywhere either: it makes explicitly *clearing* a
// field (e.g. removing an interestRateBps) impossible, since there's no way to distinguish
// "omitted" from "sent as null" once both bind to SQL NULL. Checking `col in body` distinguishes
// them before anything gets bound.
//
// `fields` is a list of column names, or [column, transform] pairs where transform(rawValue)
// returns the value to bind (e.g. coercing a boolean to 0/1, or clamping to a tri-state).
// transform only runs for keys that are present — never for omitted ones.
export function buildPatch(body, fields) {
  const sets = [];
  const params = [];
  for (const spec of fields) {
    const [col, transform] = Array.isArray(spec) ? spec : [spec, v => v];
    if (!(col in body)) continue;
    sets.push(`${col} = ?`);
    params.push(transform(body[col]));
  }
  return { sets, params };
}
