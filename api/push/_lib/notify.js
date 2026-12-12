// Sends tournament alerts to the phones that asked for them.
// POST /api/push/notify   header: x-notify-secret   body: { notifications: [{ eventId, kind, title, body }] }
// kind is changed | results | live | player | entries ("entries are open", sent once per tournament).
// Safe by default: unless NOTIFY_LIVE is exactly "true" it only counts who WOULD get each alert.
import crypto from 'node:crypto';
import { apnsConfig, sendApns } from './apns.js';

const FCM = (project) => `https://fcm.googleapis.com/v1/projects/${project}/messages:send`;

export function secretOk(given, expected) {
  if (!expected || !given) return false;
  const a = Buffer.from(String(given)), b = Buffer.from(String(expected));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function cleanNotifications(list) {
  if (!Array.isArray(list)) return [];
  const id = (v) => (/^[a-z0-9-]{3,80}$/.test(String(v || '')) ? String(v) : '');
  return list.slice(0, 60).map((n) => ({
    eventId: String((n && n.eventId) || '').slice(0, 80),
    kind: n && (n.kind === 'results' || n.kind === 'live' || n.kind === 'player' || n.kind === 'entries' || n.kind === 'draw') ? n.kind : 'changed',
    resultId: id(n && n.resultId), forEvent: id(n && n.forEvent),
    title: String((n && n.title) || '').slice(0, 60),
    body: String((n && n.body) || '').slice(0, 200),
  })).filter((n) => /^[a-z0-9-]{3,80}$/.test(n.eventId) && n.title && n.body && (n.kind !== 'player' || (n.resultId && n.eventId.startsWith('player--'))));
}

// deps: { env, fetch, accessToken(), apns? (messages, config) for tests }
export async function notify(list, deps) {
  const { env, fetch: f } = deps;
  const items = cleanNotifications(list);
  const live = env.NOTIFY_LIVE === 'true';
  const summary = { live, alerts: [], sent: 0, failed: 0, removed: 0, skippedIos: 0, iosSent: 0, iosFailed: 0 };
  if (!items.length) return summary;
  const sb = `${env.SUPABASE_URL}/rest/v1/rpc`, hdr = { apikey: env.SUPABASE_SERVICE_ROLE_KEY, authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`, 'content-type': 'application/json' };
  const r = await f(`${sb}/devices_for_events`, { method: 'POST', headers: hdr, body: JSON.stringify({ p_events: items.map((n) => n.eventId) }) });
  if (!r.ok) throw new Error('device lookup failed: HTTP ' + r.status);
  const all = await r.json();   // [{ token, event_id, platform }]
  // Android tokens are Firebase tokens. iPhone tokens from the app are Apple tokens, which Firebase rejects, so they
  // go to Apple (apns.js). Until the Apple key is configured they are skipped.
  const apple = apnsConfig(env);
  const rows = all.filter((x) => x.platform === 'android' || (apple && x.platform === 'ios'));
  summary.skippedIos = apple ? 0 : new Set(all.filter((x) => x.platform !== 'android').map((x) => x.token)).size;
  const isIos = new Set(all.filter((x) => x.platform === 'ios').map((x) => x.token));
  const iosQueue = [];
  const dead = [];
  const project = env.FIREBASE_PROJECT_ID;
  // Google sign-in is needed only for Android phones. If it fails, those count as failed and iPhones are still sent.
  let bearer = null;
  if (live && rows.some((x) => x.platform === 'android')) {
    try { bearer = await deps.accessToken(); } catch { summary.googleError = 'Google sign-in failed'; }
  }
  // Player alerts go first. A phone that gets "X placed 1st" does not also get "Results are in" for the same event,
  // and a phone that follows two players from one result gets one alert.
  items.sort((a, b) => (b.kind === 'player') - (a.kind === 'player'));
  const gotPlayer = new Set(), gotResult = new Set(), gotPlayerFor = new Set();   // gotPlayerFor: phone|result, so a result linked to several events does not also send "Results are in"
  // "Entries are open" is sent once per tournament, ever. Each one is recorded in the database (claim_alert) just before
  // it is sent; if the record cannot be made or checked, the alert is skipped rather than risk a second one.
  const seenEntries = new Set(), claimed = [], delivered = new Map();   // delivered: claim key -> phones it reached
  summary.skippedDuplicate = 0;
  for (const n of items) {
    let tokens = [...new Set(rows.filter((x) => x.event_id === n.eventId).map((x) => x.token))];
    if (n.kind === 'player') tokens = tokens.filter((t) => !gotResult.has(t + '|' + n.resultId));
    if (n.kind === 'results') tokens = tokens.filter((t) => !gotPlayer.has(t + '|' + n.eventId) && !(n.resultId && gotPlayerFor.has(t + '|' + n.resultId)));
    if (n.kind === 'player') tokens.forEach((t) => { gotResult.add(t + '|' + n.resultId); gotPlayer.add(t + '|' + n.forEvent); gotPlayerFor.add(t + '|' + n.resultId); });
    const entry = { eventId: n.eventId, kind: n.kind, devices: tokens.length };
    summary.alerts.push(entry);
    if (n.kind === 'entries') {
      if (seenEntries.has(n.eventId)) { entry.devices = 0; summary.skippedDuplicate++; continue; }
      seenEntries.add(n.eventId);
      if (live && tokens.length) {
        const key = 'entries-open:' + n.eventId;
        let got = null;
        try {
          const cr = await f(`${sb}/claim_alert`, { method: 'POST', headers: hdr, body: JSON.stringify({ p_key: key }) });
          if (cr.ok) got = await cr.json();
        } catch { /* cannot check: treated as not claimed */ }
        if (got !== true) { entry.skipped = got === false ? 'already sent' : 'could not check'; entry.devices = 0; summary.skippedDuplicate++; continue; }
        claimed.push(key); delivered.set(key, 0);
      }
    }
    if (!live) continue;
    const claimKey = n.kind === 'entries' && delivered.has('entries-open:' + n.eventId) ? 'entries-open:' + n.eventId : null;
    const url = n.kind === 'live' ? '/app/watch' : n.kind === 'player' ? `/app/results/${n.resultId}` : n.kind === 'draw' ? `/app/events/${n.eventId}?tab=draw` : `/app/events/${n.eventId}`;
    for (const token of tokens) {
      if (isIos.has(token)) {
        iosQueue.push({ token, title: n.title, body: n.body, url, collapseId: `${n.kind}-${n.eventId}`, ttlSeconds: n.kind === 'live' ? 3600 : 86400, claimKey });
        continue;
      }
      if (!bearer) { summary.failed++; continue; }
      let res;
      try {
        res = await f(FCM(project), {
          method: 'POST', headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' },
          body: JSON.stringify({ message: { token, notification: { title: n.title, body: n.body }, data: { url } } }),
        });
      } catch { summary.failed++; continue; }   // a dropped connection must not stop the other phones
      if (res.ok) { summary.sent++; if (claimKey) delivered.set(claimKey, delivered.get(claimKey) + 1); }
      else {
        summary.failed++;
        const txt = await res.text().catch(() => '');
        if (res.status === 404 || /UNREGISTERED|INVALID_ARGUMENT/.test(txt)) dead.push(token);
      }
    }
  }
  if (iosQueue.length) {
    const results = await (deps.apns || sendApns)(iosQueue, apple);   // one result per message, in the same order
    for (const [i, res] of results.entries()) {
      if (res.ok) { summary.sent++; summary.iosSent++; const k = iosQueue[i] && iosQueue[i].claimKey; if (k) delivered.set(k, delivered.get(k) + 1); }
      else if (res.gone) dead.push(res.token);
      else { summary.iosFailed++; summary.iosError = res.reason; }
    }
    // The livestream job tries a whole alert again when "failed" is above zero. Count iPhone failures there only
    // when nothing at all got through, so an Apple problem never makes Android phones get the same alert twice.
    if (!summary.sent) summary.failed += summary.iosFailed;
  }
  // An "entries open" alert that reached no phone at all gives its own record back, so a re-run can try again.
  // This is judged per alert: other alerts in the same request getting through does not keep the record.
  if (live) {
    for (const key of claimed.filter((k) => !delivered.get(k))) {
      try { await f(`${sb}/release_alert`, { method: 'POST', headers: hdr, body: JSON.stringify({ p_key: key }) }); } catch { /* left recorded */ }
    }
  }
  if (dead.length) {
    const gone = [...new Set(dead)];
    // Tidying up: if it fails, the alerts have still gone out, so report them rather than an error.
    try {
      const fr = await f(`${sb}/forget_devices`, { method: 'POST', headers: hdr, body: JSON.stringify({ p_tokens: gone }) });
      if (fr.ok) summary.removed = gone.length;
    } catch { /* the tokens are tried again next time */ }
  }
  return summary;
}
