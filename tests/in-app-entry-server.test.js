// In-app entry service: create, order, capture, status, webhook, and the single router. Fakes only: no network,
// no PayPal, no Supabase, no secrets. Run with `npm test`.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  createEntry, startPayment, captureOrder, getStatus, handleWebhook, authenticate, createInAppEvents, publicEntry, isPayPalUrl,
} from '../api/entries/_lib/inapp.js';
import { createMemoryInAppStore } from '../api/entries/_lib/inapp-store.js';
import { ServiceError, createRateLimiter } from '../api/entries/_lib/service.js';

const NOW = Date.parse('2027-05-01T17:00:00Z');
const RAW = [
  { id: 'test-triples-2027', title: '2027 SWD Test Triples', date: 'Saturday, June 12, 2027', format: 'triples', fee: '$45/team', deadline: 'Entry deadline: June 5, 2027', inAppEntry: true, club: { name: 'Test Club' } },
  { id: 'test-two-greens-2027', title: '2027 SWD Test Pairs', date: 'Sunday, June 13, 2027', format: 'pairs', fee: '$60/team', deadline: 'Entry deadline: June 6, 2027', inAppEntry: true, greens: ['A', 'B'], club: { name: 'Test Club' } },
  { id: 'test-labels-2027', title: '2027 SWD Test Labels', date: 'Saturday, June 19, 2027', format: 'triples', fee: '$30 per person', deadline: 'June 12, 2027', inAppEntry: true, paypal: { system: 'modern', playerLabels: ['Skip', 'Vice', 'Lead'] }, club: { name: 'Test Club' } },
  { id: 'test-not-in-app-2027', title: '2027 SWD Old Way', date: 'Saturday, June 12, 2027', format: 'pairs', fee: '$60/team', deadline: 'Entry deadline: June 5, 2027', club: { name: 'Test Club' } },
  { id: 'test-passed-2027', title: '2027 SWD Late', date: 'Saturday, June 12, 2027', format: 'pairs', fee: '$60/team', deadline: 'Entry deadline: April 1, 2027', inAppEntry: true, club: { name: 'Test Club' } },
  { id: 'test-rinks-2027', title: '2027 SWD Rinks', date: 'Saturday, June 12, 2027', format: 'rinks', fee: '$120/team', deadline: 'Entry deadline: June 5, 2027', inAppEntry: true, club: { name: 'Test Club' } },
  { id: 'test-bare-fee-2027', title: '2027 SWD Bare Fee', date: 'Saturday, June 12, 2027', format: 'triples', fee: '$45', deadline: 'Entry deadline: June 5, 2027', inAppEntry: true, club: { name: 'Test Club' } },
];
const U = {
  a: { id: '00000000-0000-4000-8000-0000000000a1', email: 'A@Example.test' },
  b: { id: '00000000-0000-4000-8000-0000000000b2', email: 'b@example.test' },
};
const TRIPLES = [{ role: 'Skip', name: 'Test Person One' }, { role: 'Vice', name: 'Test Person Two' }, { role: 'Lead', name: 'Test Person Three' }];
const body = (extra) => ({ eventId: 'test-triples-2027', players: TRIPLES, payerIndex: 0, method: 'paypal', phone: '', ...extra });

// A pretend PayPal. Orders live in a map. `plan` lets a test make the next call fail in a chosen way.
function fakePayPal() {
  const orders = new Map();
  const calls = [];
  const plan = {};
  let n = 0;
  const err = (issue, status = 422) => Object.assign(new Error('pp'), { code: 'paypal_http', status, paypal: { issues: [issue] } });
  const api = {
    calls, plan, orders,
    async createOrder(a) {
      calls.push(['createOrder', a]);
      if (plan.createOrder) throw plan.createOrder;
      const dupe = [...orders.values()].find((o) => o.requestId === a.requestId);
      if (dupe) return dupe.public;
      const id = `ORDER${++n}`;
      const o = { id, requestId: a.requestId, entryId: a.entryId, amount: (a.amountCents / 100).toFixed(2), approved: false, captured: null,
        public: { id, status: 'PAYER_ACTION_REQUIRED', links: [{ rel: 'self', href: `https://api-m.sandbox.paypal.com/v2/checkout/orders/${id}` }, { rel: 'payer-action', href: `https://www.sandbox.paypal.com/checkoutnow?token=${id}` }] } };
      orders.set(id, o);
      return o.public;
    },
    async captureOrder(id) {
      calls.push(['captureOrder', id]);
      if (plan.capture) { const e = plan.capture; delete plan.capture; throw e; }
      const o = orders.get(id);
      if (!o) throw err('RESOURCE_NOT_FOUND', 404);
      if (!o.approved) throw err('ORDER_NOT_APPROVED');
      if (o.captured) throw err('ORDER_ALREADY_CAPTURED');
      o.captured = { id: `CAP-${id}`, status: plan.captureStatus || 'COMPLETED', amount: { value: plan.captureValue || o.amount, currency_code: plan.captureCurrency || 'USD' }, custom_id: o.entryId };
      return api.shape(o);
    },
    async getOrder(id) { calls.push(['getOrder', id]); const o = orders.get(id); if (!o) throw err('RESOURCE_NOT_FOUND', 404); return api.shape(o); },
    shape(o) { return { id: o.id, purchase_units: [{ custom_id: o.entryId, payments: { captures: o.captured ? [o.captured] : [] } }] }; },
    async verifyWebhook({ headers }) { return { ok: headers['x-fake-valid'] !== 'no' }; },
    approve(id) { orders.get(id).approved = true; },
  };
  return api;
}

function world(extra = {}) {
  const store = createMemoryInAppStore();
  const paypal = fakePayPal();
  let k = 0;
  const clock = { t: NOW };
  const deps = {
    store, paypal,
    events: createInAppEvents({ raw: RAW, now: () => clock.t }),
    now: () => clock.t,
    random: (n) => crypto.createHash('sha256').update(String(++k)).digest().subarray(0, n),
    uuid: () => `00000000-0000-4000-8000-${String(++k).padStart(12, '0')}`,
    publicUrl: 'https://example.test',
    rateLimiter: null,
    ...extra,
  };
  return { deps, store, paypal, clock };
}
const fail = async (p, status, code) => {
  await assert.rejects(p, (e) => e instanceof ServiceError && e.status === status && (!code || e.code === code), `expected ${status} ${code || ''}`);
};

// ---------------------------------------------------------------- events
test('only tournaments that say inAppEntry are enterable in the app, and only when open with a clear fee', async () => {
  const { deps } = world();
  const ev = (id) => deps.events.getEvent(id);
  assert.equal((await ev('test-triples-2027')).inApp, true);
  assert.equal((await ev('test-not-in-app-2027')).inApp, false);
  assert.equal((await ev('test-triples-2027')).amountCents, 4500);
  assert.equal((await ev('test-labels-2027')).amountCents, 9000, 'a per-person fee is multiplied by the team size');
  assert.deepEqual((await ev('test-two-greens-2027')).greens, ['A', 'B']);
  assert.deepEqual((await ev('test-triples-2027')).greens, []);
  assert.equal(await ev('nope'), null);
});

// ---------------------------------------------------------------- create
test('create saves a pending entry with the amount taken from the tournament, never the browser', async () => {
  const { deps, store } = world();
  const r = await createEntry(deps, U.a, body({ amountCents: 1, amount: '0.01', status: 'paid', ownerId: U.b.id }));
  assert.equal(r.created, true);
  assert.equal(r.entry.status, 'pending');
  assert.equal(r.entry.amountCents, 4500);
  assert.equal(r.entry.teamName, 'Test Person One / Test Person Two / Test Person Three', 'teams are not named: the label is the players, in playing order');
  assert.deepEqual(r.entry.players.map((p) => p.role), ['Skip', 'Vice', 'Lead']);
  assert.match(r.entry.ref, /^[A-HJ-NP-Z2-9]{8}$/);
  const saved = (await store.getEntry(r.entry.id));
  assert.equal(saved.ownerId, U.a.id, 'the owner is the signed-in person, whatever the browser says');
  assert.equal(saved.contactEmail, 'a@example.test');
  assert.equal(saved.paypalOrderId, null);
  assert.equal(r.entry.ownerId, undefined, 'the person never sees owner ids');
  assert.equal(r.entry.needsReview, undefined);
  assert.equal(saved.eventEndDate, '2027-06-12', 'the last day of the tournament is saved so contact details can be cleared the day after');
  assert.equal(r.entry.eventEndDate, undefined, 'the person does not need to see it');
});

test('create keeps check and cash entries as unpaid, with no PayPal call', async () => {
  for (const method of ['check', 'cash']) {
    const { deps, paypal } = world();
    const r = await createEntry(deps, U.a, body({ method }));
    assert.equal(r.entry.status, 'pending');
    assert.equal(r.entry.method, method);
    assert.equal(paypal.calls.length, 0);
  }
});

test('create checks positions, names, payer and green', async () => {
  const { deps } = world();
  await fail(createEntry(deps, U.a, body({ method: 'bitcoin' })), 422, 'bad_method');
  assert.equal((await createEntry(deps, U.a, body({ teamName: 'Typed Name Is Ignored' }))).entry.teamName, 'Test Person One / Test Person Two / Test Person Three');
  await fail(createEntry(deps, U.a, body({ players: TRIPLES.slice(0, 2) })), 422, 'bad_players');
  await fail(createEntry(deps, U.a, body({ players: [TRIPLES[1], TRIPLES[0], TRIPLES[2]] })), 422, 'bad_roles');
  await fail(createEntry(deps, U.a, body({ players: [{ role: 'Skip', name: 'X' }, TRIPLES[1], TRIPLES[2]] })), 422, 'bad_name');
  await fail(createEntry(deps, U.a, body({ payerIndex: 3 })), 422, 'bad_payer');
  await fail(createEntry(deps, U.a, body({ payerIndex: null, payerName: '' })), 422, 'bad_payer');
  const other = await createEntry(deps, U.a, body({ payerIndex: null, payerName: 'A Friend' }));
  assert.equal(other.entry.payerName, 'A Friend');
  assert.equal(other.entry.payerIndex, null);
  const player = await createEntry(deps, U.b, body({ payerIndex: 1 }));
  assert.equal(player.entry.payerName, 'Test Person Two');
});

test('green: offered only when the tournament has two, neutral choice allowed', async () => {
  const { deps } = world();
  const pairs = [{ role: 'Skip', name: 'Test Person One' }, { role: 'Lead', name: 'Test Person Two' }];
  const base = { eventId: 'test-two-greens-2027', players: pairs };
  await fail(createEntry(deps, U.a, body({ ...base, green: 'C' })), 422, 'bad_green');
  const none = await createEntry(deps, U.a, body({ ...base }));
  assert.equal(none.entry.green, null);
  const b = await createEntry(deps, U.b, body({ ...base, green: 'B' }));
  assert.equal(b.entry.green, 'B');
  // a tournament with one green ignores a green sent by the browser
  const one = await createEntry(deps, U.a, body({ green: 'A' }));
  assert.equal(one.entry.green, null);
});

test('create refuses tournaments that are closed, not in the app, or unclear about the fee', async () => {
  const { deps, clock } = world();
  await fail(createEntry(deps, U.a, body({ eventId: 'nope' })), 404, 'event_not_found');
  await fail(createEntry(deps, U.a, body({ eventId: 'test-not-in-app-2027' })), 409, 'not_in_app');
  await fail(createEntry(deps, U.a, body({ eventId: 'test-passed-2027', players: TRIPLES.slice(0, 2).map((p, i) => ({ ...p, role: ['Skip', 'Lead'][i] })) })), 409, 'event_closed');
  await fail(createEntry(deps, U.a, body({ eventId: 'test-rinks-2027' })), 409, 'event_closed');
  await fail(createEntry(deps, U.a, body({ eventId: 'test-bare-fee-2027' })), 409, 'event_closed');
  clock.t = Date.parse('2027-06-06T20:00:00Z');   // the evening after the deadline day (California time)
  await fail(createEntry(deps, U.a, body()), 409, 'event_closed');
});

test('create needs a signed-in person, and is rate limited', async () => {
  const { deps } = world({ auth: { verify: async (t) => (t === 'good-token-good-token-1' ? U.a : null) } });
  await fail(authenticate(deps, { headers: {} }), 401, 'sign_in_needed');
  await fail(authenticate(deps, { headers: { authorization: 'Basic abc' } }), 401, 'sign_in_needed');
  await fail(authenticate(deps, { headers: { authorization: 'Bearer wrong-token-wrong-token-1' } }), 401, 'sign_in_needed');
  assert.equal((await authenticate(deps, { headers: { authorization: 'Bearer good-token-good-token-1' } })).id, U.a.id);
  const down = world({ auth: { verify: async () => { throw new Error('boom'); } } }).deps;
  await fail(authenticate(down, { headers: { authorization: 'Bearer good-token-good-token-1' } }), 503, 'auth_unavailable');
  const limited = world({ rateLimiter: createRateLimiter({ limit: 2, now: () => NOW }) }).deps;
  await createEntry(limited, U.a, body());
  await createEntry(limited, U.a, body());
  await fail(createEntry(limited, U.a, body()), 429, 'rate_limited');
});

test('a double tap or a retry returns the same entry; details are replaced while unpaid', async () => {
  const { deps, store } = world();
  const [x, y] = await Promise.all([createEntry(deps, U.a, body()), createEntry(deps, U.a, body())]);
  assert.equal(x.entry.id, y.entry.id);
  assert.equal(store._all().entries.length, 1);
  const again = await createEntry(deps, U.a, body({ method: 'check', players: [TRIPLES[0], { role: 'Vice', name: 'New Vice' }, TRIPLES[2]] }));
  assert.equal(again.entry.id, x.entry.id);
  assert.equal(again.entry.method, 'check');
  assert.equal(again.entry.teamName, 'Test Person One / New Vice / Test Person Three');
  assert.equal(store._all().entries.length, 1);
});

test('two people can each enter their own team; one person gets one entry per tournament', async () => {
  const { deps, store } = world();
  const a = await createEntry(deps, U.a, body());
  const b = await createEntry(deps, U.b, body({ players: [{ role: 'Skip', name: 'Other Skip' }, { role: 'Vice', name: 'Other Vice' }, { role: 'Lead', name: 'Other Lead' }] }));
  assert.notEqual(a.entry.id, b.entry.id);
  assert.equal(store._all().entries.length, 2);
});

test('someone who comes back after paying gets their paid entry unchanged', async () => {
  const { deps, store } = world();
  const r = await createEntry(deps, U.a, body({ method: 'cash' }));
  await store.transitionEntry(r.entry.id, ['pending'], { status: 'received' });
  const back = await createEntry(deps, U.a, body({ players: [{ role: 'Skip', name: 'Trying To Change It' }, TRIPLES[1], TRIPLES[2]] }));
  assert.equal(back.already, true);
  assert.equal(back.entry.teamName, 'Test Person One / Test Person Two / Test Person Three');
  assert.equal(back.entry.status, 'received');
});

// ---------------------------------------------------------------- order
test('order gives PayPal\'s own approval page, and the return addresses point back into the app', async () => {
  const { deps, paypal } = world();
  const { entry } = await createEntry(deps, U.a, body());
  const r = await startPayment(deps, U.a, { entryId: entry.id });
  assert.match(r.approveUrl, /^https:\/\/www\.sandbox\.paypal\.com\/checkoutnow\?token=ORDER1$/);
  const call = paypal.calls[0][1];
  assert.equal(call.amountCents, 4500);
  assert.equal(call.returnUrl, `https://example.test/app/entries/${entry.id}/paypal?r=ok`);
  assert.equal(call.cancelUrl, `https://example.test/app/entries/${entry.id}/paypal?r=cancel`);
  assert.equal(call.requestId, `${entry.id}-4500`);
});

test('order repeated or tapped twice makes one PayPal order', async () => {
  const { deps, paypal } = world();
  const { entry } = await createEntry(deps, U.a, body());
  const [a, b] = await Promise.all([startPayment(deps, U.a, { entryId: entry.id }), startPayment(deps, U.a, { entryId: entry.id })]);
  assert.equal(a.approveUrl, b.approveUrl);
  const c = await startPayment(deps, U.a, { entryId: entry.id });
  assert.equal(c.reused, true);
  assert.equal(paypal.orders.size, 1);
});

test('a new price means a new order', async () => {
  const { deps, paypal, store } = world();
  RAW[0].fee = '$40/team';   // the fee when they first entered
  const { entry } = await createEntry(deps, U.a, body());
  await startPayment(deps, U.a, { entryId: entry.id });
  RAW[0].fee = '$45/team';   // the Division changed it before they paid
  try {
    const r = await startPayment(deps, U.a, { entryId: entry.id });
    assert.equal(r.reused, undefined);
    assert.equal(paypal.orders.size, 2);
    assert.equal((await store.getEntry(entry.id)).amountCents, 4500);
  } finally { RAW[0].fee = '$45/team'; }
});

test('order is refused for someone else\'s entry, a check entry, a paid entry or a closed tournament', async () => {
  const { deps, store, clock } = world();
  const { entry } = await createEntry(deps, U.a, body());
  await fail(startPayment(deps, U.b, { entryId: entry.id }), 404, 'not_found');
  await fail(startPayment(deps, U.a, { entryId: 'nope' }), 404, 'not_found');
  const chk = await createEntry(deps, U.b, body({ method: 'check' }));
  await fail(startPayment(deps, U.b, { entryId: chk.entry.id }), 409, 'not_paypal');
  clock.t = Date.parse('2027-06-07T12:00:00Z');
  await fail(startPayment(deps, U.a, { entryId: entry.id }), 409, 'event_closed');
  clock.t = NOW;
  await store.transitionEntry(entry.id, ['pending'], { status: 'paid' });
  await fail(startPayment(deps, U.a, { entryId: entry.id }), 409, 'already_paid');
});

test('PayPal failing or timing out leaves the entry pending and says nothing raw', async () => {
  const { deps, paypal, store } = world();
  const { entry } = await createEntry(deps, U.a, body());
  paypal.plan.createOrder = Object.assign(new Error('secret detail'), { code: 'paypal_http', status: 500 });
  await assert.rejects(startPayment(deps, U.a, { entryId: entry.id }), (e) => e.status === 502 && e.code === 'paypal_error' && !/secret/.test(e.message));
  paypal.plan.createOrder = Object.assign(new Error('slow'), { code: 'paypal_timeout', status: 504 });
  await fail(startPayment(deps, U.a, { entryId: entry.id }), 504, 'paypal_timeout');
  assert.equal((await store.getEntry(entry.id)).status, 'pending');
  delete paypal.plan.createOrder;
  assert.ok((await startPayment(deps, U.a, { entryId: entry.id })).approveUrl, 'the next try works');
});

test('only a real PayPal address is accepted as an approval page', async () => {
  assert.equal(isPayPalUrl('https://www.paypal.com/checkoutnow?token=A'), true);
  assert.equal(isPayPalUrl('https://www.sandbox.paypal.com/checkoutnow?token=A'), true);
  for (const bad of ['http://www.paypal.com/x', 'https://paypal.com.evil.test/x', 'https://evil.test/paypal.com', 'javascript:alert(1)', 'https://user:pw@www.paypal.com/', '', null]) assert.equal(isPayPalUrl(bad), false, String(bad));
  const { deps, paypal } = world();
  const { entry } = await createEntry(deps, U.a, body());
  const orig = paypal.createOrder;
  paypal.createOrder = async (a) => { const o = await orig(a); return { ...o, links: [{ rel: 'payer-action', href: 'https://evil.test/steal' }] }; };
  await fail(startPayment(deps, U.a, { entryId: entry.id }), 502, 'paypal_error');
});

// ---------------------------------------------------------------- capture
async function ordered(w, user = U.a, extra) {
  const { entry } = await createEntry(w.deps, user, body(extra));
  const o = await startPayment(w.deps, user, { entryId: entry.id });
  const orderId = new URL(o.approveUrl).searchParams.get('token');
  return { entry, orderId };
}

test('capture after approval marks the entry paid, once', async () => {
  const w = world();
  const { entry, orderId } = await ordered(w);
  w.paypal.approve(orderId);
  const r = await captureOrder(w.deps, U.a, { entryId: entry.id, orderId });
  assert.equal(r.status, 'paid');
  assert.equal(r.entry.status, 'paid');
  assert.ok(r.entry.paidAt);
  const saved = await w.store.getEntry(entry.id);
  assert.equal(saved.status, 'paid');
  assert.equal(saved.needsReview, null);
  const pays = await w.store.listPayments(entry.id);
  assert.equal(pays.length, 1);
  assert.deepEqual([pays[0].status, pays[0].amountCents, pays[0].currency, pays[0].paypalCaptureId], ['captured', 4500, 'USD', `CAP-${orderId}`]);
});

test('capture tapped twice, or opened again later, is safe and charges once', async () => {
  const w = world();
  const { entry, orderId } = await ordered(w);
  w.paypal.approve(orderId);
  const rs = await Promise.all([captureOrder(w.deps, U.a, { entryId: entry.id, orderId }), captureOrder(w.deps, U.a, { entryId: entry.id, orderId })]);
  assert.deepEqual(rs.map((r) => r.status), ['paid', 'paid']);
  const again = await captureOrder(w.deps, U.a, { entryId: entry.id, orderId });
  assert.equal(again.status, 'paid');
  assert.equal((await w.store.listPayments(entry.id)).length, 1);
  assert.equal((await w.store.getEntry(entry.id)).needsReview, null, 'a repeat is not a problem');
  assert.equal(w.paypal.calls.filter((c) => c[0] === 'captureOrder').length <= 2, true);
});

test('capture after PayPal says "already captured" reads the order and still records it', async () => {
  const w = world();
  const { entry, orderId } = await ordered(w);
  w.paypal.approve(orderId);
  await w.paypal.captureOrder(orderId);   // the payment happened (say the app lost the answer)
  const r = await captureOrder(w.deps, U.a, { entryId: entry.id, orderId });
  assert.equal(r.status, 'paid');
  assert.equal((await w.store.getEntry(entry.id)).status, 'paid');
});

test('capture refuses a different person, a different order, or a payment not approved yet', async () => {
  const w = world();
  const { entry, orderId } = await ordered(w);
  await fail(captureOrder(w.deps, U.b, { entryId: entry.id, orderId }), 404, 'not_found');
  await fail(captureOrder(w.deps, U.a, { entryId: entry.id, orderId: 'ORDER99' }), 409, 'order_mismatch');
  await fail(captureOrder(w.deps, U.a, { entryId: entry.id, orderId }), 409, 'not_approved');
  assert.equal((await w.store.getEntry(entry.id)).status, 'pending');
});

test('a declined payment says so plainly and leaves the entry pending', async () => {
  const w = world();
  const { entry, orderId } = await ordered(w);
  w.paypal.plan.capture = Object.assign(new Error('d'), { code: 'paypal_http', status: 422, paypal: { issues: ['INSTRUMENT_DECLINED'] } });
  await assert.rejects(captureOrder(w.deps, U.a, { entryId: entry.id, orderId }), (e) => e.status === 422 && e.code === 'payment_declined');
  assert.equal((await w.store.getEntry(entry.id)).status, 'pending');
  // and they can still choose another way
  const sw = await createEntry(w.deps, U.a, body({ method: 'check' }));
  assert.equal(sw.entry.method, 'check');
  assert.equal(sw.entry.status, 'pending');
});

test('a payment that PayPal holds as pending is not counted as paid', async () => {
  const w = world();
  const { entry, orderId } = await ordered(w);
  w.paypal.approve(orderId);
  w.paypal.plan.captureStatus = 'PENDING';
  const r = await captureOrder(w.deps, U.a, { entryId: entry.id, orderId });
  assert.equal(r.status, 'checking');
  assert.equal((await w.store.getEntry(entry.id)).status, 'pending');
});

test('the wrong amount or currency is stored as flagged and does NOT mark the entry paid', async () => {
  for (const plan of [{ captureValue: '1.00' }, { captureCurrency: 'EUR' }]) {
    const w = world();
    const { entry, orderId } = await ordered(w);
    w.paypal.approve(orderId);
    Object.assign(w.paypal.plan, plan);
    const r = await captureOrder(w.deps, U.a, { entryId: entry.id, orderId });
    assert.equal(r.status, 'review');
    const saved = await w.store.getEntry(entry.id);
    assert.equal(saved.status, 'pending');
    assert.match(saved.needsReview, /amount_mismatch/);
    assert.equal((await w.store.listPayments(entry.id))[0].status, 'flagged');
    assert.equal(r.entry.needsReview, undefined, 'the review note stays with the director');
  }
});

test('cancel: leaving PayPal changes nothing, and the person can pay again or switch', async () => {
  const w = world();
  const { entry, orderId } = await ordered(w);
  // (the app does not call the server on cancel) status stays pending, same order reused on the next try
  const st = await getStatus(w.deps, U.a, { entryId: entry.id });
  assert.equal(st.entry.status, 'pending');
  const again = await startPayment(w.deps, U.a, { entryId: entry.id });
  assert.equal(again.reused, true);
  assert.equal(w.paypal.orders.size, 1);
  assert.equal(new URL(again.approveUrl).searchParams.get('token'), orderId);
});

// ---------------------------------------------------------------- status
test('status reads the order from PayPal and records a payment the app missed', async () => {
  const w = world();
  const { entry, orderId } = await ordered(w);
  w.paypal.approve(orderId);
  await w.paypal.captureOrder(orderId);
  const st = await getStatus(w.deps, U.a, { entryId: entry.id });
  assert.equal(st.entry.status, 'paid');
  await fail(getStatus(w.deps, U.b, { entryId: entry.id }), 404, 'not_found');
});

test('status still answers when PayPal cannot be reached', async () => {
  const w = world();
  const { entry } = await ordered(w);
  w.paypal.getOrder = async () => { throw new Error('down'); };
  assert.equal((await getStatus(w.deps, U.a, { entryId: entry.id })).entry.status, 'pending');
});

// ---------------------------------------------------------------- webhook
const wh = (w, orderId, extra = {}, resExtra = {}) => ({
  headers: { 'paypal-transmission-id': extra.tid || 'T1' },
  body: {
    id: 'WH-1', event_type: extra.type || 'PAYMENT.CAPTURE.COMPLETED',
    resource: { id: `CAP-${orderId}`, status: 'COMPLETED', amount: { value: '45.00', currency_code: 'USD' }, custom_id: extra.customId, supplementary_data: { related_ids: { order_id: orderId } }, ...resExtra },
  },
});

test('webhook with a good signature marks the entry paid, and a repeat delivery changes nothing', async () => {
  const w = world();
  const { entry, orderId } = await ordered(w);
  const r = await handleWebhook(w.deps, wh(w, orderId, { customId: entry.id }));
  assert.equal(r.httpStatus, 200);
  assert.equal((await w.store.getEntry(entry.id)).status, 'paid');
  const dup = await handleWebhook(w.deps, wh(w, orderId, { customId: entry.id }));
  assert.equal(dup.body.duplicate, true);
  assert.equal((await w.store.listPayments(entry.id)).length, 1);
});

test('webhook with a bad signature is refused and changes nothing', async () => {
  const w = world();
  const { entry, orderId } = await ordered(w);
  const m = wh(w, orderId, { customId: entry.id });
  m.headers['x-fake-valid'] = 'no';
  const r = await handleWebhook(w.deps, m);
  assert.equal(r.httpStatus, 400);
  assert.equal((await w.store.getEntry(entry.id)).status, 'pending');
});

test('webhook and capture arriving together record one payment and no false alarm', async () => {
  const w = world();
  const { entry, orderId } = await ordered(w);
  w.paypal.approve(orderId);
  await Promise.all([
    captureOrder(w.deps, U.a, { entryId: entry.id, orderId }),
    handleWebhook(w.deps, wh(w, orderId, { customId: entry.id })),
  ]);
  const saved = await w.store.getEntry(entry.id);
  assert.equal(saved.status, 'paid');
  assert.equal(saved.needsReview, null);
  assert.equal((await w.store.listPayments(entry.id)).length, 1);
});

test('a second, different payment for a paid entry is flagged for the director, not hidden', async () => {
  const w = world();
  const { entry, orderId } = await ordered(w);
  w.paypal.approve(orderId);
  await captureOrder(w.deps, U.a, { entryId: entry.id, orderId });
  const m = wh(w, orderId, { customId: entry.id, tid: 'T2' }, { id: 'CAP-OTHER' });
  await handleWebhook(w.deps, m);
  const saved = await w.store.getEntry(entry.id);
  assert.equal(saved.status, 'paid');
  assert.match(saved.needsReview, /second_payment/);
  const pays = await w.store.listPayments(entry.id);
  assert.deepEqual(pays.map((p) => p.status).sort(), ['captured', 'flagged']);
});

test('a payment that matches no entry is kept as unmatched and PayPal is told to try again', async () => {
  const w = world();
  const r = await handleWebhook(w.deps, wh(w, 'ORDER77', { customId: '00000000-0000-4000-8000-00000000ffff' }));
  assert.equal(r.httpStatus, 500);
  const pays = w.store._all().payments;
  assert.equal(pays.length, 1);
  assert.equal(pays[0].status, 'orphan');
  assert.equal(await w.store.hasProcessedWebhook('T1'), false, 'not marked done, so PayPal retries');
});

test('a refund in PayPal only leaves a note: the app never refunds or changes status by itself', async () => {
  const w = world();
  const { entry, orderId } = await ordered(w);
  w.paypal.approve(orderId);
  await captureOrder(w.deps, U.a, { entryId: entry.id, orderId });
  const r = await handleWebhook(w.deps, wh(w, orderId, { customId: entry.id, type: 'PAYMENT.CAPTURE.REFUNDED', tid: 'T9' }));
  assert.equal(r.httpStatus, 200);
  const saved = await w.store.getEntry(entry.id);
  assert.equal(saved.status, 'paid');
  assert.equal(saved.needsReview, 'refund_seen_in_paypal');
  assert.equal(w.paypal.calls.some((c) => /refund/i.test(c[0])), false);
  assert.equal(typeof w.paypal.refundOrder, 'undefined');
});

test('a webhook error is answered with 500 and not marked done', async () => {
  const w = world();
  w.deps.store.getEntry = async () => { throw new Error('db down'); };
  const r = await handleWebhook(w.deps, wh(w, 'ORDER1', { customId: '00000000-0000-4000-8000-000000000001' }));
  assert.equal(r.httpStatus, 500);
});

// ---------------------------------------------------------------- public shape
test('the person-facing entry has no owner id, review note, order id or contact details', () => {
  const e = publicEntry({ id: 'x', ref: 'R', ownerId: 'o', contactEmail: 'e', contactPhone: 'p', needsReview: 'n', paypalOrderId: 'O', paypalApproveUrl: 'u', teamName: 't', players: [], method: 'cash', status: 'pending', amountCents: 1 });
  for (const k of ['ownerId', 'contactEmail', 'contactPhone', 'needsReview', 'paypalOrderId', 'paypalApproveUrl']) assert.equal(k in e, false, k);
});

test('a payment that finishes after the entry was re-priced is flagged, never marked paid', async () => {
  const w = world();
  const { entry, orderId } = await ordered(w);
  w.paypal.approve(orderId);
  const real = w.store.transitionEntry.bind(w.store);
  let done = false;
  w.store.transitionEntry = async (...a) => {
    if (!done) { done = true; await w.store.updateEntry(entry.id, { amountCents: 6000, paypalOrderId: null, paypalApproveUrl: null }); }   // someone changed the entry just before the update
    return real(...a);
  };
  const r = await captureOrder(w.deps, U.a, { entryId: entry.id, orderId });
  assert.equal(r.status, 'review');
  const saved = await w.store.getEntry(entry.id);
  assert.equal(saved.status, 'pending', 'not paid at the old price');
  assert.match(saved.needsReview, /amount_mismatch|order_mismatch|changed_during_payment/);
});

test('a PayPal payment that arrives after the director received check or cash is flagged as a second payment', async () => {
  const w = world();
  const { entry, orderId } = await ordered(w);
  await w.store.updateEntry(entry.id, { status: 'received', method: 'check', receivedAt: new Date().toISOString() });   // switched to check, director received it
  w.paypal.approve(orderId);
  await w.paypal.captureOrder(orderId);
  await handleWebhook(w.deps, wh(w, orderId, { customId: entry.id }));
  const saved = await w.store.getEntry(entry.id);
  assert.equal(saved.status, 'received');
  assert.match(saved.needsReview, /second_payment/);
});

test('after a payment is flagged for review, no second checkout can be started and the entry cannot be changed', async () => {
  const w = world();
  const { entry, orderId } = await ordered(w);
  w.paypal.approve(orderId);
  const real = w.store.transitionEntry.bind(w.store);
  let done = false;
  w.store.transitionEntry = async (...a) => {
    if (!done) { done = true; await w.store.updateEntry(entry.id, { amountCents: 6000, paypalOrderId: null, paypalApproveUrl: null }); }
    return real(...a);
  };
  await captureOrder(w.deps, U.a, { entryId: entry.id, orderId });
  w.store.transitionEntry = real;
  assert.ok((await w.store.getEntry(entry.id)).needsReview);
  await fail(startPayment(w.deps, U.a, { entryId: entry.id }), 409, 'payment_under_review');
  await fail(createEntry(w.deps, U.a, body({})), 409, 'payment_under_review');
});

test('a payment a director cleared stays cleared when PayPal repeats the same capture', async () => {
  const w = world();
  const { entry, orderId } = await ordered(w);
  w.paypal.approve(orderId);
  const real = w.store.transitionEntry.bind(w.store);
  let done = false;
  w.store.transitionEntry = async (...a) => {
    if (!done) { done = true; await w.store.updateEntry(entry.id, { amountCents: 6000, paypalOrderId: null, paypalApproveUrl: null }); }
    return real(...a);
  };
  await captureOrder(w.deps, U.a, { entryId: entry.id, orderId });
  w.store.transitionEntry = real;
  // what the database function does for "I refunded it: let them pay again"
  await w.store.updateEntry(entry.id, { needsReview: null, paypalOrderId: null, paypalApproveUrl: null });
  for (const p of await w.store.listPayments(entry.id)) await w.store.updatePayment(p.paypalCaptureId, { status: 'resolved' });
  const r = await handleWebhook(w.deps, wh(w, orderId, { customId: entry.id, tid: 'AGAIN' }));
  assert.equal(r.httpStatus, 200);
  const saved = await w.store.getEntry(entry.id);
  assert.equal(saved.needsReview, null, 'no new alarm');
  assert.equal(saved.status, 'pending');
  assert.deepEqual((await w.store.listPayments(entry.id)).map((p) => p.status), ['resolved']);
});
