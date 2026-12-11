import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { sendTestAlert, bearerFrom, TEST_BODY, TEST_URL } from '../api/push/_lib/testAlert.js';

const JWT_ALICE = 'alice-sign-in-token-0000000000';
const JWT_BAD = 'not-a-real-token-000000000000';
const TOK_A = 'a'.repeat(64);   // Alice's iPhone (hex, like an Apple token)
const TOK_A2 = 'b'.repeat(64);  // Alice's second phone
const TOK_BOB = 'c'.repeat(64); // Bob's phone
const TOK_ANDROID = 'android-token-0123456789-abcdef';

const env = { SUPABASE_URL: 'https://x.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'svc', FIREBASE_PROJECT_ID: 'sw-bowls', APNS_KEY_P8: 'k', APNS_KEY_ID: 'i', APNS_TEAM_ID: 't' };

// A fake Supabase (sign-in check + the claim function with its ownership and one-minute rules) and a fake FCM.
function world({ fcmStatus = 200 } = {}) {
  const devices = [
    { token: TOK_A, subject: 'alice', platform: 'ios', last: null },
    { token: TOK_A2, subject: 'alice', platform: 'ios', last: null },
    { token: TOK_BOB, subject: 'bob', platform: 'ios', last: null },
    { token: TOK_ANDROID, subject: 'alice', platform: 'android', last: null },
  ];
  const calls = [];
  let clock = 1000000;
  const f = async (url, opt = {}) => {
    const body = opt.body ? JSON.parse(opt.body) : null;
    calls.push({ url, body, headers: opt.headers });
    if (url.endsWith('/auth/v1/user')) {
      return opt.headers.authorization === 'Bearer ' + JWT_ALICE ? { ok: true, status: 200, json: async () => ({ id: 'alice' }) } : { ok: false, status: 401, json: async () => ({}) };
    }
    if (url.endsWith('/rpc/claim_test_alert')) {
      const d = devices.find((x) => x.token === body.p_token && x.subject === body.p_subject);
      let row;
      if (!d) row = { out_status: 'no_device', out_token: null, out_platform: null };
      else if (d.last !== null && clock - d.last < 60000) row = { out_status: 'rate_limited', out_token: null, out_platform: null };
      else { d.last = clock; row = { out_status: 'ok', out_token: d.token, out_platform: d.platform }; }
      return { ok: true, status: 200, json: async () => [row] };
    }
    if (url.endsWith('/rpc/forget_devices')) { for (const t of body.p_tokens) { const i = devices.findIndex((x) => x.token === t); if (i >= 0) devices.splice(i, 1); } return { ok: true, status: 200, json: async () => ({}) }; }
    if (/fcm\.googleapis\.com/.test(url)) return { ok: fcmStatus === 200, status: fcmStatus, text: async () => (fcmStatus === 200 ? '' : '{"error":{"status":"UNREGISTERED"}}') };
    throw new Error('unexpected call: ' + url);
  };
  const sent = [];
  const apns = async (messages) => { sent.push(...messages); return messages.map((m) => ({ token: m.token, ok: true, gone: false, reason: '' })); };
  return { f, calls, devices, sent, apns, advance: (ms) => { clock += ms; } };
}
const ask = (w, token, jwt = JWT_ALICE, e = env) =>
  sendTestAlert({ authorization: jwt ? 'Bearer ' + jwt : '', body: { token } }, { env: e, fetch: w.f, accessToken: async () => 'g-token', apns: w.apns });

test('sends exactly one alert, only to the caller\'s own phone', async () => {
  const w = world();
  const r = await ask(w, TOK_A);
  assert.equal(r.status, 200); assert.equal(r.body.sent, true); assert.equal(r.body.result, 'sent');
  assert.equal(w.sent.length, 1);
  assert.equal(w.sent[0].token, TOK_A);
  assert.equal(w.sent[0].body, TEST_BODY);
  assert.equal(w.sent[0].url, TEST_URL);
  // the only database lookup is the one-phone claim, and it carries the VERIFIED member id, not anything from the body
  const claims = w.calls.filter((c) => /claim_test_alert/.test(c.url));
  assert.equal(claims.length, 1); assert.deepEqual(claims[0].body, { p_subject: 'alice', p_token: TOK_A });
  assert.equal(w.calls.some((c) => /devices_for_events/.test(c.url)), false);
});

test('another member\'s phone token gets nothing, and nothing is sent', async () => {
  const w = world();
  const r = await ask(w, TOK_BOB);
  assert.equal(r.status, 404); assert.equal(r.body.result, 'no_device');
  assert.equal(w.sent.length, 0);
  assert.equal(w.calls.some((c) => /fcm/.test(c.url)), false);
});

test('Android: one Firebase message to the one token', async () => {
  const w = world();
  const r = await ask(w, TOK_ANDROID);
  assert.equal(r.body.result, 'sent');
  const fcm = w.calls.filter((c) => /fcm/.test(c.url));
  assert.equal(fcm.length, 1); assert.equal(fcm[0].body.message.token, TOK_ANDROID);
  assert.equal(fcm[0].body.message.data.url, '/app');
  assert.equal(w.sent.length, 0);
});

test('rejects calls that are not signed in, before touching the database or any phone', async () => {
  for (const jwt of ['', JWT_BAD]) {
    const w = world();
    const r = await ask(w, TOK_A, jwt);
    assert.equal(r.status, 401); assert.equal(r.body.result, 'not_signed_in'); assert.equal(r.body.sent, false);
    assert.equal(w.sent.length, 0);
    assert.equal(w.calls.some((c) => /claim_test_alert|fcm/.test(c.url)), false);
  }
  // the shared alert secret is not an accepted way in
  const w = world();
  const r = await sendTestAlert({ authorization: undefined, body: { token: TOK_A } }, { env: { ...env, NOTIFY_SECRET: 's' }, fetch: w.f, accessToken: async () => 'g', apns: w.apns });
  assert.equal(r.status, 401);
});

test('rate limit: a second test within a minute is refused, and works again after a minute', async () => {
  const w = world();
  assert.equal((await ask(w, TOK_A)).body.result, 'sent');
  const again = await ask(w, TOK_A);
  assert.equal(again.status, 429); assert.equal(again.body.result, 'rate_limited');
  assert.equal(w.sent.length, 1);
  assert.equal((await ask(w, TOK_A2)).body.result, 'sent');   // limit is per phone
  w.advance(61000);
  assert.equal((await ask(w, TOK_A)).body.result, 'sent');
  assert.equal(w.sent.length, 3);
});

test('no device registered: plain answer, nothing sent', async () => {
  const w = world();
  w.devices.length = 0;
  const r = await ask(w, TOK_A);
  assert.equal(r.status, 404); assert.equal(r.body.result, 'no_device'); assert.equal(w.sent.length, 0);
  const bad = await ask(w, 'short');
  assert.equal(bad.status, 400); assert.equal(bad.body.result, 'bad_request');
});

test('failures are reported plainly', async () => {
  // iPhone sending not set up
  let w = world();
  let r = await ask(w, TOK_A, JWT_ALICE, { ...env, APNS_KEY_P8: '' });
  assert.equal(r.status, 503); assert.equal(r.body.result, 'apns_not_set_up'); assert.equal(w.sent.length, 0);
  // Apple refuses
  w = world();
  r = await sendTestAlert({ authorization: 'Bearer ' + JWT_ALICE, body: { token: TOK_A } }, { env, fetch: w.f, accessToken: async () => 'g', apns: async (m) => m.map((x) => ({ token: x.token, ok: false, gone: false, reason: 'BadDeviceToken' })) });
  assert.equal(r.status, 502); assert.equal(r.body.result, 'send_failed'); assert.equal(r.body.sent, false);
  // Google sign-in fails for an Android phone
  w = world();
  r = await sendTestAlert({ authorization: 'Bearer ' + JWT_ALICE, body: { token: TOK_ANDROID } }, { env, fetch: w.f, accessToken: async () => { throw new Error('no'); }, apns: w.apns });
  assert.equal(r.status, 503); assert.equal(r.body.result, 'google_not_set_up');
  // Firebase says the phone is gone: report no_device and forget only that one token
  w = world({ fcmStatus: 404 });
  r = await ask(w, TOK_ANDROID);
  assert.equal(r.body.result, 'no_device');
  const forget = w.calls.filter((c) => /forget_devices/.test(c.url));
  assert.equal(forget.length, 1); assert.deepEqual(forget[0].body, { p_tokens: [TOK_ANDROID] });
  // Supabase down
  w = world();
  const dead = async (url, o) => { if (/claim_test_alert/.test(url)) throw new Error('down'); return w.f(url, o); };
  r = await sendTestAlert({ authorization: 'Bearer ' + JWT_ALICE, body: { token: TOK_A } }, { env, fetch: dead, accessToken: async () => 'g', apns: w.apns });
  assert.equal(r.body.result, 'send_failed'); assert.equal(w.sent.length, 0);
  // not configured at all
  r = await sendTestAlert({ authorization: 'Bearer ' + JWT_ALICE, body: { token: TOK_A } }, { env: {}, fetch: w.f, accessToken: async () => 'g', apns: w.apns });
  assert.equal(r.body.result, 'not_set_up');
});

test('never reads NOTIFY_LIVE or NOTIFY_SECRET', () => {
  const src = readFileSync(new URL('../api/push/_lib/testAlert.js', import.meta.url), 'utf8').replace(/^\s*\/\/.*$/gm, '')
    + readFileSync(new URL('../api/push/test.js', import.meta.url), 'utf8').replace(/^\s*\/\/.*$/gm, '');
  assert.equal(/NOTIFY_LIVE|NOTIFY_SECRET|x-notify-secret/.test(src), false);
});

test('bearerFrom only accepts a well-formed Bearer header', () => {
  assert.equal(bearerFrom('Bearer ' + JWT_ALICE), JWT_ALICE);
  assert.equal(bearerFrom('Basic abc'), ''); assert.equal(bearerFrom(undefined), ''); assert.equal(bearerFrom('Bearer short'), '');
});

test('the app shows the button only when alerts are on, and a tapped alert may open the app home', () => {
  const app = readFileSync(new URL('../assets/app/app.js', import.meta.url), 'utf8');
  assert.match(app, /\(on \? '<button class="btn" type="button" data-push-test>Send me a test alert<\/button>' : ''\)/);
  assert.match(app, /u === '\/app' \|\| u === '\/app\/watch'/);
  assert.match(app, /closest\('\[data-push-test\]'\)/);
});
