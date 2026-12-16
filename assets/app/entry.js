/* ============================================================
   entry.js - entering a tournament in the app: the form, PayPal
   checkout, My entries, the badge, and the director's list.

   Loaded on demand by app.js, and only when the ENTRY_ON flag in
   app.js is true (it is false until Giulia turns it on). Needs
   entry-logic.js and entry-badge.js first, and the helpers app.js
   hands over in `host` (sign-in, database requests, toast, ...).

   Addresses:  /app/events/<id>/enter       the form (3 short steps)
               /app/entries                 My entries
               /app/entries/<id>            one entry: status and badge
               /app/entries/<id>/paypal     where PayPal sends the person back
               /app/entries/for/<event id>  the director's list
   Data:       member-platform/supabase/0022_in_app_entries.sql (read under row-level security)
               /api/entries/<action>         the one entry function (create, order, capture, status)
   Money:      the person approves the payment on PayPal's own page. No card details are ever typed here,
               and this code never sees them. Nothing here refunds: only a director records a refund
               after Anne has done it in PayPal.
   Words: kept short and plain on purpose; many members are older.
   Written in the same plain style as app.js (no build step).
   ============================================================ */
(function (root) {
  'use strict';
  var L = root.SWDEntryLogic;
  var B = function () { return root.SWDEntryBadge; };

  function enc(s) { return encodeURIComponent(s); }
  function jwtSub(tok) { try { return JSON.parse(atob(tok.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).sub || ''; } catch (e) { return ''; } }
  function loadCss(href) {
    return new Promise(function (ok) {
      if (root.document.querySelector('link[href="' + href + '"]')) return ok();
      var l = root.document.createElement('link'); l.rel = 'stylesheet'; l.href = href; l.onload = ok; l.onerror = ok; root.document.head.appendChild(l);
    });
  }
  function loadScript(src) {
    return new Promise(function (ok, bad) {
      var s = root.document.createElement('script'); s.src = src; s.onload = ok; s.onerror = function () { bad(new Error('Could not load ' + src)); }; root.document.head.appendChild(s);
    });
  }

  /* ---------------- requests ---------------- */
  // Row from the database (snake_case) -> the camelCase shape the server also sends.
  function fromRow(r) {
    return { id: r.id, ref: r.ref, eventId: r.event_id, teamName: r.team_name, players: r.players || [], green: r.green || null,
      payerIndex: r.payer_index, payerName: r.payer_name || '', method: r.method, status: r.status, amountCents: r.amount_cents,
      teamNo: r.team_no || null, createdAt: r.created_at, paidAt: r.paid_at, receivedAt: r.received_at, refundedAt: r.refunded_at,
      needsReview: r.needs_review || '', paypalOrderId: r.paypal_order_id || '', contactEmail: r.contact_email || '', contactPhone: r.contact_phone || '' };
  }
  function makeApi(host) {
    function tok() {
      return host.freshToken().then(function (t) {
        if (!t) { var e = new Error('signed out'); e.status = 401; e.code = 'sign_in_needed'; throw e; }
        return t;
      });
    }
    // The entry function. Its answers carry { error, message }; keep the code so the words can be plain.
    function fn(method, action, body, query) {
      return tok().then(function (t) {
        var url = host.apiUrl('/api/entries/' + action + (query ? '?' + query : ''));
        return root.fetch(url, { method: method, headers: { authorization: 'Bearer ' + t, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
          .then(function (r) {
            return r.text().then(function (txt) {
              var j = null; try { j = txt ? JSON.parse(txt) : null; } catch (e) {}
              if (!r.ok) { var err = new Error((j && j.message) || 'HTTP ' + r.status); err.status = r.status; err.code = (j && j.error) || ''; throw err; }
              return j;
            });
          });
      });
    }
    function rest(path) { return tok().then(function (t) { return host.restReq('GET', path, null, t); }); }
    return {
      create: function (body) { return fn('POST', 'create', body); },
      order: function (entryId) { return fn('POST', 'order', { entryId: entryId }); },
      capture: function (entryId, orderId) { return fn('POST', 'capture', { entryId: entryId, orderId: orderId }); },
      status: function (entryId) { return fn('GET', 'status', null, 'id=' + enc(entryId)); },
      passLink: function (entryId) { return fn('POST', 'pass-link', { entryId: entryId }); },
      mine: function () {
        return tok().then(function (t) { return host.restReq('GET', 'app_entries?owner_id=eq.' + enc(jwtSub(t)) + '&select=*&order=created_at.desc', null, t); })
          .then(function (rows) { return (rows || []).map(fromRow); });
      },
      one: function (id) { return rest('app_entries?id=eq.' + enc(id) + '&select=*').then(function (rows) { return rows && rows[0] ? fromRow(rows[0]) : null; }); },
      isDirector: function () { return host.memberRpc('is_link_admin').then(function (ok) { return ok === true; }, function () { return false; }); },
      // Opening the list first clears email and phone on tournaments that ended before today (kept until the day after).
      forEvent: function (eventId) {
        return host.memberRpc('app_entry_clear_contacts').then(null, function () {}).then(function () {
          return rest('app_entries?event_id=eq.' + enc(eventId) + '&select=*&order=created_at.asc');
        }).then(function (rows) { return rows || []; });
      },
      mark: function (what, id) {
        if (what === 'resolve_paid' || what === 'resolve_clear') return host.memberRpc('app_entry_resolve_review', { p_id: id, p_what: what === 'resolve_paid' ? 'paid' : 'cleared' });
        var f = what === 'received' ? 'app_entry_mark_received' : what === 'unreceive' ? 'app_entry_undo_received' : 'app_entry_mark_refunded';
        return host.memberRpc(f, { p_id: id });
      },
      setTeamNo: function (id, no) { return host.memberRpc('app_entry_set_team_no', { p_id: id, p_team_no: no }); }
    };
  }
  function words(e) { return L.apiMessage(e && e.code, e && e.status === 401 ? L.apiMessage('sign_in_needed') : ''); }

  /* ---------------- small pieces ---------------- */
  function chip(host, entry) {
    var s = L.statusInfo(entry);
    return '<span class="schip schip--' + s.tone + '">' + host.esc(s.label) + '</span>';
  }
  function head(host, title, sub, backHref, backLabel) {
    return host.backLink(backHref, backLabel) + '<h1 class="signin__h">' + host.esc(title) + '</h1>' + (sub ? '<p class="signin__sub">' + sub + '</p>' : '');
  }
  function signInGate(host, why) {
    return '<div class="note" role="note"><b>Sign in first</b>' + host.esc(why) + '</div>' +
      '<div class="actions en-actions"><a class="btn btn--wide" href="/app/signin" data-after-signin>Sign in</a></div>';
  }
  function wireSignIn(host, root_) {
    var a = root_.querySelector('[data-after-signin]');
    if (a) a.addEventListener('click', function () { host.store('afterSignIn', root.location.pathname + root.location.search); });
  }
  function spinner(text) { return '<div class="en-wait" role="status"><span class="en-spin" aria-hidden="true"></span><p>' + text + '</p></div>'; }
  function msg(host, text) { return '<div class="note" role="alert"><b>That did not work</b>' + host.esc(text) + '</div>'; }
  function eventMap(host) {
    return host.loadEvents().then(function (list) { var m = {}; list.forEach(function (x) { m[x.id] = x; }); return m; }).catch(function () { return {}; });
  }

  /* ---------------- the form ---------------- */
  function enterScreen(host, params, x) {
    var e = x.e, roles = L.rolesFor(e), greens = L.greensFor(e), api = makeApi(host), view = host.view, mineToken = host.token();
    var alive = function () { return host.token() === mineToken; };
    host.setTitle('Enter');
    view.classList.add('view--entry');   // extra room at the bottom so the last option is never under the tab bar
    var back = '/app/events/' + enc(x.id);
    var st = host.entryStatus(x, host.todayISO()), phase = host.eventPhase(x, host.todayISO());
    if (!L.canEnterInApp(e)) { host.go(back, true); return Promise.resolve(); }
    if (phase === 'past' || phase === 'now' || (st && (st.kind === 'closed' || st.kind === 'cancelled' || st.kind === 'postponed'))) {
      view.innerHTML = host.backLink(back, 'Event') + host.state('empty', 'Entries are not open', st ? st.label : '', '<a class="btn" href="' + back + '">Back to the event</a>');
      return Promise.resolve();
    }
    if (!host.memberSession()) {
      view.innerHTML = head(host, 'Enter ' + x.short, 'Sign in so we can keep your entry and your badge for you.', back, 'Event') + signInGate(host, 'It takes a minute. You will come straight back here.') +
        '<p class="footnote">Prefer not to sign in? The event page has other ways to enter.</p><div class="actions en-actions"><a class="btn btn--ghost btn--wide" href="' + back + '">Back to the event</a></div>';
      wireSignIn(host, view);
      return Promise.resolve();
    }
    view.innerHTML = '<div class="skel" role="status"><span class="sr-only">Loading…</span><span class="skel__h"></span><span class="skel__card"></span></div>';
    return api.mine().then(function (mine) {
      if (!alive()) return;
      var have = mine.filter(function (m) { return m.eventId === x.id && m.status !== 'refunded'; })[0];
      if (have && have.status !== 'pending') { host.go('/app/entries/' + have.id, true); return; }
      start(have);
    }, function (err) {
      if (!alive()) return;
      if (err.status === 401) { view.innerHTML = head(host, 'Enter ' + x.short, '', back, 'Event') + signInGate(host, 'Your sign-in has run out.'); wireSignIn(host, view); return; }
      view.innerHTML = host.backLink(back, 'Event') + host.state('error', 'This didn’t load', 'Check your connection and try again.', '<button class="btn" type="button" data-retry>Try again</button>');
      var b = view.querySelector('[data-retry]'); if (b) b.addEventListener('click', function () { enterScreen(host, params, x); });
    });

    function start(have) {
      var prof = host.store('profile') || {};
      var data = {
        players: roles.map(function (r, i) { var s = L.slotFromSaved(have && have.players[i] ? have.players[i].name : ''); s.text = s.name; return s; }),
        payer: have ? (have.payerIndex != null ? String(have.payerIndex) : 'other') : '',
        payerName: have && have.payerIndex == null ? have.payerName : '',
        green: have ? have.green || '' : '', method: have ? have.method : '', phone: have ? have.contactPhone : '', me: -1
      };
      var busy = false;
      var search = { down: false };   // true once a search failed: typed names are then accepted as they are
      function top(n) { return host.backLink(back, 'Event') + '<p class="eyebrow">Step ' + n + ' of 3 · ' + host.esc(x.short) + '</p>'; }
      function arrived() { root.scrollTo(0, 0); var h = view.querySelector('h1'); if (h) { h.setAttribute('tabindex', '-1'); h.focus({ preventScroll: true }); } }
      function errBox(text) { return '<div class="note" role="alert" id="en-err"' + (text ? '' : ' hidden') + '>' + host.esc(text || '') + '</div>'; }
      function showErr(form, text, field) {
        var b = form.querySelector('#en-err'); b.hidden = false; b.textContent = text;
        var el = field && form.querySelector('[data-f="' + field + '"]');
        if (el) { el.setAttribute('aria-invalid', 'true'); el.focus(); } else b.scrollIntoView({ block: 'center' });
      }
      function esc(t) { return host.esc(t); }
      // One position: a search box that fills a list of members, or, once someone is chosen, their name with "Change".
      function slotTag(i) { var s = data.players[i]; return s.source === 'member' ? 'From the member list' : data.me === i ? 'Your profile name' : 'Typed by you, not from the list'; }
      function slotHtml(r, i) {
        var s = data.players[i], done = !!s.source && !!s.name;
        var meKind = L.meRow(data.me, i, !!prof.name);
        return '<div class="hplayer en-pick" role="group" aria-labelledby="en-lg-' + i + '" data-slot="' + i + '">' +
          '<div class="en-pick__head"><span class="en-pick__role" id="en-lg-' + i + '">' + esc(r) + '</span>' +
            (prof.name ? '<button class="en-me" type="button" data-me="' + i + '" aria-label="' + esc(L.meLabel(r)) + '"' + (meKind === 'button' ? '' : ' hidden') + '>This is me</button>' +
              '<span class="en-you" data-you="' + i + '"' + (meKind === 'tag' ? '' : ' hidden') + '>You</span>' : '') + '</div>' +
          '<div class="en-pick__chosen" data-chosen' + (done ? '' : ' hidden') + '><span class="en-pick__who"><b data-chosen-name>' + esc(s.name) + '</b><span data-chosen-tag>' + (done ? esc(slotTag(i)) : '') + '</span></span>' +
            '<button class="btn btn--ghost btn--sm" type="button" data-change aria-label="Change the name for ' + esc(r) + '">Change</button></div>' +
          '<div class="en-pick__find" data-find' + (done ? ' hidden' : '') + '>' +
            '<label class="mfield mfield--pill"><span>Search by name</span><input data-f="player-' + i + '" type="text" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="en-lb-' + i + '" ' +
              'maxlength="100" autocomplete="off" autocapitalize="words" autocorrect="off" spellcheck="false" enterkeyhint="search" value="' + esc(done ? '' : s.text || '') + '"></label>' +
            '<p class="en-pick__status" id="en-st-' + i + '" role="status" aria-live="polite"></p>' +
            '<p class="en-help en-pick__guest" data-guest hidden>' + esc(L.STEP_WORDS.guest) + '</p>' +
            '<ul class="en-pick__list" id="en-lb-' + i + '" role="listbox" aria-label="Names that match, for ' + esc(r) + '" hidden></ul></div>' +
          '</div>';
      }
      function wireSlot(f, i) {
        var box = f.querySelector('[data-slot="' + i + '"]'), input = box.querySelector('[data-f="player-' + i + '"]'), list = box.querySelector('.en-pick__list'),
          status = box.querySelector('.en-pick__status'), guest = box.querySelector('[data-guest]'), chosen = box.querySelector('[data-chosen]'), find = box.querySelector('[data-find]'), me = box.querySelector('[data-me]');
        var gate = L.searchGate(), timer = null, matches = [], opts = [], active = -1, wanted = '', searching = false, note = '', closed = false, focused = false;
        function showChosen() {
          var done = !!data.players[i].source && !!data.players[i].name;
          chosen.hidden = !done; find.hidden = done;
          box.querySelector('[data-chosen-name]').textContent = data.players[i].name;
          box.querySelector('[data-chosen-tag]').textContent = done ? slotTag(i) : '';
        }
        function draw() {
          var q = L.searchQuery(input.value), open = q.length >= L.SEARCH.MIN && !closed;
          opts = open ? L.pickerOptions(matches, input.value) : [];   // the guest option keeps the whole typed name (up to 100); only the search text is cut to 60
          if (active >= opts.length) active = -1;
          list.hidden = !opts.length;
          list.innerHTML = opts.map(function (o, k) {
            return '<li role="option" id="en-o-' + i + '-' + k + '" class="en-pick__opt' + (o.kind === 'typed' ? ' en-pick__opt--typed' : '') + '" aria-selected="' + (k === active) + '" data-k="' + k + '">' +
              '<span>' + esc(o.label) + '</span>' + (o.kind === 'typed' ? '<span class="en-pick__meta">' + esc(o.name) + '</span>' : '') + '</li>';
          }).join('');
          input.setAttribute('aria-expanded', opts.length ? 'true' : 'false');
          if (active >= 0) input.setAttribute('aria-activedescendant', 'en-o-' + i + '-' + active); else input.removeAttribute('aria-activedescendant');
          guest.hidden = !L.guestHintShown(focused, opts.length, open ? note : '');
          status.textContent = !open ? '' : searching ? L.PICK_WORDS.searching : note === 'none' ? L.PICK_WORDS.none : note === 'down' ? L.PICK_WORDS.down : '';
        }
        function run(q) {
          var id = gate.next(); searching = true; note = ''; draw();
          host.memberRpc('app_member_search', { p_q: q }).then(function (rows) {
            if (!alive() || !box.isConnected || !gate.isCurrent(id) || !L.answerFits(q, wanted)) return;   // an answer for old words is ignored
            matches = L.mergeResults(rows); searching = false; search.down = false; note = matches.length ? '' : 'none'; active = -1; draw();
          }, function (er) {
            if (!alive() || !box.isConnected || !gate.isCurrent(id) || !L.answerFits(q, wanted)) return;
            // Not applied yet ('missing'): stay quiet. Anything else: say so plainly. Either way the typed name still works.
            // wanted is cleared so the same words search again on the next key.
            matches = []; searching = false; wanted = ''; search.down = true; note = L.searchFailureKind(er) === 'missing' ? '' : 'down'; draw();
          });
        }
        // Which row says "This is me" / "You": only one place at a time, see L.meRow.
        function paintMe() {
          f.querySelectorAll('[data-me]').forEach(function (b) { b.hidden = L.meRow(data.me, +b.getAttribute('data-me'), !!prof.name) !== 'button'; });
          f.querySelectorAll('[data-you]').forEach(function (t) { t.hidden = L.meRow(data.me, +t.getAttribute('data-you'), !!prof.name) !== 'tag'; });
        }
        function stopSearch() { clearTimeout(timer); gate.cancel(); wanted = ''; matches = []; searching = false; note = ''; }
        function onType() {
          data.players[i].text = input.value; data.players[i].source = ''; data.players[i].name = '';
          if (data.me === i) { data.me = -1; paintMe(); }   // typing over your own name: this position is no longer "you"
          var step = L.queryStep(input.value, wanted);
          closed = false;
          if (step.action === 'none') return draw();   // same words (a space, a capital): the pending or running search stays
          clearTimeout(timer); gate.cancel(); active = -1;
          if (step.action === 'clear') { stopSearch(); return draw(); }
          var q = L.searchQuery(input.value);
          wanted = step.wanted; matches = []; searching = true; note = ''; draw();
          timer = setTimeout(function () { run(q); }, L.SEARCH.DELAY_MS);
        }
        function choose(k) {
          var o = opts[k]; if (!o) return;
          stopSearch();
          data.players[i] = Object.assign(o.kind === 'member' ? L.pickMember(o.name) : L.useTyped(o.name), { text: o.name });
          if (data.me === i) data.me = -1;
          input.value = ''; opts = []; draw(); showChosen(); paintMe();
          var b = box.querySelector('[data-change]'); if (b) b.focus();
        }
        input.addEventListener('input', onType);
        input.addEventListener('keydown', function (ev) {
          var n = opts.length;
          if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
            if (!n) { closed = false; draw(); n = opts.length; if (!n) return; }
            ev.preventDefault();
            active = ev.key === 'ArrowDown' ? (active + 1) % n : (active <= 0 ? n - 1 : active - 1);
            draw(); var el = list.children[active]; if (el && el.scrollIntoView) el.scrollIntoView({ block: 'nearest' });
          } else if (ev.key === 'Enter' && active >= 0 && n) { ev.preventDefault(); choose(active); }
          else if (ev.key === 'Escape' && n) { ev.preventDefault(); closed = true; active = -1; draw(); }
        });
        list.addEventListener('pointerdown', function (ev) { ev.preventDefault(); });   // keep the cursor in the box while tapping
        list.addEventListener('click', function (ev) { var li = ev.target.closest && ev.target.closest('[data-k]'); if (li) choose(+li.getAttribute('data-k')); });
        box.querySelector('[data-change]').addEventListener('click', function () {
          var was = data.players[i].name; data.me = data.me === i ? -1 : data.me;
          data.players[i] = Object.assign(L.changeSlot(), { text: was }); input.value = was; showChosen(); paintMe(); input.focus(); onType();
        });
        if (me) me.addEventListener('click', function () {
          stopSearch();
          data.players[i] = Object.assign(L.slotFromSaved(prof.name), { text: L.cleanText(prof.name, 100) }); data.me = i;
          if (data.payer === '') data.payer = String(i);
          input.value = ''; draw(); showChosen(); paintMe();
          var b = box.querySelector('[data-change]'); if (b) b.focus();   // the button just hid: keep the keyboard and screen reader place
        });
        input.addEventListener('focus', function () { focused = true; draw(); });
        input.addEventListener('blur', function () { focused = false; draw(); });
        // The form is rebuilt after an error or a Back: bring the matches for the text that is still in the box.
        var q0 = L.searchQuery(input.value);
        if (q0.length >= L.SEARCH.MIN && !data.players[i].source && !search.down) { wanted = L.normalizeQuery(q0); run(q0); } else draw();
      }

      // Step 1: the players
      function stepTeam(err, field) {
        view.innerHTML = top(1) + '<h1 class="signin__h">Your team</h1><p class="signin__sub">' + (e.format ? host.esc(host.cap(e.format)) + ' · ' : '') + 'entry fee ' + host.esc(e.fee || 'to be confirmed') + '</p>' +
          (have ? '<div class="note" role="note"><b>You already started this entry</b>Check it and carry on. Nothing is charged until you pay.</div>' : '') + errBox(err) +
          '<p class="en-help en-pick__help">' + esc(L.STEP_WORDS.team) + '</p>' +
          '<form class="mform" id="en-form" novalidate>' + roles.map(slotHtml).join('') +
          '<div class="actions en-actions"><button class="btn btn--wide" type="submit">Next</button></div></form>';
        var f = view.querySelector('#en-form');
        if (err) { var bad = f.querySelector('[data-f="' + field + '"]'); if (bad) { bad.setAttribute('aria-invalid', 'true'); bad.focus(); } } else arrived();
        roles.forEach(function (r, i) { wireSlot(f, i); });
        f.addEventListener('submit', function (ev) {
          ev.preventDefault();
          var bad = L.checkSlots(data.players, roles, search.down)[0];
          if (bad) return stepTeam(bad.msg, bad.field);
          data.players.forEach(function (s) { s.name = L.slotName(s, search.down); if (!s.source) s.source = 'typed'; });
          var v = L.validateTeam(Object.assign({}, data, { payer: '0', method: 'check' }), roles, greens);
          var first = v.errors.filter(function (x2) { return /^player-/.test(x2.field); })[0];
          if (first) return stepTeam(first.msg, first.field);
          stepPay();
        });
      }

      // Step 2: who pays, which green, how
      function radio(name, val, title, meta, checked) {
        return '<label class="payopt"><input type="radio" name="' + name + '" value="' + host.esc(val) + '"' + (checked ? ' checked' : '') + '><span class="payopt__box"><span class="payopt__main"><b>' + host.esc(title) + '</b>' + (meta ? '<span>' + host.esc(meta) + '</span>' : '') + '</span><span class="payopt__tick" aria-hidden="true">' + host.icon('check') + '</span></span></label>';
      }
      function stepPay(err) {
        var c = e.contact || {}, payee = c.mailTo || '';
        var opts = L.payerOptions(data.players, roles);
        view.innerHTML = top(2) + '<h1 class="signin__h">Paying</h1><p class="en-help">' + esc(L.STEP_WORDS.choose) + '</p>' + errBox(err) +
          '<form class="mform" id="en-pay" novalidate>' +
          '<fieldset class="payopts en-opts"><legend class="en-q">Who is paying for the team?</legend>' + opts.map(function (o) { return radio('payer', o.value, o.label, '', data.payer === o.value); }).join('') + '</fieldset>' +
          '<label class="mfield mfield--pill" id="en-other" ' + (data.payer === 'other' ? '' : 'hidden') + '><span>Name of the person paying</span><input data-f="payer-name" type="text" maxlength="100" autocomplete="off" value="' + host.esc(data.payerName) + '"></label>' +
          (greens.length ? '<fieldset class="payopts en-opts"><legend class="en-q">Which green would you like?</legend>' +
            radio('green', '', 'No preference', 'The director places teams so the greens stay even.', !data.green) +
            greens.map(function (g) { return radio('green', g, 'Green ' + g, '', data.green === g); }).join('') + '</fieldset>' : '') +
          '<fieldset class="payopts en-opts"><legend class="en-q">How will you pay?</legend>' +
            radio('method', 'paypal', 'Pay now with PayPal', 'You go to PayPal’s own secure page. We never see your card.', data.method === 'paypal') +
            radio('method', 'check', 'Pay by check', payee ? 'Mail it to: ' + payee : 'Ask the director where to send it.', data.method === 'check') +
            radio('method', 'cash', 'Pay cash at the green', 'Your entry is saved. The director marks it paid when your cash is received.', data.method === 'cash') + '</fieldset>' +
          '<p class="footnote">Check or cash: your entry is saved now and shows as not paid until the director has your payment.</p>' +
          '<div class="actions en-actions"><button class="btn btn--wide" type="submit">Next</button><button class="btn btn--ghost btn--wide" type="button" data-stepback>Back</button></div></form>';
        var f = view.querySelector('#en-pay');
        if (err) f.scrollIntoView(); else arrived();
        view.querySelector('[data-stepback]').addEventListener('click', function () { readPay(f); stepTeam(); });
        f.addEventListener('change', function (ev) { if (ev.target.name === 'payer') f.querySelector('#en-other').hidden = ev.target.value !== 'other'; });
        f.addEventListener('submit', function (ev) {
          ev.preventDefault(); readPay(f);
          var v = L.validateTeam(Object.assign({}, data), roles, greens);
          var bad = v.errors.filter(function (x2) { return x2.field === 'payer' || x2.field === 'payer-name' || x2.field === 'green'; })[0];
          if (bad) { stepPay(bad.msg); if (bad.field === 'payer-name') { var el = view.querySelector('[data-f="payer-name"]'); if (el) el.focus(); } return; }
          if (!data.method) return stepPay('Choose how you will pay.');
          stepReview();
        });
      }
      function readPay(f) {
        var p = f.querySelector('input[name=payer]:checked'), g = f.querySelector('input[name=green]:checked'), m = f.querySelector('input[name=method]:checked');
        data.payer = p ? p.value : ''; data.green = g ? g.value : ''; data.method = m ? m.value : '';
        data.payerName = f.querySelector('[data-f="payer-name"]').value;
      }

      // Step 3: check and send
      function stepReview(err) {
        var payerText = data.payer === 'other' ? L.cleanText(data.payerName, 100) : L.cleanText(data.players[+data.payer].name, 100);
        var go = data.method === 'paypal' ? 'Enter and go to PayPal' : 'Enter now';
        view.innerHTML = top(3) + '<h1 class="signin__h">Check your entry</h1>' + errBox(err) +
          '<section class="block"><h2>' + host.esc(x.short) + '</h2><p>' + host.esc(e.date || '') + '</p><p>' + (data.green ? 'Green ' + host.esc(data.green) : 'No green preference') + '</p><ul class="rows">' + data.players.map(function (p, i) {
            return '<li><div class="row"><span class="row__main"><span class="row__title"><b>' + host.esc(roles[i]) + '</b>: ' + host.esc(L.cleanText(p.name, 100)) + '</span></span></div></li>'; }).join('') + '</ul></section>' +
          '<section class="block"><h2>Payment</h2><p>Entry fee ' + host.esc(e.fee || 'to be confirmed') + '</p><p>' + host.esc({ paypal: 'Pay now with PayPal', check: 'Pay by check', cash: 'Pay cash at the green' }[data.method]) + '</p><p><b>Paying:</b> ' + host.esc(payerText) + '</p></section>' +
          (e.livestreamNotice ? '<p class="footnote">' + host.esc(e.livestreamNotice) + '</p>' : '') +
          '<div class="actions en-actions"><button class="btn btn--wide" type="button" id="en-go">' + go + '</button><button class="btn btn--ghost btn--wide" type="button" data-stepback>Change something</button></div>' +
          '<p class="footnote">' + (data.method === 'paypal' ? 'You will pay on PayPal’s own page and then come back here.' : 'Nothing is charged. The director marks your payment received when it arrives.') + '</p>';
        arrived();
        view.querySelector('[data-stepback]').addEventListener('click', function () { stepPay(); });
        var btn = view.querySelector('#en-go');
        btn.addEventListener('click', function () {
          if (busy) return;   // a second tap does nothing
          busy = true; btn.disabled = true; btn.textContent = 'Saving…';
          var sent = null;
          api.create(L.buildCreateBody(x.id, data, roles)).then(function (r) {
            sent = r.entry;
            if (data.method !== 'paypal') { host.go('/app/entries/' + sent.id + '?new=1', true); return; }
            btn.textContent = 'Opening PayPal…';
            return api.order(sent.id).then(function (o) {
              if (!L.isPayPalUrl(o.approveUrl)) throw Object.assign(new Error('bad address'), { code: 'paypal_error' });
              root.location.assign(o.approveUrl);   // PayPal's own page
            });
          }).catch(function (er) {
            busy = false;
            if (!alive()) return;
            // The entry is saved even when PayPal did not start: say so, and send them where they can try again.
            if (sent) { host.toast('Your entry is saved'); host.go('/app/entries/' + sent.id + '?retry=' + enc(er.code || 'paypal_error'), true); return; }
            stepReview(words(er));
          });
        });
      }

      stepTeam();
    }
  }

  /* ---------------- one entry: status and badge ---------------- */
  function summaryHtml(host, entry, x) {
    var e = x && x.e;
    var st = L.statusInfo(entry);
    return '<section class="block"><h2>' + host.esc(x ? x.short : 'Tournament') + '</h2>' + (e && e.date ? '<p>' + host.esc(e.date) + '</p>' : '') +
      '<p>' + [entry.teamNo ? 'Team number ' + host.esc(entry.teamNo) : 'Team number: after the draw', entry.green ? 'Green ' + host.esc(entry.green) : ''].filter(Boolean).join(' · ') + '</p>' +
      '<ul class="rows">' + entry.players.map(function (p) { return '<li><div class="row"><span class="row__main"><span class="row__title"><b>' + host.esc(p.role) + '</b>: ' + host.esc(p.name) + '</span></span></div></li>'; }).join('') + '</ul></section>' +
      '<section class="block"><h2>Payment</h2><p><span class="schip schip--' + st.tone + '">' + host.esc(st.label) + '</span></p><p>' + host.esc(st.line) + '</p>' +
      '<p>Entry fee ' + host.esc(L.money(entry.amountCents)) + ' · ' + host.esc(L.methodLabel(entry.method)) + (entry.payerName ? ' · paid by ' + host.esc(entry.payerName) : '') + '</p>' +
      '<p class="muted">Reference ' + host.esc(entry.ref) + '</p></section>';
  }

  function badgeBlock(host, entry, x) {
    if (!L.badgeAvailable(entry)) return '';
    return '<section class="block en-badge" aria-labelledby="en-bh"><h2 id="en-bh">Your badge</h2><div id="en-badge-img" class="en-badge__img" aria-live="polite">' + spinner('Making your badge…') + '</div>' +
      '<div class="actions en-actions" id="en-badge-btns" hidden><button class="btn btn--wide" type="button" data-save>Save image</button><button class="btn btn--ghost btn--wide" type="button" data-share>Share</button></div>' +
      '<p class="footnote" id="en-badge-note" hidden></p></section>';
  }
  // Add to Apple Wallet. Only drawn when the wallet flag is on, the device can add a pass, and the entry is paid.
  // Apple's rules for the button: the words are "Add to Apple Wallet". The official "Add to Apple Wallet" badge artwork
  // (Apple's own downloadable file, with its clear-space and size rules) is NOT in this repository. Until it is added,
  // this is a plain dark pill with the words and a wallet icon. TODO before public release: replace it with Apple's
  // official artwork (https://developer.apple.com/wallet/add-to-apple-wallet-guidelines/).
  function walletShown(host, entry) { return L.walletButtonShown(host.walletOn === true, root.navigator && root.navigator.userAgent, entry); }
  function walletBlock(host, entry) {
    if (!walletShown(host, entry)) return '';
    return '<section class="block en-wallet" aria-labelledby="en-wh"><h2 id="en-wh">Apple Wallet</h2><p>Keep your tournament pass in the Wallet app. It has the QR code for check-in.</p>' +
      '<div class="actions en-actions"><button class="btn btn--wide btn--wallet" type="button" id="en-wallet">' + host.icon('wallet') + '<span>Add to Apple Wallet</span></button></div>' +
      '<div id="en-walletmsg" aria-live="polite"></div></section>';
  }
  // Same hand-off as PayPal: the person leaves for a page the phone's own browser deals with. In the store app, a Capacitor
  // Browser tab (Safari view) when that plugin is there, else the same root.location.assign the PayPal button uses.
  function openPassPage(url) {
    var C = root.Capacitor, br = C && C.Plugins && C.Plugins.Browser;
    if (br && typeof br.open === 'function') return br.open({ url: url });
    root.location.assign(url);
    return null;
  }
  function addToWallet(host, api, entry, btn, alive) {
    var label = btn.querySelector('span'), was = label.textContent;
    btn.disabled = true; label.textContent = 'Opening Wallet…';
    return api.passLink(entry.id).then(function (o) {
      if (!o || !L.isPassUrl(o.url)) throw Object.assign(new Error('bad address'), { code: 'wallet_unavailable' });
      return openPassPage(o.url);
    }).then(function () {
      if (!alive()) return;
      btn.disabled = false; label.textContent = was;
    }, function (er) {
      if (!alive()) return;
      btn.disabled = false; label.textContent = was;
      var box = host.view.querySelector('#en-walletmsg'); if (box) box.innerHTML = msg(host, words(er));
    });
  }
  function paintBadge(host, entry, x, alive) {
    var box = host.view.querySelector('#en-badge-img'); if (!box) return;
    var cat = x ? x.cat : 'Open';
    var model = L.badgeModel(entry, x ? x.e : {}, cat, x ? x.short : '');
    var name = 'swd-badge-' + L.slug(entry.ref) + '.png';
    Promise.resolve().then(function () { return root.SWDEntryBadge || loadScript('/assets/app/entry-badge.js'); }).then(function () {
      return B().render(model, { fallbackLogoUrl: host.apiUrl('/assets/app/swd-logo.png') });
    }).then(function (r) {
      if (!alive()) return;
      var url = root.URL.createObjectURL(r.blob);
      box.innerHTML = '<img src="' + url + '" alt="Your badge for ' + host.esc(model.title) + ': team ' + host.esc(model.team) + '" width="' + r.width + '" height="' + r.height + '">';
      var btns = host.view.querySelector('#en-badge-btns'), note = host.view.querySelector('#en-badge-note');
      btns.hidden = false;
      btns.querySelector('[data-save]').addEventListener('click', function () { B().save(r.blob, name); host.toast('Saving your badge'); note.hidden = false; note.textContent = 'If nothing was saved, press and hold the picture and choose Save to Photos.'; });
      var sh = btns.querySelector('[data-share]');
      if (!B().canShareFile(r.blob, name)) sh.hidden = true;
      sh.addEventListener('click', function () { B().share(r.blob, name, model.title, 'My team for ' + model.title); });
    }).catch(function () {
      if (alive()) box.innerHTML = '<p class="muted">We could not make the picture on this phone. Your entry is still saved.</p>';
    });
  }

  function entryScreen(host, params, id) {
    var api = makeApi(host), view = host.view, mineToken = host.token();
    var alive = function () { return host.token() === mineToken; };
    host.setTitle('My entry');
    if (!host.memberSession()) {
      view.innerHTML = head(host, 'My entry', '', '/app/entries', 'My entries') + signInGate(host, 'Sign in to see your entry.'); wireSignIn(host, view); return Promise.resolve();
    }
    view.innerHTML = '<div class="skel" role="status"><span class="sr-only">Loading…</span><span class="skel__h"></span><span class="skel__card"></span></div>';
    return Promise.all([api.one(id), eventMap(host)]).then(function (r) {
      if (!alive()) return;
      var entry = r[0], x = r[1][entry && entry.eventId];
      if (!entry) { view.innerHTML = host.backLink('/app/entries', 'My entries') + host.state('empty', 'We couldn’t find that entry', 'It may belong to a different sign-in.', '<a class="btn" href="/app/entries">My entries</a>'); return; }
      // Still waiting on PayPal? Ask the server to look at the order (it never confirms anything by itself).
      var look = entry.status === 'pending' && entry.method === 'paypal' ? api.status(entry.id).then(function (s) { return s.entry ? Object.assign({}, entry, s.entry, { players: entry.players }) : entry; }, function () { return entry; }) : Promise.resolve(entry);
      return look.then(function (en) { if (alive()) draw(en, x); });
    }, function (err) {
      if (!alive()) return;
      view.innerHTML = host.backLink('/app/entries', 'My entries') + host.state('error', 'This didn’t load', err.status === 401 ? 'Your sign-in has run out. Please sign in again.' : 'Check your connection and try again.', err.status === 401 ? '<a class="btn" href="/app/signin" data-after-signin>Sign in</a>' : '<button class="btn" type="button" data-retry>Try again</button>');
      wireSignIn(host, view);
      var b = view.querySelector('[data-retry]'); if (b) b.addEventListener('click', function () { entryScreen(host, params, id); });
    });

    function draw(entry, x) {
      var fresh = params.get('new') === '1', retry = params.get('retry');
      var st = L.statusInfo(entry);
      var title = fresh ? (entry.status === 'pending' ? 'You are entered' : 'You are in') : 'My entry';
      var sub = fresh ? (entry.status === 'pending' && entry.method !== 'paypal' ? 'Your place is saved. Please pay by ' + (entry.method === 'check' ? 'check' : 'cash') + '.' : '') : '';
      var held = entry.status === 'pending' && !!entry.needsReview;   // a payment came in that the director must look at: no second checkout
      var needPay = entry.status === 'pending' && entry.method === 'paypal' && !held;
      view.innerHTML = head(host, title, sub, '/app/entries', 'My entries') +
        (retry ? msg(host, L.apiMessage(retry)) : '') +
        (held ? '<div class="note" role="status"><b>The director will check your payment</b>We have a payment from PayPal for this entry and the director is checking it. Please do not pay again.</div>' : '') +
        (entry.status === 'paid' ? '<div class="note" role="status"><b>Payment received</b>Thank you. You will also get PayPal’s own receipt.</div>' : '') +
        summaryHtml(host, entry, x) +
        '<div class="actions en-actions">' +
          (needPay ? '<button class="btn btn--wide" type="button" id="en-paynow">Pay with PayPal</button>' : '') +
          (L.canCheckPayPal(entry) ? '<button class="btn btn--ghost btn--wide" type="button" id="en-checkpay">I have paid on PayPal: check now</button><p class="en-help en-checkmsg" id="en-checkmsg" role="status" aria-live="polite" hidden></p>' : '') +
          (entry.status === 'pending' && x && !held ? '<a class="btn btn--ghost btn--wide" href="/app/events/' + enc(x.id) + '/enter">Change how I pay</a>' : '') +
        '</div>' + (!L.badgeAvailable(entry) && entry.status !== 'refunded' ? '<p class="footnote">Your badge appears here once your payment is in.</p>' : '') + badgeBlock(host, entry, x) + walletBlock(host, entry) +
        (entry.status !== 'refunded' ? '<p class="footnote">Refunds: nobody is refunded before the tournament. After it, the director refunds players in PayPal. Questions? Ask the tournament director.</p>' : '') +
        '<div class="actions en-actions"><a class="btn btn--ghost btn--wide" href="/app/entries">All my entries</a>' + (x ? '<a class="btn btn--ghost btn--wide" href="/app/events/' + enc(x.id) + '">The tournament page</a>' : '') + '</div>';
      var pay = view.querySelector('#en-paynow');
      if (pay) pay.addEventListener('click', function () { payNow(host, api, entry, pay, alive); });
      var wb = view.querySelector('#en-wallet');
      if (wb) wb.addEventListener('click', function () { addToWallet(host, api, entry, wb, alive); });
      var chk = view.querySelector('#en-checkpay');
      if (chk) chk.addEventListener('click', function () { checkNow(host, api, entry, chk, view.querySelector('#en-checkmsg'), alive, function () { entryScreen(host, params, id); }); });
      paintBadge(host, entry, x, alive);
      var h = view.querySelector('h1'); if (h) { h.setAttribute('tabindex', '-1'); h.focus({ preventScroll: true }); }
    }
  }
  // "I have paid on PayPal: check now". Asks the server to take the payment for the order PayPal already approved: the same call, and
  // the same answers, as the page PayPal sends people back to. Safe to tap twice (one call at a time; the server repeats safely).
  function checkNow(host, api, entry, btn, out, alive, redraw) {
    var args = L.captureArgs(entry);
    if (!args) return Promise.resolve();   // no PayPal order id: nothing to check, and nothing is sent
    var key = args.entryId + ':' + args.orderId;
    if (capturing[key]) return Promise.resolve();
    function say(text) { out.hidden = !text; out.textContent = text || ''; }
    btn.disabled = true; btn.setAttribute('aria-busy', 'true'); say(L.CHECK_WORDS.working);
    var run = capturing[key] = api.capture(args.entryId, args.orderId);
    return run.then(function (r) { return L.checkOutcome(r); }, function (er) { return L.checkOutcome(null, er || {}); }).then(function (o) {
      delete capturing[key];
      if (!alive()) return;
      if (o.kind === 'paid') { host.go('/app/entries/' + args.entryId + '?new=1', true); return; }
      if (o.kind === 'review') { redraw(); return; }   // the screen now shows "The director will check your payment"
      btn.disabled = false; btn.removeAttribute('aria-busy'); say(o.text);
    });
  }
  // Start (or restart) PayPal checkout for an entry that already exists. Safe to tap twice: the button is disabled and the server reuses the order.
  function payNow(host, api, entry, btn, alive) {
    btn.disabled = true; btn.textContent = 'Opening PayPal…';
    return api.order(entry.id).then(function (o) {
      if (!L.isPayPalUrl(o.approveUrl)) throw Object.assign(new Error('bad address'), { code: 'paypal_error' });
      root.location.assign(o.approveUrl);
    }).catch(function (er) {
      if (!alive()) return;
      btn.disabled = false; btn.textContent = 'Pay with PayPal';
      var box = host.view.querySelector('#en-paymsg');
      if (!box) { btn.insertAdjacentHTML('beforebegin', '<div id="en-paymsg"></div>'); box = host.view.querySelector('#en-paymsg'); }
      box.innerHTML = msg(host, words(er));
    });
  }

  /* ---------------- back from PayPal ---------------- */
  var capturing = {};
  function payPalReturn(host, params, id) {
    var api = makeApi(host), view = host.view, mineToken = host.token();
    var alive = function () { return host.token() === mineToken; };
    host.setTitle('Payment');
    var ret = L.parseReturn(root.location.search);
    var mine = '/app/entries/' + id;
    if (!host.memberSession()) {
      host.store('afterSignIn', root.location.pathname + root.location.search);
      view.innerHTML = head(host, 'Finish your payment', '', '/app/entries', 'My entries') + signInGate(host, 'Please sign in to finish. Your entry is saved.'); wireSignIn(host, view); return Promise.resolve();
    }
    if (ret.kind === 'cancel') {
      view.innerHTML = head(host, 'You did not pay', 'Your entry is saved. Nothing was charged.', '/app/entries', 'My entries') +
        '<div class="actions en-actions"><button class="btn btn--wide" type="button" id="en-again">Try PayPal again</button><a class="btn btn--ghost btn--wide" id="en-other" href="' + mine + '">Pay by check or cash instead</a><a class="btn btn--ghost btn--wide" href="/app/entries">My entries</a></div>';
      view.querySelector('#en-again').addEventListener('click', function (ev) { payNow(host, api, { id: id }, ev.currentTarget, alive); });
      return api.one(id).then(function (en) { if (en && alive()) { var a = view.querySelector('#en-other'); a.href = '/app/events/' + enc(en.eventId) + '/enter'; } }, function () {});
    }
    if (ret.kind !== 'ok' || !ret.orderId) { host.go(mine, true); return Promise.resolve(); }
    view.innerHTML = head(host, 'Finishing your payment', '', '/app/entries', 'My entries') + spinner('Please wait. Do not close this page.');
    // PayPal's page can be reloaded or opened twice. One capture at a time per order here, and the server repeats safely anyway.
    var key = id + ':' + ret.orderId;
    var run = capturing[key] || (capturing[key] = api.capture(id, ret.orderId));
    return run.then(function (r) {
      delete capturing[key];
      if (!alive()) return;
      if (r.status === 'paid') { host.go(mine + '?new=1', true); return; }
      if (r.status === 'review') {
        view.innerHTML = head(host, 'We have your payment', '', '/app/entries', 'My entries') + '<div class="note" role="status"><b>The director will check it</b>Your payment went through PayPal and we have it. You do not need to pay again. Your entry will show as paid once it is checked.</div><div class="actions en-actions"><a class="btn btn--wide" href="' + mine + '">See my entry</a></div>';
        return;
      }
      view.innerHTML = head(host, 'PayPal is still checking', '', '/app/entries', 'My entries') + '<div class="note" role="status"><b>Please wait a moment</b>PayPal has not told us yet. Your entry is saved. You do not need to pay again.</div><div class="actions en-actions"><button class="btn btn--wide" type="button" id="en-chk">Check again</button><a class="btn btn--ghost btn--wide" href="' + mine + '">See my entry</a></div>';
      view.querySelector('#en-chk').addEventListener('click', function () { host.go(mine, true); });
    }, function (er) {
      delete capturing[key];
      if (!alive()) return;
      view.innerHTML = head(host, 'The payment did not finish', '', '/app/entries', 'My entries') + msg(host, words(er)) + '<p class="footnote">Nothing has been charged unless PayPal told you so. Your entry is saved.</p>' +
        '<div class="actions en-actions"><a class="btn btn--wide" href="' + mine + '">See my entry</a></div>';
    });
  }

  /* ---------------- My entries ---------------- */
  function rowHtml(host, en, x) {
    return '<li><a class="rcard rcard--col" href="/app/entries/' + host.esc(en.id) + '"><span class="rcard__body"><span class="rcard__title">' + host.esc(x ? x.short : 'Tournament') + '</span><span class="rcard__meta">' +
      host.esc([en.teamName, x && x.e.date ? x.e.date : '', L.money(en.amountCents)].filter(Boolean).join(' · ')) + '</span></span>' + chip(host, en) + '</a></li>';
  }
  function directorLinks(host, map) {
    var list = Object.keys(map).map(function (k) { return map[k]; }).filter(function (x) { return x.e.inAppEntry === true; });   // finished tournaments stay: refunds and notes are handled after the day
    if (!list.length) return '<p class="muted">No tournament is taking entries in the app yet.</p>';
    return '<ul class="list list--plain">' + list.map(function (x) { return '<li><a class="rcard" href="/app/entries/for/' + enc(x.id) + '"><span class="rcard__body"><span class="rcard__title">' + host.esc(x.short) + '</span><span class="rcard__meta">' + (host.eventPhase(x, host.todayISO()) === 'past' ? 'Finished · entries list' : 'Entries list') + '</span></span></a></li>'; }).join('') + '</ul>';
  }
  function myEntriesScreen(host) {
    var api = makeApi(host), view = host.view, mineToken = host.token();
    var alive = function () { return host.token() === mineToken; };
    host.setTitle('My entries');
    if (!host.memberSession()) {
      view.innerHTML = head(host, 'My entries', '', '/app/my', 'My SWD') + signInGate(host, 'Sign in to see the tournaments you have entered.'); wireSignIn(host, view); return Promise.resolve();
    }
    view.innerHTML = head(host, 'My entries', '', '/app/my', 'My SWD') + '<div class="skel" role="status"><span class="sr-only">Loading…</span><span class="skel__card"></span></div>';
    return Promise.all([api.mine(), eventMap(host), api.isDirector()]).then(function (r) {
      if (!alive()) return;
      var list = r[0], map = r[1];
      view.innerHTML = head(host, 'My entries', '', '/app/my', 'My SWD') +
        (list.length ? '<ul class="list list--plain">' + list.map(function (en) { return rowHtml(host, en, map[en.eventId]); }).join('') + '</ul>'
          : host.state('empty', 'No entries yet', 'Open a tournament and tap Enter.', '<a class="btn" href="/app/events">See tournaments</a>')) +
        (r[2] ? (host.directorHub ? '<section class="block"><h2>For directors</h2><p><a class="btn btn--wide" href="/app/director">Open Director tools</a></p></section>'
          : '<section class="block"><h2>For directors</h2>' + directorLinks(host, map) + '</section>') : '');
    }, function (err) {
      if (!alive()) return;
      view.innerHTML = head(host, 'My entries', '', '/app/my', 'My SWD') + (err.status === 401 ? signInGate(host, 'Your sign-in has run out.') : msg(host, 'We could not load your entries. Please try again.')); wireSignIn(host, view);
    });
  }
  // The small card on My SWD (only after sign-in)
  function mySection(host, el) {
    if (!el || !host.memberSession()) return Promise.resolve();
    var api = makeApi(host);
    return Promise.all([api.mine(), eventMap(host), api.isDirector()]).then(function (r) {
      var list = r[0], map = r[1], dir = r[2] === true && !host.directorHub;   // with the Director tools home on, the entries lists are reached from there
      if (!list.length && !dir) { el.innerHTML = ''; return; }
      // A director who has not entered anything still needs the way in to the entries lists.
      var dirLink = dir ? '<p><a class="textlink" href="/app/entries">Entries lists for directors</a></p>' : '';
      el.innerHTML = '<section class="section mysec" aria-labelledby="en-my"><div class="section__head"><h2 class="section__title" id="en-my">' + (list.length ? 'My entries' : 'Tournament entries') + '</h2></div>' +
        (list.length ? '<ul class="list list--plain">' + list.slice(0, 3).map(function (en) { return rowHtml(host, en, map[en.eventId]); }).join('') + '</ul>' + (list.length > 3 ? '<p><a class="textlink" href="/app/entries">See all ' + list.length + '</a></p>' : '') : '') +
        dirLink + '</section>';
    }).catch(function () {});
  }

  /* ---------------- the director's list ---------------- */
  function directorScreen(host, params, eventId) {
    var api = makeApi(host), view = host.view, mineToken = host.token();
    var alive = function () { return host.token() === mineToken; };
    host.setTitle('Entries list');
    var back = '/app/entries';
    if (!host.memberSession()) {
      host.store('afterSignIn', root.location.pathname);
      view.innerHTML = head(host, 'Entries list', '', back, 'My entries') + signInGate(host, 'Sign in with your director address.'); wireSignIn(host, view); return Promise.resolve();
    }
    view.innerHTML = head(host, 'Entries list', '', back, 'My entries') + '<div class="skel" role="status"><span class="sr-only">Loading…</span><span class="skel__card"></span></div>';
    var filter = 'all';
    return Promise.all([api.isDirector(), eventMap(host)]).then(function (r) {
      if (!alive()) return;
      if (!r[0]) { view.innerHTML = head(host, 'Entries list', '', back, 'My entries') + '<div class="note" role="note"><b>For tournament directors</b>This page is only for the people who run tournaments.</div>'; return; }
      return load(r[1][eventId]);
    });

    function load(x) {
      return api.forEvent(eventId).then(function (rows) {
        if (!alive()) return;
        draw(x, rows);
      }, function () {
        if (alive()) view.innerHTML = head(host, 'Entries list', '', back, 'My entries') + msg(host, 'We could not load the list. Please try again.');
      });
    }
    function draw(x, rows) {
      var e = x ? x.e : {}, roles = L.rolesFor(e), sum = L.summarize(rows);
      var shown = rows.filter(function (r) { return filter === 'all' || (filter === 'unpaid' ? r.status === 'pending' : filter === 'review' ? !!r.needs_review : r.status === filter); });
      function f(k, label, n) { return '<button type="button" class="en-filter" data-filter="' + k + '" aria-pressed="' + (filter === k) + '">' + label + (n != null ? ' ' + n : '') + '</button>'; }
      view.innerHTML = head(host, 'Entries', host.esc(x ? x.short : eventId), back, 'My entries') +
        '<section class="block en-sum"><p><b>' + sum.total + '</b> entered · <b>' + sum.pending + '</b> not paid · <b>' + (sum.paid + sum.received) + '</b> paid or received · <b>' + sum.refunded + '</b> refunded</p>' +
        '<p>Taken ' + host.esc(L.money(sum.takenCents)) + ' · Still to come ' + host.esc(L.money(sum.dueCents)) + '</p>' + (sum.review ? '<p><b>' + sum.review + '</b> need a look</p>' : '') + '</section>' +
        '<div class="en-filters" role="group" aria-label="Show">' + f('all', 'All', sum.total) + f('unpaid', 'Not paid', sum.pending) + f('paid', 'Paid', sum.paid) + f('received', 'Received', sum.received) + f('refunded', 'Refunded', sum.refunded) + (sum.review ? f('review', 'Need a look', sum.review) : '') + '</div>' +
        '<div class="actions en-actions"><button class="btn btn--wide" type="button" id="en-copy">Copy for Google Sheets</button><button class="btn btn--ghost btn--wide" type="button" id="en-dl">Save as a file</button></div>' +
        '<div id="en-copymsg" class="footnote" role="status"></div>' +
        '<ul class="list list--plain en-rows">' + (shown.length ? shown.map(function (r) { return rowD(r, roles); }).join('') : '<li class="muted">Nothing to show.</li>') + '</ul>' +
        '<div class="actions en-actions"><button class="btn btn--ghost btn--wide" type="button" id="en-refresh">Refresh</button></div>' +
        '<p class="footnote">Refunds: this list only records them. Refund the player in PayPal first, then tap Mark refunded. Nothing here sends money.</p>';
      var tsv = function () { return L.toTsv(rows, roles); };
      view.querySelectorAll('[data-filter]').forEach(function (b) { b.addEventListener('click', function () { filter = b.getAttribute('data-filter'); draw(x, rows); }); });
      view.querySelector('#en-refresh').addEventListener('click', function () { load(x); });
      view.querySelector('#en-copy').addEventListener('click', function () {
        var m = view.querySelector('#en-copymsg');
        var done = function () { m.textContent = 'Copied. Open your Google Sheet, tap a cell and paste.'; };
        if (root.navigator.clipboard && root.navigator.clipboard.writeText) {
          var settled = false;   // some phones never answer: show the copy box after two seconds
          root.navigator.clipboard.writeText(tsv()).then(function () { settled = true; done(); }, function () { settled = true; fallbackCopy(host, m, tsv()); });
          setTimeout(function () { if (!settled) fallbackCopy(host, m, tsv()); }, 2000);
        }
        else fallbackCopy(host, m, tsv());
      });
      view.querySelector('#en-dl').addEventListener('click', function () {
        var url = root.URL.createObjectURL(new root.Blob([tsv()], { type: 'text/tab-separated-values;charset=utf-8' }));
        var a = root.document.createElement('a'); a.href = url; a.download = 'entries-' + L.slug(eventId) + '.tsv'; root.document.body.appendChild(a); a.click(); a.remove();
        setTimeout(function () { root.URL.revokeObjectURL(url); }, 30000);
      });
      view.querySelectorAll('[data-act]').forEach(function (b) { b.addEventListener('click', function () { act(b, x, rows); }); });
      view.querySelectorAll('[data-teamno-set]').forEach(function (b) {
        b.addEventListener('click', function () {
          var id = b.getAttribute('data-teamno-set'), inp = view.querySelector('[data-teamno="' + id + '"]');
          b.disabled = true;
          api.setTeamNo(id, inp.value).then(function () { host.toast('Team number saved'); return load(x); }, function () { b.disabled = false; host.toast('That team number did not work'); });
        });
      });
    }
    function rowD(r, roles) {
      var en = fromRow(r), acts = L.directorActions(r);
      var label = { received: r.method === 'cash' ? 'Mark cash received' : 'Mark check received', unreceive: 'Undo received', refunded: 'Mark refunded', resolve_paid: 'The payment is fine: mark paid', resolve_clear: 'I refunded it: let them pay again' };
      return '<li class="en-row"><div class="rcard rcard--col"><span class="rcard__body"><span class="rcard__title">' + host.esc(en.teamName) + '</span><span class="rcard__meta">' +
        host.esc(en.players.map(function (p) { return p.role + ' ' + p.name; }).join(' · ')) + '</span><span class="rcard__meta">' +
        host.esc([en.ref, L.methodLabel(en.method), L.money(en.amountCents), en.green ? 'Green ' + en.green : '', en.payerName ? 'paying: ' + en.payerName : ''].filter(Boolean).join(' · ')) + '</span>' +
        (en.needsReview ? '<span class="rcard__meta en-flag"><b>Needs a look:</b> ' + host.esc(en.needsReview) + '</span>' : '') + '</span>' + chip(host, en) +
        (acts.length ? '<span class="en-acts">' + acts.map(function (a) { return '<button type="button" class="btn btn--sm' + (a === 'received' ? '' : ' btn--ghost') + '" data-act="' + a + '" data-id="' + host.esc(en.id) + '" aria-label="' + host.esc(label[a] + ' for ' + en.teamName) + '">' + label[a] + '</button>'; }).join('') + '</span>' : '') +
        '<label class="en-tn"><span>Team number</span><input data-teamno="' + host.esc(en.id) + '" inputmode="text" maxlength="4" value="' + host.esc(en.teamNo || '') + '" autocomplete="off"><button type="button" class="btn btn--ghost btn--sm" data-teamno-set="' + host.esc(en.id) + '">Save</button></label></div></li>';
    }
    // A refund asks for a second tap. A person who taps by accident changes nothing.
    function act(b, x, rows) {
      var what = b.getAttribute('data-act'), id = b.getAttribute('data-id');
      if ((what === 'refunded' || what === 'resolve_clear' || what === 'resolve_paid') && b.getAttribute('data-sure') !== '1') {
        var was = b.textContent;
        b.setAttribute('data-sure', '1'); b.textContent = what === 'resolve_paid' ? 'Tap again: I checked it in PayPal' : 'Tap again: I refunded this in PayPal';
        setTimeout(function () { if (b.isConnected) { b.removeAttribute('data-sure'); b.textContent = was; } }, 6000);
        return;
      }
      b.disabled = true;
      api.mark(what, id).then(function () { host.toast(what === 'refunded' ? 'Marked refunded' : what === 'unreceive' ? 'Undone' : what === 'resolve_paid' ? 'Marked paid' : what === 'resolve_clear' ? 'Cleared: they can pay again' : 'Marked received'); return load(x); }, function (er) {
        b.disabled = false; host.toast(/not_pending|not_received|nothing_to_refund|paypal_entry|nothing_to_resolve/.test(er.message) ? 'That entry has changed. Refresh the list.' : 'That did not work');
      });
    }
  }
  function fallbackCopy(host, m, text) {
    m.innerHTML = 'Press and hold in the box, choose Select all, then Copy.<textarea class="en-copybox" readonly rows="6">' + host.esc(text) + '</textarea>';
    var t = m.querySelector('textarea'); t.focus(); t.select();
  }

  /* ---------------- what app.js uses ---------------- */
  root.SWDEntryUI = {
    cssHref: '/assets/app/entry.css',
    prepare: function () { return Promise.all([loadCss('/assets/app/entry.css'), root.SWDEntryBadge ? null : loadScript('/assets/app/entry-badge.js')]); },
    enterScreen: enterScreen, entryScreen: entryScreen, payPalReturn: payPalReturn, myEntriesScreen: myEntriesScreen,
    mySection: mySection, directorScreen: directorScreen
  };
})(this);
