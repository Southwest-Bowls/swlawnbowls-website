// The editor screens (assets/app/event-editor.js) run in the browser. These tests load the real file in a sandbox with
// stand-ins for the page and the database, with hostile text planted in the tournament data, to check that everything
// drawn is escaped, and that the list, the copy screen and the form say and do what they should.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const E = require('../assets/app/event-editor-logic.js');

const app = fs.readFileSync(path.join(__dirname, '..', 'assets', 'app', 'app.js'), 'utf8');
const escSrc = app.slice(app.indexOf('  function esc(s) {'), app.indexOf('  function safeUrl('));   // the app's own escape function
const esc = new Function(escSrc + '; return esc;')();

const EVIL = '"><img src=x onerror=alert(1)>';
function load() {
  const ctx = { SWDEventEdit: E, console, Promise, Array, JSON, Number, String, Object, Date, Error, RegExp, Math, setTimeout, encodeURIComponent,
    document: { createElement: () => ({}), head: { appendChild() {} }, querySelector: () => null }, location: { pathname: '/app/edit' }, window: { open() {} } };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'assets', 'app', 'event-editor.js'), 'utf8'), ctx);
  return ctx.SWDEventEditUI;
}
const flush = async () => { for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r)); };
function harness(opts) {
  opts = opts || {};
  const requests = [], handlers = {}, toasts = [], went = [];
  const rootEl = { innerHTML: '', addEventListener: (t, f) => { handlers[t] = f; }, querySelector: () => null, querySelectorAll: () => [] };
  const events = opts.events || [
    { id: 'evil-event-2026', title: EVIL, subtitle: EVIL, date: 'Saturday, May 2, 2026', time: EVIL, fee: EVIL, format: 'pairs', club: { name: EVIL, address: EVIL, phone: '555-0100' },
      contact: { name: EVIL, email: EVIL, phone: EVIL }, rules: [EVIL], schedule: [EVIL], alert: EVIL, alertLabel: EVIL, flyer: { externalUrl: 'https://www.swlawnbowls.org/s/a.pdf' } },
    { id: 'future-event-2099', title: '2099 Future Open', date: 'Saturday, May 2, 2099', rules: [], schedule: [] }
  ];
  const rows = opts.rows || [];
  const host = {
    get view() { return rootEl; }, esc, store: () => null, icon: () => '', backLink: (h, l) => '[back ' + h + ']', setTitle() {},
    state: (k, t, b) => '[' + t + ']', toast: (a, b) => toasts.push([a, b]), go: (h) => went.push(h), memberSession: () => ({ access: 'x' }),
    freshToken: () => Promise.resolve('tok'), memberRpc: () => Promise.resolve(opts.director === false ? false : true),
    getJSON: () => Promise.resolve({ events }), refreshEvents() {},
    parseDates: (t) => { const m = /(20\d\d)/.exec(t || ''); return m ? { start: m[1] + '-05-02', end: m[1] + '-05-02' } : null; }, todayISO: () => '2026-12-11',
    restReq: (method, p, body, tok, prefer) => { requests.push({ method, p, body, prefer }); if (method === 'GET') return Promise.resolve(rows); return Promise.resolve(opts.writeResult || [{}]); }
  };
  return { host, rootEl, handlers, requests, toasts, went };
}
const click = (h, attr, extra) => { const t = Object.assign({ closest: (sel) => (sel.includes(attr[0]) ? { getAttribute: () => attr[1], textContent: 'x', dataset: {}, disabled: false } : null) }, extra); return h.handlers.click({ target: t }); };

test('every value drawn by the list, the form and the copy screen is escaped', async () => {
  const ui = load();
  for (const screen of ['list', 'form', 'copy', 'old-form']) {
    const h = harness();
    if (screen === 'list') await ui.listScreen(h.host);
    if (screen === 'form') await ui.formScreen(h.host, new URLSearchParams('old=1'), 'evil-event-2026');
    if (screen === 'copy') await ui.copyScreen(h.host, new URLSearchParams(''), 'evil-event-2026');
    if (screen === 'old-form') await ui.formScreen(h.host, new URLSearchParams(''), 'evil-event-2026');
    await flush();
    const out = h.rootEl.innerHTML;
    assert.ok(out.length > 100, screen + ' drew something');
    assert.ok(!/<img/i.test(out), screen + ': a planted tag came through');
    assert.ok(!/<script/i.test(out), screen + ': a planted script came through');
    // the only quote characters that may follow an attribute value are the ones the page itself wrote: remove every escaped copy of the plant, nothing dangerous may remain
    const rest = out.split(esc(EVIL)).join('');
    assert.ok(!/onerror=/i.test(rest), screen + ': a planted attribute came through');
  }
});

test('the form shows the planted text as plain text, inside the boxes and in the preview', async () => {
  const ui = load(), h = harness();
  await ui.formScreen(h.host, new URLSearchParams('old=1'), 'evil-event-2026'); await flush();
  const out = h.rootEl.innerHTML;
  assert.ok(out.includes('value="' + esc(EVIL) + '"'), 'inside a text box the quote is escaped, so the box cannot be closed early');
  assert.ok(out.includes('>' + esc(EVIL) + '</textarea>'), 'a planted line sits inside its text area as text');
  assert.strictEqual((out.match(/<textarea/g) || []).length, 4, 'game details, notice, rules and schedule are text areas');
  assert.ok(!/<\/textarea><img/.test(out));
});

test('rules and schedule show one line each in their boxes', async () => {
  const ui = load(), h = harness({ events: [{ id: 'lines-2099', title: '2099 Lines Open', date: 'May 2, 2099', rules: ['First rule', 'Second rule'], schedule: ['8:00 AM - Check-in'] }] });
  await ui.formScreen(h.host, new URLSearchParams(''), 'lines-2099'); await flush();
  assert.ok(h.rootEl.innerHTML.includes('>First rule\nSecond rule</textarea>'));
});

test('only a director gets in, and a signed-out visitor is asked to sign in', async () => {
  const ui = load();
  const h = harness({ director: false }); await ui.listScreen(h.host); await flush();
  assert.match(h.rootEl.innerHTML, /for tournament directors/);
  assert.ok(!/event-editor|Add a new tournament/.test(h.rootEl.innerHTML));
  const h2 = harness(); h2.host.memberSession = () => null; await ui.listScreen(h2.host); await flush();
  assert.match(h2.rootEl.innerHTML, /Sign in/); assert.strictEqual(h2.requests.length, 0, 'nothing is requested without a sign-in');
});

test('past tournaments offer "Start next year as a copy" and the form puts that first', async () => {
  const ui = load(), h = harness();
  await ui.listScreen(h.host); await flush();
  assert.match(h.rootEl.innerHTML, /Start 2027 as a copy/);
  assert.ok(h.rootEl.innerHTML.indexOf('Coming up') < h.rootEl.innerHTML.indexOf('Past tournaments'));
  const f = harness(); await ui.formScreen(f.host, new URLSearchParams(''), 'evil-event-2026'); await flush();
  assert.match(f.rootEl.innerHTML, /This tournament is over/); assert.match(f.rootEl.innerHTML, /Start 2027 as a copy/); assert.ok(!/ee-bar/.test(f.rootEl.innerHTML), 'no Save bar until they choose to fix a mistake');
});

test('making a copy saves a hidden, closed draft with a new id and leaves the old one alone', async () => {
  const ui = load(), h = harness({ events: [{ id: 'test-pairs-2026', title: '2026 Test Pairs', date: 'Saturday, May 2, 2026', fee: '$50/team', deadline: 'Entry deadline: April 20, 2026', format: 'pairs',
    flyer: { externalUrl: 'https://www.swlawnbowls.org/s/old.pdf' }, paypal: { system: 'embed' }, entries: { pubUrl: 'https://docs.google.com/x' }, rules: [], schedule: [], contact: {}, club: {} }] });
  await ui.copyScreen(h.host, new URLSearchParams(''), 'test-pairs-2026'); await flush();
  assert.match(h.rootEl.innerHTML, /Start 2027 as a copy/); assert.match(h.rootEl.innerHTML, /2027 Test Pairs/);
  await click(h, ['[data-ee-make]', 'x']); await flush();
  const post = h.requests.filter((r) => r.method === 'POST'); assert.strictEqual(post.length, 1);
  assert.strictEqual(post[0].p, 'event_overrides');
  assert.strictEqual(post[0].body.event_id, 'test-pairs-2027'); assert.strictEqual(post[0].body.is_new, true); assert.strictEqual(post[0].body.hidden, true); assert.strictEqual(post[0].body.copied_from, 'test-pairs-2026');
  assert.strictEqual(post[0].body.fields.entriesStatus, 'closed'); assert.strictEqual(post[0].body.fields.flyerUrl, ''); assert.strictEqual(post[0].body.fields.deadline, ''); assert.strictEqual(post[0].body.fields.date, '');
  assert.deepStrictEqual(h.requests.filter((r) => r.method !== 'GET' && r.method !== 'POST'), [], 'nothing else is written, and the old tournament is not edited');
  assert.deepStrictEqual(h.went, ['/app/edit/test-pairs-2027']);
});

test('a copy for a year that already exists is refused with a link to the existing one', async () => {
  const ui = load(), h = harness({ events: [{ id: 'a-pairs-2026', title: '2026 A Pairs', date: 'May 2, 2026', rules: [], schedule: [] }, { id: 'a-pairs-2027', title: '2027 A Pairs', date: 'May 2, 2027', rules: [], schedule: [] }] });
  await ui.copyScreen(h.host, new URLSearchParams(''), 'a-pairs-2026'); await flush();
  assert.match(h.rootEl.innerHTML, /already exists/); await click(h, ['[data-ee-make]', 'x']); await flush();
  assert.strictEqual(h.requests.filter((r) => r.method === 'POST').length, 0);
});

test('plain error words for the things that go wrong', () => {
  const w = load()._test.words;
  assert.match(w({ status: 401 }), /sign in again/); assert.match(w({ status: 403 }), /Only tournament directors/);
  assert.match(w({ status: 404 }), /not been switched on/); assert.match(w({ message: 'new row violates check constraint' }), /not accepted/);
  assert.match(w({ name: 'TypeError', message: 'Failed to fetch' }), /No signal/); assert.match(w({}), /try again/i);
  for (const e of [{ status: 500, message: 'SELECT * FROM x failed at 0x1' }, { message: 'jwt expired' }]) assert.ok(!/SELECT|0x1|jwt/.test(w(e)), 'no technical words reach the screen');
});
