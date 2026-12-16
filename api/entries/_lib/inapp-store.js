// Storage for in-app entries.
//   createMemoryInAppStore   the tested reference. Forgets everything when the process ends (tests, local preview only).
//   createRestInAppStore     talks to the Supabase REST interface with the SERVER key, for the tables in
//                            member-platform/supabase/0022_in_app_entries.sql. DRAFT: never run against a real database.
// Both give the same answers. Entries are plain objects with camelCase names.
//
// Contract (all async):
//   getEntry(id) / getByRef(ref) / findByOrderId(orderId)        -> entry | null
//   findLive(ownerId, eventId)                                   -> the person's entry that is not refunded, or null
//   insertEntry(entry)                                           -> entry   (throws {code:'duplicate_live'} if they already have one)
//   updateEntry(id, patch)                                       -> entry   (unconditional: server notes only)
//   transitionEntry(id, fromStatuses, patch, where)              -> entry | null   (conditional: null when the status was not one of fromStatuses,
//                                                                  or when a field named in `where` (amountCents, paypalOrderId) no longer matches; null matches null)
//   addPayment(p)                                                -> { row, created }   (idempotent on paypalCaptureId)
//   updatePayment(captureId, patch), listPayments(entryId)
//   hasProcessedWebhook(id), markWebhookProcessed(id)

const clone = (v) => (v === undefined || v === null ? v : structuredClone(v));
const NEVER_PATCH = new Set(['id', 'ref', 'ownerId', 'eventId', 'createdAt']);

function liveStatus(s) { return s !== 'refunded'; }

export function createMemoryInAppStore(seed = {}) {
  const entries = new Map((seed.entries || []).map((e) => [e.id, clone(e)]));
  const payments = (seed.payments || []).map(clone);
  const webhooks = new Set(seed.webhooks || []);
  let seq = payments.length;
  const nowIso = () => new Date().toISOString();
  const apply = (cur, patch) => {
    const p = clone(patch || {});
    for (const k of Object.keys(p)) if (NEVER_PATCH.has(k)) delete p[k];
    return { ...cur, ...p, updatedAt: nowIso() };
  };
  return {
    async getEntry(id) { return clone(entries.get(id)) || null; },
    async getByRef(ref) { return clone([...entries.values()].find((e) => e.ref === ref)) || null; },
    async findByOrderId(orderId) { return clone([...entries.values()].find((e) => e.paypalOrderId === orderId)) || null; },
    async findLive(ownerId, eventId) {
      return clone([...entries.values()].find((e) => e.ownerId === ownerId && e.eventId === eventId && liveStatus(e.status))) || null;
    },
    async insertEntry(e) {
      if ([...entries.values()].some((x) => x.ownerId && x.ownerId === e.ownerId && x.eventId === e.eventId && liveStatus(x.status))) {
        const err = new Error('duplicate_live'); err.code = 'duplicate_live'; throw err;
      }
      if (entries.has(e.id)) throw new Error('entry id exists');
      entries.set(e.id, clone(e));
      return clone(e);
    },
    async updateEntry(id, patch) {
      const cur = entries.get(id);
      if (!cur) return null;
      const next = apply(cur, patch);
      entries.set(id, next);
      return clone(next);
    },
    async transitionEntry(id, from, patch, where = {}) {
      const cur = entries.get(id);
      if (!cur || !from.includes(cur.status)) return null;
      for (const k of Object.keys(where)) if ((cur[k] ?? null) !== (where[k] ?? null)) return null;
      const next = apply(cur, patch);
      entries.set(id, next);
      return clone(next);
    },
    async addPayment(p) {
      const hit = p.paypalCaptureId && payments.find((x) => x.paypalCaptureId === p.paypalCaptureId);
      if (hit) return { row: clone(hit), created: false };
      const row = { id: ++seq, createdAt: nowIso(), ...clone(p) };
      payments.push(row);
      return { row: clone(row), created: true };
    },
    async updatePayment(captureId, patch) {
      const row = payments.find((x) => x.paypalCaptureId === captureId);
      if (!row) return null;
      Object.assign(row, clone(patch));
      return clone(row);
    },
    async listPayments(entryId) { return payments.filter((x) => x.entryId === entryId).map(clone); },
    async hasProcessedWebhook(id) { return webhooks.has(id); },
    async markWebhookProcessed(id) { const first = !webhooks.has(id); webhooks.add(id); return first; },
    // for tests and the local preview
    _all() { return { entries: [...entries.values()].map(clone), payments: payments.map(clone) }; },
  };
}

// ---------------------------------------------------------------- the real database, over REST
const COLS = {
  id: 'id', ref: 'ref', eventId: 'event_id', ownerId: 'owner_id', teamName: 'team_name', players: 'players', green: 'green',
  payerIndex: 'payer_index', payerName: 'payer_name', contactEmail: 'contact_email', contactPhone: 'contact_phone',
  method: 'method', status: 'status', amountCents: 'amount_cents', currency: 'currency', paypalOrderId: 'paypal_order_id',
  paypalApproveUrl: 'paypal_approve_url', paidAt: 'paid_at', receivedAt: 'received_at', refundedAt: 'refunded_at',
  teamNo: 'team_no', needsReview: 'needs_review', eventEndDate: 'event_end_date', createdAt: 'created_at', updatedAt: 'updated_at',
};
const WHERE_COLS = { amountCents: 'amount_cents', paypalOrderId: 'paypal_order_id' };
const PAY_COLS = {
  entryId: 'entry_id', paypalOrderId: 'paypal_order_id', paypalCaptureId: 'paypal_capture_id', customId: 'custom_id',
  status: 'status', amountCents: 'amount_cents', currency: 'currency', source: 'source', createdAt: 'created_at',
};
const toRow = (obj, map, skip = []) => {
  const out = {};
  for (const [k, v] of Object.entries(obj || {})) if (map[k] && !skip.includes(k)) out[map[k]] = v === undefined ? null : v;
  return out;
};
const fromRow = (row, map) => {
  if (!row) return null;
  const out = {};
  for (const [k, c] of Object.entries(map)) if (c in row) out[k] = row[c];
  return out;
};
const enc = encodeURIComponent;
const TIMEOUT_MS = 8000;

// baseUrl like https://<project>.supabase.co ; key is the server (service role) key from the environment.
export function createRestInAppStore({ baseUrl, key, fetch: f = globalThis.fetch }) {
  if (!baseUrl || !key) throw new Error('baseUrl and key are required');
  const root = String(baseUrl).replace(/\/+$/, '') + '/rest/v1/';
  async function call(method, path, body, prefer) {
    const res = await f(root + path, {
      method,
      headers: { apikey: key, authorization: 'Bearer ' + key, 'content-type': 'application/json', ...(prefer ? { prefer } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = null; }
    if (!res.ok) {
      const err = new Error(`database request failed (HTTP ${res.status})`);
      err.status = res.status;
      err.dbCode = json && json.code;
      throw err;
    }
    return json;
  }
  const one = async (path) => fromRow(((await call('GET', path)) || [])[0], COLS);
  const patchOf = (patch) => {
    const row = toRow(patch, COLS, [...NEVER_PATCH]);
    row.updated_at = new Date().toISOString();
    return row;
  };
  return {
    getEntry: (id) => (/^[0-9a-f-]{36}$/.test(String(id)) ? one(`app_entries?id=eq.${enc(id)}&select=*`) : Promise.resolve(null)),
    getByRef: (ref) => one(`app_entries?ref=eq.${enc(ref)}&select=*`),
    findByOrderId: (orderId) => one(`app_entries?paypal_order_id=eq.${enc(orderId)}&select=*`),
    findLive: (ownerId, eventId) => one(`app_entries?owner_id=eq.${enc(ownerId)}&event_id=eq.${enc(eventId)}&status=neq.refunded&select=*`),
    async insertEntry(e) {
      try {
        const rows = await call('POST', 'app_entries', toRow(e, COLS), 'return=representation');
        return fromRow(rows[0], COLS);
      } catch (err) {
        if (err.status === 409 && (err.dbCode === '23505' || !err.dbCode)) { const d = new Error('duplicate_live'); d.code = 'duplicate_live'; throw d; }
        throw err;
      }
    },
    async updateEntry(id, patch) {
      const rows = await call('PATCH', `app_entries?id=eq.${enc(id)}`, patchOf(patch), 'return=representation');
      return fromRow((rows || [])[0], COLS);
    },
    // The status test is part of the same request, so exactly one of two racing callers changes the row.
    async transitionEntry(id, from, patch, where = {}) {
      const list = from.map((s) => enc(s)).join(',');
      // Extra conditions go in the same request, so the check and the change are one step.
      const extra = Object.keys(where).filter((k) => WHERE_COLS[k]).map((k) => `&${WHERE_COLS[k]}=${where[k] === null || where[k] === undefined ? 'is.null' : 'eq.' + enc(where[k])}`).join('');
      const rows = await call('PATCH', `app_entries?id=eq.${enc(id)}&status=in.(${list})${extra}`, patchOf(patch), 'return=representation');
      return fromRow((rows || [])[0], COLS) || null;
    },
    async addPayment(p) {
      // ignore-duplicates: a capture already recorded comes back as an empty answer, then we read the existing row
      const rows = await call('POST', 'app_entry_payments?on_conflict=paypal_capture_id', toRow(p, PAY_COLS, ['createdAt']), 'resolution=ignore-duplicates,return=representation');
      if (rows && rows[0]) return { row: fromRow(rows[0], PAY_COLS), created: true };
      const hit = ((await call('GET', `app_entry_payments?paypal_capture_id=eq.${enc(p.paypalCaptureId)}&select=*`)) || [])[0];
      return { row: fromRow(hit, PAY_COLS), created: false };
    },
    async updatePayment(captureId, patch) {
      const rows = await call('PATCH', `app_entry_payments?paypal_capture_id=eq.${enc(captureId)}`, toRow(patch, PAY_COLS, ['createdAt']), 'return=representation');
      return fromRow((rows || [])[0], PAY_COLS);
    },
    async listPayments(entryId) {
      return ((await call('GET', `app_entry_payments?entry_id=eq.${enc(entryId)}&select=*`)) || []).map((r) => fromRow(r, PAY_COLS));
    },
    async hasProcessedWebhook(id) {
      return ((await call('GET', `app_entry_webhooks?event_id=eq.${enc(id)}&select=event_id`)) || []).length > 0;
    },
    async markWebhookProcessed(id) {
      const rows = await call('POST', 'app_entry_webhooks?on_conflict=event_id', { event_id: id }, 'resolution=ignore-duplicates,return=representation');
      return !!(rows && rows[0]);
    },
  };
}

// Who is this sign-in token? Asks Supabase's own auth service (the same check the app's own requests rely on).
// anonKey is the public (publishable) key, sent only as the apikey header.
export function createSupabaseAuth({ baseUrl, anonKey, fetch: f = globalThis.fetch }) {
  if (!baseUrl || !anonKey) throw new Error('baseUrl and anonKey are required');
  const url = String(baseUrl).replace(/\/+$/, '') + '/auth/v1/user';
  return {
    async verify(token) {
      let res;
      try {
        res = await f(url, { headers: { apikey: anonKey, authorization: 'Bearer ' + token }, signal: AbortSignal.timeout(TIMEOUT_MS) });
      } catch (e) {
        let host = '?'; try { host = new URL(url).host; } catch { /* not a URL */ }
        console.error('entries: sign-in service not reachable. host=' + host + ' cause=' + ((e && e.cause && (e.cause.code || e.cause.message)) || (e && e.message) || 'unknown'));   // no keys, no tokens
        throw e;
      }
      if (res.status === 401 || res.status === 403) return null;
      if (!res.ok) throw new Error('auth service error');
      const u = await res.json();
      return u && u.id ? { id: u.id, email: u.email || '' } : null;
    },
  };
}
