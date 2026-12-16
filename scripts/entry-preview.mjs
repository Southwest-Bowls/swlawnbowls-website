#!/usr/bin/env node
// Local preview of in-app entry, with made-up people, made-up tournaments and a pretend PayPal.
//
//   node scripts/entry-preview.mjs          then open http://localhost:8794/preview
//
// What it does: serves this folder; in the copies of app.js and entry.js it serves (the files on disk are not changed)
// it turns the ENTRY_ON flag on, points the database address at itself, and sends the "go to PayPal" step to a pretend
// PayPal page on this computer. The real entry function (api/entries/[action].js) runs with a memory store, a fake
// sign-in check and a fake PayPal. Nothing is sent to Supabase, PayPal, Vercel or any other service, and nothing is
// written to disk. Stop it with Ctrl+C and everything is forgotten.
//
// It is a stand-in, not the real thing. The real database rules are in member-platform/supabase/0022_in_app_entries.sql
// and are tested in member-platform/tests/in-app-entries-rls.test.js.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { handle, resetSharedForTests } from '../api/entries/_lib/router.js';
import { createMemoryInAppStore, } from '../api/entries/_lib/inapp-store.js';
import { createInAppEvents } from '../api/entries/_lib/inapp.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 8794);
const REAL_API = 'https://azbluidsfrjtoeeesqwa.supabase.co';
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json' };

const PEOPLE = {
  pat: { sub: '00000000-0000-4000-8000-0000000000a1', email: 'pat@example.test', name: 'Pat Sample', label: 'Pat Sample (a player)' },
  lee: { sub: '00000000-0000-4000-8000-0000000000b2', email: 'lee@example.test', name: 'Lee Example', label: 'Lee Example (another player)' },
  director: { sub: '00000000-0000-4000-8000-0000000000d1', email: 'director@example.test', name: 'Dana Director', label: 'Dana Director (tournament director)' }
};
const byToken = (t) => Object.values(PEOPLE).find((p) => p.sub === JSON.parse(Buffer.from(String(t).split('.')[1] || 'e30', 'base64url').toString() || '{}').sub);
const jwt = (p) => {
  const b = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  return `${b({ alg: 'none' })}.${b({ sub: p.sub, email: p.email, role: 'authenticated', exp: Math.floor(Date.now() / 1000) + 86400 })}.preview`;
};

// ---------- made-up tournaments (added to the real list only in what this preview serves) ----------
const club = { name: 'Preview Bowling Green Club', address: '1 Example Way, Testville, CA' };
const MADE_UP = [
  { id: 'preview-mixed-triples-2027', title: '2027 SWD Preview Mixed Triples', subtitle: 'Mixed', date: 'Saturday, March 20, 2027', time: '8:00 AM', format: 'triples', fee: '$45/team', deadline: 'Entry deadline: Saturday, March 13, 2027', inAppEntry: true, club, contact: { name: 'Dana Director', email: 'director@example.test', mailTo: 'Dana Director, 1 Example Way, Testville, CA' }, livestreamNotice: 'There may be livestreaming at this event. By entering, you are consenting to be livestreamed.' },
  { id: 'preview-womens-pairs-2027', title: '2027 SWD Preview Women’s Pairs', subtitle: 'Women’s', date: 'Sunday, April 11, 2027', time: '8:00 AM', format: 'pairs', fee: '$60/team', deadline: 'Entry deadline: Sunday, April 4, 2027', inAppEntry: true, greens: ['A', 'B'], club, contact: { name: 'Dana Director', email: 'director@example.test' } },
  { id: 'preview-mens-fours-2027', title: '2027 SWD Preview Men’s Fours With A Very Long Name To Check Wrapping', subtitle: 'Men’s', date: 'Saturday–Sunday, May 15–16, 2027', time: '8:00 AM', format: 'fours', fee: '$30 per person', deadline: 'Entry deadline: Saturday, May 8, 2027', inAppEntry: true, club, contact: { name: 'Dana Director', email: 'director@example.test' } },
  { id: 'preview-open-pairs-2027', title: '2027 SWD Preview Open Pairs (old way)', subtitle: 'Open', date: 'Saturday, June 12, 2027', time: '8:00 AM', format: 'pairs', fee: '$60/team', deadline: 'Entry deadline: Saturday, June 5, 2027', club, contact: { name: 'Dana Director', email: 'director@example.test' } }
];
const realEvents = JSON.parse(fs.readFileSync(path.join(ROOT, 'events-data.json'), 'utf8'));
const EVENTS = { ...realEvents, events: [...realEvents.events, ...MADE_UP] };

// ---------- the pretend member list (made-up names only; the real list is in the database and is never copied here) ----------
const MADE_UP_MEMBERS = ['Test Person One', 'Test Person Two', 'Test Person Three', 'Sample Example', 'Pat Sample', 'Lee Example', 'Dana Director', 'Zoë Testperson',
  'Alex Madeup', 'Alexis Madeup-Smith', 'Sam Placeholder', 'Sandy Placeholder', 'Sammie Placeholder', 'Samira Placeholder', 'Samuel Placeholder', 'Sasha Placeholder', 'Sage Placeholder', 'Sarah Placeholder'];
const fold = (t) => String(t).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
function memberSearch(raw) {
  const q = fold(String(raw == null ? '' : raw).trim().replace(/\s+/g, ' ').slice(0, 60));
  if (q.length < 2) return [];
  return MADE_UP_MEMBERS.filter((n) => { const f = fold(n), p = f.split(' '); return f.includes(q) || (p.length > 1 && (p[p.length - 1] + ' ' + p.slice(0, -1).join(' ')).includes(q)); })
    .sort().slice(0, 8).map((n) => ({ display_name: n }));
}

// ---------- the pretend PayPal ----------
const store = createMemoryInAppStore();
const orders = new Map();
let seq = 0;
const fault = { create: false, declined: false, slow: false, search: false, nosearch: false };
const pp = {
  async createOrder(a) {
    if (fault.create) { fault.create = false; throw Object.assign(new Error('x'), { code: 'paypal_http', status: 500 }); }
    const dupe = [...orders.values()].find((o) => o.requestId === a.requestId);
    if (dupe) return dupe.public;
    const id = 'PV' + String(++seq).padStart(6, '0') + 'X';
    const o = { id, requestId: a.requestId, entryId: a.entryId, value: (a.amountCents / 100).toFixed(2), returnUrl: a.returnUrl, cancelUrl: a.cancelUrl, approved: false, captured: null,
      public: { id, status: 'PAYER_ACTION_REQUIRED', links: [{ rel: 'payer-action', href: `https://www.sandbox.paypal.com/checkoutnow?token=${id}` }] } };
    orders.set(id, o);
    return o.public;
  },
  async captureOrder(id) {
    if (fault.slow) { fault.slow = false; throw Object.assign(new Error('slow'), { code: 'paypal_timeout', status: 504 }); }
    if (fault.declined) { fault.declined = false; throw Object.assign(new Error('d'), { code: 'paypal_http', status: 422, paypal: { issues: ['INSTRUMENT_DECLINED'] } }); }
    const o = orders.get(id);
    if (!o) throw Object.assign(new Error('nf'), { status: 404 });
    if (!o.approved) throw Object.assign(new Error('na'), { status: 422, paypal: { issues: ['ORDER_NOT_APPROVED'] } });
    if (o.captured) throw Object.assign(new Error('ac'), { status: 422, paypal: { issues: ['ORDER_ALREADY_CAPTURED'] } });
    o.captured = { id: 'CAP' + id, status: 'COMPLETED', amount: { value: o.value, currency_code: 'USD' }, custom_id: o.entryId };
    return shape(o);
  },
  async getOrder(id) { const o = orders.get(id); if (!o) throw Object.assign(new Error('nf'), { status: 404 }); return shape(o); },
  async verifyWebhook() { return { ok: false }; }
};
const shape = (o) => ({ id: o.id, purchase_units: [{ custom_id: o.entryId, payments: { captures: o.captured ? [o.captured] : [] } }] });
const overrides = {
  store, paypal: pp, events: createInAppEvents({ raw: EVENTS }),
  auth: { verify: async (t) => { const p = byToken(t); return p ? { id: p.sub, email: p.email } : null; } }
};
const ENV = { ENTRIES_IN_APP: 'on', ENTRIES_ALLOW_MEMORY_STORE: '1', HUB_PAYPAL_ENV: 'sandbox', ENTRIES_PUBLIC_URL: `http://localhost:${PORT}` };

// ---------- the pretend database (a view of the same store, with the same read rules) ----------
const SNAKE = { id: 'id', ref: 'ref', eventId: 'event_id', ownerId: 'owner_id', teamName: 'team_name', players: 'players', green: 'green', payerIndex: 'payer_index', payerName: 'payer_name',
  contactEmail: 'contact_email', contactPhone: 'contact_phone', method: 'method', status: 'status', amountCents: 'amount_cents', currency: 'currency', paidAt: 'paid_at', receivedAt: 'received_at',
  refundedAt: 'refunded_at', teamNo: 'team_no', needsReview: 'needs_review', createdAt: 'created_at', updatedAt: 'updated_at' };
const rowOf = (e) => Object.fromEntries(Object.entries(SNAKE).map(([k, c]) => [c, e[k] === undefined ? null : e[k]]));
function send(res, code, body) { res.writeHead(code, { 'content-type': 'application/json', 'access-control-allow-origin': '*' }); res.end(body == null ? '' : JSON.stringify(body)); }
const readBody = (req) => new Promise((ok) => { let s = ''; req.on('data', (d) => (s += d)); req.on('end', () => ok(s)); });
const whoIs = (req) => { const t = (req.headers.authorization || '').replace(/^Bearer /, ''); return byToken(t) || null; };

async function fakeDb(req, res, url) {
  const p = url.pathname.replace(/^\/fake/, '');
  if (req.method === 'OPTIONS') { res.writeHead(204, { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }); return res.end(); }
  const u = whoIs(req), raw = await readBody(req), body = raw ? JSON.parse(raw) : null;
  const dir = !!u && u.sub === PEOPLE.director.sub;
  if (/^\/auth\/v1\/token/.test(p)) return send(res, 200, { access_token: jwt(u || PEOPLE.pat), refresh_token: 'preview', expires_in: 86400 });
  const rpc = /^\/rest\/v1\/rpc\/(\w+)$/.exec(p);
  if (rpc) {
    if (!u) return send(res, 401, { message: 'not signed in' });
    const fn = rpc[1];
    if (fn === 'is_link_admin') return send(res, 200, dir);
    if (fn === 'app_member_search') {
      // Stand-in for public.app_member_search (member-platform/supabase/0023_member_search.sql): display names only, 2+ letters, at most 8.
      if (fault.nosearch) return send(res, 404, { code: 'PGRST202', message: 'Could not find the function public.app_member_search(p_q) in the schema cache' });
      if (fault.search) { fault.search = false; return send(res, 500, { message: 'pretend server trouble' }); }
      return send(res, 200, memberSearch(body && body.p_q));
    }
    const m = /^app_entry_(mark_received|undo_received|mark_refunded|set_team_no)$/.exec(fn);
    if (!m) return send(res, 404, { message: 'no such function' });
    if (!dir) return send(res, 403, { message: 'not_allowed' });
    const e = await store.getEntry(body.p_id);
    if (!e) return send(res, 400, { message: 'not_found' });
    const t = new Date().toISOString();
    if (m[1] === 'mark_received') {
      if (e.status === 'received') return send(res, 200, rowOf(e));
      if (e.status !== 'pending') return send(res, 400, { message: 'not_pending' });
      if (e.method === 'paypal') return send(res, 400, { message: 'paypal_entry' });
      return send(res, 200, rowOf(await store.updateEntry(e.id, { status: 'received', receivedAt: t })));
    }
    if (m[1] === 'undo_received') {
      if (e.status === 'pending') return send(res, 200, rowOf(e));
      if (e.status !== 'received') return send(res, 400, { message: 'not_received' });
      return send(res, 200, rowOf(await store.updateEntry(e.id, { status: 'pending', receivedAt: null })));
    }
    if (m[1] === 'mark_refunded') {
      if (e.status === 'refunded') return send(res, 200, rowOf(e));
      if (!['paid', 'received'].includes(e.status)) return send(res, 400, { message: 'nothing_to_refund' });
      return send(res, 200, rowOf(await store.updateEntry(e.id, { status: 'refunded', refundedAt: t, needsReview: null })));
    }
    const no = String(body.p_team_no || '').trim().toUpperCase();
    if (no && !/^[1-9][0-9]{0,2}[A-Z]?$/.test(no)) return send(res, 400, { message: 'bad_team_no' });
    return send(res, 200, rowOf(await store.updateEntry(e.id, { teamNo: no || null })));
  }
  const tm = /^\/rest\/v1\/(\w+)$/.exec(p);
  if (!tm) return send(res, 404, { message: 'not found' });
  if (tm[1] !== 'app_entries') return send(res, 200, []);          // other tables the app reads (event links and so on)
  if (!u) return send(res, 401, { message: 'not signed in' });
  if (req.method !== 'GET') return send(res, 403, { message: 'permission denied for table app_entries' });
  let rows = store._all().entries.filter((e) => dir || e.ownerId === u.sub);   // the read rules: own entries, or everything for a director
  for (const [k, v] of url.searchParams.entries()) {
    const m = /^eq\.(.*)$/.exec(v); if (!m || ['select', 'order'].includes(k)) continue;
    const key = Object.keys(SNAKE).find((c) => SNAKE[c] === k); rows = rows.filter((e) => String(e[key]) === m[1]);
  }
  rows.sort((a, b) => (url.searchParams.get('order') || '').endsWith('.desc') ? (a.createdAt < b.createdAt ? 1 : -1) : (a.createdAt < b.createdAt ? -1 : 1));
  return send(res, 200, rows.map(rowOf));
}

// ---------- the pretend PayPal page ----------
function payPalPage(rawToken) {
  const token = String(rawToken || '').replace(/[^A-Za-z0-9_-]/g, '');   // only letters, digits, - and _ ever reach the page
  const o = orders.get(token);
  if (!o) return '<!doctype html><meta charset="utf-8"><title>Pretend PayPal</title><p>No such pretend order.</p>';
  return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Pretend PayPal</title>
<style>body{font:18px/1.5 system-ui;margin:0;background:#f5f7fa}main{max-width:480px;margin:0 auto;padding:24px}.bar{background:#be1e2d;color:#fff;padding:12px 24px;font-weight:700}
button{display:block;width:100%;min-height:56px;margin:12px 0;font-size:18px;border-radius:28px;border:0;font-weight:700;cursor:pointer}.go{background:#ffc439}.no{background:#fff;border:2px solid #666}</style>
<div class="bar">PRETEND PayPal page (preview on this computer, not PayPal)</div><main><h1>Pay $${o.value}</h1><p>Southwest Bowls Division. This stands in for PayPal's own page, where the person logs in and approves. No card details are typed in the app.</p>
<button class="go" id="ok">Approve the payment</button><button class="no" id="cancel">Cancel and go back</button>
<script>
document.getElementById('ok').onclick=async()=>{await fetch('/__pp/approve?token=${token}');location.href=${JSON.stringify(o.returnUrl)}+'&token=${token}&PayerID=PREVIEWPAYER'};
document.getElementById('cancel').onclick=()=>{location.href=${JSON.stringify(o.cancelUrl)}+'&token=${token}'};
</script></main>`;
}

function previewPage() {
  const rows = Object.entries(PEOPLE).map(([k, p]) => `<li><button data-who="${k}">${p.label}</button></li>`).join('');
  return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>In-app entry preview</title>
<style>body{font:18px/1.5 system-ui;margin:24px;max-width:560px}button,a.b{display:block;width:100%;min-height:56px;margin:8px 0;font-size:18px;text-align:left;padding:0 16px;border-radius:12px;border:2px solid #999;background:#fff;color:#111;text-decoration:none;line-height:52px;box-sizing:border-box}ul{padding:0;list-style:none}</style>
<h1>In-app entry preview</h1><p>Made-up people, tournaments and a pretend PayPal. Pick who you are, then open a screen. Nothing leaves this computer.</p>
<ul>${rows}</ul><p id="msg"><b>Not signed in.</b></p>
<a class="b" href="/app/events/preview-mixed-triples-2027">Mixed Triples (positions, PayPal or check or cash)</a>
<a class="b" href="/app/events/preview-womens-pairs-2027">Women's Pairs (two greens)</a>
<a class="b" href="/app/events/preview-mens-fours-2027">Men's Fours (long name, four positions)</a>
<a class="b" href="/app/events/preview-open-pairs-2027">Open Pairs (not taking entries in the app)</a>
<a class="b" href="/app/entries">My entries</a><a class="b" href="/app/entries/for/preview-mixed-triples-2027">Director list: Mixed Triples</a><a class="b" href="/app/my">My SWD</a>
<h2>Make something go wrong, once</h2>
<button data-fault="create">The next PayPal start fails</button><button data-fault="search">The next member search fails</button><button data-fault="nosearch">Member search is not set up yet (stays on until Reset)</button><button data-fault="declined">The next payment is declined</button><button data-fault="slow">The next payment times out</button>
<button id="reset">Reset the pretend data</button><p id="m2"></p>
<script>
document.querySelectorAll('[data-who]').forEach(b=>b.onclick=async()=>{const r=await fetch('/preview/login?who='+b.dataset.who);const s=await r.json();localStorage.setItem('swd:session',JSON.stringify(s.session));localStorage.setItem('swd:profile',JSON.stringify(s.profile));localStorage.setItem('swd:memberPreview','true');document.getElementById('msg').innerHTML='<b>Signed in as '+b.textContent+'</b>'});
document.querySelectorAll('[data-fault]').forEach(b=>b.onclick=async()=>{await fetch('/preview/fault?k='+b.dataset.fault);document.getElementById('m2').textContent='Set: '+b.textContent});
document.getElementById('reset').onclick=async()=>{await fetch('/preview/reset');document.getElementById('m2').textContent='Data reset'};
</script>`;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (url.pathname.startsWith('/fake/')) return await fakeDb(req, res, url);
    if (url.pathname.startsWith('/api/entries/')) {
      const raw = req.method === 'POST' ? await readBody(req) : '';
      const q = Object.fromEntries(url.searchParams.entries());
      const r = { method: req.method, headers: req.headers, query: { ...q, action: url.pathname.split('/').pop() }, body: raw ? JSON.parse(raw) : undefined, url: req.url };
      const out = { code: 200, headers: {}, setHeader(k, v) { out.headers[k] = v; }, status(c) { out.code = c; return out; }, json(b) { res.writeHead(out.code, { 'content-type': 'application/json', ...out.headers }); res.end(JSON.stringify(b)); } };
      return await handle(r, out, { env: ENV, overrides });
    }
    if (url.pathname === '/preview') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); return res.end(previewPage()); }
    if (url.pathname === '/preview/login') { const p = PEOPLE[url.searchParams.get('who')]; if (!p) return send(res, 404, {}); return send(res, 200, { session: { access: jwt(p), refresh: 'preview', expires: Date.now() + 86400000 }, profile: { name: p.name } }); }
    if (url.pathname === '/preview/fault') { fault[url.searchParams.get('k')] = true; return send(res, 200, { ok: true }); }
    if (url.pathname === '/preview/reset') { for (const e of store._all().entries) await store.updateEntry(e.id, { status: 'refunded' }); resetSharedForTests(); orders.clear(); fault.nosearch = false; fault.search = false; return send(res, 200, { ok: true }); }
    if (url.pathname === '/__pp/approve') { const o = orders.get(url.searchParams.get('token')); if (o) o.approved = true; return send(res, 200, { ok: true }); }
    if (url.pathname === '/__fake-paypal') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); return res.end(payPalPage(url.searchParams.get('token'))); }
    if (url.pathname === '/events-data.json') { res.writeHead(200, { 'content-type': TYPES['.json'], 'cache-control': 'no-store' }); return res.end(JSON.stringify(EVENTS)); }
    const file = url.pathname === '/app' || url.pathname.startsWith('/app/') ? '/app.html' : url.pathname;
    const full = path.join(ROOT, path.normalize(file));
    if (!full.startsWith(ROOT) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) { res.writeHead(404); return res.end('not found'); }
    let data = fs.readFileSync(full);
    if (file === '/assets/app/app.js') data = Buffer.from(data.toString().replace('var ENTRY_ON = false;', 'var ENTRY_ON = true;').replaceAll(REAL_API, `http://localhost:${PORT}/fake`));
    // The one change to entry.js: "go to PayPal" opens the pretend page here instead of paypal.com
    if (file === '/assets/app/entry.js') data = Buffer.from(data.toString().replaceAll('root.location.assign(o.approveUrl)', "root.location.assign('/__fake-paypal?token=' + new URL(o.approveUrl).searchParams.get('token'))"));
    res.writeHead(200, { 'content-type': TYPES[path.extname(full)] || 'application/octet-stream', 'cache-control': 'no-store' });
    res.end(data);
  } catch (e) { console.error(e); res.writeHead(500, { 'content-type': 'text/plain' }); res.end('Something went wrong in the preview server.'); }
});
server.listen(PORT, () => console.log(`In-app entry preview: http://localhost:${PORT}/preview  (made-up data, nothing is sent anywhere; Ctrl+C to stop)`));
