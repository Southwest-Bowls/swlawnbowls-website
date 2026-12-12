// Tests for scripts/rollover-events.mjs and for the 2027 entries it added to events-data.json.
// Run with: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  run, planRollover, buildEntry, formatDate, newId, newTitle, appendEntries,
  DATE_TBC, PENDING_NOTE, NOT_COPIED_FIELDS,
} from '../scripts/rollover-events.mjs';
import { parseDates, deadlineDate, normalizeEvent } from '../api/entries/_lib/store.js';
import { entriesExplicitlyOpen, entriesOpenAlerts, diffNotifications } from '../scripts/diff-notifications.mjs';

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const real = JSON.parse(readFileSync(join(ROOT, 'events-data.json'), 'utf8')).events;
const datesFile = JSON.parse(readFileSync(join(ROOT, 'scripts/rollover-dates/2027.json'), 'utf8'));
const silent = () => {};

// A last-year entry with everything that must NOT be copied filled in.
const lastYear = (over = {}) => ({
  id: 'sample-pairs-2026', title: '2026 SWD Sample Pairs', subtitle: 'Club Sponsored',
  date: 'Saturday, March 7, 2026', time: '9:00 AM start', schedule: ['8:30 AM check-in', '9:00 AM start'],
  format: 'pairs', formatDetails: 'Four 10-end games', club: { name: 'Sample LBC', address: '1 Green St', mapUrl: 'https://maps.example/x' },
  fee: '$40/team', deadline: 'Entry deadline: Saturday, February 28, 2026', rules: ['Bowls USA members only'],
  noviceDefinition: '', livestreamNotice: 'There may be livestreaming.',
  contact: { name: 'A Director', phone: '555-0100', email: 'a@example.org', mailTo: '1 Green St' },
  flyer: { externalUrl: 'https://static1.squarespace.com/x.pdf', localPath: '/pdfs/sample-pairs-2026/flyer.pdf', type: 'pdf' },
  cops: { externalUrl: '', localPath: '/pdfs/sample-pairs-2026/cops.pdf' },
  paypal: { system: 'modern', buttonName: 'Sample', price: '40.00', containerSuffix: 'sample', playerLabels: ['Skip', 'Lead'] },
  entries: { pubUrl: 'https://docs.google.com/spreadsheets/d/e/AAA/pubhtml', height: 500 },
  liveScoring: { pubUrl: 'https://docs.google.com/spreadsheets/d/e/BBB/pubhtml', height: 1800, width: '100%' },
  alert: 'Moved to Sunday', alertLabel: 'Rescheduled', alertDate: '2026-02-01', status: 'postponed', entriesStatus: 'open',
  registrationUrl: 'https://forms.gle/zzz', registrationLabel: 'Register', registrationInstructions: 'Mail a check',
  category: 'Mixed', ...over,
});

const tmpFile = (events) => {
  const f = join(mkdtempSync(join(tmpdir(), 'rollover-')), 'events-data.json');
  writeFileSync(f, JSON.stringify({ events }, null, 2) + '\n');
  return f;
};

test('ids: replace the year, keep the pattern, skip entries with no year in the id', () => {
  assert.equal(newId('sample-pairs-2026', 2026, 2027), 'sample-pairs-2027');
  assert.equal(newId('2026-sample', 2026, 2027), '2027-sample');
  assert.equal(newId('paypal-test-coronado', 2026, 2027), null);
  assert.equal(newId('thing-20260-x', 2026, 2027), null);
});

test('titles: new year, or the ordinal moves on when the title has no year', () => {
  assert.equal(newTitle('2026 SWD Mixed Pairs', 2026, 2027).title, '2027 SWD Mixed Pairs');
  const o = newTitle('24th Jack Beckley Friendship Tournament', 2026, 2027);
  assert.equal(o.title, '25th Jack Beckley Friendship Tournament');
  assert.match(o.flag, /check/);
  assert.equal(newTitle('11th Thing', 2026, 2027).title, '12th Thing');
  assert.equal(newTitle('21st Thing', 2026, 2027).title, '22nd Thing');
});

test('dates are written the way the app reads them, with the right weekday', () => {
  assert.equal(formatDate('2027-03-06'), 'Saturday, March 6, 2027');
  assert.equal(formatDate('2027-08-07', '2027-08-08'), 'Saturday, August 7 – Sunday, August 8, 2027');
  assert.throws(() => formatDate('2027-02-30'));
  assert.throws(() => formatDate('2027-03-06', '2027-03-05'));
  const p = parseDates(formatDate('2027-06-12', '2027-06-20'));
  assert.deepEqual(p, { start: '2027-06-12', end: '2027-06-20' });
});

test('rules: copies the right fields, drops everything that belongs to last year', () => {
  const { entry } = buildEntry(lastYear(), { from: 2026, to: 2027, dates: { 'sample-pairs-2026': { start: '2027-03-06', confidence: 'high' } } });
  const old = lastYear();
  assert.equal(entry.id, 'sample-pairs-2027');
  assert.equal(entry.title, '2027 SWD Sample Pairs');
  assert.equal(entry.date, 'Saturday, March 6, 2027');
  for (const k of ['subtitle', 'time', 'schedule', 'format', 'formatDetails', 'club', 'fee', 'rules', 'noviceDefinition', 'livestreamNotice', 'contact', 'category']) {
    assert.deepEqual(entry[k], old[k], `${k} should be copied`);
  }
  for (const k of ['alert', 'alertLabel', 'alertDate', 'status', 'registrationUrl', 'registrationLabel', 'registrationInstructions']) {
    assert.equal(k in entry, false, `${k} must not be copied`);
  }
  assert.equal(entry.entriesStatus, 'upcoming', 'not copied from last year (it was "open"): set fresh to "upcoming"');
  assert.equal(normalizeEvent(entry, new Date('2027-01-01')).open, false);   // the entries server agrees
  assert.deepEqual(entry.flyer, { externalUrl: '', localPath: '', type: 'pdf' });
  assert.deepEqual(entry.cops, { externalUrl: '', localPath: '' });
  assert.deepEqual(entry.paypal, { system: 'none' });
  assert.equal(entry.entries.pubUrl, '');
  assert.equal(entry.liveScoring.pubUrl, '');
  assert.equal(entry.deadline, PENDING_NOTE(2027));
  // the copy is deep: editing the new entry cannot change the old one
  entry.club.name = 'Changed'; assert.equal(old.club.name, 'Sample LBC');
});

test('a field the script does not know about is not copied', () => {
  const { entry } = buildEntry(lastYear({ somethingNew: 'x', sponsorBanner: '/img/2026.png' }), { from: 2026, to: 2027, dates: {} });
  assert.equal('somethingNew' in entry, false);
  assert.equal('sponsorBanner' in entry, false);
});

test('no schedule row: the date is a clear "Date to be confirmed" that the app and the server read as no date', () => {
  const { entry } = buildEntry(lastYear(), { from: 2026, to: 2027, dates: {} });
  assert.equal(entry.date, DATE_TBC);
  assert.equal(parseDates(entry.date), null);                 // the app: no dates, shown but never "past"
  const n = normalizeEvent(entry, new Date('2027-01-01'));
  assert.equal(n.open, false);                                // the entry server: not open, not "closed" either
});

test('the visible note cannot be mistaken for a deadline or for "entries open"', () => {
  const note = PENDING_NOTE(2027);
  assert.match(note, /^Details for 2027 are being confirmed\./);
  assert.match(note, /flyer will be posted here when it is ready/);
  // the same words the app looks for in assets/app/app.js (deadlineDate): none of them are in the note
  assert.equal(/(deadline|last date|received by|close[sd]?\b|no later than|\bby\b)/i.test(note), false);
  assert.equal(/\b(open|opens|limited|capped)\b/i.test(note), false);
  assert.equal(deadlineDate({ date: 'Saturday, March 6, 2027', deadline: note }), null);
});

test('planning: only additions, existing ids skipped, not-rolled-over ids reported', () => {
  const events = [lastYear(), { id: 'test-page', title: 'Test', date: 'Test page' }, lastYear({ id: 'other-2026', title: '2026 Other' }), lastYear({ id: 'other-2027', title: '2027 Other' })];
  const plan = planRollover({ events }, { from: 2026, to: 2027, dates: {} });
  assert.deepEqual(plan.created.map((c) => c.entry.id), ['sample-pairs-2027']);
  assert.equal(plan.skipped.length, 3);
});

test('--write on a file: 2026 entries untouched, new ids unique, nothing from last year, not open; second run adds nothing', () => {
  const events = [lastYear(), lastYear({ id: 'second-2026', title: '2026 Second', status: undefined, entriesStatus: 'open' }), { id: 'test-page', title: 'Test', date: 'Test page' }];
  const file = tmpFile(events);
  const before = readFileSync(file, 'utf8');
  const dates = join(mkdtempSync(join(tmpdir(), 'rollover-d-')), 'd.json');
  writeFileSync(dates, JSON.stringify({ dates: { 'sample-pairs-2026': { start: '2027-03-06', confidence: 'high' } } }));

  // dry run changes nothing
  run(['--from', '2026', '--to', '2027', '--file', file, '--dates', dates], silent);
  assert.equal(readFileSync(file, 'utf8'), before);

  run(['--from', '2026', '--to', '2027', '--write', '--file', file, '--dates', dates], silent);
  const after = readFileSync(file, 'utf8');
  const out = JSON.parse(after).events;
  assert.equal(out.length, 5);
  // 2026 entries untouched (same content, same order)
  assert.deepEqual(out.slice(0, 3), JSON.parse(before).events);
  // the old text is the same up to the one comma that joins the lists
  assert.ok(after.startsWith(before.slice(0, before.lastIndexOf('\n  ]\n}'))));
  // ids unique and well-formed
  const ids = out.map((e) => e.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const id of ids.slice(3)) assert.match(id, /^[a-z0-9-]+$/);
  // nothing from last year, not open
  for (const e of out.slice(3)) {
    assert.deepEqual(Object.keys(e).filter((k) => ['alert', 'alertLabel', 'status', 'registrationUrl'].includes(k)), []);
    assert.equal(e.entriesStatus, 'upcoming');
    assert.equal(/squarespace|docs\.google\.com|\/pdfs\/|forms\.gle/.test(JSON.stringify(e)), false);
    assert.equal(entriesExplicitlyOpen(e, '2027-01-01'), false);
  }
  assert.equal(out[3].date, 'Saturday, March 6, 2027');
  assert.equal(out[4].date, DATE_TBC);

  // second run: nothing added, file byte-for-byte the same
  run(['--from', '2026', '--to', '2027', '--write', '--file', file, '--dates', dates], silent);
  assert.equal(readFileSync(file, 'utf8'), after);
});

test('a file that does not end the expected way is refused, not rewritten', () => {
  assert.throws(() => appendEntries('{"events":[]}', [{ id: 'x' }]), /not touching it/);
});

// ---------------------------------------------------------------------------------------------
// The real file: the 2027 entries that were added on top of the 2026 ones
// ---------------------------------------------------------------------------------------------
const old26 = real.filter((e) => /(^|-)2026(-|$)/.test(e.id));
const new27 = real.filter((e) => /(^|-)2027(-|$)/.test(e.id));

test('events-data.json: every 2026 tournament has exactly one 2027 entry, ids unique and well-formed', () => {
  const ids = real.map((e) => e.id);
  assert.equal(new Set(ids).size, ids.length, 'duplicate id');
  for (const id of ids) assert.match(id, /^[a-z0-9-]+$/);
  assert.equal(new27.length, old26.length);
  for (const o of old26) assert.ok(ids.includes(newId(o.id, 2026, 2027)), `no 2027 entry for ${o.id}`);
});

test('events-data.json: no 2027 entry shares last year\'s flyer, sheets, PayPal button, alert or status', () => {
  // These must keep holding after people edit the 2027 entries: a 2027 entry gets its own flyer, sheets and button.
  const urls = (e) => [e.flyer?.localPath, e.flyer?.externalUrl, e.cops?.localPath, e.cops?.externalUrl, e.entries?.pubUrl, e.liveScoring?.pubUrl,
    e.registrationUrl, e.paypal?.buttonName, e.paypal?.containerSuffix].filter(Boolean);
  for (const o of old26) {
    const e = real.find((x) => x.id === newId(o.id, 2026, 2027));
    for (const u of urls(e)) assert.equal(urls(o).includes(u), false, `${e.id} reuses ${u}`);
    for (const k of ['alert', 'alertLabel', 'alertDate', 'status']) {
      if (o[k] !== undefined) assert.notEqual(e[k], o[k], `${e.id} carries ${k} from ${o.id}`);
    }
    assert.notEqual(e.status, 'cancelled', `${e.id} cancelled`);
  }
});

test('events-data.json: a 2027 entry that still has the "being confirmed" note and entriesStatus "upcoming" is not open and sends no alert', () => {
  const pending = new27.filter((e) => e.deadline === PENDING_NOTE(2027));
  for (const e of pending) {
    assert.equal(entriesExplicitlyOpen(e, '2027-01-01'), false, `${e.id} looks open`);
    assert.equal(deadlineDate(e), null, `${e.id} has a deadline the app would act on`);
    assert.equal(normalizeEvent(e, new Date('2027-01-01')).deadlineAt, null);
    assert.equal(e.entriesStatus, 'upcoming');
    assert.equal(normalizeEvent(e, new Date('2027-01-01')).open, false);
    assert.equal(normalizeEvent({ ...e, date: 'Saturday, March 6, 2027' }, new Date('2027-01-01')).open, false);   // even with a date
  }
  assert.equal(entriesOpenAlerts(old26, old26.concat(pending), '2026-12-11').length, 0);
  assert.equal(diffNotifications(old26, old26.concat(pending), [], [], '2026-12-11').length, 0);
});

test('events-data.json: each 2027 date is a real 2027 date with the right weekday, or "Date to be confirmed"', () => {
  const WD = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  for (const e of new27) {
    if (e.date === DATE_TBC) { assert.equal(parseDates(e.date), null); continue; }
    const p = parseDates(e.date);
    assert.ok(p && p.start.startsWith('2027-') && p.end.startsWith('2027-'), `${e.id}: ${e.date}`);
    const first = /^(\w+), \w+ \d+/.exec(e.date)[1];
    assert.equal(WD[new Date(p.start + 'T12:00:00Z').getUTCDay()], first, `${e.id} weekday`);
  }
});

test('the schedule file names real 2026 entries, and its dates agree with Anne\'s weekdays', () => {
  const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const ids26 = new Set(old26.map((e) => e.id));
  for (const [id, d] of Object.entries(datesFile.dates)) {
    assert.ok(ids26.has(id), `schedule file names ${id}, not a 2026 entry`);
    assert.ok(d.start.startsWith('2027-'));
    const m = /^\w+ \d+\w+-(Mon|Tue|Wed|Thu|Fri|Sat|Sun)\b/.exec(d.anneRow);
    if (m) assert.equal(WD[new Date(d.start + 'T12:00:00Z').getUTCDay()], m[1], `${id}: start date is not a ${m[1]}`);
  }
  assert.equal(NOT_COPIED_FIELDS.includes('entriesStatus'), true);
});
