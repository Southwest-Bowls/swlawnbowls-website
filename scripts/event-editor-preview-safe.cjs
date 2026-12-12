// Small safety helpers for scripts/event-editor-preview.mjs (kept apart so tests can load them without starting the server).
// The preview answers /preview/go by writing a page that contains the "to" address from the link. Anything that comes from
// the link is treated as untrusted: the address must be a plain path on this same server, and every value written inside a
// <script> is escaped so it cannot close the script or start a tag.
'use strict';

const FALLBACK = '/app/my';

// Only a path on this server: starts with one slash, then letters, numbers and the few marks a path and query use.
// "//host", "javascript:" and anything with a quote, space, angle bracket or backslash is refused.
function safeLocalPath(to) {
  const s = typeof to === 'string' ? to : '';
  if (s.length > 200 || !/^\/(?!\/)[A-Za-z0-9\/_.~%?=&#-]*$/.test(s)) return FALLBACK;
  return s;
}

// JSON that is safe to place inside a <script> block (and an HTML attribute): < > & and the line separators become \u escapes.
function scriptLiteral(v) {
  return JSON.stringify(v).replace(/[<>&\u2028\u2029]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
}

function goPage(sessionJson, to) {
  return '<!doctype html><meta charset="utf-8"><script>localStorage.setItem(\'swd:session\',' + scriptLiteral(sessionJson) +
    ');localStorage.setItem(\'swd:memberPreview\',\'true\');localStorage.setItem(\'swd:termsAccepted\',\'"2026-12-11"\');localStorage.setItem(\'swd:welcomed\',\'true\');location.replace(' +
    scriptLiteral(safeLocalPath(to)) + ');</script>';
}

module.exports = { safeLocalPath, scriptLiteral, goPage, FALLBACK };
