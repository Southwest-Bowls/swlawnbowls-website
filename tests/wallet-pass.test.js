// Apple Wallet pass: pass.json, signed download links, the two routes, the signing, the switch and the screen guard.
// Everything is made up in memory: the certificate below is a THROWAWAY made inside this test (never read from disk, never
// written to the repository), and no real key or certificate is ever used. No network. Run with `npm test`.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import forge from 'node-forge';
import { handle, resetSharedForTests, ACTIONS } from '../api/entries/_lib/router.js';
import { createMemoryInAppStore } from '../api/entries/_lib/inapp-store.js';
import { createInAppEvents, createEntry } from '../api/entries/_lib/inapp.js';
import {
  walletConfig, buildPassJson, passColours, contrastRatio, signPassLink, verifyPassLink, buildPkpass, loadCredentials,
  loadPassImages, zipStore, crc32, resetWalletCacheForTests, DEFAULT_PASS_TYPE_ID, DEFAULT_TEAM_ID,
} from '../api/entries/_lib/wallet.js';
import Logic from '../assets/app/entry-logic.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

const NOW = Date.parse('2027-05-01T17:00:00Z');
const OWNER = { id: '00000000-0000-4000-8000-0000000000a1', email: 'owner@example.test' };
const STRANGER = { id: '00000000-0000-4000-8000-0000000000b2', email: 'stranger@example.test' };
const TOKENS = { 'owner-token-owner-token-owner-token': OWNER, 'stranger-token-stranger-token-xx': STRANGER };
const RAW = [
  { id: 'test-triples-2027', title: "2027 SWD Test Women's Triples", subtitle: "Women's Sponsored", date: 'Saturday, June 12, 2027', format: 'triples', fee: '$45/team',
    deadline: 'Entry deadline: June 5, 2027', inAppEntry: true, greens: ['A', 'B'], club: { name: 'Test Club' },
    contact: { name: 'Pat Director', email: 'pat@example.test', phone: '555-0100' } },
  { id: 'men-pairs-2027', title: '2027 SWD Test Pairs', subtitle: "Men's Sponsored", date: 'Sunday, June 13, 2027', format: 'pairs', fee: '$30/team',
    deadline: 'Entry deadline: June 6, 2027', inAppEntry: true, club: { name: 'Other Club' } },
];
const PLAYERS = [{ role: 'Skip', name: 'Ann Skip' }, { role: 'Vice', name: 'Bea Vice' }, { role: 'Lead', name: 'Cy Lead' }];

// ---------------------------------------------------------------- a throwaway certificate, made here and only here
function makeThrowawayCredentials() {
  const mk = () => {
    const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    return { key: forge.pki.privateKeyFromPem(privateKey.export({ type: 'pkcs8', format: 'pem' })), pub: forge.pki.publicKeyFromPem(publicKey.export({ type: 'spki', format: 'pem' })) };
  };
  const cert = (subject, issuer, pub, signKey, serial) => {
    const c = forge.pki.createCertificate();
    c.publicKey = pub; c.serialNumber = serial;
    c.validity.notBefore = new Date(Date.now() - 86400000); c.validity.notAfter = new Date(Date.now() + 86400000 * 30);
    c.setSubject([{ name: 'commonName', value: subject }]); c.setIssuer([{ name: 'commonName', value: issuer }]);
    c.sign(signKey, forge.md.sha256.create());
    return c;
  };
  const ca = mk(), leaf = mk();
  const wwdrCert = cert('Throwaway Test CA', 'Throwaway Test CA', ca.pub, ca.key, '01');
  const passCert = cert('Throwaway Pass Certificate', 'Throwaway Test CA', leaf.pub, ca.key, '02');
  return {
    passCert, wwdrCert, leafPub: leaf.pub,
    env: {
      WALLET_PASS_CERT_PEM_BASE64: Buffer.from(forge.pki.certificateToPem(passCert)).toString('base64'),
      WALLET_PASS_KEY_PEM_BASE64: Buffer.from(forge.pki.privateKeyToPem(leaf.key)).toString('base64'),
      WALLET_WWDR_PEM_BASE64: Buffer.from(forge.pki.certificateToPem(wwdrCert)).toString('base64'),
      WALLET_LINK_SECRET: 'throwaway-link-secret-for-tests-only-0123456789',
    },
  };
}
const TC = makeThrowawayCredentials();
const WALLET_ENV = TC.env;
const ENV_ON = { ENTRIES_IN_APP: 'on', ENTRIES_ALLOW_MEMORY_STORE: '1', ENTRIES_PUBLIC_URL: 'https://example.test', ...WALLET_ENV };

// ---------------------------------------------------------------- a tiny zip reader (stored or deflated)
function unzip(buf) {
  const files = {};
  const end = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  assert.ok(end >= 0, 'zip end record');
  const count = buf.readUInt16LE(end + 10);
  let p = buf.readUInt32LE(end + 16);
  for (let i = 0; i < count; i++) {
    assert.equal(buf.readUInt32LE(p), 0x02014b50);
    const method = buf.readUInt16LE(p + 10), crc = buf.readUInt32LE(p + 16), size = buf.readUInt32LE(p + 20);
    const nlen = buf.readUInt16LE(p + 28), elen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32), off = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nlen);
    const ln = buf.readUInt16LE(off + 26), le = buf.readUInt16LE(off + 28), start = off + 30 + ln + le;
    let data = buf.subarray(start, start + size);
    if (method === 8) data = zlib.inflateRawSync(data);
    assert.equal(crc32(data), crc, `crc of ${name}`);
    files[name] = data;
    p += 46 + nlen + elen + clen;
  }
  return files;
}

// ---------------------------------------------------------------- helpers for the routes
function res() {
  const r = {
    code: 200, headers: {}, out: null, body: null,
    setHeader(k, v) { r.headers[k] = v; }, status(c) { r.code = c; return r; },
    json(o) { r.out = o; return r; }, send(b) { r.body = b; return r; }, end() { return r; },
  };
  return r;
}
const mkOverrides = () => ({
  now: () => NOW,
  store: createMemoryInAppStore(),
  auth: { verify: async (t) => TOKENS[t] || null },
  events: createInAppEvents({ raw: RAW, now: () => NOW }),
  uuid: (() => { let k = 0; return () => `00000000-0000-4000-8000-${String(++k).padStart(12, '0')}`; })(),
});
const call = (action, { method = 'POST', body, query = {}, token, env = ENV_ON, overrides } = {}) => {
  const r = res();
  const headers = token ? { authorization: `Bearer ${token}` } : {};
  return handle({ method, body, query: { action, ...query }, headers, url: `/api/entries/${action}` }, r, { env, overrides }).then(() => r);
};
const OWNER_TOKEN = 'owner-token-owner-token-owner-token';
const STRANGER_TOKEN = 'stranger-token-stranger-token-xx';

// An entry for OWNER in the given status (made through the real create rule, then moved by the store like the server does).
async function entryWith(o, { status = 'paid', eventId = 'test-triples-2027', teamNo = null, green = 'A' } = {}) {
  const deps = { store: o.store, events: o.events, now: o.now, rateLimiter: null, random: (n) => crypto.randomBytes(n), uuid: o.uuid };
  const body = eventId === 'test-triples-2027'
    ? { eventId, players: PLAYERS, method: 'check', payerIndex: 0, green }
    : { eventId, players: [{ role: 'Skip', name: 'Dan Skip' }, { role: 'Lead', name: 'Eve Lead' }], method: 'check', payerIndex: 0 };
  const { entry } = await createEntry(deps, OWNER, body);
  const patch = { status };
  if (status === 'paid') patch.paidAt = '2027-05-01T00:00:00Z';
  if (status === 'received') patch.receivedAt = '2027-05-01T00:00:00Z';
  if (status === 'refunded') patch.refundedAt = '2027-05-02T00:00:00Z';
  if (teamNo) patch.teamNo = teamNo;
  return o.store.transitionEntry(entry.id, ['pending'], patch);
}
const linkQuery = (url) => Object.fromEntries(new URL(url).searchParams);

// ================================================================ pass.json
const ENTRY = { id: '00000000-0000-4000-8000-000000000001', ref: 'K7M2PQ4X', teamNo: null, green: 'B', players: PLAYERS, status: 'paid', amountCents: 4500, method: 'paypal', payerName: 'Ann Skip', contactEmail: 'owner@example.test', contactPhone: '555-0199' };
const EVENT = { id: 'test-triples-2027', title: "2027 SWD Test Women's Triples", subtitle: "Women's Sponsored", category: '', date: 'Saturday, June 12, 2027', venue: 'Test Club', greens: ['A', 'B'], contact: RAW[0].contact };

test('pass.json: an event ticket with the tournament, date, venue, team number, green, players and reference', () => {
  const p = buildPassJson({ entry: ENTRY, event: EVENT });
  assert.equal(p.formatVersion, 1);
  assert.equal(p.passTypeIdentifier, DEFAULT_PASS_TYPE_ID);
  assert.equal(p.teamIdentifier, DEFAULT_TEAM_ID);
  assert.equal(p.organizationName, 'Southwest Bowls Division');
  assert.equal(p.description, 'SW Bowls tournament entry');
  assert.equal(p.logoText, 'SW Bowls');
  assert.equal(p.serialNumber, ENTRY.id);
  const t = p.eventTicket;
  assert.deepEqual(t.primaryFields.map((f) => f.value), ["2027 SWD Test Women's Triples"]);
  assert.deepEqual(t.secondaryFields.map((f) => [f.key, f.value]), [['date', 'Saturday, June 12, 2027'], ['venue', 'Test Club']]);
  assert.deepEqual(t.auxiliaryFields.map((f) => [f.key, f.value]), [['team', 'After the draw'], ['green', 'B']]);
  assert.equal(p.relevantDate, '2027-06-12T12:00:00-08:00');
});

test('pass.json: the team number shows once the draw gives it; no green field for a one-green tournament', () => {
  const withNo = buildPassJson({ entry: { ...ENTRY, teamNo: '14' }, event: EVENT });
  assert.equal(withNo.eventTicket.auxiliaryFields[0].value, '14');
  const oneGreen = buildPassJson({ entry: { ...ENTRY, green: null }, event: { ...EVENT, greens: [] } });
  assert.deepEqual(oneGreen.eventTicket.auxiliaryFields.map((f) => f.key), ['team']);
  const noPref = buildPassJson({ entry: { ...ENTRY, green: null }, event: EVENT });
  assert.equal(noPref.eventTicket.auxiliaryFields[1].value, 'No preference');
});

test('pass.json: the back lists every player with position, the reference, check-in, the director line and the money note', () => {
  const back = buildPassJson({ entry: ENTRY, event: EVENT }).eventTicket.backFields;
  const by = Object.fromEntries(back.map((f) => [f.key, f]));
  assert.deepEqual(['player1', 'player2', 'player3'].map((k) => [by[k].label, by[k].value]), [['SKIP', 'Ann Skip'], ['VICE', 'Bea Vice'], ['LEAD', 'Cy Lead']]);
  assert.equal(by.ref.value, 'K7M2PQ4X');
  assert.match(by.checkin.value, /Show this at check-in/);
  assert.match(by.contact.value, /Pat Director/);
  assert.match(by.contact.value, /swlawnbowls\.org\/event\?id=test-triples-2027/);
  assert.equal(by.money.value, 'Money is not shown on this pass.');
});

test('pass.json: the QR code holds the entry reference and nothing else', () => {
  const p = buildPassJson({ entry: ENTRY, event: EVENT });
  assert.equal(p.barcodes.length, 1);
  assert.equal(p.barcodes[0].format, 'PKBarcodeFormatQR');
  assert.equal(p.barcodes[0].message, 'K7M2PQ4X');
  assert.ok(!/[@ ]/.test(p.barcodes[0].message));
});

test('pass.json: no payment status, no amount, no email or phone of the player anywhere', () => {
  const text = JSON.stringify(buildPassJson({ entry: ENTRY, event: EVENT }));
  for (const bad of ['$45', '45.00', '4500', 'paypal', 'PayPal', 'owner@example.test', '555-0199', 'Payment', 'payment', 'status', 'refund']) {
    assert.ok(!text.includes(bad), `the pass must not contain ${bad}`);
  }
  // The only mention of money is the sentence that says it is not shown.
  assert.deepEqual(text.match(/money/gi), ['money', 'Money']);   // the field's name and the sentence that says money is not shown
});

test('pass.json: band colour follows the tournament category and the text is readable on it', () => {
  const colourOf = (event) => buildPassJson({ entry: ENTRY, event: { ...EVENT, ...event } }).backgroundColor;
  assert.equal(colourOf({ title: "Women's Pairs", subtitle: '' }), 'rgb(244, 179, 198)');            // women pink
  assert.equal(colourOf({ title: "Men's Pairs", subtitle: '' }), 'rgb(25, 182, 242)');               // men blue
  assert.equal(colourOf({ title: 'Mixed Triples', subtitle: '' }), 'rgb(245, 201, 58)');             // mixed yellow
  assert.equal(colourOf({ title: 'Southwest Open', subtitle: '' }), 'rgb(185, 178, 184)');           // open grey
  assert.equal(colourOf({ title: 'Southwest Open', subtitle: '', category: "Men's" }), 'rgb(25, 182, 242)');   // the event's own category wins
  for (const hex of ['#f4b3c6', '#19b6f2', '#f5c93a', '#b9b2b8', '#231120', '#ffffff']) {
    const c = passColours(hex);
    assert.ok(contrastRatio(c._fg, c._bg) >= 4.5, `text on ${hex}`);
    assert.ok(contrastRatio(c._label, c._bg) >= 4.5, `labels on ${hex}`);
  }
});

test('pass.json is pure: the same entry and event give the same answer, and the inputs are not changed', () => {
  const e = JSON.stringify(ENTRY), v = JSON.stringify(EVENT);
  assert.deepEqual(buildPassJson({ entry: ENTRY, event: EVENT }), buildPassJson({ entry: ENTRY, event: EVENT }));
  assert.equal(JSON.stringify(ENTRY), e); assert.equal(JSON.stringify(EVENT), v);
});

// ================================================================ images
test('the pass images are the right size', () => {
  const imgs = loadPassImages();
  const size = (b) => [b.readUInt32BE(16), b.readUInt32BE(20)];
  assert.deepEqual(size(imgs['icon.png']), [29, 29]);
  assert.deepEqual(size(imgs['icon@2x.png']), [58, 58]);
  assert.deepEqual(size(imgs['icon@3x.png']), [87, 87]);
  for (const [n, k] of [['logo.png', 1], ['logo@2x.png', 2], ['logo@3x.png', 3]]) {
    const [w, h] = size(imgs[n]);
    assert.ok(w <= 160 * k && h <= 50 * k, `${n} is ${w}x${h}`);
  }
});

// ================================================================ signed links
test('a link signed for an entry works until it expires, and not after', () => {
  const secret = 's'.repeat(40), id = ENTRY.id, nowSec = 1_800_000_000, exp = String(nowSec + 600);
  const sig = signPassLink({ id, exp, secret });
  assert.match(sig, /^[0-9a-f]{64}$/);
  assert.equal(verifyPassLink({ id, exp, sig, secret, nowSec }), true);
  assert.equal(verifyPassLink({ id, exp, sig, secret, nowSec: nowSec + 599 }), true);
  assert.equal(verifyPassLink({ id, exp, sig, secret, nowSec: nowSec + 600 }), false, 'expired');
  assert.equal(verifyPassLink({ id, exp, sig, secret, nowSec: nowSec + 5000 }), false);
});

test('a changed id, expiry, signature or secret is refused', () => {
  const secret = 's'.repeat(40), id = ENTRY.id, nowSec = 1_800_000_000, exp = String(nowSec + 600);
  const sig = signPassLink({ id, exp, secret });
  const other = '00000000-0000-4000-8000-000000000002';
  assert.equal(verifyPassLink({ id: other, exp, sig, secret, nowSec }), false, 'another entry');
  assert.equal(verifyPassLink({ id, exp: String(nowSec + 3000), sig, secret, nowSec }), false, 'longer expiry');
  assert.equal(verifyPassLink({ id, exp, sig: sig.replace(/.$/, (c) => (c === '0' ? '1' : '0')), secret, nowSec }), false, 'one character off');
  assert.equal(verifyPassLink({ id, exp, sig: sig.slice(0, 62), secret, nowSec }), false, 'short');
  assert.equal(verifyPassLink({ id, exp, sig: '', secret, nowSec }), false);
  assert.equal(verifyPassLink({ id, exp, sig, secret: 't'.repeat(40), nowSec }), false, 'another secret');
  assert.equal(verifyPassLink({ id, exp, sig, secret: '', nowSec }), false, 'no secret');
  assert.equal(verifyPassLink({ id: 'not-an-id', exp, sig: signPassLink({ id: 'not-an-id', exp, secret }), secret, nowSec }), false);
  assert.equal(verifyPassLink({ id, exp: 'abc', sig, secret, nowSec }), false);
  assert.equal(verifyPassLink({ id, exp: String(nowSec + 999999), sig: signPassLink({ id, exp: String(nowSec + 999999), secret }), secret, nowSec }), false, 'a link that lasts hours is not one of ours');
});

test('the link comparison is constant-time (timingSafeEqual, never ===)', () => {
  const src = read('api/entries/_lib/wallet.js');
  assert.match(src, /crypto\.timingSafeEqual\(want, got\)/);
});

// ================================================================ off by default
test('no WALLET_* settings: the wallet is off and says so plainly; everything else still works', async () => {
  assert.equal(walletConfig({}).on, false);
  const base = { ENTRIES_IN_APP: 'on', ENTRIES_ALLOW_MEMORY_STORE: '1' };
  const o = mkOverrides();
  const entry = await entryWith(o);
  const link = await call('pass-link', { token: OWNER_TOKEN, body: { entryId: entry.id }, env: base, overrides: o });
  assert.equal(link.code, 503);
  assert.equal(link.out.error, 'wallet_off');
  assert.equal(link.out.message, 'Apple Wallet is not set up yet');
  const file = await call('pass', { method: 'GET', query: { id: entry.id, exp: '1', sig: 'x' }, env: base, overrides: o });
  assert.equal(file.code, 503);
  assert.match(file.body, /not set up yet/);
  // the rest of the entry function is unaffected
  const st = await call('status', { method: 'GET', token: OWNER_TOKEN, query: { id: entry.id }, env: base, overrides: o });
  assert.equal(st.code, 200);
  assert.equal(st.out.entry.status, 'paid');
});

test('each missing setting alone keeps the wallet off', () => {
  for (const k of Object.keys(WALLET_ENV)) {
    const env = { ...WALLET_ENV }; delete env[k];
    assert.equal(walletConfig(env).on, false, k);
  }
  const on = walletConfig(WALLET_ENV);
  assert.equal(on.on, true);
  assert.equal(on.passTypeId, 'pass.org.swlawnbowls.app.entry');
  assert.equal(on.teamId, 'M2U3QLS444');
  assert.equal(walletConfig({ ...WALLET_ENV, WALLET_PASS_TYPE_ID: 'pass.example.other', WALLET_TEAM_ID: 'ABCDE12345' }).passTypeId, 'pass.example.other');
});

test('the wallet is also off unless ENTRIES_IN_APP is on', async () => {
  const o = mkOverrides();
  const entry = await entryWith(o);
  const r = await call('pass-link', { token: OWNER_TOKEN, body: { entryId: entry.id }, env: { ...WALLET_ENV, ENTRIES_ALLOW_MEMORY_STORE: '1' }, overrides: o });
  assert.equal(r.code, 503);
  assert.equal(r.out.error, 'entries_off');
});

// ================================================================ pass-link
test('pass-link: the owner of a paid entry gets a 10 minute address on the public URL; a received check works too', async () => {
  for (const status of ['paid', 'received']) {
    resetSharedForTests();
    const o = mkOverrides();
    const entry = await entryWith(o, { status });
    const r = await call('pass-link', { token: OWNER_TOKEN, body: { entryId: entry.id }, overrides: o });
    assert.equal(r.code, 200, status);
    assert.match(r.out.url, new RegExp(`^https://example\\.test/api/entries/pass\\?id=${entry.id}&exp=\\d{10}&sig=[0-9a-f]{64}$`));
    const q = linkQuery(r.out.url);
    assert.equal(Number(q.exp), Math.floor(NOW / 1000) + 600);
    assert.equal(q.sig, signPassLink({ id: entry.id, exp: q.exp, secret: WALLET_ENV.WALLET_LINK_SECRET }));
    assert.ok(Logic.isPassUrl(r.out.url));
  }
});

test('pass-link: needs sign-in, and a stranger gets the same "not found" as for a missing entry', async () => {
  resetSharedForTests();
  const o = mkOverrides();
  const entry = await entryWith(o);
  const noSignIn = await call('pass-link', { body: { entryId: entry.id }, overrides: o });
  assert.equal(noSignIn.code, 401);
  const stranger = await call('pass-link', { token: STRANGER_TOKEN, body: { entryId: entry.id }, overrides: o });
  assert.equal(stranger.code, 404);
  assert.equal(stranger.out.error, 'not_found');
  assert.ok(!JSON.stringify(stranger.out).includes('http'), 'no link for a stranger');
  const missing = await call('pass-link', { token: OWNER_TOKEN, body: { entryId: '00000000-0000-4000-8000-0000000000ff' }, overrides: o });
  assert.equal(missing.code, 404);
  const wrongMethod = await call('pass-link', { method: 'GET', token: OWNER_TOKEN, overrides: o });
  assert.equal(wrongMethod.code, 405);
});

test('pass-link: an unpaid entry and a refunded entry get a plain 409', async () => {
  for (const status of ['pending', 'refunded']) {
    resetSharedForTests();
    const o = mkOverrides();
    const entry = await entryWith(o, { status });
    const r = await call('pass-link', { token: OWNER_TOKEN, body: { entryId: entry.id }, overrides: o });
    assert.equal(r.code, 409, status);
    assert.equal(r.out.error, 'pass_not_ready');
    assert.ok(!r.out.url);
  }
});

// ================================================================ pass (the file)
async function goodLink(o, entry) {
  const r = await call('pass-link', { token: OWNER_TOKEN, body: { entryId: entry.id }, overrides: o });
  return linkQuery(r.out.url);
}

test('pass: a good link needs no sign-in and returns a signed .pkpass with the right headers', async () => {
  resetSharedForTests(); resetWalletCacheForTests();
  const o = mkOverrides();
  const entry = await entryWith(o, { teamNo: '7' });
  const q = await goodLink(o, entry);
  const r = await call('pass', { method: 'GET', query: q, overrides: o });   // no Authorization header
  assert.equal(r.code, 200);
  assert.equal(r.headers['Content-Type'], 'application/vnd.apple.pkpass');
  assert.match(r.headers['Content-Disposition'], /^inline; filename="swd-entry-[a-z0-9]+\.pkpass"$/);
  assert.equal(r.headers['Cache-Control'], 'no-store');
  assert.ok(Buffer.isBuffer(r.body) && r.body.length > 1000);
  const files = unzip(r.body);
  const pass = JSON.parse(files['pass.json'].toString());
  assert.equal(pass.barcodes[0].message, entry.ref);
  assert.equal(pass.eventTicket.auxiliaryFields[0].value, '7');
  assert.equal(pass.eventTicket.auxiliaryFields[1].value, 'A');
  assert.deepEqual(pass.eventTicket.backFields.filter((f) => /^player/.test(f.key)).map((f) => f.value), ['Ann Skip', 'Bea Vice', 'Cy Lead']);
  assert.equal(pass.backgroundColor, 'rgb(244, 179, 198)');   // "Women's" in the title
});

test('pass: wrong, tampered, expired, someone-else-signed and unknown links all get the same plain 403 page', async () => {
  resetSharedForTests();
  const o = mkOverrides();
  const entry = await entryWith(o);
  const q = await goodLink(o, entry);
  const cases = {
    'no query': {},
    'bad signature': { ...q, sig: '0'.repeat(64) },
    'tampered id': { ...q, id: '00000000-0000-4000-8000-0000000000ee' },
    'tampered expiry': { ...q, exp: String(Number(q.exp) + 1) },
    'expired': { ...q, exp: String(Math.floor(NOW / 1000) - 5), sig: signPassLink({ id: entry.id, exp: String(Math.floor(NOW / 1000) - 5), secret: WALLET_ENV.WALLET_LINK_SECRET }) },
    'signed with another secret': { ...q, sig: signPassLink({ id: entry.id, exp: q.exp, secret: 'x'.repeat(40) }) },
    'unknown entry, validly signed': { id: '00000000-0000-4000-8000-0000000000dd', exp: q.exp, sig: signPassLink({ id: '00000000-0000-4000-8000-0000000000dd', exp: q.exp, secret: WALLET_ENV.WALLET_LINK_SECRET }) },
  };
  let first = null;
  for (const [name, query] of Object.entries(cases)) {
    const r = await call('pass', { method: 'GET', query, overrides: o });
    assert.equal(r.code, 403, name);
    assert.match(r.headers['Content-Type'], /^text\/html/);
    assert.ok(!r.headers['Content-Type'].includes('pkpass'));
    assert.ok(!/signature|secret|expired|tamper|entry|paid|refund|not found/i.test(r.body.replace(/Open your entry in the SW Bowls app[^<]*/, '')), `${name}: no details`);
    first = first || r.body;
    assert.equal(r.body, first, `${name}: same page every time`);
  }
});

test('pass: a link made while paid stops working if the entry is refunded or not paid at download time', async () => {
  resetSharedForTests();
  const o = mkOverrides();
  const entry = await entryWith(o, { status: 'paid' });
  const q = await goodLink(o, entry);
  assert.equal((await call('pass', { method: 'GET', query: q, overrides: o })).code, 200);
  await o.store.transitionEntry(entry.id, ['paid'], { status: 'refunded', refundedAt: '2027-05-02T00:00:00Z' });
  const after = await call('pass', { method: 'GET', query: q, overrides: o });
  assert.equal(after.code, 403, 'refunded');
  // a validly signed link for an entry that was never paid
  resetSharedForTests();
  const o2 = mkOverrides();
  const pending = await entryWith(o2, { status: 'pending' });
  const exp = String(Math.floor(NOW / 1000) + 600);
  const sig = signPassLink({ id: pending.id, exp, secret: WALLET_ENV.WALLET_LINK_SECRET });
  assert.equal((await call('pass', { method: 'GET', query: { id: pending.id, exp, sig }, overrides: o2 })).code, 403, 'unpaid');
});

test('pass: a broken certificate answers a plain page with no details', async () => {
  resetSharedForTests(); resetWalletCacheForTests();
  const o = mkOverrides();
  const entry = await entryWith(o);
  const q = await goodLink(o, entry);
  const env = { ...ENV_ON, WALLET_PASS_KEY_PEM_BASE64: Buffer.from('this is not a key').toString('base64') };
  const r = await call('pass', { method: 'GET', query: q, env, overrides: o });
  assert.equal(r.code, 503);
  assert.ok(!/pem|forge|asn1|certificate|key/i.test(r.body));
  resetWalletCacheForTests();
});

test('the router lists the two wallet actions and still counts as ONE function file under api/entries', () => {
  assert.ok(ACTIONS.includes('pass-link') && ACTIONS.includes('pass'));
  const files = fs.readdirSync(path.join(ROOT, 'api', 'entries')).filter((f) => f !== '_lib');
  assert.deepEqual(files, ['[action].js']);
  const found = [];
  (function walk(dir) {
    for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
      if (f.name.startsWith('_')) continue;
      const p = path.join(dir, f.name);
      if (f.isDirectory()) walk(p); else if (/\.(js|mjs|ts)$/.test(f.name)) found.push(path.relative(ROOT, p));
    }
  })(path.join(ROOT, 'api'));
  assert.ok(found.length <= 12, `${found.length} functions: ${found.join(', ')}`);
  assert.ok(!found.some((f) => /wallet|pass/i.test(f)), 'no separate wallet function file');
});

// ================================================================ signing
test('the .pkpass is a zip with pass.json, manifest.json, signature and the images; the hashes match and the signature verifies', () => {
  resetWalletCacheForTests();
  const credentials = loadCredentials({ cert: WALLET_ENV.WALLET_PASS_CERT_PEM_BASE64, key: WALLET_ENV.WALLET_PASS_KEY_PEM_BASE64, wwdr: WALLET_ENV.WALLET_WWDR_PEM_BASE64 });
  const zip = buildPkpass({ passJson: buildPassJson({ entry: ENTRY, event: EVENT }), credentials });
  assert.equal(zip.readUInt32LE(0), 0x04034b50, 'starts like a zip file');
  const files = unzip(zip);
  for (const need of ['pass.json', 'manifest.json', 'signature', 'icon.png', 'icon@2x.png', 'icon@3x.png', 'logo.png', 'logo@2x.png']) assert.ok(files[need], need);

  // manifest: the SHA-1 of every other file, and nothing missing
  const manifest = JSON.parse(files['manifest.json'].toString());
  assert.deepEqual(Object.keys(manifest).sort(), Object.keys(files).filter((n) => n !== 'manifest.json' && n !== 'signature').sort());
  for (const [name, hash] of Object.entries(manifest)) assert.equal(crypto.createHash('sha1').update(files[name]).digest('hex'), hash, name);

  // signature: detached PKCS#7 over manifest.json, signed by the pass certificate, with the WWDR certificate attached
  const p7 = forge.pkcs7.messageFromAsn1(forge.asn1.fromDer(forge.util.createBuffer(files.signature.toString('binary'))));
  const certs = p7.certificates.map((c) => c.subject.getField('CN').value).sort();
  assert.deepEqual(certs, ['Throwaway Pass Certificate', 'Throwaway Test CA']);
  assert.ok(!p7.rawCapture.content, 'detached: the manifest is not inside the signature');
  const attrs = p7.rawCapture.authenticatedAttributes;
  const attr = (oid) => { const a = attrs.find((x) => forge.asn1.derToOid(x.value[0].value) === oid); return a && a.value[1].value[0]; };
  const signedDigest = attr(forge.pki.oids.messageDigest).value;
  assert.equal(Buffer.from(signedDigest, 'binary').toString('hex'), crypto.createHash('sha1').update(files['manifest.json']).digest('hex'), 'the signed digest is the manifest');
  assert.ok(attr(forge.pki.oids.signingTime), 'has a signing time (Wallet requires it)');
  const toBeSigned = forge.asn1.toDer(forge.asn1.create(forge.asn1.Class.UNIVERSAL, forge.asn1.Type.SET, true, attrs)).getBytes();
  const md = forge.md.sha1.create(); md.update(toBeSigned);
  const signer = p7.certificates.find((c) => c.subject.getField('CN').value === 'Throwaway Pass Certificate');
  assert.equal(signer.publicKey.verify(md.digest().getBytes(), p7.rawCapture.signature), true, 'the signature verifies with the pass certificate');
  // and with someone else's key it does not
  const md2 = forge.md.sha1.create(); md2.update(toBeSigned);
  const wrongKey = p7.certificates.find((c) => c.subject.getField('CN').value === 'Throwaway Test CA').publicKey;
  const wrong = (() => { try { return wrongKey.verify(md2.digest().getBytes(), p7.rawCapture.signature); } catch { return false; } })();
  assert.equal(wrong, false);

  // pass.json inside is the one we built
  assert.deepEqual(JSON.parse(files['pass.json'].toString()), buildPassJson({ entry: ENTRY, event: EVENT }));
});

test('the zip writer round-trips bytes', () => {
  const a = crypto.randomBytes(5000), b = Buffer.from('hello');
  const out = unzip(zipStore({ 'a.bin': a, 'b.txt': b }));
  assert.ok(out['a.bin'].equals(a) && out['b.txt'].equals(b));
});

test('the signing code reads certificates only from the WALLET_* settings and writes nothing to disk', () => {
  const src = read('api/entries/_lib/wallet.js');
  assert.doesNotMatch(src, /writeFile|appendFile|unlink|rmSync|createWriteStream/);
  assert.doesNotMatch(src, /-----BEGIN [A-Z ]*PRIVATE KEY-----/);
  assert.doesNotMatch(src, /console\./, 'nothing is logged');
  assert.doesNotMatch(src, /p12|pkcs12|passphrase|password|pbkdf|scrypt/i, 'no .p12 and no password-like input anywhere');
  assert.doesNotMatch(src, /createHash\('(?!sha1')/, 'the only hash is the SHA-1 of the pass files that Apple requires');
  for (const name of ['WALLET_PASS_CERT_PEM_BASE64', 'WALLET_PASS_KEY_PEM_BASE64', 'WALLET_WWDR_PEM_BASE64', 'WALLET_PASS_TYPE_ID', 'WALLET_TEAM_ID', 'WALLET_LINK_SECRET']) assert.match(src, new RegExp(name));
  const repo = fs.readdirSync(path.join(ROOT, 'assets', 'wallet'));
  assert.ok(repo.every((f) => /\.png$/.test(f)), 'assets/wallet holds only pictures');
});

// ================================================================ the screen
test('ENTRY_WALLET_ON ships false in app.js, and the screen passes it on to entry.js', () => {
  const app = read('assets/app/app.js');
  assert.match(app, /var ENTRY_WALLET_ON = false;/);
  assert.match(app, /walletOn: ENTRY_WALLET_ON/);
  const entryJs = read('assets/app/entry.js');
  assert.match(entryJs, /host\.walletOn === true/);
  assert.match(entryJs, /Add to Apple Wallet/);
  assert.match(entryJs, /official .*Add to Apple Wallet.* badge artwork/s);
  assert.match(entryJs, /TODO before public release/);
});

test('the iPhone guard: iPhone, iPad and Safari on a Mac may add a pass; Android, Windows and other Mac browsers may not', () => {
  const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
  const IPHONE_APP = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148';
  const IPAD_AS_MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15';
  const MAC_CHROME = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
  const ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36';
  const WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36 Edg/126.0.0.0';
  assert.equal(Logic.walletSupported(IPHONE), true);
  assert.equal(Logic.walletSupported(IPHONE_APP), true, 'the store app on an iPhone');
  assert.equal(Logic.walletSupported('Mozilla/5.0 (iPad; CPU OS 17_5 like Mac OS X) AppleWebKit/605.1.15'), true);
  assert.equal(Logic.walletSupported(IPAD_AS_MAC), true);
  assert.equal(Logic.walletSupported(MAC_CHROME), false);
  assert.equal(Logic.walletSupported(ANDROID), false);
  assert.equal(Logic.walletSupported(WINDOWS), false);
  assert.equal(Logic.walletSupported(''), false);
  assert.equal(Logic.walletSupported(undefined), false);
});

test('the button shows only with the flag on, a supporting device and a paid or received entry', () => {
  const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148';
  const paid = { status: 'paid' }, received = { status: 'received' };
  assert.equal(Logic.walletButtonShown(true, IPHONE, paid), true);
  assert.equal(Logic.walletButtonShown(true, IPHONE, received), true);
  assert.equal(Logic.walletButtonShown(false, IPHONE, paid), false, 'flag off');
  assert.equal(Logic.walletButtonShown(undefined, IPHONE, paid), false);
  assert.equal(Logic.walletButtonShown(true, 'Android', paid), false, 'not an Apple device');
  for (const status of ['pending', 'refunded']) assert.equal(Logic.walletButtonShown(true, IPHONE, { status }), false, status);
  assert.equal(Logic.walletButtonShown(true, IPHONE, null), false);
});

test('only our own pass address is opened', () => {
  assert.equal(Logic.isPassUrl('https://swlawnbowls-website.vercel.app/api/entries/pass?id=x&exp=1&sig=y'), true);
  for (const bad of ['http://example.test/api/entries/pass?id=x', 'https://example.test/other', 'javascript:alert(1)', 'https://u:p@example.test/api/entries/pass', '', null]) assert.equal(Logic.isPassUrl(bad), false, String(bad));
});

test('the pass pictures are built into the code, match the files in assets/wallet, and wallet.js never uses import.meta', async () => {
  const { PASS_IMAGES_BASE64 } = await import('../api/entries/_lib/wallet-images.js');
  const names = ['icon.png', 'icon@2x.png', 'icon@3x.png', 'logo.png', 'logo@2x.png', 'logo@3x.png'];
  assert.deepEqual(Object.keys(PASS_IMAGES_BASE64).sort(), names.slice().sort());
  for (const n of names) {
    assert.ok(Buffer.from(PASS_IMAGES_BASE64[n], 'base64').equals(fs.readFileSync(path.join(ROOT, 'assets', 'wallet', n))), n + ' matches its file');
  }
  const code = fs.readFileSync(path.join(ROOT, 'api', 'entries', '_lib', 'wallet.js'), 'utf8').replace(/\/\/.*$/gm, '');
  assert.ok(!/import\.meta/.test(code), 'Vercel cannot build import.meta for these files');
  assert.ok(!/node:fs/.test(code), 'no file reading at run time');
});
