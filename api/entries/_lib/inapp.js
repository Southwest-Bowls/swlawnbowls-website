// In-app entry service: a signed-in person enters a team, optionally pays by PayPal, and gets a status.
//
// DRAFT, switched off. Reached only through api/entries/[action].js (one function), which is excluded from deploys by
// .vercelignore until Giulia switches it on. PayPal is sandbox only: createPayPalClient refuses any other mode.
//
// Dependencies are injected so tests use fakes and never touch a network:
//   store    - inapp-store.js (memory store for tests, PostgREST store for the real database)
//   events   - { getEvent(id) } from the website's own events-data.json (never from the browser)
//   auth     - { verify(bearerToken) -> { id, email } | null }
//   paypal   - { createOrder, captureOrder, getOrder, verifyWebhook }  (see makeInAppPayPal)
//   rateLimiter, now(), random(n), uuid()
//
// Rules this file keeps:
//   * The browser never says how much to charge. The amount comes from the event's fee text, on the server.
//   * Only the server marks an entry paid, and only for a PayPal capture that is COMPLETED, in the exact amount and
//     currency, for this entry's own order. Anything else is stored as flagged and the entry stays pending.
//   * No refunds from here, ever. A refund seen in PayPal only puts a note on the entry for the director.
//   * Card details never reach this code: the person approves the payment on PayPal's own page.
import { ServiceError, valueToCents, createRateLimiter, ppCall, captureFromOrder, paypalIssues } from './service.js';
import { normalizeEvent, parseDates } from './store.js';
import { readFileSync } from 'node:fs';
import { join as pathJoin } from 'node:path';

export { ServiceError };
const METHODS = ['paypal', 'check', 'cash'];
const CURRENCY = 'USD';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const REF_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';   // no 0, 1, I or O: easy to read off a check

// ---------- events ----------
// Found from the folder the function runs in (the project root locally and in tests; vercel.json bundles the file with the
// function). Not from import.meta.url: Vercel's build does not support it for these files.
const DEFAULT_EVENTS_PATH = pathJoin(process.cwd(), 'events-data.json');

// Events from events-data.json, normalized against the clock on every lookup (so "open" is never stale), plus the
// in-app fields. An event takes in-app entries only when its data says `"inAppEntry": true`.
// Two greens: `"greens": ["A", "B"]` (leave it out for one green).
export function createInAppEvents({ path = DEFAULT_EVENTS_PATH, now = () => Date.now(), raw } = {}) {
  let list = null;
  const load = () => {
    if (!list) {
      const data = raw || JSON.parse(readFileSync(path, 'utf8'));
      list = Array.isArray(data) ? data : data.events || [];
    }
    return list;
  };
  return {
    async getEvent(id) {
      const r = load().find((e) => e.id === id);
      if (!r) return null;
      const e = normalizeEvent(r, new Date(now()));
      const greens = Array.isArray(r.greens) ? r.greens.filter((g) => g === 'A' || g === 'B') : [];
      const dates = parseDates(r.date);
      // subtitle, category and the public contact are only used to build the wallet pass (api/entries/_lib/wallet.js).
      const c = r.contact && typeof r.contact === 'object' ? r.contact : {};
      return {
        ...e, inApp: r.inAppEntry === true, greens: greens.length > 1 ? greens : [], endDate: dates ? dates.end : null,
        subtitle: String(r.subtitle || ''), category: String(r.category || ''),
        contact: { name: String(c.name || ''), email: String(c.email || ''), phone: String(c.phone || '') },
      };
    },
  };
}

const isOpen = (event, deps) =>
  !!event && event.inApp === true && event.open === true && event.status === 'entries_open' &&
  Number.isInteger(event.amountCents) && event.amountCents > 0 &&
  !(event.deadlineAt && deps.now() > Date.parse(event.deadlineAt));

// ---------- text helpers ----------
const clean = (s, max) =>
  String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

export function isPayPalUrl(u) {
  try {
    const x = new URL(String(u));
    return x.protocol === 'https:' && /(^|\.)paypal\.com$/.test(x.hostname) && !x.username && !x.password;
  } catch {
    return false;
  }
}

// The entry as the person sees it. Nothing about review flags, owner ids or PayPal capture ids leaves the server.
export function publicEntry(e) {
  if (!e) return null;
  return {
    id: e.id, ref: e.ref, eventId: e.eventId, teamName: e.teamName, players: e.players,
    green: e.green || null, payerIndex: e.payerIndex ?? null, payerName: e.payerName || '',
    method: e.method, status: e.status, amountCents: e.amountCents, currency: e.currency || CURRENCY,
    teamNo: e.teamNo || null, createdAt: e.createdAt, paidAt: e.paidAt || null, receivedAt: e.receivedAt || null,
    refundedAt: e.refundedAt || null,
  };
}

// ---------- who is asking ----------
export async function authenticate(deps, req) {
  const h = req?.headers?.authorization || req?.headers?.Authorization || '';
  const m = /^Bearer ([A-Za-z0-9._~+/=-]{20,4000})$/.exec(String(h));
  if (!m) throw new ServiceError(401, 'sign_in_needed', 'Please sign in');
  let user = null;
  try {
    user = await deps.auth.verify(m[1]);
  } catch (e) {
    console.error('entries: sign-in check failed:', e && e.message ? e.message : String(e));   // the reason only, never a token or key
    throw new ServiceError(503, 'auth_unavailable', 'Sign-in could not be checked. Please try again');
  }
  if (!user || !UUID_RE.test(String(user.id || ''))) throw new ServiceError(401, 'sign_in_needed', 'Please sign in');
  return { id: user.id, email: String(user.email || '').toLowerCase() };
}

function hit(deps, key) {
  if (!deps.rateLimiter) return;
  const r = deps.rateLimiter.hit(key);
  if (!r.ok) {
    const e = new ServiceError(429, 'rate_limited', 'Too many tries. Please wait a few minutes');
    e.retryAfterSec = r.retryAfterSec;
    throw e;
  }
}

export async function ownEntry(deps, user, entryId) {
  const e = await deps.store.getEntry(String(entryId || ''));
  // Same answer whether it does not exist or belongs to someone else.
  if (!e || e.ownerId !== user.id) throw new ServiceError(404, 'not_found', 'Entry not found');
  return e;
}

// ---------- create (and quietly repeat) ----------
function validateEntry(body, event, user) {
  const b = body && typeof body === 'object' ? body : {};
  const method = String(b.method || '');
  if (!METHODS.includes(method)) throw new ServiceError(422, 'bad_method', 'Choose how you will pay');
  const roles = Array.isArray(event.roles) ? event.roles.map(String) : [];
  if (!roles.length) throw new ServiceError(409, 'event_closed', 'Online entry is not available for this event');
  const given = Array.isArray(b.players) ? b.players : [];
  if (given.length !== roles.length) throw new ServiceError(422, 'bad_players', 'Wrong number of players for this event');
  // Positions are fixed by the tournament: the browser may not invent or reorder them.
  const players = roles.map((role, i) => {
    const p = given[i] || {};
    if (clean(p.role, 40) !== role) throw new ServiceError(422, 'bad_roles', 'Player positions do not match this event');
    const name = clean(p.name, 100);
    if (name.length < 2) throw new ServiceError(422, 'bad_name', `Please enter a name for the ${role}`);
    return { role, name };
  });
  let green = null;
  if (event.greens && event.greens.length) {
    const g = clean(b.green, 1);
    if (g && !event.greens.includes(g)) throw new ServiceError(422, 'bad_green', 'Please choose one of the greens listed');
    green = g || null;   // no choice means "no preference"
  }
  let payerIndex = null;
  let payerName = '';
  if (Number.isInteger(b.payerIndex)) {
    if (b.payerIndex < 0 || b.payerIndex >= players.length) throw new ServiceError(422, 'bad_payer', 'Please say who is paying');
    payerIndex = b.payerIndex;
    payerName = players[payerIndex].name;
  } else {
    payerName = clean(b.payerName, 100);
    if (payerName.length < 2) throw new ServiceError(422, 'bad_payer', 'Please say who is paying');
  }
  // Teams are not named in the app: the label is the players' names, in playing order (the draw gives the team number).
  const teamName = players.map((p) => p.name).join(' / ').slice(0, 60);
  return { method, teamName, players, green, payerIndex, payerName, phone: clean(b.phone, 40), email: String(user.email || '').toLowerCase() };
}

async function newRef(deps) {
  for (let i = 0; i < 20; i++) {
    const b = deps.random(8);
    let ref = '';
    for (let k = 0; k < 8; k++) ref += REF_ALPHABET[b[k] % REF_ALPHABET.length];
    if (!(await deps.store.getByRef(ref))) return ref;
  }
  throw new ServiceError(503, 'id_unavailable', 'Please try again');
}

// A second tap, a retry, or someone coming back returns the same entry. While it is still unpaid the details are
// replaced by what was sent now (so "pay by check instead" is the same call with a different method).
export async function createEntry(deps, user, body) {
  hit(deps, `create:${user.id}`);
  const eventId = typeof body?.eventId === 'string' ? body.eventId : '';
  const event = eventId ? await deps.events.getEvent(eventId) : null;
  if (!event) throw new ServiceError(404, 'event_not_found', 'Event not found');
  if (!event.inApp) throw new ServiceError(409, 'not_in_app', 'This tournament is not taking entries in the app');
  const live = await deps.store.findLive(user.id, event.id);
  // Someone who already paid (or whose payment the director received) gets their entry back, unchanged.
  if (live && live.status !== 'pending') return { entry: publicEntry(live), already: true };
  if (live && live.needsReview) throw new ServiceError(409, 'payment_under_review', 'We have a payment for this entry that the director is checking. Please do not pay again');
  if (!isOpen(event, deps)) throw new ServiceError(409, 'event_closed', 'Entries are closed for this tournament');
  const v = validateEntry(body, event, user);
  const amountCents = event.amountCents;

  if (live) {
    const patch = {
      teamName: v.teamName, players: v.players, green: v.green, payerIndex: v.payerIndex, payerName: v.payerName,
      contactPhone: v.phone, method: v.method, amountCents,
    };
    // A changed price means an old PayPal order must not be reused.
    if (live.amountCents !== amountCents) { patch.paypalOrderId = null; patch.paypalApproveUrl = null; }
    const upd = await deps.store.transitionEntry(live.id, ['pending'], patch);
    if (!upd) return { entry: publicEntry(await deps.store.getEntry(live.id)), already: true };   // it was paid a moment ago
    return { entry: publicEntry(upd), repeated: true };
  }

  const ts = new Date(deps.now()).toISOString();
  const entry = {
    id: deps.uuid(), ref: await newRef(deps), eventId: event.id, ownerId: user.id,
    teamName: v.teamName, players: v.players, green: v.green, payerIndex: v.payerIndex, payerName: v.payerName,
    contactEmail: v.email, contactPhone: v.phone, method: v.method, status: 'pending', amountCents, currency: CURRENCY,
    paypalOrderId: null, paypalApproveUrl: null, paidAt: null, receivedAt: null, refundedAt: null, teamNo: null,
    needsReview: null, eventEndDate: event.endDate || null, createdAt: ts, updatedAt: ts,
  };
  try {
    return { entry: publicEntry(await deps.store.insertEntry(entry)), created: true };
  } catch (e) {
    if (e && e.code === 'duplicate_live') {
      // Two taps at once: the other one won. Return theirs.
      const winner = await deps.store.findLive(user.id, event.id);
      if (winner) return { entry: publicEntry(winner), repeated: true };
    }
    throw e;
  }
}

// ---------- PayPal adapter ----------
// Sandbox only: createPayPalClient throws unless HUB_PAYPAL_ENV is exactly "sandbox", and buildInAppDeps does not even
// build it otherwise. Every PayPal failure leaves as a ServiceError with no raw PayPal text.
export function makeInAppPayPal(client) {
  return {
    createOrder: (a, ctx) => client.createOrder({ entry: { ...ctx.entry, id: a.entryId, amountCents: a.amountCents, currency: a.currency }, event: ctx.event, requestId: a.requestId, returnUrl: a.returnUrl, cancelUrl: a.cancelUrl }),
    captureOrder: (id) => client.captureOrder(id),
    getOrder: (id) => client.getOrder(id),
    verifyWebhook: async (a) => ({ ok: (await client.verifyWebhookSignature(a)) === true }),
  };
}

function approveLink(order) {
  const l = (order?.links || []).find((x) => x && (x.rel === 'payer-action' || x.rel === 'approve'));
  return l && isPayPalUrl(l.href) ? l.href : null;
}

// ---------- order: start PayPal checkout ----------
export async function startPayment(deps, user, { entryId } = {}) {
  hit(deps, `order:${user.id}`);
  const entry = await ownEntry(deps, user, entryId);
  if (entry.status === 'paid' || entry.status === 'received') throw new ServiceError(409, 'already_paid', 'This entry is already paid');
  if (entry.status !== 'pending') throw new ServiceError(409, `entry_${entry.status}`, 'This entry cannot be paid now');
  if (entry.method !== 'paypal') throw new ServiceError(409, 'not_paypal', 'This entry is set to pay another way');
  // A payment was taken but did not match (for example the price changed while it was going through): the director
  // looks at it first. Starting another checkout now could charge the person twice.
  if (entry.needsReview) throw new ServiceError(409, 'payment_under_review', 'We have a payment for this entry that the director is checking. Please do not pay again');
  const event = await deps.events.getEvent(entry.eventId);
  if (!isOpen(event, deps)) throw new ServiceError(409, 'event_closed', 'Entries are closed for this tournament');
  const amountCents = event.amountCents;   // re-priced from our own data every time
  if (entry.paypalOrderId && entry.paypalApproveUrl && entry.amountCents === amountCents) {
    return { approveUrl: entry.paypalApproveUrl, reused: true, entry: publicEntry(entry) };
  }
  const base = deps.publicUrl;
  const order = await ppCall(() =>
    deps.paypal.createOrder({
      entryId: entry.id, amountCents, currency: CURRENCY, description: String(event.title || 'Entry fee').slice(0, 120),
      // PayPal sends the person back to these two addresses in the app; it adds ?token=<order id> itself.
      requestId: `${entry.id}-${amountCents}`,
      returnUrl: `${base}/app/entries/${entry.id}/paypal?r=ok`,
      cancelUrl: `${base}/app/entries/${entry.id}/paypal?r=cancel`,
    }, { entry, event }),
  );
  const approveUrl = approveLink(order);
  if (!order?.id || !approveUrl) throw new ServiceError(502, 'paypal_error', 'Could not start PayPal checkout');
  const upd = await deps.store.transitionEntry(entry.id, ['pending'], { paypalOrderId: order.id, paypalApproveUrl: approveUrl, amountCents });
  if (!upd) throw new ServiceError(409, 'already_paid', 'This entry is already paid');
  return { approveUrl, entry: publicEntry(upd) };
}

// ---------- recording a verified capture ----------
// `cap` is read from PayPal itself (our own server-side capture or order read, or a signature-verified webhook).
// Marks the entry paid ONLY when: COMPLETED, exact amount and currency, same order, and the entry is still pending.
// Everything odd is stored as a flagged payment, the entry stays as it was, and the director sees a note.
async function applyCapture(deps, entryIn, cap, source) {
  if (!cap?.id) return { outcome: 'no_capture', entry: entryIn };
  if (cap.status !== 'COMPLETED') return { outcome: 'not_completed', entry: entryIn };
  let entry = (await deps.store.getEntry(entryIn.id)) || entryIn;

  const check = (en) => {
    if (cap.amountCents !== en.amountCents || cap.currency !== (en.currency || CURRENCY)) return 'amount_mismatch';
    if (en.paypalOrderId && cap.orderId && en.paypalOrderId !== cap.orderId) return 'order_mismatch';
    if (cap.customId && cap.customId !== en.id) return 'entry_mismatch';
    return null;
  };
  const flag = check(entry);

  const { row, created } = await deps.store.addPayment({
    entryId: entry.id, paypalOrderId: cap.orderId || null, paypalCaptureId: cap.id, customId: cap.customId || null,
    status: flag ? 'flagged' : 'captured', amountCents: cap.amountCents, currency: cap.currency || null, source,
  });
  // A capture a director already refunded and cleared stays cleared, however many times PayPal repeats the news.
  if (!created && row.status === 'resolved') return { outcome: 'resolved', entry };
  const flagIt = async (why) => {
    if (row.status !== 'flagged') await deps.store.updatePayment(cap.id, { status: 'flagged' });
    await deps.store.updateEntry(entry.id, { needsReview: `${why} (payment ${cap.id})` });
    return { outcome: 'flagged', flag: why, entry: (await deps.store.getEntry(entry.id)) || entry };
  };
  if (flag) return flagIt(flag);

  if (entry.status === 'pending') {
    // The amount and order we just checked are part of the change itself: if someone re-priced the entry a moment ago,
    // nothing is marked paid and the capture is checked again against the fresh entry.
    const won = await deps.store.transitionEntry(entry.id, ['pending'],
      { status: 'paid', method: 'paypal', paidAt: new Date(deps.now()).toISOString() },
      { amountCents: entry.amountCents, paypalOrderId: entry.paypalOrderId ?? null });
    if (won) return { outcome: 'paid', entry: won };
    entry = (await deps.store.getEntry(entry.id)) || entry;
    if (entry.status === 'pending') {
      const again = check(entry);
      if (again) return flagIt(again);
      return flagIt('changed_during_payment');
    }
  }
  if (entry.status === 'refunded') return flagIt('paid_after_refund');
  // A check or cash payment the director already received, then a PayPal payment too: two payments.
  if (entry.status === 'received') return flagIt('second_payment');
  // Already paid. The same capture arriving twice (capture request and webhook) is fine; a different one is a second payment.
  const others = (await deps.store.listPayments(entry.id)).filter((p) => p.status === 'captured' && p.paypalCaptureId !== cap.id);
  if (others.length) return flagIt('second_payment');
  return { outcome: 'duplicate', entry };
}

// ---------- capture: the person is back from PayPal ----------
export async function captureOrder(deps, user, { entryId, orderId } = {}) {
  hit(deps, `capture:${user.id}`);
  let entry = await ownEntry(deps, user, entryId);
  if (entry.status === 'paid' || entry.status === 'received') return { status: 'paid', entry: publicEntry(entry) };   // coming back again is fine
  if (entry.status !== 'pending') throw new ServiceError(409, `entry_${entry.status}`, 'This entry cannot be paid now');
  if (!entry.paypalOrderId || entry.paypalOrderId !== String(orderId || '')) throw new ServiceError(409, 'order_mismatch', 'That payment does not belong to this entry');
  let order;
  try {
    order = await ppCall(() => deps.paypal.captureOrder(entry.paypalOrderId));
  } catch (e) {
    const issues = e.paypalIssues || [];
    if (issues.includes('ORDER_ALREADY_CAPTURED')) {
      // A double tap, or the webhook got there first: read the order from PayPal and record from that.
      order = await ppCall(() => deps.paypal.getOrder(entry.paypalOrderId));
    } else if (issues.includes('INSTRUMENT_DECLINED')) {
      throw new ServiceError(422, 'payment_declined', 'PayPal declined this payment. Please try another way to pay');
    } else if (issues.includes('ORDER_NOT_APPROVED') || issues.includes('PAYER_ACTION_REQUIRED')) {
      throw new ServiceError(409, 'not_approved', 'The payment was not approved on the PayPal page yet');
    } else {
      throw e;
    }
  }
  const cap = captureFromOrder(order);
  if (!cap) return { status: 'checking', entry: publicEntry(entry) };
  const r = await applyCapture(deps, entry, cap, 'capture');
  entry = r.entry;
  if (r.outcome === 'paid' || r.outcome === 'duplicate') return { status: 'paid', entry: publicEntry(entry) };
  if (r.outcome === 'flagged') return { status: 'review', entry: publicEntry(entry) };
  return { status: 'checking', entry: publicEntry(entry) };
}

// ---------- status ----------
export async function getStatus(deps, user, { entryId } = {}) {
  let entry = await ownEntry(deps, user, entryId);
  if (entry.status === 'pending' && entry.method === 'paypal' && entry.paypalOrderId && deps.paypal) {
    try {
      const order = await ppCall(() => deps.paypal.getOrder(entry.paypalOrderId));
      if (order?.id === entry.paypalOrderId) {
        const cap = captureFromOrder(order);
        if (cap) entry = (await applyCapture(deps, entry, { ...cap, orderId: order.id }, 'reconcile')).entry;
      }
    } catch {
      /* PayPal unreachable: say what we know */
    }
  }
  return { entry: publicEntry(entry) };
}

// ---------- webhook ----------
const NOTE_EVENTS = {
  'PAYMENT.CAPTURE.REFUNDED': 'refund_seen_in_paypal',
  'PAYMENT.CAPTURE.REVERSED': 'payment_reversed_in_paypal',
};

export async function handleWebhook(deps, { headers = {}, body }) {
  let verdict;
  try {
    verdict = await deps.paypal.verifyWebhook({ headers, body });
  } catch {
    return { httpStatus: 500, body: { ok: false } };
  }
  if (!verdict?.ok) return { httpStatus: 400, body: { ok: false, error: 'bad_signature' } };
  const eventId = String(headers['paypal-transmission-id'] || body?.id || '');
  if (!eventId) return { httpStatus: 400, body: { ok: false, error: 'no_event_id' } };
  if (await deps.store.hasProcessedWebhook(eventId)) return { httpStatus: 200, body: { ok: true, duplicate: true } };
  try {
    const r = body?.resource || {};
    const customId = r.custom_id || null;
    const orderId = r.supplementary_data?.related_ids?.order_id || null;
    const findEntry = async () => {
      let entry = customId && UUID_RE.test(customId) ? await deps.store.getEntry(customId) : null;
      if (!entry && !customId && orderId) entry = await deps.store.findByOrderId(orderId);
      return entry;
    };
    if (body?.event_type === 'PAYMENT.CAPTURE.COMPLETED') {
      const cap = { id: r.id, status: r.status, amountCents: valueToCents(r.amount?.value), currency: r.amount?.currency_code, orderId, customId };
      const entry = await findEntry();
      if (entry) {
        await applyCapture(deps, entry, cap, 'webhook');
      } else if (cap.status === 'COMPLETED' && cap.id) {
        // Money arrived that we cannot match. Keep a record, and answer 500 WITHOUT marking the delivery done, so
        // PayPal sends it again and it is not silently lost. A director has to look at it.
        await deps.store.addPayment({ entryId: null, paypalOrderId: orderId, paypalCaptureId: cap.id, customId, status: 'orphan', amountCents: cap.amountCents, currency: cap.currency || null, source: 'webhook' });
        return { httpStatus: 500, body: { ok: false, error: 'entry_not_found' } };
      }
    } else if (NOTE_EVENTS[body?.event_type]) {
      // The director refunds in PayPal herself. We only leave a note; the entry's status never changes by itself.
      const entry = await findEntry();
      if (entry && (entry.status === 'paid' || entry.status === 'received')) {
        await deps.store.updateEntry(entry.id, { needsReview: NOTE_EVENTS[body.event_type] });
      }
    }
    await deps.store.markWebhookProcessed(eventId);
  } catch {
    return { httpStatus: 500, body: { ok: false } };   // not marked done: PayPal tries again
  }
  return { httpStatus: 200, body: { ok: true } };
}

export { createRateLimiter, paypalIssues };
