// Tests for the director tournament editor rules (assets/app/event-editor-logic.js): what may be changed, how changes are
// laid over events-data.json, the copy for next year, and what happens when the database does not answer.
// Made-up tournaments only. The same cases are also run against the database in member-platform/tests/event-editor-rls.test.js.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const E = require('../assets/app/event-editor-logic.js');
const { CASES, TIDY, URLS_OK, URLS_BAD } = require('../member-platform/tests/event-editor-cases.js');

const base = () => ({ events: [
  { id: 'test-pairs-2026', title: '2026 SWD Test Pairs', subtitle: 'Mixed', date: 'Saturday, May 2, 2026', time: '8:00 AM', fee: '$50/team', deadline: 'Entry deadline: April 20, 2026',
    format: 'pairs', formatDetails: 'Pairs, 3 bowls each', entriesStatus: 'open',
    club: { name: 'Test LBC', address: '1 Test St, Testville, CA', mapUrl: 'https://www.google.com/maps/search/?api=1&query=Test', phone: '555-0100' },
    contact: { name: 'Pat Test', mailTo: '1 Test St', phone: '555-0101', email: 'pat@example.test' },
    flyer: { externalUrl: 'https://www.swlawnbowls.org/s/old.pdf', localPath: '/pdfs/test/old.pdf', type: 'pdf' }, cops: { externalUrl: '', localPath: '' },
    entries: { pubUrl: 'https://docs.google.com/spreadsheets/d/e/x/pubhtml', height: 400 }, liveScoring: { pubUrl: '', height: 1800 },
    paypal: { system: 'embed', html: '<form>test</form>' }, rules: ['Rule one 2026', 'Rule two'], schedule: ['8:00 AM - Check-in'], alert: 'Old notice', alertLabel: 'Note' },
  { id: 'other-event-2026', title: '2026 Other', date: 'Sunday, June 7, 2026', rules: [], schedule: [] }
] });
const row = (id, fields, extra) => Object.assign({ event_id: id, is_new: false, hidden: false, fields }, extra);

// ---------- what may be changed ----------
test('the list of changeable boxes is exactly the agreed one', () => {
  assert.deepStrictEqual(E.WHITELIST.slice().sort(), ['alert', 'alertLabel', 'club', 'contact', 'date', 'deadline', 'entriesStatus', 'fee', 'flyerUrl', 'format', 'formatDetails', 'rules', 'schedule', 'subtitle', 'time', 'title'].sort());
});
test('shared cases: each allowed value passes and each refused value fails', () => {
  for (const [fields, ok] of CASES) assert.strictEqual(E.validateFields(fields).ok, ok, JSON.stringify(fields).slice(0, 100));
});
test('values the browser tidies are accepted tidied, and what is stored has no stray spaces or blank lines', () => {
  for (const f of TIDY) assert.ok(E.validateFields(f).ok, JSON.stringify(f));
  assert.strictEqual(E.validateFields({ title: '  Two   spaces  here ' }).clean.title, 'Two spaces here');
  assert.deepStrictEqual(E.validateFields({ rules: ['One', '', '  ', ' Two '] }).clean.rules, ['One', 'Two']);
});
test('anything outside the list is refused: status, PayPal, entry lists, draw sheets, results', () => {
  for (const k of ['status', 'paypal', 'entries', 'liveScoring', 'cops', 'registrationUrl', 'registrationInstructions', 'id', 'category', 'livestreamNotice', '__proto__', 'constructor']) {
    const f = JSON.parse('{"' + k + '": "x"}');
    assert.strictEqual(E.validateFields(f).ok, false, k);
  }
});
test('no HTML can be stored: angle brackets are refused in every text box and every list line', () => {
  for (const k of ['title', 'subtitle', 'date', 'time', 'formatDetails', 'fee', 'deadline', 'alert', 'alertLabel']) assert.strictEqual(E.validateFields({ [k]: 'hello <b>x</b> there' }).ok, false, k);
  assert.strictEqual(E.validateFields({ contact: { name: '<x>' } }).ok, false);
  assert.strictEqual(E.validateFields({ club: { address: 'a > b' } }).ok, false);
  assert.strictEqual(E.validateFields({ rules: ['<img src=x onerror=alert(1)>'] }).ok, false);
  assert.strictEqual(E.validateFields({ schedule: ['ok', '</li><script>'] }).ok, false);
});
test('messages are plain words and name the box', () => {
  const r = E.validateFields({ fee: 'x'.repeat(130), contact: { email: 'nope' }, flyerUrl: 'https://evil.example.com/a.pdf', rules: ['x'.repeat(500)] });
  assert.match(r.errors.fee, /^Entry fee: please keep it under/);
  assert.match(r.errors['contact.email'], /does not look like an email/);
  assert.match(r.errors.flyerUrl, /not from a place we can show/);
  assert.match(r.errors.rules, /line 1 is too long/);
});
test('a new tournament needs a name', () => {
  assert.strictEqual(E.validateFields({ fee: '$1' }, { isNew: true }).ok, false);
  assert.strictEqual(E.validateFields({ title: 'Test Open 2027' }, { isNew: true }).ok, true);
});

// ---------- flyer links ----------
test('flyer links: https and allowed places only; Google Drive and Docs links are made to show inside the app', () => {
  for (const u of URLS_OK) assert.strictEqual(E.checkFlyerUrl(u).ok, true, u);
  for (const u of URLS_BAD) assert.strictEqual(E.checkFlyerUrl(u).ok, false, u);
  assert.strictEqual(E.checkFlyerUrl('https://drive.google.com/file/d/1AbCdEfGhIjKlMnOp/view?usp=sharing').url, 'https://drive.google.com/file/d/1AbCdEfGhIjKlMnOp/preview');
  assert.strictEqual(E.checkFlyerUrl('https://docs.google.com/document/d/1AbCdEfGhIjKlMnOp/edit?tab=t.0').url, 'https://docs.google.com/document/d/1AbCdEfGhIjKlMnOp/preview');
  assert.strictEqual(E.checkFlyerUrl('  http://www.swlawnbowls.org/s/a.pdf ').url, 'https://www.swlawnbowls.org/s/a.pdf');
  assert.strictEqual(E.checkFlyerUrl('https://drive.google.com/file/d/1AbCdEfGhIjKlMnOp/view').type, 'gdoc');
  assert.strictEqual(E.checkFlyerUrl('https://www.swlawnbowls.org/s/a.pdf').type, 'pdf');
  assert.strictEqual(E.checkFlyerUrl('').url, '');
});

// ---------- laying changes over events-data.json ----------
test('changes win over the file; everything not changed stays; the input is not modified', () => {
  const d = base(), before = JSON.stringify(d);
  const out = E.mergeOverrides(d, [row('test-pairs-2026', { fee: '$60/team', date: 'Saturday, May 2, 2027', club: { name: 'New LBC' }, rules: ['New rule'], entriesStatus: 'closed' })]);
  const e = out.events[0];
  assert.strictEqual(e.fee, '$60/team'); assert.strictEqual(e.club.name, 'New LBC'); assert.strictEqual(e.club.address, '1 Test St, Testville, CA', 'the rest of the club stays');
  assert.deepStrictEqual(e.rules, ['New rule']); assert.strictEqual(e.entriesStatus, 'closed');
  assert.strictEqual(e.paypal.system, 'embed', 'what the editor cannot change is untouched'); assert.strictEqual(e.title, '2026 SWD Test Pairs');
  assert.deepStrictEqual(out.events[1], d.events[1]); assert.strictEqual(JSON.stringify(d), before, 'events-data.json data is not changed');
});
test('"automatic" removes an explicit open or closed; an empty value clears the box', () => {
  const e = E.mergeOverrides(base(), [row('test-pairs-2026', { entriesStatus: 'auto', deadline: '', alert: '' })]).events[0];
  assert.strictEqual('entriesStatus' in e, false); assert.strictEqual(e.deadline, ''); assert.strictEqual(e.alert, '');
});
test('a new flyer link replaces the old file completely (the app prefers the local file, so it is emptied)', () => {
  const e = E.mergeOverrides(base(), [row('test-pairs-2026', { flyerUrl: 'https://drive.google.com/file/d/1AbCdEfGhIjKlMnOp/view' })]).events[0];
  assert.deepStrictEqual(e.flyer, { externalUrl: 'https://drive.google.com/file/d/1AbCdEfGhIjKlMnOp/preview', localPath: '', type: 'gdoc' });
  assert.deepStrictEqual(E.mergeOverrides(base(), [row('test-pairs-2026', { flyerUrl: '' })]).events[0].flyer, { externalUrl: '', localPath: '', type: '' });
});
test('a new tournament appears; a hidden draft does not (unless the editor asks); a bad or unnamed one is skipped', () => {
  const rows = [row('new-open-2027', { title: '2027 New Open', date: 'Sunday, May 2, 2027' }, { is_new: true }),
    row('draft-2027', { title: '2027 Draft' }, { is_new: true, hidden: true }), row('no-name-2027', { fee: '$1' }, { is_new: true }),
    row('bad-title-2027', { title: '<b>x</b>' }, { is_new: true })];
  const ids = (o) => o.events.map((e) => e.id);
  assert.deepStrictEqual(ids(E.mergeOverrides(base(), rows)), ['test-pairs-2026', 'other-event-2026', 'new-open-2027']);
  assert.deepStrictEqual(ids(E.mergeOverrides(base(), rows, { includeHidden: true })), ['test-pairs-2026', 'other-event-2026', 'new-open-2027', 'draft-2027']);
  const n = E.mergeOverrides(base(), rows).events[2];
  assert.strictEqual(n.paypal.system, 'none'); assert.deepStrictEqual(n.rules, []); assert.strictEqual(n.club.name, '');
});
test('a new row can never take over an event that is already in the file', () => {
  const out = E.mergeOverrides(base(), [row('test-pairs-2026', { title: 'Hijacked', fee: '$1' }, { is_new: true })]);
  assert.strictEqual(out.events.length, 2); assert.strictEqual(out.events[0].title, '2026 SWD Test Pairs');
});
test('bad values in the database cannot break the page: they are dropped, the good ones are kept', () => {
  const e = E.mergeOverrides(base(), [row('test-pairs-2026', { fee: '<script>alert(1)</script>', date: 'Saturday, May 2, 2027', flyerUrl: 'javascript:alert(1)', paypal: { system: 'x' }, contact: { email: 'bad', name: 'Kim' } })]).events[0];
  assert.strictEqual(e.fee, '$50/team'); assert.strictEqual(e.date, 'Saturday, May 2, 2027');
  assert.strictEqual(e.flyer.externalUrl, 'https://www.swlawnbowls.org/s/old.pdf'); assert.strictEqual(e.paypal.system, 'embed');
  assert.strictEqual(e.contact.email, 'pat@example.test'); assert.strictEqual(e.contact.name, 'Kim');
});
test('nothing to lay over means the file is returned as it is', () => {
  const d = base();
  for (const rows of [null, undefined, [], 'x', {}, 42]) assert.strictEqual(E.mergeOverrides(d, rows), d);
  assert.deepStrictEqual(E.mergeOverrides(d, [null, 5, 'x', { event_id: 'Bad Id', fields: {} }, { event_id: 'test-pairs-2026' }]).events, d.events);
  assert.strictEqual(E.mergeOverrides(null, [row('a-b', {})]), null);
});
test('fetching: a missing table, a refused request, a slow or broken network, and junk all give null (the file is used)', async () => {
  const ok = (body, status = 200) => () => Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(body) });
  assert.deepStrictEqual(await E.fetchOverrides(ok([row('a-b-c', {})]), 'https://x.test', 'k', 100), [row('a-b-c', {})]);
  assert.strictEqual(await E.fetchOverrides(ok({ message: 'relation does not exist' }, 404), 'https://x.test', 'k', 100), null);
  assert.strictEqual(await E.fetchOverrides(ok({ message: 'nope' }), 'https://x.test', 'k', 100), null);
  assert.strictEqual(await E.fetchOverrides(() => Promise.reject(new TypeError('Failed to fetch')), 'https://x.test', 'k', 100), null);
  assert.strictEqual(await E.fetchOverrides(() => { throw new Error('sync'); }, 'https://x.test', 'k', 100), null);
  assert.strictEqual(await E.fetchOverrides(() => Promise.resolve({ ok: true, json: () => Promise.reject(new Error('bad json')) }), 'https://x.test', 'k', 100), null);
  let asked; await E.fetchOverrides((u, o) => { asked = { u, o }; return Promise.resolve({ ok: true, json: () => Promise.resolve([]) }); }, 'https://x.test', 'KEY', 100);
  assert.match(asked.u, /^https:\/\/x\.test\/rest\/v1\/event_overrides\?select=/); assert.strictEqual(asked.o.headers.apikey, 'KEY'); assert.strictEqual(asked.o.headers.authorization, undefined);
});

// ---------- form: what changed ----------
test('only what differs from events-data.json is stored, so changing a box back removes the change', () => {
  const b = base().events[0], f = E.formValues(b);
  assert.deepStrictEqual(E.diffFromBase(b, f), {}, 'an untouched form stores nothing');
  f.fee = '$60/team'; f.contact.phone = '555-0199'; f.rules = ['Rule one 2026', 'Rule two', ''];
  assert.deepStrictEqual(E.diffFromBase(b, f), { fee: '$60/team', contact: { phone: '555-0199' } });
  f.fee = '$50/team'; f.contact.phone = '555-0101';
  assert.deepStrictEqual(E.diffFromBase(b, f), {});
  f.flyerUrl = ''; assert.deepStrictEqual(E.diffFromBase(b, f), { flyerUrl: '' });
});
test('the form shows the flyer file kept on the website when there is one, and nothing is stored if it is left alone', () => {
  const b = base().events[0]; assert.strictEqual(E.formValues(b).flyerUrl, '/pdfs/test/old.pdf');
  assert.strictEqual(E.validateFields(E.diffFromBase(b, E.formValues(b))).ok, true);
});

// ---------- start next year as a copy ----------
test('a copy gets a new id and year, keeps what repeats, and leaves out everything that belongs to one year', () => {
  const src = base().events[0], c = E.copyForNextYear(src, 2027), f = c.fields;
  assert.strictEqual(c.id, 'test-pairs-2027'); assert.strictEqual(c.copiedFrom, 'test-pairs-2026');
  assert.strictEqual(f.title, '2027 SWD Test Pairs');
  for (const k of ['date', 'deadline', 'flyerUrl', 'alert', 'alertLabel']) assert.strictEqual(f[k], '', k + ' is left empty');
  assert.strictEqual(f.entriesStatus, 'closed');
  assert.strictEqual(f.club.name, 'Test LBC'); assert.strictEqual(f.contact.email, 'pat@example.test'); assert.strictEqual(f.format, 'pairs'); assert.strictEqual(f.fee, '$50/team');
  assert.deepStrictEqual(Object.keys(f).sort(), E.WHITELIST.slice().sort(), 'only editor boxes are copied');
  const text = JSON.stringify(f); for (const never of ['paypal', 'pubUrl', 'externalUrl', 'liveScoring', 'old.pdf', 'spreadsheets']) assert.ok(!text.includes(never), never);
  assert.strictEqual(E.validateFields(f, { isNew: true }).ok, true, 'the copy can be saved as it is');
});
test('the old tournament is never touched by making a copy', () => {
  const d = base(), before = JSON.stringify(d), c = E.copyForNextYear(d.events[0], 2027);
  const out = E.mergeOverrides(d, [row(c.id, E.validateFields(c.fields, { isNew: true }).clean, { is_new: true, copied_from: c.copiedFrom })]);
  assert.strictEqual(JSON.stringify(d), before); assert.deepStrictEqual(out.events[0], d.events[0]); assert.strictEqual(out.events.length, 3);
});
test('ids for the next year: the year at the end is replaced, or added', () => {
  assert.strictEqual(E.idForYear('womens-ca-bears-2026', 2027), 'womens-ca-bears-2027');
  assert.strictEqual(E.idForYear('waterbury', 2027), 'waterbury-2027');
  assert.strictEqual(E.idForYear('x-2026', 2027), 'x-2027');
  assert.ok(E.isValidId(E.idForYear('mens-5-man-all-star-2026', 2027)));
  assert.strictEqual(E.eventYear({ id: 'a-2026' }), 2026); assert.strictEqual(E.eventYear({ id: 'a', title: '2025 Test' }), 2025); assert.strictEqual(E.eventYear({ id: 'a' }), 0);
});
test('lines that still mention last year are pointed out', () => {
  assert.deepStrictEqual(E.staleYearLines(['Fee by May 1, 2026', 'No year', 'Held in 2026 again'], 2026), [0, 2]);
  assert.deepStrictEqual(E.staleYearLines(['a'], 0), []);
});

// ---------- helpers for the form ----------
test('dates are written the way the app reads them, from the numbers (no time zone slip)', () => {
  assert.strictEqual(E.longDate('2027-05-01'), 'Saturday, May 1, 2027'); assert.strictEqual(E.longDate('2027-01-01'), 'Friday, January 1, 2027');
  assert.strictEqual(E.longDate('2027-02-30'), ''); assert.strictEqual(E.longDate('nonsense'), '');
  assert.strictEqual(E.deadlineText('2027-04-20'), 'Entry deadline: April 20, 2027');
});
test('the preview line says what members will see', () => {
  const f = E.formValues(base().events[0]);
  assert.strictEqual(E.previewLine(f), 'Saturday, May 2, 2026 · 8:00 AM · Pairs · $50/team · Entries open · Entry deadline: April 20, 2026 · Flyer attached');
  f.entriesStatus = 'auto'; f.flyerUrl = ''; f.fee = ''; f.deadline = '';
  assert.match(E.previewLine(f), /Entries follow the deadline · No flyer yet$/);
});
test('the map link follows the club and stays short enough to store', () => {
  assert.match(E.mapLinkFor('Test LBC', '1 Test St'), /^https:\/\/www\.google\.com\/maps\/search\/\?api=1&query=Test%20LBC%201%20Test%20St$/);
  assert.strictEqual(E.mapLinkFor('', ''), ''); assert.strictEqual(E.mapLinkFor('é'.repeat(100), 'é'.repeat(200)), '');
  assert.strictEqual(E.validateFields({ club: { mapUrl: E.mapLinkFor('Test LBC', '1 Test St') } }).ok, true);
  // names with an apostrophe (and the other marks encodeURIComponent leaves alone) still make a link that can be saved
  const odd = E.mapLinkFor("King's Lawn Bowling Club", "1 O'Neil St (rear) #2! *north*");
  assert.ok(odd.endsWith('King%27s%20Lawn%20Bowling%20Club%201%20O%27Neil%20St%20%28rear%29%20%232%21%20%2Anorth%2A'), odd);
  assert.ok(!/['()*!]/.test(odd), 'none of the marks is left raw');
  assert.strictEqual(decodeURIComponent(odd.split('query=')[1]), "King's Lawn Bowling Club 1 O'Neil St (rear) #2! *north*", 'it still means the same text');
  assert.strictEqual(E.validateFields({ club: { name: "King's Lawn Bowling Club", address: "1 O'Neil St", mapUrl: odd } }).ok, true);
  assert.strictEqual(E.validateFields({ club: { mapUrl: "https://www.google.com/maps/search/?api=1&query=King's" } }).ok, false, 'a typed link with a raw apostrophe is still refused');
});

// ---------- the real events-data.json still reads through the editor without loss ----------
test('every real tournament passes through the form untouched: no accidental change is created', () => {
  const real = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'events-data.json'), 'utf8')).events;
  for (const e of real) assert.deepStrictEqual(E.diffFromBase(e, E.formValues(e)), {}, e.id);
});
test('every real tournament can be copied to next year and the copy can be saved', () => {
  const real = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'events-data.json'), 'utf8')).events.filter((e) => !/^paypal-test/.test(e.id));
  const bad = [];
  for (const e of real) { const c = E.copyForNextYear(e, 2027), v = E.validateFields(c.fields, { isNew: true }); if (!v.ok || !E.isValidId(c.id)) bad.push(e.id + ': ' + JSON.stringify(v.errors)); }
  assert.deepStrictEqual(bad, []);
});
