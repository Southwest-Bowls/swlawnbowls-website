// The single entry function: routing, the off switches, the sandbox guard, the function count, the database requests
// and "no secrets in the code". Fakes only: no network, no PayPal, no Supabase. Run with `npm test`.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import handler from '../api/entries/[action].js';
import { ACTIONS, handle, buildInAppDeps, entriesSwitchedOn, resetSharedForTests } from '../api/entries/_lib/router.js';
import { createRestInAppStore, createSupabaseAuth, createMemoryInAppStore } from '../api/entries/_lib/inapp-store.js';
import { createInAppEvents, startPayment, createEntry, ServiceError } from '../api/entries/_lib/inapp.js';
import { createPayPalClient, resolveBase } from '../api/entries/_lib/paypal.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const NOW = Date.parse('2027-05-01T17:00:00Z');
const USER = { id: '00000000-0000-4000-8000-0000000000a1', email: 'a@example.test' };
const TOKEN = 'test-token-test-token-test-token';
const RAW = [{ id: 'test-triples-2027', title: '2027 SWD Test Triples', date: 'Saturday, June 12, 2027', format: 'triples', fee: '$45/team', deadline: 'Entry deadline: June 5, 2027', inAppEntry: true, club: { name: 'Test Club' } }];

function res() {
  const r = { code: 200, headers: {}, out: null, setHeader(k, v) { r.headers[k] = v; }, status(c) { r.code = c; return r; }, json(o) { r.out = o; return r; }, end() { return r; } };
  return r;
}
const call = (action, { method = 'POST', body, query = {}, headers = {}, env = { ENTRIES_IN_APP: 'on', ENTRIES_ALLOW_MEMORY_STORE: '1' }, overrides = {} } = {}) => {
  const r = res();
  return handle({ method, body, query: { action, ...query }, headers }, r, { env, overrides }).then(() => r);
};
const overrides = () => ({
  now: () => NOW,
  store: createMemoryInAppStore(),
  auth: { verify: async (t) => (t === TOKEN ? USER : null) },
  events: createInAppEvents({ raw: RAW, now: () => NOW }),
  paypal: { createOrder: async () => ({ id: 'O1', links: [{ rel: 'payer-action', href: 'https://www.sandbox.paypal.com/checkoutnow?token=O1' }] }), captureOrder: async () => ({}), getOrder: async () => ({}), verifyWebhook: async () => ({ ok: true }) },
});
const players = [{ role: 'Skip', name: 'Test Person One' }, { role: 'Vice', name: 'Test Person Two' }, { role: 'Lead', name: 'Test Person Three' }];

// ---------------------------------------------------------------- one function
test('every entry request goes through ONE function file', () => {
  const files = fs.readdirSync(path.join(ROOT, 'api', 'entries')).filter((f) => f !== '_lib');
  assert.deepEqual(files, ['[action].js'], 'api/entries holds only the router; the old create, order, capture, status and webhook files are gone');
  assert.equal(typeof handler, 'function');
  assert.deepEqual(ACTIONS, ['create', 'order', 'capture', 'status', 'webhook', 'pass-link', 'pass']);
});

test('the site stays within Vercel Hobby\'s 12 functions even with entries switched on', () => {
  const found = [];
  (function walk(dir) {
    for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
      if (f.name.startsWith('_')) continue;   // Vercel does not turn underscore files and folders into functions
      const p = path.join(dir, f.name);
      if (f.isDirectory()) walk(p);
      else if (/\.(js|mjs|ts)$/.test(f.name)) found.push(path.relative(ROOT, p));
    }
  })(path.join(ROOT, 'api'));
  const ignored = read('.vercelignore').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
  const deployedNow = found.filter((f) => !ignored.some((g) => g.startsWith('/') && ('/' + f).startsWith(g)));
  assert.ok(found.includes('api/entries/[action].js'));
  assert.ok(!deployedNow.includes('api/entries/[action].js'), 'the entry function is not deployed while /api/entries/ is in .vercelignore');
  assert.ok(found.length <= 12, `with entries on there would be ${found.length} functions: ${found.join(', ')}`);
});

test('the entry function stays out of deploys until someone removes its line from .vercelignore', () => {
  assert.match(read('.vercelignore'), /^\/api\/entries\/$/m);
});

// ---------------------------------------------------------------- switched off
test('everything answers "not switched on" unless ENTRIES_IN_APP is exactly "on"', async () => {
  for (const v of [undefined, '', '1', 'true', 'ON', 'yes']) {
    assert.equal(entriesSwitchedOn({ ENTRIES_IN_APP: v }), false, String(v));
    for (const a of ACTIONS) {
      const r = await call(a, { env: { ENTRIES_IN_APP: v }, overrides: overrides() });
      assert.equal(r.code, 503);
      assert.equal(r.out.error, 'entries_off');
    }
  }
  assert.equal(entriesSwitchedOn({ ENTRIES_IN_APP: 'on' }), true);
});

test('the bundled app can ask permission first (OPTIONS) and gets the headers it needs, with the switch off or on', async () => {
  for (const env of [{}, { ENTRIES_IN_APP: 'on', ENTRIES_ALLOW_MEMORY_STORE: '1' }]) {
    const r = await call('create', { method: 'OPTIONS', env, overrides: overrides() });
    assert.equal(r.code, 204);
    assert.match(r.headers['Access-Control-Allow-Headers'], /Authorization/);
    assert.match(r.headers['Access-Control-Allow-Headers'], /Content-Type/);
    assert.match(r.headers['Access-Control-Allow-Methods'], /POST/);
    assert.equal(r.headers['Access-Control-Allow-Origin'], '*');
  }
  const post = await call('create', { body: {}, overrides: overrides() });
  assert.equal(post.headers['Access-Control-Allow-Origin'], '*', 'real answers carry the headers too');
});

test('with the switch on: unknown actions are 404, wrong methods 405, no sign-in 401', async () => {
  assert.equal((await call('nope', { overrides: overrides() })).code, 404);
  assert.equal((await call('constructor', { overrides: overrides() })).code, 404, 'object property names are not actions');
  assert.equal((await call('create', { method: 'GET', overrides: overrides() })).code, 405);
  assert.equal((await call('status', { method: 'POST', overrides: overrides() })).code, 405);
  for (const a of ['create', 'order', 'capture']) assert.equal((await call(a, { body: {}, overrides: overrides() })).code, 401, a);
  assert.equal((await call('status', { method: 'GET', query: { id: 'x' }, overrides: overrides() })).code, 401);
  const r = await call('create', { body: {}, overrides: overrides() });
  assert.equal(r.headers['Cache-Control'], 'no-store');
});

test('create then order through the router, signed in', async () => {
  const o = overrides();
  const auth = { authorization: `Bearer ${TOKEN}` };
  const c = await call('create', { headers: auth, overrides: o, body: { eventId: 'test-triples-2027', players, payerIndex: 1, method: 'paypal' } });
  assert.equal(c.code, 200);
  assert.equal(c.out.entry.status, 'pending');
  const ord = await call('order', { headers: auth, overrides: o, body: { entryId: c.out.entry.id } });
  assert.equal(ord.code, 200);
  assert.equal(ord.out.approveUrl, 'https://www.sandbox.paypal.com/checkoutnow?token=O1');
  const st = await call('status', { method: 'GET', headers: auth, overrides: o, query: { id: c.out.entry.id } });
  assert.ok(st.out.entry.teamName.length > 2 && !('ownerId' in st.out.entry));
  const bad = await call('create', { headers: auth, overrides: o, body: { eventId: 'test-triples-2027' } });
  assert.equal(bad.code, 422);
  assert.ok(bad.out.message, 'a plain message comes back');
});

test('webhook goes through the router and does not need a sign-in, only a valid signature', async () => {
  const o = overrides();
  o.paypal.verifyWebhook = async () => ({ ok: false });
  const r = await call('webhook', { overrides: o, body: { id: 'WH', event_type: 'PAYMENT.CAPTURE.COMPLETED' }, headers: { 'paypal-transmission-id': 'T' } });
  assert.equal(r.code, 400);
});

test('server errors show nothing about what went wrong', async () => {
  const o = overrides();
  o.store.findLive = async () => { throw new Error('secret database detail'); };
  const r = await call('create', { headers: { authorization: `Bearer ${TOKEN}` }, overrides: o, body: { eventId: 'test-triples-2027', teamName: 'Team', players, payerIndex: 0, method: 'cash' } });
  assert.equal(r.code, 500);
  assert.deepEqual(r.out, { error: 'server_error' });
});

test('deployed without a database it refuses instead of keeping entries in memory', async () => {
  resetSharedForTests();
  await assert.rejects(buildInAppDeps({ VERCEL: '1' }), (e) => e instanceof ServiceError && e.status === 503 && e.code === 'store_unavailable');
  resetSharedForTests();
  assert.ok(await buildInAppDeps({ VERCEL: '1', ENTRIES_ALLOW_MEMORY_STORE: '1' }));
  resetSharedForTests();
});

// ---------------------------------------------------------------- sandbox guard
test('PayPal refuses to run in any mode but the exact word "sandbox"', async () => {
  for (const v of [undefined, '', 'live', 'production', 'Sandbox', 'SANDBOX', ' sandbox', 'sandbox ']) {
    assert.throws(() => resolveBase({ HUB_PAYPAL_ENV: v }), /sandbox/, String(v));
    const client = createPayPalClient({ env: { HUB_PAYPAL_ENV: v, HUB_PAYPAL_CLIENT_ID: 'x', HUB_PAYPAL_CLIENT_SECRET: 'y' }, fetch: async () => { throw new Error('must not be called'); } });
    await assert.rejects(client.createOrder({ entry: { id: 'e', amountCents: 100 }, event: { title: 't' } }), /sandbox/);
    resetSharedForTests();
    const deps = await buildInAppDeps({ HUB_PAYPAL_ENV: v, ENTRIES_ALLOW_MEMORY_STORE: '1' }, { store: createMemoryInAppStore() });
    await assert.rejects(deps.paypal.createOrder(), (e) => e.status === 503 && e.code === 'paypal_unavailable');
    await assert.rejects(deps.paypal.captureOrder('x'), (e) => e.status === 503);
    assert.deepEqual(await deps.paypal.verifyWebhook({ headers: {}, body: {} }), { ok: false }, 'a webhook is never accepted without PayPal');
  }
  resetSharedForTests();
});

test('in production mode the whole enter-and-pay path stops at PayPal, and the entry stays unpaid', async () => {
  resetSharedForTests();
  const store = createMemoryInAppStore();
  const base = { ENTRIES_IN_APP: 'on', ENTRIES_ALLOW_MEMORY_STORE: '1', HUB_PAYPAL_ENV: 'production' };
  const ov = { now: () => NOW, store, auth: { verify: async () => USER }, events: createInAppEvents({ raw: RAW, now: () => NOW }) };
  const auth = { authorization: `Bearer ${TOKEN}` };
  const c = await call('create', { env: base, headers: auth, overrides: ov, body: { eventId: 'test-triples-2027', teamName: 'Prod Team', players, payerIndex: 0, method: 'paypal' } });
  assert.equal(c.code, 200);
  const o = await call('order', { env: base, headers: auth, overrides: ov, body: { entryId: c.out.entry.id } });
  assert.equal(o.code, 503);
  assert.equal(o.out.error, 'paypal_unavailable');
  assert.equal((await store.getEntry(c.out.entry.id)).status, 'pending');
  resetSharedForTests();
});

test('in sandbox mode every PayPal request goes to the sandbox address and returns to the app', async () => {
  resetSharedForTests();
  const urls = [];
  let orderBody = null;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    urls.push(String(url));
    const json = (o) => ({ ok: true, status: 200, json: async () => o });
    if (String(url).endsWith('/v1/oauth2/token')) return json({ access_token: 'fake-access', expires_in: 3600 });
    orderBody = JSON.parse(opts.body);
    return json({ id: 'SBX1', links: [{ rel: 'payer-action', href: 'https://www.sandbox.paypal.com/checkoutnow?token=SBX1' }] });
  };
  try {
    const store = createMemoryInAppStore();
    const env = { HUB_PAYPAL_ENV: 'sandbox', HUB_PAYPAL_CLIENT_ID: 'test-id', HUB_PAYPAL_CLIENT_SECRET: 'test-secret', ENTRIES_ALLOW_MEMORY_STORE: '1' };
    const deps = await buildInAppDeps(env, { store, now: () => NOW, events: createInAppEvents({ raw: RAW, now: () => NOW }) });
    const { entry } = await createEntry(deps, USER, { eventId: 'test-triples-2027', players, payerIndex: 0, method: 'paypal' });
    const r = await startPayment(deps, USER, { entryId: entry.id });
    assert.match(r.approveUrl, /^https:\/\/www\.sandbox\.paypal\.com\//);
    assert.ok(urls.length >= 2 && urls.every((u) => u.startsWith('https://api-m.sandbox.paypal.com/')), urls.join(' '));
    const ctx = orderBody.payment_source.paypal.experience_context;
    assert.equal(ctx.return_url, `https://swlawnbowls-website.vercel.app/app/entries/${entry.id}/paypal?r=ok`);
    assert.equal(ctx.cancel_url, `https://swlawnbowls-website.vercel.app/app/entries/${entry.id}/paypal?r=cancel`);
    assert.equal(orderBody.purchase_units[0].custom_id, entry.id);
    assert.equal(orderBody.purchase_units[0].amount.value, '45.00');
    assert.equal(JSON.stringify(orderBody).includes('card'), false, 'no card fields are ever sent or collected');
  } finally {
    globalThis.fetch = realFetch;
    resetSharedForTests();
  }
});

// ---------------------------------------------------------------- the real database over REST
function fakeFetch(answers) {
  const seen = [];
  const f = async (url, opts = {}) => {
    seen.push({ url: String(url), method: opts.method || 'GET', headers: opts.headers || {}, body: opts.body ? JSON.parse(opts.body) : undefined });
    const a = answers.shift() || { status: 200, json: [] };
    return { ok: a.status >= 200 && a.status < 300, status: a.status, text: async () => (a.json === undefined ? '' : JSON.stringify(a.json)), json: async () => a.json };
  };
  f.seen = seen;
  return f;
}

test('the database store sends the key only in headers, and the status test inside the update request', async () => {
  const f = fakeFetch([{ status: 200, json: [{ id: '00000000-0000-4000-8000-000000000001', status: 'paid', team_name: 'T' }] }, { status: 200, json: [] }]);
  const s = createRestInAppStore({ baseUrl: 'https://db.example.test/', key: 'server-key-for-test', fetch: f });
  const won = await s.transitionEntry('00000000-0000-4000-8000-000000000001', ['pending'], { status: 'paid', paidAt: '2027-05-01T00:00:00Z', ownerId: 'ignored', ref: 'IGNORED' });
  assert.equal(won.status, 'paid');
  assert.equal(won.teamName, 'T');
  const lost = await s.transitionEntry('00000000-0000-4000-8000-000000000001', ['pending'], { status: 'paid' });
  assert.equal(lost, null, 'nothing changed means someone else got there first');
  const q = f.seen[0];
  assert.equal(q.method, 'PATCH');
  assert.match(q.url, /^https:\/\/db\.example\.test\/rest\/v1\/app_entries\?id=eq\.[0-9a-f-]+&status=in\.\(pending\)$/);
  const f2 = fakeFetch([{ status: 200, json: [] }]);
  await createRestInAppStore({ baseUrl: 'https://db.example.test/', key: 'k', fetch: f2 }).transitionEntry('00000000-0000-4000-8000-000000000001', ['pending'], { status: 'paid' }, { amountCents: 4500, paypalOrderId: 'ORD1' });
  assert.match(f2.seen[0].url, /&amount_cents=eq\.4500&paypal_order_id=eq\.ORD1$/, 'the price and order are tested in the same request');
  const f3 = fakeFetch([{ status: 200, json: [] }]);
  await createRestInAppStore({ baseUrl: 'https://db.example.test/', key: 'k', fetch: f3 }).transitionEntry('00000000-0000-4000-8000-000000000001', ['pending'], { status: 'paid' }, { amountCents: 4500, paypalOrderId: null });
  assert.match(f3.seen[0].url, /&paypal_order_id=is\.null$/);
  assert.equal(q.headers.apikey, 'server-key-for-test');
  assert.ok(!q.url.includes('server-key'));
  assert.deepEqual(Object.keys(q.body).sort(), ['paid_at', 'status', 'updated_at'], 'owner and ref can never be patched');
});

test('the database store maps a double entry to a plain "already has one", and ignores duplicate payments', async () => {
  const f = fakeFetch([{ status: 409, json: { code: '23505' } }, { status: 201, json: [] }, { status: 200, json: [{ paypal_capture_id: 'C1', status: 'captured', amount_cents: 4500 }] }]);
  const s = createRestInAppStore({ baseUrl: 'https://db.example.test', key: 'k-for-test', fetch: f });
  await assert.rejects(s.insertEntry({ id: 'x', ref: 'R', eventId: 'e', ownerId: 'o' }), (e) => e.code === 'duplicate_live');
  const p = await s.addPayment({ entryId: 'e', paypalCaptureId: 'C1', status: 'captured', amountCents: 4500, currency: 'USD', source: 'capture' });
  assert.equal(p.created, false);
  assert.equal(p.row.amountCents, 4500);
  assert.match(f.seen[1].headers.prefer, /ignore-duplicates/);
});

test('the sign-in check asks the auth service with only the public key', async () => {
  const f = fakeFetch([{ status: 200, json: { id: USER.id, email: USER.email } }, { status: 401, json: {} }, { status: 500, json: {} }]);
  const a = createSupabaseAuth({ baseUrl: 'https://db.example.test', anonKey: 'public-key-for-test', fetch: f });
  assert.deepEqual(await a.verify(TOKEN), USER);
  assert.equal(await a.verify('bad'), null);
  await assert.rejects(a.verify(TOKEN));
  assert.equal(f.seen[0].url, 'https://db.example.test/auth/v1/user');
  assert.equal(f.seen[0].headers.apikey, 'public-key-for-test');
  assert.equal(f.seen[0].headers.authorization, `Bearer ${TOKEN}`);
});

// ---------------------------------------------------------------- no secrets
const FILES = [
  'api/entries/[action].js', 'api/entries/_lib/router.js', 'api/entries/_lib/inapp.js', 'api/entries/_lib/inapp-store.js',
  'assets/app/entry-logic.js', 'assets/app/entry.js', 'assets/app/entry-badge.js', 'assets/app/entry.css',
  'member-platform/supabase/0022_in_app_entries.sql', 'member-platform/supabase/0023_member_search.sql', 'docs/in-app-entry.md',
];

test('no keys, secrets, tokens or PayPal client ids are written in the entry code, migration or doc', () => {
  const patterns = [
    [/sb_secret_[A-Za-z0-9_-]{10,}/, 'Supabase secret key'],
    [/sb_publishable_[A-Za-z0-9_-]{10,}/, 'Supabase key (even public ones stay in app.js only)'],
    [/eyJ[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{15,}/, 'a JWT'],
    [/\bA[A-Za-z0-9_-]{70,}\b/, 'a PayPal client id'],
    [/\bE[A-Za-z0-9_-]{70,}\b/, 'a PayPal secret'],
    [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'a private key'],
    [/\b[A-Za-z0-9._%+-]+@(?!example\.test)[A-Za-z0-9-]+\.(com|org|net)\b/, 'a real email address'],
    [/(client_secret|service_role_key|api[_-]?key)\s*[:=]\s*['"][^'"]{8,}['"]/i, 'a quoted key value'],
  ];
  for (const f of FILES) {
    if (!fs.existsSync(path.join(ROOT, f))) continue;
    const text = read(f);
    for (const [re, what] of patterns) assert.ok(!re.test(text), `${f} looks like it contains ${what}`);
    assert.ok(!/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(text), `${f} has an emoji`);
  }
});

test('the entry code reads secrets only from environment variable NAMES', () => {
  const code = ['api/entries/_lib/router.js', 'api/entries/_lib/inapp.js', 'api/entries/_lib/inapp-store.js'].map(read).join('\n');
  for (const name of ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_ANON_KEY', 'HUB_PAYPAL_ENV', 'ENTRIES_IN_APP']) assert.ok(code.includes(name) || name.startsWith('HUB_'), name);
  assert.ok(!/console\.(log|info|debug)/.test(code), 'nothing is logged, so nothing can leak into a log');
});

test('the entry function has no import.meta (Vercel cannot build it) and the switch-on note for its tournament list is in place', () => {
  const root = ROOT;
  for (const f of ['api/entries/[action].js', 'api/entries/_lib/router.js', 'api/entries/_lib/inapp.js', 'api/entries/_lib/inapp-store.js', 'api/entries/_lib/service.js', 'api/entries/_lib/store.js', 'api/entries/_lib/paypal.js', 'api/entries/_lib/wallet.js']) {
    assert.ok(!/import\.meta\.url\s*\)/.test(fs.readFileSync(path.join(root, f), 'utf8').replace(/\/\/.*$/gm, '')), f + ' must not use import.meta.url');
  }
  // When the line `/api/entries/` is removed from .vercelignore (switch-on), vercel.json must also carry
  // "functions": { "api/entries/[action].js": { "includeFiles": "events-data.json" } } so the tournament list ships with the
  // function. It is NOT in vercel.json today: a functions entry for a file that .vercelignore excludes fails the deploy.
  const v = JSON.parse(fs.readFileSync(path.join(root, 'vercel.json'), 'utf8'));
  assert.ok(!v.functions || !v.functions['api/entries/[action].js'], 'not configured while the function is excluded from deploys');
});
