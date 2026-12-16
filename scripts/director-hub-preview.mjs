#!/usr/bin/env node
// Local preview of the Director tools home, with made-up people and made-up tournaments.
//
//   PORT=8801 node scripts/director-hub-preview.mjs          then open http://localhost:8801/preview
//
// What it does: serves this folder; in the copy of app.js it serves (the file on disk is not changed) it turns the four
// switches on (DIRECTOR_ON, ENTRY_ON, EDIT_ON, SCORE_ON) and points the database address at itself. The "database" is a
// stand-in that knows two people: Dana Director (a director) and Pat Sample (a player), and answers "is this person a
// director" accordingly. Every other table is empty, so the entries list, score board and editor open but show nothing.
// Tournaments are made up and dated around today so that every group of the hub has something in it.
// Nothing is sent to Supabase, PayPal, Vercel or any other service, and nothing is written to disk. Ctrl+C stops it.
//
// It is a stand-in, not the real thing: whether the database really says "director" is decided by the table link_admins.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 8801);
const REAL_API = 'https://azbluidsfrjtoeeesqwa.supabase.co';
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json' };

const PEOPLE = {
  director: { sub: '00000000-0000-4000-8000-0000000000d1', email: 'director@example.test', name: 'Dana Director', label: 'Dana Director (tournament director)', admin: true },
  pat: { sub: '00000000-0000-4000-8000-0000000000a1', email: 'pat@example.test', name: 'Pat Sample', label: 'Pat Sample (a player, not a director)', admin: false }
};
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const jwt = (p) => `${b64({ alg: 'none' })}.${b64({ sub: p.sub, email: p.email, role: 'authenticated', exp: Math.floor(Date.now() / 1000) + 86400 })}.preview`;
const whoIs = (req) => {
  const t = (req.headers.authorization || '').replace(/^Bearer /, '');
  try { const sub = JSON.parse(Buffer.from(t.split('.')[1] || 'e30', 'base64url').toString()).sub; return Object.values(PEOPLE).find((p) => p.sub === sub) || null; } catch { return null; }
};

// ---------- made-up tournaments, dated around today (California time) ----------
const dayNum = (iso) => Math.round(Date.UTC(...iso.split('-').map((n, i) => (i === 1 ? +n - 1 : +n))) / 86400000);
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const shift = (n) => new Date((dayNum(today) + n) * 86400000 + 12 * 3600000);
const long = (d) => new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }).format(d);
const range = (a, b) => {
  const x = shift(a), y = shift(b), m = (d) => new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'long' }).format(d), n = (d) => d.getUTCDate();
  return a === b ? long(x) : `${m(x)} ${n(x)}-${n(y)}, ${x.getUTCFullYear()}`;
};
const club = { name: 'Preview Bowling Green Club', address: '1 Example Way, Testville, CA' };
const contact = { name: 'Dana Director', email: 'director@example.test' };
const MADE_UP = [
  { id: 'preview-on-today', title: 'Preview Open Pairs (on today and tomorrow)', date: range(0, 1), time: '8:00 AM', format: 'pairs', fee: '$60/team', inAppEntry: true, liveScoring: { gated: true }, club, contact },
  { id: 'preview-this-week', title: 'Preview Women’s Triples (in 4 days)', date: range(4, 4), time: '8:00 AM', format: 'triples', fee: '$45/team', inAppEntry: true, club, contact },
  { id: 'preview-just-ended', title: 'Preview Men’s Singles (ended 3 days ago)', date: range(-3, -3), time: '8:00 AM', format: 'singles', fee: '$20', liveScoring: { pubUrl: 'https://example.test/sheet' }, club, contact },
  { id: 'preview-later', title: 'Preview Mixed Fours With A Very Long Name To Check Wrapping On A Small Phone', date: range(40, 41), time: '8:00 AM', format: 'fours', fee: '$30 per person', inAppEntry: true, club, contact },
  { id: 'preview-no-tools', title: 'Preview Old Way Triples (nothing switched on for it)', date: range(75, 75), time: '8:00 AM', format: 'triples', fee: '$45/team', club, contact },
  { id: 'preview-long-ago', title: 'Preview Open Pairs (a past one)', date: range(-90, -90), time: '8:00 AM', format: 'pairs', fee: '$60/team', club, contact }
];
const realEvents = JSON.parse(fs.readFileSync(path.join(ROOT, 'events-data.json'), 'utf8'));
const EVENTS = { ...realEvents, events: [...MADE_UP, ...realEvents.events] };

// ---------- the pretend database ----------
function send(res, code, body) { res.writeHead(code, { 'content-type': 'application/json', 'access-control-allow-origin': '*' }); res.end(body == null ? '' : JSON.stringify(body)); }
function fakeDb(req, res, url) {
  const p = url.pathname.replace(/^\/fake/, '');
  if (req.method === 'OPTIONS') { res.writeHead(204, { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }); return res.end(); }
  const u = whoIs(req);
  if (/^\/auth\/v1\/token/.test(p)) return send(res, 200, { access_token: jwt(u || PEOPLE.pat), refresh_token: 'preview', expires_in: 86400 });
  const rpc = /^\/rest\/v1\/rpc\/(\w+)$/.exec(p);
  if (rpc) {
    if (!u) return send(res, 401, { message: 'not signed in' });
    if (rpc[1] === 'is_link_admin') return send(res, 200, u.admin);
    return send(res, 404, { message: 'no such function' });
  }
  if (/^\/rest\/v1\/\w+$/.test(p)) return send(res, req.method === 'GET' ? 200 : 403, req.method === 'GET' ? [] : { message: 'the preview does not save anything' });
  return send(res, 404, { message: 'not found' });
}

function previewPage() {
  const rows = Object.entries(PEOPLE).map(([k, p]) => `<li><button data-who="${k}">${p.label}</button></li>`).join('');
  return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Director tools preview</title>
<style>body{font:18px/1.5 system-ui;margin:24px;max-width:560px}button,a.b{display:block;width:100%;min-height:56px;margin:8px 0;font-size:18px;text-align:left;padding:0 16px;border-radius:12px;border:2px solid #999;background:#fff;color:#111;text-decoration:none;line-height:52px;box-sizing:border-box}ul{padding:0;list-style:none}</style>
<h1>Director tools preview</h1><p>Made-up people and tournaments, dated around today. Pick who you are, then open a screen. Nothing leaves this computer. Open it at 390 px wide to see a phone.</p>
<ul>${rows}</ul><p id="msg"><b>Not signed in.</b></p>
<a class="b" href="/app/my">My SWD (the Director tools card is at the top for Dana)</a>
<a class="b" href="/app/director">The hub</a>
<a class="b" href="/app/director/preview-on-today">A tournament with entries, scores and edit</a>
<a class="b" href="/app/director/womens-vet-novice-pairs-2026">The one with Run this event</a>
<a class="b" href="/app/director/preview-no-tools">A tournament with only the edit button</a>
<a class="b" href="/app/events/preview-on-today">Its public page (the small Director tools row)</a>
<p>Try Pat, then open the hub: a player is sent home.</p><button id="out">Sign out</button>
<script>
document.querySelectorAll('[data-who]').forEach(b=>b.onclick=async()=>{const r=await fetch('/preview/login?who='+b.dataset.who);const s=await r.json();localStorage.setItem('swd:session',JSON.stringify(s.session));localStorage.setItem('swd:profile',JSON.stringify(s.profile));localStorage.setItem('swd:memberPreview','true');document.getElementById('msg').innerHTML='<b>Signed in as '+b.textContent+'</b>'});
document.getElementById('out').onclick=()=>{localStorage.removeItem('swd:session');document.getElementById('msg').innerHTML='<b>Not signed in.</b>'};
</script>`;
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (url.pathname.startsWith('/fake/')) return fakeDb(req, res, url);
    if (url.pathname === '/preview') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); return res.end(previewPage()); }
    if (url.pathname === '/preview/login') { const p = PEOPLE[url.searchParams.get('who')]; if (!p) return send(res, 404, {}); return send(res, 200, { session: { access: jwt(p), refresh: 'preview', expires: Date.now() + 86400000 }, profile: { name: p.name } }); }
    if (url.pathname === '/events-data.json') { res.writeHead(200, { 'content-type': TYPES['.json'], 'cache-control': 'no-store' }); return res.end(JSON.stringify(EVENTS)); }
    const file = url.pathname === '/app' || url.pathname.startsWith('/app/') ? '/app.html' : url.pathname;
    const full = path.join(ROOT, path.normalize(file));
    if (!full.startsWith(ROOT) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) { res.writeHead(404); return res.end('not found'); }
    let data = fs.readFileSync(full);
    if (file === '/assets/app/app.js') {
      let t = data.toString();
      for (const f of ['DIRECTOR_ON', 'ENTRY_ON', 'EDIT_ON', 'SCORE_ON']) t = t.replace('var ' + f + ' = false;', 'var ' + f + ' = true;');
      data = Buffer.from(t.replaceAll(REAL_API, `http://localhost:${PORT}/fake`));
    }
    res.writeHead(200, { 'content-type': TYPES[path.extname(full)] || 'application/octet-stream', 'cache-control': 'no-store' });
    res.end(data);
  } catch (e) { console.error(e); res.writeHead(500, { 'content-type': 'text/plain' }); res.end('Something went wrong in the preview server.'); }
});
server.listen(PORT, () => console.log(`Director tools preview: http://localhost:${PORT}/preview  (made-up data, nothing is sent anywhere; Ctrl+C to stop)`));
