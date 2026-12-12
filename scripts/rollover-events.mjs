#!/usr/bin/env node
// Year rollover for events-data.json.
//
// Makes one new entry for every tournament of the old year, so the person who has the flyer only fixes
// what changed. Read docs/ROLLOVER.md first.
//
//   node scripts/rollover-events.mjs --from 2026 --to 2027            dry run: prints what it would do
//   node scripts/rollover-events.mjs --from 2026 --to 2027 --write    adds the entries to events-data.json
//
// Options:
//   --dates <file>   dates from the division's preliminary schedule (default scripts/rollover-dates/<to>.json
//                    when that file exists; without it every date is "Date to be confirmed")
//   --file <file>    events file to read and write (default events-data.json)
//
// Rules (they are tested in tests/rollover-events.test.js):
//   - Only additions. The old-year entries are never touched: new entries are appended as text after the
//     last existing entry, so every earlier byte of the file stays as it was.
//   - Copied: subtitle, time, schedule, format, formatDetails, club, fee, rules, noviceDefinition,
//     livestreamNotice, contact, category (and feeUnit / freeEntry when an entry has them).
//   - NOT copied, because they belong to the old year: flyer, cops (conditions of play), paypal, entries,
//     liveScoring, registrationUrl / registrationLabel / registrationInstructions, the deadline, alert /
//     alertLabel / alertDate, status, entriesStatus. The new entry gets entriesStatus "upcoming" and no
//     parseable deadline, so the app shows it as "Upcoming", never as "Entries open", and the entries server
//     does not take entries for it. A person changes entriesStatus to "open" when the organizer opens entries.
//   - Anything not on the copied list is dropped, so a new field cannot slip across by accident.
//   - Running it twice adds nothing: an id that already exists is skipped.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

export const COPIED_FIELDS = [
  'subtitle', 'time', 'schedule', 'format', 'formatDetails', 'club', 'fee', 'feeUnit', 'freeEntry',
  'rules', 'noviceDefinition', 'livestreamNotice', 'contact', 'category',
];
export const NOT_COPIED_FIELDS = [
  'flyer', 'cops', 'paypal', 'entries', 'liveScoring', 'registrationUrl', 'registrationLabel',
  'registrationInstructions', 'deadline', 'alert', 'alertLabel', 'alertDate', 'status', 'entriesStatus',
];
export const DATE_TBC = 'Date to be confirmed';
// The visible note. It goes in the `deadline` field (shown as the entry line on the website and in the app).
// It is not an `alert`: an alert on every new entry would put dozens of notices in the app's bell and home screen.
// The wording must not look like a deadline to the app (no "by", "close", "open", month names): see the tests.
export const PENDING_NOTE = (year) => `Details for ${year} are being confirmed. The flyer will be posted here when it is ready.`;

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

function isoParts(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso));
  if (!m) throw new Error(`Bad date "${iso}" (expected YYYY-MM-DD)`);
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) throw new Error(`Not a real date: ${iso}`);
  return { y, mo, d, wd: WEEKDAYS[dt.getUTCDay()], month: MONTHS[mo - 1] };
}

// "Saturday, March 6, 2027" or "Saturday, August 7 – Sunday, August 8, 2027" (the way the existing entries are written;
// the app and the website read the first month/day and the year out of it).
export function formatDate(start, end) {
  const a = isoParts(start);
  if (!end || end === start) return `${a.wd}, ${a.month} ${a.d}, ${a.y}`;
  const b = isoParts(end);
  if (b.y !== a.y || end < start) throw new Error(`End date ${end} must be on or after ${start}, in the same year`);
  return `${a.wd}, ${a.month} ${a.d} – ${b.wd}, ${b.month} ${b.d}, ${b.y}`;
}

export function newId(id, from, to) {
  const re = new RegExp(`(^|-)${from}(-|$)`);
  return re.test(id) ? id.replace(re, `$1${to}$2`) : null;
}

const ordSuffix = (n) => (n % 100 >= 11 && n % 100 <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] || 'th'));

// "2026 SWD Mixed Pairs" -> "2027 SWD Mixed Pairs". A title with no year but a leading ordinal ("24th Jack Beckley ...")
// moves its ordinal on by the number of years ("25th ..."); the entry is flagged so a person confirms it.
export function newTitle(title, from, to) {
  const t = String(title || '');
  const yr = new RegExp(`\\b${from}\\b`);
  if (yr.test(t)) return { title: t.replace(new RegExp(`\\b${from}\\b`, 'g'), String(to)), flag: null };
  const o = /^(\d+)(st|nd|rd|th)\b/.exec(t);
  if (o) {
    const n = Number(o[1]) + (to - from);
    return { title: `${n}${ordSuffix(n)}${t.slice(o[0].length)}`, flag: `title ordinal moved from ${o[1]}${o[2]} to ${n}${ordSuffix(n)}: check it` };
  }
  return { title: t, flag: 'title has no year: check it' };
}

// Text that was true last year and a person must look at: a year, an ordinal or "inaugural", or a month and day.
const MONTH_DAY = /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+\d{1,2}\b/i;
export function staleHints(e, to) {
  const hints = [];
  const text = (v) => (Array.isArray(v) ? v.join(' | ') : String(v || ''));
  for (const k of ['title', 'subtitle', 'formatDetails', 'schedule', 'fee', 'rules', 'noviceDefinition', 'livestreamNotice']) {
    const s = text(e[k]);
    const yrs = [...new Set((s.match(/\b20[12]\d\b/g) || []))].filter((y) => Number(y) !== to);
    if (yrs.length) hints.push(`${k} mentions ${yrs.join(', ')}`);
    else if (MONTH_DAY.test(s)) hints.push(`${k} mentions a date`);
    if ((k === 'title' || k === 'subtitle') && /\b(inaugural|\d+(?:st|nd|rd|th)|annual|first|second)\b/i.test(s)) hints.push(`${k} says "${(/\b(inaugural|\d+(?:st|nd|rd|th)|annual|first|second)\b/i.exec(s))[0]}"`);
  }
  return hints;
}

export function buildEntry(old, { from, to, dates }) {
  const id = newId(old.id, from, to);
  const t = newTitle(old.title, from, to);
  const flags = [];
  if (t.flag) flags.push(t.flag);
  const d = dates && dates[old.id];
  let dateText = DATE_TBC, dateSource = 'to be confirmed (no row in the schedule file)';
  if (d) {
    if (!String(d.start).startsWith(`${to}-`)) throw new Error(`${old.id}: schedule date ${d.start} is not in ${to}`);
    dateText = formatDate(d.start, d.end);
    dateSource = `schedule${d.confidence === 'check' ? ' (check)' : ''}`;
    if (d.confidence === 'check') flags.push(`date match needs a look: ${d.note || 'see the schedule file'}`);
    else if (d.note) flags.push(d.note);
  }
  const entry = { id, title: t.title };
  for (const k of ['subtitle']) if (k in old) entry[k] = structuredClone(old[k]);
  entry.date = dateText;
  for (const k of COPIED_FIELDS) if (k !== 'subtitle' && k !== 'category' && k in old) entry[k] = structuredClone(old[k]);
  entry.deadline = PENDING_NOTE(to);
  entry.entriesStatus = 'upcoming';   // set fresh, never copied: entries are not open until a person changes this to "open"
  // Empty shells in the same shape as the existing entries, so every page that reads them behaves as for "no flyer yet".
  entry.flyer = { externalUrl: '', localPath: '', type: 'pdf' };
  entry.cops = { externalUrl: '', localPath: '' };
  entry.paypal = { system: 'none' };
  entry.entries = { pubUrl: '', height: 400 };
  entry.liveScoring = { pubUrl: '', height: 1800, width: '100%' };
  if ('category' in old) entry.category = old.category;
  const hints = staleHints(entry, to);
  return { entry, dateSource, flags: flags.concat(hints.map((h) => `copied text: ${h}`)), dateText };
}

// Pure planning step: no files touched.
export function planRollover(data, { from, to, dates }) {
  const events = data.events || [];
  const have = new Set(events.map((e) => e.id));
  const created = [], skipped = [];
  for (const old of events) {
    const id = newId(old.id, from, to);
    if (!id) { skipped.push({ id: old.id, reason: `id has no ${from} in it (test page or one-off), not rolled over` }); continue; }
    if (have.has(id)) { skipped.push({ id: old.id, reason: `${id} already exists` }); continue; }
    have.add(id);
    created.push({ from: old.id, ...buildEntry(old, { from, to, dates }) });
  }
  const unusedDates = Object.keys(dates || {}).filter((k) => !events.some((e) => e.id === k));
  return { created, skipped, unusedDates };
}

// Appends the new entries as text after the last existing entry, so the old text is not rewritten at all.
export function appendEntries(text, entries) {
  const m = /\n {2}\]\n\}\n?$/.exec(text);
  if (!m) throw new Error('events-data.json does not end the way this script expects ("  ]" then "}"); not touching it');
  const body = entries.map((e) => JSON.stringify(e, null, 2).split('\n').map((l) => '    ' + l).join('\n')).join(',\n');
  return text.slice(0, m.index) + ',\n' + body + '\n  ]\n}\n';
}

export function loadDates(path) {
  if (!path || !existsSync(path)) return null;
  const j = JSON.parse(readFileSync(path, 'utf8'));
  return j.dates || {};
}

function parseArgs(argv) {
  const o = { write: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--write') o.write = true;
    else if (a === '--from') o.from = Number(argv[++i]);
    else if (a === '--to') o.to = Number(argv[++i]);
    else if (a === '--dates') o.dates = argv[++i];
    else if (a === '--file') o.file = argv[++i];
    else throw new Error(`Unknown option ${a}`);
  }
  return o;
}

export function run(argv, log = console.log) {
  const o = parseArgs(argv);
  if (!Number.isInteger(o.from) || !Number.isInteger(o.to) || o.to <= o.from) throw new Error('Give --from YEAR and --to YEAR, for example: --from 2026 --to 2027');
  const file = o.file || join(ROOT, 'events-data.json');
  const datesPath = o.dates || join(ROOT, 'scripts', 'rollover-dates', `${o.to}.json`);
  const dates = loadDates(datesPath);
  const text = readFileSync(file, 'utf8');
  const data = JSON.parse(text);
  const plan = planRollover(data, { from: o.from, to: o.to, dates: dates || {} });

  log(`${o.write ? 'WRITE' : 'DRY RUN'}: ${o.from} -> ${o.to}   file: ${file}`);
  log(dates ? `Dates from: ${datesPath}` : `No dates file at ${datesPath}: every date will be "${DATE_TBC}".`);
  log('');
  for (const c of plan.created) {
    log(`+ ${c.entry.id}`);
    log(`    title: ${c.entry.title}`);
    log(`    date:  ${c.dateText}   [${c.dateSource}]`);
    for (const f of c.flags) log(`    ! ${f}`);
  }
  for (const s of plan.skipped) log(`- skipped ${s.id}: ${s.reason}`);
  for (const u of plan.unusedDates) log(`? dates file names ${u}, which is not in the events file`);
  const withDate = plan.created.filter((c) => c.dateText !== DATE_TBC).length;
  log('');
  log(`${plan.created.length} entries to create (${withDate} with a date from the schedule, ${plan.created.length - withDate} "${DATE_TBC}"), ${plan.skipped.length} skipped.`);

  if (!o.write) { log('Dry run only. Nothing was changed. Add --write to save.'); return plan; }
  if (!plan.created.length) { log('Nothing to add. File not changed.'); return plan; }
  const next = appendEntries(text, plan.created.map((c) => c.entry));
  if (!next.startsWith(text.slice(0, text.search(/\n {2}\]\n\}\n?$/)))) throw new Error('Internal check failed: old text would change. Nothing written.');
  const check = JSON.parse(next);
  if (check.events.length !== data.events.length + plan.created.length) throw new Error('Internal check failed: entry count. Nothing written.');
  writeFileSync(file, next);
  log(`Wrote ${plan.created.length} entries to ${file}.`);
  return plan;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { run(process.argv.slice(2)); } catch (e) { console.error(`Error: ${e.message}`); process.exit(1); }
}
