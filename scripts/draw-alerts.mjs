// Works out which tournaments have a draw that was not out before. Pure functions, no network.
//
// "The draw is out" is read from what the app itself shows on the Draw tab:
//   - a draw link in events-data.json (liveScoring.pubUrl or liveScoring.sheets),
//   - a "draw" row in the Supabase table event_links (the way the draw links are normally added, without a deploy),
//   - a gated draw (api/_lib/gatedScoring.js) whose opening time has passed.
// Nothing here can see inside the Google Sheet, so an alert means "a draw link now exists", not "the sheet has teams in it".
// Add the draw link when the draw is ready, not earlier, or people are told too soon.

const nice = (e) => String((e && (e.title || e.id)) || 'A tournament').replace(/^20\d\d\s+/, '');
const validId = (v) => /^[a-z0-9-]{3,80}$/.test(String(v || ''));
const isUrl = (u) => /^https:\/\//.test(String(u || '').trim());
export const MAX_NEW_AT_ONCE = 8;   // more new draws than this in one run means something is off: record them, send nothing

// Map of event id -> signature of its draw, for every event that has one right now.
export function drawsNow(events, linkRows, gated, now = new Date()) {
  const out = new Map();
  const add = (id, sig) => { if (validId(id) && sig) out.set(id, (out.get(id) ? out.get(id) + ' ' : '') + sig); };
  for (const e of events || []) {
    const ls = (e && e.liveScoring) || {};
    if (isUrl(ls.pubUrl)) add(e.id, ls.pubUrl.trim());
    for (const s of ls.sheets || []) if (s && isUrl(s.url)) add(e.id, s.url.trim());
  }
  for (const r of linkRows || []) if (r && r.kind === 'draw' && isUrl(r.url)) add(r.event_id, String(r.url).trim());
  for (const [id, g] of Object.entries(gated || {})) if (g && new Date(g.opensAt).getTime() <= now.getTime()) add(id, 'opens ' + g.opensAt);
  return out;
}

const closed = (e) => /cancel|postpon/i.test(String((e && e.status) || ''));

// state: null the first time (everything now is recorded as already known, nobody is alerted), then { seen: { eventId: date } }.
// resultEventIds: Set of event ids that already have results (the draw no longer matters for them).
// Returns { alerts: [{ key, notification }], quiet: [eventIds to record without alerting], baseline, tooMany }.
export function drawAlerts(events, draws, state, resultEventIds = new Set()) {
  const known = new Map((events || []).map((e) => [e.id, e]));
  if (!state || !state.seen) return { alerts: [], quiet: [...draws.keys()], baseline: true, tooMany: false };
  const alerts = [], quiet = [];
  for (const id of draws.keys()) {
    if (state.seen[id]) continue;                       // alerted (or known) before: never again
    const e = known.get(id);
    if (!e || closed(e)) continue;                      // unknown or cancelled: not recorded, looked at again next time
    if (resultEventIds.has(id)) { quiet.push(id); continue; }
    alerts.push({ key: id, notification: { eventId: id, kind: 'draw', title: 'The draw is out', body: `${nice(e)}: the draw has been posted. Tap to see it.` } });
  }
  if (alerts.length > MAX_NEW_AT_ONCE) return { alerts: [], quiet: [...quiet, ...alerts.map((a) => a.key)], baseline: false, tooMany: true };
  return { alerts, quiet, baseline: false, tooMany: false };
}
