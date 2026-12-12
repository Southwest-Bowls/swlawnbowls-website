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
  let tokenCount = 0;   // every call for a token gets a new one, so a test can tell a fresh token from the one used to load the screen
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
    freshToken: () => Promise.resolve('tok-' + (++tokenCount)), memberRpc: () => Promise.resolve(opts.director === false ? false : true),
    getJSON: () => Promise.resolve({ events }), refreshEvents() {},
    parseDates: (t) => { const m = /(20\d\d)/.exec(t || ''); return m ? { start: m[1] + '-05-02', end: m[1] + '-05-02' } : null; }, todayISO: () => '2026-12-11',
    restReq: (method, p, body, tok, prefer) => {
      requests.push({ method, p, body, tok, prefer });
      if (opts.onRequest) { const r = opts.onRequest(method, p, body); if (r !== undefined) return Promise.resolve(r); }
      if (method === 'GET') return Promise.resolve(rows); return Promise.resolve(opts.writeResult || [{}]);
    }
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

// ---- review fixes: fresh token before every write, and no silent overwrite of a newer change ----
const T1 = '2026-12-11T10:00:00.123456+00:00';
const ROWS = [{ event_id: 'future-event-2099', is_new: false, hidden: false, fields: { fee: '$1' }, updated_at: T1, updated_by: 'a@example.test' }];
const typeInto = (h, path, value) => h.handlers.input({ target: { closest: () => ({ getAttribute: () => path, value }) } });

test('a save gets a fresh token, not the one captured when the screen loaded', async () => {
  const ui = load(), h = harness({ rows: ROWS });
  await ui.formScreen(h.host, new URLSearchParams(''), 'future-event-2099'); await flush();
  const loadTok = h.requests.find((r) => r.method === 'GET').tok;
  typeInto(h, 'fee', '$99'); await click(h, ['[data-ee-save]', 'x']); await flush();
  const patch = h.requests.find((r) => r.method === 'PATCH'); assert.ok(patch, 'it saved');
  assert.notStrictEqual(patch.tok, loadTok, 'the write must not reuse the load-time token');
  assert.match(patch.tok, /^tok-\d+$/);
});

test('a save that cannot get a token says to sign in again and writes nothing', async () => {
  const ui = load(), h = harness({ rows: ROWS });
  await ui.formScreen(h.host, new URLSearchParams(''), 'future-event-2099'); await flush();
  h.host.freshToken = () => Promise.resolve(null);
  typeInto(h, 'fee', '$99'); await click(h, ['[data-ee-save]', 'x']); await flush();
  assert.deepStrictEqual(h.requests.filter((r) => r.method !== 'GET'), []);
  assert.match(String(h.toasts[h.toasts.length - 1][1]), /sign in again/);
});

test('saving over an existing override only matches the version that was loaded', async () => {
  const ui = load(), h = harness({ rows: ROWS });
  await ui.formScreen(h.host, new URLSearchParams(''), 'future-event-2099'); await flush();
  typeInto(h, 'fee', '$99'); await click(h, ['[data-ee-save]', 'x']); await flush();
  const patch = h.requests.find((r) => r.method === 'PATCH');
  assert.ok(patch.p.includes('event_id=eq.future-event-2099'));
  assert.ok(patch.p.includes('&updated_at=eq.' + encodeURIComponent(T1)), 'the loaded updated_at is part of the filter, with + and : encoded');
  assert.strictEqual(h.toasts[0][0], 'Saved');
});

test('a stale save is refused with plain words, nothing is replaced, and the director can load the newer version', async () => {
  const ui = load(); let newer = false;
  const h = harness({ rows: ROWS, onRequest: (m, p) => {
    if (m === 'PATCH') return [];                                         // nothing matched: the row is newer than the one loaded
    if (m === 'GET' && /select=updated_at/.test(p)) return [{ updated_at: '2026-12-11T11:00:00+00:00' }];
    if (m === 'GET' && newer) return [{ event_id: 'future-event-2099', is_new: false, hidden: false, fields: { fee: '$1', deadline: 'Entry deadline: April 20, 2099' }, updated_at: '2026-12-11T11:00:00+00:00' }];
    return undefined;
  } });
  await ui.formScreen(h.host, new URLSearchParams(''), 'future-event-2099'); await flush();
  typeInto(h, 'fee', '$99'); await click(h, ['[data-ee-save]', 'x']); await flush();
  const last = h.toasts[h.toasts.length - 1];
  assert.strictEqual(last[0], 'Could not save'); assert.match(last[1], /Someone else changed this tournament/); assert.match(last[1], /Nothing of theirs was replaced/);
  assert.strictEqual(h.requests.filter((r) => r.method === 'PATCH').length, 1, 'one attempt, no retry that could overwrite');
  assert.ok(!h.requests.some((r) => r.method === 'PATCH' && !/updated_at=eq\./.test(r.p)), 'no write without the version guard');
  assert.match(h.rootEl.innerHTML, /data-ee-conflict/); assert.match(h.rootEl.innerHTML, /Load their changes/);
  newer = true;
  await click(h, ['[data-ee-reload]', 'x']); await flush();
  assert.match(h.rootEl.innerHTML, /April 20, 2099/, 'the form now shows their newer change');
  assert.strictEqual(h.toasts[h.toasts.length - 1][0], 'Their changes are loaded');
});

test('a refused write that is not a conflict is still reported as not allowed', async () => {
  const ui = load();
  const h = harness({ rows: ROWS, onRequest: (m, p) => (m === 'PATCH' ? [] : (m === 'GET' && /select=updated_at/.test(p) ? [{ updated_at: T1 }] : undefined)) });
  await ui.formScreen(h.host, new URLSearchParams(''), 'future-event-2099'); await flush();
  typeInto(h, 'fee', '$99'); await click(h, ['[data-ee-save]', 'x']); await flush();
  assert.match(h.toasts[h.toasts.length - 1][1], /Only tournament directors/);
});

test('someone else saving first (a duplicate) is also reported as a conflict, in plain words', async () => {
  const ui = load();
  const h = harness({ onRequest: (m) => { if (m === 'POST') { const e = new Error('duplicate key value violates unique constraint'); e.status = 409; return Promise.reject(e); } return undefined; } });
  h.host.restReq = ((orig) => (m, p, b, t, pr) => { if (m === 'POST') { h.requests.push({ method: m, p, body: b, tok: t }); const e = new Error('duplicate key'); e.status = 409; return Promise.reject(e); } return orig(m, p, b, t, pr); })(h.host.restReq);
  await ui.formScreen(h.host, new URLSearchParams(''), 'future-event-2099'); await flush();
  typeInto(h, 'fee', '$99'); await click(h, ['[data-ee-save]', 'x']); await flush();
  assert.match(h.toasts[h.toasts.length - 1][1], /Someone else changed this tournament/);
});

test('removing the changes also gets a fresh token and only removes the version that was loaded', async () => {
  const ui = load(), h = harness({ rows: ROWS });
  await ui.formScreen(h.host, new URLSearchParams(''), 'future-event-2099'); await flush();
  const loadTok = h.requests.find((r) => r.method === 'GET').tok;
  const btn = { getAttribute: () => '', textContent: 'Revert', dataset: {}, disabled: false };
  const ev = { target: { closest: (sel) => (sel.includes('[data-ee-revert]') ? btn : null) } };
  await h.handlers.click(ev); await h.handlers.click(ev); await flush();
  const del = h.requests.find((r) => r.method === 'DELETE'); assert.ok(del, 'it deleted');
  assert.notStrictEqual(del.tok, loadTok); assert.ok(del.p.includes('&updated_at=eq.' + encodeURIComponent(T1)));
});

test('making a copy gets a fresh token', async () => {
  const ui = load(), h = harness({ events: [{ id: 'tok-pairs-2026', title: '2026 Tok Pairs', date: 'Saturday, May 2, 2026', format: 'pairs', rules: [], schedule: [], contact: {}, club: {} }] });
  await ui.copyScreen(h.host, new URLSearchParams(''), 'tok-pairs-2026'); await flush();
  const loadTok = h.requests.find((r) => r.method === 'GET').tok;
  await click(h, ['[data-ee-make]', 'x']); await flush();
  const post = h.requests.find((r) => r.method === 'POST'); assert.ok(post); assert.notStrictEqual(post.tok, loadTok);
});

test('the conflict words never show technical text', () => {
  const w = load()._test.words;
  assert.match(w({ status: 409 }), /Someone else changed/); assert.match(w({ conflict: true }), /Load their changes/);
});

test('a draft made in the app that later appears in events-data.json is replaced by an ordinary change, so members see the edit', async () => {
  const ui = load();
  const ignored = [{ event_id: 'future-event-2099', is_new: true, hidden: true, fields: { title: 'Old draft' }, updated_at: T1, updated_by: 'a@example.test' }];
  const h = harness({ rows: ignored });
  await ui.listScreen(h.host); await flush();
  assert.ok(!/Draft: members cannot see it yet/.test(h.rootEl.innerHTML), 'the ignored draft is not shown as a draft');
  const f = harness({ rows: ignored });
  await ui.formScreen(f.host, new URLSearchParams(''), 'future-event-2099'); await flush();
  assert.ok(!/Revert to the original/.test(f.rootEl.innerHTML), 'nothing to revert: the old draft is ignored anyway');
  typeInto(f, 'fee', '$99'); await click(f, ['[data-ee-save]', 'x']); await flush();
  const writes = f.requests.filter((r) => r.method !== 'GET').map((r) => r.method);
  assert.deepStrictEqual(writes, ['DELETE', 'POST'], 'remove the ignored row, then add an ordinary one; never PATCH the ignored row');
  const del = f.requests.find((r) => r.method === 'DELETE'), post = f.requests.find((r) => r.method === 'POST');
  assert.ok(del.p.includes('&updated_at=eq.' + encodeURIComponent(T1)));
  assert.strictEqual(post.body.is_new, false); assert.strictEqual(post.body.hidden, false); assert.strictEqual(post.body.event_id, 'future-event-2099'); assert.strictEqual(post.body.fields.fee, '$99');
  assert.ok(!('title' in post.body.fields), 'the old draft text is not carried over');
  assert.strictEqual(f.toasts[0][0], 'Saved');
});

test('if adding the ordinary change fails after the ignored draft was removed, a second Save does not look for the removed row', async () => {
  const ui = load(); let fail = true;
  const ignored = [{ event_id: 'future-event-2099', is_new: true, hidden: true, fields: { title: 'Old draft' }, updated_at: T1 }];
  const h = harness({ rows: ignored, onRequest: (m) => (m === 'POST' && fail ? Promise.reject(Object.assign(new Error('x'), { status: 500 })) : undefined) });
  await ui.formScreen(h.host, new URLSearchParams(''), 'future-event-2099'); await flush();
  typeInto(h, 'fee', '$99'); await click(h, ['[data-ee-save]', 'x']); await flush();
  assert.strictEqual(h.toasts[h.toasts.length - 1][0], 'Could not save');
  fail = false; await click(h, ['[data-ee-save]', 'x']); await flush();
  assert.deepStrictEqual(h.requests.filter((r) => r.method !== 'GET').map((r) => r.method), ['DELETE', 'POST', 'POST'], 'no second DELETE');
  assert.strictEqual(h.toasts[h.toasts.length - 1][0], 'Saved');
});

test('after a save, the version used for the next conflict check is the one our own write returned, not one read later', async () => {
  const ui = load(), T2 = '2026-12-11T10:05:00+00:00', T3 = '2026-12-11T10:06:00+00:00';
  let dbVersion = T1, poisoned = false;   // dbVersion: what the database holds; another director moves it to T3 between our two saves
  const h = harness({ rows: ROWS, onRequest: (m, p, body) => {
    if (m === 'PATCH') { if (!p.includes('updated_at=eq.' + encodeURIComponent(dbVersion))) return []; dbVersion = T2; return [{ event_id: 'future-event-2099', is_new: false, hidden: false, fields: body.fields, updated_at: T2 }]; }
    if (m === 'GET' && /select=updated_at/.test(p)) return [{ updated_at: dbVersion }];
    if (m === 'GET' && poisoned) return [{ event_id: 'future-event-2099', is_new: false, hidden: false, fields: { fee: 'THEIRS' }, updated_at: dbVersion }];   // any full table read now would show their newer row
    return undefined;
  } });
  await ui.formScreen(h.host, new URLSearchParams(''), 'future-event-2099'); await flush();
  poisoned = true;
  typeInto(h, 'fee', '$99'); await click(h, ['[data-ee-save]', 'x']); await flush();
  assert.strictEqual(h.toasts[h.toasts.length - 1][0], 'Saved');
  const getsAfterSave = h.requests.filter((r) => r.method === 'GET').length;
  dbVersion = T3;   // the other director saves now
  typeInto(h, 'fee', '$120'); await click(h, ['[data-ee-save]', 'x']); await flush();
  const patches = h.requests.filter((r) => r.method === 'PATCH');
  assert.ok(patches[1].p.includes('updated_at=eq.' + encodeURIComponent(T2)), 'the second save is guarded by the version our first save produced');
  assert.strictEqual(h.toasts[h.toasts.length - 1][0], 'Could not save'); assert.match(h.toasts[h.toasts.length - 1][1], /Someone else changed this tournament/);
  assert.ok(h.requests.filter((r) => r.method === 'GET').length - getsAfterSave <= 1, 'only the one check read after a refused write; no reload that adopts their version silently');
  assert.ok(!/THEIRS/.test(h.rootEl.innerHTML), 'their values are not mixed into the form without the director choosing to load them');
});
