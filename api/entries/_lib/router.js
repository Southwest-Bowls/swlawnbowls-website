// The one entry function. api/entries/[action].js hands every request here, so all entry work is ONE serverless
// function (Vercel Hobby allows 12 in all; the old five files, create/order/capture/status/webhook, are folded in).
//
//   POST /api/entries/create    sign-in needed   save the team and how they will pay (repeat-safe)
//   POST /api/entries/order     sign-in needed   start PayPal checkout, returns PayPal's own approval page address
//   POST /api/entries/capture   sign-in needed   the person is back from PayPal: take the payment and record it
//   GET  /api/entries/status    sign-in needed   one entry's current state (checks PayPal if still waiting)
//   POST /api/entries/webhook   PayPal only      signed notifications; the signature is checked with PayPal
//   POST /api/entries/pass-link sign-in needed   Apple Wallet: a 10 minute download address for the owner's paid entry
//   GET  /api/entries/pass      signed link only  Apple Wallet: the signed .pkpass file (opened by the phone's browser)
//   (the two wallet actions also need the WALLET_* settings, or they answer "not set up"; see docs/wallet-pass.md)
//
// SWITCHED OFF. Three separate things keep it off; all three must be changed to switch it on (docs/in-app-entry.md):
//   1. /api/entries/ is listed in .vercelignore, so the function is not deployed at all;
//   2. this router answers 503 unless the environment variable ENTRIES_IN_APP is exactly "on";
//   3. the app's ENTRY_ON flag is false, so no screen calls it.
// The wallet actions have a fourth: the WALLET_* settings are missing, and the app's ENTRY_WALLET_ON flag is false.
// PayPal is sandbox only: nothing here talks to PayPal unless HUB_PAYPAL_ENV is exactly "sandbox".
import crypto from 'node:crypto';
import { ServiceError, createRateLimiter, memoryStoreAllowed } from './service.js';
import {
  authenticate, createEntry, startPayment, captureOrder, getStatus, handleWebhook, createInAppEvents, makeInAppPayPal,
} from './inapp.js';
import { walletConfig, createPassLink, loadPass } from './wallet.js';
import { createMemoryInAppStore, createRestInAppStore, createSupabaseAuth } from './inapp-store.js';

export const ACTIONS = ['create', 'order', 'capture', 'status', 'webhook', 'pass-link', 'pass'];
const DEFAULT_PUBLIC_URL = 'https://swlawnbowls-website.vercel.app';

export function entriesSwitchedOn(env = process.env) {
  return env.ENTRIES_IN_APP === 'on';
}

let shared = null;
export function resetSharedForTests() { shared = null; }

// Builds the pieces from the environment. `overrides` lets tests (and the local preview) supply fakes.
export async function buildInAppDeps(env = process.env, overrides = {}) {
  const now = overrides.now || (() => Date.now());
  shared ||= { limiter: createRateLimiter(), store: null, auth: null };
  let store = overrides.store || shared.store;
  let auth = overrides.auth || shared.auth;
  if (!store) {
    if (env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY) store = createRestInAppStore({ baseUrl: env.SUPABASE_URL, key: env.SUPABASE_SERVICE_ROLE_KEY });
    else if (memoryStoreAllowed(env)) store = createMemoryInAppStore();
    else throw new ServiceError(503, 'store_unavailable', 'Entries are temporarily unavailable');
    shared.store = store;
  }
  if (!auth) {
    if (env.SUPABASE_URL && env.SUPABASE_ANON_KEY) auth = createSupabaseAuth({ baseUrl: env.SUPABASE_URL, anonKey: env.SUPABASE_ANON_KEY });
    else auth = { verify: async () => { throw new Error('sign-in check is not set up'); } };
    shared.auth = auth;
  }
  // Sandbox only. Anything but the exact string "sandbox" means no PayPal at all, and the webhook never verifies.
  let paypal = overrides.paypal || null;
  if (!paypal && env.HUB_PAYPAL_ENV === 'sandbox') {
    const { createPayPalClient } = await import('./paypal.js');
    paypal = makeInAppPayPal(createPayPalClient({ env, fetch: globalThis.fetch }));
  }
  const off = async () => { throw new ServiceError(503, 'paypal_unavailable', 'PayPal is not available'); };
  return {
    store, auth, now,
    events: overrides.events || createInAppEvents({ now }),
    paypal: paypal || { createOrder: off, captureOrder: off, getOrder: off, verifyWebhook: async () => ({ ok: false }) },
    rateLimiter: shared.limiter,
    publicUrl: ((env.ENTRIES_PUBLIC_URL || '').trim() || DEFAULT_PUBLIC_URL).replace(/\/+$/, ''),
    random: overrides.random || ((n) => crypto.randomBytes(n)),
    uuid: overrides.uuid || (() => crypto.randomUUID()),
  };
}

function parseBody(req) {
  const b = req.body;
  if (b && typeof b === 'object' && !Buffer.isBuffer(b)) return b;
  try {
    return JSON.parse(Buffer.isBuffer(b) ? b.toString('utf8') : b || '{}');
  } catch {
    throw new ServiceError(400, 'bad_json', 'Invalid JSON');
  }
}

function actionOf(req) {
  const q = req.query && req.query.action;
  const fromQuery = Array.isArray(q) ? q[0] : q;
  if (fromQuery) return String(fromQuery);
  const m = /\/api\/entries\/([a-z-]+)\/?(?:\?|$)/.exec(String(req.url || ''));
  return m ? m[1] : '';
}

// The routes. Each runs with the deps and returns something JSON-able, or { httpStatus, body }.
const ROUTES = {
  create: { method: 'POST', run: async (deps, req) => createEntry(deps, await authenticate(deps, req), parseBody(req)) },
  order: { method: 'POST', run: async (deps, req) => startPayment(deps, await authenticate(deps, req), parseBody(req)) },
  capture: { method: 'POST', run: async (deps, req) => captureOrder(deps, await authenticate(deps, req), parseBody(req)) },
  status: { method: 'GET', run: async (deps, req) => getStatus(deps, await authenticate(deps, req), { entryId: (req.query || {}).id }) },
  webhook: { method: 'POST', run: async (deps, req) => handleWebhook(deps, { headers: req.headers || {}, body: parseBody(req) }) },
  // Apple Wallet. `wallet: true` means: off ("not set up") unless every WALLET_* setting exists.
  'pass-link': { method: 'POST', wallet: true, run: async (deps, req, cfg) => createPassLink(deps, await authenticate(deps, req), parseBody(req), cfg) },
  // The phone's browser opens this one: no sign-in header, the signed address is the proof. `raw` = it writes its own answer.
  pass: { method: 'GET', wallet: true, raw: true, run: servePass },
};

const PAGE = (title, line) => `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><body style="font:18px/1.5 -apple-system,Arial,sans-serif;max-width:30em;margin:12vh auto;padding:0 1.2em"><h1 style="font-size:1.3em">${title}</h1><p>${line}</p></body>`;
function sendPage(res, code, title, line) {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  return res.status(code).send(PAGE(title, line));
}
async function servePass(deps, req, cfg, res) {
  const got = await loadPass(deps, req.query || {}, cfg);
  // Wrong, tampered or expired link, someone else's or an unpaid or refunded entry: the same plain page, never details.
  if (!got) return sendPage(res, 403, 'This link does not work', 'It may have run out. Open your entry in the SW Bowls app and tap Add to Apple Wallet again.');
  res.setHeader('Content-Type', 'application/vnd.apple.pkpass');
  res.setHeader('Content-Disposition', `inline; filename="${got.name}"`);
  res.setHeader('Content-Length', String(got.file.length));
  return res.status(200).send(got.file);
}

function routeIsRaw(req) {
  const a = actionOf(req);
  return Object.prototype.hasOwnProperty.call(ROUTES, a) && ROUTES[a].raw === true;
}

export async function handle(req, res, { env = process.env, overrides = {} } = {}) {
  res.setHeader('Cache-Control', 'no-store');
  // The store app calls this from its own address, with a sign-in header, so the browser asks permission first (an OPTIONS call).
  // Nothing here uses cookies; every call needs the person's sign-in token, so allowing any address to ask is safe.
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
  res.setHeader('Access-Control-Max-Age', '600');
  if (req.method === 'OPTIONS') return res.status(204).end();
  try {
    if (!entriesSwitchedOn(env)) return res.status(503).json({ error: 'entries_off', message: 'Entering in the app is not switched on yet' });
    const action = actionOf(req);
    const route = Object.prototype.hasOwnProperty.call(ROUTES, action) ? ROUTES[action] : null;
    if (!route) return res.status(404).json({ error: 'not_found' });
    if (req.method !== route.method) {
      res.setHeader('Allow', route.method);
      return res.status(405).json({ error: 'method_not_allowed' });
    }
    let cfg = null;
    if (route.wallet) {
      cfg = walletConfig(env);
      if (!cfg.on) {
        if (route.raw) return sendPage(res, 503, 'Apple Wallet is not set up yet', 'Please save the picture badge for now.');
        return res.status(503).json({ error: 'wallet_off', message: 'Apple Wallet is not set up yet' });
      }
    }
    const deps = await buildInAppDeps(env, overrides);
    if (route.raw) return await route.run(deps, req, cfg, res);
    const out = await route.run(deps, req, cfg);
    if (out && out.httpStatus) return res.status(out.httpStatus).json(out.body);
    return res.status(200).json(out);
  } catch (e) {
    if (e instanceof ServiceError) {
      if (e.retryAfterSec) res.setHeader('Retry-After', String(e.retryAfterSec));
      if (routeIsRaw(req)) return sendPage(res, e.status, 'Apple Wallet is not available', 'Please try again in a little while.');
      return res.status(e.status).json({ error: e.code, message: e.message });
    }
    if (routeIsRaw(req)) return sendPage(res, 500, 'Apple Wallet is not available', 'Please try again in a little while.');
    return res.status(500).json({ error: 'server_error' });   // no details, no stack
  }
}
