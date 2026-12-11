// Alerts for the tournaments a person saved: draw out, date changes, results, livestream. No network, no database, nothing is sent.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { drawsNow, drawAlerts, MAX_NEW_AT_ONCE } from '../scripts/draw-alerts.mjs';
import { diffNotifications } from '../scripts/diff-notifications.mjs';
import { liveAlerts } from '../scripts/live-alerts.mjs';
import { notify } from '../api/push/_lib/notify.js';

const ROOT = new URL('..', import.meta.url).pathname;
const ev = (id, o = {}) => ({ id, title: `2026 ${id}`, date: 'Saturday, May 2, 2026', time: '9:00 AM', liveScoring: { pubUrl: '', height: 1800 }, ...o });
const SHEET = (n) => `https://docs.google.com/spreadsheets/d/e/${n}/pubhtml`;
const NOW = new Date('2026-05-01T12:00:00Z');

// The same rule the database function applies (member-platform/supabase/0015_player_alerts.sql): a phone is alerted for an
// event it listed, or for any non-player event if it listed 'all'.
const phones = [
  { token: 'saver-a', platform: 'android', event_ids: ['alpha-2026'] },
  { token: 'saver-b', platform: 'android', event_ids: ['beta-2026', 'alpha-2026'] },
  { token: 'everything', platform: 'android', event_ids: ['all'] },
  { token: 'saved-nothing', platform: 'android', event_ids: [] },
];
function lookup(events) {
  return phones.flatMap((d) => events.filter((e) => d.event_ids.includes(e) || (!e.startsWith('player--') && d.event_ids.includes('all'))).map((e) => ({ token: d.token, event_id: e, platform: d.platform })));
}
function fakeFetch() {
  const sent = [];
  const f = async (url, opt) => {
    const body = opt && opt.body ? JSON.parse(opt.body) : null;
    if (url.endsWith('/devices_for_events')) return { ok: true, status: 200, json: async () => lookup(body.p_events) };
    if (new URL(url).hostname === 'fcm.googleapis.com') { sent.push({ token: body.message.token, url: body.message.data.url, title: body.message.notification.title }); return { ok: true, status: 200, text: async () => '' }; }
    return { ok: true, status: 200, json: async () => ({}), text: async () => '' };
  };
  return { f, sent };
}
const env = { SUPABASE_URL: 'https://x.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'k', FIREBASE_PROJECT_ID: 'p', NOTIFY_LIVE: 'true' };
const send = (list) => { const { f, sent } = fakeFetch(); return notify(list, { env, fetch: f, accessToken: async () => 'b' }).then((out) => ({ out, sent })); };

test('draw: a draw is found in the file, in event_links, and in a gated event that has opened', () => {
  const events = [ev('alpha-2026', { liveScoring: { pubUrl: SHEET('a') } }), ev('beta-2026'), ev('gamma-2026', { liveScoring: { pubUrl: '', sheets: [{ label: 'Green 1', url: SHEET('g1') }] } }), ev('delta-2026', { liveScoring: { gated: true } })];
  const rows = [{ event_id: 'beta-2026', kind: 'draw', url: SHEET('b') }, { event_id: 'beta-2026', kind: 'entries', url: SHEET('entries') }];
  const gated = { 'delta-2026': { opensAt: '2026-05-02T07:00:00-07:00' } };
  assert.deepEqual([...drawsNow(events, rows, gated, NOW).keys()].sort(), ['alpha-2026', 'beta-2026', 'gamma-2026']);   // delta not open yet; the entries row is not a draw
  assert.ok(drawsNow(events, rows, gated, new Date('2026-05-02T15:00:00Z')).has('delta-2026'));                       // after 7:00 AM Pacific it is open
});

test('draw: the first run records what exists and alerts nobody', () => {
  const events = [ev('alpha-2026', { liveScoring: { pubUrl: SHEET('a') } })];
  const out = drawAlerts(events, drawsNow(events, [], {}, NOW), null);
  assert.equal(out.baseline, true); assert.equal(out.alerts.length, 0); assert.deepEqual(out.quiet, ['alpha-2026']);
});

test('draw: a draw that appears later alerts once, then never again', () => {
  const events = [ev('alpha-2026'), ev('beta-2026')];
  let state = { seen: {} };
  const rows = [{ event_id: 'alpha-2026', kind: 'draw', url: SHEET('a') }];
  const first = drawAlerts(events, drawsNow(events, rows, {}, NOW), state);
  assert.equal(first.alerts.length, 1);
  assert.equal(first.alerts[0].notification.kind, 'draw');
  assert.match(first.alerts[0].notification.body, /alpha-2026: the draw has been posted/);
  state = { seen: { 'alpha-2026': '2026-05-01' } };                                   // the runner records it after a real send
  assert.equal(drawAlerts(events, drawsNow(events, rows, {}, NOW), state).alerts.length, 0);
  // the link is edited (new URL) or removed and put back: still the same draw, still one alert
  const edited = [{ event_id: 'alpha-2026', kind: 'draw', url: SHEET('a2') }];
  assert.equal(drawAlerts(events, drawsNow(events, edited, {}, NOW), state).alerts.length, 0);
  assert.equal(drawAlerts(events, drawsNow(events, [], {}, NOW), state).alerts.length, 0);
});

test('draw: cancelled events and unknown ids are skipped; events that already have results are recorded quietly; a flood sends nothing', () => {
  const events = [ev('a-2026'), ev('b-2026', { status: 'cancelled' }), ev('c-2026')];
  const rows = ['a-2026', 'b-2026', 'c-2026', 'ghost-2026'].map((id) => ({ event_id: id, kind: 'draw', url: SHEET(id) }));
  const out = drawAlerts(events, drawsNow(events, rows, {}, NOW), { seen: {} }, new Set(['c-2026']));
  assert.deepEqual(out.alerts.map((a) => a.key), ['a-2026']); assert.deepEqual(out.quiet, ['c-2026']);
  const many = Array.from({ length: MAX_NEW_AT_ONCE + 1 }, (_, i) => ev('e' + i + '-2026'));
  const flood = drawAlerts(many, drawsNow(many, many.map((e) => ({ event_id: e.id, kind: 'draw', url: SHEET(e.id) })), {}, NOW), { seen: {} });
  assert.equal(flood.alerts.length, 0); assert.equal(flood.tooMany, true); assert.equal(flood.quiet.length, many.length);
});

test('sender: a draw alert reaches phones that saved that tournament (and phones set to every tournament), opens the Draw tab, and no one else', async () => {
  const { out, sent } = await send([{ eventId: 'alpha-2026', kind: 'draw', title: 'The draw is out', body: 'Alpha: the draw has been posted. Tap to see it.' }]);
  assert.deepEqual(sent.map((s) => s.token).sort(), ['everything', 'saver-a', 'saver-b']);
  assert.ok(sent.every((s) => s.url === '/app/events/alpha-2026?tab=draw'));
  assert.equal(out.alerts[0].kind, 'draw');
  const beta = await send([{ eventId: 'beta-2026', kind: 'draw', title: 'The draw is out', body: 'Beta: the draw has been posted. Tap to see it.' }]);
  assert.deepEqual(beta.sent.map((s) => s.token).sort(), ['everything', 'saver-b']);          // saver-a did not save beta
});

test('date change: only the phones that saved that tournament are told', async () => {
  const before = [ev('alpha-2026'), ev('beta-2026')], after = [ev('alpha-2026', { date: 'Sunday, May 3, 2026' }), ev('beta-2026')];
  const list = diffNotifications(before, after, [], []);
  assert.equal(list.length, 1); assert.equal(list[0].eventId, 'alpha-2026');
  const { sent } = await send(list);
  assert.deepEqual(sent.map((s) => s.token).sort(), ['everything', 'saver-a', 'saver-b']);
});

test('results: the alert uses the same event ids as the app (eventId, string or list), so saved tournaments match', () => {
  const events = [ev('mens-nationals-singles-2026', { title: '2026 Men Nationals Singles' }), ev('a-open-2026'), ev('b-open-2026')];
  const out = diffNotifications(events, events, [], [
    { id: 'mens-singles-playdowns-2026', eventId: 'mens-nationals-singles-2026', eventUrl: 'https://www.swlawnbowls.org/2026-tournaments-events/x', divisions: [] },
    { id: 'southwest-open-2026', eventId: ['a-open-2026', 'b-open-2026'], divisions: [] },
    { id: 'plain-2026', eventUrl: '/event?id=a-open-2026', divisions: [] },
  ]);
  assert.deepEqual(out.map((n) => n.eventId), ['mens-nationals-singles-2026', 'a-open-2026', 'b-open-2026', 'a-open-2026']);
  assert.ok(out.every((n) => n.kind === 'results'));
});

test('livestream: a stream tied to a tournament alerts under that tournament; one without stays as before', () => {
  const at = new Date('2026-11-22T16:47:00Z');   // 13 minutes before 09:00 Pacific
  const s = [{ date: '2026-11-22', start: '09:00', title: 'SWD Five Man All-Star', venue: 'Newport Harbor', eventId: 'mens-5-man-all-star-2026' }, { date: '2026-11-22', start: '09:00', title: 'Other', venue: 'X' }];
  const out = liveAlerts(s, at);
  assert.equal(out[0].notification.eventId, 'mens-5-man-all-star-2026');
  assert.equal(out[1].notification.eventId, 'live-stream');
  assert.equal(liveAlerts([{ ...s[0], eventId: 'Bad Id!' }], at)[0].notification.eventId, 'live-stream');
});

test('streams-data.json: any eventId names a real tournament', () => {
  const ids = new Set(JSON.parse(fs.readFileSync(ROOT + 'events-data.json', 'utf8')).events.map((e) => e.id));
  for (const s of JSON.parse(fs.readFileSync(ROOT + 'streams-data.json', 'utf8')).streams) if (s.eventId != null) assert.ok(ids.has(s.eventId), s.eventId);
});

test('app: alerts follow the saved list only for phones set to "saved"; older phones keep every tournament; the list is only sent while alerts are on', () => {
  const src = fs.readFileSync(ROOT + 'assets/app/app.js', 'utf8');
  assert.match(src, /function pushScope\(\) \{ return store\('pushScope'\) === 'saved' \? 'saved' : 'all'; \}/);
  assert.match(src, /if \(pushScope\(\) !== 'saved'\) return \['all'\];/);
  assert.match(src, /alertScopeIds\(\)\.concat\(followedPlayers\(\)/);
  assert.match(src, /store\('saved', s\);\s*\n\s*syncDeviceEvents\(true\);/);
  assert.match(src, /function syncDeviceEvents\(onlyIfPending\) \{\s*\n\s*var tok = store\('pushToken'\);\s*\n\s*if \(!tok \|\| !memberSession\(\) \|\| !pushPlugin\(\)\) return;/);
  assert.match(src, /if \(!store\('pushScope'\)\) store\('pushScope', 'saved'\);/);
  assert.match(src, /\(\\\?tab=\(draw\|results\)\)\?/);   // tapping a draw alert may open the Draw tab
});

// Runs the real script against a local fake of the public event_links table and of the alert sender.
test('notify-draws script: first run is silent, a new draw is sent once, a dry run is not recorded', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'draws-'));
  const events = [ev('alpha-2026', { liveScoring: { pubUrl: SHEET('a') } }), ev('beta-2026')];
  fs.writeFileSync(path.join(dir, 'events-data.json'), JSON.stringify({ events }));
  fs.writeFileSync(path.join(dir, 'results-data.json'), JSON.stringify({ tournaments: [] }));
  let links = [{ event_id: 'alpha-2026', kind: 'draw', url: SHEET('a') }], live = false, posts = [], answer = null;
  const srv = http.createServer((req, res) => {
    if (req.url.startsWith('/rest/v1/event_links')) { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(links)); return; }
    let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => { posts.push(JSON.parse(b)); res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(answer || { live, failed: 0, sent: 1, alerts: [] })); });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  // run the child asynchronously so the fake server can answer it
  const runAsync = () => new Promise((resolve) => {
    {
      const c = spawn(process.execPath, [ROOT + 'scripts/notify-draws.mjs'], { cwd: dir, env: { PATH: process.env.PATH, SUPABASE_URL: base, SUPABASE_ANON_KEY: 'anon', NOTIFY_URL: base + '/notify', NOTIFY_SECRET: 's' } });
      let o = ''; c.stdout.on('data', (d) => { o += d; }); c.stderr.on('data', (d) => { o += d; });
      c.on('close', (code) => resolve({ code, o }));
    }
  });
  try {
    let r = await runAsync();
    assert.match(r.o, /First run: recorded 2 draws/);   // alpha, and the gated All Comers draw that opened in September assert.equal(posts.length, 0);
    links = [...links, { event_id: 'beta-2026', kind: 'draw', url: SHEET('b') }];
    r = await runAsync();                                   // dry run: the site answers live:false
    assert.equal(posts.length, 1); assert.equal(posts[0].notifications[0].kind, 'draw'); assert.equal(posts[0].notifications[0].eventId, 'beta-2026');
    assert.match(r.o, /Not recorded as sent/);
    live = true;
    await runAsync();                                       // real send: recorded
    assert.equal(posts.length, 2);
    await runAsync();                                       // nothing left to send
    assert.equal(posts.length, 2);
    // some phones fail, others get it: recorded, so the next run does not send it again to the phones that already got it
    links = [...links, { event_id: 'gamma-2026', kind: 'draw', url: SHEET('g') }]; events.push(ev('gamma-2026'));
    fs.writeFileSync(path.join(dir, 'events-data.json'), JSON.stringify({ events }));
    answer = { live: true, failed: 2, sent: 3 };
    await runAsync(); assert.equal(posts.length, 3);
    await runAsync(); assert.equal(posts.length, 3);
    // every delivery fails: tried again next time
    links = [...links, { event_id: 'delta-2026', kind: 'draw', url: SHEET('d') }]; events.push(ev('delta-2026'));
    fs.writeFileSync(path.join(dir, 'events-data.json'), JSON.stringify({ events }));
    answer = { live: true, failed: 2, sent: 0 };
    await runAsync(); await runAsync(); assert.equal(posts.length, 5);
    assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(path.join(dir, '.draw-seen.json'), 'utf8')).seen).sort(), ['all-comers-open-pairs-2026', 'alpha-2026', 'beta-2026', 'gamma-2026']);
  } finally { srv.close(); }
});

test('player and results alerts for a result linked to several events: a phone gets the player alert only', async () => {
  const events = [ev('a-open-2026'), ev('b-open-2026')];
  const list = diffNotifications(events, events, [], [{ id: 'sw-open', eventId: ['a-open-2026', 'b-open-2026'], divisions: [{ name: 'Open', places: [{ rank: 1, names: 'Gary Belk' }] }] }]);
  assert.ok(list.some((n) => n.kind === 'player') && list.filter((n) => n.kind === 'results').length === 2);
  const rows = [{ token: 'follower', event_id: 'player--gary-belk', platform: 'android' }, { token: 'follower', event_id: 'b-open-2026', platform: 'android' }, { token: 'other', event_id: 'b-open-2026', platform: 'android' }];
  const sent = [];
  const f = async (u, o) => { if (u.endsWith('/devices_for_events')) return { ok: true, json: async () => rows }; if (u.includes('fcm')) { const b = JSON.parse(o.body).message; sent.push(b.token + ':' + b.notification.title); return { ok: true, text: async () => '' }; } return { ok: true, text: async () => '' }; };
  await notify(list, { env, fetch: f, accessToken: async () => 'b' });
  assert.deepEqual(sent.filter((x) => x.startsWith('follower')).length, 1);
  assert.ok(sent.includes('other:Results are in'));
});
