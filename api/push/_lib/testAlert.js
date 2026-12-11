// "Send me a test alert": sends ONE notification to ONE phone, the caller's own.
// POST /api/push/test   header: Authorization: Bearer <the member's sign-in token>   body: { token: "<this phone's alert token>" }
//
// Safety, in short (docs/test-alert.md has the longer version):
//   * Who is asking comes only from Supabase, which checks the sign-in token. Nothing in the body names a person.
//   * The phone token in the body is only a pick among the caller's own phones: claim_test_alert (0016) returns it
//     only if it belongs to that signed-in member, so a made-up or someone else's token gets "no_device".
//   * At most one message is built, ever. There is no list, no event id, no loop.
//   * One test per phone per minute, recorded in the database before anything is sent.
//   * It does not use NOTIFY_SECRET and does not read NOTIFY_LIVE: it can only reach the caller's own phone.
import { apnsConfig, sendApns } from './apns.js';

export const TEST_TITLE = 'SW Bowls';
export const TEST_BODY = 'Test alert: SW Bowls alerts are working on this phone.';
export const TEST_URL = '/app';   // tapping the alert opens the app home

const FCM = (project) => `https://fcm.googleapis.com/v1/projects/${project}/messages:send`;

export function bearerFrom(header) {
  const m = /^Bearer\s+([A-Za-z0-9._~+/=-]{20,4096})$/.exec(String(header || '').trim());
  return m ? m[1] : '';
}

// Asks Supabase who this sign-in token belongs to. Returns the member's id, or '' if the token is not valid.
export async function verifiedMemberId(jwt, env, f) {
  if (!jwt) return '';
  try {
    const r = await f(`${env.SUPABASE_URL}/auth/v1/user`, { headers: { apikey: env.SUPABASE_SERVICE_ROLE_KEY, authorization: `Bearer ${jwt}` } });
    if (!r.ok) return '';
    const u = await r.json();
    return u && typeof u.id === 'string' && u.id ? u.id : '';
  } catch { return ''; }
}

// deps: { env, fetch, accessToken() (Google sign-in, Android only), apns? (messages, config) for tests }
// Returns { status, body }. body.result is one of:
//   sent, not_signed_in, bad_request, no_device, rate_limited, apns_not_set_up, google_not_set_up, send_failed, not_set_up
export async function sendTestAlert({ authorization, body }, deps) {
  const { env, fetch: f } = deps;
  const out = (status, result, extra) => ({ status, body: { sent: result === 'sent', result, ...(extra || {}) } });
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) return out(503, 'not_set_up');

  const memberId = await verifiedMemberId(bearerFrom(authorization), env, f);
  if (!memberId) return out(401, 'not_signed_in');

  const token = body && typeof body.token === 'string' ? body.token : '';
  if (token.length < 20 || token.length > 4096) return out(400, 'bad_request');

  // Claim first: this checks the phone is the caller's and records the time, so the one-minute limit holds
  // even if sending then fails.
  const hdr = { apikey: env.SUPABASE_SERVICE_ROLE_KEY, authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`, 'content-type': 'application/json' };
  let claim;
  try {
    const r = await f(`${env.SUPABASE_URL}/rest/v1/rpc/claim_test_alert`, { method: 'POST', headers: hdr, body: JSON.stringify({ p_subject: memberId, p_token: token }) });
    if (!r.ok) return out(502, 'send_failed');
    const rows = await r.json();
    claim = Array.isArray(rows) ? rows[0] : rows;
  } catch { return out(502, 'send_failed'); }
  if (!claim || claim.out_status === 'no_device') return out(404, 'no_device');
  if (claim.out_status === 'rate_limited') return out(429, 'rate_limited');
  if (claim.out_status !== 'ok' || claim.out_token !== token) return out(502, 'send_failed');

  let gone = false, ok = false;
  if (claim.out_platform === 'ios') {
    const cfg = apnsConfig(env);
    if (!cfg) return out(503, 'apns_not_set_up');
    const res = await (deps.apns || sendApns)([{ token, title: TEST_TITLE, body: TEST_BODY, url: TEST_URL, collapseId: 'test-alert', ttlSeconds: 300 }], cfg);
    ok = !!(res[0] && res[0].ok); gone = !!(res[0] && res[0].gone);
  } else {
    if (!env.FIREBASE_PROJECT_ID) return out(503, 'not_set_up');
    let bearer;
    try { bearer = await deps.accessToken(); } catch { return out(503, 'google_not_set_up'); }
    try {
      const r = await f(FCM(env.FIREBASE_PROJECT_ID), {
        method: 'POST', headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' },
        body: JSON.stringify({ message: { token, notification: { title: TEST_TITLE, body: TEST_BODY }, data: { url: TEST_URL } } }),
      });
      ok = r.ok;
      if (!ok) { const t = await r.text().catch(() => ''); gone = r.status === 404 || /UNREGISTERED/.test(t); }
    } catch { ok = false; }
  }
  if (ok) return out(200, 'sent');
  if (gone) {
    // The phone no longer has the app: forget that one token (only the caller's own, already checked above).
    try { await f(`${env.SUPABASE_URL}/rest/v1/rpc/forget_devices`, { method: 'POST', headers: hdr, body: JSON.stringify({ p_tokens: [token] }) }); } catch { /* tried again next time */ }
    return out(404, 'no_device');
  }
  return out(502, 'send_failed');
}
