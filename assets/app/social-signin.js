/* ============================================================
   social-signin.js — "Continue with Apple" and "Continue with Google"
   for the store app (native only), kept apart from the screens so the
   rules can be tested on their own (tests/social-signin.test.js).

   Loaded by app.html before app.js; available as window.SWDSocial.

   How it works (see also docs/SOCIAL-SIGNIN-SETUP.md in the app repo):
     1. The phone's own Apple or Google sign-in sheet gives us an ID token.
     2. We send that token to Supabase (POST /auth/v1/token?grant_type=id_token),
        the same sign-in service the email code uses. Supabase checks the token
        with Apple or Google and gives back the same kind of session.
     3. Supabase joins the new sign-in to the existing account when the
        verified email matches, so a member who signed up by email does not
        get a second account. Nothing here creates accounts: Supabase's
        roster gate (member-platform/supabase/0006_roster_gate.sql) still
        decides who is allowed.

   The plugin and the client ids come from the native app (window.SWD_SOCIAL,
   written by the app repo's scripts/build-web.mjs). In a browser, or in an
   app build without them, nothing here switches on: email code sign-in is
   unchanged and stays the default.
   ============================================================ */
(function (root) {
  'use strict';

  var RELAY_DOMAIN = 'privaterelay.appleid.com';

  /* ---- SHA-256 as a hex string (pure code, so it works the same everywhere) ---- */
  var K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ];
  function utf8Bytes(str) {
    var out = [];
    str = String(str);
    for (var i = 0; i < str.length; i++) {
      var c = str.charCodeAt(i);
      if (c >= 0xd800 && c < 0xdc00 && i + 1 < str.length) {   // a pair of 16-bit halves makes one character
        var d = str.charCodeAt(i + 1);
        if (d >= 0xdc00 && d < 0xe000) { c = 0x10000 + ((c - 0xd800) << 10) + (d - 0xdc00); i++; }
      }
      if (c < 0x80) out.push(c);
      else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
      else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
      else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    }
    return out;
  }
  function sha256Hex(str) {
    var b = utf8Bytes(str), len = b.length, h = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    b.push(0x80);
    while (b.length % 64 !== 56) b.push(0);
    var hi = Math.floor(len / 0x20000000), lo = (len << 3) >>> 0;
    b.push((hi >>> 24) & 255, (hi >>> 16) & 255, (hi >>> 8) & 255, hi & 255, (lo >>> 24) & 255, (lo >>> 16) & 255, (lo >>> 8) & 255, lo & 255);
    var w = new Array(64);
    for (var o = 0; o < b.length; o += 64) {
      for (var i = 0; i < 16; i++) w[i] = ((b[o + i * 4] << 24) | (b[o + i * 4 + 1] << 16) | (b[o + i * 4 + 2] << 8) | b[o + i * 4 + 3]) | 0;
      for (i = 16; i < 64; i++) {
        var x = w[i - 15], y = w[i - 2];
        var s0 = ((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3);
        var s1 = ((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10);
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
      }
      var a = h[0], bb = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], hh = h[7];
      for (i = 0; i < 64; i++) {
        var S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
        var ch = (e & f) ^ (~e & g);
        var t1 = (hh + S1 + ch + K[i] + w[i]) | 0;
        var S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
        var mj = (a & bb) ^ (a & c) ^ (bb & c);
        var t2 = (S0 + mj) | 0;
        hh = g; g = f; f = e; e = (d + t1) | 0; d = c; c = bb; bb = a; a = (t1 + t2) | 0;
      }
      h[0] = (h[0] + a) | 0; h[1] = (h[1] + bb) | 0; h[2] = (h[2] + c) | 0; h[3] = (h[3] + d) | 0;
      h[4] = (h[4] + e) | 0; h[5] = (h[5] + f) | 0; h[6] = (h[6] + g) | 0; h[7] = (h[7] + hh) | 0;
    }
    return h.map(function (v) { return ('00000000' + (v >>> 0).toString(16)).slice(-8); }).join('');
  }

  /* ---- Nonce: a one-time random value that stops a stolen token being replayed ----
     Apple and Google put the HASH of the nonce inside the token. Supabase wants the
     original (raw) value and does the hashing itself, so the phone sheet gets the
     hash and Supabase gets the raw value. */
  function randomNonce(cryptoLike) {
    var c = cryptoLike || (typeof crypto !== 'undefined' ? crypto : null);
    if (!c || !c.getRandomValues) throw new Error('no secure random');
    var a = new Uint8Array(16); c.getRandomValues(a);
    var s = ''; for (var i = 0; i < a.length; i++) s += ('0' + a[i].toString(16)).slice(-2);
    return s;
  }

  /* ---- Reading a token's claims (for the email and the relay check only; Supabase is what verifies it) ---- */
  function decodeJwtPayload(token) {
    try {
      var p = String(token || '').split('.')[1]; if (!p) return null;
      p = p.replace(/-/g, '+').replace(/_/g, '/'); while (p.length % 4) p += '=';
      var bin = typeof atob === 'function' ? atob(p) : Buffer.from(p, 'base64').toString('binary');
      var esc = ''; for (var i = 0; i < bin.length; i++) esc += '%' + ('00' + bin.charCodeAt(i).toString(16)).slice(-2);
      return JSON.parse(decodeURIComponent(esc));
    } catch (e) { return null; }
  }
  // Apple's "Hide My Email" gives the app a made-up address that forwards to the person.
  // It can never match a membership email.
  function isPrivateRelay(email) {
    var e = String(email || '').trim().toLowerCase();
    return e.slice(-(RELAY_DOMAIN.length + 1)) === '@' + RELAY_DOMAIN;
  }

  /* ---- What this phone can offer ----
     env: { Capacitor, config }  (config = window.SWD_SOCIAL from the native build)
     Returns null (show nothing new: email code only) or { apple, google }.
     Apple is iOS only. It is required whenever Google is offered (App Store rule 4.8),
     so Google is only switched on together with Apple on an iPhone. */
  function availability(env) {
    env = env || {};
    var C = env.Capacitor, cfg = env.config;
    if (!C || !C.isNativePlatform || !C.isNativePlatform()) return null;
    var plugin = C.Plugins && C.Plugins.SocialLogin;
    if (!plugin || !cfg) return null;
    var platform = C.getPlatform ? C.getPlatform() : '';
    var g = cfg.google || {};
    var googleReady = platform === 'ios' ? !!(g.webClientId && g.iOSClientId) : !!g.webClientId;
    var appleReady = platform === 'ios' && cfg.apple === true;
    if (platform === 'ios') {
      if (!appleReady) return null;                 // never Google without Apple on iPhone
      return { apple: true, google: googleReady };
    }
    if (platform === 'android') return googleReady ? { apple: false, google: true } : null;
    return null;
  }

  // Is this one button live? mode is what availability() returned (null or { apple, google }).
  function isLive(mode, kind) { return !!(mode && mode[kind] === true); }

  /* ---- The request Supabase wants ---- */
  function idTokenBody(provider, idToken, rawNonce, accessToken) {
    var b = { provider: provider, id_token: idToken };
    if (rawNonce) b.nonce = rawNonce;
    if (accessToken) b.access_token = accessToken;
    return b;
  }

  // Apple sends the name only the very first time a person uses the app (never in the token).
  // Google sends it every time. Returns null when there is nothing to keep.
  function nameFrom(provider, profile) {
    profile = profile || {};
    var given = String(profile.givenName || '').trim();
    var family = String(profile.familyName || '').trim();
    var full = (given + ' ' + family).trim();
    if (!full && provider === 'google') full = String(profile.name || '').trim();
    if (!full) return null;
    var out = { full_name: full };
    if (given) out.given_name = given;
    if (family) out.family_name = family;
    return out;
  }

  /* ---- Turn a failure into a plain message ---- */
  function classifyError(err, ctx) {
    ctx = ctx || {};
    var msg = String((err && (err.message || err.errorMessage || err.code)) || err || '');
    var status = err && err.status;
    if (/cancel|1001|dismiss|12501/i.test(msg) && !status) return { kind: 'cancelled', message: '' };
    if (status === 403 || /Division members|signups? not allowed/i.test(msg)) {
      if (ctx.relay) return { kind: 'relay', message: 'Apple kept your email private, so we could not match it to a membership. Please use Email instead, with the address the Division has for you.' };
      return { kind: 'not_member', message: 'That ' + (ctx.provider === 'apple' ? 'Apple' : 'Google') + ' account’s email is not on a Southwest Division membership. Please use Email, with the address the Division has for you.' };
    }
    if (status === 422 || /already (registered|exists)|user already|identity.*(exists|linked)/i.test(msg)) return { kind: 'exists', message: 'This email already has an account. Please sign in with Email once, then try again.' };
    if (typeof status === 'undefined' && /network|failed to fetch|offline|timeout/i.test(msg)) return { kind: 'network', message: 'We could not reach the sign-in service. Check your connection and try again.' };
    return { kind: 'error', message: 'We could not sign you in just now. You can use Email instead.' };
  }

  /* ---- The whole sign-in ----
     deps: { plugin, config, platform, post(path, body), put(path, body, token), isLive()?, random? }
     Resolves { status: 'ok', session, name } | { status: 'cancelled' } | { status: 'stale' } (screen was left) | { status: <kind>, message } */
  function signIn(provider, deps) {
    var plugin = deps.plugin, cfg = deps.config || {}, g = cfg.google || {};
    var raw, hashed;
    try { raw = deps.random ? deps.random() : randomNonce(); } catch (e) { return Promise.resolve({ status: 'error', message: classifyError(e).message }); }
    hashed = sha256Hex(raw);
    var init = provider === 'apple'
      ? { apple: { clientId: cfg.appleClientId || 'org.swlawnbowls.app' } }
      : { google: deps.platform === 'ios'
          ? { iOSClientId: g.iOSClientId, iOSServerClientId: g.webClientId, mode: 'online' }
          : { webClientId: g.webClientId, mode: 'online' } };
    var relay = false, name = null, stale = false;
    var live = typeof deps.isLive === 'function' ? deps.isLive : function () { return true; };
    return Promise.resolve().then(function () {
      return plugin.initialize(init);
    }).then(function () {
      var options = provider === 'apple' ? { scopes: ['email', 'name'], nonce: hashed } : { nonce: hashed };
      return plugin.login({ provider: provider, options: options });
    }).then(function (res) {
      var r = (res && res.result) || {};
      if (!live()) { stale = true; return null; }   // the person left this screen while the sheet was open: ask Supabase for nothing
      if (!r.idToken) throw new Error('no token');
      var claims = decodeJwtPayload(r.idToken) || {};
      relay = isPrivateRelay(claims.email || (r.profile && r.profile.email));
      name = nameFrom(provider, r.profile);
      var access = provider === 'google' && r.accessToken && typeof r.accessToken === 'object' ? r.accessToken.token : undefined;
      return deps.post('/auth/v1/token?grant_type=id_token', idTokenBody(provider, r.idToken, raw, access));
    }).then(function (j) {
      if (stale || !live()) return { status: 'stale' };   // left the screen while Supabase was answering: keep nothing
      if (!j || !j.access_token) return { status: 'error', message: classifyError(null).message };
      var session = { access: j.access_token, refresh: j.refresh_token, expires: Date.now() + (j.expires_in || 3600) * 1000 };
      // Keep the name if we got one. Failing to save it must never stop sign-in.
      if (name && deps.put) { return Promise.resolve(deps.put('/auth/v1/user', { data: name }, j.access_token)).then(done, done); }
      return done();
      function done() { return { status: 'ok', session: session, name: name }; }
    }).catch(function (e) {
      if (stale || !live()) return { status: 'stale' };
      var c = classifyError(e, { provider: provider, relay: relay });
      return c.kind === 'cancelled' ? { status: 'cancelled' } : { status: c.kind, message: c.message };
    });
  }

  var api = {
    RELAY_DOMAIN: RELAY_DOMAIN,
    sha256Hex: sha256Hex, randomNonce: randomNonce, decodeJwtPayload: decodeJwtPayload,
    isPrivateRelay: isPrivateRelay, availability: availability, isLive: isLive, idTokenBody: idTokenBody,
    nameFrom: nameFrom, classifyError: classifyError, signIn: signIn
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SWDSocial = api;
})(this);
