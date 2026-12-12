// The score-entry hooks in app.js (kept apart from the screens, which are browser code): the flag is off, every score
// route goes through one guard, and that guard does nothing when the person has already moved to another screen.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const src = fs.readFileSync(path.join(__dirname, '..', 'assets', 'app', 'app.js'), 'utf8');

test('skip score entry ships switched off', () => {
  assert.match(src, /var SCORE_ON = false;/);
});

test('all three score routes go through the same guard', () => {
  for (const name of ['scoreScreen', 'scoreCodeScreen', 'scoreBoardScreen']) {
    const m = new RegExp('function ' + name + '\\([^)]*\\) \\{ return scoreRoute\\(').exec(src);
    assert.ok(m, name + ' must use scoreRoute');
  }
});

// Run the real scoreRoute from app.js with stand-ins for what it reads
function guard(env) {
  const a = src.indexOf('  function scoreRoute(call)'), b = src.indexOf('  function scoreScreen(');
  assert.ok(a > 0 && b > a);
  return new Function('env', 'with (env) { ' + src.slice(a, b) + '\n return scoreRoute; }')(env);
}
function later() { let ok; const p = new Promise((r) => { ok = r; }); return { p, ok }; }

test('a score screen is not drawn if the person went elsewhere while its files were loading', async () => {
  const gate = later(), shown = [];
  const env = { SCORE_ON: true, renderToken: 5, view: { id: 'score view' }, go: () => 'home', scoreModule: () => gate.p };
  const route = guard(env);
  const result = route((m) => { shown.push(m); return 'drawn'; });
  env.renderToken = 6; env.view = { id: 'events view' };   // the person tapped something else
  gate.ok('module');
  await result;
  assert.deepStrictEqual(shown, [], 'the screen must not be drawn over the new one');
});

test('a score screen is drawn when the person stays', async () => {
  const gate = later(), shown = [];
  const env = { SCORE_ON: true, renderToken: 5, view: { id: 'v' }, go: () => 'home', scoreModule: () => gate.p };
  const result = guard(env)((m) => { shown.push(m); return 'drawn'; });
  gate.ok('module');
  assert.strictEqual(await result, 'drawn');
  assert.deepStrictEqual(shown, ['module']);
});

test('with the flag off the guard sends the person Home and loads nothing', () => {
  let loaded = false;
  const env = { SCORE_ON: false, renderToken: 1, view: {}, go: (to, replace) => to + replace, scoreModule: () => { loaded = true; return Promise.resolve(); } };
  assert.strictEqual(guard(env)(() => {}), '/apptrue');
  assert.strictEqual(loaded, false);
});

test('the local preview server never sends error details to the browser', () => {
  const preview = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'score-entry-preview.mjs'), 'utf8');
  assert.doesNotMatch(preview, /res\.end\([^)]*(\.stack|\be\b(?!\w))/, 'no stack or error object in a response');
  assert.ok(preview.includes("res.writeHead(500, { 'content-type': 'text/plain' }); res.end('Something went wrong in the preview server.');"), 'the 500 handler answers with a fixed message');
});
