// Tests for the Apple / Google sign-in rules (assets/app/social-signin.js). Run with: npm test
// No real Apple, Google or Supabase is used: every outside call is a stand-in.
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const S = require('../assets/app/social-signin.js');

function jwt(claims) {
  const b = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  return b({ alg: 'RS256' }) + '.' + b(claims) + '.sig';
}

test('sha256Hex matches the real thing for short, long and non-English text', () => {
  const samples = ['', 'abc', 'a'.repeat(55), 'a'.repeat(56), 'a'.repeat(64), 'a'.repeat(1000), 'Zoë and 田中 🎳', 'nonce-0123456789abcdef'];
  for (const t of samples) assert.strictEqual(S.sha256Hex(t), crypto.createHash('sha256').update(t, 'utf8').digest('hex'), t.slice(0, 20));
});

test('a nonce is 32 hex characters and different each time', () => {
  const a = S.randomNonce(crypto.webcrypto), b = S.randomNonce(crypto.webcrypto);
  assert.match(a, /^[0-9a-f]{32}$/);
  assert.notStrictEqual(a, b);
  assert.throws(() => S.randomNonce({}), /secure random/);
});

test('Apple private relay addresses are recognised, nothing else is', () => {
  assert.strictEqual(S.isPrivateRelay('abc123@privaterelay.appleid.com'), true);
  assert.strictEqual(S.isPrivateRelay(' ABC@PrivateRelay.AppleID.com '), true);
  assert.strictEqual(S.isPrivateRelay('anne@icloud.com'), false);
  assert.strictEqual(S.isPrivateRelay('x@evilprivaterelay.appleid.com'), false);
  assert.strictEqual(S.isPrivateRelay(null), false);
});

test('token claims can be read, and junk gives null', () => {
  assert.deepStrictEqual(S.decodeJwtPayload(jwt({ email: 'a@b.co', n: 'Zoë' })), { email: 'a@b.co', n: 'Zoë' });
  assert.strictEqual(S.decodeJwtPayload('nope'), null);
  assert.strictEqual(S.decodeJwtPayload(''), null);
});

function cap(platform, plugin = true, native = true) {
  return { isNativePlatform: () => native, getPlatform: () => platform, Plugins: plugin ? { SocialLogin: {} } : {} };
}
const FULL = { apple: true, google: { webClientId: 'w.apps.googleusercontent.com', iOSClientId: 'i.apps.googleusercontent.com' } };

test('buttons switch on only inside the store app, with the plugin and the app build settings', () => {
  assert.strictEqual(S.availability({}), null);
  assert.strictEqual(S.availability({ Capacitor: cap('web', true, false), config: FULL }), null, 'a browser never gets them');
  assert.strictEqual(S.availability({ Capacitor: cap('ios', false), config: FULL }), null, 'no plugin');
  assert.strictEqual(S.availability({ Capacitor: cap('ios'), config: undefined }), null, 'no settings');
  assert.deepStrictEqual(S.availability({ Capacitor: cap('ios'), config: FULL }), { apple: true, google: true });
});

test('on iPhone Google never appears without Apple (App Store rule 4.8)', () => {
  assert.strictEqual(S.availability({ Capacitor: cap('ios'), config: { apple: false, google: FULL.google } }), null);
  assert.deepStrictEqual(S.availability({ Capacitor: cap('ios'), config: { apple: true } }), { apple: true, google: false });
  assert.deepStrictEqual(S.availability({ Capacitor: cap('ios'), config: { apple: true, google: { webClientId: 'w' } } }), { apple: true, google: false }, 'iPhone also needs the iOS id');
});

test('each button is judged on its own: Apple ready but no Google ids leaves Google as Soon', () => {
  const mode = S.availability({ Capacitor: cap('ios'), config: { apple: true } });
  assert.deepStrictEqual(mode, { apple: true, google: false });
  assert.strictEqual(S.isLive(mode, 'apple'), true);
  assert.strictEqual(S.isLive(mode, 'google'), false);
  assert.strictEqual(S.isLive(null, 'apple'), false);
  assert.strictEqual(S.isLive({ apple: false, google: true }, 'apple'), false);
  assert.strictEqual(S.isLive({ apple: false, google: true }, 'google'), true);
});

test('Android offers Google only', () => {
  assert.deepStrictEqual(S.availability({ Capacitor: cap('android'), config: FULL }), { apple: false, google: true });
  assert.strictEqual(S.availability({ Capacitor: cap('android'), config: { apple: true } }), null);
});

test('the Supabase request carries the raw nonce and only what is given', () => {
  assert.deepStrictEqual(S.idTokenBody('apple', 't', 'raw'), { provider: 'apple', id_token: 't', nonce: 'raw' });
  assert.deepStrictEqual(S.idTokenBody('google', 't', 'raw', 'acc'), { provider: 'google', id_token: 't', nonce: 'raw', access_token: 'acc' });
});

test('names: kept when given, nothing when Apple sends none', () => {
  assert.deepStrictEqual(S.nameFrom('apple', { givenName: 'Anne', familyName: 'Lee' }), { full_name: 'Anne Lee', given_name: 'Anne', family_name: 'Lee' });
  assert.strictEqual(S.nameFrom('apple', { givenName: null, familyName: null }), null, 'Apple sends the name only the first time');
  assert.strictEqual(S.nameFrom('apple', undefined), null);
  assert.deepStrictEqual(S.nameFrom('google', { name: 'Sam Roe' }), { full_name: 'Sam Roe' });
});

test('failures become plain messages', () => {
  assert.strictEqual(S.classifyError(new Error('The operation couldn’t be completed. (AuthorizationError error 1001.)')).kind, 'cancelled');
  assert.strictEqual(S.classifyError(new Error('User cancelled the sign in')).kind, 'cancelled');
  const roster = Object.assign(new Error('Sign-in is for Southwest Division members.'), { status: 403 });
  assert.strictEqual(S.classifyError(roster, { provider: 'google' }).kind, 'not_member');
  assert.strictEqual(S.classifyError(roster, { provider: 'apple', relay: true }).kind, 'relay');
  assert.strictEqual(S.classifyError(Object.assign(new Error('Signups not allowed for this instance'), { status: 422 })).kind, 'not_member');
  assert.strictEqual(S.classifyError(new Error('Failed to fetch')).kind, 'network');
  assert.strictEqual(S.classifyError(Object.assign(new Error('boom'), { status: 500 })).kind, 'error');
  for (const k of ['not_member', 'relay', 'error']) {
    const m = S.classifyError(k === 'error' ? new Error('x') : roster, { provider: 'apple', relay: k === 'relay' }).message;
    assert.ok(m.length > 10 && !/[\u{1F300}-\u{1FAFF}]/u.test(m), k);
  }
});

// ---- the whole flow, with stand-ins ----
function fakes(over = {}) {
  const calls = { init: [], login: [], post: [], put: [] };
  const plugin = {
    initialize: async (o) => { calls.init.push(o); },
    login: async (o) => { calls.login.push(o); return over.loginResult !== undefined ? over.loginResult : { provider: o.provider, result: { idToken: jwt({ email: 'anne@example.com' }), profile: { email: 'anne@example.com', givenName: 'Anne', familyName: 'Lee' } } }; }
  };
  const deps = {
    plugin, config: { apple: true, google: { webClientId: 'web', iOSClientId: 'ios' } }, platform: over.platform || 'ios',
    random: () => 'rawnonce',
    post: async (p, b) => { calls.post.push([p, b]); if (over.postError) throw over.postError; return { access_token: 'A', refresh_token: 'R', expires_in: 3600, user: {} }; },
    put: async (p, b, t) => { calls.put.push([p, b, t]); if (over.putError) throw over.putError; return {}; }
  };
  return { deps, calls };
}

test('Apple: hashed nonce goes to Apple, raw nonce goes to Supabase, session and name come back', async () => {
  const { deps, calls } = fakes();
  const r = await S.signIn('apple', deps);
  assert.strictEqual(r.status, 'ok');
  assert.strictEqual(calls.login[0].options.nonce, S.sha256Hex('rawnonce'));
  assert.deepStrictEqual(calls.login[0].options.scopes, ['email', 'name']);
  assert.deepStrictEqual(calls.post[0][0], '/auth/v1/token?grant_type=id_token');
  assert.strictEqual(calls.post[0][1].nonce, 'rawnonce');
  assert.strictEqual(calls.post[0][1].provider, 'apple');
  assert.deepStrictEqual(calls.put[0], ['/auth/v1/user', { data: { full_name: 'Anne Lee', given_name: 'Anne', family_name: 'Lee' } }, 'A']);
  assert.strictEqual(r.session.access, 'A');
  assert.ok(r.session.expires > Date.now());
});

test('Google on iPhone asks for a web-audience token; on Android it uses the web id', async () => {
  let f = fakes({ platform: 'ios' });
  await S.signIn('google', f.deps);
  assert.deepStrictEqual(f.calls.init[0].google, { iOSClientId: 'ios', iOSServerClientId: 'web', mode: 'online' });
  f = fakes({ platform: 'android' });
  await S.signIn('google', f.deps);
  assert.deepStrictEqual(f.calls.init[0].google, { webClientId: 'web', mode: 'online' });
});

test('no name from Apple (every sign-in after the first): nothing is saved, sign-in still works', async () => {
  const { deps, calls } = fakes({ loginResult: { result: { idToken: jwt({ email: 'anne@example.com' }), profile: { email: null, givenName: null, familyName: null } } } });
  const r = await S.signIn('apple', deps);
  assert.strictEqual(r.status, 'ok');
  assert.strictEqual(calls.put.length, 0);
});

test('a failure saving the name never stops sign-in', async () => {
  const { deps } = fakes({ putError: new Error('HTTP 500') });
  assert.strictEqual((await S.signIn('apple', deps)).status, 'ok');
});

test('closing the sheet is not an error', async () => {
  const { deps } = fakes();
  deps.plugin.login = async () => { throw new Error('The user canceled the sign-in flow. error 1001'); };
  assert.deepStrictEqual(await S.signIn('apple', deps), { status: 'cancelled' });
});

test('Hide My Email that is not on the roster gets the relay message and no session', async () => {
  const relayToken = jwt({ email: 'x1y2@privaterelay.appleid.com', email_verified: 'true' });
  const { deps } = fakes({ loginResult: { result: { idToken: relayToken, profile: { email: 'x1y2@privaterelay.appleid.com', givenName: 'A', familyName: 'B' } } }, postError: Object.assign(new Error('Sign-in is for Southwest Division members.'), { status: 403 }) });
  const r = await S.signIn('apple', deps);
  assert.strictEqual(r.status, 'relay');
  assert.ok(!r.session);
});

test('a real email not on the roster is refused without a session', async () => {
  const { deps } = fakes({ postError: Object.assign(new Error('Sign-in is for Southwest Division members.'), { status: 403 }) });
  const r = await S.signIn('google', deps);
  assert.strictEqual(r.status, 'not_member');
  assert.ok(!r.session);
});

test('a missing token or a missing secure random source ends in a plain error', async () => {
  let f = fakes({ loginResult: { result: {} } });
  assert.strictEqual((await S.signIn('google', f.deps)).status, 'error');
  assert.strictEqual(f.calls.post.length, 0);
  f = fakes(); f.deps.random = () => { throw new Error('no secure random'); };
  assert.strictEqual((await S.signIn('google', f.deps)).status, 'error');
});

test('leaving the screen while the sheet is open: no request is sent and nothing is kept', async () => {
  const f = fakes(); let on = true;
  f.deps.isLive = () => on;
  f.deps.plugin.login = async () => { on = false; return { result: { idToken: jwt({ email: 'anne@example.com' }), profile: {} } }; };
  assert.deepStrictEqual(await S.signIn('apple', f.deps), { status: 'stale' });
  assert.strictEqual(f.calls.post.length, 0);
});

test('leaving the screen while Supabase answers: the session is not returned and the name is not saved', async () => {
  const f = fakes(); let on = true;
  f.deps.isLive = () => on;
  const post = f.deps.post;
  f.deps.post = async (p, b) => { const r = await post(p, b); on = false; return r; };
  const r = await S.signIn('apple', f.deps);
  assert.deepStrictEqual(r, { status: 'stale' });
  assert.strictEqual(f.calls.put.length, 0);
});

test('leaving the screen before a refusal arrives shows no message on the new screen', async () => {
  const f = fakes({ postError: Object.assign(new Error('Sign-in is for Southwest Division members.'), { status: 403 }) }); let on = true;
  f.deps.isLive = () => on;
  const post = f.deps.post;
  f.deps.post = async (p, b) => { on = false; return post(p, b); };
  assert.deepStrictEqual(await S.signIn('google', f.deps), { status: 'stale' });
});

test('staying on the screen still signs in when isLive is given', async () => {
  const f = fakes(); f.deps.isLive = () => true;
  assert.strictEqual((await S.signIn('apple', f.deps)).status, 'ok');
});
