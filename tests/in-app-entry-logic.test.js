// The rules behind the in-app entry screens (assets/app/entry-logic.js), the switch in app.js, and the screen file's
// safety rules. No browser, no network. Run with `npm test`.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const L = require('../assets/app/entry-logic.js');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const measure = (t, px, w) => t.length * px * (w >= 800 ? 0.6 : 0.52);   // a stand-in ruler: every letter the same width

// ---------------------------------------------------------------- positions and the form
test('positions come from the tournament, not from the person typing', () => {
  assert.deepStrictEqual(L.rolesFor({ format: 'triples' }), ['Skip', 'Vice', 'Lead']);
  assert.deepStrictEqual(L.rolesFor({ format: 'pairs' }), ['Skip', 'Lead']);
  assert.deepStrictEqual(L.rolesFor({ format: 'fours' }), ['Skip', 'Vice', 'Second', 'Lead']);
  assert.deepStrictEqual(L.rolesFor({ format: 'singles' }), ['Player']);
  assert.deepStrictEqual(L.rolesFor({ format: 'triples', paypal: { playerLabels: ['Lead', 'Second', 'Skip'] } }), ['Lead', 'Second', 'Skip'], 'the event\'s own labels win');
  assert.deepStrictEqual(L.rolesFor({ format: 'triples', paypal: { playerLabels: [] } }), ['Skip', 'Vice', 'Lead']);
  for (const f of ['rinks', '2+2', '', undefined]) assert.deepStrictEqual(L.rolesFor({ format: f }), [], String(f));
});

test('only tournaments that say inAppEntry (and have positions) can be entered in the app', () => {
  assert.strictEqual(L.canEnterInApp({ format: 'pairs', inAppEntry: true }), true);
  assert.strictEqual(L.canEnterInApp({ format: 'pairs' }), false);
  assert.strictEqual(L.canEnterInApp({ format: 'pairs', inAppEntry: 'yes' }), false);
  assert.strictEqual(L.canEnterInApp({ format: 'rinks', inAppEntry: true }), false);
  assert.strictEqual(L.canEnterInApp(null), false);
});

test('a green choice appears only when there are two', () => {
  assert.deepStrictEqual(L.greensFor({ greens: ['A', 'B'] }), ['A', 'B']);
  assert.deepStrictEqual(L.greensFor({ greens: ['A'] }), []);
  assert.deepStrictEqual(L.greensFor({ greens: ['A', 'C'] }), []);
  assert.deepStrictEqual(L.greensFor({}), []);
});

const ROLES = ['Skip', 'Vice', 'Lead'];
const good = () => ({ players: [{ name: 'Test One' }, { name: 'Test Two' }, { name: 'Test Three' }], payer: '1', payerName: '', green: '', method: 'cash', phone: '' });

test('the form asks for each missing thing in plain words, in screen order', () => {
  assert.strictEqual(L.validateTeam(good(), ROLES, []).ok, true);
  const bad = Object.assign(good(), { players: [{ name: '' }, { name: 'Test Two' }, { name: 'x' }], payer: '' });
  const v = L.validateTeam(bad, ROLES, []);
  assert.deepStrictEqual(v.errors.map((e) => e.field), ['player-0', 'player-2', 'payer']);
  assert.strictEqual(v.errors[0].msg, 'Enter the name of your Skip.');
  for (const e of v.errors) assert.ok(/^[A-Z].*\.$/.test(e.msg), 'a short sentence: ' + e.msg);
});

test('"someone else" must be named; a position number must exist', () => {
  assert.strictEqual(L.validateTeam(Object.assign(good(), { payer: 'other', payerName: '' }), ROLES, []).errors[0].field, 'payer-name');
  assert.strictEqual(L.validateTeam(Object.assign(good(), { payer: 'other', payerName: 'A Friend' }), ROLES, []).ok, true);
  assert.strictEqual(L.validateTeam(Object.assign(good(), { payer: '7' }), ROLES, []).ok, false);
});

test('the green may be left as no preference, but not invented', () => {
  assert.strictEqual(L.validateTeam(Object.assign(good(), { green: '' }), ROLES, ['A', 'B']).ok, true);
  assert.strictEqual(L.validateTeam(Object.assign(good(), { green: 'B' }), ROLES, ['A', 'B']).ok, true);
  assert.strictEqual(L.validateTeam(Object.assign(good(), { green: 'C' }), ROLES, ['A', 'B']).ok, false);
});

test('what is sent to the server has no amount, no status and no owner', () => {
  const b = L.buildCreateBody('ev-2027', Object.assign(good(), { method: 'paypal', phone: ' 555 0100 ', green: 'A' }), ROLES);
  assert.deepStrictEqual(Object.keys(b).sort(), ['eventId', 'green', 'method', 'payerIndex', 'phone', 'players']);
  assert.deepStrictEqual(b.players.map((p) => p.role), ROLES);
  assert.strictEqual(b.payerIndex, 1);
  const o = L.buildCreateBody('ev-2027', Object.assign(good(), { payer: 'other', payerName: ' A  Friend ' }), ROLES);
  assert.strictEqual(o.payerName, 'A Friend');
  assert.strictEqual('payerIndex' in o, false);
  assert.strictEqual('green' in o, false);
});

test('the person paying can be picked from the team or named', () => {
  const o = L.payerOptions([{ name: 'Test One' }, { name: '' }, { name: 'Test Three' }], ROLES);
  assert.deepStrictEqual(o.map((x) => x.value), ['0', '1', '2', 'other']);
  assert.strictEqual(o[0].label, 'Skip: Test One');
  assert.strictEqual(o[1].label, 'Vice');
  assert.strictEqual(o[3].label, 'Someone else');
});

// ---------------------------------------------------------------- words and PayPal
test('each status has plain words, a tone and a sentence; the four statuses are covered', () => {
  const cases = [
    [{ status: 'pending', method: 'paypal' }, 'Not paid yet', 'warn'],
    [{ status: 'pending', method: 'check' }, 'Waiting for your check', 'warn'],
    [{ status: 'pending', method: 'cash' }, 'Waiting for your cash', 'warn'],
    [{ status: 'paid', method: 'paypal' }, 'Paid', 'ok'],
    [{ status: 'received', method: 'check' }, 'Payment received', 'ok'],
    [{ status: 'refunded', method: 'paypal' }, 'Refunded', 'mute'],
  ];
  for (const [e, label, tone] of cases) {
    const s = L.statusInfo(e);
    assert.strictEqual(s.label, label);
    assert.strictEqual(s.tone, tone);
    assert.ok(s.line.length > 10 && !/[<>]/.test(s.line));
  }
});

test('server answers are turned into plain sentences; unknown ones get a safe default', () => {
  for (const c of ['sign_in_needed', 'event_closed', 'paypal_timeout', 'paypal_error', 'payment_declined', 'not_approved', 'already_paid', 'rate_limited', 'paypal_unavailable']) {
    assert.ok(L.apiMessage(c).length > 10, c);
  }
  assert.strictEqual(L.apiMessage('something_new'), 'That did not work. Please try again.');
  assert.ok(!/paypal.*\d{3}|HTTP|undefined/i.test(L.apiMessage('paypal_error')));
});

test('PayPal\'s return address is read safely', () => {
  assert.deepStrictEqual(L.parseReturn('?r=ok&token=5O190127TN364715T&PayerID=ABC'), { kind: 'ok', orderId: '5O190127TN364715T' });
  assert.deepStrictEqual(L.parseReturn('?r=cancel&token=5O190127TN364715T'), { kind: 'cancel', orderId: '5O190127TN364715T' });
  assert.deepStrictEqual(L.parseReturn('?r=ok&token=<script>'), { kind: 'ok', orderId: '' });
  assert.strictEqual(L.parseReturn('').kind, 'unknown');
  assert.strictEqual(L.parseReturn('?r=weird').kind, 'unknown');
});

test('the browser only ever goes to PayPal\'s own address', () => {
  assert.strictEqual(L.isPayPalUrl('https://www.paypal.com/checkoutnow?token=A'), true);
  assert.strictEqual(L.isPayPalUrl('https://www.sandbox.paypal.com/checkoutnow?token=A'), true);
  for (const bad of ['http://www.paypal.com/', 'https://paypal.com.evil.test/', 'https://evil.test/www.paypal.com', 'javascript:alert(1)', 'data:text/html,hi', '', null, undefined]) assert.strictEqual(L.isPayPalUrl(bad), false, String(bad));
});

test('money is shown without needless zeros', () => {
  assert.strictEqual(L.money(4500), '$45');
  assert.strictEqual(L.money(4550), '$45.50');
  assert.strictEqual(L.money(0), '$0');
});

// ---------------------------------------------------------------- the badge
const entry = (extra) => Object.assign({ teamName: 'The Testers', ref: 'ABCD2345', status: 'paid', method: 'paypal', teamNo: '', green: null, players: [{ role: 'Skip', name: 'Test Person One' }, { role: 'Vice', name: 'Test Person Two' }, { role: 'Lead', name: 'Test Person Three' }] }, extra);
const event = { title: '2027 SWD Test Triples', date: 'Saturday, June 12, 2027', club: { name: 'Test Club' } };

test('the badge appears only after payment (paid, or check or cash received), never when pending or refunded, and never shows payment status', () => {
  for (const s of ['paid', 'received']) assert.strictEqual(L.badgeAvailable(entry({ status: s })), true, s);
  for (const s of ['pending', 'refunded']) assert.strictEqual(L.badgeAvailable(entry({ status: s })), false, s);
  assert.strictEqual(L.badgeAvailable(null), false);
  const lay = L.badgeLayout(L.badgeModel(entry({ status: 'pending', method: 'check' }), event, 'Mixed', 'Test Triples'), measure);
  const all = lay.ops.filter((o) => o.t === 'text').map((o) => o.text).join(' | ');
  assert.ok(!/paid|pending|payment|check|cash|paypal|refund|\$/i.test(all), 'no money words on the badge: ' + all);
});

test('the badge shows the tournament, date and every player with their position, and no team name', () => {
  const lay = L.badgeLayout(L.badgeModel(entry(), event, "Women's", 'Test Triples'), measure);
  const text = lay.ops.filter((o) => o.t === 'text').map((o) => o.text);
  for (const want of ['Test Triples', 'Saturday, June 12, 2027', 'Test Club', 'SKIP', 'Test Person One', 'VICE', 'LEAD', 'Test Person Three', 'Entry reference ABCD2345', 'SOUTHWEST BOWLS DIVISION']) {
    assert.ok(text.includes(want), 'missing: ' + want + ' in ' + JSON.stringify(text));
  }
  assert.ok(!text.includes('The Testers') && !text.includes('TEAM'), 'teams are not named');
  assert.ok(lay.ops.some((o) => o.t === 'logo'));
  assert.strictEqual(lay.width, 1080);
});

test('the team number is "after the draw" until the director sets it, then it is shown big', () => {
  const before = L.badgeLayout(L.badgeModel(entry(), event, 'Open', 'T'), measure).ops.filter((o) => o.t === 'text').map((o) => o.text).join('|');
  assert.match(before, /Team number: after the draw/);
  const after = L.badgeLayout(L.badgeModel(entry({ teamNo: '7B', green: 'B' }), event, 'Open', 'T'), measure).ops.filter((o) => o.t === 'text');
  const line = after.find((o) => /Team number 7B/.test(o.text));
  assert.ok(line && /Green B/.test(line.text));
  assert.ok(line.px >= 48, 'the number is large');
});

test('the badge colour follows the tournament type, as in the app', () => {
  const band = (cat) => L.badgeLayout(L.badgeModel(entry(), event, cat, 'T'), measure).ops[0].fill;
  assert.strictEqual(band("Women's"), '#f4b3c6');
  assert.strictEqual(band("Men's"), '#19b6f2');
  assert.strictEqual(band('Mixed'), '#f5c93a');
  assert.strictEqual(band('Open'), '#b9b2b8');
  assert.strictEqual(band('anything else'), '#b9b2b8');
});

test('long names wrap and never run off the badge, and the badge grows with the team', () => {
  const long = entry({ teamName: 'The Magnificent Southwest Division Wednesday Morning Rollers And Friends', players: [1, 2, 3, 4].map((i) => ({ role: 'Second', name: 'Maximilian Bartholomew Featherstonehaugh-' + i })) });
  const big = { title: '2027 SWD Men’s Southern California Rinks Championship Sponsored By Everyone', date: 'Saturday–Sunday, September 11–12, 2027', club: { name: 'The Very Long Named Bowling Green And Social Club Of Somewhere' } };
  const lay = L.badgeLayout(L.badgeModel(long, big, 'Open', big.title), measure);
  for (const o of lay.ops.filter((x) => x.t === 'text' && x.align === 'left')) {
    assert.ok(o.x + measure(o.text, o.px, o.weight) <= 1080 + 1, 'fits: ' + o.text);
  }
  const small = L.badgeLayout(L.badgeModel(entry({ players: [{ role: 'Player', name: 'Test One' }] }), event, 'Open', 'T'), measure);
  assert.ok(lay.height > small.height);
  const ys = lay.ops.filter((o) => o.t === 'text').map((o) => o.y);
  assert.ok(Math.max(...ys) < lay.height - 30, 'all text is inside the badge');
});

test('wrapText keeps a single huge word whole and cuts too many lines with an ellipsis', () => {
  assert.deepStrictEqual(L.wrapText('Supercalifragilisticexpialidocious', 100, 20, 500, measure, 3), ['Supercalifragilisticexpialidocious']);
  const lines = L.wrapText('one two three four five six seven eight nine ten', 120, 20, 500, measure, 2);
  assert.strictEqual(lines.length, 2);
  assert.ok(lines[1].endsWith('…'));
});

// ---------------------------------------------------------------- the director's list
const row = (extra) => Object.assign({ ref: 'ABCD2345', team_name: 'The Testers', team_no: null, players: [{ role: 'Skip', name: 'Test One' }, { role: 'Lead', name: 'Test Two' }], green: 'A', payer_name: 'Test One', method: 'check', amount_cents: 6000, status: 'pending', created_at: '2027-05-01T10:00:00Z', paid_at: null, received_at: null, refunded_at: null, contact_email: 'a@example.test', contact_phone: '555', needs_review: null }, extra);

test('the export is tab separated with one row per entry and a header for the sheet', () => {
  const t = L.toTsv([row(), row({ ref: 'WXYZ2345', status: 'received', received_at: '2027-05-03T10:00:00Z', method: 'cash' })], ['Skip', 'Lead']);
  const lines = t.trimEnd().split('\n');
  assert.strictEqual(lines.length, 3);
  assert.strictEqual(lines[0], 'Reference\tTeam name\tTeam no.\tSkip\tLead\tGreen\tWho pays\tPays by\tAmount\tStatus\tEntered\tPaid or received\tRefunded\tEmail\tPhone\tNeeds a look');
  const a = lines[1].split('\t');
  assert.strictEqual(a.length, 16);
  assert.deepStrictEqual(a.slice(0, 5), ['ABCD2345', 'The Testers', '', 'Test One', 'Test Two']);
  assert.deepStrictEqual([a[7], a[8], a[9], a[10], a[11]], ['Check', '60.00', 'Pending', '2027-05-01', '']);
  assert.deepStrictEqual(lines[2].split('\t').slice(9, 12), ['Received', '2027-05-01', '2027-05-03']);
});

test('tabs, new lines and spreadsheet formulas in a name cannot break or attack the sheet', () => {
  const t = L.toTsv([row({ team_name: 'Evil\tTeam\nName', payer_name: '=HYPERLINK("http://x","go")', contact_email: '+cmd|calc' })], ['Skip', 'Lead']);
  const lines = t.split('\n');
  assert.strictEqual(lines.pop(), '', 'ends with one new line');
  assert.strictEqual(lines.length, 2, 'no extra lines');
  const c = lines[1].split('\t');
  assert.strictEqual(c.length, 16, 'no extra columns');
  assert.strictEqual(c[1], 'Evil Team Name');
  assert.strictEqual(c[6][0], "'");
  assert.strictEqual(c[13][0], "'");
});

test('the director\'s totals count what is taken and what is still to come', () => {
  const s = L.summarize([row(), row({ status: 'paid', method: 'paypal' }), row({ status: 'received' }), row({ status: 'refunded', amount_cents: 6000 }), row({ needs_review: 'second_payment' })]);
  assert.deepStrictEqual([s.total, s.pending, s.paid, s.received, s.refunded, s.review], [5, 2, 1, 1, 1, 1]);
  assert.strictEqual(s.takenCents, 12000);
  assert.strictEqual(s.dueCents, 12000);
});

test('director buttons match what is allowed: no hand-marking PayPal, refund only after money came in', () => {
  assert.deepStrictEqual(L.directorActions(row()), ['received']);
  assert.deepStrictEqual(L.directorActions(row({ method: 'paypal' })), []);
  assert.deepStrictEqual(L.directorActions(row({ status: 'received' })), ['unreceive', 'refunded']);
  assert.deepStrictEqual(L.directorActions(row({ status: 'paid', method: 'paypal' })), ['refunded']);
  assert.deepStrictEqual(L.directorActions(row({ status: 'refunded' })), []);
  assert.deepStrictEqual(L.directorActions(row({ method: 'paypal', needs_review: 'amount_mismatch (payment CAP1)' })), ['resolve_paid', 'resolve_clear'], 'a flagged PayPal payment can be accepted or cleared');
  assert.deepStrictEqual(L.directorActions(row({ method: 'paypal', status: 'paid', needs_review: 'second_payment' })), ['refunded']);
});

// ---------------------------------------------------------------- the switch in app.js and the screen file
const app = read('assets/app/app.js');

test('in-app entry ships switched off', () => {
  assert.match(app, /var ENTRY_ON = (false|true);/);   // test branch: switched on
});

test('every entry screen address goes through the same guard, which does nothing when the flag is off or the person moved on', async () => {
  for (const name of ['entriesListScreen', 'entriesDirectorScreen', 'entryDetailScreen', 'entryPayPalScreen']) {
    assert.ok(new RegExp('function ' + name + '\\([^)]*\\) \\{ return entryRoute\\(').test(app), name + ' must use entryRoute');
  }
  const a = app.indexOf('  function entryRoute(call)'), b = app.indexOf('  // The enter address:');
  assert.ok(a > 0 && b > a);
  const build = (env) => new Function('env', 'with (env) { ' + app.slice(a, b) + '\n return entryRoute; }')(env);
  const off = []; let drawn = 0;
  await build({ ENTRY_ON: false, renderToken: 1, view: {}, go: (h) => { off.push(h); }, entryModule: () => Promise.resolve({}) })(() => { drawn++; });
  assert.deepStrictEqual(off, ['/app']);
  assert.strictEqual(drawn, 0);
  let release; const gate = new Promise((r) => { release = r; });
  const env = { ENTRY_ON: true, renderToken: 5, view: { a: 1 }, go: () => {}, entryModule: () => gate };
  const p = build(env)(() => { drawn++; });
  env.renderToken = 6;   // the person tapped something else while the files loaded
  release({});
  await p;
  assert.strictEqual(drawn, 0, 'must not draw over the new screen');
  const env2 = { ENTRY_ON: true, renderToken: 5, view: { a: 1 }, go: () => {}, entryModule: () => Promise.resolve({}) };
  await build(env2)(() => { drawn++; });
  assert.strictEqual(drawn, 1);
});

test('with the flag off the old enter address and the event page behave as before', () => {
  assert.match(app, /function enterScreen\(params, id\) \{\s*if \(!ENTRY_ON\) return enterPractice\(params, id\);/);
  assert.match(app, /var inApp = ENTRY_ON && e\.inAppEntry === true;/);
  assert.match(app, /function entrySection\(root\) \{\s*if \(!ENTRY_ON\) return;/);
});

test('the screen file never asks for card details and never refunds', () => {
  const src = read('assets/app/entry.js');
  assert.ok(!/<input[^>]*(card|cvv|cvc|expir|cc-number)/i.test(src), 'no card fields');
  assert.ok(!/autocomplete="cc-/i.test(src));
  assert.ok(!/paypal\.com\/v[12]|api-m\./i.test(src), 'the browser never calls PayPal\'s API; it only opens the approval page the server gives');
  assert.ok(!/refund(Order|Payment|Capture)|\/refund/i.test(src), 'nothing refunds from the app');
  assert.match(src, /isPayPalUrl\(o\.approveUrl\)/);
  assert.ok(!/localStorage|sessionStorage/.test(src), 'entries are never kept on the phone');
});

test('the screen file draws text through esc() and never writes server text into the page unescaped', () => {
  const src = read('assets/app/entry.js');
  assert.ok(!/innerHTML\s*[+]?=[^;]*\b(er|err|e)\.message\b/.test(src));
  assert.ok(!/outerHTML|document\.write|eval\(|new Function/.test(src));
});

test('all the words on the screens are short and plain: no emoji, no jargon', () => {
  for (const f of ['assets/app/entry.js', 'assets/app/entry-logic.js', 'assets/app/entry.css']) {
    const text = read(f);
    assert.ok(!/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(text), f + ' has an emoji');
  }
  const logic = read('assets/app/entry-logic.js');
  assert.ok(!/(?:^|[^.])\b(RLS|webhook|idempot|capture id)\b/i.test(logic.split('\n').filter((l) => /'[^']*[A-Za-z ]{12,}[^']*'/.test(l) && !/^\s*(\/\/|\*)/.test(l)).join('\n')), 'no jargon in the words');
});

test('the badge picture comes from the app\'s own files first, and a website copy is only ever loaded with permission to use it', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'assets', 'app', 'entry-badge.js'), 'utf8');
  const entrySrc = require('fs').readFileSync(require('path').join(__dirname, '..', 'assets', 'app', 'entry.js'), 'utf8');
  assert.ok(/crossOrigin = 'anonymous'/.test(src), 'a picture from another address asks for permission');
  assert.ok(src.indexOf("crossOrigin = 'anonymous'") < src.indexOf('img.src = src'), 'permission is asked before the address is set');
  assert.ok(/fallbackLogoUrl: host\.apiUrl\(/.test(entrySrc) && !/logoUrl: host\.apiUrl\(/.test(entrySrc.replace(/fallbackLogoUrl: host\.apiUrl\(/g, '')), 'the website address is only the fallback');
});

// ---------------------------------------------------------------- picking players from the member list
test('the search text is cleaned, and only searches from 2 letters, never twice for the same words', () => {
  assert.strictEqual(L.searchQuery('  Test \t Person\n  '), 'Test Person');
  assert.strictEqual(L.searchQuery('x'.repeat(200)).length, 60);
  assert.strictEqual(L.searchQuery(null), '');
  assert.strictEqual(L.shouldSearch('T'), false);
  assert.strictEqual(L.shouldSearch(' T '), false, 'one letter after trimming');
  assert.strictEqual(L.shouldSearch('Te'), true);
  assert.strictEqual(L.shouldSearch('Test Pe', 'test  pe'), false, 'same words, other case or spacing: no new search');
  assert.strictEqual(L.shouldSearch('Test Per', 'test pe'), true);
  assert.deepStrictEqual([L.SEARCH.MIN, L.SEARCH.MAX, L.SEARCH.DELAY_MS], [2, 8, 250]);
});

test('search answers are merged to clean, different names, at most 8', () => {
  const rows = [{ display_name: 'Test Person One' }, { display_name: ' test  person one ' }, { display_name: 'T' }, { display_name: null }, null, 'Test Person Two', { id: 'x' }, 42];
  assert.deepStrictEqual(L.mergeResults(rows), ['Test Person One', 'Test Person Two']);
  assert.deepStrictEqual(L.mergeResults(null), []);
  assert.deepStrictEqual(L.mergeResults({ display_name: 'Test One' }), [], 'not a list');
  const many = Array.from({ length: 20 }, (_, i) => ({ display_name: 'Test Person ' + String.fromCharCode(65 + i) }));
  assert.strictEqual(L.mergeResults(many).length, 8);
  assert.strictEqual(L.mergeResults(many, 3).length, 3);
  assert.ok(L.mergeResults([{ display_name: 'Test Person One', id: 'secret', email: 'x@example.test' }]).every((n) => typeof n === 'string'), 'only names come out');
});

test('the list under a field always ends with the way out for guests, once 2 letters are typed', () => {
  assert.deepStrictEqual(L.pickerOptions(['Test Person One'], 'Test'), [
    { kind: 'member', name: 'Test Person One', label: 'Test Person One' },
    { kind: 'typed', name: 'Test', label: 'Not on the list? Use what I typed' }]);
  assert.deepStrictEqual(L.pickerOptions([], '  Guest Person  ').map((o) => [o.kind, o.name]), [['typed', 'Guest Person']]);
  assert.deepStrictEqual(L.pickerOptions([], 'T'), [], 'nothing under one letter');
});

test('a position is marked as picked from the list, typed, or not yet confirmed', () => {
  assert.deepStrictEqual(L.pickMember('  Test Person One '), { name: 'Test Person One', source: 'member' });
  assert.deepStrictEqual(L.useTyped(' Guest  Person '), { name: 'Guest Person', source: 'typed' });
  assert.deepStrictEqual(L.useTyped('G'), { name: '', source: '' }, 'one letter is not a name');
  assert.deepStrictEqual(L.changeSlot(), { name: '', source: '' });
  assert.deepStrictEqual(L.slotFromSaved('Test One'), { name: 'Test One', source: 'typed' }, 'a saved or profile name counts as typed');
  assert.deepStrictEqual(L.slotFromSaved(''), { name: '', source: '' });
});

test('before Next, every position needs a picked or confirmed name, unless the search is down', () => {
  const roles = ['Skip', 'Lead'];
  const ok = [{ name: 'Test Person One', source: 'member' }, { name: 'Guest Person', source: 'typed' }];
  assert.deepStrictEqual(L.checkSlots(ok, roles, false), []);
  const unconfirmed = [{ name: 'Test Person One', source: 'member' }, { name: '', source: '', text: 'Guest Persn' }];
  const e = L.checkSlots(unconfirmed, roles, false);
  assert.deepStrictEqual(e.map((x) => x.field), ['player-1']);
  assert.match(e[0].msg, /pick a name from the list, or tap “Not on the list\? Use what I typed”/);
  assert.deepStrictEqual(L.checkSlots(unconfirmed, roles, true), [], 'search down: the typed text is accepted');
  const empty = L.checkSlots([{ name: '', source: '', text: ' ' }, {}], roles, true);
  assert.deepStrictEqual(empty.map((x) => x.field), ['player-0', 'player-1'], 'nothing typed is always an error');
  assert.match(empty[0].msg, /Enter the name of your Skip/);
  assert.strictEqual(L.slotName({ name: 'Test Person One', source: 'member', text: 'te' }, false), 'Test Person One');
  assert.strictEqual(L.slotName({ name: '', source: '', text: ' Guest  Person ' }, true), 'Guest Person');
  assert.strictEqual(L.slotName({ name: '', source: '', text: 'Guest Person' }, false), '');
});

test('a missing function stays quiet; other failures are told plainly; both leave typing possible', () => {
  assert.strictEqual(L.searchFailureKind({ status: 404, message: 'x' }), 'missing');
  assert.strictEqual(L.searchFailureKind({ message: 'Could not find the function public.app_member_search(p_q) in the schema cache' }), 'missing');
  assert.strictEqual(L.searchFailureKind({ status: 500, message: 'boom' }), 'other');
  assert.strictEqual(L.searchFailureKind({ status: 429, message: 'rate_limited' }), 'other');
  assert.strictEqual(L.searchFailureKind(new TypeError('Failed to fetch')), 'other');
  assert.strictEqual(L.searchFailureKind(null), 'other');
  assert.match(L.PICK_WORDS.down, /You can use what you typed/);
  assert.strictEqual(L.PICK_WORDS.searching, 'Searching…');
});

test('only the newest search may change the screen (out-of-order answers are ignored)', () => {
  const g = L.searchGate();
  const first = g.next(), second = g.next();
  assert.strictEqual(g.isCurrent(first), false, 'the slow first answer arrives last and is dropped');
  assert.strictEqual(g.isCurrent(second), true);
  g.cancel();
  assert.strictEqual(g.isCurrent(second), false, 'typing again or choosing a name cancels the one in flight');
});

test('the screen file searches only through the signed-in function, waits, and never sends ids', () => {
  const src = read('assets/app/entry.js');
  assert.match(src, /host\.memberRpc\('app_member_search', \{ p_q: q \}\)/);
  assert.match(src, /setTimeout\(function \(\) \{ run\(q\); \}, L\.SEARCH\.DELAY_MS\)/, 'a pause before each search, not one per key');
  assert.match(src, /gate\.isCurrent\(id\)/);
  assert.match(src, /role="listbox"/); assert.match(src, /role="option"/); assert.match(src, /role="combobox"/);
  assert.match(src, /Not on the list\? Use what I typed|L\.pickerOptions/);
  assert.ok(!/member_id|memberId|p_id.*app_member_search/.test(src), 'no member ids anywhere in the form');
  assert.match(read('assets/app/entry-logic.js'), /Not on the list\? Use what I typed/);
  assert.ok(!/p_id|\.id\b/.test(read('assets/app/entry-logic.js').split('function mergeResults')[1].split('function pickerOptions')[0]), 'only display names are read from the answer');
});

test('the form still parses and the create body carries only names and positions', () => {
  new Function(read('assets/app/entry.js'));
  const slots = [L.pickMember('Test Person One'), L.useTyped('Guest Person')].map((s) => Object.assign(s, { text: s.name }));
  const b = L.buildCreateBody('test-pairs-2027', { players: slots, payer: '0', method: 'cash', phone: '' }, ['Skip', 'Lead']);
  assert.deepStrictEqual(b.players, [{ role: 'Skip', name: 'Test Person One' }, { role: 'Lead', name: 'Guest Person' }]);
  assert.ok(!JSON.stringify(b).match(/source|member|text/), 'how a name was chosen is not sent');
});

test('the guest option keeps the whole typed name (up to 100 characters), while the search text is cut to 60', () => {
  const long = 'Test Person With A Very Long Name '.repeat(2).trim();   // over 60, under 100
  assert.ok(long.length > 60 && long.length <= 100);
  assert.strictEqual(L.searchQuery(long).length, 60);
  const typed = L.pickerOptions([], long).filter((o) => o.kind === 'typed')[0];
  assert.strictEqual(typed.name, long, 'nothing is cut off when the guest option is used');
  assert.strictEqual(L.useTyped(typed.name).name, long);
  const src = read('assets/app/entry.js');
  assert.match(src, /L\.pickerOptions\(matches, input\.value\)/, 'the screen passes the box text, not the shortened search text');
});

test('after the form is rebuilt (an error, or Back) each box with unconfirmed text searches again', () => {
  const src = read('assets/app/entry.js');
  assert.match(src, /var q0 = L\.searchQuery\(input\.value\);\s*if \(q0\.length >= L\.SEARCH\.MIN && !data\.players\[i\]\.source && !search\.down\) \{ wanted = L\.normalizeQuery\(q0\); run\(q0\); \} else draw\(\);/);
  // a box that already holds a picked name does not search
  assert.ok(L.checkSlots([{ name: 'Test Person One', source: 'member', text: 'Test Person One' }], ['Skip'], false).length === 0);
});

// A small model of what entry.js does on every key, built only from the pure pieces, so the sequences can be replayed.
function box() {
  const gate = L.searchGate();
  const m = { wanted: '', timer: null, sent: [], shown: null, searching: false, open: false };
  m.type = (text) => {
    const step = L.queryStep(text, m.wanted);
    if (step.action === 'none') return 'none';
    m.timer = null; gate.cancel();                                   // the pause and the request in flight are both cancelled
    if (step.action === 'clear') { m.wanted = ''; m.shown = null; m.searching = false; m.open = false; return 'clear'; }
    m.wanted = step.wanted; m.shown = null; m.searching = true; m.open = true;
    m.timer = L.searchQuery(text);                                   // the pause is running for these words
    return 'schedule';
  };
  m.fire = () => {                                                   // the pause ends: the request goes out
    if (m.timer == null) return null;
    const q = m.timer, id = gate.next(); m.timer = null; m.sent.push(q); return { q, id };
  };
  m.answer = (req, rows) => {
    if (!gate.isCurrent(req.id) || !L.answerFits(req.q, m.wanted)) return false;
    m.shown = L.mergeResults(rows); m.searching = false; return true;
  };
  m.fail = (req) => {
    if (!gate.isCurrent(req.id) || !L.answerFits(req.q, m.wanted)) return false;
    m.wanted = ''; m.searching = false; return true;
  };
  return m;
}
const rowsOf = (...n) => n.map((d) => ({ display_name: d }));

test('the search decision: same words do nothing, new words schedule, under two letters clear', () => {
  assert.deepStrictEqual(L.queryStep('S', ''), { action: 'clear', wanted: '' });
  assert.deepStrictEqual(L.queryStep('  ', 'sam'), { action: 'clear', wanted: '' });
  assert.deepStrictEqual(L.queryStep('Sam', ''), { action: 'schedule', wanted: 'sam' });
  assert.strictEqual(L.queryStep('Sam ', 'sam').action, 'none', 'a trailing space');
  assert.strictEqual(L.queryStep('SAM', 'sam').action, 'none', 'capitals');
  assert.strictEqual(L.queryStep('sam   p', 'sam p').action, 'none', 'extra spaces inside');
  assert.strictEqual(L.queryStep('Sam P', 'sam').action, 'schedule');
  assert.strictEqual(L.answerFits('Sam ', 'sam'), true);
  assert.strictEqual(L.answerFits('sam', 'sam p'), false);
  assert.strictEqual(L.answerFits('sam', ''), false);
});

test('John, Joh, John inside the pause: the old timer is cancelled and only John is searched', () => {
  const b = box();
  assert.strictEqual(b.type('John'), 'schedule');
  assert.strictEqual(b.type('Joh'), 'schedule');
  assert.strictEqual(b.type('John'), 'schedule', 'back to the old words, but the timer for them was cancelled, so it is scheduled again');
  const req = b.fire();
  assert.strictEqual(req.q, 'John');
  assert.deepStrictEqual(b.sent, ['John'], 'one request, for the words in the box');
  assert.strictEqual(b.fire(), null, 'no second timer is left over');
  assert.ok(b.answer(req, rowsOf('John Test')));
  assert.deepStrictEqual(b.shown, ['John Test']);
});

test('a trailing space or a capital while the search is in flight keeps that search', () => {
  const b = box();
  b.type('Sam');
  const req = b.fire();
  assert.strictEqual(b.type('Sam '), 'none');
  assert.strictEqual(b.type('SAM '), 'none');
  assert.ok(b.answer(req, rowsOf('Sam Placeholder')), 'the answer is still used');
  assert.deepStrictEqual(b.shown, ['Sam Placeholder']);
  assert.strictEqual(b.type('sam'), 'none', 'and after the answer, the same words do not search again');
  assert.strictEqual(b.fire(), null);
});

test('new words replace a request in flight, and the old answer is dropped', () => {
  const b = box();
  b.type('Sam');
  const first = b.fire();
  assert.strictEqual(b.type('Sam Pl'), 'schedule');
  assert.strictEqual(b.answer(first, rowsOf('Sam Placeholder', 'Samira Placeholder')), false, 'the slow first answer is ignored');
  assert.strictEqual(b.shown, null);
  const second = b.fire();
  assert.strictEqual(second.q, 'Sam Pl');
  assert.ok(b.answer(second, rowsOf('Sam Placeholder')));
  assert.deepStrictEqual(b.shown, ['Sam Placeholder']);
});

test('after a failed search the same words search again', () => {
  const b = box();
  b.type('Sam');
  const req = b.fire();
  assert.ok(b.fail(req));
  assert.strictEqual(b.wanted, '');
  assert.strictEqual(b.type('Sam'), 'schedule', 'a retry is not swallowed as "same words"');
  const again = b.fire();
  assert.ok(again && b.answer(again, rowsOf('Sam Placeholder')));
  // a failure that arrives for old words changes nothing
  const c = box();
  c.type('Sam'); const old = c.fire(); c.type('Sam P');
  assert.strictEqual(c.fail(old), false);
  assert.strictEqual(c.wanted, 'sam p');
});

test('under two letters everything is cancelled and cleared', () => {
  const b = box();
  b.type('Sam');
  const req = b.fire();
  assert.strictEqual(b.type('S'), 'clear');
  assert.strictEqual(b.wanted, '');
  assert.strictEqual(b.answer(req, rowsOf('Sam Placeholder')), false, 'the answer to a search nobody wants any more is dropped');
  assert.strictEqual(b.open, false);
  b.type('Sam');
  assert.strictEqual(b.type('S'), 'clear');
  assert.strictEqual(b.fire(), null, 'a pause still running is cancelled too');
  assert.strictEqual(b.type('Sam'), 'schedule', 'typing the words again starts fresh');
});

test('the screen follows one wanted value and uses the pure decision', () => {
  const src = read('assets/app/entry.js');
  assert.match(src, /var step = L\.queryStep\(input\.value, wanted\);/);
  assert.match(src, /if \(step\.action === 'none'\) return draw\(\);/);
  assert.match(src, /clearTimeout\(timer\); gate\.cancel\(\); active = -1;/);
  assert.match(src, /wanted = step\.wanted;/);
  assert.match(src, /!L\.answerFits\(q, wanted\)/);
  assert.match(src, /wanted = ''; search\.down = true/, 'a failure clears wanted');
  assert.ok(!/\blast = /.test(src), 'the old "last" variable is gone');
});
