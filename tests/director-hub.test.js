// The Director tools home: the switch ships off, only directors get in, tournaments are ordered sensibly, the buttons follow
// the switches of the tools they link to, no button leads to a screen that would send the person home, and the old separate
// director cards on My SWD are replaced by the one card. Made-up dates and a fixed clock; no network.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const D = require('../assets/app/director-logic.js');

const root = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8');
const app = read('assets', 'app', 'app.js');
const ESC = new Function(app.slice(app.indexOf('  function esc(s) {'), app.indexOf('  function safeUrl(')) + '; return esc;')();
const flush = async () => { for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r)); };

/* ---------- the switch ---------- */
test('the Director tools home ships switched off', () => {
  assert.match(app, /var DIRECTOR_ON = false;/);
});

test('the other switches are untouched and still ship off', () => {
  for (const f of ['SCORE_ON', 'ENTRY_ON', 'EDIT_ON']) assert.match(app, new RegExp('var ' + f + ' = false;'));
});

test('the service worker version was bumped to at least 188', () => {
  assert.ok(Number(/const VERSION = 'swd-v(\d+)';/.exec(read('sw.js'))[1]) >= 188);
});

test('director.js and director-logic.js parse', () => {
  for (const f of ['director.js', 'director-logic.js']) new Function(read('assets', 'app', f));
});

/* ---------- the director check and the guard, run from the real app.js ---------- */
function region() {
  // Everything except the file loader and the host (those touch the page, so the test supplies stand-ins for them)
  const a = app.indexOf('  var dirCache = null;'), m = app.indexOf('  var directorLoading = null;'), n = app.indexOf('  // The one guard for both director addresses'), b = app.indexOf('  // END DIRECTOR TOOLS');
  assert.ok(a > 0 && m > a && n > m && b > n);
  return app.slice(a, m) + app.slice(n, b);
}
function build(env) {
  return new Function('env', 'with (env) { ' + region() + '\n return { isDirector, directorRoute, directorCard, directorRow }; }')(env);
}
const jwt = (sub) => 'h.' + Buffer.from(JSON.stringify({ sub })).toString('base64url') + '.s';
function world(over) {
  const calls = { rpc: [], go: [], module: 0, stored: [] };
  const env = Object.assign({
    DIRECTOR_ON: true, ENTRY_ON: true, SCORE_ON: true, EDIT_ON: true, renderToken: 1, view: { id: 'v' },
    memberSession: () => ({ access: jwt('person-1') }), atob: (s) => Buffer.from(s, 'base64').toString('binary'),
    memberRpc: (fn) => { calls.rpc.push(fn); return Promise.resolve(env.answer === undefined ? true : env.answer); },
    go: (h, r) => { calls.go.push([h, r]); return 'went'; }, store: (k, v) => { calls.stored.push([k, v]); }, location: { pathname: '/app/director/a-2027', search: '' },
    directorModule: () => { calls.module++; return Promise.resolve({ hubScreen: () => 'hub', eventScreen: (h, p, id) => 'event ' + id }); },
    directorHost: () => ({}), backLink: () => '[back]', errorState: () => '[error]', icon: () => '', esc: ESC, loadEvents: () => Promise.resolve([]), state() {}, setTitle() {}, todayISO: () => '2027-03-01'
  }, over);
  return { env, calls, api: build(env) };
}

test('a person who is not a director is sent home, and nothing of the hub is downloaded', async () => {
  const w = world({ answer: false });
  let drawn = false;
  await w.api.directorRoute(() => { drawn = true; });
  assert.deepStrictEqual(w.calls.go, [['/app', true]]);
  assert.strictEqual(w.calls.module, 0);
  assert.strictEqual(drawn, false);
});

test('a signed-out person goes to the sign-in screen and comes back to the address they opened, with no request and nothing downloaded', async () => {
  for (const where of ['/app/director', '/app/director/a-2027']) {
    const w = world({ memberSession: () => null, location: { pathname: where, search: '' } });
    let drawn = false;
    await w.api.directorRoute(() => { drawn = true; });
    assert.deepStrictEqual(w.calls.go, [['/app/signin', true]]);
    assert.deepStrictEqual(w.calls.stored, [['afterSignIn', where]], 'the same note the entry screens leave');
    assert.deepStrictEqual(w.calls.rpc, []);
    assert.strictEqual(w.calls.module, 0);
    assert.strictEqual(drawn, false);
  }
});

test('a signed-in person who is not a director goes Home and no sign-in note is left behind', async () => {
  const w = world({ answer: false });
  await w.api.directorRoute(() => 'x');
  assert.deepStrictEqual(w.calls.go, [['/app', true]]);
  assert.deepStrictEqual(w.calls.stored, []);
});

test('the sign-in screen sends people back to the saved address, the same way the entry screens rely on', () => {
  assert.match(app, /var back = store\('afterSignIn'\) \|\| '\/app\/my';/);
  assert.match(read('assets', 'app', 'entry.js'), /host\.store\('afterSignIn', root\.location\.pathname/);
});

test('with the switch off the person is sent home and nothing is asked or loaded', async () => {
  const w = world({ DIRECTOR_ON: false });
  await w.api.directorRoute(() => 'x');
  assert.deepStrictEqual(w.calls.go, [['/app', true]]);
  assert.deepStrictEqual(w.calls.rpc, []);
  assert.deepStrictEqual(w.calls.stored, []);
  assert.strictEqual(w.calls.module, 0);
  assert.strictEqual(await w.api.isDirector(), false);
});

test('a director gets the screen', async () => {
  const w = world({});
  assert.strictEqual(await w.api.directorRoute((m) => m.eventScreen({}, null, 'abc')), 'event abc');
  assert.deepStrictEqual(w.calls.go, []);
  assert.deepStrictEqual(w.calls.rpc, ['is_link_admin']);
});

test('both director addresses use the same guard', () => {
  assert.match(app, /function directorHubScreen\(\) \{ return directorRoute\(/);
  assert.match(app, /function directorEventScreen\(params, id\) \{ return directorRoute\(/);
});

test('if the person moved on while the answer arrived, nothing is drawn and nobody is sent anywhere', async () => {
  let release; const gate = new Promise((r) => { release = r; });
  const w = world({ memberRpc: () => gate });
  let drawn = false;
  const p = w.api.directorRoute(() => { drawn = true; });
  w.env.renderToken = 2; w.env.view = { id: 'other' };
  release(true); await p;
  assert.strictEqual(drawn, false);
  assert.deepStrictEqual(w.calls.go, []);
  assert.strictEqual(w.calls.module, 0);
});

test('the answer is asked once for the session, not on every screen', async () => {
  const w = world({});
  await w.api.isDirector(); await w.api.isDirector(); await w.api.directorRoute(() => 1);
  assert.strictEqual(w.calls.rpc.length, 1);
});

test('a different person signing in on the same phone is asked again', async () => {
  const w = world({});
  await w.api.isDirector();
  w.env.memberSession = () => ({ access: jwt('person-2') });
  w.env.answer = false;
  assert.strictEqual(await w.api.isDirector(), false);
  assert.strictEqual(w.calls.rpc.length, 2);
});

test('a check that could not be made is not kept, and the person sees a try-again message instead of being sent home', async () => {
  let n = 0;
  const html = [];
  const view = { set innerHTML(v) { html.push(v); }, get innerHTML() { return ''; } };
  const w = world({ view, memberRpc: () => (++n === 1 ? Promise.reject(new Error('offline')) : Promise.resolve(true)) });
  await w.api.directorRoute(() => 'x');
  assert.deepStrictEqual(w.calls.go, []);
  assert.ok(html.join('').includes('[error]'));
  assert.strictEqual(await w.api.isDirector(), true, 'asked again, not stuck on the failure');
});

test('an answer other than exactly true is not a director', async () => {
  for (const a of [false, null, 'true', 1, {}]) {
    const w = world({ answer: a });
    assert.strictEqual(await w.api.isDirector(), false, JSON.stringify(a));
  }
});

/* ---------- My SWD ---------- */
function cardWorld(over) {
  const w = world(over), el = { innerHTML: '' }, row = { innerHTML: '' };
  const root = w.env.view;
  root.querySelector = (sel) => (sel === '#director-card' ? el : sel === '#dir-row' ? row : null);
  return { w, el, row, root };
}

test('a director sees one prominent card linking to the hub', async () => {
  const c = cardWorld({});
  c.w.api.directorCard(c.root); await flush();
  assert.match(c.el.innerHTML, /href="\/app\/director"/);
  assert.match(c.el.innerHTML, /Director tools/);
  assert.strictEqual((c.el.innerHTML.match(/<a /g) || []).length, 1);
});

test('a person who is not a director, a signed-out person and the switch off all see no card', async () => {
  for (const over of [{ answer: false }, { memberSession: () => null }, { DIRECTOR_ON: false }]) {
    const c = cardWorld(over);
    c.w.api.directorCard(c.root); await flush();
    assert.strictEqual(c.el.innerHTML, '');
  }
});

test('the card is not drawn if the person left My SWD while the answer was on its way', async () => {
  const c = cardWorld({});
  c.w.api.directorCard(c.root); c.w.env.view = { id: 'elsewhere' }; await flush();
  assert.strictEqual(c.el.innerHTML, '');
});

test('My SWD puts the card at the top of the director area, and the hidden five-tap block steps aside only when the hub is on', () => {
  const a = app.indexOf('<div id="my-res"></div>');
  const html = app.slice(a, a + 300);
  assert.ok(html.indexOf('id="director-card"') < html.indexOf('id="run-entry"'));
  assert.ok(html.indexOf('id="director-card"') < html.indexOf('id="score-entry"'));
  assert.ok(html.indexOf('id="director-card"') < html.indexOf('id="edit-entry"'));
  assert.match(app, /if \(!nm \|\| !memberSession\(\) \|\| DIRECTOR_ON\) return;/);
});

test('with the hub off the five-tap block still works as before; with it on it draws nothing', async () => {
  const a = app.indexOf('  function runEntry(root) {'), b = app.indexOf('  function mySwd(');
  const el = { innerHTML: '' }, view = { querySelector: () => el };
  const calls = [];
  const make = (on) => new Function('env', 'with (env) { ' + app.slice(a, b) + '\n return runEntry; }')({ DIRECTOR_ON: on, store: () => true, memberSession: () => ({}), memberRpc: (f) => { calls.push(f); return Promise.resolve(true); }, view });
  make(false)(view); await flush();
  assert.deepStrictEqual(calls, ['is_link_admin']);
  assert.match(el.innerHTML, /womens-vet-novice-pairs-2026/);
  el.innerHTML = ''; calls.length = 0;
  make(true)(view); await flush();
  assert.deepStrictEqual(calls, []);
  assert.strictEqual(el.innerHTML, '');
});

test('the three module hosts say whether the hub is on', () => {
  for (const h of ['scoreHost', 'entryHost', 'editHost']) assert.match(app, new RegExp('function ' + h + '\\(\\) \\{\\s*return \\{ directorHub: DIRECTOR_ON,'));
});

// The three director cards, run from the real screen files with the hub on and off
function loadModule(file, extra) {
  const ctx = Object.assign({ console, Promise, Array, JSON, Number, String, Object, Date, Error, RegExp, Math, setTimeout, encodeURIComponent,
    atob: (s) => Buffer.from(s, 'base64').toString('binary'), document: { createElement: () => ({}), head: { appendChild() {} }, querySelector: () => null },
    location: { pathname: '/app/my', origin: 'http://x' }, window: { scrollTo() {} } }, extra);
  vm.createContext(ctx);
  vm.runInContext(read('assets', 'app', file), ctx);
  return ctx;
}
function myHost(hub) {
  const rootEl = {};
  return { directorHub: hub, view: rootEl, esc: ESC, icon: () => '', backLink: () => '[back]', state: (k, t) => '[' + t + ']', setTitle() {}, memberSession: () => ({ access: 'x' }),
    freshToken: () => Promise.resolve('tok'), memberRpc: () => Promise.resolve(true), restReq: () => Promise.resolve([]), todayISO: () => '2027-03-01', eventPhase: () => 'upcoming',
    getJSON: () => Promise.resolve({ events: [{ id: 'a-2027', title: 'A Open', inAppEntry: true }] }), loadEvents: () => Promise.resolve([{ id: 'a-2027', e: { inAppEntry: true }, short: 'A Open' }]),
    token: () => 1, go() {}, store: () => null, toast() {} };
}

test('score card: a director with the hub on loses the board links, and a skip keeps Enter scores', async () => {
  const S = loadModule('score-entry.js', { SWDScoreLogic: require('../assets/app/score-logic.js') }).SWDScoreUI;
  for (const hub of [false, true]) {
    const host = myHost(hub), el = { innerHTML: '' };
    host.restReq = (m, p) => Promise.resolve(/score_events\?open/.test(p) ? [{ event_id: 'a-2027', games: 3 }] : []);
    await S.mySection(host, el); await flush();
    assert.match(el.innerHTML, /Enter scores/, 'every signed-in skip keeps this');
    assert.strictEqual(/Score board|Open the board|Director: set up/.test(el.innerHTML), !hub, 'board links: ' + (hub ? 'gone' : 'still there'));
  }
});

test('editor card: shown to a director with the hub off, gone with the hub on', async () => {
  const E = loadModule('event-editor.js', { SWDEventEdit: require('../assets/app/event-editor-logic.js') }).SWDEventEditUI;
  for (const hub of [false, true]) {
    const el = { innerHTML: '' };
    await E.mySection(myHost(hub), el); await flush();
    assert.strictEqual(/Tournament editor/.test(el.innerHTML), !hub);
  }
});

test('entries card: a director with the hub on loses the entries-list link', async () => {
  const U = loadModule('entry.js', { SWDEntryLogic: require('../assets/app/entry-logic.js') }).SWDEntryUI;
  for (const hub of [false, true]) {
    const host = myHost(hub), el = { innerHTML: '' };
    await U.mySection(host, el); await flush();
    assert.strictEqual(/Entries lists for directors/.test(el.innerHTML), !hub, 'hub ' + hub);
  }
});

test('the My entries screen points a director to the hub instead of listing the entries lists', () => {
  const t = read('assets', 'app', 'entry.js');
  assert.match(t, /host\.directorHub \? '<section class="block"><h2>For directors<\/h2><p><a class="btn btn--wide" href="\/app\/director">/);
});

/* ---------- the public tournament page ---------- */
test('a director sees a small row on the tournament page, others see nothing, and it costs no extra request once the answer is kept', async () => {
  const c = cardWorld({});
  c.w.api.directorRow(c.root, 'a-2027'); await flush();
  assert.match(c.row.innerHTML, /href="\/app\/director\/a-2027"/);
  assert.match(c.row.innerHTML, /Director tools for this tournament/);
  c.w.api.directorRow(c.root, 'b-2027'); await flush();
  assert.strictEqual(c.w.calls.rpc.length, 1, 'one check for the session');
  for (const over of [{ answer: false }, { memberSession: () => null }, { DIRECTOR_ON: false }]) {
    const x = cardWorld(over);
    x.w.api.directorRow(x.root, 'a-2027'); await flush();
    assert.strictEqual(x.row.innerHTML, '');
  }
});

test('a signed-out visitor to a tournament page triggers no request at all', async () => {
  const c = cardWorld({ memberSession: () => null });
  c.w.api.directorRow(c.root, 'a-2027'); await flush();
  assert.deepStrictEqual(c.w.calls.rpc, []);
});

test('the tournament page leaves room for the row and asks for it after drawing', () => {
  assert.match(app, /<div id="dir-row"><\/div>/);
  assert.match(app, /directorRow\(root, x\.id\);/);
});

/* ---------- the routes ---------- */
function routes() {
  const a = app.indexOf('  var ROUTES = ['), b = app.indexOf('  var scrollMemory');
  return [...app.slice(a, b).matchAll(/\[(\/\^.*?\$\/), (\w+), '(\w+)'\]/g)].map((m) => ({ re: new Function('return ' + m[1])(), fn: m[2] }));
}
const firstRoute = (r, href) => r.find((x) => x.re.test(href));

test('the two director routes are in the router and come before the catch-all pages', () => {
  const r = routes();
  assert.strictEqual(firstRoute(r, '/app/director').fn, 'directorHubScreen');
  assert.strictEqual(firstRoute(r, '/app/director/').fn, 'directorHubScreen');
  assert.strictEqual(firstRoute(r, '/app/director/womens-pairs-2027').fn, 'directorEventScreen');
  assert.notStrictEqual(firstRoute(r, '/app/director/UPPER') && firstRoute(r, '/app/director/UPPER').fn, 'directorEventScreen', 'ids are lower case');
});

/* ---------- the order of the tournaments ---------- */
const ev = (id, date, extra) => ({ id, e: Object.assign({ id, title: id }, extra), dates: date && { start: date[0], end: date[1] || date[0] }, short: id });
const TODAY = '2027-03-10';
const SAMPLE = [
  ev('far-2027', ['2027-09-01']), ev('soon-2027', ['2027-03-20']), ev('later-2027', ['2027-04-02']), ev('exactly-14', ['2027-03-24']), ev('day-15', ['2027-03-25']),
  ev('last-week-2027', ['2027-03-05']), ev('exactly-7-ago', ['2027-03-03']), ev('day-8-ago', ['2027-03-02']), ev('old-2026', ['2026-05-02']), ev('older-2025', ['2025-05-02']),
  ev('undated', null), ev('postponed-2027', ['2027-03-12'], { status: 'postponed' })
];
const ids = (l) => l.map((x) => x.id);

test('this week holds the next 14 days and the last 7 days, in date order; later ones are Coming up; older ones are Past', () => {
  const g = D.groupTournaments(SAMPLE, TODAY);
  assert.strictEqual(g.topTitle, 'This week');
  assert.deepStrictEqual(ids(g.top), ['exactly-7-ago', 'last-week-2027', 'soon-2027', 'exactly-14']);
  assert.deepStrictEqual(ids(g.coming), ['day-15', 'later-2027', 'far-2027', 'postponed-2027', 'undated']);
  assert.deepStrictEqual(ids(g.past), ['day-8-ago', 'old-2026', 'older-2025']);
});

test('when a tournament is on today the top group is called Today and that tournament comes first', () => {
  const list = SAMPLE.concat([ev('on-now', ['2027-03-09', '2027-03-11']), ev('one-day', ['2027-03-10'])]);
  const g = D.groupTournaments(list, TODAY);
  assert.strictEqual(g.topTitle, 'Today');
  assert.deepStrictEqual(ids(g.top).slice(0, 2), ['on-now', 'one-day']);
  assert.strictEqual(D.groupTournaments(list, '2027-03-11').topTitle, 'Today', 'the last day of a range still counts');
  assert.strictEqual(D.groupTournaments(list, '2027-03-12').topTitle, 'This week', 'the day after, it is last week');
});

test('every tournament lands in exactly one group, and an empty list is fine', () => {
  const g = D.groupTournaments(SAMPLE, TODAY);
  assert.strictEqual(g.top.length + g.coming.length + g.past.length, SAMPLE.length);
  assert.deepStrictEqual(D.groupTournaments([], TODAY), { topTitle: 'This week', top: [], coming: [], past: [] });
  assert.deepStrictEqual(D.groupTournaments(null, TODAY).top, []);
});

test('a bad date range does not break the order', () => {
  const g = D.groupTournaments([ev('bad', ['soon']), ev('ok', ['2027-03-12'])], TODAY);
  assert.deepStrictEqual(ids(g.top), ['ok']);
  assert.deepStrictEqual(ids(g.coming), ['bad']);
});

test('the words on a card follow the clock', () => {
  const w = (d) => D.whenWords(ev('x', d), TODAY);
  assert.strictEqual(w(['2027-03-10']), 'On today');
  assert.strictEqual(w(['2027-03-09', '2027-03-11']), 'On today');
  assert.strictEqual(w(['2027-03-11']), 'Tomorrow');
  assert.strictEqual(w(['2027-03-15']), 'In 5 days');
  assert.strictEqual(w(['2027-03-09']), 'Ended yesterday');
  assert.strictEqual(w(['2027-03-05']), 'Ended 5 days ago');
  assert.strictEqual(w(null), 'Date to come');
  assert.strictEqual(D.whenWords(ev('p', ['2027-03-12'], { status: 'postponed' }), TODAY), 'New date to come');
});

/* ---------- the buttons ---------- */
const FULL = ev('full-2027', ['2027-03-12'], { inAppEntry: true, liveScoring: { pubUrl: 'https://example.test/sheet' } });
const PLAIN = ev('plain-2027', ['2027-03-12'], { liveScoring: { pubUrl: '' } });
const RUN = ev('womens-vet-novice-pairs-2026', ['2027-03-12']);
const keys = (x, flags) => D.toolsFor(x, flags).map((t) => t.key);
const ALL = { entry: true, score: true, edit: true }, NONE = { entry: false, score: false, edit: false };

test('each button appears only when its switch is on and the tournament supports it', () => {
  assert.deepStrictEqual(keys(FULL, ALL), ['entries', 'scores', 'edit']);
  assert.deepStrictEqual(keys(FULL, { entry: true }), ['entries']);
  assert.deepStrictEqual(keys(FULL, { score: true }), ['scores']);
  assert.deepStrictEqual(keys(FULL, { edit: true }), ['edit']);
  assert.deepStrictEqual(keys(FULL, NONE), []);
  assert.deepStrictEqual(keys(FULL, undefined), []);
  assert.deepStrictEqual(keys(FULL, { entry: 'yes', score: 1, edit: 'true' }), [], 'only a real true switches a tool on');
});

test('entries need inAppEntry; scores and edit need only their switch, whatever the tournament data says', () => {
  assert.deepStrictEqual(keys(PLAIN, ALL), ['scores', 'edit']);
  assert.deepStrictEqual(keys(ev('bare', ['2027-03-12']), { score: true }), ['scores'], 'no liveScoring in the data at all');
  assert.deepStrictEqual(keys(ev('e', ['2027-03-12'], { liveScoring: { sheets: [] } }), { score: true }), ['scores']);
  assert.deepStrictEqual(keys(ev('bare', ['2027-03-12']), { entry: true, edit: true }), ['edit'], 'with the scores switch off there is no board button');
  assert.deepStrictEqual(keys(ev('t', ['2027-03-12'], { inAppEntry: 'true' }), ALL), ['scores', 'edit'], 'only a real true counts for entries');
});

test('the Scores board line says the director sets up the board first', () => {
  const t = D.toolsFor(ev('bare', ['2027-03-12']), { score: true })[0];
  assert.match(t.line, /^Set up the board first/);
});

test('Run this event appears only for tournaments the run feature exists for, whatever the switches say', () => {
  assert.deepStrictEqual(keys(RUN, NONE), ['run']);
  assert.deepStrictEqual(keys(ev('other-2027', ['2027-03-12'], { runInApp: true }), NONE), ['run']);
  assert.deepStrictEqual(keys(ev('other-2027', ['2027-03-12'], { runInApp: 'yes' }), NONE), []);
  assert.deepStrictEqual(keys(PLAIN, NONE), []);
});

test('every button has a label and one short line of help, and the public page is always offered', () => {
  for (const t of D.toolsFor(ev(D.RUN_EVENT_IDS[0], ['2027-03-12'], { inAppEntry: true, liveScoring: { gated: true } }), ALL).concat([D.publicLink(FULL)])) {
    assert.ok(t.label && t.line && t.href.startsWith('/app/'), t.key);
    assert.ok(t.line.length <= 80, t.key + ' line is short');
  }
  assert.strictEqual(D.publicLink(FULL).href, '/app/events/full-2027');
});

test('the global actions appear only when the editor is on', () => {
  assert.deepStrictEqual(D.globalActions(ALL).map((t) => [t.label, t.href]), [['Start next year’s tournament as a copy', '/app/edit'], ['Add a new tournament', '/app/edit-new']]);
  for (const f of [NONE, { entry: true, score: true }, undefined, { edit: 'yes' }]) assert.deepStrictEqual(D.globalActions(f), []);
});

/* ---------- no link to a dead screen ---------- */
// The switch each screen function checks before it shows anything (otherwise it sends the person Home).
const NEEDS = { scoreBoardScreen: 'score', scoreScreen: 'score', scoreCodeScreen: 'score', entriesDirectorScreen: 'entry', entriesListScreen: 'entry', entryDetailScreen: 'entry',
  editListScreen: 'edit', editNewScreen: 'edit', editFormScreen: 'edit', editCopyScreen: 'edit' };
test('the screens named in that table really use the guards for those switches', () => {
  for (const [fn, flag] of Object.entries(NEEDS)) {
    const guard = { score: 'scoreRoute', entry: 'entryRoute', edit: 'editRoute' }[flag];
    assert.match(app, new RegExp('function ' + fn + '\\([^)]*\\) \\{ return ' + guard + '\\('), fn);
  }
  assert.match(app, /function scoreRoute\(call\) \{\s*if \(!SCORE_ON\) return go\('\/app', true\);/);
  assert.match(app, /function entryRoute\(call\) \{\s*if \(!ENTRY_ON\) return go\('\/app', true\);/);
  assert.match(app, /function editRoute\(call\) \{\s*if \(!EDIT_ON\) return go\('\/app', true\);/);
});

test('every link the hub can show opens a screen that is switched on for that combination of switches', () => {
  const r = routes();
  const combos = [];
  for (let m = 0; m < 8; m++) combos.push({ entry: !!(m & 1), score: !!(m & 2), edit: !!(m & 4) });
  const events = [FULL, PLAIN, RUN, ev('x', null)];
  let checked = 0;
  for (const flags of combos) {
    const links = D.globalActions(flags).concat(...events.map((x) => D.toolsFor(x, flags).concat([D.publicLink(x)])));
    for (const t of links) {
      const hit = firstRoute(r, t.href);
      assert.ok(hit, 'no route for ' + t.href);
      const need = NEEDS[hit.fn];
      assert.ok(!need || flags[need] === true, t.href + ' needs the ' + need + ' switch, which is off');
      checked++;
    }
  }
  assert.ok(checked > 50);
});

test('the links in the hub are built only from encoded ids', () => {
  const t = D.toolsFor(ev('a b&c', ['2027-03-12'], { inAppEntry: true }), ALL);
  for (const x of t) assert.ok(!/[ &"<>]/.test(x.href), x.href);
});

/* ---------- the screens ---------- */
function ui() { return loadModule('director.js', { SWDDirectorLogic: D }).SWDDirectorUI; }
function screenHost(events, flags) {
  const rootEl = { innerHTML: '' };
  return { rootEl, host: { view: rootEl, esc: ESC, icon: () => '<i></i>', backLink: (h) => '[back ' + h + ']', setTitle() {}, token: () => 1, todayISO: () => TODAY,
    loadEvents: () => Promise.resolve(events), flags } };
}
const EVIL = '"><img src=x onerror=alert(1)>';

test('the hub shows the groups in order, folds the past away, and offers the global actions when the editor is on', async () => {
  const s = screenHost(SAMPLE, ALL);
  await ui().hubScreen(s.host);
  const h = s.rootEl.innerHTML;
  assert.ok(h.indexOf('This week') < h.indexOf('Coming up') && h.indexOf('Coming up') < h.indexOf('Past tournaments (3)'));
  assert.match(h, /<details class="dr-past"><summary>Past tournaments \(3\)/);
  assert.ok(h.indexOf('Past tournaments') < h.indexOf('Add a new tournament'));
  assert.match(h, /href="\/app\/director\/soon-2027"/);
  assert.match(h, /href="\/app\/edit"[^>]*>Start next year’s tournament as a copy/);
  assert.match(h, /href="\/app\/edit-new"[^>]*>Add a new tournament/);
});

test('the hub offers no global actions when the editor is off, and says so plainly when there are no tournaments', async () => {
  const s = screenHost([], NONE);
  await ui().hubScreen(s.host);
  assert.ok(!/Add a new tournament|Start next year/.test(s.rootEl.innerHTML));
  assert.match(s.rootEl.innerHTML, /There are no tournaments to show yet/);
});

test('a tournament screen shows name, date and place, the buttons that are on with a line each, and the public page', async () => {
  const x = ev('full-2027', ['2027-03-12'], { title: '2027 Full Open', date: 'Friday, March 12, 2027', inAppEntry: true, liveScoring: { gated: true } });
  x.club = 'Test Bowls Club';
  const s = screenHost([x], ALL);
  await ui().eventScreen(s.host, new URLSearchParams(''), 'full-2027');
  const h = s.rootEl.innerHTML;
  assert.match(h, /2027 Full Open/); assert.match(h, /Friday, March 12, 2027/); assert.match(h, /Test Bowls Club/);
  for (const [label, href] of [['Entries and payments', '/app/entries/for/full-2027'], ['Scores board', '/app/score/full-2027/board'], ['Edit this tournament', '/app/edit/full-2027'], ['See the public page', '/app/events/full-2027']]) {
    assert.ok(h.includes('href="' + href + '"'), href);
    assert.ok(h.includes('>' + label + '<'), label);
  }
  assert.ok(!h.includes('Run this event') && !h.includes('No director tools are switched on'));
  assert.strictEqual((h.match(/class="dr-line"/g) || []).length, 4, 'one line beside every button');
});

test('with nothing switched on the tournament screen says so plainly, and still offers the public page', async () => {
  const s = screenHost([ev('plain-2027', ['2027-03-12'], { title: 'Plain Open', liveScoring: { pubUrl: '' } })], NONE);
  await ui().eventScreen(s.host, new URLSearchParams(''), 'plain-2027');
  const h = s.rootEl.innerHTML;
  assert.match(h, /No director tools are switched on for this tournament yet/);
  assert.ok(!/\/app\/entries\/for|\/board|\/app\/edit|\/app\/run/.test(h));
  assert.match(h, /href="\/app\/events\/plain-2027"/);
});

test('a tournament that does not exist gets a plain message and a way back', async () => {
  const s = screenHost(SAMPLE, ALL);
  await ui().eventScreen(s.host, new URLSearchParams(''), 'nope-2027');
  assert.match(s.rootEl.innerHTML, /couldn’t find that tournament/);
  assert.match(s.rootEl.innerHTML, /href="\/app\/director"/);
});

test('everything drawn from tournament data is escaped', async () => {
  const x = ev('evil-2027', ['2027-03-12'], { title: EVIL, date: EVIL, inAppEntry: true }); x.short = EVIL; x.club = EVIL;
  for (const screen of ['hub', 'event']) {
    const s = screenHost([x], ALL);
    if (screen === 'hub') await ui().hubScreen(s.host); else await ui().eventScreen(s.host, new URLSearchParams(''), 'evil-2027');
    assert.ok(!s.rootEl.innerHTML.includes('<img'), screen);
    assert.ok(s.rootEl.innerHTML.includes('&lt;img'), screen);
  }
});

test('if the person moved on while the tournaments loaded, nothing is drawn over the new screen', async () => {
  let release; const gate = new Promise((r) => { release = r; });
  const s = screenHost(SAMPLE, ALL); let token = 1; s.host.token = () => token; s.host.loadEvents = () => gate;
  const p = ui().hubScreen(s.host);
  const before = s.rootEl.innerHTML; token = 2; release(SAMPLE); await p;
  assert.strictEqual(s.rootEl.innerHTML, before);
});

test('the hub files use no dangerous page calls and are only loaded on demand', () => {
  for (const f of ['director.js', 'director-logic.js']) {
    const t = read('assets', 'app', f);
    for (const bad of ['eval(', 'document.write', 'new Function', 'outerHTML', 'insertAdjacentHTML']) assert.ok(!t.includes(bad), f + ' uses ' + bad);
  }
  assert.ok(!/director(-logic)?\.js/.test(read('app.html')), 'not in the page itself');
  const sw = read('sw.js');
  assert.ok(!/director/.test(sw.slice(sw.indexOf('const PRECACHE = ['), sw.indexOf('const PRECACHE_MEDIA'))), 'not precached: the app code is always fetched fresh');
});

/* ---------- the preview ---------- */
test('the local preview forces every switch on only in what it serves, uses its own port, and sends nothing anywhere', () => {
  const t = read('scripts', 'director-hub-preview.mjs');
  assert.match(t, /for \(const f of \['DIRECTOR_ON', 'ENTRY_ON', 'EDIT_ON', 'SCORE_ON'\]\) t = t\.replace\('var ' \+ f \+ ' = false;', 'var ' \+ f \+ ' = true;'\);/);
  assert.match(t, /process\.env\.PORT \|\| 8801/);
  assert.doesNotMatch(t, /writeFileSync|appendFileSync|unlinkSync|rmSync/, 'writes nothing to disk');
  assert.doesNotMatch(t, /res\.end\([^)]*(\.stack|\be\b(?!\w))/, 'no error details to the browser');
  assert.match(app, /var DIRECTOR_ON = false;/, 'the file on disk stays off');
});
