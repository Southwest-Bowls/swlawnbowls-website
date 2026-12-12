#!/usr/bin/env node
// Local preview of skip score entry, with made-up people and a pretend database held in memory.
//
//   node scripts/score-entry-preview.mjs          then open http://localhost:8793/preview
//
// What it does: serves this folder, turns the SCORE_ON flag on in the copy of app.js it serves (the file on disk is
// not changed), and answers the app's database calls itself. Nothing is sent to Supabase or any other service, and
// nothing is written to disk. Stop it with Ctrl+C and everything is forgotten.
//
// It is a stand-in for the real database, not the real thing: the real rules are in
// member-platform/supabase/0020_score_entry.sql and are tested in member-platform/tests/score-entry-rls.test.js.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 8793);
const REAL_API = 'https://azbluidsfrjtoeeesqwa.supabase.co';
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json', '.ico': 'image/x-icon', '.webp': 'image/webp' };

// ---------- made-up people ----------
const PEOPLE = {
  skip4: { sub: '00000000-0000-4000-8000-000000000004', email: 'skip-four@example.test', label: 'Skip of team 4', team: '4' },
  skip9: { sub: '00000000-0000-4000-8000-000000000009', email: 'skip-nine@example.test', label: 'Skip of team 9', team: '9' },
  skip12: { sub: '00000000-0000-4000-8000-000000000012', email: 'skip-twelve@example.test', label: 'Skip of team 12 (no team number given yet)', team: '' },
  director: { sub: '00000000-0000-4000-8000-0000000000d1', email: 'director@example.test', label: 'Tournament director', team: '' }
};
const EV = 'womens-heidi-rittner-australian-pairs-2026';
const EV2 = 'womens-ca-bears-2026';

// ---------- the pretend database ----------
const db = { score_events: [], score_teams: [], score_reports: [], score_resolutions: [], score_codes: [], score_guests: [] };
let tick = Date.now();
const now = () => new Date(tick += 1000).toISOString();
function reset(withSample) {
  db.score_events = [
    { event_id: EV, open: true, teams: 16, games: 4, match_types: [], updated_at: now() },
    { event_id: EV2, open: true, teams: 10, games: 3, match_types: ['Triples', 'Singles', 'Rinks', 'Pairs'], updated_at: now() }
  ];
  db.score_teams = []; db.score_reports = []; db.score_resolutions = []; db.score_codes = [{ event_id: EV, code: 'K7M2QX', enabled: true, rotated_at: now() }]; db.score_guests = [];
  if (withSample) {
    const t = (p, team, name) => db.score_teams.push({ event_id: EV, reporter_id: PEOPLE[p].sub, team_id: team, reporter_name: name, updated_at: now() });
    t('skip4', '4', 'Pat Sample'); t('skip9', '9', 'Lee Example');
    const r = (who, team, opp, f, a, game = 1) => db.score_reports.push({ id: db.score_reports.length + 1, event_id: EV, reporter_id: who, game_no: game, match_type: '', team_id: team, opp_id: opp, score_for: f, score_against: a, created_at: now(), updated_at: now() });
    r('s-1', '1', '2', 21, 12); r('s-2', '2', '1', 12, 21);     // agree
    r('s-3', '3', '5', 18, 17); r('s-5', '5', '3', 20, 15);     // disagree
    r('s-6', '6', '8', 14, 22);                                 // waiting
    r('s-7', '7', '10', 9, 25); r('s-11', '11', '7', 25, 9);    // wrong opponent: 7 says 10, 11 says 7
  }
}
reset(true);

function jwt(p) {
  const b = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  return `${b({ alg: 'none' })}.${b({ sub: p.sub, email: p.email, role: 'authenticated', exp: Math.floor(Date.now() / 1000) + 86400 })}.preview`;
}
function who(req) {
  const t = (req.headers.authorization || '').replace(/^Bearer /, '');
  try { const c = JSON.parse(Buffer.from(t.split('.')[1], 'base64url').toString()); return { sub: c.sub, email: c.email }; } catch { return null; }
}
const isDirector = (u) => !!u && u.email === PEOPLE.director.email;

function filt(rows, q) {
  let out = rows;
  for (const [k, v] of q.entries()) {
    if (['select', 'order', 'on_conflict', 'limit'].includes(k)) continue;
    const m = /^eq\.(.*)$/.exec(v); if (!m) continue;
    out = out.filter((r) => String(r[k]) === m[1]);
  }
  const ord = q.get('order');
  if (ord) { const ks = ord.split(','); out = [...out].sort((a, b) => { for (const k of ks) { if (a[k] < b[k]) return -1; if (a[k] > b[k]) return 1; } return 0; }); }
  return out;
}
const KEYS = { score_codes: ['event_id'], score_guests: ['event_id', 'key_hash'], score_events: ['event_id'], score_teams: ['event_id', 'reporter_id'], score_reports: ['event_id', 'game_no', 'match_type', 'reporter_id'], score_resolutions: ['event_id', 'game_no', 'match_type', 'team_a', 'team_b'] };
const natural = (t) => { const m = /^(\d+)([A-Z]?)$/.exec(t); return [Number(m[1]), m[2]]; };
const le = (a, b) => { const x = natural(a), y = natural(b); return x[0] < y[0] || (x[0] === y[0] && x[1] <= y[1]); };

function send(res, code, body) { res.writeHead(code, { 'content-type': 'application/json', 'access-control-allow-origin': '*' }); res.end(body == null ? '' : JSON.stringify(body)); }
function readBody(req) { return new Promise((ok) => { let s = ''; req.on('data', (d) => (s += d)); req.on('end', () => ok(s ? JSON.parse(s) : null)); }); }


const sha = (k) => crypto.createHash('sha256').update(k).digest('hex');
const fails = []; const writes = [];
function gate(b, write) {
  const h = b.p_key && /^[A-Za-z0-9]{32,128}$/.test(b.p_key) ? sha(b.p_key) : null;
  if (!h) return { error: 'bad_input' };
  const t = Date.now(), recent = (a, f) => a.filter((x) => t - x.t < 600000 && f(x)).length;
  if (recent(fails, (x) => x.h === h) >= 8 || recent(fails, () => true) >= 30) return { error: 'too_many_tries' };
  const code = String(b.p_code || '').replace(/\s+/g, '').toUpperCase(), c = db.score_codes.find((x) => x.code === code && x.enabled);
  if (!c) { fails.push({ t, h }); return { error: 'bad_code' }; }
  const ev = db.score_events.find((e) => e.event_id === c.event_id);
  if (write) { if (!ev.open) return { error: 'closed' }; if (recent(writes, (x) => x.h === h) >= 20) return { error: 'slow_down' }; writes.push({ t, h }); }
  return { ev, h };
}
function guestRpc(fn, b) {
  const g = gate(b, fn !== 'score_guest_state'); if (g.error) return g;
  const { ev, h } = g, me = db.score_guests.find((x) => x.event_id === ev.event_id && x.key_hash === h);
  if (fn === 'score_guest_state') {
    const mine = db.score_reports.filter((r) => r.event_id === ev.event_id && r.guest_key === h);
    const others = db.score_reports.filter((o) => o.event_id === ev.event_id && o.guest_key !== h && mine.some((m) => m.game_no === o.game_no && m.match_type === o.match_type && m.team_id === o.opp_id && m.opp_id === o.team_id)).map((o) => ({ ...o, ref: 'r' + o.id, reporter_id: undefined, guest_key: undefined }));
    const resolutions = db.score_resolutions.filter((x) => x.event_id === ev.event_id && mine.some((m) => m.game_no === x.game_no && m.match_type === x.match_type && [x.team_a, x.team_b].includes(m.team_id) && [x.team_a, x.team_b].includes(m.opp_id)));
    return { event_id: ev.event_id, open: ev.open, games: ev.games, teams: ev.teams, match_types: ev.match_types, team: me ? me.team_id : '', name: me ? me.name : '', reports: mine, others, resolutions };
  }
  if (fn === 'score_guest_join') {
    const nm = String(b.p_name || '').trim();
    if (!/^[1-9][0-9]{0,2}[A-Z]?$/.test(b.p_team || '') || !nm || nm.length > 40) return { error: 'bad_input' };
    if (db.score_guests.some((x) => x.event_id === ev.event_id && x.team_id === b.p_team && x.key_hash !== h) || db.score_teams.some((t) => t.event_id === ev.event_id && t.team_id === b.p_team)) return { error: 'team_taken' };
    if (me) { me.team_id = b.p_team; me.name = nm; } else db.score_guests.push({ event_id: ev.event_id, key_hash: h, team_id: b.p_team, name: nm });
    return { ok: true };
  }
  if (!me) return { error: 'join_first' };
  const mt = b.p_match_type || '';
  const typeOk = ev.match_types.length ? ev.match_types.includes(mt) : mt === '';
  if (!(b.p_game >= 1 && b.p_game <= ev.games) || !/^[1-9][0-9]{0,2}[A-Z]?$/.test(b.p_opp || '') || b.p_opp === me.team_id || !(b.p_for >= 0 && b.p_for <= 99) || !(b.p_against >= 0 && b.p_against <= 99) || !typeOk) return { error: 'bad_input' };
  const row = { event_id: ev.event_id, reporter_id: null, guest_key: h, game_no: b.p_game, match_type: mt, team_id: me.team_id, opp_id: b.p_opp, score_for: b.p_for, score_against: b.p_against, updated_at: now() };
  if (locked(row.event_id, row.game_no, mt, row.team_id, row.opp_id)) return { error: 'locked' };
  const i = db.score_reports.findIndex((r) => r.event_id === row.event_id && r.game_no === row.game_no && r.match_type === mt && r.guest_key === h);
  if (i >= 0) db.score_reports[i] = { ...db.score_reports[i], ...row }; else db.score_reports.push({ id: db.score_reports.length + 1, created_at: now(), ...row });
  return { ok: true };
}
// A match is locked once both teams sent the same score (the real database keeps this in score_results)
function locked(eid, game, mt, x, y) {
  const side = (a, b) => db.score_reports.filter((r) => r.event_id === eid && r.game_no === game && r.match_type === mt && r.team_id === a && r.opp_id === b);
  const A = side(x, y), B = side(y, x);
  const one = (l) => l.length > 0 && l.every((r) => r.score_for === l[0].score_for && r.score_against === l[0].score_against);
  const agreed = one(A) && one(B) && A[0].score_for === B[0].score_against && A[0].score_against === B[0].score_for;
  const [a, b] = natural(x)[0] < natural(y)[0] || (natural(x)[0] === natural(y)[0] && natural(x)[1] <= natural(y)[1]) ? [x, y] : [y, x];
  const res = db.score_resolutions.find((r) => r.event_id === eid && r.game_no === game && r.match_type === mt && r.team_a === a && r.team_b === b);
  return agreed || !!(res && A.length && B.length);
}
const ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

async function api(req, res, url) {
  if (req.method === 'OPTIONS') { res.writeHead(204, { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }); return res.end(); }
  const u = who(req), p = url.pathname.replace(/^\/fake/, ''), body = await readBody(req);
  const rpcM = /^\/rest\/v1\/rpc\/(\w+)$/.exec(p);
  if (rpcM && rpcM[1].startsWith('score_guest_')) return send(res, 200, guestRpc(rpcM[1], body || {}));
  if (rpcM) {
    if (!u) return send(res, 401, { message: 'not signed in' });
    const fn = rpcM[1];
    if (fn === 'score_clear_expired_names') return send(res, 200, null);
    if (fn === 'score_set_code') {
      if (!isDirector(u)) return send(res, 400, { message: 'directors only' });
      let c = db.score_codes.find((x) => x.event_id === body.p_event);
      if (!c || body.p_rotate) { const code = Array.from({ length: 6 }, () => ALPHA[Math.floor(Math.random() * 32)]).join(''); c = { event_id: body.p_event, code, enabled: body.p_enabled !== false, rotated_at: now() }; db.score_codes = db.score_codes.filter((x) => x.event_id !== body.p_event).concat(c); } else if (body.p_enabled != null) c.enabled = body.p_enabled;
      return send(res, 200, c.code);
    }
    if (fn === 'score_forget_guests') {
      if (!isDirector(u)) return send(res, 400, { message: 'directors only' });
      db.score_reports.forEach((r) => { if (r.event_id === body.p_event) r.guest_key = null; }); const n = db.score_guests.length; db.score_guests = db.score_guests.filter((g) => g.event_id !== body.p_event); return send(res, 200, n);
    }
    if (fn === 'is_link_admin') return send(res, 200, isDirector(u));
    if (fn === 'score_counterparts') {
      const mine = db.score_reports.filter((r) => r.event_id === body.p_event && r.reporter_id === u.sub);
      const out = db.score_reports.filter((o) => o.event_id === body.p_event && o.reporter_id !== u.sub && mine.some((m) => m.game_no === o.game_no && m.match_type === o.match_type && m.team_id === o.opp_id && m.opp_id === o.team_id))
        .map(({ id, game_no, match_type, team_id, opp_id, score_for, score_against, updated_at }) => ({ ref: 'r' + id, game_no, match_type, team_id, opp_id, score_for, score_against, updated_at }));
      return send(res, 200, out);
    }
    if (fn === 'score_my_resolutions') {
      const mine = db.score_reports.filter((r) => r.event_id === body.p_event && r.reporter_id === u.sub);
      return send(res, 200, db.score_resolutions.filter((x) => x.event_id === body.p_event && mine.some((m) => m.game_no === x.game_no && m.match_type === x.match_type && [x.team_a, x.team_b].includes(m.team_id) && [x.team_a, x.team_b].includes(m.opp_id))));
    }
    return send(res, 404, { message: 'no such function' });
  }
  const tm = /^\/rest\/v1\/(\w+)$/.exec(p);
  if (!tm) return send(res, 404, { message: 'not found' });
  const table = tm[1];
  if (table === 'event_links') return send(res, 200, []);
  if (!db[table]) return send(res, 404, { message: 'no such table' });
  if (!u) return send(res, 401, { message: 'not signed in' });
  const q = url.searchParams, dir = isDirector(u);
  if (req.method === 'GET') {
    let rows = db[table];
    if (table === 'score_teams' || table === 'score_reports') rows = dir ? rows : rows.filter((r) => r.reporter_id === u.sub);
    if (['score_resolutions', 'score_codes', 'score_guests'].includes(table) && !dir) rows = [];
    return send(res, 200, filt(rows, q));
  }
  if (req.method === 'POST') {
    const row = { ...body };
    const cfg = db.score_events.find((e) => e.event_id === row.event_id);
    if (['score_codes', 'score_guests'].includes(table)) return send(res, 403, { message: 'permission denied' });
    if (table === 'score_events') { if (!dir) return send(res, 403, { message: 'new row violates row-level security policy' }); }
    else if (table === 'score_resolutions') {
      if (!dir) return send(res, 403, { message: 'new row violates row-level security policy' });
      if (!le(row.team_a, row.team_b)) { [row.team_a, row.team_b] = [row.team_b, row.team_a]; [row.score_a, row.score_b] = [row.score_b, row.score_a]; }
      row.resolved_by = u.sub; row.resolved_at = now();
    } else {
      if (row.reporter_id !== u.sub || !cfg || !cfg.open) return send(res, 403, { message: 'new row violates row-level security policy' });
      if (table === 'score_reports') {
        const claim = db.score_teams.find((t) => t.event_id === row.event_id && t.reporter_id === u.sub);
        const typeOk = cfg.match_types.length ? cfg.match_types.includes(row.match_type) : row.match_type === '';
        if (!claim || claim.team_id !== row.team_id || row.game_no > cfg.games || !typeOk) return send(res, 403, { message: 'new row violates row-level security policy' });
        if (locked(row.event_id, row.game_no, row.match_type, row.team_id, row.opp_id)) return send(res, 403, { message: 'new row violates row-level security policy' });
        row.id = db.score_reports.length + 1; row.created_at = now();
      }
    }
    if (table === 'score_teams') row.reporter_name = (db.score_teams.find((t) => t.reporter_id === row.reporter_id && t.event_id === row.event_id) || {}).reporter_name || 'Member';
    row.updated_at = now();
    const keys = KEYS[table], i = db[table].findIndex((r) => keys.every((k) => r[k] === row[k]));
    if (i >= 0) { db[table][i] = { ...db[table][i], ...row }; } else db[table].push(row);
    return send(res, 201, null);
  }
  if (req.method === 'DELETE') {
    const hit = new Set(filt(db[table], q).filter((r) => dir || r.reporter_id === u.sub));
    db[table] = db[table].filter((r) => !hit.has(r));
    return send(res, 204, null);
  }
  return send(res, 405, { message: 'method not allowed' });
}

function previewPage() {
  const rows = Object.entries(PEOPLE).map(([k, p]) => `<li><button data-who="${k}">${p.label}</button></li>`).join('');
  return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Score entry preview</title>
<style>body{font:18px/1.5 system-ui;margin:24px;max-width:560px}button,a.b{display:block;width:100%;min-height:56px;margin:8px 0;font-size:18px;text-align:left;padding:0 16px;border-radius:12px;border:2px solid #999;background:#fff}ul{list-style:none;padding:0}</style>
<h1>Score entry preview</h1><p>Made-up people and a pretend database. Pick who you are, then open the screen. Nothing leaves this computer.</p>
<ul>${rows}</ul><p id="msg"><b>Not signed in.</b></p>
<a class="b" href="/app/score/${EV}">Skip screen: ${EV}</a><a class="b" href="/app/score/${EV}/board">Director board: ${EV}</a>
<a class="b" href="/app/score/${EV2}">Skip screen with kinds of match (CA Bears)</a><a class="b" href="/app/score-code">Skip screen for a visitor with no account (code K7M2QX)</a><a class="b" href="/app/my">My SWD</a>
<button id="reset">Reset the pretend data</button>
<script>
document.querySelectorAll('[data-who]').forEach(b=>b.onclick=async()=>{const r=await fetch('/preview/login?who='+b.dataset.who);const s=await r.json();localStorage.setItem('swd:session',JSON.stringify(s));localStorage.setItem('swd:memberPreview','true');localStorage.setItem('swd:termsAccepted','"2026-12-11"');localStorage.setItem('swd:welcomed','true');document.getElementById('msg').innerHTML='<b>Signed in as '+b.textContent+'</b>'});
document.getElementById('reset').onclick=async()=>{await fetch('/preview/reset');document.getElementById('msg').innerHTML='<b>Data reset</b>'};
</script>`;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (url.pathname.startsWith('/fake/')) return await api(req, res, url);
    if (url.pathname === '/preview') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); return res.end(previewPage()); }
    if (url.pathname === '/preview/login') { const p = PEOPLE[url.searchParams.get('who')]; if (!p) return send(res, 404, {}); return send(res, 200, { access: jwt(p), refresh: 'preview', expires: Date.now() + 86400000 }); }
    if (url.pathname === '/preview/reset') { reset(url.searchParams.get('empty') !== '1'); return send(res, 200, { ok: true }); }
    let file = url.pathname === '/app' || url.pathname.startsWith('/app/') ? '/app.html' : url.pathname;
    const full = path.join(ROOT, path.normalize(file));
    if (!full.startsWith(ROOT) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) { res.writeHead(404); return res.end('not found'); }
    let data = fs.readFileSync(full);
    if (file === '/assets/app/app.js') {
      data = Buffer.from(data.toString().replace('var SCORE_ON = false;', 'var SCORE_ON = true;').replaceAll(REAL_API, `http://localhost:${PORT}/fake`));
    }
    res.writeHead(200, { 'content-type': TYPES[path.extname(full)] || 'application/octet-stream', 'cache-control': 'no-store' });
    res.end(data);
  } catch (e) { console.error(e); res.writeHead(500, { 'content-type': 'text/plain' }); res.end('Something went wrong in the preview server.'); }
});
server.listen(PORT, () => console.log(`Score entry preview: http://localhost:${PORT}/preview  (made-up data, nothing is sent anywhere; Ctrl+C to stop)`));
