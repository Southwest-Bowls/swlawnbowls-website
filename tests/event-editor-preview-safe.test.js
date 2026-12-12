// The local preview server writes a page that contains the "to" address from the link. These tests check that nothing
// from the link can break out of the script or send the browser somewhere else (the CodeQL finding on PR 43).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { safeLocalPath, scriptLiteral, goPage, FALLBACK } = require('../scripts/event-editor-preview-safe.cjs');

test('only plain paths on this server are accepted', () => {
  for (const ok of ['/app/edit', '/app/edit/womens-ca-bears-2026?old=1', '/event?id=a-b_c.d', '/app/my#top']) assert.strictEqual(safeLocalPath(ok), ok);
  for (const bad of ['//evil.example', 'https://evil.example', 'javascript:alert(1)', '/\\evil.example', '/a"b', "/a'b", '/a<b', '/a b', '/a\nb', '', null, undefined, 42, '/' + 'a'.repeat(300)])
    assert.strictEqual(safeLocalPath(bad), FALLBACK, String(bad));
});

test('a value cannot close the script or start a tag', () => {
  const evil = '</script><img src=x onerror=alert(1)>\u2028&';
  const lit = scriptLiteral(evil);
  assert.ok(!/[<>&\u2028\u2029]/.test(lit), 'no raw < > & or line separator is left');
  assert.strictEqual(JSON.parse(lit), evil, 'it still means the same text to the script');
});

test('the page for /preview/go keeps hostile input out of the page', () => {
  const page = goPage('{"access":"</script><b>x"}', '/app/edit"></SCRIPT><Script>alert(1)</script>');
  assert.strictEqual(goPage('{}', '/app/edit"></SCRIPT><Script>alert(1)</script>').toLowerCase().split('<script').length - 1, 1, 'an upper-case tag in the address is refused too');
  const low = page.toLowerCase();   // compare in lower case so SCRIPT or Script tags cannot slip past
  assert.ok(!low.includes('<script>alert')); assert.ok(!low.includes('</script><b>'));
  assert.strictEqual(low.split('<script>').length - 1, 1); assert.strictEqual(low.split('</script>').length - 1, 1);
  assert.ok(page.includes('location.replace("' + FALLBACK + '")'), 'an unsafe address falls back to My SWD');
  assert.ok(goPage('{}', '/app/edit').includes('location.replace("/app/edit")'));
});

test('the preview server uses the safe page and keeps file reads inside its folder', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'event-editor-preview.mjs'), 'utf8');
  assert.match(src, /goPage\(s, to\)/); assert.ok(!/location\.replace\(\$\{/.test(src), 'no address is written into the page by hand');
  assert.match(src, /startsWith\(ROOT \+ path\.sep\)/);
});
