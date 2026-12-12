// The editor hooks in app.js and event.html (kept apart from the screens, which are browser code): everything ships
// switched off, nothing is requested while it is off, and the edit routes go through one guard.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const src = fs.readFileSync(path.join(root, 'assets', 'app', 'app.js'), 'utf8');
const eventHtml = fs.readFileSync(path.join(root, 'event.html'), 'utf8');

test('the tournament editor ships switched off, in the app and on the website page', () => {
  assert.match(src, /var EDIT_ON = false;/);
  assert.match(eventHtml, /const OVERRIDES_ON = false;/);
});

test('all four edit routes go through the same guard', () => {
  for (const name of ['editListScreen', 'editNewScreen', 'editFormScreen', 'editCopyScreen']) {
    assert.match(src, new RegExp('function ' + name + '\\([^)]*\\) \\{ return editRoute\\('), name + ' must use editRoute');
  }
  for (const re of [/\[\/\^\\\/app\\\/edit\\\/\?\$\/, editListScreen/, /edit-new.*editNewScreen/, /copy.*editCopyScreen/, /app\\\/edit\\\/\(\[a-z0-9-\]\+\)\\\/\?\$\/, editFormScreen/]) assert.match(src, re);
  assert.ok(src.indexOf('editCopyScreen, \'my\']') < src.indexOf('editFormScreen, \'my\']'), 'the copy address must be tried before the form address');
});

function pick(from, to) { const a = src.indexOf(from), b = src.indexOf(to); assert.ok(a > 0 && b > a, from); return src.slice(a, b); }

test('with the flag off nothing is requested and no editor file is loaded', async () => {
  const calls = [];
  const code = pick('  function editLogic()', '  function refreshEvents()') + '\n return { eventOverrides, editLogic };';
  const env = { EDIT_ON: false, window: {}, document: { createElement() { calls.push('script'); return {}; }, head: { appendChild() { calls.push('append'); } } }, MEMBERS_API: { url: 'u', key: 'k' }, fetch() { calls.push('fetch'); return Promise.resolve({}); }, OVR: null, editLogicLoading: null };
  const { eventOverrides } = new Function('env', 'with (env) { ' + code + ' }')(env);
  assert.strictEqual(await eventOverrides(), null);
  assert.deepStrictEqual(calls, []);
});

test('with the flag off an edit address sends the person Home and loads nothing', () => {
  const code = pick('  function editRoute(call)', '  function editListScreen(') + '\n return editRoute;';
  let went = null, loaded = false;
  const route = new Function('env', 'with (env) { ' + code + ' }')({ EDIT_ON: false, go: (h, r) => { went = [h, r]; return 'home'; }, editModule: () => { loaded = true; return Promise.resolve({}); }, renderToken: 1, view: {} });
  assert.strictEqual(route(() => 'drawn'), 'home'); assert.deepStrictEqual(went, ['/app', true]); assert.strictEqual(loaded, false);
});

test('an edit screen is not drawn if the person went elsewhere while its files were loading, and is drawn if they stayed', async () => {
  const code = pick('  function editRoute(call)', '  function editListScreen(') + '\n return editRoute;';
  let ok; const gate = new Promise((r) => { ok = r; });
  const env = { EDIT_ON: true, go() {}, editModule: () => gate, renderToken: 5, view: { id: 'a' } };
  const route = new Function('env', 'with (env) { ' + code + ' }')(env);
  const shown = []; const p = route((m) => { shown.push(m); return 'drawn'; });
  env.renderToken = 6; ok('module'); await p;
  assert.deepStrictEqual(shown, []);
  const env2 = { EDIT_ON: true, go() {}, editModule: () => Promise.resolve('module'), renderToken: 5, view: { id: 'a' } };
  assert.strictEqual(await new Function('env', 'with (env) { ' + code + ' }')(env2)((m) => 'drawn ' + m), 'drawn module');
});

test('the overrides are laid over the file only when the flag is on, and are read again after a save or a pull to refresh', () => {
  assert.match(src, /var merged = EDIT_ON && ovr && window\.SWDEventEdit \? window\.SWDEventEdit\.mergeOverrides\(d, ovr\) : d;/);
  assert.match(src, /function refreshEvents\(\) \{ OVR = null; EVENTS = null; \}/);
  assert.match(src, /cache = \{\}; EVENTS = null; OVR = null; render\(\)/);
});

test('the website page asks for the editor files only when its flag is on, and falls back to the file if anything fails', () => {
  const a = eventHtml.indexOf('if (OVERRIDES_ON) {'), b = eventHtml.indexOf('const event = data.events.find');
  const block = eventHtml.slice(a, b);
  assert.ok(a > 0 && b > a);
  assert.match(block, /try \{[\s\S]*mergeOverrides[\s\S]*\} catch \(e\)/);
});

test('the editor never reaches for what it must not change: no PayPal, entry list, draw sheet or results words in the screens', () => {
  const ui = fs.readFileSync(path.join(root, 'assets', 'app', 'event-editor.js'), 'utf8').replace('!/^paypal-test/.test(e.id)', '');   // the one allowed mention hides the website's own test page
  for (const word of ['paypal', 'liveScoring', 'pubUrl', 'results-data']) assert.ok(!ui.includes(word), word);
});

test('the editor files use no dangerous page calls', () => {
  for (const f of ['event-editor.js', 'event-editor-logic.js']) {
    const t = fs.readFileSync(path.join(root, 'assets', 'app', f), 'utf8');
    for (const bad of ['eval(', 'document.write', 'new Function', 'outerHTML', 'insertAdjacentHTML']) assert.ok(!t.includes(bad), f + ' uses ' + bad);
  }
});

test('the next free migration number is used and the file is marked not applied', () => {
  const dir = path.join(root, 'member-platform', 'supabase');
  const files = fs.readdirSync(dir).filter((f) => /^\d{4}_/.test(f)).sort();
  assert.ok(files.includes('0021_event_editor.sql'));
  assert.strictEqual(files.filter((f) => f.startsWith('0021_')).length, 1);
  assert.match(fs.readFileSync(path.join(dir, '0021_event_editor.sql'), 'utf8'), /NOT APPLIED/);
});

test('every data attribute in the editor screens starts with data-ee-, so the app\'s own page-wide handlers (such as the bookmark button) never react to them', () => {
  const ui = fs.readFileSync(path.join(root, 'assets', 'app', 'event-editor.js'), 'utf8');
  const bad = (ui.match(/data-[a-z-]+/g) || []).filter((a) => !a.startsWith('data-ee'));
  assert.deepStrictEqual([...new Set(bad)], []);
});

test('the event list is built again when the changes arrive after an earlier request for them timed out', async () => {
  const code = pick('  function loadEvents()', '  function decorateEvent(') + '\n return loadEvents;';
  const file = { events: [{ id: 'a-2027', title: 'A Open', fee: '$50', date: 'May 1, 2027' }] };
  const rows = [{ event_id: 'a-2027', is_new: false, hidden: false, fields: { fee: '$75' } }];
  const env = { EDIT_ON: true, EVENTS: null, CLUBS_LIST: null, CLUB_ALIASES: null, Logic: { aliasMapFrom: () => ({}) }, window: { SWDEventEdit: require('../assets/app/event-editor-logic.js') },
    getJSON: (u) => Promise.resolve(u === '/events-data.json' ? file : { clubs: [] }), eventLinks: () => Promise.resolve(null), applyEventLinks() {},
    eventOverrides: () => Promise.resolve(env.next), decorateEvent: (e) => ({ e, id: e.id, dates: null }) };
  const loadEvents = new Function('env', 'with (env) { ' + code + ' }')(env);
  env.next = null;
  const first = await loadEvents(); assert.strictEqual(first[0].e.fee, '$50', 'the first request timed out: the file as it is');
  env.next = rows;
  const second = await loadEvents(); assert.strictEqual(second[0].e.fee, '$75', 'the changes arrived later: members see them, not the cached file-only list');
  assert.strictEqual(await loadEvents(), second, 'the same changes again: the built list is reused');
  env.next = null; assert.strictEqual((await loadEvents())[0].e.fee, '$50');
});
