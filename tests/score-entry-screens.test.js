// The score screens (assets/app/score-entry.js) run in the browser. These tests load the real file in a sandbox with
// stand-ins for the page and the database, to check two behaviours that are easy to get wrong: a visitor's code must
// belong to the tournament on the screen, and the director's board must keep refreshing once a tournament is set up.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const L = require('../assets/app/score-logic.js');

function load(extra) {
  const timers = [], cleared = [];
  const ctx = Object.assign({
    SWDScoreLogic: L, console, Promise, Uint8Array, Array, JSON, Number, String, Object, Date, Error, RegExp, Math, atob: (s) => Buffer.from(s, 'base64').toString('binary'),
    setInterval: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearInterval: (id) => cleared.push(id), setTimeout,
    document: { hidden: false, createElement: () => ({}), head: { appendChild() {} }, querySelector: () => null },
    crypto: { getRandomValues: (a) => { for (let i = 0; i < a.length; i++) a[i] = i * 7 % 256; return a; } }, location: { pathname: '/app/x', origin: 'http://x' }, window: { scrollTo() {} }
  }, extra);
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'assets', 'app', 'score-entry.js'), 'utf8'), ctx);
  return { ui: ctx.SWDScoreUI, timers, cleared };
}
const flush = async () => { for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r)); };

test('a visitor\'s code for another tournament is refused, and nothing is sent to that tournament', async () => {
  const { ui } = load();
  const calls = [];
  const state = (event) => ({ event_id: event, open: true, games: 4, teams: 16, match_types: [], team: '', name: '', reports: [], others: [], resolutions: [] });
  const host = { memberFetch: (p, body) => { calls.push(p); return Promise.resolve(p.endsWith('score_guest_state') ? state('other-tournament-2026') : { ok: true }); } };
  const api = ui._test.makeGuestApi(host, { key: 'a'.repeat(40), code: 'ABC234', name: 'Vic' }, 'this-tournament-2026');
  await assert.rejects(api.setup(), (e) => e.code === 'wrong_event' && /different tournament/.test(e.message));
  await assert.rejects(api.saveTeam('this-tournament-2026', '4', 'Vic'), (e) => e.code === 'wrong_event');
  await assert.rejects(api.sendReport('this-tournament-2026', { game: 1, matchType: '', opp: '9', forScore: 1, againstScore: 2 }), (e) => e.code === 'wrong_event');
  assert.deepStrictEqual(calls.filter((c) => /join|report/.test(c)), [], 'no claim and no score reached the other tournament');
});

test('a visitor\'s code for the right tournament works, and the code screen (no tournament named yet) accepts any valid code', async () => {
  const { ui } = load();
  const calls = [];
  const host = { memberFetch: (p) => { calls.push(p); return Promise.resolve(p.endsWith('score_guest_state') ? { event_id: 'this-tournament-2026', open: true, games: 4, teams: 16, match_types: [], team: '', name: '', reports: [], others: [], resolutions: [] } : { ok: true }); } };
  const g = { key: 'a'.repeat(40), code: 'ABC234', name: 'Vic' };
  const right = ui._test.makeGuestApi(host, g, 'this-tournament-2026');
  assert.strictEqual((await right.setup()).cfg.event_id, 'this-tournament-2026');
  await right.saveTeam('this-tournament-2026', '4', 'Vic');
  assert.ok(calls.some((c) => /score_guest_join/.test(c)));
  assert.strictEqual((await ui._test.makeGuestApi(host, g).setup()).cfg.event_id, 'this-tournament-2026');
});

// ---- the director's board
function boardHarness() {
  const { ui, timers, cleared } = load();
  const rows = { cfg: [], reports: [] }, requests = [];
  const errEl = {};
  const form = { hasAttribute: (n) => n === 'data-setup-form', elements: { teams: { value: '16' }, games: { value: '4' }, types: { value: '' } } };
  const handlers = {};
  const rootEl = { innerHTML: '', addEventListener: (t, f) => { handlers[t] = f; }, querySelector: (s) => (s === '#sc-setup-err' ? errEl : s === '[data-setup-form]' ? form : null), querySelectorAll: () => [] };
  const current = { view: rootEl };
  const host = {
    get view() { return current.view; }, esc: (s) => String(s == null ? '' : s), store: () => null, icon: () => '', backLink: () => '', setTitle() {}, toast() {}, state: () => '',
    memberSession: () => ({ access: 'x' }), freshToken: () => Promise.resolve('tok'), getJSON: () => Promise.resolve([]),
    memberRpc: (fn) => Promise.resolve(fn === 'is_link_admin' ? true : null),
    restReq: (method, p, body) => {
      requests.push(method + ' ' + p);
      if (method === 'POST' && p.startsWith('score_events')) { rows.cfg = [{ event_id: 'new-tournament-2026', open: !!body.open, teams: body.teams, games: body.games, match_types: body.match_types }]; return Promise.resolve(null); }
      if (p.startsWith('score_events')) return Promise.resolve(rows.cfg);
      return Promise.resolve([]);
    }
  };
  return { ui, host, timers, cleared, rows, requests, handlers, form, current };
}

test('a board for a tournament with no setup starts refreshing as soon as the director sets it up', async () => {
  const h = boardHarness();
  await h.ui.boardScreen(h.host, new URLSearchParams(), 'new-tournament-2026');
  assert.strictEqual(h.timers.length, 0, 'nothing to refresh before there is a setup');
  h.handlers.submit({ preventDefault() {}, target: h.form });
  await flush();
  assert.strictEqual(h.timers.length, 1, 'refreshing starts after the setup is saved');
  const before = h.requests.filter((r) => r.startsWith('GET score_reports')).length;
  h.timers[0].fn(); await flush();
  assert.ok(h.requests.filter((r) => r.startsWith('GET score_reports')).length > before, 'each tick loads the reports again');
  // saving the setup again does not start a second timer
  h.handlers.submit({ preventDefault() {}, target: h.form }); await flush();
  assert.strictEqual(h.timers.length, 1);
});

test('a board for a tournament that already has a setup refreshes from the start, and stops when the screen is left', async () => {
  const h = boardHarness();
  h.rows.cfg = [{ event_id: 'new-tournament-2026', open: true, teams: 16, games: 4, match_types: [] }];
  await h.ui.boardScreen(h.host, new URLSearchParams(), 'new-tournament-2026');
  assert.strictEqual(h.timers.length, 1);
  const before = h.requests.length;
  h.current.view = {};   // the person went to another screen
  h.timers[0].fn(); await flush();
  assert.strictEqual(h.requests.length, before, 'nothing is loaded for a screen that is gone');
  assert.ok(h.cleared.length >= 1, 'the timer is cleared');
});

test('rows kept after an account or phone key was removed stay separate reports (director list)', () => {
  // The director's list has a row number but no account for these two reports from team 4
  const a = L.fromRow({ id: 11, reporter_id: null, guest_key: null, game_no: 1, match_type: '', team_id: '4', opp_id: '9', score_for: 21, score_against: 14, updated_at: 1000 });
  const c = L.fromRow({ id: 12, reporter_id: null, guest_key: null, game_no: 1, match_type: '', team_id: '4', opp_id: '9', score_for: 20, score_against: 14, updated_at: 2000 });
  const b = L.fromRow({ id: 13, reporter_id: 'u-b', game_no: 1, match_type: '', team_id: '9', opp_id: '4', score_for: 14, score_against: 21, updated_at: 3000 });
  assert.strictEqual(L.latestReports([a, c, b]).length, 3, 'not collapsed into one');
  const g = L.pairGames([a, c, b], []);
  assert.deepStrictEqual(g.map((x) => x.status), ['conflict'], 'team 4 is split, as the stored result rule says');
});
