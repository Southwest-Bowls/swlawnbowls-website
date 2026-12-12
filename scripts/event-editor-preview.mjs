#!/usr/bin/env node
// Local preview of the director tournament editor, with made-up people and a pretend database held in memory.
//
//   node scripts/event-editor-preview.mjs          then open http://localhost:8794/preview
//
// What it does: serves this folder, turns the EDIT_ON flag on in the copy of app.js it serves (and OVERRIDES_ON in the copy of
// event.html), and answers the app's database calls itself. Nothing is sent to Supabase or any other service, and nothing is
// written to disk. Stop it with Ctrl+C and everything is forgotten. The tournaments are the real events-data.json of this folder.
//
// It is a stand-in for the real database, not the real thing: the real rules are in member-platform/supabase/0021_event_editor.sql
// and are tested in member-platform/tests/event-editor-rls.test.js. The pretend database here applies the same limits by using
// the browser rules (assets/app/event-editor-logic.js) on every save.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const E = require('../assets/app/event-editor-logic.js');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 8794);
const REAL_API = 'https://azbluidsfrjtoeeesqwa.supabase.co';
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json', '.ico': 'image/x-icon', '.webp': 'image/webp', '.pdf': 'application/pdf' };

const PEOPLE = {
  director: { sub: '00000000-0000-4000-8000-0000000000d1', email: 'director@example.test', label: 'Tournament director' },
  member: { sub: '00000000-0000-4000-8000-000000000004', email: 'member@example.test', label: 'Ordinary member (not a director)' }
};
let rows = [];
let tick = Date.now();
const now = () => new Date(tick += 1000).toISOString();
function reset(withSample) {
  rows = [];
  if (withSample) {
    rows.push({ event_id: 'womens-ca-bears-2026', is_new: false, hidden: false, copied_from: null, fields: { fee: '$130/team', alert: 'Parking is on the north side this year.', alertLabel: 'Please note' }, updated_at: now(), updated_by: PEOPLE.director.email });
    rows.push({ event_id: 'joe-siegman-pairs-2027', is_new: true, hidden: true, copied_from: 'joe-siegman-pairs-2026',
      fields: { title: '2027 SWD Joe Siegman Pairs', date: '', deadline: '', entriesStatus: 'closed', flyerUrl: '', alert: '', alertLabel: '', fee: '$60/team', format: 'pairs', formatDetails: 'Pairs, 3 bowls each', rules: ['Entry closes April 20, 2026 at noon', 'Play is under the Laws of the Sport of Bowls'], schedule: ['8:00 AM — Check-in'], contact: { name: 'Test Director', phone: '555-0100', email: 'test.director@example.test' } }, updated_at: now(), updated_by: PEOPLE.director.email });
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
function send(res, code, body) { res.writeHead(code, { 'content-type': 'application/json', 'access-control-allow-origin': '*' }); res.end(body == null ? '' : JSON.stringify(body)); }
function readBody(req) { return new Promise((ok) => { let s = ''; req.on('data', (d) => (s += d)); req.on('end', () => ok(s ? JSON.parse(s) : null)); }); }
// What the real table refuses (checked here with the same rules the browser uses; the real checks are in the SQL file)
function refuses(row) {
  if (!/^[a-z0-9-]{3,80}$/.test(row.event_id || '')) return 'new row violates check constraint';
  const v = E.validateFields(row.fields || {}, { isNew: !!row.is_new });
  if (!v.ok || JSON.stringify(v.clean) !== JSON.stringify(row.fields)) return 'new row violates check constraint "event_overrides_fields_check"';
  if (row.hidden && !row.is_new) return 'new row violates check constraint';
  return '';
}

async function api(req, res, url) {
  if (req.method === 'OPTIONS') { res.writeHead(204, { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }); return res.end(); }
  const u = who(req), p = url.pathname.replace(/^\/fake/, ''), body = await readBody(req);
  if (/^\/rest\/v1\/rpc\/is_link_admin$/.test(p)) return u ? send(res, 200, isDirector(u)) : send(res, 401, { message: 'not signed in' });
  if (/^\/rest\/v1\/event_links$/.test(p)) return send(res, 200, []);
  if (/^\/rest\/v1\/event_overrides$/.test(p)) {
    if (url.searchParams.get('fail') === '1') return send(res, 500, { message: 'pretend failure' });
    const dir = isDirector(u), q = url.searchParams;
    const eq = (q.get('event_id') || '').replace(/^eq\./, '');
    if (req.method === 'GET') {
      let out = rows.filter((r) => dir || !r.hidden);
      return send(res, 200, out);
    }
    if (!dir) return send(res, 403, { message: 'new row violates row-level security policy for table "event_overrides"' });
    if (req.method === 'POST') {
      const row = { event_id: body.event_id, is_new: !!body.is_new, hidden: !!body.hidden, copied_from: body.copied_from || null, fields: body.fields };
      const bad = refuses(row); if (bad) return send(res, 400, { message: bad });
      if (rows.some((r) => r.event_id === row.event_id)) return send(res, 409, { message: 'duplicate key value violates unique constraint' });
      Object.assign(row, { updated_at: now(), updated_by: u.email }); rows.push(row);
      return send(res, 201, [row]);
    }
    if (req.method === 'PATCH') {
      const i = rows.findIndex((r) => r.event_id === eq); if (i < 0) return send(res, 200, []);
      const next = { ...rows[i], ...body };
      const bad = refuses(next); if (bad) return send(res, 400, { message: bad });
      rows[i] = { ...next, updated_at: now(), updated_by: u.email };
      return send(res, 200, [rows[i]]);
    }
    if (req.method === 'DELETE') {
      const gone = rows.filter((r) => r.event_id === eq); rows = rows.filter((r) => r.event_id !== eq);
      return send(res, 200, gone);
    }
  }
  return send(res, 404, { message: 'not found' });
}

function previewPage() {
  const people = Object.entries(PEOPLE).map(([k, p]) => `<li><button data-who="${k}">${p.label}</button></li>`).join('');
  return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Tournament editor preview</title>
<style>body{font:18px/1.5 system-ui;margin:24px;max-width:560px}button,a.b{display:block;width:100%;min-height:56px;margin:8px 0;font-size:18px;text-align:left;padding:0 16px;border-radius:12px;border:2px solid #999;background:#fff;color:#000;text-decoration:none;line-height:52px}</style>
<h1>Tournament editor preview</h1><p>Made-up people and a pretend database. Pick who you are, then open a screen. Nothing leaves this computer.</p>
<ul>${people}</ul><p id="msg"><b>Not signed in.</b></p>
<a class="b" href="/app/my">My SWD</a><a class="b" href="/app/edit">Edit tournaments (the list)</a><a class="b" href="/app/edit/womens-ca-bears-2026?old=1">Edit one tournament</a><a class="b" href="/app/edit-new">Add a new tournament</a>
<a class="b" href="/event?id=womens-ca-bears-2026">Website page (event.html) with the changes laid over</a>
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
    if (url.pathname === '/preview/rows') return send(res, 200, rows);
    // /preview/go?who=director&to=/app/edit : signs in as a made-up person and goes to a screen (handy for screenshots)
    if (url.pathname === '/preview/go') {
      const p = PEOPLE[url.searchParams.get('who')] || PEOPLE.director, to = url.searchParams.get('to') || '/app/my';
      const s = JSON.stringify({ access: jwt(p), refresh: 'preview', expires: Date.now() + 86400000 });
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      return res.end(`<!doctype html><meta charset="utf-8"><script>localStorage.setItem('swd:session',${JSON.stringify(s)});localStorage.setItem('swd:memberPreview','true');localStorage.setItem('swd:termsAccepted','"2026-12-11"');localStorage.setItem('swd:welcomed','true');location.replace(${JSON.stringify(to)});</script>`);
    }
    let file = url.pathname === '/app' || url.pathname.startsWith('/app/') ? '/app.html' : url.pathname === '/event' ? '/event.html' : url.pathname;
    const full = path.join(ROOT, path.normalize(file));
    if (!full.startsWith(ROOT) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) { res.writeHead(404); return res.end('not found'); }
    let data = fs.readFileSync(full);
    if (file === '/assets/app/app.js') data = Buffer.from(data.toString().replace('var EDIT_ON = false;', 'var EDIT_ON = true;').replaceAll(REAL_API, `http://localhost:${PORT}/fake`));
    if (file === '/event.html') data = Buffer.from(data.toString().replace('const OVERRIDES_ON = false;', 'const OVERRIDES_ON = true;').replaceAll(REAL_API, `http://localhost:${PORT}/fake`));
    res.writeHead(200, { 'content-type': TYPES[path.extname(full)] || 'application/octet-stream', 'cache-control': 'no-store' });
    res.end(data);
  } catch (e) { console.error(e); res.writeHead(500, { 'content-type': 'text/plain' }); res.end('Something went wrong in the preview server.'); }
});
server.listen(PORT, () => console.log(`Tournament editor preview: http://localhost:${PORT}/preview  (made-up data, nothing is sent anywhere; Ctrl+C to stop)`));
