'use strict';
// The back button must clear the iPhone's clock and notch (viewport-fit=cover, no content inset in the store app).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const css = fs.readFileSync(path.join(__dirname, '..', 'assets', 'app', 'app.css'), 'utf8');
const html = fs.readFileSync(path.join(__dirname, '..', 'app.html'), 'utf8');

test('the app draws under the status bar, so the back button needs the safe-area top inset', () => {
  assert.match(html, /viewport-fit=cover/);
  const rule = css.match(/\.view\s*>\s*\.back:first-child\s*\{([^}]*)\}/);
  assert.ok(rule, 'a rule for a back button that is the first thing on a screen');
  assert.match(rule[1], /margin-top:\s*calc\(.*var\(--safe-t\)/);
  assert.match(css, /--safe-t:\s*env\(safe-area-inset-top/);
});
