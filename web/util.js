// Shared between web/index.html and web/snapshot.html. Loaded as a plain <script> (no
// bundler in this project), so these are just globals — matches the existing style where
// fmtAmt/fmtDollarsAbs/etc. in index.html are also plain top-level functions.

/* ─── API auth ───
   The API is gated behind a shared secret (see api/middleware/auth.mjs — CLAUDE.md invariant:
   binds the LAN, so every /api request must carry it). Read once from ?k=, persisted to
   localStorage so a bookmark/reload keeps working, then stripped from the visible URL. Every
   fetch() call in either page targets /api/... by relative path, so patching window.fetch here
   is one insertion point instead of touching every call site. Runs immediately (not wrapped in
   DOMContentLoaded) because snapshot.html issues its first fetch() as top-level script code, before
   any DOM-ready event fires.
   Previously duplicated identically in both files — this was the second of those two copies. */
(function () {
  const KEY_NAME = 'finplan_api_key';
  const params = new URLSearchParams(location.search);
  const fromUrl = params.get('k');
  if (fromUrl) {
    localStorage.setItem(KEY_NAME, fromUrl);
    params.delete('k');
    const clean = location.pathname + (params.toString() ? '?' + params.toString() : '') + location.hash;
    history.replaceState(null, '', clean);
  }
  const apiKey = localStorage.getItem(KEY_NAME);
  const nativeFetch = window.fetch.bind(window);
  window.fetch = (input, init = {}) => {
    const url = typeof input === 'string' ? input : input?.url;
    if (url && url.startsWith('/api/') && apiKey) {
      init = { ...init, headers: { ...(init.headers || {}), 'X-Api-Key': apiKey } };
    }
    return nativeFetch(input, init);
  };
})();

// HTML-escapes a value for safe interpolation into markup or an HTML attribute. Also escapes '
// (as &#39;) — see TECH_DEBT.md's apostrophe/XSS fix: a merchant name like TRADER JOE'S used to
// break a single-quoted attribute holding unescaped JSON before this was added.
function esc(s) {
  return String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
}
