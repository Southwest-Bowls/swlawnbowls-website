// Works out which alerts a change to events-data.json / results-data.json should send.
// Pure functions, no network: the workflow feeds them the old and new file.
import { podiumPlayers, playerKey, ordinal } from './player-names.mjs';
const MAX = 60;   // never more than this many alerts from one change

const nice = (e) => String((e && (e.title || e.id)) || 'A tournament').replace(/^20\d\d\s+/, '');
const norm = (v) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim();

// What changed for an event that already existed: only things a player must act on.
export function eventChanges(oldE, newE) {
  const out = [];
  const st = (e) => norm(e.status).toLowerCase();
  if (st(newE) && st(newE) !== st(oldE)) {
    if (/cancel/.test(st(newE))) out.push('was cancelled');
    else if (/postpon/.test(st(newE))) out.push('was postponed');
  }
  if (norm(newE.date) !== norm(oldE.date) && !/postpon|cancel/.test(st(newE))) out.push('has a new date');
  if (norm(newE.time) !== norm(oldE.time)) out.push('has a new start time');
  return out;
}

// ---- Entries are open ------------------------------------------------------------------------------
// An event counts as "entries open" only when events-data.json says so explicitly: entriesStatus is "open".
// A deadline in the future is NOT enough (the app may say "Entries open" from a deadline, but an alert is a
// promise, so it waits for the organizer's explicit word). Anything the app would show before the entry
// status (cancelled, postponed, already started or finished) never gets this alert.
const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
// First calendar day in text like "Saturday-Sunday, July 18-19, 2026", as YYYY-MM-DD, or null when there is no clear date.
export function eventStart(text) {
  const s = String(text || ''), y = /\b(20\d{2})\b/.exec(s);
  if (!y) return null;
  const hits = [];
  for (const m of s.matchAll(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})\b/gi)) {
    hits.push(`${y[1]}-${String(MONTHS[m[1].toLowerCase()] + 1).padStart(2, '0')}-${String(m[2]).padStart(2, '0')}`);
  }
  return hits.length ? hits.sort()[0] : null;
}
export function pacificToday(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}
export function entriesExplicitlyOpen(e, today) {
  if (!e || norm(e.entriesStatus).toLowerCase() !== 'open') return false;
  if (e.status === 'cancelled' || e.status === 'postponed' || (e.alert && /cancel/i.test(e.alertLabel || ''))) return false;
  const start = eventStart(e.date);
  return !(start && start <= today);       // underway or finished: the app shows that, not "entries open"
}
// One alert per EXISTING event that has just become explicitly open. A new event added already open is silent.
// The same event is never alerted twice: only a change from not-open to open counts here, and the sender also
// records each one (see claim_alert in member-platform/supabase/0017_alerts_sent.sql), so a close and re-open,
// a re-run of the workflow or a revert-and-redo cannot send it again.
export function entriesOpenAlerts(oldEvents, newEvents, today = pacificToday()) {
  const oldById = new Map((oldEvents || []).map((e) => [e.id, e]));
  const out = [], done = new Set();
  for (const e of newEvents || []) {
    if (!e || !e.id || done.has(e.id)) continue;
    done.add(e.id);
    if (!entriesExplicitlyOpen(e, today)) continue;
    const before = oldById.get(e.id);
    if (!before) continue;                                                          // brand-new event: silent, like other new events
    if (norm(before.entriesStatus).toLowerCase() === 'open') continue;              // was already open
    out.push({ eventId: e.id, kind: 'entries', title: 'Entries are open', body: `${nice(e).slice(0, 120)}: entries are now open. Tap to see how to enter.` });
  }
  return out;
}

export function diffNotifications(oldEvents, newEvents, oldResults, newResults, today) {
  const list = entriesOpenAlerts(oldEvents, newEvents, today);
  const oldById = new Map((oldEvents || []).map((e) => [e.id, e]));
  for (const e of newEvents || []) {
    const before = oldById.get(e.id);
    if (!before) continue;                       // a brand-new event is not an alert (nobody has saved it)
    const ch = eventChanges(before, e);
    if (ch.length) list.push({ eventId: e.id, kind: 'changed', title: 'Tournament update', body: `${nice(e)} ${ch.join(' and ')}. Tap to see the details.` });
  }
  const seen = new Set((oldResults || []).map((r) => r.id));
  const titleOf = new Map((newEvents || []).map((e) => [e.id, nice(e)]));
  // A result can have its own id while pointing at one or more events with different ids. The app looks at "eventId"
  // (one id or a list) first, then eventUrl (/event?id=...), then the result's own id; the alert must use the same ids,
  // because phones are subscribed to the tournaments people saved.
  const validId = (v) => /^[a-z0-9-]{3,80}$/.test(String(v || ''));
  const eventIdsOf = (r) => {
    const own = [].concat(r.eventId || []).filter(validId);
    if (own.length) return own;
    const m = /^\/event\?id=([a-z0-9-]{3,80})$/.exec(String(r.eventUrl || ''));
    return [m ? m[1] : r.id];
  };
  for (const r of newResults || []) {
    if (seen.has(r.id)) continue;
    const eventIds = eventIdsOf(r), eventId = eventIds[0];
    for (const id of eventIds) list.push({ eventId: id, kind: 'results', resultId: r.id, title: 'Results are in', body: `${titleOf.get(id) || nice(r)}: results have been posted.` });
    // Players who placed: phones that follow them get their own alert (one per player, top three only)
    for (const p of podiumPlayers(r)) {
      list.push({ eventId: playerKey(p.name), kind: 'player', resultId: r.id, forEvent: eventId, title: `${p.name} placed ${ordinal(p.rank)}`, body: `${p.name} placed ${ordinal(p.rank)} in ${titleOf.get(eventId) || nice(r)}. Tap to see the results.` });
    }
  }
  return list.slice(0, MAX);
}
