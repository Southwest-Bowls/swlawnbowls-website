// Apple Wallet pass for an entry: builds pass.json, signs the .pkpass, and signs the short download links.
//
// SWITCHED OFF until the Vercel settings below exist (and ENTRIES_IN_APP is on). Without them every wallet call answers
// "not set up" and nothing else in the entry function is affected. See docs/wallet-pass.md.
//
// Settings (names only; the values are secrets that Giulia puts into Vercel herself, never into git):
//   WALLET_PASS_P12_BASE64      the signing certificate and its private key (.p12 file), as base64 text
//   WALLET_PASS_P12_PASSPHRASE  the password of that .p12 file
//   WALLET_WWDR_PEM_BASE64      Apple's public intermediate certificate (WWDR), as base64 text (PEM or DER both work)
//   WALLET_LINK_SECRET          any long random string; signs the 10 minute download links
//   WALLET_PASS_TYPE_ID         optional, default pass.org.swlawnbowls.app.entry (public)
//   WALLET_TEAM_ID              optional, default M2U3QLS444 (public)
//
// Why node-forge and not passkit-generator: a .pkpass is only a zip of pass.json, images, manifest.json (SHA-1 of each
// file) and a detached PKCS#7 signature. passkit-generator does exactly that but also pulls in joi (about 1.9 MB) and
// do-not-zip for it; both of those are small jobs here (a store-only zip writer is about 40 lines). The one thing Node's
// own crypto cannot do is the PKCS#7 signature (CMS signing), and node-forge, which passkit-generator uses for the same
// step, does it. So: one dependency (node-forge, about 1.7 MB, BSD-3-Clause or GPL-2.0, we use it under BSD-3-Clause)
// instead of four, and the signing is a dozen lines we can test with a throwaway certificate.
//
// What goes on the pass: the same facts as the picture badge (tournament, date, venue, players, team number once the
// draw gives it, green, entry reference) and the QR code holds ONLY the entry reference. No money, no payment status,
// no email, no phone of the player. The director's public contact (already on the event page) is on the back.
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import forge from 'node-forge';
import { ServiceError } from './service.js';
import { parseDates } from './store.js';
import { ownEntry } from './inapp.js';
import Logic from '../../../assets/app/entry-logic.js';

export const DEFAULT_PASS_TYPE_ID = 'pass.org.swlawnbowls.app.entry';   // public
export const DEFAULT_TEAM_ID = 'M2U3QLS444';                            // public
export const LINK_SECONDS = 600;                                        // download links last 10 minutes
export const SITE_URL = 'https://www.swlawnbowls.org';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const clean = (s, max) => String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

// ---------- switched on? ----------
// Returns { on: true, ...settings } only when every secret is present; otherwise { on: false }.
export function walletConfig(env = process.env) {
  const get = (k) => String(env[k] ?? '').trim();
  const p12 = get('WALLET_PASS_P12_BASE64');
  const passphrase = String(env.WALLET_PASS_P12_PASSPHRASE ?? '');
  const wwdr = get('WALLET_WWDR_PEM_BASE64');
  const linkSecret = get('WALLET_LINK_SECRET');
  if (!p12 || !passphrase || !wwdr || !linkSecret) return { on: false };
  return {
    on: true, p12, passphrase, wwdr, linkSecret,
    passTypeId: get('WALLET_PASS_TYPE_ID') || DEFAULT_PASS_TYPE_ID,
    teamId: get('WALLET_TEAM_ID') || DEFAULT_TEAM_ID,
  };
}
export function walletSwitchedOn(env = process.env) { return walletConfig(env).on; }

// ---------- colours ----------
function rgbOf(hex) {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) return [185, 178, 184];
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function luminance([r, g, b]) {
  const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}
export function contrastRatio(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}
const css = ([r, g, b]) => `rgb(${r}, ${g}, ${b})`;
// Text colours chosen for contrast with the band colour: dark ink or white, whichever reads better; the small labels are
// the same colour blended a quarter of the way toward the background, still well above the 4.5 to 1 contrast rule.
export function passColours(bandHex) {
  const bg = rgbOf(bandHex), ink = rgbOf('#231120'), white = [255, 255, 255];
  const fg = contrastRatio(ink, bg) >= contrastRatio(white, bg) ? ink : white;
  const label = fg.map((v, i) => Math.round(v * 0.75 + bg[i] * 0.25));
  return { backgroundColor: css(bg), foregroundColor: css(fg), labelColor: css(label), _bg: bg, _fg: fg, _label: label };
}

// Same rule as the app (assets/app/app.js categoryOf): the event's own category, else read from the title.
export function categoryOf(event) {
  if (event && /^(Women's|Men's|Mixed|Open)$/.test(String(event.category || ''))) return event.category;
  const t = `${(event && event.title) || ''} ${(event && event.subtitle) || ''}`.toLowerCase();
  return /women/.test(t) ? "Women's" : /\bmen['’]?s?\b/.test(t) ? "Men's" : /mixed|mix\/match|mix-match/.test(t) ? 'Mixed' : 'Open';
}

// ---------- pass.json ----------
// Pure: the same entry and event always give the same answer. `event` is what the server's events lookup returns
// ({ id, title, subtitle, category, date, venue, greens, contact }).
export function buildPassJson({ entry, event, passTypeId = DEFAULT_PASS_TYPE_ID, teamId = DEFAULT_TEAM_ID }) {
  const ev = { title: event.title, date: event.date, club: { name: event.venue || '' } };
  const model = Logic.badgeModel(entry, ev, categoryOf(event), '');
  const colours = passColours(model.band);
  const dates = parseDates(event.date);
  const contact = event.contact || {};

  const secondary = [{ key: 'date', label: 'DATE', value: model.date || 'See the event page' }];
  if (model.venue) secondary.push({ key: 'venue', label: 'VENUE', value: model.venue });
  const auxiliary = [{ key: 'team', label: 'TEAM NUMBER', value: model.teamNo ? String(model.teamNo) : 'After the draw' }];
  if (model.green) auxiliary.push({ key: 'green', label: 'GREEN', value: String(model.green) });
  else if (Array.isArray(event.greens) && event.greens.length) auxiliary.push({ key: 'green', label: 'GREEN', value: 'No preference' });

  const who = [clean(contact.name, 80), clean(contact.email, 100), clean(contact.phone, 40)].filter(Boolean).join(', ');
  const back = model.players.map((p, i) => ({ key: `player${i + 1}`, label: (p.role || `PLAYER ${i + 1}`).toUpperCase(), value: p.name }));
  back.push({ key: 'ref', label: 'ENTRY REFERENCE', value: model.ref });
  back.push({ key: 'checkin', label: 'AT THE GREEN', value: 'Show this at check-in.' });
  back.push({
    key: 'contact', label: 'QUESTIONS',
    value: (who ? `Tournament director: ${who}. ` : '') + `More about this tournament: ${SITE_URL}/event?id=${encodeURIComponent(event.id || '')}`,
  });
  back.push({ key: 'money', label: 'NOTE', value: 'Money is not shown on this pass.' });

  const pass = {
    formatVersion: 1,
    passTypeIdentifier: passTypeId,
    teamIdentifier: teamId,
    serialNumber: String(entry.id),
    organizationName: 'Southwest Bowls Division',
    description: 'SW Bowls tournament entry',
    logoText: 'SW Bowls',
    backgroundColor: colours.backgroundColor,
    foregroundColor: colours.foregroundColor,
    labelColor: colours.labelColor,
    // The QR code carries the entry reference and nothing else.
    barcodes: [{ format: 'PKBarcodeFormatQR', message: model.ref, messageEncoding: 'iso-8859-1', altText: model.ref }],
    eventTicket: {
      primaryFields: [{ key: 'event', label: 'TOURNAMENT', value: model.fullTitle || model.title }],
      secondaryFields: secondary,
      auxiliaryFields: auxiliary,
      backFields: back,
    },
  };
  // The events list gives dates as text; noon Pacific on the first day keeps the lock-screen reminder on the right day.
  if (dates) pass.relevantDate = `${dates.start}T12:00:00-08:00`;
  return pass;
}

// ---------- the zip (store-only; a .pkpass does not need compression) ----------
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
export function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
// files: { name: Buffer }. Names are plain ASCII; the order is the order of the object.
export function zipStore(files, when = new Date()) {
  const dosTime = (when.getUTCHours() << 11) | (when.getUTCMinutes() << 5) | (when.getUTCSeconds() >> 1);
  const dosDate = (Math.max(0, when.getUTCFullYear() - 1980) << 9) | ((when.getUTCMonth() + 1) << 5) | when.getUTCDate();
  const parts = [], central = [];
  let offset = 0;
  for (const [name, data] of Object.entries(files)) {
    const nm = Buffer.from(name, 'utf8'), crc = crc32(data);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x0800, 6); lh.writeUInt16LE(0, 8);
    lh.writeUInt16LE(dosTime, 10); lh.writeUInt16LE(dosDate, 12); lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(nm.length, 26); lh.writeUInt16LE(0, 28);
    parts.push(lh, nm, data);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0x0800, 8); ch.writeUInt16LE(0, 10);
    ch.writeUInt16LE(dosTime, 12); ch.writeUInt16LE(dosDate, 14); ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(data.length, 20); ch.writeUInt32LE(data.length, 24); ch.writeUInt16LE(nm.length, 28);
    ch.writeUInt32LE(offset, 42);
    central.push(ch, nm);
    offset += 30 + nm.length + data.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 8); end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cd, end]);
}

// ---------- images (small, committed in assets/wallet/) ----------
// One literal path each, so Vercel's file tracing packs them with the function.
export function loadPassImages() {
  const f = (u) => readFileSync(fileURLToPath(u));
  return {
    'icon.png': f(new URL('../../../assets/wallet/icon.png', import.meta.url)),
    'icon@2x.png': f(new URL('../../../assets/wallet/icon@2x.png', import.meta.url)),
    'icon@3x.png': f(new URL('../../../assets/wallet/icon@3x.png', import.meta.url)),
    'logo.png': f(new URL('../../../assets/wallet/logo.png', import.meta.url)),
    'logo@2x.png': f(new URL('../../../assets/wallet/logo@2x.png', import.meta.url)),
    'logo@3x.png': f(new URL('../../../assets/wallet/logo@3x.png', import.meta.url)),
  };
}

// ---------- signing ----------
const sha1hex = (buf) => crypto.createHash('sha1').update(buf).digest('hex');
const binary = (buf) => Buffer.from(buf).toString('binary');

function certFromBytes(bytes) {
  const text = bytes.toString('utf8');
  if (/-----BEGIN CERTIFICATE-----/.test(text)) return forge.pki.certificateFromPem(text);
  return forge.pki.certificateFromAsn1(forge.asn1.fromDer(forge.util.createBuffer(binary(bytes))));
}

// Reads the key and certificate out of the .p12 and Apple's WWDR certificate. Cached per setting values, because opening
// a .p12 is slow and the same few settings are used for every pass.
let credCache = null;
export function loadCredentials({ p12, passphrase, wwdr }) {
  const k = crypto.createHash('sha256').update(`${p12}\n${passphrase}\n${wwdr}`).digest('hex');
  if (credCache && credCache.k === k) return credCache.v;
  const der = forge.asn1.fromDer(forge.util.createBuffer(binary(Buffer.from(p12, 'base64'))));
  const store = forge.pkcs12.pkcs12FromAsn1(der, false, passphrase);
  const keyBag = [forge.pki.oids.pkcs8ShroudedKeyBag, forge.pki.oids.keyBag]
    .map((t) => (store.getBags({ bagType: t })[t] || [])[0]).find(Boolean);
  const certs = (store.getBags({ bagType: forge.pki.oids.certBag })[forge.pki.oids.certBag] || []).map((b) => b.cert).filter(Boolean);
  if (!keyBag || !keyBag.key) throw new Error('no key in the p12');
  const key = keyBag.key;
  // The p12 can hold several certificates (Keychain adds the chain); ours is the one that matches the key.
  const cert = certs.find((c) => c.publicKey && c.publicKey.n && key.n && c.publicKey.n.compareTo(key.n) === 0);
  if (!cert) throw new Error('no matching certificate in the p12');
  const v = { key, cert, wwdr: certFromBytes(Buffer.from(wwdr, 'base64')) };
  credCache = { k, v };
  return v;
}
export function resetWalletCacheForTests() { credCache = null; }

// manifest.json: the SHA-1 of every file. signature: a detached PKCS#7 signature of the manifest, signed with the pass
// certificate, carrying Apple's WWDR certificate and a signing time (Wallet requires it).
export function signManifest(manifest, { key, cert, wwdr }) {
  const p7 = forge.pkcs7.createSignedData();
  p7.content = forge.util.createBuffer(binary(manifest));
  p7.addCertificate(wwdr);
  p7.addCertificate(cert);
  p7.addSigner({
    key, certificate: cert, digestAlgorithm: forge.pki.oids.sha1,
    authenticatedAttributes: [
      { type: forge.pki.oids.contentType, value: forge.pki.oids.data },
      { type: forge.pki.oids.messageDigest },
      { type: forge.pki.oids.signingTime, value: new Date() },
    ],
  });
  p7.sign({ detached: true });
  return Buffer.from(forge.asn1.toDer(p7.toAsn1()).getBytes(), 'binary');
}

// The finished .pkpass file as bytes.
export function buildPkpass({ passJson, images = loadPassImages(), credentials }) {
  const files = { 'pass.json': Buffer.from(JSON.stringify(passJson)) };
  for (const [name, data] of Object.entries(images)) files[name] = data;
  const manifestObj = {};
  for (const [name, data] of Object.entries(files)) manifestObj[name] = sha1hex(data);
  const manifest = Buffer.from(JSON.stringify(manifestObj));
  files['manifest.json'] = manifest;
  files.signature = signManifest(manifest, credentials);
  return zipStore(files);
}

// ---------- signed download links ----------
const sigOf = (id, exp, secret) => crypto.createHmac('sha256', secret).update(`${id}.${exp}`).digest('hex');
export function signPassLink({ id, exp, secret }) { return sigOf(id, exp, secret); }

// true only for a link we signed, for this entry, that has not run out. The compare takes the same time wherever it differs.
export function verifyPassLink({ id, exp, sig, secret, nowSec = Math.floor(Date.now() / 1000) }) {
  if (!secret || !UUID_RE.test(String(id || ''))) return false;
  if (!/^[0-9]{1,12}$/.test(String(exp || '')) || !/^[0-9a-f]{64}$/.test(String(sig || ''))) return false;
  const want = Buffer.from(sigOf(id, String(exp), secret), 'hex'), got = Buffer.from(String(sig), 'hex');
  if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) return false;
  const e = Number(exp);
  return e > nowSec && e <= nowSec + 3600;
}

// ---------- the two actions ----------
const walletOffError = () => new ServiceError(503, 'wallet_off', 'Apple Wallet is not set up yet');

// POST pass-link: the signed-in owner of a paid or received entry gets a 10 minute address that downloads the pass.
export async function createPassLink(deps, user, body, cfg) {
  if (!cfg.on) throw walletOffError();
  if (deps.rateLimiter) {
    const r = deps.rateLimiter.hit(`pass:${user.id}`);
    if (!r.ok) { const e = new ServiceError(429, 'rate_limited', 'Too many tries. Please wait a few minutes'); e.retryAfterSec = r.retryAfterSec; throw e; }
  }
  const entry = await ownEntry(deps, user, body && body.entryId);
  if (!Logic.badgeAvailable(entry)) throw new ServiceError(409, 'pass_not_ready', 'Your pass is ready once your payment is in');
  const exp = String(Math.floor(deps.now() / 1000) + LINK_SECONDS);
  const sig = sigOf(entry.id, exp, cfg.linkSecret);
  return { url: `${deps.publicUrl}/api/entries/pass?id=${entry.id}&exp=${exp}&sig=${sig}` };
}

// GET pass: no sign-in (a phone's browser opens it); the signature is the proof. Returns { file, name } or null for "not allowed".
export async function loadPass(deps, query, cfg) {
  const q = query || {};
  const id = String(Array.isArray(q.id) ? q.id[0] : q.id || ''), exp = String(Array.isArray(q.exp) ? q.exp[0] : q.exp || ''), sig = String(Array.isArray(q.sig) ? q.sig[0] : q.sig || '');
  if (!verifyPassLink({ id, exp, sig, secret: cfg.linkSecret, nowSec: Math.floor(deps.now() / 1000) })) return null;
  const entry = await deps.store.getEntry(id);
  if (!entry || !Logic.badgeAvailable(entry)) return null;   // paid or received, and not refunded, checked again now
  const event = await deps.events.getEvent(entry.eventId);
  if (!event) return null;
  let file;
  try {
    const credentials = loadCredentials(cfg);
    file = buildPkpass({ passJson: buildPassJson({ entry, event, passTypeId: cfg.passTypeId, teamId: cfg.teamId }), credentials });
  } catch {
    throw new ServiceError(503, 'wallet_unavailable', 'Apple Wallet is not working right now');   // no details
  }
  return { file, name: `swd-entry-${String(entry.ref).toLowerCase().replace(/[^a-z0-9]/g, '')}.pkpass` };
}
