// Run every 15 minutes by .github/workflows/notify-draws.yml. Sends "the draw is out" alerts and remembers what it already
// handled in .draw-seen.json (kept between runs by the workflow cache) so nobody is told twice.
// The first run only records which draws already exist; it sends nothing.
// Reads only: the public event_links table with the public (anon) key. It never writes to the database.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { drawsNow, drawAlerts } from './draw-alerts.mjs';
import { GATED_SCORING } from '../api/_lib/gatedScoring.js';

const SEEN = '.draw-seen.json';
const base = process.env.SUPABASE_URL, key = process.env.SUPABASE_ANON_KEY;
if (!base || !key) { console.log('SUPABASE_URL / SUPABASE_ANON_KEY not set: draw alerts are off (nothing recorded).'); process.exit(0); }

// The draw links people add without a deploy live in event_links. If they cannot be read, do nothing at all:
// treating an unreadable table as "no draws" would later make every draw look new.
let rows;
try {
  const r = await fetch(`${base}/rest/v1/event_links?select=event_id,kind,url&kind=eq.draw`, { headers: { apikey: key } });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  rows = await r.json();
  if (!Array.isArray(rows)) throw new Error('not a list');
} catch (e) { console.log('Could not read event_links (' + e.message + '): nothing done.'); process.exit(0); }

const events = JSON.parse(readFileSync('events-data.json', 'utf8')).events;
const results = JSON.parse(readFileSync('results-data.json', 'utf8')).tournaments;
const resultEventIds = new Set();
for (const t of results) {
  const own = [].concat(t.eventId || []);
  const m = /^\/event\?id=([a-z0-9-]+)$/.exec(String(t.eventUrl || ''));
  (own.length ? own : [m ? m[1] : t.id]).forEach((id) => resultEventIds.add(id));
}
const state = existsSync(SEEN) ? JSON.parse(readFileSync(SEEN, 'utf8')) : null;
const today = new Date().toISOString().slice(0, 10);
const save = (ids) => {
  const next = { seen: { ...((state && state.seen) || {}) } };
  ids.forEach((id) => { next.seen[id] = today; });
  writeFileSync(SEEN, JSON.stringify(next));
};

const out = drawAlerts(events, drawsNow(events, rows, GATED_SCORING, new Date()), state, resultEventIds);
if (out.baseline) { save(out.quiet); console.log(`First run: recorded ${out.quiet.length} draws that already exist. No alerts.`); process.exit(0); }
if (out.tooMany) { save(out.quiet); console.log('Too many new draws at once (something looks wrong): recorded them, sent nothing.'); process.exit(0); }
if (out.quiet.length) save(out.quiet);
console.log(`Draw alerts due: ${out.alerts.length}`);
if (!out.alerts.length) process.exit(0);
const url = process.env.NOTIFY_URL, secret = process.env.NOTIFY_SECRET;
if (!url || !secret) { console.log('NOTIFY_URL / NOTIFY_SECRET not set: not sending.'); process.exit(0); }
const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-notify-secret': secret }, body: JSON.stringify({ notifications: out.alerts.map((x) => x.notification) }) });
const text = await r.text();
console.log('Site answered', r.status, text);
if (!r.ok) process.exit(1);
// Count a draw as sent only when the site really sent it (not a dry run, and not every delivery failing), so a failed one is tried again.
let ans = {}; try { ans = JSON.parse(text); } catch { /* not JSON: do not record */ }
if (!(ans.live === true && ans.failed === 0)) { console.log('Not recorded as sent (dry run or some deliveries failed): it will be tried again.'); process.exit(0); }
save(out.alerts.map((x) => x.key));
