/* ============================================================
   event-editor-logic.js - the rules for "directors edit their own
   tournament", kept apart from the screens so they can be tested
   on their own (tests/event-editor-logic.test.js, run with `npm test`).

   Used only when the event-editor flag is on (EDIT_ON in app.js and
   OVERRIDES_ON in event.html; both are false until Giulia switches
   them on). Available as window.SWDEventEdit in the browser and through
   require() in tests. Plain functions: no page, and the only network
   call is fetchOverrides().

   The idea: events-data.json stays the base. A director's changes are
   kept in the database (table event_overrides, SQL 0021) as a short list
   of changed fields per tournament. At startup the app lays those
   changes over events-data.json. If the database does not answer, the
   app simply shows events-data.json, as it did before.

   The limits below are the same as the database checks in
   member-platform/supabase/0021_event_editor.sql. A test runs the same
   cases against both so they cannot drift apart.
   ============================================================ */
(function (root) {
  'use strict';

  // The only fields a director can change. Anything else in a row is ignored by the app and refused by the database.
  var WHITELIST = ['title', 'subtitle', 'date', 'time', 'format', 'formatDetails', 'fee', 'deadline', 'entriesStatus',
    'contact', 'rules', 'schedule', 'club', 'flyerUrl', 'alert', 'alertLabel'];
  var FORMATS = ['singles', 'pairs', 'triples', 'fours', 'rinks'];
  var FORMAT_LABEL = { singles: 'Singles', pairs: 'Pairs', triples: 'Triples', fours: 'Fours', rinks: 'Rinks' };
  var STATUSES = ['open', 'closed', 'auto'];   // auto = follow the deadline, as before
  var TEXT_LIMITS = {   // [shortest, longest]
    title: [3, 120], subtitle: [0, 160], date: [0, 120], time: [0, 120], formatDetails: [0, 600], fee: [0, 120],
    deadline: [0, 160], alert: [0, 300], alertLabel: [0, 40]
  };
  var NICE = {
    title: 'Name of the tournament', subtitle: 'Short line under the name', date: 'Date', time: 'Time', format: 'Kind of game',
    formatDetails: 'Game details', fee: 'Entry fee', deadline: 'Entry deadline', entriesStatus: 'Entries', contact: 'Contact',
    rules: 'Rules', schedule: 'Schedule', club: 'Club', flyerUrl: 'Flyer link', alert: 'Notice text', alertLabel: 'Notice title',
    'contact.name': 'Contact name', 'contact.phone': 'Contact phone', 'contact.email': 'Contact email', 'contact.mailTo': 'Mail entries to',
    'contact.payableTo': 'Checks payable to', 'club.name': 'Club name', 'club.address': 'Club address', 'club.phone': 'Club phone', 'club.mapUrl': 'Map link'
  };
  var CONTACT_KEYS = ['name', 'phone', 'email', 'mailTo', 'payableTo'];
  var CLUB_KEYS = ['name', 'address', 'phone', 'mapUrl'];
  var CONTACT_LIMIT = { name: 80, phone: 30, email: 120, mailTo: 200, payableTo: 80 };
  var CLUB_LIMIT = { name: 100, address: 200, phone: 30, mapUrl: 500 };
  var MAX_RULES = 40, RULE_MAX = 400, MAX_SCHEDULE = 30, SCHEDULE_MAX = 200;

  var ID_RE = /^[a-z0-9-]{3,80}$/;
  var BAD_CHARS = /[<>\u0000-\u001f\u007f]/;       // angle brackets and control characters (new lines are split before this check)
  var PHONE_RE = /^[0-9+().,x \/-]{0,30}$/;
  var EMAIL_RE = /^[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+$/;
  // Flyer links: https only, and only from places the Division already uses. (A later file upload adds its own address.)
  var FLYER_RE = /^https:\/\/(drive\.google\.com|docs\.google\.com|www\.swlawnbowls\.org|swlawnbowls\.org|swlawnbowls-website\.vercel\.app|static1\.squarespace\.com)\/[^\s<>"'\\]+$/;
  var MAP_RE = /^https:\/\/(www\.google\.com\/maps|maps\.google\.com|maps\.app\.goo\.gl|goo\.gl\/maps)\/[^\s<>"'\\]*$/;

  function isStr(v) { return typeof v === 'string'; }
  function isObj(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }
  function oneLine(s) { return String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); }
  function isValidId(id) { return isStr(id) && ID_RE.test(id); }

  // ---------- flyer links -------------------------------------------------------------------------------------
  // Turns what a director pastes into the link the app can show, and says in plain words if it cannot be used.
  function checkFlyerUrl(raw) {
    var u = oneLine(raw);
    if (!u) return { ok: true, url: '', type: '' };
    if (/^http:\/\//i.test(u)) u = 'https://' + u.slice(7);
    if (!/^https:\/\//i.test(u)) return { ok: false, error: 'The flyer link must start with https://' };
    var m;
    if ((m = /^https:\/\/drive\.google\.com\/(?:file\/d\/|open\?id=)([A-Za-z0-9_-]{10,})/i.exec(u))) u = 'https://drive.google.com/file/d/' + m[1] + '/preview';
    else if ((m = /^https:\/\/docs\.google\.com\/document\/d\/([A-Za-z0-9_-]{10,})\/(?:edit|view|preview)(?:[?#].*)?$/i.exec(u))) u = 'https://docs.google.com/document/d/' + m[1] + '/preview';
    if (u.length > 500 || !FLYER_RE.test(u)) return { ok: false, error: 'That link is not from a place we can show. Use a link from Google Drive, Google Docs or the Division website.' };
    return { ok: true, url: u, type: flyerType(u) };
  }
  function flyerType(u) {
    if (/\.(jpe?g|png|webp|gif)(\?|$)/i.test(u)) return 'image';
    if (/^https:\/\/(drive|docs)\.google\.com\//i.test(u) && !/(export\?format=pdf|\.pdf($|\?))/i.test(u)) return 'gdoc';
    return 'pdf';
  }
  function flyerObject(u) { return { externalUrl: u, localPath: '', type: u ? flyerType(u) : '' }; }
  // The flyer link an event shows today (the app prefers a file kept on this website)
  function flyerLinkOf(e) { var f = e && e.flyer || {}; return f.localPath || f.externalUrl || ''; }

  // ---------- checking what a director typed ------------------------------------------------------------------
  // fields: only the things that changed (or all of them, for a new tournament). Returns { ok, errors, clean }.
  // errors is { 'fee': 'plain sentence' }, clean holds the tidied values that are fine to store.
  function validateFields(fields, opts) {
    var isNew = !!(opts && opts.isNew), errors = Object.create(null), clean = {};   // errors has no prototype, so a key such as __proto__ is recorded like any other
    if (!isObj(fields)) return { ok: false, errors: { _all: 'Nothing to save.' }, clean: {} };
    Object.keys(fields).forEach(function (k) {
      if (WHITELIST.indexOf(k) < 0) errors[k] = 'This box cannot be changed here.';
    });
    function text(key, label, v, lo, hi) {
      var s = oneLine(v);
      if (BAD_CHARS.test(String(v == null ? '' : v).replace(/[\r\n\t]/g, ' '))) { errors[key] = label + ': please take out the < and > signs.'; return null; }
      if (s.length < lo || s.length > hi) {
        errors[key] = lo > 0 ? label + ': please use between ' + lo + ' and ' + hi + ' letters.' : label + ': please keep it under ' + (hi + 1) + ' letters (now ' + s.length + ').';
        return null;
      }
      return s;
    }
    Object.keys(TEXT_LIMITS).forEach(function (k) {
      if (!(k in fields)) return;
      if (!isStr(fields[k])) { errors[k] = NICE[k] + ': please type words.'; return; }
      var s = text(k, NICE[k], fields[k], TEXT_LIMITS[k][0], TEXT_LIMITS[k][1]);
      if (s !== null) clean[k] = s;
    });
    if ('format' in fields) {
      var f = oneLine(fields.format).toLowerCase();
      if (f === '' || FORMATS.indexOf(f) >= 0) clean.format = f; else errors.format = 'Kind of game: please pick one from the list.';
    }
    if ('entriesStatus' in fields) {
      if (STATUSES.indexOf(fields.entriesStatus) >= 0) clean.entriesStatus = fields.entriesStatus;
      else errors.entriesStatus = 'Entries: please pick open, closed or automatic.';
    }
    if ('flyerUrl' in fields) {
      var fl = checkFlyerUrl(fields.flyerUrl);
      if (fl.ok) clean.flyerUrl = fl.url; else errors.flyerUrl = fl.error;
    }
    function nested(key, allowed, limits) {
      if (!(key in fields)) return;
      var v = fields[key];
      if (!isObj(v)) { errors[key] = NICE[key] + ': nothing to save.'; return; }
      var out = {};
      Object.keys(v).forEach(function (k) {
        var path = key + '.' + k;
        if (allowed.indexOf(k) < 0) { errors[path] = 'This box cannot be changed here.'; return; }
        if (!isStr(v[k])) { errors[path] = NICE[path] + ': please type words.'; return; }
        var s = text(path, NICE[path], v[k], 0, limits[k]);
        if (s === null) return;
        if (k === 'phone' && !PHONE_RE.test(s)) { errors[path] = NICE[path] + ': use numbers, for example 714-555-0100.'; return; }
        if (k === 'email' && s && !EMAIL_RE.test(s)) { errors[path] = NICE[path] + ': that does not look like an email address.'; return; }
        if (k === 'mapUrl' && s && !MAP_RE.test(s)) { errors[path] = NICE[path] + ': that is not a Google Maps link.'; return; }
        out[k] = s;
      });
      clean[key] = out;
    }
    nested('contact', CONTACT_KEYS, CONTACT_LIMIT);
    nested('club', CLUB_KEYS, CLUB_LIMIT);
    function list(key, max, itemMax, label) {
      if (!(key in fields)) return;
      var v = fields[key];
      if (!Array.isArray(v)) { errors[key] = label + ': nothing to save.'; return; }
      var out = [], bad = false;
      v.forEach(function (item, i) {
        if (bad) return;
        if (!isStr(item)) { errors[key] = label + ': line ' + (i + 1) + ' is not text.'; bad = true; return; }
        var s = oneLine(item);
        if (!s) return;   // blank lines are dropped
        if (BAD_CHARS.test(item.replace(/[\r\n\t]/g, ' '))) { errors[key] = label + ': line ' + (i + 1) + ' has a < or > sign. Please take it out.'; bad = true; return; }
        if (s.length > itemMax) { errors[key] = label + ': line ' + (i + 1) + ' is too long (' + s.length + ' letters, the limit is ' + itemMax + '). Split it in two.'; bad = true; return; }
        out.push(s);
      });
      if (!bad && out.length > max) { errors[key] = label + ': please keep it to ' + max + ' lines (now ' + out.length + ').'; bad = true; }
      if (!bad) clean[key] = out;
    }
    list('rules', MAX_RULES, RULE_MAX, 'Rules');
    list('schedule', MAX_SCHEDULE, SCHEDULE_MAX, 'Schedule');
    if (isNew && !('title' in errors) && !clean.title) errors.title = 'Name of the tournament: please type a name.';
    return { ok: Object.keys(errors).length === 0, errors: errors, clean: clean };
  }
  // Same rules, but anything that fails is dropped instead of refusing the row. Used when reading rows from the database,
  // so one bad value can never break the page.
  function sanitizeFields(fields, isNew) {
    if (!isObj(fields)) return {};
    var out = {};
    WHITELIST.forEach(function (k) {
      if (!(k in fields)) return;
      var one = {}; one[k] = fields[k];
      var v = validateFields(one, { isNew: false });
      if (v.ok && k in v.clean) out[k] = v.clean[k];
      else if (isObj(fields[k]) && (k === 'contact' || k === 'club')) {   // keep the good boxes of a partly bad group
        var good = {};
        Object.keys(fields[k]).forEach(function (s) { var g = {}; g[s] = fields[k][s]; var w = {}; w[k] = g; var r = validateFields(w); if (r.ok && r.clean[k] && s in r.clean[k]) good[s] = r.clean[k][s]; });
        if (Object.keys(good).length) out[k] = good;
      }
    });
    return out;
  }

  // ---------- laying the changes over events-data.json ----------------------------------------------------------
  function skeletonEvent(id) {
    return { id: id, title: '', subtitle: '', date: '', time: '', fee: '', deadline: '', format: '', formatDetails: '',
      club: { name: '', address: '', mapUrl: '' }, contact: { name: '', mailTo: '', phone: '', email: '' },
      flyer: { externalUrl: '', localPath: '', type: '' }, cops: { externalUrl: '', localPath: '' },
      entries: { pubUrl: '', height: 400 }, liveScoring: { pubUrl: '', height: 1800 }, paypal: { system: 'none' },
      livestreamNotice: '', noviceDefinition: '', rules: [], schedule: [] };
  }
  function applyFields(e, f) {
    var out = Object.assign({}, e);
    Object.keys(f).forEach(function (k) {
      var v = f[k];
      if (k === 'contact' || k === 'club') out[k] = Object.assign({}, e[k], v);
      else if (k === 'rules' || k === 'schedule') out[k] = v.slice();
      else if (k === 'flyerUrl') out.flyer = flyerObject(v);
      else if (k === 'entriesStatus') { if (v === 'auto') delete out.entriesStatus; else out.entriesStatus = v; }
      else out[k] = v;
    });
    return out;
  }
  function goodRow(r) { return isObj(r) && isValidId(r.event_id) && isObj(r.fields); }
  // data: the parsed events-data.json. rows: what the database returned (or null). Returns new data, never changes the input.
  // Hidden drafts are left out unless opts.includeHidden is true (the editor itself).
  function mergeOverrides(data, rows, opts) {
    if (!isObj(data) || !Array.isArray(data.events) || !Array.isArray(rows) || !rows.length) return data;
    var includeHidden = !!(opts && opts.includeHidden), byId = {}, baseIds = {};
    data.events.forEach(function (e) { if (e && e.id) baseIds[e.id] = true; });
    rows.slice(0, 500).forEach(function (r) { if (goodRow(r)) byId[r.event_id] = r; });
    var events = data.events.map(function (e) {
      var r = e && byId[e.id];
      if (!r || r.is_new === true) return e;   // a "new" row never changes an event that already exists in the file
      return applyFields(e, sanitizeFields(r.fields));
    });
    Object.keys(byId).forEach(function (id) {
      var r = byId[id];
      if (r.is_new !== true || baseIds[id] || (r.hidden === true && !includeHidden)) return;
      var f = sanitizeFields(r.fields);
      if (!f.title) return;   // a new tournament without a usable name is not shown
      events.push(applyFields(skeletonEvent(id), f));
    });
    return Object.assign({}, data, { events: events });
  }
  var COLUMNS = 'event_id,is_new,hidden,copied_from,fields,updated_at,updated_by';
  // Reads the changes, waiting at most `ms`. Resolves with the rows, or null when the table is missing, empty of meaning,
  // or the network fails: callers then use events-data.json as it is.
  function fetchOverrides(fetchFn, apiUrl, key, ms, token) {
    var ctl = typeof AbortController !== 'undefined' ? new AbortController() : null, timer = ctl ? setTimeout(function () { ctl.abort(); }, ms || 3500) : 0;
    var headers = { apikey: key }; if (token) headers.authorization = 'Bearer ' + token;
    var req;
    try { req = fetchFn(apiUrl + '/rest/v1/event_overrides?select=' + COLUMNS + '&order=event_id', { headers: headers, signal: ctl ? ctl.signal : undefined }); }
    catch (e) { clearTimeout(timer); return Promise.resolve(null); }
    return req.then(function (r) { clearTimeout(timer); return r && r.ok ? r.json() : null; })
      .then(function (rows) { return Array.isArray(rows) ? rows : null; }, function () { clearTimeout(timer); return null; });
  }

  // ---------- from one event to a form, and back ----------------------------------------------------------------
  // What the form shows for an event (merged values)
  function formValues(e) {
    var c = e.contact || {}, cl = e.club || {};
    return {
      title: e.title || '', subtitle: e.subtitle || '', date: e.date || '', time: e.time || '', format: e.format || '',
      formatDetails: e.formatDetails || '', fee: e.fee || '', deadline: e.deadline || '',
      entriesStatus: e.entriesStatus === 'open' || e.entriesStatus === 'closed' ? e.entriesStatus : 'auto',
      contact: { name: c.name || '', phone: c.phone || '', email: c.email || '', mailTo: c.mailTo || '', payableTo: c.payableTo || '' },
      club: { name: cl.name || '', address: cl.address || '', phone: cl.phone || '', mapUrl: cl.mapUrl || '' },
      rules: (e.rules || []).slice(), schedule: (e.schedule || []).slice(),
      flyerUrl: flyerLinkOf(e), alert: e.alert || '', alertLabel: e.alertLabel || ''
    };
  }
  function sameVal(a, b) { return JSON.stringify(a) === JSON.stringify(b); }
  // Only what differs from the original event in events-data.json, so "Revert" and "change it back" both just work.
  function diffFromBase(base, form) {
    var b = formValues(base), out = {};
    WHITELIST.forEach(function (k) {
      if (!(k in form)) return;
      if (k === 'contact' || k === 'club') {
        var part = {};
        Object.keys(form[k]).forEach(function (s) { if (!sameVal(oneLine(form[k][s]), oneLine(b[k][s]))) part[s] = form[k][s]; });
        if (Object.keys(part).length) out[k] = part;
      } else if (k === 'rules' || k === 'schedule') {
        var mine = form[k].map(oneLine).filter(Boolean);
        if (!sameVal(mine, b[k].map(oneLine).filter(Boolean))) out[k] = form[k];
      } else if (!sameVal(oneLine(form[k]), oneLine(b[k]))) out[k] = form[k];
    });
    return out;
  }

  // ---------- a new year, as a copy ----------------------------------------------------------------------------------
  function eventYear(e) {
    var id = (e && e.id) || '', m = /-(20\d\d)$/.exec(id);
    if (m) return +m[1];
    m = /\b(20\d\d)\b/.exec((e && e.title) || '') || /\b(20\d\d)\b/.exec((e && e.date) || '');
    return m ? +m[1] : 0;
  }
  function yearOfId(id) { var m = /-(20\d\d)$/.exec(id || ''); return m ? +m[1] : 0; }
  function baseOfId(id) { return String(id || '').replace(/-?20\d\d$/, '').replace(/-+$/, ''); }
  function idForYear(srcId, year) { var b = baseOfId(srcId); return (b ? b + '-' : 'tournament-') + year; }
  function swapYear(s, from, to) { return from ? String(s || '').replace(new RegExp('\\b' + from + '\\b', 'g'), String(to)) : String(s || ''); }
  // Everything that stays the same year to year is copied. Everything that belongs to one year is left empty:
  // the date, the deadline, the flyer, the notice, and whether entries are open. Entries start closed.
  // (Payment buttons, entry lists and draw sheets are not part of the editor, so they are never copied either.)
  function copyForNextYear(src, year) {
    var old = eventYear(src), v = formValues(src);
    var fields = {
      title: swapYear(v.title, old, year), subtitle: swapYear(v.subtitle, old, year), date: '', time: v.time, format: FORMATS.indexOf(v.format) >= 0 ? v.format : '',
      formatDetails: v.formatDetails, fee: v.fee, deadline: '', entriesStatus: 'closed',
      contact: v.contact, club: v.club, rules: v.rules, schedule: v.schedule, flyerUrl: '', alert: '', alertLabel: ''
    };
    return { id: idForYear(src.id, year), copiedFrom: src.id, year: year, oldYear: old, fields: fields };
  }
  // Lines that still mention last year, so the director checks them (they are copied word for word)
  function staleYearLines(lines, oldYear) {
    if (!oldYear) return [];
    var re = new RegExp('\\b' + oldYear + '\\b'), out = [];
    (lines || []).forEach(function (l, i) { if (re.test(l)) out.push(i); });
    return out;
  }

  // ---------- small helpers for the form ---------------------------------------------------------------------------
  var DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  var MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  // "2027-05-01" -> "Saturday, May 1, 2027" (works from the numbers, so the phone's time zone cannot move the day)
  function longDate(iso, withDay) {
    var m = /^(20\d\d)-(\d\d)-(\d\d)$/.exec(iso || ''); if (!m) return '';
    var d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
    if (d.getUTCMonth() !== +m[2] - 1) return '';
    return (withDay === false ? '' : DAYS[d.getUTCDay()] + ', ') + MONTHS[+m[2] - 1] + ' ' + (+m[3]) + ', ' + m[1];
  }
  function deadlineText(iso) { var t = longDate(iso, false); return t ? 'Entry deadline: ' + t : ''; }
  function mapLinkFor(name, address) {
    var q = oneLine([name, address].filter(Boolean).join(' '));
    var u = q ? 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(q).replace(/[!'()*]/g, function (c) { return '%' + c.charCodeAt(0).toString(16).toUpperCase(); }) : '';   // encodeURIComponent leaves ! ' ( ) * alone, and the link rule refuses an apostrophe
    return u.length > 480 ? '' : u;
  }
  function entriesLabel(status) { return status === 'open' ? 'Entries open' : status === 'closed' ? 'Entries closed' : 'Entries follow the deadline'; }
  // The one line under the form: what members will see on the tournament
  function previewLine(form) {
    var bits = [];
    if (form.date) bits.push(form.date);
    if (form.time) bits.push(form.time);
    if (form.format) bits.push(FORMAT_LABEL[form.format] || form.format);
    if (form.fee) bits.push(form.fee);
    bits.push(entriesLabel(form.entriesStatus));
    if (form.deadline) bits.push(form.deadline);
    bits.push(form.flyerUrl ? 'Flyer attached' : 'No flyer yet');
    return bits.join(' \u00b7 ');
  }

  var api = {
    WHITELIST: WHITELIST, FORMATS: FORMATS, FORMAT_LABEL: FORMAT_LABEL, STATUSES: STATUSES, TEXT_LIMITS: TEXT_LIMITS,
    CONTACT_LIMIT: CONTACT_LIMIT, CLUB_LIMIT: CLUB_LIMIT, MAX_RULES: MAX_RULES, RULE_MAX: RULE_MAX, MAX_SCHEDULE: MAX_SCHEDULE, SCHEDULE_MAX: SCHEDULE_MAX,
    ID_RE: ID_RE, FLYER_RE: FLYER_RE, isValidId: isValidId,
    checkFlyerUrl: checkFlyerUrl, flyerObject: flyerObject, flyerLinkOf: flyerLinkOf,
    validateFields: validateFields, sanitizeFields: sanitizeFields,
    skeletonEvent: skeletonEvent, applyFields: applyFields, mergeOverrides: mergeOverrides, fetchOverrides: fetchOverrides,
    formValues: formValues, diffFromBase: diffFromBase,
    eventYear: eventYear, yearOfId: yearOfId, idForYear: idForYear, copyForNextYear: copyForNextYear, staleYearLines: staleYearLines,
    longDate: longDate, deadlineText: deadlineText, mapLinkFor: mapLinkFor, previewLine: previewLine, entriesLabel: entriesLabel
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SWDEventEdit = api;
})(this);
