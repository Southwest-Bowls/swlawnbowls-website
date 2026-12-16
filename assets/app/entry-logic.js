/* ============================================================
   entry-logic.js - the rules for entering a tournament in the app,
   kept apart from the screens so they can be tested on their own
   (tests/in-app-entry-logic.test.js, run with `npm test`).

   Used only when the ENTRY_ON flag in app.js is on.
   Available as window.SWDEntryLogic in the browser and through
   require() in tests. Plain functions: no network, no page.

   What is here: which positions a tournament needs, checking the form,
   plain words for each status and each server answer, the badge layout
   (what goes where, as a list of drawing steps that entry-badge.js paints),
   the tab-separated export for the director's sheet, and the pure parts of
   picking players from the member list (no timers: entry.js does the waiting).
   ============================================================ */
(function (root) {
  'use strict';

  // ---------- positions and greens ----------------------------------------
  var ROLE_MAP = { singles: ['Player'], pairs: ['Skip', 'Lead'], triples: ['Skip', 'Vice', 'Lead'], fours: ['Skip', 'Vice', 'Second', 'Lead'] };
  // Same rule as the server (api/entries/_lib/store.js eventRoles): the event's own labels win, else the format.
  // Rinks, 2+2 and blank formats have no fixed positions, so they are not enterable here.
  function rolesFor(ev) {
    var labels = ev && ev.paypal && ev.paypal.playerLabels;
    if (labels && labels.length) return labels.map(String);
    return (ROLE_MAP[String((ev && ev.format) || '').toLowerCase()] || []).slice();
  }
  function canEnterInApp(ev) { return !!ev && ev.inAppEntry === true && rolesFor(ev).length > 0; }
  // Two greens only when the event's data says so: "greens": ["A", "B"].
  function greensFor(ev) {
    var g = ev && Array.isArray(ev.greens) ? ev.greens.filter(function (x) { return x === 'A' || x === 'B'; }) : [];
    return g.length > 1 ? g : [];
  }

  // ---------- small helpers ------------------------------------------------
  function cleanText(s, max) {
    return String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max || 200);
  }
  function money(cents) {
    var n = Number(cents) || 0;
    return '$' + (n % 100 === 0 ? String(n / 100) : (n / 100).toFixed(2));
  }
  function isUuid(s) { return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(String(s || '')); }
  function slug(s) { return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'team'; }
  // Only ever send people to PayPal's own pages.
  function isPayPalUrl(u) {
    try {
      var x = new URL(String(u));
      return x.protocol === 'https:' && /(^|\.)paypal\.com$/.test(x.hostname) && !x.username && !x.password;
    } catch (e) { return false; }
  }

  // ---------- the form -----------------------------------------------------
  // data = { players: [{name}], payer: '0' | '1' | ... | 'other', payerName, green, method, phone }
  // Returns { ok, errors: [{ field, msg }] } with one plain sentence per problem, in the order they appear on screen.
  function validateTeam(data, roles, greens) {
    var errors = [];
    roles.forEach(function (r, i) {
      var p = data.players && data.players[i];
      if (cleanText(p && p.name, 100).length < 2) errors.push({ field: 'player-' + i, msg: 'Enter the name of your ' + r + '.' });
    });
    var pr = String(data.payer == null ? '' : data.payer);
    if (pr === 'other') {
      if (cleanText(data.payerName, 100).length < 2) errors.push({ field: 'payer-name', msg: 'Enter the name of the person paying.' });
    } else if (!/^[0-9]+$/.test(pr) || +pr >= roles.length) {
      errors.push({ field: 'payer', msg: 'Choose who is paying.' });
    }
    if (greens && greens.length && data.green && greens.indexOf(data.green) < 0) errors.push({ field: 'green', msg: 'Choose one of the greens listed.' });
    return { ok: errors.length === 0, errors: errors };
  }
  function payerOptions(players, roles) {
    var out = roles.map(function (r, i) {
      var nm = cleanText(players[i] && players[i].name, 100);
      return { value: String(i), label: nm ? r + ': ' + nm : r };
    });
    out.push({ value: 'other', label: 'Someone else' });
    return out;
  }
  // What goes to the server. No amount: the server works the price out from the tournament.
  function buildCreateBody(eventId, data, roles) {
    var pr = String(data.payer);
    var body = {
      eventId: eventId,
      players: roles.map(function (r, i) { return { role: r, name: cleanText(data.players[i].name, 100) }; }),
      method: data.method,
      phone: cleanText(data.phone, 40)
    };
    if (pr === 'other') body.payerName = cleanText(data.payerName, 100); else body.payerIndex = +pr;
    if (data.green) body.green = data.green;
    return body;
  }

  // ---------- picking players from the member list -------------------------
  // The form searches the Southwest member list by name (migration 0023, public.app_member_search) so names are picked,
  // not typed. Guests type a name and say so. All of this is plain and has no timers or page: entry.js does the waiting.
  var SEARCH = { MIN: 2, MAX: 8, DELAY_MS: 250, LONGEST: 60 };
  // What gets sent to the search: one line, single spaces, at most 60 characters.
  function searchQuery(s) { return cleanText(s, SEARCH.LONGEST); }
  // Search only once there are 2 letters, and never for the same words twice in a row.
  function shouldSearch(s, lastSearched) {
    var q = searchQuery(s);
    return q.length >= SEARCH.MIN && q.toLowerCase() !== searchQuery(lastSearched).toLowerCase();
  }
  // The whole search state is ONE value, `wanted`: the normalized query (lower case, single spaces, at most 60 characters)
  // that was most recently scheduled, started or answered. '' means nothing is wanted.
  // On every keystroke call queryStep(text, wanted) and do what it says:
  //   none      same words as `wanted` (a space or a capital changed): leave the timer, the request and the list alone
  //   schedule  new words: cancel the timer AND the request in flight, set wanted = step.wanted, search after the pause
  //   clear     under 2 letters: cancel everything, wanted = '', close the list
  // A failed search sets wanted back to '' so the same words search again. An answer is used only if answerFits().
  function normalizeQuery(s) { return searchQuery(s).toLowerCase(); }
  function queryStep(text, wanted) {
    var n = normalizeQuery(text);
    if (n.length < SEARCH.MIN) return { action: 'clear', wanted: '' };
    if (n === normalizeQuery(wanted)) return { action: 'none', wanted: n };
    return { action: 'schedule', wanted: n };
  }
  function answerFits(asked, wanted) { var n = normalizeQuery(asked); return n.length >= SEARCH.MIN && n === normalizeQuery(wanted); }
  // The answer is rows like { display_name }. Keep clean, different names (any case), at most 8; ignore anything else.
  function mergeResults(rows, max) {
    var out = [], seen = {}, cap = max || SEARCH.MAX;
    (Array.isArray(rows) ? rows : []).forEach(function (r) {
      var n = cleanText(typeof r === 'string' ? r : r && r.display_name, 100), k = n.toLowerCase();
      if (n.length < 2 || seen[k] || out.length >= cap) return;
      seen[k] = true; out.push(n);
    });
    return out;
  }
  // The list under a field: matches first, then always the way out for guests. typed = what is in the box.
  // Each option: { kind: 'member' | 'typed', name, label }.
  function pickerOptions(matches, typed) {
    var out = (matches || []).map(function (n) { return { kind: 'member', name: n, label: n }; });
    var t = cleanText(typed, 100);
    if (t.length >= 2) out.push({ kind: 'typed', name: t, label: 'Not on the list? Use what I typed' });
    return out;
  }
  // A player's slot is { name, source }: source is 'member' (picked from the list), 'typed' (a guest, or saved earlier),
  // or '' (still being typed, not confirmed).
  function pickMember(name) { return { name: cleanText(name, 100), source: 'member' }; }
  function useTyped(text) {
    var n = cleanText(text, 100);
    return n.length >= 2 ? { name: n, source: 'typed' } : { name: '', source: '' };
  }
  function changeSlot() { return { name: '', source: '' }; }
  function slotFromSaved(name) { var n = cleanText(name, 100); return n ? { name: n, source: 'typed' } : { name: '', source: '' }; }
  // Before "Next": every position needs a confirmed name. Text left in the box that was neither picked nor confirmed gets a
  // plain nudge, unless the search is not working (then typed names are fine). slots[i].text is what is in the box.
  function checkSlots(slots, roles, searchDown) {
    var errors = [];
    roles.forEach(function (r, i) {
      var s = slots[i] || {}, text = cleanText(s.text, 100);
      if (s.source === 'member' || s.source === 'typed') { if (cleanText(s.name, 100).length >= 2) return; }
      if (text.length >= 2) {
        if (searchDown) return;
        errors.push({ field: 'player-' + i, msg: 'For your ' + r + ', pick a name from the list, or tap “Not on the list? Use what I typed”.' });
      } else errors.push({ field: 'player-' + i, msg: 'Enter the name of your ' + r + '.' });
    });
    return errors;
  }
  // The name that goes into the entry for one slot (the confirmed name, else, with the search down, the typed text).
  function slotName(s, searchDown) {
    s = s || {};
    if ((s.source === 'member' || s.source === 'typed') && cleanText(s.name, 100)) return cleanText(s.name, 100);
    return searchDown ? cleanText(s.text, 100) : '';
  }
  // Why a search failed. 'missing' = migration 0023 is not applied yet (stay quiet, typed names work);
  // 'other' = network, sign-in, too many tries, server (say it plainly, typed names still work).
  function searchFailureKind(err) {
    var m = String((err && err.message) || ''), st = err && err.status;
    return st === 404 || /could not find the function|PGRST202|app_member_search.*does not exist|schema cache/i.test(m) ? 'missing' : 'other';
  }
  // Out-of-order answers: each search takes a number; only the newest number's answer may change the screen.
  function searchGate() {
    var n = 0;
    return { next: function () { return ++n; }, isCurrent: function (k) { return k === n; }, cancel: function () { n++; } };
  }
  var PICK_WORDS = {
    searching: 'Searching…', none: 'No one on the list matches. You can use what you typed.',
    down: 'We could not search the list just now. You can use what you typed.', hint: 'Type at least 2 letters of the name.'
  };

  // One short line for the team step, a separate guest hint, and the line under the Paying heading (each is under 12 words).
  var STEP_WORDS = {
    team: 'Tap a position, type two letters, then tap the right name.',
    guest: 'Not on the list? Use what I typed.',
    choose: 'Choose one option in each group below.'
  };
  // The little control at the right of a position's name row.
  // me = the position marked as the signed-in person (-1 when none), i = this position.
  // 'button' (This is me) only while nobody is marked; 'tag' (You) on the marked position; 'none' everywhere else.
  function meRow(me, i, hasProfileName) {
    if (!hasProfileName) return 'none';
    if (me === i) return 'tag';
    return typeof me === 'number' && me >= 0 ? 'none' : 'button';
  }
  function meLabel(role) { return 'This is me. Add yourself as ' + cleanText(role, 40); }
  // The guest hint shows while the search box has focus and no list is open, and stays after a search found nobody or failed.
  function guestHintShown(focused, optionCount, note) { return note === 'none' || note === 'down' || (!!focused && !optionCount); }

  // ---------- plain words --------------------------------------------------
  var METHOD_WORDS = { paypal: 'PayPal', check: 'Check', cash: 'Cash' };
  function methodLabel(m) { return METHOD_WORDS[m] || ''; }

  // Status chip + one sentence. tone: ok | warn | mute (always shown with words, never colour alone).
  function statusInfo(entry) {
    var s = entry && entry.status, m = entry && entry.method;
    if (s === 'paid') return { label: 'Paid', tone: 'ok', line: 'You paid by PayPal. Your entry is in.' };
    if (s === 'received') return { label: 'Payment received', tone: 'ok', line: 'The director has your ' + (m === 'cash' ? 'cash' : 'check') + '. Your entry is in.' };
    if (s === 'refunded') return { label: 'Refunded', tone: 'mute', line: 'Your entry fee was refunded.' };
    if (m === 'check') return { label: 'Waiting for your check', tone: 'warn', line: 'Mail your check. Write your reference on it. The director marks it received when it arrives.' };
    if (m === 'cash') return { label: 'Waiting for your cash', tone: 'warn', line: 'Pay cash at the green. The director marks it received.' };
    return { label: 'Not paid yet', tone: 'warn', line: 'Your entry is saved. Pay with PayPal to finish.' };
  }
  // Server answers (the "error" code) in words an older player can act on.
  var API_WORDS = {
    sign_in_needed: 'Please sign in first.',
    event_closed: 'Entries are closed for this tournament.',
    payment_under_review: 'We have a payment for this entry that the director is checking. Please do not pay again.',
    not_in_app: 'This tournament does not take entries in the app. Please use the entry details on the event page.',
    event_not_found: 'We could not find that tournament.',
    entries_off: 'Entering in the app is not open yet. Please use the entry details on the event page.',
    store_unavailable: 'Entering is not available right now. Please try again later.',
    paypal_unavailable: 'PayPal is not available right now. You can pay by check or cash instead.',
    paypal_timeout: 'PayPal did not answer. Please try again in a minute.',
    paypal_error: 'PayPal could not start. Please try again, or pay by check or cash.',
    payment_declined: 'PayPal did not accept that payment. Please try again, or pay by check or cash.',
    not_approved: 'The payment was not finished on the PayPal page. Please try again.',
    already_paid: 'This entry is already paid.',
    rate_limited: 'Too many tries. Please wait a few minutes.',
    order_mismatch: 'That payment does not match this entry. Please start again from My entries.',
    bad_players: 'Please check the players.',
    bad_roles: 'Please check the positions.',
    bad_name: 'Please check the names.',
    bad_payer: 'Please say who is paying.',
    bad_green: 'Please choose one of the greens listed.',
    bad_method: 'Please choose how you will pay.',
    auth_unavailable: 'Sign-in could not be checked. Please try again.',
    not_found: 'We could not find that entry.',
    wallet_off: 'Apple Wallet is not set up yet. You can still save the picture.',
    wallet_unavailable: 'Apple Wallet is not working right now. You can still save the picture.',
    pass_not_ready: 'Your pass is ready once your payment is in.',
    server_error: 'Something went wrong on our side. Please try again.'
  };
  function apiMessage(code, fallback) { return API_WORDS[code] || fallback || 'That did not work. Please try again.'; }

  // PayPal sends the person back to /app/entries/<id>/paypal?r=ok|cancel&token=<order id>&PayerID=...
  function parseReturn(search) {
    var q = new URLSearchParams(String(search || '').replace(/^\?/, ''));
    var r = q.get('r'), token = q.get('token') || '';
    return { kind: r === 'ok' ? 'ok' : r === 'cancel' ? 'cancel' : 'unknown', orderId: /^[A-Za-z0-9_-]{6,64}$/.test(token) ? token : '' };
  }

  // ---------- "I have paid on PayPal: check now" -----------------------------
  // For an entry that is still pending, was started with PayPal, and has a PayPal order. (The person may have approved the payment
  // in the phone's browser, which could not take the payment for them.) Not for paid, received or refunded entries, nor check or cash,
  // nor an entry the director is already checking (a payment is already there).
  var ORDER_ID = /^[A-Za-z0-9_-]{6,64}$/;
  function canCheckPayPal(entry) {
    return !!entry && entry.status === 'pending' && entry.method === 'paypal' && !entry.needsReview && ORDER_ID.test(String(entry.paypalOrderId || ''));
  }
  // What to send to the capture call, or null when there must be no call (never without an order id).
  function captureArgs(entry) { return canCheckPayPal(entry) ? { entryId: entry.id, orderId: entry.paypalOrderId } : null; }
  var CHECK_WORDS = {
    working: 'Checking with PayPal. Please wait.',
    waiting: 'PayPal has not told us yet. Your entry is saved. You do not need to pay again. Please try again in a minute.',
    notFinished: 'PayPal says the payment was not finished. Tap Pay with PayPal to finish it.'
  };
  // Every answer the PayPal return screen knows, in one place. Give it the capture answer ({ status }) or the error it threw.
  // kind: paid (show Paid and the badge), review (the director checks it), wait (try again later), notFinished, error.
  function checkOutcome(answer, error) {
    if (error) {
      var code = error.code || error.error || '';
      if (code === 'not_approved') return { kind: 'notFinished', text: CHECK_WORDS.notFinished };
      if (code === 'already_paid') return { kind: 'paid', text: '' };
      return { kind: 'error', text: apiMessage(code, error.status === 401 ? apiMessage('sign_in_needed') : '') };
    }
    var st = answer && answer.status;
    if (st === 'paid') return { kind: 'paid', text: '' };
    if (st === 'review') return { kind: 'review', text: '' };
    return { kind: 'wait', text: CHECK_WORDS.waiting };
  }

  // ---------- the badge ----------------------------------------------------
  // The badge appears only once the entry is paid (PayPal confirmed, or the director has received the check or cash;
  // Giulia, Dec 12). It never shows payment status: it says "I am in this tournament", nothing about money.
  var BADGE_NEEDS_PAYMENT = true;
  function badgeAvailable(entry) {
    if (!entry || entry.status === 'refunded') return false;
    return BADGE_NEEDS_PAYMENT ? entry.status === 'paid' || entry.status === 'received' : true;
  }
  // ---------- Apple Wallet ---------------------------------------------------
  // The button shows only when the wallet flag is on (ENTRY_WALLET_ON in app.js), the phone or computer can add a pass
  // (an iPhone, iPad or Mac; the check is on the browser's userAgent text), and the entry is paid or received (the same
  // rule as the badge). Android and Windows people keep the picture badge.
  function walletSupported(ua) {
    var u = String(ua || '');
    if (/iPhone|iPad|iPod/.test(u)) return true;
    // A Mac, or an iPad that says it is a Mac: only Safari adds passes; Chrome, Edge and Firefox just download the file.
    return /Macintosh/.test(u) && /Safari\//.test(u) && !/Chrome|Chromium|CriOS|Edg|Firefox|FxiOS|OPR/.test(u);
  }
  function walletButtonShown(flagOn, ua, entry) { return flagOn === true && walletSupported(ua) && badgeAvailable(entry); }
  // The address the server gives back: our own function's pass address, https, nothing else.
  function isPassUrl(u) {
    try {
      var x = new URL(String(u));
      return x.protocol === 'https:' && x.pathname === '/api/entries/pass' && !x.username && !x.password;
    } catch (e) { return false; }
  }

  var CAT_COLOR = { "Women's": '#f4b3c6', "Men's": '#19b6f2', Mixed: '#f5c93a', Open: '#b9b2b8' };
  var INK = '#231120', WHITE = '#ffffff', GREEN = '#066738', GREY = '#635861';
  function badgeModel(entry, ev, cat, shortTitle) {
    return {
      title: shortTitle || String((ev && ev.title) || ''),
      fullTitle: String((ev && ev.title) || ''),
      date: String((ev && ev.date) || ''),
      venue: String((ev && ev.club && ev.club.name) || ''),
      team: String(entry.teamName || ''),
      teamNo: entry.teamNo || '',
      green: entry.green || '',
      ref: String(entry.ref || ''),
      band: CAT_COLOR[cat] || CAT_COLOR.Open,
      players: (entry.players || []).map(function (p) { return { role: String(p.role || ''), name: String(p.name || '') }; })
    };
  }
  // Breaks text into lines no wider than maxW using measure(text, px, weight) -> width. A single word that is too wide stays whole.
  function wrapText(text, maxW, px, weight, measure, maxLines) {
    var words = String(text).split(/\s+/).filter(Boolean), lines = [], cur = '';
    words.forEach(function (w) {
      var t = cur ? cur + ' ' + w : w;
      if (cur && measure(t, px, weight) > maxW) { lines.push(cur); cur = w; } else cur = t;
    });
    if (cur) lines.push(cur);
    if (maxLines && lines.length > maxLines) {
      var keep = lines.slice(0, maxLines), last = keep[maxLines - 1];
      while (last.length > 1 && measure(last + '…', px, weight) > maxW) last = last.slice(0, -1);
      keep[maxLines - 1] = last + '…';
      return keep;
    }
    return lines;
  }
  // The badge as drawing steps, so it can be checked without a screen. Width is fixed; height grows with the players.
  // ops: { t:'rect', x, y, w, h, fill, r } | { t:'text', x, y, text, px, weight, color, align } | { t:'logo', x, y, w, h }
  function badgeLayout(model, measure) {
    var W = 1080, PAD = 72, ops = [], y = 0;
    var inner = W - PAD * 2;
    function text(s, x, yy, px, weight, color, align) { ops.push({ t: 'text', x: x, y: yy, text: s, px: px, weight: weight, color: color, align: align || 'left' }); }
    // header band in the tournament's colour (same colours as the app: women pink, men blue, mixed yellow, open grey)
    ops.push({ t: 'rect', x: 0, y: 0, w: W, h: 250, fill: model.band });
    ops.push({ t: 'logo', x: PAD, y: 44, w: 140, h: 165 });
    text('SOUTHWEST BOWLS DIVISION', PAD + 176, 110, 40, 800, INK);
    text('Lawn Bowls: A Sport for Life!', PAD + 176, 168, 34, 600, INK);
    y = 250 + 96;
    // tournament name
    var tpx = 68, tl = wrapText(model.title, inner, tpx, 800, measure, 3);
    if (tl.length === 3) { tpx = 56; tl = wrapText(model.title, inner, tpx, 800, measure, 3); }
    tl.forEach(function (ln) { text(ln, PAD, y, tpx, 800, INK); y += Math.round(tpx * 1.2); });
    y += 18;
    if (model.date) { text(model.date, PAD, y, 38, 600, GREY); y += 54; }
    if (model.venue) { wrapText(model.venue, inner, 34, 500, measure, 2).forEach(function (ln) { text(ln, PAD, y, 34, 500, GREY); y += 46; }); }
    y += 36;
    // players (teams are not named; the players, in playing order, are the team)
    ops.push({ t: 'rect', x: PAD, y: y, w: inner, h: 4, fill: model.band });
    y += 64;
    model.players.forEach(function (p) {
      text(p.role.toUpperCase(), PAD, y, 28, 700, GREY);
      var pl = wrapText(p.name, inner - 220, 44, 700, measure, 2);
      pl.forEach(function (ln, i) { text(ln, PAD + 220, y + (i ? 56 : 0), 44, 700, INK); });
      y += 56 * Math.max(1, pl.length) + 26;
    });
    y += 20;
    // team number and green
    var foot = [];
    foot.push(model.teamNo ? 'Team number ' + model.teamNo : 'Team number: after the draw');
    if (model.green) foot.push('Green ' + model.green);
    ops.push({ t: 'rect', x: PAD, y: y, w: inner, h: 4, fill: model.band });
    y += 72;
    text(foot.join('   ·   '), PAD, y, model.teamNo ? 52 : 40, model.teamNo ? 800 : 600, INK); y += 70;
    if (model.ref) { text('Entry reference ' + model.ref, PAD, y, 30, 600, GREY); y += 46; }
    y += 60;
    var H = y;
    ops.push({ t: 'rect', x: 0, y: H - 36, w: W, h: 36, fill: model.band });
    return { width: W, height: H, ops: ops };
  }

  // ---------- the director's list ------------------------------------------
  // Spreadsheet programs run text that starts with = + - @ as a formula. A team name must never do that.
  function cell(v) {
    var s = String(v == null ? '' : v).replace(/[\t\r\n]+/g, ' ').trim();
    return /^[=+\-@]/.test(s) ? "'" + s : s;
  }
  var STATUS_WORD = { pending: 'Pending', paid: 'Paid', received: 'Received', refunded: 'Refunded' };
  // One row per entry, tab separated, ready to paste into Google Sheets. roles = the tournament's positions, one column each.
  function toTsv(entries, roles) {
    var head = ['Reference', 'Team name', 'Team no.'].concat(roles, ['Green', 'Who pays', 'Pays by', 'Amount', 'Status', 'Entered', 'Paid or received', 'Refunded', 'Email', 'Phone', 'Needs a look']);
    var rows = entries.map(function (e) {
      var by = {};
      (e.players || []).forEach(function (p, i) { by[i] = p.name; });
      var day = function (t) { return t ? String(t).slice(0, 10) : ''; };
      return [e.ref, e.team_name || e.teamName, e.team_no || e.teamNo || ''].concat(
        roles.map(function (r, i) { return by[i] || ''; }),
        [e.green || '', e.payer_name || e.payerName || '', methodLabel(e.method), ((e.amount_cents != null ? e.amount_cents : e.amountCents) / 100).toFixed(2),
          STATUS_WORD[e.status] || e.status, day(e.created_at || e.createdAt), day(e.paid_at || e.paidAt || e.received_at || e.receivedAt), day(e.refunded_at || e.refundedAt),
          e.contact_email || e.contactEmail || '', e.contact_phone || e.contactPhone || '', e.needs_review || e.needsReview || '']
      ).map(cell).join('\t');
    });
    return [head.join('\t')].concat(rows).join('\n') + '\n';
  }
  // Counts and money for the top of the director's list. rows use the database's own names (snake_case).
  function summarize(rows) {
    var out = { total: rows.length, pending: 0, paid: 0, received: 0, refunded: 0, review: 0, dueCents: 0, takenCents: 0 };
    rows.forEach(function (r) {
      if (out[r.status] != null) out[r.status]++;
      if (r.needs_review) out.review++;
      if (r.status === 'pending') out.dueCents += r.amount_cents || 0;
      if (r.status === 'paid' || r.status === 'received') out.takenCents += r.amount_cents || 0;
    });
    return out;
  }
  // Director buttons that make sense for a row.
  function directorActions(r) {
    // A PayPal payment that did not match is waiting for the director: accept it, or (after refunding it in PayPal) let them pay again.
    if (r.status === 'pending' && r.needs_review) return r.method === 'paypal' ? ['resolve_paid', 'resolve_clear'] : ['resolve_clear'];
    if (r.status === 'pending' && r.method !== 'paypal') return ['received'];
    if (r.status === 'received') return ['unreceive', 'refunded'];
    if (r.status === 'paid') return ['refunded'];
    return [];
  }

  var api = {
    ROLE_MAP: ROLE_MAP, BADGE_NEEDS_PAYMENT: BADGE_NEEDS_PAYMENT,
    rolesFor: rolesFor, canEnterInApp: canEnterInApp, greensFor: greensFor,
    cleanText: cleanText, money: money, isUuid: isUuid, slug: slug, isPayPalUrl: isPayPalUrl,
    validateTeam: validateTeam, payerOptions: payerOptions, buildCreateBody: buildCreateBody,
    methodLabel: methodLabel, statusInfo: statusInfo, canCheckPayPal: canCheckPayPal, captureArgs: captureArgs, checkOutcome: checkOutcome, CHECK_WORDS: CHECK_WORDS, apiMessage: apiMessage, parseReturn: parseReturn,
    walletSupported: walletSupported, walletButtonShown: walletButtonShown, isPassUrl: isPassUrl,
    badgeAvailable: badgeAvailable, badgeModel: badgeModel, badgeLayout: badgeLayout, wrapText: wrapText,
    toTsv: toTsv, summarize: summarize, directorActions: directorActions,
    SEARCH: SEARCH, PICK_WORDS: PICK_WORDS, STEP_WORDS: STEP_WORDS, meRow: meRow, meLabel: meLabel, guestHintShown: guestHintShown, searchQuery: searchQuery, shouldSearch: shouldSearch, normalizeQuery: normalizeQuery, queryStep: queryStep, answerFits: answerFits, mergeResults: mergeResults,
    pickerOptions: pickerOptions, pickMember: pickMember, useTyped: useTyped, changeSlot: changeSlot, slotFromSaved: slotFromSaved,
    checkSlots: checkSlots, slotName: slotName, searchFailureKind: searchFailureKind, searchGate: searchGate
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SWDEntryLogic = api;
})(this);
